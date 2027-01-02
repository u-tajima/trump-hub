import type { CardShogiRules, CpuDifficulty, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export interface MoveCardDef {
  id: string;
  name: string;
  accent: string;
  /** P0視点（上方向が前: dr < 0）の相対移動ベクトル [dr, dc] */
  moves: readonly [number, number][];
}

export const CARD_SHOGI_DECK: readonly MoveCardDef[] = [
  { id: 'tiger', name: '虎', accent: '#f59e0b', moves: [[-2, 0], [1, 0]] },
  {
    id: 'dragon',
    name: '龍',
    accent: '#ef4444',
    moves: [
      [-1, -2],
      [-1, 2],
      [1, -1],
      [1, 1],
    ],
  },
  {
    id: 'frog',
    name: '蛙',
    accent: '#22c55e',
    moves: [
      [0, -2],
      [-1, -1],
      [1, 1],
    ],
  },
  {
    id: 'rabbit',
    name: '兎',
    accent: '#38bdf8',
    moves: [
      [0, 2],
      [-1, 1],
      [1, -1],
    ],
  },
  {
    id: 'crab',
    name: '蟹',
    accent: '#fb923c',
    moves: [
      [-1, 0],
      [0, -2],
      [0, 2],
    ],
  },
  {
    id: 'elephant',
    name: '象',
    accent: '#a78bfa',
    moves: [
      [-1, -1],
      [-1, 1],
      [0, -1],
      [0, 1],
    ],
  },
  {
    id: 'goose',
    name: '鵞鳥',
    accent: '#34d399',
    moves: [
      [0, -1],
      [-1, -1],
      [0, 1],
      [1, 1],
    ],
  },
  {
    id: 'rooster',
    name: '雄鶏',
    accent: '#f43f5e',
    moves: [
      [0, -1],
      [1, -1],
      [0, 1],
      [-1, 1],
    ],
  },
  {
    id: 'monkey',
    name: '猿',
    accent: '#eab308',
    moves: [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ],
  },
  {
    id: 'mantis',
    name: '蟷螂',
    accent: '#84cc16',
    moves: [
      [-1, -1],
      [-1, 1],
      [1, 0],
    ],
  },
  {
    id: 'horse',
    name: '馬',
    accent: '#f97316',
    moves: [
      [-1, 0],
      [0, -1],
      [1, 0],
    ],
  },
  {
    id: 'ox',
    name: '牛',
    accent: '#60a5fa',
    moves: [
      [-1, 0],
      [0, 1],
      [1, 0],
    ],
  },
  {
    id: 'crane',
    name: '鶴',
    accent: '#e2e8f0',
    moves: [
      [-1, 0],
      [1, -1],
      [1, 1],
    ],
  },
  {
    id: 'boar',
    name: '猪',
    accent: '#d97706',
    moves: [
      [-1, 0],
      [0, -1],
      [0, 1],
    ],
  },
  {
    id: 'eel',
    name: '鰻',
    accent: '#06b6d4',
    moves: [
      [-1, -1],
      [1, -1],
      [0, 1],
    ],
  },
  {
    id: 'cobra',
    name: 'コブラ',
    accent: '#ec4899',
    moves: [
      [0, -1],
      [-1, 1],
      [1, 1],
    ],
  },
];

const CARD_MAP = new Map<string, MoveCardDef>(CARD_SHOGI_DECK.map((c) => [c.id, c]));

export function getMoveCardDef(cardId: string): MoveCardDef | undefined {
  return CARD_MAP.get(cardId);
}

export interface CardShogiPiece {
  owner: 0 | 1;
  role: 'master' | 'student';
}

export interface CardShogiPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  side: 0 | 1; // 0: 下側 (row 4 初期), 1: 上側 (row 0 初期)
  cards: [string, string];
}

export interface CardShogiMove {
  cardId: string;
  fromRow: number;
  fromCol: number;
  toRow: number;
  toCol: number;
}

export interface CardShogiLastMove {
  kind: 'move' | 'pass';
  side: 0 | 1;
  cardId: string;
  fromRow?: number;
  fromCol?: number;
  toRow?: number;
  toCol?: number;
}

export interface CardShogiInternalState {
  rules: CardShogiRules;
  players: [CardShogiPlayerState, CardShogiPlayerState];
  board: (CardShogiPiece | null)[][]; // 5x5
  centerCard: string;
  turnIndex: 0 | 1;
  moveCount: number;
  lastMove: CardShogiLastMove | null;
  winReason: 'capture' | 'temple' | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface CardShogiClientState extends CardShogiInternalState {
  myId: string;
  validMoves: CardShogiMove[];
  canPass: boolean;
}

const BOARD_SIZE = 5;

function isValidCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < BOARD_SIZE;
}

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

function cloneBoard(board: (CardShogiPiece | null)[][]): (CardShogiPiece | null)[][] {
  return board.map((row) => row.map((cell) => (cell ? { ...cell } : null)));
}

/**
 * 指定プレイヤー視点の移動ベクトルを返す（P1は180度反転）
 */
export function getCardVectorsForSide(cardId: string, side: 0 | 1): [number, number][] {
  const def = CARD_MAP.get(cardId);
  if (!def) return [];
  if (side === 0) {
    return def.moves.map(([dr, dc]) => [dr, dc]);
  }
  return def.moves.map(([dr, dc]) => [-dr, -dc]);
}

export function getLegalMovesForSide(
  board: (CardShogiPiece | null)[][],
  cards: readonly [string, string],
  side: 0 | 1
): CardShogiMove[] {
  const moves: CardShogiMove[] = [];
  for (const cardId of cards) {
    const vectors = getCardVectorsForSide(cardId, side);
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const piece = board[r][c];
        if (!piece || piece.owner !== side) continue;
        for (const [dr, dc] of vectors) {
          const nr = r + dr;
          const nc = c + dc;
          if (!inBounds(nr, nc)) continue;
          const target = board[nr][nc];
          if (target && target.owner === side) continue;
          moves.push({ cardId, fromRow: r, fromCol: c, toRow: nr, toCol: nc });
        }
      }
    }
  }
  return moves;
}

function shuffleIds(): string[] {
  const ids = CARD_SHOGI_DECK.map((c) => c.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

export function initCardShogi(
  playersInfo: PlayerInfo[],
  rules: CardShogiRules
): CardShogiInternalState {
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

  const board: (CardShogiPiece | null)[][] = Array.from({ length: BOARD_SIZE }, () =>
    Array<CardShogiPiece | null>(BOARD_SIZE).fill(null)
  );

  for (let c = 0; c < BOARD_SIZE; c++) {
    board[0][c] = { owner: 1, role: c === 2 ? 'master' : 'student' };
    board[4][c] = { owner: 0, role: c === 2 ? 'master' : 'student' };
  }

  const picked = shuffleIds().slice(0, 5);

  return {
    rules: { allowTempleWin: rules.allowTempleWin ?? true },
    players: [
      {
        id: p0.id,
        name: p0.name,
        isBot: p0.isBot,
        side: 0,
        cards: [picked[0], picked[1]],
      },
      {
        id: p1.id,
        name: p1.name,
        isBot: p1.isBot,
        side: 1,
        cards: [picked[2], picked[3]],
      },
    ],
    board,
    centerCard: picked[4],
    turnIndex: 0,
    moveCount: 0,
    lastMove: null,
    winReason: null,
    winnerId: null,
    phase: 'playing',
    lastLog: `${p0.name} の先手で対局開始！`,
  };
}

export function applyCardShogiAction(
  state: CardShogiInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: CardShogiInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: '対局はすでに終了しています' };
  }

  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたの手番ではありません' };
  }

  const side = current.side;
  const oppSide: 0 | 1 = side === 0 ? 1 : 0;

  if (action.type === 'pass') {
    const payload = action.payload as { cardId?: unknown } | undefined;
    if (!payload || typeof payload.cardId !== 'string') {
      return { state, error: '交換するカードを指定してください' };
    }
    const cardIdx = current.cards.indexOf(payload.cardId);
    if (cardIdx === -1) {
      return { state, error: 'そのカードは手元にありません' };
    }
    const legal = getLegalMovesForSide(state.board, current.cards, side);
    if (legal.length > 0) {
      return { state, error: '動かせる手があるためパスできません' };
    }

    const nextPlayers: [CardShogiPlayerState, CardShogiPlayerState] = [
      { ...state.players[0], cards: [...state.players[0].cards] as [string, string] },
      { ...state.players[1], cards: [...state.players[1].cards] as [string, string] },
    ];
    const usedCard = payload.cardId;
    nextPlayers[side].cards[cardIdx] = state.centerCard;
    const cardName = CARD_MAP.get(usedCard)?.name ?? usedCard;

    return {
      state: {
        ...state,
        players: nextPlayers,
        centerCard: usedCard,
        turnIndex: oppSide,
        moveCount: state.moveCount + 1,
        lastMove: { kind: 'pass', side, cardId: usedCard },
        lastLog: `${current.name} は合法手がなく「${cardName}」を中央と交換しました`,
      },
    };
  }

  if (action.type === 'move') {
    const payload = action.payload as
      | {
          cardId?: unknown;
          fromRow?: unknown;
          fromCol?: unknown;
          toRow?: unknown;
          toCol?: unknown;
        }
      | undefined;
    if (
      !payload ||
      typeof payload.cardId !== 'string' ||
      !isValidCoord(payload.fromRow) ||
      !isValidCoord(payload.fromCol) ||
      !isValidCoord(payload.toRow) ||
      !isValidCoord(payload.toCol)
    ) {
      return { state, error: '移動パラメータが不正です' };
    }

    const { cardId, fromRow, fromCol, toRow, toCol } = payload;
    const cardIdx = current.cards.indexOf(cardId);
    if (cardIdx === -1) {
      return { state, error: 'そのカードは手元にありません' };
    }

    const piece = state.board[fromRow][fromCol];
    if (!piece || piece.owner !== side) {
      return { state, error: '移動元に自分の駒がありません' };
    }

    const vectors = getCardVectorsForSide(cardId, side);
    const dr = toRow - fromRow;
    const dc = toCol - fromCol;
    if (!vectors.some(([vr, vc]) => vr === dr && vc === dc)) {
      return { state, error: '選択したカードではそこへ移動できません' };
    }

    const target = state.board[toRow][toCol];
    if (target && target.owner === side) {
      return { state, error: '自分の駒があるマスには移動できません' };
    }

    const nextBoard = cloneBoard(state.board);
    nextBoard[fromRow][fromCol] = null;
    nextBoard[toRow][toCol] = { ...piece };

    const nextPlayers: [CardShogiPlayerState, CardShogiPlayerState] = [
      { ...state.players[0], cards: [...state.players[0].cards] as [string, string] },
      { ...state.players[1], cards: [...state.players[1].cards] as [string, string] },
    ];
    nextPlayers[side].cards[cardIdx] = state.centerCard;

    const cardName = CARD_MAP.get(cardId)?.name ?? cardId;
    const lastMove: CardShogiLastMove = {
      kind: 'move',
      side,
      cardId,
      fromRow,
      fromCol,
      toRow,
      toCol,
    };

    // 勝利判定 1: 相手の王を捕獲
    if (target && target.owner === oppSide && target.role === 'master') {
      return {
        state: {
          ...state,
          players: nextPlayers,
          board: nextBoard,
          centerCard: cardId,
          moveCount: state.moveCount + 1,
          lastMove,
          winReason: 'capture',
          winnerId: current.id,
          phase: 'finished',
          lastLog: `${current.name} が「${cardName}」で相手の王を討ち取り勝利！`,
        },
      };
    }

    // 勝利判定 2: 自分の王が相手の初期王座へ到達
    const enemyTempleRow = side === 0 ? 0 : 4;
    if (
      state.rules.allowTempleWin &&
      piece.role === 'master' &&
      toRow === enemyTempleRow &&
      toCol === 2
    ) {
      return {
        state: {
          ...state,
          players: nextPlayers,
          board: nextBoard,
          centerCard: cardId,
          moveCount: state.moveCount + 1,
          lastMove,
          winReason: 'temple',
          winnerId: current.id,
          phase: 'finished',
          lastLog: `${current.name} の王が「${cardName}」で相手王座へ到達し勝利！`,
        },
      };
    }

    const captureText = target ? '（弟子を捕獲）' : '';
    return {
      state: {
        ...state,
        players: nextPlayers,
        board: nextBoard,
        centerCard: cardId,
        turnIndex: oppSide,
        moveCount: state.moveCount + 1,
        lastMove,
        lastLog: `${current.name} が「${cardName}」で移動${captureText}`,
      },
    };
  }

  return { state, error: '未対応のアクションです' };
}

export function sanitizeCardShogiState(
  state: CardShogiInternalState,
  playerId: string
): CardShogiClientState {
  const current = state.players[state.turnIndex];
  const isTurnPlayer = state.phase === 'playing' && current.id === playerId;
  const validMoves = isTurnPlayer
    ? getLegalMovesForSide(state.board, current.cards, current.side)
    : [];

  return {
    ...state,
    myId: playerId,
    validMoves,
    canPass: isTurnPlayer && validMoves.length === 0,
  };
}

function evaluateBoard(
  board: (CardShogiPiece | null)[][],
  botSide: 0 | 1,
  allowTempleWin: boolean
): number {
  const oppSide: 0 | 1 = botSide === 0 ? 1 : 0;
  const botGoalRow = botSide === 0 ? 0 : 4;
  const oppGoalRow = oppSide === 0 ? 0 : 4;
  let score = 0;

  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const p = board[r][c];
      if (!p) continue;
      const centerBonus = 4 - (Math.abs(r - 2) + Math.abs(c - 2));
      if (p.owner === botSide) {
        if (p.role === 'master') {
          score += 500 + centerBonus * 3;
          if (allowTempleWin) {
            const distToTemple = Math.abs(r - botGoalRow) + Math.abs(c - 2);
            score += (6 - distToTemple) * 6;
          }
        } else {
          score += 100 + centerBonus * 5;
        }
      } else {
        if (p.role === 'master') {
          score -= 500 + centerBonus * 3;
          if (allowTempleWin) {
            const distToTemple = Math.abs(r - oppGoalRow) + Math.abs(c - 2);
            score -= (6 - distToTemple) * 6;
          }
        } else {
          score -= 100 + centerBonus * 5;
        }
      }
    }
  }

  return score;
}

const CARD_VECTORS_S0 = new Map<string, readonly [number, number][]>(
  CARD_SHOGI_DECK.map((c) => [c.id, c.moves])
);
const CARD_VECTORS_S1 = new Map<string, readonly [number, number][]>(
  CARD_SHOGI_DECK.map((c) => [c.id, c.moves.map(([dr, dc]): [number, number] => [-dr, -dc])])
);

function getCardShogiNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

interface CardShogiSimState {
  board: Int8Array; // 0: empty, 1: s0 student, 2: s0 master, -1: s1 student, -2: s1 master
  cards0: [string, string];
  cards1: [string, string];
  centerCard: string;
  allowTempleWin: boolean;
}

interface CardShogiSimMove {
  cardIdx: 0 | 1;
  cardId: string;
  fromIdx: number;
  toIdx: number;
  order: number;
}

interface CardShogiSearchCtx {
  deadline: number;
  aborted: boolean;
  enhanced: boolean;
}

function createCardShogiSim(state: CardShogiInternalState): CardShogiSimState {
  const board = new Int8Array(25);
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const p = state.board[r][c];
      if (!p) continue;
      const val = p.role === 'master' ? 2 : 1;
      board[r * 5 + c] = p.owner === 0 ? val : -val;
    }
  }
  return {
    board,
    cards0: [state.players[0].cards[0], state.players[0].cards[1]],
    cards1: [state.players[1].cards[0], state.players[1].cards[1]],
    centerCard: state.centerCard,
    allowTempleWin: state.rules.allowTempleWin,
  };
}

function generateSimMoves(sim: CardShogiSimState, side: 0 | 1): CardShogiSimMove[] {
  const moves: CardShogiSimMove[] = [];
  const cards = side === 0 ? sim.cards0 : sim.cards1;
  const vecMap = side === 0 ? CARD_VECTORS_S0 : CARD_VECTORS_S1;
  const sign = side === 0 ? 1 : -1;
  const enemyMasterVal = -2 * sign;
  const ownMasterVal = 2 * sign;
  const enemyTempleIdx = side === 0 ? 2 : 22;

  for (let cardIdx = 0 as 0 | 1; cardIdx < 2; cardIdx = (cardIdx + 1) as 0 | 1) {
    const cardId = cards[cardIdx];
    const vectors = vecMap.get(cardId);
    if (!vectors) continue;

    for (let idx = 0; idx < 25; idx++) {
      const piece = sim.board[idx];
      if (piece === 0 || (side === 0 ? piece < 0 : piece > 0)) continue;
      const r = Math.floor(idx / 5);
      const c = idx % 5;

      for (let v = 0; v < vectors.length; v++) {
        const nr = r + vectors[v][0];
        const nc = c + vectors[v][1];
        if (nr < 0 || nr >= 5 || nc < 0 || nc >= 5) continue;
        const toIdx = nr * 5 + nc;
        const target = sim.board[toIdx];
        if (target !== 0 && (side === 0 ? target > 0 : target < 0)) continue;

        let order = 0;
        if (target === enemyMasterVal) {
          order = 100000;
        } else if (sim.allowTempleWin && piece === ownMasterVal && toIdx === enemyTempleIdx) {
          order = 100000;
        } else if (target !== 0) {
          order = 500;
        }
        // Center advancement bonus for ordering
        order += (4 - (Math.abs(nr - 2) + Math.abs(nc - 2))) * 6;
        if (piece === ownMasterVal && sim.allowTempleWin) {
          const goalRow = side === 0 ? 0 : 4;
          order += (6 - (Math.abs(nr - goalRow) + Math.abs(nc - 2))) * 5;
        }

        moves.push({ cardIdx, cardId, fromIdx: idx, toIdx, order });
      }
    }
  }

  moves.sort((a, b) => b.order - a.order);
  return moves;
}

function evaluateSimBoard(
  sim: CardShogiSimState,
  perspectiveSide: 0 | 1,
  enhanced: boolean
): number {
  const board = sim.board;
  let s0Score = 0;
  let s1Score = 0;
  let s0MasterR = -1;
  let s0MasterC = -1;
  let s1MasterR = -1;
  let s1MasterC = -1;

  for (let idx = 0; idx < 25; idx++) {
    const cell = board[idx];
    if (cell === 0) continue;
    const r = Math.floor(idx / 5);
    const c = idx % 5;
    const centerBonus = 4 - (Math.abs(r - 2) + Math.abs(c - 2));

    if (cell > 0) {
      if (cell === 2) {
        s0MasterR = r;
        s0MasterC = c;
        s0Score += 500 + centerBonus * 3;
        if (sim.allowTempleWin) {
          const dist = r + Math.abs(c - 2);
          s0Score += (6 - dist) * (enhanced ? 10 : 6);
        }
      } else {
        s0Score += (enhanced ? 115 : 100) + centerBonus * (enhanced ? 6 : 5);
      }
    } else {
      if (cell === -2) {
        s1MasterR = r;
        s1MasterC = c;
        s1Score += 500 + centerBonus * 3;
        if (sim.allowTempleWin) {
          const dist = 4 - r + Math.abs(c - 2);
          s1Score += (6 - dist) * (enhanced ? 10 : 6);
        }
      } else {
        s1Score += (enhanced ? 115 : 100) + centerBonus * (enhanced ? 6 : 5);
      }
    }
  }

  if (enhanced) {
    // 1. 機動力（両陣営の現在カードでの合法手数）＋ 王手脅威 ＋ 王座到達脅威
    const evalMobilityAndThreats = (
      side: 0 | 1,
      ownMasterR: number,
      ownMasterC: number,
      enemyMasterIdx: number
    ): number => {
      const cards = side === 0 ? sim.cards0 : sim.cards1;
      const vecMap = side === 0 ? CARD_VECTORS_S0 : CARD_VECTORS_S1;
      const enemyTempleIdx = side === 0 ? 2 : 22;
      let mobility = 0;
      let threatensEnemyMaster = false;
      let threatensTemple = false;

      for (let ci = 0; ci < 2; ci++) {
        const vecs = vecMap.get(cards[ci]);
        if (!vecs) continue;
        for (let idx = 0; idx < 25; idx++) {
          const p = board[idx];
          if (p === 0 || (side === 0 ? p < 0 : p > 0)) continue;
          const r = Math.floor(idx / 5);
          const c = idx % 5;
          const isMaster = p === 2 || p === -2;

          for (let v = 0; v < vecs.length; v++) {
            const nr = r + vecs[v][0];
            const nc = c + vecs[v][1];
            if (nr < 0 || nr >= 5 || nc < 0 || nc >= 5) continue;
            const toIdx = nr * 5 + nc;
            const target = board[toIdx];
            if (target !== 0 && (side === 0 ? target > 0 : target < 0)) continue;
            mobility++;
            if (toIdx === enemyMasterIdx) threatensEnemyMaster = true;
            if (sim.allowTempleWin && isMaster && toIdx === enemyTempleIdx) {
              threatensTemple = true;
            }
          }
        }
      }

      // 王の護衛（自軍弟子が王の周囲8マスにいる数）
      let guards = 0;
      if (ownMasterR !== -1) {
        const studentVal = side === 0 ? 1 : -1;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nr = ownMasterR + dr;
            const nc = ownMasterC + dc;
            if (nr >= 0 && nr < 5 && nc >= 0 && nc < 5 && board[nr * 5 + nc] === studentVal) {
              guards++;
            }
          }
        }
      }

      let bonus = mobility * 3.5 + guards * 10;
      if (threatensEnemyMaster) bonus += 42;
      if (threatensTemple) bonus += 65;
      return bonus;
    };

    const s1MasterIdx = s1MasterR >= 0 ? s1MasterR * 5 + s1MasterC : -1;
    const s0MasterIdx = s0MasterR >= 0 ? s0MasterR * 5 + s0MasterC : -1;
    s0Score += evalMobilityAndThreats(0, s0MasterR, s0MasterC, s1MasterIdx);
    s1Score += evalMobilityAndThreats(1, s1MasterR, s1MasterC, s0MasterIdx);
  }

  const diff = s0Score - s1Score;
  return perspectiveSide === 0 ? diff : -diff;
}

function cardShogiNegamax(
  sim: CardShogiSimState,
  side: 0 | 1,
  depth: number,
  ply: number,
  alpha: number,
  beta: number,
  ctx: CardShogiSearchCtx
): number {
  if (ctx.aborted || getCardShogiNow() >= ctx.deadline) {
    ctx.aborted = true;
    return evaluateSimBoard(sim, side, ctx.enhanced);
  }

  if (depth <= 0) {
    return evaluateSimBoard(sim, side, ctx.enhanced);
  }

  const oppSide: 0 | 1 = side === 0 ? 1 : 0;
  const myCards = side === 0 ? sim.cards0 : sim.cards1;
  const enemyMasterVal = side === 0 ? -2 : 2;
  const ownMasterVal = side === 0 ? 2 : -2;
  const enemyTempleIdx = side === 0 ? 2 : 22;

  const moves = generateSimMoves(sim, side);

  // パス（合法手なし時は手札1枚を中央カードと交換して手番交代）
  if (moves.length === 0) {
    let best = -Infinity;
    let localAlpha = alpha;
    for (let cardIdx = 0 as 0 | 1; cardIdx < 2; cardIdx = (cardIdx + 1) as 0 | 1) {
      const used = myCards[cardIdx];
      const prevCenter = sim.centerCard;
      myCards[cardIdx] = prevCenter;
      sim.centerCard = used;

      const val = -cardShogiNegamax(sim, oppSide, depth - 1, ply + 1, -beta, -localAlpha, ctx);

      myCards[cardIdx] = used;
      sim.centerCard = prevCenter;

      if (val > best) best = val;
      if (val > localAlpha) localAlpha = val;
      if (localAlpha >= beta || ctx.aborted) break;
    }
    return best;
  }

  let best = -Infinity;
  let localAlpha = alpha;

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const movingPiece = sim.board[m.fromIdx];
    const capturedPiece = sim.board[m.toIdx];

    // 即勝利（王の捕獲 or 王座到達）
    if (
      capturedPiece === enemyMasterVal ||
      (sim.allowTempleWin && movingPiece === ownMasterVal && m.toIdx === enemyTempleIdx)
    ) {
      return 50000 - ply * 100;
    }

    const prevCenter = sim.centerCard;
    sim.board[m.fromIdx] = 0;
    sim.board[m.toIdx] = movingPiece;
    sim.centerCard = m.cardId;
    myCards[m.cardIdx] = prevCenter;

    const val = -cardShogiNegamax(sim, oppSide, depth - 1, ply + 1, -beta, -localAlpha, ctx);

    myCards[m.cardIdx] = m.cardId;
    sim.centerCard = prevCenter;
    sim.board[m.fromIdx] = movingPiece;
    sim.board[m.toIdx] = capturedPiece;

    if (ctx.aborted) break;
    if (val > best) best = val;
    if (val > localAlpha) localAlpha = val;
    if (localAlpha >= beta) break;
  }

  return best === -Infinity ? evaluateSimBoard(sim, side, ctx.enhanced) : best;
}

function simMoveToCardShogiMove(m: CardShogiSimMove): CardShogiMove {
  return {
    cardId: m.cardId,
    fromRow: Math.floor(m.fromIdx / 5),
    fromCol: m.fromIdx % 5,
    toRow: Math.floor(m.toIdx / 5),
    toCol: m.toIdx % 5,
  };
}

export function computeCardShogiBotAction(
  state: CardShogiInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const bot = state.players[state.turnIndex];
  if (!bot.isBot) return null;

  const botSide = bot.side;
  const oppSide: 0 | 1 = botSide === 0 ? 1 : 0;
  const legal = getLegalMovesForSide(state.board, bot.cards, botSide);

  if (legal.length === 0) {
    if (difficulty === 'normal') {
      return { type: 'pass', payload: { cardId: bot.cards[0] } };
    }
    // strong / strongest: どちらのカードを中央と交換すべきか探索で判断
    const sim = createCardShogiSim(state);
    const myCards = botSide === 0 ? sim.cards0 : sim.cards1;
    const ctx: CardShogiSearchCtx = {
      deadline: getCardShogiNow() + 30,
      aborted: false,
      enhanced: difficulty === 'strongest',
    };
    let bestCardId = bot.cards[0];
    let bestScore = -Infinity;
    for (let cardIdx = 0 as 0 | 1; cardIdx < 2; cardIdx = (cardIdx + 1) as 0 | 1) {
      const used = myCards[cardIdx];
      const prevCenter = sim.centerCard;
      myCards[cardIdx] = prevCenter;
      sim.centerCard = used;
      const val = -cardShogiNegamax(sim, oppSide, 2, 1, -Infinity, Infinity, ctx);
      myCards[cardIdx] = used;
      sim.centerCard = prevCenter;
      if (val > bestScore) {
        bestScore = val;
        bestCardId = used;
      }
    }
    return { type: 'pass', payload: { cardId: bestCardId } };
  }

  // --- normal: 1手読み evaluateBoard + 即勝ち判定 + pickScoredMove ノイズ (~30) ---
  if (difficulty === 'normal') {
    const scored: { move: CardShogiMove; score: number }[] = [];

    for (const m of legal) {
      const res = applyCardShogiAction(state, bot.id, { type: 'move', payload: m });
      if (res.error) continue;
      const next = res.state;

      if (next.phase === 'finished' && next.winnerId === bot.id) {
        return { type: 'move', payload: m };
      }

      const captured = state.board[m.toRow][m.toCol];
      const score =
        evaluateBoard(next.board, botSide, state.rules.allowTempleWin) + (captured ? 12 : 0);
      scored.push({ move: m, score });
    }

    const chosen = pickScoredMove(scored, 'normal', { normalNoise: 30, normalTopK: 4 });
    return { type: 'move', payload: chosen ?? legal[0] };
  }

  // --- strong (深さ3 Alpha-Beta, ~45ms) & strongest (反復深化 深さ4->5 Alpha-Beta, ~90ms) ---
  const sim = createCardShogiSim(state);
  const simMoves = generateSimMoves(sim, botSide);
  if (simMoves.length === 0) {
    return { type: 'pass', payload: { cardId: bot.cards[0] } };
  }

  const enemyMasterVal = botSide === 0 ? -2 : 2;
  const ownMasterVal = botSide === 0 ? 2 : -2;
  const enemyTempleIdx = botSide === 0 ? 2 : 22;

  // 即勝利手は探索前に即決
  for (const m of simMoves) {
    const movingPiece = sim.board[m.fromIdx];
    const target = sim.board[m.toIdx];
    if (
      target === enemyMasterVal ||
      (sim.allowTempleWin && movingPiece === ownMasterVal && m.toIdx === enemyTempleIdx)
    ) {
      return { type: 'move', payload: simMoveToCardShogiMove(m) };
    }
  }

  const isStrongest = difficulty === 'strongest';
  const startTime = getCardShogiNow();
  const budgetMs = isStrongest ? 90 : 45;
  const deadline = startTime + budgetMs;
  const depths = isStrongest ? [3, 4, 5] : [3];
  const myCards = botSide === 0 ? sim.cards0 : sim.cards1;

  let bestMove = simMoves[0];
  let bestScore = -Infinity;

  for (const searchDepth of depths) {
    if (getCardShogiNow() >= deadline) break;

    const ctx: CardShogiSearchCtx = {
      deadline,
      aborted: false,
      enhanced: isStrongest,
    };

    let iterBestMove = simMoves[0];
    let iterBestScore = -Infinity;
    let alpha = -Infinity;
    let completedAny = false;

    for (let i = 0; i < simMoves.length; i++) {
      if (getCardShogiNow() >= deadline) {
        ctx.aborted = true;
        break;
      }

      const m = simMoves[i];
      const movingPiece = sim.board[m.fromIdx];
      const capturedPiece = sim.board[m.toIdx];
      const prevCenter = sim.centerCard;

      sim.board[m.fromIdx] = 0;
      sim.board[m.toIdx] = movingPiece;
      sim.centerCard = m.cardId;
      myCards[m.cardIdx] = prevCenter;

      let score = -cardShogiNegamax(
        sim,
        oppSide,
        searchDepth - 1,
        1,
        -Infinity,
        -alpha,
        ctx
      );

      myCards[m.cardIdx] = m.cardId;
      sim.centerCard = prevCenter;
      sim.board[m.fromIdx] = movingPiece;
      sim.board[m.toIdx] = capturedPiece;

      if (ctx.aborted) break;
      completedAny = true;

      if (!isStrongest) {
        score += (Math.random() - 0.5) * 3;
      }

      if (score > iterBestScore) {
        iterBestScore = score;
        iterBestMove = m;
      }
      if (score > alpha) {
        alpha = score;
      }
      if (score >= 40000) break;
    }

    if (!ctx.aborted && completedAny) {
      bestMove = iterBestMove;
      bestScore = iterBestScore;
      // PVムーブを先頭に移動して次深さの枝刈りを最大化
      const pvIdx = simMoves.indexOf(bestMove);
      if (pvIdx > 0) {
        simMoves.splice(pvIdx, 1);
        simMoves.unshift(bestMove);
      }
      if (bestScore >= 40000) break;
    } else if (searchDepth === depths[0] && completedAny) {
      bestMove = iterBestMove;
      bestScore = iterBestScore;
      break;
    } else {
      break;
    }
  }

  return { type: 'move', payload: simMoveToCardShogiMove(bestMove) };
}
