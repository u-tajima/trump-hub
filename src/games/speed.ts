import { type Card, formatCardShort } from '../types/card';
import type { CpuDifficulty, PlayerInfo, SpeedRules } from '../types/game';
import { createDeck, shuffle } from '../utils/deck';
import { pickScoredMove } from './botUtils';

export interface SpeedPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  fieldHand: (Card | null)[]; // 4枠固定の見えている場札（空き枠はnull）
  drawPile: Card[];           // 自分の山札
  readyFlip: boolean;         // 「せーの！」待ちフラグ
}

export interface SpeedInternalState {
  rules: SpeedRules;
  players: [SpeedPlayerState, SpeedPlayerState];
  centerPiles: [Card, Card];
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface SpeedClientState {
  rules: SpeedRules;
  myId: string;
  me: {
    id: string;
    name: string;
    fieldHand: (Card | null)[];
    drawPileCount: number;
    readyFlip: boolean;
  };
  opponent: {
    id: string;
    name: string;
    isBot: boolean;
    fieldHand: (Card | null)[];
    fieldHandCount: number;
    drawPileCount: number;
    readyFlip: boolean;
  };
  centerPiles: [Card, Card];
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export function initSpeed(playersInfo: PlayerInfo[], rules: SpeedRules): SpeedInternalState {
  const deck = shuffle(createDeck(0));
  const p1Cards = deck.slice(0, 26);
  const p2Cards = deck.slice(26, 52);

  // 最初の1枚ずつを中央の台札に、4枚ずつを場札に、残り21枚ずつを山札に
  const center0 = p1Cards[0];
  const center1 = p2Cards[0];

  const p1: SpeedPlayerState = {
    id: playersInfo[0].id,
    name: playersInfo[0].name,
    isBot: playersInfo[0].isBot,
    fieldHand: p1Cards.slice(1, 5),
    drawPile: p1Cards.slice(5),
    readyFlip: false,
  };

  const p2: SpeedPlayerState = {
    id: playersInfo[1].id,
    name: playersInfo[1].name,
    isBot: playersInfo[1].isBot,
    fieldHand: p2Cards.slice(1, 5),
    drawPile: p2Cards.slice(5),
    readyFlip: false,
  };

  return {
    rules,
    players: [p1, p2],
    centerPiles: [center0, center1],
    winnerId: null,
    phase: 'playing',
    lastLog: 'スピード開始！台札の±1のカードを素早く出そう！',
  };
}

export function canPlaceOnSpeedPile(card: Card, pileCard: Card, rules: SpeedRules): boolean {
  const diff = Math.abs(card.rank - pileCard.rank);
  if (diff === 1) return true;
  if (rules.sameRankAllowed && diff === 0) return true;
  if (rules.akConnect && ((card.rank === 1 && pileCard.rank === 13) || (card.rank === 13 && pileCard.rank === 1))) {
    return true;
  }
  return false;
}

function getActiveCards(fieldHand: (Card | null)[]): Card[] {
  return fieldHand.filter((c): c is Card => c !== null);
}

function normalizeSlots(fieldHand: (Card | null)[]): (Card | null)[] {
  return Array.from({ length: 4 }, (_, i) => fieldHand[i] ?? null);
}

function refillHand(p: SpeedPlayerState): SpeedPlayerState {
  const fieldHand = normalizeSlots(p.fieldHand);
  const drawPile = [...p.drawPile];
  for (let i = 0; i < 4 && drawPile.length > 0; i++) {
    if (fieldHand[i] === null) {
      fieldHand[i] = drawPile.shift()!;
    }
  }
  return { ...p, fieldHand, drawPile };
}

export function applySpeedAction(
  state: SpeedInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: SpeedInternalState; error?: string } {
  if (state.phase !== 'playing') return { state, error: 'ゲームは終了しています' };
  const pIdx = state.players.findIndex((p) => p.id === playerId);
  if (pIdx < 0) return { state, error: 'プレイヤーが見つかりません' };

  const players: [SpeedPlayerState, SpeedPlayerState] = [
    { ...state.players[0], fieldHand: [...state.players[0].fieldHand], drawPile: [...state.players[0].drawPile] },
    { ...state.players[1], fieldHand: [...state.players[1].fieldHand], drawPile: [...state.players[1].drawPile] },
  ];

  if (action.type === 'refill') {
    players[pIdx] = { ...refillHand(players[pIdx]), readyFlip: false };
    return { state: { ...state, players } };
  }

  if (action.type === 'play') {
    const { cardId, pileIndex } = (action.payload as { cardId: string; pileIndex: 0 | 1 }) ?? {};
    const me = players[pIdx];
    const cardIdx = me.fieldHand.findIndex((c) => c !== null && c.id === cardId);
    if (cardIdx < 0) return { state, error: 'カードが手元にありません' };

    const card = me.fieldHand[cardIdx]!;
    const targetPile = state.centerPiles[pileIndex];
    if (!canPlaceOnSpeedPile(card, targetPile, state.rules)) {
      return { state, error: 'その台札には出せません' };
    }

    // 左詰めせず、出した枠を空にする（自動補充ONならその空き枠へ新しいカードを置く）
    me.fieldHand[cardIdx] = null;
    if (state.rules.autoRefill) {
      players[pIdx] = refillHand(me);
    }
    players[0].readyFlip = false;
    players[1].readyFlip = false;

    const centerPiles: [Card, Card] = [...state.centerPiles] as [Card, Card];
    centerPiles[pileIndex] = card;

    // 勝利判定
    if (getActiveCards(players[pIdx].fieldHand).length === 0 && players[pIdx].drawPile.length === 0) {
      return {
        state: {
          ...state,
          players,
          centerPiles,
          winnerId: players[pIdx].id,
          phase: 'finished',
          lastLog: `🏆 ${players[pIdx].name} の勝利！`,
        },
      };
    }

    return {
      state: {
        ...state,
        players,
        centerPiles,
        lastLog: `${players[pIdx].name} が ${formatCardShort(card)} を出した！`,
      },
    };
  }

  if (action.type === 'readyFlip') {
    players[pIdx].readyFlip = !players[pIdx].readyFlip;

    // 相手がBotなら、Botに出せるカードがなく補充もできない時は即座にBotも readyFlip にする
    const otherIdx = pIdx === 0 ? 1 : 0;
    const botCanRefill =
      !state.rules.autoRefill &&
      getActiveCards(players[otherIdx].fieldHand).length < 4 &&
      players[otherIdx].drawPile.length > 0;
    if (
      players[otherIdx].isBot &&
      !botCanRefill &&
      !hasAnyPlayableCard(players[otherIdx], state.centerPiles, state.rules)
    ) {
      players[otherIdx].readyFlip = true;
    }

    if (players[0].readyFlip && players[1].readyFlip) {
      const centerPiles: [Card, Card] = [...state.centerPiles] as [Card, Card];
      const activeIds = new Set<string>([
        ...getActiveCards(players[0].fieldHand).map((c) => c.id),
        ...players[0].drawPile.map((c) => c.id),
        ...getActiveCards(players[1].fieldHand).map((c) => c.id),
        ...players[1].drawPile.map((c) => c.id),
        centerPiles[0].id,
        centerPiles[1].id,
      ]);
      const buriedPool = shuffle(createDeck(0).filter((c) => !activeIds.has(c.id)));

      for (let i = 0; i < 2; i++) {
        if (players[i].drawPile.length > 0) {
          centerPiles[i] = players[i].drawPile.shift()!;
        } else if (getActiveCards(players[i].fieldHand).length > 1) {
          const firstIdx = players[i].fieldHand.findIndex((c) => c !== null);
          if (firstIdx >= 0) {
            centerPiles[i] = players[i].fieldHand[firstIdx]!;
            players[i].fieldHand[firstIdx] = null;
          }
        } else if (buriedPool.length > 0) {
          centerPiles[i] = buriedPool.shift()!;
        }
        players[i].readyFlip = false;
      }
      return {
        state: {
          ...state,
          players,
          centerPiles,
          lastLog: '⚡ せーの！で台札をめくりました！',
        },
      };
    }

    return {
      state: {
        ...state,
        players,
        lastLog: `${players[pIdx].name} が「せーの！」待機中…`,
      },
    };
  }

  return { state, error: '不明なアクションです' };
}

function hasAnyPlayableCard(p: SpeedPlayerState, centerPiles: [Card, Card], rules: SpeedRules): boolean {
  return getActiveCards(p.fieldHand).some(
    (c) => canPlaceOnSpeedPile(c, centerPiles[0], rules) || canPlaceOnSpeedPile(c, centerPiles[1], rules)
  );
}

function computeLongestChainFromHand(topCard: Card, remainingHand: Card[], rules: SpeedRules): number {
  if (remainingHand.length === 0) return 0;
  let best = 0;
  for (let i = 0; i < remainingHand.length; i++) {
    const c = remainingHand[i];
    if (canPlaceOnSpeedPile(c, topCard, rules)) {
      const nextRem = remainingHand.filter((_, idx) => idx !== i);
      const len = 1 + computeLongestChainFromHand(c, nextRem, rules);
      if (len > best) best = len;
    }
  }
  return best;
}

function searchTwoPileMaxCombo(
  pile0: Card,
  pile1: Card,
  remainingHand: Card[],
  rules: SpeedRules
): number {
  if (remainingHand.length === 0) return 0;
  let best = 0;
  for (let i = 0; i < remainingHand.length; i++) {
    const c = remainingHand[i];
    const nextRem = remainingHand.filter((_, idx) => idx !== i);
    if (canPlaceOnSpeedPile(c, pile0, rules)) {
      const len = 1 + searchTwoPileMaxCombo(c, pile1, nextRem, rules);
      if (len > best) best = len;
      if (best === remainingHand.length) return best;
    }
    if (canPlaceOnSpeedPile(c, pile1, rules)) {
      const len = 1 + searchTwoPileMaxCombo(pile0, c, nextRem, rules);
      if (len > best) best = len;
      if (best === remainingHand.length) return best;
    }
  }
  return best;
}

export function computeSpeedBotAction(
  state: SpeedInternalState,
  botId: string,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  const botIdx = state.players.findIndex((p) => p.id === botId);
  if (botIdx < 0) return null;
  const bot = state.players[botIdx];
  const opp = state.players[botIdx === 0 ? 1 : 0];

  const activeHand = getActiveCards(bot.fieldHand);

  // normal: 合法手の中からランダムに1手選択（コンボ探索なし）
  if (difficulty === 'normal') {
    const legalMoves: { cardId: string; pileIndex: 0 | 1 }[] = [];
    for (const c of activeHand) {
      for (const pileIndex of [0, 1] as const) {
        if (canPlaceOnSpeedPile(c, state.centerPiles[pileIndex], state.rules)) {
          legalMoves.push({ cardId: c.id, pileIndex });
        }
      }
    }
    if (legalMoves.length > 0) {
      const pick = legalMoves[Math.floor(Math.random() * legalMoves.length)];
      return { type: 'play', payload: pick };
    }
    if (!state.rules.autoRefill && activeHand.length < 4 && bot.drawPile.length > 0) {
      return { type: 'refill' };
    }
    if (!bot.readyFlip) {
      return { type: 'readyFlip' };
    }
    return null;
  }

  const rankCounts = new Map<number, number>();
  for (const c of activeHand) {
    rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
  }

  const oppHand = getActiveCards(opp.fieldHand);
  const oppPlayableOnPile: [number, number] = [
    oppHand.filter((oc) => canPlaceOnSpeedPile(oc, state.centerPiles[0], state.rules)).length,
    oppHand.filter((oc) => canPlaceOnSpeedPile(oc, state.centerPiles[1], state.rules)).length,
  ];
  const oppUrgency = opp.drawPile.length + oppHand.length <= 6 ? 1.5 : 1.0;

  const scoredMoves: { move: { cardId: string; pileIndex: 0 | 1 }; score: number }[] = [];

  for (const c of activeHand) {
    const remaining = activeHand.filter((h) => h.id !== c.id);
    for (const pileIndex of [0, 1] as const) {
      if (!canPlaceOnSpeedPile(c, state.centerPiles[pileIndex], state.rules)) continue;

      let score = 0;

      if (difficulty === 'strongest') {
        // 1. 両台札を使った同時2パイルDFS最大コンボ長を探索
        const nextP0 = pileIndex === 0 ? c : state.centerPiles[0];
        const nextP1 = pileIndex === 1 ? c : state.centerPiles[1];
        const twoPileCombo = 1 + searchTwoPileMaxCombo(nextP0, nextP1, remaining, state.rules);

        // 山札0で手札全出し切り勝利が確定するコンボを最優先
        if (bot.drawPile.length === 0 && twoPileCombo === activeHand.length) {
          score += 10000;
        }
        score += twoPileCombo * 75;

        // 2. 相手の公開場札（fieldHand）妨害：相手が出せる台札を優先的に潰す
        const blockedOppCards = oppPlayableOnPile[pileIndex];
        const oppPlayableAfter = oppHand.filter((oc) =>
          canPlaceOnSpeedPile(oc, c, state.rules)
        ).length;
        // 相手が出せる台札を上書きして止められれば高加点、逆に相手の場札へ繋げてしまう着地は大減点
        score += blockedOppCards * 38 * oppUrgency;
        score -= oppPlayableAfter * 46 * oppUrgency;
        if (blockedOppCards > 0 && oppPlayableAfter === 0) {
          score += 32 * oppUrgency; // 完全ブロックボーナス
        }

        // 3. 両方の台札に自分の次手がある状態を維持
        const otherPile = state.centerPiles[pileIndex === 0 ? 1 : 0];
        const canPlayNextOnNew = remaining.some((r) => canPlaceOnSpeedPile(r, c, state.rules));
        const canPlayNextOnOther = remaining.some((r) =>
          canPlaceOnSpeedPile(r, otherPile, state.rules)
        );
        if (canPlayNextOnNew && canPlayNextOnOther) score += 28;
        else if (canPlayNextOnNew || canPlayNextOnOther) score += 12;

        // 4. 手札内のダブり数字を優先消化して受け入れ幅を広げる
        if ((rankCounts.get(c.rank) ?? 0) >= 2) {
          score += 15;
        }
      } else {
        // strong: 既存の単一パイル最長チェーン＋両台札互換性ヒューリスティック
        const chainLen = computeLongestChainFromHand(c, remaining, state.rules);
        score += chainLen * 50;

        const otherPile = state.centerPiles[pileIndex === 0 ? 1 : 0];
        if (remaining.some((remCard) => canPlaceOnSpeedPile(remCard, otherPile, state.rules))) {
          score += 25;
        }

        if ((rankCounts.get(c.rank) ?? 0) >= 2) {
          score += 12;
        }
      }

      scoredMoves.push({ move: { cardId: c.id, pileIndex }, score });
    }
  }

  // 出せるカードがあれば補充より先に即座に場へ出して主導権を握る
  if (scoredMoves.length > 0) {
    const chosen =
      pickScoredMove(scoredMoves, difficulty, { strongNoise: 8, strongTopK: 2 }) ??
      scoredMoves[0].move;
    return { type: 'play', payload: chosen };
  }

  if (!state.rules.autoRefill && activeHand.length < 4 && bot.drawPile.length > 0) {
    return { type: 'refill' };
  }

  if (!bot.readyFlip) {
    return { type: 'readyFlip' };
  }
  return null;
}

export function sanitizeSpeedState(state: SpeedInternalState, playerId: string): SpeedClientState {
  const meIdx = state.players[0].id === playerId ? 0 : 1;
  const oppIdx = meIdx === 0 ? 1 : 0;
  const me = state.players[meIdx];
  const opp = state.players[oppIdx];

  return {
    rules: state.rules,
    myId: playerId,
    me: {
      id: me.id,
      name: me.name,
      fieldHand: normalizeSlots(me.fieldHand),
      drawPileCount: me.drawPile.length,
      readyFlip: me.readyFlip,
    },
    opponent: {
      id: opp.id,
      name: opp.name,
      isBot: opp.isBot,
      fieldHand: normalizeSlots(opp.fieldHand),
      fieldHandCount: getActiveCards(opp.fieldHand).length,
      drawPileCount: opp.drawPile.length,
      readyFlip: opp.readyFlip,
    },
    centerPiles: state.centerPiles,
    winnerId: state.winnerId,
    phase: state.phase,
    lastLog: state.lastLog,
  };
}
