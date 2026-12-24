// Split a design into sections for a multi-position hoop.
//
// Input is the design as a list of "runs" (unbroken lines of stitches in one colour, in sewing
// order). Every run is given to one hoop position whose 100 x 100 mm window contains it. Runs that
// are too tall for any single window are cut along a line inside the overlap of two windows.
// The sections are then ordered so the hoop is moved as few times as possible while anything that
// overlaps still sews in its original order (so outlines stay on top of fills).

import { bboxOf, bboxInside, bboxIntersects, dedupe } from './geom.js';
import { addLocks } from './stitchgen.js';

const fitsOf = (bb, fields) => fields.filter((f) => bboxInside(bb, f, 0.01)).map((f) => f.index);

// Pick the fewest windows that together cover the run, and the cut lines between them.
function chooseCover(bb, fields) {
  const cands = fields.filter((f) => bb.x0 >= f.x0 - 0.01 && bb.x1 <= f.x1 + 0.01).sort((a, b) => a.y0 - b.y0);
  const chosen = [];
  let y = bb.y0;
  for (let guard = 0; guard < fields.length + 1; guard++) {
    let best = null;
    for (const f of cands) {
      if (chosen.includes(f)) continue;
      if (f.y0 <= y + 0.01 && f.y1 > y && (!best || f.y1 > best.y1)) best = f;
    }
    if (!best) return null;
    chosen.push(best);
    if (best.y1 >= bb.y1 - 0.01) break;
    y = best.y1;
  }
  if (chosen[chosen.length - 1].y1 < bb.y1 - 0.01) return null;
  const cuts = [];
  for (let i = 0; i + 1 < chosen.length; i++) cuts.push((chosen[i + 1].y0 + chosen[i].y1) / 2);
  return { fields: chosen, cuts };
}

// The parts of a polyline that lie inside the horizontal strip lo <= y <= hi.
function clipStrip(pts, lo, hi) {
  const frags = [];
  let cur = pts[0].y >= lo && pts[0].y <= hi ? [pts[0]] : null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], p = pts[i];
    const dy = p.y - a.y;
    let t0 = 0, t1 = 1;
    if (dy === 0) {
      if (a.y < lo || a.y > hi) t0 = 2; // outside
    } else {
      const tl = (lo - a.y) / dy, th = (hi - a.y) / dy;
      t0 = Math.max(0, Math.min(tl, th));
      t1 = Math.min(1, Math.max(tl, th));
    }
    if (t0 > t1) { if (cur) { frags.push(cur); cur = null; } continue; }
    const at = (t) => ({ x: a.x + (p.x - a.x) * t, y: a.y + dy * t });
    if (!cur) cur = [t0 > 0 ? at(t0) : a];
    cur.push(t1 < 1 ? at(t1) : p);
    if (t1 < 1) { frags.push(cur); cur = null; }
  }
  if (cur) frags.push(cur);
  return frags;
}

// Cut a run along horizontal lines. Returns pieces grouped top band first. Neighbouring pieces
// overlap by 2 x `overlap`, so a hair of misalignment between hoopings does not open a gap.
function cutRun(pts, cuts, joinDist, locks, overlap = 5) {
  const pieces = [];
  for (let b = 0; b <= cuts.length; b++) {
    const lo = b > 0 ? cuts[b - 1] - overlap : -Infinity;
    const hi = b < cuts.length ? cuts[b] + overlap : Infinity;
    let acc = null;
    const flush = () => {
      if (!acc) return;
      const clean = dedupe(acc, 0.5);
      let L = 0;
      for (let i = 1; i < clean.length; i++) L += Math.hypot(clean[i].x - clean[i - 1].x, clean[i].y - clean[i - 1].y);
      if (clean.length >= 2 && L >= 3) pieces.push(locks ? addLocks(clean) : clean);
      acc = null;
    };
    for (const f of clipStrip(pts, lo, hi)) {
      if (acc) {
        const e = acc[acc.length - 1], st = f[0];
        if (Math.hypot(e.x - st.x, e.y - st.y) <= joinDist) { for (const q of f) acc.push(q); continue; }
        flush();
      }
      acc = f.slice();
    }
    flush();
  }
  return pieces;
}

// runs:   [{ pts: [{x,y}], color, src? }]
// fields: from hoopGeometry().fields (usable windows)
//
// The same design can often be sewn with different sets of hoop positions (a tall part can be cut
// between Top and Bottom, or between Middle and Bottom...). Every combination of positions is
// tried and the one needing the fewest hoopings (then the fewest cuts) wins.
export function splitRuns(runs, fields, opts = {}) {
  const full = splitWith(runs, fields, opts);
  const n = fields.length;
  if (n < 3 || n > 5 || full.problems.length || full.sections.length <= 1) return full;
  let best = full;
  for (let mask = 1; mask < (1 << n) - 1; mask++) {
    const sub = fields.filter((f, i) => mask & (1 << i));
    const r = splitWith(runs, sub, opts);
    if (r.problems.length) continue;
    if (r.sections.length < best.sections.length || (r.sections.length === best.sections.length && r.cutCount < best.cutCount)) best = r;
  }
  return best;
}

function splitWith(runs, fields, { keepOrder = false, joinDist = 30, locks = true } = {}) {
  const problems = [];
  let units = [];
  let cutCount = 0;
  runs.forEach((run, ri) => {
    const bb = bboxOf(run.pts);
    if (!bb) return;
    const fits = fitsOf(bb, fields);
    if (fits.length) { units.push({ pts: run.pts, color: run.color, run: ri, src: run.src, bb, fits }); return; }
    const cover = chooseCover(bb, fields);
    if (!cover) { problems.push({ run: ri, src: run.src, bb }); return; }
    cutCount++;
    for (const piece of cutRun(run.pts, cover.cuts, joinDist, locks)) {
      const pbb = bboxOf(piece);
      const pf = fitsOf(pbb, fields);
      if (!pf.length) { problems.push({ run: ri, src: run.src, bb: pbb }); continue; }
      units.push({ pts: piece, color: run.color, run: ri, src: run.src, bb: pbb, fits: pf, cut: true });
    }
  });

  const n = units.length;
  let forcedOrder = false;
  if (n > 4000 && !keepOrder) { keepOrder = true; forcedOrder = true; }

  // preds[j] = units that must be sewn before unit j
  const preds = new Array(n);
  for (let j = 0; j < n; j++) {
    if (keepOrder) { preds[j] = j ? [j - 1] : []; continue; }
    const list = [];
    const bj = units[j].bb;
    // (the pieces of one divided run only meet at their joint: either may be sewn first)
    for (let i = 0; i < j; i++) if (units[i].run !== units[j].run && bboxIntersects(units[i].bb, bj, 2)) list.push(i);
    preds[j] = list;
  }
  const fitMask = units.map((u) => { let m = 0; for (const f of u.fits) m |= 1 << f; return m; });

  const done = new Uint8Array(n);
  const sections = [];
  let left = n, curField = -1;
  while (left > 0) {
    let best = -1, bestList = null;
    for (const f of fields) {
      if (f.index === curField) continue;
      const taken = new Uint8Array(n);
      const list = [];
      for (let j = 0; j < n; j++) {
        if (done[j] || !(fitMask[j] & (1 << f.index))) continue;
        let ok = true;
        for (const p of preds[j]) if (!done[p] && !taken[p]) { ok = false; break; }
        if (ok) { taken[j] = 1; list.push(j); }
      }
      if (!bestList || list.length > bestList.length) { best = f.index; bestList = list; }
    }
    if (!bestList || !bestList.length) break; // cannot happen: every unit fits some window
    for (const j of bestList) done[j] = 1;
    left -= bestList.length;
    const field = fields.find((f) => f.index === best);
    sections.push({ field, runs: bestList.map((j) => units[j]) });
    curField = best;
  }

  for (const s of sections) {
    s.bbox = null;
    s.stitches = 0;
    const colors = [];
    for (const u of s.runs) {
      s.stitches += u.pts.length;
      s.bbox = s.bbox ? { x0: Math.min(s.bbox.x0, u.bb.x0), y0: Math.min(s.bbox.y0, u.bb.y0), x1: Math.max(s.bbox.x1, u.bb.x1), y1: Math.max(s.bbox.y1, u.bb.y1) } : { ...u.bb };
      if (colors[colors.length - 1] !== u.color) colors.push(u.color);
    }
    s.colors = colors;
  }
  return { sections, problems, cutCount, unitCount: n, forcedOrder };
}

// Positioning tacks: two small marks in opposite corners of the usable window. Brother machines
// centre whatever they load, so giving every section the same outer extent keeps the sections
// lined up with each other when the hoop is moved between positions.
// `flip` uses the other pair of corners (top-right and bottom-left).
// Each mark is three stitches of 1.2 to 1.7 mm: big enough to sew cleanly and to pick out later.
export function tackRuns(field, color, flip = false) {
  const w = field.halfW, h = field.halfH, s = 12, k = flip ? -1 : 1;
  const tack = (sx, sy) => {
    const x = field.cx + sx * w, y = field.cy + sy * h;
    return { color, tack: true, pts: [{ x, y }, { x: x - sx * s, y }, { x, y: y - sy * s }, { x, y }] };
  };
  return [tack(-k, -1), tack(k, 1)];
}

// The tacks are a colour block of their own, in a different colour from the stitching that
// follows, so that every machine and every program treats the two as separate steps and stops in
// between. (On the machine this only names the step: the tacks are sewn in whatever thread is in.)
export const tackColor = (next) => (next === 16 ? 39 : 16); // Silver, or Gray before silver thread

// Pick the pair of corners whose tacks stay clear of the design, so they are easy to pick out later.
export function tackFlip(field, sections, clear = 40) {
  const gap = (flip) => {
    const k = flip ? -1 : 1;
    const cs = [{ x: field.cx - k * field.halfW, y: field.cy - field.halfH }, { x: field.cx + k * field.halfW, y: field.cy + field.halfH }];
    let min = Infinity;
    for (const sec of sections) for (const u of sec.runs) {
      if (cs.every((c) => c.x < u.bb.x0 - min || c.x > u.bb.x1 + min || c.y < u.bb.y0 - min || c.y > u.bb.y1 + min)) continue;
      for (const p of u.pts) for (const c of cs) { const d = Math.hypot(p.x - c.x, p.y - c.y); if (d < min) min = d; }
    }
    return min;
  };
  const a = gap(false);
  if (a >= clear) return false;
  return gap(true) > a;
}

// The complete run list for one section file, with coordinates still in hoop space.
export function sectionRuns(section, { tacks = true, flip = false } = {}) {
  if (!tacks || !section.runs.length) return section.runs.slice();
  const first = section.runs[0];
  const t = tackRuns(section.field, tackColor(first.color), flip);
  return [...t, { ...first, stopBefore: true }, ...section.runs.slice(1)];
}
