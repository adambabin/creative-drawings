// Stitches for digitised lettering (see stitchfont.js): satin columns sewn between two rails, with their underlay,
// and the running stitches that connect them.

import { applyM, resample } from './geom.js';
import { genRun } from './stitchgen.js';

const MIN_STITCH = 3; // 0.3 mm: anything shorter is merged away
const LONGEST = 70; // satin stitches longer than 7 mm are split when the font does not say otherwise

const unflat = (arr, m) => { const out = new Array(arr.length >> 1); for (let i = 0; i < out.length; i++) out[i] = applyM(m, { x: arr[2 * i], y: arr[2 * i + 1] }); return out; };

// A column prepared for sampling: position `u` runs from 0 to U along the column, measured on the longer rail of
// each section so stitches never get too far apart on the outside of a bend.
function prepare(A, B, cut) {
  const secs = [];
  let U = 0;
  for (let k = 1; k < cut.length; k++) {
    const a = A.slice(cut[k - 1][0], cut[k][0] + 1), b = B.slice(cut[k - 1][1], cut[k][1] + 1);
    if (!a.length || !b.length) continue;
    const ca = [0], cb = [0];
    for (let i = 1; i < a.length; i++) ca.push(ca[i - 1] + Math.hypot(a[i].x - a[i - 1].x, a[i].y - a[i - 1].y));
    for (let i = 1; i < b.length; i++) cb.push(cb[i - 1] + Math.hypot(b[i].x - b[i - 1].x, b[i].y - b[i - 1].y));
    const L = Math.max(ca[ca.length - 1], cb[cb.length - 1]);
    if (L < 1e-6) continue;
    secs.push({ a, b, ca, cb, u0: U, L });
    U += L;
  }
  return { secs, U };
}

function along(pts, cum, d) {
  if (d <= 0) return pts[0];
  if (d >= cum[cum.length - 1]) return pts[pts.length - 1];
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
  const t = (d - cum[lo]) / (cum[hi] - cum[lo] || 1e-9);
  return { x: pts[lo].x + (pts[hi].x - pts[lo].x) * t, y: pts[lo].y + (pts[hi].y - pts[lo].y) * t };
}

// The two rail points that belong together at position u.
function pairAt(col, u) {
  const { secs } = col;
  let lo = 0, hi = secs.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (secs[mid].u0 <= u) lo = mid; else hi = mid - 1; }
  const s = secs[lo];
  const t = Math.max(0, Math.min(1, (u - s.u0) / s.L));
  return [along(s.a, s.ca, t * s.ca[s.ca.length - 1]), along(s.b, s.cb, t * s.cb[s.cb.length - 1])];
}

// Rail point moved outwards (out > 0, pull compensation) or inwards (out < 0, underlay inset).
function shifted(p, q, out) {
  const w = Math.hypot(p.x - q.x, p.y - q.y);
  if (w < 1e-6 || !out) return { x: p.x, y: p.y };
  const e = out > 0 ? Math.min(out, w) : -Math.min(-out, w * 0.4);
  return { x: p.x + ((p.x - q.x) / w) * e, y: p.y + ((p.y - q.y) / w) * e };
}

function push(out, p) {
  const q = out[out.length - 1];
  if (!q || Math.hypot(q.x - p.x, q.y - p.y) >= MIN_STITCH) out.push(p);
}

// A stitch from the last point to p, split into shorter ones when it is longer than `max`.
// `row` staggers the extra needle holes so they do not line up from one stitch to the next.
function pushSplit(out, p, max, row) {
  const q = out[out.length - 1];
  if (q && max > 0) {
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d > max) {
      const n = Math.ceil(d / max);
      const shift = (((row % 4) + 4) % 4 - 1.5) * (0.5 / n) * 0.5;
      for (let i = 1; i < n; i++) {
        const t = Math.max(0.12, Math.min(0.88, i / n + shift));
        out.push({ x: q.x + (p.x - q.x) * t, y: q.y + (p.y - q.y) * t });
      }
    }
  }
  push(out, p);
}

function walk(out, line, len) {
  for (const p of resample(line, Math.max(8, len), false, 28, 1.5)) push(out, p);
}

// Stitches of one satin column, underlay first. The column starts at the start of rail a.
export function satinStitches(A, B, cut, prm, opts = {}) {
  const col = prepare(A, B, cut);
  const { U } = col;
  if (!col.secs.length) return [];
  const out = [];
  const fine = Math.max(2, Math.ceil(U / 5)); // sampling for the underlay lines
  if (opts.underlay !== false) {
    if (prm.cw) {
      const line = [];
      for (let i = 0; i <= fine; i++) { const [a, b] = pairAt(col, (U * i) / fine); line.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }); }
      walk(out, line, prm.cw);
      walk(out, line.slice().reverse(), prm.cw);
    }
    if (prm.ct) {
      const la = [], lb = [];
      for (let i = 0; i <= fine; i++) { const [a, b] = pairAt(col, (U * i) / fine); la.push(shifted(a, b, -prm.ct[1])); lb.push(shifted(b, a, -prm.ct[1])); }
      walk(out, la, prm.ct[0]);
      walk(out, lb.reverse(), prm.ct[0]);
    }
    if (prm.zz) {
      const [sp, inset, max] = prm.zz;
      const n = Math.max(1, Math.round(U / Math.max(5, sp / 2)));
      let row = 0;
      const pt = (i, side) => { const [a, b] = pairAt(col, (U * i) / n); return side ? shifted(b, a, -inset) : shifted(a, b, -inset); };
      for (let i = 0; i <= n; i++) pushSplit(out, pt(i, i % 2), max || LONGEST, row++);
      for (let i = n; i >= 0; i--) pushSplit(out, pt(i, (i + 1) % 2), max || LONGEST, row++);
    }
  }
  // the satin itself: a zigzag from rail to rail
  const spacing = Math.max(2, opts.spacing || prm.zs || 4);
  const n = Math.max(1, Math.round(U / (spacing / 2)));
  const extra = opts.pull || 0;
  const max = prm.ms > 0 ? prm.ms : LONGEST;
  const lastRaw = [null, null], wasShort = [false, false];
  for (let i = 0; i <= n; i++) {
    const side = i % 2;
    const [a, b] = pairAt(col, (U * i) / n);
    const p = side ? b : a, q = side ? a : b;
    const w = Math.hypot(p.x - q.x, p.y - q.y);
    let s = shifted(p, q, (prm.pc ? prm.pc[side] : 0) + ((prm.pp ? prm.pp[side] : 0) / 100) * w + extra);
    // on the inside of a tight bend every other stitch stops short, so the needle holes do not pile up
    const prev = lastRaw[side];
    const crowded = prev && Math.hypot(prev.x - p.x, prev.y - p.y) < (prm.sd ?? 2.5);
    if (crowded && !wasShort[side] && w > 10) {
      const f = Math.min(0.5, (prm.si ?? 15) / 100);
      s = { x: s.x + (q.x - s.x) * f, y: s.y + (q.y - s.y) * f };
      wasShort[side] = true;
    } else wasShort[side] = false;
    lastRaw[side] = p;
    pushSplit(out, s, max, i);
  }
  return out;
}

export function runStitches(pts, prm) {
  if (pts.length < 2) return [];
  const once = prm.manual ? pts.map((p) => ({ x: p.x, y: p.y })) : genRun(pts, { len: Math.max(8, prm.len || 25), repeats: prm.bean ? 2 * prm.bean + 1 : 1 });
  const out = [];
  for (let r = 0; r < Math.max(1, prm.rep || 1); r++) {
    const pass = r % 2 ? once.slice().reverse() : once;
    for (const p of pass) push(out, p);
  }
  return out;
}

// All the stitches of laid-out lettering (`cols` from layoutStitchText), moved by matrix m.
// opts: { spacing (0.1 mm between stitches; default: the font's own), pull (extra pull compensation), underlay }
// Returns runs; the thread is cut between them.
export function columnRuns(cols, m, opts = {}) {
  const runs = [];
  let cur = null, stop = true;
  for (const e of cols.e) {
    const prm = cols.p[e.p] || {};
    const pts = e.t === 's' ? satinStitches(unflat(e.a, m), unflat(e.b, m), e.cut, prm, opts) : runStitches(unflat(e.pts, m), prm);
    if (!pts.length) continue;
    const last = cur && cur[cur.length - 1];
    if (cur && !stop && Math.hypot(last.x - pts[0].x, last.y - pts[0].y) <= (prm.mj ?? 30)) {
      for (const p of pts) push(cur, p);
    } else {
      cur = pts.slice();
      runs.push(cur);
    }
    stop = !!e.k;
  }
  return runs.filter((r) => r.length >= 2);
}
