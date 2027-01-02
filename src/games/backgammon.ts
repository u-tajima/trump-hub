import type { BackgammonRules, CpuDifficulty, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export interface BackgammonPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  side: 0 | 1; // 0: + (0->23->off), 1: - (23->0->off)
}

export interface BackgammonMove {
  from: number | 'bar';
  to: number | 'off';
  dieUsed: number;
  isHit: boolean;
}

export interface BackgammonInternalState {
  rules: BackgammonRules;
  players: [BackgammonPlayerState, BackgammonPlayerState];
  points: number[]; // length 24: >0 = P0 stones, <0 = P1 stones
  bar: [number, number];
  borneOff: [number, number];
  scores: [number, number];
  round: number;
  turnIndex: 0 | 1;
  subPhase: 'roll' | 'move';
  dice: [number, number] | null;
  remainingDice: number[];
  lastMove: { from: number | 'bar'; to: number | 'off'; side: 0 | 1 } | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface BackgammonClientState extends BackgammonInternalState {
  myId: string;
  validMoves: BackgammonMove[];
  pipCounts: [number, number];
}

function createInitialPoints(): number[] {
  const pts = Array<number>(24).fill(0);
  // Player 0 (+, 0 -> 23 -> off)
  pts[0] = 2;
  pts[11] = 5;
  pts[16] = 3;
  pts[18] = 5;
  // Player 1 (-, 23 -> 0 -> off)
  pts[23] = -2;
  pts[12] = -5;
  pts[7] = -3;
  pts[5] = -5;
  return pts;
}

function isOwnedBy(val: number, side: 0 | 1): boolean {
  return side === 0 ? val > 0 : val < 0;
}

function opponentCountAt(points: number[], idx: number, side: 0 | 1): number {
  const val = points[idx];
  return side === 0 ? (val < 0 ? -val : 0) : val > 0 ? val : 0;
}

function canBearOff(points: number[], bar: [number, number], side: 0 | 1): boolean {
  if (bar[side] > 0) return false;
  if (side === 0) {
    // P0 インナーボードは 18..23 なので 0..17 に自駒がなければOK
    for (let i = 0; i < 18; i++) {
      if (points[i] > 0) return false;
    }
    return true;
  } else {
    // P1 インナーボードは 0..5 なので 6..23 に自駒がなければOK
    for (let i = 6; i < 24; i++) {
      if (points[i] < 0) return false;
    }
    return true;
  }
}

function hasCheckerBehindInHome(points: number[], fromIdx: number, side: 0 | 1): boolean {
  if (side === 0) {
    for (let i = 18; i < fromIdx; i++) {
      if (points[i] > 0) return true;
    }
    return false;
  } else {
    for (let i = fromIdx + 1; i <= 5; i++) {
      if (points[i] < 0) return true;
    }
    return false;
  }
}

export function getBackgammonValidMoves(
  points: number[],
  bar: [number, number],
  side: 0 | 1,
  remainingDice: number[]
): BackgammonMove[] {
  if (remainingDice.length === 0) return [];
  const uniqueDice = Array.from(new Set(remainingDice)).sort((a, b) => a - b);
  const moves: BackgammonMove[] = [];
  const seen = new Set<string>();

  // バーに自駒がある場合は必ずエンターのみ
  if (bar[side] > 0) {
    for (const die of uniqueDice) {
      const to = side === 0 ? die - 1 : 24 - die;
      const oppCount = opponentCountAt(points, to, side);
      if (oppCount <= 1) {
        const key = `bar->${to}`;
        if (!seen.has(key)) {
          seen.add(key);
          moves.push({ from: 'bar', to, dieUsed: die, isHit: oppCount === 1 });
        }
      }
    }
    return moves;
  }

  const bearOffReady = canBearOff(points, bar, side);

  for (let from = 0; from < 24; from++) {
    if (!isOwnedBy(points[from], side)) continue;

    for (const die of uniqueDice) {
      const target = side === 0 ? from + die : from - die;
      if (target >= 0 && target < 24) {
        const oppCount = opponentCountAt(points, target, side);
        if (oppCount <= 1) {
          const key = `${from}->${target}`;
          if (!seen.has(key)) {
            seen.add(key);
            moves.push({ from, to: target, dieUsed: die, isHit: oppCount === 1 });
          }
        }
      } else if (bearOffReady) {
        const exactDie = side === 0 ? 24 - from : from + 1;
        if (die === exactDie || (die > exactDie && !hasCheckerBehindInHome(points, from, side))) {
          const key = `${from}->off`;
          if (!seen.has(key)) {
            seen.add(key);
            // ちょうどの目がある場合はそちらを優先登録するため uniqueDice は昇順
            moves.push({ from, to: 'off', dieUsed: die, isHit: false });
          }
        }
      }
    }
  }

  return moves;
}

function computePipCounts(points: number[], bar: [number, number]): [number, number] {
  let p0 = bar[0] * 25;
  let p1 = bar[1] * 25;
  for (let i = 0; i < 24; i++) {
    const v = points[i];
    if (v > 0) p0 += v * (24 - i);
    else if (v < 0) p1 += -v * (i + 1);
  }
  return [p0, p1];
}

function rollOneDie(): number {
  return Math.floor(Math.random() * 6) + 1;
}

function evaluateGamePoints(
  points: number[],
  bar: [number, number],
  borneOff: [number, number],
  winnerSide: 0 | 1
): { pts: 1 | 2 | 3; label: string } {
  const loserSide: 0 | 1 = winnerSide === 0 ? 1 : 0;
  if (borneOff[loserSide] > 0) {
    return { pts: 1, label: 'シングル勝利 (1pt)' };
  }
  // ギャモン以上: 相手の駒がバーまたは勝者のインナーボードに残っていればバックギャモン
  let inWinnerHome = false;
  if (winnerSide === 0) {
    for (let i = 18; i < 24; i++) {
      if (points[i] < 0) {
        inWinnerHome = true;
        break;
      }
    }
  } else {
    for (let i = 0; i < 6; i++) {
      if (points[i] > 0) {
        inWinnerHome = true;
        break;
      }
    }
  }

  if (bar[loserSide] > 0 || inWinnerHome) {
    return { pts: 3, label: 'バックギャモン！(3pt)' };
  }
  return { pts: 2, label: 'ギャモン！(2pt)' };
}

export function initBackgammon(
  playersInfo: PlayerInfo[],
  rules: BackgammonRules
): BackgammonInternalState {
  const p0 = playersInfo[0] ?? {
    id: 'p0',
    name: 'プレイヤー1',
    isHost: true,
    isBot: false,
    connected: true,
  };
  const p1 = playersInfo[1] ?? {
    id: 'bot-1',
    name: 'CPU',
    isHost: false,
    isBot: true,
    connected: true,
  };

  const players: [BackgammonPlayerState, BackgammonPlayerState] = [
    { id: p0.id, name: p0.name, isBot: p0.isBot, side: 0 },
    { id: p1.id, name: p1.name, isBot: p1.isBot, side: 1 },
  ];

  return {
    rules,
    players,
    points: createInitialPoints(),
    bar: [0, 0],
    borneOff: [0, 0],
    scores: [0, 0],
    round: 1,
    turnIndex: 0,
    subPhase: 'roll',
    dice: null,
    remainingDice: [],
    lastMove: null,
    winnerId: null,
    phase: 'playing',
    lastLog: `${players[0].name} のターン！ダイスを振ってください`,
  };
}

export function applyBackgammonAction(
  state: BackgammonInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: BackgammonInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }

  const nextIndex: 0 | 1 = state.turnIndex === 0 ? 1 : 0;
  const nextPlayer = state.players[nextIndex];

  if (action.type === 'roll') {
    if (state.subPhase !== 'roll') {
      return { state, error: 'すでにダイスを振っています' };
    }
    const d1 = rollOneDie();
    const d2 = rollOneDie();
    const remainingDice = d1 === d2 ? [d1, d1, d1, d1] : [d1, d2];
    const moves = getBackgammonValidMoves(state.points, state.bar, current.side, remainingDice);

    if (moves.length === 0) {
      return {
        state: {
          ...state,
          dice: [d1, d2],
          remainingDice: [],
          turnIndex: nextIndex,
          subPhase: 'roll',
          lastLog: `${current.name} は [${d1}, ${d2}] を出しましたが動ける手がなくパス！次は ${nextPlayer.name}`,
        },
      };
    }

    const doubleText = d1 === d2 ? '（ゾロ目！4回動かせます）' : '';
    return {
      state: {
        ...state,
        dice: [d1, d2],
        remainingDice,
        subPhase: 'move',
        lastLog: `${current.name} のダイス: [${d1}, ${d2}]${doubleText}`,
      },
    };
  }

  if (action.type !== 'move') {
    return { state, error: '不明なアクションです' };
  }

  if (state.subPhase !== 'move') {
    return { state, error: '先にダイスを振ってください' };
  }

  const payload = action.payload as { from?: unknown; to?: unknown } | undefined;
  const from = payload?.from;
  const to = payload?.to;

  const validFrom =
    from === 'bar' ||
    (typeof from === 'number' && Number.isInteger(from) && from >= 0 && from < 24);
  const validTo =
    to === 'off' || (typeof to === 'number' && Number.isInteger(to) && to >= 0 && to < 24);

  if (!validFrom || !validTo) {
    return { state, error: '不正な移動指定です' };
  }

  const validMoves = getBackgammonValidMoves(
    state.points,
    state.bar,
    current.side,
    state.remainingDice
  );
  const chosen = validMoves.find((m) => m.from === from && m.to === to);
  if (!chosen) {
    return { state, error: 'その手は指せません' };
  }

  const points = [...state.points];
  const bar: [number, number] = [state.bar[0], state.bar[1]];
  const borneOff: [number, number] = [state.borneOff[0], state.borneOff[1]];
  const sign = current.side === 0 ? 1 : -1;
  const oppSide: 0 | 1 = current.side === 0 ? 1 : 0;

  // 移動元から減算
  if (chosen.from === 'bar') {
    bar[current.side] -= 1;
  } else {
    points[chosen.from] -= sign;
  }

  // 移動先へ加算（ヒット処理含む）
  if (chosen.to === 'off') {
    borneOff[current.side] += 1;
  } else {
    if (chosen.isHit) {
      points[chosen.to] = 0;
      bar[oppSide] += 1;
    }
    points[chosen.to] += sign;
  }

  // 使用したダイスを1つ消費
  const remainingDice = [...state.remainingDice];
  const dieIdx = remainingDice.indexOf(chosen.dieUsed);
  if (dieIdx >= 0) remainingDice.splice(dieIdx, 1);

  const lastMove = { from: chosen.from, to: chosen.to, side: current.side };

  // 全駒ベアオフチェック
  if (borneOff[current.side] >= 15) {
    const result = evaluateGamePoints(points, bar, borneOff, current.side);
    const scores: [number, number] = [state.scores[0], state.scores[1]];
    scores[current.side] += result.pts;

    if (scores[current.side] >= state.rules.targetPoints) {
      return {
        state: {
          ...state,
          points,
          bar,
          borneOff,
          scores,
          remainingDice: [],
          lastMove,
          winnerId: current.id,
          phase: 'finished',
          lastLog: `${current.name} が ${result.label} でマッチ勝利！（${scores[0]} - ${scores[1]}）`,
        },
      };
    }

    // 次のゲーム（ラウンド）を開始
    return {
      state: {
        ...state,
        points: createInitialPoints(),
        bar: [0, 0],
        borneOff: [0, 0],
        scores,
        round: state.round + 1,
        turnIndex: nextIndex,
        subPhase: 'roll',
        dice: null,
        remainingDice: [],
        lastMove: null,
        lastLog: `${current.name} が ${result.label} 獲得！（${scores[0]} - ${scores[1]}）第${state.round + 1}戦：${nextPlayer.name} の番`,
      },
    };
  }

  // 残りダイスでさらに動かせるかチェック
  const furtherMoves = getBackgammonValidMoves(points, bar, current.side, remainingDice);
  if (remainingDice.length > 0 && furtherMoves.length > 0) {
    const actionText = chosen.isHit
      ? '相手の駒をヒット！'
      : chosen.to === 'off'
      ? 'ベアオフ！'
      : '駒を移動。';
    return {
      state: {
        ...state,
        points,
        bar,
        borneOff,
        remainingDice,
        lastMove,
        lastLog: `${current.name}: ${actionText} 残りダイス [${remainingDice.join(', ')}]`,
      },
    };
  }

  const endNote =
    remainingDice.length > 0
      ? '（残りの目では動かせないためターン終了）'
      : '';
  const hitNote = chosen.isHit ? 'ヒット！' : chosen.to === 'off' ? 'ベアオフ！' : '';

  return {
    state: {
      ...state,
      points,
      bar,
      borneOff,
      remainingDice: [],
      turnIndex: nextIndex,
      subPhase: 'roll',
      lastMove,
      lastLog: `${current.name} ${hitNote}${endNote} 次は ${nextPlayer.name} の番`,
    },
  };
}

interface BgBoardSnapshot {
  points: number[];
  bar: [number, number];
  borneOff: [number, number];
}

interface BgTurnEnding extends BgBoardSnapshot {
  firstMove: BackgammonMove;
  diceUsed: number;
  dieSum: number;
}

const ALL_21_ROLLS: readonly { d1: number; d2: number; weight: number }[] = (() => {
  const rolls: { d1: number; d2: number; weight: number }[] = [];
  for (let d1 = 1; d1 <= 6; d1++) {
    for (let d2 = d1; d2 <= 6; d2++) {
      rolls.push({ d1, d2, weight: d1 === d2 ? 1 / 36 : 2 / 36 });
    }
  }
  return rolls;
})();

function applyBgMoveSim(
  points: number[],
  bar: [number, number],
  borneOff: [number, number],
  side: 0 | 1,
  move: BackgammonMove
): BgBoardSnapshot {
  const nextPoints = points.slice();
  const nextBar: [number, number] = [bar[0], bar[1]];
  const nextBorneOff: [number, number] = [borneOff[0], borneOff[1]];
  const sign = side === 0 ? 1 : -1;
  const oppSide: 0 | 1 = side === 0 ? 1 : 0;

  if (move.from === 'bar') {
    nextBar[side] -= 1;
  } else {
    nextPoints[move.from] -= sign;
  }

  if (move.to === 'off') {
    nextBorneOff[side] += 1;
  } else {
    if (move.isHit) {
      nextPoints[move.to] = 0;
      nextBar[oppSide] += 1;
    }
    nextPoints[move.to] += sign;
  }

  return { points: nextPoints, bar: nextBar, borneOff: nextBorneOff };
}

function boardKey(points: number[], bar: [number, number]): string {
  return `${bar[0]},${bar[1]}|${points.join(',')}`;
}

function hasBackgammonContact(points: number[], bar: [number, number]): boolean {
  if (bar[0] > 0 || bar[1] > 0) return true;
  let p0Back = 24;
  let p1Back = -1;
  for (let i = 0; i < 24; i++) {
    if (points[i] > 0 && i < p0Back) p0Back = i;
    if (points[i] < 0 && i > p1Back) p1Back = i;
  }
  return p0Back < p1Back;
}

function countBlotHitWays(
  points: number[],
  bar: [number, number],
  side: 0 | 1,
  blotIdx: number
): number {
  const oppSide: 0 | 1 = side === 0 ? 1 : 0;
  const oppDir = oppSide === 0 ? 1 : -1; // 相手の進行方向
  const mySign = side === 0 ? 1 : -1;
  const isBlockedForOpp = (idx: number): boolean =>
    idx >= 0 && idx < 24 && points[idx] * mySign >= 2;
  const oppHasAt = (idx: number): boolean =>
    idx >= 0 && idx < 24 && (oppSide === 0 ? points[idx] > 0 : points[idx] < 0);

  let ways = 0;

  if (bar[oppSide] > 0) {
    const entryDie = oppSide === 0 ? blotIdx + 1 : 24 - blotIdx;
    const directEntry = entryDie >= 1 && entryDie <= 6;
    for (let d1 = 1; d1 <= 6; d1++) {
      for (let d2 = 1; d2 <= 6; d2++) {
        if (directEntry && (d1 === entryDie || d2 === entryDie)) {
          ways++;
          continue;
        }
        if (bar[oppSide] === 1) {
          // 1駒だけバーなら d1 でエンターして d2 でヒット可能
          const e1 = oppSide === 0 ? d1 - 1 : 24 - d1;
          if (!isBlockedForOpp(e1) && e1 + oppDir * d2 === blotIdx) {
            ways++;
            continue;
          }
          const e2 = oppSide === 0 ? d2 - 1 : 24 - d2;
          if (!isBlockedForOpp(e2) && e2 + oppDir * d1 === blotIdx) {
            ways++;
            continue;
          }
          if (d1 === d2) {
            // ゾロ目: エンター後さらに2〜3歩
            if (!isBlockedForOpp(e1)) {
              const s2 = e1 + oppDir * d1;
              if (!isBlockedForOpp(s2)) {
                const s3 = s2 + oppDir * d1;
                if (s3 === blotIdx) {
                  ways++;
                  continue;
                }
                if (!isBlockedForOpp(s3) && s3 + oppDir * d1 === blotIdx) {
                  ways++;
                  continue;
                }
              }
            }
          }
        }
      }
    }
    return ways;
  }

  for (let d1 = 1; d1 <= 6; d1++) {
    for (let d2 = 1; d2 <= 6; d2++) {
      if (oppHasAt(blotIdx - oppDir * d1) || oppHasAt(blotIdx - oppDir * d2)) {
        ways++;
        continue;
      }
      const combinedFrom = blotIdx - oppDir * (d1 + d2);
      if (oppHasAt(combinedFrom)) {
        if (
          !isBlockedForOpp(combinedFrom + oppDir * d1) ||
          !isBlockedForOpp(combinedFrom + oppDir * d2)
        ) {
          ways++;
          continue;
        }
      }
      if (d1 === d2) {
        const f3 = blotIdx - oppDir * (d1 * 3);
        if (
          oppHasAt(f3) &&
          !isBlockedForOpp(f3 + oppDir * d1) &&
          !isBlockedForOpp(f3 + oppDir * (d1 * 2))
        ) {
          ways++;
          continue;
        }
        const f4 = blotIdx - oppDir * (d1 * 4);
        if (
          oppHasAt(f4) &&
          !isBlockedForOpp(f4 + oppDir * d1) &&
          !isBlockedForOpp(f4 + oppDir * (d1 * 2)) &&
          !isBlockedForOpp(f4 + oppDir * (d1 * 3))
        ) {
          ways++;
          continue;
        }
      }
    }
  }
  return ways;
}

function evaluateBgBoard(
  points: number[],
  bar: [number, number],
  borneOff: [number, number],
  side: 0 | 1,
  mode: 'fast' | 'strong' | 'strongest'
): number {
  const oppSide: 0 | 1 = side === 0 ? 1 : 0;
  const sign = side === 0 ? 1 : -1;

  if (borneOff[side] >= 15) {
    return 10000 + (borneOff[oppSide] === 0 ? 500 : 0);
  }
  if (borneOff[oppSide] >= 15) {
    return -10000 - (borneOff[side] === 0 ? 500 : 0);
  }

  const contact = hasBackgammonContact(points, bar);
  const [p0Pip, p1Pip] = computePipCounts(points, bar);
  const myPip = side === 0 ? p0Pip : p1Pip;
  const oppPip = side === 0 ? p1Pip : p0Pip;

  // 純粋レースではピップ差とベアオフ効率が支配的
  if (!contact) {
    let score = (oppPip - myPip) * 3.4 + borneOff[side] * 26 - borneOff[oppSide] * 26;
    if (mode !== 'fast' && canBearOff(points, bar, side)) {
      // ベアオフ時のムダ目（端への偏り・空きポイント）を抑制
      let occupiedPts = 0;
      let highStackPenalty = 0;
      let gapPenalty = 0;
      let seenHigher = false;
      for (let rel = 5; rel >= 0; rel--) {
        const idx = side === 0 ? 23 - rel : rel;
        const cnt = points[idx] * sign;
        if (cnt > 0) {
          occupiedPts++;
          seenHigher = true;
          if (cnt >= 4) highStackPenalty += (cnt - 3) * (rel + 1) * 1.6;
        } else if (seenHigher) {
          gapPenalty += 3.5;
        }
      }
      score += occupiedPts * 2.4 - highStackPenalty - gapPenalty;
    }
    return score;
  }

  let score = (oppPip - myPip) * 1.35 + borneOff[side] * 18 - borneOff[oppSide] * 18;

  // 自陣/敵陣インナーボードの強さ・プライム・アンカー集計
  let myHomeMade = 0;
  let oppHomeMade = 0;
  let myRun = 0;
  let myMaxPrime = 0;
  let oppRun = 0;
  let oppMaxPrime = 0;
  let myAnchors = 0;
  let myAnchorBonus = 0;
  let myBuriedPenalty = 0;

  // 相手の最後尾駒（自側進行方向で最も奥）
  let oppBackProgress = -1;
  for (let i = 0; i < 24; i++) {
    const val = points[i] * sign;
    const progress = side === 0 ? i : 23 - i; // 0(スタート)..23(ゴール直前)
    if (val < 0 && progress > oppBackProgress) {
      oppBackProgress = progress;
    }
  }
  if (bar[oppSide] > 0) oppBackProgress = 24;

  for (let progress = 0; progress < 24; progress++) {
    const idx = side === 0 ? progress : 23 - progress;
    const val = points[idx] * sign;

    if (val >= 2) {
      myRun++;
      if (myRun > myMaxPrime) myMaxPrime = myRun;
      if (progress >= 18) {
        myHomeMade++;
        // インナーの重要ポイント（5pt=progress 19, 4pt=20, 3pt=21）を特に高評価
        const homeWeight =
          progress === 19 ? 11 : progress === 20 ? 10 : progress === 21 ? 8 : progress === 18 ? 7 : 4.5;
        score += homeWeight;
      } else if (progress >= 12) {
        score += 5.5;
      } else if (progress <= 5) {
        // 敵陣インナーボードのアンカー（特に相手5pt/4pt = progress 4,3）
        myAnchors++;
        if (mode === 'strongest') {
          const anchorVal = progress === 4 ? 15 : progress === 3 ? 13 : progress === 2 ? 9 : 6;
          myAnchorBonus += anchorVal;
        } else {
          myAnchorBonus += 5;
        }
      } else {
        score += 3.5;
      }
      // 相手の逃走駒の前で作るブロックはさらに強力
      if (progress < oppBackProgress) {
        score += 3.2;
      }
      // 序盤・中盤の1pt/2ptへの過剰スタック（埋没駒）を軽ペナルティ
      if (progress >= 22 && val >= 4 && mode === 'strongest') {
        myBuriedPenalty += (val - 3) * 3.8;
      }
    } else {
      myRun = 0;
    }

    if (val <= -2) {
      oppRun++;
      if (oppRun > oppMaxPrime) oppMaxPrime = oppRun;
      if (progress <= 5) oppHomeMade++;
    } else {
      oppRun = 0;
    }
  }

  // プライム長ボーナス
  const primeScore = (len: number): number => {
    if (len >= 6) return 52;
    if (len === 5) return 34;
    if (len === 4) return 20;
    if (len === 3) return 9;
    return 0;
  };
  score += primeScore(myMaxPrime) - primeScore(oppMaxPrime) * 0.8;
  score += myAnchorBonus + (myAnchors >= 2 ? 5 : 0) - myBuriedPenalty;

  // バー評価（相手のインナーが強いほど自分のバーは致命的、逆も同様）
  score += bar[oppSide] * (26 + myHomeMade * 6.5);
  score -= bar[side] * (26 + oppHomeMade * 6.5);

  // ブロット（1枚孤立駒）リスク評価
  for (let progress = 0; progress < 24; progress++) {
    const idx = side === 0 ? progress : 23 - progress;
    const val = points[idx] * sign;
    if (val === 1) {
      // 相手の駒がすべて通り過ぎていれば安全
      if (progress > oppBackProgress) continue;
      let hitProb: number;
      if (mode === 'fast') {
        // 高速近似: 1..6マス先の相手駒数で近似
        let threats = bar[oppSide] > 0 && progress <= 5 ? 11 : 0;
        const oppDir = oppSide === 0 ? 1 : -1;
        for (let d = 1; d <= 6; d++) {
          const src = idx - oppDir * d;
          if (src >= 0 && src < 24 && points[src] * sign < 0) {
            threats += 11;
          }
        }
        hitProb = Math.min(34, threats) / 36;
      } else {
        hitProb = countBlotHitWays(points, bar, side, idx) / 36;
      }
      if (hitProb > 0) {
        const pipLossWeight = 0.55 + (progress / 23) * 1.15;
        const homeDanger = 1 + oppHomeMade * 0.16;
        score -= hitProb * 44 * pipLossWeight * homeDanger;
      }
    } else if (val === -1 && mode !== 'fast') {
      // 相手ブロットが目の前にある場合は微小ボーナス（次手のヒット期待）
      score += 2.2;
    }
  }

  return score;
}

function enumerateTurnEndings(
  points: number[],
  bar: [number, number],
  borneOff: [number, number],
  side: 0 | 1,
  remainingDice: number[],
  deadlineMs: number,
  maxNodes: number
): BgTurnEnding[] {
  const visited = new Set<string>();
  const endingsMap = new Map<string, BgTurnEnding>();
  let maxDiceUsed = 0;
  let nodes = 0;

  const dfs = (
    curPts: number[],
    curBar: [number, number],
    curOff: [number, number],
    remDice: number[],
    firstMove: BackgammonMove | null,
    diceUsed: number,
    dieSum: number
  ) => {
    nodes++;
    if (nodes > maxNodes || (nodes % 64 === 0 && Date.now() > deadlineMs)) {
      if (firstMove && diceUsed >= maxDiceUsed) {
        const k = boardKey(curPts, curBar);
        const existing = endingsMap.get(k);
        if (!existing || diceUsed > existing.diceUsed) {
          endingsMap.set(k, {
            points: curPts,
            bar: curBar,
            borneOff: curOff,
            firstMove,
            diceUsed,
            dieSum,
          });
        }
        if (diceUsed > maxDiceUsed) maxDiceUsed = diceUsed;
      }
      return;
    }

    if (curOff[side] >= 15 || remDice.length === 0) {
      if (firstMove) {
        if (diceUsed > maxDiceUsed) maxDiceUsed = diceUsed;
        const k = boardKey(curPts, curBar);
        const existing = endingsMap.get(k);
        if (!existing || diceUsed > existing.diceUsed || (diceUsed === existing.diceUsed && dieSum > existing.dieSum)) {
          endingsMap.set(k, {
            points: curPts,
            bar: curBar,
            borneOff: curOff,
            firstMove,
            diceUsed,
            dieSum,
          });
        }
      }
      return;
    }

    const moves = getBackgammonValidMoves(curPts, curBar, side, remDice);
    if (moves.length === 0) {
      if (firstMove) {
        if (diceUsed > maxDiceUsed) maxDiceUsed = diceUsed;
        const k = boardKey(curPts, curBar);
        const existing = endingsMap.get(k);
        if (!existing || diceUsed > existing.diceUsed || (diceUsed === existing.diceUsed && dieSum > existing.dieSum)) {
          endingsMap.set(k, {
            points: curPts,
            bar: curBar,
            borneOff: curOff,
            firstMove,
            diceUsed,
            dieSum,
          });
        }
      }
      return;
    }

    for (const m of moves) {
      const next = applyBgMoveSim(curPts, curBar, curOff, side, m);
      const nextRem = remDice.slice();
      const idx = nextRem.indexOf(m.dieUsed);
      if (idx >= 0) nextRem.splice(idx, 1);

      const stateKey = `${boardKey(next.points, next.bar)}|${nextRem.join(',')}`;
      if (visited.has(stateKey)) continue;
      visited.add(stateKey);

      dfs(
        next.points,
        next.bar,
        next.borneOff,
        nextRem,
        firstMove ?? m,
        diceUsed + 1,
        dieSum + m.dieUsed
      );
    }
  };

  dfs(points, bar, borneOff, remainingDice, null, 0, 0);

  const all = Array.from(endingsMap.values()).filter((e) => e.diceUsed === maxDiceUsed);
  if (all.length === 0) return Array.from(endingsMap.values());

  // 1ダイスしか使えない場合は大きい目を使う手を優先（バックギャモン公式ルール準拠）
  if (maxDiceUsed === 1 && remainingDice.length === 2 && remainingDice[0] !== remainingDice[1]) {
    const maxDie = Math.max(...all.map((e) => e.dieSum));
    const filtered = all.filter((e) => e.dieSum === maxDie);
    if (filtered.length > 0) return filtered;
  }

  return all;
}

function estimateOpponentBestReplyScoreForUs(
  points: number[],
  bar: [number, number],
  borneOff: [number, number],
  mySide: 0 | 1,
  d1: number,
  d2: number
): number {
  const oppSide: 0 | 1 = mySide === 0 ? 1 : 0;
  const remDice = d1 === d2 ? [d1, d1, d1, d1] : [d1, d2];

  const firstMoves = getBackgammonValidMoves(points, bar, oppSide, remDice);
  if (firstMoves.length === 0) {
    // 相手パス（バーから出られない等）: 自側に非常に有利
    return evaluateBgBoard(points, bar, borneOff, mySide, 'fast');
  }

  // 非ゾロ目: 2手先（ターン全体）を高速探索（重複ボード除去付き）
  if (d1 !== d2) {
    let worstForUs = Infinity;
    const seenFinal = new Set<string>();
    let usedTwo = false;

    for (const m1 of firstMoves) {
      const s1 = applyBgMoveSim(points, bar, borneOff, oppSide, m1);
      if (s1.borneOff[oppSide] >= 15) {
        return evaluateBgBoard(s1.points, s1.bar, s1.borneOff, mySide, 'fast');
      }
      const rem1 = m1.dieUsed === d1 ? [d2] : [d1];
      const secondMoves = getBackgammonValidMoves(s1.points, s1.bar, oppSide, rem1);
      if (secondMoves.length === 0) {
        if (!usedTwo) {
          const k = boardKey(s1.points, s1.bar);
          if (!seenFinal.has(k)) {
            seenFinal.add(k);
            const val = evaluateBgBoard(s1.points, s1.bar, s1.borneOff, mySide, 'fast');
            if (val < worstForUs) worstForUs = val;
          }
        }
        continue;
      }

      if (!usedTwo) {
        usedTwo = true;
        worstForUs = Infinity;
        seenFinal.clear();
      }
      for (const m2 of secondMoves) {
        const s2 = applyBgMoveSim(s1.points, s1.bar, s1.borneOff, oppSide, m2);
        const k = boardKey(s2.points, s2.bar);
        if (seenFinal.has(k)) continue;
        seenFinal.add(k);
        const val = evaluateBgBoard(s2.points, s2.bar, s2.borneOff, mySide, 'fast');
        if (val < worstForUs) worstForUs = val;
      }
    }
    return worstForUs === Infinity
      ? evaluateBgBoard(points, bar, borneOff, mySide, 'fast')
      : worstForUs;
  }

  // ゾロ目（4手）: ビーム幅3の高速4ステップ探索
  let beam: BgBoardSnapshot[] = [{ points, bar, borneOff }];
  for (let step = 0; step < 4; step++) {
    const nextCandidates: { snap: BgBoardSnapshot; score: number }[] = [];
    const seen = new Set<string>();
    for (const cur of beam) {
      if (cur.borneOff[oppSide] >= 15) {
        return evaluateBgBoard(cur.points, cur.bar, cur.borneOff, mySide, 'fast');
      }
      const ms = getBackgammonValidMoves(cur.points, cur.bar, oppSide, [d1]);
      for (const m of ms) {
        const nxt = applyBgMoveSim(cur.points, cur.bar, cur.borneOff, oppSide, m);
        const k = boardKey(nxt.points, nxt.bar);
        if (seen.has(k)) continue;
        seen.add(k);
        const val = evaluateBgBoard(nxt.points, nxt.bar, nxt.borneOff, mySide, 'fast');
        nextCandidates.push({ snap: nxt, score: val });
      }
    }
    if (nextCandidates.length === 0) break;
    nextCandidates.sort((a, b) => a.score - b.score); // 相手は自側スコアを最小化
    beam = nextCandidates.slice(0, 3).map((c) => c.snap);
  }

  let worstForUs = Infinity;
  for (const b of beam) {
    const val = evaluateBgBoard(b.points, b.bar, b.borneOff, mySide, 'fast');
    if (val < worstForUs) worstForUs = val;
  }
  return worstForUs;
}

export function computeBackgammonBotAction(
  state: BackgammonInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  if (state.subPhase === 'roll') {
    return { type: 'roll' };
  }

  const bot = state.players[state.turnIndex];
  const moves = getBackgammonValidMoves(state.points, state.bar, bot.side, state.remainingDice);
  if (moves.length === 0) return null;
  if (moves.length === 1) {
    return { type: 'move', payload: { from: moves[0].from, to: moves[0].to } };
  }

  // ===== NORMAL: 単一ダイスの貪欲ヒューリスティック + ノイズ =====
  if (difficulty === 'normal') {
    const sign = bot.side === 0 ? 1 : -1;
    const scored = moves.map((m) => {
      let score = 0;
      if (m.to === 'off') score += 62;
      if (m.isHit) score += 44;
      if (typeof m.to === 'number') {
        const curAtDest = state.points[m.to] * sign;
        if (curAtDest === 1) score += 32;
        else if (curAtDest >= 2) score += 8;
        else if (curAtDest === 0) score -= 10;
        const progress = bot.side === 0 ? m.to : 23 - m.to;
        score += progress * 0.85;
      }
      if (typeof m.from === 'number') {
        const curAtFrom = state.points[m.from] * sign;
        if (curAtFrom === 1) score += 12;
        else if (curAtFrom === 2) score -= 16;
      } else {
        score += 28;
      }
      return { move: m, score };
    });

    const chosen =
      pickScoredMove(scored, 'normal', { normalNoise: 28, normalTopK: Math.min(4, scored.length) }) ??
      moves[0];
    return { type: 'move', payload: { from: chosen.from, to: chosen.to } };
  }

  // ===== STRONG & STRONGEST: フルターン複数ダイス探索 =====
  const startTime = Date.now();
  const enumDeadline = startTime + (difficulty === 'strongest' ? 35 : 45);
  const endings = enumerateTurnEndings(
    state.points,
    state.bar,
    state.borneOff,
    bot.side,
    state.remainingDice,
    enumDeadline,
    difficulty === 'strongest' ? 2600 : 2000
  );

  if (endings.length === 0) {
    return { type: 'move', payload: { from: moves[0].from, to: moves[0].to } };
  }

  // 即勝利する手順があれば即採用
  const immediateWin = endings.find((e) => e.borneOff[bot.side] >= 15);
  if (immediateWin) {
    return {
      type: 'move',
      payload: { from: immediateWin.firstMove.from, to: immediateWin.firstMove.to },
    };
  }

  if (difficulty === 'strong') {
    const moveBest = new Map<string, { move: BackgammonMove; score: number }>();
    for (const e of endings) {
      const score = evaluateBgBoard(e.points, e.bar, e.borneOff, bot.side, 'strong');
      const key = `${e.firstMove.from}->${e.firstMove.to}`;
      const prev = moveBest.get(key);
      if (!prev || score > prev.score) {
        moveBest.set(key, { move: e.firstMove, score });
      }
    }
    const candidates = Array.from(moveBest.values());
    const chosen =
      pickScoredMove(candidates, 'strong', { strongNoise: 3.5, strongTopK: 2 }) ?? moves[0];
    return { type: 'move', payload: { from: chosen.from, to: chosen.to } };
  }

  // ===== STRONGEST: 上位6盤面に対して厳密21通り相手Expectimax =====
  const rankedEndings = endings
    .map((e) => ({
      ending: e,
      staticScore: evaluateBgBoard(e.points, e.bar, e.borneOff, bot.side, 'strongest'),
    }))
    .sort((a, b) => b.staticScore - a.staticScore);

  const topEndings = rankedEndings.slice(0, 6);
  const expectimaxDeadline = startTime + 100;

  let bestEnding = topEndings[0].ending;
  let bestExpected = -Infinity;

  for (const item of topEndings) {
    if (Date.now() > expectimaxDeadline) {
      if (item.staticScore > bestExpected) {
        bestExpected = item.staticScore;
        bestEnding = item.ending;
      }
      continue;
    }

    let expectedVal = 0;
    for (const roll of ALL_21_ROLLS) {
      const replyVal = estimateOpponentBestReplyScoreForUs(
        item.ending.points,
        item.ending.bar,
        item.ending.borneOff,
        bot.side,
        roll.d1,
        roll.d2
      );
      expectedVal += roll.weight * replyVal;
    }

    // 静的評価もわずかにブレンドしてタイブレーク安定化
    const combined = expectedVal * 0.85 + item.staticScore * 0.15;
    if (combined > bestExpected) {
      bestExpected = combined;
      bestEnding = item.ending;
    }
  }

  return {
    type: 'move',
    payload: { from: bestEnding.firstMove.from, to: bestEnding.firstMove.to },
  };
}

export function sanitizeBackgammonState(
  state: BackgammonInternalState,
  playerId: string
): BackgammonClientState {
  const current = state.players[state.turnIndex];
  const validMoves =
    state.phase === 'playing' && state.subPhase === 'move'
      ? getBackgammonValidMoves(state.points, state.bar, current.side, state.remainingDice)
      : [];

  return {
    ...state,
    myId: playerId,
    validMoves,
    pipCounts: computePipCounts(state.points, state.bar),
  };
}
