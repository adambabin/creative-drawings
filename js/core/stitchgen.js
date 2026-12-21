// Stitch generators: turn shapes into needle points.
// A stitch is {x, y} in 0.1 mm units; `j: true` marks a point reached by a jump (thread trimmed, no sewing).

import { dist, lerp, dedupe, resample, cumulative, pointAt, pointInRingsNonZero as pointInRings, distToSegment } from './geom.js';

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
  const base = resample(pts, Math.max(5, len), closed);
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
    const fwd = resample(line, 20, false);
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
export function fillRuns(rings, { angle = 45, spacing = 4, len = 35, inset = 0, pull = 0 } = {}) {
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

  // edge table
  // (non-zero winding rule: overlapping outlines fill solid, counter-wound inner rings are holes)
  const edges = [];
  for (const r of rot) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const p = r[j], q = r[i];
      if (p.y === q.y) continue;
      edges.push(p.y < q.y ? [p.x, p.y, q.x, q.y, 1] : [q.x, q.y, p.x, p.y, -1]);
    }
  }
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
      if (y < e[3]) xs.push([e[0] + ((y - e[1]) * (e[2] - e[0])) / (e[3] - e[1]), e[4]]);
    }
    xs.sort((m, n) => m[0] - n[0]);
    const segs = [];
    let wind = 0, startX = 0;
    for (const [x, dir] of xs) {
      const before = wind;
      wind += dir;
      if (before === 0 && wind !== 0) startX = x;
      else if (before !== 0 && wind === 0) {
        const sa2 = startX + inset - pull, sb = x - inset + pull;
        if (sb - sa2 >= 2) {
          const prevSeg = segs[segs.length - 1];
          if (prevSeg && sa2 <= prevSeg.b) prevSeg.b = Math.max(prevSeg.b, sb);
          else segs.push({ a: sa2, b: sb, y, k });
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
        s.segs.push(c); s.last = c;
        nextActive.push(s);
      } else {
        const s = { segs: [c], last: c };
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
    return ltr ? pts : pts.reverse();
  };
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
    return out;
  };
  const corner = (sec, fromTop, ltr) => {
    const seg = fromTop ? sec.segs[0] : sec.segs[sec.segs.length - 1];
    return { x: ltr ? seg.a : seg.b, y: seg.y };
  };

  // order sections greedily by travel distance
  const runs = [];
  let cur = [];
  let pos = null;
  const remaining = sections.slice();
  while (remaining.length) {
    let best = 0, bestTop = true, bestLtr = true, bestD = Infinity;
    if (pos) {
      for (let i = 0; i < remaining.length; i++) {
        for (const top of [true, false]) for (const ltr of [true, false]) {
          const c = corner(remaining[i], top, ltr);
          const d = Math.hypot(c.x - pos.x, c.y - pos.y);
          if (d < bestD) { bestD = d; best = i; bestTop = top; bestLtr = ltr; }
        }
      }
    }
    const sec = remaining.splice(best, 1)[0];
    const pts = sectionPoints(sec, bestTop, bestLtr);
    if (pos) {
      const start = pts[0];
      const d = Math.hypot(start.x - pos.x, start.y - pos.y);
      if (d <= len * 1.3) {
        // close enough to simply keep sewing
      } else {
        const travel = straightInside(pos, start, rot, len) || alongBoundary(pos, start, rot, len, spacing * 3 + Math.abs(pull) + inset + 2);
        if (travel) for (const p of travel) cur.push(p);
        else { runs.push(cur); cur = []; }
      }
    }
    for (const p of pts) cur.push(p);
    pos = cur[cur.length - 1];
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

function straightInside(a, b, rings, len) {
  const d = dist(a, b);
  const steps = Math.max(2, Math.ceil(d / 5));
  for (let i = 1; i < steps; i++) if (!pointInRings(lerp(a, b, i / steps), rings)) return null;
  const n = Math.ceil(d / len);
  const out = [];
  for (let i = 1; i < n; i++) out.push(lerp(a, b, i / n));
  return out;
}

function nearestOnRings(p, rings) {
  let best = null;
  rings.forEach((r, ri) => {
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      const { d, t } = distToSegment(p, a, b);
      if (!best || d < best.d) best = { d, ri, i, t };
    }
  });
  return best;
}

// Travel between two points by walking along the shape outline (shorter way round).
function alongBoundary(a, b, rings, len, tol) {
  const na = nearestOnRings(a, rings), nb = nearestOnRings(b, rings);
  if (!na || !nb || na.ri !== nb.ri || na.d > tol || nb.d > tol) return null;
  const r = rings[na.ri], n = r.length;
  const pa = lerp(r[na.i], r[(na.i + 1) % n], na.t), pb = lerp(r[nb.i], r[(nb.i + 1) % n], nb.t);
  const fwd = [pa];
  if (!(na.i === nb.i && nb.t >= na.t)) {
    let i = (na.i + 1) % n;
    for (let guard = 0; guard <= n; guard++) { fwd.push(r[i]); if (i === nb.i) break; i = (i + 1) % n; }
  }
  fwd.push(pb);
  const back = [pa];
  if (!(na.i === nb.i && nb.t <= na.t)) {
    let i = na.i;
    for (let guard = 0; guard <= n; guard++) { back.push(r[i]); if (i === (nb.i + 1) % n) break; i = (i - 1 + n) % n; }
  }
  back.push(pb);
  const lf = polyLen(fwd), lb = polyLen(back);
  const path = lf <= lb ? fwd : back;
  const pts = resample(path, len, false, 50);
  return pts.slice(0, -1);
}
const polyLen = (p) => { let L = 0; for (let i = 1; i < p.length; i++) L += dist(p[i - 1], p[i]); return L; };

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
    for (const r of fillRuns(rings, { angle: (o.angle ?? 45) + 90, spacing: 28, len: 40, inset: 6, pull: 0 })) runs.push(r);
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
