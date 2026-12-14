import { Chess } from './vendor/chess.js';
import { Chessground } from './vendor/chessground.min.js';
import { Engine, toWhite, evalLabel, moverWp, moveAcc, phaseOf } from './engine.js';
import { analyseMove } from './explain.js';
import { gameSummary, coachReport } from './report.js';

{
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const CLS = ['best', 'excellent', 'good', 'forced', 'inaccuracy', 'mistake', 'blunder'];
const CLS_LABEL = { best: 'Best', excellent: 'Excellent', good: 'Good', forced: 'Forced', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };
const KEY_PREFS = 'cr.v1.prefs', KEY_AN = 'cr.v1.analyses', REC_V = 2;
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- storage ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};
let prefs = { site: 'chesscom', user: '', depth: 13, sound: true, haptic: true, ...store.get(KEY_PREFS, {}) };
let analyses = store.get(KEY_AN, {});
for (const k of Object.keys(analyses)) if (analyses[k].v !== REC_V) delete analyses[k]; // older format: re-review
const savePrefs = () => store.set(KEY_PREFS, prefs);
function saveAnalyses() {
  if (store.set(KEY_AN, analyses)) return;
  // storage full: drop the oldest reviews until it fits
  const ids = Object.keys(analyses).sort((a, b) => analyses[a].meta.date - analyses[b].meta.date);
  while (ids.length > 5) { delete analyses[ids.shift()]; if (store.set(KEY_AN, analyses)) return; }
}
const myRecs = () => Object.values(analyses).filter((a) => a.user === prefs.user.toLowerCase() && a.site === prefs.site);

/* ---------- state ---------- */
const S = { vr: null, games: [], game: null, an: null, ply: 0, orient: 'white', job: 0, busy: false, filter: 'all', tab: 'moves', loading: false, view: 'home', graphFor: null };
let engine = null;
const getEngine = () => (engine ||= new Engine());

/* ---------- little helpers: toast, count-up, sound, haptics ---------- */
let toastT;
function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 3200); }
function countUp(el, to, dec = 1, suffix = '') {
  if (REDUCED || !isFinite(to)) { el.textContent = isFinite(to) ? to.toFixed(dec) + suffix : '–'; return; }
  const from = parseFloat(el.dataset.to ?? '0') || 0; // count on from the last value, not from zero
  el.dataset.to = String(to);
  const t0 = performance.now(), dur = from === to ? 0 : 900, tok = (el._tok = (el._tok || 0) + 1);
  const step = (t) => { if (tok !== el._tok) return; const k = dur ? Math.min(1, (t - t0) / dur) : 1, e = 1 - Math.pow(1 - k, 3); el.textContent = (from + (to - from) * e).toFixed(dec) + suffix; if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
let actx;
function sound(kind) {
  if (!prefs.sound) return;
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
    const f = kind === 'cap' ? 260 : kind === 'bad' ? 150 : 420;
    o.type = 'triangle'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 0.5, t + 0.09);
    g.gain.setValueAtTime(kind === 'bad' ? 0.18 : 0.22, t); g.gain.exponentialRampToValueAtTime(0.001, t + (kind === 'bad' ? 0.25 : 0.11));
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.26);
  } catch {}
}
const buzz = (p) => { if (prefs.haptic && navigator.userActivation?.hasBeenActive !== false) try { navigator.vibrate?.(p); } catch {} };

/* ---------- fetching ---------- */
async function fetchProfile(site, user) {
  const u = encodeURIComponent(user.toLowerCase());
  if (site === 'chesscom') {
    const r = await fetch(`https://api.chess.com/pub/player/${u}`);
    if (r.status === 404) throw new Error(`There’s no Chess.com player called “${user}”.`);
    if (!r.ok) throw new Error(`Chess.com answered ${r.status}. Try again in a minute.`);
    const p = await r.json();
    const ratings = [];
    try {
      const s = await (await fetch(`https://api.chess.com/pub/player/${u}/stats`)).json();
      for (const [k, l] of [['chess_rapid', 'Rapid'], ['chess_blitz', 'Blitz'], ['chess_bullet', 'Bullet'], ['chess_daily', 'Daily']]) if (s[k]?.last?.rating) ratings.push({ l, v: s[k].last.rating });
    } catch {}
    return { name: p.username || user, avatar: p.avatar || '', ratings };
  }
  const r = await fetch(`https://lichess.org/api/user/${u}`);
  if (r.status === 404) throw new Error(`There’s no Lichess player called “${user}”.`);
  if (!r.ok) throw new Error(`Lichess answered ${r.status}. Try again in a minute.`);
  const p = await r.json();
  if (p.disabled) throw new Error('That Lichess account is closed.');
  const ratings = [];
  for (const [k, l] of [['rapid', 'Rapid'], ['blitz', 'Blitz'], ['bullet', 'Bullet'], ['classical', 'Classical']]) if (p.perfs?.[k]?.games) ratings.push({ l, v: p.perfs[k].rating });
  return { name: p.username || user, avatar: '', ratings };
}
async function fetchChessCom(user) {
  const u = encodeURIComponent(user.toLowerCase());
  const a = await fetch(`https://api.chess.com/pub/player/${u}/games/archives`);
  if (!a.ok) throw new Error(`Chess.com answered ${a.status}. Try again in a minute.`);
  const { archives = [] } = await a.json();
  const out = [];
  for (const url of archives.slice().reverse().slice(0, 6)) {
    const r = await fetch(url);
    if (!r.ok) continue;
    const { games = [] } = await r.json();
    for (const g of games.reverse()) { if (g.rules === 'chess' && g.pgn) { const ng = normChessCom(g, user); if (ng) out.push(ng); } }
    if (out.length >= 40) break;
  }
  return out;
}
function normChessCom(g, user) {
  const c = new Chess();
  try { c.loadPgn(g.pgn); } catch { return null; }
  if (c.getHeaders?.().SetUp === '1') return null;
  const moves = c.history({ verbose: true });
  if (moves.length < 2) return null;
  const me = g.white.username.toLowerCase() === user.toLowerCase() ? 'w' : 'b';
  const wr = g.white.result, br = g.black.result;
  const result = wr === 'win' ? '1-0' : br === 'win' ? '0-1' : '½-½';
  const eco = (g.pgn.match(/\[ECOUrl "[^"]*\/openings\/([^"]+)"/) || [])[1] || '';
  const base = g.time_class === 'daily' ? 0 : parseInt(g.time_control, 10) || 0;
  const clk = base >= 30 ? [...g.pgn.matchAll(/%clk (\d+):(\d+):(\d+(?:\.\d+)?)/g)].map((x) => (+x[1] * 3600 + +x[2] * 60 + +x[3]) / base) : [];
  return {
    id: 'c:' + g.url.split('/').pop(), site: 'chesscom', url: g.url,
    white: { name: g.white.username, rating: g.white.rating }, black: { name: g.black.username, rating: g.black.rating },
    me, result, outcome: outcomeFor(result, me), date: g.end_time * 1000, speed: g.time_class,
    opening: cleanOpening(eco.replace(/-/g, ' ')), moves: slim(moves, clk),
  };
}
async function fetchLichess(user) {
  const r = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=40&opening=true&moves=true&clocks=true&evals=false`, { headers: { Accept: 'application/x-ndjson' } });
  if (!r.ok) throw new Error(`Lichess answered ${r.status}. Try again in a minute.`);
  const out = [];
  for (const line of (await r.text()).split('\n')) {
    if (!line.trim()) continue;
    let g; try { g = JSON.parse(line); } catch { continue; }
    if (g.variant !== 'standard' || g.initialFen || !g.moves) continue;
    const c = new Chess();
    try { for (const san of g.moves.split(' ')) c.move(san); } catch { continue; }
    const moves = c.history({ verbose: true });
    if (moves.length < 2) continue;
    const wn = g.players.white.user?.name || (g.players.white.aiLevel ? 'Stockfish ' + g.players.white.aiLevel : 'Anonymous');
    const bn = g.players.black.user?.name || (g.players.black.aiLevel ? 'Stockfish ' + g.players.black.aiLevel : 'Anonymous');
    const me = wn.toLowerCase() === user.toLowerCase() ? 'w' : 'b';
    const result = g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : '½-½';
    const init = g.clock?.initial || 0;
    const clk = init >= 30 && g.clocks ? g.clocks.map((cs) => cs / 100 / init) : [];
    out.push({
      id: 'l:' + g.id, site: 'lichess', url: 'https://lichess.org/' + g.id,
      white: { name: wn, rating: g.players.white.rating }, black: { name: bn, rating: g.players.black.rating },
      me, result, outcome: outcomeFor(result, me), date: g.lastMoveAt || g.createdAt, speed: g.speed,
      opening: cleanOpening(g.opening?.name || ''), moves: slim(moves, clk),
    });
  }
  return out;
}
const slim = (moves, clk = []) => moves.map((m, i) => ({ san: m.san, from: m.from, to: m.to, promo: m.promotion || '', before: m.before, after: m.after, color: m.color, cap: !!m.captured, clk: clk[i] != null ? +Math.min(1.5, clk[i]).toFixed(3) : null }));
const outcomeFor = (res, me) => (res === '½-½' ? 'draw' : (res === '1-0') === (me === 'w') ? 'win' : 'loss');
function cleanOpening(name) {
  const cut = [];
  for (const w of name.split(':')[0].split(' ').filter(Boolean)) { if (/^\d/.test(w) || w === 'with') break; cut.push(w); if (/^(Game|Defense|Defence|Opening|Gambit|Attack|System|Variation)$/.test(w)) break; }
  return cut.join(' ').replace(/'/g, '') || 'Unknown opening';
}

/* ---------- avatars + game rows ---------- */
const HUES = ['#3b6cff', '#8b5cf6', '#ec4899', '#f97316', '#14b8a6', '#0ea5e9', '#eab308', '#64748b'];
const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return HUES[h % HUES.length]; };
const avatar = (name, pieceColor, img) => `<span class="av" style="background:${hue(name)}">${img ? `<img src="${esc(img)}" alt="" style="border-radius:50%">` : esc(String(name || '?')[0].toUpperCase())}${pieceColor ? `<span class="pc" style="background:${pieceColor === 'w' ? '#f1f2f4' : '#2a2d33'}"></span>` : ''}</span>`;
function dayLabel(ms) {
  const d = new Date(ms), t = new Date(), k = (x) => x.toDateString();
  if (k(d) === k(t)) return 'Today';
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (k(d) === k(y)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' });
}
function gameRow(g, i, n) {
  const opp = g.me === 'w' ? g.black : g.white, an = analyses[g.id];
  return `<button type="button" class="g" data-i="${i}" style="--i:${n}" aria-current="${S.game?.id === g.id}">
    ${avatar(opp.name, g.me)}
    <span><span class="t1">${esc(opp.name)} <span class="muted" style="font-weight:500">${esc(opp.rating)}</span></span>
    <span class="t2">${esc(cap(g.speed))} · ${esc(g.opening)}</span></span>
    <span class="rt"><span class="res ${g.outcome}">${{ win: 'Win', loss: 'Loss', draw: 'Draw' }[g.outcome]}</span><span class="ac">${an ? `${an.acc[g.me].toFixed(1)}% acc` : 'Not reviewed'}</span></span></button>`;
}
const skeleton = (n) => '<div>' + Array.from({ length: n }, () => '<div class="skel"></div>').join('') + '</div>';
function renderList() {
  const el = $('game-list');
  if (S.loading) { el.innerHTML = skeleton(7); return; }
  let lastDay = '', h = '', n = 0;
  S.games.forEach((g, i) => {
    if (S.filter === 'todo' ? analyses[g.id] : S.filter !== 'all' && g.outcome !== S.filter) return;
    const day = dayLabel(g.date);
    if (day !== lastDay) { h += `<p class="day">${esc(day)}</p>`; lastDay = day; }
    h += gameRow(g, i, n++);
  });
  el.innerHTML = h ? `<div class="glist stagger">${h}</div>` : `<p class="empty">${S.games.length ? 'No games in this filter.' : 'No games yet.'}</p>`;
  const done = S.games.filter((g) => analyses[g.id]).length;
  $('games-status').textContent = S.games.length ? `${S.games.length} recent games · ${done} reviewed` : '';
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('.g[data-i]');
  if (b) openGame(S.games[+b.dataset.i]);
});
$('filters').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  S.filter = b.dataset.f;
  for (const x of $('filters').children) x.setAttribute('aria-selected', String(x === b));
  renderList();
});

async function loadGames() {
  if (!prefs.user) return;
  S.loading = true; S.games = []; renderList(); renderHome();
  for (const id of ['refresh', 'refresh2']) $(id).classList.add('busy');
  try {
    const games = prefs.site === 'chesscom' ? await fetchChessCom(prefs.user) : await fetchLichess(prefs.user);
    S.games = games.sort((a, b) => b.date - a.date);
    if (S.game) S.game = S.games.find((g) => g.id === S.game.id) || S.game;
  } catch (err) {
    toast(err.message || 'Couldn’t reach the site. Check your connection.');
  } finally {
    S.loading = false;
    for (const id of ['refresh', 'refresh2']) $(id).classList.remove('busy');
    renderList(); renderHome();
    if (S.view === 'coach') renderCoach();
    if (S.view === 'review' && !S.game) renderReviewEmpty();
  }
}
for (const id of ['refresh', 'refresh2']) $(id).addEventListener('click', () => { loadGames(); refreshProfile(); });

/* ---------- routing + tab bar ---------- */
const VIEWS = ['home', 'games', 'review', 'coach'];
function moveInd() {
  const a = document.querySelector('.tabbar a[aria-current=page]'), ind = $('tb-ind');
  if (!a) return;
  ind.style.width = a.offsetWidth + 'px'; ind.style.height = a.offsetHeight + 'px';
  ind.style.transform = `translate(${a.offsetLeft}px,${a.offsetTop}px)`;
}
function route() {
  let v = location.hash.slice(1);
  if (!VIEWS.includes(v)) v = 'home';
  S.view = v; document.body.dataset.v = v;
  for (const s of document.querySelectorAll('.view')) s.classList.toggle('on', s.dataset.view === v);
  for (const a of document.querySelectorAll('.tabbar a')) a.toggleAttribute('aria-current', a.dataset.v === v), a.dataset.v === v && a.setAttribute('aria-current', 'page');
  moveInd();
  if (v === 'home') renderHome();
  if (v === 'games') renderList();
  if (v === 'coach') renderCoach();
  if (v === 'review') {
    if (!S.game && S.games.length) { openGame(S.games[0]); return; }
    if (!S.game) renderReviewEmpty();
    requestAnimationFrame(() => { cg.redrawAll(); render(); });
  }
  window.scrollTo({ top: 0 });
}
addEventListener('hashchange', route);
addEventListener('resize', moveInd);

/* ---------- home ---------- */
function renderHome() {
  const p = prefs.profile || {};
  $('me-btn').innerHTML = p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : `<span class="av" style="width:100%;height:100%;background:${hue(prefs.user)}">${esc((prefs.user || '?')[0].toUpperCase())}</span>`;
  $('me-name').textContent = p.name || prefs.user;
  const h = new Date().getHours();
  $('greet').textContent = h < 5 ? 'Late-night chess' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  $('ratings').innerHTML = (p.ratings || []).map((r) => `<span>${esc(r.l)}<b>${esc(r.v)}</b></span>`).join('');
  const recs = myRecs();
  const ring = $('hero-ring');
  if (recs.length) {
    const a = avg(recs.map((r) => r.acc[r.meta.me]));
    countUp($('hero-acc'), a, 1, '%');
    const w = recs.filter((r) => r.meta.outcome === 'win').length, d = recs.filter((r) => r.meta.outcome === 'draw').length;
    $('hero-sub').textContent = `Across ${recs.length} reviewed game${recs.length > 1 ? 's' : ''} · ${w}W ${d}D ${recs.length - w - d}L`;
    requestAnimationFrame(() => { ring.style.strokeDashoffset = String(314.16 * (1 - a / 100)); });
  } else {
    $('hero-acc').textContent = '–'; delete $('hero-acc').dataset.to; ring.style.strokeDashoffset = '314.16';
    $('hero-sub').textContent = S.loading ? 'Fetching your games…' : 'Review a few games to see your numbers.';
  }
  const peek = $('coach-peek');
  if (recs.length >= 3) {
    const R = coachReport(recs);
    const row = (cls, ic, t, s) => `<div class="peek-row"><span class="dot-ic ${cls}">${ic}</span><span><b>${esc(t)}</b><span>${esc(s)}</span></span></div>`;
    peek.innerHTML = `<div class="card-h"><span class="muted small">Your coach</span><a href="#coach" class="link">Full report</a></div><h2>${esc(R.headline)}</h2>
      ${R.good[0] ? row('g', '↑', 'You’re good at: ' + R.good[0].title, R.good[0].text) : ''}
      ${R.weak[0] ? row('w', '↓', 'Your weakness: ' + R.weak[0].title, R.weak[0].text) : ''}
      ${R.habits[0] ? row('h', '!', 'You struggle with: ' + R.habits[0].title.toLowerCase(), R.habits[0].text) : ''}`;
  } else {
    peek.innerHTML = `<div class="card-h"><span class="muted small">Your coach</span></div><h2>${recs.length ? `${3 - recs.length} more review${3 - recs.length > 1 ? 's' : ''} to unlock your coach report` : 'Unlock your coach report'}</h2>
      <p class="muted" style="margin:0">Review at least 3 games and you’ll see what you’re good at, your weaknesses, and the habits costing you games.</p>
      <div><button type="button" class="btn" data-batch>Review my newest 10</button></div>`;
  }
  const rc = $('recent');
  if (S.loading) rc.innerHTML = skeleton(4);
  else rc.innerHTML = S.games.length ? `<div class="glist stagger">${S.games.slice(0, 5).map((g, i) => gameRow(g, i, i)).join('')}</div>` : '<p class="empty">No games found for this account yet.</p>';
}
$('act-batch').addEventListener('click', () => runBatch());
document.addEventListener('click', (e) => { if (e.target.closest('[data-batch]')) runBatch(); });
$('act-last').addEventListener('click', () => { if (S.games[0]) openGame(S.games[0]); else toast('No games loaded yet.'); });
$('act-coach').addEventListener('click', () => { location.hash = '#coach'; });

/* ---------- board ---------- */
const cg = Chessground($('board'), {
  coordinates: true, animation: { duration: 180 },
  movable: { free: false, color: undefined, showDests: true, events: { after: (o, d) => userMove(o, d) } },
  draggable: { showGhost: true }, premovable: { enabled: false },
  drawable: { enabled: false, visible: true, brushes: {
    green: { key: 'g', color: '#22c58b', opacity: 0.9, lineWidth: 11 },
    blue: { key: 'b', color: '#3b6cff', opacity: 0.7, lineWidth: 9 },
    red: { key: 'r', color: '#f2555a', opacity: 0.75, lineWidth: 9 },
  } },
});

function openGame(g) {
  if (!g) return;
  S.job++; S.busy = false; $('progress').hidden = true;
  S.game = g; S.orient = g.me === 'w' ? 'white' : 'black';
  S.ply = 0; S.vr = null; S.an = analyses[g.id] || null; S.graphFor = null;
  if (location.hash !== '#review') location.hash = '#review';
  else { cg.redrawAll(); render(); }
  if (!S.an) analyseGame(g);
}
function renderReviewEmpty() {
  $('rv-title').textContent = S.loading ? 'Loading games…' : 'No game open';
  $('rv-kick').textContent = 'Game review'; $('rv-res').textContent = '';
  render();
}
function renderPlayers() {
  const g = S.game;
  if (!g) { $('p-top').innerHTML = ''; $('p-bottom').innerHTML = ''; return; }
  const top = S.orient === 'white' ? 'black' : 'white';
  const p = (c) => {
    const col = c[0];
    const acc = S.an ? `<span class="chip">${S.an.acc[col].toFixed(1)}</span>` : '';
    return `${avatar(g[c].name, col)}<span class="nm">${esc(g[c].name)}</span><span class="rt">${esc(g[c].rating)}</span>${g.me === col ? '<span class="you">You</span>' : ''}${acc}`;
  };
  $('p-top').innerHTML = p(top); $('p-bottom').innerHTML = p(S.orient);
}

/* ---------- analysis ---------- */
async function evalPos(fen, depth) {
  const c = new Chess(fen), stm = fen.split(' ')[1];
  if (c.isCheckmate()) return { wp: stm === 'w' ? 0 : 100, end: 'mate' };
  if (c.isStalemate() || c.isInsufficientMaterial()) return { wp: 50, cp: 0, end: 'draw' };
  return toWhite(await getEngine().analyse(fen, depth), stm);
}
function classify(fen, uci, color, before, after) {
  const loss = Math.max(0, moverWp(before, color) - moverWp(after, color));
  const legal = new Chess(fen).moves().length;
  const cls = legal === 1 ? 'forced' : uci === before.best ? 'best' : loss < 2 ? 'excellent' : loss < 5 ? 'good' : loss < 10 ? 'inaccuracy' : loss < 20 ? 'mistake' : 'blunder';
  return { cls, loss };
}
async function analyseGame(g, opts = {}) {
  const job = opts.silent ? null : ++S.job;
  if (!opts.silent) S.busy = true;
  const depth = +prefs.depth || 13;
  const fens = [g.moves[0].before, ...g.moves.map((m) => m.after)];
  const ev = new Array(fens.length);
  const eng = getEngine();
  await eng.newGame();
  if (!opts.silent) { $('progress').hidden = false; $('progress-fill').style.width = '0%'; renderVerdict(); }
  for (let i = 0; i < fens.length; i++) {
    if (!opts.silent && job !== S.job) return null;
    if (opts.silent && opts.cancelled()) return null;
    ev[i] = await evalPos(fens[i], depth);
    const pct = Math.round(((i + 1) / fens.length) * 100);
    if (!opts.silent) { $('progress-fill').style.width = pct + '%'; $('progress-text').textContent = `Stockfish is reviewing · move ${Math.ceil((i + 1) / 2)} of ${Math.ceil(g.moves.length / 2)}`; }
    else opts.onStep?.(pct);
  }
  if (!opts.silent) $('progress-text').textContent = 'Working out why each move mattered…';
  await new Promise((r) => setTimeout(r, 0));
  const an = buildAnalysis(g, fens, ev, depth);
  analyses[g.id] = an; saveAnalyses();
  if (!opts.silent && job === S.job) {
    S.busy = false; $('progress').hidden = true; S.an = an; S.graphFor = null;
    buzz(12); render(); renderList();
  }
  return an;
}
function buildAnalysis(g, fens, ev, depth) {
  const prevBy = { w: [], b: [] };
  const moves = g.moves.map((m, i) => {
    const before = ev[i], after = ev[i + 1];
    const uci = m.from + m.to + m.promo;
    const { cls, loss } = classify(fens[i], uci, m.color, before, after);
    let x = { why: [], better: null, tags: [] };
    try { x = analyseMove({ fen: fens[i], prevFen: i ? fens[i - 1] : null, uci, color: m.color, ply: i, cls, before, after, prev: prevBy[m.color], you: m.color === g.me }); } catch (err) { console.warn('explain failed', i, err); }
    prevBy[m.color].push(m);
    return { cls, loss: +loss.toFixed(2), acc: +moveAcc(loss).toFixed(1), phase: phaseOf(fens[i], i), why: x.why, better: x.better, tags: x.tags, clk: m.clk };
  });
  const acc = {}, counts = {};
  for (const col of ['w', 'b']) {
    const mine = moves.filter((_, i) => g.moves[i].color === col), a = mine.map((m) => m.acc);
    const harm = a.length ? a.length / a.reduce((s, x) => s + 1 / Math.max(x, 1), 0) : 0;
    acc[col] = a.length ? (avg(a) + harm) / 2 : 0;
    counts[col] = Object.fromEntries(CLS.map((c) => [c, mine.filter((m) => m.cls === c).length]));
  }
  return {
    v: REC_V, depth, user: (g.me === 'w' ? g.white.name : g.black.name).toLowerCase(), site: g.site,
    meta: { me: g.me, outcome: g.outcome, opening: g.opening, speed: g.speed, date: g.date, white: g.white, black: g.black, result: g.result, url: g.url },
    ev: ev.map((e) => ({ wp: +e.wp.toFixed(1), cp: e.cp, mate: e.mate, end: e.end, best: e.best })),
    moves, acc, counts, maxWp: Math.max(...ev.map((e) => moverWp(e, g.me))),
  };
}
function moments() {
  if (!S.an || !S.game) return [];
  return S.an.moves.map((m, i) => ({ ...m, i })).filter((m) => S.game.moves[m.i].color === S.game.me && (m.cls === 'blunder' || m.cls === 'mistake'))
    .sort((a, b) => b.loss - a.loss).slice(0, 5).sort((a, b) => a.i - b.i);
}

/* ---------- review render ---------- */
const STAR = '<svg viewBox="0 0 24 24"><path d="m12 2.8 2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" style="fill:none;stroke:#fff;stroke-width:3.4;stroke-linecap:round;stroke-linejoin:round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const ARROW = '<svg viewBox="0 0 24 24" style="fill:none;stroke:#fff;stroke-width:3.2;stroke-linecap:round;stroke-linejoin:round"><path d="M5 12h13m-5-5 5 5-5 5"/></svg>';
const GLYPH = { best: STAR, excellent: '!', good: CHECK, forced: ARROW, inaccuracy: '?!', mistake: '?', blunder: '??' };
const badge = (cls) => `<span class="bd bd-${cls}" title="${CLS_LABEL[cls]}">${GLYPH[cls]}</span>`;
const PHRASE = { best: 'is best', excellent: 'is excellent', good: 'is good', forced: 'is forced', inaccuracy: 'is an inaccuracy', mistake: 'is a mistake', blunder: 'is a blunder' };
const moveNo = (i) => `${Math.floor(i / 2) + 1}${i % 2 ? '…' : '.'}`;

function render() {
  const g = S.game;
  renderPlayers();
  if (!g) {
    cg.set({ fen: 'start', orientation: S.orient, lastMove: undefined, check: false, movable: { color: undefined, dests: new Map() }, drawable: { autoShapes: [] } });
    $('badge').hidden = true; renderEval(); renderSummary(); renderVerdict(); renderMoves(); renderMoments(); drawGraph(); return;
  }
  const opp = g.me === 'w' ? g.black : g.white;
  $('rv-kick').textContent = `${cap(g.speed)} · ${new Date(g.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${g.opening}`;
  $('rv-title').textContent = `vs ${opp.name}`;
  const res = $('rv-res'); res.className = 'pill-res ' + g.outcome; res.textContent = { win: 'Won', loss: 'Lost', draw: 'Draw' }[g.outcome];
  S.ply = Math.max(0, Math.min(g.moves.length, S.ply));
  if (S.vr) { renderVar(); return; }
  const fen = S.ply ? g.moves[S.ply - 1].after : g.moves[0].before;
  const last = S.ply ? g.moves[S.ply - 1] : null;
  const shapes = [];
  if (S.an && last) {
    const a = S.an.moves[S.ply - 1], b = S.an.ev[S.ply - 1];
    if (!['best', 'excellent', 'forced'].includes(a.cls) && b.best) shapes.push({ orig: b.best.slice(0, 2), dest: b.best.slice(2, 4), brush: 'green' });
    const nx = S.an.ev[S.ply];
    if (['mistake', 'blunder'].includes(a.cls) && nx?.best) shapes.push({ orig: nx.best.slice(0, 2), dest: nx.best.slice(2, 4), brush: 'red' });
  }
  setBoard(fen, last, shapes);
  placeBadge(last && S.an ? S.an.moves[S.ply - 1].cls : null, last?.to);
  renderEval(); renderSummary(); renderVerdict(); renderMoves(); renderMoments(); drawGraph();
}
/* ---------- try your own moves (variations) ---------- */
const COLOR_NAME = { w: 'white', b: 'black' };
function setBoard(fen, last, shapes) {
  const c = new Chess(fen), turn = fen.split(' ')[1];
  const dests = new Map();
  for (const m of c.moves({ verbose: true })) { if (!dests.has(m.from)) dests.set(m.from, []); dests.get(m.from).push(m.to); }
  cg.set({ fen, orientation: S.orient, turnColor: COLOR_NAME[turn], lastMove: last ? [last.from, last.to] : undefined,
    check: c.inCheck() ? COLOR_NAME[turn] : false, movable: { color: COLOR_NAME[turn], dests }, drawable: { autoShapes: shapes } });
}
const gameFen = () => (S.ply ? S.game.moves[S.ply - 1].after : S.game.moves[0].before);
const varFen = () => (S.vr.i ? S.vr.line[S.vr.i - 1].after : S.vr.baseFen);
function userMove(orig, dest, promo = 'q') {
  const g = S.game; if (!g) return;
  const fen = S.vr ? varFen() : gameFen();
  const c = new Chess(fen);
  let m; try { m = c.move({ from: orig, to: dest, promotion: promo }); } catch { render(); return; }
  if (!S.vr) {
    const next = g.moves[S.ply];
    if (next && next.from === orig && next.to === dest && (next.promo || 'q') === (m.promotion || 'q')) { go(S.ply + 1); return; } // that's the game move
    S.vr = { base: S.ply, baseFen: fen, line: [], i: 0, ev: [], info: [], tok: 0 };
  }
  const vr = S.vr;
  vr.line = vr.line.slice(0, vr.i); vr.ev = vr.ev.slice(0, vr.i + 1); vr.info = vr.info.slice(0, vr.i + 1);
  vr.line.push({ san: m.san, from: m.from, to: m.to, promo: m.promotion || '', before: m.before, after: m.after, color: m.color, cap: !!m.captured });
  vr.i++;
  sound(m.captured ? 'cap' : 'move');
  render(); evalVariation();
}
async function evalVariation() {
  const vr = S.vr; if (!vr) return;
  const tok = ++vr.tok, depth = Math.max(12, +prefs.depth || 13);
  for (let k = 0; k <= vr.i; k++) {
    if (S.vr !== vr || vr.tok !== tok) return;
    const fen = k ? vr.line[k - 1].after : vr.baseFen;
    if (!vr.ev[k]) { const e = await evalPos(fen, depth); if (S.vr !== vr) return; if (!vr.ev[k]) vr.ev[k] = e; }
    if (k && !vr.info[k] && vr.ev[k - 1]) {
      const m = vr.line[k - 1], prevFen = k > 1 ? vr.line[k - 2].before : (vr.base ? S.game.moves[vr.base - 1].before : null);
      const uci = m.from + m.to + m.promo;
      const { cls } = classify(m.before, uci, m.color, vr.ev[k - 1], vr.ev[k]);
      let x = { why: [], better: null };
      try { x = analyseMove({ fen: m.before, prevFen, uci, color: m.color, ply: vr.base + k - 1, cls, before: vr.ev[k - 1], after: vr.ev[k], prev: [], you: m.color === S.game.me }); } catch (err) { console.warn(err); }
      vr.info[k] = { cls, why: x.why, better: x.better };
    }
    if (S.vr === vr && S.view === 'review') renderVarLive();
  }
}
function varShapes() {
  const vr = S.vr, e = vr.ev[vr.i], sh = [];
  if (e?.best && e.best.length >= 4) sh.push({ orig: e.best.slice(0, 2), dest: e.best.slice(2, 4), brush: 'blue' });
  return sh;
}
function renderVar() {
  const vr = S.vr;
  const last = vr.i ? vr.line[vr.i - 1] : (vr.base ? S.game.moves[vr.base - 1] : null);
  setBoard(varFen(), last, varShapes());
  renderVarLive(); renderSummary(); renderMoves(); renderMoments(); drawGraph();
}
function renderVarLive() {
  const vr = S.vr; if (!vr) return;
  cg.setAutoShapes(varShapes());
  const info = vr.i ? vr.info[vr.i] : null;
  if (vr.i) placeBadge(info?.cls || null, vr.line[vr.i - 1].to); else placeBadge(null);
  renderEval(); renderVerdict();
}
function exitVar() { if (!S.vr) return; S.vr = null; lastBadge = ''; render(); }
function varStep(d) {
  const vr = S.vr;
  const n = vr.i + d;
  if (n < 0) { exitVar(); return; }
  if (n > vr.line.length) return;
  vr.i = n; render(); evalVariation();
  if (d === 1) sound(vr.line[n - 1].cap ? 'cap' : 'move');
}
async function engineMove() {
  const vr = S.vr; if (!vr) return;
  const e = vr.ev[vr.i];
  if (!e) { toast('Stockfish is still thinking…'); return; }
  if (!e.best || e.best.length < 4) { toast('No moves left in this position.'); return; }
  userMove(e.best.slice(0, 2), e.best.slice(2, 4), e.best[4] || 'q');
}
let lastBadge = '';
function placeBadge(cls, sq) {
  const b = $('badge');
  if (!cls || !sq) { b.hidden = true; lastBadge = ''; return; }
  const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
  const col = S.orient === 'white' ? f : 7 - f, row = S.orient === 'white' ? 7 - r : r;
  b.className = 'bd bd-' + cls; b.innerHTML = GLYPH[cls]; b.hidden = false;
  b.style.left = ((col + 1) * 12.5) + '%'; b.style.top = (row * 12.5) + '%';
  const key = S.game.id + S.ply + (S.vr ? ':' + S.vr.line.slice(0, S.vr.i).map((m) => m.san).join(' ') : '');
  if (key !== lastBadge) { void b.offsetWidth; b.classList.add('pop'); lastBadge = key; }
}
function renderEval() {
  const e = S.vr ? S.vr.ev[S.vr.i] : S.an?.ev[S.ply], wp = e ? e.wp : 50;
  const fill = $('eval-fill'), num = $('eval-num');
  fill.style.height = wp + '%';
  fill.style.top = S.orient === 'black' ? '0' : ''; fill.style.bottom = S.orient === 'black' ? 'auto' : '';
  num.textContent = e ? evalLabel(e).replace('−', '-').replace('+', '') : '';
  const whiteAhead = wp >= 50;
  num.className = whiteAhead === (S.orient === 'white') ? '' : 'top';
  num.style.color = whiteAhead ? '#2a2d33' : '#f1f2f4';
}
let summaryFor = null;
function renderSummary() {
  const g = S.game, an = S.an, sm = $('summary'), bk = $('breakdown');
  if (!g || !an || S.ply || S.vr) { sm.hidden = true; bk.hidden = !(g && an); if (g && an) renderBreakdown(); return; }
  const opp = g.me === 'w' ? g.black : g.white, oc = g.me === 'w' ? 'b' : 'w';
  const sum = gameSummary(an, (i) => g.moves[i].san);
  const fresh = summaryFor !== g.id; summaryFor = g.id;
  sm.innerHTML = `<div class="acc-pair"><div><div class="lb">Your accuracy</div><div class="v" id="sm-me">${an.acc[g.me].toFixed(1)}</div></div><div class="div"></div>
      <div><div class="lb">${esc(opp.name)}</div><div class="v" style="color:var(--mute)" id="sm-opp">${an.acc[oc].toFixed(1)}</div></div></div>
    <div class="phase-row">${['opening', 'middlegame', 'endgame'].map((p) => `<div><small>${cap(p)}</small><b>${sum.phases[p] ? sum.phases[p].acc.toFixed(0) : '–'}</b></div>`).join('')}</div>
    <div class="lines">${sum.lines.map((l) => {
      const ic = l.kind === 'good' ? '✓' : l.kind === 'turn' ? '!' : '↓';
      return l.ply ? `<button type="button" class="ln ${l.kind}" data-p="${l.ply}"><i>${ic}</i><span>${esc(l.text)}</span></button>` : `<div class="ln ${l.kind}"><i>${ic}</i><span>${esc(l.text)}</span></div>`;
    }).join('')}</div>`;
  sm.hidden = false;
  if (fresh) { countUp($('sm-me'), an.acc[g.me]); countUp($('sm-opp'), an.acc[oc]); }
  renderBreakdown(); bk.hidden = false;
}
$('summary').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (b) go(+b.dataset.p); });
function renderBreakdown() {
  const g = S.game, an = S.an, oc = g.me === 'w' ? 'b' : 'w';
  const rows = ['best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder'].map((c) =>
    `<div class="bk">${badge(c)}<span>${CLS_LABEL[c]}</span><b style="color:var(--${c})">${an.counts[g.me][c]}</b><b style="color:var(--mute)">${an.counts[oc][c]}</b></div>`).join('');
  $('breakdown').innerHTML = `<div class="bk h"><span></span><span>Move quality</span><span>You</span><span>Opp.</span></div>${rows}`;
}
function renderVerdict() {
  const g = S.game, an = S.an, el = $('coach');
  if (!S.vr) { el.classList.remove('swap'); void el.offsetWidth; el.classList.add('swap'); }
  if (g && S.vr) { el.innerHTML = varCard(); return; }
  if (!g) { el.innerHTML = '<div class="hd"><h3>Pick a game</h3></div><p class="why muted">Open a game from Home or Games and Stockfish will grade every move.</p>'; return; }
  if (!an) { el.innerHTML = `<div class="hd"><h3>Reviewing…</h3></div><p class="why muted">You can step through the moves while Stockfish works.</p>`; return; }
  if (!S.ply) {
    const ms = moments();
    el.innerHTML = `<div class="hd"><h3>${ms.length ? `${ms.length} key moment${ms.length > 1 ? 's' : ''}` : 'A clean game'}</h3></div>
      <p class="why">${ms.length ? 'These are the moves where the game turned for you. Each one comes with what went wrong and what to play instead.' : 'No mistakes or blunders from you this game. Step through to see why your moves worked.'}</p>
      <div class="facts">${ms.length ? '<button type="button" class="acc" id="go-first">Jump to first key moment</button>' : '<button type="button" class="acc" id="go-first">Start the replay</button>'}<a href="${esc(g.url)}" target="_blank" rel="noopener">Open on ${g.site === 'chesscom' ? 'Chess.com' : 'Lichess'}</a></div>`;
    $('go-first').addEventListener('click', () => go(ms.length ? ms[0].i + 1 : 1));
    return;
  }
  const i = S.ply - 1, m = g.moves[i], a = an.moves[i];
  const before = an.ev[i], after = an.ev[i + 1];
  const why = (a.why || []).map((t) => `<p class="why">${esc(t)}</p>`).join('');
  const better = a.better ? `<div class="better"><i>${STAR}</i><span>${esc(a.better)}</span></div>` : '';
  el.innerHTML = `<div class="hd">${badge(a.cls)}<h3>${moveNo(i)} ${esc(m.san)} <em>${PHRASE[a.cls]}</em></h3><span class="who">${m.color === g.me ? 'You' : 'Opponent'}</span></div>
    ${why}${better}<p class="hint">Tip: drag a piece to try a different move from here.</p><div class="facts"><span>Eval ${esc(evalLabel(before))} → ${esc(evalLabel(after))}</span><span>${cap(a.phase)}</span>${a.clk != null ? `<span>${Math.round(a.clk * 100)}% clock left</span>` : ''}</div>`;
}
function varCard() {
  const g = S.game, vr = S.vr;
  const startNo = (k) => vr.base + k; // ply index of variation move k (0-based)
  let chips = '';
  vr.line.forEach((m, k) => {
    const pi = startNo(k);
    const num = m.color === 'w' || k === 0 ? `<span class="muted">${moveNo(pi)}</span> ` : '';
    const inf = vr.info[k + 1];
    chips += `<button type="button" class="vchip${k + 1 === vr.i ? ' on' : ''}" data-vi="${k + 1}">${num}${esc(m.san)}${inf && ['best', 'inaccuracy', 'mistake', 'blunder'].includes(inf.cls) ? badge(inf.cls) : ''}</button>`;
  });
  const e = vr.ev[vr.i], fen = varFen();
  const bestSan = e?.best && e.best.length >= 4 ? (() => { try { return new Chess(fen).move({ from: e.best.slice(0, 2), to: e.best.slice(2, 4), promotion: e.best[4] || 'q' }).san; } catch { return ''; } })() : '';
  let body;
  if (!vr.i) body = '<p class="why muted">You’re back at the start of your line. Drag a piece to try something else.</p>';
  else {
    const inf = vr.info[vr.i], m = vr.line[vr.i - 1];
    body = inf
      ? `<div class="hd">${badge(inf.cls)}<h3>${moveNo(startNo(vr.i - 1))} ${esc(m.san)} <em>${PHRASE[inf.cls]}</em></h3></div>${inf.why.map((t) => `<p class="why">${esc(t)}</p>`).join('')}${inf.better ? `<div class="better"><i>${STAR}</i><span>${esc(inf.better)}</span></div>` : ''}`
      : `<div class="hd"><span class="spin"></span><h3>${moveNo(startNo(vr.i - 1))} ${esc(m.san)} <em>Stockfish is checking…</em></h3></div>`;
  }
  const wasNo = vr.base < g.moves.length ? `In the game: ${moveNo(vr.base)} ${esc(g.moves[vr.base].san)}` : 'The game ended here';
  return `<div class="vhead"><span class="vtag">Your line</span><span class="muted small">${wasNo}</span><button type="button" class="ghost sm" data-vact="exit">Back to game</button></div>
    <div class="vline">${chips || '<span class="muted small">No moves yet</span>'}</div>
    ${body}
    <div class="facts"><span>Eval ${e ? esc(evalLabel(e)) : '…'}</span>${bestSan ? `<span>Engine’s pick: ${esc(bestSan)}</span>` : ''}<button type="button" class="acc" data-vact="engine">Play engine’s move</button></div>`;
}
$('coach').addEventListener('click', (e) => {
  const c = e.target.closest('[data-vi]');
  if (c && S.vr) { S.vr.i = +c.dataset.vi; render(); evalVariation(); return; }
  const a = e.target.closest('[data-vact]');
  if (a?.dataset.vact === 'exit') exitVar();
  if (a?.dataset.vact === 'engine') engineMove();
});
function renderMoves() {
  const g = S.game, el = $('moves');
  if (!g) { el.innerHTML = '<p class="empty" style="grid-column:1/-1">No game open.</p>'; return; }
  let h = '';
  g.moves.forEach((m, i) => {
    if (m.color === 'w') h += `<span class="n">${i / 2 + 1}</span>`;
    else if (i === 0) h += '<span class="n">1</span><span></span>';
    const a = S.an?.moves[i];
    const b = a && ['best', 'inaccuracy', 'mistake', 'blunder'].includes(a.cls) && (a.cls !== 'best' || m.color === g.me) ? badge(a.cls) : '';
    h += `<button type="button" data-p="${i + 1}" class="${S.ply === i + 1 && !S.vr ? 'on' : ''}">${esc(m.san)}${b}</button>`;
  });
  el.innerHTML = h;
  const on = el.querySelector('.on');
  if (on) el.scrollTop = Math.max(0, on.offsetTop - el.offsetTop - el.clientHeight / 2);
}
$('moves').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) go(+b.dataset.p); });
function renderMoments() {
  const el = $('moments'), ms = moments();
  if (!S.an) { el.innerHTML = '<p class="empty">Appears once the review finishes.</p>'; return; }
  el.innerHTML = ms.length ? ms.map((m) => {
    const mv = S.game.moves[m.i];
    return `<button type="button" class="moment" data-p="${m.i + 1}">${badge(m.cls)}<b>${moveNo(m.i)} ${esc(mv.san)} · ${CLS_LABEL[m.cls]}</b><span class="ph">${cap(m.phase)}</span><span class="x">${esc((m.why || [])[0] || '')}</span></button>`;
  }).join('') : '<p class="empty">No mistakes or blunders from you. Clean game.</p>';
}
$('moments').addEventListener('click', (e) => { const b = e.target.closest('.moment'); if (b) go(+b.dataset.p); });
for (const r of document.querySelectorAll('input[name=tab]')) r.addEventListener('change', () => {
  S.tab = r.value; $('moves').hidden = S.tab !== 'moves'; $('moments').hidden = S.tab !== 'moments';
});

/* ---------- graph ---------- */
const graph = $('graph');
function drawGraph() {
  const w = graph.clientWidth || 300, h = 96;
  graph.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const g = S.game, an = S.an;
  const base = `<defs><clipPath id="gc"><rect width="${w}" height="${h}" rx="12"/></clipPath></defs>`;
  if (!g || !an) { graph.innerHTML = `${base}<rect width="${w}" height="${h}" fill="#2a2d33" rx="12"/><rect y="${h / 2}" width="${w}" height="${h / 2}" fill="#f1f2f4" clip-path="url(#gc)"/>`; return; }
  const fresh = S.graphFor !== g.id; S.graphFor = g.id;
  const n = an.ev.length - 1 || 1;
  const x = (i) => (i / n) * w, y = (wp) => h - (wp / 100) * h;
  const pts = an.ev.map((e, i) => `${x(i).toFixed(1)},${y(e.wp).toFixed(1)}`).join(' ');
  const dots = an.moves.map((m, i) => {
    if (!['mistake', 'blunder'].includes(m.cls) || g.moves[i].color !== g.me) return '';
    return `<circle cx="${x(i + 1)}" cy="${Math.min(h - 6, Math.max(6, y(an.ev[i + 1].wp)))}" r="5" fill="var(--${m.cls})" stroke="#fff" stroke-width="1.5"/>`;
  }).join('');
  graph.innerHTML = `${base}<g clip-path="url(#gc)" class="${fresh && !REDUCED ? 'anim' : ''}"><rect width="${w}" height="${h}" fill="#2a2d33"/>
    <polygon class="area" points="0,${h} ${pts} ${w},${h}" fill="#f1f2f4"/>
    <polyline class="line" points="${pts}" pathLength="1000"/>
    <line x1="0" x2="${w}" y1="${h / 2}" y2="${h / 2}" stroke="#8b919c" stroke-opacity=".5" stroke-width="1"/>
    <line x1="${x(S.ply)}" x2="${x(S.ply)}" y1="0" y2="${h}" stroke="var(--accent)" stroke-width="2"/></g>${dots}`;
}
graph.addEventListener('click', (e) => {
  if (!S.an) return;
  const r = graph.getBoundingClientRect();
  go(Math.round(((e.clientX - r.left) / r.width) * (S.an.ev.length - 1)));
});
new ResizeObserver(() => drawGraph()).observe(graph);

/* ---------- navigation ---------- */
function go(p) {
  if (!S.game) return;
  const n = S.game.moves.length, to = Math.max(0, Math.min(n, p));
  const hadVar = !!S.vr; S.vr = null;
  if (to === S.ply) { if (hadVar) { lastBadge = ''; render(); } return; }
  const stepped = to === S.ply + 1;
  S.ply = to; render();
  if (stepped) {
    const m = S.game.moves[to - 1], a = S.an?.moves[to - 1];
    const bad = a && m.color === S.game.me && (a.cls === 'blunder' || a.cls === 'mistake');
    sound(bad ? 'bad' : m.cap ? 'cap' : 'move');
    if (bad) buzz(a.cls === 'blunder' ? [25, 60, 25] : 20);
  }
}
const step = (d) => (S.vr ? varStep(d) : go(S.ply + d));
$('nav-start').onclick = () => (S.vr ? exitVar() : go(0));
$('nav-prev').onclick = () => step(-1);
$('nav-next').onclick = () => step(1);
$('nav-end').onclick = () => (S.vr ? varStep(S.vr.line.length - S.vr.i) : go(S.game?.moves.length ?? 0));
$('nav-flip').onclick = () => { S.orient = S.orient === 'white' ? 'black' : 'white'; lastBadge = ''; render(); };
document.addEventListener('keydown', (e) => {
  if (S.view !== 'review' || e.target.matches('input,select,textarea')) return;
  if (e.key === 'ArrowLeft') { step(-1); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { step(1); e.preventDefault(); }
  else if (e.key === 'Escape' && S.vr) exitVar();
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(S.game?.moves.length ?? 0);
  else if (e.key === 'f') $('nav-flip').click();
});
// swipe on the board to step through moves
let tx = null;
$('board').addEventListener('touchstart', (e) => {
  const t = e.touches[0], k = cg.getKeyAtDomPos([t.clientX, t.clientY]);
  tx = k && cg.state.pieces.get(k) ? null : t.clientX;
}, { passive: true });
$('board').addEventListener('touchend', (e) => {
  if (tx == null) return;
  const dx = e.changedTouches[0].clientX - tx; tx = null;
  if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
});

/* ---------- batch review ---------- */
const batch = { running: false, stop: false };
async function runBatch() {
  if (batch.running) { toast('Already reviewing in the background.'); return; }
  const todo = S.games.filter((g) => !analyses[g.id]).slice(0, 10);
  if (!todo.length) { toast(S.games.length ? 'Your newest games are all reviewed.' : 'No games loaded yet.'); return; }
  batch.running = true; batch.stop = false;
  $('batchpill').hidden = false; $('act-batch').classList.add('busy');
  let done = 0;
  for (let k = 0; k < todo.length; k++) {
    if (batch.stop) break;
    while (S.busy) await new Promise((r) => setTimeout(r, 400));
    if (batch.stop) break;
    if (analyses[todo[k].id]) continue;
    const res = await analyseGame(todo[k], { silent: true, cancelled: () => batch.stop || S.busy, onStep: (p) => { $('batch-text').textContent = `Reviewing ${k + 1} of ${todo.length} · ${p}%`; } });
    if (!res && !batch.stop) { k--; continue; }
    if (res) done++;
    renderList();
    if (S.view === 'home') renderHome();
    if (S.view === 'coach') renderCoach();
  }
  batch.running = false; $('batchpill').hidden = true; $('act-batch').classList.remove('busy');
  if (done) { toast(`${done} game${done > 1 ? 's' : ''} reviewed. Your coach report is updated.`); buzz([10, 40, 10]); }
}
$('batch-stop').addEventListener('click', () => { batch.stop = true; $('batch-text').textContent = 'Stopping…'; });

/* ---------- coach report ---------- */
function renderCoach() {
  const body = $('coach-body'), recs = myRecs();
  if (recs.length < 3) {
    $('coach-kick').textContent = 'Coach report';
    body.innerHTML = `<div class="card empty-card"><h2>${recs.length ? `${recs.length} of 3 games reviewed` : 'Nothing to analyse yet'}</h2>
      <p class="muted" style="margin:0;max-width:44ch">Review at least 3 games and your coach works out what you’re good at, your weaknesses, and the habits costing you games.</p>
      <button type="button" class="btn" data-batch>Review my newest 10</button></div>`;
    return;
  }
  const R = coachReport(recs);
  $('coach-kick').textContent = `Based on ${R.N} reviewed games`;
  const item = (cls, ic, t, s, extra = '') => `<div class="item"><span class="dot-ic ${cls}">${ic}</span><div><b>${esc(t)}</b><span>${esc(s)}</span>${extra}</div></div>`;
  const maxPer = Math.max(...R.habits.map((h) => h.perGame), 0.01);
  const bars = (rows, fmt) => rows.map((r) => `<div class="bar"><span>${esc(r.l)}</span><div class="t"><div style="width:${Math.max(2, r.v)}%"></div></div><span class="v">${fmt(r)}</span></div>`).join('');
  body.innerHTML = `
    <div class="card-grad rep-hero"><p class="eyebrow-l">Your coach says</p><h2>${esc(R.headline)}</h2>
      <p>Average accuracy ${R.overall.toFixed(1)}% · ${R.wins}W ${R.draws}D ${R.N - R.wins - R.draws}L · ${R.blunders.toFixed(1)} blunders a game</p></div>
    <div class="card focus"><h3 style="font-size:16px">This week’s focus</h3><p>${esc(R.focus)}</p></div>
    <div class="rep-cols">
      <div class="card rep"><h3><span class="dot-ic g">↑</span>You’re good at</h3>${R.good.length ? R.good.map((x) => item('g', '✓', x.title, x.text)).join('') : '<p class="muted">Keep reviewing. Strengths show up after a few more games.</p>'}</div>
      <div class="card rep"><h3><span class="dot-ic w">↓</span>Your weaknesses</h3>${R.weak.length ? R.weak.map((x) => item('w', '↓', x.title, x.text)).join('') : '<p class="muted">No clear weak spot yet. Nice.</p>'}</div>
    </div>
    <div class="card rep"><h3><span class="dot-ic h">!</span>What you struggle with</h3>
      ${R.habits.length ? R.habits.map((x) => item('h', '!', x.title, x.text, `<div class="meter"><div style="width:${(x.perGame / maxPer) * 100}%"></div></div><details><summary>How to fix it</summary><p>${esc(x.advice)}</p></details>`)).join('') : '<p class="muted">No repeated habits found. Your mistakes are one-offs.</p>'}</div>
    <div class="kpis">
      <div class="kpi card"><b id="k-acc">0</b><span>Average accuracy</span></div>
      <div class="kpi card"><b style="color:var(--blunder)" id="k-bl">0</b><span>Blunders per game</span></div>
      <div class="kpi card"><b style="color:var(--mistake)" id="k-mi">0</b><span>Mistakes per game</span></div>
      <div class="kpi card"><b>${R.wins}–${R.draws}–${R.N - R.wins - R.draws}</b><span>Won, drawn, lost</span></div>
    </div>
    <div class="rep-cols">
      <div class="card rep"><h3>Accuracy by phase</h3>${bars(R.phases.map((p) => ({ l: cap(p.p), v: p.acc })), (r) => r.v.toFixed(0))}</div>
      <div class="card rep"><h3>By colour and speed</h3>${bars([...(R.nW ? [{ l: 'As White', v: R.accW }] : []), ...(R.nB ? [{ l: 'As Black', v: R.accB }] : []), ...R.speeds.map((s) => ({ l: cap(s.k), v: s.acc }))], (r) => r.v.toFixed(0))}</div>
      <div class="card rep"><h3>Your openings</h3><p class="note">Green is your score in it.</p>${R.openings.map((o) => `<div class="op"><span class="nm">${esc(o.k)} <span class="muted">· ${o.n}</span></span><span class="sc"><i style="width:${o.score * 100}%"></i></span><b>${Math.round(o.score * 100)}%</b></div>`).join('')}</div>
    </div>`;
  countUp($('k-acc'), R.overall); countUp($('k-bl'), R.blunders); countUp($('k-mi'), R.mistakes);
}

/* ---------- settings sheet ---------- */
function openSheet() {
  const p = prefs.profile || {};
  $('sheet-acct').innerHTML = `${avatar(prefs.user, null, p.avatar)}<div><b>${esc(p.name || prefs.user)}</b><span>${prefs.site === 'chesscom' ? 'Chess.com' : 'Lichess'}</span></div>`;
  for (const r of document.querySelectorAll('input[name=depth]')) r.checked = +r.value === (+prefs.depth || 13);
  $('set-sound').checked = !!prefs.sound; $('set-haptic').checked = !!prefs.haptic;
  const n = Object.keys(analyses).length;
  $('saved-n').textContent = `${n} game${n === 1 ? '' : 's'} on this device`;
  $('sheet').hidden = false; $('sheet-bg').hidden = false;
}
const closeSheet = () => { $('sheet').hidden = true; $('sheet-bg').hidden = true; };
$('me-btn').addEventListener('click', openSheet);
$('act-settings').addEventListener('click', openSheet);
$('sheet-bg').addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });
for (const r of document.querySelectorAll('input[name=depth]')) r.addEventListener('change', () => { prefs.depth = +r.value; savePrefs(); });
$('set-sound').addEventListener('change', (e) => { prefs.sound = e.target.checked; savePrefs(); if (prefs.sound) sound('move'); });
$('set-haptic').addEventListener('change', (e) => { prefs.haptic = e.target.checked; savePrefs(); buzz(15); });
$('clear-reviews').addEventListener('click', () => {
  if (!confirm('Delete all saved reviews on this device? Games can be reviewed again later.')) return;
  analyses = {}; saveAnalyses(); S.an = null; S.graphFor = null; closeSheet(); renderList(); renderHome(); toast('Saved reviews cleared.');
});
$('switch-acct').addEventListener('click', () => {
  closeSheet(); batch.stop = true; S.job++;
  prefs.user = ''; prefs.profile = null; savePrefs();
  S.games = []; S.game = null; S.an = null;
  showOnboard();
});

/* ---------- onboarding ---------- */
function showOnboard() {
  $('shell').hidden = true; $('onboard').hidden = false;
  document.getElementById(prefs.site === 'lichess' ? 'ob-lichess' : 'ob-chesscom').checked = true;
  $('ob-err').textContent = '';
  setTimeout(() => $('ob-user').focus(), 300);
}
function showShell() {
  $('onboard').hidden = true; $('shell').hidden = false;
  route();
}
$('ob-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const user = $('ob-user').value.trim(), site = document.querySelector('input[name=ob-site]:checked').value;
  if (!user) { $('ob-user').focus(); return; }
  const btn = $('ob-go');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span><span>Finding you…</span>'; $('ob-err').textContent = '';
  try {
    const profile = await fetchProfile(site, user);
    prefs = { ...prefs, site, user: profile.name || user, profile }; savePrefs();
    buzz(15);
    location.hash = '#home';
    showShell(); loadGames();
  } catch (err) {
    $('ob-err').textContent = err.message || 'Couldn’t reach the site. Check your connection.';
  } finally { btn.disabled = false; btn.innerHTML = '<span>Continue</span>'; }
});
async function refreshProfile() {
  try { prefs.profile = await fetchProfile(prefs.site, prefs.user); savePrefs(); if (S.view === 'home') renderHome(); } catch {}
}

/* ---------- boot ---------- */
if (prefs.user) { showShell(); loadGames(); refreshProfile(); }
else showOnboard();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
