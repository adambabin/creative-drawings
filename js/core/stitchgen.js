// Stitch generators: turn shapes into needle points.
// A stitch is {x, y} in 0.1 mm units; `j: true` marks a point reached by a jump (thread trimmed, no sewing).

import { dist, lerp, dedupe, resample, cumulative, pointAt } from './geom.js';

export const DEFAULTS = {
  run: { type: 'run', len: 25, repeats: 1, locks: true },
  bean: { type: 'run', len: 25, repeats: 3, locks: true },
  satin: { type: 'satin', width: 35, spacing: 4, underlay: true, locks: true },
  fill: { type: 'fill', angle: 45, spacing: 4, len: 35, underlay: true, pull: 2, locks: true },
  satinfill: { type: 'fill', angle: 45, spacing: 4, len: 70, underlay: false, pull: 2, locks: true },
};

const MIN_STITCH = 3; // 0.3 mm: anything shorter is merged away

// ---------------------------------------------------------------- running stitch
export function genRun(pts, { len = 25, repeats = 1, closed = false } = {}) {
  const base = resample(pts, Math.max(5, len), closed, 28, 1.5);
  if (base.length < 2) return base;
  if (repeats <= 1) return base;
  // bean / triple stitch: every segment is sewn forward, back, forward (repeats = 3, 5 ...)
  const out = [base[0]];
  for (let i = 1; i < base.length; i++) {
    const a = base[i - 1], b = base[i];
    for (let r = 0; r < repeats; r++) out.push(r % 2 === 0 ? { x: b.x, y: b.y } : { x: a.x, y: a.y });
  }
  return out;
}

// ---------------------------------------------------------------- satin column along a centre line
export function genSatin(pts, { width = 35, spacing = 4, underlay = true, closed = false } = {}) {
  let line = dedupe(pts);
  if (line.length < 2) return [];
  if (closed) line = dedupe(line.concat([{ x: line[0].x, y: line[0].y }]));
  const cum = cumulative(line);
  const L = cum[cum.length - 1];
  if (L < 1) return [];
  const half = Math.max(2, width / 2);
  const delta = Math.min(Math.max(half * 0.8, 3), L / 4);
  const at = (d) => {
    if (closed) d = ((d % L) + L) % L;
    return pointAt(line, cum, d);
  };
  const normalAt = (d) => {
    let a, b;
    if (closed) { a = at(d - delta); b = at(d + delta); }
    else { a = at(Math.max(0, d - delta)); b = at(Math.min(L, d + delta)); }
    let tx = b.x - a.x, ty = b.y - a.y;
    const l = Math.hypot(tx, ty) || 1;
    tx /= l; ty /= l;
    return { x: -ty, y: tx };
  };
  const out = [];
  if (underlay && half >= 6) {
    // centre-run underlay: there and back, so the column still starts at the path start
    const fwd = resample(line, 20, false, 28, 1.5);
    for (const p of fwd) out.push(p);
    for (let i = fwd.length - 2; i >= 0; i--) out.push({ x: fwd[i].x, y: fwd[i].y });
  }
  const n = Math.max(2, Math.ceil(L / (Math.max(2, spacing) / 2)));
  for (let i = 0; i <= n; i++) {
    const d = (L * i) / n;
    const c = at(d), nn = normalAt(d);
    const s = i % 2 === 0 ? -half : half;
    out.push({ x: c.x + nn.x * s, y: c.y + nn.y * s });
  }
  return out;
}

// ---------------------------------------------------------------- fill (tatami / long-stitch)
// rings: array of closed rings (arrays of points); inner rings wound the other way are holes.
// Returns an array of runs; consecutive runs must be joined with a jump.
//
// The shape is sliced into rows. Rows are grouped into sections that can be sewn back and forth
// without lifting the needle. To get from one section to the next the thread
//   1. goes straight there if that path will be covered by rows sewn later, otherwise
//   2. runs along the edge of the shape (and along rows) so it does not lie across finished rows.
// Only shapes made of separate islands need a jump.
export function fillRuns(rings, { angle = 45, spacing = 4, len = 35, inset = 0, pull = 0, hideTravel = true } = {}) {
  spacing = Math.max(2, spacing);
  len = Math.max(10, len);
  const a = (-angle * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const rot = rings
    .map((r) => dedupe(r).map((p) => ({ x: p.x * ca - p.y * sa, y: p.x * sa + p.y * ca })))
    .filter((r) => r.length >= 3);
  if (!rot.length) return [];
  let ymin = Infinity, ymax = -Infinity;
  for (const r of rot) for (const p of r) { if (p.y < ymin) ymin = p.y; if (p.y > ymax) ymax = p.y; }
  if (!(ymax - ymin > 0)) return [];

  // edge table: [x0, y0, x1, y1, winding, ring, index of the edge's first vertex, reversed]
  // (non-zero winding rule: overlapping outlines fill solid, counter-wound inner rings are holes)
  const edges = [];
  rot.forEach((r, ri) => {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const p = r[j], q = r[i];
      if (p.y === q.y) continue;
      edges.push(p.y < q.y ? [p.x, p.y, q.x, q.y, 1, ri, j, 0] : [q.x, q.y, p.x, p.y, -1, ri, j, 1]);
    }
  });
  edges.sort((e, f) => e[1] - f[1]);

  // rows are aligned to a global grid so neighbouring shapes line up
  const k0 = Math.ceil((ymin + 0.01) / spacing - 0.5);
  const rows = [];
  for (let k = k0; ; k++) {
    const y = (k + 0.5) * spacing;
    if (y >= ymax) break;
    const xs = [];
    for (const e of edges) {
      if (e[1] > y) break;
      if (y < e[3]) {
        const t = (y - e[1]) / (e[3] - e[1]);
        // u = position of the crossing along its ring (vertex index + fraction)
        xs.push([e[0] + t * (e[2] - e[0]), e[4], e[5], e[6] + (e[7] ? 1 - t : t)]);
      }
    }
    xs.sort((m, n) => m[0] - n[0]);
    const segs = [];
    let wind = 0, startX = 0, startP = null;
    for (const [x, dir, ri, u] of xs) {
      const before = wind;
      wind += dir;
      if (before === 0 && wind !== 0) { startX = x; startP = { ri, u }; }
      else if (before !== 0 && wind === 0) {
        const sa2 = startX + inset - pull, sb = x - inset + pull;
        if (sb - sa2 >= 2) {
          const prevSeg = segs[segs.length - 1];
          if (prevSeg && sa2 <= prevSeg.b) { if (sb > prevSeg.b) { prevSeg.b = sb; prevSeg.pb = { ri, u }; } }
          else segs.push({ a: sa2, b: sb, y, k, pa: startP, pb: { ri, u } });
        }
      }
    }
    rows.push(segs);
  }

  // group row segments into sections that can be sewn back and forth without lifting the needle
  const sections = [];
  let active = [];
  for (const cur of rows) {
    for (const s of active) s.next = [];
    for (const c of cur) {
      c.prev = [];
      for (const s of active) {
        if (c.a < s.last.b && s.last.a < c.b) { c.prev.push(s); s.next.push(c); }
      }
    }
    const nextActive = [];
    for (const c of cur) {
      if (c.prev.length === 1 && c.prev[0].next.length === 1) {
        const s = c.prev[0];
        s.segs.push(c); s.last = c; c.sec = s;
        nextActive.push(s);
      } else {
        const s = { segs: [c], last: c, done: false };
        c.sec = s;
        sections.push(s);
        nextActive.push(s);
      }
    }
    active = nextActive;
  }
  if (!sections.length) return [];

  const stagger = (k) => { const f = k * 0.381966; return f - Math.floor(f); };
  const rowPoints = (seg, ltr) => {
    const pts = [{ x: seg.a, y: seg.y }];
    const off = stagger(seg.k) * len;
    const edge = len * 0.28;
    let g = Math.ceil((seg.a + edge - off) / len) * len + off;
    for (; g < seg.b - edge; g += len) pts.push({ x: g, y: seg.y });
    pts.push({ x: seg.b, y: seg.y });
    if (len >= 60) {
      // satin: no stitch longer than asked. The extra needle points wander from row to row so they do not line up.
      for (let i = pts.length - 1; i > 0; i--) {
        const gap = pts[i].x - pts[i - 1].x;
        if (gap > len) pts.splice(i, 0, { x: pts[i - 1].x + gap * (0.38 + 0.24 * stagger(seg.k * 7 + i)), y: seg.y });
      }
    }
    return ltr ? pts : pts.reverse();
  };
  // Stitches of a whole section, plus the row end (graph node) where the needle finishes.
  const sectionPoints = (sec, fromTop, ltr) => {
    const out = [];
    const order = fromTop ? sec.segs : sec.segs.slice().reverse();
    let dir = ltr;
    for (const seg of order) {
      const row = rowPoints(seg, dir);
      if (out.length) bridge(out, row[0], len);
      for (const p of row) out.push(p);
      dir = !dir;
    }
    const lastSeg = order[order.length - 1];
    return { pts: out, end: { seg: lastSeg, side: dir ? 0 : 1 } }; // dir was flipped after the last row
  };
  const cornerSeg = (sec, fromTop) => (fromTop ? sec.segs[0] : sec.segs[sec.segs.length - 1]);
  const corner = (sec, fromTop, ltr) => { const seg = cornerSeg(sec, fromTop); return { x: ltr ? seg.a : seg.b, y: seg.y }; };

  // --- where is a point: outside the fill, on rows already sewn, or on rows still to come?
  const segAt = (x, y) => {
    const row = rows[Math.round(y / spacing - 0.5) - k0];
    if (!row) return null;
    for (const seg of row) if (x >= seg.a - 0.5 && x <= seg.b + 0.5) return seg;
    return null;
  };
  const lineState = (p, q) => { // 0 = leaves the shape, 1 = crosses finished rows, 2 = fully hidden later
    const d = dist(p, q);
    const steps = Math.max(2, Math.ceil(d / Math.max(2, spacing * 0.75)));
    let sewn = false;
    for (let i = 1; i < steps; i++) {
      const pt = lerp(p, q, i / steps);
      const seg = segAt(pt.x, pt.y);
      if (!seg) return 0;
      if (seg.sec.done) sewn = true;
    }
    return sewn ? 1 : 2;
  };
  const straight = (p, q, step) => {
    const n = Math.ceil(dist(p, q) / step);
    const out = [];
    for (let i = 1; i < n; i++) out.push(lerp(p, q, i / n));
    return out;
  };

  // --- travel graph: row ends are nodes, joined along the shape outline and along their rows
  let graph = null;
  const buildGraph = () => {
    const nodes = [];
    const cum = rot.map((r) => {
      const c = new Float64Array(r.length + 1);
      for (let i = 0; i < r.length; i++) c[i + 1] = c[i] + dist(r[i], r[(i + 1) % r.length]);
      return c;
    });
    const along = (ri, u) => { const i = Math.min(Math.floor(u), rot[ri].length - 1); return cum[ri][i] + (u - i) * (cum[ri][i + 1] - cum[ri][i]); };
    const add = (seg, x, p) => { nodes.push({ seg, x, y: seg.y, ri: p.ri, u: p.u, s: along(p.ri, p.u), adj: [] }); return nodes.length - 1; };
    for (const row of rows) for (const seg of row) { seg.na = add(seg, seg.a, seg.pa); seg.nb = add(seg, seg.b, seg.pb); }
    const byRing = rot.map(() => []);
    nodes.forEach((nd, id) => byRing[nd.ri].push(id));
    byRing.forEach((ids, ri) => {
      ids.sort((p, q) => nodes[p].s - nodes[q].s);
      const total = cum[ri][rot[ri].length];
      for (let i = 0; i < ids.length; i++) {
        const p = ids[i], q = ids[(i + 1) % ids.length];
        if (p === q) continue;
        const wrap = i === ids.length - 1;
        const w = nodes[q].s - nodes[p].s + (wrap ? total : 0);
        nodes[p].adj.push({ to: q, w, dir: 1, wrap });
        nodes[q].adj.push({ to: p, w, dir: -1, wrap });
      }
    });
    for (const row of rows) for (const seg of row) {
      nodes[seg.na].adj.push({ to: seg.nb, row: seg });
      nodes[seg.nb].adj.push({ to: seg.na, row: seg });
    }
    return nodes;
  };
  // outline vertices passed when walking from ring position u0 to u1
  const arc = (ri, u0, u1, dir, wrap) => {
    const r = rot[ri], n = r.length, out = [];
    if (dir > 0) {
      const end = Math.floor(u1) + (wrap ? n : 0);
      for (let i = Math.floor(u0) + 1; i <= end; i++) out.push(r[i % n]);
    } else {
      const end = Math.ceil(u1) - (wrap ? n : 0);
      for (let i = Math.ceil(u0) - 1; i >= end; i--) out.push(r[((i % n) + n) % n]);
    }
    return out;
  };
  // shortest way from one row end to another along outlines and rows (Dijkstra)
  // (the work arrays are shared by all searches; `seen` tells which entries belong to the current one)
  let best = null, prev = null, seen = null, search = 0;
  const route = (from, to) => {
    if (!graph) { graph = buildGraph(); best = new Float64Array(graph.length); prev = new Array(graph.length).fill(null); seen = new Int32Array(graph.length); }
    const nodes = graph;
    const src = from.side ? from.seg.nb : from.seg.na, dst = to.side ? to.seg.nb : to.seg.na;
    const run = ++search;
    const heap = [[0, src]];
    best[src] = 0; seen[src] = run;
    const push = (item) => { let i = heap.push(item) - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
        }
      }
      return top;
    };
    while (heap.length) {
      const [d, id] = pop();
      if (d > best[id]) continue; // (every node on the heap has been seen in this search)
      if (id === dst) break;
      for (const e of nodes[id].adj) {
        // going along a row that is already sewn puts thread on top of it: allowed, but not liked
        const w = e.row ? (e.row.b - e.row.a) * (hideTravel && e.row.sec.done ? 1.6 : 0.9) : e.w;
        const nd = d + w;
        if (seen[e.to] !== run || nd < best[e.to]) { seen[e.to] = run; best[e.to] = nd; prev[e.to] = { id, e }; push([nd, e.to]); }
      }
    }
    if (seen[dst] !== run) return null; // cannot be reached
    const hops = [];
    for (let id = dst; id !== src; id = prev[id].id) hops.push({ to: id, e: prev[id].e, from: prev[id].id });
    hops.reverse();
    const line = [{ x: nodes[src].x, y: nodes[src].y }];
    let length = 0;
    for (const hp of hops) {
      const A = nodes[hp.from], B = nodes[hp.to];
      if (!hp.e.row) for (const p of arc(A.ri, A.u, B.u, hp.e.dir, hp.e.wrap)) line.push(p);
      line.push({ x: B.x, y: B.y });
    }
    for (let i = 1; i < line.length; i++) length += dist(line[i - 1], line[i]);
    return { line, length };
  };

  // order sections greedily by travel distance
  const tLen = Math.min(len, 30);
  const runs = [];
  let cur = [];
  let pos = null, posNode = null;
  const remaining = sections.slice();
  // the four corners of every section (top-left, top-right, bottom-left, bottom-right), worked out once:
  // shapes traced from pictures can have thousands of sections
  for (const s of sections) {
    const t = s.segs[0], b = s.segs[s.segs.length - 1];
    s.corners = [t.a, t.y, t.b, t.y, b.a, b.y, b.b, b.y];
  }
  while (remaining.length) {
    let best = 0, bestTop = true, bestLtr = true, bestD = Infinity;
    if (pos) {
      const px = pos.x, py = pos.y;
      for (let i = 0; i < remaining.length; i++) {
        const c = remaining[i].corners;
        for (let j = 0; j < 8; j += 2) {
          const dx = c[j] - px, dy = c[j + 1] - py, d = dx * dx + dy * dy;
          if (d < bestD) { bestD = d; best = i; bestTop = j < 4; bestLtr = (j & 2) === 0; }
        }
      }
    }
    const sec = remaining.splice(best, 1)[0];
    const made = sectionPoints(sec, bestTop, bestLtr);
    const pts = made.pts;
    if (pos) {
      const start = pts[0];
      const d = dist(pos, start);
      const state = lineState(pos, start);
      if (state === 2 || (state === 1 && (!hideTravel || d <= len * 1.3))) {
        for (const p of straight(pos, start, d <= len * 1.3 ? len * 1.3 : tLen)) cur.push(p);
      } else {
        const r = route(posNode, { seg: cornerSeg(sec, bestTop), side: bestLtr ? 0 : 1 });
        if (r && !(r.length > 1000 && r.length > d * 8)) {
          const walk = resample(r.line, tLen, false, 35, 1.5);
          for (let i = 1; i < walk.length - 1; i++) cur.push(walk[i]);
        } else if (state === 1) {
          for (const p of straight(pos, start, tLen)) cur.push(p);
        } else { runs.push(cur); cur = []; }
      }
    }
    for (const p of pts) cur.push(p);
    sec.done = true;
    pos = cur[cur.length - 1];
    posNode = made.end;
  }
  if (cur.length) runs.push(cur);

  // rotate back
  const cb = Math.cos(-a), sb2 = Math.sin(-a);
  return runs
    .map((r) => cleanRun(r.map((p) => ({ x: p.x * cb - p.y * sb2, y: p.x * sb2 + p.y * cb }))))
    .filter((r) => r.length >= 2);
}

function bridge(out, to, len) {
  const from = out[out.length - 1];
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  if (d > len * 1.2) {
    const n = Math.ceil(d / len);
    for (let i = 1; i < n; i++) out.push(lerp(from, to, i / n));
  }
}

function cleanRun(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(q.x - p.x, q.y - p.y) >= MIN_STITCH) out.push(p);
  }
  return out;
}

export function genFill(rings, o = {}) {
  const runs = [];
  if (o.underlay) {
    for (const r of fillRuns(rings, { angle: (o.angle ?? 45) + 90, spacing: 28, len: 40, inset: 6, pull: 0, hideTravel: false })) runs.push(r);
  }
  for (const r of fillRuns(rings, { angle: o.angle ?? 45, spacing: o.spacing ?? 4, len: o.len ?? 35, inset: 0, pull: o.pull ?? 0 })) runs.push(r);
  return runs;
}

// ---------------------------------------------------------------- helpers shared by all generators
// Tie-in / tie-off so the thread does not pull out.
export function addLocks(run) {
  if (run.length < 2) return run;
  const out = [];
  const a = run[0], b = run[1];
  const d1 = dist(a, b) || 1;
  const t1 = Math.min(7, d1 * 0.6) / d1;
  out.push({ x: a.x, y: a.y }, lerp(a, b, t1), { x: a.x, y: a.y });
  for (let i = 1; i < run.length; i++) out.push(run[i]);
  const z = run[run.length - 1], y = run[run.length - 2];
  const d2 = dist(z, y) || 1;
  const t2 = Math.min(7, d2 * 0.6) / d2;
  out.push(lerp(z, y, t2), { x: z.x, y: z.y });
  return out;
}

// Join runs into one stitch list, marking the first stitch of every later run as a jump.
export function joinRuns(runs, locks = true) {
  const out = [];
  for (const r0 of runs) {
    if (r0.length < 2) continue;
    const r = locks ? addLocks(r0) : r0;
    r.forEach((p, i) => out.push(i === 0 && out.length ? { x: p.x, y: p.y, j: true } : { x: p.x, y: p.y }));
  }
  return out;
}
