// Turns the result of traceImage() into design parts with sensible stitches.

import { makePath, stitchPreset, satinAngle } from './model.js';
import { nearestThread } from './threads.js';
import { routeChains } from './route.js';

const KEEP = 16;          // most parts of one colour and kind; where a picture has more, neighbours are combined
const JOIN = 5;           // lines whose ends are this close (0.5 mm) are sewn in one go, as regenerate() does
const SATIN_FILL_MAX = 6; // mm: areas no wider than this get satin stitches when the choice is left to the app
const SATIN_LINE_MIN = 1.5; // mm: strokes at least this wide become satin columns

const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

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
function sewingOrder(units, from, fresh) {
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

// res:   result of traceImage()
// place: { x, y, w } centre and width of the picture in design units (0.1 mm)
// fill:  'auto' | 'fill' | 'satin'            stitch for solid areas
// line:  'auto' | 'run' | 'bean' | 'satin'    stitch for lines
// threads: optional Brother colour index per palette entry
export function objectsFromTrace(res, { place, fill = 'auto', line = 'auto', threads = null } = {}) {
  const k = place.w / res.width;
  const pxPerMm = 10 / k;
  const map = (p) => ({ x: place.x + (p.x - res.width / 2) * k, y: place.y + (p.y - res.height / 2) * k });
  const thread = (ci) => (threads && threads[ci]) || nearestThread(...res.palette[ci].rgb);

  // stitch settings for one traced item, or for several that are combined into one part
  const stitchFor = (kind, items, paths) => {
    if (kind === 'area') {
      const thick = Math.max(...items.map((it) => it.thick)) / pxPerMm;
      const satin = fill === 'satin' || (fill === 'auto' && thick <= SATIN_FILL_MAX);
      const stitch = stitchPreset(satin ? 'satinfill' : 'fill');
      if (satin) stitch.angle = satinAngle({ kind: 'path', smooth: false, paths });
      return stitch;
    }
    const widths = items.map((it) => it.width / pxPerMm).sort((a, b) => a - b);
    const width = widths[widths.length >> 1];
    const outline = items.every((it) => it.outline);
    const type = line === 'auto' ? (!outline && width >= SATIN_LINE_MIN ? 'satin' : 'bean') : line;
    const stitch = stitchPreset(type);
    // the column width is kept on thin lines too, so switching one to satin later starts from a width that suits it
    stitch.width = Math.round(Math.max(15, Math.min(80, (outline ? 2.5 : width < SATIN_LINE_MIN ? 2 : width) * 10)));
    return stitch;
  };
  // items that get different stitches on their own are not combined into one part
  const classOf = (it) => {
    if (it.kind === 'area') return fill === 'satin' || (fill === 'auto' && it.thick / pxPerMm <= SATIN_FILL_MAX) ? 'satin' : 'fill';
    return line === 'auto' ? (!it.outline && it.width / pxPerMm >= SATIN_LINE_MIN ? 'satin' : 'bean') : line;
  };

  // ---- one traced item, ready to be put in sewing order
  // A solid area starts and ends where its stitches do, so they are made straight away.
  const areaUnit = (it) => {
    const paths = it.rings.map((r) => ({ pts: r.map(map), closed: true }));
    const obj = makePath({ name: 'Shape', color: thread(it.color), stitch: stitchFor('area', [it], paths), paths, smooth: false });
    if (obj.stitches.length < 2) return null;
    const entry = obj.stitches[0], exit = obj.stitches[obj.stitches.length - 1];
    return { kind: 'area', it, cls: classOf(it), paths, obj, entry, exit, starts: [entry], near: (p) => dist(p, entry), enter() {} };
  };
  // A line drawing can start at a loose end. A ring that nothing else is tied to can start anywhere along itself.
  const lineUnit = (it) => {
    const chains = it.chains.filter((c) => c.pts.length >= 2).map((c) => ({ pts: c.pts.map(map), closed: !!c.closed, free: false }));
    if (!chains.length) return null;
    const ends = [];
    chains.forEach((c, i) => { ends.push({ p: c.pts[0], i }); if (!c.closed) ends.push({ p: c.pts[c.pts.length - 1], i }); });
    const starts = [], ring = new Map();
    chains.forEach((c, i) => {
      c.free = c.closed && !ends.some((e) => e.i !== i && dist(e.p, c.pts[0]) <= JOIN);
      for (const p of c.free ? c.pts : ends.filter((e) => e.i === i).map((e) => e.p)) { starts.push(p); if (c.free) ring.set(p, c); }
    });
    const u = { kind: 'line', it, cls: classOf(it), chains, starts, entry: null, exit: null };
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
  };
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

  // ---- parts: neighbours on the way stay together, split where the jumps are longest
  const split = (seq, most) => {
    const cut = new Set();
    for (let i = 1; i < seq.length; i++) if (seq[i].cls !== seq[i - 1].cls) cut.add(i);
    const free = seq.map((_, i) => i).filter((i) => i && !cut.has(i)).sort((a, b) => seq[b].gap - seq[a].gap);
    for (const i of free) { if (cut.size >= most - 1) break; cut.add(i); }
    const groups = [];
    seq.forEach((u, i) => { if (!i || cut.has(i)) groups.push([]); groups[groups.length - 1].push(u); });
    return groups;
  };
  const arrange = (units, from) => {
    if (!units.length) return [];
    const seq = sewingOrder(units, from, true);
    if (seq.filter((u, i) => !i || u.cls !== seq[i - 1].cls).length <= KEEP) return split(seq, KEEP);
    // the stitch types take turns too often to keep them apart in one go: one type after the other
    const classes = [...new Set(seq.map((u) => u.cls))], groups = [];
    let left = KEEP;
    classes.forEach((cls, i) => {
      const mine = units.filter((u) => u.cls === cls), later = classes.length - 1 - i;
      const share = later ? Math.max(1, Math.min(left - later, Math.round((KEEP * mine.length) / units.length))) : left;
      left -= share;
      const s = sewingOrder(mine, from, !i);
      from = s[s.length - 1].exit;
      groups.push(...split(s, share));
    });
    return groups;
  };
  // Shapes and lines of one colour never touch, so each shape is sewn on the way past instead of in a round of its own.
  const weave = (lines, shapes, from) => {
    const seq = lines.slice();
    const head = (g) => g[0].entry, tail = (g) => g[g.length - 1].exit;
    for (const g of shapes) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i <= seq.length; i++) {
        const a = i ? tail(seq[i - 1]) : from, b = i < seq.length ? head(seq[i]) : null, w = i ? 1 : 0.2;
        const d = dist(a, head(g)) * w + (b ? dist(tail(g), b) - dist(a, b) * w : 0);
        if (d < bd) { bd = d; bi = i; }
      }
      seq.splice(bi, 0, g);
    }
    return seq;
  };
  // A new thread starts at the end of its part of the picture that is nearest to the needle.
  const startOf = (units, from) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const u of units) for (const p of u.starts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
    const wide = x1 - x0 >= y1 - y0, along = (p) => (wide ? p.x + 0.2 * p.y : p.y + 0.2 * p.x);
    let lo = null, hi = null;
    for (const u of units) for (const p of u.starts) { if (!lo || along(p) < along(lo)) lo = p; if (!hi || along(p) > along(hi)) hi = p; }
    return from && dist(from, hi) < dist(from, lo) ? hi : lo;
  };

  // ---- the design
  const objects = [];
  const count = { area: 0, line: 0 };
  let needle = null;
  const add = (group, after) => {
    const kind = group[0].kind, many = group.length > 1, colour = thread(group[0].it.color), items = group.map((u) => u.it);
    let obj;
    if (kind === 'area') {
      obj = group[0].obj;
      if (many) {
        const paths = group.flatMap((u) => u.paths);
        obj = makePath({ name: 'Shapes', color: colour, stitch: stitchFor('area', items, paths), paths, smooth: false });
      }
    } else {
      // the plan can be a little off, for one where a shape is sewn in between: start from where the needle really is
      if (needle && dist(needle, group[0].from) > JOIN) group[0].enter(needle, group[1] || after);
      const chains = group.flatMap((u) => u.chains);
      const paths = chains.map((c) => ({ pts: c.pts, closed: c.closed }));
      obj = makePath({ name: 'Lines', color: colour, stitch: stitchFor('line', items, paths), paths, smooth: false });
    }
    if (obj.stitches.length < 2) return;
    obj.name = `${kind === 'area' ? 'Shape' : 'Line'}${many ? 's' : ''} ${++count[kind]}`;
    objects.push(obj);
    needle = obj.stitches[obj.stitches.length - 1];
  };

  const colours = res.palette.map((_, i) => i);
  const units = { area: colours.map(() => []), line: colours.map(() => []) };
  for (const it of res.items) {
    if (!units[it.kind] || !units[it.kind][it.color]) continue;
    const u = it.kind === 'area' ? areaUnit(it) : lineUnit(it);
    if (u) units[it.kind][it.color].push(u);
  }
  // Solid areas are sewn before the lines that sit on top of them. One colour can have its areas last and its
  // lines first: that saves a change of thread, and its shapes and lines are then sewn in a single round.
  const both = colours.find((ci) => units.area[ci].length && units.line[ci].length);
  const rounds = [];
  for (const ci of colours) if (ci !== both && units.area[ci].length) rounds.push({ area: units.area[ci], line: [] });
  if (both !== undefined) rounds.push({ area: units.area[both], line: units.line[both] });
  for (const ci of colours) if (ci !== both && units.line[ci].length) rounds.push({ area: [], line: units.line[ci] });
  for (const r of rounds) {
    const from = startOf([...r.area, ...r.line], needle);
    const shapes = arrange(r.area, from), lines = arrange(r.line, from);
    const groups = lines.length ? weave(lines, shapes, from) : shapes;
    groups.forEach((group, i) => add(group, groups[i + 1] && groups[i + 1][0]));
  }
  return objects;
}
