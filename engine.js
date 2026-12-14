// Stockfish wrapper + evaluation maths.
export class Engine {
  constructor() {
    this.w = new Worker('vendor/stockfish-18-lite-single.js');
    this.listener = null;
    this.w.onmessage = (e) => this.listener && this.listener(String(e.data));
    this.q = this.cmd('uci', 'uciok').then(() => this.cmd('setoption name Hash value 32')).then(() => this.cmd('isready', 'readyok'));
  }
  cmd(c, until) {
    return new Promise((res) => {
      if (!until) { this.w.postMessage(c); res(); return; }
      this.listener = (l) => { if (l.startsWith(until)) { this.listener = null; res(l); } };
      this.w.postMessage(c);
    });
  }
  newGame() { this.q = this.q.then(() => this.cmd('ucinewgame')).then(() => this.cmd('isready', 'readyok')); return this.q; }
  analyse(fen, depth) {
    const run = () => new Promise((res) => {
      let last = null;
      this.listener = (l) => {
        if (l.startsWith('info') && l.includes(' pv ') && !l.includes('bound')) last = l;
        else if (l.startsWith('bestmove')) { this.listener = null; res(parseInfo(last, l)); }
      };
      this.w.postMessage('position fen ' + fen);
      this.w.postMessage('go depth ' + depth);
    });
    const p = this.q.then(run);
    this.q = p.catch(() => {});
    return p;
  }
}
function parseInfo(info, bm) {
  const out = { best: bm.split(' ')[1], pv: [] };
  if (info) {
    const t = info.split(' ');
    const si = t.indexOf('score');
    if (si >= 0) { if (t[si + 1] === 'cp') out.cp = +t[si + 2]; else out.mate = +t[si + 2]; }
    const pi = t.indexOf('pv');
    if (pi >= 0) out.pv = t.slice(pi + 1, pi + 11);
  }
  return out;
}

export const winPct = (cp) => { const c = Math.max(-1000, Math.min(1000, cp)); return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1); };
// engine result is from the side to move; store everything from White's point of view
export function toWhite(r, stm) {
  const s = stm === 'w' ? 1 : -1;
  const e = { best: r.best, pv: r.pv };
  if (r.mate != null) { e.mate = r.mate * s; e.wp = e.mate > 0 ? 100 : 0; }
  else { e.cp = (r.cp ?? 0) * s; e.wp = winPct(e.cp); }
  return e;
}
export function evalLabel(e) {
  if (!e) return '…';
  if (e.end === 'mate') return e.wp > 50 ? '1-0' : '0-1';
  if (e.end === 'draw') return '½-½';
  if (e.mate != null) return (e.mate > 0 ? '+' : '−') + 'M' + Math.abs(e.mate);
  const v = (e.cp ?? 0) / 100;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1);
}
export const moverWp = (e, color) => (color === 'w' ? e.wp : 100 - e.wp);
export const moveAcc = (loss) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
const VAL = { n: 3, b: 3, r: 5, q: 9 };
export function phaseOf(fen, ply) {
  let m = 0;
  for (const ch of fen.split(' ')[0]) { const v = VAL[ch.toLowerCase()]; if (v) m += v; }
  if (m <= 26) return 'endgame';
  return ply < 20 ? 'opening' : 'middlegame';
}
