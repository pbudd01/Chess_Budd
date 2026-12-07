/* global Chess, Chessboard, ROOM_CODE */
const CODE = ROOM_CODE;
const $ = (id) => document.getElementById(id);
const PIECE_URL = 'https://chessboardjs.com/img/chesspieces/wikipedia/{piece}.png';
const THEMES = {
  'classic-green': ['#ebecd0', '#779556'], 'brown-wood': ['#f0d9b5', '#b58863'], 'blue-marble': ['#dee3e6', '#8ca2ad'],
  'purple-haze': ['#e8e0f0', '#9c7bb8'], 'slate-gray': ['#dcdcdc', '#7f7f7f'], 'coral-reef': ['#fce4d6', '#d97b5b'],
  'walnut': ['#e8d4b0', '#8b5a2b'], 'emerald': ['#e0f0e0', '#4a9d5f'], 'midnight': ['#c4c8d0', '#4a5568'], 'bubblegum': ['#ffe4ec', '#e672a0'],
};
const CLASSES = {
  brilliant: { label: 'Brilliant', sym: '!!', color: '#26c2a3' }, great: { label: 'Great move', sym: '!', color: '#5b8bb9' },
  best: { label: 'Best', sym: '★', color: '#81b64c', icon: '★' }, excellent: { label: 'Excellent', sym: '', color: '#96bc4b', icon: '👍' },
  good: { label: 'Good', sym: '', color: '#a3b18a', icon: '✓' }, book: { label: 'Book', sym: '', color: '#a88865', icon: '📖' },
  inaccuracy: { label: 'Inaccuracy', sym: '?!', color: '#f7c631' }, mistake: { label: 'Mistake', sym: '?', color: '#e58f2a' },
  blunder: { label: 'Blunder', sym: '??', color: '#ca3431' },
};

let token = null, you = 's', version = -1, st = null, game = new Chess(), board = null;
let results = [], viewPly = null, orientedAs = null, clk = null, lastChat = 0, sound = true, coach = true;

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
};

function api(path, body) {
  return fetch(`/api/room/${CODE}/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, ...body }),
  }).then(r => r.json().then(j => ({ ok: r.ok, j })));
}
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2400);
}
const uciList = () => game.history({ verbose: true }).map(m => m.from + m.to + (m.promotion || ''));
const toMove = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
function fenAt(k) { const c = new Chess(); game.history({ verbose: true }).slice(0, k).forEach(m => c.move(m)); return c.fen(); }

/* ---------------- sound ---------------- */
let actx = null;
function tone(f, t0, d, v, type) {
  const o = actx.createOscillator(), g = actx.createGain(); o.type = type || 'sine'; o.frequency.value = f;
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(v, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
  o.connect(g); g.connect(actx.destination); o.start(t0); o.stop(t0 + d + 0.02);
}
function noise(t0, d, v, f) {
  const n = Math.floor(actx.sampleRate * d), b = actx.createBuffer(1, n, actx.sampleRate), a = b.getChannelData(0);
  for (let i = 0; i < n; i++) a[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  const s = actx.createBufferSource(); s.buffer = b; const bp = actx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f;
  const g = actx.createGain(); g.gain.value = v; s.connect(bp); bp.connect(g); g.connect(actx.destination); s.start(t0);
}
function play(kind) {
  if (!sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume();
    const t = actx.currentTime;
    if (kind === 'capture') { noise(t, 0.13, 1.4, 1100); tone(110, t, 0.15, 0.35, 'triangle'); }
    else if (kind === 'check') { noise(t, 0.07, 1, 1800); tone(880, t + 0.06, 0.18, 0.12, 'square'); }
    else if (kind === 'end') { [523, 659, 784].forEach(f => tone(f, t, 0.7, 0.13, 'triangle')); }
    else { noise(t, 0.07, 1, 1800); tone(190, t, 0.08, 0.25); }
  } catch (e) { /* ignore */ }
}
const soundFor = (g, m) => g.in_check() ? 'check' : (m.flags.includes('c') || m.flags.includes('e')) ? 'capture' : 'move';

/* ---------------- board ---------------- */
const sqEl = (s) => document.querySelector(`#myBoard [data-square="${s}"]`);
function clearMarks(cls) { document.querySelectorAll('#myBoard .' + cls).forEach(e => e.classList.remove(cls)); }
function highlightLast(ply) {
  clearMarks('highlight-last');
  const h = game.history({ verbose: true }); const m = h[(ply ?? h.length) - 1];
  if (m) [m.from, m.to].forEach(s => sqEl(s)?.classList.add('highlight-last'));
}
function showIcon(ply) {
  document.querySelectorAll('#myBoard .mv-icon').forEach(e => e.remove());
  const r = results[ply - 1]; if (!r || !$('opt-coach').checked) return;
  const el = sqEl(r.uci.slice(2, 4)); if (!el) return;
  const c = CLASSES[r.cls], sq = el.offsetWidth || 60, b = document.createElement('div');
  b.className = 'mv-icon'; b.textContent = c.icon || c.sym; b.title = c.label;
  b.style.cssText = `background:${c.color};width:${sq * 0.36}px;height:${sq * 0.36}px;font-size:${sq * 0.2}px`;
  el.appendChild(b);
}
function showHints(sq) {
  clearMarks('legal-hint'); clearMarks('legal-capture');
  game.moves({ square: sq, verbose: true }).forEach(m => sqEl(m.to)?.classList.add(m.captured ? 'legal-capture' : 'legal-hint'));
}
function applyTheme(n) {
  const t = THEMES[n] || THEMES['classic-green'], el = $('myBoard');
  el.style.setProperty('--sq-light', t[0]); el.style.setProperty('--sq-dark', t[1]); store.set('pbudd-theme', n);
}

const canMove = () => st && !st.result && st.players.w && st.players.b && you !== 's' && game.turn() === you && viewPly === null;

function onDragStart(src, piece) { if (!canMove() || piece[0] !== you) return false; showHints(src); return true; }
function onDrop(src, tgt) {
  clearMarks('legal-hint'); clearMarks('legal-capture');
  if (src === tgt) return 'snapback';
  const c = game.moves({ square: src, verbose: true }).filter(m => m.to === tgt);
  if (!c.length) return 'snapback';
  if (c.some(m => m.promotion)) { showPromo(you, (p) => submit({ from: src, to: tgt, promotion: p }, true)); return 'snapback'; }
  submit({ from: src, to: tgt }, false); return undefined;
}
function onSnapEnd() { if (viewPly === null) board.position(game.fen()); }

function showPromo(color, cb) {
  const box = $('promo-pieces'); box.innerHTML = '';
  ['q', 'r', 'b', 'n'].forEach(p => {
    const d = document.createElement('div'); d.className = 'promo-piece';
    d.innerHTML = `<img src="${PIECE_URL.replace('{piece}', color + p.toUpperCase())}" alt="${p}">`;
    d.onclick = () => { $('promo-overlay').classList.add('hidden'); cb(p); }; box.appendChild(d);
  });
  $('promo-overlay').classList.remove('hidden');
}

async function submit(m, animate) {
  const mv = game.move(m); if (!mv) { board.position(game.fen()); return; }
  if (animate) board.position(game.fen(), true);
  afterMove(mv);
  const r = await api('move', { uci: m.from + m.to + (m.promotion || '') });
  if (!r.ok) { toast(r.j.error || 'Move rejected'); version = -1; }
  else { version = r.j.version; applyState(r.j); }
}

/* a move was added to the local game (mine, or the opponent's) */
function afterMove(mv) {
  highlightLast(); renderMoves(); play(soundFor(game, mv));
  document.querySelectorAll('#myBoard .mv-icon').forEach(e => e.remove());
  if (coach && !(st && st.result)) analyzePly(game.history().length - 1);
}

/* ---------------- live analysis ---------------- */
function fmtEval(r) { return r.mate ? (r.mate > 0 ? '+M' : '-M') + Math.abs(r.mate) : (r.eval > 0 ? '+' : '') + (r.eval / 100).toFixed(2); }
function updateEval(r) {
  const p = r.mate ? (r.mate > 0 ? 100 : 0) : 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1500, Math.min(1500, r.eval)))) - 1);
  $('eval-fill').style.width = p + '%'; $('eval-text').textContent = fmtEval(r);
}
function describe(r, ply) {
  const c = CLASSES[r.cls], who = (ply - 1) % 2 === 0 ? 'White' : 'Black';
  let t = `<b>${Math.ceil(ply / 2)}${who === 'White' ? '.' : '...'} ${r.san}</b> <span style="color:${c.color};font-weight:700">${c.label}${c.sym ? ' ' + c.sym : ''}</span><br>Eval: ${fmtEval(r)}`;
  if (['inaccuracy', 'mistake', 'blunder'].includes(r.cls)) t += `<br>Best was <b>${r.best_san}</b> (win chance −${r.loss}%)`;
  else if (r.cls === 'book' && r.opening) t += `<br>${r.opening}`;
  return t;
}
async function analyzePly(idx) {
  const list = uciList(), key = list.slice(0, idx + 1).join(' ');
  try {
    const res = await fetch('/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ moves: list, start: idx, count: 1 }) });
    const j = await res.json(); if (!res.ok) return;
    if (uciList().slice(0, idx + 1).join(' ') !== key) return;
    while (results.length < idx) results.push(null);
    results[idx] = j.results[0]; renderMoves();
    if (j.opening) $('opening').textContent = 'Opening: ' + j.opening;
    if (idx === game.history().length - 1 && viewPly === null) {
      showIcon(idx + 1); $('live-text').innerHTML = describe(results[idx], idx + 1); updateEval(results[idx]);
    }
  } catch (e) { /* ignore */ }
}

/* ---------------- moves list + browsing ---------------- */
function renderMoves() {
  const h = game.history(), ol = $('moves'); ol.innerHTML = '';
  const cell = (i) => {
    if (!h[i]) return '<span></span>';
    const r = results[i], c = r && CLASSES[r.cls], b = c && c.sym ? `<i class="badge" style="color:${c.color}">${c.sym}</i>` : '';
    return `<span class="mv${viewPly === i + 1 ? ' sel' : ''}" data-ply="${i + 1}">${h[i]}${b}</span>`;
  };
  for (let i = 0; i < h.length; i += 2) {
    const li = document.createElement('li'); li.innerHTML = `<span class="move-num">${i / 2 + 1}.</span>${cell(i)}${cell(i + 1)}`; ol.appendChild(li);
  }
  ol.querySelectorAll('.mv').forEach(e => e.onclick = () => goto(+e.dataset.ply));
  ol.scrollTop = ol.scrollHeight;
}
function goto(k) {
  const n = game.history().length;
  if (k >= n) { viewPly = null; board.position(game.fen()); highlightLast(); showIcon(n); }
  else {
    viewPly = Math.max(0, k); board.position(fenAt(viewPly)); highlightLast(viewPly); showIcon(viewPly);
    const r = results[viewPly - 1]; if (r) $('live-text').innerHTML = describe(r, viewPly);
  }
  renderMoves();
}

/* ---------------- state sync ---------------- */
function resultText(r) {
  if (r.result === '1/2-1/2') return `Draw by ${r.reason}`;
  return `${r.result === '1-0' ? 'White' : 'Black'} wins by ${r.reason}`;
}
function syncMoves(list) {
  const local = uciList();
  if (!(local.length <= list.length && local.every((u, i) => u === list[i]))) {
    game = new Chess(); results = []; viewPly = null; list.forEach(u => game.move(toMove(u)));
    board.position(game.fen(), false); highlightLast(); renderMoves(); return;
  }
  const fresh = list.slice(local.length);
  fresh.forEach(u => { const m = game.move(toMove(u)); if (m) afterMove(m); });
  if (fresh.length && viewPly === null) board.position(game.fen(), true);
}
function applyState(s) {
  const first = st === null;
  st = s; you = s.you;
  if (orientedAs !== you) { orientedAs = you; board.orientation(you === 'b' ? 'black' : 'white'); }
  const hadResult = !!(window._hadResult);
  syncMoves(s.moves);
  clk = { ...s.clock, turn: s.turn, at: performance.now() };

  const nm = (c) => s.players[c] || (c === 'w' ? 'White' : 'Black') + ' (waiting…)';
  let text;
  if (s.result) text = resultText(s.result);
  else if (!s.players.w || !s.players.b) text = 'Waiting for your friend — share the invite link.';
  else text = `${s.turn === 'w' ? 'White' : 'Black'} to move` + (you === s.turn ? ' — your turn' : '');
  $('status').textContent = text;
  document.title = `Pbudd — ${nm('w')} vs ${nm('b')}`;

  const player = you !== 's';
  $('draw-box').hidden = !(player && !s.result && s.draw_offer && s.draw_offer !== you);
  $('btn-resign').disabled = !(player && !s.result && s.moves.length);
  $('btn-draw').disabled = !(player && !s.result && s.moves.length && s.draw_offer !== you);
  $('btn-draw').textContent = s.draw_offer === you ? 'Draw offered…' : 'Offer draw';
  $('btn-rematch').disabled = !(player && s.result);
  $('btn-rematch').textContent = s.rematch_offer && s.rematch_offer !== you ? 'Accept rematch' : s.rematch_offer === you ? 'Rematch offered…' : 'Rematch';
  $('review-panel').hidden = !s.result;
  if (s.result && !window._hadResult) { window._hadResult = true; play('end'); }
  if (!s.result) window._hadResult = false;
  renderClocks(); renderChat(s.chat);
}
function renderChat(msgs) {
  if (msgs.length === lastChat) return;
  const box = $('chat-log'); box.innerHTML = '';
  msgs.forEach(m => {
    const d = document.createElement('div'); d.className = 'msg';
    const b = document.createElement('b'); b.textContent = m.name + ':'; b.style.color = m.c === 'w' ? '#fff' : m.c === 'b' ? '#9fb3c8' : '#8b8885';
    d.appendChild(b); d.appendChild(document.createTextNode(m.text)); box.appendChild(d);
  });
  lastChat = msgs.length; box.scrollTop = box.scrollHeight;
}

/* ---------------- clocks ---------------- */
function fmtClock(ms) {
  ms = Math.max(0, ms); const t = Math.ceil(ms / 100) / 10, m = Math.floor(t / 60), s = t - m * 60;
  return ms < 20000 ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
}
function renderClocks() {
  if (!st) return;
  const bottom = board.orientation() === 'white' ? 'w' : 'b', top = bottom === 'w' ? 'b' : 'w';
  [[$('clock-top'), top], [$('clock-bottom'), bottom]].forEach(([el, c]) => {
    const name = st.players[c] || (c === 'w' ? 'White' : 'Black') + ' (waiting…)';
    el.querySelector('.who').textContent = name + (c === you ? ' (you)' : '');
    let ms = clk ? clk[c] : 0;
    if (clk && clk.enabled && clk.running && clk.turn === c) ms -= performance.now() - clk.at;
    el.querySelector('.time').textContent = clk && clk.enabled ? fmtClock(ms) : '';
    el.classList.toggle('active', !st.result && st.moves.length > 0 && st.turn === c);
    el.classList.toggle('low', !!(clk && clk.enabled) && ms < 10000);
  });
}

/* ---------------- polling ---------------- */
async function poll() {
  try {
    const r = await fetch(`/api/room/${CODE}/state?token=${encodeURIComponent(token)}&v=${version}`);
    if (r.status === 404) { $('status').textContent = 'This room no longer exists.'; return; }
    const j = await r.json();
    if (j.unchanged) { if (clk && j.clock) Object.assign(clk, j.clock, { at: performance.now() }); }
    else { version = j.version; applyState(j); }
  } catch (e) { /* network hiccup: retry */ }
  setTimeout(poll, 700);
}

/* ---------------- review ---------------- */
async function runReview() {
  const list = uciList(), n = list.length; $('btn-review').disabled = true;
  while (results.length < n) results.push(null);
  for (let s = 0; s < n; s += 4) {
    if (results.slice(s, s + 4).every(Boolean)) continue;
    const r = await fetch('/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ moves: list, start: s, count: 4 }) });
    const j = await r.json(); if (!r.ok) { $('progress-text').textContent = j.error || 'Analysis failed'; break; }
    j.results.forEach((x, k) => { results[s + k] = x; });
    $('progress').style.width = (100 * Math.min(n, s + 4) / n) + '%'; $('progress-text').textContent = `Analyzing… ${Math.min(n, s + 4)}/${n}`;
    renderMoves();
  }
  $('progress-text').textContent = 'Analysis complete — click any move to study it.'; $('btn-review').disabled = false;
  const acc = (p) => { const x = results.filter((r, i) => r && i % 2 === p).map(r => r.acc); return x.length ? (x.reduce((a, b) => a + b, 0) / x.length).toFixed(1) + '%' : '—'; };
  const cnt = (p, k) => results.filter((r, i) => r && i % 2 === p && r.cls === k).length;
  const nm = (c) => (st.players[c] || c).slice(0, 12);
  let h = `<tr><th></th><th>${nm('w')}</th><th>${nm('b')}</th></tr><tr><td><b>Accuracy</b></td><td><b>${acc(0)}</b></td><td><b>${acc(1)}</b></td></tr>`;
  Object.entries(CLASSES).forEach(([k, c]) => { h += `<tr><td style="color:${c.color}">${c.label}</td><td>${cnt(0, k)}</td><td>${cnt(1, k)}</td></tr>`; });
  $('summary').innerHTML = h; goto(0);
}
function copyPgn() {
  const g = new Chess(); game.history({ verbose: true }).forEach(m => g.move(m));
  g.header('Event', 'Pbudd friends game', 'White', st.players.w || '?', 'Black', st.players.b || '?',
    'Result', st.result ? st.result.result : '*', 'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  navigator.clipboard.writeText(g.pgn()).then(() => toast('PGN copied'), () => toast('Could not copy'));
}

/* ---------------- boot ---------------- */
async function boot() {
  token = store.get('pbudd-token-' + CODE);
  let name = store.get('pbudd-name');
  if (!name) { name = (prompt('Your name for this game?') || 'Guest').slice(0, 20); store.set('pbudd-name', name); }
  const r = await api('join', { name });
  if (!r.ok) { $('status').textContent = r.j.error || 'Room not found.'; return; }
  token = r.j.token; store.set('pbudd-token-' + CODE, token);

  board = Chessboard('myBoard', { draggable: true, position: 'start', pieceTheme: PIECE_URL, onDragStart, onDrop, onSnapEnd });
  const sel = $('theme');
  Object.keys(THEMES).forEach(k => { const o = document.createElement('option'); o.value = k; o.textContent = k.replace('-', ' '); sel.appendChild(o); });
  sel.value = store.get('pbudd-theme') || 'classic-green'; applyTheme(sel.value); sel.onchange = () => applyTheme(sel.value);
  window.addEventListener('resize', () => { board.resize(); if (viewPly === null) showIcon(game.history().length); });

  $('btn-copy').onclick = () => navigator.clipboard.writeText(location.href).then(() => toast('Invite link copied'), () => toast(location.href));
  $('btn-flip').onclick = () => { board.flip(); renderClocks(); setTimeout(() => { highlightLast(viewPly ?? undefined); showIcon(viewPly ?? game.history().length); }, 0); };
  $('btn-resign').onclick = () => { if (confirm('Resign this game?')) api('resign', {}).then(x => x.ok && applyState(x.j)); };
  $('btn-draw').onclick = () => api('draw', { action: 'offer' }).then(x => x.ok && applyState(x.j));
  $('draw-accept').onclick = () => api('draw', { action: 'accept' }).then(x => x.ok && applyState(x.j));
  $('draw-decline').onclick = () => api('draw', { action: 'decline' }).then(x => x.ok && applyState(x.j));
  $('btn-rematch').onclick = () => api('rematch', {}).then(x => x.ok && applyState(x.j));
  $('btn-review').onclick = runReview; $('btn-pgn').onclick = copyPgn;
  $('nav-start').onclick = () => goto(0); $('nav-prev').onclick = () => goto((viewPly ?? game.history().length) - 1);
  $('nav-next').onclick = () => goto((viewPly ?? game.history().length) + 1); $('nav-end').onclick = () => goto(game.history().length);
  $('opt-sound').onchange = (e) => { sound = e.target.checked; };
  $('opt-coach').onchange = (e) => { coach = e.target.checked; showIcon(viewPly ?? game.history().length); };
  const send = () => { const t = $('chat-input').value.trim(); if (!t) return; $('chat-input').value = ''; api('chat', { text: t }).then(() => { version = -1; }); };
  $('chat-send').onclick = send; $('chat-input').onkeydown = (e) => { if (e.key === 'Enter') send(); };
  document.addEventListener('keydown', (e) => {
    if (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'SELECT') return;
    if (e.key === 'ArrowLeft') $('nav-prev').click(); if (e.key === 'ArrowRight') $('nav-next').click();
  });
  setInterval(renderClocks, 100);
  poll();
}
document.addEventListener('DOMContentLoaded', boot);
