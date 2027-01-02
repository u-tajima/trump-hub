import type { CpuDifficulty, HasamiShogiRules, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export type HasamiShogiCell = 0 | 1 | 2; // 0: empty, 1: P0 (先手・歩), 2: P1 (後手・と)

export interface HasamiShogiCoord {
  row: number;
  col: number;
}

export interface HasamiShogiPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  side: 1 | 2;
  captured: number; // 獲得した相手駒の数
}

export interface HasamiShogiMove {
  fromRow: number;
  fromCol: number;
  toRow: number;
  toCol: number;
}

export interface HasamiShogiInternalState {
  rules: HasamiShogiRules;
  players: [HasamiShogiPlayerState, HasamiShogiPlayerState];
  board: HasamiShogiCell[][]; // 9x9
  turnIndex: 0 | 1;
  moveCount: number;
  lastMove: {
    fromRow: number;
    fromCol: number;
    toRow: number;
    toCol: number;
    capturedCells: HasamiShogiCoord[];
  } | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface HasamiShogiClientState extends HasamiShogiInternalState {
  myId: string;
}

export const HASAMI_BOARD_SIZE = 9;

const ORTHO_DIRS: readonly [number, number][] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

const CORNER_CHECKS: readonly {
  corner: [number, number];
  adj1: [number, number];
  adj2: [number, number];
}[] = [
  { corner: [0, 0], adj1: [0, 1], adj2: [1, 0] },
  { corner: [0, 8], adj1: [0, 7], adj2: [1, 8] },
  { corner: [8, 0], adj1: [7, 0], adj2: [8, 1] },
  { corner: [8, 8], adj1: [7, 8], adj2: [8, 7] },
];

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < HASAMI_BOARD_SIZE && c >= 0 && c < HASAMI_BOARD_SIZE;
}

function createInitialBoard(): HasamiShogiCell[][] {
  const board: HasamiShogiCell[][] = Array.from({ length: HASAMI_BOARD_SIZE }, () =>
    Array<HasamiShogiCell>(HASAMI_BOARD_SIZE).fill(0)
  );
  // P1（後手・と）: row = 0 全9マス
  for (let c = 0; c < HASAMI_BOARD_SIZE; c++) {
    board[0][c] = 2;
  }
  // P0（先手・歩）: row = 8 全9マス
  for (let c = 0; c < HASAMI_BOARD_SIZE; c++) {
    board[8][c] = 1;
  }
  return board;
}

export function initHasamiShogi(
  playersInfo: PlayerInfo[],
  rules: HasamiShogiRules
): HasamiShogiInternalState {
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

  const players: [HasamiShogiPlayerState, HasamiShogiPlayerState] = [
    { id: p0.id, name: p0.name, isBot: p0.isBot, side: 1, captured: 0 },
    { id: p1.id, name: p1.name, isBot: p1.isBot, side: 2, captured: 0 },
  ];

  return {
    rules,
    players,
    board: createInitialBoard(),
    turnIndex: 0,
    moveCount: 0,
    lastMove: null,
    winnerId: null,
    phase: 'playing',
    lastLog: `${players[0].name}（先手・歩）のターン。相手の駒を挟んで取ろう`,
  };
}

/**
 * 指定の駒 (fromRow, fromCol) から移動できるマス一覧を返す。
 */
export function getHasamiLegalDestinations(
  board: HasamiShogiCell[][],
  fromRow: number,
  fromCol: number
): HasamiShogiCoord[] {
  if (!inBounds(fromRow, fromCol) || board[fromRow][fromCol] === 0) return [];
  const dests: HasamiShogiCoord[] = [];
  for (const [dr, dc] of ORTHO_DIRS) {
    let r = fromRow + dr;
    let c = fromCol + dc;
    while (inBounds(r, c) && board[r][c] === 0) {
      dests.push({ row: r, col: c });
      r += dr;
      c += dc;
    }
  }
  return dests;
}

/**
 * 移動後の盤面（移動済み・捕獲前）に対して、移動先 (toRow, toCol) によって発生する捕獲座標を返す。
 * 自殺的な飛び込みでは自駒は取られない。
 */
export function findHasamiCaptures(
  boardAfterMove: HasamiShogiCell[][],
  toRow: number,
  toCol: number,
  mySide: 1 | 2
): HasamiShogiCoord[] {
  const oppSide: 1 | 2 = mySide === 1 ? 2 : 1;
  const capturedMap = new Map<string, HasamiShogiCoord>();

  // 1. 上下左右4方向の直線挟み取り
  for (const [dr, dc] of ORTHO_DIRS) {
    const line: HasamiShogiCoord[] = [];
    let r = toRow + dr;
    let c = toCol + dc;
    while (inBounds(r, c) && boardAfterMove[r][c] === oppSide) {
      line.push({ row: r, col: c });
      r += dr;
      c += dc;
    }
    if (line.length > 0 && inBounds(r, c) && boardAfterMove[r][c] === mySide) {
      for (const pos of line) {
        capturedMap.set(`${pos.row},${pos.col}`, pos);
      }
    }
  }

  // 2. 角挟み（隅取り）: 四隅に相手駒があり、隣接する2マスが自駒で塞がれている場合
  for (const { corner, adj1, adj2 } of CORNER_CHECKS) {
    const [cr, cc] = corner;
    const [a1r, a1c] = adj1;
    const [a2r, a2c] = adj2;
    if (
      boardAfterMove[cr][cc] === oppSide &&
      boardAfterMove[a1r][a1c] === mySide &&
      boardAfterMove[a2r][a2c] === mySide
    ) {
      capturedMap.set(`${cr},${cc}`, { row: cr, col: cc });
    }
  }

  return Array.from(capturedMap.values());
}

/**
 * 移動が合法か検証し、合法なら移動・捕獲後の盤面と捕獲座標を返す。
 */
export function simulateHasamiMove(
  board: HasamiShogiCell[][],
  move: HasamiShogiMove,
  side: 1 | 2
): { valid: boolean; nextBoard?: HasamiShogiCell[][]; captures: HasamiShogiCoord[] } {
  const { fromRow, fromCol, toRow, toCol } = move;
  if (
    !Number.isInteger(fromRow) ||
    !Number.isInteger(fromCol) ||
    !Number.isInteger(toRow) ||
    !Number.isInteger(toCol) ||
    !inBounds(fromRow, fromCol) ||
    !inBounds(toRow, toCol)
  ) {
    return { valid: false, captures: [] };
  }

  if (board[fromRow][fromCol] !== side || board[toRow][toCol] !== 0) {
    return { valid: false, captures: [] };
  }

  const sameRow = fromRow === toRow;
  const sameCol = fromCol === toCol;
  if ((!sameRow && !sameCol) || (sameRow && sameCol)) {
    return { valid: false, captures: [] };
  }

  const dr = Math.sign(toRow - fromRow);
  const dc = Math.sign(toCol - fromCol);
  let r = fromRow + dr;
  let c = fromCol + dc;
  while (r !== toRow || c !== toCol) {
    if (board[r][c] !== 0) {
      return { valid: false, captures: [] };
    }
    r += dr;
    c += dc;
  }

  const nextBoard = board.map((row) => [...row]);
  nextBoard[fromRow][fromCol] = 0;
  nextBoard[toRow][toCol] = side;

  const captures = findHasamiCaptures(nextBoard, toRow, toCol, side);
  for (const pos of captures) {
    nextBoard[pos.row][pos.col] = 0;
  }

  return { valid: true, nextBoard, captures };
}

function countPieces(board: HasamiShogiCell[][], side: 1 | 2): number {
  let count = 0;
  for (let r = 0; r < HASAMI_BOARD_SIZE; r++) {
    for (let c = 0; c < HASAMI_BOARD_SIZE; c++) {
      if (board[r][c] === side) count++;
    }
  }
  return count;
}

function hasAnyLegalMove(board: HasamiShogiCell[][], side: 1 | 2): boolean {
  for (let r = 0; r < HASAMI_BOARD_SIZE; r++) {
    for (let c = 0; c < HASAMI_BOARD_SIZE; c++) {
      if (board[r][c] !== side) continue;
      for (const [dr, dc] of ORTHO_DIRS) {
        const nr = r + dr;
        const nc = c + dc;
        if (inBounds(nr, nc) && board[nr][nc] === 0) return true;
      }
    }
  }
  return false;
}

export function applyHasamiShogiAction(
  state: HasamiShogiInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: HasamiShogiInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }
  if (action.type !== 'move') {
    return { state, error: '不明なアクションです' };
  }

  const payload = action.payload as
    | { fromRow?: unknown; fromCol?: unknown; toRow?: unknown; toCol?: unknown }
    | undefined;
  const fromRow = payload?.fromRow;
  const fromCol = payload?.fromCol;
  const toRow = payload?.toRow;
  const toCol = payload?.toCol;

  if (
    typeof fromRow !== 'number' ||
    typeof fromCol !== 'number' ||
    typeof toRow !== 'number' ||
    typeof toCol !== 'number' ||
    !Number.isInteger(fromRow) ||
    !Number.isInteger(fromCol) ||
    !Number.isInteger(toRow) ||
    !Number.isInteger(toCol)
  ) {
    return { state, error: '不正な座標です' };
  }

  const sim = simulateHasamiMove(
    state.board,
    { fromRow, fromCol, toRow, toCol },
    current.side
  );
  if (!sim.valid || !sim.nextBoard) {
    return { state, error: 'そのマスには移動できません' };
  }

  const nextPlayers: [HasamiShogiPlayerState, HasamiShogiPlayerState] = [
    { ...state.players[0] },
    { ...state.players[1] },
  ];
  nextPlayers[state.turnIndex].captured += sim.captures.length;

  const oppIndex: 0 | 1 = state.turnIndex === 0 ? 1 : 0;
  const oppPlayer = nextPlayers[oppIndex];
  const oppRemaining = countPieces(sim.nextBoard, oppPlayer.side);
  const myCaptured = nextPlayers[state.turnIndex].captured;
  const moveCount = state.moveCount + 1;
  const lastMove = {
    fromRow,
    fromCol,
    toRow,
    toCol,
    capturedCells: sim.captures,
  };

  // 勝利判定: 目標枚数到達 or 相手の残り駒1枚以下 or 相手に合法手なし
  if (
    myCaptured >= state.rules.captureTarget ||
    oppRemaining <= 1 ||
    !hasAnyLegalMove(sim.nextBoard, oppPlayer.side)
  ) {
    const reason =
      myCaptured >= state.rules.captureTarget
        ? `${myCaptured}枚獲得して`
        : oppRemaining <= 1
        ? '相手の駒を1枚以下にして'
        : '相手の動きを封じて';
    return {
      state: {
        ...state,
        players: nextPlayers,
        board: sim.nextBoard,
        moveCount,
        lastMove,
        winnerId: current.id,
        phase: 'finished',
        lastLog: `${current.name} が${reason}勝利！`,
      },
    };
  }

  const nextLabel = oppPlayer.side === 1 ? '歩' : 'と';
  const logMsg =
    sim.captures.length > 0
      ? `${current.name} が相手の駒を${sim.captures.length}枚挟んで獲得！（計${myCaptured}/${state.rules.captureTarget}）次は ${oppPlayer.name}（${nextLabel}）`
      : `${current.name} が駒を動かしました。次は ${oppPlayer.name}（${nextLabel}）`;

  return {
    state: {
      ...state,
      players: nextPlayers,
      board: sim.nextBoard,
      turnIndex: oppIndex,
      moveCount,
      lastMove,
      lastLog: logMsg,
    },
  };
}

/**
 * 盤面上で oppSide が次ターンに 1 手で最大何枚捕獲できるか（簡易脅威チェック）
 */
function maxOpponentImmediateCapture(
  board: HasamiShogiCell[][],
  oppSide: 1 | 2
): number {
  let maxCap = 0;
  for (let r = 0; r < HASAMI_BOARD_SIZE; r++) {
    for (let c = 0; c < HASAMI_BOARD_SIZE; c++) {
      if (board[r][c] !== oppSide) continue;
      for (const [dr, dc] of ORTHO_DIRS) {
        let nr = r + dr;
        let nc = c + dc;
        while (inBounds(nr, nc) && board[nr][nc] === 0) {
          board[r][c] = 0;
          board[nr][nc] = oppSide;
          const caps = findHasamiCaptures(board, nr, nc, oppSide);
          board[nr][nc] = 0;
          board[r][c] = oppSide;
          if (caps.length > maxCap) {
            maxCap = caps.length;
            if (maxCap >= 2) return maxCap;
          }
          nr += dr;
          nc += dc;
        }
      }
    }
  }
  return maxCap;
}

function getHasamiNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

interface OrderedHasamiMove {
  move: HasamiShogiMove;
  capCount: number;
  orderScore: number;
}

function generateOrderedHasamiMoves(
  board: HasamiShogiCell[][],
  side: 1 | 2,
  limit?: number
): OrderedHasamiMove[] {
  const oppSide: 1 | 2 = side === 1 ? 2 : 1;
  const result: OrderedHasamiMove[] = [];

  for (let r = 0; r < HASAMI_BOARD_SIZE; r++) {
    for (let c = 0; c < HASAMI_BOARD_SIZE; c++) {
      if (board[r][c] !== side) continue;
      for (const [dr, dc] of ORTHO_DIRS) {
        let nr = r + dr;
        let nc = c + dc;
        while (inBounds(nr, nc) && board[nr][nc] === 0) {
          board[r][c] = 0;
          board[nr][nc] = side;
          const caps = findHasamiCaptures(board, nr, nc, side);
          board[nr][nc] = 0;
          board[r][c] = side;

          const capCount = caps.length;
          let order = capCount * 420 + (capCount >= 2 ? 200 : 0);

          const centerDist = Math.abs(nr - 4) + Math.abs(nc - 4);
          order += Math.max(0, 8 - centerDist) * 3;

          if ((nr === 0 || nr === 8) && (nc === 0 || nc === 8)) {
            order -= 26;
          }

          // Adjacent enemy pressure & friendly support
          for (const [adr, adc] of ORTHO_DIRS) {
            const ar = nr + adr;
            const ac = nc + adc;
            if (!inBounds(ar, ac) || (ar === r && ac === c)) continue;
            const cell = board[ar][ac];
            if (cell === oppSide) order += 12;
            else if (cell === side) order += 6;
          }

          result.push({
            move: { fromRow: r, fromCol: c, toRow: nr, toCol: nc },
            capCount,
            orderScore: order,
          });

          nr += dr;
          nc += dc;
        }
      }
    }
  }

  result.sort((a, b) => b.orderScore - a.orderScore);
  return limit !== undefined && result.length > limit ? result.slice(0, limit) : result;
}

function evaluateHasamiBoard(
  board: HasamiShogiCell[][],
  botSide: 1 | 2,
  botCaptured: number,
  oppCaptured: number,
  captureTarget: number,
  enhanced: boolean
): number {
  const oppSide: 1 | 2 = botSide === 1 ? 2 : 1;

  if (botCaptured >= captureTarget) return 100000;
  if (oppCaptured >= captureTarget) return -100000;

  let botPieces = 0;
  let oppPieces = 0;
  let score = (botCaptured - oppCaptured) * 185;

  // 勝利リーチボーナス・ピンチ警告
  if (botCaptured === captureTarget - 1) score += 70;
  if (oppCaptured === captureTarget - 1) score -= 80;

  for (let r = 0; r < HASAMI_BOARD_SIZE; r++) {
    for (let c = 0; c < HASAMI_BOARD_SIZE; c++) {
      const cell = board[r][c];
      if (cell === 0) continue;

      const isBot = cell === botSide;
      if (isBot) botPieces++;
      else oppPieces++;

      const sign = isBot ? 1 : -1;
      const otherSide: 1 | 2 = isBot ? oppSide : botSide;

      // 中央支配
      const centerDist = Math.abs(r - 4) + Math.abs(c - 4);
      let pieceScore = Math.max(0, 8 - centerDist) * 3.2;

      // 四隅の角挟みリスク
      const isCorner = (r === 0 || r === 8) && (c === 0 || c === 8);
      if (isCorner) {
        pieceScore -= 24;
      }

      if (enhanced) {
        let orthoOwn = 0;
        let orthoOpp = 0;
        let diagOwn = 0;

        for (const [dr, dc] of ORTHO_DIRS) {
          const nr = r + dr;
          const nc = c + dc;
          if (!inBounds(nr, nc)) continue;
          const nb = board[nr][nc];
          if (nb === cell) orthoOwn++;
          else if (nb === otherSide) orthoOpp++;
        }

        for (const [dr, dc] of [
          [-1, -1],
          [-1, 1],
          [1, -1],
          [1, 1],
        ] as const) {
          const nr = r + dr;
          const nc = c + dc;
          if (inBounds(nr, nc) && board[nr][nc] === cell) {
            diagOwn++;
          }
        }

        // 孤立駒ペナルティ（味方の援護がなく挟まれやすい駒）
        if (orthoOwn === 0 && diagOwn === 0) {
          const exposed = r >= 1 && r <= 7 && c >= 1 && c <= 7;
          pieceScore -= exposed ? 28 : 16;
        } else if (orthoOwn >= 1) {
          // 連携陣形ボーナス（並び合っていると片側から挟まれにくい）
          pieceScore += orthoOwn === 1 ? 10 : 15;
        }

        // 包囲・半挟み（フランク）陣形評価
        // 自分の片側に敵駒があり、反対側が空マスなら挟まれる危険（＝敵側のフランク優勢）
        for (const [dr, dc] of [
          [1, 0],
          [0, 1],
        ] as const) {
          const r1 = r - dr;
          const c1 = c - dc;
          const r2 = r + dr;
          const c2 = c + dc;
          if (!inBounds(r1, c1) || !inBounds(r2, c2)) continue;
          const a = board[r1][c1];
          const b = board[r2][c2];
          if ((a === otherSide && b === 0) || (b === otherSide && a === 0)) {
            pieceScore -= 16;
          }
        }

        // 四隅で隣接1マスに敵が迫っている場合は強く減点
        if (isCorner && orthoOpp >= 1) {
          pieceScore -= 30;
        }
      }

      score += sign * pieceScore;
    }
  }

  if (oppPieces <= 1) return 100000;
  if (botPieces <= 1) return -100000;

  return score;
}

interface HasamiSearchCtx {
  deadline: number;
  aborted: boolean;
}

function hasamiAlphaBeta(
  board: HasamiShogiCell[][],
  sideToMove: 1 | 2,
  botSide: 1 | 2,
  botCaptured: number,
  oppCaptured: number,
  captureTarget: number,
  depth: number,
  ply: number,
  alpha: number,
  beta: number,
  branchLimits: readonly number[],
  enhanced: boolean,
  ctx: HasamiSearchCtx
): number {
  if (ctx.aborted || getHasamiNow() >= ctx.deadline) {
    ctx.aborted = true;
    return evaluateHasamiBoard(board, botSide, botCaptured, oppCaptured, captureTarget, enhanced);
  }

  if (botCaptured >= captureTarget) return 100000 - ply * 100;
  if (oppCaptured >= captureTarget) return -100000 + ply * 100;

  if (depth <= 0) {
    let val = evaluateHasamiBoard(board, botSide, botCaptured, oppCaptured, captureTarget, enhanced);
    // 奇数深さ(3-ply)の末端は相手手番なので、相手の即捕獲脅威を軽く織り込んで地平線効果を軽減
    if (enhanced && sideToMove !== botSide) {
      const oppThreat = maxOpponentImmediateCapture(board, sideToMove);
      if (oppCaptured + oppThreat >= captureTarget) {
        return -95000 + ply * 100;
      }
      val -= oppThreat * 125;
    }
    return val;
  }

  const oppOfMover: 1 | 2 = sideToMove === 1 ? 2 : 1;
  const limit = branchLimits[Math.min(ply, branchLimits.length - 1)];
  const ordered = generateOrderedHasamiMoves(board, sideToMove, limit);

  if (ordered.length === 0) {
    // 動ける手がない＝負け
    return sideToMove === botSide ? -100000 + ply * 100 : 100000 - ply * 100;
  }

  const isMaximizing = sideToMove === botSide;

  if (isMaximizing) {
    let best = -Infinity;
    for (const item of ordered) {
      if (getHasamiNow() >= ctx.deadline) {
        ctx.aborted = true;
        break;
      }
      const { move } = item;
      board[move.fromRow][move.fromCol] = 0;
      board[move.toRow][move.toCol] = sideToMove;
      const caps = findHasamiCaptures(board, move.toRow, move.toCol, sideToMove);
      for (const pos of caps) board[pos.row][pos.col] = 0;

      const nextBotCap = botCaptured + caps.length;
      const val =
        nextBotCap >= captureTarget || countPieces(board, oppOfMover) <= 1
          ? 100000 - ply * 100
          : hasamiAlphaBeta(
              board,
              oppOfMover,
              botSide,
              nextBotCap,
              oppCaptured,
              captureTarget,
              depth - 1,
              ply + 1,
              alpha,
              beta,
              branchLimits,
              enhanced,
              ctx
            );

      for (const pos of caps) board[pos.row][pos.col] = oppOfMover;
      board[move.toRow][move.toCol] = 0;
      board[move.fromRow][move.fromCol] = sideToMove;

      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (beta <= alpha || ctx.aborted) break;
    }
    return best === -Infinity
      ? evaluateHasamiBoard(board, botSide, botCaptured, oppCaptured, captureTarget, enhanced)
      : best;
  } else {
    let best = Infinity;
    for (const item of ordered) {
      if (getHasamiNow() >= ctx.deadline) {
        ctx.aborted = true;
        break;
      }
      const { move } = item;
      board[move.fromRow][move.fromCol] = 0;
      board[move.toRow][move.toCol] = sideToMove;
      const caps = findHasamiCaptures(board, move.toRow, move.toCol, sideToMove);
      for (const pos of caps) board[pos.row][pos.col] = 0;

      const nextOppCap = oppCaptured + caps.length;
      const val =
        nextOppCap >= captureTarget || countPieces(board, oppOfMover) <= 1
          ? -100000 + ply * 100
          : hasamiAlphaBeta(
              board,
              oppOfMover,
              botSide,
              botCaptured,
              nextOppCap,
              captureTarget,
              depth - 1,
              ply + 1,
              alpha,
              beta,
              branchLimits,
              enhanced,
              ctx
            );

      for (const pos of caps) board[pos.row][pos.col] = oppOfMover;
      board[move.toRow][move.toCol] = 0;
      board[move.fromRow][move.fromCol] = sideToMove;

      if (val < best) best = val;
      if (best < beta) beta = best;
      if (beta <= alpha || ctx.aborted) break;
    }
    return best === Infinity
      ? evaluateHasamiBoard(board, botSide, botCaptured, oppCaptured, captureTarget, enhanced)
      : best;
  }
}

export function computeHasamiShogiBotAction(
  state: HasamiShogiInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const bot = state.players[state.turnIndex];
  const opp = state.players[state.turnIndex === 0 ? 1 : 0];
  const captureTarget = state.rules.captureTarget;

  const simBoard = state.board.map((row) => [...row]);
  const allOrdered = generateOrderedHasamiMoves(simBoard, bot.side);
  if (allOrdered.length === 0) return null;
  if (allOrdered.length === 1) {
    return { type: 'move', payload: allOrdered[0].move };
  }

  // 即勝利手（目標枚数到達 / 相手残り1枚以下 / 相手不動）は全難易度で即決
  for (const item of allOrdered) {
    const { move } = item;
    simBoard[move.fromRow][move.fromCol] = 0;
    simBoard[move.toRow][move.toCol] = bot.side;
    const caps = findHasamiCaptures(simBoard, move.toRow, move.toCol, bot.side);
    for (const pos of caps) simBoard[pos.row][pos.col] = 0;

    const isInstantWin =
      bot.captured + caps.length >= captureTarget ||
      countPieces(simBoard, opp.side) <= 1 ||
      !hasAnyLegalMove(simBoard, opp.side);

    for (const pos of caps) simBoard[pos.row][pos.col] = opp.side;
    simBoard[move.toRow][move.toCol] = 0;
    simBoard[move.fromRow][move.fromCol] = bot.side;

    if (isInstantWin) {
      return { type: 'move', payload: move };
    }
  }

  // --- normal: 1手読み（反撃ペナルティ半減）+ pickScoredMove ノイズ ---
  if (difficulty === 'normal') {
    const scored: { move: HasamiShogiMove; score: number }[] = [];

    for (const item of allOrdered) {
      const { move } = item;
      const sim = simulateHasamiMove(state.board, move, bot.side);
      if (!sim.valid || !sim.nextBoard) continue;

      const capCount = sim.captures.length;
      let score = 0;
      score += capCount * 140 + (capCount >= 2 ? 60 : 0);

      // 相手の反撃捕獲リスクを半減させてカジュアルな隙を作る
      const oppThreat = maxOpponentImmediateCapture(sim.nextBoard, opp.side);
      score -= oppThreat * 58;

      const centerDist = Math.abs(move.toRow - 4) + Math.abs(move.toCol - 4);
      score += Math.max(0, 8 - centerDist) * 3.2;

      const isCorner =
        (move.toRow === 0 || move.toRow === 8) && (move.toCol === 0 || move.toCol === 8);
      if (isCorner) score -= 24;

      for (const [dr, dc] of ORTHO_DIRS) {
        const nr = move.toRow + dr;
        const nc = move.toCol + dc;
        if (inBounds(nr, nc) && sim.nextBoard[nr][nc] === opp.side) {
          score += 6;
        }
      }

      scored.push({ move, score });
    }

    const chosen = pickScoredMove(scored, 'normal', { normalNoise: 38, normalTopK: 5 });
    return { type: 'move', payload: chosen ?? allOrdered[0].move };
  }

  // --- strong: 上位16手に対する2手読みミニマックス (相手上位14手, ~45ms) ---
  if (difficulty === 'strong') {
    const startTime = getHasamiNow();
    const ctx: HasamiSearchCtx = { deadline: startTime + 45, aborted: false };
    const rootPool = allOrdered.slice(0, Math.min(16, allOrdered.length));
    const branchLimits = [14] as const;

    let bestMove = rootPool[0].move;
    let bestScore = -Infinity;
    let alpha = -Infinity;

    for (const item of rootPool) {
      if (getHasamiNow() >= ctx.deadline) break;
      const { move } = item;
      simBoard[move.fromRow][move.fromCol] = 0;
      simBoard[move.toRow][move.toCol] = bot.side;
      const caps = findHasamiCaptures(simBoard, move.toRow, move.toCol, bot.side);
      for (const pos of caps) simBoard[pos.row][pos.col] = 0;

      const val = hasamiAlphaBeta(
        simBoard,
        opp.side,
        bot.side,
        bot.captured + caps.length,
        opp.captured,
        captureTarget,
        1,
        0,
        alpha,
        Infinity,
        branchLimits,
        false,
        ctx
      );

      for (const pos of caps) simBoard[pos.row][pos.col] = opp.side;
      simBoard[move.toRow][move.toCol] = 0;
      simBoard[move.fromRow][move.fromCol] = bot.side;

      const score = val + (Math.random() - 0.5) * 4;
      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
      if (score > alpha) alpha = score;
      if (ctx.aborted) break;
    }

    return { type: 'move', payload: bestMove };
  }

  // --- strongest: 3手読み Alpha-Beta (top 18 -> 12 -> 10, ~95ms) + 孤立駒減点・包囲/連携陣形評価 ---
  const startTime = getHasamiNow();
  const ctx: HasamiSearchCtx = { deadline: startTime + 95, aborted: false };
  const rootPool = allOrdered.slice(0, Math.min(18, allOrdered.length));
  const branchLimits = [12, 10] as const;

  let bestMove = rootPool[0].move;
  let bestScore = -Infinity;
  let alpha = -Infinity;

  for (const item of rootPool) {
    if (getHasamiNow() >= ctx.deadline) break;
    const { move } = item;
    simBoard[move.fromRow][move.fromCol] = 0;
    simBoard[move.toRow][move.toCol] = bot.side;
    const caps = findHasamiCaptures(simBoard, move.toRow, move.toCol, bot.side);
    for (const pos of caps) simBoard[pos.row][pos.col] = 0;

    const val = hasamiAlphaBeta(
      simBoard,
      opp.side,
      bot.side,
      bot.captured + caps.length,
      opp.captured,
      captureTarget,
      2,
      0,
      alpha,
      Infinity,
      branchLimits,
      true,
      ctx
    );

    for (const pos of caps) simBoard[pos.row][pos.col] = opp.side;
    simBoard[move.toRow][move.toCol] = 0;
    simBoard[move.fromRow][move.fromCol] = bot.side;

    if (ctx.aborted && bestScore > -Infinity) break;

    if (val > bestScore) {
      bestScore = val;
      bestMove = move;
    }
    if (val > alpha) alpha = val;
    if (bestScore >= 90000) break;
  }

  return { type: 'move', payload: bestMove };
}

export function sanitizeHasamiShogiState(
  state: HasamiShogiInternalState,
  playerId: string
): HasamiShogiClientState {
  return {
    ...state,
    myId: playerId,
  };
}
