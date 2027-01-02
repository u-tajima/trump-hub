import type { CpuDifficulty, LiarsDiceRules, PlayerInfo } from '../types/game';

export interface LiarsDiceBid {
  quantity: number;
  face: number; // 1..6
}

export interface LiarsDicePlayerState {
  id: string;
  name: string;
  isBot: boolean;
  diceCount: number; // remaining dice for next round (0 = eliminated)
  dice: number[]; // dice rolled for the current round (hidden for others during 'bidding')
  eliminated: boolean;
}

export interface LiarsDiceRevealInfo {
  challengerId: string;
  challengerName: string;
  bidderId: string;
  bidderName: string;
  bid: LiarsDiceBid;
  actualCount: number;
  challengeSucceeded: boolean;
  loserId: string;
  loserName: string;
  loserEliminated: boolean;
}

export interface LiarsDiceInternalState {
  rules: LiarsDiceRules;
  players: LiarsDicePlayerState[];
  round: number;
  subPhase: 'bidding' | 'reveal';
  turnIndex: number;
  currentBid: LiarsDiceBid | null;
  lastBidderIndex: number | null;
  revealInfo: LiarsDiceRevealInfo | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
  roundBids?: { playerIndex: number; bid: LiarsDiceBid }[]; // このラウンドの公開宣言履歴
}

export interface LiarsDiceClientState extends LiarsDiceInternalState {
  myId: string;
}

function rollDice(count: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < count; i++) {
    result.push(Math.floor(Math.random() * 6) + 1);
  }
  return result.sort((a, b) => a - b);
}

export function isDieMatchingFace(die: number, targetFace: number, onesWild: boolean): boolean {
  if (die === targetFace) return true;
  if (onesWild && targetFace !== 1 && die === 1) return true;
  return false;
}

export function countMatchingDice(
  players: LiarsDicePlayerState[],
  targetFace: number,
  onesWild: boolean
): number {
  let total = 0;
  for (const p of players) {
    for (const d of p.dice) {
      if (isDieMatchingFace(d, targetFace, onesWild)) {
        total += 1;
      }
    }
  }
  return total;
}

export function getTotalActiveDice(players: LiarsDicePlayerState[]): number {
  return players.reduce((acc, p) => acc + p.diceCount, 0);
}

export function isValidNextBid(
  currentBid: LiarsDiceBid | null,
  nextBid: LiarsDiceBid,
  maxQuantity: number
): boolean {
  if (!Number.isInteger(nextBid.quantity) || !Number.isInteger(nextBid.face)) return false;
  if (nextBid.face < 1 || nextBid.face > 6) return false;
  if (nextBid.quantity < 1 || nextBid.quantity > Math.max(1, maxQuantity)) return false;
  if (!currentBid) return true;
  if (nextBid.quantity > currentBid.quantity) return true;
  if (nextBid.quantity === currentBid.quantity && nextBid.face > currentBid.face) return true;
  return false;
}

function findNextAliveIndex(players: LiarsDicePlayerState[], fromIndex: number): number {
  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIndex + step) % n;
    if (!players[idx].eliminated && players[idx].diceCount > 0) {
      return idx;
    }
  }
  return fromIndex;
}

export function initLiarsDice(
  playersInfo: PlayerInfo[],
  rules: LiarsDiceRules
): LiarsDiceInternalState {
  const players: LiarsDicePlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    diceCount: rules.startDice,
    dice: rollDice(rules.startDice),
    eliminated: false,
  }));

  return {
    rules,
    players,
    round: 1,
    subPhase: 'bidding',
    turnIndex: 0,
    currentBid: null,
    lastBidderIndex: null,
    revealInfo: null,
    winnerId: null,
    phase: 'playing',
    lastLog: `第1ラウンド開始！ ${players[0]?.name ?? ''} から宣言してください`,
    roundBids: [],
  };
}

export function applyLiarsDiceAction(
  state: LiarsDiceInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: LiarsDiceInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }

  if (action.type === 'nextRound') {
    if (state.subPhase !== 'reveal') {
      return { state, error: '現在は次のラウンドへ進めません' };
    }
    const alivePlayers = state.players.filter((p) => !p.eliminated && p.diceCount > 0);
    if (alivePlayers.length <= 1) {
      const winner = alivePlayers[0] ?? state.players[0];
      return {
        state: {
          ...state,
          winnerId: winner?.id ?? null,
          phase: 'finished',
          lastLog: `決着！ 勝者: ${winner?.name ?? ''}`,
        },
      };
    }

    const loserIdx = state.revealInfo
      ? state.players.findIndex((p) => p.id === state.revealInfo!.loserId)
      : state.turnIndex;

    const nextStarter =
      loserIdx >= 0 && !state.players[loserIdx].eliminated && state.players[loserIdx].diceCount > 0
        ? loserIdx
        : findNextAliveIndex(state.players, Math.max(0, loserIdx));

    const nextPlayers = state.players.map((p) => ({
      ...p,
      dice: p.eliminated || p.diceCount <= 0 ? [] : rollDice(p.diceCount),
    }));

    const nextRound = state.round + 1;
    return {
      state: {
        ...state,
        players: nextPlayers,
        round: nextRound,
        subPhase: 'bidding',
        turnIndex: nextStarter,
        currentBid: null,
        lastBidderIndex: null,
        revealInfo: null,
        lastLog: `第${nextRound}ラウンド開始！ ${nextPlayers[nextStarter].name} から宣言`,
        roundBids: [],
      },
    };
  }

  if (state.subPhase !== 'bidding') {
    return { state, error: '結果確認中です。「次のラウンドへ」を押してください' };
  }

  const current = state.players[state.turnIndex];
  if (!current || current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }

  if (action.type === 'bid') {
    const payload = action.payload as { quantity?: number; face?: number } | undefined;
    const quantity = payload?.quantity;
    const face = payload?.face;
    if (typeof quantity !== 'number' || typeof face !== 'number') {
      return { state, error: '宣言の内容が不正です' };
    }

    const totalDice = getTotalActiveDice(state.players);
    const nextBid: LiarsDiceBid = { quantity, face };
    if (!isValidNextBid(state.currentBid, nextBid, totalDice)) {
      return { state, error: '現在の宣言より強い宣言をしてください' };
    }

    const nextTurnIndex = findNextAliveIndex(state.players, state.turnIndex);
    const nextPlayer = state.players[nextTurnIndex];

    const nextRoundBids = [
      ...(state.roundBids ?? []),
      { playerIndex: state.turnIndex, bid: nextBid },
    ];

    return {
      state: {
        ...state,
        currentBid: nextBid,
        lastBidderIndex: state.turnIndex,
        turnIndex: nextTurnIndex,
        roundBids: nextRoundBids,
        lastLog: `${current.name} の宣言: 「${face}の目が ${quantity}個以上」 → 次は ${nextPlayer.name}`,
      },
    };
  }

  if (action.type === 'challenge') {
    if (!state.currentBid || state.lastBidderIndex === null) {
      return { state, error: '最初のプレイヤーはダウトできません' };
    }

    const bidder = state.players[state.lastBidderIndex];
    const bid = state.currentBid;
    const actualCount = countMatchingDice(state.players, bid.face, state.rules.onesWild);
    const challengeSucceeded = actualCount < bid.quantity;
    const loserIndex = challengeSucceeded ? state.lastBidderIndex : state.turnIndex;

    const nextPlayers = state.players.map((p, idx) => {
      if (idx !== loserIndex) return p;
      const nextCount = Math.max(0, p.diceCount - 1);
      return {
        ...p,
        diceCount: nextCount,
        eliminated: nextCount <= 0,
      };
    });

    const loser = nextPlayers[loserIndex];
    const revealInfo: LiarsDiceRevealInfo = {
      challengerId: current.id,
      challengerName: current.name,
      bidderId: bidder.id,
      bidderName: bidder.name,
      bid,
      actualCount,
      challengeSucceeded,
      loserId: loser.id,
      loserName: loser.name,
      loserEliminated: loser.eliminated,
    };

    const resultText = challengeSucceeded
      ? `ダウト成功！ 実際は ${actualCount}個 → ${loser.name} がダイス-1${loser.eliminated ? '（脱落）' : ''}`
      : `ダウト失敗！ 実際は ${actualCount}個 → ${loser.name} がダイス-1${loser.eliminated ? '（脱落）' : ''}`;

    return {
      state: {
        ...state,
        players: nextPlayers,
        subPhase: 'reveal',
        revealInfo,
        lastLog: `${current.name} がダウト！ ${resultText}`,
      },
    };
  }

  return { state, error: '不明なアクションです' };
}

function binomialTailProb(n: number, k: number, p: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  let prob = 0;
  let comb = 1;
  for (let i = 0; i <= n; i++) {
    if (i > 0) {
      comb = (comb * (n - i + 1)) / i;
    }
    if (i >= k) {
      prob += comb * Math.pow(p, i) * Math.pow(1 - p, n - i);
    }
  }
  return prob;
}

function binomialPMF(n: number, p: number): number[] {
  const dist = new Array<number>(n + 1).fill(0);
  if (n <= 0) {
    dist[0] = 1;
    return dist;
  }
  let comb = 1;
  for (let k = 0; k <= n; k++) {
    if (k > 0) comb = (comb * (n - k + 1)) / k;
    dist[k] = comb * Math.pow(p, k) * Math.pow(1 - p, n - k);
  }
  return dist;
}

function convolveDist(a: number[], b: number[]): number[] {
  const out = new Array<number>(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    const ai = a[i];
    if (ai === 0) continue;
    for (let j = 0; j < b.length; j++) {
      out[i + j] += ai * b[j];
    }
  }
  return out;
}

/**
 * 公開宣言履歴に基づくベイズ推論で、指定した目(targetFace)の「未知ダイス合計個数」の事後分布を算出する。
 * 他プレイヤーの隠されたダイスを一切見ず、公開情報（diceCountと宣言履歴）のみを使用する。
 */
function buildBayesianUnknownDist(
  state: LiarsDiceInternalState,
  botIndex: number,
  targetFace: number
): number[] {
  const totalDice = getTotalActiveDice(state.players);
  const onesWild = state.rules.onesWild;
  const baseP = onesWild && targetFace !== 1 ? 2 / 6 : 1 / 6;

  // 各他プレイヤーの最新宣言を取得（roundBidsが無い場合はlastBidderIndex/currentBidを使用）
  const latestBidByPlayer = new Map<number, LiarsDiceBid>();
  if (state.roundBids && state.roundBids.length > 0) {
    for (const entry of state.roundBids) {
      if (entry.playerIndex !== botIndex) {
        latestBidByPlayer.set(entry.playerIndex, entry.bid);
      }
    }
  } else if (state.currentBid && state.lastBidderIndex !== null && state.lastBidderIndex !== botIndex) {
    latestBidByPlayer.set(state.lastBidderIndex, state.currentBid);
  }

  let dist = [1];
  let plainUnknownDice = 0;

  for (let idx = 0; idx < state.players.length; idx++) {
    if (idx === botIndex) continue;
    const p = state.players[idx];
    if (p.eliminated || p.diceCount <= 0) continue;

    const oppBid = latestBidByPlayer.get(idx);
    if (!oppBid) {
      plainUnknownDice += p.diceCount;
      continue;
    }

    const n = p.diceCount;
    const prior = binomialPMF(n, baseP);

    if (oppBid.face === targetFace) {
      // 相手がこの目を宣言した → 宣言を支える個数を持っている事後確率が高い（ブラフ率 ~14% を下限に設定）
      const othersExp = Math.max(0, totalDice - n) * baseP;
      const posterior = new Array<number>(n + 1).fill(0);
      let norm = 0;
      const bluffFloor = 0.14;
      for (let x = 0; x <= n; x++) {
        // 相手視点で x + othersExp が oppBid.quantity に近い／上回るほど宣言尤度が高い
        const margin = x + othersExp - oppBid.quantity + 0.55;
        const sigmoid = 1 / (1 + Math.exp(-1.35 * margin));
        // 0個持ちでのブラフはさらに稀なので弱く抑える
        const zeroPenalty = x === 0 ? 0.55 : 1.0;
        const likelihood = (bluffFloor + (1 - bluffFloor) * sigmoid) * zeroPenalty;
        posterior[x] = prior[x] * likelihood;
        norm += posterior[x];
      }
      if (norm > 0) {
        for (let x = 0; x <= n; x++) posterior[x] /= norm;
        dist = convolveDist(dist, posterior);
      } else {
        plainUnknownDice += n;
      }
    } else {
      // 相手が別の目を宣言した → その目が1〜2個占めている可能性分だけ targetFace の確率が僅かに低下
      // （ただしワイルドON時は1の目が両方に効くため低下幅を小さく抑える）
      const shiftFactor = onesWild && targetFace !== 1 && oppBid.face !== 1 ? 0.91 : 0.85;
      const adjP = Math.max(0.05, Math.min(0.95, baseP * shiftFactor));
      dist = convolveDist(dist, binomialPMF(n, adjP));
    }
  }

  if (plainUnknownDice > 0) {
    dist = convolveDist(dist, binomialPMF(plainUnknownDice, baseP));
  }

  return dist;
}

function tailProbFromDist(dist: number[], needed: number): number {
  if (needed <= 0) return 1;
  if (needed >= dist.length) return 0;
  let sum = 0;
  for (let i = needed; i < dist.length; i++) {
    sum += dist[i];
  }
  return Math.max(0, Math.min(1, sum));
}

export function computeLiarsDiceBotAction(
  state: LiarsDiceInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  if (state.subPhase !== 'bidding') return null;

  const bot = state.players[state.turnIndex];
  if (!bot || bot.eliminated) return null;

  const totalDice = getTotalActiveDice(state.players);
  const unknownDice = Math.max(0, totalDice - bot.dice.length);
  const onesWild = state.rules.onesWild;

  const myMatches = (face: number) =>
    bot.dice.filter((d) => isDieMatchingFace(d, face, onesWild)).length;

  const dieProb = (face: number) => (onesWild && face !== 1 ? 2 / 6 : 1 / 6);

  const bidProb = (qty: number, face: number) => {
    const needed = qty - myMatches(face);
    return binomialTailProb(unknownDice, needed, dieProb(face));
  };

  // === NORMAL: ノイズ付き二項確率（±0.14チャレンジ閾値、±0.15レイズ評価）＆緩い初手 ===
  if (difficulty === 'normal') {
    if (!state.currentBid) {
      const candidateFaces = onesWild ? [2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6];
      let bestFace = candidateFaces[0];
      let bestScore = -1;
      for (const f of candidateFaces) {
        const score = myMatches(f) + Math.random() * 1.4;
        if (score > bestScore) {
          bestScore = score;
          bestFace = f;
        }
      }
      const expected = myMatches(bestFace) + unknownDice * dieProb(bestFace);
      const looseMult = 0.65 + Math.random() * 0.4;
      const qty = Math.max(1, Math.min(totalDice, Math.round(expected * looseMult) || 1));
      return { type: 'bid', payload: { quantity: qty, face: bestFace } };
    }

    const cur = state.currentBid;
    if (cur.quantity >= totalDice && cur.face === 6) {
      return { type: 'challenge' };
    }

    const currentSuccessProb = bidProb(cur.quantity, cur.face);
    const challengeThreshold = 0.28 + (Math.random() - 0.5) * 0.28; // ±0.14
    if (currentSuccessProb < challengeThreshold) {
      return { type: 'challenge' };
    }

    let bestRaise: LiarsDiceBid | null = null;
    let bestRaiseScore = -1;
    let bestRaiseRawProb = -1;

    for (let f = cur.face + 1; f <= 6; f++) {
      const p = bidProb(cur.quantity, f);
      const noisy = p + (Math.random() - 0.5) * 0.30; // ±0.15
      if (noisy > bestRaiseScore) {
        bestRaiseScore = noisy;
        bestRaiseRawProb = p;
        bestRaise = { quantity: cur.quantity, face: f };
      }
    }
    if (cur.quantity + 1 <= totalDice) {
      const faces = onesWild ? [2, 3, 4, 5, 6, 1] : [1, 2, 3, 4, 5, 6];
      for (const f of faces) {
        const p = bidProb(cur.quantity + 1, f);
        const noisy = p + (Math.random() - 0.5) * 0.30;
        if (noisy > bestRaiseScore) {
          bestRaiseScore = noisy;
          bestRaiseRawProb = p;
          bestRaise = { quantity: cur.quantity + 1, face: f };
        }
      }
    }

    if (!bestRaise || (bestRaiseRawProb < 0.18 && currentSuccessProb < 0.45)) {
      return { type: 'challenge' };
    }
    return { type: 'bid', payload: bestRaise };
  }

  // === STRONGEST: ベイズ推論 + 直接勝率期待値比較 + 生存/脱落リスク重み + 計算ブラフ ===
  if (difficulty === 'strongest') {
    const alivePlayers = state.players.filter((p) => !p.eliminated && p.diceCount > 0);
    const nextIdx = findNextAliveIndex(state.players, state.turnIndex);
    const nextPlayer = state.players[nextIdx];
    const lastBidder =
      state.lastBidderIndex !== null ? state.players[state.lastBidderIndex] : null;
    const iAmOnLastDie = bot.diceCount === 1;
    const bidderOnLastDie = lastBidder !== null && lastBidder.diceCount === 1;

    // 公開宣言履歴から各目(1..6)の事後分布を事前計算
    const postDistByFace: number[][] = [[]];
    for (let f = 1; f <= 6; f++) {
      postDistByFace[f] = buildBayesianUnknownDist(state, state.turnIndex, f);
    }
    const postBidProb = (qty: number, face: number) =>
      tailProbFromDist(postDistByFace[face], qty - myMatches(face));

    // 初手宣言：手札最頻出＋稀に計算混合ブラフ（約9%、残りダイス1個時はブラフ封印）
    if (!state.currentBid) {
      const candidateFaces = onesWild ? [2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6];
      const shouldMixedBluff = !iAmOnLastDie && unknownDice >= 5 && Math.random() < 0.09;

      if (shouldMixedBluff) {
        // 手持ちが少ない目を控えめな個数で宣言して相手を攪乱
        const lowFaces = [...candidateFaces].sort((a, b) => myMatches(a) - myMatches(b));
        const bluffFace = lowFaces[0];
        const qty = Math.max(
          1,
          Math.min(totalDice, Math.floor(unknownDice * dieProb(bluffFace) + 0.5) || 1)
        );
        return { type: 'bid', payload: { quantity: qty, face: bluffFace } };
      }

      let bestFace = candidateFaces[0];
      let bestMetric = -Infinity;
      for (const f of candidateFaces) {
        const m = myMatches(f);
        // 同じ個数なら低い目を優先して次巡の余地を残す
        const metric = m - f * 0.04;
        if (metric > bestMetric) {
          bestMetric = metric;
          bestFace = f;
        }
      }
      // 初手は安全かつプレッシャーをかける高確率ライン（~72%〜80%成功域）に設定
      const expected = myMatches(bestFace) + unknownDice * dieProb(bestFace);
      let qty = Math.max(1, Math.min(totalDice, Math.floor(expected * 0.85) || 1));
      while (qty > 1 && postBidProb(qty, bestFace) < 0.68) {
        qty--;
      }
      return { type: 'bid', payload: { quantity: qty, face: bestFace } };
    }

    const cur = state.currentBid;
    if (cur.quantity >= totalDice && cur.face === 6) {
      return { type: 'challenge' };
    }

    // 1. ダウト（チャレンジ）した時の期待勝率（ベイズ事後確率）
    const pCurSucceeds = postBidProb(cur.quantity, cur.face);
    let challengeWinRate = 1 - pCurSucceeds;

    // 生存・脱落リスクの重み付け：
    // 相手が残り1ダイスならダウト成功で即脱落させられるため価値が高い
    if (bidderOnLastDie) {
      const elimBonus = alivePlayers.length === 2 ? 0.05 : 0.08;
      challengeWinRate = Math.min(0.99, challengeWinRate + elimBonus);
    }

    // 2. 全有力レイズ候補の期待勝率を算出して直接比較
    const candidates: LiarsDiceBid[] = [];
    for (let f = cur.face + 1; f <= 6; f++) {
      candidates.push({ quantity: cur.quantity, face: f });
    }
    if (cur.quantity + 1 <= totalDice) {
      for (let f = 1; f <= 6; f++) {
        candidates.push({ quantity: cur.quantity + 1, face: f });
      }
    }

    let bestRaise: LiarsDiceBid | null = null;
    let bestRaiseEV = -1;
    let bestRaiseTrueProb = 0;

    const nextDice = nextPlayer ? nextPlayer.diceCount : 2;
    const nextOtherDice = Math.max(0, totalDice - nextDice);

    for (const cand of candidates) {
      const pTrue = postBidProb(cand.quantity, cand.face);
      const pFace = dieProb(cand.face);

      // 次プレイヤーがダウトしてくる確率を推定（次プレイヤー視点での素朴な成立確率が低いほどダウトされやすい）
      const nextExpSelf = nextDice * pFace;
      const nextPerceivedProb = binomialTailProb(
        nextOtherDice,
        Math.max(0, Math.round(cand.quantity - nextExpSelf)),
        pFace
      );
      let pNextChallenges = Math.max(0.08, Math.min(0.92, 1 - nextPerceivedProb * 1.15));
      if (nextDice === 1) {
        // 残り1ダイスの次プレイヤーは追い詰められるとダウトを選びやすい
        pNextChallenges = Math.min(0.95, pNextChallenges + 0.08);
      }

      // レイズ時の期待勝率：
      // - 次プレイヤーがダウトしたら pTrue で勝利
      // - 次プレイヤーがさらにレイズしたらリスクが先に移る（多人数ほど有利、ヘッズアップでは再び回ってくるため控えめ）
      const passOnSurvival =
        alivePlayers.length === 2
          ? 0.42 + 0.48 * pTrue
          : 0.62 + 0.32 * pTrue;
      let ev = pNextChallenges * pTrue + (1 - pNextChallenges) * passOnSurvival;

      // 自分の最後の1ダイスでは低確率の綱渡りレイズを避ける
      if (iAmOnLastDie && pTrue < 0.35) {
        ev -= 0.07;
      }

      // 同等EVなら余地を残す小さい数字・小さい個数を微優遇
      const roomTieBreak =
        (cand.quantity === cur.quantity ? 0.015 : 0) - cand.face * 0.003;
      const score = ev + roomTieBreak;

      if (score > bestRaiseEV) {
        bestRaiseEV = score;
        bestRaiseTrueProb = pTrue;
        bestRaise = cand;
      }
    }

    // 3. 計算された混合戦略ブラフ（ダウトが僅差で優位な場面で ~8% だけ強気レイズを混ぜる）
    if (
      bestRaise &&
      !iAmOnLastDie &&
      !bidderOnLastDie &&
      challengeWinRate < 0.66 &&
      bestRaiseEV >= challengeWinRate - 0.06 &&
      bestRaiseTrueProb >= 0.20 &&
      Math.random() < 0.08
    ) {
      return { type: 'bid', payload: bestRaise };
    }

    // 4. 期待勝率の直接比較：ダウト期待勝率が最善レイズ期待勝率を上回るならダウト
    if (!bestRaise || challengeWinRate >= bestRaiseEV) {
      return { type: 'challenge' };
    }

    return { type: 'bid', payload: bestRaise };
  }

  // === STRONG: 規律ある二項分布（低ノイズ）・タイトな刻みレイズ・1ダイス相手警戒 ===
  const anyOppOneDie = state.players.some(
    (p, idx) => idx !== state.turnIndex && !p.eliminated && p.diceCount === 1
  );

  if (!state.currentBid) {
    const candidateFaces = onesWild ? [2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6];
    let bestFace = candidateFaces[0];
    let bestScore = -1;
    for (const f of candidateFaces) {
      const score = myMatches(f) - f * 0.03 + Math.random() * 0.15;
      if (score > bestScore) {
        bestScore = score;
        bestFace = f;
      }
    }
    const expected = myMatches(bestFace) + unknownDice * dieProb(bestFace);
    const qty = Math.max(1, Math.min(totalDice, Math.floor(expected * 0.82) || 1));
    return { type: 'bid', payload: { quantity: qty, face: bestFace } };
  }

  const cur = state.currentBid;
  if (cur.quantity >= totalDice && cur.face === 6) {
    return { type: 'challenge' };
  }

  const currentSuccessProb = bidProb(cur.quantity, cur.face);
  const baseThreshold = anyOppOneDie ? 0.31 : 0.28;
  const challengeThreshold = baseThreshold + (Math.random() - 0.5) * 0.06; // ±0.03 low noise

  if (currentSuccessProb < challengeThreshold) {
    return { type: 'challenge' };
  }

  let bestRaise: LiarsDiceBid | null = null;
  let bestRaiseScore = -1;
  let bestRaiseProb = -1;

  for (let f = cur.face + 1; f <= 6; f++) {
    const p = bidProb(cur.quantity, f);
    const adjusted = p + 0.015 - f * 0.004; // 同数でのタイトな刻みを微優先
    if (adjusted > bestRaiseScore) {
      bestRaiseScore = adjusted;
      bestRaiseProb = p;
      bestRaise = { quantity: cur.quantity, face: f };
    }
  }

  if (cur.quantity + 1 <= totalDice) {
    const faces = onesWild ? [2, 3, 4, 5, 6, 1] : [1, 2, 3, 4, 5, 6];
    for (const f of faces) {
      const p = bidProb(cur.quantity + 1, f);
      const adjusted = p - f * 0.005;
      if (adjusted > bestRaiseScore) {
        bestRaiseScore = adjusted;
        bestRaiseProb = p;
        bestRaise = { quantity: cur.quantity + 1, face: f };
      }
    }
  }

  const minRaiseProb = anyOppOneDie ? 0.27 : 0.23;
  if (!bestRaise || (bestRaiseProb < minRaiseProb && currentSuccessProb < 0.48)) {
    return { type: 'challenge' };
  }

  return { type: 'bid', payload: bestRaise };
}

export function sanitizeLiarsDiceState(
  state: LiarsDiceInternalState,
  playerId: string
): LiarsDiceClientState {
  const hideOthers = state.phase === 'playing' && state.subPhase === 'bidding';
  const players = state.players.map((p) => {
    if (!hideOthers || p.id === playerId) {
      return { ...p, dice: [...p.dice] };
    }
    return { ...p, dice: [] };
  });

  return {
    ...state,
    players,
    myId: playerId,
  };
}
