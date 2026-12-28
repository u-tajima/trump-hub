import React, { useEffect, useMemo, useState } from 'react';
import { Dices, Shield, Trophy } from 'lucide-react';
import {
  BARRICADE_BOARD,
  getValidBarricadePlacementNodes,
  type BarricadeClientState,
  type BarricadeValidMove,
} from '../../games/barricade';
import { GameDice3DTray } from '../GameDice3DTray';

interface BarricadeBoardProps {
  state: BarricadeClientState;
  onAction: (action: { type: string; payload?: unknown }) => void;
  isLocalPassAndPlay?: boolean;
}

const PLAYER_COLORS = [
  { fill: '#ef4444', stroke: '#991b1b', glow: 'rgba(239,68,68,0.55)', label: '赤' },
  { fill: '#3b82f6', stroke: '#1e3a8a', glow: 'rgba(59,130,246,0.55)', label: '青' },
  { fill: '#eab308', stroke: '#854d0e', glow: 'rgba(234,179,8,0.55)', label: '黄' },
  { fill: '#22c55e', stroke: '#14532d', glow: 'rgba(34,197,94,0.55)', label: '緑' },
];

const VIEW_W = 380;
const VIEW_H = 358;
const COL_SPACING = 21.25;
const ROW_SPACING = 21.5;
const ORIGIN_X = 20;
const ORIGIN_Y = 24;

function nodePos(row: number, col: number): { x: number; y: number } {
  return {
    x: ORIGIN_X + col * COL_SPACING,
    y: ORIGIN_Y + row * ROW_SPACING,
  };
}

// 静的エッジ一覧（重複なし）
const BOARD_EDGES: { a: number; b: number; x1: number; y1: number; x2: number; y2: number }[] = (() => {
  const list: { a: number; b: number; x1: number; y1: number; x2: number; y2: number }[] = [];
  for (const node of BARRICADE_BOARD.nodes) {
    const p1 = nodePos(node.row, node.col);
    for (const nb of node.neighbors) {
      if (nb > node.id) {
        const other = BARRICADE_BOARD.nodes[nb];
        const p2 = nodePos(other.row, other.col);
        list.push({ a: node.id, b: nb, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
      }
    }
  }
  return list;
})();

export const BarricadeBoard: React.FC<BarricadeBoardProps> = ({
  state,
  onAction,
  isLocalPassAndPlay = false,
}) => {
  const [selectedPieceId, setSelectedPieceId] = useState<string | null>(null);

  const current = state.players[state.turnIndex];
  const isMyTurn = state.phase === 'playing' && current?.id === state.myId;
  const winner = state.players.find((p) => p.id === state.winnerId);

  // 動かせる駒ID一覧
  const movablePieceIds = useMemo(() => {
    const set = new Set<string>();
    if (!isMyTurn || state.subPhase !== 'move') return set;
    for (const m of state.validMoves) set.add(m.pieceId);
    return set;
  }, [isMyTurn, state.subPhase, state.validMoves]);

  // 動かせる駒が1つだけのときは自動選択して1タップ減らす
  useEffect(() => {
    if (!isMyTurn || state.subPhase !== 'move') {
      setSelectedPieceId(null);
      return;
    }
    const ids = Array.from(movablePieceIds);
    if (ids.length === 1) {
      setSelectedPieceId(ids[0]);
    } else if (selectedPieceId && !movablePieceIds.has(selectedPieceId)) {
      setSelectedPieceId(null);
    }
  }, [isMyTurn, state.subPhase, movablePieceIds, selectedPieceId]);

  // 選択中の駒の移動先マップ
  const targetMoveMap = useMemo(() => {
    const map = new Map<number, BarricadeValidMove>();
    if (!selectedPieceId || !isMyTurn || state.subPhase !== 'move') return map;
    for (const m of state.validMoves) {
      if (m.pieceId === selectedPieceId) {
        map.set(m.toNodeId, m);
      }
    }
    return map;
  }, [selectedPieceId, isMyTurn, state.subPhase, state.validMoves]);

  // バリケード配置可能マスセット
  const placeableBarricadeSet = useMemo(() => {
    if (!isMyTurn || state.subPhase !== 'placeBarricade') return new Set<number>();
    return new Set<number>(getValidBarricadePlacementNodes(state));
  }, [isMyTurn, state.subPhase, state.pieces, state.barricades]);

  // ノードID → 盤上の駒マップ
  const pieceAtNode = useMemo(() => {
    const map = new Map<number, (typeof state.pieces)[number]>();
    for (const p of state.pieces) {
      if (p.nodeId !== null) map.set(p.nodeId, p);
    }
    return map;
  }, [state.pieces]);

  const barricadeSet = useMemo(() => new Set<number>(state.barricades), [state.barricades]);

  // 待機エリアの代表駒ID（各プレイヤーごと）
  const homeMovablePieceByPlayer = useMemo(() => {
    const map = new Map<number, string>();
    if (!isMyTurn || state.subPhase !== 'move') return map;
    for (const m of state.validMoves) {
      if (m.fromNodeId === null) {
        const piece = state.pieces.find((p) => p.id === m.pieceId);
        if (piece) map.set(piece.ownerIndex, piece.id);
      }
    }
    return map;
  }, [isMyTurn, state.subPhase, state.validMoves, state.pieces]);

  const handleNodeTap = (nodeId: number) => {
    if (!isMyTurn) return;

    if (state.subPhase === 'placeBarricade') {
      if (placeableBarricadeSet.has(nodeId)) {
        onAction({ type: 'placeBarricade', payload: { nodeId } });
      }
      return;
    }

    if (state.subPhase === 'move') {
      // 選択中の駒の移動先なら即移動
      const targetMove = targetMoveMap.get(nodeId);
      if (targetMove && selectedPieceId) {
        onAction({
          type: 'move',
          payload: { pieceId: selectedPieceId, toNodeId: nodeId },
        });
        setSelectedPieceId(null);
        return;
      }

      // 自分の動かせる駒なら選択切り替え
      const piece = pieceAtNode.get(nodeId);
      if (piece && movablePieceIds.has(piece.id)) {
        setSelectedPieceId((prev) => (prev === piece.id ? null : piece.id));
      }
    }
  };

  const handleHomeAreaTap = (ownerIndex: number) => {
    if (!isMyTurn || state.subPhase !== 'move') return;
    const homePieceId = homeMovablePieceByPlayer.get(ownerIndex);
    if (!homePieceId) return;
    setSelectedPieceId((prev) => (prev === homePieceId ? null : homePieceId));
  };

  const homeCountByPlayer = useMemo(() => {
    const counts = state.players.map(() => 0);
    for (const p of state.pieces) {
      if (p.nodeId === null && counts[p.ownerIndex] !== undefined) {
        counts[p.ownerIndex] += 1;
      }
    }
    return counts;
  }, [state.players, state.pieces]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        width: '100%',
        maxWidth: 540,
        margin: '0 auto',
        paddingBottom: 6,
      }}
    >
      {/* プレイヤーバー */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${state.players.length}, minmax(0, 1fr))`,
          gap: 6,
        }}
      >
        {state.players.map((p, idx) => {
          const col = PLAYER_COLORS[p.colorIndex % PLAYER_COLORS.length];
          const active = state.phase === 'playing' && idx === state.turnIndex;
          const homeLeft = homeCountByPlayer[idx] ?? 0;
          return (
            <div
              key={p.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 8px',
                borderRadius: 10,
                background: active ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.04)',
                border: active ? `1.5px solid ${col.fill}` : '1px solid rgba(255,255,255,0.08)',
                boxShadow: active ? `0 0 12px ${col.glow}` : 'none',
                minWidth: 0,
              }}
            >
              <span
                style={{
                  width: 11,
                  height: 11,
                  borderRadius: '50%',
                  background: col.fill,
                  border: `1.5px solid ${col.stroke}`,
                  flexShrink: 0,
                }}
              />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    color: '#f8fafc',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {p.name}
                </div>
                <div style={{ fontSize: 10, color: '#94a3b8' }}>待機 {homeLeft}</div>
              </div>
            </div>
          );
        })}
      </div>

      {/* ステータスバナー */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          padding: '7px 12px',
          borderRadius: 10,
          background:
            state.phase === 'finished'
              ? 'rgba(234,179,8,0.18)'
              : state.subPhase === 'placeBarricade'
                ? 'rgba(248,250,252,0.14)'
                : 'rgba(15,23,42,0.55)',
          border:
            state.phase === 'finished'
              ? '1px solid rgba(234,179,8,0.55)'
              : state.subPhase === 'placeBarricade'
                ? '1px solid rgba(248,250,252,0.45)'
                : '1px solid rgba(255,255,255,0.1)',
          fontSize: 12.5,
          fontWeight: 600,
          color: '#f8fafc',
          textAlign: 'center',
        }}
      >
        {state.phase === 'finished' ? (
          <>
            <Trophy size={16} color="#facc15" />
            <span>{winner ? `${winner.name} の勝利！` : '対局終了'}</span>
          </>
        ) : state.subPhase === 'placeBarricade' ? (
          <>
            <Shield size={15} color="#f8fafc" />
            <span>{state.lastActionText}</span>
          </>
        ) : (
          <span>{state.lastActionText}</span>
        )}
      </div>

      {/* 迷路SVG盤面 */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          background: 'linear-gradient(180deg, #1b2434 0%, #111827 100%)',
          borderRadius: 16,
          border: '1px solid rgba(255,255,255,0.1)',
          padding: '6px 4px',
          boxShadow: 'inset 0 2px 14px rgba(0,0,0,0.55)',
          touchAction: 'manipulation',
        }}
      >
        <svg
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          width="100%"
          style={{ display: 'block', height: 'auto', maxHeight: '52dvh' }}
          role="img"
          aria-label="バリケード盤面"
        >
          <defs>
            <radialGradient id="barricade-goal-grad" cx="50%" cy="40%" r="60%">
              <stop offset="0%" stopColor="#fef08a" />
              <stop offset="65%" stopColor="#eab308" />
              <stop offset="100%" stopColor="#a16207" />
            </radialGradient>
            <radialGradient id="barricade-wall-grad" cx="35%" cy="30%" r="70%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="65%" stopColor="#e2e8f0" />
              <stop offset="100%" stopColor="#94a3b8" />
            </radialGradient>
          </defs>

          {/* 盤面エッジ（通路） */}
          <g stroke="rgba(148, 163, 184, 0.42)" strokeWidth={3.2} strokeLinecap="round">
            {BOARD_EDGES.map((e) => (
              <line key={`${e.a}-${e.b}`} x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} />
            ))}
          </g>

          {/* スタート陣地から入口マスへの接続線 */}
          {state.players.map((p) => {
            const entry = BARRICADE_BOARD.nodes[p.startNodeId];
            const ep = nodePos(entry.row, entry.col);
            const col = PLAYER_COLORS[p.colorIndex % PLAYER_COLORS.length];
            return (
              <line
                key={`start-link-${p.id}`}
                x1={ep.x}
                y1={ep.y + 8}
                x2={ep.x}
                y2={326}
                stroke={col.fill}
                strokeOpacity={0.55}
                strokeWidth={2.5}
                strokeDasharray="3 3"
              />
            );
          })}

          {/* 全ノード（マス・駒・バリケード・ハイライト） */}
          {BARRICADE_BOARD.nodes.map((node) => {
            const { x, y } = nodePos(node.row, node.col);
            const piece = pieceAtNode.get(node.id);
            const hasBarricade = barricadeSet.has(node.id);
            const targetMove = targetMoveMap.get(node.id);
            const isPlaceableBarricade = placeableBarricadeSet.has(node.id);
            const isMovablePiece = Boolean(piece && movablePieceIds.has(piece.id));
            const isSelectedPiece = Boolean(piece && selectedPieceId === piece.id);
            const isLastTo = state.lastMove?.toNodeId === node.id;
            const isLastBarricade = state.lastMove?.placedBarricadeAt === node.id;

            const startOwner = state.players.find((p) => p.startNodeId === node.id);
            const startColor = startOwner
              ? PLAYER_COLORS[startOwner.colorIndex % PLAYER_COLORS.length].fill
              : null;

            const clickable =
              Boolean(targetMove) || isMovablePiece || isPlaceableBarricade;

            return (
              <g
                key={node.id}
                onClick={() => handleNodeTap(node.id)}
                style={{ cursor: clickable ? 'pointer' : 'default' }}
              >
                {/* ベースのマス円 */}
                {node.isGoal ? (
                  <>
                    <circle
                      cx={x}
                      cy={y}
                      r={11.5}
                      fill="url(#barricade-goal-grad)"
                      stroke="#fef9c3"
                      strokeWidth={2}
                    />
                    <polygon
                      points={`${x},${y - 5.5} ${x + 1.8},${y - 1.5} ${x + 5.8},${y - 1.2} ${x + 2.6},${y + 1.5} ${x + 3.6},${y + 5.5} ${x},${y + 3.2} ${x - 3.6},${y + 5.5} ${x - 2.6},${y + 1.5} ${x - 5.8},${y - 1.2} ${x - 1.8},${y - 1.5}`}
                      fill="#713f12"
                      opacity={0.75}
                    />
                  </>
                ) : (
                  <circle
                    cx={x}
                    cy={y}
                    r={6.4}
                    fill={node.isBottomRow ? '#1e293b' : '#263244'}
                    stroke={
                      startColor
                        ? startColor
                        : node.isBottomRow
                          ? 'rgba(148,163,184,0.45)'
                          : 'rgba(203,213,225,0.45)'
                    }
                    strokeWidth={startColor ? 2.1 : 1.3}
                  />
                )}

                {/* 直前の着地・配置マーカー */}
                {(isLastTo || isLastBarricade) && !targetMove && (
                  <circle
                    cx={x}
                    cy={y}
                    r={10.2}
                    fill="none"
                    stroke="rgba(250,204,21,0.55)"
                    strokeWidth={1.6}
                  />
                )}

                {/* バリケード配置可能マスのハイライト */}
                {isPlaceableBarricade && (
                  <circle
                    cx={x}
                    cy={y}
                    r={7.8}
                    fill="rgba(248,250,252,0.18)"
                    stroke="#f8fafc"
                    strokeWidth={1.5}
                    strokeDasharray="2.5 2"
                  />
                )}

                {/* 白いバリケード駒 */}
                {hasBarricade && (
                  <g>
                    <circle
                      cx={x}
                      cy={y}
                      r={7.8}
                      fill="url(#barricade-wall-grad)"
                      stroke="#334155"
                      strokeWidth={1.6}
                    />
                    <rect
                      x={x - 3.4}
                      y={y - 3.4}
                      width={6.8}
                      height={6.8}
                      rx={1.4}
                      fill="none"
                      stroke="#64748b"
                      strokeWidth={1.2}
                    />
                  </g>
                )}

                {/* プレイヤー駒 */}
                {piece && (() => {
                  const owner = state.players[piece.ownerIndex];
                  const col = PLAYER_COLORS[(owner?.colorIndex ?? 0) % PLAYER_COLORS.length];
                  return (
                    <g>
                      {(isMovablePiece || isSelectedPiece) && (
                        <circle
                          cx={x}
                          cy={y}
                          r={isSelectedPiece ? 11.4 : 10.2}
                          fill="none"
                          stroke={isSelectedPiece ? '#fde047' : '#ffffff'}
                          strokeWidth={isSelectedPiece ? 2.4 : 1.7}
                          strokeDasharray={isSelectedPiece ? undefined : '3 2'}
                        />
                      )}
                      <circle
                        cx={x}
                        cy={y}
                        r={7.6}
                        fill={col.fill}
                        stroke={col.stroke}
                        strokeWidth={1.8}
                      />
                      <circle cx={x - 2.2} cy={y - 2.3} r={2.2} fill="rgba(255,255,255,0.45)" />
                    </g>
                  );
                })()}

                {/* 合法移動先ハイライト */}
                {targetMove && (
                  <g>
                    <circle
                      cx={x}
                      cy={y}
                      r={10.2}
                      fill={
                        targetMove.isGoal
                          ? 'rgba(250,204,21,0.35)'
                          : targetMove.capturesBarricade
                            ? 'rgba(248,250,252,0.34)'
                            : targetMove.hitsOpponent
                              ? 'rgba(248,113,113,0.35)'
                              : 'rgba(52,211,153,0.35)'
                      }
                      stroke={
                        targetMove.isGoal
                          ? '#fde047'
                          : targetMove.capturesBarricade
                            ? '#ffffff'
                            : targetMove.hitsOpponent
                              ? '#fb7185'
                              : '#34d399'
                      }
                      strokeWidth={2.2}
                    />
                    {!piece && !hasBarricade && (
                      <circle cx={x} cy={y} r={3.6} fill="#34d399" />
                    )}
                  </g>
                )}

                {/* タップ領域を広げる透明ヒットターゲット */}
                {clickable && <circle cx={x} cy={y} r={11.5} fill="transparent" />}
              </g>
            );
          })}

          {/* 各プレイヤーのスタート待機エリア（最下段の直下） */}
          {state.players.map((p, idx) => {
            const entry = BARRICADE_BOARD.nodes[p.startNodeId];
            const ep = nodePos(entry.row, entry.col);
            const col = PLAYER_COLORS[p.colorIndex % PLAYER_COLORS.length];
            const homeLeft = homeCountByPlayer[idx] ?? 0;
            const homePieceId = homeMovablePieceByPlayer.get(idx);
            const isSelectable = Boolean(homePieceId);
            const isSelected = Boolean(homePieceId && selectedPieceId === homePieceId);

            return (
              <g
                key={`home-${p.id}`}
                onClick={() => handleHomeAreaTap(idx)}
                style={{ cursor: isSelectable ? 'pointer' : 'default' }}
              >
                <rect
                  x={ep.x - 34}
                  y={324}
                  width={68}
                  height={28}
                  rx={10}
                  fill={isSelected ? 'rgba(253,224,71,0.18)' : 'rgba(15,23,42,0.85)'}
                  stroke={isSelected ? '#fde047' : isSelectable ? '#ffffff' : col.fill}
                  strokeWidth={isSelected ? 2.4 : isSelectable ? 1.9 : 1.3}
                  strokeDasharray={isSelectable && !isSelected ? '3 2' : undefined}
                />
                {homeLeft > 0 ? (
                  Array.from({ length: homeLeft }).map((_, dotIdx) => {
                    const totalW = (homeLeft - 1) * 11;
                    const dx = ep.x - totalW / 2 + dotIdx * 11;
                    return (
                      <circle
                        key={dotIdx}
                        cx={dx}
                        cy={338}
                        r={4.6}
                        fill={col.fill}
                        stroke={col.stroke}
                        strokeWidth={1.2}
                      />
                    );
                  })
                ) : (
                  <text
                    x={ep.x}
                    y={341}
                    textAnchor="middle"
                    fontSize={9}
                    fill="#64748b"
                    fontWeight={700}
                  >
                    出撃済
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* 3D物理ダイストレイ */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          background: 'rgba(15,23,42,0.6)',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 14,
          padding: '6px 10px',
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <GameDice3DTray
            dice={[state.dice ?? 3]}
            rollTrigger={state.rollSeq}
            dimmed={state.dice === null}
            height={76}
          />
        </div>
        <div
          style={{
            minWidth: 84,
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <span style={{ fontSize: 10, color: '#94a3b8', fontWeight: 700 }}>出目</span>
          <span
            style={{
              fontSize: 28,
              fontWeight: 900,
              lineHeight: 1.1,
              color: state.dice ? '#f8fafc' : '#475569',
            }}
          >
            {state.dice ?? '-'}
          </span>
          <span style={{ fontSize: 10, color: '#94a3b8' }}>
            {state.subPhase === 'roll'
              ? 'ロール待ち'
              : state.subPhase === 'move'
                ? '駒を移動'
                : '壁を配置'}
          </span>
        </div>
      </div>

      {/* 下部固定操作バー（オレンジボタン固定） */}
      <div className="sticky-bottom-bar">
        {state.phase === 'finished' ? (
          <div style={{ textAlign: 'center', fontSize: 13, fontWeight: 700, color: '#fde047' }}>
            {winner ? `${winner.name} が頂上ゴールに到達しました！` : '対局終了'}
          </div>
        ) : isMyTurn && state.subPhase === 'roll' ? (
          <button
            type="button"
            className="primary-btn"
            style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
            onClick={() => onAction({ type: 'roll' })}
          >
            <Dices size={18} />
            {isLocalPassAndPlay ? `${current.name}：サイコロを振る` : 'サイコロを振る'}
          </button>
        ) : isMyTurn && state.subPhase === 'move' ? (
          <div style={{ textAlign: 'center', fontSize: 12.5, fontWeight: 700, color: '#e2e8f0' }}>
            {selectedPieceId
              ? `出目 ${state.dice}：光っている移動先マスをタップしてください`
              : `出目 ${state.dice}：動かしたい駒（または待機エリア）をタップ`}
          </div>
        ) : isMyTurn && state.subPhase === 'placeBarricade' ? (
          <div style={{ textAlign: 'center', fontSize: 12.5, fontWeight: 700, color: '#f8fafc' }}>
            獲得した白いバリケードを置く空きマスをタップしてください
          </div>
        ) : (
          <div style={{ textAlign: 'center', fontSize: 12.5, color: '#94a3b8' }}>
            {current ? `${current.name} の思考中...` : '待機中...'}
          </div>
        )}
      </div>
    </div>
  );
};
