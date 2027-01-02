import type { Card, Suit } from '../types/card';
import { SUIT_SYMBOLS, formatCardShort } from '../types/card';
import type { CpuDifficulty, Crazy8Rules, PlayerInfo } from '../types/game';
import { createDeck, shuffle, sortCardsByRank } from '../utils/deck';
import { pickScoredMove } from './botUtils';

export type Crazy8Suit = Exclude<Suit, 'joker'>;

export interface Crazy8PlayerState {
  id: string;
  name: string;
  isBot: boolean;
  hand: Card[];
}

export interface Crazy8InternalState {
  rules: Crazy8Rules;
  players: Crazy8PlayerState[];
  deck: Card[];
  discardPile: Card[];
  currentSuit: Crazy8Suit;
  direction: 1 | -1;
  turnIndex: number;
  pendingDraw: number;
  playerMissingSuits?: Record<string, Crazy8Suit[]>;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface Crazy8ClientState {
  rules: Crazy8Rules;
  myId: string;
  myHand: Card[];
  players: {
    id: string;
    name: string;
    isBot: boolean;
    handCount: number;
  }[];
  topCard: Card;
  currentSuit: Crazy8Suit;
  deckCount: number;
  direction: 1 | -1;
  pendingDraw: number;
  turnPlayerId: string;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

const VALID_SUITS: readonly Crazy8Suit[] = ['spade', 'heart', 'diamond', 'club'];

function isValidSuit(s: unknown): s is Crazy8Suit {
  return typeof s === 'string' && (VALID_SUITS as readonly string[]).includes(s);
}

export function canPlayCrazy8Card(
  card: Card,
  topCard: Card,
  currentSuit: Crazy8Suit,
  pendingDraw: number,
  rules: Crazy8Rules
): boolean {
  if (pendingDraw > 0 && rules.drawTwoEnabled) {
    return card.rank === 2;
  }
  if (card.rank === 8) return true;
  if (card.suit === currentSuit) return true;
  if (card.rank === topCard.rank) return true;
  return false;
}

function replenishDeck(
  deck: Card[],
  discardPile: Card[]
): { deck: Card[]; discardPile: Card[] } {
  if (deck.length > 0 || discardPile.length <= 1) {
    return { deck, discardPile };
  }
  const top = discardPile[discardPile.length - 1];
  const recycled = shuffle(discardPile.slice(0, -1));
  return {
    deck: recycled,
    discardPile: [top],
  };
}

function drawFromDeck(
  deckIn: Card[],
  discardIn: Card[],
  count: number
): { drawn: Card[]; deck: Card[]; discardPile: Card[] } {
  let deck = [...deckIn];
  let discardPile = [...discardIn];
  const drawn: Card[] = [];

  for (let i = 0; i < count; i++) {
    if (deck.length === 0) {
      const refilled = replenishDeck(deck, discardPile);
      deck = refilled.deck;
      discardPile = refilled.discardPile;
    }
    if (deck.length === 0) break;
    drawn.push(deck.shift()!);
  }

  return { drawn, deck, discardPile };
}

function advanceIndex(current: number, step: number, direction: 1 | -1, total: number): number {
  return (((current + direction * step) % total) + total) % total;
}

export function initCrazy8(playersInfo: PlayerInfo[], rules: Crazy8Rules): Crazy8InternalState {
  const deck = shuffle(createDeck(0));
  const initialCount = playersInfo.length >= 5 ? 5 : 7;

  let cursor = 0;
  const players: Crazy8PlayerState[] = playersInfo.map((p) => {
    const hand = sortCardsByRank(deck.slice(cursor, cursor + initialCount));
    cursor += initialCount;
    return {
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      hand,
    };
  });

  const remaining = deck.slice(cursor);
  // 最初の場札は可能なら8以外の通常カードを選ぶ
  let firstIdx = remaining.findIndex((c) => c.rank !== 8 && c.rank !== 2 && c.rank !== 11 && c.rank !== 12);
  if (firstIdx < 0) firstIdx = remaining.findIndex((c) => c.rank !== 8);
  if (firstIdx < 0) firstIdx = 0;

  const [firstCard] = remaining.splice(firstIdx, 1);
  const currentSuit: Crazy8Suit = isValidSuit(firstCard.suit) ? firstCard.suit : 'spade';

  return {
    rules,
    players,
    deck: remaining,
    discardPile: [firstCard],
    currentSuit,
    direction: 1,
    turnIndex: 0,
    pendingDraw: 0,
    playerMissingSuits: {},
    winnerId: null,
    phase: 'playing',
    lastLog: `ゲーム開始！場札は ${formatCardShort(firstCard)}（${players[0]?.name ?? ''} のターン）`,
  };
}

export function applyCrazy8Action(
  state: Crazy8InternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: Crazy8InternalState; error?: string } {
  if (state.phase === 'finished') {
    return { state, error: 'ゲームは終了しています' };
  }

  const current = state.players[state.turnIndex];
  if (!current || current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }

  const topCard = state.discardPile[state.discardPile.length - 1];
  const n = state.players.length;

  if (action.type === 'draw') {
    const drawCount = state.pendingDraw > 0 ? state.pendingDraw : 1;
    const { drawn, deck, discardPile } = drawFromDeck(state.deck, state.discardPile, drawCount);
    const players = state.players.map((p, idx) =>
      idx === state.turnIndex
        ? { ...p, hand: sortCardsByRank([...p.hand, ...drawn]) }
        : p
    );
    const nextTurn = advanceIndex(state.turnIndex, 1, state.direction, n);
    const log =
      state.pendingDraw > 0
        ? `${current.name} がドロー累積で ${drawn.length}枚 引きました`
        : drawn.length > 0
        ? `${current.name} が山札から1枚引きました`
        : `${current.name} は山札が空のためパスしました`;

    const nextMissingSuits: Record<string, Crazy8Suit[]> = { ...(state.playerMissingSuits ?? {}) };
    if (state.pendingDraw === 0) {
      const prevList = nextMissingSuits[current.id] ?? [];
      if (!prevList.includes(state.currentSuit)) {
        nextMissingSuits[current.id] = [...prevList, state.currentSuit];
      }
    } else {
      // +2以上の大量ドロー後は手札構成が変わるため欠損スート記録をリセット
      nextMissingSuits[current.id] = [];
    }

    return {
      state: {
        ...state,
        players,
        deck,
        discardPile,
        pendingDraw: 0,
        playerMissingSuits: nextMissingSuits,
        turnIndex: nextTurn,
        lastLog: log,
      },
    };
  }

  if (action.type === 'play') {
    const payload = (action.payload ?? {}) as { cardId?: string; chosenSuit?: unknown };
    const card = current.hand.find((c) => c.id === payload.cardId);
    if (!card) {
      return { state, error: '手札にそのカードがありません' };
    }
    if (!canPlayCrazy8Card(card, topCard, state.currentSuit, state.pendingDraw, state.rules)) {
      return {
        state,
        error:
          state.pendingDraw > 0
            ? `ドロー累積中（+${state.pendingDraw}）は「2」のみ出せます`
            : 'そのカードは場に出せません',
      };
    }

    const nextHand = current.hand.filter((c) => c.id !== card.id);
    const players = state.players.map((p, idx) =>
      idx === state.turnIndex ? { ...p, hand: nextHand } : p
    );
    const discardPile = [...state.discardPile, card];

    // 勝利判定
    if (nextHand.length === 0) {
      const nextSuit: Crazy8Suit =
        card.rank === 8 && isValidSuit(payload.chosenSuit)
          ? payload.chosenSuit
          : isValidSuit(card.suit)
          ? card.suit
          : state.currentSuit;
      return {
        state: {
          ...state,
          players,
          discardPile,
          currentSuit: nextSuit,
          pendingDraw: 0,
          winnerId: current.id,
          phase: 'finished',
          lastLog: `${current.name} が ${formatCardShort(card)} を出して上がり！勝利！`,
        },
      };
    }

    let nextSuit: Crazy8Suit = isValidSuit(card.suit) ? card.suit : state.currentSuit;
    let nextDirection = state.direction;
    let nextPendingDraw = state.pendingDraw;
    let step = 1;
    const effectNotes: string[] = [];

    if (card.rank === 8) {
      nextSuit = isValidSuit(payload.chosenSuit) ? payload.chosenSuit : nextSuit;
      effectNotes.push(`スート指定 ${SUIT_SYMBOLS[nextSuit]}`);
    }

    if (card.rank === 2 && state.rules.drawTwoEnabled) {
      nextPendingDraw += 2;
      effectNotes.push(`ドロー +${nextPendingDraw}`);
    }

    if (card.rank === 11 && state.rules.skipJackEnabled) {
      step = 2;
      effectNotes.push('スキップ');
    }

    if (card.rank === 12 && state.rules.reverseQueenEnabled) {
      if (n === 2) {
        step = 2;
        effectNotes.push('リバース(スキップ)');
      } else {
        nextDirection = state.direction === 1 ? -1 : 1;
        effectNotes.push('リバース');
      }
    }

    const nextTurn = advanceIndex(state.turnIndex, step, nextDirection, n);
    const suffix = effectNotes.length > 0 ? `（${effectNotes.join(' / ')}）` : '';

    const nextMissingSuits: Record<string, Crazy8Suit[]> = { ...(state.playerMissingSuits ?? {}) };
    if (isValidSuit(card.suit) && nextMissingSuits[current.id]) {
      nextMissingSuits[current.id] = nextMissingSuits[current.id].filter((s) => s !== card.suit);
    }

    return {
      state: {
        ...state,
        players,
        discardPile,
        currentSuit: nextSuit,
        direction: nextDirection,
        pendingDraw: nextPendingDraw,
        playerMissingSuits: nextMissingSuits,
        turnIndex: nextTurn,
        lastLog: `${current.name} が ${formatCardShort(card)} を出しました${suffix}`,
      },
    };
  }

  return { state, error: '不明なアクションです' };
}

export function sanitizeCrazy8State(
  state: Crazy8InternalState,
  playerId: string
): Crazy8ClientState {
  const me = state.players.find((p) => p.id === playerId);
  const topCard = state.discardPile[state.discardPile.length - 1];

  return {
    rules: state.rules,
    myId: playerId,
    myHand: me ? me.hand : [],
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      handCount: p.hand.length,
    })),
    topCard,
    currentSuit: state.currentSuit,
    deckCount: state.deck.length,
    direction: state.direction,
    pendingDraw: state.pendingDraw,
    turnPlayerId: state.players[state.turnIndex]?.id ?? '',
    winnerId: state.winnerId,
    phase: state.phase,
    lastLog: state.lastLog,
  };
}

function chooseBestSuitForBot(
  hand: Card[],
  excludeCardId: string,
  preferredMissingSuits: Crazy8Suit[] = [],
  missingWeight = 0
): Crazy8Suit {
  const counts: Record<Crazy8Suit, number> = {
    spade: 0,
    heart: 0,
    diamond: 0,
    club: 0,
  };
  for (const c of hand) {
    if (c.id === excludeCardId) continue;
    if (isValidSuit(c.suit)) {
      counts[c.suit] += 1;
    }
  }
  let best: Crazy8Suit = 'spade';
  let bestScore = -Infinity;
  for (const s of VALID_SUITS) {
    const sc = counts[s] * 18 + (preferredMissingSuits.includes(s) ? missingWeight : 0);
    if (sc > bestScore) {
      bestScore = sc;
      best = s;
    }
  }
  return best;
}

function evaluateRemainingConnectivity(remaining: Card[], nextSuit: Crazy8Suit, nextRank: number): number {
  if (remaining.length === 0) return 500;
  let score = 0;
  // 次の場スート・場ランクに繋げられる枚数
  let immediateFollowUps = 0;
  for (const c of remaining) {
    if (c.rank === 8 || c.suit === nextSuit || c.rank === nextRank) {
      immediateFollowUps++;
    }
  }
  score += immediateFollowUps * 16;

  // 残り手札内の連結性（同スート・同ランクのリンク数が多いほど引き詰まりしにくい）
  let isolatedCount = 0;
  let linkEdges = 0;
  for (let i = 0; i < remaining.length; i++) {
    const a = remaining[i];
    if (a.rank === 8) continue;
    let deg = 0;
    for (let j = 0; j < remaining.length; j++) {
      if (i === j) continue;
      const b = remaining[j];
      if (b.rank === 8 || a.suit === b.suit || a.rank === b.rank) {
        deg++;
        if (j > i) linkEdges++;
      }
    }
    if (deg === 0) isolatedCount++;
  }
  score += linkEdges * 7;
  score -= isolatedCount * 14;
  return score;
}

export function computeCrazy8BotAction(
  state: Crazy8InternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } {
  const bot = state.players[state.turnIndex];
  const topCard = state.discardPile[state.discardPile.length - 1];
  const playable = bot.hand.filter((c) =>
    canPlayCrazy8Card(c, topCard, state.currentSuit, state.pendingDraw, state.rules)
  );

  if (playable.length === 0) {
    return { type: 'draw' };
  }

  // 残り1枚なら即上がり
  if (bot.hand.length === 1) {
    const last = playable[0];
    if (last.rank === 8) {
      return { type: 'play', payload: { cardId: last.id, chosenSuit: state.currentSuit } };
    }
    return { type: 'play', payload: { cardId: last.id } };
  }

  const n = state.players.length;
  const nextIdx = advanceIndex(state.turnIndex, 1, state.direction, n);
  const prevIdx = advanceIndex(state.turnIndex, 1, state.direction === 1 ? -1 : 1, n);
  const nextPlayer = state.players[nextIdx];
  const prevPlayer = state.players[prevIdx];
  const nextHandCount = nextPlayer?.hand.length ?? 99;
  const prevHandCount = prevPlayer?.hand.length ?? 99;

  // normal: 合法手の中からほぼランダムに選択（8の温存や次プレイヤー枚数の考慮は弱い）
  if (difficulty === 'normal') {
    const scoredNormal = playable.map((c) => {
      let score = 20;
      if (c.rank === 8) score -= 8; // わずかに8を控える程度
      return { move: c, score };
    });
    const chosen =
      pickScoredMove(scoredNormal, 'normal', { normalNoise: 30, normalTopK: playable.length }) ??
      playable[0];
    if (chosen.rank === 8) {
      const remSuits = bot.hand
        .filter((h) => h.id !== chosen.id && isValidSuit(h.suit))
        .map((h) => h.suit as Crazy8Suit);
      const suitPool = remSuits.length > 0 ? remSuits : [...VALID_SUITS];
      const chosenSuit = suitPool[Math.floor(Math.random() * suitPool.length)];
      return { type: 'play', payload: { cardId: chosen.id, chosenSuit } };
    }
    return { type: 'play', payload: { cardId: chosen.id } };
  }

  // strong: 8温存・手札最多スート優先・次プレイヤー<=3枚時の2/J/Q展開
  if (difficulty === 'strong') {
    const nonEights = playable.filter((c) => c.rank !== 8);
    if (nonEights.length > 0) {
      const suitCounts: Record<Crazy8Suit, number> = { spade: 0, heart: 0, diamond: 0, club: 0 };
      for (const c of bot.hand) {
        if (isValidSuit(c.suit)) suitCounts[c.suit]++;
      }

      const scored = nonEights.map((c) => {
        let score = 10;
        const cSuit = isValidSuit(c.suit) ? c.suit : state.currentSuit;
        // 自分が多く持つスートに寄せる
        score += (suitCounts[cSuit] - 1) * 9;

        const isDrawTwo = c.rank === 2 && state.rules.drawTwoEnabled;
        const isSkip = c.rank === 11 && state.rules.skipJackEnabled;
        const isRev = c.rank === 12 && state.rules.reverseQueenEnabled;

        if (nextHandCount <= 3) {
          if (isDrawTwo) score += 45;
          if (isSkip) score += 35;
          if (isRev) score += n === 2 || prevHandCount > nextHandCount ? 32 : 12;
        } else {
          if (isDrawTwo) score += 16;
          if (isSkip) score += 12;
          if (isRev) score += 10;
        }

        // 残り2枚で手札に8があるなら通常札を出して8上がり確定
        if (bot.hand.length === 2 && bot.hand.some((h) => h.id !== c.id && h.rank === 8)) {
          score += 500;
        }

        return { move: c, score };
      });

      const chosen =
        pickScoredMove(scored, 'strong', { strongNoise: 8, strongTopK: 2 }) ?? scored[0].move;
      return { type: 'play', payload: { cardId: chosen.id } };
    }

    const eight = playable[0];
    const chosenSuit = chooseBestSuitForBot(bot.hand, eight.id);
    return { type: 'play', payload: { cardId: eight.id, chosenSuit } };
  }

  // strongest: 相手欠損スート追跡＋手札連結性評価＋2手コンボ勝利＋先制妨害（8スート切替 / 2 / J / Q）
  const nextMissing = nextPlayer ? state.playerMissingSuits?.[nextPlayer.id] ?? [] : [];
  const nextDangerous = nextHandCount <= 2;

  const candidates: { move: { cardId: string; chosenSuit?: Crazy8Suit }; score: number }[] = [];

  for (const c of playable) {
    const remaining = bot.hand.filter((h) => h.id !== c.id);
    const isDrawTwo = c.rank === 2 && state.rules.drawTwoEnabled;
    const isSkip = c.rank === 11 && state.rules.skipJackEnabled;
    const isRev = c.rank === 12 && state.rules.reverseQueenEnabled;
    const givesImmediateExtraTurn = (isSkip || (isRev && n === 2)) && n === 2;

    if (c.rank === 8) {
      // 8は4スートすべての指定先を候補評価
      for (const targetSuit of VALID_SUITS) {
        let score = 0;

        // 残り1枚が非8の時は、先に通常札を出して8を最終上がり札に温存する方が圧倒的に強い
        if (remaining.length === 1) {
          score -= 120;
        } else {
          // 温存コスト（ただし相手が残り2枚以下で欠損スートへ飛ばせるなら先制投入を強く評価）
          const hitsMissing = nextMissing.includes(targetSuit);
          if (nextDangerous && hitsMissing) {
            score += 75;
          } else if (nextDangerous && targetSuit !== state.currentSuit) {
            score += 18;
          } else {
            score -= 55;
          }
        }

        // 指定先スートの自分保有数・連結性・相手欠損スート
        const myInSuit = remaining.filter((r) => r.rank !== 8 && r.suit === targetSuit).length;
        score += myInSuit * 22;
        score += evaluateRemainingConnectivity(remaining, targetSuit, 8);
        if (nextMissing.includes(targetSuit)) {
          score += nextDangerous ? 55 : nextHandCount <= 3 ? 28 : 16;
        }

        candidates.push({ move: { cardId: c.id, chosenSuit: targetSuit }, score });
      }
      continue;
    }

    const nextSuit: Crazy8Suit = isValidSuit(c.suit) ? c.suit : state.currentSuit;
    let score = 0;

    // 1. 2人戦での2手即勝ちコンボ（Jスキップ / Qリバース → 残り1枚がそのまま出せる）
    if (givesImmediateExtraTurn && remaining.length === 1) {
      const lastCard = remaining[0];
      if (canPlayCrazy8Card(lastCard, c, nextSuit, 0, state.rules)) {
        score += 50000;
      }
    }

    // 2. 残り2枚で相方が「8」なら今この通常札を出して次ターン必勝
    if (remaining.length === 1 && remaining[0].rank === 8) {
      score += 20000;
    }

    // 3. 残り手札の連結性（孤立札を減らしフォローアップを最大化）
    score += evaluateRemainingConnectivity(remaining, nextSuit, c.rank);

    // 4. 相手（次手番）が引かされた欠損スートへの切り替え
    if (nextMissing.includes(nextSuit)) {
      score += nextDangerous ? 68 : nextHandCount <= 3 ? 34 : 20;
    }

    // 5. 特殊カード（+2 / J / Q）の戦術的タイミング
    if (nextDangerous) {
      if (isDrawTwo) score += 95;
      if (isSkip) score += 80;
      if (isRev) {
        score += n === 2 ? 80 : prevHandCount > nextHandCount ? 72 : 18;
      }
    } else if (nextHandCount === 3) {
      if (isDrawTwo) score += 45;
      if (isSkip) score += 35;
      if (isRev) score += n === 2 || prevHandCount > nextHandCount ? 32 : 8;
    } else {
      // まだ余裕がある時は、手札が少ない時に備えて強力な妨害札を少し温存しつつ、2人戦の連撃なら活用
      if (isDrawTwo) score += 10;
      if (isSkip) score += n === 2 ? 22 : 6;
      if (isRev) score += n === 2 ? 22 : 4;
    }

    // 6. 自分の手札に他スートとの橋渡しがない単独スート札は早めに処分
    const sameSuitLeft = remaining.filter((r) => r.rank !== 8 && r.suit === nextSuit).length;
    if (sameSuitLeft > 0) {
      score += Math.min(3, sameSuitLeft) * 10;
    }

    candidates.push({ move: { cardId: c.id }, score });
  }

  const chosen = pickScoredMove(candidates, 'strongest') ?? candidates[0].move;
  return { type: 'play', payload: chosen };
}
