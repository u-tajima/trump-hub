import type { CpuDifficulty, IgoRules, PlayerInfo } from '../types/game';
import { pickScoredMove } from './botUtils';

export type IgoCell = 0 | 1 | 2; // 0: 空, 1: 黒(先手), 2: 白(後手)

export interface IgoPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  color: 1 | 2;
  captures: number;
  scoringAgreed: boolean;
}

export interface IgoScoreSummary {
  blackStones: number;
  whiteStones: number;
  blackTerritory: number;
  whiteTerritory: number;
  blackTotal: number;
  whiteTotal: number;
  komi: number;
  deadKeys: string[];
}

export interface IgoInternalState {
  rules: IgoRules;
  players: [IgoPlayerState, IgoPlayerState];
  board: IgoCell[][];
  turnIndex: 0 | 1;
  consecutivePasses: number;
  koPoint: { row: number; col: number } | null;
  boardHistory: string[];
  lastMove: { row: number; col: number; pass?: boolean } | null;
  subPhase: 'play' | 'scoring';
  deadStones: string[];
  scoreSummary: IgoScoreSummary | null;
  winnerId: string | 'draw' | null;
  finishReason: 'score' | 'resign' | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface IgoClientState extends IgoInternalState {
  myId: string;
}

export interface CanPlaceIgoResult {
  ok: boolean;
  reason?: string;
  capturedCount?: number;
  nextBoard?: IgoCell[][];
  nextBoardKey?: string;
  koPoint?: { row: number; col: number } | null;
}

const ORTHO_DIRS: readonly [number, number][] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

const DIAG_DIRS: readonly [number, number][] = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
];

function coordKey(row: number, col: number): string {
  return `${row},${col}`;
}

function serializeBoard(board: IgoCell[][]): string {
  let out = '';
  for (let r = 0; r < board.length; r++) {
    const row = board[r];
    for (let c = 0; c < row.length; c++) {
      out += row[c];
    }
  }
  return out;
}

function cloneBoard(board: IgoCell[][]): IgoCell[][] {
  return board.map((row) => [...row]);
}

function roundHalf(value: number): number {
  return Math.round(value * 10) / 10;
}

interface GroupInfo {
  stones: { row: number; col: number }[];
  liberties: number;
  libertyKeys: Set<string>;
}

function getGroupAndLiberties(board: IgoCell[][], startRow: number, startCol: number): GroupInfo {
  const n = board.length;
  const color = board[startRow][startCol];
  if (color === 0) {
    return { stones: [], liberties: 0, libertyKeys: new Set() };
  }

  const visited = new Set<string>();
  const libertyKeys = new Set<string>();
  const stones: { row: number; col: number }[] = [];
  const queue: { row: number; col: number }[] = [{ row: startRow, col: startCol }];
  visited.add(coordKey(startRow, startCol));

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    stones.push(cur);

    for (const [dr, dc] of ORTHO_DIRS) {
      const nr = cur.row + dr;
      const nc = cur.col + dc;
      if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;

      const cell = board[nr][nc];
      const key = coordKey(nr, nc);
      if (cell === 0) {
        libertyKeys.add(key);
      } else if (cell === color && !visited.has(key)) {
        visited.add(key);
        queue.push({ row: nr, col: nc });
      }
    }
  }

  return { stones, liberties: libertyKeys.size, libertyKeys };
}

export function initIgo(playersInfo: PlayerInfo[], rules: IgoRules): IgoInternalState {
  const p1Info = playersInfo[0] ?? {
    id: 'p1',
    name: '黒（先手）',
    isHost: true,
    isBot: false,
    connected: true,
  };
  const p2Info = playersInfo[1] ?? {
    id: 'p2',
    name: '白（後手）',
    isHost: false,
    isBot: true,
    connected: true,
  };

  const n = rules.boardSize;
  const board: IgoCell[][] = Array.from({ length: n }, () => Array<IgoCell>(n).fill(0));
  const players: [IgoPlayerState, IgoPlayerState] = [
    {
      id: p1Info.id,
      name: p1Info.name,
      isBot: p1Info.isBot,
      color: 1,
      captures: 0,
      scoringAgreed: false,
    },
    {
      id: p2Info.id,
      name: p2Info.name,
      isBot: p2Info.isBot,
      color: 2,
      captures: 0,
      scoringAgreed: false,
    },
  ];

  return {
    rules,
    players,
    board,
    turnIndex: 0,
    consecutivePasses: 0,
    koPoint: null,
    boardHistory: [serializeBoard(board)],
    lastMove: null,
    subPhase: 'play',
    deadStones: [],
    scoreSummary: null,
    winnerId: null,
    finishReason: null,
    phase: 'playing',
    lastLog: `${players[0].name}（黒・先手）から対局開始`,
  };
}

export function canPlaceIgoStone(
  state: IgoInternalState,
  row: number,
  col: number,
  color: 1 | 2
): CanPlaceIgoResult {
  const n = state.board.length;
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= n || col < 0 || col >= n) {
    return { ok: false, reason: '盤外の座標です' };
  }
  if (state.board[row][col] !== 0) {
    return { ok: false, reason: 'すでに石が置かれています' };
  }
  if (state.koPoint && state.koPoint.row === row && state.koPoint.col === col) {
    return { ok: false, reason: 'コウの直後は取り返せません' };
  }

  const opp: 1 | 2 = color === 1 ? 2 : 1;
  const nextBoard = cloneBoard(state.board);
  nextBoard[row][col] = color;

  const capturedStones: { row: number; col: number }[] = [];
  const checkedOpp = new Set<string>();

  for (const [dr, dc] of ORTHO_DIRS) {
    const nr = row + dr;
    const nc = col + dc;
    if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
    if (nextBoard[nr][nc] !== opp) continue;

    const key = coordKey(nr, nc);
    if (checkedOpp.has(key)) continue;

    const group = getGroupAndLiberties(nextBoard, nr, nc);
    for (const s of group.stones) {
      checkedOpp.add(coordKey(s.row, s.col));
    }
    if (group.liberties === 0) {
      for (const s of group.stones) {
        nextBoard[s.row][s.col] = 0;
        capturedStones.push(s);
      }
    }
  }

  const ownGroup = getGroupAndLiberties(nextBoard, row, col);
  if (capturedStones.length === 0 && ownGroup.liberties === 0) {
    return { ok: false, reason: '自殺手は打てません' };
  }

  const nextBoardKey = serializeBoard(nextBoard);
  if (state.rules.superko && state.boardHistory.includes(nextBoardKey)) {
    return { ok: false, reason: 'スーパーコウ（同形反復）禁止です' };
  }

  // 単純コウ判定: 単石でちょうど1子を取り、その結果自分の単石の呼吸点がちょうど1（取り上げた点のみ）になった場合
  let nextKoPoint: { row: number; col: number } | null = null;
  if (capturedStones.length === 1 && ownGroup.stones.length === 1 && ownGroup.liberties === 1) {
    const cap = capturedStones[0];
    if (ownGroup.libertyKeys.has(coordKey(cap.row, cap.col))) {
      nextKoPoint = { row: cap.row, col: cap.col };
    }
  }

  return {
    ok: true,
    capturedCount: capturedStones.length,
    nextBoard,
    nextBoardKey,
    koPoint: nextKoPoint,
  };
}

export function computeIgoScore(
  board: IgoCell[][],
  deadStones: string[],
  komi: number
): IgoScoreSummary {
  const n = board.length;
  const deadSet = new Set(deadStones);
  const validDeadKeys: string[] = [];

  const evalBoard: IgoCell[][] = Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, c) => {
      const cell = board[r][c];
      const key = coordKey(r, c);
      if (cell !== 0 && deadSet.has(key)) {
        validDeadKeys.push(key);
        return 0;
      }
      return cell;
    })
  );

  let blackStones = 0;
  let whiteStones = 0;

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (evalBoard[r][c] === 1) blackStones++;
      else if (evalBoard[r][c] === 2) whiteStones++;
    }
  }

  let blackTerritory = 0;
  let whiteTerritory = 0;
  const visitedEmpty = new Set<string>();

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (evalBoard[r][c] !== 0) continue;
      const startKey = coordKey(r, c);
      if (visitedEmpty.has(startKey)) continue;

      let regionSize = 0;
      let touchesBlack = false;
      let touchesWhite = false;
      const queue: { row: number; col: number }[] = [{ row: r, col: c }];
      visitedEmpty.add(startKey);

      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        regionSize++;

        for (const [dr, dc] of ORTHO_DIRS) {
          const nr = cur.row + dr;
          const nc = cur.col + dc;
          if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;

          const neighbor = evalBoard[nr][nc];
          if (neighbor === 1) {
            touchesBlack = true;
          } else if (neighbor === 2) {
            touchesWhite = true;
          } else {
            const nKey = coordKey(nr, nc);
            if (!visitedEmpty.has(nKey)) {
              visitedEmpty.add(nKey);
              queue.push({ row: nr, col: nc });
            }
          }
        }
      }

      if (touchesBlack && !touchesWhite) {
        blackTerritory += regionSize;
      } else if (touchesWhite && !touchesBlack) {
        whiteTerritory += regionSize;
      }
    }
  }

  const blackTotal = roundHalf(blackStones + blackTerritory);
  const whiteTotal = roundHalf(whiteStones + whiteTerritory + komi);

  return {
    blackStones,
    whiteStones,
    blackTerritory,
    whiteTerritory,
    blackTotal,
    whiteTotal,
    komi,
    deadKeys: validDeadKeys,
  };
}

function formatCoordLabel(row: number, col: number, boardSize: number): string {
  const letters = 'ABCDEFGHJKLMNOPQRST'; // 囲碁標準座標（Iを除く）
  const colChar = letters[col] ?? String(col + 1);
  const rowNum = boardSize - row;
  return `${colChar}${rowNum}`;
}

export function applyIgoAction(
  state: IgoInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: IgoInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: '対局はすでに終了しています' };
  }

  const actorIdx = state.players.findIndex((p) => p.id === playerId);
  if (actorIdx === -1) {
    return { state, error: '参加していないプレイヤーです' };
  }

  // 投了（play / scoring どちらでも可能）
  if (action.type === 'resign') {
    const resigning = state.players[actorIdx];
    const winner = state.players[actorIdx === 0 ? 1 : 0];
    return {
      state: {
        ...state,
        winnerId: winner.id,
        finishReason: 'resign',
        phase: 'finished',
        lastLog: `${resigning.name} が投了。${winner.name} の中押し勝ち`,
      },
    };
  }

  // 死活確認・終局合意フェーズ
  if (state.subPhase === 'scoring') {
    if (action.type === 'toggleDead') {
      const payload = (action.payload as { row?: number; col?: number }) ?? {};
      const row = payload.row;
      const col = payload.col;
      const n = state.board.length;
      if (
        typeof row !== 'number' ||
        typeof col !== 'number' ||
        !Number.isInteger(row) ||
        !Number.isInteger(col) ||
        row < 0 ||
        row >= n ||
        col < 0 ||
        col >= n
      ) {
        return { state, error: '無効な座標です' };
      }
      if (state.board[row][col] === 0) {
        return { state, error: '石がある交点を指定してください' };
      }

      const group = getGroupAndLiberties(state.board, row, col);
      const clickedKey = coordKey(row, col);
      const deadSet = new Set(state.deadStones);
      const isCurrentlyDead = deadSet.has(clickedKey);

      for (const s of group.stones) {
        const key = coordKey(s.row, s.col);
        if (isCurrentlyDead) {
          deadSet.delete(key);
        } else {
          deadSet.add(key);
        }
      }

      const nextDeadStones = Array.from(deadSet);
      const nextScore = computeIgoScore(state.board, nextDeadStones, state.rules.komi);
      const nextPlayers: [IgoPlayerState, IgoPlayerState] = [
        { ...state.players[0], scoringAgreed: false },
        { ...state.players[1], scoringAgreed: false },
      ];

      return {
        state: {
          ...state,
          players: nextPlayers,
          deadStones: nextDeadStones,
          scoreSummary: nextScore,
          lastLog: isCurrentlyDead
            ? `${group.stones.length}子の死に石指定を解除しました`
            : `${group.stones.length}子を死に石に指定しました`,
        },
      };
    }

    if (action.type === 'confirmScore') {
      const payload = (action.payload as { forceAll?: boolean } | undefined) ?? {};
      const forceAll = payload.forceAll === true;

      const nextPlayers: [IgoPlayerState, IgoPlayerState] = [
        { ...state.players[0] },
        { ...state.players[1] },
      ];
      if (forceAll) {
        nextPlayers[0].scoringAgreed = true;
        nextPlayers[1].scoringAgreed = true;
      } else {
        nextPlayers[actorIdx].scoringAgreed = true;
      }

      const otherIdx = actorIdx === 0 ? 1 : 0;
      const bothAgreed =
        (nextPlayers[0].scoringAgreed && nextPlayers[1].scoringAgreed) ||
        (nextPlayers[actorIdx].scoringAgreed && nextPlayers[otherIdx].isBot);

      const summary =
        state.scoreSummary ?? computeIgoScore(state.board, state.deadStones, state.rules.komi);

      if (bothAgreed) {
        nextPlayers[0].scoringAgreed = true;
        nextPlayers[1].scoringAgreed = true;

        let winnerId: string | 'draw';
        let resultLog: string;
        const diff = roundHalf(Math.abs(summary.blackTotal - summary.whiteTotal));

        if (summary.blackTotal > summary.whiteTotal) {
          winnerId = nextPlayers[0].id;
          resultLog = `終局：黒 ${summary.blackTotal}目 対 白 ${summary.whiteTotal}目（黒の${diff}目勝ち）`;
        } else if (summary.whiteTotal > summary.blackTotal) {
          winnerId = nextPlayers[1].id;
          resultLog = `終局：黒 ${summary.blackTotal}目 対 白 ${summary.whiteTotal}目（白の${diff}目勝ち）`;
        } else {
          winnerId = 'draw';
          resultLog = `終局：黒 ${summary.blackTotal}目 対 白 ${summary.whiteTotal}目（持碁・引き分け）`;
        }

        return {
          state: {
            ...state,
            players: nextPlayers,
            scoreSummary: summary,
            winnerId,
            finishReason: 'score',
            phase: 'finished',
            lastLog: resultLog,
          },
        };
      }

      return {
        state: {
          ...state,
          players: nextPlayers,
          scoreSummary: summary,
          lastLog: `${nextPlayers[actorIdx].name} が終局に合意しました（相手の確認待ち）`,
        },
      };
    }

    if (action.type === 'resumePlay') {
      const nextPlayers: [IgoPlayerState, IgoPlayerState] = [
        { ...state.players[0], scoringAgreed: false },
        { ...state.players[1], scoringAgreed: false },
      ];
      return {
        state: {
          ...state,
          players: nextPlayers,
          subPhase: 'play',
          consecutivePasses: 0,
          koPoint: null,
          deadStones: [],
          scoreSummary: null,
          lastLog: `${nextPlayers[actorIdx].name} が対局を再開しました。次は ${nextPlayers[state.turnIndex].name} の手番`,
        },
      };
    }

    return { state, error: '死活確認フェーズではこの操作はできません' };
  }

  // 通常対局フェーズ (subPhase === 'play')
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたの手番ではありません' };
  }

  if (action.type === 'pass') {
    const nextPasses = state.consecutivePasses + 1;
    const nextTurnIdx: 0 | 1 = state.turnIndex === 0 ? 1 : 0;

    if (nextPasses >= 2) {
      const summary = computeIgoScore(state.board, [], state.rules.komi);
      const nextPlayers: [IgoPlayerState, IgoPlayerState] = [
        { ...state.players[0], scoringAgreed: false },
        { ...state.players[1], scoringAgreed: false },
      ];
      return {
        state: {
          ...state,
          players: nextPlayers,
          turnIndex: nextTurnIdx,
          consecutivePasses: nextPasses,
          koPoint: null,
          lastMove: { row: -1, col: -1, pass: true },
          subPhase: 'scoring',
          deadStones: [],
          scoreSummary: summary,
          lastLog: '両者パスにより終局確認へ移行しました。死に石を指定して確定してください',
        },
      };
    }

    return {
      state: {
        ...state,
        turnIndex: nextTurnIdx,
        consecutivePasses: nextPasses,
        koPoint: null,
        lastMove: { row: -1, col: -1, pass: true },
        lastLog: `${current.name} がパス。次は ${state.players[nextTurnIdx].name} の手番`,
      },
    };
  }

  if (action.type === 'place') {
    const payload = (action.payload as { row?: number; col?: number }) ?? {};
    const row = payload.row;
    const col = payload.col;
    if (typeof row !== 'number' || typeof col !== 'number') {
      return { state, error: '座標が指定されていません' };
    }

    const check = canPlaceIgoStone(state, row, col, current.color);
    if (!check.ok || !check.nextBoard || !check.nextBoardKey) {
      return { state, error: check.reason ?? 'そこには打てません' };
    }

    const captured = check.capturedCount ?? 0;
    const nextPlayers: [IgoPlayerState, IgoPlayerState] = [
      { ...state.players[0] },
      { ...state.players[1] },
    ];
    nextPlayers[state.turnIndex].captures += captured;

    const nextTurnIdx: 0 | 1 = state.turnIndex === 0 ? 1 : 0;
    const label = formatCoordLabel(row, col, state.board.length);
    const captureMsg = captured > 0 ? `（${captured}子取り）` : '';

    return {
      state: {
        ...state,
        players: nextPlayers,
        board: check.nextBoard,
        turnIndex: nextTurnIdx,
        consecutivePasses: 0,
        koPoint: check.koPoint ?? null,
        boardHistory: [...state.boardHistory, check.nextBoardKey],
        lastMove: { row, col },
        lastLog: `${current.name} が ${label} に着手${captureMsg}。次は ${nextPlayers[nextTurnIdx].name}`,
      },
    };
  }

  return { state, error: '不明なアクションです' };
}

function isTrueEye(board: IgoCell[][], row: number, col: number, color: 1 | 2): boolean {
  const n = board.length;
  // 4近傍がすべて自分の石（盤外は許容）
  for (const [dr, dc] of ORTHO_DIRS) {
    const nr = row + dr;
    const nc = col + dc;
    if (nr >= 0 && nr < n && nc >= 0 && nc < n && board[nr][nc] !== color) {
      return false;
    }
  }

  // 斜め4近傍のうち盤内にあるものをチェック
  let inBoundsDiag = 0;
  let ownDiag = 0;
  for (const [dr, dc] of DIAG_DIRS) {
    const nr = row + dr;
    const nc = col + dc;
    if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
      inBoundsDiag++;
      if (board[nr][nc] === color) {
        ownDiag++;
      }
    }
  }

  // 隅や辺（斜め盤内が1〜2）はすべて自石、中央（斜め盤内4）は3つ以上自石なら真眼とみなす
  if (inBoundsDiag <= 2) {
    return ownDiag === inBoundsDiag;
  }
  return ownDiag >= 3;
}

function getStarPointSet(n: number): Set<string> {
  const set = new Set<string>();
  if (n === 9) {
    const pts = [
      [2, 2],
      [2, 6],
      [6, 2],
      [6, 6],
      [4, 4],
    ];
    for (const [r, c] of pts) set.add(coordKey(r, c));
  } else if (n === 13) {
    const pts = [
      [3, 3],
      [3, 9],
      [9, 3],
      [9, 9],
      [6, 6],
    ];
    for (const [r, c] of pts) set.add(coordKey(r, c));
  } else if (n === 19) {
    const coords = [3, 9, 15];
    for (const r of coords) {
      for (const c of coords) {
        set.add(coordKey(r, c));
      }
    }
  }
  return set;
}

function getIgoNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function simulateIgoPlacementFast(
  board: IgoCell[][],
  koPoint: { row: number; col: number } | null,
  row: number,
  col: number,
  color: 1 | 2
): { ok: boolean; capturedCount: number; nextBoard?: IgoCell[][] } {
  const n = board.length;
  if (row < 0 || row >= n || col < 0 || col >= n) return { ok: false, capturedCount: 0 };
  if (board[row][col] !== 0) return { ok: false, capturedCount: 0 };
  if (koPoint && koPoint.row === row && koPoint.col === col) return { ok: false, capturedCount: 0 };

  const opp: 1 | 2 = color === 1 ? 2 : 1;
  const nextBoard = cloneBoard(board);
  nextBoard[row][col] = color;

  let capturedCount = 0;
  const checkedOpp = new Set<number>();

  for (const [dr, dc] of ORTHO_DIRS) {
    const nr = row + dr;
    const nc = col + dc;
    if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
    if (nextBoard[nr][nc] !== opp) continue;
    const idx = nr * n + nc;
    if (checkedOpp.has(idx)) continue;

    const group = getGroupAndLiberties(nextBoard, nr, nc);
    for (const s of group.stones) checkedOpp.add(s.row * n + s.col);
    if (group.liberties === 0) {
      for (const s of group.stones) {
        nextBoard[s.row][s.col] = 0;
        capturedCount++;
      }
    }
  }

  if (capturedCount === 0) {
    const ownGroup = getGroupAndLiberties(nextBoard, row, col);
    if (ownGroup.liberties === 0) return { ok: false, capturedCount: 0 };
  }

  return { ok: true, capturedCount, nextBoard };
}

function evaluateIgoTacticalHealth(
  board: IgoCell[][],
  botColor: 1 | 2
): number {
  const n = board.length;
  const visited = new Uint8Array(n * n);
  let score = 0;

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const cell = board[r][c];
      if (cell === 0) continue;
      const startIdx = r * n + c;
      if (visited[startIdx]) continue;

      const group = getGroupAndLiberties(board, r, c);
      for (const s of group.stones) {
        visited[s.row * n + s.col] = 1;
      }

      const size = group.stones.length;
      const libs = group.liberties;
      const isBot = cell === botColor;
      let gVal = size * 10;

      if (libs === 1) {
        gVal -= isBot ? 60 + size * 34 : 50 + size * 28;
      } else if (libs === 2) {
        gVal -= isBot ? 14 + size * 4 : 11 + size * 3;
      } else if (libs >= 4) {
        gVal += Math.min(libs, 6) * 3;
      }

      score += isBot ? gVal : -gVal;
    }
  }

  return score;
}

function isEmptyTriangleShape(
  board: IgoCell[][],
  r: number,
  c: number,
  color: 1 | 2
): boolean {
  const n = board.length;
  const corners: readonly [number, number][] = [
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1],
  ];
  for (const [dr, dc] of corners) {
    const r2 = r + dr;
    const c2 = c + dc;
    if (r2 < 0 || r2 >= n || c2 < 0 || c2 >= n) continue;
    const a = board[r2][c];
    const b = board[r][c2];
    const d = board[r2][c2];
    const ownCount = (a === color ? 1 : 0) + (b === color ? 1 : 0) + (d === color ? 1 : 0);
    const emptyCount = (a === 0 ? 1 : 0) + (b === 0 ? 1 : 0) + (d === 0 ? 1 : 0);
    if (ownCount === 2 && emptyCount === 1) {
      return true;
    }
  }
  return false;
}

export function computeIgoBotAction(
  state: IgoInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;

  if (state.subPhase === 'scoring') {
    const pendingBot = state.players.find((p) => p.isBot && !p.scoringAgreed);
    if (pendingBot) {
      return { type: 'confirmScore' };
    }
    return null;
  }

  const bot = state.players[state.turnIndex];
  const color = bot.color;
  const opp: 1 | 2 = color === 1 ? 2 : 1;
  const n = state.board.length;
  const moveCount = Math.max(0, state.boardHistory.length - 1);
  const starSet = getStarPointSet(n);

  let stoneCount = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (state.board[r][c] !== 0) stoneCount++;
    }
  }

  // 盤面が十分進んだ後のパス上限目安
  const maxUsefulMoves = Math.floor(n * n * 1.45);
  if (moveCount >= maxUsefulMoves) {
    return { type: 'pass' };
  }

  // 着手前の隣接グループ情報キャッシュ（高速化）
  const beforeGroupCache = new Map<string, GroupInfo>();
  const getBeforeGroup = (r: number, c: number): GroupInfo => {
    const key = coordKey(r, c);
    const cached = beforeGroupCache.get(key);
    if (cached) return cached;
    const info = getGroupAndLiberties(state.board, r, c);
    for (const s of info.stones) {
      beforeGroupCache.set(coordKey(s.row, s.col), info);
    }
    return info;
  };

  // 難易度別の1手評価パラメータ
  const isNormal = difficulty === 'normal';
  const isStrongOrBetter = difficulty !== 'normal';

  interface IgoScoredCandidate {
    row: number;
    col: number;
    score: number;
    captured: number;
    nextBoard: IgoCell[][];
    koPoint: { row: number; col: number } | null;
    ownLibs: number;
  }

  const candidates: IgoScoredCandidate[] = [];

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (state.board[r][c] !== 0) continue;

      // 自分の真眼は潰さない
      if (isTrueEye(state.board, r, c, color)) continue;

      const res = canPlaceIgoStone(state, r, c, color);
      if (!res.ok || !res.nextBoard) continue;

      let score = 0;
      const captured = res.capturedCount ?? 0;

      // 1. 相手石の打ち上げ
      if (captured > 0) {
        score += isNormal ? 85 + captured * 28 : 150 + captured * 50;
      }

      // 2. 着手後の自分の連の呼吸点評価（強/最強は自アタリ回避を強化）
      const ownAfter = getGroupAndLiberties(res.nextBoard, r, c);
      if (ownAfter.liberties === 1) {
        if (isNormal) {
          score -= captured >= 2 ? 10 : 55;
        } else {
          score -= captured >= 2 ? 12 : 115 + (ownAfter.stones.length > 1 ? ownAfter.stones.length * 16 : 0);
        }
      } else if (ownAfter.liberties === 2) {
        score += 10;
      } else {
        score += Math.min(ownAfter.liberties, 5) * (isNormal ? 5 : 7);
      }

      // 3. 隣接する自分の連（アタリ回避・補強・連絡）＆相手の連（アタリ・切断・ダメ詰め）
      const seenOwnBefore = new Set<GroupInfo>();
      const seenOppBefore = new Set<GroupInfo>();
      const seenOppAfter = new Set<string>();
      let adjOwn = 0;
      let adjOpp = 0;
      let rescuedLowLib = false;

      for (const [dr, dc] of ORTHO_DIRS) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
        const cellBefore = state.board[nr][nc];

        if (cellBefore === color) {
          adjOwn++;
          const gBefore = getBeforeGroup(nr, nc);
          if (!seenOwnBefore.has(gBefore)) {
            seenOwnBefore.add(gBefore);
            if (gBefore.liberties === 1 && ownAfter.liberties >= 2) {
              rescuedLowLib = true;
              score += isNormal
                ? 70 + gBefore.stones.length * 14
                : 125 + gBefore.stones.length * 28;
            } else if (gBefore.liberties === 2 && ownAfter.liberties >= 3) {
              rescuedLowLib = true;
              score += isNormal ? 16 : 28;
            }
          }
        } else if (cellBefore === opp) {
          adjOpp++;
          const gOppBefore = getBeforeGroup(nr, nc);
          seenOppBefore.add(gOppBefore);

          if (res.nextBoard[nr][nc] === opp) {
            const oKey = coordKey(nr, nc);
            if (!seenOppAfter.has(oKey)) {
              const gAfter = getGroupAndLiberties(res.nextBoard, nr, nc);
              for (const s of gAfter.stones) seenOppAfter.add(coordKey(s.row, s.col));
              if (gAfter.liberties === 1) {
                score += isNormal
                  ? 40 + gAfter.stones.length * 8
                  : 72 + gAfter.stones.length * 16;
              } else if (gAfter.liberties === 2) {
                score += isNormal ? 14 : 25;
              } else {
                score += 8;
              }
            }
          }
        }
      }

      // 3b. strong / strongest: 3x3局所の連絡・切断・好形ボーナス
      if (isStrongOrBetter) {
        // 複数の自石連を連絡
        if (seenOwnBefore.size >= 2 && ownAfter.liberties >= 2) {
          score += rescuedLowLib ? 42 : 30;
        }
        // 複数の相手連を切断（割り込み・切り）
        if (seenOppBefore.size >= 2 && ownAfter.liberties >= 2) {
          score += 34;
        }
        // 斜め近傍（3x3）の連絡・カケツギ・ハネ形
        let diagOwn = 0;
        let diagOpp = 0;
        for (const [dr, dc] of DIAG_DIRS) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
          const cell = state.board[nr][nc];
          if (cell === color) diagOwn++;
          else if (cell === opp) diagOpp++;
        }
        if (adjOpp >= 1 && diagOwn >= 1 && ownAfter.liberties >= 2) {
          score += 12; // しっかり支えのあるハネ・押し
        }
        if (adjOwn === 0 && diagOwn >= 2 && diagOpp >= 1 && ownAfter.liberties >= 2) {
          score += 14; // 虎口・カケツギの好形
        }
        if (adjOpp === 0 && captured === 0 && isEmptyTriangleShape(state.board, r, c, color)) {
          score -= 12; // 空き三角の愚形を軽減
        }
      }

      // 4. 序盤の布石（星・小目・3〜4線重視、1線回避）
      const edgeDist = Math.min(r, n - 1 - r, c, n - 1 - c);
      if (stoneCount < n * 1.2) {
        if (starSet.has(coordKey(r, c))) {
          score += 36;
        } else if (edgeDist === 2 || edgeDist === 3) {
          score += 20;
        } else if (edgeDist === 1) {
          score += 4;
        } else if (edgeDist === 0) {
          score -= 22;
        }
      } else {
        if (edgeDist === 0 && adjOpp === 0 && captured === 0) {
          score -= 16;
        }
      }

      // 5. 相手の直前着手への応手・近傍展開
      if (state.lastMove && !state.lastMove.pass && state.lastMove.row >= 0) {
        const dist = Math.abs(r - state.lastMove.row) + Math.abs(c - state.lastMove.col);
        if (dist === 1) score += 20;
        else if (dist === 2) score += 16;
        else if (dist === 3) score += 8;
      }

      // 6. 自分の石だけで固まりすぎた空き地（自陣詰め）を少し減点
      if (adjOwn >= 3 && adjOpp === 0 && captured === 0) {
        score -= isStrongOrBetter ? 30 : 24;
      }

      candidates.push({
        row: r,
        col: c,
        score,
        captured,
        nextBoard: res.nextBoard,
        koPoint: res.koPoint ?? null,
        ownLibs: ownAfter.liberties,
      });
    }
  }

  if (candidates.length === 0) {
    return { type: 'pass' };
  }

  candidates.sort((a, b) => b.score - a.score);

  // --- normal: 弱めのアタリ/取り重み + pickScoredMove (noise ~22, topK 4) ---
  if (difficulty === 'normal') {
    const topScore = candidates[0].score;
    if (state.consecutivePasses >= 1 && topScore < 42) {
      return { type: 'pass' };
    }
    if (stoneCount >= Math.floor(n * n * 0.65) && topScore < 12) {
      return { type: 'pass' };
    }
    const chosen = pickScoredMove(
      candidates.slice(0, 12).map((c) => ({ move: { row: c.row, col: c.col }, score: c.score })),
      'normal',
      { normalNoise: 22, normalTopK: 4 }
    );
    return chosen ? { type: 'place', payload: chosen } : { type: 'pass' };
  }

  // --- strong: 強化1手読み（連絡・切断・自アタリ回避・最小ノイズ） ---
  if (difficulty === 'strong') {
    const topScore = candidates[0].score;
    if (state.consecutivePasses >= 1 && topScore < 42) {
      return { type: 'pass' };
    }
    if (stoneCount >= Math.floor(n * n * 0.65) && topScore < 12) {
      return { type: 'pass' };
    }
    const chosen = pickScoredMove(
      candidates.slice(0, 6).map((c) => ({ move: { row: c.row, col: c.col }, score: c.score })),
      'strong',
      { strongNoise: 5, strongTopK: 2 }
    );
    return chosen ? { type: 'place', payload: chosen } : { type: 'pass' };
  }

  // --- strongest: 上位10-14手を2手読み（相手の最善応手6-8手・予算~105ms）+ computeIgoScoreによる終盤精度 ---
  const startTime = getIgoNow();
  const deadline = startTime + 105;

  const topCount = n === 9 ? 14 : n === 13 ? 12 : 10;
  const replyLimit = n === 9 ? 8 : n === 13 ? 7 : 6;
  const pool = candidates.slice(0, Math.min(topCount, candidates.length));

  const rootTactical = evaluateIgoTacticalHealth(state.board, color);
  const isEndgame = stoneCount >= Math.floor(n * n * 0.55) || state.consecutivePasses >= 1;
  const baseSummary = isEndgame ? computeIgoScore(state.board, [], state.rules.komi) : null;
  const baseLead = baseSummary
    ? color === 1
      ? baseSummary.blackTotal - baseSummary.whiteTotal
      : baseSummary.whiteTotal - baseSummary.blackTotal
    : 0;

  // 盤上の既存アタリ呼吸点を事前収集（相手の反撃候補を漏らさないため）
  const rootUrgentPoints: number[] = [];
  const seenUrgent = new Uint8Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (state.board[r][c] === 0) continue;
      const g = getBeforeGroup(r, c);
      if (g.liberties === 1) {
        for (const k of g.libertyKeys) {
          const [lr, lc] = k.split(',').map(Number);
          const idx = lr * n + lc;
          if (!seenUrgent[idx]) {
            seenUrgent[idx] = 1;
            rootUrgentPoints.push(idx);
          }
        }
      }
    }
  }

  let bestCand = pool[0];
  let bestFinalScore = -Infinity;
  let bestCandLead = baseLead;

  for (let i = 0; i < pool.length; i++) {
    const cand = pool[i];
    if (i > 0 && getIgoNow() >= deadline) break;

    // 相手の応手候補を収集（着手近傍＋アタリ呼吸点＋上位大場）
    const replyPriorities = new Map<number, number>();
    const bumpReply = (rr: number, cc: number, prio: number) => {
      if (rr < 0 || rr >= n || cc < 0 || cc >= n) return;
      if (cand.nextBoard[rr][cc] !== 0) return;
      const idx = rr * n + cc;
      const prev = replyPriorities.get(idx) ?? -1;
      if (prio > prev) replyPriorities.set(idx, prio);
    };

    // 1. 自分の着手連の呼吸点（相手がアタリ・取りに来る手）
    const ownGroupAfter = getGroupAndLiberties(cand.nextBoard, cand.row, cand.col);
    const ownLibPrio = ownGroupAfter.liberties === 1 ? 150 : ownGroupAfter.liberties === 2 ? 85 : 42;
    for (const k of ownGroupAfter.libertyKeys) {
      const [lr, lc] = k.split(',').map(Number);
      bumpReply(lr, lc, ownLibPrio);
    }

    // 2. 隣接する相手連の呼吸点（相手がアタリを逃げる手）
    for (const [dr, dc] of ORTHO_DIRS) {
      const nr = cand.row + dr;
      const nc = cand.col + dc;
      if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
      if (cand.nextBoard[nr][nc] === opp) {
        const og = getGroupAndLiberties(cand.nextBoard, nr, nc);
        const oppLibPrio = og.liberties === 1 ? 140 : og.liberties === 2 ? 75 : 35;
        for (const k of og.libertyKeys) {
          const [lr, lc] = k.split(',').map(Number);
          bumpReply(lr, lc, oppLibPrio);
        }
      }
    }

    // 3. 着手点周囲の近傍（距離2以内）
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        if (dr === 0 && dc === 0) continue;
        const dist = Math.abs(dr) + Math.abs(dc);
        bumpReply(cand.row + dr, cand.col + dc, dist === 1 ? 45 : dist === 2 ? 28 : 16);
      }
    }

    // 4. 盤上の既存アタリ呼吸点・上位大場
    for (const idx of rootUrgentPoints) {
      bumpReply(Math.floor(idx / n), idx % n, 115);
    }
    for (let k = 0; k < Math.min(4, pool.length); k++) {
      bumpReply(pool[k].row, pool[k].col, 32);
    }

    const sortedReplies = Array.from(replyPriorities.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, replyLimit * 2);

    let worstTacticalDelta = evaluateIgoTacticalHealth(cand.nextBoard, color) - rootTactical + cand.captured * 58;
    let checkedReplies = 0;

    for (const [idx] of sortedReplies) {
      if (checkedReplies >= replyLimit || getIgoNow() >= deadline) break;
      const rr = Math.floor(idx / n);
      const cc = idx % n;
      if (isTrueEye(cand.nextBoard, rr, cc, opp)) continue;

      const oppSim = simulateIgoPlacementFast(cand.nextBoard, cand.koPoint, rr, cc, opp);
      if (!oppSim.ok || !oppSim.nextBoard) continue;
      checkedReplies++;

      const afterHealth = evaluateIgoTacticalHealth(oppSim.nextBoard, color);
      const swing = (cand.captured - oppSim.capturedCount) * 58 + (afterHealth - rootTactical);
      if (swing < worstTacticalDelta) {
        worstTacticalDelta = swing;
      }
    }

    let endgameBonus = 0;
    let candLead = baseLead;
    if (isEndgame) {
      const candSummary = computeIgoScore(cand.nextBoard, [], state.rules.komi);
      candLead = color === 1
        ? candSummary.blackTotal - candSummary.whiteTotal
        : candSummary.whiteTotal - candSummary.blackTotal;
      endgameBonus = (candLead - baseLead) * 22;
    }

    const finalScore = cand.score * 0.58 + worstTacticalDelta * 0.65 + endgameBonus;
    if (finalScore > bestFinalScore) {
      bestFinalScore = finalScore;
      bestCand = cand;
      bestCandLead = candLead;
    }
  }

  // 終盤・相手パス時の正確なパス判定（computeIgoScore ベース）
  if (state.consecutivePasses >= 1) {
    if (baseLead > 0 && bestCandLead <= baseLead && bestCand.captured === 0 && bestFinalScore < 52) {
      return { type: 'pass' };
    }
    if (bestFinalScore < 20 && bestCandLead <= baseLead) {
      return { type: 'pass' };
    }
  }

  if (stoneCount >= Math.floor(n * n * 0.62)) {
    if (bestCandLead <= baseLead - 0.5 && bestCand.captured === 0 && bestFinalScore < 28) {
      return { type: 'pass' };
    }
    if (bestFinalScore < 10) {
      return { type: 'pass' };
    }
  }

  return { type: 'place', payload: { row: bestCand.row, col: bestCand.col } };
}

export function sanitizeIgoState(state: IgoInternalState, playerId: string): IgoClientState {
  return { ...state, myId: playerId };
}
