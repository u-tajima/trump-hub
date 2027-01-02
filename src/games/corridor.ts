import type { CorridorRules, CpuDifficulty, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export interface CorridorCoord {
  row: number;
  col: number;
}

export type CorridorSide = 0 | 1 | 2 | 3; // 0:下→上, 1:上→下, 2:左→右, 3:右→左
export type CorridorGoalMode = 'classic' | 'crown';

export interface CorridorPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  side: CorridorSide;
  pos: CorridorCoord;
  wallsLeft: number;
}

export type CorridorLastAction =
  | { kind: 'move'; side: CorridorSide; from: CorridorCoord; to: CorridorCoord }
  | { kind: 'wall'; side: CorridorSide; orientation: 'h' | 'v'; row: number; col: number };

export interface CorridorInternalState {
  rules: CorridorRules;
  boardSize: 7 | 9;
  goalMode: CorridorGoalMode;
  players: CorridorPlayerState[];
  hWalls: boolean[][]; // (N-1) x (N-1)
  vWalls: boolean[][]; // (N-1) x (N-1)
  turnIndex: number;
  moveCount: number;
  lastAction: CorridorLastAction | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface CorridorClientState extends CorridorInternalState {
  myId: string;
  validMoves: CorridorCoord[];
  validHWalls: CorridorCoord[];
  validVWalls: CorridorCoord[];
}

const ORTHO_DIRS: readonly [number, number][] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

function inBoard(n: number, r: number, c: number): boolean {
  return r >= 0 && r < n && c >= 0 && c < n;
}

function isValidInt(v: unknown, min: number, maxExclusive: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v < maxExclusive;
}

export function isCorridorGoalCell(
  n: number,
  goalMode: CorridorGoalMode,
  side: CorridorSide,
  pos: CorridorCoord
): boolean {
  if (goalMode === 'crown') {
    const mid = Math.floor(n / 2);
    return pos.row === mid && pos.col === mid;
  }
  if (side === 0) return pos.row === 0;
  if (side === 1) return pos.row === n - 1;
  if (side === 2) return pos.col === n - 1;
  return pos.col === 0;
}

/**
 * 隣接する2マス (r1,c1) - (r2,c2) の間に壁があるか判定
 */
export function isBlockedByWall(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  r1: number,
  c1: number,
  r2: number,
  c2: number
): boolean {
  const dr = r2 - r1;
  const dc = c2 - c1;
  if (Math.abs(dr) + Math.abs(dc) !== 1) return true;

  const wallN = n - 1;
  if (dr === 1) {
    return (c1 < wallN && hWalls[r1][c1]) || (c1 > 0 && hWalls[r1][c1 - 1]);
  }
  if (dr === -1) {
    return (c1 < wallN && hWalls[r2][c1]) || (c1 > 0 && hWalls[r2][c1 - 1]);
  }
  if (dc === 1) {
    return (r1 < wallN && vWalls[r1][c1]) || (r1 > 0 && vWalls[r1 - 1][c1]);
  }
  return (r1 < wallN && vWalls[r1][c2]) || (r1 > 0 && vWalls[r1 - 1][c2]);
}

/**
 * 駒の合法移動先を列挙（2〜4人対応：対面ストレートジャンプ＆壁/盤端/他駒時の斜め回避ジャンプ）
 */
export function getValidPawnMoves(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  myPos: CorridorCoord,
  otherPositions: CorridorCoord[]
): CorridorCoord[] {
  const occupied = new Set<string>(otherPositions.map((p) => `${p.row},${p.col}`));
  const moves: CorridorCoord[] = [];
  const seen = new Set<string>();
  const add = (r: number, c: number) => {
    const key = `${r},${c}`;
    if (!seen.has(key) && !occupied.has(key)) {
      seen.add(key);
      moves.push({ row: r, col: c });
    }
  };

  for (const [dr, dc] of ORTHO_DIRS) {
    const nr = myPos.row + dr;
    const nc = myPos.col + dc;
    if (!inBoard(n, nr, nc)) continue;
    if (isBlockedByWall(n, hWalls, vWalls, myPos.row, myPos.col, nr, nc)) continue;

    if (!occupied.has(`${nr},${nc}`)) {
      add(nr, nc);
      continue;
    }

    // 他プレイヤーの駒と隣接：奥が空いていて壁がなければストレートジャンプ
    const jr = nr + dr;
    const jc = nc + dc;
    if (
      inBoard(n, jr, jc) &&
      !occupied.has(`${jr},${jc}`) &&
      !isBlockedByWall(n, hWalls, vWalls, nr, nc, jr, jc)
    ) {
      add(jr, jc);
    } else {
      // 奥が盤外・壁・別の他プレイヤー駒なら左右（直交方向）へ斜め回避ジャンプ
      const sideDirs: [number, number][] =
        dr !== 0
          ? [
              [0, -1],
              [0, 1],
            ]
          : [
              [-1, 0],
              [1, 0],
            ];
      for (const [sdr, sdc] of sideDirs) {
        const sr = nr + sdr;
        const sc = nc + sdc;
        if (
          inBoard(n, sr, sc) &&
          !occupied.has(`${sr},${sc}`) &&
          !isBlockedByWall(n, hWalls, vWalls, nr, nc, sr, sc)
        ) {
          add(sr, sc);
        }
      }
    }
  }

  return moves;
}

/**
 * BFS で指定位置からゴール（対辺または中央王冠マス）までの最短歩数を計算（到達不能なら null）
 */
export function shortestPathToGoal(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  start: CorridorCoord,
  goalMode: CorridorGoalMode,
  side: CorridorSide
): number | null {
  if (isCorridorGoalCell(n, goalMode, side, start)) return 0;

  const visited = new Uint8Array(n * n);
  const queueR = new Int8Array(n * n);
  const queueC = new Int8Array(n * n);
  const queueD = new Int16Array(n * n);

  let head = 0;
  let tail = 0;
  visited[start.row * n + start.col] = 1;
  queueR[tail] = start.row;
  queueC[tail] = start.col;
  queueD[tail] = 0;
  tail++;

  while (head < tail) {
    const r = queueR[head];
    const c = queueC[head];
    const d = queueD[head];
    head++;

    for (const [dr, dc] of ORTHO_DIRS) {
      const nr = r + dr;
      const nc = c + dc;
      if (!inBoard(n, nr, nc)) continue;
      const idx = nr * n + nc;
      if (visited[idx]) continue;
      if (isBlockedByWall(n, hWalls, vWalls, r, c, nr, nc)) continue;
      if (isCorridorGoalCell(n, goalMode, side, { row: nr, col: nc })) return d + 1;
      visited[idx] = 1;
      queueR[tail] = nr;
      queueC[tail] = nc;
      queueD[tail] = d + 1;
      tail++;
    }
  }

  return null;
}

/**
 * 壁が幾何学的＆全プレイヤーBFS完全封鎖禁止ルールを満たすか判定
 */
export function canPlaceWall(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  players: Pick<CorridorPlayerState, 'pos' | 'side'>[],
  goalMode: CorridorGoalMode,
  orientation: 'h' | 'v',
  row: number,
  col: number
): boolean {
  const wallN = n - 1;
  if (row < 0 || row >= wallN || col < 0 || col >= wallN) return false;

  if (orientation === 'h') {
    if (hWalls[row][col] || vWalls[row][col]) return false;
    if (col > 0 && hWalls[row][col - 1]) return false;
    if (col < wallN - 1 && hWalls[row][col + 1]) return false;

    hWalls[row][col] = true;
    const ok = players.every(
      (p) => shortestPathToGoal(n, hWalls, vWalls, p.pos, goalMode, p.side) !== null
    );
    hWalls[row][col] = false;
    return ok;
  } else {
    if (vWalls[row][col] || hWalls[row][col]) return false;
    if (row > 0 && vWalls[row - 1][col]) return false;
    if (row < wallN - 1 && vWalls[row + 1][col]) return false;

    vWalls[row][col] = true;
    const ok = players.every(
      (p) => shortestPathToGoal(n, hWalls, vWalls, p.pos, goalMode, p.side) !== null
    );
    vWalls[row][col] = false;
    return ok;
  }
}

function cloneGrid(grid: boolean[][]): boolean[][] {
  return grid.map((row) => [...row]);
}

function startPosForSide(n: number, side: CorridorSide): CorridorCoord {
  const mid = Math.floor(n / 2);
  if (side === 0) return { row: n - 1, col: mid };
  if (side === 1) return { row: 0, col: mid };
  if (side === 2) return { row: mid, col: 0 };
  return { row: mid, col: n - 1 };
}

function resolveInitialWalls(wallsPerPlayer: 6 | 10, playerCount: number): number {
  if (playerCount <= 2) return wallsPerPlayer;
  if (playerCount === 3) return wallsPerPlayer === 6 ? 4 : 6;
  return wallsPerPlayer === 6 ? 3 : 5;
}

export function initCorridor(
  playersInfo: PlayerInfo[],
  rules: CorridorRules
): CorridorInternalState {
  const n: 7 | 9 = rules.boardSize === 7 ? 7 : 9;
  const wallsPerPlayer: 6 | 10 = rules.wallsPerPlayer === 6 ? 6 : 10;
  const requestedMode = rules.goalMode ?? 'auto';

  const activeInfos: PlayerInfo[] =
    playersInfo.length >= 2
      ? playersInfo.slice(0, 4)
      : [
          playersInfo[0] ?? {
            id: 'p0',
            name: 'プレイヤー1',
            isHost: true,
            isBot: false,
            connected: true,
          },
          {
            id: 'bot-1',
            name: 'CPU',
            isHost: false,
            isBot: true,
            connected: true,
          },
        ];

  const goalMode: CorridorGoalMode =
    requestedMode === 'crown'
      ? 'crown'
      : requestedMode === 'classic'
        ? 'classic'
        : activeInfos.length >= 3
          ? 'crown'
          : 'classic';

  const initialWalls = resolveInitialWalls(wallsPerPlayer, activeInfos.length);

  // 4人対戦時は時計回り（下→左→上→右）に配置すると自然な手番順になる
  const sideOrder: CorridorSide[] =
    activeInfos.length === 2
      ? [0, 1]
      : activeInfos.length === 3
        ? [0, 2, 1]
        : [0, 2, 1, 3];

  const players: CorridorPlayerState[] = activeInfos.map((info, idx) => {
    const side = sideOrder[idx] ?? (idx as CorridorSide);
    return {
      id: info.id,
      name: info.name,
      isBot: info.isBot,
      side,
      pos: startPosForSide(n, side),
      wallsLeft: initialWalls,
    };
  });

  const wallN = n - 1;
  const hWalls = Array.from({ length: wallN }, () => Array<boolean>(wallN).fill(false));
  const vWalls = Array.from({ length: wallN }, () => Array<boolean>(wallN).fill(false));

  const goalText =
    goalMode === 'crown' ? '中央の王冠マスを目指せ！' : '反対側のゴール辺を目指せ！';

  return {
    rules: { boardSize: n, wallsPerPlayer, goalMode: requestedMode },
    boardSize: n,
    goalMode,
    players,
    hWalls,
    vWalls,
    turnIndex: 0,
    moveCount: 0,
    lastAction: null,
    winnerId: null,
    phase: 'playing',
    lastLog: `${players[0].name} の先手でレース開始！（${goalText}）`,
  };
}

export function applyCorridorAction(
  state: CorridorInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: CorridorInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: '対局はすでに終了しています' };
  }

  const current = state.players[state.turnIndex];
  if (!current || current.id !== playerId) {
    return { state, error: 'あなたの手番ではありません' };
  }

  const n = state.boardSize;
  const nextTurnIndex = (state.turnIndex + 1) % state.players.length;

  if (action.type === 'move') {
    const payload = action.payload as { row?: unknown; col?: unknown } | undefined;
    if (!payload || !isValidInt(payload.row, 0, n) || !isValidInt(payload.col, 0, n)) {
      return { state, error: '移動座標が不正です' };
    }
    const { row, col } = payload;
    const otherPositions = state.players
      .filter((_, idx) => idx !== state.turnIndex)
      .map((p) => p.pos);
    const legal = getValidPawnMoves(n, state.hWalls, state.vWalls, current.pos, otherPositions);
    if (!legal.some((m) => m.row === row && m.col === col)) {
      return { state, error: 'そこへは移動できません' };
    }

    const from = { ...current.pos };
    const nextPlayers = state.players.map((p, idx) =>
      idx === state.turnIndex ? { ...p, pos: { row, col } } : { ...p, pos: { ...p.pos } }
    );

    const reachedGoal = isCorridorGoalCell(n, state.goalMode, current.side, { row, col });
    if (reachedGoal) {
      return {
        state: {
          ...state,
          players: nextPlayers,
          moveCount: state.moveCount + 1,
          lastAction: { kind: 'move', side: current.side, from, to: { row, col } },
          winnerId: current.id,
          phase: 'finished',
          lastLog:
            state.goalMode === 'crown'
              ? `${current.name} が中央の王冠に到達し勝利！`
              : `${current.name} がゴール辺に到達し勝利！`,
        },
      };
    }

    return {
      state: {
        ...state,
        players: nextPlayers,
        turnIndex: nextTurnIndex,
        moveCount: state.moveCount + 1,
        lastAction: { kind: 'move', side: current.side, from, to: { row, col } },
        lastLog: `${current.name} が駒を進めました`,
      },
    };
  }

  if (action.type === 'placeWall') {
    const payload = action.payload as
      | { orientation?: unknown; row?: unknown; col?: unknown }
      | undefined;
    const wallN = n - 1;
    if (
      !payload ||
      (payload.orientation !== 'h' && payload.orientation !== 'v') ||
      !isValidInt(payload.row, 0, wallN) ||
      !isValidInt(payload.col, 0, wallN)
    ) {
      return { state, error: '壁の配置パラメータが不正です' };
    }
    if (current.wallsLeft <= 0) {
      return { state, error: '残りの壁がありません' };
    }

    const { orientation, row, col } = payload;
    const nextH = cloneGrid(state.hWalls);
    const nextV = cloneGrid(state.vWalls);

    if (
      !canPlaceWall(n, nextH, nextV, state.players, state.goalMode, orientation, row, col)
    ) {
      return { state, error: '重なり・交差または完全封鎖となるため壁を置けません' };
    }

    if (orientation === 'h') nextH[row][col] = true;
    else nextV[row][col] = true;

    const nextPlayers = state.players.map((p, idx) =>
      idx === state.turnIndex
        ? { ...p, pos: { ...p.pos }, wallsLeft: p.wallsLeft - 1 }
        : { ...p, pos: { ...p.pos } }
    );

    return {
      state: {
        ...state,
        players: nextPlayers,
        hWalls: nextH,
        vWalls: nextV,
        turnIndex: nextTurnIndex,
        moveCount: state.moveCount + 1,
        lastAction: { kind: 'wall', side: current.side, orientation, row, col },
        lastLog: `${current.name} が${orientation === 'h' ? '横壁' : '縦壁'}を置きました（残${nextPlayers[state.turnIndex].wallsLeft}）`,
      },
    };
  }

  return { state, error: '未対応のアクションです' };
}

export function sanitizeCorridorState(
  state: CorridorInternalState,
  playerId: string
): CorridorClientState {
  const n = state.boardSize;
  const current = state.players[state.turnIndex];
  const isTurnPlayer = state.phase === 'playing' && current?.id === playerId;

  const otherPositions = state.players
    .filter((_, idx) => idx !== state.turnIndex)
    .map((p) => p.pos);

  const validMoves = isTurnPlayer
    ? getValidPawnMoves(n, state.hWalls, state.vWalls, current.pos, otherPositions)
    : [];

  const validHWalls: CorridorCoord[] = [];
  const validVWalls: CorridorCoord[] = [];

  if (isTurnPlayer && current.wallsLeft > 0) {
    const hCopy = cloneGrid(state.hWalls);
    const vCopy = cloneGrid(state.vWalls);
    const wallN = n - 1;
    for (let r = 0; r < wallN; r++) {
      for (let c = 0; c < wallN; c++) {
        if (canPlaceWall(n, hCopy, vCopy, state.players, state.goalMode, 'h', r, c)) {
          validHWalls.push({ row: r, col: c });
        }
        if (canPlaceWall(n, hCopy, vCopy, state.players, state.goalMode, 'v', r, c)) {
          validVWalls.push({ row: r, col: c });
        }
      }
    }
  }

  return {
    ...state,
    myId: playerId,
    validMoves,
    validHWalls,
    validVWalls,
  };
}

/**
 * 最短経路上のセル座標一覧を抽出（start〜ゴールセルを含む）
 */
function extractShortestPathCells(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  start: CorridorCoord,
  goalMode: CorridorGoalMode,
  side: CorridorSide
): CorridorCoord[] | null {
  if (isCorridorGoalCell(n, goalMode, side, start)) return [{ ...start }];

  const total = n * n;
  const visited = new Uint8Array(total);
  const parent = new Int16Array(total);
  parent.fill(-1);
  const queueR = new Int8Array(total);
  const queueC = new Int8Array(total);

  let head = 0;
  let tail = 0;
  const startIdx = start.row * n + start.col;
  visited[startIdx] = 1;
  queueR[tail] = start.row;
  queueC[tail] = start.col;
  tail++;

  while (head < tail) {
    const r = queueR[head];
    const c = queueC[head];
    const curIdx = r * n + c;
    head++;

    for (const [dr, dc] of ORTHO_DIRS) {
      const nr = r + dr;
      const nc = c + dc;
      if (!inBoard(n, nr, nc)) continue;
      const idx = nr * n + nc;
      if (visited[idx]) continue;
      if (isBlockedByWall(n, hWalls, vWalls, r, c, nr, nc)) continue;
      parent[idx] = curIdx;
      if (isCorridorGoalCell(n, goalMode, side, { row: nr, col: nc })) {
        const path: CorridorCoord[] = [];
        let cur = idx;
        while (cur !== -1) {
          const pr = Math.floor(cur / n);
          const pc = cur - pr * n;
          path.push({ row: pr, col: pc });
          cur = parent[cur];
        }
        path.reverse();
        return path;
      }
      visited[idx] = 1;
      queueR[tail] = nr;
      queueC[tail] = nc;
      tail++;
    }
  }

  return null;
}

type CorridorBotActionCandidate =
  | { type: 'move'; payload: { row: number; col: number } }
  | { type: 'placeWall'; payload: { orientation: 'h' | 'v'; row: number; col: number } };

/**
 * ターゲットの最短経路セルや既存壁に隣接する合法壁から上位 limit 個を抽出
 */
function getTopWallCandidates(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  players: CorridorPlayerState[],
  goalMode: CorridorGoalMode,
  actorIdx: number,
  targetIdx: number,
  limit: number
): { orientation: 'h' | 'v'; row: number; col: number; gain: number }[] {
  const wallN = n - 1;
  const mark = new Uint8Array(wallN * wallN);

  const markAroundCell = (r: number, c: number) => {
    for (let dr = -1; dr <= 0; dr++) {
      for (let dc = -1; dc <= 0; dc++) {
        const wr = r + dr;
        const wc = c + dc;
        if (wr >= 0 && wr < wallN && wc >= 0 && wc < wallN) {
          mark[wr * wallN + wc] = 1;
        }
      }
    }
  };

  const target = players[targetIdx];
  const path = extractShortestPathCells(n, hWalls, vWalls, target.pos, goalMode, target.side);
  if (path) {
    for (const cell of path) {
      markAroundCell(cell.row, cell.col);
    }
  } else {
    markAroundCell(target.pos.row, target.pos.col);
  }

  // 既存の壁に隣接する座標も候補に含める（連結・封じ込め用）
  for (let r = 0; r < wallN; r++) {
    for (let c = 0; c < wallN; c++) {
      if (!hWalls[r][c] && !vWalls[r][c]) continue;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const wr = r + dr;
          const wc = c + dc;
          if (wr >= 0 && wr < wallN && wc >= 0 && wc < wallN) {
            mark[wr * wallN + wc] = 1;
          }
        }
      }
    }
  }

  const curActorDist =
    shortestPathToGoal(n, hWalls, vWalls, players[actorIdx].pos, goalMode, players[actorIdx].side) ??
    99;
  const curTargetDist =
    shortestPathToGoal(n, hWalls, vWalls, target.pos, goalMode, target.side) ?? 99;
  const curDiff = curTargetDist - curActorDist;

  const candidates: { orientation: 'h' | 'v'; row: number; col: number; gain: number }[] = [];

  for (let r = 0; r < wallN; r++) {
    for (let c = 0; c < wallN; c++) {
      if (!mark[r * wallN + c]) continue;
      if (hWalls[r][c] || vWalls[r][c]) continue;

      for (const orientation of ['h', 'v'] as const) {
        if (orientation === 'h') {
          if ((c > 0 && hWalls[r][c - 1]) || (c < wallN - 1 && hWalls[r][c + 1])) continue;
          hWalls[r][c] = true;
        } else {
          if ((r > 0 && vWalls[r - 1][c]) || (r < wallN - 1 && vWalls[r + 1][c])) continue;
          vWalls[r][c] = true;
        }

        let allReachable = true;
        let newActorDist = 99;
        let newTargetDist = 99;
        for (let i = 0; i < players.length; i++) {
          const d = shortestPathToGoal(n, hWalls, vWalls, players[i].pos, goalMode, players[i].side);
          if (d === null) {
            allReachable = false;
            break;
          }
          if (i === actorIdx) newActorDist = d;
          if (i === targetIdx) newTargetDist = d;
        }

        if (orientation === 'h') hWalls[r][c] = false;
        else vWalls[r][c] = false;

        if (!allReachable) continue;
        if (newTargetDist <= curTargetDist) continue;

        const gain = newTargetDist - newActorDist - curDiff;
        const prox =
          Math.abs(r - target.pos.row) + Math.abs(c - target.pos.col) <= 2 ? 0.25 : 0;
        candidates.push({ orientation, row: r, col: c, gain: gain + prox });
      }
    }
  }

  candidates.sort((a, b) => b.gain - a.gain);
  return candidates.slice(0, limit);
}

function evaluateCorridorStrongest(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  players: CorridorPlayerState[],
  goalMode: CorridorGoalMode,
  botIdx: number
): number {
  const bot = players[botIdx];
  const myDist = shortestPathToGoal(n, hWalls, vWalls, bot.pos, goalMode, bot.side) ?? 99;
  if (myDist === 0) return 10000;

  let minOppDist = 99;
  let leadOppWalls = 0;
  for (let i = 0; i < players.length; i++) {
    if (i === botIdx) continue;
    const d = shortestPathToGoal(n, hWalls, vWalls, players[i].pos, goalMode, players[i].side) ?? 99;
    if (d < minOppDist || (d === minOppDist && players[i].wallsLeft > leadOppWalls)) {
      minOppDist = d;
      leadOppWalls = players[i].wallsLeft;
    }
  }
  if (minOppDist === 0) return -10000;

  const mid = Math.floor(n / 2);
  const centerTie = -(Math.abs(bot.pos.row - mid) + Math.abs(bot.pos.col - mid)) * 0.05;

  return (minOppDist - myDist) * 12 + (bot.wallsLeft - leadOppWalls) * 3.5 + centerTie;
}

export function computeCorridorBotAction(
  state: CorridorInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const botIdx = state.turnIndex;
  const bot = state.players[botIdx];
  if (!bot?.isBot) return null;

  const n = state.boardSize;
  const mid = Math.floor(n / 2);
  const others = state.players.filter((_, idx) => idx !== botIdx);
  const legalMoves = getValidPawnMoves(
    n,
    state.hWalls,
    state.vWalls,
    bot.pos,
    others.map((o) => o.pos)
  );
  if (legalMoves.length === 0) return null;

  // 1. 即ゴールできるなら全難易度で迷わず移動
  const winMove = legalMoves.find((m) => isCorridorGoalCell(n, state.goalMode, bot.side, m));
  if (winMove) {
    return { type: 'move', payload: { row: winMove.row, col: winMove.col } };
  }

  const curMyDist =
    shortestPathToGoal(n, state.hWalls, state.vWalls, bot.pos, state.goalMode, bot.side) ?? 99;

  // 最もゴールに近いライバルを特定
  let leadOppIdx = botIdx === 0 ? 1 : 0;
  let curLeadOppDist = 99;
  for (let i = 0; i < state.players.length; i++) {
    if (i === botIdx) continue;
    const o = state.players[i];
    const d = shortestPathToGoal(n, state.hWalls, state.vWalls, o.pos, state.goalMode, o.side) ?? 99;
    if (d < curLeadOppDist) {
      curLeadOppDist = d;
      leadOppIdx = i;
    }
  }
  const leadOpp = state.players[leadOppIdx];
  const curDiff = curLeadOppDist - curMyDist;

  // 2. normal: 最短経路方向へ軽めのノイズ付き移動。相手距離 <= 2 かつ net gain >= 3 のときのみ壁配置
  if (difficulty === 'normal') {
    if (bot.wallsLeft > 0 && leadOpp && curLeadOppDist <= 2) {
      const hCopy = cloneGrid(state.hWalls);
      const vCopy = cloneGrid(state.vWalls);
      const wallN = n - 1;
      let bestWall: { orientation: 'h' | 'v'; row: number; col: number } | null = null;
      let bestGain = 2.99;

      for (const orientation of ['h', 'v'] as const) {
        for (let r = 0; r < wallN; r++) {
          for (let c = 0; c < wallN; c++) {
            if (hCopy[r][c] || vCopy[r][c]) continue;
            if (orientation === 'h') {
              if ((c > 0 && hCopy[r][c - 1]) || (c < wallN - 1 && hCopy[r][c + 1])) continue;
              hCopy[r][c] = true;
            } else {
              if ((r > 0 && vCopy[r - 1][c]) || (r < wallN - 1 && vCopy[r + 1][c])) continue;
              vCopy[r][c] = true;
            }

            let allReachable = true;
            let newMyDist = 99;
            let newMinOppDist = 99;
            for (const p of state.players) {
              const d = shortestPathToGoal(n, hCopy, vCopy, p.pos, state.goalMode, p.side);
              if (d === null) {
                allReachable = false;
                break;
              }
              if (p.id === bot.id) newMyDist = d;
              else if (d < newMinOppDist) newMinOppDist = d;
            }

            if (orientation === 'h') hCopy[r][c] = false;
            else vCopy[r][c] = false;

            if (!allReachable) continue;
            const gain = newMinOppDist - newMyDist - curDiff;
            if (newMinOppDist > curLeadOppDist && gain >= 3 && gain > bestGain) {
              bestGain = gain;
              bestWall = { orientation, row: r, col: c };
            }
          }
        }
      }

      if (bestWall) {
        return { type: 'placeWall', payload: bestWall };
      }
    }

    const scoredMoves = legalMoves.map((m) => {
      const d = shortestPathToGoal(n, state.hWalls, state.vWalls, m, state.goalMode, bot.side) ?? 99;
      const centerBias = (Math.abs(m.col - mid) + Math.abs(m.row - mid)) * 0.03;
      return { move: m, score: -(d + centerBias) };
    });
    const picked =
      pickScoredMove(scoredMoves, 'normal', {
        normalNoise: 1.4,
        normalTopK: Math.min(3, scoredMoves.length),
      }) ?? legalMoves[0];
    return { type: 'move', payload: { row: picked.row, col: picked.col } };
  }

  // 3. strong: レース評価 + 全合法壁スキャン（壁温存の重み付けあり）
  if (difficulty === 'strong') {
    let bestMove = legalMoves[0];
    let bestMoveScore = Infinity;
    for (const m of legalMoves) {
      const d = shortestPathToGoal(n, state.hWalls, state.vWalls, m, state.goalMode, bot.side) ?? 99;
      const centerBias = (Math.abs(m.col - mid) + Math.abs(m.row - mid)) * 0.03;
      const score = d + centerBias + Math.random() * 0.02;
      if (score < bestMoveScore) {
        bestMoveScore = score;
        bestMove = m;
      }
    }

    if (bot.wallsLeft > 0 && leadOpp && (curLeadOppDist <= curMyDist || curLeadOppDist <= 3)) {
      const hCopy = cloneGrid(state.hWalls);
      const vCopy = cloneGrid(state.vWalls);
      const wallN = n - 1;
      // 残り壁が少ないほど温存重みを上げる（相手がゴール目前の緊急時は温存しない）
      const conservationCost =
        curLeadOppDist <= 2 ? 0 : bot.wallsLeft <= 2 ? 0.85 : bot.wallsLeft <= 4 ? 0.45 : 0.15;

      let bestWall: { orientation: 'h' | 'v'; row: number; col: number } | null = null;
      let bestWallGain = 0;

      for (const orientation of ['h', 'v'] as const) {
        for (let r = 0; r < wallN; r++) {
          for (let c = 0; c < wallN; c++) {
            if (hCopy[r][c] || vCopy[r][c]) continue;
            if (orientation === 'h') {
              if ((c > 0 && hCopy[r][c - 1]) || (c < wallN - 1 && hCopy[r][c + 1])) continue;
              hCopy[r][c] = true;
            } else {
              if ((r > 0 && vCopy[r - 1][c]) || (r < wallN - 1 && vCopy[r + 1][c])) continue;
              vCopy[r][c] = true;
            }

            let allReachable = true;
            let newMyDist = 99;
            let newMinOppDist = 99;
            for (const p of state.players) {
              const d = shortestPathToGoal(n, hCopy, vCopy, p.pos, state.goalMode, p.side);
              if (d === null) {
                allReachable = false;
                break;
              }
              if (p.id === bot.id) newMyDist = d;
              else if (d < newMinOppDist) newMinOppDist = d;
            }

            if (orientation === 'h') hCopy[r][c] = false;
            else vCopy[r][c] = false;

            if (!allReachable) continue;

            const newDiff = newMinOppDist - newMyDist;
            const gain = newDiff - curDiff - conservationCost;

            if (newMinOppDist > curLeadOppDist && gain > bestWallGain) {
              const prox =
                Math.abs(r - leadOpp.pos.row) + Math.abs(c - leadOpp.pos.col) <= 2 ? 0.15 : 0;
              const adjustedGain = gain + prox + Math.random() * 0.04;
              if (adjustedGain > bestWallGain) {
                bestWallGain = adjustedGain;
                bestWall = { orientation, row: r, col: c };
              }
            }
          }
        }
      }

      const threshold = curLeadOppDist <= 2 ? 1 : 2;
      if (bestWall && bestWallGain >= threshold) {
        return {
          type: 'placeWall',
          payload: bestWall,
        };
      }
    }

    return { type: 'move', payload: { row: bestMove.row, col: bestMove.col } };
  }

  // 4. strongest: トップ相手の最短経路セル抽出 + 駒移動＆上位10壁候補の 2-ply アルファベータ (~95ms予算)
  const hCopy = cloneGrid(state.hWalls);
  const vCopy = cloneGrid(state.vWalls);
  const simPlayers: CorridorPlayerState[] = state.players.map((p) => ({
    ...p,
    pos: { ...p.pos },
  }));

  const rootCandidates: { action: CorridorBotActionCandidate; preScore: number }[] = [];

  for (const m of legalMoves) {
    const prev = simPlayers[botIdx].pos;
    simPlayers[botIdx].pos = { row: m.row, col: m.col };
    const preScore = evaluateCorridorStrongest(n, hCopy, vCopy, simPlayers, state.goalMode, botIdx);
    simPlayers[botIdx].pos = prev;
    rootCandidates.push({
      action: { type: 'move', payload: { row: m.row, col: m.col } },
      preScore,
    });
  }

  if (bot.wallsLeft > 0 && leadOpp) {
    const topWalls = getTopWallCandidates(
      n,
      hCopy,
      vCopy,
      simPlayers,
      state.goalMode,
      botIdx,
      leadOppIdx,
      10
    );
    for (const w of topWalls) {
      if (w.orientation === 'h') hCopy[w.row][w.col] = true;
      else vCopy[w.row][w.col] = true;
      simPlayers[botIdx].wallsLeft -= 1;

      const preScore = evaluateCorridorStrongest(n, hCopy, vCopy, simPlayers, state.goalMode, botIdx);

      simPlayers[botIdx].wallsLeft += 1;
      if (w.orientation === 'h') hCopy[w.row][w.col] = false;
      else vCopy[w.row][w.col] = false;

      rootCandidates.push({
        action: { type: 'placeWall', payload: { orientation: w.orientation, row: w.row, col: w.col } },
        preScore,
      });
    }
  }

  rootCandidates.sort((a, b) => b.preScore - a.preScore);

  const deadline = performance.now() + 95;
  let bestAction: CorridorBotActionCandidate = rootCandidates[0].action;
  let bestVal = -Infinity;
  let alpha = -Infinity;

  for (let i = 0; i < rootCandidates.length; i++) {
    if (i > 0 && performance.now() >= deadline) break;

    const cand = rootCandidates[i].action;
    const prevPos = simPlayers[botIdx].pos;

    // 1手目適用（Bot）
    if (cand.type === 'move') {
      simPlayers[botIdx].pos = { row: cand.payload.row, col: cand.payload.col };
    } else {
      if (cand.payload.orientation === 'h') hCopy[cand.payload.row][cand.payload.col] = true;
      else vCopy[cand.payload.row][cand.payload.col] = true;
      simPlayers[botIdx].wallsLeft -= 1;
    }

    // 2手目（最も脅威な相手の最善応手を最小化）
    const opp = simPlayers[leadOppIdx];
    const oppOtherPositions = simPlayers
      .filter((_, idx) => idx !== leadOppIdx)
      .map((p) => p.pos);
    const oppPawnMoves = getValidPawnMoves(n, hCopy, vCopy, opp.pos, oppOtherPositions);

    let replyMin = Infinity;

    // 相手の駒移動を優先チェック（即ゴール検出含む）
    for (const om of oppPawnMoves) {
      if (isCorridorGoalCell(n, state.goalMode, opp.side, om)) {
        replyMin = -10000;
        break;
      }
      const prevOppPos = opp.pos;
      opp.pos = { row: om.row, col: om.col };
      const val = evaluateCorridorStrongest(n, hCopy, vCopy, simPlayers, state.goalMode, botIdx);
      opp.pos = prevOppPos;

      if (val < replyMin) replyMin = val;
      if (replyMin <= alpha) break;
    }

    // 相手の壁配置応手（上位8候補）
    if (replyMin > alpha && opp.wallsLeft > 0 && performance.now() < deadline) {
      const oppWalls = getTopWallCandidates(
        n,
        hCopy,
        vCopy,
        simPlayers,
        state.goalMode,
        leadOppIdx,
        botIdx,
        8
      );
      for (const ow of oppWalls) {
        if (performance.now() >= deadline) break;
        if (ow.orientation === 'h') hCopy[ow.row][ow.col] = true;
        else vCopy[ow.row][ow.col] = true;
        opp.wallsLeft -= 1;

        const val = evaluateCorridorStrongest(n, hCopy, vCopy, simPlayers, state.goalMode, botIdx);

        opp.wallsLeft += 1;
        if (ow.orientation === 'h') hCopy[ow.row][ow.col] = false;
        else vCopy[ow.row][ow.col] = false;

        if (val < replyMin) replyMin = val;
        if (replyMin <= alpha) break;
      }
    }

    // 1手目巻き戻し
    if (cand.type === 'move') {
      simPlayers[botIdx].pos = prevPos;
    } else {
      simPlayers[botIdx].wallsLeft += 1;
      if (cand.payload.orientation === 'h') hCopy[cand.payload.row][cand.payload.col] = false;
      else vCopy[cand.payload.row][cand.payload.col] = false;
    }

    if (replyMin === Infinity) {
      replyMin = rootCandidates[i].preScore;
    }

    if (replyMin > bestVal) {
      bestVal = replyMin;
      bestAction = cand;
    }
    if (replyMin > alpha) {
      alpha = replyMin;
    }
  }

  return bestAction;
}
