import type { CorridorRules, PlayerInfo } from '../types/game';

export interface CorridorCoord {
  row: number;
  col: number;
}

export type CorridorSide = 0 | 1 | 2 | 3; // 0:下→上, 1:上→下, 2:左→右, 3:右→左
export type CorridorGoalMode = 'classic' | 'crown';

export interface CorridorPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  side: CorridorSide;
  pos: CorridorCoord;
  wallsLeft: number;
}

export type CorridorLastAction =
  | { kind: 'move'; side: CorridorSide; from: CorridorCoord; to: CorridorCoord }
  | { kind: 'wall'; side: CorridorSide; orientation: 'h' | 'v'; row: number; col: number };

export interface CorridorInternalState {
  rules: CorridorRules;
  boardSize: 7 | 9;
  goalMode: CorridorGoalMode;
  players: CorridorPlayerState[];
  hWalls: boolean[][]; // (N-1) x (N-1)
  vWalls: boolean[][]; // (N-1) x (N-1)
  turnIndex: number;
  moveCount: number;
  lastAction: CorridorLastAction | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface CorridorClientState extends CorridorInternalState {
  myId: string;
  validMoves: CorridorCoord[];
  validHWalls: CorridorCoord[];
  validVWalls: CorridorCoord[];
}

const ORTHO_DIRS: readonly [number, number][] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

function inBoard(n: number, r: number, c: number): boolean {
  return r >= 0 && r < n && c >= 0 && c < n;
}

function isValidInt(v: unknown, min: number, maxExclusive: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v < maxExclusive;
}

export function isCorridorGoalCell(
  n: number,
  goalMode: CorridorGoalMode,
  side: CorridorSide,
  pos: CorridorCoord
): boolean {
  if (goalMode === 'crown') {
    const mid = Math.floor(n / 2);
    return pos.row === mid && pos.col === mid;
  }
  if (side === 0) return pos.row === 0;
  if (side === 1) return pos.row === n - 1;
  if (side === 2) return pos.col === n - 1;
  return pos.col === 0;
}

/**
 * 隣接する2マス (r1,c1) - (r2,c2) の間に壁があるか判定
 */
export function isBlockedByWall(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  r1: number,
  c1: number,
  r2: number,
  c2: number
): boolean {
  const dr = r2 - r1;
  const dc = c2 - c1;
  if (Math.abs(dr) + Math.abs(dc) !== 1) return true;

  const wallN = n - 1;
  if (dr === 1) {
    return (c1 < wallN && hWalls[r1][c1]) || (c1 > 0 && hWalls[r1][c1 - 1]);
  }
  if (dr === -1) {
    return (c1 < wallN && hWalls[r2][c1]) || (c1 > 0 && hWalls[r2][c1 - 1]);
  }
  if (dc === 1) {
    return (r1 < wallN && vWalls[r1][c1]) || (r1 > 0 && vWalls[r1 - 1][c1]);
  }
  return (r1 < wallN && vWalls[r1][c2]) || (r1 > 0 && vWalls[r1 - 1][c2]);
}

/**
 * 駒の合法移動先を列挙（2〜4人対応：対面ストレートジャンプ＆壁/盤端/他駒時の斜め回避ジャンプ）
 */
export function getValidPawnMoves(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  myPos: CorridorCoord,
  otherPositions: CorridorCoord[]
): CorridorCoord[] {
  const occupied = new Set<string>(otherPositions.map((p) => `${p.row},${p.col}`));
  const moves: CorridorCoord[] = [];
  const seen = new Set<string>();
  const add = (r: number, c: number) => {
    const key = `${r},${c}`;
    if (!seen.has(key) && !occupied.has(key)) {
      seen.add(key);
      moves.push({ row: r, col: c });
    }
  };

  for (const [dr, dc] of ORTHO_DIRS) {
    const nr = myPos.row + dr;
    const nc = myPos.col + dc;
    if (!inBoard(n, nr, nc)) continue;
    if (isBlockedByWall(n, hWalls, vWalls, myPos.row, myPos.col, nr, nc)) continue;

    if (!occupied.has(`${nr},${nc}`)) {
      add(nr, nc);
      continue;
    }

    // 他プレイヤーの駒と隣接：奥が空いていて壁がなければストレートジャンプ
    const jr = nr + dr;
    const jc = nc + dc;
    if (
      inBoard(n, jr, jc) &&
      !occupied.has(`${jr},${jc}`) &&
      !isBlockedByWall(n, hWalls, vWalls, nr, nc, jr, jc)
    ) {
      add(jr, jc);
    } else {
      // 奥が盤外・壁・別の他プレイヤー駒なら左右（直交方向）へ斜め回避ジャンプ
      const sideDirs: [number, number][] =
        dr !== 0
          ? [
              [0, -1],
              [0, 1],
            ]
          : [
              [-1, 0],
              [1, 0],
            ];
      for (const [sdr, sdc] of sideDirs) {
        const sr = nr + sdr;
        const sc = nc + sdc;
        if (
          inBoard(n, sr, sc) &&
          !occupied.has(`${sr},${sc}`) &&
          !isBlockedByWall(n, hWalls, vWalls, nr, nc, sr, sc)
        ) {
          add(sr, sc);
        }
      }
    }
  }

  return moves;
}

/**
 * BFS で指定位置からゴール（対辺または中央王冠マス）までの最短歩数を計算（到達不能なら null）
 */
export function shortestPathToGoal(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  start: CorridorCoord,
  goalMode: CorridorGoalMode,
  side: CorridorSide
): number | null {
  if (isCorridorGoalCell(n, goalMode, side, start)) return 0;

  const visited = new Uint8Array(n * n);
  const queueR = new Int8Array(n * n);
  const queueC = new Int8Array(n * n);
  const queueD = new Int16Array(n * n);

  let head = 0;
  let tail = 0;
  visited[start.row * n + start.col] = 1;
  queueR[tail] = start.row;
  queueC[tail] = start.col;
  queueD[tail] = 0;
  tail++;

  while (head < tail) {
    const r = queueR[head];
    const c = queueC[head];
    const d = queueD[head];
    head++;

    for (const [dr, dc] of ORTHO_DIRS) {
      const nr = r + dr;
      const nc = c + dc;
      if (!inBoard(n, nr, nc)) continue;
      const idx = nr * n + nc;
      if (visited[idx]) continue;
      if (isBlockedByWall(n, hWalls, vWalls, r, c, nr, nc)) continue;
      if (isCorridorGoalCell(n, goalMode, side, { row: nr, col: nc })) return d + 1;
      visited[idx] = 1;
      queueR[tail] = nr;
      queueC[tail] = nc;
      queueD[tail] = d + 1;
      tail++;
    }
  }

  return null;
}

/**
 * 壁が幾何学的＆全プレイヤーBFS完全封鎖禁止ルールを満たすか判定
 */
export function canPlaceWall(
  n: number,
  hWalls: boolean[][],
  vWalls: boolean[][],
  players: Pick<CorridorPlayerState, 'pos' | 'side'>[],
  goalMode: CorridorGoalMode,
  orientation: 'h' | 'v',
  row: number,
  col: number
): boolean {
  const wallN = n - 1;
  if (row < 0 || row >= wallN || col < 0 || col >= wallN) return false;

  if (orientation === 'h') {
    if (hWalls[row][col] || vWalls[row][col]) return false;
    if (col > 0 && hWalls[row][col - 1]) return false;
    if (col < wallN - 1 && hWalls[row][col + 1]) return false;

    hWalls[row][col] = true;
    const ok = players.every(
      (p) => shortestPathToGoal(n, hWalls, vWalls, p.pos, goalMode, p.side) !== null
    );
    hWalls[row][col] = false;
    return ok;
  } else {
    if (vWalls[row][col] || hWalls[row][col]) return false;
    if (row > 0 && vWalls[row - 1][col]) return false;
    if (row < wallN - 1 && vWalls[row + 1][col]) return false;

    vWalls[row][col] = true;
    const ok = players.every(
      (p) => shortestPathToGoal(n, hWalls, vWalls, p.pos, goalMode, p.side) !== null
    );
    vWalls[row][col] = false;
    return ok;
  }
}

function cloneGrid(grid: boolean[][]): boolean[][] {
  return grid.map((row) => [...row]);
}

function startPosForSide(n: number, side: CorridorSide): CorridorCoord {
  const mid = Math.floor(n / 2);
  if (side === 0) return { row: n - 1, col: mid };
  if (side === 1) return { row: 0, col: mid };
  if (side === 2) return { row: mid, col: 0 };
  return { row: mid, col: n - 1 };
}

function resolveInitialWalls(wallsPerPlayer: 6 | 10, playerCount: number): number {
  if (playerCount <= 2) return wallsPerPlayer;
  if (playerCount === 3) return wallsPerPlayer === 6 ? 4 : 6;
  return wallsPerPlayer === 6 ? 3 : 5;
}

export function initCorridor(
  playersInfo: PlayerInfo[],
  rules: CorridorRules
): CorridorInternalState {
  const n: 7 | 9 = rules.boardSize === 7 ? 7 : 9;
  const wallsPerPlayer: 6 | 10 = rules.wallsPerPlayer === 6 ? 6 : 10;
  const requestedMode = rules.goalMode ?? 'auto';

  const activeInfos: PlayerInfo[] =
    playersInfo.length >= 2
      ? playersInfo.slice(0, 4)
      : [
          playersInfo[0] ?? {
            id: 'p0',
            name: 'プレイヤー1',
            isHost: true,
            isBot: false,
            connected: true,
          },
          {
            id: 'bot-1',
            name: 'CPU',
            isHost: false,
            isBot: true,
            connected: true,
          },
        ];

  const goalMode: CorridorGoalMode =
    requestedMode === 'crown'
      ? 'crown'
      : requestedMode === 'classic'
        ? 'classic'
        : activeInfos.length >= 3
          ? 'crown'
          : 'classic';

  const initialWalls = resolveInitialWalls(wallsPerPlayer, activeInfos.length);

  // 4人対戦時は時計回り（下→左→上→右）に配置すると自然な手番順になる
  const sideOrder: CorridorSide[] =
    activeInfos.length === 2
      ? [0, 1]
      : activeInfos.length === 3
        ? [0, 2, 1]
        : [0, 2, 1, 3];

  const players: CorridorPlayerState[] = activeInfos.map((info, idx) => {
    const side = sideOrder[idx] ?? (idx as CorridorSide);
    return {
      id: info.id,
      name: info.name,
      isBot: info.isBot,
      side,
      pos: startPosForSide(n, side),
      wallsLeft: initialWalls,
    };
  });

  const wallN = n - 1;
  const hWalls = Array.from({ length: wallN }, () => Array<boolean>(wallN).fill(false));
  const vWalls = Array.from({ length: wallN }, () => Array<boolean>(wallN).fill(false));

  const goalText =
    goalMode === 'crown' ? '中央の王冠マスを目指せ！' : '反対側のゴール辺を目指せ！';

  return {
    rules: { boardSize: n, wallsPerPlayer, goalMode: requestedMode },
    boardSize: n,
    goalMode,
    players,
    hWalls,
    vWalls,
    turnIndex: 0,
    moveCount: 0,
    lastAction: null,
    winnerId: null,
    phase: 'playing',
    lastLog: `${players[0].name} の先手でレース開始！（${goalText}）`,
  };
}

export function applyCorridorAction(
  state: CorridorInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: CorridorInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: '対局はすでに終了しています' };
  }

  const current = state.players[state.turnIndex];
  if (!current || current.id !== playerId) {
    return { state, error: 'あなたの手番ではありません' };
  }

  const n = state.boardSize;
  const nextTurnIndex = (state.turnIndex + 1) % state.players.length;

  if (action.type === 'move') {
    const payload = action.payload as { row?: unknown; col?: unknown } | undefined;
    if (!payload || !isValidInt(payload.row, 0, n) || !isValidInt(payload.col, 0, n)) {
      return { state, error: '移動座標が不正です' };
    }
    const { row, col } = payload;
    const otherPositions = state.players
      .filter((_, idx) => idx !== state.turnIndex)
      .map((p) => p.pos);
    const legal = getValidPawnMoves(n, state.hWalls, state.vWalls, current.pos, otherPositions);
    if (!legal.some((m) => m.row === row && m.col === col)) {
      return { state, error: 'そこへは移動できません' };
    }

    const from = { ...current.pos };
    const nextPlayers = state.players.map((p, idx) =>
      idx === state.turnIndex ? { ...p, pos: { row, col } } : { ...p, pos: { ...p.pos } }
    );

    const reachedGoal = isCorridorGoalCell(n, state.goalMode, current.side, { row, col });
    if (reachedGoal) {
      return {
        state: {
          ...state,
          players: nextPlayers,
          moveCount: state.moveCount + 1,
          lastAction: { kind: 'move', side: current.side, from, to: { row, col } },
          winnerId: current.id,
          phase: 'finished',
          lastLog:
            state.goalMode === 'crown'
              ? `${current.name} が中央の王冠に到達し勝利！`
              : `${current.name} がゴール辺に到達し勝利！`,
        },
      };
    }

    return {
      state: {
        ...state,
        players: nextPlayers,
        turnIndex: nextTurnIndex,
        moveCount: state.moveCount + 1,
        lastAction: { kind: 'move', side: current.side, from, to: { row, col } },
        lastLog: `${current.name} が駒を進めました`,
      },
    };
  }

  if (action.type === 'placeWall') {
    const payload = action.payload as
      | { orientation?: unknown; row?: unknown; col?: unknown }
      | undefined;
    const wallN = n - 1;
    if (
      !payload ||
      (payload.orientation !== 'h' && payload.orientation !== 'v') ||
      !isValidInt(payload.row, 0, wallN) ||
      !isValidInt(payload.col, 0, wallN)
    ) {
      return { state, error: '壁の配置パラメータが不正です' };
    }
    if (current.wallsLeft <= 0) {
      return { state, error: '残りの壁がありません' };
    }

    const { orientation, row, col } = payload;
    const nextH = cloneGrid(state.hWalls);
    const nextV = cloneGrid(state.vWalls);

    if (
      !canPlaceWall(n, nextH, nextV, state.players, state.goalMode, orientation, row, col)
    ) {
      return { state, error: '重なり・交差または完全封鎖となるため壁を置けません' };
    }

    if (orientation === 'h') nextH[row][col] = true;
    else nextV[row][col] = true;

    const nextPlayers = state.players.map((p, idx) =>
      idx === state.turnIndex
        ? { ...p, pos: { ...p.pos }, wallsLeft: p.wallsLeft - 1 }
        : { ...p, pos: { ...p.pos } }
    );

    return {
      state: {
        ...state,
        players: nextPlayers,
        hWalls: nextH,
        vWalls: nextV,
        turnIndex: nextTurnIndex,
        moveCount: state.moveCount + 1,
        lastAction: { kind: 'wall', side: current.side, orientation, row, col },
        lastLog: `${current.name} が${orientation === 'h' ? '横壁' : '縦壁'}を置きました（残${nextPlayers[state.turnIndex].wallsLeft}）`,
      },
    };
  }

  return { state, error: '未対応のアクションです' };
}

export function sanitizeCorridorState(
  state: CorridorInternalState,
  playerId: string
): CorridorClientState {
  const n = state.boardSize;
  const current = state.players[state.turnIndex];
  const isTurnPlayer = state.phase === 'playing' && current?.id === playerId;

  const otherPositions = state.players
    .filter((_, idx) => idx !== state.turnIndex)
    .map((p) => p.pos);

  const validMoves = isTurnPlayer
    ? getValidPawnMoves(n, state.hWalls, state.vWalls, current.pos, otherPositions)
    : [];

  const validHWalls: CorridorCoord[] = [];
  const validVWalls: CorridorCoord[] = [];

  if (isTurnPlayer && current.wallsLeft > 0) {
    const hCopy = cloneGrid(state.hWalls);
    const vCopy = cloneGrid(state.vWalls);
    const wallN = n - 1;
    for (let r = 0; r < wallN; r++) {
      for (let c = 0; c < wallN; c++) {
        if (canPlaceWall(n, hCopy, vCopy, state.players, state.goalMode, 'h', r, c)) {
          validHWalls.push({ row: r, col: c });
        }
        if (canPlaceWall(n, hCopy, vCopy, state.players, state.goalMode, 'v', r, c)) {
          validVWalls.push({ row: r, col: c });
        }
      }
    }
  }

  return {
    ...state,
    myId: playerId,
    validMoves,
    validHWalls,
    validVWalls,
  };
}

export function computeCorridorBotAction(
  state: CorridorInternalState
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;
  const bot = state.players[state.turnIndex];
  if (!bot?.isBot) return null;

  const n = state.boardSize;
  const mid = Math.floor(n / 2);
  const others = state.players.filter((_, idx) => idx !== state.turnIndex);
  const legalMoves = getValidPawnMoves(
    n,
    state.hWalls,
    state.vWalls,
    bot.pos,
    others.map((o) => o.pos)
  );
  if (legalMoves.length === 0) return null;

  // 1. 即ゴールできるなら迷わず移動
  const winMove = legalMoves.find((m) => isCorridorGoalCell(n, state.goalMode, bot.side, m));
  if (winMove) {
    return { type: 'move', payload: { row: winMove.row, col: winMove.col } };
  }

  const curMyDist =
    shortestPathToGoal(n, state.hWalls, state.vWalls, bot.pos, state.goalMode, bot.side) ?? 99;

  // 最もゴールに近いライバルを特定
  let leadOpp = others[0];
  let curLeadOppDist = 99;
  for (const o of others) {
    const d = shortestPathToGoal(n, state.hWalls, state.vWalls, o.pos, state.goalMode, o.side) ?? 99;
    if (d < curLeadOppDist) {
      curLeadOppDist = d;
      leadOpp = o;
    }
  }
  const curDiff = curLeadOppDist - curMyDist;

  // 最短経路へ進む最良の駒移動候補を算出
  let bestMove = legalMoves[0];
  let bestMoveScore = Infinity;
  for (const m of legalMoves) {
    const d = shortestPathToGoal(n, state.hWalls, state.vWalls, m, state.goalMode, bot.side) ?? 99;
    const centerBias = (Math.abs(m.col - mid) + Math.abs(m.row - mid)) * 0.03;
    const score = d + centerBias + Math.random() * 0.02;
    if (score < bestMoveScore) {
      bestMoveScore = score;
      bestMove = m;
    }
  }

  // 2. 壁が残っていてトップ走者が有利またはゴール目前のとき、最も遠回りさせる壁を検討
  if (bot.wallsLeft > 0 && leadOpp && (curLeadOppDist <= curMyDist || curLeadOppDist <= 3)) {
    const hCopy = cloneGrid(state.hWalls);
    const vCopy = cloneGrid(state.vWalls);
    const wallN = n - 1;

    let bestWall: { orientation: 'h' | 'v'; row: number; col: number } | null = null;
    let bestWallGain = 0;

    for (const orientation of ['h', 'v'] as const) {
      for (let r = 0; r < wallN; r++) {
        for (let c = 0; c < wallN; c++) {
          if (hCopy[r][c] || vCopy[r][c]) continue;
          if (orientation === 'h') {
            if ((c > 0 && hCopy[r][c - 1]) || (c < wallN - 1 && hCopy[r][c + 1])) continue;
            hCopy[r][c] = true;
          } else {
            if ((r > 0 && vCopy[r - 1][c]) || (r < wallN - 1 && vCopy[r + 1][c])) continue;
            vCopy[r][c] = true;
          }

          let allReachable = true;
          let newMyDist = 99;
          let newMinOppDist = 99;
          for (const p of state.players) {
            const d = shortestPathToGoal(n, hCopy, vCopy, p.pos, state.goalMode, p.side);
            if (d === null) {
              allReachable = false;
              break;
            }
            if (p.id === bot.id) newMyDist = d;
            else if (d < newMinOppDist) newMinOppDist = d;
          }

          if (orientation === 'h') hCopy[r][c] = false;
          else vCopy[r][c] = false;

          if (!allReachable) continue;

          const newDiff = newMinOppDist - newMyDist;
          const gain = newDiff - curDiff;

          if (newMinOppDist > curLeadOppDist && gain > bestWallGain) {
            const prox =
              Math.abs(r - leadOpp.pos.row) + Math.abs(c - leadOpp.pos.col) <= 2 ? 0.15 : 0;
            const adjustedGain = gain + prox + Math.random() * 0.05;
            if (adjustedGain > bestWallGain) {
              bestWallGain = adjustedGain;
              bestWall = { orientation, row: r, col: c };
            }
          }
        }
      }
    }

    const threshold = curLeadOppDist <= 2 ? 1 : 2;
    if (bestWall && bestWallGain >= threshold) {
      return {
        type: 'placeWall',
        payload: bestWall,
      };
    }
  }

  return { type: 'move', payload: { row: bestMove.row, col: bestMove.col } };
}
