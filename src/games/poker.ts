import type { Card } from '../types/card';
import type { CpuDifficulty, PlayerInfo, PokerRules } from '../types/game';
import { createDeck, shuffle, sortCardsByRank } from '../utils/deck';

export type PokerHandCategory =
  | 10 // Five of a Kind (with Joker)
  | 9 // Straight Flush / Royal
  | 8 // Four of a Kind
  | 7 // Full House
  | 6 // Flush
  | 5 // Straight
  | 4 // Three of a Kind
  | 3 // Two Pair
  | 2 // One Pair
  | 1; // High Card

export interface EvaluatedPokerHand {
  category: PokerHandCategory;
  tiebreakers: number[];
  name: string;
  score: number; // comparable numeric score
}

export interface PokerPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  chips: number;
  hand: Card[];
  currentBet: number;
  folded: boolean;
  actedThisRound: boolean;
  evaluated: EvaluatedPokerHand | null;
  lastDrawCount?: number | null;
}

export type PokerSubPhase = 'bet1' | 'draw' | 'bet2' | 'showdown';

export interface PokerInternalState {
  rules: PokerRules;
  players: PokerPlayerState[];
  deck: Card[];
  pot: number;
  highestBet: number;
  round: number;
  dealerIndex: number;
  turnIndex: number;
  subPhase: PokerSubPhase;
  handWinners: string[];
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface PokerClientState {
  rules: PokerRules;
  myId: string;
  myHand: Card[];
  players: {
    id: string;
    name: string;
    isBot: boolean;
    chips: number;
    handCount: number;
    currentBet: number;
    folded: boolean;
    revealedHand: Card[] | null;
    evaluated: EvaluatedPokerHand | null;
  }[];
  pot: number;
  highestBet: number;
  round: number;
  dealerIndex: number;
  turnPlayerId: string;
  subPhase: PokerSubPhase;
  handWinners: string[];
  phase: 'playing' | 'finished';
  lastLog: string;
}

function rankVal(r: number): number {
  return r === 1 ? 14 : r;
}

function evaluateFiveNormal(cards: Card[]): EvaluatedPokerHand {
  const ranks = cards.map((c) => rankVal(c.rank)).sort((a, b) => b - a);
  const suits = cards.map((c) => c.suit);
  const isFlush = suits.every((s) => s === suits[0]);

  const uniqueRanks = Array.from(new Set(ranks));
  let isStraight = false;
  let straightHigh = 0;
  if (uniqueRanks.length === 5) {
    if (uniqueRanks[0] - uniqueRanks[4] === 4) {
      isStraight = true;
      straightHigh = uniqueRanks[0];
    } else if (
      uniqueRanks[0] === 14 &&
      uniqueRanks[1] === 5 &&
      uniqueRanks[2] === 4 &&
      uniqueRanks[3] === 3 &&
      uniqueRanks[4] === 2
    ) {
      isStraight = true;
      straightHigh = 5;
    }
  }

  const counts = new Map<number, number>();
  for (const r of ranks) counts.set(r, (counts.get(r) ?? 0) + 1);
  const groups = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || b[0] - a[0]);

  let category: PokerHandCategory = 1;
  let tiebreakers: number[] = ranks;
  let name = 'ハイカード';

  if (isFlush && isStraight) {
    category = 9;
    tiebreakers = [straightHigh];
    name = straightHigh === 14 ? 'ロイヤルフラッシュ' : 'ストレートフラッシュ';
  } else if (groups[0][1] === 4) {
    category = 8;
    tiebreakers = [groups[0][0], groups[1][0]];
    name = 'フォーカード';
  } else if (groups[0][1] === 3 && groups[1][1] === 2) {
    category = 7;
    tiebreakers = [groups[0][0], groups[1][0]];
    name = 'フルハウス';
  } else if (isFlush) {
    category = 6;
    tiebreakers = ranks;
    name = 'フラッシュ';
  } else if (isStraight) {
    category = 5;
    tiebreakers = [straightHigh];
    name = 'ストレート';
  } else if (groups[0][1] === 3) {
    category = 4;
    tiebreakers = [groups[0][0], ...groups.slice(1).map((g) => g[0])];
    name = 'スリーカード';
  } else if (groups[0][1] === 2 && groups[1][1] === 2) {
    category = 3;
    tiebreakers = [groups[0][0], groups[1][0], groups[2][0]];
    name = 'ツーペア';
  } else if (groups[0][1] === 2) {
    category = 2;
    tiebreakers = [groups[0][0], ...groups.slice(1).map((g) => g[0])];
    name = 'ワンペア';
  }

  const score =
    category * 1e10 +
    (tiebreakers[0] ?? 0) * 1e8 +
    (tiebreakers[1] ?? 0) * 1e6 +
    (tiebreakers[2] ?? 0) * 1e4 +
    (tiebreakers[3] ?? 0) * 1e2 +
    (tiebreakers[4] ?? 0);

  return { category, tiebreakers, name, score };
}

export function evaluatePokerHand(cards: Card[]): EvaluatedPokerHand {
  const jokers = cards.filter((c) => c.suit === 'joker');
  if (jokers.length === 0) return evaluateFiveNormal(cards);

  const normals = cards.filter((c) => c.suit !== 'joker');
  // 同じランク4枚 + ジョーカー = ファイブカード
  if (normals.length === 4 && normals.every((c) => c.rank === normals[0].rank)) {
    const rv = rankVal(normals[0].rank);
    return {
      category: 10,
      tiebreakers: [rv],
      name: 'ファイブカード',
      score: 10 * 1e10 + rv * 1e8,
    };
  }

  const suits: Card['suit'][] = ['spade', 'heart', 'diamond', 'club'];
  let best: EvaluatedPokerHand | null = null;

  for (const s of suits) {
    for (let r = 1; r <= 13; r++) {
      const sub: Card = { id: `wild-${s}-${r}`, suit: s, rank: r as Card['rank'] };
      const ev = evaluateFiveNormal([...normals, sub]);
      if (!best || ev.score > best.score) best = ev;
    }
  }
  return best!;
}

function nextActiveIndex(players: PokerPlayerState[], fromIdx: number, requireChips = false): number {
  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    if (!players[idx].folded && (!requireChips || players[idx].chips > 0)) return idx;
  }
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    if (!players[idx].folded) return idx;
  }
  return fromIdx;
}

function startNewHand(
  playersIn: PokerPlayerState[],
  rules: PokerRules,
  round: number,
  dealerIndex: number
): PokerInternalState {
  const deck = shuffle(createDeck(rules.jokerEnabled ? 1 : 0));
  let cursor = 0;
  let pot = 0;

  const players: PokerPlayerState[] = playersIn.map((p) => {
    // チップ0で破産したプレイヤーは救済アンティ（ante * 2）を付与して全ハンド参加可能にする
    const effectiveChips = p.chips <= 0 ? rules.ante * 2 : p.chips;
    const antePaid = Math.min(effectiveChips, rules.ante);
    pot += antePaid;
    const hand = sortCardsByRank(deck.slice(cursor, cursor + 5));
    cursor += 5;
    return {
      ...p,
      chips: effectiveChips - antePaid,
      hand,
      currentBet: 0,
      folded: false,
      actedThisRound: false,
      evaluated: null,
      lastDrawCount: null,
    };
  });

  const turnIndex = nextActiveIndex(players, dealerIndex, true);
  const roundLabel = rules.rounds > 0 ? `${round}/${rules.rounds}` : `${round}`;

  return {
    rules,
    players,
    deck: deck.slice(cursor),
    pot,
    highestBet: 0,
    round,
    dealerIndex,
    turnIndex,
    subPhase: 'bet1',
    handWinners: [],
    phase: 'playing',
    lastLog: `ハンド ${roundLabel} 開始（アンティ ${rules.ante}）`,
  };
}

export function initPoker(playersInfo: PlayerInfo[], rules: PokerRules): PokerInternalState {
  const players: PokerPlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    chips: rules.startChips,
    hand: [],
    currentBet: 0,
    folded: false,
    actedThisRound: false,
    evaluated: null,
    lastDrawCount: null,
  }));
  return startNewHand(players, rules, 1, 0);
}

function resolveShowdown(state: PokerInternalState): PokerInternalState {
  const active = state.players.filter((p) => !p.folded);
  const players = state.players.map((p) => ({
    ...p,
    evaluated: p.folded ? null : evaluatePokerHand(p.hand),
  }));

  let bestScore = -1;
  for (const p of players) {
    if (!p.folded && p.evaluated && p.evaluated.score > bestScore) {
      bestScore = p.evaluated.score;
    }
  }

  const winners = players.filter((p) => !p.folded && (active.length === 1 || p.evaluated?.score === bestScore));
  const winCount = Math.max(1, winners.length);
  const share = Math.floor(state.pot / winCount);
  const remainder = state.pot - share * winCount;
  winners.forEach((w, idx) => {
    const target = players.find((p) => p.id === w.id);
    if (target) target.chips += share + (idx === 0 ? remainder : 0);
  });

  const winnerNames = winners.map((w) => `${w.name}(${w.evaluated?.name})`).join(' & ');
  const isFinalRound = state.rules.rounds > 0 && state.round >= state.rules.rounds;

  return {
    ...state,
    players,
    subPhase: 'showdown',
    handWinners: winners.map((w) => w.id),
    phase: isFinalRound ? 'finished' : 'playing',
    lastLog:
      active.length === 1
        ? `${winners[0].name} が総取り (+${state.pot})`
        : `ショーダウン: ${winnerNames} がポット ${state.pot} を獲得！`,
  };
}

function advanceBetOrPhase(state: PokerInternalState): PokerInternalState {
  const active = state.players.filter((p) => !p.folded);
  if (active.length <= 1) {
    return resolveShowdown(state);
  }

  const activeWithChips = active.filter((p) => p.chips > 0);
  const everyoneSettled =
    activeWithChips.length === 0 ||
    activeWithChips.every((p) => p.actedThisRound && p.currentBet === state.highestBet);

  if (everyoneSettled) {
    if (state.subPhase === 'bet1') {
      const players = state.players.map((p) => ({ ...p, currentBet: 0, actedThisRound: false }));
      return {
        ...state,
        players,
        highestBet: 0,
        subPhase: 'draw',
        turnIndex: nextActiveIndex(players, state.dealerIndex, false),
        lastLog: 'カード交換フェーズ：不要なカードを選んで交換してください',
      };
    }
    return resolveShowdown(state);
  }

  return {
    ...state,
    turnIndex: nextActiveIndex(state.players, state.turnIndex, true),
  };
}

export function applyPokerAction(
  state: PokerInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: PokerInternalState; error?: string } {
  if (state.phase === 'finished') return { state, error: 'ゲームは終了しています' };

  if (state.subPhase === 'showdown') {
    if (action.type === 'nextHand') {
      const nextDealer = (state.dealerIndex + 1) % state.players.length;
      return { state: startNewHand(state.players, state.rules, state.round + 1, nextDealer) };
    }
    return { state, error: '次のハンドへ進んでください' };
  }
  if (action.type === 'nextHand') {
    return { state };
  }

  const current = state.players[state.turnIndex];
  if (current.id !== playerId) return { state, error: 'あなたのターンではありません' };

  if (state.subPhase === 'draw') {
    if (action.type !== 'draw') return { state, error: '交換するカードを選んでください' };
    const discardIds = (action.payload as { discardIds?: string[] })?.discardIds ?? [];
    const kept = current.hand.filter((c) => !discardIds.includes(c.id));
    const drawCount = current.hand.length - kept.length;

    let poolDeck = [...state.deck];
    if (poolDeck.length < drawCount) {
      const inUseIds = new Set<string>();
      state.players.forEach((p, idx) => {
        const cards = idx === state.turnIndex ? kept : p.hand;
        cards.forEach((c) => inUseIds.add(c.id));
      });
      poolDeck.forEach((c) => inUseIds.add(c.id));
      const recycled = shuffle(
        createDeck(state.rules.jokerEnabled ? 1 : 0).filter((c) => !inUseIds.has(c.id))
      );
      poolDeck = [...poolDeck, ...recycled];
    }

    const drawn = poolDeck.slice(0, drawCount);
    const nextDeck = poolDeck.slice(drawCount);

    const players = state.players.map((p, idx) =>
      idx === state.turnIndex
        ? {
            ...p,
            hand: sortCardsByRank([...kept, ...drawn]),
            actedThisRound: true,
            lastDrawCount: drawCount,
          }
        : p
    );

    const active = players.filter((p) => !p.folded);
    if (active.every((p) => p.actedThisRound)) {
      const resetPlayers = players.map((p) => ({ ...p, currentBet: 0, actedThisRound: false }));
      const canBetCount = resetPlayers.filter((p) => !p.folded && p.chips > 0).length;
      if (canBetCount <= 1) {
        return {
          state: resolveShowdown({
            ...state,
            players: resetPlayers,
            deck: nextDeck,
            highestBet: 0,
          }),
        };
      }
      return {
        state: {
          ...state,
          players: resetPlayers,
          deck: nextDeck,
          highestBet: 0,
          subPhase: 'bet2',
          turnIndex: nextActiveIndex(resetPlayers, state.dealerIndex, true),
          lastLog: `${current.name} が${drawCount}枚交換 → 最終ベット開始`,
        },
      };
    }

    return {
      state: {
        ...state,
        players,
        deck: nextDeck,
        turnIndex: nextActiveIndex(players, state.turnIndex, false),
        lastLog: `${current.name} が ${drawCount}枚 交換しました`,
      },
    };
  }

  // bet1 or bet2
  const players = state.players.map((p) => ({ ...p }));
  const me = players[state.turnIndex];
  const toCall = Math.max(0, state.highestBet - me.currentBet);
  let pot = state.pot;
  let highestBet = state.highestBet;
  let log = '';

  if (action.type === 'fold') {
    me.folded = true;
    me.actedThisRound = true;
    log = `${me.name} がフォールドしました`;
  } else if (action.type === 'call') {
    const paid = Math.min(me.chips, toCall);
    me.chips -= paid;
    me.currentBet += paid;
    me.actedThisRound = true;
    pot += paid;
    log = toCall === 0 ? `${me.name} がチェックしました` : `${me.name} がコール (${paid})`;
  } else if (action.type === 'raise') {
    const rawAdd = (action.payload as { amount?: number })?.amount ?? state.rules.ante * 2;
    const add = Math.max(1, Math.floor(rawAdd));
    const totalPay = Math.min(me.chips, toCall + add);
    const actualAdd = Math.max(0, totalPay - toCall);
    me.chips -= totalPay;
    me.currentBet += totalPay;
    me.actedThisRound = true;
    pot += totalPay;
    if (me.currentBet > highestBet) {
      highestBet = me.currentBet;
      players.forEach((p, idx) => {
        if (idx !== state.turnIndex && !p.folded && p.chips > 0) {
          p.actedThisRound = false;
        }
      });
    }
    log =
      me.chips === 0
        ? `${me.name} がオールイン (${totalPay})`
        : toCall === 0
        ? `${me.name} がベット (${actualAdd})`
        : `${me.name} がレイズ (+${actualAdd})`;
  } else {
    return { state, error: '不明なアクションです' };
  }

  return {
    state: advanceBetOrPhase({
      ...state,
      players,
      pot,
      highestBet,
      lastLog: log,
    }),
  };
}

interface PokerStraightDrawInfo {
  discardId: string;
  type: 'open' | 'gutshot';
  highRank: number;
  isSuited: boolean;
}

function detectPokerStraightDraw(normals: Card[]): PokerStraightDrawInfo | null {
  if (normals.length !== 5) return null;

  let best: PokerStraightDrawInfo | null = null;

  const consider = (cand: PokerStraightDrawInfo) => {
    if (!best) {
      best = cand;
      return;
    }
    const scoreOf = (d: PokerStraightDrawInfo) =>
      (d.isSuited ? 1000 : 0) + (d.type === 'open' ? 100 : 0) + d.highRank;
    if (scoreOf(cand) > scoreOf(best)) {
      best = cand;
    }
  };

  for (let skip = 0; skip < 5; skip++) {
    const subset = normals.filter((_, idx) => idx !== skip);
    const discardId = normals[skip].id;
    const isSuited = subset.every((c) => c.suit === subset[0].suit);

    // Ace-high check (2..14)
    const highVals = subset.map((c) => rankVal(c.rank)).sort((a, b) => a - b);
    const highUnique = new Set(highVals);
    if (highUnique.size === 4) {
      const span = highVals[3] - highVals[0];
      if (span === 3) {
        // J-Q-K-A is only 1-sided (needs 10), while 2-3-4-5..T-J-Q-K are open-ended (8 outs)
        const type: 'open' | 'gutshot' = highVals[3] === 14 ? 'gutshot' : 'open';
        consider({ discardId, type, highRank: highVals[3], isSuited });
      } else if (span === 4) {
        consider({ discardId, type: 'gutshot', highRank: highVals[3], isSuited });
      }
    }

    // Ace-low wheel check (A-2-3-4-5, Ace = 1)
    if (subset.some((c) => c.rank === 1)) {
      const lowVals = subset.map((c) => c.rank).sort((a, b) => a - b);
      const lowUnique = new Set(lowVals);
      if (lowUnique.size === 4 && lowVals[3] <= 5) {
        // Any 4 of {A,2,3,4,5} with Ace is a 4-out wheel draw (gutshot/one-ended)
        consider({ discardId, type: 'gutshot', highRank: 5, isSuited });
      }
    }
  }

  return best;
}

function findFourCardFlushOutlier(normals: Card[]): Card | null {
  const suitCounts = new Map<Card['suit'], Card[]>();
  for (const c of normals) {
    const list = suitCounts.get(c.suit) ?? [];
    list.push(c);
    suitCounts.set(c.suit, list);
  }
  for (const [suit, list] of suitCounts.entries()) {
    if (list.length === 4) {
      return normals.find((c) => c.suit !== suit) ?? null;
    }
  }
  return null;
}

function choosePokerDrawDiscards(
  hand: Card[],
  difficulty: CpuDifficulty = 'normal',
  activeOpponents = 1,
  pot = 0,
  ante = 10
): string[] {
  const ev = evaluatePokerHand(hand);
  // ストレート以上が完成していれば交換なし（スタンドパット）
  if (ev.category >= 5) return [];

  const normals = hand.filter((c) => c.suit !== 'joker');
  const counts = new Map<number, number>();
  for (const c of normals) {
    counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
  }
  const hasNaturalMeld = Array.from(counts.values()).some((cnt) => cnt >= 2);
  const hasJoker = hand.some((c) => c.suit === 'joker');

  // === NORMAL: 簡易交換（ペア/トリプスは残すが4枚ドローを見落とし、弱いキッカーを残しがち） ===
  if (difficulty === 'normal') {
    if (hasNaturalMeld) {
      const singletons = normals
        .filter((c) => (counts.get(c.rank) ?? 0) === 1)
        .sort((a, b) => rankVal(a.rank) - rankVal(b.rank));
      // ワンペア時に10以上の弱いキッカーでも残してしまいがち
      if (ev.category === 2 && singletons.length === 3 && rankVal(singletons[2].rank) >= 10) {
        return [singletons[0].id, singletons[1].id];
      }
      return singletons.map((c) => c.id);
    }
    if (hasJoker) {
      const sorted = [...normals].sort((a, b) => rankVal(b.rank) - rankVal(a.rank));
      return sorted.slice(1).map((c) => c.id);
    }
    // 4枚フラッシュ・4枚ストレートドローを見落とし、単純に高いカード1〜2枚だけ残す
    const desc = [...normals].sort((a, b) => rankVal(b.rank) - rankVal(a.rank));
    if (rankVal(desc[0].rank) >= 11 && rankVal(desc[1].rank) >= 10) {
      return desc.slice(2).map((c) => c.id);
    }
    return desc.slice(1).map((c) => c.id);
  }

  // === STRONGEST: EV最適化交換（4枚SF/フラッシュ vs ローペア判断・Aキッカー切り・稀にスノウブラフ） ===
  if (difficulty === 'strongest') {
    if (hasJoker) {
      // ジョーカー＋同スート3枚（4枚フラッシュドロー）
      const suitCounts = new Map<Card['suit'], Card[]>();
      for (const c of normals) {
        const list = suitCounts.get(c.suit) ?? [];
        list.push(c);
        suitCounts.set(c.suit, list);
      }
      for (const [suit, list] of suitCounts.entries()) {
        if (list.length >= 3) {
          return normals.filter((c) => c.suit !== suit).map((c) => c.id);
        }
      }
      if (hasNaturalMeld) {
        return normals.filter((c) => (counts.get(c.rank) ?? 0) === 1).map((c) => c.id);
      }
      // ジョーカー＋3枚ストレートドロー確認
      for (let skip = 0; skip < normals.length; skip++) {
        const sub = normals.filter((_, idx) => idx !== skip);
        const vals = sub.map((c) => rankVal(c.rank)).sort((a, b) => a - b);
        if (new Set(vals).size === 3 && vals[2] - vals[0] <= 4) {
          return [normals[skip].id];
        }
      }
      const sorted = [...normals].sort((a, b) => rankVal(b.rank) - rankVal(a.rank));
      return sorted.slice(1).map((c) => c.id);
    }

    const sfOrStraight = detectPokerStraightDraw(normals);
    const flushOutlier = findFourCardFlushOutlier(normals);

    // 4枚ストレートフラッシュドロー（15アウツ）はワンペアを崩してでも追うのがEV最大
    if (sfOrStraight?.isSuited && ev.category <= 2) {
      return [sfOrStraight.discardId];
    }

    // 4枚フラッシュドロー vs ローペア（22〜66）：ハイカード付きやマルチウェイではフラッシュ優先
    if (flushOutlier && ev.category === 2) {
      const pairRank = ev.tiebreakers[0] ?? 2;
      const suitedHigh = Math.max(
        ...normals.filter((c) => c.id !== flushOutlier.id).map((c) => rankVal(c.rank))
      );
      if (pairRank <= 6 && (suitedHigh >= 12 || activeOpponents >= 2 || pot >= ante * 6)) {
        return [flushOutlier.id];
      }
    }

    if (hasNaturalMeld) {
      // 最強ではワンペア時のAキッカー残しをせず3枚交換（トリプス・ツーペア・フルハウスEVが明確に高い）
      return normals.filter((c) => (counts.get(c.rank) ?? 0) === 1).map((c) => c.id);
    }

    // ハイカード時：4枚フラッシュ > 両面ストレート > 強いガットショット > A/K単騎残し
    if (flushOutlier) return [flushOutlier.id];
    if (sfOrStraight) {
      if (sfOrStraight.type === 'open') {
        return [sfOrStraight.discardId];
      }
      // ガットショット（4アウツ）：ハイカードが高い、またはポットが大きい場合のみ追う
      if (sfOrStraight.highRank >= 12 || pot >= ante * 5) {
        return [sfOrStraight.discardId];
      }
    }

    // 稀にスノウブラフ（0枚交換でパットハンドを装う）: 少人数・ほどよいポットで ~6%
    if (activeOpponents <= 2 && pot >= ante * 3 && Math.random() < 0.06) {
      return [];
    }

    // ドロー目がなければ最強A（またはK）1枚のみ残して4枚交換、なければ全交換
    const desc = [...normals].sort((a, b) => rankVal(b.rank) - rankVal(a.rank));
    if (rankVal(desc[0].rank) >= 13) {
      return desc.slice(1).map((c) => c.id);
    }
    return desc.map((c) => c.id);
  }

  // === STRONG: 現行ロジック＋A-2-3-4ホイールと両面/ガットショット判定の正確な識別 ===
  if (hasNaturalMeld) {
    const singletons = normals
      .filter((c) => (counts.get(c.rank) ?? 0) === 1)
      .sort((a, b) => rankVal(a.rank) - rankVal(b.rank));
    if (ev.category === 2 && singletons.length === 3 && rankVal(singletons[2].rank) === 14) {
      return [singletons[0].id, singletons[1].id];
    }
    return singletons.map((c) => c.id);
  }

  if (hasJoker) {
    const suitCounts = new Map<Card['suit'], Card[]>();
    for (const c of normals) {
      const list = suitCounts.get(c.suit) ?? [];
      list.push(c);
      suitCounts.set(c.suit, list);
    }
    for (const [suit, list] of suitCounts.entries()) {
      if (list.length >= 3) {
        return normals.filter((c) => c.suit !== suit).map((c) => c.id);
      }
    }
    const sorted = [...normals].sort((a, b) => rankVal(b.rank) - rankVal(a.rank));
    return sorted.slice(1).map((c) => c.id);
  }

  const flushOutlier = findFourCardFlushOutlier(normals);
  if (flushOutlier) return [flushOutlier.id];

  const straightDraw = detectPokerStraightDraw(normals);
  if (straightDraw) {
    return [straightDraw.discardId];
  }

  const desc = [...normals].sort((a, b) => rankVal(b.rank) - rankVal(a.rank));
  if (rankVal(desc[0].rank) >= 13 && rankVal(desc[1].rank) >= 12) {
    return desc.slice(2).map((c) => c.id);
  }
  return desc.slice(1).map((c) => c.id);
}

function evaluatePokerHandStrength(
  hand: Card[],
  subPhase: PokerSubPhase,
  difficulty: CpuDifficulty = 'normal'
): number {
  const ev = evaluatePokerHand(hand);
  const topRank = ev.tiebreakers[0] ?? 2;

  if (ev.category >= 7) return 0.99; // フルハウス以上
  if (ev.category === 6) return 0.95; // フラッシュ
  if (ev.category === 5) return 0.90; // ストレート
  if (ev.category === 4) return 0.83 + (topRank / 14) * 0.05; // スリーカード
  if (ev.category === 3) return 0.68 + (topRank / 14) * 0.10; // ツーペア
  if (ev.category === 2) {
    // ワンペア：J〜Aのハイペアとローペアを明確に区別
    if (topRank >= 11) {
      return 0.48 + ((topRank - 10) / 4) * 0.16; // 0.52 .. 0.64
    }
    return 0.28 + (topRank / 10) * 0.16; // 0.31 .. 0.44
  }

  // ハイカード：ドロー前の4枚フラッシュ/両面ストレート/ガットショットを区別して期待値を加算
  if (subPhase === 'bet1' && difficulty !== 'normal') {
    const normals = hand.filter((c) => c.suit !== 'joker');
    const straightDraw = detectPokerStraightDraw(normals);
    const flushOutlier = findFourCardFlushOutlier(normals);
    if (straightDraw?.isSuited) return 0.56; // 4枚ストレートフラッシュ
    if (flushOutlier) return 0.45; // 4枚フラッシュ (9 outs)
    if (straightDraw?.type === 'open') return 0.42; // 両面ストレート (8 outs)
    if (straightDraw?.type === 'gutshot') return 0.33; // ガットショット / ホイール (4 outs)
  }
  return 0.12 + (topRank / 14) * 0.12;
}

function estimateOpponentRangeStrength(opponents: PokerPlayerState[]): {
  maxThreat: number;
  hasPatOpponent: boolean;
  avgDrawCount: number;
} {
  let maxThreat = 0.46;
  let hasPatOpponent = false;
  let drawSum = 0;
  let drawSamples = 0;

  for (const opp of opponents) {
    const dc = opp.lastDrawCount;
    if (typeof dc !== 'number') continue;
    drawSum += dc;
    drawSamples += 1;
    let threat = 0.48;
    if (dc === 0) {
      threat = 0.80; // スタンドパット（ストレート以上濃厚）
      hasPatOpponent = true;
    } else if (dc === 1) {
      threat = 0.63; // ツーペアまたは4枚ドロー
    } else if (dc === 2) {
      threat = 0.70; // スリーカード（またはペア+キッカー）
    } else if (dc === 3) {
      threat = 0.47; // ワンペア
    } else {
      threat = 0.34; // ハイカードからの大交換
    }
    if (opp.currentBet > 0) {
      threat = Math.min(0.92, threat + 0.06);
    }
    if (threat > maxThreat) maxThreat = threat;
  }

  return {
    maxThreat,
    hasPatOpponent,
    avgDrawCount: drawSamples > 0 ? drawSum / drawSamples : 2.5,
  };
}

export function computePokerBotAction(
  state: PokerInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.subPhase === 'showdown') return null;
  const bot = state.players[state.turnIndex];

  const ante = Math.max(5, state.rules.ante);
  const activeOpponentsList = state.players.filter(
    (p, idx) => idx !== state.turnIndex && !p.folded
  );
  const activeOpponents = activeOpponentsList.length;

  if (state.subPhase === 'draw') {
    const discardIds = choosePokerDrawDiscards(
      bot.hand,
      difficulty,
      activeOpponents,
      state.pot,
      ante
    );
    return { type: 'draw', payload: { discardIds } };
  }

  const toCall = Math.max(0, state.highestBet - bot.currentBet);
  if (activeOpponents === 0 || bot.chips === 0) {
    return { type: 'call' };
  }

  const strength = evaluatePokerHandStrength(bot.hand, state.subPhase, difficulty);
  const potOdds = toCall > 0 ? toCall / (state.pot + toCall) : 0;

  const snapBet = (raw: number) => {
    const step = Math.max(5, Math.floor(ante / 2));
    const snapped = Math.round(raw / step) * step;
    return Math.max(ante, Math.min(bot.chips - toCall, snapped));
  };

  // === NORMAL: ルーズコール・固定ベットサイズ・ほぼブラフなし ===
  if (difficulty === 'normal') {
    if (toCall === 0) {
      if (bot.chips < ante) return { type: 'call' };
      if (strength >= 0.72) {
        return { type: 'raise', payload: { amount: snapBet(ante * 2) } };
      }
      if (strength >= 0.56 && Math.random() < 0.55) {
        return { type: 'raise', payload: { amount: snapBet(ante) } };
      }
      if (state.subPhase === 'bet2' && strength < 0.25 && Math.random() < 0.03) {
        return { type: 'raise', payload: { amount: snapBet(ante) } };
      }
      return { type: 'call' };
    }

    // レイズに直面：強役のみ固定サイズでリレイズ、弱めでもルーズにコール
    if (
      strength >= 0.84 &&
      bot.chips > toCall + ante &&
      state.highestBet < state.rules.startChips * 0.45
    ) {
      return { type: 'raise', payload: { amount: snapBet(ante * 2) } };
    }

    if (toCall <= ante * 2 && strength >= 0.22) {
      return { type: 'call' };
    }
    if (strength >= potOdds - 0.06 && strength >= 0.26) {
      return { type: 'call' };
    }
    return { type: 'fold' };
  }

  // === STRONGEST: 交換枚数からの相手レンジ推定・スノウブラフ・マルチウェイ/オッズ最適化 ===
  if (difficulty === 'strongest') {
    const ev = evaluatePokerHand(bot.hand);
    const multiwayPenalty = Math.max(0, activeOpponents - 1) * 0.055;
    const isSnowBluff =
      state.subPhase === 'bet2' && bot.lastDrawCount === 0 && ev.category === 1;
    const oppRange =
      state.subPhase === 'bet2'
        ? estimateOpponentRangeStrength(activeOpponentsList)
        : { maxThreat: 0.45, hasPatOpponent: false, avgDrawCount: 2.5 };

    // 相手の交換枚数レンジに応じた相対的なハンド強度
    const rangeAdjustedStrength =
      state.subPhase === 'bet2'
        ? strength - (oppRange.maxThreat - 0.48) * 0.35 - multiwayPenalty
        : strength - multiwayPenalty * 0.7;

    if (toCall === 0) {
      if (bot.chips < ante) return { type: 'call' };

      // スノウブラフ（0枚交換でパットを主張してベット）
      if (isSnowBluff && !oppRange.hasPatOpponent && activeOpponents <= 2) {
        return { type: 'raise', payload: { amount: snapBet(state.pot * 0.65) } };
      }

      // モンスター：ポット70〜90%のバリューベット（パット相手がいる時はさらに厚く）
      if (strength >= 0.80) {
        const mult = state.subPhase === 'bet2' ? (oppRange.hasPatOpponent ? 0.88 : 0.78) : 0.60;
        return { type: 'raise', payload: { amount: snapBet(state.pot * mult) } };
      }

      // 強いバリュー（ツーペア〜ハイペア）：相手が3枚以上交換していれば薄いバリューも打つ
      const valueThreshold =
        state.subPhase === 'bet2' && oppRange.avgDrawCount >= 2.8 && !oppRange.hasPatOpponent
          ? 0.50
          : 0.62;
      if (rangeAdjustedStrength >= valueThreshold) {
        const mult = state.subPhase === 'bet2' ? 0.58 : 0.50;
        return { type: 'raise', payload: { amount: snapBet(state.pot * mult) } };
      }

      // ドロー前の強いドロー（フラッシュ/両面ストレート）によるセミブラフ
      if (state.subPhase === 'bet1' && strength >= 0.42 && activeOpponents <= 2 && Math.random() < 0.42) {
        return { type: 'raise', payload: { amount: snapBet(state.pot * 0.48) } };
      }

      // ドロー後の相手弱レンジ（平均3枚以上交換・パット不在）に対する計算ブラフ
      if (
        state.subPhase === 'bet2' &&
        !oppRange.hasPatOpponent &&
        oppRange.avgDrawCount >= 2.5 &&
        activeOpponents <= 2 &&
        strength < 0.30 &&
        Math.random() < 0.22
      ) {
        return { type: 'raise', payload: { amount: snapBet(state.pot * 0.55) } };
      }

      return { type: 'call' };
    }

    // ベット・レイズに直面 (toCall > 0)
    // パット相手へのリレイズはフラッシュ/フルハウス級以上に厳選、3枚交換相手にはトリプス+で積極的にリレイズ
    const reraiseThreshold =
      state.subPhase === 'bet2' && oppRange.hasPatOpponent ? 0.88 : 0.76;
    if (
      strength >= reraiseThreshold &&
      rangeAdjustedStrength >= 0.68 &&
      bot.chips > toCall + ante &&
      state.highestBet < state.rules.startChips * 0.65
    ) {
      const raiseAmt = snapBet(Math.max(ante * 2, (state.pot + toCall) * 0.65));
      return { type: 'raise', payload: { amount: raiseAmt } };
    }

    // パット相手に大きく打たれた時はローペア・ミドルペアを規律正しくフォールド
    if (
      state.subPhase === 'bet2' &&
      oppRange.hasPatOpponent &&
      toCall >= state.pot * 0.35 &&
      strength < 0.66
    ) {
      return { type: 'fold' };
    }

    const drawBonus = state.subPhase === 'bet1' ? (strength >= 0.42 ? 0.14 : 0.08) : 0;
    const heavyBet = toCall >= ante * 3 || toCall > bot.chips * 0.38;
    const minRequired =
      state.subPhase === 'bet2'
        ? heavyBet
          ? 0.46 + (oppRange.hasPatOpponent ? 0.14 : 0)
          : 0.32 + (oppRange.hasPatOpponent ? 0.10 : 0)
        : 0.26;

    if (rangeAdjustedStrength + drawBonus >= potOdds + 0.05 && strength >= minRequired) {
      return { type: 'call' };
    }

    // 小額ベットに対するディフェンス（パット相手を除く）
    if (toCall <= ante && !oppRange.hasPatOpponent && strength >= 0.34) {
      return { type: 'call' };
    }

    return { type: 'fold' };
  }

  // === STRONG: 堅実な戦術判断 ===
  if (toCall === 0) {
    if (bot.chips < ante) return { type: 'call' };

    if (strength >= 0.68) {
      const mult = state.subPhase === 'bet2' ? 0.75 : 0.55;
      return { type: 'raise', payload: { amount: snapBet(state.pot * mult) } };
    }
    if (strength >= 0.50 && Math.random() < 0.75) {
      return { type: 'raise', payload: { amount: snapBet(state.pot * 0.45) } };
    }
    if (state.subPhase === 'bet2' && strength < 0.30 && Math.random() < 0.16) {
      return { type: 'raise', payload: { amount: snapBet(state.pot * 0.4) } };
    }
    return { type: 'call' };
  }

  if (
    strength >= 0.78 &&
    bot.chips > toCall + ante &&
    state.highestBet < state.rules.startChips * 0.55
  ) {
    const raiseAmt = snapBet(Math.max(ante * 2, (state.pot + toCall) * 0.55));
    return { type: 'raise', payload: { amount: raiseAmt } };
  }

  const drawBonus = state.subPhase === 'bet1' ? 0.10 : 0;
  const heavyBet = toCall >= ante * 3 || toCall > bot.chips * 0.4;
  const minRequired = state.subPhase === 'bet2' && heavyBet ? 0.44 : 0.28;

  if (strength + drawBonus >= potOdds + 0.08 && strength >= minRequired) {
    return { type: 'call' };
  }

  if (toCall <= ante && strength >= 0.32) {
    return { type: 'call' };
  }

  return { type: 'fold' };
}

export function sanitizePokerState(state: PokerInternalState, playerId: string): PokerClientState {
  const me = state.players.find((p) => p.id === playerId);
  const showAll = state.subPhase === 'showdown' || state.phase === 'finished';
  return {
    rules: state.rules,
    myId: playerId,
    myHand: me ? me.hand : [],
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      chips: p.chips,
      handCount: p.hand.length,
      currentBet: p.currentBet,
      folded: p.folded,
      revealedHand: showAll && !p.folded ? p.hand : p.id === playerId ? p.hand : null,
      evaluated: showAll ? p.evaluated : p.id === playerId ? evaluatePokerHand(p.hand) : null,
    })),
    pot: state.pot,
    highestBet: state.highestBet,
    round: state.round,
    dealerIndex: state.dealerIndex,
    turnPlayerId: state.players[state.turnIndex]?.id ?? '',
    subPhase: state.subPhase,
    handWinners: state.handWinners,
    phase: state.phase,
    lastLog: state.lastLog,
  };
}
