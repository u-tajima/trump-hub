import { type Card, type Suit, formatCardShort, formatRank } from '../types/card';
import type { CpuDifficulty, DaifugoRules, PlayerInfo } from '../types/game';
import { createDeck, daifugoStrength, dealCards, shuffle, sortCardsByRank } from '../utils/deck';
import { pickScoredMove } from './botUtils';

export type PlayKind = 'single' | 'group' | 'staircase';

export interface TablePlay {
  playerId: string;
  cards: Card[];
  kind: PlayKind;
  effectiveRank: number;
  length: number;
  suits: Suit[];
  isJokerSingle: boolean;
}

export type DaifugoPendingEffect =
  | { type: 'sevenPass'; playerId: string; count: number }
  | { type: 'tenDiscard'; playerId: string; count: number }
  | { type: 'queenBomber'; playerId: string };

export interface DaifugoPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  hand: Card[];
  passed: boolean;
  finishRank: number | null;
  foulFinish: boolean;
}

export interface DaifugoInternalState {
  rules: DaifugoRules;
  players: DaifugoPlayerState[];
  turnIndex: number;
  table: TablePlay[];
  revolution: boolean;
  elevenBack: boolean;
  suitLock: Suit[] | null;
  numberLock: boolean;
  pendingEffect: DaifugoPendingEffect | null;
  lastPlayerId: string | null;
  finishedOrder: string[];
  foulOrder: string[];
  winnerIdsLastGame: string[];
  playedCardIds?: string[];
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface DaifugoViewPlayer {
  id: string;
  name: string;
  isBot: boolean;
  handCount: number;
  passed: boolean;
  finishRank: number | null;
  foulFinish: boolean;
}

export interface DaifugoClientState {
  rules: DaifugoRules;
  myId: string;
  myHand: Card[];
  players: DaifugoViewPlayer[];
  turnPlayerId: string;
  tableTop: TablePlay | null;
  tableCount: number;
  revolution: boolean;
  elevenBack: boolean;
  suitLock: Suit[] | null;
  numberLock: boolean;
  pendingEffect: DaifugoPendingEffect | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export function initDaifugo(
  playersInfo: PlayerInfo[],
  rules: DaifugoRules,
  previousFinishedOrder: string[] = []
): DaifugoInternalState {
  const deck = shuffle(createDeck(rules.jokerCount));
  const dealt = dealCards(deck, playersInfo.length);

  const players: DaifugoPlayerState[] = playersInfo.map((p, idx) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    hand: sortCardsByRank(dealt[idx], true),
    passed: false,
    finishRank: null,
    foulFinish: false,
  }));

  let startIdx = players.findIndex((p) => p.hand.some((c) => c.suit === 'diamond' && c.rank === 3));
  if (startIdx < 0) startIdx = 0;

  return {
    rules,
    players,
    turnIndex: startIdx,
    table: [],
    revolution: false,
    elevenBack: false,
    suitLock: null,
    numberLock: false,
    pendingEffect: null,
    lastPlayerId: null,
    finishedOrder: [],
    foulOrder: [],
    winnerIdsLastGame: previousFinishedOrder,
    playedCardIds: [],
    phase: 'playing',
    lastLog: `${players[startIdx].name} のターンからスタート`,
  };
}

function isReversed(state: DaifugoInternalState): boolean {
  return state.revolution !== state.elevenBack;
}

export function parsePlay(cards: Card[], rules: DaifugoRules): Omit<TablePlay, 'playerId'> | null {
  if (cards.length === 0) return null;
  const normals = cards.filter((c) => c.suit !== 'joker');

  if (cards.length === 1) {
    const c = cards[0];
    if (c.suit === 'joker') {
      return {
        cards,
        kind: 'single',
        effectiveRank: 99,
        length: 1,
        suits: [],
        isJokerSingle: true,
      };
    }
    return {
      cards,
      kind: 'single',
      effectiveRank: daifugoStrength(c.rank),
      length: 1,
      suits: [c.suit],
      isJokerSingle: false,
    };
  }

  if (normals.length === 0) {
    return {
      cards,
      kind: 'group',
      effectiveRank: 99,
      length: cards.length,
      suits: [],
      isJokerSingle: false,
    };
  }

  const allSameRank = normals.every((c) => c.rank === normals[0].rank);
  if (allSameRank) {
    return {
      cards,
      kind: 'group',
      effectiveRank: daifugoStrength(normals[0].rank),
      length: cards.length,
      suits: normals.map((c) => c.suit).sort(),
      isJokerSingle: false,
    };
  }

  if (rules.staircase && cards.length >= 3 && normals.length >= 1) {
    const suit = normals[0].suit;
    if (!normals.every((c) => c.suit === suit)) return null;

    const strengths = normals.map((c) => daifugoStrength(c.rank)).sort((a, b) => a - b);
    for (let i = 1; i < strengths.length; i++) {
      if (strengths[i] === strengths[i - 1]) return null;
    }

    const minS = strengths[0];
    const maxS = strengths[strengths.length - 1];
    const span = maxS - minS + 1;
    if (span > cards.length) return null;

    const remainingJokers = cards.length - span;
    const lowestPossible = Math.max(3, minS - remainingJokers);
    return {
      cards: [...cards].sort((a, b) => daifugoStrength(a.rank) - daifugoStrength(b.rank)),
      kind: 'staircase',
      effectiveRank: lowestPossible,
      length: cards.length,
      suits: [suit],
      isJokerSingle: false,
    };
  }

  return null;
}

function isSandstormPlay(cards: Card[], rules: DaifugoRules): boolean {
  if (!rules.sandstorm || cards.length !== 3) return false;
  return cards.every((c) => c.suit === 'joker' || c.rank === 3) && cards.some((c) => c.rank === 3);
}

export function canPlayOnTable(
  cards: Card[],
  state: DaifugoInternalState
): { ok: boolean; reason?: string; parsed?: Omit<TablePlay, 'playerId'> } {
  const parsed = parsePlay(cards, state.rules);
  if (!parsed) {
    return { ok: false, reason: 'その組み合わせでは出せません' };
  }

  const top = state.table.length > 0 ? state.table[state.table.length - 1] : null;
  if (!top) {
    return { ok: true, parsed };
  }

  if (isSandstormPlay(cards, state.rules)) {
    return { ok: true, parsed };
  }

  if (
    state.rules.spade3Return &&
    top.isJokerSingle &&
    parsed.kind === 'single' &&
    cards[0].suit === 'spade' &&
    cards[0].rank === 3
  ) {
    return { ok: true, parsed };
  }

  if (parsed.kind !== top.kind || parsed.length !== top.length) {
    return { ok: false, reason: '場と同じ枚数・出し方で出してください' };
  }

  if (state.suitLock && state.suitLock.length > 0 && !parsed.isJokerSingle) {
    if (parsed.kind === 'staircase') {
      if (parsed.suits[0] !== state.suitLock[0]) {
        return { ok: false, reason: 'スートしばり中です' };
      }
    } else {
      const normalSuits = cards.filter((c) => c.suit !== 'joker').map((c) => c.suit);
      if (!normalSuits.every((s) => state.suitLock!.includes(s))) {
        return { ok: false, reason: 'スートしばり中です' };
      }
    }
  }

  const rev = isReversed(state);
  if (parsed.isJokerSingle || parsed.effectiveRank === 99) {
    if (top.effectiveRank === 99) {
      return { ok: false, reason: 'ジョーカーにはより強いカードを出せません' };
    }
    return { ok: true, parsed };
  }
  if (top.isJokerSingle || top.effectiveRank === 99) {
    return { ok: false, reason: 'ジョーカーには♠3返しのみ出せます' };
  }

  if (state.numberLock) {
    const expectedRank = rev ? top.effectiveRank - 1 : top.effectiveRank + 1;
    if (parsed.effectiveRank !== expectedRank) {
      return { ok: false, reason: '激しば（数しばり）中です！連番のみ出せます' };
    }
    return { ok: true, parsed };
  }

  const stronger = rev
    ? parsed.effectiveRank < top.effectiveRank
    : parsed.effectiveRank > top.effectiveRank;

  if (!stronger) {
    return { ok: false, reason: rev ? '場より弱いカードが必要です' : '場より強いカードが必要です' };
  }

  return { ok: true, parsed };
}

function isFoulFinishCards(cards: Card[], state: DaifugoInternalState): boolean {
  if (!state.rules.banFinishStrong) return false;
  const rev = isReversed(state);
  for (const c of cards) {
    if (c.suit === 'joker') return true;
    if (state.rules.eightCut && c.rank === 8) return true;
    if (!rev && c.rank === 2) return true;
    if (rev && c.rank === 3) return true;
  }
  const top = state.table.length > 0 ? state.table[state.table.length - 1] : null;
  if (
    state.rules.spade3Return &&
    top?.isJokerSingle &&
    cards.length === 1 &&
    cards[0].suit === 'spade' &&
    cards[0].rank === 3
  ) {
    return true;
  }
  return false;
}

function clearTable(state: DaifugoInternalState, nextTurnIdx: number, log: string): DaifugoInternalState {
  const players = state.players.map((p) => ({ ...p, passed: false }));
  return {
    ...state,
    players,
    table: [],
    elevenBack: false,
    suitLock: null,
    numberLock: false,
    pendingEffect: null,
    lastPlayerId: null,
    turnIndex: nextTurnIdx,
    lastLog: log,
  };
}

function findNextActivePlayerIndex(
  state: DaifugoInternalState,
  fromIdx: number,
  includePassed = false,
  skipSteps = 1
): number {
  const n = state.players.length;
  let cur = fromIdx;
  for (let k = 0; k < skipSteps; k++) {
    for (let step = 1; step <= n; step++) {
      const idx = (cur + step) % n;
      const p = state.players[idx];
      if (p.finishRank === null && !p.foulFinish && (includePassed || !p.passed)) {
        cur = idx;
        break;
      }
    }
  }
  return cur;
}

function finalizeIfGameOver(state: DaifugoInternalState): DaifugoInternalState {
  const remaining = state.players.filter((p) => p.finishRank === null && !p.foulFinish);
  if (remaining.length <= 1) {
    const players = [...state.players];
    const finishedOrder = [...state.finishedOrder];
    if (remaining.length === 1) {
      finishedOrder.push(remaining[0].id);
    }
    const fullOrder = [...finishedOrder, ...state.foulOrder];
    fullOrder.forEach((id, idx) => {
      const p = players.find((pl) => pl.id === id);
      if (p) p.finishRank = idx + 1;
    });
    return {
      ...state,
      players,
      finishedOrder: fullOrder,
      pendingEffect: null,
      phase: 'finished',
      lastLog: `ゲーム終了！ 大富豪: ${players.find((p) => p.finishRank === 1)?.name ?? ''}`,
    };
  }
  return state;
}

function checkPlayerFinish(
  state: DaifugoInternalState,
  playerIdx: number
): DaifugoInternalState {
  const p = state.players[playerIdx];
  if (p.hand.length > 0 || p.finishRank !== null || p.foulFinish) return state;

  const players = state.players.map((pl) => ({ ...pl }));
  const finishedOrder = [...state.finishedOrder];
  const foulOrder = [...state.foulOrder];
  const rank = finishedOrder.length + 1;
  players[playerIdx].finishRank = rank;
  finishedOrder.push(p.id);
  let logText = `${state.lastLog} / ${p.name} ${rank}位上がり`;

  if (
    state.rules.miyakoochi &&
    rank === 1 &&
    state.winnerIdsLastGame.length > 0 &&
    state.winnerIdsLastGame[0] !== p.id
  ) {
    const prevKing = players.find((pl) => pl.id === state.winnerIdsLastGame[0]);
    if (prevKing && prevKing.finishRank === null && !prevKing.foulFinish) {
      prevKing.foulFinish = true;
      prevKing.hand = [];
      foulOrder.unshift(prevKing.id);
      logText += ` [${prevKing.name} 都落ち]`;
    }
  }

  return finalizeIfGameOver({
    ...state,
    players,
    finishedOrder,
    foulOrder,
    lastLog: logText,
  });
}

function advanceTurnAfterPlay(
  state: DaifugoInternalState,
  actorIdx: number,
  stepCount = 1
): DaifugoInternalState {
  const activeUnpassed = state.players.filter(
    (p) => p.finishRank === null && !p.foulFinish && !p.passed
  );
  const actor = state.players[actorIdx];

  if (
    activeUnpassed.length === 0 ||
    (activeUnpassed.length === 1 && activeUnpassed[0].id === actor.id)
  ) {
    let resumeIdx = actorIdx;
    if (actor.finishRank !== null || actor.foulFinish) {
      resumeIdx = findNextActivePlayerIndex(state, actorIdx, true, 1);
    }
    return clearTable(
      state,
      resumeIdx,
      `${state.lastLog} → 場が流れました（${state.players[resumeIdx].name} の親番）`
    );
  }

  const nextIdx = findNextActivePlayerIndex(state, actorIdx, false, stepCount);
  if (nextIdx === actorIdx) {
    return clearTable(
      state,
      actorIdx,
      `${state.lastLog} → 全員スキップで場が流れました（${actor.name} の親番）`
    );
  }
  return { ...state, turnIndex: nextIdx };
}

export function applyDaifugoAction(
  state: DaifugoInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: DaifugoInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }

  // 特殊効果解決フェーズ (7渡し / 10捨て / Qボンバー)
  if (state.pendingEffect) {
    const eff = state.pendingEffect;
    if (eff.playerId !== playerId) {
      return { state, error: '効果の選択待ちです' };
    }
    const actorIdx = state.players.findIndex((p) => p.id === playerId);
    const actor = state.players[actorIdx];

    if (eff.type === 'sevenPass' && action.type === 'resolveSevenPass') {
      const cardIds = Array.from(new Set((action.payload as { cardIds?: string[] })?.cardIds ?? []));
      const need = Math.min(eff.count, actor.hand.length);
      const passedCards = actor.hand.filter((c) => cardIds.includes(c.id));
      if (passedCards.length !== need) {
        return { state, error: `渡すカードを ${need}枚 選んでください` };
      }
      const nextReceiverIdx = findNextActivePlayerIndex(state, actorIdx, true, 1);
      const players = state.players.map((p, idx) => {
        if (idx === actorIdx) return { ...p, hand: p.hand.filter((c) => !cardIds.includes(c.id)) };
        if (idx === nextReceiverIdx) return { ...p, hand: sortCardsByRank([...p.hand, ...passedCards], true) };
        return p;
      });
      let nextState: DaifugoInternalState = {
        ...state,
        players,
        pendingEffect: null,
        lastLog: `${actor.name} が ${players[nextReceiverIdx].name} に ${passedCards.length}枚 渡しました`,
      };
      nextState = checkPlayerFinish(nextState, actorIdx);
      if (nextState.phase === 'finished') return { state: nextState };
      const topCards = nextState.table[nextState.table.length - 1]?.cards ?? [];
      const fiveCount = nextState.rules.fiveSkip ? topCards.filter((c) => c.rank === 5).length : 0;
      nextState = advanceTurnAfterPlay(nextState, actorIdx, 1 + fiveCount);
      return { state: nextState };
    }

    if (eff.type === 'tenDiscard' && action.type === 'resolveTenDiscard') {
      const cardIds = Array.from(new Set((action.payload as { cardIds?: string[] })?.cardIds ?? []));
      const need = Math.min(eff.count, actor.hand.length);
      const discardedCards = actor.hand.filter((c) => cardIds.includes(c.id));
      if (discardedCards.length !== need) {
        return { state, error: `捨てるカードを ${need}枚 選んでください` };
      }
      const players = state.players.map((p, idx) =>
        idx === actorIdx ? { ...p, hand: p.hand.filter((c) => !cardIds.includes(c.id)) } : p
      );
      let nextState: DaifugoInternalState = {
        ...state,
        players,
        pendingEffect: null,
        lastLog: `${actor.name} が10捨てで ${need}枚 捨てました`,
      };
      nextState = checkPlayerFinish(nextState, actorIdx);
      if (nextState.phase === 'finished') return { state: nextState };
      const topCards = nextState.table[nextState.table.length - 1]?.cards ?? [];
      const fiveCount = nextState.rules.fiveSkip ? topCards.filter((c) => c.rank === 5).length : 0;
      nextState = advanceTurnAfterPlay(nextState, actorIdx, 1 + fiveCount);
      return { state: nextState };
    }

    if (eff.type === 'queenBomber' && action.type === 'resolveQueenBomber') {
      const targetRank = (action.payload as { rank?: number })?.rank;
      if (!targetRank || targetRank < 1 || targetRank > 13) {
        return { state, error: '1〜13の数字を選んでください' };
      }
      let removedTotal = 0;
      const bombedIds: string[] = [];
      const players = state.players.map((p) => {
        if (p.finishRank !== null || p.foulFinish) return p;
        const removed = p.hand.filter((c) => c.rank === targetRank);
        bombedIds.push(...removed.map((c) => c.id));
        const nextHand = p.hand.filter((c) => c.rank !== targetRank);
        removedTotal += p.hand.length - nextHand.length;
        return { ...p, hand: nextHand };
      });
      const prevPlayed = state.playedCardIds ?? [];
      const nextPlayedSet = new Set([...prevPlayed, ...bombedIds]);
      let nextState: DaifugoInternalState = {
        ...state,
        players,
        pendingEffect: null,
        playedCardIds: Array.from(nextPlayedSet),
        lastLog: `Qボンバー発動！ 「${formatRank(targetRank as Card['rank'])}」を計 ${removedTotal}枚 爆破しました`,
      };
      for (let i = 0; i < players.length; i++) {
        nextState = checkPlayerFinish(nextState, i);
        if (nextState.phase === 'finished') return { state: nextState };
      }
      const topCards = nextState.table[nextState.table.length - 1]?.cards ?? [];
      const fiveCount = nextState.rules.fiveSkip ? topCards.filter((c) => c.rank === 5).length : 0;
      nextState = advanceTurnAfterPlay(nextState, actorIdx, 1 + fiveCount);
      return { state: nextState };
    }

    return { state, error: '特殊効果の選択を完了してください' };
  }

  const currentPlayer = state.players[state.turnIndex];
  if (currentPlayer.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }

  if (action.type === 'pass') {
    const players = state.players.map((p, idx) =>
      idx === state.turnIndex ? { ...p, passed: true } : p
    );
    let nextState: DaifugoInternalState = {
      ...state,
      players,
      lastLog: `${currentPlayer.name} がパスしました`,
    };

    const activeUnpassed = players.filter(
      (p) => p.finishRank === null && !p.foulFinish && !p.passed
    );

    if (activeUnpassed.length === 0 || (activeUnpassed.length === 1 && activeUnpassed[0].id === state.lastPlayerId)) {
      const lastIdx = players.findIndex((p) => p.id === state.lastPlayerId);
      let resumeIdx = lastIdx >= 0 ? lastIdx : state.turnIndex;
      if (players[resumeIdx].finishRank !== null || players[resumeIdx].foulFinish) {
        resumeIdx = findNextActivePlayerIndex(nextState, resumeIdx, true, 1);
      }
      nextState = clearTable(nextState, resumeIdx, `場が流れました！ ${players[resumeIdx].name} のターン`);
      return { state: nextState };
    }

    nextState.turnIndex = findNextActivePlayerIndex(nextState, state.turnIndex, false, 1);
    return { state: nextState };
  }

  if (action.type === 'play') {
    const cardIds = (action.payload as { cardIds?: string[] })?.cardIds ?? [];
    const selectedCards = cardIds
      .map((id) => currentPlayer.hand.find((c) => c.id === id))
      .filter((c): c is Card => Boolean(c));

    if (selectedCards.length !== cardIds.length || selectedCards.length === 0) {
      return { state, error: '無効なカード選択です' };
    }

    const check = canPlayOnTable(selectedCards, state);
    if (!check.ok || !check.parsed) {
      return { state, error: check.reason };
    }

    const parsed = check.parsed;
    const prevTop = state.table.length > 0 ? state.table[state.table.length - 1] : null;
    const revBefore = isReversed(state);

    const newHand = currentPlayer.hand.filter((c) => !cardIds.includes(c.id));
    const players = state.players.map((p, idx) =>
      idx === state.turnIndex ? { ...p, hand: newHand } : p
    );

    let revolution = state.revolution;
    let elevenBack = state.elevenBack;
    let suitLock = state.suitLock;
    let numberLock = state.numberLock;
    const finishedOrder = [...state.finishedOrder];
    const foulOrder = [...state.foulOrder];
    const logs: string[] = [`${currentPlayer.name}: ${selectedCards.map(formatCardShort).join(' ')}`];

    // 革命 / 階段革命
    const isRevTrigger =
      (parsed.kind === 'group' && state.rules.revolution && selectedCards.length >= 4) ||
      (parsed.kind === 'staircase' && state.rules.kaidanRevolution && selectedCards.length >= 4);
    if (isRevTrigger) {
      revolution = !revolution;
      logs.push(revolution ? '[革命]' : '[革命返し]');
    }

    if (state.rules.elevenBack && selectedCards.some((c) => c.rank === 11)) {
      elevenBack = true;
      logs.push('[11バック]');
    }

    if (state.rules.suitLock && prevTop && !suitLock && !parsed.isJokerSingle && !prevTop.isJokerSingle) {
      if (parsed.suits.length > 0 && parsed.suits.length === prevTop.suits.length) {
        if (parsed.suits.every((s, i) => s === prevTop.suits[i])) {
          suitLock = parsed.suits;
          logs.push('[スートしばり]');
        }
      }
    }

    if (state.rules.numberLock && prevTop && !numberLock && !parsed.isJokerSingle && !prevTop.isJokerSingle) {
      const expectedStep = revBefore ? prevTop.effectiveRank - 1 : prevTop.effectiveRank + 1;
      if (parsed.effectiveRank === expectedStep) {
        numberLock = true;
        logs.push('[激しば]');
      }
    }

    const playerFinished = newHand.length === 0;
    let miyakoochiTriggered = false;
    if (playerFinished) {
      if (isFoulFinishCards(selectedCards, state)) {
        players[state.turnIndex].foulFinish = true;
        foulOrder.unshift(currentPlayer.id);
        logs.push('[反則上がり]');
      } else {
        const rank = finishedOrder.length + 1;
        players[state.turnIndex].finishRank = rank;
        finishedOrder.push(currentPlayer.id);
        logs.push(`[${rank}位上がり]`);

        if (
          state.rules.miyakoochi &&
          rank === 1 &&
          state.winnerIdsLastGame.length > 0 &&
          state.winnerIdsLastGame[0] !== currentPlayer.id
        ) {
          const prevKing = players.find((p) => p.id === state.winnerIdsLastGame[0]);
          if (prevKing && prevKing.finishRank === null && !prevKing.foulFinish) {
            prevKing.foulFinish = true;
            prevKing.hand = [];
            foulOrder.unshift(prevKing.id);
            miyakoochiTriggered = true;
            logs.push(`[${prevKing.name} 都落ち]`);
          }
        }
      }
    }

    const playEntry: TablePlay = { ...parsed, playerId: currentPlayer.id };
    const nextPlayedIds = Array.from(
      new Set([...(state.playedCardIds ?? []), ...selectedCards.map((c) => c.id)])
    );
    let nextState: DaifugoInternalState = {
      ...state,
      players,
      table: [...state.table, playEntry],
      revolution,
      elevenBack,
      suitLock,
      numberLock,
      lastPlayerId: currentPlayer.id,
      finishedOrder,
      foulOrder,
      playedCardIds: nextPlayedIds,
      lastLog: logs.join(' '),
    };

    nextState = finalizeIfGameOver(nextState);
    if (nextState.phase === 'finished') {
      return { state: nextState };
    }

    const isEightCut = state.rules.eightCut && selectedCards.some((c) => c.rank === 8);
    const isSpade3 =
      state.rules.spade3Return &&
      prevTop?.isJokerSingle &&
      selectedCards.length === 1 &&
      selectedCards[0].suit === 'spade' &&
      selectedCards[0].rank === 3;
    const isSandstorm = isSandstormPlay(selectedCards, state.rules);

    if (isEightCut || isSpade3 || isSandstorm) {
      const reason = isSandstorm ? '[砂嵐]' : isSpade3 ? '[スペ3返し]' : '[8切り]';
      let resumeIdx = state.turnIndex;
      if (players[resumeIdx].finishRank !== null || players[resumeIdx].foulFinish) {
        resumeIdx = findNextActivePlayerIndex(nextState, resumeIdx, true, 1);
      }
      nextState = clearTable(nextState, resumeIdx, `${logs.join(' ')} ${reason} 場が流れます`);
      return { state: nextState };
    }

    // 7渡し / 10捨て / Qボンバー (手札が残っている場合)
    if (newHand.length > 0) {
      const sevenCount = selectedCards.filter((c) => c.rank === 7).length;
      if (state.rules.sevenPass && sevenCount > 0) {
        nextState.pendingEffect = { type: 'sevenPass', playerId: currentPlayer.id, count: sevenCount };
        nextState.lastLog = `${logs.join(' ')} → 7渡し：渡すカードを${Math.min(sevenCount, newHand.length)}枚選択`;
        return { state: nextState };
      }

      const tenCount = selectedCards.filter((c) => c.rank === 10).length;
      if (state.rules.tenDiscard && tenCount > 0) {
        nextState.pendingEffect = { type: 'tenDiscard', playerId: currentPlayer.id, count: tenCount };
        nextState.lastLog = `${logs.join(' ')} → 10捨て：捨てるカードを${Math.min(tenCount, newHand.length)}枚選択`;
        return { state: nextState };
      }

      const queenCount = selectedCards.filter((c) => c.rank === 12).length;
      if (state.rules.queenBomber && queenCount > 0) {
        nextState.pendingEffect = { type: 'queenBomber', playerId: currentPlayer.id };
        nextState.lastLog = `${logs.join(' ')} → Qボンバー：爆破する数字を選択`;
        return { state: nextState };
      }
    }

    // 5飛び & 次のターン決定（他の未上がり者が全員パス済みなら場を流す）
    const fiveCount = state.rules.fiveSkip ? selectedCards.filter((c) => c.rank === 5).length : 0;
    const stepCount = 1 + fiveCount;
    nextState = advanceTurnAfterPlay(nextState, state.turnIndex, stepCount);
    if (miyakoochiTriggered) {
      nextState = finalizeIfGameOver(nextState);
    }
    return { state: nextState };
  }

  return { state, error: '不明なアクションです' };
}

function getCardTacticalValue(card: Card, state: DaifugoInternalState, rankCounts: Map<number, number>): number {
  if (card.suit === 'joker') return 200;
  const rev = isReversed(state);
  const baseStrength = daifugoStrength(card.rank);
  let val = rev ? (18 - baseStrength) * 8 : baseStrength * 8;

  if (state.rules.eightCut && card.rank === 8) val += 75;
  if (state.rules.elevenBack && card.rank === 11) val += 35;
  if (state.rules.fiveSkip && card.rank === 5) val += 30;
  if (state.rules.tenDiscard && card.rank === 10) val += 25;
  if (state.rules.sevenPass && card.rank === 7) val += 25;
  if (state.rules.queenBomber && card.rank === 12) val += 25;
  if (state.rules.spade3Return && card.suit === 'spade' && card.rank === 3) val += 50;
  if (state.rules.sandstorm && card.rank === 3 && (rankCounts.get(3) ?? 0) >= 2) val += 65;

  const count = rankCounts.get(card.rank) ?? 1;
  if (count >= 4) val += 90;
  else if (count === 3) val += 45;
  else if (count === 2) val += 22;

  return val;
}

function generateDaifugoCandidates(hand: Card[], state: DaifugoInternalState): Card[][] {
  const candidates: Card[][] = [];
  const seenKeys = new Set<string>();
  const pushCandidate = (cards: Card[]) => {
    const key = cards
      .map((c) => c.id)
      .sort()
      .join('|');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push(cards);
  };

  const jokers = hand.filter((c) => c.suit === 'joker');
  const normals = hand.filter((c) => c.suit !== 'joker');

  // 1. 単騎出し
  for (const c of hand) {
    pushCandidate([c]);
  }

  // 2. 同数字ペア・3枚・4枚（スートしばり対応のため全スート組み合わせ＋ジョーカー補助を列挙）
  const byRank = new Map<number, Card[]>();
  for (const c of normals) {
    const list = byRank.get(c.rank) ?? [];
    list.push(c);
    byRank.set(c.rank, list);
  }
  for (const list of byRank.values()) {
    const n = list.length;
    // 2枚組全通り
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        pushCandidate([list[i], list[j]]);
      }
    }
    // 3枚組全通り
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        for (let k = j + 1; k < n; k++) {
          pushCandidate([list[i], list[j], list[k]]);
        }
      }
    }
    // 4枚組
    if (n >= 4) {
      pushCandidate(list.slice(0, 4));
    }
    // ジョーカー1枚補助（スート一致ペア・トリプル・革命用4枚組）
    if (jokers.length >= 1) {
      for (let i = 0; i < n; i++) {
        pushCandidate([list[i], jokers[0]]);
        for (let j = i + 1; j < n; j++) {
          pushCandidate([list[i], list[j], jokers[0]]);
          for (let k = j + 1; k < n; k++) {
            pushCandidate([list[i], list[j], list[k], jokers[0]]);
          }
        }
      }
    }
    // ジョーカー2枚補助（トリプル・革命4枚組）
    if (jokers.length >= 2) {
      for (let i = 0; i < n; i++) {
        pushCandidate([list[i], jokers[0], jokers[1]]);
        for (let j = i + 1; j < n; j++) {
          pushCandidate([list[i], list[j], jokers[0], jokers[1]]);
        }
      }
    }
  }
  if (jokers.length >= 2) {
    pushCandidate(jokers.slice(0, 2));
  }

  // 3. 階段（3〜5枚、ジョーカー1枚補完含む）
  if (state.rules.staircase) {
    const bySuit = new Map<Suit, Card[]>();
    for (const c of normals) {
      const list = bySuit.get(c.suit) ?? [];
      list.push(c);
      bySuit.set(c.suit, list);
    }
    for (const list of bySuit.values()) {
      const sorted = [...list].sort((a, b) => daifugoStrength(a.rank) - daifugoStrength(b.rank));
      for (let i = 0; i < sorted.length; i++) {
        const seq: Card[] = [sorted[i]];
        for (let j = i + 1; j < sorted.length; j++) {
          const prevS = daifugoStrength(seq[seq.length - 1].rank);
          const curS = daifugoStrength(sorted[j].rank);
          if (curS === prevS + 1) {
            seq.push(sorted[j]);
            if (seq.length >= 3) {
              pushCandidate([...seq]);
              if (jokers.length >= 1 && seq.length === 3) {
                pushCandidate([...seq, jokers[0]]);
              }
            }
          } else if (curS === prevS + 2 && jokers.length >= 1) {
            // 1枚飛びをジョーカーで補完した階段（3〜4枚）
            const bridged = [...seq, sorted[j], jokers[0]];
            if (bridged.length >= 3) {
              pushCandidate(bridged);
            }
            // さらに直後の連続札があれば4枚階段として追加
            if (
              j + 1 < sorted.length &&
              daifugoStrength(sorted[j + 1].rank) === curS + 1 &&
              bridged.length === 3
            ) {
              pushCandidate([...seq, sorted[j], sorted[j + 1], jokers[0]]);
            }
            break;
          } else if (curS > prevS + 1) {
            break;
          }
        }
      }
    }
  }

  return candidates;
}

function getUnseenCardsForBot(state: DaifugoInternalState, botHand: Card[]): Card[] {
  const fullDeck = createDeck(state.rules.jokerCount);
  const knownIds = new Set<string>(botHand.map((c) => c.id));
  if (state.playedCardIds) {
    for (const id of state.playedCardIds) knownIds.add(id);
  }
  for (const play of state.table) {
    for (const c of play.cards) knownIds.add(c.id);
  }
  return fullDeck.filter((c) => !knownIds.has(c.id));
}

function willPlayClearTable(cards: Card[], parsed: Omit<TablePlay, 'playerId'>, state: DaifugoInternalState): boolean {
  const prevTop = state.table.length > 0 ? state.table[state.table.length - 1] : null;
  if (state.rules.eightCut && cards.some((c) => c.rank === 8)) return true;
  if (
    state.rules.spade3Return &&
    prevTop?.isJokerSingle &&
    cards.length === 1 &&
    cards[0].suit === 'spade' &&
    cards[0].rank === 3
  ) {
    return true;
  }
  if (isSandstormPlay(cards, state.rules)) return true;
  if (parsed.isJokerSingle && !state.rules.spade3Return) return true;
  const rev = isReversed(state);
  if (!rev && parsed.effectiveRank >= 15 && state.rules.jokerCount === 0) return true;
  if (rev && parsed.effectiveRank <= 3 && state.rules.jokerCount === 0) return true;
  return false;
}

interface UnseenThreatInfo {
  unseenCards: Card[];
  unseenJokers: number;
  unseenSpade3: boolean;
  maxOppHand: number;
  byRank: Map<number, Card[]>;
  byRankAndSuit: Map<number, Set<Suit>>;
}

function buildUnseenThreatInfo(state: DaifugoInternalState, botHand: Card[], maxOppHand: number): UnseenThreatInfo {
  const unseenCards = getUnseenCardsForBot(state, botHand);
  let unseenJokers = 0;
  let unseenSpade3 = false;
  const byRank = new Map<number, Card[]>();
  const byRankAndSuit = new Map<number, Set<Suit>>();

  for (const c of unseenCards) {
    if (c.suit === 'joker') {
      unseenJokers++;
    } else {
      if (c.suit === 'spade' && c.rank === 3) unseenSpade3 = true;
      const str = daifugoStrength(c.rank);
      const list = byRank.get(str) ?? [];
      list.push(c);
      byRank.set(str, list);
      const sSet = byRankAndSuit.get(str) ?? new Set<Suit>();
      sSet.add(c.suit);
      byRankAndSuit.set(str, sSet);
    }
  }
  return { unseenCards, unseenJokers, unseenSpade3, maxOppHand, byRank, byRankAndSuit };
}

function willPlayClearTableExact(
  cards: Card[],
  parsed: Omit<TablePlay, 'playerId'>,
  state: DaifugoInternalState,
  threats: UnseenThreatInfo
): boolean {
  if (willPlayClearTable(cards, parsed, state)) return true;

  // 相手が誰もこの枚数を返せない（ただし砂嵐3枚返しが可能なら除外）
  const sandstormPossible =
    state.rules.sandstorm &&
    threats.maxOppHand >= 3 &&
    (threats.byRank.get(3)?.length ?? 0) >= 1 &&
    (threats.byRank.get(3)?.length ?? 0) + threats.unseenJokers >= 3;

  if (parsed.isJokerSingle) {
    if (!state.rules.spade3Return || !threats.unseenSpade3) {
      return !sandstormPossible;
    }
    return false;
  }

  if (parsed.effectiveRank === 99) {
    return !sandstormPossible;
  }

  if (threats.maxOppHand < parsed.length && !sandstormPossible) {
    return true;
  }

  // 場に出した後の革命・11バック・スートしばり・激しば状態を計算
  const prevTop = state.table.length > 0 ? state.table[state.table.length - 1] : null;
  const revBefore = isReversed(state);
  const triggersRev =
    (parsed.kind === 'group' && state.rules.revolution && cards.length >= 4) ||
    (parsed.kind === 'staircase' && state.rules.kaidanRevolution && cards.length >= 4);
  const nextRevFlag = triggersRev ? !state.revolution : state.revolution;
  const next11Back = state.elevenBack || (state.rules.elevenBack && cards.some((c) => c.rank === 11));
  const nextRev = nextRevFlag !== next11Back;

  let nextSuitLock = state.suitLock;
  if (
    state.rules.suitLock &&
    prevTop &&
    !nextSuitLock &&
    !parsed.isJokerSingle &&
    !prevTop.isJokerSingle &&
    parsed.suits.length > 0 &&
    parsed.suits.length === prevTop.suits.length &&
    parsed.suits.every((s, i) => s === prevTop.suits[i])
  ) {
    nextSuitLock = parsed.suits;
  }

  let nextNumberLock = state.numberLock;
  if (
    state.rules.numberLock &&
    prevTop &&
    !nextNumberLock &&
    !parsed.isJokerSingle &&
    !prevTop.isJokerSingle
  ) {
    const expectedStep = revBefore ? prevTop.effectiveRank - 1 : prevTop.effectiveRank + 1;
    if (parsed.effectiveRank === expectedStep) {
      nextNumberLock = true;
    }
  }

  if (sandstormPossible) return false;

  // ジョーカー単騎・ジョーカー複数で返される可能性
  if (parsed.kind === 'single' && threats.unseenJokers > 0) return false;
  if (parsed.kind === 'group' && parsed.length === 2 && threats.unseenJokers >= 2) return false;

  // 通常の対抗札が未公開カードの中に存在するかチェック
  const checkStrengthRange = (): number[] => {
    if (nextNumberLock) {
      const target = nextRev ? parsed.effectiveRank - 1 : parsed.effectiveRank + 1;
      return target >= 3 && target <= 15 ? [target] : [];
    }
    const ranks: number[] = [];
    if (nextRev) {
      for (let s = 3; s < parsed.effectiveRank; s++) ranks.push(s);
    } else {
      for (let s = parsed.effectiveRank + 1; s <= 15; s++) ranks.push(s);
    }
    return ranks;
  };

  const beatingStrengths = checkStrengthRange();
  if (parsed.kind === 'single') {
    for (const s of beatingStrengths) {
      const suitSet = threats.byRankAndSuit.get(s);
      if (!suitSet || suitSet.size === 0) continue;
      if (!nextSuitLock || nextSuitLock.length === 0) return false;
      if (nextSuitLock.some((reqSuit) => suitSet.has(reqSuit))) return false;
    }
    return true;
  }

  if (parsed.kind === 'group') {
    for (const s of beatingStrengths) {
      const suitSet = threats.byRankAndSuit.get(s);
      const count = suitSet?.size ?? 0;
      if (count === 0) continue;
      if (nextSuitLock && nextSuitLock.length > 0) {
        let matched = 0;
        for (const reqSuit of nextSuitLock) {
          if (suitSet!.has(reqSuit)) matched++;
        }
        if (matched > 0 && matched + threats.unseenJokers >= parsed.length) return false;
      } else {
        if (count + threats.unseenJokers >= parsed.length) return false;
      }
    }
    return true;
  }

  // staircase: 階段は返しにくいが、未公開カードで同じ長さのより強い同スート階段が組めるか確認
  const allowedSuits: Suit[] =
    nextSuitLock && nextSuitLock.length > 0
      ? [nextSuitLock[0]]
      : ['spade', 'heart', 'diamond', 'club'];
  for (const s of beatingStrengths) {
    if (s + parsed.length - 1 > 15) continue;
    for (const suit of allowedSuits) {
      let have = 0;
      for (let k = 0; k < parsed.length; k++) {
        if (threats.byRankAndSuit.get(s + k)?.has(suit)) have++;
      }
      if (have >= 1 && have + threats.unseenJokers >= parsed.length) return false;
    }
  }
  return true;
}

function estimateMinTurnsToEmpty(hand: Card[], rules: DaifugoRules, rev: boolean): number {
  if (hand.length === 0) return 0;
  if (hand.length === 1) return 1;
  // 手札全体が1手で出せるか
  if (parsePlay(hand, rules)) return 1;

  // 貪欲＋簡易分岐で手数見積もり（階段→4枚→3枚→2枚→単騎）
  let remaining = [...hand];
  let turns = 0;

  if (rules.staircase && remaining.length >= 3) {
    const bySuit = new Map<Suit, Card[]>();
    for (const c of remaining) {
      if (c.suit === 'joker') continue;
      const list = bySuit.get(c.suit) ?? [];
      list.push(c);
      bySuit.set(c.suit, list);
    }
    const usedInStair = new Set<string>();
    for (const list of bySuit.values()) {
      const sorted = [...list].sort((a, b) => daifugoStrength(a.rank) - daifugoStrength(b.rank));
      let run: Card[] = [];
      for (const c of sorted) {
        if (run.length === 0 || daifugoStrength(c.rank) === daifugoStrength(run[run.length - 1].rank) + 1) {
          run.push(c);
        } else {
          if (run.length >= 3) {
            turns++;
            run.forEach((x) => usedInStair.add(x.id));
          }
          run = [c];
        }
      }
      if (run.length >= 3) {
        turns++;
        run.forEach((x) => usedInStair.add(x.id));
      }
    }
    if (usedInStair.size > 0) {
      remaining = remaining.filter((c) => !usedInStair.has(c.id));
    }
  }

  const byRank = new Map<number, Card[]>();
  let jokerCount = 0;
  for (const c of remaining) {
    if (c.suit === 'joker') {
      jokerCount++;
    } else {
      const list = byRank.get(c.rank) ?? [];
      list.push(c);
      byRank.set(c.rank, list);
    }
  }
  const groupCount = byRank.size;
  // ジョーカーは既存グループに吸収できるため手数増なし、ただし手札がジョーカーのみなら1手
  turns += groupCount;
  if (groupCount === 0 && jokerCount > 0) turns += 1;
  // 強いリード札が多いほど実質の上がりやすさが高い（小数微調整は呼ばれた側で行う）
  void rev;
  return turns;
}

function canForceWinFromLead(
  hand: Card[],
  state: DaifugoInternalState,
  threats: UnseenThreatInfo,
  maxMoves: number
): boolean {
  if (hand.length === 0) return true;
  if (maxMoves <= 0) return false;

  const emptyTableState: DaifugoInternalState = {
    ...state,
    table: [],
    elevenBack: false,
    suitLock: null,
    numberLock: false,
  };

  // 1手で合法に上がれるか
  const fullParsed = parsePlay(hand, state.rules);
  if (fullParsed && !isFoulFinishCards(hand, emptyTableState)) {
    return true;
  }
  if (maxMoves === 1) return false;

  // 場を確実に流せる1手を打ち、残りで maxMoves - 1 手以内に上がれるか
  const candidates = generateDaifugoCandidates(hand, emptyTableState);
  for (const cards of candidates) {
    if (cards.length === hand.length) continue;
    const parsed = parsePlay(cards, state.rules);
    if (!parsed) continue;
    if (!willPlayClearTableExact(cards, parsed, emptyTableState, threats)) continue;
    const usedIds = new Set(cards.map((c) => c.id));
    const rem = hand.filter((c) => !usedIds.has(c.id));
    if (rem.length === 0) continue;

    const triggersRev =
      (parsed.kind === 'group' && state.rules.revolution && cards.length >= 4) ||
      (parsed.kind === 'staircase' && state.rules.kaidanRevolution && cards.length >= 4);
    const nextStateAfterClear: DaifugoInternalState = {
      ...emptyTableState,
      revolution: triggersRev ? !emptyTableState.revolution : emptyTableState.revolution,
    };
    if (canForceWinFromLead(rem, nextStateAfterClear, threats, maxMoves - 1)) {
      return true;
    }
  }
  return false;
}

export function computeDaifugoBotAction(
  state: DaifugoInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } {
  // 特殊効果（7渡し・10捨て・Qボンバー）の選択
  if (state.pendingEffect) {
    const eff = state.pendingEffect;
    const actor = state.players.find((p) => p.id === eff.playerId)!;
    const rankCounts = new Map<number, number>();
    for (const c of actor.hand) {
      if (c.suit !== 'joker') rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
    }

    if (eff.type === 'sevenPass' || eff.type === 'tenDiscard') {
      const need = Math.min(eff.count, actor.hand.length);
      if (need >= actor.hand.length) {
        return {
          type: eff.type === 'sevenPass' ? 'resolveSevenPass' : 'resolveTenDiscard',
          payload: { cardIds: actor.hand.map((c) => c.id) },
        };
      }

      if (difficulty === 'strongest' && need <= 2 && actor.hand.length <= 12) {
        // 残り手札の手数と反則回避を最適化する組み合わせを探索
        const rev = isReversed(state);
        const evalSubset = (dropIds: Set<string>): number => {
          const rem = actor.hand.filter((c) => !dropIds.has(c.id));
          let sc = -estimateMinTurnsToEmpty(rem, state.rules, rev) * 140;
          if (state.rules.banFinishStrong && rem.length > 0 && rem.every((c) => isFoulFinishCards([c], state))) {
            sc -= 5000;
          }
          for (const c of actor.hand) {
            if (!dropIds.has(c.id)) continue;
            const tv = getCardTacticalValue(c, state, rankCounts);
            // 7渡しでは強力な切り札を絶対に相手へ渡さない
            sc -= eff.type === 'sevenPass' ? tv * 1.4 : tv;
          }
          return sc;
        };

        let bestIds: string[] = [];
        let bestSc = -Infinity;
        if (need === 1) {
          for (const c of actor.hand) {
            const sc = evalSubset(new Set([c.id]));
            if (sc > bestSc) {
              bestSc = sc;
              bestIds = [c.id];
            }
          }
        } else {
          for (let i = 0; i < actor.hand.length; i++) {
            for (let j = i + 1; j < actor.hand.length; j++) {
              const sc = evalSubset(new Set([actor.hand[i].id, actor.hand[j].id]));
              if (sc > bestSc) {
                bestSc = sc;
                bestIds = [actor.hand[i].id, actor.hand[j].id];
              }
            }
          }
        }
        if (bestIds.length === need) {
          return {
            type: eff.type === 'sevenPass' ? 'resolveSevenPass' : 'resolveTenDiscard',
            payload: { cardIds: bestIds },
          };
        }
      }

      // normal はやや緩め、strong は戦術価値の低いカードから捨てる
      const sortedToDump = [...actor.hand].sort((a, b) => {
        const diff = getCardTacticalValue(a, state, rankCounts) - getCardTacticalValue(b, state, rankCounts);
        if (difficulty === 'normal') return diff + (Math.random() - 0.5) * 40;
        return diff;
      });
      const ids = sortedToDump.slice(0, need).map((c) => c.id);
      return {
        type: eff.type === 'sevenPass' ? 'resolveSevenPass' : 'resolveTenDiscard',
        payload: { cardIds: ids },
      };
    }

    // Qボンバー
    const myRanks = Array.from(rankCounts.keys());
    const hasJoker = actor.hand.some((c) => c.suit === 'joker');
    if (!hasJoker && myRanks.length === 1) {
      return { type: 'resolveQueenBomber', payload: { rank: myRanks[0] } };
    }

    const rev = isReversed(state);
    if (difficulty === 'strongest') {
      // 自分の手札を爆破して残り1手で合法上がりできるなら即選択
      for (const r of myRanks) {
        const rem = actor.hand.filter((c) => c.rank !== r);
        const remParsed = parsePlay(rem, state.rules);
        if (remParsed && !isFoulFinishCards(rem, { ...state, table: [] })) {
          return { type: 'resolveQueenBomber', payload: { rank: r } };
        }
      }
      // 未公開カードに多く残っていて自分は持っていない強ランクを優先爆破
      const unseen = getUnseenCardsForBot(state, actor.hand);
      const unseenRankCounts = new Map<number, number>();
      for (const c of unseen) {
        if (c.suit !== 'joker') {
          unseenRankCounts.set(c.rank, (unseenRankCounts.get(c.rank) ?? 0) + 1);
        }
      }
      let bestRank = rev ? 3 : 2;
      let bestScore = -Infinity;
      for (let r = 1; r <= 13; r++) {
        const myCnt = rankCounts.get(r) ?? 0;
        const oppCnt = unseenRankCounts.get(r) ?? 0;
        const str = daifugoStrength(r as Card['rank']);
        const power = rev ? 18 - str : str;
        const isSpecial = (state.rules.eightCut && r === 8) ? 8 : 0;
        const sc = oppCnt * (power + isSpecial) * 10 - myCnt * (power + 6) * 16;
        if (sc > bestScore) {
          bestScore = sc;
          bestRank = r;
        }
      }
      return { type: 'resolveQueenBomber', payload: { rank: bestRank } };
    }

    const targetPriority = rev
      ? [3, 4, 8, 5, 6, 7, 11, 10, 9, 12, 13, 1, 2]
      : [2, 1, 8, 13, 12, 11, 10, 7, 9, 6, 5, 4, 3];
    for (const r of targetPriority) {
      if (!rankCounts.has(r)) {
        return { type: 'resolveQueenBomber', payload: { rank: r } };
      }
    }
    return { type: 'resolveQueenBomber', payload: { rank: targetPriority[0] } };
  }

  const bot = state.players[state.turnIndex];
  const hand = bot.hand;
  const candidates = generateDaifugoCandidates(hand, state);

  const validPlays: { cards: Card[]; parsed: Omit<TablePlay, 'playerId'> }[] = [];
  for (const cards of candidates) {
    const res = canPlayOnTable(cards, state);
    if (res.ok && res.parsed) {
      validPlays.push({ cards, parsed: res.parsed });
    }
  }

  if (validPlays.length === 0) {
    return { type: 'pass' };
  }

  const activeOpponents = state.players.filter(
    (p, idx) => idx !== state.turnIndex && p.finishRank === null && !p.foulFinish
  );
  const minOppCards =
    activeOpponents.length > 0 ? Math.min(...activeOpponents.map((p) => p.hand.length)) : 99;
  const maxOppCards =
    activeOpponents.length > 0 ? Math.max(...activeOpponents.map((p) => p.hand.length)) : 0;

  const rankCounts = new Map<number, number>();
  for (const c of hand) {
    if (c.suit !== 'joker') rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
  }

  const rev = isReversed(state);
  const prevTop = state.table.length > 0 ? state.table[state.table.length - 1] : null;

  // normal: シンプルな貪欲法（最弱寄り＋軽いゆらぎ。2手詰め・革命最適化・戦略パスはスキップ）
  if (difficulty === 'normal') {
    const scoredNormal: { move: Card[]; score: number }[] = [];
    for (const { cards, parsed } of validPlays) {
      const isLast = cards.length === hand.length;
      const usesJoker = cards.some((c) => c.suit === 'joker');
      let score = 0;

      if (isLast) {
        score += isFoulFinishCards(cards, state) ? -200000 : 200000;
      }

      const effRank = parsed.isJokerSingle ? (rev ? 1 : 17) : parsed.effectiveRank;
      const relativePower = rev ? 17 - effRank : effRank - 2; // 1..15
      score -= relativePower * 15;
      if (usesJoker && !isLast) score -= 140;
      if (!prevTop) score += cards.length * 35;

      scoredNormal.push({ move: cards, score });
    }

    scoredNormal.sort((a, b) => b.score - a.score);
    if (prevTop && scoredNormal[0].score <= -100000) {
      return { type: 'pass' };
    }
    if (scoredNormal[0].score >= 100000) {
      return { type: 'play', payload: { cardIds: scoredNormal[0].move.map((c) => c.id) } };
    }
    const nonFoul = scoredNormal.filter((c) => c.score > -100000);
    const chosen =
      pickScoredMove(nonFoul.length > 0 ? nonFoul : scoredNormal, 'normal', {
        normalNoise: 55,
        normalTopK: 4,
      }) ?? scoredNormal[0].move;
    return { type: 'play', payload: { cardIds: chosen.map((c) => c.id) } };
  }

  // strong / strongest
  const isStrongest = difficulty === 'strongest';
  const threats = isStrongest ? buildUnseenThreatInfo(state, hand, maxOppCards) : null;
  const baseMinTurns = isStrongest ? estimateMinTurnsToEmpty(hand, state.rules, rev) : 0;

  const scoredPlays: { move: Card[]; score: number }[] = [];

  for (const { cards, parsed } of validPlays) {
    let score = 0;
    const isLast = cards.length === hand.length;
    const usedIds = new Set(cards.map((c) => c.id));
    const remaining = hand.filter((c) => !usedIds.has(c.id));
    const usesJoker = cards.some((c) => c.suit === 'joker');

    const clears =
      isStrongest && threats
        ? willPlayClearTableExact(cards, parsed, state, threats)
        : willPlayClearTable(cards, parsed, state);

    // 1. 即上がり判定（反則上がり回避）
    if (isLast) {
      if (isFoulFinishCards(cards, state)) {
        score -= 200000;
      } else {
        score += 200000;
      }
    } else {
      // 残り手札が反則上がりカードだけになるのを強く避ける
      if (state.rules.banFinishStrong && remaining.every((c) => isFoulFinishCards([c], state))) {
        score -= 12000;
      }

      // 2. 2手詰め・3手詰め（strongest は精密な場流し判定＋最大3手必勝シーケンス探索）
      const remParsed = parsePlay(remaining, state.rules);
      const triggersRevHere =
        (parsed.kind === 'group' && state.rules.revolution && cards.length >= 4) ||
        (parsed.kind === 'staircase' && state.rules.kaidanRevolution && cards.length >= 4);
      const nextStateAfterClear: DaifugoInternalState = {
        ...state,
        table: [],
        elevenBack: false,
        suitLock: null,
        numberLock: false,
        revolution: triggersRevHere ? !state.revolution : state.revolution,
      };

      if (clears && remParsed && !isFoulFinishCards(remaining, nextStateAfterClear)) {
        score += 120000;
      } else if (
        isStrongest &&
        threats &&
        clears &&
        remaining.length <= 7 &&
        canForceWinFromLead(remaining, nextStateAfterClear, threats, 2)
      ) {
        score += 85000;
      } else if (remParsed && !isFoulFinishCards(remaining, nextStateAfterClear)) {
        score += isStrongest ? 6500 : 4500;
      }
    }

    // 3. 最強AIの最小手数パーティション評価
    if (isStrongest && !isLast) {
      const triggersRevHere =
        (parsed.kind === 'group' && state.rules.revolution && cards.length >= 4) ||
        (parsed.kind === 'staircase' && state.rules.kaidanRevolution && cards.length >= 4);
      const nextRevAfter = triggersRevHere ? !rev : rev;
      const nextMinTurns = estimateMinTurnsToEmpty(remaining, state.rules, nextRevAfter);
      // 1手消費して残り手数が減るほど優秀（特にペアや階段で手数を圧縮、逆にペア崩しは手数が増えるため大減点）
      const turnDelta = baseMinTurns - nextMinTurns;
      score += turnDelta * 135;
      // 確実な場流しで親を取り戻せる場合のテンポ価値
      if (clears) {
        score += prevTop ? 260 : 120;
      }
    }

    // 4. 基本温存スコア：なるべく弱いカードから消化し、切り札を温存する
    const effRank = parsed.isJokerSingle ? (rev ? 1 : 17) : parsed.effectiveRank;
    const relativePower = rev ? 17 - effRank : effRank - 2; // 1 (最弱) .. 15 (最強)

    if (minOppCards <= 2) {
      score += relativePower * 10;
      if (clears) score += isStrongest ? 480 : 350;
      if (!prevTop && cards.length >= 2) score += cards.length * 140;
    } else {
      score -= relativePower * 18;
      if (usesJoker && !isLast) score -= isStrongest ? 280 : 240;
    }

    // 5. 親（空場）では複数枚出しや階段で手札を一気に減らす
    if (!prevTop) {
      score += cards.length * 65;
      if (parsed.kind === 'staircase') score += 90;
    } else {
      score += cards.length * 20;
    }

    // 6. ペア・トリプル・4枚組を崩して単騎出しするペナルティ
    if (cards.length === 1 && !usesJoker && !isLast) {
      const cnt = rankCounts.get(cards[0].rank) ?? 1;
      if (cnt >= 4 && state.rules.revolution) score -= 220;
      else if (cnt === 3) score -= 110;
      else if (cnt === 2) score -= 55;
    }

    // 7. 革命・11バックの損得判定
    const triggersRev =
      (parsed.kind === 'group' && state.rules.revolution && cards.length >= 4) ||
      (parsed.kind === 'staircase' && state.rules.kaidanRevolution && cards.length >= 4);
    const triggers11Back = state.rules.elevenBack && cards.some((c) => c.rank === 11);

    if ((triggersRev || triggers11Back) && remaining.length > 0) {
      const remNormals = remaining.filter((c) => c.suit !== 'joker');
      if (remNormals.length > 0) {
        const avgStr =
          remNormals.reduce((s, c) => s + daifugoStrength(c.rank), 0) / remNormals.length;
        const nextRev = triggersRev ? !state.revolution : state.revolution;
        const nextEffectiveRev = nextRev !== (triggers11Back || state.elevenBack);
        if (nextEffectiveRev && avgStr <= 8.5) {
          score += isStrongest ? 380 : 260;
        } else if (!nextEffectiveRev && avgStr >= 9.5) {
          score += isStrongest ? 380 : 260;
        } else if (minOppCards > 2) {
          score -= isStrongest ? 260 : 180;
        }
      }
    }

    // 8. スペ3返し・砂嵐・8切り・しばり・特殊効果の評価
    if (
      state.rules.spade3Return &&
      prevTop?.isJokerSingle &&
      cards.length === 1 &&
      cards[0].suit === 'spade' &&
      cards[0].rank === 3
    ) {
      score += 1200;
    }
    if (isSandstormPlay(cards, state.rules) && prevTop) {
      score += 650;
    }
    if (state.rules.eightCut && cards.some((c) => c.rank === 8)) {
      if (prevTop && (minOppCards <= 3 || relativePower >= 10 || remaining.length <= 3)) {
        score += isStrongest ? 240 : 180;
      } else if (!prevTop && remaining.length > 2) {
        score -= isStrongest ? 130 : 90;
      }
    }
    if (state.rules.tenDiscard && cards.some((c) => c.rank === 10)) score += 85;
    if (state.rules.sevenPass && cards.some((c) => c.rank === 7)) score += 80;
    if (state.rules.queenBomber && cards.some((c) => c.rank === 12)) score += 75;
    if (state.rules.fiveSkip && cards.some((c) => c.rank === 5)) score += 70;

    // スートしばり発動時の追撃評価
    if (
      state.rules.suitLock &&
      prevTop &&
      !state.suitLock &&
      !parsed.isJokerSingle &&
      !prevTop.isJokerSingle &&
      parsed.suits.length > 0 &&
      parsed.suits.length === prevTop.suits.length &&
      parsed.suits.every((s, i) => s === prevTop.suits[i])
    ) {
      const followUps = remaining.filter((c) => c.suit === 'joker' || parsed.suits.includes(c.suit));
      if (isStrongest) {
        const strongFollowUp = followUps.some(
          (c) =>
            c.suit === 'joker' ||
            (rev
              ? daifugoStrength(c.rank) < parsed.effectiveRank
              : daifugoStrength(c.rank) > parsed.effectiveRank)
        );
        score += strongFollowUp ? 190 : followUps.length > 0 || minOppCards <= 2 ? 95 : -45;
      } else {
        score += followUps.length > 0 || minOppCards <= 2 ? 95 : -20;
      }
    }

    // 激しば（数しばり）発動時の追撃評価（strongest）
    if (
      isStrongest &&
      state.rules.numberLock &&
      prevTop &&
      !state.numberLock &&
      !parsed.isJokerSingle &&
      !prevTop.isJokerSingle
    ) {
      const expectedStep = rev ? prevTop.effectiveRank - 1 : prevTop.effectiveRank + 1;
      if (parsed.effectiveRank === expectedStep) {
        const nextStep = rev ? parsed.effectiveRank - 1 : parsed.effectiveRank + 1;
        const hasNextStep = remaining.some((c) => c.suit !== 'joker' && daifugoStrength(c.rank) === nextStep);
        score += hasNextStep || clears ? 160 : 40;
      }
    }

    scoredPlays.push({ move: cards, score });
  }

  scoredPlays.sort((a, b) => b.score - a.score);
  const bestScore = scoredPlays[0].score;

  // 空場でない時、反則上がりしか手がない、または序盤で切り札を無理に吐くだけなら戦略的パス
  const passThreshold = isStrongest ? -185 : -210;
  if (prevTop && bestScore < passThreshold && minOppCards >= 4 && hand.length >= 5) {
    return { type: 'pass' };
  }
  if (prevTop && bestScore <= -100000) {
    return { type: 'pass' };
  }

  // 必勝手・即上がりは揺らさず確定選択
  if (bestScore >= 50000 || isStrongest) {
    const chosen = pickScoredMove(scoredPlays, 'strongest') ?? scoredPlays[0].move;
    return { type: 'play', payload: { cardIds: chosen.map((c) => c.id) } };
  }

  const chosen =
    pickScoredMove(scoredPlays, 'strong', { strongNoise: 20, strongTopK: 2 }) ?? scoredPlays[0].move;
  return { type: 'play', payload: { cardIds: chosen.map((c) => c.id) } };
}

export function sanitizeDaifugoState(state: DaifugoInternalState, playerId: string): DaifugoClientState {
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
      passed: p.passed,
      finishRank: p.finishRank,
      foulFinish: p.foulFinish,
    })),
    turnPlayerId: state.players[state.turnIndex]?.id ?? '',
    tableTop: state.table.length > 0 ? state.table[state.table.length - 1] : null,
    tableCount: state.table.length,
    revolution: state.revolution,
    elevenBack: state.elevenBack,
    suitLock: state.suitLock,
    numberLock: state.numberLock,
    pendingEffect: state.pendingEffect,
    phase: state.phase,
    lastLog: state.lastLog,
  };
}
