// Geometry helpers. All coordinates are in embroidery units: 1 unit = 0.1 mm, y grows downward.

export const MM = 10; // units per millimetre

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export function bboxOf(pts) {
  if (!pts || !pts.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1 };
}

export function bboxUnion(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

export const bboxIntersects = (a, b, pad = 0) =>
  a.x0 <= b.x1 + pad && b.x0 <= a.x1 + pad && a.y0 <= b.y1 + pad && b.y0 <= a.y1 + pad;

export const bboxInside = (inner, outer, eps = 1e-6) =>
  inner.x0 >= outer.x0 - eps && inner.x1 <= outer.x1 + eps && inner.y0 >= outer.y0 - eps && inner.y1 <= outer.y1 + eps;

// ---- affine matrices [a, b, c, d, e, f]:  x' = a*x + c*y + e ;  y' = b*x + d*y + f
export const IDENTITY = [1, 0, 0, 1, 0, 0];
export const applyM = (m, p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
export function mulM(m, n) {
  // result = m ∘ n  (apply n first, then m)
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
export const translateM = (dx, dy) => [1, 0, 0, 1, dx, dy];
export function scaleM(sx, sy, cx = 0, cy = 0) {
  return [sx, 0, 0, sy, cx - sx * cx, cy - sy * cy];
}
export function rotateM(rad, cx = 0, cy = 0) {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
}

export function pathLength(pts, closed = false) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  if (closed && pts.length > 1) L += dist(pts[pts.length - 1], pts[0]);
  return L;
}

// Remove consecutive duplicate points.
export function dedupe(pts, eps = 1e-6) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q.x - p.x) > eps || Math.abs(q.y - p.y) > eps) out.push(p);
  }
  return out;
}

// Centripetal Catmull-Rom spline through the points -> dense polyline.
export function smoothPath(pts, closed = false, step = 4) {
  const src = dedupe(pts);
  const n = src.length;
  if (n < 3) return src.map((p) => ({ x: p.x, y: p.y }));
  const get = (i) => {
    if (closed) return src[((i % n) + n) % n];
    return src[Math.max(0, Math.min(n - 1, i))];
  };
  const out = [];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    const d = dist(p1, p2);
    const segs = Math.max(2, Math.ceil(d / step));
    const t0 = 0;
    const t1 = t0 + Math.sqrt(dist(p0, p1) || 1e-3);
    const t2 = t1 + Math.sqrt(d || 1e-3);
    const t3 = t2 + Math.sqrt(dist(p2, p3) || 1e-3);
    for (let s = 0; s < segs; s++) {
      const t = t1 + ((t2 - t1) * s) / segs;
      const a1 = mix(p0, p1, t0, t1, t), a2 = mix(p1, p2, t1, t2, t), a3 = mix(p2, p3, t2, t3, t);
      const b1 = mix(a1, a2, t0, t2, t), b2 = mix(a2, a3, t1, t3, t);
      out.push(mix(b1, b2, t1, t2, t));
    }
  }
  if (!closed) out.push({ x: src[n - 1].x, y: src[n - 1].y });
  return out;
}
function mix(a, b, ta, tb, t) {
  const w = (t - ta) / (tb - ta);
  return { x: a.x + (b.x - a.x) * w, y: a.y + (b.y - a.y) * w };
}

// Ramer-Douglas-Peucker simplification.
export function simplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = 0, idx = -1;
    const A = pts[a], B = pts[b];
    const dx = B.x - A.x, dy = B.y - A.y;
    const len = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) {
      // closed rings start and end on the same point: fall back to the distance from that point
      const d = len > 1e-9 ? Math.abs((pts[i].x - A.x) * dy - (pts[i].y - A.y) * dx) / len : Math.hypot(pts[i].x - A.x, pts[i].y - A.y);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

// Simplify a closed ring (the closing point is not repeated in the result).
export function simplifyRing(pts, eps) {
  let ring = dedupe(pts);
  if (ring.length > 1 && Math.hypot(ring[0].x - ring[ring.length - 1].x, ring[0].y - ring[ring.length - 1].y) < 1e-6) ring = ring.slice(0, -1);
  if (ring.length < 4) return ring;
  const out = simplify(ring.concat([ring[0]]), eps);
  out.pop();
  return out;
}

// Point at distance `d` along a polyline with cumulative lengths `cum`.
export function cumulative(pts) {
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + dist(pts[i - 1], pts[i]);
  return cum;
}
export function pointAt(pts, cum, d) {
  const total = cum[cum.length - 1];
  if (d <= 0) return { x: pts[0].x, y: pts[0].y };
  if (d >= total) return { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y };
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid; else hi = mid;
  }
  const seg = cum[hi] - cum[lo] || 1e-9;
  return lerp(pts[lo], pts[hi], (d - cum[lo]) / seg);
}

// Resample a polyline into stitches roughly `step` apart. Sharp corners are always kept.
// With `tol` > 0 stitches get shorter on curves, so the stitched line never strays more than
// `tol` from the drawn one (but never shorter than `minStep`).
export function resample(pts, step, closed = false, cornerDeg = 28, tol = 0, minStep = 8) {
  let src = dedupe(pts);
  if (src.length < 2) return src.map((p) => ({ x: p.x, y: p.y }));
  if (closed) src = src.concat([{ x: src[0].x, y: src[0].y }]);
  src = dedupe(src);
  const n = src.length;
  // find corner indices
  const corners = [0];
  const cosT = Math.cos((cornerDeg * Math.PI) / 180);
  for (let i = 1; i < n - 1; i++) {
    const ax = src[i].x - src[i - 1].x, ay = src[i].y - src[i - 1].y;
    const bx = src[i + 1].x - src[i].x, by = src[i + 1].y - src[i].y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la === 0 || lb === 0) continue;
    if ((ax * bx + ay * by) / (la * lb) < cosT) corners.push(i);
  }
  corners.push(n - 1);
  const out = [{ x: src[0].x, y: src[0].y }];
  for (let c = 1; c < corners.length; c++) {
    const span = src.slice(corners[c - 1], corners[c] + 1);
    const cum = cumulative(span);
    const L = cum[cum.length - 1];
    if (tol > 0 && span.length > 2 && chordDeviation(span, cum, 0, L) > tol) {
      let d = 0;
      while (L - d > 1e-6) {
        let s = Math.min(step, L - d);
        while (s > minStep && chordDeviation(span, cum, d, d + s) > tol) s = Math.max(minStep, s * 0.8);
        if (L - d - s < minStep * 0.6) s = L - d; // do not leave a tiny last stitch
        d += s;
        out.push(pointAt(span, cum, d));
      }
    } else {
      const k = Math.max(1, Math.round(L / step));
      for (let i = 1; i <= k; i++) out.push(pointAt(span, cum, (L * i) / k));
    }
  }
  return out;
}

// Largest distance between a stretch of a polyline (from distance d0 to d1 along it) and its chord.
function chordDeviation(pts, cum, d0, d1) {
  const A = pointAt(pts, cum, d0), B = pointAt(pts, cum, d1);
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d0) lo = mid; else hi = mid; }
  let max = 0;
  for (let i = lo + 1; i < pts.length && cum[i] < d1; i++) {
    const d = distToSegment(pts[i], A, B).d;
    if (d > max) max = d;
  }
  return max;
}

// Even-odd point-in-polygon across several rings.
export function pointInRings(p, rings) {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i], b = r[j];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
  }
  return inside;
}

// Non-zero winding point-in-polygon across several rings.
export function pointInRingsNonZero(p, rings) {
  let wind = 0;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[j], b = r[i];
      if (a.y <= p.y) {
        if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) wind++;
      } else if (b.y <= p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) wind--;
    }
  }
  return wind !== 0;
}

export function distToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return { d: Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)), t };
}

export function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j].x + r[i].x) * (r[j].y - r[i].y);
  return a / 2;
}

// Direction (degrees, 0..180) of the long axis of a shape given by its rings, or null when the
// shape is about as wide as it is tall.
export function longAxisAngle(rings) {
  const segs = [];
  let sw = 0, mx = 0, my = 0;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[j], b = r[i], l = Math.hypot(b.x - a.x, b.y - a.y);
      if (!l) continue;
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      segs.push([cx, cy, l]);
      sw += l; mx += cx * l; my += cy * l;
    }
  }
  if (!sw) return null;
  mx /= sw; my /= sw;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y, l] of segs) { sxx += l * (x - mx) * (x - mx); syy += l * (y - my) * (y - my); sxy += l * (x - mx) * (y - my); }
  const tr = sxx + syy, disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - (sxx * syy - sxy * sxy)));
  const big = tr / 2 + disc, small = tr / 2 - disc;
  if (small > 0 && big / small < 1.3) return null;
  const deg = (Math.atan2(2 * sxy, sxx - syy) / 2) * (180 / Math.PI);
  return ((deg % 180) + 180) % 180;
}
