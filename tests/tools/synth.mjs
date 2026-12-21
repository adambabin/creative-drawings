// Synthetic test pictures for the tracer, drawn with 4x supersampling so edges are anti-aliased like real PNGs.
export function canvas(w, h, bg = [255, 255, 255, 255]) {
  const S = 4, W = w * S, H = h * S;
  const buf = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) buf.set(bg, i * 4);
  const put = (x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) buf.set(c, (y * W + x) * 4); };
  const api = {
    disc(cx, cy, r, c) { for (let y = Math.floor((cy - r) * S); y <= (cy + r) * S; y++) for (let x = Math.floor((cx - r) * S); x <= (cx + r) * S; x++) if (Math.hypot((x + 0.5) / S - cx, (y + 0.5) / S - cy) <= r) put(x, y, c); return api; },
    ring(cx, cy, r, t, c) { for (let y = Math.floor((cy - r - t) * S); y <= (cy + r + t) * S; y++) for (let x = Math.floor((cx - r - t) * S); x <= (cx + r + t) * S; x++) { const d = Math.hypot((x + 0.5) / S - cx, (y + 0.5) / S - cy); if (Math.abs(d - r) <= t / 2) put(x, y, c); } return api; },
    rect(x0, y0, x1, y1, c) { for (let y = Math.round(y0 * S); y < y1 * S; y++) for (let x = Math.round(x0 * S); x < x1 * S; x++) put(x, y, c); return api; },
    line(x0, y0, x1, y1, t, c) {
      const minx = Math.min(x0, x1) - t, maxx = Math.max(x0, x1) + t, miny = Math.min(y0, y1) - t, maxy = Math.max(y0, y1) + t;
      const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
      for (let y = Math.floor(miny * S); y <= maxy * S; y++) for (let x = Math.floor(minx * S); x <= maxx * S; x++) {
        const px = (x + 0.5) / S, py = (y + 0.5) / S;
        let u = ((px - x0) * dx + (py - y0) * dy) / l2; u = Math.max(0, Math.min(1, u));
        if (Math.hypot(px - (x0 + dx * u), py - (y0 + dy * u)) <= t / 2) put(x, y, c);
      }
      return api;
    },
    done() {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let yy = 0; yy < S; yy++) for (let xx = 0; xx < S; xx++) { const k = ((y * S + yy) * W + x * S + xx) * 4; const al = buf[k + 3]; r += buf[k] * al; g += buf[k + 1] * al; b += buf[k + 2] * al; a += al; }
        const k = (y * w + x) * 4;
        if (a) { data[k] = r / a; data[k + 1] = g / a; data[k + 2] = b / a; }
        data[k + 3] = a / (S * S);
      }
      return { width: w, height: h, data };
    },
  };
  return api;
}
