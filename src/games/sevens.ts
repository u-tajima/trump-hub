import { type Card, formatCardShort } from '../types/card';
import type { CpuDifficulty, PlayerInfo, SevensRules } from '../types/game';
import { createDeck, dealCards, shuffle, sortCardsByRank } from '../utils/deck';
import { pickScoredMove } from './botUtils';

type NormalSuit = 'spade' | 'heart' | 'diamond' | 'club';
const NORMAL_SUITS: NormalSuit[] = ['spade', 'heart', 'diamond', 'club'];

export interface SevensPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  hand: Card[];
  passesUsed: number;
  eliminated: boolean; // パス上限ドボン
  finishRank: number | null;
}

export interface SevensInternalState {
  rules: SevensRules;
  players: SevensPlayerState[];
  board: Record<NormalSuit, boolean[]>; // index 1..13 (true = placed)
  jokerSlots: Record<string, string>; // key: `${suit}-${rank}`, value: joker card id
  turnIndex: number;
  finishedOrder: string[];
  eliminatedOrder: string[]; // reverse order for ranking
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface SevensClientState {
  rules: SevensRules;
  myId: string;
  myHand: Card[];
  players: {
    id: string;
    name: string;
    isBot: boolean;
    handCount: number;
    passesUsed: number;
    eliminated: boolean;
    finishRank: number | null;
  }[];
  board: Record<NormalSuit, boolean[]>;
  jokerSlots: Record<string, string>;
  turnPlayerId: string;
  phase: 'playing' | 'finished';
  lastLog: string;
}

function createEmptyBoard(): Record<NormalSuit, boolean[]> {
  return {
    spade: Array(14).fill(false),
    heart: Array(14).fill(false),
    diamond: Array(14).fill(false),
    club: Array(14).fill(false),
  };
}

export function initSevens(playersInfo: PlayerInfo[], rules: SevensRules): SevensInternalState {
  const deck = shuffle(createDeck(rules.jokerEnabled ? 1 : 0));
  const dealt = dealCards(deck, playersInfo.length);
  const board = createEmptyBoard();

  let startIdx = 0;
  const players: SevensPlayerState[] = playersInfo.map((p, idx) => {
    const rawHand = dealt[idx];
    const hasDiamond7 = rawHand.some((c) => c.suit === 'diamond' && c.rank === 7);
    if (hasDiamond7) startIdx = idx;

    // 7をすべて自動で場に出す
    const hand = rawHand.filter((c) => {
      if (c.rank === 7 && c.suit !== 'joker') {
        board[c.suit as NormalSuit][7] = true;
        return false;
      }
      return true;
    });

    return {
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      hand: sortCardsByRank(hand),
      passesUsed: 0,
      eliminated: false,
      finishRank: null,
    };
  });

  // 7を出しただけで上がった人がいる場合の確認（稀）
  const finishedOrder: string[] = [];
  players.forEach((p) => {
    if (p.hand.length === 0) {
      p.finishRank = finishedOrder.length + 1;
      finishedOrder.push(p.id);
    }
  });

  if (players[startIdx].finishRank !== null) {
    const next = players.findIndex((p) => p.finishRank === null);
    if (next >= 0) startIdx = next;
  }

  return {
    rules,
    players,
    board,
    jokerSlots: {},
    turnIndex: startIdx,
    finishedOrder,
    eliminatedOrder: [],
    phase: 'playing',
    lastLog: '全ての7を場に並べてスタート！',
  };
}

export function canPlaceNormalCard(suit: NormalSuit, rank: number, state: SevensInternalState): boolean {
  const row = state.board[suit];
  if (row[rank]) return false;
  if (rank === 7) return true;
  if (rank > 7 && row[rank - 1]) return true;
  if (rank < 7 && row[rank + 1]) return true;

  if (state.rules.tunnel) {
    if (rank > 1 && row[rank - 1]) return true;
    if (rank < 13 && row[rank + 1]) return true;
    if (rank === 1 && row[13]) return true;
    if (rank === 13 && row[1]) return true;
  }
  return false;
}

export function getPlayablePositionsForJoker(state: SevensInternalState): { suit: NormalSuit; rank: number }[] {
  const positions: { suit: NormalSuit; rank: number }[] = [];
  for (const suit of NORMAL_SUITS) {
    for (let rank = 1; rank <= 13; rank++) {
      if (canPlaceNormalCard(suit, rank, state)) {
        positions.push({ suit, rank });
      }
    }
  }
  return positions;
}

function advanceTurnAndCheckEnd(state: SevensInternalState): SevensInternalState {
  const active = state.players.filter((p) => p.finishRank === null && !p.eliminated);
  if (active.length <= 1) {
    const players = state.players.map((p) => ({ ...p }));
    const finishedOrder = [...state.finishedOrder];
    if (active.length === 1) {
      finishedOrder.push(active[0].id);
    }
    const fullOrder = [...finishedOrder, ...state.eliminatedOrder];
    fullOrder.forEach((id, idx) => {
      const p = players.find((pl) => pl.id === id);
      if (p) p.finishRank = idx + 1;
    });
    return {
      ...state,
      players,
      finishedOrder: fullOrder,
      phase: 'finished',
      lastLog: `ゲーム終了！ 1位: ${players.find((p) => p.finishRank === 1)?.name ?? ''}`,
    };
  }

  const n = state.players.length;
  let nextIdx = state.turnIndex;
  for (let step = 1; step <= n; step++) {
    const idx = (state.turnIndex + step) % n;
    if (state.players[idx].finishRank === null && !state.players[idx].eliminated) {
      nextIdx = idx;
      break;
    }
  }
  return { ...state, turnIndex: nextIdx };
}

export function applySevensAction(
  state: SevensInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: SevensInternalState; error?: string } {
  if (state.phase !== 'playing') return { state, error: 'ゲームは終了しています' };
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) return { state, error: 'あなたのターンではありません' };

  if (action.type === 'pass') {
    const passesUsed = current.passesUsed + 1;
    const isEliminated = state.rules.passLimit < 99 && passesUsed > state.rules.passLimit;
    const board: Record<NormalSuit, boolean[]> = {
      spade: [...state.board.spade],
      heart: [...state.board.heart],
      diamond: [...state.board.diamond],
      club: [...state.board.club],
    };
    const eliminatedOrder = [...state.eliminatedOrder];
    const jokerSlots = { ...state.jokerSlots };

    const players = state.players.map((p, idx) => {
      if (idx !== state.turnIndex) return p;
      if (isEliminated) {
        // 残りの手札をすべてオープン（ジョーカー仮置き枠があれば実カードで上書き）
        p.hand.forEach((c) => {
          if (c.suit !== 'joker') {
            board[c.suit as NormalSuit][c.rank] = true;
            delete jokerSlots[`${c.suit}-${c.rank}`];
          }
        });
        eliminatedOrder.unshift(p.id);
        return { ...p, passesUsed, eliminated: true, hand: [] };
      }
      return { ...p, passesUsed };
    });

    const log = isEliminated
      ? `💀 ${current.name} はパス上限を超えドボン！（手札が全て開かれました）`
      : `${current.name} がパス (${passesUsed}/${state.rules.passLimit === 99 ? '∞' : state.rules.passLimit})`;

    return {
      state: advanceTurnAndCheckEnd({
        ...state,
        players,
        board,
        jokerSlots,
        eliminatedOrder,
        lastLog: log,
      }),
    };
  }

  if (action.type === 'play') {
    const { cardId, targetSuit, targetRank } = (action.payload as {
      cardId: string;
      targetSuit?: NormalSuit;
      targetRank?: number;
    }) ?? {};

    const card = current.hand.find((c) => c.id === cardId);
    if (!card) return { state, error: 'カードが見つかりません' };

    const board: Record<NormalSuit, boolean[]> = {
      spade: [...state.board.spade],
      heart: [...state.board.heart],
      diamond: [...state.board.diamond],
      club: [...state.board.club],
    };
    const jokerSlots = { ...state.jokerSlots };

    let logText = '';
    if (card.suit === 'joker') {
      if (!targetSuit || !targetRank || !canPlaceNormalCard(targetSuit, targetRank, state)) {
        return { state, error: 'ジョーカーを置く位置が無効です' };
      }
      board[targetSuit][targetRank] = true;
      jokerSlots[`${targetSuit}-${targetRank}`] = card.id;
      logText = `${current.name} が ジョーカー を ${targetSuit} ${targetRank} の位置に出しました`;
    } else {
      const suit = card.suit as NormalSuit;
      const slotKey = `${suit}-${card.rank}`;
      const isReplacingJoker = Boolean(jokerSlots[slotKey]);
      if (!isReplacingJoker && !canPlaceNormalCard(suit, card.rank, state)) {
        return { state, error: 'そのカードはまだ出せません' };
      }
      board[suit][card.rank] = true;
      if (isReplacingJoker) {
        delete jokerSlots[slotKey];
      }
      logText = `${current.name} が ${formatCardShort(card)} を出しました`;
    }

    const newHand = current.hand.filter((c) => c.id !== cardId);
    const finishedOrder = [...state.finishedOrder];
    let finishRank: number | null = null;
    if (newHand.length === 0) {
      finishRank = finishedOrder.length + 1;
      finishedOrder.push(current.id);
      logText += ` 🎉${finishRank}位上がり！`;
    }

    const players = state.players.map((p, idx) =>
      idx === state.turnIndex ? { ...p, hand: newHand, finishRank } : p
    );

    return {
      state: advanceTurnAndCheckEnd({
        ...state,
        players,
        board,
        jokerSlots,
        finishedOrder,
        lastLog: logText,
      }),
    };
  }

  return { state, error: '不明なアクションです' };
}

function computeSuitDistances(row: boolean[], tunnel: boolean): number[] {
  const dist = Array(14).fill(99);
  const queue: number[] = [];
  for (let r = 1; r <= 13; r++) {
    if (row[r]) {
      dist[r] = 0;
      queue.push(r);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const neighbors: number[] = [];
    if (cur > 1) neighbors.push(cur - 1);
    else if (tunnel) neighbors.push(13);
    if (cur < 13) neighbors.push(cur + 1);
    else if (tunnel) neighbors.push(1);

    for (const nxt of neighbors) {
      if (dist[nxt] > dist[cur] + 1) {
        dist[nxt] = dist[cur] + 1;
        queue.push(nxt);
      }
    }
  }
  return dist;
}

function evaluateSevensPlacement(
  suit: NormalSuit,
  rank: number,
  hand: Card[],
  state: SevensInternalState,
  difficulty: CpuDifficulty,
  oppPressure: { lockMultiplier: number; minOppHand: number }
): { score: number; myDownstream: number; oppDownstream: number; isJokerOverwrite: boolean } {
  const isJokerOverwrite = Boolean(state.jokerSlots[`${suit}-${rank}`]);
  const row = state.board[suit];

  // ジョーカー上書きカードは盤面を一切広げない完全な「安全パス札」
  if (isJokerOverwrite) {
    if (difficulty === 'strongest') {
      // 通常は温存しておき、他に相手を利する悪手しかない時に使うと絶大な効果
      return { score: -18, myDownstream: 0, oppDownstream: 0, isJokerOverwrite: true };
    }
    return { score: 8, myDownstream: 0, oppDownstream: 0, isJokerOverwrite: true };
  }

  const downstreamRanks: number[] = [];
  if (rank < 7) {
    for (let r = rank - 1; r >= 1; r--) {
      if (!row[r]) downstreamRanks.push(r);
    }
    if (state.rules.tunnel && !row[13]) {
      for (let r = 13; r >= 8; r--) {
        if (!row[r]) downstreamRanks.push(r);
        else break;
      }
    }
  } else if (rank > 7) {
    for (let r = rank + 1; r <= 13; r++) {
      if (!row[r]) downstreamRanks.push(r);
    }
    if (state.rules.tunnel && !row[1]) {
      for (let r = 1; r <= 6; r++) {
        if (!row[r]) downstreamRanks.push(r);
        else break;
      }
    }
  }

  let myDownstream = 0;
  let myExtremeWeight = 0;
  for (const r of downstreamRanks) {
    if (hand.some((c) => c.suit === suit && c.rank === r)) {
      myDownstream++;
      myExtremeWeight += Math.abs(r - 7);
    }
  }
  const oppDownstream = Math.max(0, downstreamRanks.length - myDownstream);

  const nextImmediateRank =
    rank < 7
      ? rank > 1
        ? rank - 1
        : state.rules.tunnel
        ? 13
        : -1
      : rank < 13
      ? rank + 1
      : state.rules.tunnel
      ? 1
      : -1;
  const iHaveNextImmediate =
    nextImmediateRank >= 1 && hand.some((c) => c.suit === suit && c.rank === nextImmediateRank);

  // normal: 控えめなロック評価・基本的な自分の奥札救出のみ
  if (difficulty === 'normal') {
    let score = myDownstream * 30 + myExtremeWeight * 4;
    if (iHaveNextImmediate) score += 16;
    score -= oppDownstream * 10;
    return { score, myDownstream, oppDownstream, isJokerOverwrite: false };
  }

  let score = 0;
  score += myDownstream * 42 + myExtremeWeight * 8;
  if (iHaveNextImmediate) score += 35;

  if (difficulty === 'strongest') {
    // トンネル最短経路評価：この1手を置いた前後で自分の残りカード・相手の未配置カードの最短距離がどれだけ縮むか計算
    const distBefore = computeSuitDistances(row, state.rules.tunnel);
    const nextRow = [...row];
    nextRow[rank] = true;
    const distAfter = computeSuitDistances(nextRow, state.rules.tunnel);

    let myDistGain = 0;
    let oppDistGain = 0;
    let myTrueRescueCount = 0;
    let oppTrueBenefitCount = 0;

    for (let r = 1; r <= 13; r++) {
      if (r === rank || row[r]) continue;
      const gain = distBefore[r] - distAfter[r];
      if (gain <= 0) continue;
      const mine = hand.some((c) => c.suit === suit && c.rank === r);
      if (mine) {
        myDistGain += gain;
        myTrueRescueCount++;
      } else {
        oppDistGain += gain;
        oppTrueBenefitCount++;
      }
    }

    // トンネル等で反対側から既に開通している自分のカードに無駄に手を割かず、真に距離を縮める手を評価
    score += myDistGain * 14 + myTrueRescueCount * 16;
    score -= oppDistGain * 7 * oppPressure.lockMultiplier;

    // 相手がパス上限ギリギリ・手札少ない時はロックの重要度を大幅増幅
    if (myTrueRescueCount === 0 && oppTrueBenefitCount > 0) {
      score -= (oppTrueBenefitCount * 56 + 42) * oppPressure.lockMultiplier;
    } else if (myDownstream === 0 && oppDownstream > 0) {
      score -= (oppDownstream * 48 + 30) * oppPressure.lockMultiplier;
    } else {
      score -= oppDownstream * 14 * oppPressure.lockMultiplier;
    }

    // 相手が上がり寸前の時は、直後を自分が押さえていない開放手を強く嫌う
    if (oppPressure.minOppHand <= 3 && !iHaveNextImmediate && oppTrueBenefitCount > 0) {
      score -= 35;
    }

    // AやKなどの端札は他に開く先がないため、自分の奥札を救出しない限り優先して消化しても悪くない
    if (oppTrueBenefitCount === 0 && myTrueRescueCount === 0) {
      score += 18;
    }

    return {
      score,
      myDownstream: myTrueRescueCount,
      oppDownstream: oppTrueBenefitCount,
      isJokerOverwrite: false,
    };
  }

  // strong: 既存のバランス型ロック＋救出評価
  if (myDownstream === 0 && oppDownstream > 0) {
    score -= oppDownstream * 48 + 30;
  } else {
    score -= oppDownstream * 14;
  }

  return { score, myDownstream, oppDownstream, isJokerOverwrite: false };
}

export function computeSevensBotAction(
  state: SevensInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } {
  const bot = state.players[state.turnIndex];
  const hand = bot.hand;

  const normalPlayable = hand.filter((c) => {
    if (c.suit === 'joker') return false;
    const suit = c.suit as NormalSuit;
    const isReplacingJoker = Boolean(state.jokerSlots[`${suit}-${c.rank}`]);
    return isReplacingJoker || canPlaceNormalCard(suit, c.rank, state);
  });

  // 最後の1枚が出せるなら全難易度で迷わず出して上がる
  if (hand.length === 1 && normalPlayable.length === 1) {
    return { type: 'play', payload: { cardId: normalPlayable[0].id } };
  }

  const joker = hand.find((c) => c.suit === 'joker');
  if (hand.length === 1 && joker) {
    const positions = getPlayablePositionsForJoker(state);
    if (positions.length > 0) {
      return {
        type: 'play',
        payload: { cardId: joker.id, targetSuit: positions[0].suit, targetRank: positions[0].rank },
      };
    }
  }

  const remainingPasses =
    state.rules.passLimit >= 99 ? 99 : Math.max(0, state.rules.passLimit - bot.passesUsed);

  // 相手の残りパス回数・手札枚数からロック圧力を算出（strongest 用）
  const activeOpps = state.players.filter(
    (p, idx) => idx !== state.turnIndex && p.finishRank === null && !p.eliminated
  );
  const minOppPasses =
    activeOpps.length > 0
      ? Math.min(
          ...activeOpps.map((p) =>
            state.rules.passLimit >= 99 ? 99 : Math.max(0, state.rules.passLimit - p.passesUsed)
          )
        )
      : 99;
  const minOppHand =
    activeOpps.length > 0 ? Math.min(...activeOpps.map((p) => p.hand.length)) : 99;

  let lockMultiplier = 1.0;
  if (difficulty === 'strongest') {
    if (state.rules.passLimit < 99) {
      if (minOppPasses === 0) lockMultiplier = 2.1; // 次のパスでドボン！徹底ロック
      else if (minOppPasses === 1) lockMultiplier = 1.65;
      else if (minOppPasses === 2) lockMultiplier = 1.25;
    }
    if (minOppHand <= 3) lockMultiplier = Math.max(lockMultiplier, 1.45);
  }
  const oppPressure = { lockMultiplier, minOppHand };

  const scoredNormals = normalPlayable.map((c) => {
    const evalRes = evaluateSevensPlacement(
      c.suit as NormalSuit,
      c.rank,
      hand,
      state,
      difficulty,
      oppPressure
    );
    return { card: c, ...evalRes };
  });
  scoredNormals.sort((a, b) => b.score - a.score);

  // normal: 戦略パスなし、通常手があればランダムノイズ付きで選択、ジョーカーは通常手がない時だけ使用
  if (difficulty === 'normal') {
    if (scoredNormals.length > 0) {
      const chosen =
        pickScoredMove(
          scoredNormals.map((item) => ({ move: item.card, score: item.score })),
          'normal',
          { normalNoise: 45, normalTopK: 4 }
        ) ?? scoredNormals[0].card;
      return { type: 'play', payload: { cardId: chosen.id } };
    }
    if (joker) {
      const positions = getPlayablePositionsForJoker(state);
      if (positions.length > 0) {
        const jCandidates = positions.map((pos) => ({
          move: pos,
          score: evaluateSevensPlacement(pos.suit, pos.rank, hand, state, 'normal', oppPressure).score,
        }));
        const chosenPos =
          pickScoredMove(jCandidates, 'normal', { normalNoise: 40, normalTopK: 4 }) ?? positions[0];
        return {
          type: 'play',
          payload: { cardId: joker.id, targetSuit: chosenPos.suit, targetRank: chosenPos.rank },
        };
      }
    }
    return { type: 'pass' };
  }

  // ジョーカーの最適配置候補を計算（strong / strongest）
  let bestJokerAction: {
    suit: NormalSuit;
    rank: number;
    score: number;
    myDownstream: number;
    oppDownstream: number;
    iHaveExact: boolean;
  } | null = null;
  if (joker) {
    const positions = getPlayablePositionsForJoker(state);
    for (const pos of positions) {
      const evalRes = evaluateSevensPlacement(
        pos.suit,
        pos.rank,
        hand,
        state,
        difficulty,
        oppPressure
      );
      const iHaveExact = hand.some((c) => c.suit === pos.suit && c.rank === pos.rank);
      // strongestでは実カード持ちなら「将来の安全パス札」を生み出せるため高加点
      const exactBonus = difficulty === 'strongest' ? (iHaveExact ? 42 : 0) : iHaveExact ? 25 : 0;
      const jScore = evalRes.score + exactBonus;
      if (!bestJokerAction || jScore > bestJokerAction.score) {
        bestJokerAction = {
          suit: pos.suit,
          rank: pos.rank,
          score: jScore,
          myDownstream: evalRes.myDownstream,
          oppDownstream: evalRes.oppDownstream,
          iHaveExact,
        };
      }
    }
  }

  // strongest: パス予算 vs ロック期間・ジョーカー温存・上書き札活用の精密判断
  if (difficulty === 'strongest') {
    const overwriteMove = scoredNormals.find((m) => m.isJokerOverwrite);
    const nonOverwriteNormals = scoredNormals.filter((m) => !m.isJokerOverwrite);
    const bestNonOverwrite = nonOverwriteNormals[0];

    // 1. ジョーカーで自分の詰まった奥札を一気に開通できるなら積極活用（パス残が少ない時は緊急脱出用に少し温存）
    const jokerReserveMargin = remainingPasses <= 1 ? 55 : 28;
    if (
      joker &&
      bestJokerAction &&
      bestJokerAction.myDownstream >= 2 &&
      (!bestNonOverwrite || bestJokerAction.score > bestNonOverwrite.score + jokerReserveMargin)
    ) {
      return {
        type: 'play',
        payload: {
          cardId: joker.id,
          targetSuit: bestJokerAction.suit,
          targetRank: bestJokerAction.rank,
        },
      };
    }

    // 2. 生産的な通常手（相手ロックを壊さない手、または自分の奥札を救う手）がある場合
    if (bestNonOverwrite && bestNonOverwrite.score > -25) {
      return { type: 'play', payload: { cardId: bestNonOverwrite.card.id } };
    }

    // 3. 通常手がすべて「相手を利する悪手」しかなく、ジョーカー上書き札（安全パス札）を持っているならそれを切る！
    if (overwriteMove && (!bestNonOverwrite || bestNonOverwrite.score < -25)) {
      return { type: 'play', payload: { cardId: overwriteMove.card.id } };
    }

    // 4. パス予算 vs ロック効果の戦略的パス判定
    if (bestNonOverwrite) {
      const unlocksOpponent =
        bestNonOverwrite.myDownstream === 0 && bestNonOverwrite.oppDownstream >= 1;
      const canPassSafely = remainingPasses >= 1;
      const hasPassAdvantage =
        state.rules.passLimit >= 99 ||
        remainingPasses > minOppPasses ||
        (remainingPasses >= 2 && bestNonOverwrite.oppDownstream >= 2);
      const shouldForceDobon =
        state.rules.passLimit < 99 &&
        minOppPasses <= 1 &&
        remainingPasses >= 1 &&
        unlocksOpponent;

      if (
        canPassSafely &&
        hand.length >= 3 &&
        ((unlocksOpponent && (shouldForceDobon || (hasPassAdvantage && bestNonOverwrite.oppDownstream >= 2))) ||
          (bestNonOverwrite.score <= -90 && remainingPasses >= 2))
      ) {
        return { type: 'pass' };
      }
      return { type: 'play', payload: { cardId: bestNonOverwrite.card.id } };
    }

    if (overwriteMove) {
      return { type: 'play', payload: { cardId: overwriteMove.card.id } };
    }

    // 通常手がない場合：ドボン回避（remainingPasses === 0）または自分の奥を開けるならジョーカー投入
    if (
      joker &&
      bestJokerAction &&
      (remainingPasses === 0 ||
        (remainingPasses <= 1 && minOppPasses >= 1) ||
        bestJokerAction.myDownstream >= 1 ||
        bestJokerAction.iHaveExact)
    ) {
      return {
        type: 'play',
        payload: {
          cardId: joker.id,
          targetSuit: bestJokerAction.suit,
          targetRank: bestJokerAction.rank,
        },
      };
    }

    return { type: 'pass' };
  }

  // strong: 既存の戦術ヒューリスティック（軽いゆらぎ付き）
  if (
    joker &&
    bestJokerAction &&
    bestJokerAction.myDownstream >= 2 &&
    (scoredNormals.length === 0 || bestJokerAction.score > scoredNormals[0].score + 35)
  ) {
    return {
      type: 'play',
      payload: {
        cardId: joker.id,
        targetSuit: bestJokerAction.suit,
        targetRank: bestJokerAction.rank,
      },
    };
  }

  if (scoredNormals.length > 0) {
    const best = scoredNormals[0];
    if (
      best.myDownstream === 0 &&
      best.oppDownstream >= 2 &&
      remainingPasses >= 2 &&
      hand.length >= 3
    ) {
      return { type: 'pass' };
    }
    const chosen =
      pickScoredMove(
        scoredNormals.map((item) => ({ move: item.card, score: item.score })),
        'strong',
        { strongNoise: 12, strongTopK: 2 }
      ) ?? best.card;
    return { type: 'play', payload: { cardId: chosen.id } };
  }

  if (joker && bestJokerAction && (remainingPasses <= 1 || bestJokerAction.myDownstream >= 1)) {
    return {
      type: 'play',
      payload: {
        cardId: joker.id,
        targetSuit: bestJokerAction.suit,
        targetRank: bestJokerAction.rank,
      },
    };
  }

  return { type: 'pass' };
}

export function sanitizeSevensState(state: SevensInternalState, playerId: string): SevensClientState {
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
      passesUsed: p.passesUsed,
      eliminated: p.eliminated,
      finishRank: p.finishRank,
    })),
    board: state.board,
    jokerSlots: state.jokerSlots,
    turnPlayerId: state.players[state.turnIndex]?.id ?? '',
    phase: state.phase,
    lastLog: state.lastLog,
  };
}
