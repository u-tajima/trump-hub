import type { Card } from '../types/card';
import type { BlackjackRules, CpuDifficulty, PlayerInfo } from '../types/game';
import { createDeck, shuffle } from '../utils/deck';

export type BlackjackSubPhase = 'betting' | 'playing' | 'roundEnd';

export type BlackjackPlayerStatus =
  | 'waiting'
  | 'playing'
  | 'stand'
  | 'bust'
  | 'blackjack'
  | 'out';

export type BlackjackResult = 'bj' | 'win' | 'push' | 'bust' | 'lose' | null;

export interface BlackjackHandEval {
  total: number;
  isSoft: boolean;
  isBlackjack: boolean;
  isBust: boolean;
}

export interface BlackjackPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  chips: number;
  bet: number;
  betConfirmed: boolean;
  hand: Card[];
  status: BlackjackPlayerStatus;
  result: BlackjackResult;
  lastPayout: number;
  lastNet: number;
}

export interface BlackjackInternalState {
  rules: BlackjackRules;
  players: BlackjackPlayerState[];
  dealerHand: Card[];
  shoe: Card[];
  round: number;
  turnIndex: number;
  subPhase: BlackjackSubPhase;
  phase: 'playing' | 'finished';
  lastLog: string;
  runningCount?: number; // 公開済みカードに基づく公正なHi-Loランニングカウント
}

export interface BlackjackClientState {
  rules: BlackjackRules;
  myId: string;
  players: {
    id: string;
    name: string;
    isBot: boolean;
    chips: number;
    bet: number;
    betConfirmed: boolean;
    hand: Card[];
    eval: BlackjackHandEval;
    status: BlackjackPlayerStatus;
    result: BlackjackResult;
    lastPayout: number;
    lastNet: number;
  }[];
  dealerHand: Card[];
  dealerHoleHidden: boolean;
  dealerEval: BlackjackHandEval;
  round: number;
  turnPlayerId: string;
  subPhase: BlackjackSubPhase;
  phase: 'playing' | 'finished';
  lastLog: string;
}

function createShoe(deckCount = 4): Card[] {
  const cards: Card[] = [];
  for (let d = 0; d < deckCount; d++) {
    const oneDeck = createDeck(0);
    for (const c of oneDeck) {
      cards.push({ ...c, id: `d${d}-${c.id}` });
    }
  }
  return shuffle(cards);
}

function hiLoDelta(card: Card): number {
  if (card.rank >= 2 && card.rank <= 6) return 1;
  if (card.rank === 1 || card.rank >= 10) return -1;
  return 0;
}

function drawCard(shoe: Card[]): { card: Card; shoe: Card[]; reshuffled: boolean } {
  const reshuffled = shoe.length === 0;
  const nextShoe = reshuffled ? createShoe(4) : [...shoe];
  const card = nextShoe.shift()!;
  return { card, shoe: nextShoe, reshuffled };
}

export function evaluateBlackjackHand(cards: Card[]): BlackjackHandEval {
  let total = 0;
  let aces = 0;

  for (const c of cards) {
    if (c.rank === 1) {
      total += 11;
      aces += 1;
    } else if (c.rank >= 10) {
      total += 10;
    } else {
      total += c.rank;
    }
  }

  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }

  const isSoft = aces > 0;
  const isBlackjack = cards.length === 2 && total === 21;
  const isBust = total > 21;

  return { total, isSoft, isBlackjack, isBust };
}

function prepareBettingRound(
  playersIn: BlackjackPlayerState[],
  shoeIn: Card[],
  rules: BlackjackRules,
  round: number,
  prevRunningCount = 0
): BlackjackInternalState {
  const reshuffled = shoeIn.length < 30;
  const shoe = reshuffled ? createShoe(4) : [...shoeIn];
  const runningCount = reshuffled ? 0 : prevRunningCount;
  const players: BlackjackPlayerState[] = playersIn.map((p) => {
    const out = p.chips <= 0;
    return {
      ...p,
      bet: 0,
      betConfirmed: out,
      hand: [],
      status: out ? 'out' : 'waiting',
      result: null,
      lastPayout: 0,
      lastNet: 0,
    };
  });

  const firstUnconfirmed = players.findIndex((p) => !p.betConfirmed);
  const roundLabel = rules.rounds > 0 ? `${round}/${rules.rounds}` : `${round}`;

  return {
    rules,
    players,
    dealerHand: [],
    shoe,
    round,
    turnIndex: firstUnconfirmed >= 0 ? firstUnconfirmed : 0,
    subPhase: 'betting',
    phase: 'playing',
    lastLog: `ラウンド ${roundLabel}：ベット額を決めて確定してください`,
    runningCount,
  };
}

export function initBlackjack(
  playersInfo: PlayerInfo[],
  rules: BlackjackRules
): BlackjackInternalState {
  const players: BlackjackPlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    chips: rules.startChips,
    bet: 0,
    betConfirmed: false,
    hand: [],
    status: 'waiting',
    result: null,
    lastPayout: 0,
    lastNet: 0,
  }));

  return prepareBettingRound(players, createShoe(4), rules, 1);
}

function resolveDealerAndSettle(state: BlackjackInternalState): BlackjackInternalState {
  let shoe = [...state.shoe];
  const dealerHand = [...state.dealerHand];
  let runningCount = state.runningCount ?? 0;
  // ディーラーのホールカードがここで公開されるためランニングカウントに反映
  if (dealerHand.length >= 2) {
    runningCount += hiLoDelta(dealerHand[1]);
  }

  const hasNonBustPlayer = state.players.some(
    (p) => p.bet > 0 && p.status !== 'bust' && p.status !== 'out' && p.status !== 'blackjack'
  );

  // 全員バーストしていない場合、ディーラーが規定ルールで引く
  if (hasNonBustPlayer) {
    while (true) {
      const ev = evaluateBlackjackHand(dealerHand);
      const shouldHit =
        ev.total < 17 ||
        (state.rules.dealerHitsSoft17 && ev.total === 17 && ev.isSoft);
      if (!shouldHit) break;
      const drawn = drawCard(shoe);
      if (drawn.reshuffled) runningCount = 0;
      runningCount += hiLoDelta(drawn.card);
      dealerHand.push(drawn.card);
      shoe = drawn.shoe;
    }
  }

  const dealerEval = evaluateBlackjackHand(dealerHand);

  const players = state.players.map((p) => {
    if (p.bet <= 0 || p.status === 'out') {
      return { ...p, result: null as BlackjackResult, lastPayout: 0, lastNet: 0 };
    }

    const pEval = evaluateBlackjackHand(p.hand);
    let result: BlackjackResult = 'lose';
    let payout = 0;

    if (p.status === 'bust' || pEval.isBust) {
      result = 'bust';
      payout = 0;
    } else if (pEval.isBlackjack && !dealerEval.isBlackjack) {
      result = 'bj';
      payout = p.bet + Math.floor(p.bet * 1.5);
    } else if (pEval.isBlackjack && dealerEval.isBlackjack) {
      result = 'push';
      payout = p.bet;
    } else if (!pEval.isBlackjack && dealerEval.isBlackjack) {
      result = 'lose';
      payout = 0;
    } else if (dealerEval.isBust || pEval.total > dealerEval.total) {
      result = 'win';
      payout = p.bet * 2;
    } else if (pEval.total === dealerEval.total) {
      result = 'push';
      payout = p.bet;
    } else {
      result = 'lose';
      payout = 0;
    }

    return {
      ...p,
      chips: p.chips + payout,
      result,
      lastPayout: payout,
      lastNet: payout - p.bet,
    };
  });

  const isFinalRound = state.rules.rounds > 0 && state.round >= state.rules.rounds;
  const allBroke = players.every((p) => p.chips <= 0);
  const dealerText = dealerEval.isBlackjack
    ? 'BLACKJACK (21)'
    : dealerEval.isBust
    ? `BUST (${dealerEval.total})`
    : `${dealerEval.total}`;

  return {
    ...state,
    players,
    dealerHand,
    shoe,
    subPhase: 'roundEnd',
    phase: isFinalRound || allBroke ? 'finished' : 'playing',
    lastLog: `ディーラー ${dealerText} — 精算完了！`,
    runningCount,
  };
}

function advanceTurnOrSettle(
  state: BlackjackInternalState,
  fromIdx: number
): BlackjackInternalState {
  for (let i = fromIdx + 1; i < state.players.length; i++) {
    if (state.players[i].status === 'playing') {
      return {
        ...state,
        turnIndex: i,
      };
    }
  }
  return resolveDealerAndSettle(state);
}

function dealInitialCards(state: BlackjackInternalState): BlackjackInternalState {
  let shoe = [...state.shoe];
  let runningCount = state.runningCount ?? 0;

  const players = state.players.map((p) => {
    if (p.bet <= 0 || p.status === 'out') {
      return { ...p, hand: [], status: 'out' as BlackjackPlayerStatus };
    }
    const c1 = drawCard(shoe);
    if (c1.reshuffled) runningCount = 0;
    runningCount += hiLoDelta(c1.card);
    shoe = c1.shoe;

    const c2 = drawCard(shoe);
    if (c2.reshuffled) runningCount = 0;
    runningCount += hiLoDelta(c2.card);
    shoe = c2.shoe;

    const hand = [c1.card, c2.card];
    const ev = evaluateBlackjackHand(hand);
    return {
      ...p,
      hand,
      status: (ev.isBlackjack ? 'blackjack' : 'playing') as BlackjackPlayerStatus,
    };
  });

  const d1 = drawCard(shoe);
  if (d1.reshuffled) runningCount = 0;
  runningCount += hiLoDelta(d1.card); // アップカードのみ公開扱い
  shoe = d1.shoe;

  const d2 = drawCard(shoe);
  if (d2.reshuffled) runningCount = 0;
  // d2（ホールカード）は伏せ札なのでここではカウントしない
  shoe = d2.shoe;
  const dealerHand = [d1.card, d2.card];

  const firstPlaying = players.findIndex((p) => p.status === 'playing');
  const dealtState: BlackjackInternalState = {
    ...state,
    players,
    dealerHand,
    shoe,
    subPhase: 'playing',
    turnIndex: firstPlaying >= 0 ? firstPlaying : 0,
    runningCount,
    lastLog:
      firstPlaying >= 0
        ? `カード配布完了！${players[firstPlaying].name} のターン`
        : '全員ナチュラルBJ！ディーラーと精算します',
  };

  if (firstPlaying < 0) {
    return resolveDealerAndSettle(dealtState);
  }
  return dealtState;
}

export function applyBlackjackAction(
  state: BlackjackInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: BlackjackInternalState; error?: string } {
  if (state.phase === 'finished') {
    return { state, error: 'ゲームは終了しています' };
  }

  if (state.subPhase === 'roundEnd') {
    if (action.type === 'nextRound' || action.type === 'nextHand') {
      return {
        state: prepareBettingRound(
          state.players,
          state.shoe,
          state.rules,
          state.round + 1,
          state.runningCount ?? 0
        ),
      };
    }
    return { state, error: '次のラウンドへ進んでください' };
  }

  if (action.type === 'nextRound' || action.type === 'nextHand') {
    return { state };
  }

  if (state.subPhase === 'betting') {
    if (action.type !== 'placeBet') {
      return { state, error: 'ベット額を確定してください' };
    }
    const pIdx = state.players.findIndex((p) => p.id === playerId);
    if (pIdx < 0) return { state, error: 'プレイヤーが見つかりません' };
    const target = state.players[pIdx];
    if (target.betConfirmed) return { state, error: 'すでにベット確定済みです' };
    if (target.chips <= 0) return { state, error: 'チップがありません' };

    const rawAmount = Number((action.payload as { amount?: number })?.amount ?? state.rules.minBet);
    const minAllowed = Math.min(target.chips, Math.max(1, state.rules.minBet));
    const amount = Math.floor(rawAmount);
    if (!Number.isFinite(amount) || amount < minAllowed || amount > target.chips) {
      return {
        state,
        error: `ベット額は ${minAllowed}〜${target.chips} の範囲で指定してください`,
      };
    }

    const players = state.players.map((p, idx) =>
      idx === pIdx
        ? {
            ...p,
            chips: p.chips - amount,
            bet: amount,
            betConfirmed: true,
          }
        : p
    );

    const nextUnconfirmed = players.findIndex((p) => !p.betConfirmed);
    const updated: BlackjackInternalState = {
      ...state,
      players,
      turnIndex: nextUnconfirmed >= 0 ? nextUnconfirmed : 0,
      lastLog: `${target.name} が ${amount} チップをベットしました`,
    };

    if (players.every((p) => p.betConfirmed)) {
      return { state: dealInitialCards(updated) };
    }
    return { state: updated };
  }

  // subPhase === 'playing'
  const current = state.players[state.turnIndex];
  if (!current || current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }
  if (current.status !== 'playing') {
    return { state, error: 'すでに行動終了しています' };
  }

  if (action.type === 'hit') {
    const drawn = drawCard(state.shoe);
    const nextRunningCount = (drawn.reshuffled ? 0 : state.runningCount ?? 0) + hiLoDelta(drawn.card);
    const nextHand = [...current.hand, drawn.card];
    const ev = evaluateBlackjackHand(nextHand);
    const nextStatus: BlackjackPlayerStatus = ev.isBust
      ? 'bust'
      : ev.total === 21
      ? 'stand'
      : 'playing';

    const players = state.players.map((p, idx) =>
      idx === state.turnIndex ? { ...p, hand: nextHand, status: nextStatus } : p
    );

    const log = ev.isBust
      ? `${current.name} がヒット → ${ev.total} でバースト！`
      : ev.total === 21
      ? `${current.name} がヒット → 21 でスタンド！`
      : `${current.name} がヒット（現在 ${ev.total}）`;

    const nextState: BlackjackInternalState = {
      ...state,
      players,
      shoe: drawn.shoe,
      runningCount: nextRunningCount,
      lastLog: log,
    };

    if (nextStatus !== 'playing') {
      return { state: advanceTurnOrSettle(nextState, state.turnIndex) };
    }
    return { state: nextState };
  }

  if (action.type === 'stand') {
    const ev = evaluateBlackjackHand(current.hand);
    const players = state.players.map((p, idx) =>
      idx === state.turnIndex ? { ...p, status: 'stand' as BlackjackPlayerStatus } : p
    );
    const nextState: BlackjackInternalState = {
      ...state,
      players,
      lastLog: `${current.name} が ${ev.total} でスタンドしました`,
    };
    return { state: advanceTurnOrSettle(nextState, state.turnIndex) };
  }

  if (action.type === 'double') {
    if (current.hand.length !== 2) {
      return { state, error: 'ダブルダウンは最初の2枚のときのみ可能です' };
    }
    if (current.chips < current.bet) {
      return { state, error: 'ダブルダウンに必要なチップが不足しています' };
    }
    const drawn = drawCard(state.shoe);
    const nextRunningCount = (drawn.reshuffled ? 0 : state.runningCount ?? 0) + hiLoDelta(drawn.card);
    const nextHand = [...current.hand, drawn.card];
    const ev = evaluateBlackjackHand(nextHand);
    const nextStatus: BlackjackPlayerStatus = ev.isBust ? 'bust' : 'stand';

    const players = state.players.map((p, idx) =>
      idx === state.turnIndex
        ? {
            ...p,
            chips: p.chips - p.bet,
            bet: p.bet * 2,
            hand: nextHand,
            status: nextStatus,
          }
        : p
    );

    const nextState: BlackjackInternalState = {
      ...state,
      players,
      shoe: drawn.shoe,
      runningCount: nextRunningCount,
      lastLog: ev.isBust
        ? `${current.name} がダブルダウン → ${ev.total} でバースト！`
        : `${current.name} がダブルダウン → ${ev.total} でスタンド`,
    };
    return { state: advanceTurnOrSettle(nextState, state.turnIndex) };
  }

  return { state, error: '不明なアクションです' };
}

export function sanitizeBlackjackState(
  state: BlackjackInternalState,
  playerId: string
): BlackjackClientState {
  const dealerHoleHidden = state.subPhase === 'playing' && state.dealerHand.length >= 2;
  const visibleDealerHand = dealerHoleHidden ? [state.dealerHand[0]] : state.dealerHand;

  const turnPlayerId =
    state.subPhase === 'betting'
      ? state.players.find((p) => !p.betConfirmed)?.id ?? ''
      : state.subPhase === 'playing'
      ? state.players[state.turnIndex]?.id ?? ''
      : '';

  return {
    rules: state.rules,
    myId: playerId,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      chips: p.chips,
      bet: p.bet,
      betConfirmed: p.betConfirmed,
      hand: p.hand,
      eval: evaluateBlackjackHand(p.hand),
      status: p.status,
      result: p.result,
      lastPayout: p.lastPayout,
      lastNet: p.lastNet,
    })),
    dealerHand: visibleDealerHand,
    dealerHoleHidden,
    dealerEval: evaluateBlackjackHand(visibleDealerHand),
    round: state.round,
    turnPlayerId,
    subPhase: state.subPhase,
    phase: state.phase,
    lastLog: state.lastLog,
  };
}

function getBlackjackTrueCount(state: BlackjackInternalState): number {
  let rc = state.runningCount;
  if (typeof rc !== 'number') {
    // テスト等でrunningCount未設定の場合は現在公開中のカードから算出（ホールカードは非公開）
    rc = 0;
    for (const p of state.players) {
      for (const c of p.hand) rc += hiLoDelta(c);
    }
    const visibleDealer =
      state.subPhase === 'playing' && state.dealerHand.length >= 2
        ? [state.dealerHand[0]]
        : state.dealerHand;
    for (const c of visibleDealer) rc += hiLoDelta(c);
  }
  const decksRemaining = Math.max(0.5, state.shoe.length / 52);
  return rc / decksRemaining;
}

function chooseBasicStrategyAction(
  ev: BlackjackHandEval,
  dealerVal: number,
  canDouble: boolean,
  dealerHitsSoft17: boolean
): 'hit' | 'stand' | 'double' {
  // ソフトハンド（フルテーブル）
  if (ev.isSoft) {
    if (ev.total >= 20) return 'stand';
    if (ev.total === 19) {
      if (dealerHitsSoft17 && dealerVal === 6 && canDouble) return 'double';
      return 'stand';
    }
    if (ev.total === 18) {
      const doubleRange = dealerHitsSoft17
        ? dealerVal >= 2 && dealerVal <= 6
        : dealerVal >= 3 && dealerVal <= 6;
      if (doubleRange) return canDouble ? 'double' : 'stand';
      return dealerVal >= 9 ? 'hit' : 'stand';
    }
    if (ev.total === 17) {
      return canDouble && dealerVal >= 3 && dealerVal <= 6 ? 'double' : 'hit';
    }
    if (ev.total === 15 || ev.total === 16) {
      return canDouble && dealerVal >= 4 && dealerVal <= 6 ? 'double' : 'hit';
    }
    if (ev.total === 13 || ev.total === 14) {
      return canDouble && (dealerVal === 5 || dealerVal === 6) ? 'double' : 'hit';
    }
    return 'hit';
  }

  // ハードハンド（フルテーブル）
  if (ev.total >= 17) return 'stand';
  if (ev.total === 11) {
    if (canDouble && (dealerVal <= 10 || dealerHitsSoft17)) return 'double';
    return 'hit';
  }
  if (ev.total === 10) {
    return canDouble && dealerVal <= 9 ? 'double' : 'hit';
  }
  if (ev.total === 9) {
    return canDouble && dealerVal >= 3 && dealerVal <= 6 ? 'double' : 'hit';
  }
  if (ev.total <= 8) return 'hit';

  if (ev.total === 12) {
    return dealerVal >= 4 && dealerVal <= 6 ? 'stand' : 'hit';
  }
  // 13..16
  return dealerVal >= 2 && dealerVal <= 6 ? 'stand' : 'hit';
}

export function computeBlackjackBotAction(
  state: BlackjackInternalState,
  botId?: string,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing' || state.subPhase === 'roundEnd') return null;

  if (state.subPhase === 'betting') {
    const bot = botId
      ? state.players.find((p) => p.id === botId && p.isBot && !p.betConfirmed)
      : state.players.find((p) => p.isBot && !p.betConfirmed);
    if (!bot || bot.chips <= 0) return null;

    const minBet = Math.min(bot.chips, Math.max(1, state.rules.minBet));
    const clampBet = (raw: number) =>
      Math.max(minBet, Math.min(bot.chips, Math.floor(raw)));

    // === NORMAL: フラット・ランダム少額ベット ===
    if (difficulty === 'normal') {
      const multiplier = Math.random() < 0.25 ? 2 : 1;
      return { type: 'placeBet', payload: { amount: clampBet(minBet * multiplier) } };
    }

    // === STRONG: バンクロール規律ベット ===
    if (difficulty === 'strong') {
      const bankrollCap = Math.max(minBet, Math.floor(bot.chips * 0.1));
      const baseUnit = Math.min(bankrollCap, bot.chips >= minBet * 20 ? minBet * 2 : minBet);
      const isLate = state.rules.rounds > 0 && state.round >= state.rules.rounds - 1;
      const otherMax = Math.max(
        0,
        ...state.players
          .filter((p) => p.id !== bot.id)
          .map((p) => p.chips + p.bet)
      );
      if (isLate && otherMax > bot.chips) {
        const catchUp = Math.min(Math.floor(bot.chips * 0.4), otherMax - bot.chips + minBet);
        return { type: 'placeBet', payload: { amount: clampBet(Math.max(baseUnit, catchUp)) } };
      }
      return { type: 'placeBet', payload: { amount: clampBet(baseUnit) } };
    }

    // === STRONGEST: 公正なHi-Loトゥルーカウント別1x〜5xスプレッド + 終盤トーナメント最適化 ===
    const tc = getBlackjackTrueCount(state);
    let spreadMult = 1;
    if (tc >= 4) spreadMult = 5;
    else if (tc >= 3) spreadMult = 4;
    else if (tc >= 2) spreadMult = 3;
    else if (tc >= 1) spreadMult = 2;

    // 資金管理：通常ラウンドではスタックの25%を上限にする
    let targetBet = Math.min(Math.floor(bot.chips * 0.25), minBet * spreadMult);
    targetBet = Math.max(minBet, targetBet);

    if (state.rules.rounds > 0) {
      const roundsLeft = state.rules.rounds - state.round;
      const others = state.players.filter((p) => p.id !== bot.id);
      if (others.length > 0) {
        const topOther = Math.max(...others.map((p) => p.chips + p.bet));
        const maxConfirmedOtherWin = Math.max(
          ...others.map((p) => (p.betConfirmed ? p.chips + p.bet * 2 : p.chips + p.bet))
        );

        if (roundsLeft === 0) {
          // 最終ラウンド：リードしていれば防衛ロック、ビハインドなら逆転必須額を算出
          if (bot.chips > topOther) {
            // 既に確定済みの2位が勝っても届かないなら最小ベットで完全逃げ切り
            if (bot.chips - minBet > maxConfirmedOtherWin) {
              targetBet = minBet;
            } else {
              // 2位の追い上げをカバーする最小限のベット
              const cover = Math.max(minBet, maxConfirmedOtherWin - bot.chips + minBet);
              targetBet = Math.min(Math.floor(bot.chips * 0.5), cover);
            }
          } else {
            const deficit = topOther - bot.chips;
            // 勝てば +bet で逆転できる額を賭ける（届かない場合はオールイン）
            targetBet = Math.min(bot.chips, Math.max(minBet, deficit + minBet));
          }
        } else if (roundsLeft === 1) {
          // 残り2ラウンド：大差で負けている時は強めに寄せる
          const deficit = topOther - bot.chips;
          if (deficit > minBet * 4) {
            targetBet = Math.min(
              Math.floor(bot.chips * 0.45),
              Math.max(targetBet, Math.ceil(deficit * 0.6))
            );
          } else if (bot.chips > topOther + minBet * 4 && tc < 2) {
            targetBet = minBet;
          }
        }
      }
    }

    return { type: 'placeBet', payload: { amount: clampBet(targetBet) } };
  }

  const bot = state.players[state.turnIndex];
  if (!bot || !bot.isBot || bot.status !== 'playing') return null;

  const ev = evaluateBlackjackHand(bot.hand);
  const dealerUp = state.dealerHand[0];
  const dealerVal = dealerUp
    ? dealerUp.rank === 1
      ? 11
      : Math.min(10, dealerUp.rank)
    : 10;

  const canDouble = bot.hand.length === 2 && bot.chips >= bot.bet;

  // === NORMAL: 人間らしい不完全プレイ（16 vs 7-Aでたまにスタンド、12 vs 4-6でたまにヒット、ダブル少なめ） ===
  if (difficulty === 'normal') {
    if (ev.isSoft) {
      if (ev.total >= 19) return { type: 'stand' };
      if (ev.total === 18) {
        return dealerVal >= 9 ? { type: 'hit' } : { type: 'stand' };
      }
      if (ev.total === 17 && Math.random() < 0.25) return { type: 'stand' };
      return { type: 'hit' };
    }

    if (ev.total >= 17) return { type: 'stand' };
    if (ev.total === 11 && canDouble && Math.random() < 0.4) return { type: 'double' };
    if (ev.total === 10 && canDouble && dealerVal <= 8 && Math.random() < 0.25) {
      return { type: 'double' };
    }
    if (ev.total <= 11) return { type: 'hit' };
    if (ev.total === 12) {
      if (dealerVal >= 4 && dealerVal <= 6) {
        return Math.random() < 0.3 ? { type: 'hit' } : { type: 'stand' };
      }
      return { type: 'hit' };
    }
    if (ev.total === 16 && dealerVal >= 7 && Math.random() < 0.35) {
      return { type: 'stand' };
    }
    return dealerVal >= 2 && dealerVal <= 6 ? { type: 'stand' } : { type: 'hit' };
  }

  // === STRONG: dealerHitsSoft17準拠のフルベーシックストラテジー ===
  if (difficulty === 'strong') {
    const action = chooseBasicStrategyAction(
      ev,
      dealerVal,
      canDouble,
      state.rules.dealerHitsSoft17
    );
    return { type: action };
  }

  // === STRONGEST: フルベーシックストラテジー + Illustrious 18 主要インデックス逸脱 ===
  const tc = getBlackjackTrueCount(state);
  if (!ev.isSoft) {
    // Illustrious 18 の主要デビエーション
    if (ev.total === 16 && dealerVal === 10) return { type: tc >= 0 ? 'stand' : 'hit' };
    if (ev.total === 15 && dealerVal === 10) return { type: tc >= 4 ? 'stand' : 'hit' };
    if (ev.total === 10 && dealerVal === 10 && canDouble && tc >= 4) return { type: 'double' };
    if (ev.total === 12 && dealerVal === 3) return { type: tc >= 2 ? 'stand' : 'hit' };
    if (ev.total === 12 && dealerVal === 2) return { type: tc >= 3 ? 'stand' : 'hit' };
    if (ev.total === 11 && dealerVal === 11 && canDouble && tc >= 1) return { type: 'double' };
    if (ev.total === 9 && dealerVal === 2 && canDouble && tc >= 1) return { type: 'double' };
    if (ev.total === 10 && dealerVal === 11 && canDouble && tc >= 4) return { type: 'double' };
    if (ev.total === 9 && dealerVal === 7 && canDouble && tc >= 3) return { type: 'double' };
    if (ev.total === 16 && dealerVal === 9) return { type: tc >= 5 ? 'stand' : 'hit' };
    if (ev.total === 13 && dealerVal === 2) return { type: tc <= -1 ? 'hit' : 'stand' };
    if (ev.total === 12 && dealerVal === 4) return { type: tc < 0 ? 'hit' : 'stand' };
    if (ev.total === 12 && dealerVal === 5) return { type: tc <= -2 ? 'hit' : 'stand' };
    if (ev.total === 12 && dealerVal === 6) return { type: tc <= -1 ? 'hit' : 'stand' };
    if (ev.total === 13 && dealerVal === 3) return { type: tc <= -2 ? 'hit' : 'stand' };
  }

  const action = chooseBasicStrategyAction(
    ev,
    dealerVal,
    canDouble,
    state.rules.dealerHitsSoft17
  );
  return { type: action };
}
