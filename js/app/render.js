// Canvas view: pan/zoom transform and all drawing.

import { S, selected, single, selectionBBox } from './store.js';
import { hoopGeometry } from '../core/hoops.js';
import { threadHex } from '../core/threads.js';
import { flatPaths, objectBBox } from '../core/model.js';
import { applyM, bboxInside } from '../core/geom.js';

let canvas, ctx, dpr = 1, W = 300, H = 300;
const POS_COLORS = { top: '#0e9f8e', middle: '#d9822b', bottom: '#6b5bd2', center: '#556070' };
const ACCENT = '#b4325f';
const backdropCache = { src: null, img: null };

export function initView(c) {
  canvas = c;
  ctx = c.getContext('2d');
  resize();
}
export function resize() {
  const r = canvas.getBoundingClientRect();
  dpr = Math.min(3, window.devicePixelRatio || 1);
  W = Math.max(50, r.width);
  H = Math.max(50, r.height);
  const w = Math.round(W * dpr), h = Math.round(H * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}
// The screen changed size (the device was turned, a window was resized, or a phone's web app
// finished starting up). A view that still shows the whole hoop is fitted again; a view the person
// zoomed or moved keeps its middle in the middle.
let fitted = null;
export function resized() {
  const w0 = W, h0 = H;
  resize();
  if (Math.abs(W - w0) < 0.5 && Math.abs(H - h0) < 0.5) return false;
  const v = S.view;
  if (isFitted()) fitView();
  else { v.ox += (W - w0) / 2; v.oy += (H - h0) / 2; }
  return true;
}
// true while the view is exactly what "Fit hoop to screen" gives
export const isFitted = () => !!fitted && fitted.zoom === S.view.zoom && fitted.ox === S.view.ox && fitted.oy === S.view.oy;
export const viewSize = () => ({ W, H });
export const toScreen = (p) => ({ x: S.view.ox + p.x * S.view.zoom, y: S.view.oy + p.y * S.view.zoom });
export const toWorld = (x, y) => ({ x: (x - S.view.ox) / S.view.zoom, y: (y - S.view.oy) / S.view.zoom });
export const geom = () => hoopGeometry(S.design.hoop, { spacing: S.design.spacing, margin: S.design.margin, turned: S.design.turn });

// distance between the position brackets drawn beside a multi-position hoop (design units)
const bracketStep = (z) => Math.max(62, 27 / z);
// The side of the hoop that clips onto the machine is drawn as a bar with round pegs, on the side
// of the screen the hoop is turned to (geom().side). Its width, and the gap before the brackets:
const mountW = (z) => Math.max(72, 18 / z);
const mountGap = (z) => Math.max(40, 10 / z);

export function fitView() {
  const g = geom();
  // room for the hoop frame, the machine-side bar and the position brackets beyond it (on the
  // side of the hoop where the machine side is), and the hint bubble on top
  const frame = 110, top = 46;
  const ow = g.outer.x1 - g.outer.x0, oh = g.outer.y1 - g.outer.y0;
  let z = 0.3, extra = 0;
  for (let pass = 0; pass < 6; pass++) {
    extra = mountW(z) - 15 + (g.hoop.multi ? mountGap(z) + (g.fields.length - 1) * bracketStep(z) + 30 / z : 4 / z);
    const ew = g.turned ? 0 : extra, eh = g.turned ? extra : 0;
    z = Math.max(0.03, Math.min((W - 16) / (ow + frame * 2 + ew), (H - top - 16) / (oh + frame * 2 + eh)));
  }
  // the extra room is on one side only, so the hoop sits off centre by half of it
  const sx = { left: 1, right: -1 }[g.side] || 0, sy = { top: 1, bottom: -1 }[g.side] || 0;
  S.view.zoom = z;
  S.view.ox = W / 2 + sx * (extra / 2) * z;
  S.view.oy = top + (H - top) / 2 - 4 + sy * (extra / 2) * z;
  fitted = { zoom: S.view.zoom, ox: S.view.ox, oy: S.view.oy };
}

// Put a point of the design in the middle of the drawing area, at a given zoom.
export function lookAt(p, zoom) {
  const z = Math.max(0.03, Math.min(40, zoom));
  S.view.zoom = z;
  S.view.ox = W / 2 - p.x * z;
  S.view.oy = H / 2 - p.y * z;
}

export function zoomAt(sx, sy, factor) {
  const z = Math.max(0.03, Math.min(40, S.view.zoom * factor));
  const w = toWorld(sx, sy);
  S.view.zoom = z;
  S.view.ox = sx - w.x * z;
  S.view.oy = sy - w.y * z;
}

// ---------------------------------------------------------------- colour helpers
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (f < 0) { r *= 1 + f; g *= 1 + f; b *= 1 + f; }
  else { r += (255 - r) * f; g += (255 - g) * f; b += (255 - b) * f; }
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

function tracePath(stitches, from, to) {
  ctx.beginPath();
  for (let i = from; i < to; i++) {
    const s = stitches[i];
    if (i === from || s.j) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  }
}

// Threads are painted in sewing order, a batch at a time, so later stitches cover earlier ones
// (an underlay disappears under its fill, exactly as on fabric).
const BATCH = 160;
function drawThread(stitches, color, upto = Infinity, dim = false) {
  const n = Math.min(stitches.length, upto);
  if (n < 1) return;
  const z = S.view.zoom;
  const hex = threadHex(color);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = dim ? 0.28 : 1;
  if (S.show.realistic && !dim) {
    const w = Math.max(3.8, 1.3 / z);
    const dark = shade(hex, -0.32), light = shade(hex, 0.45);
    for (let i = 0; i < n; i += BATCH) {
      const from = Math.max(0, i - 1), to = Math.min(n, i + BATCH);
      tracePath(stitches, from, to);
      ctx.lineWidth = w;
      ctx.strokeStyle = dark;
      ctx.stroke();
      ctx.lineWidth = w * 0.6;
      ctx.strokeStyle = hex;
      ctx.stroke();
      if (z > 0.55) {
        ctx.lineWidth = w * 0.18;
        ctx.strokeStyle = light;
        ctx.stroke();
      }
    }
  } else {
    tracePath(stitches, 0, n);
    ctx.lineWidth = Math.max(1.6, 1.1 / z);
    ctx.strokeStyle = hex;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------------------------------------------------------- hoop
// The bar that stands for the hoop's mount, with its label. It is on the side of the hoop that
// g.side names; `sign` says which way is outwards on that side.
function drawMount(g) {
  const z = S.view.zoom, o = g.outer;
  const w = mountW(z), r = Math.min(w * 0.3, 30);
  const across = g.side === 'top' || g.side === 'bottom'; // the bar runs left-right
  const sign = g.side === 'left' || g.side === 'top' ? -1 : 1;
  // along the straight part of the frame's side; it tucks a little way under the frame
  const a0 = (across ? o.x0 : o.y0) + 70, a1 = (across ? o.x1 : o.y1) - 70;
  const edge = { left: o.x0 - 95, right: o.x1 + 95, top: o.y0 - 95, bottom: o.y1 + 95 }[g.side];
  const lo = Math.min(edge + sign * w, edge - sign * 30), depth = w + 30;
  ctx.fillStyle = '#8d8a84';
  if (across) roundRect(a0, lo, a1 - a0, depth, w * 0.3); else roundRect(lo, a0, depth, a1 - a0, w * 0.3);
  ctx.fill();
  ctx.strokeStyle = '#6f6c66';
  ctx.lineWidth = 1.5 / z;
  ctx.stroke();
  // round pegs, in pairs towards both ends
  const mid = edge + (sign * w) / 2, len = a1 - a0;
  for (const t of [0.07, 0.19, 0.81, 0.93]) {
    const at = a0 + len * t;
    ctx.beginPath();
    if (across) ctx.arc(at, mid, r, 0, Math.PI * 2); else ctx.arc(mid, at, r, 0, Math.PI * 2);
    ctx.fillStyle = '#e9e6df';
    ctx.fill();
    ctx.strokeStyle = '#5d5a55';
    ctx.lineWidth = 1.5 / z;
    ctx.stroke();
  }
  // label (screen-space text so it stays readable), in the middle of the bar
  if (len * z < 130) return;
  const p = across ? toScreenLocal((a0 + a1) / 2, mid) : toScreenLocal(mid, (a0 + a1) / 2);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.translate(p.x, p.y);
  if (!across) ctx.rotate(-Math.PI / 2);
  ctx.font = '700 10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.fillText('MACHINE SIDE', 0, 0.5);
  ctx.restore();
}

function drawHoop(g) {
  const z = S.view.zoom;
  const o = g.outer;
  drawMount(g);
  // plastic frame
  ctx.fillStyle = '#c3bcae';
  roundRect(o.x0 - 95, o.y0 - 95, o.x1 - o.x0 + 190, o.y1 - o.y0 + 190, 120);
  ctx.fill();
  ctx.strokeStyle = '#a69e8e';
  ctx.lineWidth = 2 / z;
  ctx.stroke();
  // fabric
  ctx.fillStyle = S.fabric;
  roundRect(o.x0 - 25, o.y0 - 25, o.x1 - o.x0 + 50, o.y1 - o.y0 + 50, 45);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.25)';
  ctx.lineWidth = 1 / z;
  ctx.stroke();

  if (S.show.grid) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(o.x0, o.y0, o.x1 - o.x0, o.y1 - o.y0);
    ctx.clip();
    ctx.lineWidth = 1 / z;
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      for (let x = Math.ceil(o.x0 / 100) * 100; x <= o.x1; x += 100) {
        if ((x % 500 === 0) !== (pass === 1)) continue;
        ctx.moveTo(x, o.y0); ctx.lineTo(x, o.y1);
      }
      for (let y = Math.ceil(o.y0 / 100) * 100; y <= o.y1; y += 100) {
        if ((y % 500 === 0) !== (pass === 1)) continue;
        ctx.moveTo(o.x0, y); ctx.lineTo(o.x1, y);
      }
      ctx.strokeStyle = pass ? 'rgba(60,50,30,0.16)' : 'rgba(60,50,30,0.07)';
      ctx.stroke();
    }
    ctx.restore();
  }

  // the stitchable area (inside the safety margin)
  const a = g.area;
  ctx.strokeStyle = 'rgba(40,40,40,0.55)';
  ctx.lineWidth = 1.2 / z;
  ctx.strokeRect(a.x0, a.y0, a.x1 - a.x0, a.y1 - a.y0);

  // centre mark
  ctx.beginPath();
  ctx.moveTo(-40, 0); ctx.lineTo(40, 0); ctx.moveTo(0, -40); ctx.lineTo(0, 40);
  ctx.strokeStyle = 'rgba(40,40,40,0.4)';
  ctx.stroke();

  if (g.hoop.multi) {
    // where each hoop position's window starts and ends
    g.fields.forEach((f, i) => {
      const col = POS_COLORS[f.id] || '#555';
      ctx.strokeStyle = col;
      ctx.setLineDash([14 / z, 8 / z]);
      ctx.lineWidth = 1.6 / z;
      ctx.beginPath();
      if (g.turned) {
        if (f.x0 > a.x0 + 1) { ctx.moveTo(f.x0, a.y0); ctx.lineTo(f.x0, a.y1); }
        if (f.x1 < a.x1 - 1) { ctx.moveTo(f.x1, a.y0); ctx.lineTo(f.x1, a.y1); }
      } else {
        if (f.y0 > a.y0 + 1) { ctx.moveTo(a.x0, f.y0); ctx.lineTo(a.x1, f.y0); }
        if (f.y1 < a.y1 - 1) { ctx.moveTo(a.x0, f.y1); ctx.lineTo(a.x1, f.y1); }
      }
      ctx.stroke();
      ctx.setLineDash([]);
      // bracket + label: beyond the machine-side bar, on the same side of the hoop
      const off = 95 + mountW(z) + mountGap(z) + i * bracketStep(z);
      const sign = g.side === 'left' || g.side === 'top' ? -1 : 1; // outwards
      const at = { left: o.x0 - off, right: o.x1 + off, top: o.y0 - off, bottom: o.y1 + off }[g.side];
      const tick = -sign * 26; // the bracket's ends point back at the hoop
      ctx.lineWidth = 5 / z;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (g.turned) { ctx.moveTo(f.x0 + 8, at); ctx.lineTo(f.x1 - 8, at); }
      else { ctx.moveTo(at, f.y0 + 8); ctx.lineTo(at, f.y1 - 8); }
      ctx.stroke();
      ctx.lineWidth = 1.6 / z;
      ctx.beginPath();
      if (g.turned) {
        ctx.moveTo(f.x0 + 8, at); ctx.lineTo(f.x0 + 8, at + tick);
        ctx.moveTo(f.x1 - 8, at); ctx.lineTo(f.x1 - 8, at + tick);
      } else {
        ctx.moveTo(at, f.y0 + 8); ctx.lineTo(at + tick, f.y0 + 8);
        ctx.moveTo(at, f.y1 - 8); ctx.lineTo(at + tick, f.y1 - 8);
      }
      ctx.stroke();
      // label (screen-space text so it stays readable), on the outer side of the bracket
      const p = g.turned ? toScreenLocal(f.cx, at) : toScreenLocal(at, f.cy);
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (g.turned) ctx.translate(p.x, p.y + sign * 9);
      else { ctx.translate(p.x + sign * 9, p.y); ctx.rotate(-Math.PI / 2); }
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = sign < 0 ? 'bottom' : 'top';
      ctx.fillStyle = col;
      if (z > 0.12) ctx.fillText(f.label.toUpperCase(), 0, 0);
      ctx.restore();
    });
  }
}
const toScreenLocal = (x, y) => ({ x: S.view.ox + x * S.view.zoom, y: S.view.oy + y * S.view.zoom });

function drawBackdrop() {
  const b = S.design.backdrop;
  if (!b || !S.show.backdrop) return;
  if (backdropCache.src !== b.src) {
    backdropCache.src = b.src;
    backdropCache.img = new Image();
    backdropCache.img.onload = () => draw();
    backdropCache.img.src = b.src;
  }
  const img = backdropCache.img;
  if (!img || !img.complete || !img.naturalWidth) return;
  ctx.globalAlpha = b.opacity ?? 0.5;
  ctx.drawImage(img, b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------- selection handles (screen space)
export function handleLayout() {
  const bb = selectionBBox();
  if (!bb) return null;
  const a = toScreen({ x: bb.x0, y: bb.y0 }), b = toScreen({ x: bb.x1, y: bb.y1 });
  const pad = 7;
  const x0 = a.x - pad, y0 = a.y - pad, x1 = b.x + pad, y1 = b.y + pad;
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  const hs = [
    { id: 'nw', x: x0, y: y0 }, { id: 'n', x: mx, y: y0 }, { id: 'ne', x: x1, y: y0 }, { id: 'e', x: x1, y: my },
    { id: 'se', x: x1, y: y1 }, { id: 's', x: mx, y: y1 }, { id: 'sw', x: x0, y: y1 }, { id: 'w', x: x0, y: my },
    { id: 'rot', x: mx, y: y0 - 26 },
  ];
  return { bb, x0, y0, x1, y1, handles: hs };
}

function drawSelection() {
  const sel = selected();
  if (!sel.length) return;
  const bb = selectionBBox();
  if (!bb) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const m = S.preview ? S.preview.m : null;
  const corners = [{ x: bb.x0, y: bb.y0 }, { x: bb.x1, y: bb.y0 }, { x: bb.x1, y: bb.y1 }, { x: bb.x0, y: bb.y1 }]
    .map((p) => toScreen(m ? applyM(m, p) : p));
  ctx.beginPath();
  corners.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.2;
  ctx.setLineDash([5, 4]);
  ctx.stroke();
  ctx.setLineDash([]);
  if (S.tool !== 'select' || m) return;
  const L = handleLayout();
  ctx.strokeStyle = ACCENT;
  ctx.fillStyle = '#fff';
  const rot = L.handles.find((hd) => hd.id === 'rot');
  ctx.beginPath();
  ctx.moveTo(rot.x, rot.y); ctx.lineTo(rot.x, L.y0);
  ctx.stroke();
  for (const hd of L.handles) {
    ctx.beginPath();
    if (hd.id === 'rot') ctx.arc(hd.x, hd.y, 6, 0, Math.PI * 2);
    else ctx.rect(hd.x - 4.5, hd.y - 4.5, 9, 9);
    ctx.fill();
    ctx.stroke();
  }
}

// ---------------------------------------------------------------- stitch / node editing overlays
function drawStitchOverlay(obj, punching = false) {
  const st = obj.stitches;
  if (!st.length) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const z = S.view.zoom, ox = S.view.ox, oy = S.view.oy;
  // skeleton
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(15,15,25,0.7)';
  ctx.beginPath();
  for (let i = 0; i < st.length; i++) {
    const s = st[i];
    if (i === 0 || s.j) ctx.moveTo(ox + s.x * z, oy + s.y * z);
    else ctx.lineTo(ox + s.x * z, oy + s.y * z);
  }
  ctx.stroke();
  // jumps
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(200,40,40,0.75)';
  ctx.beginPath();
  for (let i = 1; i < st.length; i++) {
    if (!st[i].j) continue;
    ctx.moveTo(ox + st[i - 1].x * z, oy + st[i - 1].y * z);
    ctx.lineTo(ox + st[i].x * z, oy + st[i].y * z);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  // needle points
  const dense = st.length > 4000 || z < 0.25;
  const r = z > 1.2 ? 3.6 : z > 0.5 ? 3 : 2.2;
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#1d1d28';
  ctx.lineWidth = 1;
  if (dense) {
    ctx.fillStyle = '#1d1d28';
    for (const s of st) {
      const x = ox + s.x * z, y = oy + s.y * z;
      if (x < -4 || y < -4 || x > W + 4 || y > H + 4) continue;
      ctx.fillRect(x - 1.3, y - 1.3, 2.6, 2.6);
    }
  } else {
    ctx.beginPath();
    for (const s of st) {
      const x = ox + s.x * z, y = oy + s.y * z;
      if (x < -6 || y < -6 || x > W + 6 || y > H + 6) continue;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
  }
  // start / end markers
  const mark = (s, col) => {
    ctx.beginPath();
    ctx.arc(ox + s.x * z, oy + s.y * z, r + 1.5, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.stroke();
  };
  mark(st[0], '#27ae60');
  if (st.length > 1) mark(st[st.length - 1], '#e74c3c');
  // selected
  ctx.fillStyle = ACCENT;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.6;
  for (const i of S.stitchSel) {
    const s = st[i];
    if (!s) continue;
    ctx.beginPath();
    ctx.arc(ox + s.x * z, oy + s.y * z, r + 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  // append preview
  if ((S.appendMode || punching) && S.cursor) {
    const last = st[st.length - 1];
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = ACCENT;
    ctx.beginPath();
    ctx.moveTo(ox + last.x * z, oy + last.y * z);
    ctx.lineTo(ox + S.cursor.x * z, oy + S.cursor.y * z);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function drawNodeOverlay(obj) {
  if (obj.kind !== 'path') return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 1.5;
  for (const sub of flatPaths(obj)) {
    ctx.beginPath();
    sub.pts.forEach((p, i) => { const q = toScreen(p); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
    if (sub.closed) ctx.closePath();
    ctx.stroke();
  }
  obj.paths.forEach((path, pi) => {
    path.pts.forEach((p, ni) => {
      const q = toScreen(p);
      const on = S.nodeSel && S.nodeSel.pi === pi && S.nodeSel.ni === ni;
      ctx.beginPath();
      ctx.rect(q.x - 4.5, q.y - 4.5, 9, 9);
      ctx.fillStyle = on ? ACCENT : '#fff';
      ctx.fill();
      ctx.strokeStyle = on ? '#fff' : ACCENT;
      ctx.stroke();
    });
  });
}

function drawTemp() {
  const t = S.temp;
  if (!t) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = ACCENT;
  ctx.fillStyle = 'rgba(180,50,95,0.10)';
  ctx.lineWidth = 1.6;
  if (t.pen) {
    const pts = t.pen.pts.map(toScreen);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (t.pen.cursor && pts.length) { const c = toScreen(t.pen.cursor); ctx.lineTo(c.x, c.y); }
    if (t.pen.fill && pts.length > 1) ctx.fill();
    ctx.stroke();
    pts.forEach((p, i) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, i === 0 ? 6 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = i === 0 ? '#fff' : ACCENT;
      ctx.fill();
      ctx.stroke();
    });
  }
  if (t.free) {
    ctx.beginPath();
    t.free.forEach((p, i) => { const q = toScreen(p); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
    ctx.stroke();
  }
  if (t.box) {
    const a = toScreen(t.box.a), b = toScreen(t.box.b);
    ctx.beginPath();
    if (t.box.kind === 'ellipse') ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
    else ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    if (t.box.kind === 'marquee') { ctx.setLineDash([4, 3]); ctx.fillStyle = 'rgba(180,50,95,0.06)'; }
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

// ---------------------------------------------------------------- main draw
export function outOfHoop(g = geom()) {
  return S.design.objects.filter((o) => {
    if (!o.visible || !o.stitches.length) return false;
    const bb = objectBBox(o);
    return bb && !bboxInside(bb, g.area, 0.05);
  });
}

export function draw() {
  if (!ctx) return;
  const z = S.view.zoom;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#d9d4ca';
  ctx.fillRect(0, 0, W, H);
  ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * S.view.ox, dpr * S.view.oy);
  const g = geom();
  drawHoop(g);
  ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * S.view.ox, dpr * S.view.oy);
  drawBackdrop();

  const punching = S.tool === 'manual' && S.manualId && single() && single().id === S.manualId;
  const stitchMode = S.tool === 'stitch' || punching;
  const editing = (stitchMode || S.tool === 'node') ? single() : null;
  let budget = S.sim ? S.sim.pos : Infinity;
  let needle = null;
  let prevEnd = null;
  for (const obj of S.design.objects) {
    if (!obj.visible || !obj.stitches.length) continue;
    const isSel = S.sel.includes(obj.id);
    if (S.show.jumps && !S.sim) {
      ctx.beginPath();
      if (prevEnd) { ctx.moveTo(prevEnd.x, prevEnd.y); ctx.lineTo(obj.stitches[0].x, obj.stitches[0].y); }
      for (let i = 1; i < obj.stitches.length; i++) if (obj.stitches[i].j) { ctx.moveTo(obj.stitches[i - 1].x, obj.stitches[i - 1].y); ctx.lineTo(obj.stitches[i].x, obj.stitches[i].y); }
      ctx.setLineDash([8 / z, 6 / z]);
      ctx.lineWidth = 1 / z;
      ctx.strokeStyle = 'rgba(200,40,40,0.7)';
      ctx.stroke();
      ctx.setLineDash([]);
    }
    prevEnd = obj.stitches[obj.stitches.length - 1];
    if (budget <= 0) break;
    ctx.save();
    if (isSel && S.preview) ctx.transform(...S.preview.m);
    const dim = editing && editing !== obj;
    drawThread(obj.stitches, obj.color, budget, !!dim || (editing === obj && stitchMode));
    ctx.restore();
    if (S.sim) {
      const n = Math.min(obj.stitches.length, budget);
      needle = obj.stitches[n - 1];
      budget -= obj.stitches.length;
    }
  }

  // out-of-hoop warning boxes
  if (!S.preview) {
    for (const o of outOfHoop(g)) {
      const bb = objectBBox(o);
      ctx.setLineDash([10 / z, 6 / z]);
      ctx.lineWidth = 2 / z;
      ctx.strokeStyle = '#d0342c';
      ctx.strokeRect(bb.x0, bb.y0, bb.x1 - bb.x0, bb.y1 - bb.y0);
      ctx.setLineDash([]);
    }
  }

  if (editing && stitchMode) drawStitchOverlay(editing, punching);
  else if (editing && S.tool === 'node') drawNodeOverlay(editing);
  if (!(editing && stitchMode)) drawSelection();
  drawTemp();

  // a spot pointed out from the export window (a dense spot): a ring around one square millimetre
  if (S.spot && !S.sim) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const p = toScreen(S.spot);
    const r = Math.max(16, 9 * z);
    for (const [w, c] of [[6, 'rgba(255,255,255,0.9)'], [2.5, '#d0342c']]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.lineWidth = w;
      ctx.strokeStyle = c;
      ctx.stroke();
    }
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * S.view.ox, dpr * S.view.oy);
  }

  if (S.sim && needle) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const p = toScreen(needle);
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(p.x - 12, p.y); ctx.lineTo(p.x + 12, p.y);
    ctx.moveTo(p.x, p.y - 12); ctx.lineTo(p.x, p.y + 12);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
    ctx.strokeStyle = ACCENT;
    ctx.stroke();
  }
}

// Draw a list of runs into a small preview canvas (export dialog).
export function drawPreview(cv, { runs, g, field, tackRuns: tacks = [] }) {
  const c = cv.getContext('2d');
  const r = Math.min(3, window.devicePixelRatio || 1);
  const cw = cv.clientWidth || cv.width, ch = cv.clientHeight || cv.height;
  cv.width = cw * r; cv.height = ch * r;
  const o = g.outer;
  const pad = 40;
  // the machine-side bar, on the left of the hoop
  const s0 = Math.min(cw / (o.x1 - o.x0 + pad * 2), ch / (o.y1 - o.y0 + pad * 2));
  const bw = Math.max(60, 9 / s0);
  const s = Math.min(cw / (o.x1 - o.x0 + pad * 2 + bw), ch / (o.y1 - o.y0 + pad * 2));
  c.setTransform(r * s, 0, 0, r * s, (r * cw) / 2 - r * s * ((o.x0 + o.x1 - bw) / 2), (r * ch) / 2 - r * s * ((o.y0 + o.y1) / 2));
  c.fillStyle = '#8d8a84';
  c.fillRect(o.x0 - bw, o.y0 + 70, bw, o.y1 - o.y0 - 140);
  c.fillStyle = '#e9e6df';
  for (const t of [0.07, 0.19, 0.81, 0.93]) {
    c.beginPath();
    c.arc(o.x0 - bw / 2, o.y0 + 70 + (o.y1 - o.y0 - 140) * t, bw * 0.28, 0, Math.PI * 2);
    c.fill();
  }
  c.fillStyle = '#f3f0ea';
  c.fillRect(o.x0, o.y0, o.x1 - o.x0, o.y1 - o.y0);
  if (field) {
    c.fillStyle = '#fff';
    c.fillRect(field.fx0, field.fy0, field.fx1 - field.fx0, field.fy1 - field.fy0);
    c.strokeStyle = POS_COLORS[field.id] || '#555';
    c.lineWidth = 2.5 / s;
    c.strokeRect(field.fx0, field.fy0, field.fx1 - field.fx0, field.fy1 - field.fy0);
  }
  c.strokeStyle = 'rgba(0,0,0,0.35)';
  c.lineWidth = 1 / s;
  c.strokeRect(o.x0, o.y0, o.x1 - o.x0, o.y1 - o.y0);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  for (const run of runs) {
    c.beginPath();
    run.pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
    c.strokeStyle = threadHex(run.color);
    c.lineWidth = Math.max(3, 1.1 / s);
    c.stroke();
  }
  c.fillStyle = '#111';
  for (const t of tacks) {
    const p = t.pts[0];
    c.beginPath();
    c.arc(p.x, p.y, 3 / s, 0, Math.PI * 2);
    c.fill();
  }
}
