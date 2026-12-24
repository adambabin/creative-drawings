// Optimise the sewing order of a design: fewer thread changes and shorter jumps between parts.
//
// What it may change is the order the parts are sewn in, the end a line starts at, and the order
// of the lines inside a part. It never moves a stitch, and parts of different colours that lie on
// top of each other keep their order, so the design looks the same when it is sewn.

import { regenerate, uid } from './model.js';
import { routeChains } from './route.js';
import { JOIN, dist, sewingOrder, startOf, lineUnit } from './seworder.js';

const CELL = 12; // 1.2 mm: stitches of two parts closer than about this count as lying on top of each other

// a drawn line (not a fill, not edited by hand): it can be sewn from either end, and lines that
// do not touch can be sewn at different points of the route
const isLine = (o) => o.kind === 'path' && !o.edited && o.stitch && o.stitch.type !== 'fill' && Array.isArray(o.paths) && o.paths.length > 0;

// two line parts that sew the same way: one could hold the lines of both
function alike(a, b) {
  if (a === b) return true;
  if (a.color !== b.color || !!a.smooth !== !!b.smooth || (a.visible !== false) !== (b.visible !== false)) return false;
  const ka = Object.keys(a.stitch), kb = Object.keys(b.stitch);
  return ka.length === kb.length && ka.every((k) => a.stitch[k] === b.stitch[k]);
}

// Thread changes, jumps and the length of the jumps (0.1 mm) of parts in sewing order. Hidden parts are not sewn.
export function sewStats(objects) {
  let changes = 0, jumps = 0, length = 0, stitches = 0, prev = null, colour = null;
  for (const o of objects) {
    const st = o.stitches;
    if (o.visible === false || !st || !st.length) continue;
    if (colour !== null && o.color !== colour) changes++;
    else if (prev) { const d = dist(prev, st[0]); if (d > JOIN) { jumps++; length += d; } }
    for (let i = 1; i < st.length; i++) if (st[i].j) { jumps++; length += dist(st[i - 1], st[i]); }
    stitches += st.length;
    prev = st[st.length - 1];
    colour = o.color;
  }
  return { changes, jumps, length, stitches };
}

// where the stitches of a part lie, as cells of a grid
function footprint(o) {
  const cells = new Set();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => {
    cells.add((Math.floor(x / CELL) + 8192) * 16384 + Math.floor(y / CELL) + 8192);
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  };
  const st = o.stitches || [];
  for (let i = 0; i < st.length; i++) {
    add(st[i].x, st[i].y);
    if (!i || st[i].j) continue;
    const a = st[i - 1], b = st[i], n = Math.floor(dist(a, b) / (CELL / 2));
    for (let k = 1; k < n; k++) add(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n);
  }
  return { cells, x0, y0, x1, y1, fat: null };
}
function touching(a, b) {
  if (a.x1 + CELL < b.x0 || b.x1 + CELL < a.x0 || a.y1 + CELL < b.y0 || b.y1 + CELL < a.y0) return false;
  if (!a.fat) {
    a.fat = new Set();
    for (const c of a.cells) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) a.fat.add(c + dx * 16384 + dy);
  }
  for (const c of b.cells) if (a.fat.has(c)) return true;
  return false;
}

// objects: the parts of a design in sewing order
// Returns { objects, changed, before, after }: the parts in their new order (the same array when
// nothing better was found) and the sewStats() of both. The parts passed in are left as they are;
// a part whose lines were put in another order comes back as a copy with the same id, and a part
// that is now sewn at several points of the route comes back in pieces: each piece joins the line
// part it is sewn next to where the two sew the same way, and is a part of its own otherwise.
export function optimizeDesign(objects) {
  const before = sewStats(objects);
  const same = { objects, changed: false, before, after: before };
  const parts = objects.filter((o) => o.stitches && o.stitches.length);
  if (parts.length < 2) return same;

  // ---- what must stay in order: parts of different colours whose stitches lie on top of each other
  const prints = parts.map(footprint);
  const under = parts.map(() => []);
  for (let j = 1; j < parts.length; j++) for (let i = 0; i < j; i++) if (parts[i].color !== parts[j].color && touching(prints[i], prints[j])) under[j].push(i);

  // ---- the pieces the route is made of
  const units = [];
  parts.forEach((o, k) => {
    if (isLine(o)) {
      const lines = o.paths.filter((p) => p.pts && p.pts.length >= 2);
      // lines that meet are sewn in one go and stay together; the others can go their own way
      const nets = lines.length > 1 ? routeChains(lines, JOIN).map((net) => [...new Set(net.map((pass) => pass.i))]) : [[0]];
      let any = false;
      for (const net of nets) {
        const u = lineUnit(net.map((i) => lines[i]));
        if (u) { units.push(Object.assign(u, { o, k })); any = true; }
      }
      if (any) return;
    }
    const entry = o.stitches[0], exit = o.stitches[o.stitches.length - 1];
    units.push({ kind: 'fixed', o, k, entry, exit, starts: [entry], near: (p) => dist(p, entry), enter() {} });
  });

  // ---- the route: one thread after the other, everything of that thread that can be sewn by then
  const left = new Set(units), done = new Set(), seq = [];
  let needle = null;
  while (left.size) {
    const first = left.values().next().value; // the earliest part that is left: nothing under it is still to come
    const round = [...left].filter((u) => u.o.color === first.o.color && under[u.k].every((i) => done.has(i)));
    const order = sewingOrder(round, startOf(round, needle), true);
    for (const u of order) { seq.push(u); left.delete(u); }
    for (const u of round) done.add(u.k);
    needle = order[order.length - 1].exit;
  }

  // ---- the parts again
  // Neighbours on the route that belong to the same part stay one part. A part whose lines are now
  // sewn at several points of the route would come back as many little parts, so each of its pieces
  // joins the line part it is sewn next to, where that has the same thread and stitch settings.
  const runs = [];
  for (const u of seq) {
    const last = runs[runs.length - 1];
    if (u.kind === 'line' && last && last.line && last.src === u.o) last.units.push(u);
    else runs.push({ line: u.kind === 'line', src: u.o, units: [u] });
  }
  const count = new Map();
  for (const r of runs) count.set(r.src, (count.get(r.src) || 0) + 1);
  const groups = [];
  for (const r of runs) {
    const last = groups[groups.length - 1], piece = r.line && count.get(r.src) > 1;
    const fits = r.line && last && last.line && alike(last.src, r.src);
    if (piece && fits && last.host) last.units.push(...r.units);                               // joins the part before it
    else if (r.line && !piece && fits && !last.host) { last.host = r.src; last.src = r.src; last.units.push(...r.units); } // the piece before joins this part
    else groups.push({ line: r.line, src: r.src, host: piece ? null : r.src, units: r.units.slice() });
  }

  const out = [], pieces = new Map();
  let at = null, colour = null;
  groups.forEach((g, gi) => {
    const src = g.src;
    if (!g.line) {
      out.push(src);
      at = g.units[0].exit;
      colour = src.color;
      return;
    }
    // the plan can be a little off: start from where the needle really is
    const next = groups[gi + 1];
    if (at && colour === src.color && g.units[0].from && dist(at, g.units[0].from) > JOIN) g.units[0].enter(at, g.units[1] || (next && next.units[0]));
    const paths = g.units.flatMap((u) => u.chains.map((c) => ({ pts: c.pts, closed: c.closed })));
    const n = g.host ? 0 : pieces.get(src) || 0; // which piece of a part that is sewn in several places
    if (!g.host) pieces.set(src, n + 1);
    let obj = src;
    const asBefore = !n && g.units.every((u) => u.o === src) && paths.length === src.paths.length && paths.every((q, i) => q.pts === src.paths[i].pts);
    if (!asBefore) {
      obj = { ...src, stitch: { ...src.stitch }, paths, stitches: [] };
      if (n) { obj.id = uid(); obj.name = `${src.name} (${n + 1})`; }
      regenerate(obj);
    }
    if (obj.stitches.length) { out.push(obj); at = obj.stitches[obj.stitches.length - 1]; colour = obj.color; }
  });
  for (const o of objects) if (!o.stitches || !o.stitches.length) out.push(o); // nothing to sew: kept, at the end

  const after = sewStats(out);
  const better = after.changes < before.changes || (after.changes === before.changes && after.length < before.length - 10);
  return better ? { objects: out, changed: true, before, after } : same;
}
