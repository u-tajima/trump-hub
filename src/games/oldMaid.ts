import { type Card, formatCardShort } from '../types/card';
import type { CpuDifficulty, OldMaidRules, PlayerInfo } from '../types/game';
import { createDeck, dealCards, shuffle } from '../utils/deck';

export interface OldMaidPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  hand: Card[];
  finishRank: number | null;
}

export interface OldMaidInternalState {
  rules: OldMaidRules;
  players: OldMaidPlayerState[];
  removedJiji: Card | null; // ジジ抜きで抜かれた1枚
  turnIndex: number;         // 引く側のプレイヤー
  targetIndex: number;       // 引かれる側のプレイヤー
  finishedOrder: string[];
  loserId: string | null;
  shuffledTurnIds?: string[];
  lastDrawnIndexByPlayer?: Record<string, number>;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface OldMaidClientState {
  rules: OldMaidRules;
  myId: string;
  myHand: Card[];
  players: {
    id: string;
    name: string;
    isBot: boolean;
    handCount: number;
    finishRank: number | null;
  }[];
  turnPlayerId: string;
  targetPlayerId: string;
  removedJiji: Card | null; // finished時のみ公開
  loserId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

function removePairs(hand: Card[]): { remaining: Card[]; removedCount: number } {
  const byRank = new Map<number, Card[]>();
  const jokers: Card[] = [];
  for (const c of hand) {
    if (c.suit === 'joker') {
      jokers.push(c);
    } else {
      const list = byRank.get(c.rank) ?? [];
      list.push(c);
      byRank.set(c.rank, list);
    }
  }
  const remaining: Card[] = [...jokers];
  let removedCount = 0;
  for (const list of byRank.values()) {
    if (list.length % 2 === 1) {
      remaining.push(list[list.length - 1]);
    }
    removedCount += Math.floor(list.length / 2);
  }
  return { remaining: shuffle(remaining), removedCount };
}

function findPrevActive(players: OldMaidPlayerState[], fromIdx: number): number {
  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx - step + n) % n;
    if (players[idx].finishRank === null && players[idx].hand.length > 0) {
      return idx;
    }
  }
  return fromIdx;
}

function findNextActive(players: OldMaidPlayerState[], fromIdx: number): number {
  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    if (players[idx].finishRank === null && players[idx].hand.length > 0) {
      return idx;
    }
  }
  return fromIdx;
}

export function initOldMaid(playersInfo: PlayerInfo[], rules: OldMaidRules): OldMaidInternalState {
  let deck = shuffle(createDeck(rules.mode === 'baba' ? 1 : 0));
  let removedJiji: Card | null = null;
  if (rules.mode === 'jiji') {
    removedJiji = deck.pop()!;
  }

  const dealt = dealCards(deck, playersInfo.length);
  const finishedOrder: string[] = [];
  const players: OldMaidPlayerState[] = playersInfo.map((p, idx) => {
    const { remaining } = removePairs(dealt[idx]);
    return {
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      hand: remaining,
      finishRank: null,
    };
  });

  players.forEach((p) => {
    if (p.hand.length === 0) {
      p.finishRank = finishedOrder.length + 1;
      finishedOrder.push(p.id);
    }
  });

  const turnIndex = players.findIndex((p) => p.finishRank === null);
  const safeTurn = turnIndex >= 0 ? turnIndex : 0;
  const targetIndex = findPrevActive(players, safeTurn);

  // 万が一最初から1人しか残っていない場合
  const remainingCount = players.filter((p) => p.finishRank === null).length;
  if (remainingCount <= 1) {
    const loser = players.find((p) => p.finishRank === null);
    if (loser) {
      loser.finishRank = players.length;
      finishedOrder.push(loser.id);
    }
    return {
      rules,
      players,
      removedJiji,
      turnIndex: 0,
      targetIndex: 0,
      finishedOrder,
      loserId: loser?.id ?? null,
      phase: 'finished',
      lastLog: 'ペアを捨てた時点で決着がつきました！',
    };
  }

  return {
    rules,
    players,
    removedJiji,
    turnIndex: safeTurn,
    targetIndex,
    finishedOrder,
    loserId: null,
    shuffledTurnIds: [],
    lastDrawnIndexByPlayer: {},
    phase: 'playing',
    lastLog: `${rules.mode === 'baba' ? 'ばば抜き' : 'ジジ抜き'}スタート！ ペアを捨てました。`,
  };
}

export function applyOldMaidAction(
  state: OldMaidInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: OldMaidInternalState; error?: string } {
  if (state.phase !== 'playing') return { state, error: 'ゲームは終了しています' };

  if (action.type === 'shuffle') {
    if (!state.rules.allowShuffle) return { state, error: 'シャッフルは無効です' };
    const players = state.players.map((p) =>
      p.id === playerId ? { ...p, hand: shuffle(p.hand) } : p
    );
    const pName = players.find((p) => p.id === playerId)?.name ?? '';
    const shuffledTurnIds = Array.from(new Set([...(state.shuffledTurnIds ?? []), playerId]));
    return {
      state: {
        ...state,
        players,
        shuffledTurnIds,
        lastLog: `${pName} が手札をシャッフルしました`,
      },
    };
  }

  if (action.type === 'draw') {
    const drawer = state.players[state.turnIndex];
    if (drawer.id !== playerId) return { state, error: 'あなたのターンではありません' };

    const target = state.players[state.targetIndex];
    const cardIndex = (action.payload as { cardIndex?: number })?.cardIndex ?? 0;
    if (cardIndex < 0 || cardIndex >= target.hand.length) {
      return { state, error: '無効なカード位置です' };
    }

    const players = state.players.map((p) => ({ ...p, hand: [...p.hand] }));
    const drawnCard = players[state.targetIndex].hand.splice(cardIndex, 1)[0];
    players[state.turnIndex].hand.push(drawnCard);

    const { remaining, removedCount } = removePairs(players[state.turnIndex].hand);
    players[state.turnIndex].hand = remaining;

    const finishedOrder = [...state.finishedOrder];
    const logs: string[] = [`${drawer.name} が ${target.name} から1枚引きました`];
    if (removedCount > 0) logs.push('✨ペア成立！');

    // 引かれた側が0枚になったか
    if (players[state.targetIndex].hand.length === 0 && players[state.targetIndex].finishRank === null) {
      const rank = finishedOrder.length + 1;
      players[state.targetIndex].finishRank = rank;
      finishedOrder.push(players[state.targetIndex].id);
      logs.push(`🎉 ${players[state.targetIndex].name} が ${rank}位上がり！`);
    }

    // 引いた側が0枚になったか
    if (players[state.turnIndex].hand.length === 0 && players[state.turnIndex].finishRank === null) {
      const rank = finishedOrder.length + 1;
      players[state.turnIndex].finishRank = rank;
      finishedOrder.push(players[state.turnIndex].id);
      logs.push(`🎉 ${players[state.turnIndex].name} が ${rank}位上がり！`);
    }

    const activePlayers = players.filter((p) => p.finishRank === null);
    if (activePlayers.length <= 1) {
      let loserId: string | null = null;
      if (activePlayers.length === 1) {
        loserId = activePlayers[0].id;
        activePlayers[0].finishRank = players.length;
        finishedOrder.push(loserId);
        const lastCard = activePlayers[0].hand[0];
        logs.push(
          `💀 ${activePlayers[0].name} が負け！（残り: ${lastCard ? formatCardShort(lastCard) : ''}）`
        );
      }
      return {
        state: {
          ...state,
          players,
          finishedOrder,
          loserId,
          phase: 'finished',
          lastLog: logs.join(' '),
        },
      };
    }

    const nextTurn = findNextActive(players, state.turnIndex);
    const nextTarget = findPrevActive(players, nextTurn);
    const lastDrawnIndexByPlayer = {
      ...(state.lastDrawnIndexByPlayer ?? {}),
      [drawer.id]: cardIndex,
    };

    return {
      state: {
        ...state,
        players,
        turnIndex: nextTurn,
        targetIndex: nextTarget,
        finishedOrder,
        shuffledTurnIds: [],
        lastDrawnIndexByPlayer,
        lastLog: logs.join(' '),
      },
    };
  }

  return { state, error: '不明なアクションです' };
}

function pickWeightedIndex(weights: number[]): number {
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return Math.floor(Math.random() * weights.length);
  let r = Math.random() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r <= 0) return i;
  }
  return weights.length - 1;
}

export function computeOldMaidBotAction(
  state: OldMaidInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } {
  const bot = state.players[state.turnIndex];
  const target = state.players[state.targetIndex];
  const targetLen = target.hand.length;

  // normal: 完全一様ランダム引き（シャッフルは使わない）
  if (difficulty === 'normal') {
    const cardIndex = Math.floor(Math.random() * targetLen);
    return { type: 'draw', payload: { cardIndex } };
  }

  // シャッフル判断（同一ターンで最大1回までに厳格制限し無限ループを防止）
  const alreadyShuffledThisTurn = (state.shuffledTurnIds ?? []).includes(bot.id);
  const canShuffle = state.rules.allowShuffle && bot.hand.length >= 2 && !alreadyShuffledThisTurn;
  if (canShuffle) {
    const holdsJoker = bot.hand.some((c) => c.suit === 'joker');
    if (difficulty === 'strong') {
      if ((holdsJoker || bot.hand.length <= 3) && Math.random() < 0.45) {
        return { type: 'shuffle' };
      }
    } else {
      // strongest: ジョーカー保持時や終盤（2〜3枚、ジジ抜き4枚以下）で位置を撹乱
      if (holdsJoker) {
        const prob = bot.hand.length <= 5 ? 0.85 : 0.6;
        if (Math.random() < prob) return { type: 'shuffle' };
      } else if (bot.hand.length <= 3 || (state.rules.mode === 'jiji' && bot.hand.length <= 4)) {
        if (Math.random() < 0.72) return { type: 'shuffle' };
      }
    }
  }

  if (targetLen <= 1) {
    return { type: 'draw', payload: { cardIndex: 0 } };
  }

  const lastIdx = state.lastDrawnIndexByPlayer?.[bot.id];

  // strong: 前回とまったく同じ位置を連続して引くのを避ける
  if (difficulty === 'strong') {
    const candidates: number[] = [];
    for (let i = 0; i < targetLen; i++) {
      if (i !== lastIdx) candidates.push(i);
    }
    const pool = candidates.length > 0 ? candidates : Array.from({ length: targetLen }, (_, i) => i);
    const cardIndex = pool[Math.floor(Math.random() * pool.length)];
    return { type: 'draw', payload: { cardIndex } };
  }

  // strongest: 心理的センターバイアス重み付け（端・特に先頭 index 0 の単調さを避け、中央寄りを好む）
  const weights: number[] = [];
  if (targetLen === 2) {
    weights.push(0.42, 0.58);
  } else {
    const mid = (targetLen - 1) / 2;
    for (let i = 0; i < targetLen; i++) {
      const distRatio = Math.abs(i - mid) / Math.max(1, mid);
      let w = 1.0 + 1.45 * (1 - distRatio);
      if (i === 0) w *= 0.45;
      else if (i === targetLen - 1) w *= 0.72;
      weights.push(w);
    }
  }

  if (lastIdx !== undefined && lastIdx >= 0 && lastIdx < targetLen) {
    weights[lastIdx] *= 0.35;
  }

  const cardIndex = pickWeightedIndex(weights);
  return { type: 'draw', payload: { cardIndex } };
}

export function sanitizeOldMaidState(state: OldMaidInternalState, playerId: string): OldMaidClientState {
  const me = state.players.find((p) => p.id === playerId);
  return {
    rules: state.rules,
    myId: playerId,
    myHand: me ? me.hand : [],
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      handCount: p.hand.length,
      finishRank: p.finishRank,
    })),
    turnPlayerId: state.players[state.turnIndex]?.id ?? '',
    targetPlayerId: state.players[state.targetIndex]?.id ?? '',
    removedJiji: state.phase === 'finished' ? state.removedJiji : null,
    loserId: state.loserId,
    phase: state.phase,
    lastLog: state.lastLog,
  };
}
