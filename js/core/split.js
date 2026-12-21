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

// Cut a run along horizontal lines. Returns pieces grouped top band first.
function cutRun(pts, cuts, joinDist, locks) {
  const band = (yy) => { let b = 0; for (const c of cuts) if (yy > c) b++; return b; };
  const frags = [];
  let cur = { band: band(pts[0].y), pts: [pts[0]] };
  for (let i = 1; i < pts.length; i++) {
    const q = pts[i];
    const bq = band(q.y);
    let from = pts[i - 1];
    while (cur.band !== bq) {
      const down = bq > cur.band;
      const c = down ? cuts[cur.band] : cuts[cur.band - 1];
      const t = q.y === from.y ? 0 : (c - from.y) / (q.y - from.y);
      const X = { x: from.x + (q.x - from.x) * t, y: c };
      cur.pts.push(X);
      frags.push(cur);
      cur = { band: cur.band + (down ? 1 : -1), pts: [X] };
      from = X;
    }
    cur.pts.push(q);
  }
  frags.push(cur);

  const pieces = [];
  for (let b = 0; b <= cuts.length; b++) {
    let acc = null;
    const flush = () => {
      if (!acc) return;
      const clean = dedupe(acc, 0.5);
      if (clean.length >= 2) pieces.push(locks ? addLocks(clean) : clean);
      acc = null;
    };
    for (const f of frags) {
      if (f.band !== b) continue;
      if (acc) {
        const e = acc[acc.length - 1], s = f.pts[0];
        if (Math.hypot(e.x - s.x, e.y - s.y) <= joinDist) { for (const p of f.pts) acc.push(p); continue; }
        flush();
      }
      acc = f.pts.slice();
    }
    flush();
  }
  return pieces;
}

// runs:   [{ pts: [{x,y}], color, src? }]
// fields: from hoopGeometry().fields (usable windows)
export function splitRuns(runs, fields, { keepOrder = false, joinDist = 30, locks = true } = {}) {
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
    for (let i = 0; i < j; i++) if (bboxIntersects(units[i].bb, bj, 2)) list.push(i);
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

// Positioning tacks: two tiny knots in opposite corners of the usable window. Brother machines
// centre whatever they load, so giving every section the same outer extent keeps the sections
// lined up with each other when the hoop is moved between positions.
export function tackRuns(field, color) {
  const w = field.halfW, h = field.halfH, s = 8;
  return [
    { color, tack: true, pts: [{ x: field.cx - w, y: field.cy - h }, { x: field.cx - w + s, y: field.cy - h }, { x: field.cx - w, y: field.cy - h + s }, { x: field.cx - w, y: field.cy - h }] },
    { color, tack: true, pts: [{ x: field.cx + w, y: field.cy + h }, { x: field.cx + w - s, y: field.cy + h }, { x: field.cx + w, y: field.cy + h - s }, { x: field.cx + w, y: field.cy + h }] },
  ];
}

// The complete run list for one section file, with coordinates still in hoop space.
export function sectionRuns(section, { tacks = true } = {}) {
  if (!tacks || !section.runs.length) return section.runs.slice();
  const first = section.runs[0];
  const t = tackRuns(section.field, first.color);
  return [...t, { ...first, stopBefore: true }, ...section.runs.slice(1)];
}
