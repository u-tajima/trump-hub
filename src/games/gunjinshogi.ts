import type { CpuDifficulty, GunjinShogiRules, PlayerInfo } from '../types/game';

export type GunjinPieceType =
  | 'taisho'
  | 'chujo'
  | 'shosho'
  | 'taisa'
  | 'chusa'
  | 'shosa'
  | 'taii'
  | 'hikoki'
  | 'tank'
  | 'kihei'
  | 'kohei'
  | 'spy'
  | 'jirai'
  | 'gunki';

export type GunjinVisiblePieceType = GunjinPieceType | 'hidden';

export interface GunjinPiece {
  owner: 0 | 1; // 0: 下側 (row 4..7), 1: 上側 (row 0..3)
  type: GunjinPieceType;
}

export interface GunjinVisiblePiece {
  owner: 0 | 1;
  type: GunjinVisiblePieceType;
}

export interface GunjinCoord {
  row: number;
  col: number;
}

export interface GunjinMove {
  fromRow: number;
  fromCol: number;
  toRow: number;
  toCol: number;
}

export interface GunjinPlayerState {
  id: string;
  name: string;
  isBot: boolean;
  side: 0 | 1;
  setupConfirmed: boolean;
}

export interface GunjinBattleInfo {
  attackerSide: 0 | 1;
  row: number;
  col: number;
  outcome: 'attackerWin' | 'defenderWin' | 'draw';
}

export interface GunjinShogiInternalState {
  rules: GunjinShogiRules;
  players: [GunjinPlayerState, GunjinPlayerState];
  board: (GunjinPiece | null)[][]; // 8 rows x 6 cols
  subPhase: 'setup' | 'battle';
  turnIndex: 0 | 1;
  lastMove: GunjinMove | null;
  lastBattle: GunjinBattleInfo | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
}

export interface GunjinShogiClientState {
  rules: GunjinShogiRules;
  players: [GunjinPlayerState, GunjinPlayerState];
  board: (GunjinVisiblePiece | null)[][];
  subPhase: 'setup' | 'battle';
  turnIndex: 0 | 1;
  lastMove: GunjinMove | null;
  lastBattle: GunjinBattleInfo | null;
  winnerId: string | null;
  phase: 'playing' | 'finished';
  lastLog: string;
  myId: string;
  mySide: 0 | 1 | null;
  validMoves: GunjinMove[];
  remainingCounts: [number, number];
}

export const GUNJIN_ROWS = 8;
export const GUNJIN_COLS = 6;
export const BRIDGE_COLS = [1, 4] as const;

export const PIECE_LABELS: Record<GunjinPieceType, { name: string; short: string; rankText: string }> = {
  taisho: { name: '大将', short: '大将', rankText: '最高階級（スパイにのみ負ける）' },
  chujo: { name: '中将', short: '中将', rankText: '将官（大将に次ぐ強さ）' },
  shosho: { name: '少将', short: '少将', rankText: '将官（飛行機・タンクに勝つ）' },
  taisa: { name: '大佐', short: '大佐', rankText: '佐官（中佐以下に勝つ）' },
  chusa: { name: '中佐', short: '中佐', rankText: '佐官（少佐以下に勝つ）' },
  shosa: { name: '少佐', short: '少佐', rankText: '佐官（大尉以下に勝つ）' },
  taii: { name: '大尉', short: '大尉', rankText: '尉官（工兵・スパイに勝つ）' },
  hikoki: { name: '飛行機', short: '飛行', rankText: '縦何マスでも飛ぶ（佐官以下に勝つ）' },
  tank: { name: 'タンク', short: '戦車', rankText: '前2マス進める（佐官以下に勝つ）' },
  kihei: { name: '騎兵', short: '騎兵', rankText: '前2マス進める（尉官・工兵に勝つ）' },
  kohei: { name: '工兵', short: '工兵', rankText: '前後左右何マスでも直進・地雷に勝つ' },
  spy: { name: 'スパイ', short: '間諜', rankText: '大将にのみ勝つ（他すべてに負ける）' },
  jirai: { name: '地雷', short: '地雷', rankText: '移動不可・工兵以外を道連れ撃破' },
  gunki: { name: '軍旗', short: '軍旗', rankText: '移動不可・後ろの自駒と同じ強さ' },
};

const INITIAL_ARMY: GunjinPieceType[] = [
  'taisho',
  'chujo',
  'shosho',
  'taisa',
  'chusa',
  'shosa',
  'taii',
  'hikoki',
  'tank',
  'kihei',
  'kohei',
  'kohei',
  'spy',
  'jirai',
  'jirai',
  'gunki',
];

const LINEAR_RANK: Partial<Record<GunjinPieceType, number>> = {
  taisho: 9,
  chujo: 8,
  shosho: 7,
  taisa: 6,
  chusa: 5,
  shosa: 4,
  taii: 3,
  kihei: 2,
  kohei: 1,
  spy: 0,
};

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < GUNJIN_ROWS && c >= 0 && c < GUNJIN_COLS;
}

export function isBridgeCol(c: number): boolean {
  return c === 1 || c === 4;
}

export function isHeadquarters(r: number, c: number, side: 0 | 1): boolean {
  const hqRow = side === 0 ? 7 : 0;
  return r === hqRow && (c === 2 || c === 3);
}

function isOwnTerritory(r: number, side: 0 | 1): boolean {
  return side === 0 ? r >= 4 && r <= 7 : r >= 0 && r <= 3;
}

function crossesRiver(r1: number, r2: number): boolean {
  return (r1 <= 3 && r2 >= 4) || (r1 >= 4 && r2 <= 3);
}

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * 自陣（4行×6列=24マス）に16駒を戦略的にランダム配置する。
 * 総司令部(hqRow, col 2/3)付近に地雷や軍旗・強駒がバランスよく収まるよう配置。
 */
function populateSideRandomly(board: (GunjinPiece | null)[][], side: 0 | 1): void {
  const rows = side === 0 ? [4, 5, 6, 7] : [3, 2, 1, 0]; // rows[0]が前線, rows[3]が最後列
  for (const r of rows) {
    for (let c = 0; c < GUNJIN_COLS; c++) {
      board[r][c] = null;
    }
  }

  const cells: GunjinCoord[] = [];
  for (const r of rows) {
    for (let c = 0; c < GUNJIN_COLS; c++) {
      cells.push({ row: r, col: c });
    }
  }

  const shuffledCells = shuffleArray(cells);
  const shuffledArmy = shuffleArray(INITIAL_ARMY);

  // 軍旗はなるべく中〜後列（後ろに駒を置きやすい行）に配置
  const gunkiIdx = shuffledArmy.indexOf('gunki');
  const preferredGunki = shuffledCells.findIndex(
    (pos) => pos.row === rows[1] || pos.row === rows[2]
  );
  if (gunkiIdx >= 0 && preferredGunki >= 0) {
    [shuffledCells[gunkiIdx], shuffledCells[preferredGunki]] = [
      shuffledCells[preferredGunki],
      shuffledCells[gunkiIdx],
    ];
  }

  for (let i = 0; i < shuffledArmy.length; i++) {
    const pos = shuffledCells[i];
    board[pos.row][pos.col] = { owner: side, type: shuffledArmy[i] };
  }
}

export function getGunjinValidMovesForPiece(
  board: (GunjinPiece | null)[][],
  row: number,
  col: number
): GunjinMove[] {
  const piece = board[row]?.[col];
  if (!piece) return [];
  if (piece.type === 'jirai' || piece.type === 'gunki') return [];

  const moves: GunjinMove[] = [];
  const forwardDr = piece.owner === 0 ? -1 : 1;

  const canStepOnto = (tr: number, tc: number): boolean => {
    if (!inBounds(tr, tc)) return false;
    const target = board[tr][tc];
    return !target || target.owner !== piece.owner;
  };

  const canCross = (r1: number, r2: number, colIdx: number): boolean => {
    if (!crossesRiver(r1, r2)) return true;
    return isBridgeCol(colIdx);
  };

  if (piece.type === 'hikoki') {
    // 縦に何マスでも飛べる（川も駒も飛び越せる）
    for (let tr = 0; tr < GUNJIN_ROWS; tr++) {
      if (tr !== row && canStepOnto(tr, col)) {
        moves.push({ fromRow: row, fromCol: col, toRow: tr, toCol: col });
      }
    }
    // 左右は1マス
    for (const dc of [-1, 1]) {
      const tc = col + dc;
      if (canStepOnto(row, tc)) {
        moves.push({ fromRow: row, fromCol: col, toRow: row, toCol: tc });
      }
    }
    return moves;
  }

  if (piece.type === 'kohei') {
    // 前後左右に何マスでも直進（間の駒は飛び越せない、川は橋のみ）
    const dirs: [number, number][] = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    for (const [dr, dc] of dirs) {
      let curR = row;
      let curC = col;
      while (true) {
        const nr = curR + dr;
        const nc = curC + dc;
        if (!inBounds(nr, nc)) break;
        if (dr !== 0 && !canCross(curR, nr, nc)) break;
        const target = board[nr][nc];
        if (!target) {
          moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
          curR = nr;
          curC = nc;
        } else {
          if (target.owner !== piece.owner) {
            moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
          }
          break;
        }
      }
    }
    return moves;
  }

  if (piece.type === 'tank' || piece.type === 'kihei') {
    // 前方に最大2マス（間の駒飛び越し不可、川は橋のみ）
    const f1 = row + forwardDr;
    if (inBounds(f1, col) && canCross(row, f1, col)) {
      const t1 = board[f1][col];
      if (!t1) {
        moves.push({ fromRow: row, fromCol: col, toRow: f1, toCol: col });
        const f2 = row + forwardDr * 2;
        if (inBounds(f2, col) && canCross(f1, f2, col) && canStepOnto(f2, col)) {
          moves.push({ fromRow: row, fromCol: col, toRow: f2, toCol: col });
        }
      } else if (t1.owner !== piece.owner) {
        moves.push({ fromRow: row, fromCol: col, toRow: f1, toCol: col });
      }
    }
    // 後ろ1マス
    const b1 = row - forwardDr;
    if (inBounds(b1, col) && canCross(row, b1, col) && canStepOnto(b1, col)) {
      moves.push({ fromRow: row, fromCol: col, toRow: b1, toCol: col });
    }
    // 左右1マス
    for (const dc of [-1, 1]) {
      const tc = col + dc;
      if (canStepOnto(row, tc)) {
        moves.push({ fromRow: row, fromCol: col, toRow: row, toCol: tc });
      }
    }
    return moves;
  }

  // 通常駒: 前後左右1マス（川は橋のみ）
  const dirs: [number, number][] = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];
  for (const [dr, dc] of dirs) {
    const nr = row + dr;
    const nc = col + dc;
    if (!inBounds(nr, nc)) continue;
    if (dr !== 0 && !canCross(row, nr, nc)) continue;
    if (canStepOnto(nr, nc)) {
      moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
    }
  }
  return moves;
}

export function getAllGunjinValidMoves(
  board: (GunjinPiece | null)[][],
  side: 0 | 1
): GunjinMove[] {
  const moves: GunjinMove[] = [];
  for (let r = 0; r < GUNJIN_ROWS; r++) {
    for (let c = 0; c < GUNJIN_COLS; c++) {
      if (board[r][c]?.owner === side) {
        moves.push(...getGunjinValidMovesForPiece(board, r, c));
      }
    }
  }
  return moves;
}

/**
 * 2駒の衝突審判。
 * 軍旗は「後ろの自駒と同じ強さ（後ろに自駒がなければ最弱）」として評価する。
 */
function resolveCombat(
  attacker: GunjinPiece,
  defender: GunjinPiece,
  board: (GunjinPiece | null)[][],
  defRow: number,
  defCol: number
): 'attackerWin' | 'defenderWin' | 'draw' {
  const aType = attacker.type;
  let dType: GunjinPieceType | 'flagWeak' = defender.type;

  // 軍旗の後ろの自駒を調べる
  if (dType === 'gunki') {
    const behindRow = defender.owner === 0 ? defRow + 1 : defRow - 1;
    const behindPiece = inBounds(behindRow, defCol) ? board[behindRow][defCol] : null;
    if (behindPiece && behindPiece.owner === defender.owner && behindPiece.type !== 'gunki') {
      dType = behindPiece.type;
    } else {
      dType = 'flagWeak';
    }
  }

  // 後ろに駒がない軍旗は最弱
  if (dType === 'flagWeak') {
    return 'attackerWin';
  }

  // 地雷: 工兵のみ勝つ、その他はすべて両者消滅（地雷が撃破して消費される）
  if (dType === 'jirai') {
    return aType === 'kohei' ? 'attackerWin' : 'draw';
  }

  // 同じ駒同士は相打ち
  if (aType === dType) {
    return 'draw';
  }

  // スパイの特例: 大将にのみ勝ち、それ以外すべてに負ける
  if (aType === 'spy') {
    return dType === 'taisho' ? 'attackerWin' : 'defenderWin';
  }
  if (dType === 'spy') {
    return aType === 'taisho' ? 'defenderWin' : 'attackerWin';
  }

  // 飛行機: 将官(大将/中将/少将)に負け、それ以外（佐官以下・タンク・騎兵・工兵）に勝つ
  const isGeneral = (t: GunjinPieceType) =>
    t === 'taisho' || t === 'chujo' || t === 'shosho';

  if (aType === 'hikoki') {
    return isGeneral(dType) ? 'defenderWin' : 'attackerWin';
  }
  if (dType === 'hikoki') {
    return isGeneral(aType) ? 'attackerWin' : 'defenderWin';
  }

  // タンク: 将官・飛行機に負け、佐官以下に勝つ
  if (aType === 'tank') {
    return isGeneral(dType) ? 'defenderWin' : 'attackerWin';
  }
  if (dType === 'tank') {
    return isGeneral(aType) ? 'attackerWin' : 'defenderWin';
  }

  // 将官・佐官・尉官・騎兵・工兵の階級比較
  const rankA = LINEAR_RANK[aType] ?? 0;
  const rankD = LINEAR_RANK[dType] ?? 0;
  if (rankA > rankD) return 'attackerWin';
  if (rankA < rankD) return 'defenderWin';
  return 'draw';
}

function countRemainingPieces(board: (GunjinPiece | null)[][]): [number, number] {
  let c0 = 0;
  let c1 = 0;
  for (let r = 0; r < GUNJIN_ROWS; r++) {
    for (let c = 0; c < GUNJIN_COLS; c++) {
      const p = board[r][c];
      if (p?.owner === 0) c0++;
      else if (p?.owner === 1) c1++;
    }
  }
  return [c0, c1];
}

export function initGunjinShogi(
  playersInfo: PlayerInfo[],
  rules: GunjinShogiRules
): GunjinShogiInternalState {
  const board: (GunjinPiece | null)[][] = Array.from({ length: GUNJIN_ROWS }, () =>
    Array<GunjinPiece | null>(GUNJIN_COLS).fill(null)
  );
  populateSideRandomly(board, 0);
  populateSideRandomly(board, 1);

  const p0 = playersInfo[0] ?? {
    id: 'p0',
    name: 'プレイヤー1',
    isHost: true,
    isBot: false,
    connected: true,
  };
  const p1 = playersInfo[1] ?? {
    id: 'bot-1',
    name: 'CPU',
    isHost: false,
    isBot: true,
    connected: true,
  };

  const players: [GunjinPlayerState, GunjinPlayerState] = [
    { id: p0.id, name: p0.name, isBot: p0.isBot, side: 0, setupConfirmed: p0.isBot },
    { id: p1.id, name: p1.name, isBot: p1.isBot, side: 1, setupConfirmed: p1.isBot },
  ];

  const bothReady = players[0].setupConfirmed && players[1].setupConfirmed;

  return {
    rules,
    players,
    board,
    subPhase: bothReady ? 'battle' : 'setup',
    turnIndex: 0,
    lastMove: null,
    lastBattle: null,
    winnerId: null,
    phase: 'playing',
    lastLog: bothReady
      ? `開戦！${players[0].name} のターン`
      : '作戦配置フェーズ：駒を入れ替えて配置完了を押してください',
  };
}

export function applyGunjinShogiAction(
  state: GunjinShogiInternalState,
  playerId: string,
  action: { type: string; payload?: unknown }
): { state: GunjinShogiInternalState; error?: string } {
  if (state.phase !== 'playing') {
    return { state, error: 'ゲームは終了しています' };
  }

  const pIdx = state.players.findIndex((p) => p.id === playerId);
  if (pIdx === -1) {
    return { state, error: 'プレイヤーが見つかりません' };
  }
  const actor = state.players[pIdx];

  // ===== SETUP PHASE =====
  if (state.subPhase === 'setup') {
    if (actor.setupConfirmed) {
      return { state, error: 'すでに配置完了しています' };
    }

    if (action.type === 'autoSetup') {
      if (!state.rules.autoSetupAllowed) {
        return { state, error: 'このルールではランダム再配置は無効です' };
      }
      const board = state.board.map((r) => r.map((c) => (c ? { ...c } : null)));
      populateSideRandomly(board, actor.side);
      return {
        state: {
          ...state,
          board,
          lastLog: `${actor.name} が陣形を再配置しました`,
        },
      };
    }

    if (action.type === 'swapSetup') {
      const payload = action.payload as {
        r1?: unknown;
        c1?: unknown;
        r2?: unknown;
        c2?: unknown;
      } | null;
      const r1 = payload?.r1;
      const c1 = payload?.c1;
      const r2 = payload?.r2;
      const c2 = payload?.c2;
      if (
        typeof r1 !== 'number' ||
        typeof c1 !== 'number' ||
        typeof r2 !== 'number' ||
        typeof c2 !== 'number' ||
        !Number.isInteger(r1) ||
        !Number.isInteger(c1) ||
        !Number.isInteger(r2) ||
        !Number.isInteger(c2) ||
        !inBounds(r1, c1) ||
        !inBounds(r2, c2) ||
        !isOwnTerritory(r1, actor.side) ||
        !isOwnTerritory(r2, actor.side)
      ) {
        return { state, error: '自陣のマスを選択してください' };
      }
      const board = state.board.map((r) => r.map((c) => (c ? { ...c } : null)));
      const tmp = board[r1][c1];
      board[r1][c1] = board[r2][c2];
      board[r2][c2] = tmp;
      return {
        state: {
          ...state,
          board,
        },
      };
    }

    if (action.type === 'confirmSetup') {
      const players: [GunjinPlayerState, GunjinPlayerState] = [
        { ...state.players[0] },
        { ...state.players[1] },
      ];
      players[pIdx].setupConfirmed = true;
      const bothReady = players[0].setupConfirmed && players[1].setupConfirmed;

      return {
        state: {
          ...state,
          players,
          subPhase: bothReady ? 'battle' : 'setup',
          lastLog: bothReady
            ? `両軍配置完了！開戦！${players[0].name} のターン`
            : `${actor.name} が配置を完了しました（相手の準備待ち）`,
        },
      };
    }

    return { state, error: '配置フェーズではその操作はできません' };
  }

  // ===== BATTLE PHASE =====
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) {
    return { state, error: 'あなたのターンではありません' };
  }
  if (action.type !== 'move') {
    return { state, error: '不明なアクションです' };
  }

  const payload = action.payload as {
    fromRow?: unknown;
    fromCol?: unknown;
    toRow?: unknown;
    toCol?: unknown;
  } | null;
  const fromRow = payload?.fromRow;
  const fromCol = payload?.fromCol;
  const toRow = payload?.toRow;
  const toCol = payload?.toCol;

  if (
    typeof fromRow !== 'number' ||
    typeof fromCol !== 'number' ||
    typeof toRow !== 'number' ||
    typeof toCol !== 'number' ||
    !Number.isInteger(fromRow) ||
    !Number.isInteger(fromCol) ||
    !Number.isInteger(toRow) ||
    !Number.isInteger(toCol) ||
    !inBounds(fromRow, fromCol) ||
    !inBounds(toRow, toCol)
  ) {
    return { state, error: '不正な座標です' };
  }

  const piece = state.board[fromRow][fromCol];
  if (!piece || piece.owner !== current.side) {
    return { state, error: '自分の駒を選択してください' };
  }

  const legal = getGunjinValidMovesForPiece(state.board, fromRow, fromCol);
  const isLegal = legal.some((m) => m.toRow === toRow && m.toCol === toCol);
  if (!isLegal) {
    return { state, error: 'そこには移動できません' };
  }

  const board = state.board.map((r) => r.map((c) => (c ? { ...c } : null)));
  const attacker = board[fromRow][fromCol]!;
  const defender = board[toRow][toCol];
  board[fromRow][fromCol] = null;

  const nextIndex: 0 | 1 = state.turnIndex === 0 ? 1 : 0;
  const nextPlayer = state.players[nextIndex];
  const oppSide: 0 | 1 = current.side === 0 ? 1 : 0;

  let lastBattle: GunjinBattleInfo | null = null;
  let occupiedDest = false;
  let battleLog = `${current.name} が駒を進軍させました。次は ${nextPlayer.name}`;

  if (!defender) {
    board[toRow][toCol] = attacker;
    occupiedDest = true;
  } else {
    const outcome = resolveCombat(attacker, defender, board, toRow, toCol);
    lastBattle = {
      attackerSide: current.side,
      row: toRow,
      col: toCol,
      outcome,
    };

    if (outcome === 'attackerWin') {
      board[toRow][toCol] = attacker;
      occupiedDest = true;
      battleLog = `審判結果：${current.name} の駒が勝利しました！次は ${nextPlayer.name}`;
    } else if (outcome === 'defenderWin') {
      // 防御側が残り、攻撃側は消滅
      occupiedDest = false;
      battleLog = `審判結果：${current.name} の駒は撃退されました！次は ${nextPlayer.name}`;
    } else {
      // 相打ち（両者消滅）
      board[toRow][toCol] = null;
      occupiedDest = false;
      battleLog = `審判結果：相打ち（両者消滅）になりました！次は ${nextPlayer.name}`;
    }
  }

  const lastMove: GunjinMove = { fromRow, fromCol, toRow, toCol };

  // 勝利条件1: 相手の総司令部を占領
  if (occupiedDest && isHeadquarters(toRow, toCol, oppSide)) {
    return {
      state: {
        ...state,
        board,
        lastMove,
        lastBattle,
        winnerId: current.id,
        phase: 'finished',
        lastLog: `${current.name} が敵総司令部を占領し勝利！全駒を公開します`,
      },
    };
  }

  // 勝利条件2: 相手の動かせる駒が0になった
  const oppMoves = getAllGunjinValidMoves(board, oppSide);
  if (oppMoves.length === 0) {
    return {
      state: {
        ...state,
        board,
        lastMove,
        lastBattle,
        winnerId: current.id,
        phase: 'finished',
        lastLog: `${nextPlayer.name} の動かせる駒が全滅！${current.name} の勝利！`,
      },
    };
  }

  // 逆に自分の動かせる駒が0になった（相打ち・自爆で最後の可動駒を失った場合）
  const myMoves = getAllGunjinValidMoves(board, current.side);
  if (myMoves.length === 0) {
    return {
      state: {
        ...state,
        board,
        lastMove,
        lastBattle,
        winnerId: nextPlayer.id,
        phase: 'finished',
        lastLog: `${current.name} の動かせる駒が全滅！${nextPlayer.name} の勝利！`,
      },
    };
  }

  return {
    state: {
      ...state,
      board,
      turnIndex: nextIndex,
      lastMove,
      lastBattle,
      lastLog: battleLog,
    },
  };
}

export function computeGunjinShogiBotAction(
  state: GunjinShogiInternalState,
  difficulty: CpuDifficulty = 'normal'
): { type: string; payload?: unknown } | null {
  if (state.phase !== 'playing') return null;

  if (state.subPhase === 'setup') {
    const unconfirmedBot = state.players.find((p) => p.isBot && !p.setupConfirmed);
    if (unconfirmedBot) return { type: 'confirmSetup' };
    return null;
  }

  const bot = state.players[state.turnIndex];
  const oppSide: 0 | 1 = bot.side === 0 ? 1 : 0;
  const moves = getAllGunjinValidMoves(state.board, bot.side);
  if (moves.length === 0) return null;

  const targetHqRow = oppSide === 0 ? 7 : 0;
  const ownHqRow = bot.side === 0 ? 7 : 0;
  const hqDist = (r: number, c: number, hqRow: number): number =>
    Math.abs(r - hqRow) + Math.min(Math.abs(c - 2), Math.abs(c - 3));

  const attackStrength: Record<GunjinPieceType, number> = {
    taisho: 26,
    chujo: 28,
    shosho: 25,
    hikoki: 24,
    tank: 22,
    taisa: 18,
    chusa: 15,
    shosa: 12,
    kihei: 10,
    taii: 8,
    kohei: 16,
    spy: 14,
    jirai: 0,
    gunki: 0,
  };

  // ===== NORMAL: ゆるめのHQ前進 + 大きめノイズ =====
  if (difficulty === 'normal') {
    let bestMove = moves[0];
    let bestScore = -Infinity;

    for (const m of moves) {
      const piece = state.board[m.fromRow][m.fromCol]!;
      const target = state.board[m.toRow][m.toCol];
      let score = 0;

      if (isHeadquarters(m.toRow, m.toCol, oppSide)) {
        score += target ? 125 : 460;
      }

      const curDist = hqDist(m.fromRow, m.fromCol, targetHqRow);
      const nextDist = hqDist(m.toRow, m.toCol, targetHqRow);
      score += (curDist - nextDist) * 10;

      if (target) {
        score += attackStrength[piece.type] ?? 10;
      }

      if (isBridgeCol(m.toCol) && (m.toRow === 3 || m.toRow === 4)) {
        score += 6;
      }

      score += Math.random() * 14;
      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
    }

    return {
      type: 'move',
      payload: {
        fromRow: bestMove.fromRow,
        fromCol: bestMove.fromCol,
        toRow: bestMove.toRow,
        toCol: bestMove.toCol,
      },
    };
  }

  // ===== STRONG & STRONGEST 共通: 公正な盤面観測（敵駒の type は絶対に覗かない） =====
  const oppPositions: GunjinCoord[] = [];
  let myScoutsAndOfficers = 0;
  let myKoheiCount = 0;
  let myMidGenerals = 0; // chujo / shosho
  let ownGunkiPos: GunjinCoord | null = null;

  for (let r = 0; r < GUNJIN_ROWS; r++) {
    for (let c = 0; c < GUNJIN_COLS; c++) {
      const cell = state.board[r][c];
      if (!cell) continue;
      if (cell.owner === oppSide) {
        oppPositions.push({ row: r, col: c });
      } else {
        if (cell.type === 'kohei') myKoheiCount++;
        if (cell.type === 'chujo' || cell.type === 'shosho') myMidGenerals++;
        if (cell.type === 'gunki') ownGunkiPos = { row: r, col: c };
        if (
          cell.type === 'kohei' ||
          cell.type === 'kihei' ||
          cell.type === 'taii' ||
          cell.type === 'shosa' ||
          cell.type === 'chusa' ||
          cell.type === 'taisa' ||
          cell.type === 'tank' ||
          cell.type === 'hikoki'
        ) {
          myScoutsAndOfficers++;
        }
      }
    }
  }

  // 公開情報（位置・直前手・直前戦闘結果）から敵駒の特徴を公正に推定
  const oppBackRows = oppSide === 1 ? [0, 1] : [6, 7];
  const isEnemyBackRow = (r: number) => r === oppBackRows[0] || r === oppBackRows[1];
  const urgentThreats = oppPositions.filter((p) => hqDist(p.row, p.col, ownHqRow) <= 3);
  const criticalThreats = oppPositions.filter((p) => hqDist(p.row, p.col, ownHqRow) <= 2);

  // 直前に動いた敵駒の公開挙動から移動力を推定
  let lastMovedEnemyKey: string | null = null;
  let deducedHikokiKey: string | null = null;
  if (state.lastMove) {
    const lm = state.lastMove;
    const landed = state.board[lm.toRow]?.[lm.toCol];
    if (landed && landed.owner === oppSide) {
      lastMovedEnemyKey = `${lm.toRow},${lm.toCol}`;
      const crossedOffBridge =
        crossesRiver(lm.fromRow, lm.toRow) && !isBridgeCol(lm.toCol);
      let jumpedOverPiece = false;
      if (lm.fromCol === lm.toCol && Math.abs(lm.toRow - lm.fromRow) >= 2) {
        const step = lm.toRow > lm.fromRow ? 1 : -1;
        for (let r = lm.fromRow + step; r !== lm.toRow; r += step) {
          if (state.board[r][lm.fromCol] !== null) {
            jumpedOverPiece = true;
            break;
          }
        }
      }
      if (crossedOffBridge || jumpedOverPiece) {
        deducedHikokiKey = lastMovedEnemyKey;
      }
    }
  }

  // 直前の戦闘で勝利して生存した敵駒（高い戦闘力が確定）
  let recentWinnerKey: string | null = null;
  if (state.lastBattle) {
    const lb = state.lastBattle;
    const survivor = state.board[lb.row]?.[lb.col];
    const enemyWon =
      (lb.attackerSide === oppSide && lb.outcome === 'attackerWin') ||
      (lb.attackerSide === bot.side && lb.outcome === 'defenderWin');
    if (enemyWon && survivor && survivor.owner === oppSide) {
      recentWinnerKey = `${lb.row},${lb.col}`;
    }
  }

  const pieceValue: Record<GunjinPieceType, number> = {
    taisho: 34,
    chujo: 26,
    shosho: 21,
    hikoki: 20,
    tank: 17,
    taisa: 14,
    chusa: 11,
    shosa: 9,
    kihei: 7,
    taii: 6,
    kohei: 13,
    spy: 12,
    jirai: 0,
    gunki: 0,
  };

  // 指定マスへ1手後に攻撃可能な敵駒数と、隣接する味方支援駒数を概算（公開位置のみ使用）
  const countNextTurnEnemyThreats = (
    tr: number,
    tc: number,
    ignoreEnemyRow: number,
    ignoreEnemyCol: number
  ): number => {
    let threats = 0;
    const dirs: [number, number][] = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    for (const [dr, dc] of dirs) {
      const nr = tr + dr;
      const nc = tc + dc;
      if (!inBounds(nr, nc)) continue;
      if (dr !== 0 && crossesRiver(tr, nr) && !isBridgeCol(tc)) continue;
      if (nr === ignoreEnemyRow && nc === ignoreEnemyCol) continue;
      if (state.board[nr][nc]?.owner === oppSide) {
        threats++;
      }
    }
    // 敵の前進2マス（騎兵・戦車・工兵）からの直線圧力も軽く考慮
    const oppForwardFrom = oppSide === 1 ? tr - 2 : tr + 2;
    const oppMidRow = oppSide === 1 ? tr - 1 : tr + 1;
    if (
      inBounds(oppForwardFrom, tc) &&
      inBounds(oppMidRow, tc) &&
      state.board[oppMidRow][tc] === null &&
      (!crossesRiver(oppForwardFrom, oppMidRow) || isBridgeCol(tc)) &&
      (!crossesRiver(oppMidRow, tr) || isBridgeCol(tc)) &&
      !(oppForwardFrom === ignoreEnemyRow && tc === ignoreEnemyCol) &&
      state.board[oppForwardFrom][tc]?.owner === oppSide
    ) {
      threats += 0.5;
    }
    return threats;
  };

  const countFriendlySupport = (
    tr: number,
    tc: number,
    fromRow: number,
    fromCol: number
  ): number => {
    let support = 0;
    const dirs: [number, number][] = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    for (const [dr, dc] of dirs) {
      const nr = tr + dr;
      const nc = tc + dc;
      if (!inBounds(nr, nc)) continue;
      if (nr === fromRow && nc === fromCol) continue;
      if (dr !== 0 && crossesRiver(tr, nr) && !isBridgeCol(tc)) continue;
      const ally = state.board[nr][nc];
      if (ally && ally.owner === bot.side && ally.type !== 'jirai' && ally.type !== 'gunki') {
        support++;
      }
    }
    return support;
  };

  let bestMove = moves[0];
  let bestScore = -Infinity;

  for (const m of moves) {
    const piece = state.board[m.fromRow][m.fromCol]!;
    const target = state.board[m.toRow][m.toCol];
    const destKey = `${m.toRow},${m.toCol}`;
    let score = 0;

    // 1. 敵総司令部の占領
    if (isHeadquarters(m.toRow, m.toCol, oppSide)) {
      if (!target) {
        score += 650; // 空の敵総司令部なら即勝利！
      } else {
        score += piece.type === 'kohei' ? 200 : piece.type === 'taisho' ? 140 : 175;
      }
    }

    // 2. 敵総司令部への前進
    const curDist = hqDist(m.fromRow, m.fromCol, targetHqRow);
    const nextDist = hqDist(m.toRow, m.toCol, targetHqRow);
    score += (curDist - nextDist) * (difficulty === 'strongest' ? 15 : 13);

    // 3. 橋の確保・渡河
    if (isBridgeCol(m.toCol) && (m.toRow === 3 || m.toRow === 4)) {
      score += difficulty === 'strongest' ? 16 : 14;
    }
    if (crossesRiver(m.fromRow, m.toRow) && !isOwnTerritory(m.toRow, bot.side)) {
      score += 11;
    }

    // 4. 自陣総司令部の防衛（自陣侵入・接近敵の迎撃）
    if (urgentThreats.length > 0) {
      if (target) {
        const threatDist = hqDist(m.toRow, m.toCol, ownHqRow);
        if (threatDist <= 2) {
          // 危険な敵の迎撃: 中将・少将・大佐・戦車・飛行機で最優先迎撃
          const interceptBonus =
            piece.type === 'chujo' || piece.type === 'shosho'
              ? 135
              : piece.type === 'taisa' || piece.type === 'hikoki' || piece.type === 'tank'
              ? 115
              : piece.type === 'taisho'
              ? 95
              : piece.type === 'spy' && destKey === recentWinnerKey
              ? 130
              : 75;
          score += interceptBonus + (3 - threatDist) * 28;
        } else if (threatDist === 3) {
          score += piece.type === 'taisho' ? 20 : 48;
        }
      } else if (criticalThreats.length > 0) {
        // 攻撃できなくても自陣HQと脅威の間に割って入る防衛移動を高評価
        const curOwnDist = hqDist(m.fromRow, m.fromCol, ownHqRow);
        const nextOwnDist = hqDist(m.toRow, m.toCol, ownHqRow);
        if (nextOwnDist < curOwnDist && nextOwnDist <= 2) {
          score += (curOwnDist - nextOwnDist) * 22;
        }
        // 自陣HQ直前の防衛ポジションをみだりに空けない
        if (curOwnDist <= 1 && nextOwnDist > 1) {
          score -= difficulty === 'strongest' ? 48 : 30;
        }
      }
    }

    // 5. 敵駒への攻撃評価
    if (target) {
      const targetInOwnTerritory = isOwnTerritory(m.toRow, bot.side);
      const targetInEnemyBack = isEnemyBackRow(m.toRow);
      const targetDistToEnemyHq = hqDist(m.toRow, m.toCol, targetHqRow);
      const targetIsMobile = targetInOwnTerritory || destKey === lastMovedEnemyKey;
      const targetIsRecentWinner = destKey === recentWinnerKey;
      const targetIsDeducedHikoki = destKey === deducedHikokiKey;

      score += attackStrength[piece.type] ?? 10;

      // 将官（特に大将・中将）の未知駒への盲目突撃を抑制
      if (myScoutsAndOfficers >= 3 && !targetInOwnTerritory) {
        if (piece.type === 'taisho') {
          score -= difficulty === 'strongest' ? 48 : 38;
        } else if (piece.type === 'chujo') {
          score -= difficulty === 'strongest' ? 20 : 18;
        }
      }

      if (difficulty === 'strongest') {
        // 公開行動から飛行機と確定した敵へのマッチアップ
        if (targetIsDeducedHikoki) {
          if (piece.type === 'taisho' || piece.type === 'chujo' || piece.type === 'shosho') {
            score += 58;
          } else {
            score -= 52;
          }
        }

        // 未移動の敵後列（地雷・軍旗候補）には工兵をぶつけ、主力将官は温存
        if (targetInEnemyBack && !targetIsMobile) {
          if (piece.type === 'kohei') {
            score += targetDistToEnemyHq <= 2 ? 56 : 40;
          } else if (myKoheiCount > 0) {
            if (piece.type === 'taisho') score -= 55;
            else if (piece.type === 'chujo') score -= 34;
            else if (piece.type === 'shosho' || piece.type === 'hikoki' || piece.type === 'tank') {
              score -= 22;
            }
          }
        }

        // 戦闘で勝利済みの強敵: スパイで大将狙い、弱駒の特攻は回避
        if (targetIsRecentWinner) {
          if (piece.type === 'spy') {
            score += 52;
          } else if (piece.type === 'chujo' || piece.type === 'shosho') {
            score += 24;
          } else if (piece.type === 'taii' || piece.type === 'kihei' || piece.type === 'kohei') {
            score -= 34;
          }
        }

        // 大将はスパイの疑いがある未知の機動駒への単騎突撃を避ける（中将・少将がいれば任せる）
        if (
          piece.type === 'taisho' &&
          targetIsMobile &&
          !targetIsDeducedHikoki &&
          myMidGenerals > 0
        ) {
          score -= 32;
        }

        // 序盤の斥候・中堅駒での偵察攻撃を優遇
        if (
          !targetIsRecentWinner &&
          !targetIsDeducedHikoki &&
          (piece.type === 'kihei' || piece.type === 'taii' || piece.type === 'shosa' || piece.type === 'tank')
        ) {
          score += 12;
        }
      } else {
        // strong: 工兵の敵後列探索ボーナス
        if (piece.type === 'kohei' && targetInEnemyBack) {
          score += 24;
        }
      }
    }

    // 6. strongest 専用: 1手先反撃リスク評価 + 軍旗後方保護 + 大将保護
    if (difficulty === 'strongest') {
      const val = pieceValue[piece.type] ?? 8;
      const enemyThreatsAtDest = countNextTurnEnemyThreats(
        m.toRow,
        m.toCol,
        target ? m.toRow : -1,
        target ? m.toCol : -1
      );
      const allySupportAtDest = countFriendlySupport(m.toRow, m.toCol, m.fromRow, m.fromCol);

      // 高価値駒が味方支援なしで複数の敵に囲まれるマスへ突っ込むリスクを強く減点
      if (enemyThreatsAtDest >= 2 && allySupportAtDest === 0) {
        score -= val * 1.35 * (enemyThreatsAtDest - 0.8);
      } else if (piece.type === 'taisho' && enemyThreatsAtDest >= 1 && allySupportAtDest === 0) {
        score -= 26;
      } else if (val >= 17 && enemyThreatsAtDest >= 1.5 && allySupportAtDest === 0) {
        score -= val * 0.75;
      }

      // 味方支援のあるライン維持に微ボーナス
      if (allySupportAtDest >= 1 && !target) {
        score += 4;
      }

      // 自軍の軍旗の真後ろに強い駒がいる場合、むやみに動かして軍旗を弱体化させない
      if (ownGunkiPos) {
        const behindGunkiRow = bot.side === 0 ? ownGunkiPos.row + 1 : ownGunkiPos.row - 1;
        if (m.fromRow === behindGunkiRow && m.fromCol === ownGunkiPos.col && val >= 14) {
          score -= 20;
        }
      }
    }

    score += Math.random() * (difficulty === 'strongest' ? 0.4 : 2);
    if (score > bestScore) {
      bestScore = score;
      bestMove = m;
    }
  }

  return {
    type: 'move',
    payload: {
      fromRow: bestMove.fromRow,
      fromCol: bestMove.fromCol,
      toRow: bestMove.toRow,
      toCol: bestMove.toCol,
    },
  };
}

export function sanitizeGunjinShogiState(
  state: GunjinShogiInternalState,
  playerId: string
): GunjinShogiClientState {
  const myPlayer = state.players.find((p) => p.id === playerId) ?? null;
  const mySide: 0 | 1 | null = myPlayer ? myPlayer.side : null;
  const isFinished = state.phase === 'finished';

  // 秘密情報隔離: 決着前、自駒以外は完全に 'hidden' にする（観戦者は全駒 'hidden'）
  const board: (GunjinVisiblePiece | null)[][] = state.board.map((row) =>
    row.map((cell) => {
      if (!cell) return null;
      if (isFinished || (mySide !== null && cell.owner === mySide)) {
        return { owner: cell.owner, type: cell.type };
      }
      return { owner: cell.owner, type: 'hidden' };
    })
  );

  const current = state.players[state.turnIndex];
  const validMoves =
    state.phase === 'playing' &&
    state.subPhase === 'battle' &&
    mySide !== null &&
    current.side === mySide
      ? getAllGunjinValidMoves(state.board, mySide)
      : [];

  return {
    rules: state.rules,
    players: state.players,
    board,
    subPhase: state.subPhase,
    turnIndex: state.turnIndex,
    lastMove: state.lastMove,
    lastBattle: state.lastBattle,
    winnerId: state.winnerId,
    phase: state.phase,
    lastLog: state.lastLog,
    myId: playerId,
    mySide,
    validMoves,
    remainingCounts: countRemainingPieces(state.board),
  };
}
