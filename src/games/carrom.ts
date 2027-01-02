import type { CarromRules, CpuDifficulty, PlayerInfo } from '../types/game';
import { byDifficulty } from './botUtils';

export const CARROM_BOARD_SIZE = 1000;
export const CARROM_WALL_INSET = 14;
export const CARROM_POCKET_RADIUS = 38;
export const CARROM_PIECE_RADIUS = 22;
export const CARROM_STRIKER_RADIUS = 27;
export const CARROM_BASELINE_MIN_X = 215;
export const CARROM_BASELINE_MAX_X = 785;
export const CARROM_BASELINE_Y_P0 = 835;
export const CARROM_BASELINE_Y_P1 = 165;
export const CARROM_MAX_SHOT_SPEED = 42;
export const CARROM_MIN_SHOT_SPEED = 2.5;
export const CARROM_MAX_STEPS = 420;

export const CARROM_POCKETS: readonly { x: number; y: number }[] = [
  { x: 52, y: 52 },
  { x: 948, y: 52 },
  { x: 52, y: 948 },
  { x: 948, y: 948 },
];

export type CarromPieceColor = 'white' | 'black' | 'queen';

export interface CarromPiece {
  id: string;
  color: CarromPieceColor;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pocketed: boolean;
}

export interface CarromStriker {
  x: number;
  y: number;
  vx: number;
  vy: number;
  pocketed: boolean;
}

export interface CarromPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  color: 'white' | 'black';
  score: number;
  pocketedCount: number;
}

export interface CarromShotRecord {
  shotId: number;
  shooterId: string;
  shooterIndex: 0 | 1;
  initialPieces: CarromPiece[];
  initialStriker: CarromStriker;
  pocketedIds: string[];
  strikerPocketed: boolean;
  steps: number;
  summary: string;
}

export interface CarromInternalState {
  rules: CarromRules;
  players: [CarromPlayerState, CarromPlayerState];
  pieces: CarromPiece[];
  turnIndex: 0 | 1;
  queenPendingBy: string | null;
  queenOwnerId: string | null;
  shotSeq: number;
  lastShot: CarromShotRecord | null;
  nextBotActionAt: number;
  winnerId: string | 'draw' | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface CarromClientState extends CarromInternalState {
  myId: string;
}

export interface CarromStepResult {
  moving: boolean;
  newlyPocketedIds: string[];
  strikerNewlyPocketed: boolean;
  collisions: { x: number; y: number; intensity: number }[];
}

const SUBSTEPS = 3;
const WALL_RESTITUTION = 0.78;
const PIECE_RESTITUTION = 0.88;
const PIECE_MASS = 1.0;
const STRIKER_MASS = 2.4;
const LINEAR_DRAG = 0.984;
const COULOMB_FRICTION = 0.045;
const STOP_SPEED = 0.14;
const POCKET_CAPTURE_RADIUS = CARROM_POCKET_RADIUS - 3;

function clonePieces(pieces: CarromPiece[]): CarromPiece[] {
  return pieces.map((p) => ({ ...p }));
}

function createInitialPieces(piecesPerSide: 5 | 9): CarromPiece[] {
  const cx = CARROM_BOARD_SIZE / 2;
  const cy = CARROM_BOARD_SIZE / 2;
  const pieces: CarromPiece[] = [
    {
      id: 'queen',
      color: 'queen',
      x: cx,
      y: cy,
      vx: 0,
      vy: 0,
      pocketed: false,
    },
  ];

  // 内リング: 6個（白3・黒3を交互配置、半径46）
  const innerRadius = CARROM_PIECE_RADIUS * 2 + 2;
  let whiteIdx = 1;
  let blackIdx = 1;

  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI * 2) / 6 - Math.PI / 2;
    const color: 'white' | 'black' = i % 2 === 0 ? 'white' : 'black';
    const id = color === 'white' ? `w${whiteIdx++}` : `b${blackIdx++}`;
    pieces.push({
      id,
      color,
      x: cx + Math.cos(angle) * innerRadius,
      y: cy + Math.sin(angle) * innerRadius,
      vx: 0,
      vy: 0,
      pocketed: false,
    });
  }

  // 外リング: piecesPerSide===9 なら12個（白6・黒6）、5 なら4個（白2・黒2）
  const outerCount = piecesPerSide === 9 ? 12 : 4;
  const outerRadius = CARROM_PIECE_RADIUS * 4 + 3;
  const angleOffset = piecesPerSide === 9 ? -Math.PI / 2 : -Math.PI / 4;

  for (let i = 0; i < outerCount; i++) {
    const angle = (i * Math.PI * 2) / outerCount + angleOffset;
    const color: 'white' | 'black' = i % 2 === 0 ? 'white' : 'black';
    const id = color === 'white' ? `w${whiteIdx++}` : `b${blackIdx++}`;
    pieces.push({
      id,
      color,
      x: cx + Math.cos(angle) * outerRadius,
      y: cy + Math.sin(angle) * outerRadius,
      vx: 0,
      vy: 0,
      pocketed: false,
    });
  }

  return pieces;
}

export function getCarromBaselineY(playerIndex: 0 | 1): number {
  return playerIndex === 0 ? CARROM_BASELINE_Y_P0 : CARROM_BASELINE_Y_P1;
}

/**
 * ベースライン上で既存パックと重ならないストライカーX位置を返す
 */
export function resolveCarromStrikerX(
  pieces: readonly CarromPiece[],
  desiredX: number,
  baselineY: number
): number {
  const clamped = Math.max(CARROM_BASELINE_MIN_X, Math.min(CARROM_BASELINE_MAX_X, desiredX));
  const minDist = CARROM_STRIKER_RADIUS + CARROM_PIECE_RADIUS + 2;
  const minDistSq = minDist * minDist;

  const isFree = (x: number): boolean => {
    for (const p of pieces) {
      if (p.pocketed) continue;
      const dx = p.x - x;
      const dy = p.y - baselineY;
      if (dx * dx + dy * dy < minDistSq) return false;
    }
    return true;
  };

  if (isFree(clamped)) return clamped;

  for (let offset = 6; offset <= CARROM_BASELINE_MAX_X - CARROM_BASELINE_MIN_X; offset += 6) {
    const right = clamped + offset;
    if (right <= CARROM_BASELINE_MAX_X && isFree(right)) return right;
    const left = clamped - offset;
    if (left >= CARROM_BASELINE_MIN_X && isFree(left)) return left;
  }

  return clamped;
}

function findFreeCenterSpot(pieces: readonly CarromPiece[]): { x: number; y: number } {
  const cx = CARROM_BOARD_SIZE / 2;
  const cy = CARROM_BOARD_SIZE / 2;
  const minDist = CARROM_PIECE_RADIUS * 2 + 2;
  const minDistSq = minDist * minDist;

  const isFree = (x: number, y: number): boolean => {
    for (const p of pieces) {
      if (p.pocketed) continue;
      const dx = p.x - x;
      const dy = p.y - y;
      if (dx * dx + dy * dy < minDistSq) return false;
    }
    return true;
  };

  if (isFree(cx, cy)) return { x: cx, y: cy };

  for (let r = 24; r <= 240; r += 12) {
    const steps = Math.max(8, Math.round((2 * Math.PI * r) / 24));
    for (let i = 0; i < steps; i++) {
      const a = (i * Math.PI * 2) / steps;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (isFree(x, y)) return { x, y };
    }
  }

  return { x: cx, y: cy };
}

function isInPocket(x: number, y: number): boolean {
  const rSq = POCKET_CAPTURE_RADIUS * POCKET_CAPTURE_RADIUS;
  for (const pocket of CARROM_POCKETS) {
    const dx = x - pocket.x;
    const dy = y - pocket.y;
    if (dx * dx + dy * dy <= rSq) return true;
  }
  return false;
}

function resolveWallBounce(body: { x: number; y: number; vx: number; vy: number }, radius: number): void {
  const minPos = CARROM_WALL_INSET + radius;
  const maxPos = CARROM_BOARD_SIZE - CARROM_WALL_INSET - radius;

  if (body.x < minPos) {
    body.x = minPos;
    if (body.vx < 0) body.vx = -body.vx * WALL_RESTITUTION;
  } else if (body.x > maxPos) {
    body.x = maxPos;
    if (body.vx > 0) body.vx = -body.vx * WALL_RESTITUTION;
  }

  if (body.y < minPos) {
    body.y = minPos;
    if (body.vy < 0) body.vy = -body.vy * WALL_RESTITUTION;
  } else if (body.y > maxPos) {
    body.y = maxPos;
    if (body.vy > 0) body.vy = -body.vy * WALL_RESTITUTION;
  }
}

function resolveCircleCollision(
  a: { x: number; y: number; vx: number; vy: number },
  ra: number,
  ma: number,
  b: { x: number; y: number; vx: number; vy: number },
  rb: number,
  mb: number
): { x: number; y: number; intensity: number } | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const minDist = ra + rb;
  const distSq = dx * dx + dy * dy;

  if (distSq >= minDist * minDist) return null;

  let dist: number;
  let nx: number;
  let ny: number;
  if (distSq === 0) {
    // 完全重複時は微小オフセット方向へ分離
    dist = 0;
    nx = 1;
    ny = 0;
  } else {
    dist = Math.sqrt(distSq);
    nx = dx / dist;
    ny = dy / dist;
  }

  // めり込み補正
  const overlap = minDist - dist;
  const invMa = 1 / ma;
  const invMb = 1 / mb;
  const invSum = invMa + invMb;
  const corr = overlap / invSum;

  a.x -= nx * corr * invMa;
  a.y -= ny * corr * invMa;
  b.x += nx * corr * invMb;
  b.y += ny * corr * invMb;

  // 相対速度
  const rvx = b.vx - a.vx;
  const rvy = b.vy - a.vy;
  const velAlongNormal = rvx * nx + rvy * ny;

  if (velAlongNormal > 0) return null;

  const impulse = (-(1 + PIECE_RESTITUTION) * velAlongNormal) / invSum;
  const ix = impulse * nx;
  const iy = impulse * ny;

  a.vx -= ix * invMa;
  a.vy -= iy * invMa;
  b.vx += ix * invMb;
  b.vy += iy * invMb;

  return {
    x: a.x + nx * ra,
    y: a.y + ny * ra,
    intensity: Math.min(1, Math.abs(velAlongNormal) / 24),
  };
}

function applyFriction(body: { vx: number; vy: number }): boolean {
  const speed = Math.hypot(body.vx, body.vy);
  if (speed <= STOP_SPEED) {
    body.vx = 0;
    body.vy = 0;
    return false;
  }
  const nextSpeed = Math.max(0, speed * LINEAR_DRAG - COULOMB_FRICTION);
  if (nextSpeed <= STOP_SPEED) {
    body.vx = 0;
    body.vy = 0;
    return false;
  }
  const ratio = nextSpeed / speed;
  body.vx *= ratio;
  body.vy *= ratio;
  return true;
}

/**
 * 決定論的な1フレーム（60fps相当）物理シミュレーションステップ。
 * エンジン側とクライアントCanvasアニメーション側で同一関数を共有し、停止位置を完全一致させる。
 */
export function simulateCarromStep(
  pieces: CarromPiece[],
  striker: CarromStriker
): CarromStepResult {
  const newlyPocketedIds: string[] = [];
  let strikerNewlyPocketed = false;
  const collisions: { x: number; y: number; intensity: number }[] = [];

  for (let sub = 0; sub < SUBSTEPS; sub++) {
    // 位置更新 & ポケット判定 & 壁反射
    for (const p of pieces) {
      if (p.pocketed) continue;
      p.x += p.vx / SUBSTEPS;
      p.y += p.vy / SUBSTEPS;

      if (isInPocket(p.x, p.y)) {
        p.pocketed = true;
        p.vx = 0;
        p.vy = 0;
        newlyPocketedIds.push(p.id);
        continue;
      }
      resolveWallBounce(p, CARROM_PIECE_RADIUS);
    }

    if (!striker.pocketed) {
      striker.x += striker.vx / SUBSTEPS;
      striker.y += striker.vy / SUBSTEPS;

      if (isInPocket(striker.x, striker.y)) {
        striker.pocketed = true;
        striker.vx = 0;
        striker.vy = 0;
        strikerNewlyPocketed = true;
      } else {
        resolveWallBounce(striker, CARROM_STRIKER_RADIUS);
      }
    }

    // ストライカー vs パック衝突
    if (!striker.pocketed) {
      for (const p of pieces) {
        if (p.pocketed) continue;
        const hit = resolveCircleCollision(
          striker,
          CARROM_STRIKER_RADIUS,
          STRIKER_MASS,
          p,
          CARROM_PIECE_RADIUS,
          PIECE_MASS
        );
        if (hit && hit.intensity > 0.08) collisions.push(hit);
      }
    }

    // パック vs パック衝突
    for (let i = 0; i < pieces.length; i++) {
      const a = pieces[i];
      if (a.pocketed) continue;
      for (let j = i + 1; j < pieces.length; j++) {
        const b = pieces[j];
        if (b.pocketed) continue;
        const hit = resolveCircleCollision(
          a,
          CARROM_PIECE_RADIUS,
          PIECE_MASS,
          b,
          CARROM_PIECE_RADIUS,
          PIECE_MASS
        );
        if (hit && hit.intensity > 0.08) collisions.push(hit);
      }
    }

    // 衝突押し出し後の壁クランプ
    for (const p of pieces) {
      if (p.pocketed) continue;
      resolveWallBounce(p, CARROM_PIECE_RADIUS);
    }
    if (!striker.pocketed) {
      resolveWallBounce(striker, CARROM_STRIKER_RADIUS);
    }
  }

  // 摩擦減速
  let moving = false;
  for (const p of pieces) {
    if (p.pocketed) continue;
    if (applyFriction(p)) moving = true;
  }
  if (!striker.pocketed) {
    if (applyFriction(striker)) moving = true;
  }

  return {
    moving,
    newlyPocketedIds,
    strikerNewlyPocketed,
    collisions,
  };
}

export function initCarrom(playersInfo: PlayerInfo[], rules: CarromRules): CarromInternalState {
  const players: [CarromPlayerState, CarromPlayerState] = [
    {
      id: playersInfo[0].id,
      name: playersInfo[0].name,
      isBot: playersInfo[0].isBot,
      color: 'white',
      score: 0,
      pocketedCount: 0,
    },
    {
      id: playersInfo[1].id,
      name: playersInfo[1].name,
      isBot: playersInfo[1].isBot,
      color: 'black',
      score: 0,
      pocketedCount: 0,
    },
  ];

  return {
    rules,
    players,
    pieces: createInitialPieces(rules.piecesPerSide),
    turnIndex: 0,
    queenPendingBy: null,
    queenOwnerId: null,
    shotSeq: 0,
    lastShot: null,
    nextBotActionAt: 0,
    winnerId: null,
    phase: 'playing',
    lastLog: `${players[0].name} (白) のブレイクショット！`,
  };
}

function recomputePlayerScores(
  players: [CarromPlayerState, CarromPlayerState],
  pieces: CarromPiece[],
  queenOwnerId: string | null,
  queenBonus: number
): [CarromPlayerState, CarromPlayerState] {
  const whitePocketed = pieces.filter((p) => p.color === 'white' && p.pocketed).length;
  const blackPocketed = pieces.filter((p) => p.color === 'black' && p.pocketed).length;

  return [
    {
      ...players[0],
      pocketedCount: whitePocketed,
      score: whitePocketed + (queenOwnerId === players[0].id ? queenBonus : 0),
    },
    {
      ...players[1],
      pocketedCount: blackPocketed,
      score: blackPocketed + (queenOwnerId === players[1].id ? queenBonus : 0),
    },
  ];
}

export function applyCarromAction(
  state: CarromInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: CarromInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }

  const shooterIndex = state.turnIndex;
  const shooter = state.players[shooterIndex];
  if (shooter.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }

  if (action.type !== 'shoot') {
    return { state, error: '不明なアクションです' };
  }

  const payload = action.payload as { strikerX?: number; vx?: number; vy?: number } | undefined;
  if (
    !payload ||
    typeof payload.strikerX !== 'number' ||
    typeof payload.vx !== 'number' ||
    typeof payload.vy !== 'number' ||
    !Number.isFinite(payload.strikerX) ||
    !Number.isFinite(payload.vx) ||
    !Number.isFinite(payload.vy)
  ) {
    return { state, error: 'ショットパラメータが不正です' };
  }

  const rawSpeed = Math.hypot(payload.vx, payload.vy);
  if (rawSpeed < CARROM_MIN_SHOT_SPEED) {
    return { state, error: 'ショットの威力が弱すぎます' };
  }

  const scale = rawSpeed > CARROM_MAX_SHOT_SPEED ? CARROM_MAX_SHOT_SPEED / rawSpeed : 1;
  const vx = payload.vx * scale;
  const vy = payload.vy * scale;

  const baselineY = getCarromBaselineY(shooterIndex);
  const startX = resolveCarromStrikerX(state.pieces, payload.strikerX, baselineY);

  const initialPieces = clonePieces(state.pieces).map((p) => ({ ...p, vx: 0, vy: 0 }));
  const initialStriker: CarromStriker = {
    x: startX,
    y: baselineY,
    vx,
    vy,
    pocketed: false,
  };

  // 物理シミュレーション実行
  const simPieces = clonePieces(initialPieces);
  const simStriker: CarromStriker = { ...initialStriker };
  const pocketedIds: string[] = [];
  let strikerPocketed = false;
  let steps = 0;

  for (let i = 0; i < CARROM_MAX_STEPS; i++) {
    steps = i + 1;
    const res = simulateCarromStep(simPieces, simStriker);
    if (res.newlyPocketedIds.length > 0) {
      pocketedIds.push(...res.newlyPocketedIds);
    }
    if (res.strikerNewlyPocketed) {
      strikerPocketed = true;
    }
    if (!res.moving) break;
  }

  // 全停止を保証
  for (const p of simPieces) {
    p.vx = 0;
    p.vy = 0;
  }

  const ownColor = shooter.color;
  const pocketedSet = new Set(pocketedIds);
  const ownPocketed = simPieces.filter((p) => p.color === ownColor && pocketedSet.has(p.id)).length;
  const queenPiece = simPieces.find((p) => p.color === 'queen')!;
  const queenPocketedThisTurn = pocketedSet.has(queenPiece.id);

  let queenPendingBy = state.queenPendingBy;
  let queenOwnerId = state.queenOwnerId;
  const events: string[] = [];

  const returnQueenToCenter = () => {
    const spot = findFreeCenterSpot(simPieces);
    queenPiece.pocketed = false;
    queenPiece.x = spot.x;
    queenPiece.y = spot.y;
    queenPiece.vx = 0;
    queenPiece.vy = 0;
  };

  if (strikerPocketed) {
    // ファウル: 落とした自色パックがあれば1個中央に戻す
    events.push('ファウル（ストライカー落下）');
    const pocketedOwn = simPieces.find((p) => p.color === ownColor && p.pocketed);
    if (pocketedOwn) {
      const spot = findFreeCenterSpot(simPieces);
      pocketedOwn.pocketed = false;
      pocketedOwn.x = spot.x;
      pocketedOwn.y = spot.y;
      pocketedOwn.vx = 0;
      pocketedOwn.vy = 0;
      events.push('ペナルティで1個返却');
    }
    if (queenPendingBy === shooter.id || queenPocketedThisTurn) {
      returnQueenToCenter();
      queenPendingBy = null;
      events.push('クイーン中央復帰');
    }
  } else {
    // 前手からクイーンカバー待ちだった場合
    if (queenPendingBy === shooter.id) {
      if (ownPocketed > 0) {
        queenOwnerId = shooter.id;
        queenPendingBy = null;
        events.push(`クイーン獲得 (+${state.rules.queenBonus})`);
      } else {
        returnQueenToCenter();
        queenPendingBy = null;
        events.push('クイーンカバー失敗・中央復帰');
      }
    }

    // 今ターンでクイーンを落とした場合
    if (queenPocketedThisTurn) {
      const ownLeftNow = simPieces.filter((p) => p.color === ownColor && !p.pocketed).length;
      if (ownPocketed > 0 || ownLeftNow === 0) {
        queenOwnerId = shooter.id;
        queenPendingBy = null;
        events.push(`クイーン獲得 (+${state.rules.queenBonus})`);
      } else {
        queenPendingBy = shooter.id;
        events.push('クイーンイン！次手でカバー');
      }
    }

    if (ownPocketed > 0) {
      events.push(`${ownColor === 'white' ? '白' : '黒'}×${ownPocketed} ポケットイン`);
    }
  }

  // クイーン未獲得（盤上またはカバー待ち）のまま同手でクイーンを落とさずに自色最後のパックを落とした場合、
  // 公式ルールに準じて自色パック1個を中央付近へ返却する（ペナルティ）
  let lastPiecePenalty = false;
  const queenOnBoardBeforeCheck = !queenPiece.pocketed || queenPendingBy !== null;
  const ownLeftAfterShot = simPieces.filter((p) => p.color === ownColor && !p.pocketed).length;
  if (queenOnBoardBeforeCheck && !queenPocketedThisTurn && ownLeftAfterShot === 0) {
    const returnPiece =
      simPieces.find((p) => p.color === ownColor && pocketedSet.has(p.id) && p.pocketed) ??
      simPieces.find((p) => p.color === ownColor && p.pocketed);
    if (returnPiece) {
      const spot = findFreeCenterSpot(simPieces);
      returnPiece.pocketed = false;
      returnPiece.x = spot.x;
      returnPiece.y = spot.y;
      returnPiece.vx = 0;
      returnPiece.vy = 0;
      lastPiecePenalty = true;
      events.push('クイーン未獲得で最終パック落下・1個返却');
    }
  }

  const nextPlayers = recomputePlayerScores(
    state.players,
    simPieces,
    queenOwnerId,
    state.rules.queenBonus
  );

  // 勝敗判定
  const whiteLeft = simPieces.filter((p) => p.color === 'white' && !p.pocketed).length;
  const blackLeft = simPieces.filter((p) => p.color === 'black' && !p.pocketed).length;
  const queenOnBoard = !queenPiece.pocketed || queenPendingBy !== null;

  let winnerId: string | 'draw' | null = null;
  let phase: 'playing' | 'finished' = 'playing';

  if (!queenOnBoard) {
    if (whiteLeft === 0 && blackLeft === 0) {
      if (nextPlayers[0].score > nextPlayers[1].score) winnerId = nextPlayers[0].id;
      else if (nextPlayers[1].score > nextPlayers[0].score) winnerId = nextPlayers[1].id;
      else winnerId = 'draw';
      phase = 'finished';
    } else if (whiteLeft === 0) {
      winnerId = nextPlayers[0].id;
      phase = 'finished';
    } else if (blackLeft === 0) {
      winnerId = nextPlayers[1].id;
      phase = 'finished';
    }
  }

  // 継続ターン判定
  const keepTurn =
    phase === 'playing' &&
    !strikerPocketed &&
    !lastPiecePenalty &&
    (ownPocketed > 0 || queenPocketedThisTurn);
  const nextTurnIndex: 0 | 1 = keepTurn ? shooterIndex : shooterIndex === 0 ? 1 : 0;

  const summary =
    events.length > 0
      ? `${shooter.name}: ${events.join(' / ')}`
      : `${shooter.name}: ノーポケット`;

  let lastLog = summary;
  if (phase === 'finished') {
    if (winnerId === 'draw') {
      lastLog = '引き分け！';
    } else {
      const winner = nextPlayers.find((p) => p.id === winnerId);
      lastLog = `${winner?.name ?? ''} の勝利！`;
    }
  } else if (keepTurn) {
    lastLog = `${summary} → 継続ターン！`;
  } else {
    lastLog = `${summary} → ${nextPlayers[nextTurnIndex].name} の番`;
  }

  const shotSeq = state.shotSeq + 1;
  const lastShot: CarromShotRecord = {
    shotId: shotSeq,
    shooterId: shooter.id,
    shooterIndex,
    initialPieces,
    initialStriker,
    pocketedIds,
    strikerPocketed,
    steps,
    summary,
  };

  return {
    state: {
      ...state,
      players: nextPlayers,
      pieces: simPieces,
      turnIndex: nextTurnIndex,
      queenPendingBy,
      queenOwnerId,
      shotSeq,
      lastShot,
      nextBotActionAt: Date.now() + Math.ceil((steps / 60) * 1000) + 550,
      winnerId,
      phase,
      lastLog,
    },
  };
}

export function sanitizeCarromState(
  state: CarromInternalState,
  playerId: string
): CarromClientState {
  return {
    ...state,
    myId: playerId,
  };
}

interface CarromBotCandidate {
  strikerX: number;
  vx: number;
  vy: number;
  geoScore: number;
  targetKey: string;
}

function simulateCarromBotShot(
  basePieces: readonly CarromPiece[],
  baselineY: number,
  strikerX: number,
  vx: number,
  vy: number
): {
  pieces: CarromPiece[];
  pocketedIds: string[];
  strikerPocketed: boolean;
} {
  const simPieces = clonePieces(basePieces as CarromPiece[]).map((p) => ({ ...p, vx: 0, vy: 0 }));
  const simStriker: CarromStriker = {
    x: strikerX,
    y: baselineY,
    vx,
    vy,
    pocketed: false,
  };
  const pocketedIds: string[] = [];
  let strikerPocketed = false;

  for (let i = 0; i < CARROM_MAX_STEPS; i++) {
    const res = simulateCarromStep(simPieces, simStriker);
    if (res.newlyPocketedIds.length > 0) pocketedIds.push(...res.newlyPocketedIds);
    if (res.strikerNewlyPocketed) strikerPocketed = true;
    if (!res.moving) break;
  }

  return { pieces: simPieces, pocketedIds, strikerPocketed };
}

/**
 * 生存している自色パックと最寄りポケットの直線上を狙ってストライカー位置と初速を計算するBot
 */
export function computeCarromBotAction(
  state: CarromInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const shooterIndex = state.turnIndex;
  const shooter = state.players[shooterIndex];
  const oppColor: 'white' | 'black' = shooter.color === 'white' ? 'black' : 'white';
  const baselineY = getCarromBaselineY(shooterIndex);

  const ownPieces = state.pieces.filter((p) => !p.pocketed && p.color === shooter.color);
  const queen = state.pieces.find((p) => p.color === 'queen' && !p.pocketed);
  const mustCoverQueen = state.queenPendingBy === shooter.id;
  const mustPocketQueenFirst = !mustCoverQueen && Boolean(queen) && ownPieces.length === 1;

  const targets: CarromPiece[] = [];
  if (mustCoverQueen) {
    // クイーンカバー待ちのときは自色パックのみを狙う
    targets.push(...ownPieces);
  } else {
    targets.push(...ownPieces);
    if (queen) {
      if (difficulty === 'normal') {
        if (ownPieces.length <= 3) targets.push(queen);
      } else {
        // strong / strongest は序盤でもチャンスがあればクイーンを狙える
        if (ownPieces.length <= 5 || state.queenPendingBy === null) {
          targets.push(queen);
        }
      }
    }
  }

  if (targets.length === 0) return null;

  const activePieces = state.pieces.filter((p) => !p.pocketed);
  const baselineStep = byDifficulty(difficulty, 140, 55, 45);
  const maxAngleJitterDeg = byDifficulty(difficulty, 3.6, 1.4, 0.35);
  const speedJitterFrac = byDifficulty(difficulty, 0.09, 0.035, 0.01);

  const countObstacles = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    ignoreId: string,
    clearance: number
  ): number => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1) return 0;
    let count = 0;
    for (const p of activePieces) {
      if (p.id === ignoreId) continue;
      const t = ((p.x - x1) * dx + (p.y - y1) * dy) / lenSq;
      if (t <= 0.04 || t >= 0.96) continue;
      const px = x1 + t * dx;
      const py = y1 + t * dy;
      const dist = Math.hypot(p.x - px, p.y - py);
      if (dist < clearance) count++;
    }
    return count;
  };

  const ghostOffset = CARROM_PIECE_RADIUS + CARROM_STRIKER_RADIUS - 1;
  // ターゲット×ポケットごとに最良の幾何候補を収集
  const bestByPair = new Map<string, CarromBotCandidate>();

  for (const target of targets) {
    for (let pIdx = 0; pIdx < CARROM_POCKETS.length; pIdx++) {
      const pocket = CARROM_POCKETS[pIdx];
      const toPocketX = pocket.x - target.x;
      const toPocketY = pocket.y - target.y;
      const distToPocket = Math.hypot(toPocketX, toPocketY);
      if (distToPocket < 1) continue;

      const dirX = toPocketX / distToPocket;
      const dirY = toPocketY / distToPocket;

      const ghostX = target.x - dirX * ghostOffset;
      const ghostY = target.y - dirY * ghostOffset;

      const candidateXs: number[] = [];
      if (Math.abs(dirY) > 0.15) {
        const t = (baselineY - ghostY) / dirY;
        const idealX = ghostX + dirX * t;
        if (idealX >= CARROM_BASELINE_MIN_X && idealX <= CARROM_BASELINE_MAX_X) {
          candidateXs.push(idealX);
        }
      }
      for (let x = CARROM_BASELINE_MIN_X; x <= CARROM_BASELINE_MAX_X; x += baselineStep) {
        candidateXs.push(x);
      }

      const pocketObstacles = countObstacles(
        target.x,
        target.y,
        pocket.x,
        pocket.y,
        target.id,
        CARROM_PIECE_RADIUS * 1.85
      );

      const pairKey = `${target.id}:${pIdx}`;

      for (const rawX of candidateXs) {
        const sx = resolveCarromStrikerX(state.pieces, rawX, baselineY);
        const shotDx = ghostX - sx;
        const shotDy = ghostY - baselineY;
        const shotDist = Math.hypot(shotDx, shotDy);
        if (shotDist < 40) continue;

        const shotDirX = shotDx / shotDist;
        const shotDirY = shotDy / shotDist;

        const alignment = shotDirX * dirX + shotDirY * dirY;
        if (alignment < (difficulty === 'normal' ? 0.35 : 0.32)) continue;

        const pathObstacles = countObstacles(
          sx,
          baselineY,
          ghostX,
          ghostY,
          target.id,
          CARROM_STRIKER_RADIUS + CARROM_PIECE_RADIUS - 3
        );

        let queenWeight = 0;
        if (target.color === 'queen') {
          if (mustPocketQueenFirst) queenWeight = 45;
          else if (ownPieces.length <= 2) queenWeight = 22;
          else if (difficulty !== 'normal') queenWeight = 12;
        } else if (mustCoverQueen && difficulty !== 'normal') {
          // クイーンカバー時はクリーンで確実な自色ポケットを最優先
          queenWeight = pathObstacles === 0 && pocketObstacles === 0 ? 35 : 10;
        } else if (mustPocketQueenFirst && difficulty !== 'normal') {
          // クイーン未獲得で残り1個の自色だけを落とすとペナルティなので抑える
          queenWeight = -40;
        }

        const score =
          alignment * 100 -
          pathObstacles * (mustCoverQueen ? 60 : 48) -
          pocketObstacles * (mustCoverQueen ? 65 : 55) -
          distToPocket * 0.05 -
          shotDist * 0.03 +
          queenWeight;

        const prev = bestByPair.get(pairKey);
        if (!prev || score > prev.geoScore) {
          const basePower = Math.min(
            CARROM_MAX_SHOT_SPEED * 0.92,
            Math.max(18, ((shotDist + distToPocket * 0.85) * 0.033) / Math.max(0.5, alignment))
          );
          bestByPair.set(pairKey, {
            strikerX: sx,
            vx: shotDirX * basePower,
            vy: shotDirY * basePower,
            geoScore: score,
            targetKey: pairKey,
          });
        }
      }
    }
  }

  const applyHumanJitter = (shot: { strikerX: number; vx: number; vy: number }) => {
    const baseSpeed = Math.hypot(shot.vx, shot.vy);
    const baseAngle = Math.atan2(shot.vy, shot.vx);
    const maxAngleJitterRad = (maxAngleJitterDeg * Math.PI) / 180;
    const angleJitter = (Math.random() - 0.5) * 2 * maxAngleJitterRad;
    const speedScale = 1 + (Math.random() - 0.5) * 2 * speedJitterFrac;
    const clampedSpeed = Math.max(
      CARROM_MIN_SHOT_SPEED,
      Math.min(CARROM_MAX_SHOT_SPEED, baseSpeed * speedScale)
    );
    const finalAngle = baseAngle + angleJitter;
    return {
      strikerX: shot.strikerX,
      vx: Math.cos(finalAngle) * clampedSpeed,
      vy: Math.sin(finalAngle) * clampedSpeed,
    };
  };

  const sortedCandidates = Array.from(bestByPair.values()).sort((a, b) => b.geoScore - a.geoScore);

  // ===== NORMAL: 上位2〜3件の幾何候補からランダム選択 =====
  if (difficulty === 'normal') {
    if (sortedCandidates.length > 0) {
      const topK = Math.min(3, sortedCandidates.length);
      const chosen = sortedCandidates[Math.floor(Math.random() * topK)];
      return { type: 'shoot', payload: applyHumanJitter(chosen) };
    }
  }

  // ===== STRONG: 高精度幾何探索（クイーンカバー優先） =====
  if (difficulty === 'strong') {
    if (sortedCandidates.length > 0) {
      return { type: 'shoot', payload: applyHumanJitter(sortedCandidates[0]) };
    }
  }

  // ===== STRONGEST: 上位6〜8候補を実物理シミュレーション検証 =====
  if (difficulty === 'strongest' && sortedCandidates.length > 0) {
    const startTime = Date.now();
    const deadline = startTime + 90;
    const topGeo = sortedCandidates.slice(0, 8);

    const nearestPocketDist = (x: number, y: number): number => {
      let minD = Infinity;
      for (const p of CARROM_POCKETS) {
        const d = Math.hypot(x - p.x, y - p.y);
        if (d < minD) minD = d;
      }
      return minD;
    };

    // ショット前の自色/敵色のポケット距離総和（ノーポケット時の展開評価用）
    let beforeOwnDist = 0;
    let beforeOppDist = 0;
    for (const p of activePieces) {
      if (p.color === shooter.color) beforeOwnDist += nearestPocketDist(p.x, p.y);
      else if (p.color === oppColor) beforeOppDist += nearestPocketDist(p.x, p.y);
    }

    let bestSimScore = -Infinity;
    let bestSimShot: { strikerX: number; vx: number; vy: number } = topGeo[0];

    for (let idx = 0; idx < topGeo.length; idx++) {
      const cand = topGeo[idx];
      const baseSpeed = Math.hypot(cand.vx, cand.vy);
      if (baseSpeed < CARROM_MIN_SHOT_SPEED) continue;
      const ux = cand.vx / baseSpeed;
      const uy = cand.vy / baseSpeed;

      // 上位4候補は2スピード、残りは1スピードで実物理検証
      const speedMults = idx < 4 ? [1.0, 1.14] : [1.0];

      for (const mult of speedMults) {
        if (Date.now() > deadline) break;
        const speed = Math.min(CARROM_MAX_SHOT_SPEED * 0.96, Math.max(15, baseSpeed * mult));
        const vx = ux * speed;
        const vy = uy * speed;

        const sim = simulateCarromBotShot(state.pieces, baselineY, cand.strikerX, vx, vy);
        const pocketSet = new Set(sim.pocketedIds);

        let ownPocketed = 0;
        let oppPocketed = 0;
        let queenPocketed = false;
        let ownLeftAfter = 0;
        let afterOwnDist = 0;
        let afterOppDist = 0;

        for (const p of sim.pieces) {
          if (pocketSet.has(p.id)) {
            if (p.color === shooter.color) ownPocketed++;
            else if (p.color === oppColor) oppPocketed++;
            else if (p.color === 'queen') queenPocketed = true;
          }
          if (!p.pocketed) {
            if (p.color === shooter.color) {
              ownLeftAfter++;
              afterOwnDist += nearestPocketDist(p.x, p.y);
            } else if (p.color === oppColor) {
              afterOppDist += nearestPocketDist(p.x, p.y);
            }
          }
        }

        let simScore = cand.geoScore * 0.35;
        if (sim.strikerPocketed) {
          simScore -= 5000;
        } else {
          // クイーンカバー成功は最優先
          if (mustCoverQueen && ownPocketed > 0) {
            simScore += 1800;
          } else if (mustCoverQueen && ownPocketed === 0) {
            simScore -= 900;
          }

          simScore += ownPocketed * 1200;
          simScore -= oppPocketed * 680;

          if (queenPocketed) {
            simScore += ownPocketed > 0 || ownLeftAfter === 0 ? 2200 : 1450;
          }

          // クイーン未獲得での最終自色パック落下ペナルティを回避
          const queenStillOnBoard = Boolean(queen) && !queenPocketed && !mustCoverQueen;
          if (queenStillOnBoard && ownLeftAfter === 0) {
            simScore -= 1800;
          }

          // 展開改善スコア（ノーポケット時でも自色を有利位置へ運ぶ）
          if (ownPocketed === 0 && !queenPocketed) {
            simScore += (beforeOwnDist - afterOwnDist) * 0.25 - (beforeOppDist - afterOppDist) * 0.2;
          }
        }

        if (simScore > bestSimScore) {
          bestSimScore = simScore;
          bestSimShot = { strikerX: cand.strikerX, vx, vy };
        }
      }
    }

    return { type: 'shoot', payload: applyHumanJitter(bestSimShot) };
  }

  // フォールバック: 自色パックの1つに向かってブレイクショット
  const fallbackTarget = targets[0];
  const sx = resolveCarromStrikerX(state.pieces, 500, baselineY);
  const dx = fallbackTarget.x - sx;
  const dy = fallbackTarget.y - baselineY;
  const dist = Math.max(1, Math.hypot(dx, dy));
  const power = 32;

  return {
    type: 'shoot',
    payload: applyHumanJitter({
      strikerX: sx,
      vx: (dx / dist) * power,
      vy: (dy / dist) * power,
    }),
  };
}
