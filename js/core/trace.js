// Picture tracing: turns a bitmap into embroidery-friendly geometry.
//   areas - solid regions, as rings (outer ring plus counter-wound holes) that can be filled
//   lines - thin strokes, as centre lines with a measured stroke width
// Everything here is plain arithmetic on { width, height, data } (RGBA bytes), so it also runs in Node.
// Output coordinates are bitmap pixels (pixel centres sit at +0.5).

import { simplify, simplifyRing, ringArea } from './geom.js';

const d2 = (r, g, b, R, G, B) => (r - R) * (r - R) + (g - G) * (g - G) + (b - B) * (b - B);

// ---------------------------------------------------------------- pixels
function unpack(img) {
  const n = img.width * img.height;
  const px = new Uint8Array(n * 3), op = new Uint8Array(n);
  const d = img.data;
  for (let i = 0, j = 0, k = 0; i < n; i++, j += 4, k += 3) {
    px[k] = d[j]; px[k + 1] = d[j + 1]; px[k + 2] = d[j + 2];
    op[i] = d[j + 3] >= 128 ? 1 : 0;
  }
  return { px, op };
}

// Anti-aliased edges contain in-between colours. Snap each of those to the nearer of the two
// colours it blends, so edges become crisp and the blends do not turn into colours of their own.
function unblend(px, op, w, h, passes = 2) {
  let src = px;
  for (let pass = 0; pass < passes; pass++) {
    const dst = new Uint8Array(src);
    for (let y = 0; y < h; y++) {
      const ya = y > 0 ? y - 1 : y, yb = y < h - 1 ? y + 1 : y;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!op[i]) continue;
        const c = i * 3, cr = src[c], cg = src[c + 1], cb = src[c + 2];
        const xa = x > 0 ? x - 1 : x, xb = x < w - 1 ? x + 1 : x;
        // a = the neighbour that differs most from this pixel
        let a = -1, da = 900;
        for (let yy = ya; yy <= yb; yy++) for (let xx = xa; xx <= xb; xx++) {
          const j = yy * w + xx;
          if (!op[j]) continue;
          const k = j * 3, dd = d2(cr, cg, cb, src[k], src[k + 1], src[k + 2]);
          if (dd > da) { da = dd; a = k; }
        }
        if (a < 0) continue;
        const ar = src[a], ag = src[a + 1], ab = src[a + 2];
        // b = the neighbour that differs most from a
        let b = -1, db = 2300;
        for (let yy = ya; yy <= yb; yy++) for (let xx = xa; xx <= xb; xx++) {
          const j = yy * w + xx;
          if (!op[j]) continue;
          const k = j * 3, dd = d2(ar, ag, ab, src[k], src[k + 1], src[k + 2]);
          if (dd > db) { db = dd; b = k; }
        }
        if (b < 0 || b === c) continue;
        const br = src[b], bg = src[b + 1], bb = src[b + 2];
        const t = ((cr - ar) * (br - ar) + (cg - ag) * (bg - ag) + (cb - ab) * (bb - ab)) / db;
        if (t < 0.12 || t > 0.88) continue;
        const perp = da - t * t * db; // squared distance from the line a-b in colour space
        if (perp > 0.07 * db + 120) continue;
        const k = t < 0.5 ? a : b;
        dst[c] = src[k]; dst[c + 1] = src[k + 1]; dst[c + 2] = src[k + 2];
      }
    }
    src = dst;
  }
  return src;
}

// The colour of the page: what most of the picture's border looks like (opaque pictures only).
function borderColor(px, w, h) {
  const rs = [], gs = [], bs = [];
  const add = (x, y) => { const k = (y * w + x) * 3; rs.push(px[k]); gs.push(px[k + 1]); bs.push(px[k + 2]); };
  for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { add(0, y); add(w - 1, y); }
  const med = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
  const r = med(rs), g = med(gs), b = med(bs);
  let near = 0;
  for (let i = 0; i < rs.length; i++) if (d2(rs[i], gs[i], bs[i], r, g, b) < 48 * 48) near++;
  return near >= rs.length * 0.6 ? { r, g, b } : null;
}

// Reduce the picture to a few colours. Returns the palette (most used first) and a label per pixel
// (0 = background / transparent, otherwise palette index + 1).
function quantize(px, op, w, h, want, bgMode) {
  const n = w * h;
  const cnt = new Float64Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
  let opaque = 0;
  for (let i = 0, k = 0; i < n; i++, k += 3) {
    if (!op[i]) continue;
    const bin = ((px[k] >> 3) << 10) | ((px[k + 1] >> 3) << 5) | (px[k + 2] >> 3);
    cnt[bin]++; sr[bin] += px[k]; sg[bin] += px[k + 1]; sb[bin] += px[k + 2];
    opaque++;
  }
  const labels = new Uint8Array(n);
  if (!opaque) return { palette: [], labels, background: null };
  const hasAlpha = opaque < n * 0.995;
  const bg = !hasAlpha && bgMode !== 'none' ? borderColor(px, w, h) : null;

  const pts = [];
  for (let bin = 0; bin < 32768; bin++) if (cnt[bin]) pts.push({ r: sr[bin] / cnt[bin], g: sg[bin] / cnt[bin], b: sb[bin] / cnt[bin], w: cnt[bin], bin, c: 0 });

  // seeds: start from the background (or the most common colour), then keep adding the colour
  // that is furthest from every seed so far, favouring colours that many pixels have
  const cs = [];
  if (bg) cs.push({ ...bg, w: 0, fixed: true });
  else { let best = pts[0]; for (const p of pts) if (p.w > best.w) best = p; cs.push({ r: best.r, g: best.g, b: best.b, w: 0 }); }
  const near = new Float64Array(pts.length).fill(Infinity);
  while (cs.length < 12) {
    const s = cs[cs.length - 1];
    let best = -1, score = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], dd = d2(p.r, p.g, p.b, s.r, s.g, s.b);
      if (dd < near[i]) near[i] = dd;
      const sc = near[i] * Math.sqrt(p.w);
      if (near[i] > 24 * 24 && sc > score) { score = sc; best = i; }
    }
    if (best < 0) break;
    cs.push({ r: pts[best].r, g: pts[best].g, b: pts[best].b, w: 0 });
  }
  const assign = () => {
    for (const p of pts) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < cs.length; i++) { const dd = d2(p.r, p.g, p.b, cs[i].r, cs[i].g, cs[i].b); if (dd < bd) { bd = dd; bi = i; } }
      p.c = bi;
    }
  };
  for (let it = 0; it < 8; it++) {
    assign();
    const acc = cs.map(() => [0, 0, 0, 0]);
    for (const p of pts) { const a = acc[p.c]; a[0] += p.r * p.w; a[1] += p.g * p.w; a[2] += p.b * p.w; a[3] += p.w; }
    cs.forEach((c, i) => { c.w = acc[i][3]; if (!c.fixed && acc[i][3]) { c.r = acc[i][0] / acc[i][3]; c.g = acc[i][1] / acc[i][3]; c.b = acc[i][2] / acc[i][3]; } });
  }
  assign();
  cs.forEach((c) => { c.w = 0; });
  for (const p of pts) cs[p.c].w += p.w;

  // merge clusters until the palette is as small as asked for
  let live = cs.map((c, i) => ({ ...c, ids: [i] })).filter((c) => c.w > 0 || c.fixed);
  const dist2 = (a, b) => d2(a.r, a.g, a.b, b.r, b.g, b.b);
  const merge = (i, j) => {
    const a = live[i], b = live[j], wt = a.w + b.w || 1;
    const fixed = a.fixed || b.fixed, src = a.fixed ? a : b.fixed ? b : null;
    const m = {
      r: src ? src.r : (a.r * a.w + b.r * b.w) / wt, g: src ? src.g : (a.g * a.w + b.g * b.w) / wt, b: src ? src.b : (a.b * a.w + b.b * b.w) / wt,
      w: a.w + b.w, fixed, ids: a.ids.concat(b.ids),
    };
    live = live.filter((_, k) => k !== i && k !== j);
    live.push(m);
  };
  const fgCount = () => live.filter((c) => !c.fixed).length;
  const fgWeight = () => live.reduce((s, c) => s + (c.fixed ? 0 : c.w), 0);
  const nearestTo = (i) => { let bj = -1, bd = Infinity; for (let j = 0; j < live.length; j++) if (j !== i) { const dd = dist2(live[i], live[j]); if (dd < bd) { bd = dd; bj = j; } } return bj; };
  // colours hardly any pixel has
  for (;;) {
    const floor = Math.max(want ? 6 : 12, fgWeight() * (want ? 0.0005 : 0.004));
    const i = live.findIndex((c) => !c.fixed && c.w < floor);
    if (i < 0 || live.length < 2) break;
    merge(i, nearestTo(i));
  }
  if (!want) {
    // colours that are nearly the same
    for (;;) {
      let bi = -1, bj = -1, bd = 42 * 42;
      for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) { const dd = dist2(live[i], live[j]); if (dd < bd) { bd = dd; bi = i; bj = j; } }
      if (bi < 0) break;
      merge(bi, bj);
    }
  }
  const cap = want || 6;
  while (fgCount() > cap && live.length > 1) {
    let bi = -1, bj = -1, bc = Infinity;
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j];
      const cost = (dist2(a, b) * a.w * b.w) / (a.w + b.w || 1);
      if (cost < bc) { bc = cost; bi = i; bj = j; }
    }
    merge(bi, bj);
  }

  let fg = live.filter((c) => !c.fixed).sort((a, b) => b.w - a.w);
  const lut = new Uint8Array(cs.length);
  fg.forEach((c, i) => { for (const id of c.ids) lut[id] = i + 1; });
  const binLabel = new Uint8Array(32768);
  for (const p of pts) binLabel[p.bin] = lut[p.c];
  for (let i = 0, k = 0; i < n; i++, k += 3) {
    if (op[i]) labels[i] = binLabel[((px[k] >> 3) << 10) | ((px[k + 1] >> 3) << 5) | (px[k + 2] >> 3)];
  }
  if (!want) fg = dropFringes(fg, labels, px, op, w, h, bg);
  const total = fg.reduce((s, c) => s + c.w, 0) || 1;
  return {
    palette: fg.map((c) => ({ rgb: [Math.round(c.r), Math.round(c.g), Math.round(c.b)], count: c.w, share: c.w / total })),
    labels,
    background: bg ? [bg.r, bg.g, bg.b] : null,
  };
}

// Compressed pictures (JPEG) have halos around edges: thin bands in an in-between or slightly-off
// colour. A palette colour is such a halo when it hardly ever forms a solid patch and nearly
// always hugs the colours it comes from: either two colours it lies between, or one colour it
// closely resembles. Its pixels are handed to whichever of those they resemble more.
function dropFringes(fg, labels, px, op, w, h, bg) {
  if (fg.length < 2 && !(fg.length && bg)) return fg;
  const cols = [bg ? [bg.r, bg.g, bg.b] : null, ...fg.map((c) => [c.r, c.g, c.b])]; // index = label
  const n = w * h, K = cols.length;
  const count = new Float64Array(K), core = new Float64Array(K);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, l = labels[i];
    if (!l) continue;
    count[l]++;
    if (labels[i - 1] === l && labels[i + 1] === l && labels[i - w] === l && labels[i + w] === l && labels[i - w - 1] === l && labels[i - w + 1] === l && labels[i + w - 1] === l && labels[i + w + 1] === l) core[l]++;
  }
  // share of colour l's pixels that have colour a (and b) within three pixels
  const hugging = (l, a, b) => {
    let both = 0, seen = 0, k = 0;
    const step = Math.max(1, Math.floor(count[l] / 4000));
    for (let i = 0; i < n; i++) {
      if (labels[i] !== l || k++ % step) continue;
      const x = i % w, y = (i - x) / w;
      let hasA = false, hasB = a === b;
      for (let yy = Math.max(0, y - 3); yy <= Math.min(h - 1, y + 3) && !(hasA && hasB); yy++) for (let xx = Math.max(0, x - 3); xx <= Math.min(w - 1, x + 3); xx++) {
        const j = yy * w + xx, m = op[j] ? labels[j] : -1;
        if (m === a) hasA = true;
        if (m === b) hasB = true;
      }
      seen++;
      if (hasA && hasB) both++;
    }
    return seen ? both / seen : 0;
  };
  const fate = new Array(K).fill(null); // label -> { a, b } it dissolves into
  for (let l = 1; l < K; l++) {
    if (!count[l] || core[l] > count[l] * 0.3) continue;
    const c = cols[l];
    let best = null;
    for (let a = 0; a < K && !best; a++) for (let b = a + 1; b < K; b++) {
      if (a === l || b === l || !cols[a] || !cols[b]) continue;
      const A = cols[a], B = cols[b];
      const ab = d2(A[0], A[1], A[2], B[0], B[1], B[2]);
      if (ab < 60 * 60) continue;
      const t = ((c[0] - A[0]) * (B[0] - A[0]) + (c[1] - A[1]) * (B[1] - A[1]) + (c[2] - A[2]) * (B[2] - A[2])) / ab;
      if (t < 0.12 || t > 0.88) continue;
      if (d2(c[0], c[1], c[2], A[0], A[1], A[2]) - t * t * ab > 0.05 * ab + 400) continue;
      if (hugging(l, a, b) >= 0.6) { best = { a, b }; break; }
    }
    if (!best) {
      let near = -1, nd = 90 * 90;
      for (let a = 0; a < K; a++) if (a !== l && cols[a]) { const dd = d2(c[0], c[1], c[2], cols[a][0], cols[a][1], cols[a][2]); if (dd < nd) { nd = dd; near = a; } }
      if (near >= 0 && hugging(l, near, near) >= 0.85) best = { a: near, b: near };
    }
    fate[l] = best;
  }
  if (!fate.some(Boolean)) return fg;
  const keep = [];
  const newLabel = new Uint8Array(K);
  for (let l = 1; l < K; l++) if (!fate[l]) { keep.push(fg[l - 1]); newLabel[l] = keep.length; }
  for (let i = 0, k = 0; i < n; i++, k += 3) {
    const l = labels[i];
    if (!l) continue;
    if (!fate[l]) { labels[i] = newLabel[l]; continue; }
    const { a, b } = fate[l], A = cols[a], B = cols[b];
    const to = d2(px[k], px[k + 1], px[k + 2], A[0], A[1], A[2]) <= d2(px[k], px[k + 1], px[k + 2], B[0], B[1], B[2]) ? a : b;
    const final = to === 0 || fate[to] ? 0 : newLabel[to];
    labels[i] = final;
    if (final) keep[final - 1].w++;
  }
  return keep;
}

// ---------------------------------------------------------------- connected shapes
// 8-connected components of equal labels. comp[i] = component number (1..), 0 for background.
function components(labels, w, h) {
  const n = w * h;
  const comp = new Int32Array(n), order = new Int32Array(n);
  const list = [null];
  let filled = 0;
  for (let s = 0; s < n; s++) {
    if (!labels[s] || comp[s]) continue;
    const id = list.length, lab = labels[s], start = filled;
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    comp[s] = id; order[filled++] = s;
    for (let q = start; q < filled; q++) {
      const i = order[q], x = i % w, y = (i - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let yy = y > 0 ? y - 1 : y; yy <= (y < h - 1 ? y + 1 : y); yy++) {
        for (let xx = x > 0 ? x - 1 : x; xx <= (x < w - 1 ? x + 1 : x); xx++) {
          const j = yy * w + xx;
          if (!comp[j] && labels[j] === lab) { comp[j] = id; order[filled++] = j; }
        }
      }
    }
    list.push({ id, label: lab, start, end: filled, area: filled - start, x0, y0, x1, y1 });
  }
  return { comp, order, list };
}

// Chamfer (3-4) distance from every pixel to the nearest pixel outside its component, in thirds of a pixel.
function distances(comp, w, h) {
  const n = w * h, d = new Int32Array(n), INF = 1 << 28;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, c = comp[i];
    if (!c) continue;
    let v = INF;
    if (x === 0 || y === 0 || x === w - 1) v = 3;
    if (x > 0) v = Math.min(v, comp[i - 1] === c ? d[i - 1] + 3 : 3);
    if (y > 0) {
      v = Math.min(v, comp[i - w] === c ? d[i - w] + 3 : 3);
      if (x > 0) v = Math.min(v, comp[i - w - 1] === c ? d[i - w - 1] + 4 : 4);
      if (x < w - 1) v = Math.min(v, comp[i - w + 1] === c ? d[i - w + 1] + 4 : 4);
    }
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x, c = comp[i];
    if (!c) continue;
    let v = d[i];
    if (y === h - 1) v = Math.min(v, 3);
    if (x < w - 1) v = Math.min(v, comp[i + 1] === c ? d[i + 1] + 3 : 3);
    if (y < h - 1) {
      v = Math.min(v, comp[i + w] === c ? d[i + w] + 3 : 3);
      if (x < w - 1) v = Math.min(v, comp[i + w + 1] === c ? d[i + w + 1] + 4 : 4);
      if (x > 0) v = Math.min(v, comp[i + w - 1] === c ? d[i + w - 1] + 4 : 4);
    }
    d[i] = v;
  }
  return d;
}

// ---------------------------------------------------------------- centre lines of thin strokes
// Zhang-Suen thinning of a 0/1 mask (with a one pixel empty border), in place.
function thin(m, bw, bh) {
  let active = [];
  for (let i = 0; i < m.length; i++) if (m[i]) active.push(i);
  const off = [-bw, -bw + 1, 1, bw + 1, bw, bw - 1, -1, -bw - 1]; // N NE E SE S SW W NW
  for (let guard = 0; guard < 4000; guard++) {
    let removed = 0;
    for (let step = 0; step < 2; step++) {
      const kill = [];
      for (const p of active) {
        if (!m[p]) continue;
        const p2 = m[p + off[0]], p3 = m[p + off[1]], p4 = m[p + off[2]], p5 = m[p + off[3]], p6 = m[p + off[4]], p7 = m[p + off[5]], p8 = m[p + off[6]], p9 = m[p + off[7]];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
        if (A !== 1) continue;
        if (step === 0 ? (p2 && p4 && p6) || (p4 && p6 && p8) : (p2 && p4 && p8) || (p2 && p6 && p8)) continue;
        kill.push(p);
      }
      for (const p of kill) m[p] = 0;
      removed += kill.length;
    }
    if (!removed) break;
    active = active.filter((p) => m[p]);
  }
  void bh;
}

const polyLen = (pts) => { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return L; };

function smoothLine(pts, closed, rounds = 3) {
  let cur = pts;
  const n = pts.length;
  if (n < 4) return pts;
  for (let r = 0; r < rounds; r++) {
    const nx = new Array(n);
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) { nx[i] = cur[i]; continue; }
      const a = cur[(i - 1 + n) % n], b = cur[i], c = cur[(i + 1) % n];
      nx[i] = { x: (a.x + 2 * b.x + c.x) / 4, y: (a.y + 2 * b.y + c.y) / 4 };
    }
    cur = nx;
  }
  return cur;
}

// Skeleton of one component -> chains of points joined at shared end points.
function centreLines(c, comp, dt, w) {
  const bw = c.x1 - c.x0 + 3, bh = c.y1 - c.y0 + 3;
  const m = new Uint8Array(bw * bh);
  for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (comp[y * w + x] === c.id) m[(y - c.y0 + 1) * bw + (x - c.x0 + 1)] = 1;
  thin(m, bw, bh);

  // neighbours: side by side, or diagonal when no side-by-side pixel already links the two
  const nbs = (p) => {
    const out = [];
    if (m[p - 1]) out.push(p - 1);
    if (m[p + 1]) out.push(p + 1);
    if (m[p - bw]) out.push(p - bw);
    if (m[p + bw]) out.push(p + bw);
    for (const dx of [-1, 1]) for (const dy of [-bw, bw]) if (m[p + dx + dy] && !m[p + dx] && !m[p + dy]) out.push(p + dx + dy);
    return out;
  };
  const sk = [];
  for (let p = 0; p < m.length; p++) if (m[p]) sk.push(p);
  if (sk.length < 2) return null;
  const deg = new Uint8Array(m.length);
  for (const p of sk) deg[p] = nbs(p).length;
  const toXY = (p) => { const x = p % bw; return { x: x - 1 + c.x0 + 0.5, y: (p - x) / bw - 1 + c.y0 + 0.5 }; };

  // junctions and line ends: neighbouring ones form a single node
  const nodeOf = new Int32Array(m.length).fill(-1);
  const nodes = [];
  for (const p of sk) {
    if (deg[p] === 2 || nodeOf[p] >= 0) continue;
    const id = nodes.length, stack = [p];
    let sx = 0, sy = 0, k = 0;
    nodeOf[p] = id;
    while (stack.length) {
      const q = stack.pop(), xy = toXY(q);
      sx += xy.x; sy += xy.y; k++;
      for (const r of nbs(q)) if (deg[r] !== 2 && nodeOf[r] < 0) { nodeOf[r] = id; stack.push(r); }
    }
    nodes.push({ x: sx / k, y: sy / k });
  }
  const seen = new Uint8Array(m.length);
  let chains = [];
  const widths = [];
  const walk = (p, q) => {
    const pix = [];
    let prev = p, cur = q;
    while (deg[cur] === 2 && !seen[cur]) {
      seen[cur] = 1;
      pix.push(cur);
      const nb = nbs(cur);
      const next = nb[0] === prev ? nb[1] : nb[0];
      prev = cur; cur = next;
    }
    return { pix, end: cur };
  };
  for (const p of sk) {
    if (deg[p] === 2) continue;
    for (const q of nbs(p)) {
      if (deg[q] !== 2 || seen[q]) continue;
      const { pix, end } = walk(p, q);
      if (deg[end] === 2) continue; // ran into itself: cannot happen from a node, but stay safe
      const pts = [nodes[nodeOf[p]], ...pix.map(toXY), nodes[nodeOf[end]]].map((v) => ({ x: v.x, y: v.y }));
      chains.push({ a: nodeOf[p], b: nodeOf[end], pts, closed: false });
    }
  }
  for (const p of sk) {
    if (deg[p] !== 2 || seen[p]) continue;
    const { pix } = walk(-1, p); // a ring with no junction
    if (pix.length >= 6) chains.push({ a: -1, b: -1, pts: pix.map(toXY), closed: true });
  }
  if (!chains.length) return null;
  for (const ch of chains) ch.len = polyLen(ch.pts) + (ch.closed ? Math.hypot(ch.pts[0].x - ch.pts[ch.pts.length - 1].x, ch.pts[0].y - ch.pts[ch.pts.length - 1].y) : 0);

  // stroke width: ink area / length of the centre line. `typical` is the width most of the
  // centre line sees; the two agree for plain strokes and drift apart when blobs are attached.
  let rawLen = 0;
  for (const ch of chains) rawLen += ch.len;
  const local = sk.map((p) => { const x = p % bw, y = (p - x) / bw; return (2 * dt[(y - 1 + c.y0) * w + (x - 1 + c.x0)]) / 3 - 0.5; }).sort((p, q) => p - q);
  const typical = Math.max(1, local[local.length >> 1]);
  const average = c.area / Math.max(1, rawLen);
  const width = Math.max(1, Math.min(average, typical * 1.5 + 1));

  // tidy up: drop the short side branches thinning leaves behind, and tiny loops
  const degree = () => { const dg = new Int32Array(nodes.length); for (const ch of chains) if (!ch.closed) { dg[ch.a]++; dg[ch.b]++; } return dg; };
  chains = chains.filter((ch) => ch.closed || ch.a !== ch.b || ch.len >= Math.max(6, 2 * width));
  const spur = Math.max(3, 1.3 * width);
  for (let round = 0; round < 2; round++) {
    const dg = degree();
    const before = chains.length;
    chains = chains.filter((ch) => ch.closed || ch.len >= spur || !((dg[ch.a] === 1 && dg[ch.b] >= 3) || (dg[ch.b] === 1 && dg[ch.a] >= 3)));
    if (chains.length === before) break;
  }
  // join chains that simply continue through a node
  for (;;) {
    const dg = degree();
    const ends = nodes.map(() => []);
    chains.forEach((ch, i) => { if (!ch.closed) { ends[ch.a].push(i); ends[ch.b].push(i); } });
    const nd = ends.findIndex((e, i) => dg[i] === 2 && e.length === 2);
    if (nd < 0) break;
    const [i, j] = ends[nd];
    if (i === j) { // a loop that starts and ends on this node
      const ch = chains[i];
      ch.pts.pop(); ch.closed = true; ch.a = ch.b = -1;
      continue;
    }
    const A = chains[i], B = chains[j];
    const pa = A.b === nd ? A.pts : A.pts.slice().reverse();
    const pb = B.a === nd ? B.pts : B.pts.slice().reverse();
    const merged = { a: A.b === nd ? A.a : A.b, b: B.a === nd ? B.b : B.a, pts: pa.concat(pb.slice(1)), closed: false, len: A.len + B.len };
    chains = chains.filter((_, k) => k !== i && k !== j);
    chains.push(merged);
  }
  if (!chains.length) return null;

  const dg = degree();
  let length = 0;
  const out = chains.map((ch) => {
    let pts = smoothLine(ch.pts, ch.closed);
    if (!ch.closed) {
      // Thinning eats about half a stroke width off every free end, and what is left of the end
      // tends to hook sideways. Cut the hook off and run straight on to the tip of the stroke.
      const cut = Math.round(width / 2), look = Math.max(5, Math.round(width * 1.5));
      const ext = Math.max(0, width / 2 - 0.5);
      const tip = (line) => {
        if (line.length < cut + look + 2) return line;
        const kept = line.slice(0, line.length - cut), end = kept[kept.length - 1], ref = kept[kept.length - 1 - look];
        const dx = end.x - ref.x, dy = end.y - ref.y, l = Math.hypot(dx, dy);
        if (l < 0.5) return line;
        const reach = cut + ext;
        kept.push({ x: end.x + (dx / l) * reach, y: end.y + (dy / l) * reach });
        return kept;
      };
      if (dg[ch.b] === 1) pts = tip(pts);
      if (dg[ch.a] === 1) pts = tip(pts.slice().reverse()).reverse();
    }
    pts = ch.closed ? simplifyRing(pts, 0.6) : simplify(pts, 0.6);
    const len = polyLen(pts) + (ch.closed && pts.length > 1 ? Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) : 0);
    length += len;
    return { pts, closed: ch.closed };
  }).filter((ch) => ch.pts.length >= 2);
  return out.length ? { chains: out, length, width, typical, average } : null;
}

// ---------------------------------------------------------------- outlines of solid shapes
// Marching squares over a lightly blurred mask: smooth outlines with sub-pixel corners.
// Rings come out with the shape on their left, so holes are wound the opposite way to outer rings.
function outlineRings(inside, x0, y0, x1, y1) {
  const pad = 2, gw = x1 - x0 + 1 + pad * 2, gh = y1 - y0 + 1 + pad * 2;
  const raw = new Float32Array(gw * gh);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inside(x, y)) raw[(y - y0 + pad) * gw + (x - x0 + pad)] = 1;
  const tmp = new Float32Array(gw * gh), f = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 1; x < gw - 1; x++) { const i = y * gw + x; tmp[i] = (raw[i - 1] + 2 * raw[i] + raw[i + 1]) / 4; }
  for (let y = 1; y < gh - 1; y++) for (let x = 0; x < gw; x++) { const i = y * gw + x; f[i] = (tmp[i - gw] + 2 * tmp[i] + tmp[i + gw]) / 4; }

  const ISO = 0.47;
  // crossing points live on grid edges: id = 2 * cell for the edge going right, 2 * cell + 1 for the edge going down
  const next = new Map();
  const T = (i) => 2 * i, L = (i) => 2 * i + 1, R = (i) => 2 * (i + 1) + 1, B = (i) => 2 * (i + gw);
  for (let y = 0; y < gh - 1; y++) for (let x = 0; x < gw - 1; x++) {
    const i = y * gw + x;
    const tl = f[i] >= ISO, tr = f[i + 1] >= ISO, br = f[i + gw + 1] >= ISO, bl = f[i + gw] >= ISO;
    const k = (tl ? 1 : 0) | (tr ? 2 : 0) | (br ? 4 : 0) | (bl ? 8 : 0);
    if (k === 0 || k === 15) continue;
    switch (k) {
      case 1: next.set(L(i), T(i)); break;
      case 2: next.set(T(i), R(i)); break;
      case 3: next.set(L(i), R(i)); break;
      case 4: next.set(R(i), B(i)); break;
      case 6: next.set(T(i), B(i)); break;
      case 7: next.set(L(i), B(i)); break;
      case 8: next.set(B(i), L(i)); break;
      case 9: next.set(B(i), T(i)); break;
      case 11: next.set(B(i), R(i)); break;
      case 12: next.set(R(i), L(i)); break;
      case 13: next.set(R(i), T(i)); break;
      case 14: next.set(T(i), L(i)); break;
      default: { // two opposite corners: joined if the middle of the cell is inside
        const mid = (f[i] + f[i + 1] + f[i + gw] + f[i + gw + 1]) / 4 >= ISO;
        if (k === 5) { if (mid) { next.set(R(i), T(i)); next.set(L(i), B(i)); } else { next.set(L(i), T(i)); next.set(R(i), B(i)); } }
        else if (mid) { next.set(T(i), L(i)); next.set(B(i), R(i)); } else { next.set(T(i), R(i)); next.set(B(i), L(i)); }
      }
    }
  }
  const pos = (e) => {
    const i = e >> 1, x = i % gw, y = (i - x) / gw;
    const a = f[i], b = e & 1 ? f[i + gw] : f[i + 1];
    const t = Math.abs(b - a) > 1e-9 ? Math.max(0, Math.min(1, (ISO - a) / (b - a))) : 0.5;
    return e & 1 ? { x: x - pad + x0 + 0.5, y: y + t - pad + y0 + 0.5 } : { x: x + t - pad + x0 + 0.5, y: y - pad + y0 + 0.5 };
  };
  const rings = [];
  for (const start of [...next.keys()]) {
    if (!next.has(start)) continue;
    const ring = [];
    let e = start;
    while (next.has(e)) {
      ring.push(pos(e));
      const nx = next.get(e);
      next.delete(e);
      e = nx;
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}

// ---------------------------------------------------------------- the whole job
// img: { width, height, data (RGBA bytes) }
// opts:
//   colors     how many thread colours to keep (0 = decide automatically)
//   background 'auto' leaves out the page colour of pictures without transparency; 'none' keeps everything
//   mode       'auto' (thin strokes become lines, the rest filled shapes) | 'lines' (outlines only) | 'shapes' (filled shapes only)
//   pxPerMm    how many bitmap pixels make one millimetre at the size the design will be sewn
//   lineMax    strokes up to this wide (mm) count as lines
//   minArea    specks smaller than this (mm²) are ignored
//   skip       palette indices to leave out
// Returns { width, height, palette: [{ rgb, share }], background, items } where an item is
//   { kind: 'area', color, rings, area, thick }            thick = widest part across, in pixels
//   { kind: 'line', color, chains: [{ pts, closed }], width, length, outline }
export function traceImage(img, opts = {}) {
  const o = { colors: 0, background: 'auto', mode: 'auto', pxPerMm: 8, lineMax: 2, minArea: 0.5, skip: [], ...opts };
  const w = img.width, h = img.height;
  const { px, op } = unpack(img);
  const sharp = unblend(px, op, w, h);
  const q = quantize(sharp, op, w, h, Math.max(0, Math.min(12, o.colors | 0)), o.background);
  const labels = q.labels;
  if (o.skip.length) {
    const drop = new Set(o.skip.map((i) => i + 1));
    for (let i = 0; i < labels.length; i++) if (drop.has(labels[i])) labels[i] = 0;
  }
  const { comp, order, list } = components(labels, w, h);
  const minPx = Math.max(4, Math.round(o.minArea * o.pxPerMm * o.pxPerMm));
  for (let id = 1; id < list.length; id++) {
    const c = list[id];
    if (c.area >= minPx) continue;
    for (let k = c.start; k < c.end; k++) { comp[order[k]] = 0; labels[order[k]] = 0; }
    list[id] = null;
  }
  const dt = distances(comp, w, h);

  // decide for every shape whether it is a line or a solid area
  const AREA = 1, LINE = 2;
  const kind = new Uint8Array(list.length), reach = new Int32Array(list.length);
  const lines = new Array(list.length).fill(null);
  for (let id = 1; id < list.length; id++) {
    const c = list[id];
    if (!c) continue;
    let rmax = 0;
    for (let k = c.start; k < c.end; k++) if (dt[order[k]] > rmax) rmax = dt[order[k]];
    c.thick = Math.max(1, (2 * rmax) / 3 - 0.5);
    kind[id] = AREA;
    if (o.mode === 'shapes') continue;
    // A line drawing may be thicker in a few spots (strokes running together), so do not judge it
    // by its thickest point alone: it is a candidate while little of its ink lies deep inside.
    const maxPx = o.lineMax * o.pxPerMm;
    let candidate = c.thick <= maxPx;
    if (!candidate) {
      let deep = 0;
      for (let k = c.start; k < c.end; k++) if (dt[order[k]] > maxPx * 1.5) deep++;
      candidate = deep < c.area * 0.2;
    }
    if (!candidate) continue;
    const cl = centreLines(c, comp, dt, w);
    if (cl && cl.typical <= maxPx && cl.average <= cl.typical * 1.8 + 1 && cl.length >= 3 * Math.min(c.thick, cl.typical * 2)) {
      kind[id] = LINE; lines[id] = cl; reach[id] = Math.ceil(cl.width / 2) + 1;
    }
  }

  // let solid areas reach under the lines that border them, so no fabric shows between fill and outline
  const owner = new Int32Array(w * h);
  for (let i = 0; i < owner.length; i++) if (kind[comp[i]] === AREA) owner[i] = comp[i];
  if (o.mode === 'auto') {
    let frontier = [];
    const nb4 = (i, fn) => { const x = i % w; if (x > 0) fn(i - 1); if (x < w - 1) fn(i + 1); if (i >= w) fn(i - w); if (i < owner.length - w) fn(i + w); };
    const first = [];
    for (let i = 0; i < owner.length; i++) {
      if (kind[comp[i]] !== LINE) continue;
      let own = 0;
      nb4(i, (j) => { if (!own && kind[comp[j]] === AREA) own = comp[j]; });
      if (own) first.push(i, own);
    }
    for (let k = 0; k < first.length; k += 2) { owner[first[k]] = first[k + 1]; frontier.push(first[k]); }
    for (let depth = 1; frontier.length && depth < 40; depth++) {
      const nextF = [];
      for (const i of frontier) nb4(i, (j) => { if (!owner[j] && kind[comp[j]] === LINE && depth + 1 <= reach[comp[j]]) { owner[j] = owner[i]; nextF.push(j); } });
      frontier = nextF;
    }
    // areas may have grown: widen their boxes to match
    for (let i = 0; i < owner.length; i++) {
      const id = owner[i];
      if (!id || comp[i] === id) continue;
      const c = list[id], x = i % w, y = (i - x) / w;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
    }
  }

  const items = [];
  for (let id = 1; id < list.length; id++) {
    const c = list[id];
    if (!c) continue;
    if (kind[id] === LINE) {
      items.push({ kind: 'line', color: c.label - 1, chains: lines[id].chains, width: lines[id].width, length: lines[id].length, outline: false });
      continue;
    }
    const rings = outlineRings((x, y) => owner[y * w + x] === id, c.x0, c.y0, c.x1, c.y1)
      .map((r) => simplifyRing(r, 0.55))
      .filter((r) => r.length >= 3 && Math.abs(ringArea(r)) >= minPx);
    if (!rings.length) continue;
    if (o.mode === 'lines') {
      let length = 0;
      for (const r of rings) length += polyLen(r) + Math.hypot(r[0].x - r[r.length - 1].x, r[0].y - r[r.length - 1].y);
      items.push({ kind: 'line', color: c.label - 1, chains: rings.map((pts) => ({ pts, closed: true })), width: 0, length, outline: true });
    } else {
      let area = 0;
      for (const r of rings) area += ringArea(r);
      items.push({ kind: 'area', color: c.label - 1, rings, area: Math.abs(area), thick: c.thick });
    }
  }
  return { width: w, height: h, palette: q.palette.map((p) => ({ rgb: p.rgb, share: p.share })), background: q.background, items };
}
