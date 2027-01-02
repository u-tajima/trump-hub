import type { CpuDifficulty, HitAndBlowRules, PlayerInfo } from '../types/game';

export interface HitAndBlowPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  attempts: number;
}

export interface HitAndBlowEntry {
  attempt: number;
  playerId: string;
  playerName: string;
  guess: number[];
  hit: number;
  blow: number;
}

export interface HitAndBlowInternalState {
  rules: HitAndBlowRules;
  players: HitAndBlowPlayerState[];
  secret: number[];
  history: HitAndBlowEntry[];
  turnIndex: number;
  winnerId: string | 'draw' | 'lose' | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface HitAndBlowClientState {
  rules: HitAndBlowRules;
  players: HitAndBlowPlayerState[];
  history: HitAndBlowEntry[];
  turnIndex: number;
  winnerId: string | 'draw' | 'lose' | null;
  phase: 'playing' | 'finished';
  lastLog: string;
  myId: string;
  /** 決着時のみ公開される秘密の数字列 */
  revealedSecret: number[] | null;
}

function generateSecret(digits: number): number[] {
  const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, digits);
}

export function evaluateHitAndBlow(
  secret: number[],
  guess: number[]
): { hit: number; blow: number } {
  let hit = 0;
  let blow = 0;
  for (let i = 0; i < secret.length; i++) {
    if (guess[i] === secret[i]) {
      hit++;
    } else if (secret.includes(guess[i])) {
      blow++;
    }
  }
  return { hit, blow };
}

export function initHitAndBlow(
  playersInfo: PlayerInfo[],
  rules: HitAndBlowRules
): HitAndBlowInternalState {
  const players: HitAndBlowPlayerState[] = playersInfo.map((p) => ({
    id: p.id,
    name: p.name,
    isBot: p.isBot,
    attempts: 0,
  }));

  const secret = generateSecret(rules.digits);

  return {
    rules,
    players,
    secret,
    history: [],
    turnIndex: 0,
    winnerId: null,
    phase: 'playing',
    lastLog:
      players.length === 1
        ? `重複なしの ${rules.digits}桁の数字を当ててください`
        : `${players[0].name} の推理からスタート（${rules.digits}桁）`,
  };
}

export function applyHitAndBlowAction(
  state: HitAndBlowInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: HitAndBlowInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }
  if (action.type !== 'guess') {
    return { state, error: '不明なアクションです' };
  }

  const { digits } = (action.payload as { digits?: number[] }) ?? {};
  if (!Array.isArray(digits) || digits.length !== state.rules.digits) {
    return { state, error: `${state.rules.digits}桁の数字を入力してください` };
  }
  const seen = new Set<number>();
  for (const d of digits) {
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 9) {
      return { state, error: '0〜9の数字を入力してください' };
    }
    if (seen.has(d)) {
      return { state, error: '同じ数字は重複して使えません' };
    }
    seen.add(d);
  }

  const { hit, blow } = evaluateHitAndBlow(state.secret, digits);
  const entry: HitAndBlowEntry = {
    attempt: state.history.length + 1,
    playerId: current.id,
    playerName: current.name,
    guess: [...digits],
    hit,
    blow,
  };

  const history = [...state.history, entry];
  const players = state.players.map((p, idx) =>
    idx === state.turnIndex ? { ...p, attempts: p.attempts + 1 } : p
  );

  const guessStr = digits.join('');

  // 完全一致で勝利
  if (hit === state.rules.digits) {
    return {
      state: {
        ...state,
        players,
        history,
        winnerId: current.id,
        phase: 'finished',
        lastLog: `${current.name} が「${guessStr}」で完全一致！クリア！`,
      },
    };
  }

  // 最大試行回数チェック
  const maxPerPlayer = state.rules.maxAttempts;
  if (maxPerPlayer > 0) {
    const allExhausted = players.every((p) => p.attempts >= maxPerPlayer);
    if (allExhausted) {
      const isSolo = players.length === 1;
      return {
        state: {
          ...state,
          players,
          history,
          winnerId: isSolo ? 'lose' : 'draw',
          phase: 'finished',
          lastLog: isSolo
            ? `手数上限に到達しました。正解は「${state.secret.join('')}」`
            : `引き分け！正解は「${state.secret.join('')}」`,
        },
      };
    }
  }

  const nextTurnIndex = (state.turnIndex + 1) % players.length;
  const nextPlayer = players[nextTurnIndex];
  const log =
    players.length === 1
      ? `${guessStr} -> ${hit} HIT / ${blow} BLOW`
      : `${current.name}: ${guessStr} (${hit}H ${blow}B) / 次は ${nextPlayer.name}`;

  return {
    state: {
      ...state,
      players,
      history,
      turnIndex: nextTurnIndex,
      lastLog: log,
    },
  };
}

function generateAllPermutations(digits: number): number[][] {
  const result: number[][] = [];
  const used = new Array<boolean>(10).fill(false);
  const current: number[] = [];

  function backtrack() {
    if (current.length === digits) {
      result.push([...current]);
      return;
    }
    for (let d = 0; d <= 9; d++) {
      if (used[d]) continue;
      used[d] = true;
      current.push(d);
      backtrack();
      current.pop();
      used[d] = false;
    }
  }

  backtrack();
  return result;
}

function evalHitBlowCode(secret: number[], guess: number[]): number {
  let hit = 0;
  let blow = 0;
  const len = secret.length;
  for (let i = 0; i < len; i++) {
    const g = guess[i];
    if (g === secret[i]) {
      hit++;
    } else {
      for (let j = 0; j < len; j++) {
        if (secret[j] === g) {
          blow++;
          break;
        }
      }
    }
  }
  return hit * 10 + blow;
}

function sampleSubset<T>(arr: T[], maxCount: number): T[] {
  if (arr.length <= maxCount) return arr;
  const copy = arr.slice();
  for (let i = 0; i < maxCount; i++) {
    const j = i + Math.floor(Math.random() * (copy.length - i));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy.slice(0, maxCount);
}

export function computeHitAndBlowBotAction(
  state: HitAndBlowInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const current = state.players[state.turnIndex];
  if (!current?.isBot) return null;

  const digits = state.rules.digits;

  // 初手は重複なしランダム生成（対称的に最適）
  if (state.history.length === 0) {
    return { type: 'guess', payload: { digits: generateSecret(digits) } };
  }

  const all = generateAllPermutations(digits);
  const guessedKeys = new Set(state.history.map((h) => h.guess.join('')));

  // ===== NORMAL: 直近1〜2件の履歴のみと照合する不完全推理 =====
  if (difficulty === 'normal') {
    const recentCount = Math.min(state.history.length, Math.random() < 0.5 ? 1 : 2);
    const recent = state.history.slice(-recentCount);
    const pool = all.filter((candidate) => {
      if (guessedKeys.has(candidate.join(''))) return false;
      return recent.every((h) => {
        const code = evalHitBlowCode(candidate, h.guess);
        return code === h.hit * 10 + h.blow;
      });
    });

    const pick =
      pool.length > 0
        ? pool[Math.floor(Math.random() * pool.length)]
        : generateSecret(digits);
    return { type: 'guess', payload: { digits: pick } };
  }

  // 全履歴に矛盾しない候補を抽出（state.secret は一切参照しない公正推理）
  const consistent = all.filter((candidate) =>
    state.history.every((h) => {
      const code = evalHitBlowCode(candidate, h.guess);
      return code === h.hit * 10 + h.blow;
    })
  );

  if (consistent.length === 0) {
    return { type: 'guess', payload: { digits: generateSecret(digits) } };
  }

  // ===== STRONG: 全履歴整合 + 序盤は未推測数字を多く含む候補を優先 =====
  if (difficulty === 'strong') {
    if (consistent.length <= 2) {
      const pick = consistent[Math.floor(Math.random() * consistent.length)];
      return { type: 'guess', payload: { digits: pick } };
    }

    const seenDigits = new Set<number>();
    for (const h of state.history) {
      for (const d of h.guess) seenDigits.add(d);
    }

    if (seenDigits.size < 10 && consistent.length > 6) {
      let maxUnseen = 0;
      const scored: { cand: number[]; unseen: number }[] = [];
      for (const cand of consistent) {
        let unseen = 0;
        for (const d of cand) {
          if (!seenDigits.has(d)) unseen++;
        }
        if (unseen > maxUnseen) maxUnseen = unseen;
        scored.push({ cand, unseen });
      }
      if (maxUnseen > 0) {
        const preferred = scored.filter((s) => s.unseen === maxUnseen);
        const pick = preferred[Math.floor(Math.random() * preferred.length)].cand;
        return { type: 'guess', payload: { digits: pick } };
      }
    }

    const pick = consistent[Math.floor(Math.random() * consistent.length)];
    return { type: 'guess', payload: { digits: pick } };
  }

  // ===== STRONGEST: 情報利得最大化 / 期待残候補数 sum(bucket^2) 最小化 =====
  if (consistent.length <= 2) {
    return { type: 'guess', payload: { digits: consistent[0] } };
  }

  const targetPool = consistent.length > 180 ? sampleSubset(consistent, 120) : consistent;
  const guessCandidates: { guess: number[]; isConsistent: boolean }[] = [];

  if (consistent.length > 180) {
    for (const g of sampleSubset(consistent, 120)) {
      guessCandidates.push({ guess: g, isConsistent: true });
    }
  } else {
    for (const g of consistent) {
      guessCandidates.push({ guess: g, isConsistent: true });
    }
    // 残候補が少ないときは候補外の切り分け手（プローブ）も評価対象に加える
    if (consistent.length <= 50) {
      const consistentKeySet = new Set(consistent.map((c) => c.join('')));
      const extraPool = all.filter((c) => {
        const k = c.join('');
        return !consistentKeySet.has(k) && !guessedKeys.has(k);
      });
      for (const g of sampleSubset(extraPool, 50)) {
        guessCandidates.push({ guess: g, isConsistent: false });
      }
    }
  }

  const buckets = new Int32Array(60);
  const usedKeys: number[] = [];
  let bestGuess = consistent[0];
  let bestScore = Infinity;

  for (const item of guessCandidates) {
    usedKeys.length = 0;
    for (const secretCand of targetPool) {
      const code = evalHitBlowCode(secretCand, item.guess);
      if (buckets[code] === 0) usedKeys.push(code);
      buckets[code]++;
    }

    let sumSq = 0;
    for (let i = 0; i < usedKeys.length; i++) {
      const k = usedKeys[i];
      const cnt = buckets[k];
      sumSq += cnt * cnt;
      buckets[k] = 0;
    }

    // 同じ期待残候補数なら即当たりの可能性がある consistent 候補を優先
    const score = sumSq - (item.isConsistent ? 0.5 : 0);
    if (score < bestScore) {
      bestScore = score;
      bestGuess = item.guess;
    }
  }

  return { type: 'guess', payload: { digits: bestGuess } };
}

export function sanitizeHitAndBlowState(
  state: HitAndBlowInternalState,
  playerId: string
): HitAndBlowClientState {
  return {
    rules: state.rules,
    players: state.players,
    history: state.history,
    turnIndex: state.turnIndex,
    winnerId: state.winnerId,
    phase: state.phase,
    lastLog: state.lastLog,
    myId: playerId,
    revealedSecret: state.phase === 'finished' ? [...state.secret] : null,
  };
}
