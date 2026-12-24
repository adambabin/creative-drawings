// Dense spots: places where the needle goes down so often within one square millimetre that
// thread piles up (a hard lump, a nest under the fabric, or a broken thread). This module measures
// them and thins them out. The export check and the "Fix it" in the export window share it, so
// what one counts is exactly what the other repairs.
//
// All points are needle holes in 0.1 mm units. The square-millimetre grid is anchored at the
// top-left corner of everything that is sewn, so a finished file measures the same when it is read
// back as it did when it was written.

export const DENSE_CELL = 10;   // 1 mm
export const DENSE_LIMIT = 24;  // needle holes in one square millimetre before it counts as dense
                                // (well-digitised lettering reaches about 17)

function grid(lists) {
  let ax = Infinity, ay = Infinity, bx = -Infinity, by = -Infinity;
  for (const L of lists) for (const p of L) { if (p.x < ax) ax = p.x; if (p.y < ay) ay = p.y; if (p.x > bx) bx = p.x; if (p.y > by) by = p.y; }
  if (!Number.isFinite(ax)) ax = ay = bx = by = 0;
  const key = (p) => Math.floor((p.x - ax) / DENSE_CELL) * 100003 + Math.floor((p.y - ay) / DENSE_CELL);
  const counts = new Map();
  for (const L of lists) for (const p of L) { const k = key(p); counts.set(k, (counts.get(k) || 0) + 1); }
  const centre = (k) => { const cx = Math.round(k / 100003), cy = k - cx * 100003; return { x: ax + (cx + 0.5) * DENSE_CELL, y: ay + (cy + 0.5) * DENSE_CELL }; };
  return { ax, ay, bx, by, key, counts, centre };
}

// lists: arrays of { x, y }. Returns { densest, spots }: the highest count in any square
// millimetre, and every square millimetre over the limit as { x, y, n } (its middle, densest first).
export function measureDensity(lists, limit = DENSE_LIMIT) {
  const g = grid(lists);
  let densest = 0;
  const spots = [];
  for (const [k, n] of g.counts) {
    if (n > densest) densest = n;
    if (n > limit) spots.push({ ...g.centre(k), n });
  }
  spots.sort((a, b) => b.n - a.n);
  return { densest, spots };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function distToSeg(p, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y, l2 = vx * vx + vy * vy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + vx * t), p.y - (a.y + vy * t));
}

// Thin out the dense spots of `lists` (each list: the needle holes of one unbroken line of
// stitching, in sewing order). The lists are changed in place. Only needle holes inside a square
// millimetre that is over the limit are touched, and only in ways that leave the design looking
// the same:
//
//   1. a hole the thread passes straight through is left out (the two stitches become one);
//   2. a stitch that goes over the same two places as its neighbour (a repeated pass of a bold
//      line, or satin stitches lying closer together than the thread is thick) is left out
//      together with the stitch back;
//   3. where stitches fan out from one point (the inside of a tight satin curve), every stitch too
//      many stops up to 1.3 mm short of that point, as a digitiser's "short stitch" does.
//
// The first and last hole of every list stay (that is where the thread is tied in), as do the
// outermost holes of the design, so its size does not change. No stitch becomes shorter than
// `min` or longer than a sewable stitch, and every hole stays on the line the design drew.
// Returns { removed, moved, before, after }: holes left out, stitches shortened, and the highest
// count per square millimetre before and after.
export function thinDense(lists, { limit = DENSE_LIMIT, min = 4, near = 3.5, maxMerge = 60, maxStitch = 121 } = {}) {
  const g = grid(lists);
  let before = 0;
  for (const n of g.counts.values()) if (n > before) before = n;
  let removed = 0, moved = 0;
  if (before <= limit) return { removed, moved, before, after: before };
  const { counts, key } = g;
  const over = (p) => (counts.get(key(p)) || 0) > limit;
  const drop = (p) => counts.set(key(p), counts.get(key(p)) - 1);
  const outer = (p) => p.x === g.ax || p.x === g.bx || p.y === g.ay || p.y === g.by;
  const okLen = (a, b, max) => { const d = dist(a, b); return d >= min && d <= max; };

  for (const L of lists) {
    let i = 1;
    while (i < L.length - 1) {
      const p = L[i];
      if (!over(p) || outer(p)) { i++; continue; }
      const a = L[i - 1], b = L[i + 1];
      // 1. the thread passes straight through
      if (distToSeg(p, a, b) <= 3 && okLen(a, b, maxMerge)) { L.splice(i, 1); drop(p); removed++; continue; }
      // 2. there and back over the same two places: A, B, A', B' becomes A, B'
      //    (p is B, with the pair starting here, or p is A', with the pair starting one earlier)
      let cut = -1;
      for (const j of [i, i - 1]) {
        if (j < 1 || j + 2 > L.length - 1) continue;
        if (outer(L[j]) || outer(L[j + 1])) continue;
        if (dist(L[j - 1], L[j + 1]) <= near && dist(L[j], L[j + 2]) <= near && okLen(L[j - 1], L[j + 2], maxStitch)) { cut = j; break; }
      }
      if (cut >= 0) {
        drop(L[cut]); drop(L[cut + 1]);
        L.splice(cut, 2);
        removed += 2;
        i = Math.max(1, cut);
        continue;
      }
      // 3. stitches fanning out from this point: stop this one short of it
      const ux = a.x - p.x, uy = a.y - p.y, vx = b.x - p.x, vy = b.y - p.y;
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (lu >= 15 && lv >= 15 && (ux * vx + uy * vy) / (lu * lv) > 0.85) {
        let done = false;
        for (const back of [10, 7, 13]) {
          if (back > lu * 0.45) continue;
          const q = { x: Math.round(p.x + (ux / lu) * back) + 0, y: Math.round(p.y + (uy / lu) * back) + 0 };
          if ((counts.get(key(q)) || 0) + 1 > limit) continue;
          if (dist(q, a) < min || dist(q, b) < min || dist(q, b) > maxStitch) continue;
          drop(p);
          counts.set(key(q), (counts.get(key(q)) || 0) + 1);
          L[i] = q;
          moved++;
          done = true;
          break;
        }
        if (done) { i++; continue; }
      }
      i++;
    }
  }
  let after = 0;
  for (const n of counts.values()) if (n > after) after = n;
  return { removed, moved, before, after };
}
