// Per-game summary and the cross-game coach report.
import { HABITS, PNAME } from './explain.js';

const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const PH = ['opening', 'middlegame', 'endgame'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const mine = (r) => r.moves.map((m, i) => ({ ...m, i })).filter((m) => (m.i % 2 === 0 ? 'w' : 'b') === r.meta.me);
const isErr = (m) => m.cls === 'mistake' || m.cls === 'blunder';

/* ---------- one game ---------- */
export function gameSummary(r, sanOfPly) {
  const my = mine(r);
  const phases = {};
  for (const p of PH) { const ms = my.filter((m) => m.phase === p); if (ms.length >= 3) phases[p] = { acc: avg(ms.map((m) => m.acc)), n: ms.length, err: ms.filter(isErr).length }; }
  const ranked = Object.entries(phases).sort((a, b) => b[1].acc - a[1].acc);
  const lines = [];
  if (ranked.length) {
    const [bp, bv] = ranked[0];
    lines.push({ kind: 'good', text: `${cap(bp)} was your best phase, at ${bv.acc.toFixed(0)}% accuracy.` });
    if (ranked.length > 1) {
      const [wp, wv] = ranked.at(-1);
      if (wv.acc < bv.acc - 4) lines.push({ kind: 'bad', text: `The ${wp} was weaker (${wv.acc.toFixed(0)}%)${wv.err ? `, with ${wv.err} mistake${wv.err > 1 ? 's' : ''} or blunder${wv.err > 1 ? 's' : ''}` : ''}.` });
    }
  }
  const worst = my.filter(isErr).sort((a, b) => b.loss - a.loss)[0];
  if (worst) {
    const t = worst.tags?.[0];
    const why = t && HABITS[t.k] ? HABITS[t.k].label.toLowerCase() : 'a costly misstep';
    lines.push({ kind: 'turn', ply: worst.i + 1, text: `Turning point: ${Math.floor(worst.i / 2) + 1}${worst.i % 2 ? '…' : '.'} ${sanOfPly(worst.i)} (${why}${t?.p ? `, your ${PNAME[t.p]}` : ''}).` });
  } else lines.push({ kind: 'good', text: 'No mistakes or blunders from you. Clean game.' });
  const missed = my.filter((m) => m.tags?.some((t) => ['missed_win', 'missed_fork', 'missed_mate'].includes(t.k))).length;
  if (missed) lines.push({ kind: 'bad', text: `You missed ${missed} chance${missed > 1 ? 's' : ''} to win material or mate.` });
  const shots = my.filter((m) => m.tags?.some((t) => t.k.startsWith('good_'))).length;
  if (shots) lines.push({ kind: 'good', text: `You found ${shots} winning shot${shots > 1 ? 's' : ''}.` });
  return { phases, lines };
}

/* ---------- many games ---------- */
export function coachReport(recs) {
  const N = recs.length;
  const all = recs.flatMap((r) => mine(r).map((m) => ({ ...m, r })));
  const overall = avg(recs.map((r) => r.acc[r.meta.me]));
  const good = [], weak = [], habits = [];

  // phases
  const ph = PH.map((p) => { const ms = all.filter((m) => m.phase === p); return { p, n: ms.length, acc: avg(ms.map((m) => m.acc)), errRate: ms.length ? ms.filter(isErr).length / ms.length : 0 }; }).filter((x) => x.n >= 8);
  const byAcc = [...ph].sort((a, b) => b.acc - a.acc);
  if (byAcc.length) good.push({ title: `${cap(byAcc[0].p)}s`, text: `Your most accurate phase at ${byAcc[0].acc.toFixed(0)}%.`, score: byAcc[0].acc });
  if (byAcc.length > 1 && byAcc.at(-1).acc < byAcc[0].acc - 3) weak.push({ title: `${cap(byAcc.at(-1).p)}s`, text: `Your accuracy drops to ${byAcc.at(-1).acc.toFixed(0)}%, and ${(byAcc.at(-1).errRate * 100).toFixed(1)}% of your moves there are mistakes or blunders.`, score: byAcc.at(-1).acc });

  // punishing mistakes: opponent erred, did you cash in?
  let chances = 0, punished = 0;
  for (const r of recs) r.moves.forEach((m, i) => {
    if ((i % 2 === 0 ? 'w' : 'b') === r.meta.me || !isErr(m) || !r.moves[i + 1]) return;
    chances++; if (['best', 'excellent'].includes(r.moves[i + 1].cls)) punished++;
  });
  if (chances >= 4) {
    const rate = punished / chances;
    if (rate >= 0.6) good.push({ title: 'Punishing mistakes', text: `When your opponent slips, you find the best reply ${(rate * 100).toFixed(0)}% of the time.` });
    else if (rate < 0.45) weak.push({ title: 'Punishing mistakes', text: `Your opponents made ${chances} errors, and you found the best reply only ${(rate * 100).toFixed(0)}% of the time.` });
  }
  // converting winning positions
  const winning = recs.filter((r) => r.maxWp >= 85);
  if (winning.length >= 3) {
    const conv = winning.filter((r) => r.meta.outcome === 'win').length / winning.length;
    if (conv >= 0.8) good.push({ title: 'Converting wins', text: `You won ${(conv * 100).toFixed(0)}% of the games where you got a winning position.` });
    else if (conv < 0.65) weak.push({ title: 'Converting wins', text: `You reached a winning position in ${winning.length} games but only won ${Math.round(conv * winning.length)}.` });
  }
  // colour
  const accW = avg(recs.filter((r) => r.meta.me === 'w').map((r) => r.acc.w)), accB = avg(recs.filter((r) => r.meta.me === 'b').map((r) => r.acc.b));
  const nW = recs.filter((r) => r.meta.me === 'w').length, nB = N - nW;
  if (nW >= 2 && nB >= 2 && Math.abs(accW - accB) >= 3) {
    const [hi, lo] = accW > accB ? ['White', 'Black'] : ['Black', 'White'];
    weak.push({ title: `Playing ${lo}`, text: `You’re ${Math.abs(accW - accB).toFixed(1)} points less accurate with ${lo} than with ${hi}.` });
  }
  // openings
  const ops = {};
  for (const r of recs) { const o = (ops[r.meta.opening] ||= { n: 0, pts: 0, acc: [] }); o.n++; o.pts += r.meta.outcome === 'win' ? 1 : r.meta.outcome === 'draw' ? 0.5 : 0; o.acc.push(r.acc[r.meta.me]); }
  const opList = Object.entries(ops).filter(([, o]) => o.n >= 2).map(([k, o]) => ({ k, n: o.n, score: o.pts / o.n, acc: avg(o.acc) })).sort((a, b) => b.score - a.score || b.acc - a.acc);
  if (opList.length && opList[0].score >= 0.6) good.push({ title: opList[0].k, text: `You score ${(opList[0].score * 100).toFixed(0)}% in it over ${opList[0].n} games.` });
  if (opList.length > 1 && opList.at(-1).score <= 0.4) weak.push({ title: opList.at(-1).k, text: `You score just ${(opList.at(-1).score * 100).toFixed(0)}% in it over ${opList.at(-1).n} games.` });

  // habits from tags
  const counts = {}, pieces = {};
  for (const m of all) for (const t of m.tags || []) {
    if (!HABITS[t.k]) continue;
    counts[t.k] = (counts[t.k] || 0) + 1;
    if (t.p) (pieces[t.k] ||= {})[t.p] = (pieces[t.k][t.p] || 0) + 1;
  }
  const merged = { ...counts };
  if (merged.missed_fork) { merged.missed_win = (merged.missed_win || 0) + merged.missed_fork; delete merged.missed_fork; }
  for (const [k, n] of Object.entries(merged).sort((a, b) => b[1] - a[1])) {
    if (k === 'positional' && Object.keys(merged).length > 2) continue;
    const pc = pieces[k] && Object.entries(pieces[k]).sort((a, b) => b[1] - a[1])[0];
    let text = `${n} time${n > 1 ? 's' : ''} in ${N} games.`;
    if (k === 'hung_piece' && pc) text = `${n} time${n > 1 ? 's' : ''} in ${N} games, most often ${pc[0] === 'p' ? 'pawns' : `your ${PNAME[pc[0]]}`}.`;
    if (k === 'missed_win' && counts.missed_fork) text = `${n} winning chances missed in ${N} games, ${counts.missed_fork} of them forks.`;
    habits.push({ k, n, perGame: n / N, title: HABITS[k].label, text, advice: HABITS[k].advice });
  }
  // time trouble
  const errs = all.filter(isErr), timed = errs.filter((m) => m.clk != null);
  if (timed.length >= 4) {
    const low = timed.filter((m) => m.clk < 0.15).length;
    const movesLow = all.filter((m) => m.clk != null && m.clk < 0.15).length / Math.max(1, all.filter((m) => m.clk != null).length);
    if (low / timed.length >= 0.3 && low / timed.length > movesLow * 1.5) habits.push({ k: 'time', n: low, perGame: low / N, title: 'Time trouble', text: `${(low / timed.length * 100).toFixed(0)}% of your mistakes come with under 15% of your clock left.`, advice: 'Spend less time on routine opening moves so you have time when the position gets sharp.' });
  }
  habits.sort((a, b) => b.perGame - a.perGame);

  // speeds
  const speeds = {};
  for (const r of recs) (speeds[r.meta.speed] ||= []).push(r.acc[r.meta.me]);

  const headline = weak.length && habits.length
    ? `You’re strongest in the ${byAcc[0]?.p || 'opening'}. Your biggest leak: ${habits[0].title.toLowerCase()}.`
    : habits.length ? `Your biggest leak: ${habits[0].title.toLowerCase()}.` : byAcc.length ? `You’re strongest in the ${byAcc[0].p}.` : 'Keep reviewing to build your profile.';
  return {
    N, overall, headline, good: good.slice(0, 4), weak: weak.slice(0, 4), habits: habits.slice(0, 4),
    focus: habits[0] ? habits[0].advice : weak[0] ? 'Replay your losses with the review open and pause at each key moment.' : 'Keep it up, and try longer time controls to push your accuracy higher.',
    phases: ph, accW, accB, nW, nB, speeds: Object.entries(speeds).map(([k, v]) => ({ k, acc: avg(v), n: v.length })),
    openings: Object.entries(ops).sort((a, b) => b[1].n - a[1].n).slice(0, 6).map(([k, o]) => ({ k, n: o.n, acc: avg(o.acc), score: o.pts / o.n })),
    wins: recs.filter((r) => r.meta.outcome === 'win').length, draws: recs.filter((r) => r.meta.outcome === 'draw').length,
    blunders: avg(recs.map((r) => r.counts[r.meta.me].blunder)), mistakes: avg(recs.map((r) => r.counts[r.meta.me].mistake)),
  };
}
