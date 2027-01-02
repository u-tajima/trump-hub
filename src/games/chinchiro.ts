import type { ChinchiroRules, CpuDifficulty, PlayerInfo } from '../types/game';

export type ChinchiroRank =
  | 'pinzoro'   // 1-1-1 (5x)
  | 'arashi'    // 2-2-2 .. 6-6-6 (3x)
  | 'shigoro'   // 4-5-6 (2x)
  | 'normal'    // pair + single (1x)
  | 'menashi'   // no pair (lose 1x)
  | 'shonben'   // out of bowl (lose 1x)
  | 'hifumi';   // 1-2-3 (lose 2x)

export interface ChinchiroHand {
  dice: [number, number, number];
  rank: ChinchiroRank;
  strength: number; // higher is stronger
  multiplier: number;
  label: string;
}

export interface ChinchiroPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  points: number;
  stake: number;        // 子の張り額（賭け点）
  stakeSet: boolean;    // この局で張り額を調整済みか（CPU用）
  rollsLeft: number;
  currentHand: ChinchiroHand | null;
  doneThisRound: boolean;
  lastDelta: number;
}

export interface ChinchiroInternalState {
  rules: ChinchiroRules;
  players: ChinchiroPlayerState[];
  round: number;
  dealerIndex: number;
  turnIndex: number;
  rollSeq: number;
  lastRolledPlayerId: string | null;
  lastRolledHand: ChinchiroHand | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface ChinchiroClientState extends ChinchiroInternalState {
  myId: string;
}

export function evaluateChinchiroDice(
  dice: [number, number, number],
  isShonben = false
): ChinchiroHand {
  if (isShonben) {
    return { dice, rank: 'shonben', strength: -1, multiplier: 1, label: 'ションベン' };
  }
  const sorted = [...dice].sort((a, b) => a - b) as [number, number, number];
  const [a, b, c] = sorted;

  if (a === 1 && b === 1 && c === 1) {
    return { dice: sorted, rank: 'pinzoro', strength: 100, multiplier: 5, label: 'ピンゾロ (5倍)' };
  }
  if (a === b && b === c) {
    return { dice: sorted, rank: 'arashi', strength: 80 + a, multiplier: 3, label: `アラシ ${a} (3倍)` };
  }
  if (a === 4 && b === 5 && c === 6) {
    return { dice: sorted, rank: 'shigoro', strength: 70, multiplier: 2, label: 'シゴロ (2倍)' };
  }
  if (a === 1 && b === 2 && c === 3) {
    return { dice: sorted, rank: 'hifumi', strength: -20, multiplier: 2, label: 'ヒフミ (2倍払)' };
  }
  if (a === b) {
    return { dice: sorted, rank: 'normal', strength: 10 + c, multiplier: 1, label: `${c} の目` };
  }
  if (b === c) {
    return { dice: sorted, rank: 'normal', strength: 10 + a, multiplier: 1, label: `${a} の目` };
  }
  return { dice: sorted, rank: 'menashi', strength: 0, multiplier: 1, label: '目なし' };
}

export function initChinchiro(playersInfo: PlayerInfo[], rules: ChinchiroRules): ChinchiroInternalState {
  const defaultStake = Math.min(10, rules.startPoints);
  const players: ChinchiroPlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    points: rules.startPoints,
    stake: defaultStake,
    stakeSet: false,
    rollsLeft: 3,
    currentHand: null,
    doneThisRound: false,
    lastDelta: 0,
  }));

  return {
    rules,
    players,
    round: 1,
    dealerIndex: 0,
    turnIndex: 0,
    rollSeq: 0,
    lastRolledPlayerId: null,
    lastRolledHand: null,
    phase: 'playing',
    lastLog: `第1局スタート！親は ${players[0].name} です`,
  };
}

export function getChinchiroMaxStake(points: number): number {
  return Math.max(10, Math.floor(points));
}

function settleRound(state: ChinchiroInternalState): ChinchiroInternalState {
  const players = state.players.map((p) => ({ ...p, lastDelta: 0 }));
  const dealer = players[state.dealerIndex];
  const dHand = dealer.currentHand!;

  for (let i = 0; i < players.length; i++) {
    if (i === state.dealerIndex) continue;
    const child = players[i];
    const cHand = child.currentHand;
    const stake = Math.max(5, child.stake);

    if (!cHand) {
      // 親の即決役（ピンゾロ・アラシ・シゴロ＝親の総取り / ヒフミ・ションベン・目なし＝親の総払い）
      if (dHand.strength > 0) {
        const amt = stake * dHand.multiplier;
        child.points -= amt;
        child.lastDelta -= amt;
        dealer.points += amt;
        dealer.lastDelta += amt;
      } else {
        const amt = stake * dHand.multiplier;
        child.points += amt;
        child.lastDelta += amt;
        dealer.points -= amt;
        dealer.lastDelta -= amt;
      }
      continue;
    }

    if (cHand.strength > dHand.strength) {
      const amt = stake * cHand.multiplier;
      child.points += amt;
      child.lastDelta += amt;
      dealer.points -= amt;
      dealer.lastDelta -= amt;
    } else if (cHand.strength < dHand.strength) {
      const amt = stake * Math.max(dHand.multiplier, cHand.rank === 'hifumi' ? 2 : 1);
      child.points -= amt;
      child.lastDelta -= amt;
      dealer.points += amt;
      dealer.lastDelta += amt;
    }
  }

  if (state.rules.rounds > 0 && state.round >= state.rules.rounds) {
    const sorted = [...players].sort((a, b) => b.points - a.points);
    return {
      ...state,
      players,
      phase: 'finished',
      lastLog: `全${state.rules.rounds}局終了！ 1位: ${sorted[0].name} (${sorted[0].points}点)`,
    };
  }

  const nextDealer = (state.dealerIndex + 1) % players.length;
  const resetPlayers = players.map((p) => ({
    ...p,
    stake: Math.min(10, getChinchiroMaxStake(p.points)),
    stakeSet: false,
    rollsLeft: 3,
    currentHand: null,
    doneThisRound: false,
  }));

  return {
    ...state,
    players: resetPlayers,
    round: state.round + 1,
    dealerIndex: nextDealer,
    turnIndex: nextDealer,
    lastLog: `第${state.round}局精算完了！第${state.round + 1}局 親: ${resetPlayers[nextDealer].name}`,
  };
}

export function applyChinchiroAction(
  state: ChinchiroInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: ChinchiroInternalState; error?: string } {
  if (state.phase !== 'playing') return { state, error: 'ゲームは終了しています' };

  if (action.type === 'setStake') {
    const idx = state.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return { state, error: 'プレイヤーが見つかりません' };
    if (idx === state.dealerIndex) return { state, error: '親は張り額を設定できません' };
    const target = state.players[idx];
    if (target.rollsLeft < 3 || target.doneThisRound) {
      return { state, error: '振った後は張り額を変更できません' };
    }
    const raw = (action.payload as { amount?: number })?.amount;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return { state, error: '張り額が不正です' };
    }
    const maxStake = getChinchiroMaxStake(target.points);
    const clamped = Math.max(5, Math.min(maxStake, Math.round(raw / 5) * 5));
    const players = state.players.map((p, i) =>
      i === idx ? { ...p, stake: clamped, stakeSet: true } : p
    );
    return {
      state: {
        ...state,
        players,
        lastLog: `${target.name} が張り額を ${clamped}点 に設定`,
      },
    };
  }

  const current = state.players[state.turnIndex];
  if (current.id !== playerId) return { state, error: 'あなたのターンではありません' };
  if (action.type !== 'roll') return { state, error: '不明なアクションです' };

  const payload = action.payload as { dice?: [number, number, number]; isShonben?: boolean } | undefined;
  const validPayloadDice =
    Array.isArray(payload?.dice) &&
    payload.dice.length === 3 &&
    payload.dice.every((n) => Number.isInteger(n) && n >= 1 && n <= 6);

  const isShonben =
    typeof payload?.isShonben === 'boolean'
      ? state.rules.shonbenEnabled && payload.isShonben
      : state.rules.shonbenEnabled && Math.random() < 0.03;

  const dice: [number, number, number] = validPayloadDice
    ? [payload!.dice![0], payload!.dice![1], payload!.dice![2]]
    : [
        Math.floor(Math.random() * 6) + 1,
        Math.floor(Math.random() * 6) + 1,
        Math.floor(Math.random() * 6) + 1,
      ];
  const hand = evaluateChinchiroDice(dice, isShonben);
  const rollsLeft = current.rollsLeft - 1;
  const isConfirmed = hand.rank !== 'menashi' || rollsLeft <= 0;

  const players = state.players.map((p, idx) =>
    idx === state.turnIndex
      ? { ...p, rollsLeft, currentHand: hand, doneThisRound: isConfirmed }
      : p
  );

  let nextState: ChinchiroInternalState = {
    ...state,
    players,
    rollSeq: state.rollSeq + 1,
    lastRolledPlayerId: current.id,
    lastRolledHand: hand,
    lastLog: `${current.name}: [${hand.dice.join('-')}] → ${hand.label}`,
  };

  if (!isConfirmed) {
    return { state: nextState };
  }

  // 親が即決役（ピンゾロ・アラシ・シゴロ・ヒフミ・ションベン・3回目目なし）を出した場合は即精算
  if (state.turnIndex === state.dealerIndex && hand.rank !== 'normal') {
    return { state: settleRound(nextState) };
  }

  // まだ振っていないプレイヤーがいるか
  const allDone = players.every((p) => p.doneThisRound);
  if (allDone) {
    return { state: settleRound(nextState) };
  }

  const n = players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (state.turnIndex + step) % n;
    if (!players[idx].doneThisRound) {
      nextState.turnIndex = idx;
      break;
    }
  }

  return { state: nextState };
}

function computeChinchiroExactEV(
  dealerHand: ChinchiroHand,
  shonbenEnabled: boolean
): { ev: number; variance: number; winProb: number } {
  const s = shonbenEnabled ? 0.03 : 0;
  const q = 1 - s;
  const pM = q * 0.5; // 108/216
  const w = 1 + pM + pM * pM;

  const outcomes: { prob: number; strength: number; mult: number; isHifumi?: boolean }[] = [
    { prob: q * (1 / 216) * w, strength: 100, mult: 5 }, // pinzoro
    { prob: q * (5 / 216) * w, strength: 84, mult: 3 },  // arashi (2..6)
    { prob: q * (6 / 216) * w, strength: 70, mult: 2 },  // shigoro
    { prob: q * (6 / 216) * w, strength: -20, mult: 2, isHifumi: true }, // hifumi
    { prob: s * w, strength: -1, mult: 1 },              // shonben
    { prob: pM * pM * pM, strength: 0, mult: 1 },        // 3x menashi
  ];
  const pNormalEach = q * (15 / 216) * w;
  for (let face = 1; face <= 6; face++) {
    outcomes.push({ prob: pNormalEach, strength: 10 + face, mult: 1 });
  }

  let ev = 0;
  let e2 = 0;
  let winProb = 0;

  for (const o of outcomes) {
    let delta = 0;
    if (o.strength > dealerHand.strength) {
      delta = o.mult;
      winProb += o.prob;
    } else if (o.strength < dealerHand.strength) {
      delta = -Math.max(dealerHand.multiplier, o.isHifumi ? 2 : 1);
    }
    ev += o.prob * delta;
    e2 += o.prob * delta * delta;
  }

  return {
    ev,
    variance: Math.max(0.25, e2 - ev * ev),
    winProb,
  };
}

export function computeChinchiroBotAction(
  state: ChinchiroInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  const bot = state.players[state.turnIndex];
  if (bot.doneThisRound) return null;

  // 子のCPUは振る前に親の出目と点差状況から張り額を調整する
  if (state.turnIndex !== state.dealerIndex && bot.rollsLeft === 3 && !bot.stakeSet) {
    const dealerHand = state.players[state.dealerIndex]?.currentHand;
    const maxStake = getChinchiroMaxStake(bot.points);
    const snap5 = (raw: number) => Math.max(5, Math.min(maxStake, Math.round(raw / 5) * 5));

    // === NORMAL: カジュアルな張り額（親4+にも10〜20賭けることがあり、有利時も30〜55%止め、オーラス計算なし） ===
    if (difficulty === 'normal') {
      let desired = 10;
      if (dealerHand) {
        if (dealerHand.strength <= 0) {
          const ratio = 0.42 + Math.random() * 0.13; // 42%..55%
          desired = maxStake * ratio;
        } else if (dealerHand.strength === 11) {
          const ratio = 0.35 + Math.random() * 0.18; // 35%..53%
          desired = maxStake * ratio;
        } else if (dealerHand.strength === 12) {
          const ratio = 0.25 + Math.random() * 0.18; // 25%..43%
          desired = maxStake * ratio;
        } else if (dealerHand.strength === 13) {
          const ratio = 0.15 + Math.random() * 0.15;
          desired = maxStake * ratio;
        } else {
          // 親4の目以上でも人間的なブレで10〜20点を張ってしまうことがある
          const roll = Math.random();
          desired = roll < 0.45 ? 5 : roll < 0.8 ? 10 : roll < 0.94 ? 15 : 20;
        }
      }
      return { type: 'setStake', payload: { amount: snap5(desired) } };
    }

    const otherPlayers = state.players.filter((_, idx) => idx !== state.turnIndex);
    const topOtherPoints = otherPlayers.length > 0
      ? Math.max(...otherPlayers.map((p) => p.points))
      : bot.points;
    const maxLeaderPoints = Math.max(bot.points, topOtherPoints);
    const deficit = Math.max(0, maxLeaderPoints - bot.points);
    const lead = Math.max(0, bot.points - topOtherPoints);
    const roundsLeft =
      state.rules.rounds > 0 ? Math.max(0, state.rules.rounds - state.round) : 99;
    const isFinalRound = state.rules.rounds > 0 && state.round >= state.rules.rounds;

    // === STRONGEST: 厳密期待値＋ケリー基準＋終盤2局のゲーム理論的トーナメント張り ===
    if (difficulty === 'strongest') {
      let desired = 5;
      const dealer = state.players[state.dealerIndex];
      const dealerIsLeader =
        dealer !== undefined &&
        dealer.points === topOtherPoints &&
        topOtherPoints >= bot.points;
      const swingFactor = dealerIsLeader ? 2 : 1; // 親がトップなら1点勝ちで点差が2点縮まる

      if (!dealerHand || dealerHand.strength <= 0) {
        // 親がヒフミ・ションベン・目なし：期待値圧倒的 → 最大張り（ただしリード保護時を除く）
        desired = maxStake;
      } else {
        const stats = computeChinchiroExactEV(dealerHand, state.rules.shonbenEnabled);

        if (stats.ev > 0) {
          // ケリー基準ベース（ヒフミ2倍負けリスクを加味して通常は破産回避バッファを維持）
          const kellyFrac = Math.min(0.88, (stats.ev / stats.variance) * 1.15);
          desired = maxStake * kellyFrac;
          // 破産回避ガード：通常局は2倍負け（ヒフミ）でも持ち点がプラスに留まる上限（45%以下、極大エッジ時は65%）
          if (!isFinalRound && bot.points > 25) {
            const survivalCap = stats.ev >= 0.5 ? bot.points * 0.65 : bot.points * 0.45;
            desired = Math.min(desired, survivalCap);
          }
        } else {
          // 親4の目以上（期待値マイナス）：原則最小の5点で失点圧縮
          desired = 5;
        }

        // トーナメント終盤戦術（残り2局以内）
        if (state.rules.rounds > 0 && roundsLeft <= 1) {
          if (lead > 0) {
            // リード防衛：最終局は最小張り（有利時でも2倍負けで逆転されない上限に厳格制限）
            if (isFinalRound) {
              if (stats.ev <= 0.25) {
                desired = 5;
              } else {
                const safeProtect = Math.max(5, Math.floor((lead - 1) / (2 * swingFactor)));
                desired = Math.min(desired, safeProtect);
              }
            } else if (lead >= 35 && stats.ev < 0.35) {
              // 残り2局で安全圏リードなら分散を抑える
              desired = Math.min(desired, Math.max(5, Math.floor(lead * 0.25)));
            }
          } else if (deficit > 0) {
            // 逆転計算：最終局は勝てば逆転する正確な額を算出
            if (isFinalRound) {
              if (dealerHand.strength <= 15) {
                // 親1〜5の目：1倍勝ちで逆転する最小必要額（親がトップなら半額で逆転）
                const exactCatchUp = Math.ceil((deficit + 1) / swingFactor / 5) * 5;
                desired = Math.min(maxStake, Math.max(desired, exactCatchUp));
              } else {
                // 親6の目：シゴロ(2x)〜アラシ(3x)での逆転を狙う必要額
                const miracleStake = Math.ceil((deficit + 1) / (2 * swingFactor) / 5) * 5;
                desired = Math.min(maxStake, Math.max(10, miracleStake));
              }
            } else {
              // 残り2局（オーラス前）：有利手ならエッジを強く押し、親4の目でも大差なら勝負張り
              if (stats.ev > 0) {
                desired = Math.min(maxStake, Math.max(desired * 1.25, deficit * 0.55));
              } else if (deficit >= 40 && dealerHand.strength === 14) {
                desired = Math.min(maxStake * 0.45, Math.ceil((deficit * 0.4) / 5) * 5);
              }
            }
          }
        }
      }

      return { type: 'setStake', payload: { amount: snap5(desired) } };
    }

    // === STRONG: 現行EV比率ベット + 最終局逆転ベット ===
    let desired = 10;
    if (dealerHand) {
      if (dealerHand.strength <= 0) {
        desired = Math.round((maxStake * 0.85) / 5) * 5;
      } else if (dealerHand.strength === 11) {
        desired = Math.round((maxStake * 0.65) / 5) * 5;
      } else if (dealerHand.strength === 12) {
        desired = Math.round((maxStake * 0.45) / 5) * 5;
      } else if (dealerHand.strength === 13) {
        desired = Math.round((maxStake * 0.25) / 5) * 5;
      } else if (isFinalRound && deficit > 15 && dealerHand.strength <= 15) {
        desired = Math.min(maxStake, Math.max(15, Math.ceil(deficit / 5) * 5));
      } else {
        desired = 5;
      }
    }
    return { type: 'setStake', payload: { amount: snap5(desired) } };
  }

  return { type: 'roll' };
}

export function sanitizeChinchiroState(state: ChinchiroInternalState, playerId: string): ChinchiroClientState {
  return { ...state, myId: playerId };
}
