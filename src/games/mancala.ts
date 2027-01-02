import type { CpuDifficulty, MancalaRules, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export interface MancalaPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  seat: 0 | 1;
}

export interface MancalaInternalState {
  rules: MancalaRules;
  players: [MancalaPlayerState, MancalaPlayerState];
  /**
   * 0..5: P0の穴, 6: P0のストア
   * 7..12: P1の穴, 13: P1のストア
   */
  pits: number[];
  turnIndex: 0 | 1;
  extraTurn: boolean;
  lastPit: number | null;
  lastLandingPit: number | null;
  lastCaptured: number;
  winnerId: string | 'draw' | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface MancalaClientState extends MancalaInternalState {
  myId: string;
  validPits: number[];
}

export function getPlayerPitRange(seat: 0 | 1): [number, number] {
  return seat === 0 ? [0, 5] : [7, 12];
}

export function getPlayerStoreIndex(seat: 0 | 1): number {
  return seat === 0 ? 6 : 13;
}

export function getValidMancalaPits(pits: number[], seat: 0 | 1): number[] {
  const [start, end] = getPlayerPitRange(seat);
  const res: number[] = [];
  for (let i = start; i <= end; i++) {
    if (pits[i] > 0) res.push(i);
  }
  return res;
}

export function initMancala(playersInfo: PlayerInfo[], rules: MancalaRules): MancalaInternalState {
  const s = rules.initialStones;
  const pits = [
    s, s, s, s, s, s, 0,
    s, s, s, s, s, s, 0,
  ];

  const players: [MancalaPlayerState, MancalaPlayerState] = [
    { id: playersInfo[0].id, name: playersInfo[0].name, isBot: playersInfo[0].isBot, seat: 0 },
    { id: playersInfo[1].id, name: playersInfo[1].name, isBot: playersInfo[1].isBot, seat: 1 },
  ];

  return {
    rules,
    players,
    pits,
    turnIndex: 0,
    extraTurn: false,
    lastPit: null,
    lastLandingPit: null,
    lastCaptured: 0,
    winnerId: null,
    phase: 'playing',
    lastLog: `${players[0].name} の番からスタート`,
  };
}

interface SowResult {
  pits: number[];
  nextTurn: 0 | 1;
  extraTurn: boolean;
  landingPit: number;
  captured: number;
  finished: boolean;
}

function simulateSow(
  pitsInput: number[],
  seat: 0 | 1,
  pitIndex: number,
  captureRule: boolean
): SowResult {
  const pits = [...pitsInput];
  let stones = pits[pitIndex];
  pits[pitIndex] = 0;

  const myStore = getPlayerStoreIndex(seat);
  const oppStore = getPlayerStoreIndex(seat === 0 ? 1 : 0);
  const [myStart, myEnd] = getPlayerPitRange(seat);

  let idx = pitIndex;
  while (stones > 0) {
    idx = (idx + 1) % 14;
    if (idx === oppStore) continue;
    pits[idx]++;
    stones--;
  }

  const landingPit = idx;
  let captured = 0;
  let extraTurn = landingPit === myStore;

  if (
    captureRule &&
    !extraTurn &&
    landingPit >= myStart &&
    landingPit <= myEnd &&
    pits[landingPit] === 1
  ) {
    const oppIdx = 12 - landingPit;
    if (pits[oppIdx] > 0) {
      captured = pits[oppIdx] + 1;
      pits[myStore] += captured;
      pits[oppIdx] = 0;
      pits[landingPit] = 0;
    }
  }

  // どちらかの陣地が空になったか確認
  let p0Sum = 0;
  for (let i = 0; i <= 5; i++) p0Sum += pits[i];
  let p1Sum = 0;
  for (let i = 7; i <= 12; i++) p1Sum += pits[i];

  let finished = false;
  if (p0Sum === 0 || p1Sum === 0) {
    finished = true;
    extraTurn = false;
    if (p0Sum > 0) {
      pits[6] += p0Sum;
      for (let i = 0; i <= 5; i++) pits[i] = 0;
    }
    if (p1Sum > 0) {
      pits[13] += p1Sum;
      for (let i = 7; i <= 12; i++) pits[i] = 0;
    }
  }

  const nextTurn: 0 | 1 = extraTurn ? seat : seat === 0 ? 1 : 0;

  return {
    pits,
    nextTurn,
    extraTurn,
    landingPit,
    captured,
    finished,
  };
}

export function applyMancalaAction(
  state: MancalaInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: MancalaInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }
  if (action.type !== 'sow') {
    return { state, error: '不明なアクションです' };
  }

  const { pitIndex } = (action.payload as { pitIndex?: number }) ?? {};
  const [start, end] = getPlayerPitRange(state.turnIndex);
  if (
    typeof pitIndex !== 'number' ||
    !Number.isInteger(pitIndex) ||
    pitIndex < start ||
    pitIndex > end
  ) {
    return { state, error: '自分の陣地の穴を選んでください' };
  }
  if (state.pits[pitIndex] <= 0) {
    return { state, error: '石が入っている穴を選んでください' };
  }

  const res = simulateSow(state.pits, state.turnIndex, pitIndex, state.rules.captureRule);

  if (res.finished) {
    const s0 = res.pits[6];
    const s1 = res.pits[13];
    let winnerId: string | 'draw' = 'draw';
    if (s0 > s1) winnerId = state.players[0].id;
    else if (s1 > s0) winnerId = state.players[1].id;

    const log =
      winnerId === 'draw'
        ? `引き分け (${s0} - ${s1})`
        : `${winnerId === state.players[0].id ? state.players[0].name : state.players[1].name} の勝利 (${s0} - ${s1})`;

    return {
      state: {
        ...state,
        pits: res.pits,
        turnIndex: res.nextTurn,
        extraTurn: false,
        lastPit: pitIndex,
        lastLandingPit: res.landingPit,
        lastCaptured: res.captured,
        winnerId,
        phase: 'finished',
        lastLog: log,
      },
    };
  }

  const nextPlayer = state.players[res.nextTurn];
  let log: string;
  if (res.extraTurn) {
    log = `${current.name} がストアにぴったり着地！もう一度 ${current.name} の番`;
  } else if (res.captured > 0) {
    log = `${current.name} が向かい側から ${res.captured}個 横取り！次は ${nextPlayer.name}`;
  } else {
    log = `${current.name} が石をまきました。次は ${nextPlayer.name}`;
  }

  return {
    state: {
      ...state,
      pits: res.pits,
      turnIndex: res.nextTurn,
      extraTurn: res.extraTurn,
      lastPit: pitIndex,
      lastLandingPit: res.landingPit,
      lastCaptured: res.captured,
      lastLog: log,
    },
  };
}

interface MancalaSearchCtx {
  deadline: number;
  aborted: boolean;
  nodes: number;
  majority: number;
  useOrdering: boolean;
  useMajorityCutoff: boolean;
  enhancedEval: boolean;
}

function evaluateMancala(
  pits: number[],
  botSeat: 0 | 1,
  captureRule: boolean,
  enhanced: boolean
): number {
  const oppSeat: 0 | 1 = botSeat === 0 ? 1 : 0;
  const myStore = getPlayerStoreIndex(botSeat);
  const oppStore = getPlayerStoreIndex(oppSeat);
  const [myStart, myEnd] = getPlayerPitRange(botSeat);
  const [oppStart, oppEnd] = getPlayerPitRange(oppSeat);

  let mySide = 0;
  for (let i = myStart; i <= myEnd; i++) mySide += pits[i];
  let oppSide = 0;
  for (let i = oppStart; i <= oppEnd; i++) oppSide += pits[i];

  if (!enhanced) {
    return (pits[myStore] - pits[oppStore]) * 10 + (mySide - oppSide) * 2;
  }

  let score = (pits[myStore] - pits[oppStore]) * 12 + (mySide - oppSide) * 2.5;

  // 追加ターン＆空穴横取りポテンシャル評価
  const evalSidePotential = (seat: 0 | 1, sign: number) => {
    const [start, end] = getPlayerPitRange(seat);
    const store = getPlayerStoreIndex(seat);
    for (let i = start; i <= end; i++) {
      const stones = pits[i];
      if (stones === 0) continue;
      const distToStore = store - i;
      if (stones === distToStore) {
        score += sign * 3.5;
      }
      if (captureRule) {
        if (stones < distToStore) {
          const land = i + stones;
          if (pits[land] === 0 && pits[12 - land] > 0) {
            score += sign * (pits[12 - land] + 1) * 1.4;
          }
        } else if (stones === 13) {
          score += sign * (pits[12 - i] + 2) * 1.1;
        }
      }
    }
  };

  evalSidePotential(botSeat, 1);
  evalSidePotential(oppSeat, -1);

  return score;
}

function mancalaMinimax(
  pits: number[],
  turn: 0 | 1,
  botSeat: 0 | 1,
  depth: number,
  alpha: number,
  beta: number,
  captureRule: boolean,
  ctx: MancalaSearchCtx
): number {
  ctx.nodes++;
  if ((ctx.nodes & 255) === 0 && performance.now() >= ctx.deadline) {
    ctx.aborted = true;
    return 0;
  }

  const myStore = getPlayerStoreIndex(botSeat);
  const oppStore = getPlayerStoreIndex(botSeat === 0 ? 1 : 0);

  if (ctx.useMajorityCutoff) {
    if (pits[myStore] >= ctx.majority) {
      return 5000 + (pits[myStore] - pits[oppStore]) * 25 + depth * 10;
    }
    if (pits[oppStore] >= ctx.majority) {
      return -5000 + (pits[myStore] - pits[oppStore]) * 25 - depth * 10;
    }
  }

  const valid = getValidMancalaPits(pits, turn);
  if (depth <= 0 || valid.length === 0) {
    return evaluateMancala(pits, botSeat, captureRule, ctx.enhancedEval);
  }

  const [turnStart] = getPlayerPitRange(turn);
  const simulated = valid.map((pit) => ({
    pit,
    res: simulateSow(pits, turn, pit, captureRule),
  }));

  if (ctx.useOrdering && simulated.length > 1) {
    simulated.sort((a, b) => {
      const aKey =
        (a.res.finished ? 1000 : 0) +
        (a.res.extraTurn ? 300 : 0) +
        a.res.captured * 20 +
        (a.pit - turnStart);
      const bKey =
        (b.res.finished ? 1000 : 0) +
        (b.res.extraTurn ? 300 : 0) +
        b.res.captured * 20 +
        (b.pit - turnStart);
      return bKey - aKey;
    });
  }

  const maximizing = turn === botSeat;
  if (maximizing) {
    let best = -Infinity;
    for (const { res } of simulated) {
      const val = res.finished
        ? (res.pits[myStore] - res.pits[oppStore]) * 100 +
          (res.pits[myStore] > res.pits[oppStore]
            ? 5000 + depth * 10
            : res.pits[myStore] < res.pits[oppStore]
              ? -5000 - depth * 10
              : 0)
        : mancalaMinimax(res.pits, res.nextTurn, botSeat, depth - 1, alpha, beta, captureRule, ctx);
      if (ctx.aborted) return 0;
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (beta <= alpha) break;
    }
    return best;
  } else {
    let best = Infinity;
    for (const { res } of simulated) {
      const val = res.finished
        ? (res.pits[myStore] - res.pits[oppStore]) * 100 +
          (res.pits[myStore] > res.pits[oppStore]
            ? 5000 + depth * 10
            : res.pits[myStore] < res.pits[oppStore]
              ? -5000 - depth * 10
              : 0)
        : mancalaMinimax(res.pits, res.nextTurn, botSeat, depth - 1, alpha, beta, captureRule, ctx);
      if (ctx.aborted) return 0;
      if (val < best) best = val;
      if (best < beta) beta = best;
      if (beta <= alpha) break;
    }
    return best;
  }
}

export function computeMancalaBotAction(
  state: MancalaInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const botSeat = state.turnIndex;
  const valid = getValidMancalaPits(state.pits, botSeat);
  if (valid.length === 0) return null;
  if (valid.length === 1) return { type: 'sow', payload: { pitIndex: valid[0] } };

  const myStore = getPlayerStoreIndex(botSeat);
  const oppStore = getPlayerStoreIndex(botSeat === 0 ? 1 : 0);
  const [myStart] = getPlayerPitRange(botSeat);
  let totalStones = 0;
  for (let i = 0; i < state.pits.length; i++) totalStones += state.pits[i];
  const majority = Math.floor(totalStones / 2) + 1;

  const rootMoves = valid.map((pit) => ({
    pit,
    res: simulateSow(state.pits, botSeat, pit, state.rules.captureRule),
  }));

  // 1. normal: Depth 2 minimax (root + 1 ply) + pickScoredMove noise
  if (difficulty === 'normal') {
    const ctx: MancalaSearchCtx = {
      deadline: Infinity,
      aborted: false,
      nodes: 0,
      majority,
      useOrdering: false,
      useMajorityCutoff: false,
      enhancedEval: false,
    };
    const scored = rootMoves.map(({ pit, res }) => {
      const score = res.finished
        ? (res.pits[myStore] - res.pits[oppStore]) * 100
        : mancalaMinimax(
            res.pits,
            res.nextTurn,
            botSeat,
            1,
            -Infinity,
            Infinity,
            state.rules.captureRule,
            ctx
          );
      return { move: pit, score: score + (res.extraTurn ? 0.5 : 0) };
    });
    const picked = pickScoredMove(scored, 'normal') ?? valid[0];
    return { type: 'sow', payload: { pitIndex: picked } };
  }

  // Move ordering: extraTurn / capture first
  rootMoves.sort((a, b) => {
    const aKey =
      (a.res.finished ? 1000 : 0) +
      (a.res.extraTurn ? 300 : 0) +
      a.res.captured * 20 +
      (a.pit - myStart);
    const bKey =
      (b.res.finished ? 1000 : 0) +
      (b.res.extraTurn ? 300 : 0) +
      b.res.captured * 20 +
      (b.pit - myStart);
    return bKey - aKey;
  });

  // 2. strong: Depth 5 alpha-beta (root + 4 ply) with move ordering
  if (difficulty === 'strong') {
    const ctx: MancalaSearchCtx = {
      deadline: Infinity,
      aborted: false,
      nodes: 0,
      majority,
      useOrdering: true,
      useMajorityCutoff: false,
      enhancedEval: false,
    };
    let bestPit = rootMoves[0].pit;
    let bestScore = -Infinity;
    let alpha = -Infinity;

    for (const { pit, res } of rootMoves) {
      const score = res.finished
        ? (res.pits[myStore] - res.pits[oppStore]) * 100 +
          (res.pits[myStore] > res.pits[oppStore]
            ? 5000
            : res.pits[myStore] < res.pits[oppStore]
              ? -5000
              : 0)
        : mancalaMinimax(
            res.pits,
            res.nextTurn,
            botSeat,
            4,
            alpha,
            Infinity,
            state.rules.captureRule,
            ctx
          );
      const adjusted = score + (res.extraTurn ? 0.5 : 0);
      if (adjusted > bestScore) {
        bestScore = adjusted;
        bestPit = pit;
      }
      if (score > alpha) alpha = score;
    }

    return { type: 'sow', payload: { pitIndex: bestPit } };
  }

  // 3. strongest: Iterative deepening up to Depth 8 (~80ms budget) with move ordering,
  //    early majority-store win cutoff, and empty-pit capture potential
  const deadline = performance.now() + 80;
  let bestPit = rootMoves[0].pit;

  for (let targetDepth = 3; targetDepth <= 7; targetDepth++) {
    const ctx: MancalaSearchCtx = {
      deadline,
      aborted: false,
      nodes: 0,
      majority,
      useOrdering: true,
      useMajorityCutoff: true,
      enhancedEval: true,
    };

    // 前回の最善手を先頭に移動（PV ordering）
    const pvIdx = rootMoves.findIndex((m) => m.pit === bestPit);
    if (pvIdx > 0) {
      const [pv] = rootMoves.splice(pvIdx, 1);
      rootMoves.unshift(pv);
    }

    let iterBestPit = rootMoves[0].pit;
    let iterBestScore = -Infinity;
    let alpha = -Infinity;

    for (const { pit, res } of rootMoves) {
      const score = res.finished
        ? (res.pits[myStore] - res.pits[oppStore]) * 100 +
          (res.pits[myStore] > res.pits[oppStore]
            ? 5000 + targetDepth * 10
            : res.pits[myStore] < res.pits[oppStore]
              ? -5000 - targetDepth * 10
              : 0)
        : mancalaMinimax(
            res.pits,
            res.nextTurn,
            botSeat,
            targetDepth,
            alpha,
            Infinity,
            state.rules.captureRule,
            ctx
          );

      if (ctx.aborted) break;

      const adjusted = score + (res.extraTurn ? 0.5 : 0);
      if (adjusted > iterBestScore) {
        iterBestScore = adjusted;
        iterBestPit = pit;
      }
      if (score > alpha) alpha = score;
    }

    if (!ctx.aborted) {
      bestPit = iterBestPit;
      // 必勝が見えたら早期終了
      if (iterBestScore >= 4500) break;
    } else {
      break;
    }
  }

  return { type: 'sow', payload: { pitIndex: bestPit } };
}

export function sanitizeMancalaState(
  state: MancalaInternalState,
  playerId: string
): MancalaClientState {
  const validPits =
    state.phase === 'playing' ? getValidMancalaPits(state.pits, state.turnIndex) : [];
  return {
    ...state,
    myId: playerId,
    validPits,
  };
}
