import type { BarricadeRules, PlayerInfo } from '../types/game';

export interface BarricadeNode {
  id: number;
  row: number; // 0 (頂点ゴール) .. 13 (最下段スタート通路)
  col: number; // 0 .. 16
  neighbors: number[];
  isGoal: boolean;
  isBottomRow: boolean; // 最下段（バリケード配置禁止）
  startSlot?: number; // 0..3 のスタート入口
}

export interface BarricadePiece {
  id: string;
  ownerIndex: number; // 0..players.length-1
  slotIndex: number; // 0..piecesPerPlayer-1
  nodeId: number | null; // null = スタート待機エリア
}

export interface BarricadeValidMove {
  pieceId: string;
  fromNodeId: number | null;
  toNodeId: number;
  hitsOpponent: boolean;
  capturesBarricade: boolean;
  isGoal: boolean;
}

export interface BarricadePlayer {
  id: string;
  name: string;
  isBot: boolean;
  colorIndex: number; // 0:赤, 1:青, 2:黄, 3:緑
  startSlot: number; // 0..3
  startNodeId: number;
}

export interface BarricadeInternalState {
  gameId: 'barricade';
  phase: 'playing' | 'finished';
  subPhase: 'roll' | 'move' | 'placeBarricade';
  rules: BarricadeRules;
  players: BarricadePlayer[];
  turnIndex: number;
  dice: number | null;
  rollSeq: number;
  pieces: BarricadePiece[];
  barricades: number[]; // バリケードが置かれているノードIDの配列
  validMoves: BarricadeValidMove[];
  lastMove: {
    playerId: string;
    fromNodeId: number | null;
    toNodeId: number;
    capturedBarricade?: boolean;
    kickedPlayerName?: string;
    placedBarricadeAt?: number;
  } | null;
  winnerId: string | null;
  lastActionText: string;
}

export interface BarricadeClientState extends BarricadeInternalState {
  myId: string;
  myIndex: number;
}

export type BarricadeAction =
  | { type: 'roll' }
  | { type: 'move'; payload: { pieceId: string; toNodeId: number } }
  | { type: 'placeBarricade'; payload: { nodeId: number } };

// ── 公式準拠 17列×14段 対称迷路グラフを構築 ──
interface BoardSpec {
  nodes: BarricadeNode[];
  goalNodeId: number;
  startNodeIds: [number, number, number, number];
  initialBarricades: number[];
  distToGoal: number[];
}

function buildBarricadeBoard(): BoardSpec {
  const rowCols: number[][] = [
    [8], // Row 0: 頂点ゴール
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], // Row 1
    [0, 16], // Row 2
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], // Row 3
    [8], // Row 4
    [6, 7, 8, 9, 10], // Row 5
    [6, 10], // Row 6
    [4, 5, 6, 7, 8, 9, 10, 11, 12], // Row 7
    [4, 12], // Row 8
    [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14], // Row 9
    [2, 6, 10, 14], // Row 10
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], // Row 11
    [0, 4, 8, 12, 16], // Row 12
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], // Row 13 (スタート最下段)
  ];

  const coordToId = new Map<string, number>();
  const nodes: BarricadeNode[] = [];
  const key = (r: number, c: number) => `${r},${c}`;

  for (let r = 0; r < rowCols.length; r++) {
    for (const c of rowCols[r]) {
      const id = nodes.length;
      coordToId.set(key(r, c), id);
      nodes.push({
        id,
        row: r,
        col: c,
        neighbors: [],
        isGoal: r === 0 && c === 8,
        isBottomRow: r === 13,
      });
    }
  }

  const addEdge = (r1: number, c1: number, r2: number, c2: number) => {
    const a = coordToId.get(key(r1, c1));
    const b = coordToId.get(key(r2, c2));
    if (a === undefined || b === undefined) return;
    if (!nodes[a].neighbors.includes(b)) nodes[a].neighbors.push(b);
    if (!nodes[b].neighbors.includes(a)) nodes[b].neighbors.push(a);
  };

  // 横方向の隣接エッジ（同じ行で col 差 1 のマス同士）
  for (let r = 0; r < rowCols.length; r++) {
    const cols = rowCols[r];
    for (let i = 0; i < cols.length - 1; i++) {
      if (cols[i + 1] === cols[i] + 1) {
        addEdge(r, cols[i], r, cols[i + 1]);
      }
    }
  }

  // 縦方向の接続エッジ（公式 Malefiz 対称ピラミッド構造）
  const verticalEdges: [number, number, number, number][] = [
    // Row 0 - Row 1
    [0, 8, 1, 8],
    // Row 1 - Row 2 - Row 3
    [1, 0, 2, 0],
    [1, 16, 2, 16],
    [2, 0, 3, 0],
    [2, 16, 3, 16],
    // Row 3 - Row 4 - Row 5
    [3, 8, 4, 8],
    [4, 8, 5, 8],
    // Row 5 - Row 6 - Row 7
    [5, 6, 6, 6],
    [5, 10, 6, 10],
    [6, 6, 7, 6],
    [6, 10, 7, 10],
    // Row 7 - Row 8 - Row 9
    [7, 4, 8, 4],
    [7, 12, 8, 12],
    [8, 4, 9, 4],
    [8, 12, 9, 12],
    // Row 9 - Row 10 - Row 11
    [9, 2, 10, 2],
    [9, 6, 10, 6],
    [9, 10, 10, 10],
    [9, 14, 10, 14],
    [10, 2, 11, 2],
    [10, 6, 11, 6],
    [10, 10, 11, 10],
    [10, 14, 11, 14],
    // Row 11 - Row 12 - Row 13
    [11, 0, 12, 0],
    [11, 4, 12, 4],
    [11, 8, 12, 8],
    [11, 12, 12, 12],
    [11, 16, 12, 16],
    [12, 0, 13, 0],
    [12, 4, 13, 4],
    [12, 8, 13, 8],
    [12, 12, 13, 12],
    [12, 16, 13, 16],
  ];

  for (const [r1, c1, r2, c2] of verticalEdges) {
    addEdge(r1, c1, r2, c2);
  }

  const goalNodeId = coordToId.get(key(0, 8))!;
  const startCols: [number, number, number, number] = [2, 6, 10, 14];
  const startNodeIds = startCols.map((c, idx) => {
    const id = coordToId.get(key(13, c))!;
    nodes[id].startSlot = idx;
    return id;
  }) as [number, number, number, number];

  // 初期バリケード 11個（公式対称配置）
  const initialBarricadeCoords: [number, number][] = [
    [1, 8],
    [3, 8],
    [5, 8],
    [7, 6],
    [7, 10],
    [9, 4],
    [9, 12],
    [11, 2],
    [11, 6],
    [11, 10],
    [11, 14],
  ];
  const initialBarricades = initialBarricadeCoords.map(([r, c]) => coordToId.get(key(r, c))!);

  // ゴールからのBFS最短距離を事前計算（AI評価用）
  const distToGoal = new Array<number>(nodes.length).fill(999);
  distToGoal[goalNodeId] = 0;
  const queue: number[] = [goalNodeId];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const nb of nodes[cur].neighbors) {
      if (distToGoal[nb] > distToGoal[cur] + 1) {
        distToGoal[nb] = distToGoal[cur] + 1;
        queue.push(nb);
      }
    }
  }

  return {
    nodes,
    goalNodeId,
    startNodeIds,
    initialBarricades,
    distToGoal,
  };
}

export const BARRICADE_BOARD = buildBarricadeBoard();

// 人数に応じたスタートスロット割り当て（2人対戦時は左右対称の 0 と 3）
function assignStartSlots(playerCount: number): number[] {
  if (playerCount <= 2) return [0, 3];
  if (playerCount === 3) return [0, 1, 3];
  return [0, 1, 2, 3];
}

// ── 合法移動先の厳密計算（DFS：1手内再訪禁止・バリケード通過不可・自駒着地不可） ──
export function computeBarricadeValidMoves(
  state: Pick<BarricadeInternalState, 'players' | 'pieces' | 'barricades' | 'turnIndex'>,
  dice: number
): BarricadeValidMove[] {
  if (!Number.isInteger(dice) || dice < 1 || dice > 6) return [];
  const playerIdx = state.turnIndex;
  const player = state.players[playerIdx];
  if (!player) return [];

  const barricadeSet = new Set<number>(state.barricades);
  const pieceAtNode = new Map<number, BarricadePiece>();
  for (const p of state.pieces) {
    if (p.nodeId !== null) {
      pieceAtNode.set(p.nodeId, p);
    }
  }

  const moves: BarricadeValidMove[] = [];
  const myPieces = state.pieces.filter((p) => p.ownerIndex === playerIdx);
  let handledHomePiece = false;

  const findTargetsFrom = (startNode: number, remainingSteps: number, visited: Set<number>): Set<number> => {
    const targets = new Set<number>();
    const dfs = (cur: number, stepsLeft: number) => {
      if (stepsLeft === 0) {
        const occ = pieceAtNode.get(cur);
        // 自駒の上には止まれない
        if (occ && occ.ownerIndex === playerIdx) return;
        targets.add(cur);
        return;
      }
      // 途中マスにバリケードがあれば通過不可
      if (barricadeSet.has(cur)) return;

      for (const nb of BARRICADE_BOARD.nodes[cur].neighbors) {
        if (visited.has(nb)) continue;
        visited.add(nb);
        dfs(nb, stepsLeft - 1);
        visited.delete(nb);
      }
    };
    dfs(startNode, remainingSteps);
    return targets;
  };

  for (const piece of myPieces) {
    if (piece.nodeId === null) {
      // 待機エリアの駒はどれも同条件なので代表1つだけ展開（UIで待機エリアタップ時にこのpieceIdを使用）
      if (handledHomePiece) continue;
      handledHomePiece = true;
      const entryNode = player.startNodeId;
      const visited = new Set<number>([entryNode]);
      // 入口マスを1歩目として残り dice - 1 歩探索
      const targets = findTargetsFrom(entryNode, dice - 1, visited);
      for (const toNodeId of targets) {
        const occ = pieceAtNode.get(toNodeId);
        moves.push({
          pieceId: piece.id,
          fromNodeId: null,
          toNodeId,
          hitsOpponent: Boolean(occ && occ.ownerIndex !== playerIdx),
          capturesBarricade: barricadeSet.has(toNodeId),
          isGoal: toNodeId === BARRICADE_BOARD.goalNodeId,
        });
      }
    } else {
      const visited = new Set<number>([piece.nodeId]);
      // 盤上の駒は現在位置から隣接へ1歩ずつ dice 歩探索（現在位置のバリケードはない前提だが念のため隣接から開始）
      const targets = new Set<number>();
      for (const nb of BARRICADE_BOARD.nodes[piece.nodeId].neighbors) {
        visited.add(nb);
        const sub = findTargetsFrom(nb, dice - 1, visited);
        for (const t of sub) targets.add(t);
        visited.delete(nb);
      }
      for (const toNodeId of targets) {
        const occ = pieceAtNode.get(toNodeId);
        moves.push({
          pieceId: piece.id,
          fromNodeId: piece.nodeId,
          toNodeId,
          hitsOpponent: Boolean(occ && occ.ownerIndex !== playerIdx),
          capturesBarricade: barricadeSet.has(toNodeId),
          isGoal: toNodeId === BARRICADE_BOARD.goalNodeId,
        });
      }
    }
  }

  return moves;
}

// バリケードを配置可能なノードID一覧
export function getValidBarricadePlacementNodes(
  state: Pick<BarricadeInternalState, 'pieces' | 'barricades'>
): number[] {
  const occupied = new Set<number>(state.barricades);
  for (const p of state.pieces) {
    if (p.nodeId !== null) occupied.add(p.nodeId);
  }
  const result: number[] = [];
  for (const node of BARRICADE_BOARD.nodes) {
    if (node.isGoal || node.isBottomRow) continue;
    if (occupied.has(node.id)) continue;
    result.push(node.id);
  }
  return result;
}

export function initBarricade(
  playersInfo: PlayerInfo[],
  rules: BarricadeRules
): BarricadeInternalState {
  const safeRules: BarricadeRules = {
    piecesPerPlayer: rules?.piecesPerPlayer === 3 ? 3 : 5,
  };
  const activeInfos = playersInfo.slice(0, 4);
  const slots = assignStartSlots(activeInfos.length);

  const players: BarricadePlayer[] = activeInfos.map((p, idx) => {
    const startSlot = slots[idx] ?? idx;
    return {
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      colorIndex: startSlot,
      startSlot,
      startNodeId: BARRICADE_BOARD.startNodeIds[startSlot],
    };
  });

  const pieces: BarricadePiece[] = [];
  for (let pIdx = 0; pIdx < players.length; pIdx++) {
    for (let s = 0; s < safeRules.piecesPerPlayer; s++) {
      pieces.push({
        id: `p${pIdx}-${s}`,
        ownerIndex: pIdx,
        slotIndex: s,
        nodeId: null,
      });
    }
  }

  return {
    gameId: 'barricade',
    phase: 'playing',
    subPhase: 'roll',
    rules: safeRules,
    players,
    turnIndex: 0,
    dice: null,
    rollSeq: 0,
    pieces,
    barricades: [...BARRICADE_BOARD.initialBarricades],
    validMoves: [],
    lastMove: null,
    winnerId: null,
    lastActionText: `${players[0]?.name ?? 'プレイヤー1'}の番です。サイコロを振ってください。`,
  };
}

export function applyBarricadeAction(
  state: BarricadeInternalState,
  actorId: string,
  action: { type: string; payload?: unknown }
): { state: BarricadeInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }
  const current = state.players[state.turnIndex];
  if (!current || current.id !== actorId) {
    return { state, error: 'あなたの番ではありません' };
  }

  if (action.type === 'roll') {
    if (state.subPhase !== 'roll') {
      return { state, error: '今はサイコロを振るフェーズではありません' };
    }
    const rolled = Math.floor(Math.random() * 6) + 1;
    const validMoves = computeBarricadeValidMoves(state, rolled);
    const nextRollSeq = state.rollSeq + 1;

    if (validMoves.length === 0) {
      const nextTurn = (state.turnIndex + 1) % state.players.length;
      const nextPlayer = state.players[nextTurn];
      return {
        state: {
          ...state,
          dice: rolled,
          rollSeq: nextRollSeq,
          turnIndex: nextTurn,
          subPhase: 'roll',
          validMoves: [],
          lastActionText: `${current.name}は ${rolled} を出しましたが動かせる駒がなくパス。${nextPlayer.name}の番です。`,
        },
      };
    }

    return {
      state: {
        ...state,
        dice: rolled,
        rollSeq: nextRollSeq,
        subPhase: 'move',
        validMoves,
        lastActionText: `${current.name}は ${rolled} を出しました。動かす駒を選んでください。`,
      },
    };
  }

  if (action.type === 'move') {
    if (state.subPhase !== 'move') {
      return { state, error: '今は駒を動かすフェーズではありません' };
    }
    const payload = action.payload as { pieceId?: unknown; toNodeId?: unknown } | undefined;
    if (typeof payload?.pieceId !== 'string' || typeof payload?.toNodeId !== 'number' || !Number.isInteger(payload.toNodeId)) {
      return { state, error: '移動先の指定が不正です' };
    }
    const move = state.validMoves.find(
      (m) => m.pieceId === payload.pieceId && m.toNodeId === payload.toNodeId
    );
    if (!move) {
      return { state, error: 'その移動はできません' };
    }

    let kickedPlayerName: string | undefined;
    const nextPieces = state.pieces.map((p) => {
      if (p.id === move.pieceId) {
        return { ...p, nodeId: move.toNodeId };
      }
      if (p.nodeId === move.toNodeId && p.ownerIndex !== state.turnIndex) {
        kickedPlayerName = state.players[p.ownerIndex]?.name;
        return { ...p, nodeId: null };
      }
      return p;
    });

    // ゴール到達で即勝利
    if (move.isGoal) {
      return {
        state: {
          ...state,
          phase: 'finished',
          pieces: nextPieces,
          validMoves: [],
          winnerId: current.id,
          lastMove: {
            playerId: current.id,
            fromNodeId: move.fromNodeId,
            toNodeId: move.toNodeId,
          },
          lastActionText: `${current.name}が頂上ゴールに到達し勝利しました！`,
        },
      };
    }

    // バリケード奪取 → 配置フェーズへ
    if (move.capturesBarricade) {
      const nextBarricades = state.barricades.filter((id) => id !== move.toNodeId);
      return {
        state: {
          ...state,
          subPhase: 'placeBarricade',
          pieces: nextPieces,
          barricades: nextBarricades,
          validMoves: [],
          lastMove: {
            playerId: current.id,
            fromNodeId: move.fromNodeId,
            toNodeId: move.toNodeId,
            capturedBarricade: true,
          },
          lastActionText: `${current.name}がバリケードを獲得！配置する空きマスを選んでください。`,
        },
      };
    }

    // 通常移動（相手駒追い返し含む）→ 次プレイヤーへ
    const nextTurn = (state.turnIndex + 1) % state.players.length;
    const nextPlayer = state.players[nextTurn];
    const kickMsg = kickedPlayerName ? `${kickedPlayerName}の駒をスタートへ追い返しました！` : '';

    return {
      state: {
        ...state,
        subPhase: 'roll',
        turnIndex: nextTurn,
        pieces: nextPieces,
        validMoves: [],
        lastMove: {
          playerId: current.id,
          fromNodeId: move.fromNodeId,
          toNodeId: move.toNodeId,
          kickedPlayerName,
        },
        lastActionText: kickMsg
          ? `${current.name}が${kickMsg} ${nextPlayer.name}の番です。`
          : `${current.name}が駒を進めました。${nextPlayer.name}の番です。`,
      },
    };
  }

  if (action.type === 'placeBarricade') {
    if (state.subPhase !== 'placeBarricade') {
      return { state, error: '今はバリケードを配置するフェーズではありません' };
    }
    const payload = action.payload as { nodeId?: unknown } | undefined;
    if (typeof payload?.nodeId !== 'number' || !Number.isInteger(payload.nodeId)) {
      return { state, error: '配置マスの指定が不正です' };
    }
    const node = BARRICADE_BOARD.nodes[payload.nodeId];
    if (!node || node.isGoal || node.isBottomRow) {
      return { state, error: 'そのマスにはバリケードを置けません' };
    }
    const occupied =
      state.barricades.includes(payload.nodeId) ||
      state.pieces.some((p) => p.nodeId === payload.nodeId);
    if (occupied) {
      return { state, error: '既に駒やバリケードがあるマスには置けません' };
    }

    const nextBarricades = [...state.barricades, payload.nodeId];
    const nextTurn = (state.turnIndex + 1) % state.players.length;
    const nextPlayer = state.players[nextTurn];

    return {
      state: {
        ...state,
        subPhase: 'roll',
        turnIndex: nextTurn,
        barricades: nextBarricades,
        lastMove: state.lastMove
          ? { ...state.lastMove, placedBarricadeAt: payload.nodeId }
          : null,
        lastActionText: `${current.name}がバリケードを再配置しました。${nextPlayer.name}の番です。`,
      },
    };
  }

  return { state, error: '不明なアクションです' };
}

export function sanitizeBarricadeState(
  state: BarricadeInternalState,
  viewerId: string
): BarricadeClientState {
  const myIndex = state.players.findIndex((p) => p.id === viewerId);
  return {
    ...state,
    myId: viewerId,
    myIndex,
  };
}

// ── AI Bot 思考ロジック ──
export function computeBarricadeBotAction(
  state: BarricadeInternalState
): BarricadeAction | null {
  if (state.phase !== 'playing') return null;
  const current = state.players[state.turnIndex];
  if (!current || !current.isBot) return null;

  if (state.subPhase === 'roll') {
    return { type: 'roll' };
  }

  if (state.subPhase === 'move') {
    if (state.validMoves.length === 0) return null;

    let bestMove = state.validMoves[0];
    let bestScore = -Infinity;

    for (const m of state.validMoves) {
      let score = 0;
      if (m.isGoal) {
        score += 10000;
      }
      const fromDist =
        m.fromNodeId === null
          ? BARRICADE_BOARD.distToGoal[current.startNodeId] + 1
          : BARRICADE_BOARD.distToGoal[m.fromNodeId];
      const toDist = BARRICADE_BOARD.distToGoal[m.toNodeId];
      const progress = fromDist - toDist;

      // ゴールへの接近を重視
      score += progress * 14;
      // 前方にいる駒をさらに進めるボーナス
      score += (35 - toDist) * 2.2;
      // 待機エリアから盤面へ出すボーナス（展開力確保）
      if (m.fromNodeId === null) {
        const myBoardCount = state.pieces.filter(
          (p) => p.ownerIndex === state.turnIndex && p.nodeId !== null
        ).length;
        score += myBoardCount < 2 ? 22 : 8;
      }
      // バリケード奪取は妨害＆進路開拓として高評価
      if (m.capturesBarricade) {
        score += 28;
      }
      // 相手駒を追い返す（特にゴールに近い相手駒ほど高評価）
      if (m.hitsOpponent) {
        score += 24 + Math.max(0, 30 - toDist) * 1.8;
      }
      // わずかなランダム性で同点時の単調さを防ぐ
      score += Math.random() * 2;

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
    }

    return {
      type: 'move',
      payload: { pieceId: bestMove.pieceId, toNodeId: bestMove.toNodeId },
    };
  }

  if (state.subPhase === 'placeBarricade') {
    const candidates = getValidBarricadePlacementNodes(state);
    if (candidates.length === 0) return null;

    // ゴールに最も近い相手駒を探し、その前方（ゴール寄り）のチョークポイントに置く
    const oppPieces = state.pieces.filter(
      (p) => p.ownerIndex !== state.turnIndex && p.nodeId !== null
    );
    const myPieces = state.pieces.filter(
      (p) => p.ownerIndex === state.turnIndex && p.nodeId !== null
    );

    let leadOppNode: number | null = null;
    let leadOppDist = Infinity;
    for (const op of oppPieces) {
      const d = BARRICADE_BOARD.distToGoal[op.nodeId!];
      if (d < leadOppDist) {
        leadOppDist = d;
        leadOppNode = op.nodeId!;
      }
    }

    let leadMyDist = Infinity;
    for (const mp of myPieces) {
      const d = BARRICADE_BOARD.distToGoal[mp.nodeId!];
      if (d < leadMyDist) leadMyDist = d;
    }

    let bestNode = candidates[0];
    let bestScore = -Infinity;

    for (const nodeId of candidates) {
      const node = BARRICADE_BOARD.nodes[nodeId];
      const dGoal = BARRICADE_BOARD.distToGoal[nodeId];
      let score = 0;

      // 細い通路（次数2）や関門（上層）は妨害効果が高い
      if (node.neighbors.length <= 2) score += 12;
      if (node.row <= 4) score += 10;

      // 相手トップ走者のすぐ前（ゴール寄り1〜4歩圏内）なら大ボーナス
      if (leadOppNode !== null) {
        const oppNode = BARRICADE_BOARD.nodes[leadOppNode];
        const manhattan = Math.abs(node.row - oppNode.row) + Math.abs(node.col - oppNode.col);
        if (dGoal < leadOppDist && dGoal >= leadOppDist - 5) {
          score += 36 - manhattan * 3;
        }
        // 相手の直近隣接マス（ゴール寄り）
        if (oppNode.neighbors.includes(nodeId) && dGoal < leadOppDist) {
          score += 24;
        }
      }

      // 自分のトップ走者の直前を塞がないようにペナルティ
      if (dGoal < leadMyDist && dGoal >= leadMyDist - 3) {
        score -= 22;
      }

      score += Math.random() * 2;
      if (score > bestScore) {
        bestScore = score;
        bestNode = nodeId;
      }
    }

    return { type: 'placeBarricade', payload: { nodeId: bestNode } };
  }

  return null;
}
