/* global Chess, Chessboard */

/* ------------------------------------------------------------------ */
/* Board themes                                                        */
/* ------------------------------------------------------------------ */
const BOARD_THEMES = {
  'classic-green': { light: '#ebecd0', dark: '#779556' },
  'brown-wood':    { light: '#f0d9b5', dark: '#b58863' },
  'blue-marble':   { light: '#dee3e6', dark: '#8ca2ad' },
  'purple-haze':   { light: '#e8e0f0', dark: '#9c7bb8' },
  'slate-gray':    { light: '#dcdcdc', dark: '#7f7f7f' },
  'coral-reef':    { light: '#fce4d6', dark: '#d97b5b' },
  'walnut':        { light: '#e8d4b0', dark: '#8b5a2b' },
  'emerald':       { light: '#e0f0e0', dark: '#4a9d5f' },
  'midnight':      { light: '#c4c8d0', dark: '#4a5568' },
  'bubblegum':     { light: '#ffe4ec', dark: '#e672a0' },
};

const PIECE_URL =
  'https://chessboardjs.com/img/chesspieces/wikipedia/{piece}.png';

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */
let board = null;
let game  = new Chess();
let playerColor = 'w';
let engineElo = 1500;
let engineThinking = false;
let gameId = 0;            // bumps on new game / undo so stale replies are ignored
let resigned = null;       // 'w' or 'b' = the side that resigned
let flagged = null;        // side that ran out of time
let imported = null;       // set when reviewing a pasted PGN
let clock = { enabled: false, w: 0, b: 0, inc: 0, base: 0, last: 0 };
let finished = false;      // game over and review started
let results = [];          // per-ply review results
let viewPly = null;        // null = live position, else 0..n while reviewing
let openingName = null;
let currentTheme = 'classic-green';
let opts = { hints: true, last: true, eval: true, sound: true, live: true };

const CLASSES = {
  brilliant:  { label: 'Brilliant',  sym: '!!', color: '#26c2a3' },
  great:      { label: 'Great move', sym: '!',  color: '#5b8bb9' },
  best:       { label: 'Best',       sym: '★',  color: '#81b64c', icon: '★' },
  excellent:  { label: 'Excellent',  sym: '',   color: '#96bc4b', icon: '👍' },
  good:       { label: 'Good',       sym: '',   color: '#a3b18a', icon: '✓' },
  book:       { label: 'Book',       sym: '',   color: '#a88865', icon: '📖' },
  inaccuracy: { label: 'Inaccuracy', sym: '?!', color: '#f7c631' },
  mistake:    { label: 'Mistake',    sym: '?',  color: '#e58f2a' },
  blunder:    { label: 'Blunder',    sym: '??', color: '#ca3431' },
};
const $ = (id) => document.getElementById(id);

const statusEl   = document.getElementById('status');
const movesEl    = document.getElementById('moves');
const thinkEl    = document.getElementById('thinking');
const evalFill   = document.getElementById('eval-fill');
const evalText   = document.getElementById('eval-text');

/* localStorage can throw (private mode, blocked storage) */
function storageGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* Theme picker                                                        */
/* ------------------------------------------------------------------ */
function buildThemeGrid() {
  const grid = document.getElementById('theme-grid');
  grid.innerHTML = '';

  Object.entries(BOARD_THEMES).forEach(([name, colors]) => {
    const swatch = document.createElement('div');
    swatch.className = 'theme-swatch';
    swatch.dataset.theme = name;
    swatch.title = name;
    swatch.innerHTML =
      `<div style="background:${colors.light}"></div>` +
      `<div style="background:${colors.dark}"></div>`;
    swatch.addEventListener('click', () => applyTheme(name));
    grid.appendChild(swatch);
  });
}

function applyTheme(name) {
  const theme = BOARD_THEMES[name];
  if (!theme) return;

  const boardEl = document.getElementById('myBoard');
  boardEl.style.setProperty('--sq-light', theme.light);
  boardEl.style.setProperty('--sq-dark', theme.dark);

  document.querySelectorAll('.theme-swatch').forEach(el => {
    el.classList.toggle('active', el.dataset.theme === name);
  });
  currentTheme = name;
  storageSet('pbudd-theme', name);
}

/* ------------------------------------------------------------------ */
/* Promotion dialog                                                    */
/* ------------------------------------------------------------------ */
const promoOverlay = document.getElementById('promo-overlay');
const promoPieces  = document.getElementById('promo-pieces');
let promoCallback = null;

function showPromotionDialog(color, callback) {
  promoCallback = callback;
  promoPieces.innerHTML = '';

  ['q', 'r', 'b', 'n'].forEach(piece => {
    const btn = document.createElement('div');
    btn.className = 'promo-piece';
    btn.innerHTML =
      `<img src="${PIECE_URL.replace('{piece}', color + piece.toUpperCase())}" alt="${piece}">`;
    btn.addEventListener('click', () => {
      const cb = promoCallback;
      hidePromotionDialog();
      if (cb) cb(piece);
    });
    promoPieces.appendChild(btn);
  });

  promoOverlay.classList.remove('hidden');
}

function hidePromotionDialog() {
  promoOverlay.classList.add('hidden');
  promoCallback = null;
}

promoOverlay.addEventListener('click', (e) => {
  if (e.target === promoOverlay) {
    hidePromotionDialog();
    board.position(game.fen());
  }
});

/* ------------------------------------------------------------------ */
/* Highlights & legal-move hints                                       */
/* ------------------------------------------------------------------ */
function squareEl(sq) {
  return document.querySelector(`#myBoard [data-square="${sq}"]`);
}

function clearLastMove() {
  document.querySelectorAll('#myBoard .highlight-last')
    .forEach(el => el.classList.remove('highlight-last'));
}

function highlightLastMove() {
  clearLastMove();
  if (!opts.last) return;
  const hist = game.history({ verbose: true });
  if (!hist.length) return;
  const last = hist[hist.length - 1];
  [last.from, last.to].forEach(sq => {
    const el = squareEl(sq);
    if (el) el.classList.add('highlight-last');
  });
}

function clearHints() {
  document.querySelectorAll('#myBoard .legal-hint, #myBoard .legal-capture')
    .forEach(el => el.classList.remove('legal-hint', 'legal-capture'));
}

function showHints(square) {
  clearHints();
  if (!opts.hints) return;
  game.moves({ square, verbose: true }).forEach(m => {
    const el = squareEl(m.to);
    if (el) el.classList.add(m.captured ? 'legal-capture' : 'legal-hint');
  });
}

/* ------------------------------------------------------------------ */
/* UI helpers                                                          */
/* ------------------------------------------------------------------ */
function setThinking(on) {
  engineThinking = on;
  thinkEl.classList.toggle('hidden', !on);
}

function updateStatus() {
  let text;
  const turn = game.turn() === 'w' ? 'White' : 'Black';

  if (imported) {
    text = 'Imported game — review mode.';
  } else if (flagged) {
    text = `${flagged === 'w' ? 'Black' : 'White'} wins on time.`;
  } else if (resigned) {
    text = `${resigned === 'w' ? 'White' : 'Black'} resigned.`;
  } else if (game.in_checkmate()) {
    const winner = game.turn() === 'w' ? 'Black' : 'White';
    text = `Checkmate — ${winner} wins.`;
  } else if (game.in_stalemate()) {
    text = 'Stalemate — draw.';
  } else if (game.in_threefold_repetition()) {
    text = 'Draw by threefold repetition.';
  } else if (game.insufficient_material()) {
    text = 'Draw by insufficient material.';
  } else if (game.in_draw()) {
    text = 'Draw (50-move rule).';
  } else if (game.in_check()) {
    text = `${turn} is in check.`;
  } else {
    text = `${turn} to move.`;
  }

  if (engineThinking && !resigned) text = `Pbudd (${engineElo}) is thinking…`;
  statusEl.textContent = text;
}

function badgeHtml(ply) {
  const r = results[ply];
  if (!r) return '';
  const c = CLASSES[r.cls];
  return c.sym ? `<i class="badge" style="color:${c.color}">${c.sym}</i>` : '';
}

function updateMoves() {
  const history = game.history();
  movesEl.innerHTML = '';
  const cell = (i) => history[i]
    ? `<span class="mv${viewPly === i + 1 ? ' sel' : ''}" data-ply="${i + 1}">${history[i]}${badgeHtml(i)}</span>` : '<span></span>';

  for (let i = 0; i < history.length; i += 2) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="move-num">${i / 2 + 1}.</span>${cell(i)}${cell(i + 1)}`;
    movesEl.appendChild(li);
  }
  movesEl.querySelectorAll('.mv').forEach(el =>
    el.addEventListener('click', () => { if (finished) selectPly(parseInt(el.dataset.ply, 10)); }));
  movesEl.scrollTop = movesEl.scrollHeight;
}

function showOpening() {
  $('opening').textContent = 'Opening: ' + (openingName || '—');
}

/* White-perspective evaluation: centipawns, plus optional mate-in-N */
function updateEval(cp, mate) {
  let pct, label;
  if (mate !== null && mate !== undefined) {
    pct = mate > 0 ? 100 : 0;
    label = (mate > 0 ? '+' : '-') + 'M' + Math.abs(mate);
  } else {
    const c = cp || 0;
    pct = 100 / (1 + Math.exp(-c / 400));     // squash to 0..100
    label = (c > 0 ? '+' : '') + (c / 100).toFixed(2);
  }
  evalFill.style.width = pct.toFixed(1) + '%';
  evalText.textContent = label;
}

function moveListUci() {
  return game.history({ verbose: true })
    .map(m => m.from + m.to + (m.promotion || ''));
}

/* ------------------------------------------------------------------ */
/* Player moves                                                        */
/* ------------------------------------------------------------------ */
function startEngineTurn(delay) {
  setThinking(true);
  updateStatus();
  const id = gameId;
  setTimeout(() => requestEngineMove(id), delay);
}

function afterPlayerMove() {
  pressClock(playerColor);
  sfxLast();
  clearMoveIcon();
  liveAnalyze();
  highlightLastMove();
  updateMoves();
  updateStatus();
  if (!isOver()) startEngineTurn(120);
  else handleGameEnd();
}

function isOver() { return game.game_over() || !!resigned || !!flagged || !!imported; }

function onDragStart(source, piece) {
  if (isOver() || engineThinking || viewPly !== null) return false;
  if (game.turn() !== playerColor) return false;
  if (piece[0] !== playerColor) return false;
  showHints(source);
  return true;
}

function onDrop(source, target) {
  clearHints();
  if (source === target) return 'snapback';

  const candidates = game
    .moves({ square: source, verbose: true })
    .filter(m => m.to === target);
  if (!candidates.length) return 'snapback';

  if (candidates.some(m => m.promotion)) {
    showPromotionDialog(playerColor, (choice) => {
      const move = game.move({ from: source, to: target, promotion: choice });
      board.position(game.fen(), true);
      if (move) afterPlayerMove();
    });
    return 'snapback';
  }

  const move = game.move({ from: source, to: target });
  if (move === null) return 'snapback';

  afterPlayerMove();
  return undefined;
}

function onSnapEnd() {
  board.position(game.fen());
}

/* ------------------------------------------------------------------ */
/* Backend call                                                        */
/* ------------------------------------------------------------------ */
function requestEngineMove(id) {
  if (id !== gameId) return;

  fetch('/get_move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fen: game.fen(),
      moves: moveListUci(),
      elo: engineElo,
      clock: clock.enabled ? { ms: clock[playerColor === 'w' ? 'b' : 'w'], inc: clock.inc * 1000 } : null,
    }),
  })
    .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
    .then(({ ok, data }) => {
      if (id !== gameId) return;          // new game / undo happened meanwhile
      setThinking(false);

      if (!ok || data.error) {
        const msg = (data && data.error) || 'unknown error';
        console.error('Pbudd error:', msg);
        statusEl.textContent = 'Pbudd error: ' + msg;
        return;
      }

      const applied = game.move({
        from: data.from,
        to: data.to,
        promotion: data.promotion || 'q',
      });

      if (!applied) {
        statusEl.textContent = 'Pbudd sent an illegal move.';
        return;
      }

      board.position(game.fen(), true);
      pressClock(playerColor === 'w' ? 'b' : 'w');
      sfxLast();
      clearMoveIcon();
      liveAnalyze();
      highlightLastMove();
      updateMoves();
      updateEval(data.eval, data.mate);
      if (data.opening) { openingName = data.opening; showOpening(); }
      updateStatus();
      if (isOver()) handleGameEnd();
    })
    .catch((err) => {
      if (id !== gameId) return;
      setThinking(false);
      console.error('Fetch failed:', err);
      statusEl.textContent = 'Could not reach Pbudd.';
    });
}

/* ------------------------------------------------------------------ */
/* Game controls                                                       */
/* ------------------------------------------------------------------ */
function newGame() {
  gameId++;
  resetReview();
  hidePromotionDialog();
  game = new Chess();
  playerColor = document.getElementById('side').value;
  engineElo = parseInt(document.getElementById('elo').value, 10);
  setThinking(false);

  board.orientation(playerColor === 'w' ? 'white' : 'black');
  board.position('start');
  initClock();
  playSound('start');

  clearLastMove();
  clearHints();
  updateEval(0, null);
  updateStatus();
  updateMoves();
  showOpening();

  if (playerColor === 'b') startEngineTurn(400);
}

function undoMove() {
  if (imported) return toast('Undo is not available for imported games');
  if (clock.enabled) return toast('Undo is disabled in timed games');
  const plies = game.history().length;
  if (!plies) return;

  hidePromotionDialog();
  if (finished) resetReview();
  const engineToMove = game.turn() !== playerColor;

  if (engineToMove) {
    game.undo();                       // take back the player's move
  } else {
    if (plies < 2) return;             // only Pbudd's opening move exists
    game.undo();
    game.undo();
  }

  gameId++;                            // cancel any in-flight engine request
  setThinking(false);
  board.position(game.fen());
  highlightLastMove();
  clearHints();
  updateMoves();
  updateStatus();
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */
document.addEventListener('DOMContentLoaded', () => {
  board = Chessboard('myBoard', {
    draggable: true,
    position: 'start',
    pieceTheme: PIECE_URL,
    onDragStart: onDragStart,
    onDrop: onDrop,
    onSnapEnd: onSnapEnd,
  });

  buildThemeGrid();
  applyTheme(storageGet('pbudd-theme') || 'classic-green');

  initSettings();
  initImport();
  setInterval(tickClock, 100);
  document.getElementById('new-game').addEventListener('click', newGame);
  $('resign').addEventListener('click', resign);
  $('review-btn').addEventListener('click', () => {
    if (!game.history().length) return toast('Play some moves first');
    if (!isOver()) return toast('Finish or resign the game first');
    handleGameEnd(true);
  });
  $('nav-start').addEventListener('click', () => selectPly(0));
  $('nav-prev').addEventListener('click', () => selectPly(Math.max(0, (viewPly ?? results.length) - 1)));
  $('nav-next').addEventListener('click', () => selectPly(Math.min(game.history().length, (viewPly ?? 0) + 1)));
  $('nav-end').addEventListener('click', () => selectPly(game.history().length));
  $('png-copy').addEventListener('click', copyPng);
  $('png-save').addEventListener('click', savePng);
  $('pgn-copy').addEventListener('click', copyPgn);
  $('graph').addEventListener('click', graphClick);
  document.addEventListener('keydown', (e) => {
    if (!finished) return;
    if (e.key === 'ArrowLeft') $('nav-prev').click();
    if (e.key === 'ArrowRight') $('nav-next').click();
  });
  document.getElementById('undo').addEventListener('click', undoMove);
  document.getElementById('flip').addEventListener('click', () => { board.flip(); renderClocks(); setTimeout(() => { highlightLastMove(); if (finished) selectPly(viewPly ?? 0); }, 0); });

  document.getElementById('elo').addEventListener('change', () => {
    engineElo = parseInt(document.getElementById('elo').value, 10);
    updateStatus();
  });

  engineElo = parseInt(document.getElementById('elo').value, 10);
  updateEval(0, null);
  updateStatus();
  updateMoves();

  window.addEventListener('resize', () => { board.resize(); showMoveIcon(); });
});


/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */
function initSettings() {
  const panel = $('settings-panel');
  $('settings-btn').addEventListener('click', (e) => { e.stopPropagation(); panel.classList.toggle('hidden'); });
  document.addEventListener('click', (e) => {
    if (!panel.contains(e.target) && e.target !== $('settings-btn')) panel.classList.add('hidden');
  });
  const bind = (id, key, apply) => {
    const saved = storageGet('pbudd-' + key);
    if (saved !== null) opts[key] = saved === '1';
    $(id).checked = opts[key];
    $(id).addEventListener('change', () => {
      opts[key] = $(id).checked; storageSet('pbudd-' + key, opts[key] ? '1' : '0'); if (apply) apply();
    });
    if (apply) apply();
  };
  bind('opt-hints', 'hints');
  bind('opt-last', 'last', () => { highlightLastMove(); });
  bind('opt-sound', 'sound');
  bind('opt-live', 'live', () => { if (!opts.live) clearMoveIcon(); else showMoveIcon(); });
  bind('opt-eval', 'eval', () => { $('eval-panel').hidden = !opts.eval; });
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2200);
}

/* ------------------------------------------------------------------ */
/* Game end + review                                                   */
/* ------------------------------------------------------------------ */
function resultText() {
  if (imported) {
    return ({ '1-0': 'White wins', '0-1': 'Black wins', '1/2-1/2': 'Draw' })[imported.result] || 'Imported game';
  }
  if (flagged) return `${flagged === 'w' ? 'Black' : 'White'} wins on time`;
  if (resigned) return `${resigned === 'w' ? 'Black' : 'White'} wins by resignation`;
  if (game.in_checkmate()) return `${game.turn() === 'w' ? 'Black' : 'White'} wins by checkmate`;
  if (game.in_stalemate()) return 'Draw by stalemate';
  if (game.in_threefold_repetition()) return 'Draw by repetition';
  if (game.insufficient_material()) return 'Draw by insufficient material';
  if (game.in_draw()) return 'Draw (50-move rule)';
  return 'Game in progress';
}

function resign() {
  if (isOver() || !game.history().length) return;
  gameId++; setThinking(false);
  resigned = playerColor;
  updateStatus();
  handleGameEnd();
}

function resetReview() {
  finished = false; resigned = null; flagged = null; imported = null;
  if ($('live-text')) $('live-text').textContent = 'Make a move to see feedback.'; viewPly = null; results = []; openingName = null;
  $('review-panel').hidden = true;
  clearBest();
}

function handleGameEnd(manual) {
  if (finished) return;
  const n = game.history().length;
  finished = true;
  viewPly = null;
  results = Array.from({ length: n }, (_, i) => results[i] || null);   // keep live results
  if (!manual) playSound('end');
  $('review-panel').hidden = false;
  $('review-result').textContent = resultText() + (manual ? ' (review)' : '');
  $('review-opening').textContent = 'Opening: ' + (openingName || '—');
  $('summary').innerHTML = '';
  $('move-detail').textContent = 'Analyzing your game…';
  drawGraph();
  if (n) runAnalysis(gameId);
}

async function runAnalysis(id) {
  const uci = moveListUci();
  const n = uci.length, chunk = 4;
  for (let start = 0; start < n; start += chunk) {
    if (id !== gameId) return;
    if (results.slice(start, start + chunk).every(Boolean)) {   // already analyzed live
      $('progress').style.width = (100 * Math.min(n, start + chunk) / n) + '%';
      continue;
    }
    try {
      const res = await fetch('/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moves: uci, start, count: chunk }),
      });
      const data = await res.json();
      if (id !== gameId) return;
      if (!res.ok) throw new Error(data.error || 'analysis failed');
      data.results.forEach((r, k) => { results[start + k] = r; });
      if (data.opening) { openingName = data.opening; showOpening(); $('review-opening').textContent = 'Opening: ' + openingName; }
    } catch (err) {
      $('progress-text').textContent = 'Analysis error: ' + err.message;
      return;
    }
    const done = Math.min(n, start + chunk);
    $('progress').style.width = (100 * done / n) + '%';
    $('progress-text').textContent = `Analyzing… ${done}/${n} moves`;
    updateMoves(); drawGraph();
  }
  $('progress-text').textContent = 'Analysis complete.';
  $('move-detail').textContent = 'Select a move (or use ← →) to study it.';
  renderSummary();
  selectPly(game.history().length, true);
}

function winPct(cp, mate) {
  if (mate) return mate > 0 ? 100 : 0;
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1500, Math.min(1500, cp)))) - 1);
}

function accuracyFor(parity) {
  const xs = results.filter((r, i) => r && i % 2 === parity).map(r => r.acc);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function renderSummary() {
  const you = playerColor === 'w' ? 0 : 1;
  const cols = [you, 1 - you];
  const count = (parity, cls) => results.filter((r, i) => r && i % 2 === parity && r.cls === cls).length;
  const nYou = imported ? (playerColor === 'w' ? imported.white : imported.black) : 'You';
  const nOpp = imported ? (playerColor === 'w' ? imported.black : imported.white) : 'Pbudd';
  let h = `<tr><th></th><th>${nYou}</th><th>${nOpp}</th></tr>`;
  const acc = cols.map(p => { const a = accuracyFor(p); return a === null ? '—' : a.toFixed(1) + '%'; });
  h += `<tr><td><b>Accuracy</b></td><td><b>${acc[0]}</b></td><td><b>${acc[1]}</b></td></tr>`;
  Object.entries(CLASSES).forEach(([k, c]) => {
    h += `<tr><td style="color:${c.color}">${c.label}</td><td>${count(cols[0], k)}</td><td>${count(cols[1], k)}</td></tr>`;
  });
  $('summary').innerHTML = h;
}

function graphPoints() {
  const pts = [50];
  results.forEach(r => pts.push(r ? winPct(r.eval, r.mate) : (pts[pts.length - 1])));
  return pts;
}

function drawGraph() {
  const cv = $('graph'), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  g.clearRect(0, 0, W, H);
  g.fillStyle = '#1a1918'; g.fillRect(0, 0, W, H);
  const pts = graphPoints(), n = Math.max(1, pts.length - 1);
  g.fillStyle = '#e8e6e3';
  g.beginPath(); g.moveTo(0, H);
  pts.forEach((p, i) => g.lineTo(W * i / n, H - H * p / 100));
  g.lineTo(W, H); g.closePath(); g.fill();
  g.strokeStyle = '#666'; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
  if (viewPly !== null) {
    g.strokeStyle = '#81b64c'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(W * viewPly / n, 0); g.lineTo(W * viewPly / n, H); g.stroke(); g.lineWidth = 1;
  }
}

function graphClick(e) {
  if (!finished) return;
  const r = $('graph').getBoundingClientRect();
  const n = game.history().length;
  selectPly(Math.max(0, Math.min(n, Math.round(n * (e.clientX - r.left) / r.width))));
}

function clearMoveIcon() {
  document.querySelectorAll('#myBoard .mv-icon').forEach(el => el.remove());
}

/* chess.com-style badge on the destination square of the move being reviewed */
function showMoveIcon() {
  clearMoveIcon();
  const ply = finished ? viewPly : game.history().length;
  if (!ply || ply < 1) return;
  if (!finished && (!opts.live || viewPly !== null)) return;
  const r = results[ply - 1];
  if (!r) return;
  const el = squareEl(r.uci.slice(2, 4));
  if (!el) return;
  const c = CLASSES[r.cls];
  const sq = el.offsetWidth || 60;
  const b = document.createElement('div');
  b.className = 'mv-icon';
  b.textContent = c.icon || c.sym;
  b.title = c.label;
  b.style.cssText = `background:${c.color};width:${sq * 0.36}px;height:${sq * 0.36}px;font-size:${sq * 0.2}px`;
  el.appendChild(b);
}

function clearBest() {
  document.querySelectorAll('#myBoard .highlight-best').forEach(el => el.classList.remove('highlight-best'));
  clearMoveIcon();
}

function fenAt(k) {
  const c = new Chess();
  game.history({ verbose: true }).slice(0, k).forEach(m => c.move(m));
  return c.fen();
}

function fmtEval(r) {
  if (r.mate) return (r.mate > 0 ? '+M' : '-M') + Math.abs(r.mate);
  return (r.eval > 0 ? '+' : '') + (r.eval / 100).toFixed(2);
}

function selectPly(k, silent) {
  if (!finished) return;
  const n = game.history().length;
  viewPly = Math.max(0, Math.min(n, k));
  board.position(fenAt(viewPly), false);
  clearLastMove(); clearBest();
  const hist = game.history({ verbose: true });
  if (viewPly > 0 && opts.last) {
    [hist[viewPly - 1].from, hist[viewPly - 1].to].forEach(sq => { const el = squareEl(sq); if (el) el.classList.add('highlight-last'); });
  }
  const r = viewPly > 0 ? results[viewPly - 1] : null;
  const d = $('move-detail');
  if (!r) {
    d.textContent = viewPly === 0 ? 'Starting position.' : 'Still analyzing this move…';
  } else {
    const c = CLASSES[r.cls];
    const who = (viewPly - 1) % 2 === 0 ? 'White' : 'Black';
    let txt = `<b>${Math.ceil(viewPly / 2)}${who === 'White' ? '.' : '...'} ${r.san}</b> ` +
      `<span style="color:${c.color};font-weight:700">${c.label}${c.sym ? ' ' + c.sym : ''}</span><br>Eval: ${fmtEval(r)}`;
    if (['inaccuracy', 'mistake', 'blunder'].includes(r.cls)) {
      txt += `<br>Best was <b>${r.best_san}</b> (win chance −${r.loss}%)`;
      [r.best_uci.slice(0, 2), r.best_uci.slice(2, 4)].forEach(sq => { const el = squareEl(sq); if (el) el.classList.add('highlight-best'); });
    } else if (r.cls === 'book' && r.opening) {
      txt += `<br>${r.opening}`;
    }
    d.innerHTML = txt;
  }
  if (r && r.opening && r.cls === 'book') $('review-opening').textContent = 'Opening: ' + (openingName || r.opening);
  document.querySelectorAll('#moves .mv').forEach(el => el.classList.toggle('sel', +el.dataset.ply === viewPly));
  drawGraph();
  showMoveIcon();
  if (!silent && viewPly > 0) playSound(soundFor(new Chess(fenAt(viewPly)), hist[viewPly - 1]));
}

/* ------------------------------------------------------------------ */
/* PNG / PGN export                                                    */
/* ------------------------------------------------------------------ */
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

function renderGameCanvas() {
  const W = 1200, H = 780, S = 640, X0 = 30, Y0 = 110, sq = S / 8;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#302e2b'; g.fillRect(0, 0, W, H);

  const hist = game.history({ verbose: true });
  const k = viewPly === null ? hist.length : viewPly;
  const c = new Chess(); hist.slice(0, k).forEach(m => c.move(m));
  const th = BOARD_THEMES[currentTheme] || BOARD_THEMES['classic-green'];
  const flipped = playerColor === 'b';
  const last = k > 0 ? hist[k - 1] : null;

  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const file = flipped ? 7 - f : f, rank = flipped ? r : 7 - r;
    const name = 'abcdefgh'[file] + (rank + 1);
    const x = X0 + f * sq, y = Y0 + r * sq;
    g.fillStyle = (file + rank) % 2 === 0 ? th.dark : th.light; g.fillRect(x, y, sq, sq);
    if (last && (name === last.from || name === last.to)) { g.fillStyle = 'rgba(255,221,51,.4)'; g.fillRect(x, y, sq, sq); }
    const p = c.get(name);
    if (p) {
      g.font = `${sq * 0.82}px "Segoe UI Symbol","Apple Symbols","Noto Sans Symbols 2","DejaVu Sans",serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const ch = GLYPH[p.type] + '\uFE0E';
      g.lineWidth = 3; g.strokeStyle = p.color === 'w' ? '#222' : '#eee';
      g.strokeText(ch, x + sq / 2, y + sq / 2 + sq * 0.04);
      g.fillStyle = p.color === 'w' ? '#fff' : '#111';
      g.fillText(ch, x + sq / 2, y + sq / 2 + sq * 0.04);
    }
    if (last && name === last.to && k > 0 && results[k - 1]) {
      const cl = CLASSES[results[k - 1].cls], rr = sq * 0.17;
      g.beginPath(); g.arc(x + sq - rr - 2, y + rr + 2, rr, 0, Math.PI * 2);
      g.fillStyle = cl.color; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
      g.fillStyle = '#fff'; g.font = `bold ${rr * 1.1}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(cl.sym || (cl.icon === '👍' ? '+' : cl.icon === '📖' ? 'B' : cl.icon), x + sq - rr - 2, y + rr + 3);
    }
    g.font = '11px sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillStyle = (file + rank) % 2 === 0 ? th.light : th.dark;
    if (f === 0) g.fillText(String(rank + 1), x + 3, y + 3);
    g.textAlign = 'right'; g.textBaseline = 'bottom';
    if (r === 7) g.fillText('abcdefgh'[file], x + sq - 3, y + sq - 3);
  }

  const wName = imported ? imported.white : (playerColor === 'w' ? 'You' : `Pbudd (${engineElo})`);
  const bName = imported ? imported.black : (playerColor === 'b' ? 'You' : `Pbudd (${engineElo})`);
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.fillStyle = '#fff'; g.font = 'bold 30px sans-serif'; g.fillText(`${wName}  vs  ${bName}`, X0, 48);
  g.fillStyle = '#b9b6b2'; g.font = '17px sans-serif';
  g.fillText(`${resultText()}  •  ${new Date().toISOString().slice(0, 10)}`, X0, 76);
  g.fillText(`Opening: ${openingName || '—'}`, X0, 98);

  const RX = 700;
  const aw = accuracyFor(0), ab = accuracyFor(1);
  g.fillStyle = '#fff'; g.font = 'bold 20px sans-serif';
  g.fillText(aw === null ? 'Moves' : `Accuracy   White ${aw.toFixed(1)}%   Black ${ab === null ? '—' : ab.toFixed(1) + '%'}`, RX, Y0 + 12);
  g.font = '15px ui-monospace, Menlo, Consolas, monospace';
  const rowH = 20, perCol = 30, colW = 250;
  const san = game.history();
  for (let i = 0; i < san.length; i += 2) {
    const row = i / 2, col = Math.floor(row / perCol);
    if (col > 1) break;
    const x = RX + col * colW, y = Y0 + 44 + (row % perCol) * rowH;
    const lab = (idx) => {
      if (!san[idx]) return '';
      const r = results[idx]; const sy = r && CLASSES[r.cls].sym && r.cls !== 'best' ? CLASSES[r.cls].sym : '';
      return san[idx] + sy;
    };
    g.fillStyle = '#8b8885'; g.fillText(`${row + 1}.`, x, y);
    g.fillStyle = '#e8e6e3'; g.fillText(lab(i), x + 38, y);
    g.fillText(lab(i + 1), x + 138, y);
  }
  g.fillStyle = '#6b6865'; g.font = '13px sans-serif'; g.textAlign = 'right';
  g.fillText('Pbudd', W - 24, H - 16);
  return cv;
}

function savePng() {
  renderGameCanvas().toBlob(blob => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pbudd-game-${new Date().toISOString().slice(0, 10)}.png`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, 'image/png');
}

function copyPng() {
  renderGameCanvas().toBlob(async blob => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast('PNG copied to clipboard');
    } catch (e) {
      toast('Clipboard blocked — saving the PNG instead');
      savePng();
    }
  }, 'image/png');
}

function copyPgn() {
  const wName = playerColor === 'w' ? 'You' : `Pbudd ${engineElo}`;
  const bName = playerColor === 'b' ? 'You' : `Pbudd ${engineElo}`;
  const res = resigned ? (resigned === 'w' ? '0-1' : '1-0')
    : game.in_checkmate() ? (game.turn() === 'w' ? '0-1' : '1-0') : (game.game_over() ? '1/2-1/2' : '*');
  const tres = flagged ? (flagged === 'w' ? '0-1' : '1-0') : res;
  if (clock.enabled) game.header('TimeControl', `${clock.base}+${clock.inc}`);
  game.header('Event', 'Pbudd game', 'White', wName, 'Black', bName, 'Result', tres,
    'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'), 'Opening', openingName || '?');
  const pgn = game.pgn();
  (navigator.clipboard ? navigator.clipboard.writeText(pgn) : Promise.reject())
    .then(() => toast('PGN copied'), () => toast('Could not copy PGN'));
}


/* ------------------------------------------------------------------ */
/* Clocks                                                              */
/* ------------------------------------------------------------------ */
function initClock() {
  const v = $('time').value;
  if (v === 'none') { clock.enabled = false; }
  else {
    const [base, inc] = v.split('+').map(Number);
    clock = { enabled: true, base, inc, w: base * 1000, b: base * 1000, last: performance.now() };
  }
  renderClocks();
}

function fmtClock(ms) {
  ms = Math.max(0, ms);
  const t = Math.ceil(ms / 100) / 10, m = Math.floor(t / 60), sec = t - m * 60;
  return ms < 20000 ? `${m}:${sec.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(sec)).padStart(2, '0')}`;
}

function renderClocks() {
  const top = $('clock-top'), bot = $('clock-bottom');
  top.hidden = bot.hidden = !clock.enabled;
  if (!clock.enabled || !board) return;
  const bottomColor = board.orientation() === 'white' ? 'w' : 'b';
  const topColor = bottomColor === 'w' ? 'b' : 'w';
  const label = (c) => (c === playerColor ? 'You' : `Pbudd (${engineElo})`);
  const running = clockRunning();
  [[top, topColor], [bot, bottomColor]].forEach(([el, c]) => {
    el.querySelector('.who').textContent = label(c);
    el.querySelector('.time').textContent = fmtClock(clock[c]);
    el.classList.toggle('active', running && game.turn() === c);
    el.classList.toggle('low', clock[c] < 10000);
  });
}

function clockRunning() {
  return clock.enabled && !isOver() && game.history().length >= 2 && viewPly === null;
}

function tickClock() {
  if (!clock.enabled) return;
  const now = performance.now(), dt = now - clock.last;
  clock.last = now;
  if (clockRunning()) {
    const side = game.turn();
    clock[side] -= dt;
    if (clock[side] <= 0) {
      clock[side] = 0;
      flagged = side;
      gameId++; setThinking(false);
      updateStatus();
      handleGameEnd();
    }
  }
  renderClocks();
}

/* call right after `color` has made a move */
function pressClock(color) {
  if (!clock.enabled) return;
  clock.last = performance.now();
  if (game.history().length >= 3) clock[color] += clock.inc * 1000;
  renderClocks();
}


/* ------------------------------------------------------------------ */
/* Sound effects (synthesised with WebAudio - no files needed)         */
/* ------------------------------------------------------------------ */
let audioCtx = null;
function actx() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; }
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function noiseBurst(t0, dur, vol, freq) {
  const c = actx(); if (!c) return;
  const n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.1;
  const g = c.createGain(); g.gain.value = vol;
  src.connect(f); f.connect(g); g.connect(c.destination); src.start(t0);
}

function tone(freq, t0, dur, vol, type) {
  const c = actx(); if (!c) return;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(c.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}

function playSound(kind) {
  if (!opts.sound) return;
  const c = actx(); if (!c) return;
  const t = c.currentTime;
  const step = (at, capture) => {
    if (capture) { noiseBurst(at, 0.13, 1.4, 1100); tone(110, at, 0.15, 0.35, 'triangle'); }
    else { noiseBurst(at, 0.07, 1.0, 1800); tone(190, at, 0.08, 0.25, 'sine'); }
  };
  switch (kind) {
    case 'capture': step(t, true); break;
    case 'castle':  step(t, false); step(t + 0.12, false); break;
    case 'check':   step(t, false); tone(880, t + 0.06, 0.18, 0.12, 'square'); break;
    case 'promote': step(t, false); [523, 659, 784].forEach((f, i) => tone(f, t + 0.05 + i * 0.07, 0.15, 0.12, 'triangle')); break;
    case 'start':   tone(392, t, 0.12, 0.15, 'triangle'); tone(523, t + 0.1, 0.18, 0.15, 'triangle'); break;
    case 'end':     [523, 659, 784].forEach(f => tone(f, t, 0.7, 0.13, 'triangle')); tone(392, t, 0.7, 0.1, 'sine'); break;
    default:        step(t, false);
  }
}

function soundFor(g, m) {
  if (g.in_check()) return 'check';
  if (m.flags.includes('p')) return 'promote';
  if (m.flags.includes('k') || m.flags.includes('q')) return 'castle';
  if (m.flags.includes('c') || m.flags.includes('e')) return 'capture';
  return 'move';
}

function sfxLast() {
  const h = game.history({ verbose: true });
  if (h.length) playSound(soundFor(game, h[h.length - 1]));
}

/* ------------------------------------------------------------------ */
/* Import a PGN from another game                                      */
/* ------------------------------------------------------------------ */
function openImport(text) {
  if (typeof text === 'string') $('pgn-text').value = text;
  $('import-overlay').classList.remove('hidden');
  $('pgn-text').focus();
}
function closeImport() { $('import-overlay').classList.add('hidden'); }

function importPgn(text, side) {
  const g = new Chess();
  if (!g.load_pgn(text.trim(), { sloppy: true })) return toast('Could not read that PGN');
  const hist = g.history();
  if (!hist.length) return toast('No moves found in that PGN');
  const hd = g.header();
  if (hd.FEN || hd.SetUp === '1') return toast('Games from custom start positions are not supported');
  if (hist.length > 300) return toast('That game is too long to review (max 300 moves)');

  gameId++; setThinking(false); hidePromotionDialog(); resetReview();
  game = g; playerColor = side; clock.enabled = false; renderClocks();
  imported = { white: hd.White || 'White', black: hd.Black || 'Black', result: hd.Result || '*' };
  board.orientation(side === 'w' ? 'white' : 'black');
  board.position(game.fen());
  clearLastMove(); clearHints(); updateEval(0, null);
  updateMoves(); updateStatus(); showOpening();
  closeImport();
  handleGameEnd(true);
  toast(`Loaded ${hist.length} moves — analyzing…`);
}

function initImport() {
  $('import-btn').addEventListener('click', () => openImport());
  $('import-cancel').addEventListener('click', closeImport);
  $('import-overlay').addEventListener('click', (e) => { if (e.target === $('import-overlay')) closeImport(); });
  $('import-go').addEventListener('click', () => importPgn($('pgn-text').value, $('import-side').value));
  $('pgn-file').addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    const r = new FileReader(); r.onload = () => { $('pgn-text').value = r.result; }; r.readAsText(f);
  });
  // Pasting PGN text anywhere on the page opens the importer
  document.addEventListener('paste', (e) => {
    if (['TEXTAREA', 'INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
    const t = (e.clipboardData || window.clipboardData).getData('text');
    if (t && t.length > 8 && /\b1\.\s*\S+/.test(t)) { e.preventDefault(); openImport(t); }
  });
}


/* ------------------------------------------------------------------ */
/* Live analysis: classify every move as soon as it is played          */
/* ------------------------------------------------------------------ */
function describeMove(r, ply) {
  const c = CLASSES[r.cls], white = (ply - 1) % 2 === 0;
  let t = `<b>${Math.ceil(ply / 2)}${white ? '.' : '...'} ${r.san}</b> ` +
    `<span style="color:${c.color};font-weight:700">${c.label}${c.sym ? ' ' + c.sym : ''}</span><br>Eval: ${fmtEval(r)}`;
  if (['inaccuracy', 'mistake', 'blunder'].includes(r.cls)) t += `<br>Best was <b>${r.best_san}</b> (win chance −${r.loss}%)`;
  else if (r.cls === 'book' && r.opening) t += `<br>${r.opening}`;
  return t;
}

async function liveAnalyze() {
  if (!opts.live || imported || clock.enabled || isOver()) return;
  const uci = moveListUci(), idx = uci.length - 1, id = gameId;
  if (idx < 0) return;
  try {
    const res = await fetch('/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ moves: uci, start: idx, count: 1 }),
    });
    const data = await res.json();
    if (!res.ok || id !== gameId) return;
    while (results.length < idx) results.push(null);
    results[idx] = data.results[0];
    updateMoves();
    if (data.opening) { openingName = data.opening; showOpening(); }
    if (idx === game.history().length - 1 && !finished) {
      showMoveIcon();
      $('live-text').innerHTML = describeMove(results[idx], idx + 1);
      updateEval(results[idx].eval, results[idx].mate);
    }
  } catch (e) { /* analysis is best-effort */ }
}
