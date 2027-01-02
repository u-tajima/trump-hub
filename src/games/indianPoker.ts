import type { Card, Suit } from '../types/card';
import { formatCardShort } from '../types/card';
import type { CpuDifficulty, IndianPokerRules, PlayerInfo } from '../types/game';
import { createDeck, shuffle } from '../utils/deck';

export type IndianPokerSubPhase = 'betting' | 'showdown';

export interface IndianPokerPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  chips: number;
  card: Card | null;
  currentBet: number;
  totalCommitted: number;
  folded: boolean;
  eliminated: boolean;
  actedThisRound: boolean;
}

export interface IndianPokerRoundAction {
  playerId: string;
  type: 'fold' | 'check' | 'call' | 'raise';
  amount: number;
  toCall: number;
  potBefore: number;
  activeIds: string[];
}

export interface IndianPokerInternalState {
  rules: IndianPokerRules;
  players: IndianPokerPlayerState[];
  pot: number;
  highestBet: number;
  round: number;
  dealerIndex: number;
  turnIndex: number;
  subPhase: IndianPokerSubPhase;
  roundWinnerId: string | null;
  roundActions?: IndianPokerRoundAction[];
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface IndianPokerClientState {
  rules: IndianPokerRules;
  myId: string;
  players: {
    id: string;
    name: string;
    isBot: boolean;
    chips: number;
    card: Card | null; // betting中は自分のみnull、他全員は表向き公開！showdownで全員公開
    currentBet: number;
    folded: boolean;
    eliminated: boolean;
  }[];
  pot: number;
  highestBet: number;
  round: number;
  dealerIndex: number;
  turnPlayerId: string;
  subPhase: IndianPokerSubPhase;
  roundWinnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

const SUIT_STRENGTH: Record<Suit, number> = {
  spade: 4,
  heart: 3,
  diamond: 2,
  club: 1,
  joker: 0,
};

export function indianPokerCardScore(card: Card): number {
  const rankVal = card.rank === 1 ? 14 : card.rank; // A(14) > K(13) > ... > 2
  return rankVal * 10 + SUIT_STRENGTH[card.suit];
}

function nextActiveIndex(
  players: IndianPokerPlayerState[],
  fromIdx: number,
  requireChips = false
): number {
  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    const p = players[idx];
    if (!p.folded && !p.eliminated && (!requireChips || p.chips > 0)) {
      return idx;
    }
  }
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    const p = players[idx];
    if (!p.folded && !p.eliminated) {
      return idx;
    }
  }
  return fromIdx;
}

function resolveShowdown(state: IndianPokerInternalState): IndianPokerInternalState {
  const active = state.players.filter((p) => !p.folded && !p.eliminated);

  const pickBest = (candidates: IndianPokerPlayerState[]): IndianPokerPlayerState | undefined => {
    let best = candidates[0];
    for (const p of candidates) {
      if (
        p.card &&
        (!best?.card || indianPokerCardScore(p.card) > indianPokerCardScore(best.card))
      ) {
        best = p;
      }
    }
    return best;
  };

  const mainWinner = pickBest(active);
  const payouts = new Map<string, number>();

  const levels = Array.from(
    new Set(state.players.filter((p) => p.totalCommitted > 0).map((p) => p.totalCommitted))
  ).sort((a, b) => a - b);

  let prevLevel = 0;
  for (const level of levels) {
    const delta = level - prevLevel;
    const contributors = state.players.filter((p) => p.totalCommitted >= level);
    const layerPot = delta * contributors.length;
    const eligible = contributors.filter((p) => !p.folded && !p.eliminated);
    const contenders = eligible.length > 0 ? eligible : active;
    const layerWinner = pickBest(contenders);
    if (layerWinner && layerPot > 0) {
      payouts.set(layerWinner.id, (payouts.get(layerWinner.id) ?? 0) + layerPot);
    }
    prevLevel = level;
  }

  const players = state.players.map((p) => {
    const won = payouts.get(p.id) ?? 0;
    return won > 0 ? { ...p, chips: p.chips + won } : { ...p };
  });

  const survivors = players.filter((p) => p.chips > 0);
  const isFinalRound = state.rules.rounds > 0 && state.round >= state.rules.rounds;
  const finished = isFinalRound || survivors.length <= 1;

  const winCardText = mainWinner?.card ? ` (${formatCardShort(mainWinner.card)})` : '';
  const payoutEntries = state.players
    .filter((p) => (payouts.get(p.id) ?? 0) > 0)
    .map((p) => `${p.name} +${payouts.get(p.id)}`);

  const log =
    active.length === 1 && mainWinner
      ? `${mainWinner.name} が全員フォールドでポット ${state.pot} を獲得！`
      : mainWinner && payoutEntries.length > 1
      ? `ショーダウン！${mainWinner.name}${winCardText} が最強（精算: ${payoutEntries.join(' / ')}）`
      : mainWinner
      ? `ショーダウン！${mainWinner.name}${winCardText} が最強でポット ${state.pot} を獲得！`
      : 'ショーダウン終了';

  return {
    ...state,
    players,
    subPhase: 'showdown',
    roundWinnerId: mainWinner?.id ?? null,
    phase: finished ? 'finished' : 'playing',
    lastLog: log,
  };
}

function startNewRound(
  playersIn: IndianPokerPlayerState[],
  rules: IndianPokerRules,
  round: number,
  dealerIndex: number
): IndianPokerInternalState {
  const deck = shuffle(createDeck(0));
  let cursor = 0;
  let pot = 0;

  const players: IndianPokerPlayerState[] = playersIn.map((p) => {
    if (p.chips <= 0) {
      return {
        ...p,
        card: null,
        currentBet: 0,
        totalCommitted: 0,
        folded: true,
        eliminated: true,
        actedThisRound: true,
      };
    }
    const antePaid = Math.min(p.chips, Math.max(1, rules.ante));
    pot += antePaid;
    const card = deck[cursor++];
    return {
      ...p,
      chips: p.chips - antePaid,
      card,
      currentBet: 0,
      totalCommitted: antePaid,
      folded: false,
      eliminated: false,
      actedThisRound: false,
    };
  });

  const roundLabel = rules.rounds > 0 ? `${round}/${rules.rounds}` : `${round}`;
  const turnIndex = nextActiveIndex(players, dealerIndex, true);

  const baseState: IndianPokerInternalState = {
    rules,
    players,
    pot,
    highestBet: 0,
    round,
    dealerIndex,
    turnIndex,
    subPhase: 'betting',
    roundWinnerId: null,
    roundActions: [],
    phase: 'playing',
    lastLog: `ラウンド ${roundLabel} 開始（アンティ ${rules.ante}）— 相手のカードを見て駆け引き！`,
  };

  // ベット可能なプレイヤーが1人以下なら即ショーダウン
  const active = players.filter((p) => !p.folded && !p.eliminated);
  const canBet = active.filter((p) => p.chips > 0);
  if (active.length <= 1 || canBet.length <= 1) {
    return resolveShowdown(baseState);
  }

  return baseState;
}

export function initIndianPoker(
  playersInfo: PlayerInfo[],
  rules: IndianPokerRules
): IndianPokerInternalState {
  const players: IndianPokerPlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    chips: rules.startChips,
    card: null,
    currentBet: 0,
    totalCommitted: 0,
    folded: false,
    eliminated: false,
    actedThisRound: false,
  }));

  return startNewRound(players, rules, 1, 0);
}

function advanceBetOrShowdown(state: IndianPokerInternalState): IndianPokerInternalState {
  const active = state.players.filter((p) => !p.folded && !p.eliminated);
  if (active.length <= 1) {
    return resolveShowdown(state);
  }

  const activeWithChips = active.filter((p) => p.chips > 0);
  const everyoneSettled =
    activeWithChips.length === 0 ||
    activeWithChips.every((p) => p.actedThisRound && p.currentBet === state.highestBet);

  if (everyoneSettled) {
    return resolveShowdown(state);
  }

  return {
    ...state,
    turnIndex: nextActiveIndex(state.players, state.turnIndex, true),
  };
}

export function applyIndianPokerAction(
  state: IndianPokerInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: IndianPokerInternalState; error?: string } {
  if (state.phase === 'finished') {
    return { state, error: 'ゲームは終了しています' };
  }

  if (state.subPhase === 'showdown') {
    if (action.type === 'nextRound' || action.type === 'nextHand') {
      const nextDealer = (state.dealerIndex + 1) % state.players.length;
      return {
        state: startNewRound(state.players, state.rules, state.round + 1, nextDealer),
      };
    }
    return { state, error: '次のラウンドへ進んでください' };
  }

  if (action.type === 'nextRound' || action.type === 'nextHand') {
    return { state };
  }

  const current = state.players[state.turnIndex];
  if (!current || current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }

  const players = state.players.map((p) => ({ ...p }));
  const me = players[state.turnIndex];
  const toCall = Math.max(0, state.highestBet - me.currentBet);
  const potBefore = state.pot;
  const activeIdsBefore = state.players
    .filter((p) => !p.folded && !p.eliminated)
    .map((p) => p.id);
  let pot = state.pot;
  let highestBet = state.highestBet;
  let log = '';
  let recordedAction: IndianPokerRoundAction | null = null;

  if (action.type === 'fold') {
    me.folded = true;
    me.actedThisRound = true;
    log = `${me.name} がフォールドしました`;
    recordedAction = {
      playerId: me.id,
      type: 'fold',
      amount: 0,
      toCall,
      potBefore,
      activeIds: activeIdsBefore,
    };
  } else if (action.type === 'check') {
    if (toCall > 0) {
      return { state, error: 'コールまたはフォールド・レイズを選んでください' };
    }
    me.actedThisRound = true;
    log = `${me.name} がチェックしました`;
    recordedAction = {
      playerId: me.id,
      type: 'check',
      amount: 0,
      toCall: 0,
      potBefore,
      activeIds: activeIdsBefore,
    };
  } else if (action.type === 'call') {
    const paid = Math.min(me.chips, toCall);
    me.chips -= paid;
    me.currentBet += paid;
    me.totalCommitted += paid;
    me.actedThisRound = true;
    pot += paid;
    log = toCall === 0 ? `${me.name} がチェックしました` : `${me.name} がコール (${paid})`;
    recordedAction = {
      playerId: me.id,
      type: toCall === 0 ? 'check' : 'call',
      amount: paid,
      toCall,
      potBefore,
      activeIds: activeIdsBefore,
    };
  } else if (action.type === 'raise') {
    const hasOpponentWithChips = players.some(
      (p, idx) => idx !== state.turnIndex && !p.folded && !p.eliminated && p.chips > 0
    );
    if (!hasOpponentWithChips) {
      return { state, error: '相手全員がオールインのため追加レイズできません' };
    }
    const rawAdd = Number((action.payload as { amount?: number })?.amount ?? state.rules.ante);
    if (!Number.isFinite(rawAdd)) {
      return { state, error: '不正なベット額です' };
    }
    const add = Math.max(1, Math.floor(rawAdd));
    const totalPay = Math.min(me.chips, toCall + add);
    const actualAdd = Math.max(0, totalPay - toCall);
    me.chips -= totalPay;
    me.currentBet += totalPay;
    me.totalCommitted += totalPay;
    me.actedThisRound = true;
    pot += totalPay;

    if (me.currentBet > highestBet) {
      highestBet = me.currentBet;
      players.forEach((p, idx) => {
        if (idx !== state.turnIndex && !p.folded && !p.eliminated && p.chips > 0) {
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
    recordedAction = {
      playerId: me.id,
      type: 'raise',
      amount: actualAdd > 0 ? actualAdd : totalPay,
      toCall,
      potBefore,
      activeIds: activeIdsBefore,
    };
  } else {
    return { state, error: '不明なアクションです' };
  }

  return {
    state: advanceBetOrShowdown({
      ...state,
      players,
      pot,
      highestBet,
      roundActions: recordedAction
        ? [...(state.roundActions ?? []), recordedAction]
        : state.roundActions,
      lastLog: log,
    }),
  };
}

export function sanitizeIndianPokerState(
  state: IndianPokerInternalState,
  playerId: string
): IndianPokerClientState {
  const revealAll = state.subPhase === 'showdown' || state.phase === 'finished';
  const isParticipant = state.players.some((p) => p.id === playerId);

  return {
    rules: state.rules,
    myId: playerId,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      chips: p.chips,
      // インディアンポーカーの核心：betting中は自分のカードのみ null で隠し、非参加者には全員分を隠す
      card: revealAll ? p.card : !isParticipant || p.id === playerId ? null : p.card,
      currentBet: p.currentBet,
      folded: p.folded,
      eliminated: p.eliminated,
    })),
    pot: state.pot,
    highestBet: state.highestBet,
    round: state.round,
    dealerIndex: state.dealerIndex,
    turnPlayerId: state.players[state.turnIndex]?.id ?? '',
    subPhase: state.subPhase,
    roundWinnerId: state.roundWinnerId,
    phase: state.phase,
    lastLog: state.lastLog,
  };
}

function computeExactUnseenCardsForBot(state: IndianPokerInternalState, botIdx: number): Card[] {
  const publicCardIds = new Set<string>();
  state.players.forEach((p, idx) => {
    // 自分以外の全員のカード（フォールド済み含む）は額に表向き公開されているため正確に除外できる
    if (idx !== botIdx && p.card) {
      publicCardIds.add(p.card.id);
    }
  });
  return createDeck(0).filter((c) => !publicCardIds.has(c.id));
}

function computeBayesianWinProb(
  state: IndianPokerInternalState,
  botIdx: number,
  unseenCards: Card[],
  maxActiveOppScore: number
): { exactWinProb: number; posteriorWinProb: number } {
  if (unseenCards.length === 0) {
    return { exactWinProb: 0.5, posteriorWinProb: 0.5 };
  }

  const botId = state.players[botIdx].id;
  let exactWins = 0;
  for (const c of unseenCards) {
    if (indianPokerCardScore(c) > maxActiveOppScore) exactWins++;
  }
  const exactWinProb = exactWins / unseenCards.length;

  const actions = (state.roundActions ?? []).filter((a) => a.playerId !== botId);
  if (actions.length === 0) {
    return { exactWinProb, posteriorWinProb: exactWinProb };
  }

  // 各候補カード c を自分が持っていると仮定し、相手の公開アクションの尤度を乗算して事後分布を更新
  const weights = new Float64Array(unseenCards.length);
  weights.fill(1);

  const playerMap = new Map(state.players.map((p) => [p.id, p]));

  for (const act of actions) {
    // actor がこの時点で見ていた「自分(actor)とBot以外」のアクティブ相手最強スコア
    let otherMaxVisible = 0;
    for (const pid of act.activeIds) {
      if (pid === act.playerId || pid === botId) continue;
      const pl = playerMap.get(pid);
      if (pl?.card) {
        const sc = indianPokerCardScore(pl.card);
        if (sc > otherMaxVisible) otherMaxVisible = sc;
      }
    }

    const betRatio = act.amount / Math.max(1, act.potBefore);

    for (let i = 0; i < unseenCards.length; i++) {
      const botCandScore = indianPokerCardScore(unseenCards[i]);
      const maxVisibleToActor = Math.max(botCandScore, otherMaxVisible);
      // actor が見ている最強カードに対する actor の推定勝率 (2♣=21 .. A♠=144)
      const actorEstWin = Math.max(0.02, Math.min(0.98, (144 - maxVisibleToActor) / 123));

      let likelihood = 1.0;
      if (act.type === 'raise') {
        const power = betRatio >= 0.5 ? 1.85 : 1.35;
        likelihood = 0.14 + 1.55 * Math.pow(actorEstWin, power);
      } else if (act.type === 'call') {
        likelihood = 0.28 + 1.05 * actorEstWin;
      } else if (act.type === 'fold') {
        likelihood = 0.18 + 1.45 * (1 - actorEstWin);
      } else {
        // check
        likelihood = 0.52 + 0.68 * (1 - actorEstWin);
      }
      weights[i] *= likelihood;
    }
  }

  let totalWeight = 0;
  let winWeight = 0;
  for (let i = 0; i < unseenCards.length; i++) {
    totalWeight += weights[i];
    if (indianPokerCardScore(unseenCards[i]) > maxActiveOppScore) {
      winWeight += weights[i];
    }
  }

  const rawPost = totalWeight > 0 ? winWeight / totalWeight : exactWinProb;
  // ブラフ対策として事前組み合わせ確率を少量ブレンドし過信を防ぐ
  const posteriorWinProb = 0.82 * rawPost + 0.18 * exactWinProb;
  return { exactWinProb, posteriorWinProb };
}

export function computeIndianPokerBotAction(
  state: IndianPokerInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing' || state.subPhase !== 'betting') return null;
  const bot = state.players[state.turnIndex];
  if (!bot || !bot.isBot) return null;

  const ante = Math.max(1, state.rules.ante);
  const toCall = Math.max(0, state.highestBet - bot.currentBet);

  // Botも自分のカードは一切見ず、他プレイヤーの公開カードだけから判断する
  const activeOpponents = state.players.filter(
    (p, idx) => idx !== state.turnIndex && !p.folded && !p.eliminated && p.card !== null
  );

  if (activeOpponents.length === 0 || bot.chips === 0) {
    return toCall === 0 ? { type: 'check' } : { type: 'call' };
  }

  let maxOppScore = 0;
  let maxOppChips = 0;
  for (const opp of activeOpponents) {
    if (opp.card) {
      const sc = indianPokerCardScore(opp.card);
      if (sc > maxOppScore) maxOppScore = sc;
    }
    if (opp.chips > maxOppChips) maxOppChips = opp.chips;
  }

  const maxOppRank = Math.floor(maxOppScore / 10); // 2..14
  const maxRaise = Math.max(0, bot.chips - toCall);
  const canRaise =
    maxRaise >= ante &&
    state.players.some(
      (p, idx) => idx !== state.turnIndex && !p.folded && !p.eliminated && p.chips > 0
    );

  // normal: ざっくりランク推定＋ランダム誤差、ブラフ控えめ、緩めのコール
  if (difficulty === 'normal') {
    const roughBase = (14 - maxOppRank) / 13;
    const noisyProb = Math.max(0.04, Math.min(0.96, roughBase + (Math.random() - 0.5) * 0.28));

    if (toCall === 0) {
      if (noisyProb >= 0.58 && canRaise && Math.random() < 0.6) {
        return { type: 'raise', payload: { amount: Math.min(maxRaise, ante) } };
      }
      if (noisyProb < 0.22 && canRaise && Math.random() < 0.06) {
        return { type: 'raise', payload: { amount: Math.min(maxRaise, ante) } };
      }
      return { type: 'check' };
    }

    const potOdds = toCall / Math.max(1, state.pot + toCall);
    if (noisyProb >= 0.78 && canRaise && state.highestBet < ante * 3 && Math.random() < 0.35) {
      return { type: 'raise', payload: { amount: Math.min(maxRaise, ante) } };
    }
    if (noisyProb + 0.16 >= potOdds) {
      return { type: 'call' };
    }
    if (toCall <= ante && Math.random() < 0.42) {
      return { type: 'call' };
    }
    return { type: 'fold' };
  }

  // strong / strongest 共通：フォールド済みを含む全公開札を除外した厳密な52枚組み合わせ確率
  const unseenCards = computeExactUnseenCardsForBot(state, state.turnIndex);

  if (difficulty === 'strong') {
    let wins = 0;
    for (const c of unseenCards) {
      if (indianPokerCardScore(c) > maxOppScore) wins++;
    }
    const exactWinProb = unseenCards.length > 0 ? wins / unseenCards.length : 0.5;

    if (toCall === 0) {
      if (exactWinProb >= 0.56 && canRaise && Math.random() < 0.8) {
        const mult = exactWinProb >= 0.78 ? 2 : 1;
        return { type: 'raise', payload: { amount: Math.min(maxRaise, ante * mult) } };
      }
      if (exactWinProb < 0.25 && canRaise && Math.random() < 0.12) {
        return { type: 'raise', payload: { amount: Math.min(maxRaise, ante) } };
      }
      return { type: 'check' };
    }

    const potOdds = toCall / Math.max(1, state.pot + toCall);
    if (
      exactWinProb >= 0.74 &&
      canRaise &&
      state.highestBet < ante * 4 &&
      Math.random() < 0.55
    ) {
      return { type: 'raise', payload: { amount: Math.min(maxRaise, ante) } };
    }
    if (exactWinProb >= potOdds + 0.02) {
      return { type: 'call' };
    }
    return { type: 'fold' };
  }

  // strongest: 厳密組み合わせ勝率＋相手アクションからのベイズ事後推論＋混合戦略ブラフ＋スタック考慮サイジング
  const { posteriorWinProb } = computeBayesianWinProb(
    state,
    state.turnIndex,
    unseenCards,
    maxOppScore
  );
  const effStack = Math.min(maxRaise, Math.max(ante, maxOppChips));
  const isHeadsUp = activeOpponents.length === 1;
  const oppChecked = (state.roundActions ?? []).some(
    (a) => a.playerId !== bot.id && a.type === 'check'
  );

  const sizeBet = (potFraction: number, minMult: number, maxMult: number): number => {
    const raw = Math.round(state.pot * potFraction);
    const clamped = Math.max(ante * minMult, Math.min(ante * maxMult, raw));
    return Math.max(1, Math.min(maxRaise, Math.min(effStack, clamped)));
  };

  if (toCall === 0) {
    if (canRaise) {
      // 超強エクイティ：ポット比例の強気バリューベット
      if (posteriorWinProb >= 0.78) {
        const amt = sizeBet(0.75, 2, 3);
        return { type: 'raise', payload: { amount: amt } };
      }
      // 堅実バリューベット
      if (posteriorWinProb >= 0.58) {
        const amt = sizeBet(0.5, 1, 2);
        return { type: 'raise', payload: { amount: amt } };
      }
      // 薄いバリュー（混合戦略でチェックレンジも保護）
      if (posteriorWinProb >= 0.51 && Math.random() < 0.55) {
        return { type: 'raise', payload: { amount: Math.min(maxRaise, ante) } };
      }
      // 中〜高札（9..Q）を持つ相手に対する混合戦略ブラフ（相手は自分の札が見えないためプレッシャーが効く）
      if (
        maxOppRank >= 9 &&
        maxOppRank <= 12 &&
        posteriorWinProb < 0.44 &&
        bot.chips >= ante * 4
      ) {
        const bluffFreq = isHeadsUp ? 0.26 : 0.12;
        if (Math.random() < bluffFreq) {
          const amt = sizeBet(0.6, 1, 2);
          return { type: 'raise', payload: { amount: amt } };
        }
      }
      // 相手がチェックで弱気を見せた時のみ稀にK/Aへポラライズドブラフ
      if (
        isHeadsUp &&
        oppChecked &&
        maxOppRank >= 13 &&
        bot.chips >= ante * 5 &&
        Math.random() < 0.1
      ) {
        const amt = sizeBet(0.65, 1, 2);
        return { type: 'raise', payload: { amount: amt } };
      }
    }
    return { type: 'check' };
  }

  // ベット・レイズに直面
  const potOdds = toCall / Math.max(1, state.pot + toCall);
  // スタック状況に応じたリスク調整（大勝負時はややタイト、ショートスタック時はややワイド）
  const riskAdj =
    bot.chips <= ante * 2
      ? -0.04
      : toCall >= bot.chips * 0.6
      ? 0.03
      : 0.01;

  // バリューリレイズ
  const valueReraiseThreshold = isHeadsUp ? 0.70 : 0.76;
  if (
    posteriorWinProb >= valueReraiseThreshold &&
    canRaise &&
    state.highestBet < ante * 6
  ) {
    const amt = sizeBet(0.55, 1, 3);
    return { type: 'raise', payload: { amount: amt } };
  }

  // ヘッズアップ限定・低頻度ブラフリレイズ（中〜高札の相手を降ろす）
  if (
    isHeadsUp &&
    canRaise &&
    toCall <= ante * 2 &&
    state.highestBet < ante * 3 &&
    maxOppRank >= 9 &&
    maxOppRank <= 12 &&
    bot.chips >= ante * 6 &&
    posteriorWinProb < 0.35 &&
    Math.random() < 0.08
  ) {
    return { type: 'raise', payload: { amount: Math.min(maxRaise, ante * 2) } };
  }

  if (posteriorWinProb >= potOdds + riskAdj) {
    return { type: 'call' };
  }

  return { type: 'fold' };
}
