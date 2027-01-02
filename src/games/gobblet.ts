import type { CpuDifficulty, GobbletRules, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export type GobbletSize = 1 | 2 | 3;

export interface GobbletPiece {
  owner: 0 | 1;
  size: GobbletSize;
}

export interface GobbletCoord {
  row: number;
  col: number;
}

export interface GobbletPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  side: 0 | 1; // 0: アンバー/オレンジ, 1: スカイブルー
}

export type GobbletReserves = {
  1: number;
  2: number;
  3: number;
};

export interface GobbletVisibleCell {
  top: GobbletPiece | null;
  depth: number;
}

export interface GobbletLastMove {
  kind: 'place' | 'move';
  owner: 0 | 1;
  size: GobbletSize;
  from: GobbletCoord | null;
  to: GobbletCoord;
}

export interface GobbletInternalState {
  rules: GobbletRules;
  players: [GobbletPlayerState, GobbletPlayerState];
  board: GobbletPiece[][][]; // 3x3, stack bottom -> top
  reserves: [GobbletReserves, GobbletReserves];
  turnIndex: 0 | 1;
  moveCount: number;
  lastMove: GobbletLastMove | null;
  winningLine: GobbletCoord[];
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface GobbletClientState extends Omit<GobbletInternalState, 'board'> {
  visibleBoard: GobbletVisibleCell[][];
  myId: string;
}

const BOARD_SIZE = 3;

const WIN_LINES: readonly [GobbletCoord, GobbletCoord, GobbletCoord][] = [
  // 横
  [
    { row: 0, col: 0 },
    { row: 0, col: 1 },
    { row: 0, col: 2 },
  ],
  [
    { row: 1, col: 0 },
    { row: 1, col: 1 },
    { row: 1, col: 2 },
  ],
  [
    { row: 2, col: 0 },
    { row: 2, col: 1 },
    { row: 2, col: 2 },
  ],
  // 縦
  [
    { row: 0, col: 0 },
    { row: 1, col: 0 },
    { row: 2, col: 0 },
  ],
  [
    { row: 0, col: 1 },
    { row: 1, col: 1 },
    { row: 2, col: 1 },
  ],
  [
    { row: 0, col: 2 },
    { row: 1, col: 2 },
    { row: 2, col: 2 },
  ],
  // 斜め
  [
    { row: 0, col: 0 },
    { row: 1, col: 1 },
    { row: 2, col: 2 },
  ],
  [
    { row: 0, col: 2 },
    { row: 1, col: 1 },
    { row: 2, col: 0 },
  ],
];

const SIZE_LABEL: Record<GobbletSize, string> = {
  1: '小',
  2: '中',
  3: '大',
};

function isValidCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < BOARD_SIZE;
}

function isValidSize(v: unknown): v is GobbletSize {
  return v === 1 || v === 2 || v === 3;
}

function getTop(board: GobbletPiece[][][], r: number, c: number): GobbletPiece | null {
  const stack = board[r][c];
  return stack.length > 0 ? stack[stack.length - 1] : null;
}

function cloneBoard(board: GobbletPiece[][][]): GobbletPiece[][][] {
  return board.map((row) => row.map((stack) => stack.map((p) => ({ ...p }))));
}

function cloneReserves(
  reserves: [GobbletReserves, GobbletReserves]
): [GobbletReserves, GobbletReserves] {
  return [{ ...reserves[0] }, { ...reserves[1] }];
}

function findWinningLine(board: GobbletPiece[][][], owner: 0 | 1): GobbletCoord[] | null {
  for (const line of WIN_LINES) {
    if (
      line.every(({ row, col }) => {
        const top = getTop(board, row, col);
        return top !== null && top.owner === owner;
      })
    ) {
      return line.map((c) => ({ ...c }));
    }
  }
  return null;
}

type GobbletMoveAction =
  | { type: 'place'; payload: { size: GobbletSize; toRow: number; toCol: number } }
  | {
      type: 'move';
      payload: { fromRow: number; fromCol: number; toRow: number; toCol: number };
    };

function getLegalActionsFor(
  board: GobbletPiece[][][],
  reserves: [GobbletReserves, GobbletReserves],
  side: 0 | 1,
  allowBoardMove: boolean
): GobbletMoveAction[] {
  const actions: GobbletMoveAction[] = [];

  // 1. 控え駒を配置
  for (const size of [1, 2, 3] as GobbletSize[]) {
    if (reserves[side][size] <= 0) continue;
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const top = getTop(board, r, c);
        if (!top || top.size < size) {
          actions.push({ type: 'place', payload: { size, toRow: r, toCol: c } });
        }
      }
    }
  }

  // 2. 盤上の自駒を移動
  if (allowBoardMove) {
    for (let fr = 0; fr < BOARD_SIZE; fr++) {
      for (let fc = 0; fc < BOARD_SIZE; fc++) {
        const fromTop = getTop(board, fr, fc);
        if (!fromTop || fromTop.owner !== side) continue;
        for (let tr = 0; tr < BOARD_SIZE; tr++) {
          for (let tc = 0; tc < BOARD_SIZE; tc++) {
            if (fr === tr && fc === tc) continue;
            const toTop = getTop(board, tr, tc);
            if (!toTop || toTop.size < fromTop.size) {
              actions.push({
                type: 'move',
                payload: { fromRow: fr, fromCol: fc, toRow: tr, toCol: tc },
              });
            }
          }
        }
      }
    }
  }

  return actions;
}

export function initGobblet(
  playersInfo: PlayerInfo[],
  rules: GobbletRules
): GobbletInternalState {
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

  const board: GobbletPiece[][][] = Array.from({ length: BOARD_SIZE }, () =>
    Array.from({ length: BOARD_SIZE }, () => [])
  );

  return {
    rules: { allowBoardMove: rules.allowBoardMove ?? true },
    players: [
      { id: p0.id, name: p0.name, isBot: p0.isBot, side: 0 },
      { id: p1.id, name: p1.name, isBot: p1.isBot, side: 1 },
    ],
    board,
    reserves: [
      { 1: 2, 2: 2, 3: 2 },
      { 1: 2, 2: 2, 3: 2 },
    ],
    turnIndex: 0,
    moveCount: 0,
    lastMove: null,
    winningLine: [],
    winnerId: null,
    phase: 'playing',
    lastLog: `${p0.name} の先手で対局開始！`,
  };
}

export function applyGobbletAction(
  state: GobbletInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: GobbletInternalState; error?: string } {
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

  const nextBoard = cloneBoard(state.board);
  const nextReserves = cloneReserves(state.reserves);
  let lastMove: GobbletLastMove;
  let actionDesc = '';

  if (action.type === 'place') {
    const payload = action.payload as
      | { size?: unknown; toRow?: unknown; toCol?: unknown }
      | undefined;
    if (!payload || !isValidSize(payload.size) || !isValidCoord(payload.toRow) || !isValidCoord(payload.toCol)) {
      return { state, error: '配置パラメータが不正です' };
    }
    const { size, toRow, toCol } = payload;
    if (nextReserves[side][size] <= 0) {
      return { state, error: `${SIZE_LABEL[size]}駒の控えがありません` };
    }
    const targetTop = getTop(nextBoard, toRow, toCol);
    if (targetTop && targetTop.size >= size) {
      return { state, error: 'より小さい駒の上か空きマスにしか置けません' };
    }

    nextReserves[side][size] -= 1;
    nextBoard[toRow][toCol].push({ owner: side, size });
    lastMove = {
      kind: 'place',
      owner: side,
      size,
      from: null,
      to: { row: toRow, col: toCol },
    };
    actionDesc = targetTop
      ? `${current.name} が ${SIZE_LABEL[size]}駒をかぶせました`
      : `${current.name} が ${SIZE_LABEL[size]}駒を置きました`;
  } else if (action.type === 'move') {
    if (!state.rules.allowBoardMove) {
      return { state, error: 'このルールでは盤上の駒を移動できません' };
    }
    const payload = action.payload as
      | { fromRow?: unknown; fromCol?: unknown; toRow?: unknown; toCol?: unknown }
      | undefined;
    if (
      !payload ||
      !isValidCoord(payload.fromRow) ||
      !isValidCoord(payload.fromCol) ||
      !isValidCoord(payload.toRow) ||
      !isValidCoord(payload.toCol)
    ) {
      return { state, error: '移動座標が不正です' };
    }
    const { fromRow, fromCol, toRow, toCol } = payload;
    if (fromRow === toRow && fromCol === toCol) {
      return { state, error: '同じマスには移動できません' };
    }
    const fromTop = getTop(nextBoard, fromRow, fromCol);
    if (!fromTop || fromTop.owner !== side) {
      return { state, error: '移動元に自分の駒がありません' };
    }
    const toTop = getTop(nextBoard, toRow, toCol);
    if (toTop && toTop.size >= fromTop.size) {
      return { state, error: 'より小さい駒の上か空きマスにしか移動できません' };
    }

    const popped = nextBoard[fromRow][fromCol].pop()!;
    nextBoard[toRow][toCol].push(popped);
    lastMove = {
      kind: 'move',
      owner: side,
      size: popped.size,
      from: { row: fromRow, col: fromCol },
      to: { row: toRow, col: toCol },
    };
    actionDesc = toTop
      ? `${current.name} が盤上の${SIZE_LABEL[popped.size]}駒を移動してかぶせました`
      : `${current.name} が盤上の${SIZE_LABEL[popped.size]}駒を移動しました`;
  } else {
    return { state, error: '未対応のアクションです' };
  }

  // 公式準拠の勝敗判定：相手の3目が成立していたら（両者同時でも）相手の勝利
  const oppLine = findWinningLine(nextBoard, oppSide);
  const myLine = findWinningLine(nextBoard, side);

  if (oppLine) {
    const exposedReason = myLine
      ? '同時3目成立（相手ライン露出のため相手勝利）！'
      : '下の駒が露出し相手の3目が完成！';
    return {
      state: {
        ...state,
        board: nextBoard,
        reserves: nextReserves,
        moveCount: state.moveCount + 1,
        lastMove,
        winningLine: oppLine,
        winnerId: opponent.id,
        phase: 'finished',
        lastLog: `${exposedReason} ${opponent.name} の勝利！`,
      },
    };
  }

  if (myLine) {
    return {
      state: {
        ...state,
        board: nextBoard,
        reserves: nextReserves,
        moveCount: state.moveCount + 1,
        lastMove,
        winningLine: myLine,
        winnerId: current.id,
        phase: 'finished',
        lastLog: `${current.name} が3目並べて勝利！`,
      },
    };
  }

  // 次の手番プレイヤーに合法手があるか確認
  const nextLegal = getLegalActionsFor(
    nextBoard,
    nextReserves,
    oppSide,
    state.rules.allowBoardMove
  );
  if (nextLegal.length === 0) {
    return {
      state: {
        ...state,
        board: nextBoard,
        reserves: nextReserves,
        turnIndex: oppSide,
        moveCount: state.moveCount + 1,
        lastMove,
        winningLine: [],
        winnerId: null,
        phase: 'finished',
        lastLog: '合法手がなくなったため引き分け！',
      },
    };
  }

  return {
    state: {
      ...state,
      board: nextBoard,
      reserves: nextReserves,
      turnIndex: oppSide,
      moveCount: state.moveCount + 1,
      lastMove,
      winningLine: [],
      lastLog: actionDesc,
    },
  };
}

export function sanitizeGobbletState(
  state: GobbletInternalState,
  playerId: string
): GobbletClientState {
  const { board, ...rest } = state;
  const visibleBoard: GobbletVisibleCell[][] = board.map((row) =>
    row.map((stack) => ({
      top: stack.length > 0 ? { ...stack[stack.length - 1] } : null,
      depth: stack.length,
    }))
  );
  return {
    ...rest,
    visibleBoard,
    myId: playerId,
  };
}

function hasWinningLine(board: GobbletPiece[][][], owner: 0 | 1): boolean {
  for (let i = 0; i < WIN_LINES.length; i++) {
    const line = WIN_LINES[i];
    const t0 = getTop(board, line[0].row, line[0].col);
    if (!t0 || t0.owner !== owner) continue;
    const t1 = getTop(board, line[1].row, line[1].col);
    if (!t1 || t1.owner !== owner) continue;
    const t2 = getTop(board, line[2].row, line[2].col);
    if (!t2 || t2.owner !== owner) continue;
    return true;
  }
  return false;
}

function makeGobbletMove(
  board: GobbletPiece[][][],
  reserves: [GobbletReserves, GobbletReserves],
  side: 0 | 1,
  act: GobbletMoveAction
): void {
  if (act.type === 'place') {
    reserves[side][act.payload.size] -= 1;
    board[act.payload.toRow][act.payload.toCol].push({ owner: side, size: act.payload.size });
  } else {
    const popped = board[act.payload.fromRow][act.payload.fromCol].pop()!;
    board[act.payload.toRow][act.payload.toCol].push(popped);
  }
}

function unmakeGobbletMove(
  board: GobbletPiece[][][],
  reserves: [GobbletReserves, GobbletReserves],
  side: 0 | 1,
  act: GobbletMoveAction
): void {
  if (act.type === 'place') {
    board[act.payload.toRow][act.payload.toCol].pop();
    reserves[side][act.payload.size] += 1;
  } else {
    const popped = board[act.payload.toRow][act.payload.toCol].pop()!;
    board[act.payload.fromRow][act.payload.fromCol].push(popped);
  }
}

function evaluateGobbletBoard(
  board: GobbletPiece[][][],
  reserves: [GobbletReserves, GobbletReserves],
  botSide: 0 | 1,
  withFork = false,
  withHidden = false
): number {
  const oppSide: 0 | 1 = botSide === 0 ? 1 : 0;
  let score = 0;
  let myThreats = 0;
  let oppThreats = 0;

  // 各ラインの評価
  for (const line of WIN_LINES) {
    let myCount = 0;
    let oppCount = 0;
    let mySizeSum = 0;
    let oppSizeSum = 0;
    for (const { row, col } of line) {
      const top = getTop(board, row, col);
      if (!top) continue;
      if (top.owner === botSide) {
        myCount++;
        mySizeSum += top.size;
      } else {
        oppCount++;
        oppSizeSum += top.size;
      }
    }
    if (myCount === 2 && oppCount === 0) {
      score += 28 + mySizeSum * 3;
      myThreats++;
    } else if (myCount === 1 && oppCount === 0) {
      score += 6 + mySizeSum;
    }
    if (oppCount === 2 && myCount === 0) {
      score -= 34 + oppSizeSum * 3;
      oppThreats++;
    } else if (oppCount === 1 && myCount === 0) {
      score -= 5 + oppSizeSum;
    }
  }

  // フォーク（同時リーチ）評価
  if (withFork) {
    if (myThreats >= 2) score += 45 * (myThreats - 1);
    if (oppThreats >= 2) score -= 55 * (oppThreats - 1);
  }

  // 中央・角・サイズ優位
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const stack = board[r][c];
      if (stack.length === 0) continue;
      const top = stack[stack.length - 1];
      const posWeight = r === 1 && c === 1 ? 14 : (r === 0 || r === 2) && (c === 0 || c === 2) ? 7 : 3;
      const val = posWeight + top.size * 5;
      score += top.owner === botSide ? val : -val;

      // 隠れ駒（下の駒）のピン・露出脅威評価
      if (withHidden && stack.length >= 2) {
        const under = stack[stack.length - 2];
        if (top.owner !== under.owner) {
          let completes3 = 0;
          let completes2 = 0;
          for (const line of WIN_LINES) {
            if (!line.some((pt) => pt.row === r && pt.col === c)) continue;
            let sameCnt = 0;
            let emptyCnt = 0;
            for (const pt of line) {
              if (pt.row === r && pt.col === c) continue;
              const otherTop = getTop(board, pt.row, pt.col);
              if (!otherTop) emptyCnt++;
              else if (otherTop.owner === under.owner) sameCnt++;
            }
            if (sameCnt === 2) completes3++;
            else if (sameCnt === 1 && emptyCnt === 1) completes2++;
          }
          if (top.owner === botSide) {
            // 自駒が相手駒を押さえている（動かしにくいピンリスク）
            score -= completes3 * 22 + completes2 * 6;
            if (completes3 > 0 && top.size < 3 && reserves[oppSide][3] > 0) {
              score -= 10;
            }
          } else {
            // 相手駒が自駒を押さえている（相手へのピン圧力）
            score += completes3 * 22 + completes2 * 6;
          }
        }
      }
    }
  }

  // 控えの大駒温存ボーナス（防御力）
  score += reserves[botSide][3] * 6 + reserves[botSide][2] * 2;
  score -= reserves[oppSide][3] * 5 + reserves[oppSide][2] * 1.5;

  return score;
}

function orderGobbletActions(
  board: GobbletPiece[][][],
  side: 0 | 1,
  actions: GobbletMoveAction[]
): GobbletMoveAction[] {
  const oppSide: 0 | 1 = side === 0 ? 1 : 0;
  return [...actions].sort((a, b) => {
    const scoreOf = (act: GobbletMoveAction): number => {
      let s = 0;
      const toTop = getTop(board, act.payload.toRow, act.payload.toCol);
      const size =
        act.type === 'place'
          ? act.payload.size
          : getTop(board, act.payload.fromRow, act.payload.fromCol)?.size ?? 1;

      if (toTop) {
        s += toTop.owner === oppSide ? 45 + toTop.size * 12 : -12;
      }
      if (act.payload.toRow === 1 && act.payload.toCol === 1) s += 22;
      else if (
        (act.payload.toRow === 0 || act.payload.toRow === 2) &&
        (act.payload.toCol === 0 || act.payload.toCol === 2)
      ) {
        s += 10;
      }
      s += size * 7;

      if (act.type === 'move') {
        const fromStack = board[act.payload.fromRow][act.payload.fromCol];
        if (fromStack.length >= 2 && fromStack[fromStack.length - 2].owner === oppSide) {
          s -= 14;
        }
      }
      return s;
    };
    return scoreOf(b) - scoreOf(a);
  });
}

function canSideWinInOneFast(
  board: GobbletPiece[][][],
  reserves: [GobbletReserves, GobbletReserves],
  side: 0 | 1,
  allowBoardMove: boolean
): boolean {
  const oppSide: 0 | 1 = side === 0 ? 1 : 0;
  const actions = getLegalActionsFor(board, reserves, side, allowBoardMove);
  for (const act of actions) {
    makeGobbletMove(board, reserves, side, act);
    const oppWins = hasWinningLine(board, oppSide);
    const sideWins = !oppWins && hasWinningLine(board, side);
    unmakeGobbletMove(board, reserves, side, act);
    if (sideWins) return true;
  }
  return false;
}

export function computeGobbletBotAction(
  state: GobbletInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const bot = state.players[state.turnIndex];
  if (!bot.isBot) return null;

  const botSide = bot.side;
  const oppSide: 0 | 1 = botSide === 0 ? 1 : 0;
  const allowBoardMove = state.rules.allowBoardMove;
  const workBoard = cloneBoard(state.board);
  const workReserves = cloneReserves(state.reserves);

  const legal = getLegalActionsFor(workBoard, workReserves, botSide, allowBoardMove);
  if (legal.length === 0) return null;

  // 1. 全難易度共通: 即勝利チェック & 自滅手分類
  const safeLegal: GobbletMoveAction[] = [];
  for (const act of legal) {
    makeGobbletMove(workBoard, workReserves, botSide, act);
    const oppWins = hasWinningLine(workBoard, oppSide);
    const botWins = !oppWins && hasWinningLine(workBoard, botSide);
    unmakeGobbletMove(workBoard, workReserves, botSide, act);

    if (botWins) {
      return act;
    }
    if (!oppWins) {
      safeLegal.push(act);
    }
  }

  // すべての手が自滅手しかない場合
  if (safeLegal.length === 0) {
    return legal[0];
  }

  // 2. normal: 即勝ち＆自滅回避、canSideWinInOne は50%でスキップ + pickScoredMove ノイズ
  if (difficulty === 'normal') {
    const checkThreat = Math.random() < 0.5;
    const scored: { move: GobbletMoveAction; score: number }[] = [];

    for (const act of safeLegal) {
      makeGobbletMove(workBoard, workReserves, botSide, act);
      let score = evaluateGobbletBoard(workBoard, workReserves, botSide, false, false);

      if (checkThreat && canSideWinInOneFast(workBoard, workReserves, oppSide, allowBoardMove)) {
        score -= 10000;
      }

      unmakeGobbletMove(workBoard, workReserves, botSide, act);

      const targetTop = getTop(state.board, act.payload.toRow, act.payload.toCol);
      if (targetTop && targetTop.owner === oppSide) {
        score += 8;
      }
      scored.push({ move: act, score });
    }

    const picked = pickScoredMove(scored, 'normal') ?? safeLegal[0];
    return picked;
  }

  // 3. strong: 2-ply ミニマックス（自手＋相手最善応手）＋フォークボーナス
  if (difficulty === 'strong') {
    const ordered = orderGobbletActions(workBoard, botSide, safeLegal);
    const scored: { move: GobbletMoveAction; score: number }[] = [];

    for (const act of ordered) {
      makeGobbletMove(workBoard, workReserves, botSide, act);
      const oppActions = getLegalActionsFor(workBoard, workReserves, oppSide, allowBoardMove);

      let worstForBot = Infinity;
      if (oppActions.length === 0) {
        worstForBot = 0; // 引き分け
      } else {
        for (const oa of oppActions) {
          makeGobbletMove(workBoard, workReserves, oppSide, oa);
          let val: number;
          if (hasWinningLine(workBoard, botSide)) {
            val = 50000;
          } else if (hasWinningLine(workBoard, oppSide)) {
            val = -50000;
          } else {
            val = evaluateGobbletBoard(workBoard, workReserves, botSide, true, false);
          }
          unmakeGobbletMove(workBoard, workReserves, oppSide, oa);
          if (val < worstForBot) worstForBot = val;
          if (worstForBot <= -50000) break;
        }
      }

      unmakeGobbletMove(workBoard, workReserves, botSide, act);
      scored.push({ move: act, score: worstForBot });
    }

    const picked =
      pickScoredMove(scored, 'strong', {
        strongNoise: 3,
        strongTopK: 2,
      }) ?? ordered[0];
    return picked;
  }

  // 4. strongest: 高速in-place 深さ4アルファベータ（~90ms予算）＋手並び替え＋隠れ駒脅威評価
  const deadline = performance.now() + 90;
  let aborted = false;
  let nodes = 0;

  const alphaBeta = (
    depth: number,
    alpha: number,
    beta: number,
    turnSide: 0 | 1
  ): number => {
    nodes++;
    if ((nodes & 127) === 0 && performance.now() >= deadline) {
      aborted = true;
      return 0;
    }

    if (depth <= 0) {
      return evaluateGobbletBoard(workBoard, workReserves, botSide, true, true);
    }

    const actions = getLegalActionsFor(workBoard, workReserves, turnSide, allowBoardMove);
    if (actions.length === 0) return 0; // 合法手なし引き分け

    const ordered = depth >= 2 ? orderGobbletActions(workBoard, turnSide, actions) : actions;
    const otherSide: 0 | 1 = turnSide === 0 ? 1 : 0;
    const maximizing = turnSide === botSide;

    if (maximizing) {
      let best = -Infinity;
      for (const act of ordered) {
        makeGobbletMove(workBoard, workReserves, turnSide, act);
        let val: number;
        if (hasWinningLine(workBoard, otherSide)) {
          val = -50000 - depth * 100;
        } else if (hasWinningLine(workBoard, turnSide)) {
          val = 50000 + depth * 100;
        } else {
          val = alphaBeta(depth - 1, alpha, beta, otherSide);
        }
        unmakeGobbletMove(workBoard, workReserves, turnSide, act);

        if (aborted) return 0;
        if (val > best) best = val;
        if (best > alpha) alpha = best;
        if (beta <= alpha) break;
      }
      return best;
    } else {
      let best = Infinity;
      for (const act of ordered) {
        makeGobbletMove(workBoard, workReserves, turnSide, act);
        let val: number;
        if (hasWinningLine(workBoard, otherSide)) {
          val = 50000 + depth * 100;
        } else if (hasWinningLine(workBoard, turnSide)) {
          val = -50000 - depth * 100;
        } else {
          val = alphaBeta(depth - 1, alpha, beta, otherSide);
        }
        unmakeGobbletMove(workBoard, workReserves, turnSide, act);

        if (aborted) return 0;
        if (val < best) best = val;
        if (best < beta) beta = best;
        if (beta <= alpha) break;
      }
      return best;
    }
  };

  const rootOrdered = orderGobbletActions(workBoard, botSide, safeLegal);
  let bestAction = rootOrdered[0];

  // 反復深化: depth 2 -> 3 -> 4（root + 1, 2, 3 ply）
  for (let subDepth = 1; subDepth <= 3; subDepth++) {
    aborted = false;
    const pvIdx = rootOrdered.indexOf(bestAction);
    if (pvIdx > 0) {
      rootOrdered.splice(pvIdx, 1);
      rootOrdered.unshift(bestAction);
    }

    let iterBest = rootOrdered[0];
    let iterBestScore = -Infinity;
    let alpha = -Infinity;

    for (const act of rootOrdered) {
      makeGobbletMove(workBoard, workReserves, botSide, act);
      const val = alphaBeta(subDepth, alpha, Infinity, oppSide);
      unmakeGobbletMove(workBoard, workReserves, botSide, act);

      if (aborted) break;
      if (val > iterBestScore) {
        iterBestScore = val;
        iterBest = act;
      }
      if (val > alpha) alpha = val;
    }

    if (!aborted) {
      bestAction = iterBest;
      if (iterBestScore >= 40000) break;
    } else {
      break;
    }
  }

  return bestAction;
}
