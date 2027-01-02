import type { CpuDifficulty, PlayerInfo } from '../types/game';

/**
 * プレイヤー一覧から対象Botの難易度を取得する（未指定は 'normal'）
 */
export function resolveBotDifficulty(
  players: Pick<PlayerInfo, 'id' | 'botDifficulty'>[] | undefined,
  botId: string | undefined
): CpuDifficulty {
  if (!players || !botId) return 'normal';
  const found = players.find((p) => p.id === botId);
  return found?.botDifficulty ?? 'normal';
}

/**
 * スコア付き候補手から難易度に応じた手を選択する共通ヘルパー
 * - strongest: 最高スコア（僅差の同点のみランダム）
 * - strong: 上位候補から高確率で最適手を選択（軽い揺らぎ）
 * - normal: 人間らしいゆらぎや次善手を含めて選択
 */
export function pickScoredMove<T>(
  candidates: { move: T; score: number }[],
  difficulty: CpuDifficulty = 'normal',
  options?: {
    normalNoise?: number;
    strongNoise?: number;
    normalTopK?: number;
    strongTopK?: number;
  }
): T | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0].move;

  if (difficulty === 'strongest') {
    let bestScore = -Infinity;
    for (const c of candidates) {
      if (c.score > bestScore) bestScore = c.score;
    }
    const tied = candidates.filter((c) => c.score >= bestScore - 1e-6);
    return tied[Math.floor(Math.random() * tied.length)].move;
  }

  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const spread = Math.max(1, Math.abs(sorted[0].score - sorted[sorted.length - 1].score));

  if (difficulty === 'strong') {
    const noise = options?.strongNoise ?? spread * 0.06;
    const topK = Math.min(sorted.length, options?.strongTopK ?? 3);
    const pool = sorted.slice(0, topK);
    let best = pool[0];
    let bestVal = -Infinity;
    for (const c of pool) {
      const val = c.score + (Math.random() - 0.5) * noise;
      if (val > bestVal) {
        bestVal = val;
        best = c;
      }
    }
    return best.move;
  }

  // normal: 上位候補からやや広めのノイズ付きで選択（明らかな必敗・大悪手は避けつつ適度に隙がある）
  const noise = options?.normalNoise ?? spread * 0.28;
  const topK = Math.min(sorted.length, options?.normalTopK ?? Math.max(3, Math.ceil(sorted.length * 0.45)));
  const pool = sorted.slice(0, topK);
  let best = pool[0];
  let bestVal = -Infinity;
  for (const c of pool) {
    const val = c.score + (Math.random() - 0.5) * noise;
    if (val > bestVal) {
      bestVal = val;
      best = c;
    }
  }
  return best.move;
}

/**
 * 難易度に応じた倍率やパラメータを簡単に選ぶユーティリティ
 */
export function byDifficulty<T>(
  difficulty: CpuDifficulty,
  normal: T,
  strong: T,
  strongest: T
): T {
  if (difficulty === 'strongest') return strongest;
  if (difficulty === 'strong') return strong;
  return normal;
}
