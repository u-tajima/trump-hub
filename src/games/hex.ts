import type { CpuDifficulty, HexRules, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export type HexCell = 0 | 1 | 2; // 0: empty, 1: red (player 0, top-bottom), 2: blue (player 1, left-right)

export interface HexPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  color: 1 | 2;
}

export interface HexCoord {
  row: number;
  col: number;
}

export interface HexInternalState {
  rules: HexRules;
  players: [HexPlayerState, HexPlayerState];
  board: HexCell[][];
  turnIndex: 0 | 1;
  moveCount: number;
  lastMove: HexCoord | null;
  swapped: boolean;
  winningPath: HexCoord[];
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface HexClientState extends HexInternalState {
  myId: string;
  canSwap: boolean;
}

const HEX_DIRS: readonly [number, number][] = [
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
];

// 2手先の仮想連結（ブリッジ）パターン: [targetDr, targetDc, bridge1Dr, bridge1Dc, bridge2Dr, bridge2Dc]
const BRIDGE_PATTERNS: readonly [number, number, number, number, number, number][] = [
  [-2, 1, -1, 0, -1, 1],
  [-1, 2, -1, 1, 0, 1],
  [1, 1, 0, 1, 1, 0],
  [2, -1, 1, 0, 1, -1],
  [1, -2, 1, -1, 0, -1],
  [-1, -1, 0, -1, -1, 0],
];

function inBounds(n: number, r: number, c: number): boolean {
  return r >= 0 && r < n && c >= 0 && c < n;
}

/**
 * 指定色の対辺連結をBFSで判定し、勝利している場合は最短勝利経路を返す。
 * color === 1 (赤): row 0 <-> row n-1
 * color === 2 (青): col 0 <-> col n-1
 */
export function findHexWinningPath(board: HexCell[][], color: 1 | 2): HexCoord[] | null {
  const n = board.length;
  const visited: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const parent: (HexCoord | null)[][] = Array.from({ length: n }, () =>
    Array<HexCoord | null>(n).fill(null)
  );
  const queue: HexCoord[] = [];

  if (color === 1) {
    for (let c = 0; c < n; c++) {
      if (board[0][c] === 1) {
        visited[0][c] = true;
        queue.push({ row: 0, col: c });
      }
    }
  } else {
    for (let r = 0; r < n; r++) {
      if (board[r][0] === 2) {
        visited[r][0] = true;
        queue.push({ row: r, col: 0 });
      }
    }
  }

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    if ((color === 1 && cur.row === n - 1) || (color === 2 && cur.col === n - 1)) {
      const path: HexCoord[] = [];
      let node: HexCoord | null = cur;
      while (node) {
        path.push(node);
        node = parent[node.row][node.col];
      }
      path.reverse();
      return path;
    }

    for (const [dr, dc] of HEX_DIRS) {
      const nr = cur.row + dr;
      const nc = cur.col + dc;
      if (inBounds(n, nr, nc) && !visited[nr][nc] && board[nr][nc] === color) {
        visited[nr][nc] = true;
        parent[nr][nc] = cur;
        queue.push({ row: nr, col: nc });
      }
    }
  }

  return null;
}

export function initHex(playersInfo: PlayerInfo[], rules: HexRules): HexInternalState {
  const n = rules.boardSize;
  const board: HexCell[][] = Array.from({ length: n }, () => Array<HexCell>(n).fill(0));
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

  const players: [HexPlayerState, HexPlayerState] = [
    { id: p0.id, name: p0.name, isBot: p0.isBot, color: 1 },
    { id: p1.id, name: p1.name, isBot: p1.isBot, color: 2 },
  ];

  return {
    rules,
    players,
    board,
    turnIndex: 0,
    moveCount: 0,
    lastMove: null,
    swapped: false,
    winningPath: [],
    winnerId: null,
    phase: 'playing',
    lastLog: `${players[0].name} (赤・上下連結) のターンからスタート！`,
  };
}

export function applyHexAction(
  state: HexInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: HexInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }

  const n = state.board.length;

  // パイルール（スワップ）
  if (action.type === 'swap') {
    if (!state.rules.swapRule || state.moveCount !== 1 || state.turnIndex !== 1 || !state.lastMove) {
      return { state, error: '現在はパイルールで交換できません' };
    }
    const { row, col } = state.lastMove;
    const board = state.board.map((r) => [...r]);
    board[row][col] = 2; // 後手(青)の色に奪う

    return {
      state: {
        ...state,
        board,
        turnIndex: 0,
        moveCount: state.moveCount + 1,
        swapped: true,
        lastLog: `${current.name} がパイルールで初手の石を奪いました！次は ${state.players[0].name} (赤)`,
      },
    };
  }

  if (action.type !== 'place') {
    return { state, error: '不明なアクションです' };
  }

  const payload = action.payload as { row?: unknown; col?: unknown } | undefined;
  const row = payload?.row;
  const col = payload?.col;
  if (
    typeof row !== 'number' ||
    typeof col !== 'number' ||
    !Number.isInteger(row) ||
    !Number.isInteger(col) ||
    !inBounds(n, row, col)
  ) {
    return { state, error: '不正な座標です' };
  }

  if (state.board[row][col] !== 0) {
    return { state, error: 'すでに石が置かれています' };
  }

  const board = state.board.map((r) => [...r]);
  board[row][col] = current.color;

  const winningPath = findHexWinningPath(board, current.color);
  if (winningPath) {
    const colorLabel = current.color === 1 ? '赤・上下' : '青・左右';
    return {
      state: {
        ...state,
        board,
        moveCount: state.moveCount + 1,
        lastMove: { row, col },
        winningPath,
        winnerId: current.id,
        phase: 'finished',
        lastLog: `${current.name} (${colorLabel}) が対辺を繋いで勝利！`,
      },
    };
  }

  const nextIndex: 0 | 1 = state.turnIndex === 0 ? 1 : 0;
  const nextPlayer = state.players[nextIndex];
  const nextColorLabel = nextPlayer.color === 1 ? '赤' : '青';

  return {
    state: {
      ...state,
      board,
      turnIndex: nextIndex,
      moveCount: state.moveCount + 1,
      lastMove: { row, col },
      lastLog: `${current.name} が着手しました。次は ${nextPlayer.name} (${nextColorLabel})`,
    },
  };
}

/**
 * 0-1 BFS による対辺連結までの最小必要手数（距離）を算出。
 * 自色石=コスト0、空きマス=コスト1、相手石=通行不可。
 */
function shortestConnectionDistance(board: HexCell[][], color: 1 | 2): number {
  const n = board.length;
  const opp: HexCell = color === 1 ? 2 : 1;
  const INF = 9999;
  const dist: number[][] = Array.from({ length: n }, () => Array<number>(n).fill(INF));
  const deque: HexCoord[] = [];

  if (color === 1) {
    for (let c = 0; c < n; c++) {
      const cell = board[0][c];
      if (cell === opp) continue;
      const cost = cell === color ? 0 : 1;
      dist[0][c] = cost;
      if (cost === 0) deque.unshift({ row: 0, col: c });
      else deque.push({ row: 0, col: c });
    }
  } else {
    for (let r = 0; r < n; r++) {
      const cell = board[r][0];
      if (cell === opp) continue;
      const cost = cell === color ? 0 : 1;
      dist[r][0] = cost;
      if (cost === 0) deque.unshift({ row: r, col: 0 });
      else deque.push({ row: r, col: 0 });
    }
  }

  while (deque.length > 0) {
    const cur = deque.shift()!;
    const curDist = dist[cur.row][cur.col];
    if ((color === 1 && cur.row === n - 1) || (color === 2 && cur.col === n - 1)) {
      return curDist;
    }

    for (const [dr, dc] of HEX_DIRS) {
      const nr = cur.row + dr;
      const nc = cur.col + dc;
      if (!inBounds(n, nr, nc)) continue;
      const cell = board[nr][nc];
      if (cell === opp) continue;
      const step = cell === color ? 0 : 1;
      const nd = curDist + step;
      if (nd < dist[nr][nc]) {
        dist[nr][nc] = nd;
        if (step === 0) deque.unshift({ row: nr, col: nc });
        else deque.push({ row: nr, col: nc });
      }
    }
  }

  return INF;
}

// 周囲6近傍を時計回り順に並べた配列（隣接3マス i, i+1, i+2 でブリッジ判定が可能）
const HEX_RING_DIRS: readonly [number, number][] = [
  [-1, 0],
  [-1, 1],
  [0, 1],
  [1, 0],
  [1, -1],
  [0, -1],
];

/**
 * 0-1 BFS によるブリッジ（仮想連結）を考慮した対辺連結距離。
 * 自色石=0、空きマス=1、両キャリア空きの仮想連結ジャンプ(自色→自色=0, 自色→空き=1)、
 * 辺ブリッジ(端から1マス内側の両キャリア空き)も考慮する。
 */
function bridgeAwareConnectionDistance(board: HexCell[][], color: 1 | 2): number {
  const n = board.length;
  const opp: HexCell = color === 1 ? 2 : 1;
  const INF = 9999;
  const total = n * n;
  const dist = new Int16Array(total);
  dist.fill(INF);

  // リングバッファ0-1デキュー
  const cap = total * 4 + 16;
  const dq = new Int16Array(cap);
  let head = total * 2;
  let tail = head;

  const pushFront = (idx: number) => {
    head--;
    dq[head] = idx;
  };
  const pushBack = (idx: number) => {
    dq[tail] = idx;
    tail++;
  };

  if (color === 1) {
    for (let c = 0; c < n; c++) {
      const cell = board[0][c];
      if (cell !== opp) {
        const cost = cell === color ? 0 : 1;
        const idx = c;
        if (cost < dist[idx]) {
          dist[idx] = cost;
          if (cost === 0) pushFront(idx);
          else pushBack(idx);
        }
      }
      // 上辺エッジブリッジ: (1, c) は (0, c) と (0, c+1) が両方空きなら上辺へ仮想連結
      if (n >= 2 && c + 1 < n && board[0][c] === 0 && board[0][c + 1] === 0) {
        const cell1 = board[1][c];
        if (cell1 !== opp) {
          const cost = cell1 === color ? 0 : 1;
          const idx1 = n + c;
          if (cost < dist[idx1]) {
            dist[idx1] = cost;
            if (cost === 0) pushFront(idx1);
            else pushBack(idx1);
          }
        }
      }
    }
  } else {
    for (let r = 0; r < n; r++) {
      const cell = board[r][0];
      if (cell !== opp) {
        const cost = cell === color ? 0 : 1;
        const idx = r * n;
        if (cost < dist[idx]) {
          dist[idx] = cost;
          if (cost === 0) pushFront(idx);
          else pushBack(idx);
        }
      }
      // 左辺エッジブリッジ: (r, 1) は (r, 0) と (r+1, 0) が両方空きなら左辺へ仮想連結
      if (n >= 2 && r + 1 < n && board[r][0] === 0 && board[r + 1][0] === 0) {
        const cell1 = board[r][1];
        if (cell1 !== opp) {
          const cost = cell1 === color ? 0 : 1;
          const idx1 = r * n + 1;
          if (cost < dist[idx1]) {
            dist[idx1] = cost;
            if (cost === 0) pushFront(idx1);
            else pushBack(idx1);
          }
        }
      }
    }
  }

  while (head < tail) {
    const idx = dq[head++];
    const curDist = dist[idx];
    const r = Math.floor(idx / n);
    const c = idx - r * n;

    if (color === 1) {
      if (r === n - 1) return curDist;
      // 下辺エッジブリッジ到達
      if (r === n - 2 && c > 0 && board[n - 1][c - 1] === 0 && board[n - 1][c] === 0) {
        return curDist;
      }
    } else {
      if (c === n - 1) return curDist;
      // 右辺エッジブリッジ到達
      if (c === n - 2 && r > 0 && board[r - 1][n - 1] === 0 && board[r][n - 1] === 0) {
        return curDist;
      }
    }

    // 通常6隣接
    for (let d = 0; d < 6; d++) {
      const nr = r + HEX_DIRS[d][0];
      const nc = c + HEX_DIRS[d][1];
      if (!inBounds(n, nr, nc)) continue;
      const cell = board[nr][nc];
      if (cell === opp) continue;
      const step = cell === color ? 0 : 1;
      const nd = curDist + step;
      const nidx = nr * n + nc;
      if (nd < dist[nidx]) {
        dist[nidx] = nd;
        if (step === 0) pushFront(nidx);
        else pushBack(nidx);
      }
    }

    // 自色石からの仮想連結（ブリッジ）ジャンプ
    if (board[r][c] === color) {
      for (let b = 0; b < 6; b++) {
        const [tdr, tdc, b1r, b1c, b2r, b2c] = BRIDGE_PATTERNS[b];
        const tr = r + tdr;
        const tc = c + tdc;
        const m1r = r + b1r;
        const m1c = c + b1c;
        const m2r = r + b2r;
        const m2c = c + b2c;
        if (!inBounds(n, tr, tc) || !inBounds(n, m1r, m1c) || !inBounds(n, m2r, m2c)) continue;
        if (board[m1r][m1c] !== 0 || board[m2r][m2c] !== 0) continue;
        const targetCell = board[tr][tc];
        if (targetCell === opp) continue;
        const step = targetCell === color ? 0 : 1;
        const nd = curDist + step;
        const tidx = tr * n + tc;
        if (nd < dist[tidx]) {
          dist[tidx] = nd;
          if (step === 0) pushFront(tidx);
          else pushBack(tidx);
        }
      }
    }
  }

  return INF;
}

/**
 * 空きマス pos のブリッジキャリア防衛・辺ブリッジ形成/防衛・相手ブリッジ切断などの戦術ボーナスを算出
 */
function scoreHexTacticalCell(
  board: HexCell[][],
  pos: HexCoord,
  myColor: 1 | 2,
  lastMove: HexCoord | null
): number {
  const n = board.length;
  const oppColor: 1 | 2 = myColor === 1 ? 2 : 1;
  let bonus = 0;

  // 1. 盤内ブリッジのキャリア防衛（相手が m1 に割り込んだら m2 に超優先ボーナス）＆相手ブリッジ切断
  for (let i = 0; i < 6; i++) {
    const [ar, ac] = HEX_RING_DIRS[i];
    const [mr, mc] = HEX_RING_DIRS[(i + 1) % 6];
    const [br, bc] = HEX_RING_DIRS[(i + 2) % 6];
    const rA = pos.row + ar;
    const cA = pos.col + ac;
    const rM = pos.row + mr;
    const cM = pos.col + mc;
    const rB = pos.row + br;
    const cB = pos.col + bc;
    if (!inBounds(n, rA, cA) || !inBounds(n, rM, cM) || !inBounds(n, rB, cB)) continue;

    const cellA = board[rA][cA];
    const cellM = board[rM][cM];
    const cellB = board[rB][cB];

    if (cellA === myColor && cellB === myColor && cellM === oppColor) {
      const urgent = lastMove && lastMove.row === rM && lastMove.col === cM;
      bonus += urgent ? 140 : 95;
    } else if (cellA === oppColor && cellB === oppColor && cellM === myColor) {
      bonus += 55;
    }
  }

  // 2. 新規ブリッジ形成
  for (const [tdr, tdc, b1r, b1c, b2r, b2c] of BRIDGE_PATTERNS) {
    const tr = pos.row + tdr;
    const tc = pos.col + tdc;
    const m1r = pos.row + b1r;
    const m1c = pos.col + b1c;
    const m2r = pos.row + b2r;
    const m2c = pos.col + b2c;
    if (
      inBounds(n, tr, tc) &&
      inBounds(n, m1r, m1c) &&
      inBounds(n, m2r, m2c) &&
      board[tr][tc] === myColor &&
      board[m1r][m1c] === 0 &&
      board[m2r][m2c] === 0
    ) {
      bonus += 12;
    }
  }

  // 3. エッジブリッジ防衛 & 形成ボーナス
  if (myColor === 1) {
    // 上辺キャリア防衛
    if (pos.row === 0 && n >= 2) {
      if (pos.col + 1 < n && board[1][pos.col] === 1 && board[0][pos.col + 1] === 2) bonus += 110;
      if (pos.col - 1 >= 0 && board[1][pos.col - 1] === 1 && board[0][pos.col - 1] === 2) bonus += 110;
    }
    // 下辺キャリア防衛
    if (pos.row === n - 1 && n >= 2) {
      if (pos.col - 1 >= 0 && board[n - 2][pos.col] === 1 && board[n - 1][pos.col - 1] === 2) bonus += 110;
      if (pos.col + 1 < n && board[n - 2][pos.col + 1] === 1 && board[n - 1][pos.col + 1] === 2) bonus += 110;
    }
    // エッジブリッジ形成
    if (pos.row === 1 && pos.col + 1 < n && board[0][pos.col] === 0 && board[0][pos.col + 1] === 0) {
      bonus += 20;
    }
    if (pos.row === n - 2 && pos.col - 1 >= 0 && board[n - 1][pos.col - 1] === 0 && board[n - 1][pos.col] === 0) {
      bonus += 20;
    }
  } else {
    // 左辺キャリア防衛
    if (pos.col === 0 && n >= 2) {
      if (pos.row + 1 < n && board[pos.row][1] === 2 && board[pos.row + 1][0] === 1) bonus += 110;
      if (pos.row - 1 >= 0 && board[pos.row - 1][1] === 2 && board[pos.row - 1][0] === 1) bonus += 110;
    }
    // 右辺キャリア防衛
    if (pos.col === n - 1 && n >= 2) {
      if (pos.row - 1 >= 0 && board[pos.row][n - 2] === 2 && board[pos.row - 1][n - 1] === 1) bonus += 110;
      if (pos.row + 1 < n && board[pos.row + 1][n - 2] === 2 && board[pos.row + 1][n - 1] === 1) bonus += 110;
    }
    // エッジブリッジ形成
    if (pos.col === 1 && pos.row + 1 < n && board[pos.row][0] === 0 && board[pos.row + 1][0] === 0) {
      bonus += 20;
    }
    if (pos.col === n - 2 && pos.row - 1 >= 0 && board[pos.row - 1][n - 1] === 0 && board[pos.row][n - 1] === 0) {
      bonus += 20;
    }
  }

  // 相手直前手への近接
  if (lastMove) {
    for (const [dr, dc] of HEX_DIRS) {
      if (pos.row + dr === lastMove.row && pos.col + dc === lastMove.col) {
        bonus += 8;
        break;
      }
    }
  }

  return bonus;
}

function evaluateHexBoardStrongest(board: HexCell[][], myColor: 1 | 2): number {
  const oppColor: 1 | 2 = myColor === 1 ? 2 : 1;
  const myBridgeDist = bridgeAwareConnectionDistance(board, myColor);
  const oppBridgeDist = bridgeAwareConnectionDistance(board, oppColor);
  const myRawDist = shortestConnectionDistance(board, myColor);
  const oppRawDist = shortestConnectionDistance(board, oppColor);

  if (myRawDist === 0) return 50000;
  if (oppRawDist === 0) return -50000;

  return (
    (oppBridgeDist - myBridgeDist) * 60 +
    (oppRawDist - myRawDist) * 14 -
    myBridgeDist * 8 +
    oppBridgeDist * 6
  );
}

function getTopLocalCandidates(
  board: HexCell[][],
  sideColor: 1 | 2,
  lastMove: HexCoord | null,
  limit: number
): HexCoord[] {
  const n = board.length;
  const center = (n - 1) / 2;
  const scored: { pos: HexCoord; score: number }[] = [];

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (board[r][c] !== 0) continue;
      const pos = { row: r, col: c };
      let score = scoreHexTacticalCell(board, pos, sideColor, lastMove);

      // 石の周囲への近接ボーナス
      let adjStones = 0;
      for (const [dr, dc] of HEX_DIRS) {
        const nr = r + dr;
        const nc = c + dc;
        if (inBounds(n, nr, nc) && board[nr][nc] !== 0) adjStones++;
      }
      score += adjStones * 6;
      const centerDist = Math.abs(r - center) + Math.abs(c - center);
      score += Math.max(0, n - centerDist) * 1.5;

      scored.push({ pos, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.pos);
}

export function computeHexBotAction(
  state: HexInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const bot = state.players[state.turnIndex];
  const myColor = bot.color;
  const oppColor: 1 | 2 = myColor === 1 ? 2 : 1;
  const n = state.board.length;
  const center = (n - 1) / 2;

  // パイルール検討: 初手が中央寄りなら奪う
  if (state.rules.swapRule && state.moveCount === 1 && state.turnIndex === 1 && state.lastMove) {
    const distFromCenter =
      Math.abs(state.lastMove.row - center) + Math.abs(state.lastMove.col - center);
    const swapThreshold =
      difficulty === 'normal' ? Math.max(1, n * 0.18) : Math.max(1.5, n * 0.28);
    if (distFromCenter <= swapThreshold) {
      return { type: 'swap' };
    }
  }

  const empties: HexCoord[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (state.board[r][c] === 0) {
        empties.push({ row: r, col: c });
      }
    }
  }
  if (empties.length === 0) return null;

  // 初手は中央付近に打つ
  if (state.moveCount === 0) {
    const mid = Math.floor(n / 2);
    if (difficulty === 'normal' && n >= 5) {
      const offsets = [
        [0, 0],
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ];
      const [dr, dc] = offsets[Math.floor(Math.random() * offsets.length)];
      return { type: 'place', payload: { row: mid + dr, col: mid + dc } };
    }
    return { type: 'place', payload: { row: mid, col: mid } };
  }

  const workBoard = state.board.map((r) => [...r]);

  // 1. 即勝ち手チェック（全難易度共通）
  for (const pos of empties) {
    workBoard[pos.row][pos.col] = myColor;
    if (findHexWinningPath(workBoard, myColor)) {
      return { type: 'place', payload: pos };
    }
    workBoard[pos.row][pos.col] = 0;
  }

  // 2. 相手の即勝ちブロックチェック（全難易度共通）
  for (const pos of empties) {
    workBoard[pos.row][pos.col] = oppColor;
    if (findHexWinningPath(workBoard, oppColor)) {
      return { type: 'place', payload: pos };
    }
    workBoard[pos.row][pos.col] = 0;
  }

  // 3. normal: 1-ply shortestConnectionDistance + pickScoredMove ノイズ
  if (difficulty === 'normal') {
    const baseMyDist = shortestConnectionDistance(workBoard, myColor);
    const baseOppDist = shortestConnectionDistance(workBoard, oppColor);
    const scored: { move: HexCoord; score: number }[] = [];

    for (const pos of empties) {
      workBoard[pos.row][pos.col] = myColor;
      const myDist = shortestConnectionDistance(workBoard, myColor);
      const oppDist = shortestConnectionDistance(workBoard, oppColor);
      workBoard[pos.row][pos.col] = 0;

      const centerDist = Math.abs(pos.row - center) + Math.abs(pos.col - center);
      const score =
        (baseMyDist - myDist) * 38 +
        (oppDist - baseOppDist) * 42 -
        myDist * 5 +
        oppDist * 3 +
        Math.max(0, n - centerDist) * 1.4;
      scored.push({ move: pos, score });
    }

    const picked = pickScoredMove(scored, 'normal', {
      normalTopK: Math.min(scored.length, 6),
    }) ?? empties[0];
    return { type: 'place', payload: picked };
  }

  // 4. strong & strongest 共通の1-ply精密スコア（ブリッジキャリア防衛＋辺ブリッジボーナス）
  const baseMyDist =
    difficulty === 'strongest'
      ? bridgeAwareConnectionDistance(workBoard, myColor)
      : shortestConnectionDistance(workBoard, myColor);
  const baseOppDist =
    difficulty === 'strongest'
      ? bridgeAwareConnectionDistance(workBoard, oppColor)
      : shortestConnectionDistance(workBoard, oppColor);

  const rootScored: { move: HexCoord; score: number }[] = [];

  for (const pos of empties) {
    workBoard[pos.row][pos.col] = myColor;
    const myDist =
      difficulty === 'strongest'
        ? bridgeAwareConnectionDistance(workBoard, myColor)
        : shortestConnectionDistance(workBoard, myColor);
    const oppDist =
      difficulty === 'strongest'
        ? bridgeAwareConnectionDistance(workBoard, oppColor)
        : shortestConnectionDistance(workBoard, oppColor);
    workBoard[pos.row][pos.col] = 0;

    let score =
      (baseMyDist - myDist) * 46 +
      (oppDist - baseOppDist) * 52 -
      myDist * 7 +
      oppDist * 5;

    score += scoreHexTacticalCell(state.board, pos, myColor, state.lastMove);

    const centerDist = Math.abs(pos.row - center) + Math.abs(pos.col - center);
    score += Math.max(0, n - centerDist) * 1.5;

    rootScored.push({ move: pos, score });
  }

  if (difficulty === 'strong') {
    const picked =
      pickScoredMove(rootScored, 'strong', {
        strongNoise: 3,
        strongTopK: 2,
      }) ?? empties[0];
    return { type: 'place', payload: picked };
  }

  // 5. strongest: 上位10〜12候補に対する 2〜3 ply アルファベータ探索（~95ms予算）
  rootScored.sort((a, b) => b.score - a.score);
  const topRoot = rootScored.slice(0, Math.min(12, rootScored.length));
  const deadline = performance.now() + 95;
  let aborted = false;
  let nodes = 0;

  const alphaBeta = (
    depth: number,
    alpha: number,
    beta: number,
    maximizing: boolean,
    lastMove: HexCoord | null
  ): number => {
    nodes++;
    if ((nodes & 15) === 0 && performance.now() >= deadline) {
      aborted = true;
      return 0;
    }

    if (depth <= 0) {
      return evaluateHexBoardStrongest(workBoard, myColor);
    }

    const sideColor: 1 | 2 = maximizing ? myColor : oppColor;
    const candidates = getTopLocalCandidates(workBoard, sideColor, lastMove, 10);
    if (candidates.length === 0) {
      return evaluateHexBoardStrongest(workBoard, myColor);
    }

    if (maximizing) {
      let best = -Infinity;
      for (const c of candidates) {
        workBoard[c.row][c.col] = myColor;
        let val: number;
        if (findHexWinningPath(workBoard, myColor)) {
          val = 50000 + depth * 100;
        } else {
          val = alphaBeta(depth - 1, alpha, beta, false, c);
        }
        workBoard[c.row][c.col] = 0;
        if (aborted) return 0;
        if (val > best) best = val;
        if (best > alpha) alpha = best;
        if (beta <= alpha) break;
      }
      return best;
    } else {
      let best = Infinity;
      for (const c of candidates) {
        workBoard[c.row][c.col] = oppColor;
        let val: number;
        if (findHexWinningPath(workBoard, oppColor)) {
          val = -50000 - depth * 100;
        } else {
          val = alphaBeta(depth - 1, alpha, beta, true, c);
        }
        workBoard[c.row][c.col] = 0;
        if (aborted) return 0;
        if (val < best) best = val;
        if (best < beta) beta = best;
        if (beta <= alpha) break;
      }
      return best;
    }
  };

  let bestPos = topRoot[0].move;

  // 反復深化: 2 ply (depth=1) -> 3 ply (depth=2)
  for (let searchDepth = 1; searchDepth <= 2; searchDepth++) {
    aborted = false;
    let iterBestPos = topRoot[0].move;
    let iterBestScore = -Infinity;
    let alpha = -Infinity;

    // 前回の最善手を先頭に並べる
    const pvIdx = topRoot.findIndex((c) => c.move.row === bestPos.row && c.move.col === bestPos.col);
    if (pvIdx > 0) {
      const [pv] = topRoot.splice(pvIdx, 1);
      topRoot.unshift(pv);
    }

    for (const item of topRoot) {
      const pos = item.move;
      workBoard[pos.row][pos.col] = myColor;
      const searchVal = alphaBeta(searchDepth, alpha, Infinity, false, pos);
      workBoard[pos.row][pos.col] = 0;
      if (aborted) break;

      // 戦術ボーナス（キャリア防衛など）を僅かに加味して同点時の精度を高める
      const combined = searchVal + item.score * 0.15;
      if (combined > iterBestScore) {
        iterBestScore = combined;
        iterBestPos = pos;
      }
      if (searchVal > alpha) alpha = searchVal;
    }

    if (!aborted) {
      bestPos = iterBestPos;
      if (iterBestScore >= 40000) break;
    } else {
      break;
    }
  }

  return { type: 'place', payload: bestPos };
}

export function sanitizeHexState(state: HexInternalState, playerId: string): HexClientState {
  const current = state.players[state.turnIndex];
  const canSwap =
    state.phase === 'playing' &&
    state.rules.swapRule &&
    state.moveCount === 1 &&
    state.turnIndex === 1 &&
    current.id === playerId;

  return {
    ...state,
    myId: playerId,
    canSwap,
  };
}
