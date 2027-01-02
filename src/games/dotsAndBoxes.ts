import type { CpuDifficulty, DotsAndBoxesRules, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export interface DotsAndBoxesPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  colorIndex: number;
  score: number;
}

export interface DotsLineMove {
  kind: 'h' | 'v';
  row: number;
  col: number;
}

export interface DotsAndBoxesInternalState {
  rules: DotsAndBoxesRules;
  players: DotsAndBoxesPlayerState[];
  /** (N + 1) x N: 水平線の所有者 playerIndex (未配置は null) */
  hLines: (number | null)[][];
  /** N x (N + 1): 垂直線の所有者 playerIndex (未配置は null) */
  vLines: (number | null)[][];
  /** N x N: ボックスの所有者 playerIndex (未獲得は null) */
  boxes: (number | null)[][];
  turnIndex: number;
  lastMove: DotsLineMove | null;
  lastClaimedBoxes: { row: number; col: number }[];
  winnerId: string | 'draw' | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface DotsAndBoxesClientState extends DotsAndBoxesInternalState {
  myId: string;
}

export function initDotsAndBoxes(
  playersInfo: PlayerInfo[],
  rules: DotsAndBoxesRules
): DotsAndBoxesInternalState {
  const n = rules.gridSize;
  const hLines: (number | null)[][] = Array.from({ length: n + 1 }, () =>
    Array<number | null>(n).fill(null)
  );
  const vLines: (number | null)[][] = Array.from({ length: n }, () =>
    Array<number | null>(n + 1).fill(null)
  );
  const boxes: (number | null)[][] = Array.from({ length: n }, () =>
    Array<number | null>(n).fill(null)
  );

  const players: DotsAndBoxesPlayerState[] = playersInfo.map((p, idx) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    colorIndex: idx,
    score: 0,
  }));

  return {
    rules,
    players,
    hLines,
    vLines,
    boxes,
    turnIndex: 0,
    lastMove: null,
    lastClaimedBoxes: [],
    winnerId: null,
    phase: 'playing',
    lastLog: `${players[0].name} の番からスタート`,
  };
}

function countBoxSides(
  hLines: (number | null)[][],
  vLines: (number | null)[][],
  r: number,
  c: number
): number {
  let count = 0;
  if (hLines[r][c] !== null) count++;
  if (hLines[r + 1][c] !== null) count++;
  if (vLines[r][c] !== null) count++;
  if (vLines[r][c + 1] !== null) count++;
  return count;
}

function getAdjacentBoxes(
  n: number,
  move: DotsLineMove
): { row: number; col: number }[] {
  const adj: { row: number; col: number }[] = [];
  if (move.kind === 'h') {
    if (move.row > 0) adj.push({ row: move.row - 1, col: move.col });
    if (move.row < n) adj.push({ row: move.row, col: move.col });
  } else {
    if (move.col > 0) adj.push({ row: move.row, col: move.col - 1 });
    if (move.col < n) adj.push({ row: move.row, col: move.col });
  }
  return adj;
}

export function applyDotsAndBoxesAction(
  state: DotsAndBoxesInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: DotsAndBoxesInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }
  if (action.type !== 'drawLine') {
    return { state, error: '不明なアクションです' };
  }

  const { kind, row, col } = (action.payload as Partial<DotsLineMove>) ?? {};
  const n = state.rules.gridSize;
  if (
    (kind !== 'h' && kind !== 'v') ||
    typeof row !== 'number' ||
    typeof col !== 'number' ||
    !Number.isInteger(row) ||
    !Number.isInteger(col)
  ) {
    return { state, error: '不正な座標です' };
  }

  if (kind === 'h') {
    if (row < 0 || row > n || col < 0 || col >= n) {
      return { state, error: '範囲外の線です' };
    }
    if (state.hLines[row][col] !== null) {
      return { state, error: 'すでに引かれている線です' };
    }
  } else {
    if (row < 0 || row >= n || col < 0 || col > n) {
      return { state, error: '範囲外の線です' };
    }
    if (state.vLines[row][col] !== null) {
      return { state, error: 'すでに引かれている線です' };
    }
  }

  const hLines = state.hLines.map((r) => [...r]);
  const vLines = state.vLines.map((r) => [...r]);
  const boxes = state.boxes.map((r) => [...r]);

  if (kind === 'h') {
    hLines[row][col] = state.turnIndex;
  } else {
    vLines[row][col] = state.turnIndex;
  }

  const move: DotsLineMove = { kind, row, col };
  const adj = getAdjacentBoxes(n, move);
  const claimed: { row: number; col: number }[] = [];

  for (const b of adj) {
    if (boxes[b.row][b.col] === null && countBoxSides(hLines, vLines, b.row, b.col) === 4) {
      boxes[b.row][b.col] = state.turnIndex;
      claimed.push(b);
    }
  }

  const players = state.players.map((p, idx) =>
    idx === state.turnIndex ? { ...p, score: p.score + claimed.length } : p
  );

  const totalClaimed = players.reduce((acc, p) => acc + p.score, 0);
  const totalBoxes = n * n;

  if (totalClaimed >= totalBoxes) {
    const maxScore = Math.max(...players.map((p) => p.score));
    const leaders = players.filter((p) => p.score === maxScore);
    const winnerId: string | 'draw' = leaders.length === 1 ? leaders[0].id : 'draw';
    const log =
      winnerId === 'draw'
        ? `引き分け（最高 ${maxScore} ボックス）`
        : `${leaders[0].name} の勝利（${maxScore} ボックス獲得）`;

    return {
      state: {
        ...state,
        players,
        hLines,
        vLines,
        boxes,
        lastMove: move,
        lastClaimedBoxes: claimed,
        winnerId,
        phase: 'finished',
        lastLog: log,
      },
    };
  }

  const nextTurnIndex =
    claimed.length > 0 ? state.turnIndex : (state.turnIndex + 1) % players.length;
  const nextPlayer = players[nextTurnIndex];
  const log =
    claimed.length > 0
      ? `${current.name} が ${claimed.length}ボックス獲得！連続ターン`
      : `${current.name} が線を引きました。次は ${nextPlayer.name}`;

  return {
    state: {
      ...state,
      players,
      hLines,
      vLines,
      boxes,
      turnIndex: nextTurnIndex,
      lastMove: move,
      lastClaimedBoxes: claimed,
      lastLog: log,
    },
  };
}

function getAllAvailableLines(state: DotsAndBoxesInternalState): DotsLineMove[] {
  const n = state.rules.gridSize;
  const moves: DotsLineMove[] = [];
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c < n; c++) {
      if (state.hLines[r][c] === null) moves.push({ kind: 'h', row: r, col: c });
    }
  }
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n; c++) {
      if (state.vLines[r][c] === null) moves.push({ kind: 'v', row: r, col: c });
    }
  }
  return moves;
}

/** 3辺埋まっているボックスを連鎖的にすべて閉じ、獲得した総ボックス数を返す */
function closeAllThreeSided(
  n: number,
  hLines: (number | null)[][],
  vLines: (number | null)[][]
): number {
  let taken = 0;
  let progress = true;
  while (progress) {
    progress = false;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (countBoxSides(hLines, vLines, r, c) === 3) {
          let edge: DotsLineMove;
          if (hLines[r][c] === null) {
            hLines[r][c] = 1;
            edge = { kind: 'h', row: r, col: c };
          } else if (hLines[r + 1][c] === null) {
            hLines[r + 1][c] = 1;
            edge = { kind: 'h', row: r + 1, col: c };
          } else if (vLines[r][c] === null) {
            vLines[r][c] = 1;
            edge = { kind: 'v', row: r, col: c };
          } else {
            vLines[r][c + 1] = 1;
            edge = { kind: 'v', row: r, col: c + 1 };
          }
          for (const b of getAdjacentBoxes(n, edge)) {
            if (countBoxSides(hLines, vLines, b.row, b.col) === 4) {
              taken++;
            }
          }
          progress = true;
        }
      }
    }
  }
  return taken;
}

/** ある手を打った後に相手が連鎖的に取れるボックス数を算出 */
function estimateGiveawayChain(
  state: DotsAndBoxesInternalState,
  move: DotsLineMove
): number {
  const n = state.rules.gridSize;
  const hLines = state.hLines.map((r) => [...r]);
  const vLines = state.vLines.map((r) => [...r]);
  if (move.kind === 'h') hLines[move.row][move.col] = 0;
  else vLines[move.row][move.col] = 0;

  return closeAllThreeSided(n, hLines, vLines);
}

/** 残り線数 <= 12 の2人終盤をビットマスク＋メモ化ミニマックスで完全読み */
function solveDotsAndBoxesEndgame(
  state: DotsAndBoxesInternalState,
  moves: DotsLineMove[]
): DotsLineMove {
  const n = state.rules.gridSize;
  const mCount = moves.length;
  const fullMask = (1 << mCount) - 1;

  const boxRemMask = new Int32Array(n * n);
  const moveAdjBoxes: number[][] = moves.map((m, i) => {
    const bit = 1 << i;
    const adj = getAdjacentBoxes(n, m);
    const ids: number[] = [];
    for (const b of adj) {
      const id = b.row * n + b.col;
      boxRemMask[id] |= bit;
      ids.push(id);
    }
    return ids;
  });

  const UNKNOWN = 32767;
  const memo = new Int16Array(1 << (mCount + 1));
  memo.fill(UNKNOWN);

  const solve = (usedMask: number, isBotTurn: boolean): number => {
    if (usedMask === fullMask) return 0;
    const key = (usedMask << 1) | (isBotTurn ? 1 : 0);
    const cached = memo[key];
    if (cached !== UNKNOWN) return cached;

    let best = isBotTurn ? -10000 : 10000;
    const remMask = fullMask ^ usedMask;

    for (let i = 0; i < mCount; i++) {
      const bit = 1 << i;
      if ((remMask & bit) === 0) continue;

      let claimed = 0;
      const adjIds = moveAdjBoxes[i];
      for (let k = 0; k < adjIds.length; k++) {
        if ((boxRemMask[adjIds[k]] & remMask) === bit) {
          claimed++;
        }
      }

      const nextMask = usedMask | bit;
      const nextTurn = claimed > 0 ? isBotTurn : !isBotTurn;
      const sub = solve(nextMask, nextTurn);
      const val = isBotTurn ? claimed + sub : -claimed + sub;

      if (isBotTurn) {
        if (val > best) best = val;
      } else {
        if (val < best) best = val;
      }
    }

    memo[key] = best;
    return best;
  };

  let bestMove = moves[0];
  let bestVal = -Infinity;
  for (let i = 0; i < mCount; i++) {
    const bit = 1 << i;
    let claimed = 0;
    const adjIds = moveAdjBoxes[i];
    for (let k = 0; k < adjIds.length; k++) {
      if ((boxRemMask[adjIds[k]] & fullMask) === bit) {
        claimed++;
      }
    }
    const nextTurn = claimed > 0;
    const val = claimed + solve(bit, nextTurn);
    if (val > bestVal) {
      bestVal = val;
      bestMove = moves[i];
    }
  }

  return bestMove;
}

/** 安全手の中で2辺ボックスの塊（チェーン）を作りにくい手を高評価 */
function scoreSafeMove(
  state: DotsAndBoxesInternalState,
  move: DotsLineMove
): number {
  const n = state.rules.gridSize;
  const adj = getAdjacentBoxes(n, move);
  let score = 0;

  for (const b of adj) {
    const sides = countBoxSides(state.hLines, state.vLines, b.row, b.col);
    if (sides === 0) {
      score += 10;
    } else if (sides === 1) {
      score -= 12;
      // このボックスが2辺になるとき、開いた辺の先に既存の2辺ボックスがあるとチェーン化しやすい
      const neighbors: { r: number; c: number; open: boolean }[] = [
        { r: b.row - 1, c: b.col, open: b.row > 0 && state.hLines[b.row][b.col] === null },
        { r: b.row + 1, c: b.col, open: b.row + 1 < n && state.hLines[b.row + 1][b.col] === null },
        { r: b.row, c: b.col - 1, open: b.col > 0 && state.vLines[b.row][b.col] === null },
        { r: b.row, c: b.col + 1, open: b.col + 1 < n && state.vLines[b.row][b.col + 1] === null },
      ];
      for (const nb of neighbors) {
        if (!nb.open) continue;
        if (countBoxSides(state.hLines, state.vLines, nb.r, nb.c) === 2) {
          score -= 18;
        }
      }
    }
  }
  return score;
}

/**
 * 2人終盤のダブルクロス（ハードハーテッド・ハンドアウト）判定：
 * 現在開いているチェーンがちょうど2箱で、取り切ると安全手が0になり
 * 次の最小チェーンが3箱以上の場合、あえて2箱を相手に渡す手を返す。
 */
function findDoubleCrossMove(
  state: DotsAndBoxesInternalState,
  moves: DotsLineMove[]
): DotsLineMove | null {
  if (state.players.length !== 2) return null;
  const n = state.rules.gridSize;

  const hTmp = state.hLines.map((r) => [...r]);
  const vTmp = state.vLines.map((r) => [...r]);
  const openChainLen = closeAllThreeSided(n, hTmp, vTmp);
  if (openChainLen !== 2) return null;

  // 取り切った後に残る線と安全手を確認
  const remAfter: DotsLineMove[] = [];
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c < n; c++) {
      if (hTmp[r][c] === null) remAfter.push({ kind: 'h', row: r, col: c });
    }
  }
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n; c++) {
      if (vTmp[r][c] === null) remAfter.push({ kind: 'v', row: r, col: c });
    }
  }
  if (remAfter.length === 0) return null;

  const hasSafeAfter = remAfter.some((m) =>
    getAdjacentBoxes(n, m).every((b) => countBoxSides(hTmp, vTmp, b.row, b.col) < 2)
  );
  if (hasSafeAfter) return null;

  // 次に開くことになる最小チェーン長を調べる
  let nextMinChain = Infinity;
  for (const rm of remAfter) {
    const h2 = hTmp.map((r) => [...r]);
    const v2 = vTmp.map((r) => [...r]);
    if (rm.kind === 'h') h2[rm.row][rm.col] = 0;
    else v2[rm.row][rm.col] = 0;
    const len = closeAllThreeSided(n, h2, v2);
    if (len < nextMinChain) nextMinChain = len;
  }

  if (nextMinChain < 3) return null;

  // 現在獲得できない手で、ちょうどこの2箱チェーンの端を閉じて相手に2箱だけ渡す手を探す
  for (const m of moves) {
    const adj = getAdjacentBoxes(n, m);
    const completesNow = adj.some(
      (b) => countBoxSides(state.hLines, state.vLines, b.row, b.col) === 3
    );
    if (completesNow) continue;

    const touchesThisChain = adj.some(
      (b) =>
        countBoxSides(state.hLines, state.vLines, b.row, b.col) === 2 &&
        countBoxSides(hTmp, vTmp, b.row, b.col) === 4
    );
    if (!touchesThisChain) continue;

    if (estimateGiveawayChain(state, m) === 2) {
      return m;
    }
  }

  return null;
}

export function computeDotsAndBoxesBotAction(
  state: DotsAndBoxesInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const moves = getAllAvailableLines(state);
  if (moves.length === 0) return null;

  const n = state.rules.gridSize;

  // 0. strongest: 2人戦かつ残り線数 <= 12 なら完全読みミニマックス
  if (difficulty === 'strongest' && state.players.length === 2 && moves.length <= 12) {
    const optimal = solveDotsAndBoxesEndgame(state, moves);
    return { type: 'drawLine', payload: optimal };
  }

  // 1. 3辺埋まっているボックスを完成させられる手を探索
  let bestCapture: DotsLineMove | null = null;
  let bestCaptureCount = 0;
  for (const m of moves) {
    const adj = getAdjacentBoxes(n, m);
    let completes = 0;
    for (const b of adj) {
      if (countBoxSides(state.hLines, state.vLines, b.row, b.col) === 3) {
        completes++;
      }
    }
    if (completes > bestCaptureCount) {
      bestCaptureCount = completes;
      bestCapture = m;
    }
  }

  if (bestCapture) {
    // strongest: 2人終盤のダブルクロス（ハードハーテッド・ハンドアウト）判定
    if (difficulty === 'strongest') {
      const handout = findDoubleCrossMove(state, moves);
      if (handout) {
        return { type: 'drawLine', payload: handout };
      }
    }
    return { type: 'drawLine', payload: bestCapture };
  }

  // 2. 相手に3辺目を与えない安全な線を選ぶ
  const safeMoves = moves.filter((m) => {
    const adj = getAdjacentBoxes(n, m);
    return adj.every((b) => countBoxSides(state.hLines, state.vLines, b.row, b.col) < 2);
  });

  if (safeMoves.length > 0) {
    if (difficulty === 'normal') {
      const pick = safeMoves[Math.floor(Math.random() * safeMoves.length)];
      return { type: 'drawLine', payload: pick };
    }
    const scoredSafe = safeMoves.map((m) => ({
      move: m,
      score: scoreSafeMove(state, m),
    }));
    const pick =
      pickScoredMove(scoredSafe, difficulty, {
        strongNoise: 2.5,
        strongTopK: 3,
      }) ?? safeMoves[0];
    return { type: 'drawLine', payload: pick };
  }

  // 3. すべて危険な手なら、相手に与える連鎖ボックス数を評価して選ぶ
  const scoredSacrifices = moves.map((m) => ({
    move: m,
    score: -estimateGiveawayChain(state, m),
  }));

  if (difficulty === 'normal') {
    // normal: ノイズを入れて時に長めのチェーンを譲ってしまう人間らしさ
    const pick =
      pickScoredMove(scoredSacrifices, 'normal', {
        normalNoise: 2.8,
        normalTopK: Math.min(moves.length, Math.max(3, Math.ceil(moves.length * 0.5))),
      }) ?? moves[0];
    return { type: 'drawLine', payload: pick };
  }

  // strong / strongest: 厳密に最小の譲りチェーンを選択
  let minGiveaway = Infinity;
  let bestSacrifices: DotsLineMove[] = [];
  for (const item of scoredSacrifices) {
    const giveaway = -item.score;
    if (giveaway < minGiveaway) {
      minGiveaway = giveaway;
      bestSacrifices = [item.move];
    } else if (giveaway === minGiveaway) {
      bestSacrifices.push(item.move);
    }
  }
  const pick = bestSacrifices[Math.floor(Math.random() * bestSacrifices.length)] ?? moves[0];
  return { type: 'drawLine', payload: pick };
}

export function sanitizeDotsAndBoxesState(
  state: DotsAndBoxesInternalState,
  playerId: string
): DotsAndBoxesClientState {
  return {
    ...state,
    myId: playerId,
  };
}
