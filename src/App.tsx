import { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardList, X } from 'lucide-react';
import { GameBoard } from './components/GameBoard';
import { HomeScreen } from './components/HomeScreen';
import { LobbyScreen } from './components/LobbyScreen';
import { ToolModeScreen } from './components/ToolModeScreen';
import { ScoreBoardPanel } from './components/tools/ScoreBoardPanel';
import {
  type AnyInternalState,
  applyGameAction,
  initGameEngine,
  sanitizeGameState,
  tickGameEngine,
} from './games/engineDispatcher';
import { GAME_REGISTRY } from './games/registry';
import { GuestPeerSession, HostPeerSession } from './network/peerManager';
import type {
  CpuDifficulty,
  GameId,
  GameRulesMap,
  LobbyState,
  PlayerInfo,
  ScoreBoardRoomRules,
} from './types/game';
import {
  getLocalControlledPlayers,
  type HostLocalView,
  resolveHostLocalView,
} from './utils/localPlay';
import { getRoomCodeFromUrl } from './utils/roomCode';
import {
  applyScoreBoardOp,
  createEmptyScoreBoard,
  loadScoreBoardFromStorage,
  saveScoreBoardToStorage,
  type ScoreBoardOp,
  type ScoreBoardState,
} from './utils/scoreBoard';

function getOrCreatePlayerId(): string {
  const key = 'trump_hub_player_id';
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = `p-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(key, id);
  }
  return id;
}

export function App() {
  const [myId] = useState<string>(() => getOrCreatePlayerId());
  const [playerName, setPlayerName] = useState<string>(
    () => localStorage.getItem('trump_hub_name') || 'プレイヤー'
  );
  const [initialRoomCode] = useState<string | null>(() => getRoomCodeFromUrl());

  const [role, setRole] = useState<'none' | 'host' | 'guest'>('none');
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [lobby, setLobby] = useState<LobbyState | null>(null);
  const [clientGameState, setClientGameState] = useState<unknown>(null);
  const [hostLocalView, setHostLocalView] = useState<HostLocalView | null>(null);
  const [revealedLocalActorId, setRevealedLocalActorId] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<'dice' | 'roulette' | null>(null);
  const [roomScoreBoard, setRoomScoreBoard] = useState<ScoreBoardState | null>(null);
  const [showScoreModal, setShowScoreModal] = useState<boolean>(false);
  const [defaultBotDifficulty, setDefaultBotDifficulty] = useState<CpuDifficulty>(() => {
    const saved = localStorage.getItem('trump_hub_cpu_difficulty');
    if (saved === 'normal' || saved === 'strong' || saved === 'strongest') return saved;
    return 'normal';
  });

  const hostSessionRef = useRef<HostPeerSession | null>(null);
  const guestSessionRef = useRef<GuestPeerSession | null>(null);
  const lobbyRef = useRef<LobbyState | null>(null);
  const internalGameRef = useRef<AnyInternalState | null>(null);
  const roomScoreBoardRef = useRef<ScoreBoardState | null>(null);
  const lastGameUpdateAtRef = useRef<number>(0);

  const handleNameChange = (name: string) => {
    setPlayerName(name);
    localStorage.setItem('trump_hub_name', name);
  };

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  }, []);

  const syncAllClients = useCallback((nextLobby: LobbyState, nextGame: AnyInternalState | null) => {
    lobbyRef.current = nextLobby;
    internalGameRef.current = nextGame;
    if (nextGame) {
      lastGameUpdateAtRef.current = Date.now();
    }
    setLobby(nextLobby);

    const host = hostSessionRef.current;
    if (!host) return;

    host.broadcast({ kind: 'lobby', lobby: nextLobby });

    if (nextLobby.phase === 'playing' && nextGame) {
      const view = resolveHostLocalView(nextLobby, nextGame, myId);
      setHostLocalView(view);
      if (!view.needsHandoff || !view.activeLocalPlayer) {
        setRevealedLocalActorId(null);
      } else {
        const nextActorId = view.activeLocalPlayer.id;
        setRevealedLocalActorId((prev) => (prev === nextActorId ? prev : null));
      }
      setClientGameState(sanitizeGameState(nextLobby.config.gameId, nextGame, view.viewPlayerId));
      for (const p of nextLobby.players) {
        if (!p.isHost && !p.isBot && !p.isLocal) {
          host.sendTo(p.id, {
            kind: 'gameState',
            gameId: nextLobby.config.gameId,
            state: sanitizeGameState(nextLobby.config.gameId, nextGame, p.id),
          });
        }
      }
    } else {
      setHostLocalView(null);
      setRevealedLocalActorId(null);
      setClientGameState(null);
    }
  }, [myId]);

  const syncScoreBoard = useCallback((nextBoard: ScoreBoardState) => {
    roomScoreBoardRef.current = nextBoard;
    setRoomScoreBoard(nextBoard);
    saveScoreBoardToStorage(nextBoard);
    hostSessionRef.current?.broadcast({ kind: 'scoreBoard', board: nextBoard });
  }, []);

  const cleanupSessions = useCallback(() => {
    hostSessionRef.current?.destroy();
    hostSessionRef.current = null;
    guestSessionRef.current?.destroy();
    guestSessionRef.current = null;
    lobbyRef.current = null;
    internalGameRef.current = null;
    roomScoreBoardRef.current = null;
    setLobby(null);
    setClientGameState(null);
    setHostLocalView(null);
    setRevealedLocalActorId(null);
    setRoomScoreBoard(null);
    setShowScoreModal(false);
    setRole('none');
    setConnecting(false);
  }, []);

  useEffect(() => {
    return () => {
      hostSessionRef.current?.destroy();
      guestSessionRef.current?.destroy();
    };
  }, []);

  // ホスト側ゲームループ (Bot思考・タイムアウト処理)
  // プレイヤーの操作直後に即座にCPUが反応して見失わないよう、状態変化から一定の思考時間を空けてから実行する
  useEffect(() => {
    if (role !== 'host' || lobby?.phase !== 'playing') return;

    const timer = window.setInterval(() => {
      const curLobby = lobbyRef.current;
      const curGame = internalGameRef.current;
      if (!curLobby || curLobby.phase !== 'playing' || !curGame) return;

      let minBotDelayMs = 1250;
      if (curLobby.config.gameId === 'speed') {
        const speedBot = curLobby.players.find((p) => p.isBot);
        const diff = speedBot?.botDifficulty ?? 'normal';
        minBotDelayMs = diff === 'strongest' ? 220 : diff === 'strong' ? 480 : 850;
      }

      // 既にエンジン側で独自タイマーを持つタイムアウト処理（神経衰弱のリセット・ダウトの猶予終了）は遅延させない
      const isDueTimeout =
        (curLobby.config.gameId === 'memory' &&
          'awaitingReset' in curGame &&
          Boolean(curGame.awaitingReset)) ||
        (curLobby.config.gameId === 'doubt' &&
          'subPhase' in curGame &&
          curGame.subPhase === 'doubtWindow' &&
          'windowEndsAt' in curGame &&
          typeof curGame.windowEndsAt === 'number' &&
          Date.now() >= curGame.windowEndsAt);

      if (!isDueTimeout && Date.now() - lastGameUpdateAtRef.current < minBotDelayMs) {
        return;
      }

      const updated = tickGameEngine(curLobby.config.gameId, curGame, curLobby.players);
      if (updated) {
        syncAllClients(curLobby, updated);
      }
    }, 120);

    return () => window.clearInterval(timer);
  }, [role, lobby?.phase, lobby?.config.gameId, syncAllClients]);

  const handleCreateRoom = (gameId: GameId, rules: GameRulesMap[GameId]) => {
    cleanupSessions();
    setError(null);
    setConnecting(true);

    const hostPlayer: PlayerInfo = {
      id: myId,
      name: playerName.trim() || 'ホスト',
      isHost: true,
      isBot: false,
      connected: true,
    };

    const host = new HostPeerSession({
      onRoomReady: (roomCode) => {
        const isScoreRoom = gameId === 'scoreboard';
        const baseScore = isScoreRoom ? (rules as ScoreBoardRoomRules).startScore : 0;
        const initialGame = isScoreRoom ? initGameEngine(gameId, [hostPlayer], rules) : null;
        const initialLobby: LobbyState = {
          phase: isScoreRoom ? 'playing' : 'lobby',
          config: { roomCode, gameId, rules },
          players: [hostPlayer],
        };
        const boardId = `room_${roomCode}`;
        const initialBoard =
          loadScoreBoardFromStorage(boardId) ??
          createEmptyScoreBoard(boardId, `部屋 ${roomCode}`, [hostPlayer.name], baseScore);
        setRole('host');
        setConnecting(false);
        syncAllClients(initialLobby, initialGame);
        syncScoreBoard(initialBoard);
      },
      onClientJoin: (pid, name) => {
        const cur = lobbyRef.current;
        if (!cur) return;
        const exists = cur.players.some((p) => p.id === pid);
        let players = cur.players;
        if (exists) {
          players = cur.players.map((p) =>
            p.id === pid ? { ...p, name, connected: true } : p
          );
        } else {
          if (cur.phase !== 'lobby' && cur.config.gameId !== 'scoreboard') {
            hostSessionRef.current?.sendTo(pid, {
              kind: 'error',
              message: 'すでにゲームが進行中です',
            });
            return;
          }
          players = [
            ...cur.players,
            { id: pid, name, isHost: false, isBot: false, connected: true },
          ];
        }
        const nextLobby: LobbyState = { ...cur, players };
        hostSessionRef.current?.sendTo(pid, { kind: 'welcome', playerId: pid, lobby: nextLobby });
        syncAllClients(nextLobby, internalGameRef.current);

        // 共有スコアボードに未登録なら自動追加し、全員へ同期（ホストLocalStorageに3日間保存）
        const curBoard = roomScoreBoardRef.current;
        if (curBoard) {
          const hasName = curBoard.entries.some((e) => e.name === name);
          const nextBoard = hasName
            ? curBoard
            : applyScoreBoardOp(curBoard, { type: 'addEntry', name }, 'システム');
          syncScoreBoard(nextBoard);
          hostSessionRef.current?.sendTo(pid, { kind: 'scoreBoard', board: nextBoard });
        }
      },
      onClientAction: (pid, msg) => {
        if (msg.kind === 'scoreOp') {
          const curBoard = roomScoreBoardRef.current;
          if (!curBoard) return;
          const nextBoard = applyScoreBoardOp(curBoard, msg.op, msg.actorName || 'ゲスト');
          syncScoreBoard(nextBoard);
          return;
        }
        if (msg.kind !== 'action') return;
        const curLobby = lobbyRef.current;
        const curGame = internalGameRef.current;
        if (!curLobby || !curGame || curLobby.phase !== 'playing') return;

        const res = applyGameAction(curLobby.config.gameId, curGame, pid, msg.action);
        if (res.error) {
          hostSessionRef.current?.sendTo(pid, { kind: 'error', message: res.error });
          return;
        }
        syncAllClients(curLobby, res.state);
      },
      onClientDisconnect: (pid) => {
        const cur = lobbyRef.current;
        if (!cur) return;
        const nextLobby: LobbyState = {
          ...cur,
          players:
            cur.phase === 'lobby'
              ? cur.players.filter((p) => p.id !== pid)
              : cur.players.map((p) => (p.id === pid ? { ...p, connected: false } : p)),
        };
        syncAllClients(nextLobby, internalGameRef.current);
      },
      onError: (errMsg) => {
        setError(errMsg);
        setConnecting(false);
      },
    });

    hostSessionRef.current = host;
    host.start();
  };

  const handleJoinRoom = (roomCode: string) => {
    cleanupSessions();
    setError(null);
    setConnecting(true);

    const guest = new GuestPeerSession({
      onConnected: () => {
        setRole('guest');
        setConnecting(false);
      },
      onMessage: (msg) => {
        if (msg.kind === 'welcome' || msg.kind === 'lobby') {
          lobbyRef.current = msg.lobby;
          setLobby(msg.lobby);
          setConnecting(false);
          if (msg.lobby.phase === 'lobby') {
            setClientGameState(null);
          }
        } else if (msg.kind === 'gameState') {
          setClientGameState(msg.state);
        } else if (msg.kind === 'scoreBoard') {
          roomScoreBoardRef.current = msg.board;
          setRoomScoreBoard(msg.board);
        } else if (msg.kind === 'error') {
          if (!lobbyRef.current) {
            setError(msg.message);
            cleanupSessions();
          } else {
            showToast(msg.message);
          }
        }
      },
      onDisconnected: () => {
        setError('ホストとの接続が切れました');
        cleanupSessions();
      },
      onError: (errMsg) => {
        setError(errMsg);
        cleanupSessions();
      },
    });

    guestSessionRef.current = guest;
    guest.connect(roomCode, myId, playerName.trim() || 'ゲスト');
  };

  const handleAddBot = () => {
    const cur = lobbyRef.current;
    if (!cur || role !== 'host') return;
    const meta = GAME_REGISTRY[cur.config.gameId];
    if (meta.allowBots === false) return;
    if (cur.players.length >= meta.maxPlayers) return;
    const botCount = cur.players.filter((p) => p.isBot).length + 1;
    const bot: PlayerInfo = {
      id: `bot-${Date.now()}-${botCount}`,
      name: `CPU ${botCount}`,
      isHost: false,
      isBot: true,
      botDifficulty: defaultBotDifficulty,
      connected: true,
    };
    syncAllClients({ ...cur, players: [...cur.players, bot] }, null);
  };

  const handleUpdateBotDifficulty = (pid: string, difficulty: CpuDifficulty) => {
    const cur = lobbyRef.current;
    if (!cur || role !== 'host') return;
    setDefaultBotDifficulty(difficulty);
    localStorage.setItem('trump_hub_cpu_difficulty', difficulty);
    const nextPlayers = cur.players.map((p) =>
      p.id === pid && p.isBot ? { ...p, botDifficulty: difficulty } : p
    );
    syncAllClients({ ...cur, players: nextPlayers }, null);
  };

  const handleAddLocalPlayer = () => {
    const cur = lobbyRef.current;
    if (!cur || role !== 'host') return;
    const meta = GAME_REGISTRY[cur.config.gameId];
    if (meta.localPlayMode === 'none') return;
    if (cur.players.length >= meta.maxPlayers) return;
    const usedNames = new Set(cur.players.map((p) => p.name));
    let num = 2;
    while (usedNames.has(`プレイヤー${num}`)) num++;
    const localPlayer: PlayerInfo = {
      id: `local-${Date.now()}-${num}`,
      name: `プレイヤー${num}`,
      isHost: false,
      isBot: false,
      isLocal: true,
      connected: true,
    };
    syncAllClients({ ...cur, players: [...cur.players, localPlayer] }, null);
  };

  const handleRemovePlayer = (pid: string) => {
    const cur = lobbyRef.current;
    if (!cur || role !== 'host') return;
    syncAllClients(
      { ...cur, players: cur.players.filter((p) => p.id !== pid) },
      null
    );
  };

  const handleUpdateConfig = (gameId: GameId, rules: GameRulesMap[GameId]) => {
    const cur = lobbyRef.current;
    if (!cur || role !== 'host') return;
    const nextMeta = GAME_REGISTRY[gameId];
    let nextPlayers = cur.players;
    if (nextMeta.allowBots === false && nextPlayers.some((p) => p.isBot)) {
      nextPlayers = nextPlayers.filter((p) => !p.isBot);
      showToast('このゲームはCPU非対応のためCPUを外しました');
    }
    if (nextMeta.localPlayMode === 'none' && nextPlayers.some((p) => p.isLocal)) {
      nextPlayers = nextPlayers.filter((p) => !p.isLocal);
      showToast('このゲームはローカル複数人非対応のためローカルメンバーを外しました');
    } else if (nextPlayers.length > nextMeta.maxPlayers && nextPlayers.some((p) => p.isLocal)) {
      const trimmed = [...nextPlayers];
      while (trimmed.length > nextMeta.maxPlayers) {
        let removeIdx = -1;
        for (let i = trimmed.length - 1; i >= 0; i--) {
          if (trimmed[i].isLocal) {
            removeIdx = i;
            break;
          }
        }
        if (removeIdx < 0) break;
        trimmed.splice(removeIdx, 1);
      }
      nextPlayers = trimmed;
      showToast(`最大${nextMeta.maxPlayers}人に合わせてローカルメンバーを調整しました`);
    }
    syncAllClients(
      { ...cur, players: nextPlayers, config: { ...cur.config, gameId, rules } },
      null
    );
  };

  const handleStartGame = () => {
    const cur = lobbyRef.current;
    if (!cur || role !== 'host') return;
    if (cur.config.gameId === 'scoreboard' && roomScoreBoardRef.current) {
      const sbRules = cur.config.rules as ScoreBoardRoomRules;
      let nextBoard = roomScoreBoardRef.current;
      const oldBase = nextBoard.baseScore ?? 0;
      if (
        oldBase !== sbRules.startScore &&
        nextBoard.entries.every((e) => e.score === oldBase)
      ) {
        nextBoard = applyScoreBoardOp(
          nextBoard,
          { type: 'resetScores', baseScore: sbRules.startScore },
          'システム'
        );
      }
      for (const p of cur.players) {
        if (!nextBoard.entries.some((e) => e.name === p.name)) {
          nextBoard = applyScoreBoardOp(nextBoard, { type: 'addEntry', name: p.name }, 'システム');
        }
      }
      syncScoreBoard(nextBoard);
    }
      const game = initGameEngine(
        cur.config.gameId,
        cur.players,
        cur.config.rules,
        internalGameRef.current
      );
      setRevealedLocalActorId(null);
      syncAllClients({ ...cur, phase: 'playing' }, game);
  };

  const handleBackToLobby = () => {
    const cur = lobbyRef.current;
    if (!cur || role !== 'host') return;
    syncAllClients({ ...cur, phase: 'lobby' }, null);
  };

  const handleRoomScoreOp = useCallback(
    (op: ScoreBoardOp) => {
      const actorName = playerName.trim() || (role === 'host' ? 'ホスト' : 'ゲスト');
      if (role === 'host') {
        const cur = roomScoreBoardRef.current;
        if (!cur) return;
        const next = applyScoreBoardOp(cur, op, actorName);
        syncScoreBoard(next);
      } else if (role === 'guest') {
        guestSessionRef.current?.send({
          kind: 'scoreOp',
          playerId: myId,
          actorName,
          op,
        });
      }
    },
    [role, playerName, myId, syncScoreBoard]
  );

  const handleGameAction = (
    action: { type: string; payload?: unknown },
    overrideActorId?: string
  ) => {
    if (role === 'host') {
      const curLobby = lobbyRef.current;
      const curGame = internalGameRef.current;
      if (!curLobby || !curGame) return;
      const view = resolveHostLocalView(curLobby, curGame, myId);
      const actorId = overrideActorId ?? view.actionPlayerId;
      const res = applyGameAction(curLobby.config.gameId, curGame, actorId, action);
      if (res.error) {
        showToast(res.error);
        return;
      }
      syncAllClients(curLobby, res.state);
    } else if (role === 'guest') {
      guestSessionRef.current?.send({ kind: 'action', playerId: myId, action });
    }
  };

  const isLocalPassAndPlay = role === 'host' && Boolean(lobby?.players.some((p) => p.isLocal));
  const handoffPlayer =
    isLocalPassAndPlay &&
    hostLocalView?.needsHandoff &&
    hostLocalView.activeLocalPlayer &&
    revealedLocalActorId !== hostLocalView.activeLocalPlayer.id
      ? { id: hostLocalView.activeLocalPlayer.id, name: hostLocalView.activeLocalPlayer.name }
      : null;
  const localControlledPlayers =
    isLocalPassAndPlay && lobby
      ? getLocalControlledPlayers(lobby, myId).map((p) => ({ id: p.id, name: p.name }))
      : [];

  return (
    <div className="app-shell">
      {toast && <div className="toast-banner">{toast}</div>}

      {activeTool ? (
        <ToolModeScreen tool={activeTool} onBack={() => setActiveTool(null)} />
      ) : !lobby ? (
        <HomeScreen
          playerName={playerName}
          onChangeName={handleNameChange}
          initialRoomCode={initialRoomCode}
          connecting={connecting}
          error={error}
          onCreateRoom={handleCreateRoom}
          onJoinRoom={handleJoinRoom}
          onOpenTool={(tool) => setActiveTool(tool)}
        />
      ) : lobby.phase === 'lobby' || !clientGameState ? (
        <LobbyScreen
          lobby={lobby}
          myId={myId}
          isHost={role === 'host'}
          onAddBot={handleAddBot}
          onAddLocalPlayer={handleAddLocalPlayer}
          onUpdateBotDifficulty={handleUpdateBotDifficulty}
          onRemovePlayer={handleRemovePlayer}
          onUpdateConfig={handleUpdateConfig}
          onStartGame={handleStartGame}
          onLeave={cleanupSessions}
          onOpenScoreBoard={() => setShowScoreModal(true)}
        />
      ) : (
        <GameBoard
          gameId={lobby.config.gameId}
          roomCode={lobby.config.roomCode}
          rules={lobby.config.rules}
          gameState={clientGameState}
          isHost={role === 'host'}
          isLocalPassAndPlay={isLocalPassAndPlay}
          handoffPlayer={handoffPlayer}
          onConfirmHandoff={() => {
            if (handoffPlayer) setRevealedLocalActorId(handoffPlayer.id);
          }}
          activeLocalPlayerName={hostLocalView?.activeLocalPlayer?.name ?? null}
          localPlayers={localControlledPlayers}
          onAction={handleGameAction}
          onRestart={handleStartGame}
          onBackToLobby={handleBackToLobby}
          onLeave={cleanupSessions}
          onOpenScoreBoard={() => setShowScoreModal(true)}
          roomScoreBoard={roomScoreBoard}
          onScoreOp={handleRoomScoreOp}
          myPlayerName={playerName}
          roomPlayerNames={lobby.players.map((p) => p.name)}
        />
      )}

      {showScoreModal && lobby && roomScoreBoard && (
        <div className="modal-backdrop" onClick={() => setShowScoreModal(false)}>
          <div className="scoreboard-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header-row" style={{ marginBottom: 10 }}>
              <h3 className="panel-title title-with-icon">
                <ClipboardList size={17} /> 共有得点管理 ({lobby.config.roomCode})
              </h3>
              <button
                type="button"
                className="icon-text-btn"
                onClick={() => setShowScoreModal(false)}
              >
                <X size={18} />
              </button>
            </div>
            <ScoreBoardPanel
              board={roomScoreBoard}
              onOp={handleRoomScoreOp}
              isRoomMode
              canRestoreSaved={role === 'host'}
              roomPlayerNames={lobby.players.map((p) => p.name)}
              myPlayerName={playerName}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
