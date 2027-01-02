import { type Card, type Suit, formatCardShort } from '../types/card';
import type { CpuDifficulty, MemoryRules, PlayerInfo } from '../types/game';
import { shuffle } from '../utils/deck';
import { byDifficulty } from './botUtils';

export interface MemoryTile {
  index: number;
  card: Card;
  matchedBy: string | null; // playerId if claimed
}

export interface MemoryPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  pairs: number;
}

export interface MemoryInternalState {
  rules: MemoryRules;
  players: MemoryPlayerState[];
  tiles: MemoryTile[];
  flippedIndices: number[]; // currently revealed 0, 1, or 2 indices
  seenIndices?: number[];   // これまでに公開されたタイルインデックスの履歴（古い順→新しい順）
  turnIndex: number;
  awaitingReset: boolean; // 2枚めくって不一致だった時の一時表示中
  resetAt?: number;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface MemoryClientTile {
  index: number;
  matchedBy: string | null;
  card: Card | null; // 裏向きなら null
}

export interface MemoryClientState {
  rules: MemoryRules;
  myId: string;
  players: MemoryPlayerState[];
  tiles: MemoryClientTile[];
  flippedIndices: number[];
  turnPlayerId: string;
  awaitingReset: boolean;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export function initMemory(playersInfo: PlayerInfo[], rules: MemoryRules): MemoryInternalState {
  const pairCount = Math.floor(rules.deckSize / 2); // 10, 13, 26
  const cards: Card[] = [];

  if (pairCount <= 13) {
    // 20枚(1..10) or 26枚(1..13) のハートとスペードを使用
    const suits: Suit[] = ['spade', 'heart'];
    for (let r = 1; r <= pairCount; r++) {
      for (const s of suits) {
        cards.push({ id: `${s}-${r}`, suit: s, rank: r as Card['rank'] });
      }
    }
  } else {
    const suits: Suit[] = ['spade', 'heart', 'diamond', 'club'];
    for (const s of suits) {
      for (let r = 1; r <= 13; r++) {
        cards.push({ id: `${s}-${r}`, suit: s, rank: r as Card['rank'] });
      }
    }
  }

  if (rules.jokerPair) {
    cards.push({ id: 'joker-1', suit: 'joker', rank: 0 });
    cards.push({ id: 'joker-2', suit: 'joker', rank: 0 });
  }

  const shuffled = shuffle(cards);
  const tiles: MemoryTile[] = shuffled.map((card, index) => ({
    index,
    card,
    matchedBy: null,
  }));

  const players: MemoryPlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    pairs: 0,
  }));

  return {
    rules,
    players,
    tiles,
    flippedIndices: [],
    seenIndices: [],
    turnIndex: 0,
    awaitingReset: false,
    phase: 'playing',
    lastLog: `${players[0].name} のターン！カードを2枚めくろう`,
  };
}

export function applyMemoryAction(
  state: MemoryInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: MemoryInternalState; error?: string } {
  if (state.phase !== 'playing') return { state, error: 'ゲームは終了しています' };

    if (action.type === 'resetMismatch') {
    if (!state.awaitingReset) return { state };
    const nextTurn = (state.turnIndex + 1) % state.players.length;
    return {
      state: {
        ...state,
        flippedIndices: [],
        awaitingReset: false,
        resetAt: 0,
        turnIndex: nextTurn,
        lastLog: `${state.players[nextTurn].name} のターン！`,
      },
    };
  }

  if (action.type === 'flip') {
    if (state.awaitingReset) return { state, error: '少し待ってください' };
    const current = state.players[state.turnIndex];
    if (current.id !== playerId) return { state, error: 'あなたのターンではありません' };

    const index = (action.payload as { index?: number })?.index ?? -1;
    const tile = state.tiles[index];
    if (!tile || tile.matchedBy !== null || state.flippedIndices.includes(index)) {
      return { state, error: 'そのカードはめくれません' };
    }

    const prevSeen = state.seenIndices ?? [];
    const seenIndices = [...prevSeen.filter((idx) => idx !== index), index];

    const flippedIndices = [...state.flippedIndices, index];
    if (flippedIndices.length === 1) {
      return {
        state: {
          ...state,
          flippedIndices,
          seenIndices,
          lastLog: `${current.name} が1枚目をめくりました (${formatCardShort(tile.card)})`,
        },
      };
    }

    // 2枚目
    const first = state.tiles[flippedIndices[0]];
    const second = tile;
    const isMatch = first.card.rank === second.card.rank;

    if (isMatch) {
      const tiles = state.tiles.map((t, i) =>
        i === first.index || i === second.index ? { ...t, matchedBy: current.id } : t
      );
      const players = state.players.map((p, idx) =>
        idx === state.turnIndex ? { ...p, pairs: p.pairs + 1 } : p
      );

      const allMatched = tiles.every((t) => t.matchedBy !== null);
      if (allMatched) {
        const sorted = [...players].sort((a, b) => b.pairs - a.pairs);
        return {
          state: {
            ...state,
            tiles,
            players,
            flippedIndices: [],
            seenIndices,
            phase: 'finished',
            lastLog: `🏆 ゲーム終了！ 1位: ${sorted[0].name} (${sorted[0].pairs}ペア)`,
          },
        };
      }

      const nextTurn = state.rules.extraTurnOnMatch
        ? state.turnIndex
        : (state.turnIndex + 1) % players.length;

      return {
        state: {
          ...state,
          tiles,
          players,
          flippedIndices: [],
          seenIndices,
          turnIndex: nextTurn,
          lastLog: `✨ ペア成立！(${formatCardShort(first.card)}) ${
            state.rules.extraTurnOnMatch ? `${current.name} もう1回！` : `次は ${players[nextTurn].name}`
          }`,
        },
      };
    } else {
      return {
        state: {
          ...state,
          flippedIndices,
          seenIndices,
          awaitingReset: true,
          resetAt: Date.now() + 900,
          lastLog: `ざんねん！ (${formatCardShort(first.card)} / ${formatCardShort(second.card)})`,
        },
      };
    }
  }

  return { state, error: '不明なアクションです' };
}

export function computeMemoryBotAction(
  state: MemoryInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.awaitingReset) return null;
  const available = state.tiles.filter((t) => t.matchedBy === null && !state.flippedIndices.includes(t.index));
  if (available.length === 0) return null;

  const seenList = state.seenIndices ?? [];
  const seenSet = new Set(seenList);

  // 難易度ごとの記憶容量・過去記憶の想起率
  const recentWindow = byDifficulty(difficulty, 5, 12, seenList.length);
  const olderRecallProb = byDifficulty(difficulty, 0.35, 0.75, 1.0);
  const recentCutoff = Math.max(0, seenList.length - recentWindow);

  const rememberedIndices = new Set<number>();
  seenList.forEach((idx, pos) => {
    if (pos >= recentCutoff || Math.random() < olderRecallProb) {
      rememberedIndices.add(idx);
    }
  });

  const rememberedAvailable = available.filter((t) => rememberedIndices.has(t.index));
  const unseenAvailable = available.filter((t) => !seenSet.has(t.index));

  // 1枚目を開く時：すでに場所が判明しているペアがあれば即回収
  if (state.flippedIndices.length === 0) {
    const byRank = new Map<number, MemoryTile[]>();
    for (const t of rememberedAvailable) {
      const list = byRank.get(t.card.rank) ?? [];
      list.push(t);
      byRank.set(t.card.rank, list);
    }
    for (const list of byRank.values()) {
      if (list.length >= 2) {
        return { type: 'flip', payload: { index: list[0].index } };
      }
    }

    // normal は時々既知のハズレ札をうっかりめくり直すことがある
    if (difficulty === 'normal' && unseenAvailable.length > 0 && Math.random() < 0.28) {
      const pick = available[Math.floor(Math.random() * available.length)];
      return { type: 'flip', payload: { index: pick.index } };
    }

    // strong / strongest は既知ペアがなければ必ず未知のタイルを開拓
    const pool = unseenAvailable.length > 0 ? unseenAvailable : available;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return { type: 'flip', payload: { index: pick.index } };
  }

  // 2枚目を開く時：1枚目と同じ数字を記憶していれば確実にペアを揃える
  if (state.flippedIndices.length === 1) {
    const firstTile = state.tiles[state.flippedIndices[0]];
    if (firstTile) {
      const match = rememberedAvailable.find((t) => t.card.rank === firstTile.card.rank);
      if (match) {
        return { type: 'flip', payload: { index: match.index } };
      }

      if (difficulty === 'strongest') {
        // 数学的確定：未公開が残り1枚だけで既知札に一致がないなら、その最後の1枚が100%ペア相手
        if (unseenAvailable.length === 1) {
          return { type: 'flip', payload: { index: unseenAvailable[0].index } };
        }
        // 情報漏洩防止（アンチリーク戦術）：1枚目のペアが記憶にない時は、
        // 新しい未知タイルを相手に公開する代わりに「既に判明している不一致タイル」をめくって情報アドバンテージを守る
        const knownNonMatching = rememberedAvailable.filter(
          (t) => t.card.rank !== firstTile.card.rank
        );
        if (knownNonMatching.length > 0) {
          const pick = knownNonMatching[Math.floor(Math.random() * knownNonMatching.length)];
          return { type: 'flip', payload: { index: pick.index } };
        }
      }
    }

    // normal は記憶にない時に時々既知の不一致タイルを混ぜて探索する
    if (difficulty === 'normal' && unseenAvailable.length > 0 && Math.random() < 0.28) {
      const pick = available[Math.floor(Math.random() * available.length)];
      return { type: 'flip', payload: { index: pick.index } };
    }

    const pool = unseenAvailable.length > 0 ? unseenAvailable : available;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return { type: 'flip', payload: { index: pick.index } };
  }

  return null;
}

export function sanitizeMemoryState(state: MemoryInternalState, playerId: string): MemoryClientState {
  return {
    rules: state.rules,
    myId: playerId,
    players: state.players,
    tiles: state.tiles.map((t) => {
      const visible = t.matchedBy !== null || state.flippedIndices.includes(t.index);
      return {
        index: t.index,
        matchedBy: t.matchedBy,
        card: visible ? t.card : null,
      };
    }),
    flippedIndices: state.flippedIndices,
    turnPlayerId: state.players[state.turnIndex]?.id ?? '',
    awaitingReset: state.awaitingReset,
    phase: state.phase,
    lastLog: state.lastLog,
  };
}
