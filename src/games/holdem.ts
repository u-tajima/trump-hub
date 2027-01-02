import type { Card } from '../types/card';
import type { CpuDifficulty, HoldemRules, PlayerInfo } from '../types/game';
import { createDeck, shuffle } from '../utils/deck';
import { type EvaluatedPokerHand, evaluatePokerHand } from './poker';

export type HoldemSubPhase = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';

export interface HoldemPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  chips: number;
  holeCards: Card[];
  currentBet: number;
  folded: boolean;
  actedThisRound: boolean;
  evaluated: EvaluatedPokerHand | null;
}

export interface HoldemInternalState {
  rules: HoldemRules;
  players: HoldemPlayerState[];
  deck: Card[];
  communityCards: Card[];
  pot: number;
  highestBet: number;
  round: number;
  dealerIndex: number;
  turnIndex: number;
  subPhase: HoldemSubPhase;
  handWinners: string[];
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface HoldemClientState {
  rules: HoldemRules;
  myId: string;
  myHoleCards: Card[];
  communityCards: Card[];
  players: {
    id: string;
    name: string;
    isBot: boolean;
    chips: number;
    currentBet: number;
    folded: boolean;
    revealedHole: Card[] | null;
    evaluated: EvaluatedPokerHand | null;
  }[];
  pot: number;
  highestBet: number;
  round: number;
  dealerIndex: number;
  turnPlayerId: string;
  subPhase: HoldemSubPhase;
  handWinners: string[];
  phase: 'playing' | 'finished';
  lastLog: string;
}

export function evaluateBestSeven(cards: Card[]): EvaluatedPokerHand | null {
  if (cards.length < 5) return null;
  if (cards.length === 5) return evaluatePokerHand(cards);

  let best: EvaluatedPokerHand | null = null;
  const n = cards.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        for (let l = k + 1; l < n; l++) {
          for (let m = l + 1; m < n; m++) {
            const ev = evaluatePokerHand([cards[i], cards[j], cards[k], cards[l], cards[m]]);
            if (!best || ev.score > best.score) best = ev;
          }
        }
      }
    }
  }
  return best;
}

function nextActiveIndex(players: HoldemPlayerState[], fromIdx: number, requireChips = false): number {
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

function startNewHoldemHand(
  playersIn: HoldemPlayerState[],
  rules: HoldemRules,
  round: number,
  dealerIndex: number
): HoldemInternalState {
  const deck = shuffle(createDeck(0));
  let cursor = 0;

  const players: HoldemPlayerState[] = playersIn.map((p) => {
    const holeCards = deck.slice(cursor, cursor + 2);
    cursor += 2;
    return {
      ...p,
      // チップ0で破産したプレイヤーは救済ブラインド（bigBlind * 2）を付与して全ハンド参加可能にする
      chips: p.chips <= 0 ? rules.bigBlind * 2 : p.chips,
      holeCards,
      currentBet: 0,
      folded: false,
      actedThisRound: false,
      evaluated: null,
    };
  });

  const n = players.length;
  const sbIdx = n === 2 ? dealerIndex : (dealerIndex + 1) % n;
  const bbIdx = (sbIdx + 1) % n;
  const sbAmt = Math.min(players[sbIdx].chips, Math.floor(rules.bigBlind / 2));
  const bbAmt = Math.min(players[bbIdx].chips, rules.bigBlind);

  players[sbIdx].chips -= sbAmt;
  players[sbIdx].currentBet = sbAmt;
  players[bbIdx].chips -= bbAmt;
  players[bbIdx].currentBet = bbAmt;

  const pot = sbAmt + bbAmt;
  const highestBet = Math.max(sbAmt, bbAmt);
  const turnIndex = nextActiveIndex(players, bbIdx, true);
  const roundLabel = rules.rounds > 0 ? `${round}/${rules.rounds}` : `${round}`;

  return {
    rules,
    players,
    deck: deck.slice(cursor),
    communityCards: [],
    pot,
    highestBet,
    round,
    dealerIndex,
    turnIndex,
    subPhase: 'preflop',
    handWinners: [],
    phase: 'playing',
    lastLog: `ハンド ${roundLabel} プリフロップ開始（BB ${rules.bigBlind}）`,
  };
}

export function initHoldem(playersInfo: PlayerInfo[], rules: HoldemRules): HoldemInternalState {
  const players: HoldemPlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    chips: rules.startChips,
    holeCards: [],
    currentBet: 0,
    folded: false,
    actedThisRound: false,
    evaluated: null,
  }));
  return startNewHoldemHand(players, rules, 1, 0);
}

function resolveHoldemShowdown(state: HoldemInternalState): HoldemInternalState {
  const active = state.players.filter((p) => !p.folded);
  let communityCards = [...state.communityCards];
  let deck = [...state.deck];
  if (active.length > 1 && communityCards.length < 5) {
    const need = 5 - communityCards.length;
    communityCards = [...communityCards, ...deck.slice(0, need)];
    deck = deck.slice(need);
  }

  const players = state.players.map((p) => ({
    ...p,
    evaluated: p.folded ? null : evaluateBestSeven([...p.holeCards, ...communityCards]),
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

  const isFinal = state.rules.rounds > 0 && state.round >= state.rules.rounds;
  const winnerNames = winners.map((w) => (w.evaluated ? `${w.name}(${w.evaluated.name})` : w.name)).join(' & ');

  return {
    ...state,
    players,
    deck,
    communityCards,
    subPhase: 'showdown',
    handWinners: winners.map((w) => w.id),
    phase: isFinal ? 'finished' : 'playing',
    lastLog:
      active.length === 1
        ? `${winners[0].name} がポット ${state.pot} を獲得`
        : `ショーダウン: ${winnerNames} がポット ${state.pot} を獲得`,
  };
}

function advanceHoldemPhase(state: HoldemInternalState): HoldemInternalState {
  const active = state.players.filter((p) => !p.folded);
  if (active.length <= 1) {
    return resolveHoldemShowdown(state);
  }

  const activeWithChips = active.filter((p) => p.chips > 0);
  const settled =
    activeWithChips.length === 0 ||
    activeWithChips.every((p) => p.actedThisRound && p.currentBet === state.highestBet);
  if (!settled) {
    return { ...state, turnIndex: nextActiveIndex(state.players, state.turnIndex, true) };
  }

  const resetPlayers = state.players.map((p) => ({ ...p, currentBet: 0, actedThisRound: false }));
  if (activeWithChips.length <= 1) {
    return resolveHoldemShowdown({ ...state, players: resetPlayers, highestBet: 0 });
  }
  const nextTurn = nextActiveIndex(resetPlayers, state.dealerIndex, true);

  if (state.subPhase === 'preflop') {
    const flop = state.deck.slice(0, 3);
    return {
      ...state,
      players: resetPlayers,
      deck: state.deck.slice(3),
      communityCards: flop,
      highestBet: 0,
      subPhase: 'flop',
      turnIndex: nextTurn,
      lastLog: 'フロップ（3枚オープン）',
    };
  }
  if (state.subPhase === 'flop') {
    const turnCard = state.deck[0];
    return {
      ...state,
      players: resetPlayers,
      deck: state.deck.slice(1),
      communityCards: [...state.communityCards, turnCard],
      highestBet: 0,
      subPhase: 'turn',
      turnIndex: nextTurn,
      lastLog: 'ターン（4枚目オープン）',
    };
  }
  if (state.subPhase === 'turn') {
    const riverCard = state.deck[0];
    return {
      ...state,
      players: resetPlayers,
      deck: state.deck.slice(1),
      communityCards: [...state.communityCards, riverCard],
      highestBet: 0,
      subPhase: 'river',
      turnIndex: nextTurn,
      lastLog: 'リバー（5枚目オープン）',
    };
  }

  return resolveHoldemShowdown({ ...state, players: resetPlayers });
}

export function applyHoldemAction(
  state: HoldemInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: HoldemInternalState; error?: string } {
  if (state.phase === 'finished') return { state, error: 'ゲームは終了しています' };

  if (state.subPhase === 'showdown') {
    if (action.type === 'nextHand') {
      const nextDealer = (state.dealerIndex + 1) % state.players.length;
      return { state: startNewHoldemHand(state.players, state.rules, state.round + 1, nextDealer) };
    }
    return { state, error: '次のハンドへ進んでください' };
  }
  if (action.type === 'nextHand') {
    return { state };
  }

  const current = state.players[state.turnIndex];
  if (current.id !== playerId) return { state, error: 'あなたのターンではありません' };

  const players = state.players.map((p) => ({ ...p }));
  const me = players[state.turnIndex];
  const toCall = Math.max(0, state.highestBet - me.currentBet);
  let pot = state.pot;
  let highestBet = state.highestBet;
  let log = '';

  if (action.type === 'fold') {
    me.folded = true;
    me.actedThisRound = true;
    log = `${me.name} がフォールド`;
  } else if (action.type === 'call') {
    const paid = Math.min(me.chips, toCall);
    me.chips -= paid;
    me.currentBet += paid;
    me.actedThisRound = true;
    pot += paid;
    log = toCall === 0 ? `${me.name} がチェック` : `${me.name} がコール (${paid})`;
  } else if (action.type === 'raise') {
    const rawAdd = (action.payload as { amount?: number })?.amount ?? state.rules.bigBlind;
    const add = Math.max(1, Math.floor(rawAdd));
    const paid = Math.min(me.chips, toCall + add);
    const actualAdd = Math.max(0, paid - toCall);
    me.chips -= paid;
    me.currentBet += paid;
    me.actedThisRound = true;
    pot += paid;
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
        ? `${me.name} がオールイン (${paid})`
        : toCall === 0
        ? `${me.name} がベット (${actualAdd})`
        : `${me.name} がレイズ (+${actualAdd})`;
  } else {
    return { state, error: '不明なアクションです' };
  }

  return {
    state: advanceHoldemPhase({
      ...state,
      players,
      pot,
      highestBet,
      lastLog: log,
    }),
  };
}

function holdemRankVal(r: number): number {
  return r === 1 ? 14 : r;
}

/**
 * 2枚ハンドのプリフロップ強度スコア (0..1)
 * レイズ・大ベットに直面した際の相手レンジ重み付けサンプリングに使用
 */
function preflopHandStrength(c1: Card, c2: Card): number {
  const r1 = holdemRankVal(c1.rank);
  const r2 = holdemRankVal(c2.rank);
  const hi = Math.max(r1, r2);
  const lo = Math.min(r1, r2);
  const suited = c1.suit === c2.suit;

  if (hi === lo) {
    // Pocket pairs: 22 (~0.52) .. AA (1.0)
    return Math.min(1, 0.48 + ((hi - 2) / 12) * 0.52);
  }
  const gap = hi - lo;
  let score = (hi * 1.45 + lo * 0.75) / 30; // ~0.22 .. 0.96
  if (suited) score += 0.08;
  if (gap === 1) score += 0.05;
  else if (gap === 2) score += 0.02;
  else if (gap >= 5) score -= 0.06;
  if (hi === 14 && lo >= 10) score += 0.08;
  return Math.max(0.05, Math.min(0.95, score));
}

function estimateHoldemEquity(
  holeCards: Card[],
  communityCards: Card[],
  activeOpponents: number,
  iterations = 44,
  oppRangeTightness = 0
): number {
  if (holeCards.length < 2) return 0.5;
  const oppCount = Math.max(1, activeOpponents);
  const knownIds = new Set<string>([
    ...holeCards.map((c) => c.id),
    ...communityCards.map((c) => c.id),
  ]);
  const unknownPool = createDeck(0).filter((c) => !knownIds.has(c.id));
  const neededBoard = Math.max(0, 5 - communityCards.length);
  const totalNeeded = neededBoard + oppCount * 2;
  const startTime = Date.now();
  const timeBudgetMs = 85;

  let equitySum = 0;
  let completed = 0;

  for (let iter = 0; iter < iterations; iter++) {
    if (iter > 0 && iter % 16 === 0 && Date.now() - startTime > timeBudgetMs) {
      break;
    }

    // ボード残り枚数分を部分シャッフルで抽出
    for (let i = 0; i < neededBoard; i++) {
      const r = i + Math.floor(Math.random() * (unknownPool.length - i));
      const tmp = unknownPool[i];
      unknownPool[i] = unknownPool[r];
      unknownPool[r] = tmp;
    }

    const simBoard =
      neededBoard > 0
        ? [...communityCards, ...unknownPool.slice(0, neededBoard)]
        : communityCards;
    const myEval = evaluateBestSeven([...holeCards, ...simBoard]);
    const myScore = myEval ? myEval.score : 0;

    // 相手ハンドを抽出（oppRangeTightness > 0 なら強いレンジ寄りにリジェクションサンプリング）
    let cursor = neededBoard;
    let bestOppScore = -1;
    let tieCount = 1;

    for (let o = 0; o < oppCount; o++) {
      const remaining = unknownPool.length - cursor;
      if (remaining < 2) break;

      let chosenA = cursor;
      let chosenB = cursor + 1;
      const tries = oppRangeTightness > 0 && o === 0 ? 3 : oppRangeTightness > 0.35 ? 2 : 1;

      if (tries === 1) {
        const r1 = cursor + Math.floor(Math.random() * remaining);
        const t1 = unknownPool[cursor];
        unknownPool[cursor] = unknownPool[r1];
        unknownPool[r1] = t1;

        const r2 = cursor + 1 + Math.floor(Math.random() * (remaining - 1));
        const t2 = unknownPool[cursor + 1];
        unknownPool[cursor + 1] = unknownPool[r2];
        unknownPool[r2] = t2;
      } else {
        let bestS = -1;
        let bestPairA = cursor;
        let bestPairB = cursor + 1;
        const minThreshold = 0.28 + oppRangeTightness * 0.42;

        for (let attempt = 0; attempt < tries; attempt++) {
          const i1 = cursor + Math.floor(Math.random() * remaining);
          let i2 = cursor + Math.floor(Math.random() * (remaining - 1));
          if (i2 >= i1) i2 += 1;
          const s = preflopHandStrength(unknownPool[i1], unknownPool[i2]);
          if (s > bestS) {
            bestS = s;
            bestPairA = i1;
            bestPairB = i2;
          }
          if (s >= minThreshold) {
            bestPairA = i1;
            bestPairB = i2;
            break;
          }
        }
        chosenA = bestPairA;
        chosenB = bestPairB;

        // 選んだ2枚を cursor, cursor+1 へスワップ（インデックス衝突を回避）
        const cardA = unknownPool[chosenA];
        const cardB = unknownPool[chosenB];
        unknownPool[chosenA] = unknownPool[cursor];
        unknownPool[cursor] = cardA;
        if (chosenB === cursor) chosenB = chosenA;
        unknownPool[chosenB] = unknownPool[cursor + 1];
        unknownPool[cursor + 1] = cardB;
      }

      const oppHole = [unknownPool[cursor], unknownPool[cursor + 1]];
      cursor += 2;
      const oppEval = evaluateBestSeven([...oppHole, ...simBoard]);
      const oppScore = oppEval ? oppEval.score : 0;
      if (oppScore > bestOppScore) {
        bestOppScore = oppScore;
      }
      if (oppScore === myScore) {
        tieCount++;
      }
    }

    if (totalNeeded > 0) {
      if (myScore > bestOppScore) {
        equitySum += 1;
      } else if (myScore === bestOppScore) {
        equitySum += 1 / tieCount;
      }
    }
    completed += 1;
  }

  return completed > 0 ? equitySum / completed : 0.5;
}

interface HoldemBoardAnalysis {
  hasFlushDraw: boolean;
  hasNutFlushDraw: boolean;
  hasOESD: boolean;
  hasGutshot: boolean;
  hasFlushBlocker: boolean;
  boardPaired: boolean;
  boardWet: boolean;
}

function analyzeHoldemBoardAndDraws(
  holeCards: Card[],
  communityCards: Card[]
): HoldemBoardAnalysis {
  const result: HoldemBoardAnalysis = {
    hasFlushDraw: false,
    hasNutFlushDraw: false,
    hasOESD: false,
    hasGutshot: false,
    hasFlushBlocker: false,
    boardPaired: false,
    boardWet: false,
  };
  if (communityCards.length < 3 || holeCards.length < 2) return result;

  const all = [...holeCards, ...communityCards];
  const boardRankCounts = new Map<number, number>();
  const boardSuitCounts = new Map<Card['suit'], number>();
  for (const c of communityCards) {
    boardRankCounts.set(c.rank, (boardRankCounts.get(c.rank) ?? 0) + 1);
    boardSuitCounts.set(c.suit, (boardSuitCounts.get(c.suit) ?? 0) + 1);
  }
  result.boardPaired = Array.from(boardRankCounts.values()).some((cnt) => cnt >= 2);

  // フラッシュドロー＆リバーのフラッシュブロッカー判定
  const allSuitCounts = new Map<Card['suit'], Card[]>();
  for (const c of all) {
    const list = allSuitCounts.get(c.suit) ?? [];
    list.push(c);
    allSuitCounts.set(c.suit, list);
  }
  for (const [suit, list] of allSuitCounts.entries()) {
    const holeInSuit = holeCards.filter((c) => c.suit === suit);
    if (communityCards.length < 5 && list.length === 4 && holeInSuit.length >= 1) {
      result.hasFlushDraw = true;
      if (holeInSuit.some((c) => c.rank === 1)) {
        result.hasNutFlushDraw = true;
      }
    }
    const boardSuitCnt = boardSuitCounts.get(suit) ?? 0;
    if (boardSuitCnt >= 3 && list.length === 4 && holeInSuit.some((c) => c.rank === 1 || c.rank === 13)) {
      result.hasFlushBlocker = true;
    }
  }

  // ボードのウェットさ（2枚同スート以上、または近接ランク多い）
  const maxBoardSuit = Math.max(0, ...Array.from(boardSuitCounts.values()));
  const boardVals = Array.from(new Set(communityCards.map((c) => holdemRankVal(c.rank)))).sort(
    (a, b) => a - b
  );
  let closePairs = 0;
  for (let i = 1; i < boardVals.length; i++) {
    if (boardVals[i] - boardVals[i - 1] <= 2) closePairs++;
  }
  result.boardWet = maxBoardSuit >= 2 && closePairs >= 1;

  // 4枚ストレートドロー（フロップ・ターンのみ）
  if (communityCards.length < 5) {
    const holeVals = new Set<number>();
    for (const c of holeCards) {
      holeVals.add(holdemRankVal(c.rank));
      if (c.rank === 1) holeVals.add(1);
    }
    const allVals = new Set<number>();
    for (const c of all) {
      allVals.add(holdemRankVal(c.rank));
      if (c.rank === 1) allVals.add(1);
    }
    for (let start = 1; start <= 10; start++) {
      let count = 0;
      let usesHole = false;
      for (let v = start; v < start + 5; v++) {
        if (allVals.has(v)) {
          count++;
          if (holeVals.has(v)) usesHole = true;
        }
      }
      if (count === 4 && usesHole) {
        // 4連続かつ端が開いている（例: 5-6-7-8）ならOESD
        const consecutiveMiddle =
          allVals.has(start + 1) &&
          allVals.has(start + 2) &&
          allVals.has(start + 3) &&
          ((allVals.has(start) && start >= 2) || (allVals.has(start + 4) && start + 4 <= 13));
        if (consecutiveMiddle) {
          result.hasOESD = true;
        } else {
          result.hasGutshot = true;
        }
      }
    }
  }

  return result;
}

/**
 * ディーラーボタンからの相対ポジションスコア (0 = アーリー/OOP, 1 = ボタン/IP)
 */
function getHoldemPositionScore(state: HoldemInternalState): number {
  const n = state.players.length;
  if (n <= 2) {
    return state.turnIndex === state.dealerIndex ? 1 : 0;
  }
  const activeIndices: number[] = [];
  for (let step = 1; step <= n; step++) {
    const idx = (state.dealerIndex + step) % n;
    if (!state.players[idx].folded) {
      activeIndices.push(idx);
    }
  }
  const pos = activeIndices.indexOf(state.turnIndex);
  if (pos < 0 || activeIndices.length <= 1) return 0.5;
  return pos / (activeIndices.length - 1);
}

export function computeHoldemBotAction(
  state: HoldemInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.subPhase === 'showdown') return null;
  const bot = state.players[state.turnIndex];
  const bb = Math.max(5, state.rules.bigBlind);
  const toCall = Math.max(0, state.highestBet - bot.currentBet);
  const activeOpponents = state.players.filter(
    (p, idx) => idx !== state.turnIndex && !p.folded
  ).length;

  if (activeOpponents === 0 || bot.chips === 0) {
    return { type: 'call' };
  }

  const snapBet = (raw: number) => {
    const step = Math.max(5, Math.floor(bb / 2));
    const snapped = Math.round(raw / step) * step;
    return Math.max(bb, Math.min(bot.chips - toCall, snapped));
  };

  // 難易度別MC反復回数 & 相手レンジ重み付け
  const iterations = difficulty === 'strongest' ? 110 : difficulty === 'strong' ? 50 : 14;
  let oppRangeTightness = 0;
  if (difficulty === 'strongest') {
    const facingRaise =
      (state.subPhase === 'preflop' && state.highestBet > bb * 1.5) ||
      (state.subPhase !== 'preflop' && toCall > 0);
    if (facingRaise) {
      const pressure = Math.min(1, toCall / Math.max(1, state.pot));
      oppRangeTightness = Math.min(0.75, 0.25 + pressure * 0.45);
    }
  }

  const equity = estimateHoldemEquity(
    bot.holeCards,
    state.communityCards,
    activeOpponents,
    iterations,
    oppRangeTightness
  );
  const fairShare = 1 / (activeOpponents + 1);
  const relativeStrength = equity / fairShare; // 1.0 = 平均的, 1.4+ = 有利, 1.75+ = 圧倒的
  const potOdds = toCall > 0 ? toCall / (state.pot + toCall) : 0;

  // === NORMAL: 低MC・ルーズなプリフロップコール/リンプ・リレイズやブラフが少ない ===
  if (difficulty === 'normal') {
    if (toCall === 0) {
      if (bot.chips < bb) return { type: 'call' };
      if (equity >= 0.74 || relativeStrength >= 1.72) {
        return { type: 'raise', payload: { amount: snapBet(state.pot * 0.55) } };
      }
      if (relativeStrength >= 1.38 && Math.random() < 0.55) {
        return { type: 'raise', payload: { amount: snapBet(bb * 2) } };
      }
      if (state.subPhase === 'flop' && relativeStrength >= 1.0 && Math.random() < 0.06) {
        return { type: 'raise', payload: { amount: snapBet(bb) } };
      }
      return { type: 'call' };
    }

    // プリフロップはルーズにリンプ・コール
    if (state.subPhase === 'preflop' && toCall <= bb * 2) {
      if (relativeStrength >= 1.65 && bot.chips >= toCall + bb * 2 && Math.random() < 0.5) {
        return { type: 'raise', payload: { amount: snapBet(bb * 2) } };
      }
      if (relativeStrength >= 0.62 || toCall <= bb) {
        return { type: 'call' };
      }
      return { type: 'fold' };
    }

    if (
      (equity >= 0.80 || relativeStrength >= 1.95) &&
      bot.chips > toCall + bb &&
      state.highestBet < state.rules.startChips * 0.45 &&
      Math.random() < 0.45
    ) {
      return { type: 'raise', payload: { amount: snapBet(bb * 2) } };
    }

    if (equity + 0.08 >= potOdds && relativeStrength >= 0.72) {
      return { type: 'call' };
    }
    if (toCall <= bb && relativeStrength >= 0.68) {
      return { type: 'call' };
    }
    return { type: 'fold' };
  }

  // === STRONGEST: レンジ推定・ポジション・ドローセミブラフ・SPRコントロール・ポラライズドリバー ===
  if (difficulty === 'strongest') {
    const pos = getHoldemPositionScore(state); // 0..1 (1 = BTN/IP)
    const board = analyzeHoldemBoardAndDraws(bot.holeCards, state.communityCards);
    const spr = bot.chips / Math.max(1, state.pot);
    const hasStrongDraw = board.hasFlushDraw || board.hasOESD;
    const hasComboDraw = board.hasFlushDraw && (board.hasOESD || board.hasGutshot);

    // チェック可能な場面 (toCall === 0)
    if (toCall === 0) {
      if (bot.chips < bb) return { type: 'call' };

      // プリフロップのBBチェック選択肢：ポジション関係なく強い手ならアイソレーションレイズ
      if (state.subPhase === 'preflop') {
        if (relativeStrength >= 1.38) {
          return { type: 'raise', payload: { amount: snapBet(bb * (2.5 + activeOpponents * 0.5)) } };
        }
        return { type: 'call' };
      }

      // リバー：ポラライズド戦略（強いバリューは大きく、中堅ハンドはチェックバック、ブロッカー付きミスドローでブラフ）
      if (state.subPhase === 'river') {
        if (equity >= 0.72 || relativeStrength >= 1.65) {
          const mult = equity >= 0.85 ? 0.9 : 0.7;
          return { type: 'raise', payload: { amount: snapBet(state.pot * mult) } };
        }
        if (equity >= 0.56 && relativeStrength >= 1.25 && pos >= 0.6) {
          // インポジションの薄いバリュー
          return { type: 'raise', payload: { amount: snapBet(state.pot * 0.45) } };
        }
        // ポラライズド・ブロッカーブラフ（ショーダウン価値が低く、フラッシュブロッカー持ちまたはIP）
        const blockerBluffChance = board.hasFlushBlocker ? 0.34 : pos >= 0.7 ? 0.16 : 0.06;
        if (equity < 0.28 && activeOpponents <= 2 && Math.random() < blockerBluffChance) {
          return { type: 'raise', payload: { amount: snapBet(state.pot * 0.75) } };
        }
        return { type: 'call' };
      }

      // フロップ・ターン：低SPRなら中強ハンドでもコミット、高SPRならポットコントロール
      if (spr <= 2.5 && (equity >= 0.58 || relativeStrength >= 1.35)) {
        return { type: 'raise', payload: { amount: snapBet(Math.max(state.pot * 0.8, bot.chips)) } };
      }

      // 強いバリュー（ウェットボードではプロテクションのため大きめ）
      if (equity >= 0.70 || relativeStrength >= 1.60) {
        const mult = board.boardWet ? 0.75 : 0.58;
        return { type: 'raise', payload: { amount: snapBet(state.pot * mult) } };
      }

      // 中堅ハンド：高SPRかつOOPではチェックしてポットコントロール
      if (relativeStrength >= 1.26) {
        if (spr > 6 && pos < 0.4 && equity < 0.64) {
          return { type: 'call' };
        }
        return { type: 'raise', payload: { amount: snapBet(state.pot * (board.boardWet ? 0.6 : 0.48)) } };
      }

      // コンボドロー／フラッシュドロー／OESDによる積極的セミブラフ
      if (hasComboDraw && Math.random() < 0.82) {
        return { type: 'raise', payload: { amount: snapBet(state.pot * 0.68) } };
      }
      if (hasStrongDraw && (pos >= 0.5 || activeOpponents <= 2) && Math.random() < 0.58) {
        return { type: 'raise', payload: { amount: snapBet(state.pot * 0.55) } };
      }

      // ドライボードでのIP C-bet
      if (state.subPhase === 'flop' && pos >= 0.65 && !board.boardWet && activeOpponents <= 2 && Math.random() < 0.35) {
        return { type: 'raise', payload: { amount: snapBet(state.pot * 0.38) } };
      }

      return { type: 'call' };
    }

    // ベット・レイズに直面 (toCall > 0)
    // 1. プリフロップ：ポジション考慮（アーリーはタイト、CO/BTNでは広くスチール＆3ベット）
    if (state.subPhase === 'preflop') {
      const posShift = (0.5 - pos) * 0.22; // アーリー +0.11（厳格）, BTN -0.11（広め）
      const unopenedOrLimped = state.highestBet <= bb;

      if (unopenedOrLimped) {
        // オープンレイズ / レイトポジションスチール
        if (relativeStrength >= 1.28 + posShift && bot.chips >= toCall + bb * 2) {
          const openSize = pos >= 0.75 ? bb * 2.5 : bb * 3;
          return { type: 'raise', payload: { amount: snapBet(openSize) } };
        }
        // SB補完やBTNのディフェンスコール
        if (relativeStrength >= 0.84 + posShift || (toCall <= Math.floor(bb / 2) && relativeStrength >= 0.72)) {
          return { type: 'call' };
        }
        return { type: 'fold' };
      }

      // プリフロップのレイズに直面：3ベット判定
      if (
        (relativeStrength >= 1.62 + posShift * 0.6 || equity >= 0.66) &&
        bot.chips > toCall + bb * 2 &&
        state.highestBet < state.rules.startChips * 0.5
      ) {
        const threeBet = snapBet(Math.max(bb * 3, (state.pot + toCall) * 0.75));
        return { type: 'raise', payload: { amount: threeBet } };
      }

      // ポットオッズ + インプライドオッズ判定
      const pfImplied = spr >= 5 ? 0.06 : 0.02;
      if (equity + pfImplied >= potOdds && relativeStrength >= 0.90 + posShift * 0.5) {
        return { type: 'call' };
      }
      return { type: 'fold' };
    }

    // 2. ポストフロップのレイズ・リレイズ判定
    if (
      (equity >= 0.74 || relativeStrength >= 1.72) &&
      bot.chips > toCall + bb &&
      state.highestBet < state.rules.startChips * 0.68
    ) {
      const raiseMult = state.subPhase === 'river' ? 0.8 : 0.65;
      return { type: 'raise', payload: { amount: snapBet(Math.max(bb * 2, (state.pot + toCall) * raiseMult)) } };
    }

    // フロップ/ターンのコンボドロー・ナッツフラッシュドローによるチェックレイズ／セミブラフレイズ
    if (
      (state.subPhase === 'flop' || state.subPhase === 'turn') &&
      (hasComboDraw || (board.hasNutFlushDraw && spr >= 2.5)) &&
      toCall <= state.pot * 0.75 &&
      bot.chips > toCall + bb * 2 &&
      Math.random() < 0.38
    ) {
      return { type: 'raise', payload: { amount: snapBet(Math.max(bb * 2, (state.pot + toCall) * 0.6)) } };
    }

    // 3. ポットオッズ＋ドローのインプライドオッズに基づくコール/フォールド
    let impliedBonus = 0;
    if (state.subPhase === 'flop') {
      impliedBonus = hasComboDraw ? 0.11 : hasStrongDraw ? 0.08 : board.hasGutshot ? 0.04 : 0.03;
    } else if (state.subPhase === 'turn') {
      impliedBonus = hasComboDraw ? 0.08 : hasStrongDraw ? 0.06 : 0.02;
    }
    if (spr < 2) impliedBonus *= 0.4; // 低SPRではインプライドオッズが小さい

    const heavyCommit = toCall > bot.chips * 0.42;
    const minStrength =
      state.subPhase === 'river'
        ? heavyCommit
          ? 1.15
          : 0.92
        : heavyCommit
        ? 1.02
        : 0.80;

    if (equity + impliedBonus >= potOdds && (relativeStrength >= minStrength || hasComboDraw)) {
      return { type: 'call' };
    }

    // 小額ベットへのIPフロート／ディフェンス
    if (toCall <= bb && (relativeStrength >= 0.88 || (pos >= 0.7 && hasStrongDraw))) {
      return { type: 'call' };
    }

    return { type: 'fold' };
  }

  // === STRONG: 50回MC・ポットオッズ・インプライドオッズ・フロップC-bet ===
  if (toCall === 0) {
    if (bot.chips < bb) return { type: 'call' };

    if (equity >= 0.72 || relativeStrength >= 1.65) {
      const mult = state.subPhase === 'river' ? 0.8 : 0.6;
      const betAmt = snapBet(state.pot * mult);
      return { type: 'raise', payload: { amount: betAmt } };
    }

    if (relativeStrength >= 1.28 && Math.random() < 0.78) {
      const betAmt = snapBet(state.pot * 0.5);
      return { type: 'raise', payload: { amount: betAmt } };
    }

    if (state.subPhase === 'flop' && relativeStrength >= 0.95 && Math.random() < 0.28) {
      const betAmt = snapBet(state.pot * 0.45);
      return { type: 'raise', payload: { amount: betAmt } };
    }

    return { type: 'call' };
  }

  if (state.subPhase === 'preflop' && toCall <= bb) {
    if (relativeStrength >= 1.42 && bot.chips >= toCall + bb * 2) {
      return { type: 'raise', payload: { amount: snapBet(bb * 2) } };
    }
    if (relativeStrength >= 0.78 || toCall <= Math.floor(bb / 2)) {
      return { type: 'call' };
    }
    return { type: 'fold' };
  }

  if (
    (equity >= 0.74 || relativeStrength >= 1.75) &&
    bot.chips > toCall + bb &&
    state.highestBet < state.rules.startChips * 0.55
  ) {
    const raiseAmt = snapBet(Math.max(bb * 2, (state.pot + toCall) * 0.6));
    return { type: 'raise', payload: { amount: raiseAmt } };
  }

  const impliedBonus =
    state.subPhase === 'preflop'
      ? 0.06
      : state.subPhase === 'flop'
      ? 0.05
      : state.subPhase === 'turn'
      ? 0.03
      : 0;

  const heavyCommit = toCall > bot.chips * 0.45;
  const minStrengthRequired = heavyCommit ? 1.05 : 0.82;

  if (equity + impliedBonus >= potOdds && relativeStrength >= minStrengthRequired) {
    return { type: 'call' };
  }

  if (toCall <= bb && relativeStrength >= 0.92) {
    return { type: 'call' };
  }

  return { type: 'fold' };
}

export function sanitizeHoldemState(state: HoldemInternalState, playerId: string): HoldemClientState {
  const me = state.players.find((p) => p.id === playerId);
  const showAll = state.subPhase === 'showdown' || state.phase === 'finished';
  return {
    rules: state.rules,
    myId: playerId,
    myHoleCards: me ? me.holeCards : [],
    communityCards: state.communityCards,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      chips: p.chips,
      currentBet: p.currentBet,
      folded: p.folded,
      revealedHole: showAll && !p.folded ? p.holeCards : p.id === playerId ? p.holeCards : null,
      evaluated:
        showAll && !p.folded
          ? p.evaluated
          : p.id === playerId
          ? evaluateBestSeven([...p.holeCards, ...state.communityCards])
          : null,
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
