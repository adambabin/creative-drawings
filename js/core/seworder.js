// Sewing order: the route the needle takes from part to part.
//
// Every jump from one part to the next is a thread to trim by hand, so the jumps should be short
// and should not cross the design. Used when a picture is traced and when a design is optimised.

import { routeChains } from './route.js';

export const JOIN = 5; // lines whose ends are this close (0.5 mm) are sewn in one go, as regenerate() does
export const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

// ---------------------------------------------------------------- sewing order
// Every jump from one part to the next is a thread to trim by hand, so the jumps should be short
// and should not cross the picture.
//
// units: [{ near(p), enter(p) }]  enter() sets entry and exit: where the part starts when the needle
//                                 comes from p, and where it then ends
// from:  where the needle is
// fresh: the thread is new, so the way to the first part is not a jump (it only counts a little,
//        to start near the needle when nothing else decides)
// Returns the units in sewing order, each with `gap` = the length of the jump that leads to it.
export function sewingOrder(units, from, fresh) {
  // always on to the nearest part, measured from where the last one really ended
  let seq = [];
  const rest = units.slice();
  for (let cursor = from; rest.length;) {
    let bi = 0, bd = Infinity;
    rest.forEach((u, i) => { const d = u.near(cursor); if (d < bd) { bd = d; bi = i; } });
    const u = rest.splice(bi, 1)[0];
    u.enter(cursor);
    cursor = u.exit;
    seq.push(u);
  }
  const first = fresh ? 0.2 : 1;
  const walk = (order) => {
    let c = from, total = 0;
    order.forEach((u, i) => { u.from = c; u.enter(c, order[i + 1]); u.gap = dist(c, u.entry); total += u.gap * (i ? 1 : first); c = u.exit; });
    return total;
  };
  let total = walk(seq);

  // Going to the nearest part every time leaves some behind, to be fetched later with a long jump.
  // So look for parts, and runs of parts between two long jumps, that are better sewn at another
  // point of the way or the other way round, until the jumps add up to no less.
  for (let round = 0; round < 80 && seq.length > 2; round++) {
    const n = seq.length;
    const reach = (i, q) => (i ? dist(seq[i - 1].exit, q) : dist(from, q) * first); // the jump to q for the part in place i
    const on = (p, j) => (j < n ? dist(p, seq[j].entry) : 0);                        // the jump from p on to the part in place j
    const marks = seq.map((_, i) => i).filter((i) => i).sort((a, b) => seq[b].gap - seq[a].gap).slice(0, 24);
    const runs = seq.map((_, i) => [i, i]);
    for (const i of [0, ...marks]) for (const j of [...marks, n]) if (j - 1 > i && j - i < n) runs.push([i, j - 1]);
    const moves = [], loose = [];
    for (const [i, j] of runs) {
      const a = seq[i].entry, b = seq[j].exit, now = reach(i, a) + on(b, j + 1);
      const turned = now - reach(i, b) - on(a, j + 1);
      if (i < j && turned > 1) moves.push({ gain: turned, i, j, to: i, turn: true });
      const out = now - (j + 1 < n ? reach(i, seq[j + 1].entry) : 0);
      if (out > 1) loose.push({ i, j, a, b, out });
    }
    // only the runs that cost most where they are now can win much by moving
    loose.sort((p, q) => q.out - p.out);
    for (const { i, j, a, b, out } of loose.slice(0, 40)) {
      for (let to = 0; to <= n; to++) {
        if (to >= i && to <= j + 1) continue;
        const direct = to < n ? reach(to, seq[to].entry) : 0;
        const same = out - (reach(to, a) + on(b, to) - direct), back = out - (reach(to, b) + on(a, to) - direct);
        if (same > 1) moves.push({ gain: same, i, j, to, turn: false });
        if (back > 1) moves.push({ gain: back, i, j, to, turn: true });
      }
    }
    // the gains are estimates (a part may start at another end after the move), so each is checked for real
    moves.sort((p, q) => q.gain - p.gain);
    let better = null;
    for (const m of moves.slice(0, 12)) {
      const run = seq.slice(m.i, m.j + 1);
      if (m.turn) run.reverse();
      const others = seq.slice(0, m.i).concat(seq.slice(m.j + 1));
      const at = m.to <= m.i ? m.to : m.to - run.length;
      const next = others.slice(0, at).concat(run, others.slice(at));
      const t = walk(next);
      if (t < total - 1) { better = next; total = t; break; }
    }
    if (!better) { walk(seq); break; }
    seq = better;
  }
  return seq;
}

// ---------------------------------------------------------------- one line drawing as a part of the route
// A line drawing can start at a loose end. A ring that nothing else is tied to can start anywhere along itself.
// chains: [{ pts, closed }]. The unit keeps its own list of them, which enter() puts in sewing order and direction.
export function lineUnit(lines) {
  const chains = lines.filter((c) => c.pts.length >= 2).map((c) => ({ pts: c.pts, closed: !!c.closed, free: false }));
  if (!chains.length) return null;
  const ends = [];
  chains.forEach((c, i) => { ends.push({ p: c.pts[0], i }); if (!c.closed) ends.push({ p: c.pts[c.pts.length - 1], i }); });
  const starts = [], ring = new Map();
  chains.forEach((c, i) => {
    c.free = c.closed && !ends.some((e) => e.i !== i && dist(e.p, c.pts[0]) <= JOIN);
    for (const p of c.free ? c.pts : ends.filter((e) => e.i === i).map((e) => e.p)) { starts.push(p); if (c.free) ring.set(p, c); }
  });
  const u = { kind: 'line', chains, starts, entry: null, exit: null };
  const nearest = (p) => { let m = Infinity, best = starts[0]; for (const q of starts) { const d = dist(p, q); if (d < m) { m = d; best = q; } } return { q: best, d: m }; };
  u.near = (p) => nearest(p).d;
  // where the sewing starts and ends is worked out once for every point the needle can come in at
  const ways = new Map();
  const way = (q) => {
    let w = ways.get(q);
    if (!w) {
      // rings turn to face the point the needle comes in at: the one it enters, and the others for the jump across
      for (const c of chains) if (c.free) rotate(c, ring.get(q) === c ? q : c.pts.reduce((best, v) => (dist(v, q) < dist(best, q) ? v : best)));
      const c = chains[0];
      if (chains.length === 1) w = { order: [{ c, p: q }], entry: q, exit: c.closed ? q : c.pts[c.pts[0] === q ? c.pts.length - 1 : 0] };
      else w = routed(chains, q);
      ways.set(q, w);
    }
    return w;
  };
  // next: the part that is sewn after this one, where that is known. Starting at the far end can be the shorter way on.
  u.enter = (p, next) => {
    let w = way(nearest(p).q);
    if (next && starts.length <= 8) {
      let best = Infinity;
      for (const q of starts) { const v = way(q), cost = dist(p, v.entry) + next.near(v.exit); if (cost < best - 1e-6) { best = cost; w = v; } }
    }
    chains.splice(0, chains.length, ...w.order.map((o) => o.c));
    for (const { c, p: q } of w.order) { if (c.free) rotate(c, q); else if (!c.closed && c.pts[0] !== q) c.pts = c.pts.slice().reverse(); }
    u.entry = w.entry;
    u.exit = w.exit;
  };
  return u;
}
const rotate = (c, p) => { const i = c.pts.indexOf(p); if (i > 0) c.pts = c.pts.slice(i).concat(c.pts.slice(0, i)); };
// The chains of a line drawing in the order and direction they are sewn in when the needle comes from p.
// regenerate() keeps the lines of a part in the order they are given in where that is a good one, and starts
// each with its first point, so this order is what decides how a part is sewn.
const routed = (chains, p) => {
  const nets = routeChains(chains, JOIN, p), order = [], seen = new Set();
  for (const net of nets) for (const pass of net) { if (!seen.has(pass.i)) { seen.add(pass.i); order.push({ c: chains[pass.i], p: pass.pts[0] }); } }
  const end = nets[nets.length - 1], last = end[end.length - 1];
  return { order, entry: order[0].p, exit: last.closed ? last.pts[0] : last.pts[last.pts.length - 1] };
};

// A new thread starts at the end of its part of the picture that is nearest to the needle.
export const startOf = (units, from) => {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const u of units) for (const p of u.starts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  const wide = x1 - x0 >= y1 - y0, along = (p) => (wide ? p.x + 0.2 * p.y : p.y + 0.2 * p.x);
  let lo = null, hi = null;
  for (const u of units) for (const p of u.starts) { if (!lo || along(p) < along(lo)) lo = p; if (!hi || along(p) > along(hi)) hi = p; }
  return from && dist(from, hi) < dist(from, lo) ? hi : lo;
};
