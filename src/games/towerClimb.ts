import type { CpuDifficulty, PlayerInfo, TowerClimbRules } from '../types/game';
import { pickScoredMove } from './botUtils';

export interface TowerCoord {
  row: number;
  col: number;
}

export interface TowerWorker {
  id: string;
  owner: 0 | 1;
  row: number;
  col: number;
}

export interface TowerClimbPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  side: 0 | 1;
}

export type TowerClimbSubPhase = 'place' | 'move' | 'build';

export interface TowerClimbInternalState {
  rules: TowerClimbRules;
  players: [TowerClimbPlayerState, TowerClimbPlayerState];
  heights: number[][]; // 5x5, 0..4 (4 = dome)
  workers: TowerWorker[];
  turnIndex: 0 | 1;
  subPhase: TowerClimbSubPhase;
  movedWorkerId: string | null;
  moveCount: number;
  lastCoord: TowerCoord | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface TowerClimbClientState extends TowerClimbInternalState {
  myId: string;
  validMovesByWorker: Record<string, TowerCoord[]>;
  validBuilds: TowerCoord[];
}

const BOARD_SIZE = 5;

const ALL_8_DIRS: readonly [number, number][] = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];

function isValidCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < BOARD_SIZE;
}

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

function hasWorkerAt(workers: TowerWorker[], r: number, c: number): boolean {
  return workers.some((w) => w.row === r && w.col === c);
}

export function getValidWorkerMoves(
  heights: number[][],
  workers: TowerWorker[],
  worker: TowerWorker
): TowerCoord[] {
  const fromH = heights[worker.row][worker.col];
  const res: TowerCoord[] = [];
  for (const [dr, dc] of ALL_8_DIRS) {
    const nr = worker.row + dr;
    const nc = worker.col + dc;
    if (!inBounds(nr, nc)) continue;
    if (hasWorkerAt(workers, nr, nc)) continue;
    const toH = heights[nr][nc];
    if (toH >= 4) continue;
    if (toH <= fromH + 1) {
      res.push({ row: nr, col: nc });
    }
  }
  return res;
}

export function getValidBuilds(
  heights: number[][],
  workers: TowerWorker[],
  worker: TowerWorker,
  enableDome: boolean
): TowerCoord[] {
  const maxBuildable = enableDome ? 4 : 3;
  const res: TowerCoord[] = [];
  for (const [dr, dc] of ALL_8_DIRS) {
    const nr = worker.row + dr;
    const nc = worker.col + dc;
    if (!inBounds(nr, nc)) continue;
    if (hasWorkerAt(workers, nr, nc)) continue;
    if (heights[nr][nc] < maxBuildable) {
      res.push({ row: nr, col: nc });
    }
  }
  return res;
}

function hasAnyLegalMove(
  heights: number[][],
  workers: TowerWorker[],
  side: 0 | 1
): boolean {
  for (const w of workers) {
    if (w.owner !== side) continue;
    if (getValidWorkerMoves(heights, workers, w).length > 0) {
      return true;
    }
  }
  return false;
}

export function initTowerClimb(
  playersInfo: PlayerInfo[],
  rules: TowerClimbRules
): TowerClimbInternalState {
  const p0 = playersInfo[0] ?? {
    id: 'p0',
    name: 'プレイヤー1',
    isHost: true,
    isBot: false,
    connected: true,
  };
  const p1 = playersInfo[1] ?? {
    id: 'bot-1',
    name: 'CPU',
    isHost: false,
    isBot: true,
    connected: true,
  };

  const heights = Array.from({ length: BOARD_SIZE }, () =>
    Array<number>(BOARD_SIZE).fill(0)
  );

  return {
    rules: { enableDome: rules.enableDome ?? true },
    players: [
      { id: p0.id, name: p0.name, isBot: p0.isBot, side: 0 },
      { id: p1.id, name: p1.name, isBot: p1.isBot, side: 1 },
    ],
    heights,
    workers: [],
    turnIndex: 0,
    subPhase: 'place',
    movedWorkerId: null,
    moveCount: 0,
    lastCoord: null,
    winnerId: null,
    phase: 'playing',
    lastLog: `${p0.name} が1体目のワーカーを配置してください`,
  };
}

export function applyTowerClimbAction(
  state: TowerClimbInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: TowerClimbInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: '対局はすでに終了しています' };
  }

  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたの手番ではありません' };
  }

  const side = current.side;
  const oppSide: 0 | 1 = side === 0 ? 1 : 0;
  const opponent = state.players[oppSide];

  // 1. 初期配置フェーズ
  if (state.subPhase === 'place') {
    if (action.type !== 'placeWorker') {
      return { state, error: 'ワーカーを配置するフェーズです' };
    }
    const payload = action.payload as { row?: unknown; col?: unknown } | undefined;
    if (!payload || !isValidCoord(payload.row) || !isValidCoord(payload.col)) {
      return { state, error: '配置座標が不正です' };
    }
    const { row, col } = payload;
    if (hasWorkerAt(state.workers, row, col)) {
      return { state, error: 'そのマスにはすでにワーカーがいます' };
    }

    const myCount = state.workers.filter((w) => w.owner === side).length;
    const newWorker: TowerWorker = {
      id: `p${side}-w${myCount}`,
      owner: side,
      row,
      col,
    };
    const nextWorkers = [...state.workers, newWorker];

    if (nextWorkers.length >= 4) {
      return {
        state: {
          ...state,
          workers: nextWorkers,
          turnIndex: 0,
          subPhase: 'move',
          movedWorkerId: null,
          lastCoord: { row, col },
          lastLog: `全員の配置が完了！ ${state.players[0].name} がワーカーを移動してください`,
        },
      };
    }

    const nextTurn: 0 | 1 = oppSide;
    const nextPlayer = state.players[nextTurn];
    const nextNum = nextWorkers.filter((w) => w.owner === nextTurn).length + 1;

    return {
      state: {
        ...state,
        workers: nextWorkers,
        turnIndex: nextTurn,
        lastCoord: { row, col },
        lastLog: `${current.name} が配置完了 → ${nextPlayer.name} の${nextNum}体目を配置`,
      },
    };
  }

  // 2. 移動フェーズ
  if (state.subPhase === 'move') {
    if (action.type !== 'moveWorker') {
      return { state, error: 'ワーカーを移動するフェーズです' };
    }
    const payload = action.payload as
      | { workerId?: unknown; toRow?: unknown; toCol?: unknown }
      | undefined;
    if (
      !payload ||
      typeof payload.workerId !== 'string' ||
      !isValidCoord(payload.toRow) ||
      !isValidCoord(payload.toCol)
    ) {
      return { state, error: '移動パラメータが不正です' };
    }

    const worker = state.workers.find((w) => w.id === payload.workerId);
    if (!worker || worker.owner !== side) {
      return { state, error: '自分のワーカーを選択してください' };
    }

    const legalMoves = getValidWorkerMoves(state.heights, state.workers, worker);
    if (!legalMoves.some((m) => m.row === payload.toRow && m.col === payload.toCol)) {
      return { state, error: 'そのマスへは移動できません' };
    }

    const nextWorkers = state.workers.map((w) =>
      w.id === worker.id ? { ...w, row: payload.toRow as number, col: payload.toCol as number } : { ...w }
    );
    const movedWorker = nextWorkers.find((w) => w.id === worker.id)!;

    // 3段目に到達したら即勝利！
    if (state.heights[movedWorker.row][movedWorker.col] === 3) {
      return {
        state: {
          ...state,
          workers: nextWorkers,
          moveCount: state.moveCount + 1,
          movedWorkerId: null,
          lastCoord: { row: movedWorker.row, col: movedWorker.col },
          winnerId: current.id,
          phase: 'finished',
          lastLog: `${current.name} が3段目の頂上に到達して勝利！`,
        },
      };
    }

    // 移動後に建築できるマスが1つもない場合は手詰まり敗北
    const builds = getValidBuilds(
      state.heights,
      nextWorkers,
      movedWorker,
      state.rules.enableDome
    );
    if (builds.length === 0) {
      return {
        state: {
          ...state,
          workers: nextWorkers,
          moveCount: state.moveCount + 1,
          movedWorkerId: null,
          lastCoord: { row: movedWorker.row, col: movedWorker.col },
          winnerId: opponent.id,
          phase: 'finished',
          lastLog: `${current.name} は建築できるマスがなく手詰まり！ ${opponent.name} の勝利！`,
        },
      };
    }

    return {
      state: {
        ...state,
        workers: nextWorkers,
        subPhase: 'build',
        movedWorkerId: movedWorker.id,
        lastCoord: { row: movedWorker.row, col: movedWorker.col },
        lastLog: `${current.name} が移動完了 → 周囲のマスに1段建築してください`,
      },
    };
  }

  // 3. 建築フェーズ
  if (state.subPhase === 'build') {
    if (action.type !== 'build') {
      return { state, error: '建築するフェーズです' };
    }
    const payload = action.payload as { row?: unknown; col?: unknown } | undefined;
    if (!payload || !isValidCoord(payload.row) || !isValidCoord(payload.col)) {
      return { state, error: '建築座標が不正です' };
    }
    const movedWorker = state.workers.find((w) => w.id === state.movedWorkerId);
    if (!movedWorker || movedWorker.owner !== side) {
      return { state, error: '建築元のワーカーが見つかりません' };
    }

    const legalBuilds = getValidBuilds(
      state.heights,
      state.workers,
      movedWorker,
      state.rules.enableDome
    );
    if (!legalBuilds.some((b) => b.row === payload.row && b.col === payload.col)) {
      return { state, error: 'そのマスには建築できません' };
    }

    const nextHeights = state.heights.map((r) => [...r]);
    nextHeights[payload.row][payload.col] += 1;
    const builtH = nextHeights[payload.row][payload.col];

    // 次の手番プレイヤー（相手）に合法移動が1つもなければ手詰まり勝利！
    if (!hasAnyLegalMove(nextHeights, state.workers, oppSide)) {
      return {
        state: {
          ...state,
          heights: nextHeights,
          turnIndex: oppSide,
          subPhase: 'move',
          movedWorkerId: null,
          moveCount: state.moveCount + 1,
          lastCoord: { row: payload.row, col: payload.col },
          winnerId: current.id,
          phase: 'finished',
          lastLog: `${opponent.name} が移動できず手詰まり！ ${current.name} の勝利！`,
        },
      };
    }

    const builtLabel = builtH === 4 ? 'ドームで封鎖' : `${builtH}段目を建築`;
    return {
      state: {
        ...state,
        heights: nextHeights,
        turnIndex: oppSide,
        subPhase: 'move',
        movedWorkerId: null,
        moveCount: state.moveCount + 1,
        lastCoord: { row: payload.row, col: payload.col },
        lastLog: `${current.name} が${builtLabel}しました`,
      },
    };
  }

  return { state, error: '不正なフェーズです' };
}

export function sanitizeTowerClimbState(
  state: TowerClimbInternalState,
  playerId: string
): TowerClimbClientState {
  const current = state.players[state.turnIndex];
  const isTurnPlayer = state.phase === 'playing' && current.id === playerId;

  const validMovesByWorker: Record<string, TowerCoord[]> = {};
  let validBuilds: TowerCoord[] = [];

  if (isTurnPlayer && state.subPhase === 'move') {
    for (const w of state.workers) {
      if (w.owner === current.side) {
        validMovesByWorker[w.id] = getValidWorkerMoves(state.heights, state.workers, w);
      }
    }
  } else if (isTurnPlayer && state.subPhase === 'build' && state.movedWorkerId) {
    const moved = state.workers.find((w) => w.id === state.movedWorkerId);
    if (moved) {
      validBuilds = getValidBuilds(
        state.heights,
        state.workers,
        moved,
        state.rules.enableDome
      );
    }
  }

  return {
    ...state,
    myId: playerId,
    validMovesByWorker,
    validBuilds,
  };
}

function isAdjacent(r1: number, c1: number, r2: number, c2: number): boolean {
  return Math.abs(r1 - r2) <= 1 && Math.abs(c1 - c2) <= 1 && !(r1 === r2 && c1 === c2);
}

function canOppWinNextTurn(
  heights: number[][],
  workers: TowerWorker[],
  oppSide: 0 | 1
): boolean {
  for (const w of workers) {
    if (w.owner !== oppSide) continue;
    if (heights[w.row][w.col] !== 2) continue;
    const moves = getValidWorkerMoves(heights, workers, w);
    if (moves.some((m) => heights[m.row][m.col] === 3)) {
      return true;
    }
  }
  return false;
}

function countBits(mask: number): number {
  let c = 0;
  let m = mask;
  while (m !== 0) {
    m &= m - 1;
    c++;
  }
  return c;
}

/**
 * 盤面評価（高さ合計・機動力・中央制御・strongest向け2ワーカーL3フォーク評価）
 */
function evaluateTowerBoard(
  heights: number[][],
  workers: TowerWorker[],
  botSide: 0 | 1,
  includeFork: boolean
): number {
  let score = 0;
  let myTotalH = 0;
  let oppTotalH = 0;
  let myMob = 0;
  let oppMob = 0;
  let myL3TargetsMask = 0;
  let oppL3TargetsMask = 0;
  let myL3Workers = 0;
  let oppL3Workers = 0;
  let myL2Count = 0;
  let oppL2Count = 0;

  for (let i = 0; i < workers.length; i++) {
    const w = workers[i];
    const h = heights[w.row][w.col];
    const moves = getValidWorkerMoves(heights, workers, w);
    const mob = moves.length;
    const isMine = w.owner === botSide;
    const sign = isMine ? 1 : -1;

    if (isMine) {
      myTotalH += h;
      myMob += mob;
      if (h === 2) myL2Count++;
    } else {
      oppTotalH += h;
      oppMob += mob;
      if (h === 2) oppL2Count++;
    }

    const heightVal = h === 2 ? 58 : h === 1 ? 22 : 0;
    const mobVal = mob === 0 ? -26 : mob * 3.5;
    const centerVal = (4 - (Math.abs(w.row - 2) + Math.abs(w.col - 2))) * 2.5;
    score += sign * (heightVal + mobVal + centerVal);

    let hasClimbTo2 = false;
    let hasL3Threat = false;
    for (let j = 0; j < moves.length; j++) {
      const m = moves[j];
      const mh = heights[m.row][m.col];
      if (h === 1 && mh === 2) hasClimbTo2 = true;
      if (h === 2 && mh === 3) {
        hasL3Threat = true;
        const bit = 1 << (m.row * BOARD_SIZE + m.col);
        if (isMine) myL3TargetsMask |= bit;
        else oppL3TargetsMask |= bit;
      }
    }
    if (hasClimbTo2) score += sign * 14;
    if (hasL3Threat) {
      score += sign * 38;
      if (isMine) myL3Workers++;
      else oppL3Workers++;
    }
  }

  score += (myTotalH - oppTotalH) * 20 + (myMob - oppMob) * 2.5;

  if (includeFork) {
    const myForks = countBits(myL3TargetsMask);
    const oppForks = countBits(oppL3TargetsMask);
    if (myForks >= 2) {
      score += 220 + (myL3Workers >= 2 ? 70 : 0);
    }
    if (oppForks >= 2) {
      score -= 260 + (oppL3Workers >= 2 ? 80 : 0);
    }
    if (myL2Count >= 2) score += 28;
    if (oppL2Count >= 2) score -= 28;
  }

  return score;
}

/**
 * strongest用: 自分の手番終了後（move+build後）に対する相手の最善 (move+build) 応手を
 * in-place 変更＆巻き戻し＋アルファベータ枝刈りで高速探索する。
 */
function evaluateOppBestReply(
  heights: number[][],
  workers: TowerWorker[],
  botSide: 0 | 1,
  enableDome: boolean,
  alpha: number,
  deadline: number
): number {
  const oppSide: 0 | 1 = botSide === 0 ? 1 : 0;
  const oppMoves: { wIdx: number; toRow: number; toCol: number; toH: number }[] = [];

  for (let i = 0; i < workers.length; i++) {
    const w = workers[i];
    if (w.owner !== oppSide) continue;
    const moves = getValidWorkerMoves(heights, workers, w);
    for (let j = 0; j < moves.length; j++) {
      const m = moves[j];
      const toH = heights[m.row][m.col];
      if (toH === 3) {
        // 相手が即3段目勝利
        return -50000;
      }
      oppMoves.push({ wIdx: i, toRow: m.row, toCol: m.col, toH });
    }
  }

  if (oppMoves.length === 0) {
    // 相手が手詰まりでBot勝利
    return 50000;
  }

  // 高い段へ登る手から優先評価して枝刈りを加速
  oppMoves.sort((a, b) => b.toH - a.toH);

  let minVal = Infinity;

  for (let i = 0; i < oppMoves.length; i++) {
    if (i > 0 && performance.now() >= deadline) break;

    const om = oppMoves[i];
    const w = workers[om.wIdx];
    const origR = w.row;
    const origC = w.col;
    w.row = om.toRow;
    w.col = om.toCol;

    const builds = getValidBuilds(heights, workers, w, enableDome);
    if (builds.length > 0) {
      // ドーム封鎖や高段建築を優先して探索
      builds.sort((a, b) => heights[b.row][b.col] - heights[a.row][a.col]);

      for (let j = 0; j < builds.length; j++) {
        const b = builds[j];
        heights[b.row][b.col] += 1;

        let val: number;
        if (!hasAnyLegalMove(heights, workers, botSide)) {
          val = -50000;
        } else if (canOppWinNextTurn(heights, workers, botSide)) {
          val = 22000;
        } else {
          val = evaluateTowerBoard(heights, workers, botSide, true);
        }

        heights[b.row][b.col] -= 1;

        if (val < minVal) minVal = val;
        if (minVal <= alpha) {
          w.row = origR;
          w.col = origC;
          return minVal;
        }
      }
    }

    w.row = origR;
    w.col = origC;
  }

  // 全移動先で建築不可だった場合は相手の手詰まり負け
  return minVal === Infinity ? 50000 : minVal;
}

export function computeTowerClimbBotAction(
  state: TowerClimbInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const bot = state.players[state.turnIndex];
  if (!bot.isBot) return null;

  const botSide = bot.side;
  const oppSide: 0 | 1 = botSide === 0 ? 1 : 0;

  // 1. 初期配置フェーズ
  if (state.subPhase === 'place') {
    const myExisting = state.workers.filter((w) => w.owner === botSide);
    const oppExisting = state.workers.filter((w) => w.owner === oppSide);
    const candidates: { move: TowerCoord; score: number }[] = [];

    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        if (hasWorkerAt(state.workers, r, c)) continue;
        const centerDist = Math.abs(r - 2) + Math.abs(c - 2);
        let score = 10 - centerDist * 2.5;

        if (difficulty !== 'normal') {
          // 中央3x3リングを高評価
          const inInnerRing = r >= 1 && r <= 3 && c >= 1 && c <= 3;
          if (inInnerRing) score += 8;
          if (r === 2 && c === 2) score += 4;

          // 2体目は1体目と中央域で対角・分散配置して盤面制圧力を高める
          if (myExisting.length > 0) {
            const first = myExisting[0];
            const dist = Math.abs(r - first.row) + Math.abs(c - first.col);
            const cheb = Math.max(Math.abs(r - first.row), Math.abs(c - first.col));
            if (difficulty === 'strongest') {
              if (cheb === 2) score += 10;
              else if (dist >= 2 && dist <= 3) score += 6;
              else if (cheb <= 1) score -= 8;
              // 相手ワーカーの近くで圧力をかける配置に微ボーナス
              for (const ow of oppExisting) {
                const od = Math.max(Math.abs(r - ow.row), Math.abs(c - ow.col));
                if (od === 1) score += 3;
              }
            } else if (dist >= 2 && dist <= 3) {
              score += 4;
            }
          }
        }

        candidates.push({ move: { row: r, col: c }, score });
      }
    }

    const pick = pickScoredMove(candidates, difficulty, {
      normalNoise: 4,
      strongNoise: 1.5,
      strongTopK: 3,
    });
    if (!pick) return null;
    return { type: 'placeWorker', payload: { row: pick.row, col: pick.col } };
  }

  // 2. 移動フェーズ
  if (state.subPhase === 'move') {
    const myWorkers = state.workers.filter((w) => w.owner === botSide);

    // 全難易度共通: 即勝利チェック（高さ3へ登る）
    for (const w of myWorkers) {
      const moves = getValidWorkerMoves(state.heights, state.workers, w);
      for (const m of moves) {
        if (state.heights[m.row][m.col] === 3) {
          return {
            type: 'moveWorker',
            payload: { workerId: w.id, toRow: m.row, toCol: m.col },
          };
        }
      }
    }

    // normal: 相手の即勝ち先読みをスキップし、基本評価 + pickScoredMove ノイズ
    if (difficulty === 'normal') {
      const candidates: {
        move: { workerId: string; toRow: number; toCol: number };
        score: number;
      }[] = [];

      for (const w of myWorkers) {
        const moves = getValidWorkerMoves(state.heights, state.workers, w);
        for (const m of moves) {
          const nextWorkers = state.workers.map((x) =>
            x.id === w.id ? { ...x, row: m.row, col: m.col } : x
          );
          const movedW = nextWorkers.find((x) => x.id === w.id)!;
          const builds = getValidBuilds(
            state.heights,
            nextWorkers,
            movedW,
            state.rules.enableDome
          );
          if (builds.length === 0) continue;

          const fromH = state.heights[w.row][w.col];
          const toH = state.heights[m.row][m.col];
          let buildHint = 0;
          for (const b of builds) {
            if (toH === 2 && state.heights[b.row][b.col] === 2) {
              buildHint = Math.max(buildHint, 35);
            }
          }
          const centerBonus = (4 - (Math.abs(m.row - 2) + Math.abs(m.col - 2))) * 2;
          const heightScore = toH * 28 + (toH > fromH ? 14 : 0);
          candidates.push({
            move: { workerId: w.id, toRow: m.row, toCol: m.col },
            score: heightScore + centerBonus + buildHint,
          });
        }
      }

      const pick = pickScoredMove(candidates, 'normal');
      if (pick) return { type: 'moveWorker', payload: pick };
      for (const w of myWorkers) {
        const moves = getValidWorkerMoves(state.heights, state.workers, w);
        if (moves.length > 0) {
          return { type: 'moveWorker', payload: { workerId: w.id, toRow: moves[0].row, toCol: moves[0].col } };
        }
      }
      return null;
    }

    // strong: 1ターン先読み (move+build) + 機動力＆総高度評価
    if (difficulty === 'strong') {
      const workH = state.heights.map((row) => [...row]);
      const workW = state.workers.map((w) => ({ ...w }));
      const candidates: {
        move: { workerId: string; toRow: number; toCol: number };
        score: number;
      }[] = [];

      for (let i = 0; i < workW.length; i++) {
        const w = workW[i];
        if (w.owner !== botSide) continue;
        const moves = getValidWorkerMoves(workH, workW, w);
        const origR = w.row;
        const origC = w.col;
        const fromH = workH[origR][origC];

        for (const m of moves) {
          w.row = m.row;
          w.col = m.col;
          const builds = getValidBuilds(workH, workW, w, state.rules.enableDome);
          if (builds.length > 0) {
            const toH = workH[m.row][m.col];
            let bestTurnScore = -Infinity;

            for (const b of builds) {
              workH[b.row][b.col] += 1;
              let bScore = evaluateTowerBoard(workH, workW, botSide, false);
              if (!hasAnyLegalMove(workH, workW, oppSide)) {
                bScore += 5000;
              }
              if (canOppWinNextTurn(workH, workW, oppSide)) {
                bScore -= 2500;
              }
              if (toH === 2 && workH[b.row][b.col] === 3) {
                bScore += 40;
              }
              workH[b.row][b.col] -= 1;

              if (bScore > bestTurnScore) bestTurnScore = bScore;
            }

            const climbBonus = toH > fromH ? 12 : 0;
            candidates.push({
              move: { workerId: w.id, toRow: m.row, toCol: m.col },
              score: bestTurnScore + climbBonus,
            });
          }
          w.row = origR;
          w.col = origC;
        }
      }

      const pick = pickScoredMove(candidates, 'strong', {
        strongNoise: 4,
        strongTopK: 2,
      });
      if (pick) return { type: 'moveWorker', payload: pick };
      for (const w of myWorkers) {
        const moves = getValidWorkerMoves(state.heights, state.workers, w);
        if (moves.length > 0) {
          return { type: 'moveWorker', payload: { workerId: w.id, toRow: moves[0].row, toCol: moves[0].col } };
        }
      }
      return null;
    }

    // strongest: 2ターン高速in-place探索 (自move+build -> 相手最善move+build, ~95ms予算)
    const workH = state.heights.map((row) => [...row]);
    const workW = state.workers.map((w) => ({ ...w }));
    const deadline = performance.now() + 95;

    interface FullTurnCandidate {
      wIdx: number;
      workerId: string;
      toRow: number;
      toCol: number;
      buildRow: number;
      buildCol: number;
      preScore: number;
    }

    const fullTurns: FullTurnCandidate[] = [];

    for (let i = 0; i < workW.length; i++) {
      const w = workW[i];
      if (w.owner !== botSide) continue;
      const moves = getValidWorkerMoves(workH, workW, w);
      const origR = w.row;
      const origC = w.col;

      for (const m of moves) {
        w.row = m.row;
        w.col = m.col;
        const builds = getValidBuilds(workH, workW, w, state.rules.enableDome);

        for (const b of builds) {
          workH[b.row][b.col] += 1;

          // 相手を手詰まりにできる即勝ち手順があれば即決
          if (!hasAnyLegalMove(workH, workW, oppSide)) {
            return {
              type: 'moveWorker',
              payload: { workerId: w.id, toRow: m.row, toCol: m.col },
            };
          }

          const preScore = canOppWinNextTurn(workH, workW, oppSide)
            ? -40000
            : evaluateTowerBoard(workH, workW, botSide, true);

          workH[b.row][b.col] -= 1;

          fullTurns.push({
            wIdx: i,
            workerId: w.id,
            toRow: m.row,
            toCol: m.col,
            buildRow: b.row,
            buildCol: b.col,
            preScore,
          });
        }

        w.row = origR;
        w.col = origC;
      }
    }

    if (fullTurns.length === 0) {
      for (const w of myWorkers) {
        const moves = getValidWorkerMoves(state.heights, state.workers, w);
        if (moves.length > 0) {
          return { type: 'moveWorker', payload: { workerId: w.id, toRow: moves[0].row, toCol: moves[0].col } };
        }
      }
      return null;
    }

    fullTurns.sort((a, b) => b.preScore - a.preScore);

    let bestMove: { workerId: string; toRow: number; toCol: number } = {
      workerId: fullTurns[0].workerId,
      toRow: fullTurns[0].toRow,
      toCol: fullTurns[0].toCol,
    };
    let alpha = -Infinity;

    for (let i = 0; i < fullTurns.length; i++) {
      if (i > 0 && performance.now() >= deadline) break;
      const ft = fullTurns[i];
      // 既に安全手が見つかっていて相手即勝ちの手しかないなら打ち切り
      if (ft.preScore <= -35000 && alpha > -35000) break;

      const w = workW[ft.wIdx];
      const origR = w.row;
      const origC = w.col;
      w.row = ft.toRow;
      w.col = ft.toCol;
      workH[ft.buildRow][ft.buildCol] += 1;

      const val = evaluateOppBestReply(
        workH,
        workW,
        botSide,
        state.rules.enableDome,
        alpha,
        deadline
      );

      workH[ft.buildRow][ft.buildCol] -= 1;
      w.row = origR;
      w.col = origC;

      if (val > alpha) {
        alpha = val;
        bestMove = { workerId: ft.workerId, toRow: ft.toRow, toCol: ft.toCol };
        if (alpha >= 45000) break;
      }
    }

    return { type: 'moveWorker', payload: bestMove };
  }

  // 3. 建築フェーズ
  if (state.subPhase === 'build' && state.movedWorkerId) {
    const moved = state.workers.find((w) => w.id === state.movedWorkerId);
    if (!moved) return null;
    const builds = getValidBuilds(
      state.heights,
      state.workers,
      moved,
      state.rules.enableDome
    );
    if (builds.length === 0) return null;

    // strongest: 2ターン探索（この建築に対する相手の最善move+build応手を高速in-place評価）
    if (difficulty === 'strongest') {
      const workH = state.heights.map((row) => [...row]);
      const workW = state.workers.map((w) => ({ ...w }));
      const deadline = performance.now() + 95;

      const orderedBuilds = builds.map((b) => {
        workH[b.row][b.col] += 1;
        const trapsOpp = !hasAnyLegalMove(workH, workW, oppSide);
        const pre = trapsOpp
          ? 100000
          : canOppWinNextTurn(workH, workW, oppSide)
            ? -40000
            : evaluateTowerBoard(workH, workW, botSide, true);
        workH[b.row][b.col] -= 1;
        return { b, pre, trapsOpp };
      });

      const trapWin = orderedBuilds.find((x) => x.trapsOpp);
      if (trapWin) {
        return { type: 'build', payload: { row: trapWin.b.row, col: trapWin.b.col } };
      }

      orderedBuilds.sort((a, b) => b.pre - a.pre);
      let bestBuild = orderedBuilds[0].b;
      let alpha = -Infinity;

      for (let i = 0; i < orderedBuilds.length; i++) {
        if (i > 0 && performance.now() >= deadline) break;
        const b = orderedBuilds[i].b;
        workH[b.row][b.col] += 1;
        const val = evaluateOppBestReply(
          workH,
          workW,
          botSide,
          state.rules.enableDome,
          alpha,
          deadline
        );
        workH[b.row][b.col] -= 1;

        if (val > alpha) {
          alpha = val;
          bestBuild = b;
          if (alpha >= 45000) break;
        }
      }

      return { type: 'build', payload: { row: bestBuild.row, col: bestBuild.col } };
    }

    const oppWorkers = state.workers.filter((w) => w.owner === oppSide);
    const myWorkers = state.workers.filter((w) => w.owner === botSide);
    const scoredBuilds: { move: TowerCoord; score: number }[] = [];

    for (const b of builds) {
      const nextH = state.heights.map((row) => [...row]);
      const prevLevel = nextH[b.row][b.col];
      nextH[b.row][b.col] = prevLevel + 1;
      const newLevel = nextH[b.row][b.col];

      // 相手を手詰まりにできるなら最優先
      if (!hasAnyLegalMove(nextH, state.workers, oppSide)) {
        return { type: 'build', payload: { row: b.row, col: b.col } };
      }

      let score =
        difficulty === 'strong' ? evaluateTowerBoard(nextH, state.workers, botSide, false) : 0;

      // 建築後に相手が次ターン即勝利できる状態なら大減点
      if (canOppWinNextTurn(nextH, state.workers, oppSide)) {
        score -= difficulty === 'normal' ? 1200 : 3000;
      }

      // 相手が高さ2で隣接している3段目にドームを置く（封鎖）のは最高の一手
      if (newLevel === 4) {
        const oppThreatened = oppWorkers.some(
          (ow) => state.heights[ow.row][ow.col] === 2 && isAdjacent(ow.row, ow.col, b.row, b.col)
        );
        score += oppThreatened ? 500 : 10;
      } else if (newLevel === 3) {
        const myAdj2 = myWorkers.some(
          (mw) => state.heights[mw.row][mw.col] === 2 && isAdjacent(mw.row, mw.col, b.row, b.col)
        );
        const oppAdj2 = oppWorkers.some(
          (ow) => state.heights[ow.row][ow.col] === 2 && isAdjacent(ow.row, ow.col, b.row, b.col)
        );
        if (myAdj2 && !oppAdj2) score += 90;
        if (oppAdj2) score -= 400;
      } else if (newLevel === 2) {
        const myAdj12 = myWorkers.some(
          (mw) => state.heights[mw.row][mw.col] >= 1 && isAdjacent(mw.row, mw.col, b.row, b.col)
        );
        score += myAdj12 ? 32 : 8;
      } else {
        score += 12;
      }

      score += (4 - (Math.abs(b.row - 2) + Math.abs(b.col - 2))) * 2;
      scoredBuilds.push({ move: b, score });
    }

    const pick =
      pickScoredMove(scoredBuilds, difficulty, {
        strongNoise: 3,
        strongTopK: 2,
      }) ?? builds[0];
    return { type: 'build', payload: { row: pick.row, col: pick.col } };
  }

  return null;
}
