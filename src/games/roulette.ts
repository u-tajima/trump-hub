import type { CpuDifficulty, PlayerInfo, RouletteRules } from '../types/game';

// ヨーロピアンルーレットの公式37ポケット配列（時計回り）
export const EUROPEAN_WHEEL_ORDER: readonly number[] = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24,
  16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
];

export const RED_NUMBERS = new Set<number>([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

export type RouletteColor = 'green' | 'red' | 'black';

export function getRouletteColor(n: number): RouletteColor {
  if (n === 0) return 'green';
  return RED_NUMBERS.has(n) ? 'red' : 'black';
}

export type RouletteBetKind =
  | 'red'
  | 'black'
  | 'even'
  | 'odd'
  | 'low'    // 1-18
  | 'high'   // 19-36
  | 'dozen1' // 1-12
  | 'dozen2' // 13-24
  | 'dozen3' // 25-36
  | 'straight'; // 単一数字 0-36

export interface RouletteBet {
  kind: RouletteBetKind;
  value?: number; // straight の場合 0..36
  amount: number;
}

export interface RoulettePlayerState {
  id: string;
  name: string;
  isBot: boolean;
  chips: number;
  bets: RouletteBet[];
  confirmed: boolean;
  lastWin: number;    // 払戻総額
  lastNet: number;    // 純増減（払戻 - ベット合計）
}

export interface RouletteInternalState {
  rules: RouletteRules;
  players: RoulettePlayerState[];
  round: number;
  subPhase: 'betting' | 'readyToSpin' | 'result';
  spinnerPlayerId: string;
  spinSeq: number;
  lastNumber: number | null;
  history: number[];
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface RouletteClientState extends RouletteInternalState {
  myId: string;
}

export function getBetPayoutMultiplier(kind: RouletteBetKind): number {
  switch (kind) {
    case 'straight':
      return 36; // 35:1 + 元金
    case 'dozen1':
    case 'dozen2':
    case 'dozen3':
      return 3; // 2:1 + 元金
    default:
      return 2; // 1:1 + 元金
  }
}

export function isBetWin(bet: RouletteBet, winningNumber: number): boolean {
  switch (bet.kind) {
    case 'straight':
      return bet.value === winningNumber;
    case 'red':
      return winningNumber !== 0 && RED_NUMBERS.has(winningNumber);
    case 'black':
      return winningNumber !== 0 && !RED_NUMBERS.has(winningNumber);
    case 'even':
      return winningNumber !== 0 && winningNumber % 2 === 0;
    case 'odd':
      return winningNumber !== 0 && winningNumber % 2 === 1;
    case 'low':
      return winningNumber >= 1 && winningNumber <= 18;
    case 'high':
      return winningNumber >= 19 && winningNumber <= 36;
    case 'dozen1':
      return winningNumber >= 1 && winningNumber <= 12;
    case 'dozen2':
      return winningNumber >= 13 && winningNumber <= 24;
    case 'dozen3':
      return winningNumber >= 25 && winningNumber <= 36;
  }
}

export function formatBetLabel(bet: RouletteBet): string {
  switch (bet.kind) {
    case 'red':
      return '赤 (2倍)';
    case 'black':
      return '黒 (2倍)';
    case 'even':
      return '偶数 (2倍)';
    case 'odd':
      return '奇数 (2倍)';
    case 'low':
      return '1-18 (2倍)';
    case 'high':
      return '19-36 (2倍)';
    case 'dozen1':
      return '1-12 (3倍)';
    case 'dozen2':
      return '13-24 (3倍)';
    case 'dozen3':
      return '25-36 (3倍)';
    case 'straight':
      return `#${bet.value ?? 0} (36倍)`;
  }
}

function pickSpinnerId(players: RoulettePlayerState[], round: number): string {
  const humans = players.filter((p) => !p.isBot);
  if (humans.length === 0) return players[0].id;
  return humans[(round - 1) % humans.length].id;
}

export function initRoulette(playersInfo: PlayerInfo[], rules: RouletteRules): RouletteInternalState {
  const players: RoulettePlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    chips: rules.startChips,
    bets: [],
    confirmed: false,
    lastWin: 0,
    lastNet: 0,
  }));

  return {
    rules,
    players,
    round: 1,
    subPhase: 'betting',
    spinnerPlayerId: pickSpinnerId(players, 1),
    spinSeq: 0,
    lastNumber: null,
    history: [],
    phase: 'playing',
    lastLog: '第1ラウンド：チップを賭けて「ベット確定」を押してください',
  };
}

export function applyRouletteAction(
  state: RouletteInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: RouletteInternalState; error?: string } {
  if (state.phase !== 'playing') return { state, error: 'ゲームは終了しています' };

  const playerIdx = state.players.findIndex((p) => p.id === playerId);
  if (playerIdx === -1) return { state, error: 'プレイヤーが見つかりません' };
  const player = state.players[playerIdx];

  if (action.type === 'placeBet') {
    if (state.subPhase !== 'betting') return { state, error: '現在はベットできません' };
    if (player.confirmed) return { state, error: 'すでにベット確定済みです' };

    const payload = action.payload as { kind?: RouletteBetKind; value?: number; amount?: number } | undefined;
    if (!payload?.kind) return { state, error: 'ベット種別が不正です' };
    const amount = Math.floor(payload.amount ?? state.rules.minBet);
    if (amount <= 0) return { state, error: 'ベット額が不正です' };
    if (player.chips < amount) return { state, error: 'チップが不足しています' };

    if (payload.kind === 'straight') {
      const v = payload.value;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 36) {
        return { state, error: '数字は 0〜36 で指定してください' };
      }
    }

    const existingIdx = player.bets.findIndex(
      (b) => b.kind === payload.kind && (b.kind !== 'straight' || b.value === payload.value)
    );
    const nextBets =
      existingIdx >= 0
        ? player.bets.map((b, i) => (i === existingIdx ? { ...b, amount: b.amount + amount } : b))
        : [
            ...player.bets,
            {
              kind: payload.kind,
              value: payload.kind === 'straight' ? payload.value : undefined,
              amount,
            },
          ];

    const players = state.players.map((p, i) =>
      i === playerIdx ? { ...p, chips: p.chips - amount, bets: nextBets } : p
    );
    return { state: { ...state, players } };
  }

  if (action.type === 'clearBets') {
    if (state.subPhase !== 'betting') return { state, error: '現在は取り消しできません' };
    if (player.confirmed) return { state, error: '確定後は取り消しできません' };
    const refund = player.bets.reduce((sum, b) => sum + b.amount, 0);
    const players = state.players.map((p, i) =>
      i === playerIdx ? { ...p, chips: p.chips + refund, bets: [] } : p
    );
    return { state: { ...state, players } };
  }

  if (action.type === 'confirmBets') {
    if (state.subPhase !== 'betting') return { state, error: '現在は確定できません' };
    if (player.confirmed) return { state };

    const players = state.players.map((p, i) =>
      i === playerIdx ? { ...p, confirmed: true } : p
    );
    const allConfirmed = players.every((p) => p.confirmed);
    const spinner = players.find((p) => p.id === state.spinnerPlayerId) ?? players[0];

    return {
      state: {
        ...state,
        players,
        subPhase: allConfirmed ? 'readyToSpin' : 'betting',
        lastLog: allConfirmed
          ? `全員のベット確定！${spinner.name} が玉を投げます`
          : `${player.name} がベットを確定しました`,
      },
    };
  }

  if (action.type === 'resolveSpin') {
    if (state.subPhase !== 'readyToSpin') return { state, error: 'スピン待機中ではありません' };
    if (playerId !== state.spinnerPlayerId && !state.players[0].isBot && playerId !== state.players[0].id) {
      return { state, error: 'このラウンドのスピナーではありません' };
    }

    const payload = action.payload as { number?: number } | undefined;
    const validNum =
      typeof payload?.number === 'number' &&
      Number.isInteger(payload.number) &&
      payload.number >= 0 &&
      payload.number <= 36;

    const winningNumber = validNum
      ? payload!.number!
      : EUROPEAN_WHEEL_ORDER[Math.floor(Math.random() * EUROPEAN_WHEEL_ORDER.length)];

    const players = state.players.map((p) => {
      const totalBet = p.bets.reduce((s, b) => s + b.amount, 0);
      let totalWin = 0;
      for (const bet of p.bets) {
        if (isBetWin(bet, winningNumber)) {
          totalWin += bet.amount * getBetPayoutMultiplier(bet.kind);
        }
      }
      return {
        ...p,
        chips: p.chips + totalWin,
        lastWin: totalWin,
        lastNet: totalWin - totalBet,
      };
    });

    const color = getRouletteColor(winningNumber);
    const colorJa = color === 'green' ? '緑' : color === 'red' ? '赤' : '黒';

    return {
      state: {
        ...state,
        players,
        subPhase: 'result',
        spinSeq: state.spinSeq + 1,
        lastNumber: winningNumber,
        history: [winningNumber, ...state.history].slice(0, 12),
        lastLog: `結果: ${winningNumber} (${colorJa})`,
      },
    };
  }

  if (action.type === 'nextRound') {
    if (state.subPhase !== 'result') return { state, error: '結果表示中ではありません' };

    if (state.rules.rounds > 0 && state.round >= state.rules.rounds) {
      const sorted = [...state.players].sort((a, b) => b.chips - a.chips);
      return {
        state: {
          ...state,
          phase: 'finished',
          lastLog: `全${state.rules.rounds}ラウンド終了！ 1位: ${sorted[0].name} (${sorted[0].chips}チップ)`,
        },
      };
    }

    const nextRound = state.round + 1;
    const players = state.players.map((p) => ({
      ...p,
      // 破産救済: チップ0なら最小ベット分だけリバイ補充して遊び続けられる
      chips: p.chips <= 0 ? state.rules.minBet * 2 : p.chips,
      bets: [],
      confirmed: false,
      lastWin: 0,
      lastNet: 0,
    }));

    return {
      state: {
        ...state,
        players,
        round: nextRound,
        subPhase: 'betting',
        spinnerPlayerId: pickSpinnerId(players, nextRound),
        lastLog: `第${nextRound}ラウンド：チップを賭けてください`,
      },
    };
  }

  return { state, error: '不明なアクションです' };
}

function pickRandomBetKind(kinds: RouletteBetKind[]): RouletteBetKind {
  return kinds[Math.floor(Math.random() * kinds.length)];
}

export function computeRouletteBotAction(
  state: RouletteInternalState,
  botId: string,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.subPhase !== 'betting') return null;
  const bot = state.players.find((p) => p.id === botId);
  if (!bot || !bot.isBot || bot.confirmed) return null;

  const unit = Math.max(1, state.rules.minBet);
  if (bot.chips < unit) {
    return { type: 'confirmBets' };
  }

  const outsideKinds: RouletteBetKind[] = ['red', 'black', 'even', 'odd', 'low', 'high'];
  const dozenKinds: RouletteBetKind[] = ['dozen1', 'dozen2', 'dozen3'];

  // === NORMAL: 順位・残りラウンド非考慮のカジュアルランダムベット ===
  if (difficulty === 'normal') {
    if (bot.bets.length === 0) {
      const r = Math.random();
      const mult = Math.min(3, Math.max(1, Math.floor(Math.random() * 3) + 1));
      const amount = Math.min(bot.chips, unit * mult);
      if (r < 0.5) {
        return {
          type: 'placeBet',
          payload: { kind: pickRandomBetKind(outsideKinds), amount },
        };
      }
      if (r < 0.8) {
        return {
          type: 'placeBet',
          payload: { kind: pickRandomBetKind(dozenKinds), amount },
        };
      }
      return {
        type: 'placeBet',
        payload: { kind: 'straight', value: Math.floor(Math.random() * 37), amount: Math.min(bot.chips, unit) },
      };
    }

    if (bot.bets.length === 1 && bot.chips >= unit && Math.random() < 0.45) {
      const r = Math.random();
      if (r < 0.5) {
        return {
          type: 'placeBet',
          payload: { kind: 'straight', value: Math.floor(Math.random() * 37), amount: unit },
        };
      }
      return {
        type: 'placeBet',
        payload: { kind: pickRandomBetKind(outsideKinds), amount: unit },
      };
    }

    return { type: 'confirmBets' };
  }

  const totalCurrentBet = bot.bets.reduce((s, b) => s + b.amount, 0);
  const effectiveStack = bot.chips + totalCurrentBet;
  const others = state.players.filter((p) => p.id !== bot.id);
  const topOtherStack = others.length > 0
    ? Math.max(...others.map((p) => p.chips + p.bets.reduce((s, b) => s + b.amount, 0)))
    : effectiveStack;
  const leaderChips = Math.max(effectiveStack, topOtherStack);
  const deficit = Math.max(0, leaderChips - effectiveStack);
  const isFinalRound = state.rules.rounds > 0 && state.round >= state.rules.rounds;
  const roundsLeft =
    state.rules.rounds > 0 ? Math.max(0, state.rules.rounds - state.round) : 99;

  // === STRONGEST: 残りラウンド＆他プレイヤーのスタック/確定ベットを考慮した分散最適トーナメント戦術 ===
  if (difficulty === 'strongest') {
    // すでにアウトサイドまたはダズンを配置済みなら無駄なサイドベットは打たず即確定
    if (bot.bets.length > 0 && bot.bets[0].kind !== 'straight') {
      return { type: 'confirmBets' };
    }

    // 他プレイヤーが確定済みの場合、その「期待/最大到達ライン」も参照
    const topConfirmedPotential = others.reduce((mx, p) => {
      if (!p.confirmed) return Math.max(mx, p.chips);
      const bestSingleHit = p.bets.reduce(
        (bMax, b) => Math.max(bMax, b.amount * getBetPayoutMultiplier(b.kind)),
        0
      );
      return Math.max(mx, p.chips + bestSingleHit);
    }, 0);

    const isLeading = effectiveStack > topOtherStack;
    const lead = Math.max(0, effectiveStack - topOtherStack);

    // 1. リードしている場合：無駄なストレートを排除し、最小分散でリードを固定
    if (isLeading) {
      if (bot.bets.length > 0) return { type: 'confirmBets' };

      if (isFinalRound) {
        // 2位が勝っても逆転されないなら最小1単位で完全ロック
        if (effectiveStack - unit > topConfirmedPotential) {
          return {
            type: 'placeBet',
            payload: { kind: pickRandomBetKind(outsideKinds), amount: unit },
          };
        }
        // 2位の追い上げ圏内なら、勝てば確実に突き放しつつ負けてもリードを維持できる最小限のアウトサイド
        const safeAmount = Math.max(unit, Math.min(bot.chips, Math.floor(lead * 0.5) || unit));
        return {
          type: 'placeBet',
          payload: { kind: pickRandomBetKind(outsideKinds), amount: safeAmount },
        };
      }

      // 中盤リード時：1〜2単位の堅実なアウトサイド（スタックの10%以内）のみ
      const conservative = Math.max(
        unit,
        Math.min(bot.chips, Math.min(unit * 2, Math.floor((effectiveStack * 0.1) / unit) * unit))
      );
      return {
        type: 'placeBet',
        payload: { kind: pickRandomBetKind(outsideKinds), amount: conservative },
      };
    }

    // 2. ビハインドまたは同点：目標純増額（need）を達成する勝率最大の配当帯を選択（ボールドプレイ最適理論）
    // 最終・終盤は1位を超える額を直接狙い、序盤〜中盤は残りラウンドで分割して破産を抑える
    const targetGap =
      isFinalRound
        ? Math.max(unit, Math.max(deficit, topConfirmedPotential - effectiveStack) + unit)
        : roundsLeft === 1
        ? Math.max(unit, Math.ceil(deficit * 0.75) + unit)
        : Math.max(unit, Math.ceil(deficit / Math.min(3, Math.max(1, roundsLeft))) + unit);

    // 継続中のストレートクラスタ配置（3倍超の逆転が必要な局面）
    if (bot.bets.length > 0 && bot.bets[0].kind === 'straight') {
      const perBet = bot.bets[0].amount;
      const used = new Set(bot.bets.map((b) => b.value ?? -1));
      // 36 * perBet で目標に届く最大個数kまで distinct straight を追加
      const maxAffordable = Math.min(8, Math.floor(effectiveStack / Math.max(1, perBet)));
      if (bot.bets.length < maxAffordable && bot.chips >= perBet && used.size < 37) {
        let pick = Math.floor(Math.random() * 37);
        while (used.has(pick)) {
          pick = (pick + 1) % 37;
        }
        return {
          type: 'placeBet',
          payload: { kind: 'straight', value: pick, amount: perBet },
        };
      }
      return { type: 'confirmBets' };
    }

    // Tier 1: アウトサイド（2倍、勝率 18/37 ≒ 48.6%）で目標到達できる場合
    if (targetGap <= effectiveStack) {
      const amount = Math.max(unit, Math.min(bot.chips, Math.ceil(targetGap / unit) * unit));
      return {
        type: 'placeBet',
        payload: { kind: pickRandomBetKind(outsideKinds), amount },
      };
    }

    // Tier 2: 単一ダズン（3倍 = +2倍利益、勝率 12/37 ≒ 32.4%）で目標到達できる場合
    if (targetGap <= effectiveStack * 2 || roundsLeft >= 2) {
      const neededStake = Math.ceil(targetGap / 2 / unit) * unit;
      const cap = roundsLeft >= 2 ? Math.floor(effectiveStack * 0.65) : effectiveStack;
      const amount = Math.max(unit, Math.min(bot.chips, Math.min(cap, neededStake)));
      return {
        type: 'placeBet',
        payload: { kind: pickRandomBetKind(dozenKinds), amount },
      };
    }

    // Tier 3: 3倍超の逆転が必須な終盤 → 目標到達を満たす最大個数kの集中ストレートクラスタ（勝率 k/37 を最大化）
    const targetTotal = effectiveStack + targetGap;
    let bestK = 1;
    let bestPerBet = Math.min(bot.chips, Math.floor(effectiveStack / unit) * unit);
    for (let k = 8; k >= 1; k--) {
      const rawPer = Math.floor(effectiveStack / k / unit) * unit;
      if (rawPer >= unit && rawPer * 36 >= targetTotal) {
        bestK = k;
        bestPerBet = rawPer;
        break;
      }
    }
    const perBet = Math.max(unit, Math.min(bot.chips, bestPerBet || Math.floor(effectiveStack / bestK)));
    return {
      type: 'placeBet',
      payload: { kind: 'straight', value: Math.floor(Math.random() * 37), amount: perBet },
    };
  }

  // === STRONG: 差額対応のアウトサイド/2ダズン切替 + 最終ラウンド防衛 ===
  if (isFinalRound && deficit === 0 && bot.bets.length === 0) {
    return {
      type: 'placeBet',
      payload: { kind: Math.random() < 0.5 ? 'red' : 'black', amount: unit },
    };
  }

  if (bot.bets.length === 0) {
    if (deficit > unit * 4) {
      const pick = pickRandomBetKind(dozenKinds);
      const mult = Math.min(5, Math.max(2, Math.floor(bot.chips / unit / 3)));
      return {
        type: 'placeBet',
        payload: { kind: pick, amount: Math.min(bot.chips, unit * mult) },
      };
    }
    const pick = pickRandomBetKind(outsideKinds);
    const mult = Math.min(4, Math.max(1, Math.floor(bot.chips / unit / 4)));
    return {
      type: 'placeBet',
      payload: { kind: pick, amount: Math.min(bot.chips, unit * mult) },
    };
  }

  if (bot.bets.length === 1 && bot.chips >= unit * 2) {
    const firstKind = bot.bets[0].kind;
    if (firstKind === 'dozen1' || firstKind === 'dozen2' || firstKind === 'dozen3') {
      const otherDozens = dozenKinds.filter((k) => k !== firstKind);
      const secondDozen = pickRandomBetKind(otherDozens);
      const amount = Math.min(bot.chips, bot.bets[0].amount);
      return {
        type: 'placeBet',
        payload: { kind: secondDozen, amount },
      };
    }
    const luckyNumber = Math.floor(Math.random() * 37);
    return {
      type: 'placeBet',
      payload: { kind: 'straight', value: luckyNumber, amount: unit },
    };
  }

  return { type: 'confirmBets' };
}

export function sanitizeRouletteState(
  state: RouletteInternalState,
  playerId: string
): RouletteClientState {
  return { ...state, myId: playerId };
}
