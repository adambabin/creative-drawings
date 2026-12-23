// Digitised embroidery fonts.
//
// The fonts in fonts/stitch/ come from the Ink/Stitch embroidery font library and are bundled unchanged, each with
// its own LICENSE file. Every letter in them was drawn as embroidery by a person: satin columns are given as two
// "rails" (the two edges of the column) with short "rungs" across them that set the stitch direction, and running
// stitches carry the thread from one column to the next underneath. This module reads those files and lays out
// text; js/core/satin.js turns the result into stitches.

import { parseXML, walkXML } from './xml.js';
import { mulM, applyM, IDENTITY } from './geom.js';

// One entry per font. A font can come in more than one cut, each digitised for its own range of letter heights
// (lo-hi, the height of a capital letter in mm); the cut that suits the chosen height is used.
export const STITCH_FONTS = [
  { id: 'caffeine', name: 'Caffeine (rounded, bold)', cuts: [{ dir: 'fonts/stitch/caffeine_tiny', lo: 4.4, hi: 9.6 }, { dir: 'fonts/stitch/caffeine_KOR', lo: 13.9, hi: 34.8 }] },
  { id: 'barstitch', name: 'Barstitch Bold (block)', cuts: [{ dir: 'fonts/stitch/barstitch_bold', lo: 12.5, hi: 32.5 }] },
  { id: 'dejavu', name: 'DejaVu Serif (classic serif)', cuts: [{ dir: 'fonts/stitch/dejavufont', lo: 13.4, hi: 25.1 }] },
  { id: 'caesarus', name: 'Caesarus (elegant capitals)', cuts: [{ dir: 'fonts/stitch/caesarus_SC_FI', lo: 17.9, hi: 128 }] },
  { id: 'chickenlittle', name: 'Chicken Little (storybook)', cuts: [{ dir: 'fonts/stitch/chicken_little', lo: 15.5, hi: 62 }] },
  { id: 'pacificlo', name: 'Pacificlo (script)', cuts: [{ dir: 'fonts/stitch/pacificlo_tiny', lo: 4.5, hi: 9.9 }, { dir: 'fonts/stitch/pacificlo', lo: 14.4, hi: 25.3 }] },
  { id: 'stebor', name: 'Stebor (brush script)', cuts: [{ dir: 'fonts/stitch/stebor_AGS', lo: 16.3, hi: 30.5 }] },
  { id: 'sacramarif', name: 'Sacramarif (fine line script)', line: true, cuts: [{ dir: 'fonts/stitch/sacramarif', lo: 15.6, hi: 29.3 }] },
  { id: 'chickenscratch', name: 'Chicken Scratch (handwriting)', cuts: [{ dir: 'fonts/stitch/chicken_scratch', lo: 14.8, hi: 22.2 }] },
  { id: 'glacial', name: 'Glacial Tiny (small print)', cuts: [{ dir: 'fonts/stitch/glacial_tiny', lo: 2.8, hi: 8.3 }] },
];

export const isStitchFont = (id) => STITCH_FONTS.some((f) => f.id === id);

// The cut of a font that suits a letter height (mm): the one made for it, or else the nearest.
export function cutFor(id, size) {
  const def = STITCH_FONTS.find((f) => f.id === id);
  if (!def) return null;
  let best = null, bestD = Infinity;
  for (const c of def.cuts) {
    const d = size < c.lo ? Math.log(c.lo / size) : size > c.hi ? Math.log(size / c.hi) : 0;
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

// Whether a letter height is one the font was digitised for.
export const sizeSuits = (id, size) => { const c = cutFor(id, size); return !!c && size >= c.lo * 0.97 && size <= c.hi * 1.03; };

const PX_MM = 25.4 / 96;

// ---------------------------------------------------------------- small readers
const num = (v, def) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : def;
};
const pair = (v, def) => {
  const parts = String(v ?? '').trim().split(/[\s,]+/).map(parseFloat).filter(Number.isFinite);
  if (!parts.length) return [def, def];
  return parts.length === 1 ? [parts[0], parts[0]] : [parts[0], parts[1]];
};
const truthy = (v) => /^(true|1|yes)$/i.test(String(v ?? '').trim());

function lengthPx(v) {
  const m = /^\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*([a-z%]*)\s*$/i.exec(v || '');
  if (!m) return null;
  const n = parseFloat(m[1]);
  const f = { '': 1, px: 1, mm: 96 / 25.4, cm: 960 / 25.4, in: 96, pt: 96 / 72, pc: 16 }[m[2].toLowerCase()];
  return f ? n * f : null;
}

function parseTransform(str) {
  let m = IDENTITY;
  if (!str) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let t;
  while ((t = re.exec(str))) {
    const a = t[2].split(/[\s,]+/).filter(Boolean).map(parseFloat);
    let n = IDENTITY;
    if (t[1] === 'matrix' && a.length >= 6) n = a.slice(0, 6);
    else if (t[1] === 'translate') n = [1, 0, 0, 1, a[0] || 0, a[1] || 0];
    else if (t[1] === 'scale') n = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0];
    else if (t[1] === 'rotate') {
      const r = ((a[0] || 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      const cx = a[1] || 0, cy = a[2] || 0;
      n = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
    } else if (t[1] === 'skewX') n = [1, 0, Math.tan(((a[0] || 0) * Math.PI) / 180), 1, 0, 0];
    else if (t[1] === 'skewY') n = [1, Math.tan(((a[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    m = mulM(m, n);
  }
  return m;
}

function styleOf(el) {
  const out = {};
  for (const k of ['fill', 'stroke', 'display', 'stroke-dasharray']) if (el.attrs[k] !== undefined) out[k] = el.attrs[k];
  for (const part of (el.attrs.style || '').split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

// ---------------------------------------------------------------- path data, keeping the nodes
// Returns [{ segs: [[p0, c1, c2, p1], ...], closed }]; straight lines are curves with their handles on the ends.
export function parseCurves(d) {
  const tk = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  let m;
  while ((m = re.exec(d || ''))) tk.push(m[1] ? m[1] : parseFloat(m[2]));
  const subs = [];
  let cur = null, x = 0, y = 0, sx = 0, sy = 0, cmd = null, i = 0, lx = null, ly = null, last = '';
  const P = (px, py) => ({ x: px, y: py });
  const line = (nx, ny) => { if (!cur) { cur = { segs: [], closed: false }; subs.push(cur); sx = x; sy = y; } cur.segs.push([P(x, y), P(x, y), P(nx, ny), P(nx, ny)]); x = nx; y = ny; };
  const curve = (x1, y1, x2, y2, nx, ny) => { if (!cur) { cur = { segs: [], closed: false }; subs.push(cur); sx = x; sy = y; } cur.segs.push([P(x, y), P(x1, y1), P(x2, y2), P(nx, ny)]); x = nx; y = ny; };
  while (i < tk.length) {
    if (typeof tk[i] === 'string') cmd = tk[i++];
    else if (cmd === null) break;
    else if (cmd === 'M') cmd = 'L';
    else if (cmd === 'm') cmd = 'l';
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    if (C === 'Z') {
      if (cur) { if (Math.hypot(x - sx, y - sy) > 1e-9) line(sx, sy); cur.closed = true; }
      x = sx; y = sy; cur = null; last = 'Z';
      if (typeof tk[i] !== 'string') cmd = null;
      continue;
    }
    if (C === 'M') { x = tk[i++] + ox; y = tk[i++] + oy; sx = x; sy = y; cur = { segs: [], closed: false }; subs.push(cur); }
    else if (C === 'L') line(tk[i++] + ox, tk[i++] + oy);
    else if (C === 'H') line(tk[i++] + ox, y);
    else if (C === 'V') line(x, tk[i++] + oy);
    else if (C === 'C' || C === 'S') {
      let x1, y1;
      if (C === 'C') { x1 = tk[i++] + ox; y1 = tk[i++] + oy; }
      else if (last === 'C' && lx !== null) { x1 = 2 * x - lx; y1 = 2 * y - ly; }
      else { x1 = x; y1 = y; }
      const x2 = tk[i++] + ox, y2 = tk[i++] + oy, nx = tk[i++] + ox, ny = tk[i++] + oy;
      curve(x1, y1, x2, y2, nx, ny);
      lx = x2; ly = y2; last = 'C';
      continue;
    } else if (C === 'Q' || C === 'T') {
      let qx, qy;
      if (C === 'Q') { qx = tk[i++] + ox; qy = tk[i++] + oy; }
      else if (last === 'Q' && lx !== null) { qx = 2 * x - lx; qy = 2 * y - ly; }
      else { qx = x; qy = y; }
      const nx = tk[i++] + ox, ny = tk[i++] + oy;
      curve(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), nx + (2 / 3) * (qx - nx), ny + (2 / 3) * (qy - ny), nx, ny);
      lx = qx; ly = qy; last = 'Q';
      continue;
    } else if (C === 'A') { i += 5; line(tk[i++] + ox, tk[i++] + oy); } // arcs do not occur in these fonts
    else break;
    last = C;
    if (!Number.isFinite(x) || !Number.isFinite(y)) break;
  }
  return subs.filter((s) => s.segs.length);
}

// Flatten one subpath to a polyline. `k` scales the tolerance to the size the letters will be sewn at.
// Returns { pts, nodes } where nodes[i] is the index in pts of node i.
function flatten(sub, m, tol) {
  const pts = [], nodes = [];
  sub.segs.forEach((s, si) => {
    const p0 = applyM(m, s[0]), c1 = applyM(m, s[1]), c2 = applyM(m, s[2]), p1 = applyM(m, s[3]);
    if (si === 0) { pts.push(p0); nodes.push(0); }
    const dd = Math.max(Math.hypot(p0.x - 2 * c1.x + c2.x, p0.y - 2 * c1.y + c2.y), Math.hypot(c1.x - 2 * c2.x + p1.x, c1.y - 2 * c2.y + p1.y));
    const n = Math.max(1, Math.min(60, Math.ceil(Math.sqrt((0.75 * dd) / tol))));
    for (let j = 1; j <= n; j++) {
      const t = j / n, u = 1 - t;
      pts.push({
        x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p1.x,
        y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p1.y,
      });
    }
    nodes.push(pts.length - 1);
  });
  return { pts, nodes };
}

// ---------------------------------------------------------------- polyline helpers
const cumOf = (pts) => { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)); return c; };
const lenOf = (pts) => { const c = cumOf(pts); return c[c.length - 1]; };

function at(pts, cum, d) {
  const L = cum[cum.length - 1];
  if (d <= 0) return pts[0];
  if (d >= L) return pts[pts.length - 1];
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
  const t = (d - cum[lo]) / (cum[hi] - cum[lo] || 1e-9);
  return { x: pts[lo].x + (pts[hi].x - pts[lo].x) * t, y: pts[lo].y + (pts[hi].y - pts[lo].y) * t };
}

function boxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  return { x0, y0, x1, y1 };
}

// Where segment a-b meets c-d: { t (along a-b), u (along c-d) } or null.
function segHit(a, b, c, d) {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
  return t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9 ? { t, u } : null;
}

// Distances along `rail` at which `cross` meets it.
function hits(rail, cum, cross, bbRail) {
  const bb = boxOf(cross);
  const out = [];
  if (bb.x1 < bbRail.x0 || bb.x0 > bbRail.x1 || bb.y1 < bbRail.y0 || bb.y0 > bbRail.y1) return out;
  for (let j = 1; j < cross.length; j++) {
    const c = cross[j - 1], d = cross[j];
    const sx0 = Math.min(c.x, d.x), sx1 = Math.max(c.x, d.x), sy0 = Math.min(c.y, d.y), sy1 = Math.max(c.y, d.y);
    for (let i = 1; i < rail.length; i++) {
      const a = rail[i - 1], b = rail[i];
      if (Math.max(a.x, b.x) < sx0 || Math.min(a.x, b.x) > sx1 || Math.max(a.y, b.y) < sy0 || Math.min(a.y, b.y) > sy1) continue;
      const h = segHit(a, b, c, d);
      if (h) out.push(cum[i - 1] + (cum[i] - cum[i - 1]) * h.t);
    }
  }
  return out;
}

function nearestDistance(rail, cum, p) {
  let best = Infinity, at = 0;
  for (let i = 1; i < rail.length; i++) {
    const a = rail[i - 1], b = rail[i];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1e-12;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
    if (d < best) { best = d; at = cum[i - 1] + (cum[i] - cum[i - 1]) * t; }
  }
  return { d: best, at };
}

// Add points to a polyline at the given distances along it (sorted). Returns the new points and where they are.
function insertAt(pts, cum, ds) {
  const out = [pts[0]], idx = [];
  let i = 1;
  const L = cum[cum.length - 1];
  for (const d0 of ds) {
    const d = Math.max(0, Math.min(L, d0));
    while (i < pts.length && cum[i] < d - 1e-6) out.push(pts[i++]);
    if (i < pts.length && Math.abs(cum[i] - d) <= 1e-6) { out.push(pts[i++]); idx.push(out.length - 1); continue; }
    if (d <= 1e-6) { idx.push(0); continue; }
    const last = out[out.length - 1], p = at(pts, cum, d);
    if (Math.hypot(last.x - p.x, last.y - p.y) < 1e-6) idx.push(out.length - 1);
    else { out.push(p); idx.push(out.length - 1); }
  }
  while (i < pts.length) out.push(pts[i++]);
  return { pts: out, idx };
}

// ---------------------------------------------------------------- a satin column from its drawn paths
// subs: flattened subpaths [{ pts, nodes }]. Returns { a, b, cut } with the two rails running the same way and
// `cut` listing the points ([index on a, index on b]) between which stitches are spread evenly.
function buildColumn(subs, prm) {
  subs = subs.filter((s) => s.pts.length >= 2 && lenOf(s.pts) > 1e-6);
  if (subs.length < 2) return null;
  let rails, rungs = [];
  if (subs.length === 2) rails = [subs[0], subs[1]];
  else {
    // rungs are the paths that cross exactly two others; the rails are what is left
    const cums = subs.map((s) => cumOf(s.pts)), boxes = subs.map((s) => boxOf(s.pts));
    const count = subs.map(() => 0);
    for (let i = 0; i < subs.length; i++) {
      for (let j = i + 1; j < subs.length; j++) {
        if (hits(subs[i].pts, cums[i], subs[j].pts, boxes[i]).length) { count[i]++; count[j]++; }
      }
    }
    let railIdx = subs.map((_, i) => i).filter((i) => count[i] !== 2);
    if (railIdx.length !== 2) {
      railIdx = subs.map((_, i) => i).sort((p, q) => cums[q][cums[q].length - 1] - cums[p][cums[p].length - 1]).slice(0, 2).sort((p, q) => p - q);
    }
    rails = railIdx.map((i) => subs[i]);
    rungs = subs.filter((_, i) => !railIdx.includes(i));
  }
  let A = rails[0], B = rails[1];
  const rev = (s) => ({ pts: s.pts.slice().reverse(), nodes: s.nodes.map((n) => s.pts.length - 1 - n).reverse() });
  const mode = prm.rev || 'automatic';
  if (mode === 'first' || mode === 'both') A = rev(A);
  if (mode === 'second' || mode === 'both') B = rev(B);
  if (mode === 'automatic') {
    const ca = cumOf(A.pts), cb = cumOf(B.pts), la = ca[ca.length - 1], lb = cb[cb.length - 1];
    let same = 0, opp = 0;
    for (let i = 0; i < 10; i++) {
      const p = at(A.pts, ca, (la * i) / 10), q = at(B.pts, cb, (lb * i) / 10), r = at(B.pts, cb, lb - (lb * i) / 10);
      same += Math.hypot(p.x - q.x, p.y - q.y);
      opp += Math.hypot(p.x - r.x, p.y - r.y);
    }
    if (same > opp) B = rev(B);
  }
  if (prm.swap) [A, B] = [B, A];
  const ca = cumOf(A.pts), cb = cumOf(B.pts);
  const LA = ca[ca.length - 1], LB = cb[cb.length - 1];
  let marks = []; // [distance on A, distance on B]
  if (rungs.length) {
    const ba = boxOf(A.pts), bb = boxOf(B.pts);
    for (const r of rungs) {
      const find = (rail, cum, box) => {
        const h = hits(rail, cum, r.pts, box);
        if (h.length) return h[0];
        // a rung that stops just short of the rail: use the rail point nearest to either end
        const e0 = nearestDistance(rail, cum, r.pts[0]), e1 = nearestDistance(rail, cum, r.pts[r.pts.length - 1]);
        return (e0.d < e1.d ? e0 : e1).at;
      };
      marks.push([find(A.pts, ca, ba), find(B.pts, cb, bb)]);
    }
    marks.sort((p, q) => p[0] - q[0]);
    const kept = [];
    for (const mk of marks) if (!kept.length || mk[1] > kept[kept.length - 1][1] + 1e-6) kept.push(mk);
    marks = kept.filter((mk) => mk[0] > 1e-6 && mk[0] < LA - 1e-6 && mk[1] > 1e-6 && mk[1] < LB - 1e-6);
  } else if (A.nodes.length === B.nodes.length) {
    // no rungs: the nodes of the two rails pair up
    for (let i = 1; i < A.nodes.length - 1; i++) marks.push([ca[A.nodes[i]], cb[B.nodes[i]]]);
    marks = marks.filter((mk, i) => i === 0 || (mk[0] > marks[i - 1][0] && mk[1] > marks[i - 1][1]));
  }
  const ia = insertAt(A.pts, ca, marks.map((mk) => mk[0]));
  const ib = insertAt(B.pts, cb, marks.map((mk) => mk[1]));
  const cut = [[0, 0]];
  marks.forEach((_, i) => cut.push([ia.idx[i], ib.idx[i]]));
  cut.push([ia.pts.length - 1, ib.pts.length - 1]);
  return { a: ia.pts, b: ib.pts, cut };
}

// ---------------------------------------------------------------- reading a font
function satinParams(a) {
  const ci = num(a['inkstitch:contour_underlay_inset_mm'], 0.4);
  const p = {
    zs: num(a['inkstitch:zigzag_spacing_mm'], 0.4) * 10,
    pc: pair(a['inkstitch:pull_compensation_mm'], 0).map((v) => v * 10),
    pp: pair(a['inkstitch:pull_compensation_percent'], 0),
    ms: num(a['inkstitch:max_stitch_length_mm'], 0) * 10,
    si: num(a['inkstitch:short_stitch_inset'], 15),
    sd: num(a['inkstitch:short_stitch_distance_mm'], 0.25) * 10,
    mj: num(a['inkstitch:min_jump_stitch_length_mm'], 3) * 10,
  };
  if (truthy(a['inkstitch:center_walk_underlay'])) p.cw = num(a['inkstitch:center_walk_underlay_stitch_length_mm'], 3) * 10;
  if (truthy(a['inkstitch:contour_underlay'])) p.ct = [num(a['inkstitch:contour_underlay_stitch_length_mm'], 3) * 10, ci * 10];
  if (truthy(a['inkstitch:zigzag_underlay'])) {
    p.zz = [num(a['inkstitch:zigzag_underlay_spacing_mm'], 3) * 10, num(a['inkstitch:zigzag_underlay_inset_mm'], ci / 2) * 10, num(a['inkstitch:zigzag_underlay_max_stitch_length_mm'], 0) * 10];
  }
  return p;
}

function elementOf(el, m, version) {
  const a = el.attrs;
  if (a['inkscape:connection-start'] || a['inkscape:connection-end']) return null; // the line that ties a command symbol to a shape
  const st = styleOf(el);
  if (st.display === 'none') return null;
  const subs = parseCurves(a.d);
  if (!subs.length) return null;
  for (const s of subs) s.segs = s.segs.map((seg) => seg.map((p) => applyM(m, p)));
  const stops = truthy(a['inkstitch:force_lock_stitches']) || truthy(a['inkstitch:trim_after']) || truthy(a['inkstitch:stop_after']);
  if (truthy(a['inkstitch:satin_column']) && subs.length >= 2) {
    const prm = satinParams(a);
    prm.rev = a['inkstitch:reverse_rails'] || (version >= 1 ? 'automatic' : 'none');
    if (truthy(a['inkstitch:swap_satin_rails'])) prm.swap = 1;
    return { t: 's', subs, prm, stops };
  }
  if (st.stroke && st.stroke !== 'none') {
    const method = a['inkstitch:stroke_method'] || 'running_stitch';
    const prm = {
      len: num(a['inkstitch:running_stitch_length_mm'], 2.5) * 10,
      rep: Math.max(1, Math.round(num(a['inkstitch:repeats'], 1))),
      bean: Math.max(0, Math.round(num(a['inkstitch:bean_stitch_repeats'], 0))),
      mj: num(a['inkstitch:min_jump_stitch_length_mm'], 3) * 10,
    };
    if (method === 'manual_stitch') prm.manual = 1;
    return { t: 'r', subs, prm, stops, method };
  }
  return { t: 'f', subs, prm: {}, stops };
}

export function parseStitchFont(svgText, meta, def = {}) {
  const root = parseXML(svgText);
  const vb = (root.attrs.viewBox || '').split(/[\s,]+/).map(parseFloat);
  const wPx = lengthPx(root.attrs.width), hPx = lengthPx(root.attrs.height);
  const unit = vb.length === 4 && vb[2] > 0 && wPx ? wPx / vb[2] : 1; // px per drawing unit
  const pageH = vb.length === 4 && vb[3] > 0 ? vb[3] : hPx ?? wPx ?? 0;
  let guideY = null, version = 0;
  const layers = new Map();
  walkXML(root, (el, parents) => {
    if (el.tag === 'sodipodi:guide' && el.attrs['inkscape:label'] === 'baseline' && guideY === null) {
      guideY = num((el.attrs.position || '').split(',')[1], 0);
    }
    if (el.tag === 'inkstitch:inkstitch_svg_version') version = parseInt(el.text, 10) || 0;
    if (el.tag === 'g' || el.tag === 'svg:g') {
      const label = el.attrs['inkscape:label'] || '';
      if (label.startsWith('GlyphLayer-')) {
        let m = IDENTITY;
        for (const p of parents) m = mulM(m, parseTransform(p.attrs.transform));
        layers.set(label.slice(11).normalize('NFC'), { el, m });
        return false;
      }
    }
    return el.tag !== 'defs' && el.tag !== 'symbol' && el.tag !== 'svg:defs';
  });
  // guides are measured from the bottom of the page
  const baseline = guideY === null ? pageH : pageH - guideY;
  const font = {
    id: def.id || meta.name, name: def.name || meta.name, meta, version, unit, baseline,
    mm: unit * PX_MM, // millimetres per drawing unit at the font's own size
    layers, glyphs: new Map(), skipped: 0,
  };
  font.cap = capHeight(font);
  return font;
}

export function glyphOf(font, name) {
  if (font.glyphs.has(name)) return font.glyphs.get(name);
  const layer = font.layers.get(name);
  let g = null;
  if (layer) {
    const els = [];
    const visit = (el, m, top) => {
      const st = styleOf(el);
      if (!top && st.display === 'none') return;
      const own = mulM(m, parseTransform(el.attrs.transform));
      if (el.tag === 'g' || el.tag === 'svg:g') { for (const c of el.children) visit(c, own, false); return; }
      if (el.tag !== 'path' && el.tag !== 'svg:path') return;
      const e = elementOf(el, own, font.version);
      if (!e) return;
      if (e.t === 'f') { font.skipped++; return; }
      els.push(e);
    };
    visit(layer.el, layer.m, true);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const e of els) {
      for (const s of e.subs) {
        for (const seg of s.segs) {
          for (const p of seg) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
        }
      }
    }
    if (els.length && Number.isFinite(x0)) g = { name, els, minX: x0, maxX: x1, top: y0 - font.baseline, bottom: y1 - font.baseline, real: new Map() };
  }
  font.glyphs.set(name, g);
  return g;
}

// Height of a capital letter in drawing units.
function capHeight(font) {
  const pick = (chars) => {
    const hs = [];
    for (const ch of chars) { const g = glyphOf(font, ch); if (g && g.bottom - g.top > 0) hs.push(g.bottom - g.top); }
    hs.sort((p, q) => p - q);
    return hs.length ? hs[hs.length >> 1] : 0;
  };
  return pick('HEITLNZ') || pick('hklbd') || (font.meta.size || 15) / font.mm;
}

// Letter heights (mm, height of a capital) this font was made for.
export function stitchFontRange(font) {
  const cap = font.cap * font.mm;
  const lo = font.meta.min_scale ?? 1, hi = font.meta.max_scale ?? 1;
  return { cap, min: cap * lo, max: cap * hi };
}

const cache = new Map();

// Load the cut of font `id` that suits letter height `size` (mm).
// loader(file) must return the file's text; in the browser it defaults to fetch().
export async function loadStitchFont(id, size = 15, loader = null) {
  const def = STITCH_FONTS.find((f) => f.id === id);
  if (!def) throw new Error(`Unknown font ${id}`);
  const cut = cutFor(id, size);
  if (cache.has(cut.dir)) return cache.get(cut.dir);
  const load = loader || (async (file) => { const r = await fetch(file); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); });
  const promise = Promise.all([load(`${cut.dir}/font.json`), load(`${cut.dir}/ltr.svg`)])
    .then(([json, svg]) => parseStitchFont(String(svg), JSON.parse(String(json).replace(/^\uFEFF/, '')), { id, name: def.name }));
  cache.set(cut.dir, promise);
  try { return await promise; } catch (e) { cache.delete(cut.dir); throw e; }
}

// ---------------------------------------------------------------- layout
// One glyph at a given scale (0.1 mm units per drawing unit), with its left edge on x = 0 and the baseline on y = 0.
function realise(font, g, k) {
  const key = Math.round(k * 1000);
  if (g.real.has(key)) return g.real.get(key);
  const m = [k, 0, 0, k, -g.minX * k, -font.baseline * k];
  const out = [];
  for (const e of g.els) {
    const flat = e.subs.map((s) => flatten(s, m, 0.6));
    if (e.t === 's') {
      const col = buildColumn(flat, e.prm);
      if (col) out.push({ t: 's', a: col.a, b: col.b, cut: col.cut, prm: e.prm, stops: e.stops });
    } else {
      for (const f of flat) if (f.pts.length >= 2) out.push({ t: 'r', pts: e.prm.manual ? f.nodes.map((n) => f.pts[n]) : f.pts, prm: e.prm, stops: e.stops });
    }
  }
  g.real.set(key, out);
  return out;
}

// Characters a keyboard types in place of the plain ones most fonts have, and the other way round
// (phones turn ' and " into curly quotes and -- into a long dash).
const ALIKE = [["'", '\u2019', '\u2018', '\u02BC', '\u2032'], ['"', '\u201D', '\u201C', '\u201E', '\u2033'], ['-', '\u2010', '\u2011', '\u2013', '\u2014', '\u2212']];
const alike = (ch) => { const set = ALIKE.find((x) => x.includes(ch)); return set ? set.filter((c) => c !== ch) : []; };

// The glyphs of one word; null stands for a character the font does not have (it leaves a gap).
// Characters without a glyph of their own are added to `miss`.
function glyphsOfWord(font, word, miss) {
  const names = font.names || (font.names = [...font.layers.keys()].filter(Boolean));
  const out = [];
  let i = 0;
  while (i < word.length) {
    const ch = String.fromCodePoint(word.codePointAt(i));
    let hit = null;
    for (const n of names) if (word.startsWith(n, i) && (!hit || n.length > hit.length)) hit = n;
    const len = hit ? hit.length : ch.length;
    if (!hit) hit = alike(ch).find((c) => font.layers.has(c)) || null;
    if (!hit) {
      if (miss) miss.add(ch);
      // an accented letter the font lacks: sew the plain letter
      const base = ch.normalize('NFD')[0];
      if (base !== ch && font.layers.has(base)) hit = base;
    }
    out.push(hit ? glyphOf(font, hit) : null);
    i += len;
  }
  return out;
}

// The lines of a text as the font will sew them.
function linesOf(font, text) {
  let t = String(text).normalize('NFC').replace(/[\t\u00A0\u2009\u202F]/g, ' ').replace(/\r\n?/g, '\n');
  if (!font.layers.has('\u2026')) t = t.replace(/\u2026/g, '...');
  const lc = font.meta.letter_case;
  return t.split('\n').map((raw) => { const line = raw.trim(); return lc === 'upper' ? line.toUpperCase() : lc === 'lower' ? line.toLowerCase() : line; });
}

// The characters of a text that the font has no glyph for.
export function missingChars(font, text) {
  const miss = new Set();
  for (const line of linesOf(font, text)) for (const word of line.split(' ')) glyphsOfWord(font, word, miss);
  return [...miss];
}

const flat1 = (pts, dx, dy) => { const o = new Array(pts.length * 2); for (let i = 0; i < pts.length; i++) { o[2 * i] = Math.round((pts[i].x + dx) * 10) / 10; o[2 * i + 1] = Math.round((pts[i].y + dy) * 10) / 10; } return o; };

// Lay out text. Returns { p: [settings...], e: [elements...] } in local coordinates (0.1 mm), centred on (0, 0):
//   satin column   { t: 's', a: [x, y, ...], b: [x, y, ...], cut: [[ia, ib], ...], p: settings index, k?: 1 }
//   running stitch { t: 'r', pts: [x, y, ...], p: settings index, k?: 1 }
// k marks an element after which the thread is tied off, so the next one starts with a jump.
// size = height of a capital letter in mm; spacing = extra letter spacing in mm.
export function layoutStitchText(font, text, { size = 15, spacing = 0 } = {}) {
  const k = (size * 10) / font.cap; // 0.1 mm units per drawing unit
  const meta = font.meta;
  // the numbers in font.json are in pixels; the drawing may use another unit
  const px = 1 / font.unit;
  const kern = meta.kerning_pairs || {}, adv = meta.horiz_adv_x || {};
  const space = (meta.horiz_adv_x_space ?? 20) * px;
  const letter = (spacing * 10) / k;
  const params = [], keyOf = new Map();
  const pidx = (prm) => { const key = JSON.stringify(prm); if (!keyOf.has(key)) { keyOf.set(key, params.length); params.push(prm); } return keyOf.get(key); };
  const placed = []; // per line: [{ g, x }]
  linesOf(font, text).forEach((line) => {
    const row = [];
    let x = 0;
    for (const word of line.split(' ')) {
      let prev = null;
      for (const g of glyphsOfWord(font, word)) {
        if (!g) { x += space; prev = null; continue; }
        if (prev !== null) x += g.minX - (kern[`${prev} ${g.name}`] ?? kern[prev + g.name] ?? 0) * px + letter;
        row.push({ g, x });
        const a = adv[g.name] ?? meta.horiz_adv_x_default;
        x += (a === undefined || a === null ? g.maxX : a * px) - g.minX;
        prev = g.name;
      }
      x += space;
    }
    placed.push(row);
  });
  const leading = (meta.leading ?? 100) * px;
  const els = [];
  let bb = null;
  const grow = (x, y) => { if (!bb) bb = { x0: x, y0: y, x1: x, y1: y }; else { if (x < bb.x0) bb.x0 = x; if (x > bb.x1) bb.x1 = x; if (y < bb.y0) bb.y0 = y; if (y > bb.y1) bb.y1 = y; } };
  placed.forEach((row, li) => {
    if (!row.length) return;
    // centre the line on its letters
    let x0 = Infinity, x1 = -Infinity;
    for (const it of row) { x0 = Math.min(x0, it.x * k); x1 = Math.max(x1, (it.x + it.g.maxX - it.g.minX) * k); }
    const cx = (x0 + x1) / 2, dy = li * leading * k;
    for (const it of row) {
      const dx = it.x * k - cx;
      const real = realise(font, it.g, k);
      real.forEach((e) => {
        const o = e.t === 's'
          ? { t: 's', a: flat1(e.a, dx, dy), b: flat1(e.b, dx, dy), cut: e.cut, p: pidx(e.prm) }
          : { t: 'r', pts: flat1(e.pts, dx, dy), p: pidx(e.prm) };
        if (e.stops) o.k = 1;
        for (const arr of e.t === 's' ? [o.a, o.b] : [o.pts]) for (let i = 0; i < arr.length; i += 2) grow(arr[i], arr[i + 1]);
        els.push(o);
      });
    }
  });
  if (bb) {
    const cy = Math.round(((bb.y0 + bb.y1) / 2) * 10) / 10;
    for (const o of els) for (const arr of o.t === 's' ? [o.a, o.b] : [o.pts]) for (let i = 1; i < arr.length; i += 2) arr[i] = Math.round((arr[i] - cy) * 10) / 10;
  }
  return { p: params, e: els };
}
