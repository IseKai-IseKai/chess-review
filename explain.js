// Turns engine output into human reasons: hanging pieces, forks, bad trades,
// missed wins, mate threats and opening principles. Also tags each move so the
// coach report can count habits across games.
import { Chess } from './vendor/chess.js';

export const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const ATK = { ...VAL, k: 100 };
export const PNAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const other = (c) => (c === 'w' ? 'b' : 'w');

function play(ch, u) {
  if (!u || u.length < 4) return null;
  try { return ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { return null; }
}
export function sanLine(fen, ucis, n = 5) {
  const ch = new Chess(fen), out = [];
  for (const u of (ucis || []).slice(0, n)) { const m = play(ch, u); if (!m) break; out.push(m.san); }
  return out.join(' ');
}
export const sanOf = (fen, u) => sanLine(fen, [u], 1);
function materialFor(ch, color) {
  let s = 0;
  for (const row of ch.board()) for (const p of row) if (p) s += (p.color === color ? 1 : -1) * VAL[p.type];
  return s;
}
// material swing for `color` along an engine line, settled at quiet moments
function lineMaterial(fen, ucis, color, max = 10, base) {
  const ch = new Chess(fen), start = materialFor(ch, color), moves = [];
  let settled = start;
  const line = (ucis || []).slice(0, max);
  line.forEach((u, k) => {
    if (moves.length !== k) return;
    const m = play(ch, u); if (!m) return;
    moves.push(m);
    const quiet = !m.captured && !m.promotion && !ch.inCheck();
    if (quiet || k === line.length - 1) settled = materialFor(ch, color);
  });
  return { delta: settled - (base ?? start), moves };
}
function isHanging(ch, sq) {
  const p = ch.get(sq); if (!p || p.type === 'k') return false;
  const att = ch.attackers(sq, other(p.color)); if (!att.length) return false;
  if (!ch.attackers(sq, p.color).length) return true;
  return Math.min(...att.map((s) => ATK[ch.get(s).type])) < VAL[p.type];
}
function hangingPieces(ch, color) {
  const out = [];
  for (const row of ch.board()) for (const p of row) if (p && p.color === color && p.type !== 'p' && isHanging(ch, p.square)) out.push(p);
  return out;
}
function forkTargets(ch, sq) {
  const p = ch.get(sq); if (!p) return [];
  const t = [];
  for (const row of ch.board()) for (const q of row) {
    if (!q || q.color === p.color || q.type === 'p') continue;
    if (!ch.attackers(q.square, p.color).includes(sq)) continue;
    if (q.type === 'k' || VAL[q.type] > VAL[p.type] || !ch.attackers(q.square, q.color).length) t.push(q);
  }
  return t;
}
const list = (ps, poss) => {
  const names = ps.map((p) => (p.type === 'k' ? 'king' : PNAME[p.type]));
  return `${poss} ${names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names[0]}`;
};
export function matWord(n) {
  if (n >= 9) return 'a queen’s worth of material';
  if (n >= 6) return 'a lot of material';
  if (n >= 5) return 'a rook';
  if (n === 4) return 'a piece and a pawn';
  if (n === 3) return 'a piece';
  if (n === 2) return 'two pawns';
  return 'a pawn';
}
function isPassed(ch, sq, color) {
  const f = sq.charCodeAt(0), r = +sq[1], dir = color === 'w' ? 1 : -1;
  for (let ff = f - 1; ff <= f + 1; ff++) for (let rr = r + dir; rr >= 1 && rr <= 8; rr += dir) {
    const p = ch.get(String.fromCharCode(ff) + rr);
    if (p && p.type === 'p' && p.color !== color) return false;
  }
  return true;
}
const voice = (you) => (you ? { poss: 'your', subj: 'you', opp: 'your opponent', Subj: 'You', oppPoss: 'their' } : { poss: 'their', subj: 'they', opp: 'you', Subj: 'They', oppPoss: 'your' });

// Why a move (played or suggested) is good. `e` is the eval after it, White POV.
function goodReason(fen, uci, line, color, ply, e, you, base) {
  const V = voice(you);
  const before = new Chess(fen), ch = new Chess(fen);
  const m = play(ch, uci); if (!m) return null;
  const sgn = color === 'w' ? 1 : -1;
  if (e && e.mate != null && e.mate * sgn > 0) return { text: `it forces checkmate in ${Math.abs(e.mate)} (${sanLine(fen, line, Math.min(9, Math.abs(e.mate) * 2 - 1))})`, tag: 'mate' };
  const gain = lineMaterial(fen, line, color, 10, base).delta;
  if (gain >= 1) {
    if (m.captured && isHanging(before, m.to)) return { text: `it takes the undefended ${PNAME[m.captured]} on ${m.to}`, tag: 'won_material' };
    const ft = forkTargets(ch, m.to);
    if (ft.length >= 2) return { text: `it forks the ${list(ft, '').trim()}, so something falls`, tag: 'fork' };
    return { text: `it wins ${matWord(gain)} by force (${sanLine(fen, line, 5)})`, tag: 'won_material' };
  }
  if (m.san.startsWith('O-O')) return { text: `it gets ${V.poss} king safe and connects the rooks`, tag: 'castled' };
  const hungBefore = hangingPieces(before, color), hungAfter = hangingPieces(ch, color);
  const saved = hungBefore.find((p) => !hungAfter.some((q) => q.type === p.type) );
  if (saved) return { text: saved.square === m.from ? `it moves ${V.poss} ${PNAME[saved.type]} out of danger` : `it protects ${V.poss} ${PNAME[saved.type]} on ${saved.square}, which was under attack`, tag: 'defended' };
  if (ply < 20 && 'nb'.includes(m.piece) && '18'.includes(m.from[1])) return { text: 'it develops a piece towards the centre', tag: 'developed' };
  if (ply < 16 && m.piece === 'p' && 'de'.includes(m.to[0])) return { text: 'it stakes a claim in the centre', tag: 'centre' };
  if (m.captured && materialFor(before, color) >= 2) return { text: `trading when ${V.subj}’re ahead makes the extra material count`, tag: 'simplify' };
  if (m.piece === 'p' && isPassed(ch, m.to, color) && ply > 40) return { text: 'it pushes a passed pawn closer to promotion', tag: 'passer' };
  const threats = hangingPieces(ch, other(color));
  if (threats.length) return { text: `it attacks the ${PNAME[threats[0].type]} on ${threats[0].square}`, tag: 'threat' };
  if (m.san.includes('+')) return { text: 'it keeps the initiative with check', tag: 'check' };
  const wp = e ? (color === 'w' ? e.wp : 100 - e.wp) : 50;
  return { text: wp > 70 ? `it keeps ${V.poss} advantage under control` : wp < 30 ? 'it puts up the most resistance' : 'it keeps the position balanced', tag: 'solid' };
}

/**
 * ctx: { fen, uci, color, ply, cls, before, after, prev (this side's earlier moves), you }
 * returns { why: string[], better: string|null, tags: [{k, p?}] }
 */
export function analyseMove(ctx) {
  const { fen, uci, color, ply, cls, before, after, you } = ctx;
  const V = voice(you);
  const out = { why: [], better: null, tags: [] };
  if (cls === 'forced') { out.why.push('It was the only legal move.'); return out; }
  const chA = new Chess(fen), m = play(chA, uci);
  if (!m) return out;
  if (chA.isCheckmate()) { out.why.push(`${m.san} is checkmate. Game over.`); out.tags.push({ k: 'good_mate' }); return out; }
  const fenAfter = chA.fen();
  const sgn = color === 'w' ? 1 : -1;
  const mateFor = (e) => (e && e.mate != null ? e.mate * sgn : null);
  const bMate = mateFor(before), aMate = mateFor(after);
  const bestSan = before.best ? sanOf(fen, before.best) : '';
  // a recapture only restores the balance: measure gains against the position before the opponent's last move
  const base = ctx.prevFen ? Math.max(materialFor(new Chess(fen), color), materialFor(new Chess(ctx.prevFen), color)) : undefined;
  const afterPv = after.pv || [];

  if (['best', 'excellent'].includes(cls) || (cls === 'good' && bestSan === m.san)) {
    const r = goodReason(fen, uci, [uci, ...afterPv], color, ply, after, you, base);
    out.why.push(`${cap(m.san)} ${cls === 'best' ? 'is the strongest move' : 'is a strong move'}: ${r ? r.text : 'it keeps everything under control'}.`);
    if (r && ['won_material', 'fork', 'mate'].includes(r.tag)) out.tags.push({ k: 'good_' + r.tag });
    return out;
  }
  if (cls === 'good') {
    const r = goodReason(fen, before.best, before.pv || [], color, ply, before, you, base);
    out.why.push(`${cap(m.san)} is fine and doesn’t change much.`);
    if (bestSan) out.better = `${bestSan} was slightly more precise${r ? ` because ${r.text}` : ''}.`;
    return out;
  }

  // inaccuracy / mistake / blunder
  if (bMate > 0 && !(aMate > 0)) {
    out.tags.push({ k: 'missed_mate' });
    out.why.push(`${V.Subj} had a forced checkmate in ${bMate}, and this lets it go.`);
    out.better = `Mate was ${sanLine(fen, before.pv, Math.min(9, bMate * 2 - 1))}.`;
  }
  let playedDelta = 0;
  if (aMate != null && aMate < 0) {
    out.tags.push({ k: 'allowed_mate' });
    out.why.push(`It allows a forced checkmate in ${-aMate}: ${sanLine(fenAfter, afterPv, Math.min(9, -aMate * 2))}.`);
  } else {
    const played = lineMaterial(fen, [uci, ...afterPv], color);
    playedDelta = played.delta;
    // trust the engine over a long noisy line: small slips rarely lose a whole piece
    if (played.delta <= -1 && (cls !== 'inaccuracy' || played.delta >= -2)) {
      const oppMoves = played.moves.slice(1);
      const reply = oppMoves[0];
      const firstCap = oppMoves.find((x) => x.color !== color && x.captured);
      const lost = matWord(-played.delta);
      if (m.captured && reply && reply.captured && reply.to === m.to) {
        out.tags.push({ k: 'bad_trade', p: m.piece });
        out.why.push(`Taking on ${m.to} doesn’t work: after ${reply.san} ${V.subj} come out ${lost} down.`);
      } else if (firstCap && firstCap.to === m.to && firstCap.captured === m.piece && -played.delta >= VAL[m.piece] - 1) {
        out.tags.push({ k: 'hung_piece', p: m.piece });
        out.why.push(`It puts ${V.poss} ${PNAME[m.piece]} on ${m.to}, where ${firstCap.san} simply wins it.`);
      } else if (firstCap && isHanging(chA, firstCap.to) && -played.delta >= VAL[firstCap.captured] - 1) {
        out.tags.push({ k: 'hung_piece', p: firstCap.captured });
        out.why.push(`It leaves ${V.poss} ${PNAME[firstCap.captured]} on ${firstCap.to} undefended, and ${firstCap.san} picks it up.`);
      } else if (reply && (() => { const c = new Chess(fenAfter); play(c, afterPv[0]); return forkTargets(c, reply.to).length >= 2 ? (out._fork = forkTargets(c, reply.to)) : null; })()) {
        out.tags.push({ k: 'fork_allowed' });
        out.why.push(`It allows ${reply.san}, a fork that hits ${list(out._fork, V.poss)}. ${V.Subj} lose ${lost}.`);
      } else if (oppMoves.some((x) => x.promotion)) {
        out.tags.push({ k: 'promotion_allowed' });
        out.why.push(`It lets ${V.opp} push a pawn through to promote (${sanLine(fenAfter, afterPv, 5)}).`);
      } else {
        out.tags.push({ k: 'lost_material' });
        out.why.push(`It walks into ${sanLine(fenAfter, afterPv, 4)}, and ${V.subj} lose ${lost}.`);
      }
    }
  }
  // missed a winning shot?
  if (!(bMate > 0) && before.pv?.length) {
    const bestGain = lineMaterial(fen, before.pv, color, 10, base).delta;
    const playedGain = lineMaterial(fen, [uci, ...afterPv], color, 10, base).delta;
    if (bestGain >= 1 && bestGain - playedGain >= 1) {
      const r = goodReason(fen, before.best, before.pv, color, ply, before, you, base);
      out.tags.push({ k: r?.tag === 'fork' ? 'missed_fork' : 'missed_win' });
      out.better = `${bestSan} was much stronger: ${r ? r.text : `it wins ${matWord(bestGain)}`}.`;
    }
  }
  if (!out.why.length) positional(ctx, m, chA, out, V);
  if (!out.better && bestSan && bestSan !== m.san) {
    const r = goodReason(fen, before.best, before.pv || [], color, ply, before, you, base);
    out.better = `Better was ${bestSan}${r ? `: ${r.text}` : ''}.`;
  }
  return out;
}

function positional(ctx, m, chA, out, V) {
  const { color, ply, before, after, prev = [] } = ctx;
  const wpB = color === 'w' ? before.wp : 100 - before.wp, wpA = color === 'w' ? after.wp : 100 - after.wp;
  const castle = ctx.fen.split(' ')[2];
  const hadRights = color === 'w' ? /[KQ]/.test(castle) : /[kq]/.test(castle);
  const king = chA.board().flat().find((p) => p && p.type === 'k' && p.color === color);
  if (m.piece === 'k' && !m.san.startsWith('O-O') && hadRights && ply < 40) {
    out.tags.push({ k: 'king_safety' });
    out.why.push(`Moving the king gives up castling and leaves it stuck in the centre.`);
  } else if (m.piece === 'q' && ply < 14) {
    out.tags.push({ k: 'early_queen' });
    out.why.push(`Bringing the queen out this early lets ${V.opp} develop with tempo by attacking it.`);
  } else if (ply < 20 && m.piece !== 'p' && prev.some((p) => p.to === m.from)) {
    out.tags.push({ k: 'development' });
    out.why.push(`That piece has already moved. In the opening it’s usually better to bring out a new one.`);
  } else if (m.piece === 'p' && king && 'fgh'.includes(m.from[0]) && 'gh'.includes(king.square[0]) && Math.abs(+m.from[1] - +king.square[1]) <= 2) {
    out.tags.push({ k: 'king_safety' });
    out.why.push(`This pawn move loosens the cover in front of ${V.poss} king.`);
  } else if (wpB >= 70 && wpA < 62) {
    out.tags.push({ k: 'let_slip' });
    out.why.push(`${V.Subj} were clearly better, and this gives a lot of that back.`);
  } else {
    out.tags.push({ k: 'positional' });
    const reply = after.best ? sanOf(chA.fen(), after.best) : '';
    out.why.push(`Nothing is lost straight away, but it gives ${V.opp} ${reply ? `the chance to play ${reply}` : 'a free hand'} and the position swings ${wpA < wpB - 15 ? 'clearly' : 'a little'} ${V.oppPoss} way.`);
  }
}
const cap = (s) => s;

/* ---------- tag vocabulary for reports ---------- */
export const HABITS = {
  hung_piece: { label: 'Leaving pieces undefended', advice: 'Before every move, ask: what does this move leave unprotected? Check every piece the opponent attacks.' },
  missed_win: { label: 'Missing winning tactics', advice: 'Do 10 minutes of puzzles a day, and look for checks, captures and threats before you move.' },
  missed_fork: { label: 'Missing forks', advice: 'Look for squares where one piece hits two targets, especially knight jumps near the enemy king and queen.' },
  fork_allowed: { label: 'Walking into forks', advice: 'Watch for loose pieces on the same colour or a knight’s jump apart. They are fork targets.' },
  allowed_mate: { label: 'Overlooking mating threats', advice: 'When the opponent’s pieces gather near your king, check their forcing moves first.' },
  missed_mate: { label: 'Missing checkmates', advice: 'When the enemy king is exposed, calculate every check. Mating patterns puzzles help a lot.' },
  bad_trade: { label: 'Captures that lose material', advice: 'Before capturing, count attackers and defenders on that square.' },
  lost_material: { label: 'Losing material to sequences', advice: 'Look one move deeper: after your move, what is their most forcing reply?' },
  king_safety: { label: 'King safety', advice: 'Castle early and avoid pushing the pawns in front of your castled king without a reason.' },
  early_queen: { label: 'Bringing the queen out early', advice: 'Develop knights and bishops first; let the queen join once the position is set.' },
  development: { label: 'Slow development', advice: 'In the first 10 moves, move each piece once, castle, and connect the rooks.' },
  let_slip: { label: 'Letting winning positions slip', advice: 'When ahead, slow down: trade pieces, remove counterplay, and avoid unnecessary risks.' },
  promotion_allowed: { label: 'Stopping passed pawns', advice: 'In endgames, blockade passed pawns early with your king or a piece.' },
  positional: { label: 'Drifting without a plan', advice: 'Find the worst-placed piece and improve it. Study a few annotated master games.' },
};
