import type { CpuDifficulty, PlayerInfo, YachtRules } from '../types/game';

export type YachtCategory =
  | 'ones'
  | 'twos'
  | 'threes'
  | 'fours'
  | 'fives'
  | 'sixes'
  | 'choice'
  | 'fourOfAKind'
  | 'fullHouse'
  | 'smallStraight'
  | 'largeStraight'
  | 'yacht';

export const YACHT_UPPER_CATEGORIES: YachtCategory[] = [
  'ones',
  'twos',
  'threes',
  'fours',
  'fives',
  'sixes',
];

export const YACHT_LOWER_CATEGORIES: YachtCategory[] = [
  'choice',
  'fourOfAKind',
  'fullHouse',
  'smallStraight',
  'largeStraight',
  'yacht',
];

export const YACHT_CATEGORIES: YachtCategory[] = [
  ...YACHT_UPPER_CATEGORIES,
  ...YACHT_LOWER_CATEGORIES,
];

export const YACHT_CATEGORY_LABELS: Record<YachtCategory, string> = {
  ones: 'エース (1)',
  twos: 'デュース (2)',
  threes: 'トレイ (3)',
  fours: 'フォー (4)',
  fives: 'ファイブ (5)',
  sixes: 'シックス (6)',
  choice: 'チョイス',
  fourOfAKind: 'フォーダイス',
  fullHouse: 'フルハウス',
  smallStraight: 'Sストレート',
  largeStraight: 'Lストレート',
  yacht: 'ヨット',
};

export const YACHT_UPPER_BONUS_POINTS = 35;

export interface YachtPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  scores: Partial<Record<YachtCategory, number>>;
  upperSum: number;
  bonus: number;
  total: number;
}

export interface YachtLastScored {
  playerId: string;
  category: YachtCategory;
  score: number;
}

export interface YachtInternalState {
  rules: YachtRules;
  players: YachtPlayerState[];
  round: number; // 1..12
  turnIndex: number;
  dice: number[]; // length 5, values 1..6
  held: boolean[]; // length 5
  rollsUsed: number; // 0..3
  rollSeq: number;
  lastScored: YachtLastScored | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface YachtClientState extends YachtInternalState {
  myId: string;
}

function rollDie(): number {
  return Math.floor(Math.random() * 6) + 1;
}

function getFaceCounts(dice: number[]): number[] {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const d of dice) {
    if (d >= 1 && d <= 6) counts[d] += 1;
  }
  return counts;
}

export function evaluateYachtCategory(dice: number[], category: YachtCategory): number {
  const counts = getFaceCounts(dice);
  const sum = dice.reduce((acc, d) => acc + d, 0);

  switch (category) {
    case 'ones':
      return counts[1] * 1;
    case 'twos':
      return counts[2] * 2;
    case 'threes':
      return counts[3] * 3;
    case 'fours':
      return counts[4] * 4;
    case 'fives':
      return counts[5] * 5;
    case 'sixes':
      return counts[6] * 6;
    case 'choice':
      return sum;
    case 'fourOfAKind': {
      for (let f = 1; f <= 6; f++) {
        if (counts[f] >= 4) return sum;
      }
      return 0;
    }
    case 'fullHouse': {
      let hasThree = false;
      let hasTwo = false;
      let hasFive = false;
      for (let f = 1; f <= 6; f++) {
        if (counts[f] === 5) hasFive = true;
        else if (counts[f] === 3) hasThree = true;
        else if (counts[f] === 2) hasTwo = true;
      }
      return hasFive || (hasThree && hasTwo) ? sum : 0;
    }
    case 'smallStraight': {
      const has = (n: number) => counts[n] >= 1;
      const ok =
        (has(1) && has(2) && has(3) && has(4)) ||
        (has(2) && has(3) && has(4) && has(5)) ||
        (has(3) && has(4) && has(5) && has(6));
      return ok ? 15 : 0;
    }
    case 'largeStraight': {
      const has = (n: number) => counts[n] >= 1;
      const ok =
        (has(1) && has(2) && has(3) && has(4) && has(5)) ||
        (has(2) && has(3) && has(4) && has(5) && has(6));
      return ok ? 30 : 0;
    }
    case 'yacht': {
      for (let f = 1; f <= 6; f++) {
        if (counts[f] === 5) return 50;
      }
      return 0;
    }
  }
}

export function calcYachtUpperSum(scores: Partial<Record<YachtCategory, number>>): number {
  let total = 0;
  for (const cat of YACHT_UPPER_CATEGORIES) {
    total += scores[cat] ?? 0;
  }
  return total;
}

export function calcYachtBonus(upperSum: number, bonusThreshold: number): number {
  return upperSum >= bonusThreshold ? YACHT_UPPER_BONUS_POINTS : 0;
}

export function calcYachtTotal(
  scores: Partial<Record<YachtCategory, number>>,
  bonusThreshold: number
): { upperSum: number; bonus: number; total: number } {
  const upperSum = calcYachtUpperSum(scores);
  const bonus = calcYachtBonus(upperSum, bonusThreshold);
  let lowerSum = 0;
  for (const cat of YACHT_LOWER_CATEGORIES) {
    lowerSum += scores[cat] ?? 0;
  }
  return {
    upperSum,
    bonus,
    total: upperSum + bonus + lowerSum,
  };
}

export function initYacht(playersInfo: PlayerInfo[], rules: YachtRules): YachtInternalState {
  const players: YachtPlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    scores: {},
    upperSum: 0,
    bonus: 0,
    total: 0,
  }));

  return {
    rules,
    players,
    round: 1,
    turnIndex: 0,
    dice: [1, 2, 3, 4, 5],
    held: [false, false, false, false, false],
    rollsUsed: 0,
    rollSeq: 0,
    lastScored: null,
    phase: 'playing',
    lastLog: `第1ラウンド開始！ ${players[0]?.name ?? ''} のターンです`,
  };
}

export function applyYachtAction(
  state: YachtInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: YachtInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }

  const current = state.players[state.turnIndex];
  if (!current || current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }

  if (action.type === 'roll') {
    if (state.rollsUsed >= 3) {
      return { state, error: 'これ以上ロールできません。役を選択してください' };
    }

    const isFirstRoll = state.rollsUsed === 0;
    const nextHeld = isFirstRoll ? [false, false, false, false, false] : [...state.held];
    const nextDice = state.dice.map((d, idx) => (nextHeld[idx] ? d : rollDie()));
    const nextRollsUsed = state.rollsUsed + 1;

    return {
      state: {
        ...state,
        dice: nextDice,
        held: nextHeld,
        rollsUsed: nextRollsUsed,
        rollSeq: state.rollSeq + 1,
        lastLog: `${current.name} がダイスを振った (${nextRollsUsed}/3回目): [${nextDice.join('-')}]`,
      },
    };
  }

  if (action.type === 'toggleHold') {
    if (state.rollsUsed === 0) {
      return { state, error: '最初のロール前はホールドできません' };
    }
    if (state.rollsUsed >= 3) {
      return { state, error: '3回目ロール後はホールドを変更できません' };
    }
    const index = (action.payload as { index?: number } | undefined)?.index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= 5) {
      return { state, error: 'ダイスの指定が不正です' };
    }
    const nextHeld = state.held.map((h, i) => (i === index ? !h : h));
    return {
      state: {
        ...state,
        held: nextHeld,
      },
    };
  }

  if (action.type === 'selectCategory') {
    if (state.rollsUsed === 0) {
      return { state, error: '先にサイコロを振ってください' };
    }
    const category = (action.payload as { category?: YachtCategory } | undefined)?.category;
    if (!category || !YACHT_CATEGORIES.includes(category)) {
      return { state, error: '無効なカテゴリです' };
    }
    if (current.scores[category] !== undefined) {
      return { state, error: 'そのカテゴリはすでに埋まっています' };
    }

    const score = evaluateYachtCategory(state.dice, category);
    const nextScores: Partial<Record<YachtCategory, number>> = {
      ...current.scores,
      [category]: score,
    };
    const { upperSum, bonus, total } = calcYachtTotal(nextScores, state.rules.bonusThreshold);

    const nextPlayers = state.players.map((p, idx) =>
      idx === state.turnIndex
        ? { ...p, scores: nextScores, upperSum, bonus, total }
        : p
    );

    const allDone = nextPlayers.every((p) =>
      YACHT_CATEGORIES.every((cat) => p.scores[cat] !== undefined)
    );

    const label = YACHT_CATEGORY_LABELS[category];
    const lastScored: YachtLastScored = {
      playerId: current.id,
      category,
      score,
    };

    if (allDone) {
      const ranked = [...nextPlayers].sort((a, b) => b.total - a.total);
      let finishLog: string;
      if (nextPlayers.length === 1) {
        finishLog = `ゲーム終了！スコア: ${ranked[0].total}点`;
      } else {
        const topScore = ranked[0].total;
        const winners = ranked.filter((p) => p.total === topScore);
        if (winners.length > 1) {
          finishLog = `全12ラウンド終了！ 同点優勝: ${winners.map((w) => w.name).join('・')} (${topScore}点)`;
        } else {
          finishLog = `全12ラウンド終了！ 優勝: ${winners[0].name} (${topScore}点)`;
        }
      }
      return {
        state: {
          ...state,
          players: nextPlayers,
          lastScored,
          phase: 'finished',
          lastLog: finishLog,
        },
      };
    }

    const nextTurnIndex = (state.turnIndex + 1) % nextPlayers.length;
    const nextRound = nextTurnIndex === 0 ? state.round + 1 : state.round;
    const nextPlayer = nextPlayers[nextTurnIndex];

    return {
      state: {
        ...state,
        players: nextPlayers,
        round: nextRound,
        turnIndex: nextTurnIndex,
        held: [false, false, false, false, false],
        rollsUsed: 0,
        lastScored,
        lastLog: `${current.name} が「${label}」で ${score}点 獲得！ 次は ${nextPlayer.name}`,
      },
    };
  }

  return { state, error: '不明なアクションです' };
}

function getUpperCategoryForFace(face: number): YachtCategory {
  return YACHT_UPPER_CATEGORIES[face - 1];
}

// ============================================================
// Exact 2-Roll Expected Value DP Tables for Strongest Yacht AI
// (252 sorted 5-dice states, 462 unique kept multisets, 4,368 transitions)
// ============================================================
interface YachtExactTables {
  states: number[][];                // 252 sorted 5-dice multisets
  stateLookup: Int16Array;           // base-6 encoded 5-dice -> 0..251
  stateScores: Int8Array;            // flat 252 * 12 precomputed category scores
  keeps: number[][];                 // 462 sorted kept multisets (size 0..5)
  keepTransStart: Int32Array;        // start index into flat transitions for keep h
  keepTransEnd: Int32Array;          // end index (exclusive)
  transNextState: Int16Array;        // resulting 5-dice state index (0..251)
  transProb: Float64Array;           // exact multinomial probability
  stateSubKeeps: Int16Array[];       // unique keep indices reachable from each 5-dice state
}

let cachedYachtTables: YachtExactTables | null = null;

function encodeSorted5(d0: number, d1: number, d2: number, d3: number, d4: number): number {
  return ((((d0 - 1) * 6 + (d1 - 1)) * 6 + (d2 - 1)) * 6 + (d3 - 1)) * 6 + (d4 - 1);
}

function encodeSortedDice(dice: number[]): number {
  const s = [...dice].sort((a, b) => a - b);
  return encodeSorted5(s[0], s[1], s[2], s[3], s[4]);
}

function getYachtExactTables(): YachtExactTables {
  if (cachedYachtTables) return cachedYachtTables;

  const FACT = [1, 1, 2, 6, 24, 120];
  const POW6 = [1, 6, 36, 216, 1296, 7776];

  const multisetsByLen: { dice: number[]; prob: number }[][] = [[], [], [], [], [], []];

  const genMultisets = (len: number, minFace: number, acc: number[]) => {
    if (acc.length === len) {
      let denom = 1;
      let run = 1;
      for (let i = 1; i < acc.length; i++) {
        if (acc[i] === acc[i - 1]) {
          run++;
        } else {
          denom *= FACT[run];
          run = 1;
        }
      }
      if (acc.length > 0) denom *= FACT[run];
      const prob = FACT[len] / denom / POW6[len];
      multisetsByLen[len].push({ dice: [...acc], prob });
      return;
    }
    for (let f = minFace; f <= 6; f++) {
      acc.push(f);
      genMultisets(len, f, acc);
      acc.pop();
    }
  };

  for (let len = 0; len <= 5; len++) {
    genMultisets(len, 1, []);
  }

  // 252 states of length 5
  const states = multisetsByLen[5].map((m) => m.dice);
  const stateLookup = new Int16Array(7776).fill(-1);
  for (let idx = 0; idx < states.length; idx++) {
    const s = states[idx];
    stateLookup[encodeSorted5(s[0], s[1], s[2], s[3], s[4])] = idx;
  }

  // Precompute all 252 * 12 exact category scores
  const stateScores = new Int8Array(states.length * 12);
  for (let sIdx = 0; sIdx < states.length; sIdx++) {
    const d = states[sIdx];
    for (let cIdx = 0; cIdx < 12; cIdx++) {
      stateScores[sIdx * 12 + cIdx] = evaluateYachtCategory(d, YACHT_CATEGORIES[cIdx]);
    }
  }

  // All 462 kept multisets (lengths 0..5)
  const keeps: number[][] = [];
  const keepKeyToIdx = new Map<string, number>();
  for (let len = 0; len <= 5; len++) {
    for (const m of multisetsByLen[len]) {
      const idx = keeps.length;
      keeps.push(m.dice);
      keepKeyToIdx.set(m.dice.join(','), idx);
    }
  }

  // Build flat transitions for all 462 keeps
  const keepTransStart = new Int32Array(keeps.length);
  const keepTransEnd = new Int32Array(keeps.length);
  const nextStatesArr: number[] = [];
  const probsArr: number[] = [];

  for (let hIdx = 0; hIdx < keeps.length; hIdx++) {
    const kept = keeps[hIdx];
    const rollCount = 5 - kept.length;
    keepTransStart[hIdx] = nextStatesArr.length;
    const rollOutcomes = multisetsByLen[rollCount];
    for (let r = 0; r < rollOutcomes.length; r++) {
      const merged = kept.length === 0 ? rollOutcomes[r].dice : [...kept, ...rollOutcomes[r].dice].sort((a, b) => a - b);
      const nextIdx = stateLookup[encodeSorted5(merged[0], merged[1], merged[2], merged[3], merged[4])];
      nextStatesArr.push(nextIdx);
      probsArr.push(rollOutcomes[r].prob);
    }
    keepTransEnd[hIdx] = nextStatesArr.length;
  }

  // Unique sub-keeps for each of the 252 states
  const stateSubKeeps: Int16Array[] = new Array(states.length);
  for (let sIdx = 0; sIdx < states.length; sIdx++) {
    const d = states[sIdx];
    const seen = new Set<number>();
    for (let mask = 0; mask < 32; mask++) {
      const sub: number[] = [];
      for (let bit = 0; bit < 5; bit++) {
        if (mask & (1 << bit)) sub.push(d[bit]);
      }
      const kIdx = keepKeyToIdx.get(sub.join(','))!;
      seen.add(kIdx);
    }
    stateSubKeeps[sIdx] = Int16Array.from(seen);
  }

  cachedYachtTables = {
    states,
    stateLookup,
    stateScores,
    keeps,
    keepTransStart,
    keepTransEnd,
    transNextState: Int16Array.from(nextStatesArr),
    transProb: Float64Array.from(probsArr),
    stateSubKeeps,
  };
  return cachedYachtTables;
}

interface YachtStrategicContext {
  openIndices: number[];
  bonusAlreadyAchieved: boolean;
  remainingUpperMax: number;
  upperDeficitFromThreshold: number;
  openCount: number;
  opportunityCost: Float64Array; // per category 0..11
}

function buildYachtStrategicContext(
  player: YachtPlayerState,
  bonusThreshold: number
): YachtStrategicContext {
  const openIndices: number[] = [];
  let remainingUpperMax = 0;
  for (let cIdx = 0; cIdx < 12; cIdx++) {
    const cat = YACHT_CATEGORIES[cIdx];
    if (player.scores[cat] === undefined) {
      openIndices.push(cIdx);
      if (cIdx < 6) {
        remainingUpperMax += (cIdx + 1) * 5;
      }
    }
  }

  const bonusAlreadyAchieved = player.upperSum >= bonusThreshold;
  const upperDeficitFromThreshold = Math.max(0, bonusThreshold - player.upperSum);
  const openCount = openIndices.length;

  // 各カテゴリの「温存価値（将来期待得点）」。終盤になるほど投機的カテゴリの温存価値は低下する
  const baseExpected = [
    2.1,  // ones (最も安い捨て枠)
    4.9,  // twos
    8.2,  // threes
    11.8, // fours
    15.5, // fives
    19.2, // sixes
    22.5, // choice (重要温存枠)
    16.5, // fourOfAKind
    18.5, // fullHouse
    13.2, // smallStraight
    19.0, // largeStraight
    14.5, // yacht
  ];

  const turnScale = Math.min(1, 0.35 + (openCount / 12) * 0.65);
  const opportunityCost = new Float64Array(12);
  for (let cIdx = 0; cIdx < 12; cIdx++) {
    let cost = baseExpected[cIdx];
    // 終盤残り3手以下ではヨットやLストレートの期待値は大きく下がるため0点捨て枠になりやすい
    if (cIdx === 11 && openCount <= 4) cost *= 0.45;
    if (cIdx === 10 && openCount <= 3) cost *= 0.65;
    if (cIdx === 6) cost = Math.max(18, cost); // Choiceは終盤でも高価値を保つ
    opportunityCost[cIdx] = cost * turnScale;
  }

  return {
    openIndices,
    bonusAlreadyAchieved,
    remainingUpperMax,
    upperDeficitFromThreshold,
    openCount,
    opportunityCost,
  };
}

function scoreCategoryStrategic(
  rawScore: number,
  cIdx: number,
  ctx: YachtStrategicContext,
  player: YachtPlayerState,
  bonusThreshold: number
): number {
  let val = rawScore - ctx.opportunityCost[cIdx];

  // 上段ボーナス進捗の精密評価
  if (cIdx < 6 && !ctx.bonusAlreadyAchieved) {
    const face = cIdx + 1;
    const newUpper = player.upperSum + rawScore;
    const maxAfter = newUpper + (ctx.remainingUpperMax - face * 5);

    if (newUpper >= bonusThreshold) {
      // この選択で35点ボーナス即確定
      val += YACHT_UPPER_BONUS_POINTS;
    } else if (maxAfter >= bonusThreshold) {
      // まだボーナス達成圏内：パー基準（face * 3 * bonusThreshold/63）に対する過不足を高重み評価
      const par = face * 3 * (bonusThreshold / 63);
      const diffFromPar = rawScore - par;
      const bonusWeight = face >= 4 ? 2.1 : 1.5;
      val += diffFromPar * bonusWeight;
      // ボーナス達成のために残り上段平均3.5個以上が必要になる危険域はペナルティ
      const otherOpenUpperPar = (ctx.remainingUpperMax - face * 5) * 0.6;
      if (newUpper + otherOpenUpperPar >= bonusThreshold) {
        val += 4.5;
      } else if (newUpper + (ctx.remainingUpperMax - face * 5) * 0.72 < bonusThreshold) {
        val -= 6.5;
      }
    } else {
      // この選択でボーナスが数学的に不可能になる場合の大ペナルティ（元から不可能だった場合を除く）
      const wasPossible = player.upperSum + ctx.remainingUpperMax >= bonusThreshold;
      if (wasPossible) {
        val -= 14;
      }
    }
  }

  // Choiceの温存（他に安い捨て枠があるのに20点未満で消費するのを防ぐ）
  if (cIdx === 6 && rawScore < 20 && ctx.openCount > 2) {
    val -= (20 - rawScore) * 0.85;
  }

  // ヨット・Lストレート達成時の確実な優先
  if (cIdx === 11 && rawScore === 50) val += 12;
  if (cIdx === 10 && rawScore === 30) val += 6;

  return val;
}

function solveYachtExactStrongest(
  dice: number[],
  rollsUsed: number,
  player: YachtPlayerState,
  bonusThreshold: number
): { bestCategory: YachtCategory; desiredHold: boolean[]; shouldScoreNow: boolean } {
  const tables = getYachtExactTables();
  const ctx = buildYachtStrategicContext(player, bonusThreshold);
  const curStateIdx = tables.stateLookup[encodeSortedDice(dice)];

  // 1. V0[252]: 0ロール残り時の各状態の最適カテゴリ価値
  const v0 = new Float64Array(252);
  let curBestCatIdx = ctx.openIndices[0];
  let curBestCatVal = -Infinity;

  for (let sIdx = 0; sIdx < 252; sIdx++) {
    const base = sIdx * 12;
    let bestV = -Infinity;
    for (let i = 0; i < ctx.openIndices.length; i++) {
      const cIdx = ctx.openIndices[i];
      const v = scoreCategoryStrategic(
        tables.stateScores[base + cIdx],
        cIdx,
        ctx,
        player,
        bonusThreshold
      );
      if (v > bestV) {
        bestV = v;
        if (sIdx === curStateIdx) {
          curBestCatVal = v;
          curBestCatIdx = cIdx;
        }
      }
    }
    v0[sIdx] = bestV;
  }

  const bestCategory = YACHT_CATEGORIES[curBestCatIdx];

  if (rollsUsed >= 3) {
    return {
      bestCategory,
      desiredHold: [true, true, true, true, true],
      shouldScoreNow: true,
    };
  }

  // 2. EV1_keep[462]: 全462ホールドパターンの1ロール先厳密期待値
  const ev1Keep = new Float64Array(tables.keeps.length);
  for (let hIdx = 0; hIdx < tables.keeps.length; hIdx++) {
    const start = tables.keepTransStart[hIdx];
    const end = tables.keepTransEnd[hIdx];
    let sum = 0;
    for (let t = start; t < end; t++) {
      sum += tables.transProb[t] * v0[tables.transNextState[t]];
    }
    ev1Keep[hIdx] = sum;
  }

  const subKeeps = tables.stateSubKeeps[curStateIdx];
  let bestKeepIdx = subKeeps[0];
  let bestKeepEv = -Infinity;

  if (rollsUsed === 2) {
    // 残り1ロール：現在状態の部分ホールドからEV1最大を選択
    for (let i = 0; i < subKeeps.length; i++) {
      const hIdx = subKeeps[i];
      const ev = ev1Keep[hIdx];
      if (ev > bestKeepEv + 1e-9) {
        bestKeepEv = ev;
        bestKeepIdx = hIdx;
      }
    }
  } else {
    // 残り2ロール：厳密2ロールDP（V1[252]を計算し、現在状態の部分ホールドの2ロールEVを厳密評価）
    const v1 = new Float64Array(252);
    for (let sIdx = 0; sIdx < 252; sIdx++) {
      const sk = tables.stateSubKeeps[sIdx];
      let mx = -Infinity;
      for (let i = 0; i < sk.length; i++) {
        const val = ev1Keep[sk[i]];
        if (val > mx) mx = val;
      }
      v1[sIdx] = mx;
    }

    for (let i = 0; i < subKeeps.length; i++) {
      const hIdx = subKeeps[i];
      const start = tables.keepTransStart[hIdx];
      const end = tables.keepTransEnd[hIdx];
      let sum = 0;
      for (let t = start; t < end; t++) {
        sum += tables.transProb[t] * v1[tables.transNextState[t]];
      }
      if (sum > bestKeepEv + 1e-9) {
        bestKeepEv = sum;
        bestKeepIdx = hIdx;
      }
    }
  }

  // 即確定（全ホールド）が全振り直し候補以上ならそのまま確定
  const bestKeptMultiset = tables.keeps[bestKeepIdx];
  if (bestKeptMultiset.length === 5 || curBestCatVal >= bestKeepEv - 1e-6) {
    return {
      bestCategory,
      desiredHold: [true, true, true, true, true],
      shouldScoreNow: true,
    };
  }

  // 選ばれたソート済みマルチセットを現在diceの5枠へ決定論的に割り当て
  const needCounts = [0, 0, 0, 0, 0, 0, 0];
  for (const face of bestKeptMultiset) needCounts[face]++;
  const desiredHold = dice.map((d) => {
    if (needCounts[d] > 0) {
      needCounts[d]--;
      return true;
    }
    return false;
  });

  return {
    bestCategory,
    desiredHold,
    shouldScoreNow: false,
  };
}

function computeBestCategoryToScore(
  dice: number[],
  player: YachtPlayerState,
  bonusThreshold: number,
  difficulty: CpuDifficulty = 'strong'
): YachtCategory {
  const openCategories = YACHT_CATEGORIES.filter((cat) => player.scores[cat] === undefined);
  let bestCat = openCategories[0];
  let bestVal = -Infinity;

  // === NORMAL: 上段ボーナス進捗を無視し、±7のノイズ付き簡易ヒューリスティック ===
  if (difficulty === 'normal') {
    for (const cat of openCategories) {
      const score = evaluateYachtCategory(dice, cat);
      let value = score + (Math.random() * 14 - 7);
      if (cat === 'yacht' && score === 50) value += 35;
      if (cat === 'largeStraight' && score === 30) value += 18;
      if (value > bestVal) {
        bestVal = value;
        bestCat = cat;
      }
    }
    return bestCat;
  }

  const filledUpperCount = YACHT_UPPER_CATEGORIES.filter(
    (c) => player.scores[c] !== undefined
  ).length;
  const bonusStillPossible = player.bonus === 0 && filledUpperCount < 6;

  const baselineValue: Record<YachtCategory, number> = {
    ones: 3,
    twos: 6,
    threes: 9,
    fours: 12,
    fives: 15,
    sixes: 18,
    choice: 20,
    fourOfAKind: 18,
    fullHouse: 19,
    smallStraight: 13,
    largeStraight: 20,
    yacht: 16,
  };

  for (const cat of openCategories) {
    const score = evaluateYachtCategory(dice, cat);
    let value = score - baselineValue[cat] * 0.55;

    if (cat === 'yacht' && score === 50) value += 40;
    if (cat === 'largeStraight' && score === 30) value += 22;
    if (cat === 'smallStraight' && score === 15) value += 8;
    if (cat === 'fullHouse' && score >= 20) value += 8;

    const upperIdx = YACHT_UPPER_CATEGORIES.indexOf(cat);
    if (upperIdx >= 0 && bonusStillPossible) {
      const face = upperIdx + 1;
      const newUpper = player.upperSum + score;
      if (newUpper >= bonusThreshold) {
        value += YACHT_UPPER_BONUS_POINTS;
      } else if (score >= face * 3) {
        value += 8 + (score - face * 3) * 1.4;
      } else if (face >= 4 && score < face * 2) {
        value -= 5;
      }
    }

    if (cat === 'choice' && score < 19) {
      value -= 10;
    }

    if (value > bestVal) {
      bestVal = value;
      bestCat = cat;
    }
  }

  return bestCat;
}

function computeDesiredHoldNormal(dice: number[]): boolean[] {
  // シンプルに最頻出の目を残す（ストレート狙いや空きカテゴリ確認をしない）
  const counts = getFaceCounts(dice);
  let maxFace = 1;
  let maxCount = 0;
  for (let f = 1; f <= 6; f++) {
    if (counts[f] > maxCount || (counts[f] === maxCount && f > maxFace)) {
      maxCount = counts[f];
      maxFace = f;
    }
  }
  if (maxCount >= 2) {
    return dice.map((d) => d === maxFace);
  }
  return dice.map((d) => d >= 5);
}

function computeDesiredHoldStrong(
  dice: number[],
  player: YachtPlayerState,
  bonusThreshold: number
): boolean[] {
  const counts = getFaceCounts(dice);
  const open = (cat: YachtCategory) => player.scores[cat] === undefined;
  const faceUsefulForMultiples = (f: number) =>
    open(getUpperCategoryForFace(f)) || open('fourOfAKind') || open('yacht');

  const upperBonusActive =
    player.bonus === 0 &&
    YACHT_UPPER_CATEGORIES.some((c) => open(c)) &&
    player.upperSum < bonusThreshold;

  let maxFace = 1;
  let maxCount = 0;
  for (let f = 1; f <= 6; f++) {
    if (counts[f] > maxCount || (counts[f] === maxCount && f > maxFace)) {
      maxCount = counts[f];
      maxFace = f;
    }
  }

  // 5 of a kind
  if (maxCount === 5) {
    return [true, true, true, true, true];
  }

  // 4 of a kind
  if (maxCount === 4) {
    if (faceUsefulForMultiples(maxFace) || open('choice')) {
      return dice.map((d) => d === maxFace);
    }
  }

  // Full house (3 + 2)
  const hasPair = counts.some((c) => c === 2);
  if (maxCount === 3 && hasPair) {
    if (open('fullHouse')) {
      return [true, true, true, true, true];
    }
    if (faceUsefulForMultiples(maxFace)) {
      return dice.map((d) => d === maxFace);
    }
  }

  // Straight check when straight categories are open
  if (open('largeStraight') || open('smallStraight')) {
    const windows = [
      [1, 2, 3, 4, 5],
      [2, 3, 4, 5, 6],
    ];
    for (const w of windows) {
      const matched = w.filter((n) => counts[n] >= 1);
      if (matched.length === 5 && open('largeStraight')) {
        return [true, true, true, true, true];
      }
      if (matched.length === 4) {
        // すでに3カード以上があり、かつその目が上段/4Kで有用ならストレートより優先する場合を除きストレート追い
        if (maxCount < 3 || !faceUsefulForMultiples(maxFace)) {
          const seen = new Set<number>();
          return dice.map((d) => {
            if (w.includes(d) && !seen.has(d)) {
              seen.add(d);
              return true;
            }
            return false;
          });
        }
      }
    }
  }

  // 3 of a kind：上段・4K・フルハウス・ヨットのいずれかが空いていればキープ
  if (maxCount === 3) {
    if (faceUsefulForMultiples(maxFace) || open('fullHouse')) {
      return dice.map((d) => d === maxFace);
    }
  }

  // Two pairs：フルハウスが空いていれば両方キープ、なければ空きカテゴリがある方（特に5/6）を優先
  const pairs: number[] = [];
  for (let f = 6; f >= 1; f--) {
    if (counts[f] === 2) pairs.push(f);
  }
  if (pairs.length === 2) {
    if (open('fullHouse')) {
      return dice.map((d) => d === pairs[0] || d === pairs[1]);
    }
    const usefulPairs = pairs.filter((f) => faceUsefulForMultiples(f));
    if (usefulPairs.length > 0) {
      const target =
        usefulPairs.find((f) => open(getUpperCategoryForFace(f))) ?? usefulPairs[0];
      return dice.map((d) => d === target);
    }
  }

  // Single pair：対象目の上段と4Kが両方埋まっているペアは追いかけない！
  if (pairs.length === 1) {
    const pairFace = pairs[0];
    const upperOpen = open(getUpperCategoryForFace(pairFace));
    const worthChasing =
      upperOpen || open('fourOfAKind') || (pairFace >= 5 && (open('fullHouse') || open('yacht')));

    if (
      (!worthChasing || pairFace <= 2) &&
      (open('smallStraight') || open('largeStraight')) &&
      [2, 3, 4, 5].filter((n) => counts[n] >= 1).length >= 3
    ) {
      const seen = new Set<number>();
      return dice.map((d) => {
        if (d >= 2 && d <= 5 && !seen.has(d)) {
          seen.add(d);
          return true;
        }
        return false;
      });
    }

    if (worthChasing) {
      return dice.map((d) => d === pairFace);
    }
  }

  // ストレート3連（2-3-4-5のうち3つ以上）
  if (open('smallStraight') || open('largeStraight')) {
    const mid = [2, 3, 4, 5];
    if (mid.filter((n) => counts[n] >= 1).length >= 3) {
      const seen = new Set<number>();
      return dice.map((d) => {
        if (d >= 2 && d <= 5 && !seen.has(d)) {
          seen.add(d);
          return true;
        }
        return false;
      });
    }
  }

  // 上段ボーナス狙いで空いている6・5（次点で4）を優先キープ
  if (upperBonusActive || open('sixes') || open('fives')) {
    if (open('sixes') && counts[6] >= 1) return dice.map((d) => d === 6);
    if (open('fives') && counts[5] >= 1) return dice.map((d) => d === 5);
    if (open('fours') && counts[4] >= 1) return dice.map((d) => d === 4);
  }

  // それ以外は6/5の大きい目を残す、なければ全振り直し
  if (counts[6] >= 1 || counts[5] >= 1) {
    return dice.map((d) => d >= 5);
  }
  return [false, false, false, false, false];
}

export function computeYachtBotAction(
  state: YachtInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const bot = state.players[state.turnIndex];
  if (!bot) return null;

  // Must roll first
  if (state.rollsUsed === 0) {
    return { type: 'roll' };
  }

  // === STRONGEST: 厳密期待値（全32ホールドマスク・2ロール先読みDP）ソルバー ===
  if (difficulty === 'strongest') {
    const solved = solveYachtExactStrongest(
      state.dice,
      state.rollsUsed,
      bot,
      state.rules.bonusThreshold
    );

    if (state.rollsUsed >= 3 || solved.shouldScoreNow || solved.desiredHold.every(Boolean)) {
      return { type: 'selectCategory', payload: { category: solved.bestCategory } };
    }

    for (let i = 0; i < 5; i++) {
      if (state.held[i] !== solved.desiredHold[i]) {
        return { type: 'toggleHold', payload: { index: i } };
      }
    }
    return { type: 'roll' };
  }

  // After 3rd roll, must select a category
  if (state.rollsUsed >= 3) {
    const category = computeBestCategoryToScore(
      state.dice,
      bot,
      state.rules.bonusThreshold,
      difficulty
    );
    return { type: 'selectCategory', payload: { category } };
  }

  // Early lock-in for top-tier hands
  const open = (cat: YachtCategory) => bot.scores[cat] === undefined;
  if (open('yacht') && evaluateYachtCategory(state.dice, 'yacht') === 50) {
    return { type: 'selectCategory', payload: { category: 'yacht' } };
  }
  if (open('largeStraight') && evaluateYachtCategory(state.dice, 'largeStraight') === 30) {
    return { type: 'selectCategory', payload: { category: 'largeStraight' } };
  }
  if (
    difficulty === 'strong' &&
    open('fullHouse') &&
    evaluateYachtCategory(state.dice, 'fullHouse') >= 22
  ) {
    return { type: 'selectCategory', payload: { category: 'fullHouse' } };
  }

  const desiredHold =
    difficulty === 'normal'
      ? computeDesiredHoldNormal(state.dice)
      : computeDesiredHoldStrong(state.dice, bot, state.rules.bonusThreshold);

  if (desiredHold.every(Boolean)) {
    const category = computeBestCategoryToScore(
      state.dice,
      bot,
      state.rules.bonusThreshold,
      difficulty
    );
    return { type: 'selectCategory', payload: { category } };
  }

  // Toggle first mismatched hold slot so UI reflects hold choices cleanly
  for (let i = 0; i < 5; i++) {
    if (state.held[i] !== desiredHold[i]) {
      return { type: 'toggleHold', payload: { index: i } };
    }
  }

  return { type: 'roll' };
}

export function sanitizeYachtState(
  state: YachtInternalState,
  playerId: string
): YachtClientState {
  return {
    ...state,
    myId: playerId,
  };
}
