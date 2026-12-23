// Pointer tools: select / transform, outline-point editing, stitch editing and the drawing tools.

import { S, refresh, checkpoint, selected, single, setSelection, selectionBBox, objById, scheduleSave } from './store.js';
import { toWorld, toScreen, zoomAt, handleLayout } from './render.js';
import { makePath, makeStitches, regenerate, transformObject, objectBBox, flatPaths, cloneObject } from '../core/model.js';
import { distToSegment, simplify, translateM, scaleM, rotateM, bboxIntersects } from '../core/geom.js';
import { h, icon, toast } from './dom.js';

export const TOOLS = [
  { id: 'select', label: 'Select', key: 'v', hint: 'Click a design part to select it. Drag to move, use the handles to resize or rotate.' },
  { id: 'node', label: 'Reshape', key: 'a', hint: 'Drag the square points to reshape. Double-click the outline to add a point, double-click a point to remove it.' },
  { id: 'stitch', label: 'Stitches', key: 's', hint: 'Click a stitch point and drag it. Shift-click or drag a box to select several. Double-click a thread to add a stitch. Delete removes.' },
  { sep: true },
  { id: 'line', label: 'Line', key: 'l', hint: 'Click to place points. Double-click (or Enter) to finish, click the first point to close the shape.' },
  { id: 'shape', label: 'Fill', key: 'f', hint: 'Click around the outline of a shape. Double-click (or Enter) to finish and fill it.' },
  { id: 'free', label: 'Draw', key: 'd', hint: 'Drag to draw freehand.' },
  { id: 'rect', label: 'Box', key: 'r', hint: 'Drag to draw a rectangle. Hold Shift for a square.' },
  { id: 'ellipse', label: 'Oval', key: 'e', hint: 'Drag to draw an oval. Hold Shift for a circle.' },
  { id: 'text', label: 'Text', key: 't', hint: 'Click where the lettering should go.' },
  { id: 'manual', label: 'Punch', key: 'm', hint: 'Click to drop stitches one at a time. Press Enter when done.' },
  { sep: true },
  { id: 'pan', label: 'Move view', key: 'h', hint: 'Drag to move the view. Scroll or pinch to zoom.' },
];
export const DRAW_TOOLS = ['line', 'shape', 'free', 'rect', 'ellipse'];

let canvas;
let drag = null;
let pinch = null;
let spaceDown = false;
let warnedEdit = null;
const ptrs = new Map();
const tapStart = new Map();
let lastTap = null;
let synthDbl = 0;
let textDialog = () => {};
export const setTextDialog = (fn) => { textDialog = fn; };

const isTouch = (e) => e.pointerType === 'touch';
const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

export function setTool(id) {
  finishPen(false, true);
  finishManual();
  S.tool = id;
  S.temp = null;
  S.appendMode = false;
  if (id !== 'stitch') S.stitchSel = new Set();
  if (id !== 'node') S.nodeSel = null;
  updateFloating();
  refresh();
}

export function hintText() {
  if (S.sim) return 'Stitch-out preview. Drag the slider to step through every stitch.';
  const t = TOOLS.find((x) => x.id === S.tool);
  if (S.tool === 'stitch' && !single()) return 'Click a design part to edit its stitches.';
  if (S.tool === 'stitch' && S.appendMode) return 'Click to add stitches after the last one. Press Enter when done.';
  if (S.tool === 'node') {
    const o = single();
    if (!o) return 'Click a shape to edit its outline points.';
    if (o.kind === 'text') return o.cols ? 'Lettering in an embroidery font has no outline points. Use the Stitches tool to move single stitches.' : 'Lettering has no outline points. Use “Convert to shape” in the panel to reshape it.';
    if (o.kind === 'stitches') return 'This part is made of plain stitches. Use the Stitches tool to edit it.';
  }
  return t ? t.hint : '';
}

// ---------------------------------------------------------------- hit testing
export function hitObject(w) {
  const tol = Math.max(7 / S.view.zoom, 4);
  const objs = S.design.objects;
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    if (!o.visible || !o.stitches.length) continue;
    const bb = objectBBox(o);
    if (w.x < bb.x0 - tol || w.x > bb.x1 + tol || w.y < bb.y0 - tol || w.y > bb.y1 + tol) continue;
    const st = o.stitches;
    if (st.length === 1 && Math.hypot(st[0].x - w.x, st[0].y - w.y) <= tol) return o;
    for (let k = 1; k < st.length; k++) {
      if (st[k].j) continue;
      const a = st[k - 1], b = st[k];
      if (w.x < Math.min(a.x, b.x) - tol || w.x > Math.max(a.x, b.x) + tol || w.y < Math.min(a.y, b.y) - tol || w.y > Math.max(a.y, b.y) + tol) continue;
      if (distToSegment(w, a, b).d <= tol) return o;
    }
  }
  return null;
}

function hitStitch(o, sp, radius = 9) {
  const z = S.view.zoom, ox = S.view.ox, oy = S.view.oy;
  let best = -1, bestD = radius;
  const st = o.stitches;
  for (let i = 0; i < st.length; i++) {
    const d = Math.hypot(ox + st[i].x * z - sp.x, oy + st[i].y * z - sp.y);
    if (d < bestD || (d === bestD && S.stitchSel.has(i))) { bestD = d; best = i; }
  }
  return best;
}

function hitSegment(o, w, radiusPx = 7) {
  const tol = radiusPx / S.view.zoom;
  const st = o.stitches;
  let best = null;
  for (let k = 1; k < st.length; k++) {
    if (st[k].j) continue;
    const r = distToSegment(w, st[k - 1], st[k]);
    if (r.d <= tol && (!best || r.d < best.d)) best = { i: k, t: r.t, d: r.d };
  }
  return best;
}

function hitNode(o, sp, radius = 10) {
  let best = null, bestD = radius;
  o.paths.forEach((path, pi) => path.pts.forEach((p, ni) => {
    const q = toScreen(p);
    const d = Math.hypot(q.x - sp.x, q.y - sp.y);
    if (d < bestD) { bestD = d; best = { pi, ni }; }
  }));
  return best;
}

// nearest place on a path outline to insert a new point: { pi, at (insert index), p }
function hitOutline(o, w, radiusPx = 8) {
  const tol = radiusPx / S.view.zoom;
  const flat = flatPaths(o);
  let best = null;
  o.paths.forEach((path, pi) => {
    const pts = flat[pi].pts;
    const n = pts.length;
    let span = -1; // index of the last outline point passed
    const nodes = path.pts;
    for (let k = 0; k < n; k++) {
      const next = nodes[span + 1];
      if (next && Math.abs(pts[k].x - next.x) < 1e-6 && Math.abs(pts[k].y - next.y) < 1e-6) span++;
      const b = pts[(k + 1) % n];
      if (k === n - 1 && !path.closed) break;
      const r = distToSegment(w, pts[k], b);
      if (r.d <= tol && (!best || r.d < best.d)) {
        best = { pi, at: Math.max(0, span) + 1, d: r.d, p: { x: pts[k].x + (b.x - pts[k].x) * r.t, y: pts[k].y + (b.y - pts[k].y) * r.t } };
      }
    }
  });
  return best;
}

const markEdited = (o) => { if (o.kind !== 'stitches') o.edited = true; };

function warnRegenerate(o) {
  if (o.edited && warnedEdit !== o.id) {
    warnedEdit = o.id;
    toast('This part had hand-edited stitches. Reshaping regenerates them (Undo brings them back).');
  }
}

// ---------------------------------------------------------------- floating action buttons
export function updateFloating() {
  const el = document.getElementById('floating');
  el.replaceChildren();
  const pen = S.temp && S.temp.pen;
  if (pen) {
    el.append(...[
      h('button', { class: 'btn primary', onclick: () => finishPen(false) }, icon('check'), 'Finish'),
      pen.tool === 'line' && pen.pts.length >= 3 ? h('button', { class: 'btn', onclick: () => finishPen(true) }, 'Close shape') : null,
      h('button', { class: 'btn', onclick: () => { pen.pts.pop(); if (!pen.pts.length) S.temp = null; updateFloating(); refresh(); } }, 'Undo point'),
      h('button', { class: 'btn', onclick: () => { S.temp = null; updateFloating(); refresh(); } }, 'Cancel')].filter(Boolean));
  } else if ((S.tool === 'manual' && S.manualId) || (S.tool === 'stitch' && S.appendMode)) {
    el.append(h('button', { class: 'btn primary', onclick: () => { finishManual(); S.appendMode = false; updateFloating(); refresh(); } }, icon('check'), 'Done'));
  }
}

// ---------------------------------------------------------------- creating objects
const stitchName = (st) => (st.type === 'fill' ? 'Fill' : st.type === 'satin' ? 'Satin line' : st.repeats > 1 ? 'Triple line' : 'Line');

function addObject(obj) {
  S.design.objects.push(obj);
  setSelection([obj.id]);
}

export function finishPen(close = false, silent = false) {
  const pen = S.temp && S.temp.pen;
  if (!pen) return;
  S.temp = null;
  const closed = close || pen.tool === 'shape';
  if (pen.pts.length >= (closed ? 3 : 2)) {
    checkpoint();
    const stitch = { ...S.toolStitch[pen.tool] };
    addObject(makePath({ paths: [{ pts: pen.pts, closed }], smooth: !!S.toolSmooth[pen.tool], stitch, color: S.color, name: stitchName(stitch) }));
  } else if (!silent) toast(closed ? 'A shape needs at least 3 points.' : 'A line needs at least 2 points.');
  updateFloating();
  refresh();
}

function finishManual() {
  if (!S.manualId) return;
  const o = objById(S.manualId);
  S.manualId = null;
  if (o && o.stitches.length < 2) {
    S.design.objects = S.design.objects.filter((x) => x !== o);
    setSelection([]);
  }
}

// ---------------------------------------------------------------- pointer events
export function initTools(c) {
  canvas = c;
  c.addEventListener('pointerdown', onDown);
  c.addEventListener('pointermove', onMove);
  c.addEventListener('pointerup', onUp);
  c.addEventListener('pointercancel', onUp);
  // touch screens do not reliably send dblclick: double taps are detected in onUp instead
  c.addEventListener('dblclick', (e) => { if (performance.now() - synthDbl > 700) onDbl(e); });
  c.addEventListener('wheel', onWheel, { passive: false });
  c.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !isTyping(e)) { spaceDown = true; canvas.style.cursor = 'grab'; if (e.target === document.body || e.target === canvas) e.preventDefault(); } });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceDown = false; setCursor(); } });
}
export const isTyping = (e) => {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
};

function setCursor() {
  const map = { select: 'default', node: 'default', stitch: 'default', pan: 'grab', text: 'text' };
  canvas.style.cursor = map[S.tool] || 'crosshair';
}

function onWheel(e) {
  e.preventDefault();
  const sp = local(e);
  const k = e.deltaMode === 1 ? 0.05 : 0.0016;
  zoomAt(sp.x, sp.y, Math.exp(-e.deltaY * k * (e.ctrlKey ? 3 : 1)));
  refresh({ panels: false });
}

function onDown(e) {
  if (S.sim) return;
  canvas.focus({ preventScroll: true });
  try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  const sp = local(e);
  ptrs.set(e.pointerId, sp);
  tapStart.set(e.pointerId, { t: performance.now(), sp });
  if (ptrs.size === 2) {
    abortDrag();
    const [a, b] = [...ptrs.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    return;
  }
  if (ptrs.size > 2) return;
  if (e.button === 1 || e.button === 2 || spaceDown || S.tool === 'pan') {
    drag = { type: 'pan', sp, ox: S.view.ox, oy: S.view.oy };
    canvas.style.cursor = 'grabbing';
    return;
  }
  const w = toWorld(sp.x, sp.y);
  S.cursor = w;
  const touchPad = isTouch(e) ? 1.7 : 1;
  switch (S.tool) {
    case 'select': selectDown(e, sp, w, touchPad); break;
    case 'node': nodeDown(e, sp, w, touchPad); break;
    case 'stitch': stitchDown(e, sp, w, touchPad); break;
    case 'line':
    case 'shape': penDown(e, sp, w); break;
    case 'free': S.temp = { free: [w] }; drag = { type: 'free', last: sp }; setSelection([]); break;
    case 'rect':
    case 'ellipse': S.temp = { box: { a: w, b: w, kind: S.tool } }; drag = { type: 'box', a: w }; setSelection([]); break;
    case 'text': textDialog({ x: w.x, y: w.y }); break;
    case 'manual': manualDown(w); break;
    default: break;
  }
  refresh();
}

function abortDrag() {
  if (drag && drag.undoOnAbort) { /* nothing applied yet */ }
  drag = null;
  S.preview = null;
  if (S.temp && (S.temp.box || S.temp.free)) S.temp = null;
}

function onMove(e) {
  const sp = local(e);
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, sp);
  if (pinch && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    S.view.ox += cx - pinch.cx;
    S.view.oy += cy - pinch.cy;
    zoomAt(cx, cy, d / pinch.d);
    pinch = { d, cx, cy };
    refresh({ panels: false });
    return;
  }
  const w = toWorld(sp.x, sp.y);
  S.cursor = w;
  const status = document.getElementById('st-cursor');
  if (status) status.textContent = `${(w.x / 10).toFixed(1)}, ${(w.y / 10).toFixed(1)} mm`;
  if (!drag) {
    if (S.temp && S.temp.pen) { S.temp.pen.cursor = w; refresh({ panels: false }); }
    else if (S.appendMode || (S.tool === 'manual' && S.manualId)) refresh({ panels: false });
    return;
  }
  const dist = Math.hypot(sp.x - (drag.sp ? drag.sp.x : sp.x), sp.y - (drag.sp ? drag.sp.y : sp.y));
  switch (drag.type) {
    case 'pan':
      S.view.ox = drag.ox + sp.x - drag.sp.x;
      S.view.oy = drag.oy + sp.y - drag.sp.y;
      break;
    case 'move':
      if (!drag.moved && dist < 4) return;
      drag.moved = true;
      S.preview = { m: translateM(w.x - drag.start.x, w.y - drag.start.y) };
      break;
    case 'handle':
      drag.moved = true;
      S.preview = { m: handleMatrix(drag, w, e.shiftKey) };
      break;
    case 'marquee':
    case 'smarquee':
      if (!drag.moved && dist < 4) return;
      drag.moved = true;
      drag.b = w;
      S.temp = { box: { a: drag.a, b: w, kind: 'marquee' } };
      break;
    case 'node': {
      const o = single();
      if (!o) break;
      if (!drag.moved) { if (dist < 3) return; drag.moved = true; checkpoint(); warnRegenerate(o); }
      o.paths[drag.hit.pi].pts[drag.hit.ni] = { x: w.x, y: w.y };
      regenerate(o);
      break;
    }
    case 'stitches': {
      const o = single();
      if (!o) break;
      if (!drag.moved) { if (dist < 3) return; drag.moved = true; checkpoint(); markEdited(o); }
      const dx = w.x - drag.last.x, dy = w.y - drag.last.y;
      for (const i of S.stitchSel) { const s = o.stitches[i]; if (s) { s.x += dx; s.y += dy; } }
      drag.last = w;
      break;
    }
    case 'free': {
      if (Math.hypot(sp.x - drag.last.x, sp.y - drag.last.y) < 2.5) return;
      drag.last = sp;
      S.temp.free.push(w);
      break;
    }
    case 'box': {
      let b = w;
      if (e.shiftKey) {
        const s = Math.max(Math.abs(w.x - drag.a.x), Math.abs(w.y - drag.a.y));
        b = { x: drag.a.x + Math.sign(w.x - drag.a.x || 1) * s, y: drag.a.y + Math.sign(w.y - drag.a.y || 1) * s };
      }
      S.temp.box.b = b;
      break;
    }
    default: break;
  }
  refresh({ panels: false });
}

function onUp(e) {
  // double-tap detection for fingers and pens
  let dbl = false;
  const st = tapStart.get(e.pointerId);
  tapStart.delete(e.pointerId);
  if (e.type === 'pointerup' && e.pointerType !== 'mouse' && st && !pinch) {
    const now = performance.now(), sp = local(e);
    const quick = now - st.t < 320 && Math.hypot(sp.x - st.sp.x, sp.y - st.sp.y) < 10;
    if (quick && lastTap && now - lastTap.t < 420 && Math.hypot(sp.x - lastTap.sp.x, sp.y - lastTap.sp.y) < 30) { dbl = true; lastTap = null; }
    else lastTap = quick ? { t: now, sp } : null;
  }
  finishDrag(e);
  if (dbl) { synthDbl = performance.now(); onDbl(e); }
}

function finishDrag(e) {
  const had = ptrs.has(e.pointerId);
  ptrs.delete(e.pointerId);
  if (pinch) { if (ptrs.size < 2) pinch = null; return; }
  if (!had || !drag) return;
  const d = drag;
  drag = null;
  setCursor();
  switch (d.type) {
    case 'move':
    case 'handle':
      if (d.moved && S.preview) {
        const m = S.preview.m;
        S.preview = null;
        checkpoint();
        for (const o of selected()) transformObject(o, m);
      } else S.preview = null;
      break;
    case 'marquee': {
      S.temp = null;
      if (d.moved) {
        const box = { x0: Math.min(d.a.x, d.b.x), y0: Math.min(d.a.y, d.b.y), x1: Math.max(d.a.x, d.b.x), y1: Math.max(d.a.y, d.b.y) };
        const ids = S.design.objects.filter((o) => o.visible && o.stitches.length && bboxIntersects(objectBBox(o), box)).map((o) => o.id);
        setSelection([...new Set([...d.add, ...ids])]);
      }
      break;
    }
    case 'smarquee': {
      S.temp = null;
      const o = single();
      if (d.moved && o) {
        const x0 = Math.min(d.a.x, d.b.x), y0 = Math.min(d.a.y, d.b.y), x1 = Math.max(d.a.x, d.b.x), y1 = Math.max(d.a.y, d.b.y);
        const set = new Set(d.add);
        o.stitches.forEach((s, i) => { if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) set.add(i); });
        S.stitchSel = set;
      } else if (d.other) setSelection([d.other.id]);
      break;
    }
    case 'node':
    case 'stitches':
      if (d.moved) scheduleSave();
      break;
    case 'free': {
      const raw = S.temp.free;
      S.temp = null;
      if (raw.length >= 3) {
        const z = S.view.zoom;
        let pts = simplify(raw, 3 / z);
        const a = pts[0], b = pts[pts.length - 1];
        const closed = pts.length > 3 && Math.hypot(a.x - b.x, a.y - b.y) < 14 / z;
        if (closed) pts = pts.slice(0, -1);
        if (pts.length >= 2) {
          checkpoint();
          const stitch = { ...S.toolStitch.free };
          addObject(makePath({ paths: [{ pts, closed }], smooth: !!S.toolSmooth.free, stitch, color: S.color, name: stitchName(stitch) }));
        }
      }
      break;
    }
    case 'box': {
      const { a, b, kind } = S.temp.box;
      S.temp = null;
      const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y), x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
      if (x1 - x0 < 8 || y1 - y0 < 8) break;
      checkpoint();
      const stitch = { ...S.toolStitch[kind] };
      let pts, smooth = false;
      if (kind === 'rect') pts = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
      else {
        smooth = true;
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
        pts = Array.from({ length: 12 }, (_, i) => ({ x: cx + rx * Math.cos((i / 12) * Math.PI * 2), y: cy + ry * Math.sin((i / 12) * Math.PI * 2) }));
      }
      addObject(makePath({ paths: [{ pts, closed: true }], smooth, stitch, color: S.color, name: kind === 'rect' ? 'Box' : 'Oval' }));
      break;
    }
    default: break;
  }
  refresh();
}

function onDbl(e) {
  if (S.sim) return;
  const sp = local(e);
  const w = toWorld(sp.x, sp.y);
  if (S.temp && S.temp.pen) { finishPen(false); return; }
  const o = single();
  if (S.tool === 'stitch' && o && !S.appendMode) {
    if (hitStitch(o, sp, 8) >= 0) return;
    const seg = hitSegment(o, w);
    if (seg) {
      checkpoint();
      const a = o.stitches[seg.i - 1], b = o.stitches[seg.i];
      o.stitches.splice(seg.i, 0, { x: a.x + (b.x - a.x) * seg.t, y: a.y + (b.y - a.y) * seg.t });
      markEdited(o);
      S.stitchSel = new Set([seg.i]);
      refresh();
    }
  } else if (S.tool === 'node' && o && o.kind === 'path') {
    const node = hitNode(o, sp);
    if (node) { S.nodeSel = node; deleteSelection(); return; }
    const hit = hitOutline(o, w);
    if (hit) {
      checkpoint();
      warnRegenerate(o);
      o.paths[hit.pi].pts.splice(hit.at, 0, hit.p);
      S.nodeSel = { pi: hit.pi, ni: hit.at };
      regenerate(o);
      refresh();
    }
  } else if (S.tool === 'select' && o && o.kind === 'text') {
    textDialog({ edit: o });
  } else if (S.tool === 'select' && o && hitObject(w) === o) {
    setTool('stitch'); // double-click a part to edit its stitches
  } else if (S.tool === 'manual') {
    finishManual();
    updateFloating();
    refresh();
  }
}

// ---------------------------------------------------------------- select tool
function selectDown(e, sp, w, pad) {
  const L = S.sel.length ? handleLayout() : null;
  if (L) {
    for (const hd of L.handles) {
      if (Math.hypot(sp.x - hd.x, sp.y - hd.y) <= 9 * pad) { drag = { type: 'handle', id: hd.id, bb: L.bb, start: w, sp }; return; }
    }
  }
  const o = hitObject(w);
  if (o) {
    if (e.shiftKey) {
      setSelection(S.sel.includes(o.id) ? S.sel.filter((id) => id !== o.id) : [...S.sel, o.id]);
      return;
    }
    if (!S.sel.includes(o.id)) setSelection([o.id]);
    drag = { type: 'move', start: w, sp };
    return;
  }
  if (L && sp.x >= L.x0 && sp.x <= L.x1 && sp.y >= L.y0 && sp.y <= L.y1 && !e.shiftKey) {
    drag = { type: 'move', start: w, sp, emptyClick: true };
    return;
  }
  const add = e.shiftKey ? S.sel.slice() : [];
  if (!e.shiftKey) setSelection([]);
  drag = { type: 'marquee', a: w, b: w, sp, add };
}

function handleMatrix(d, w, shift) {
  const bb = d.bb;
  const bw = bb.x1 - bb.x0, bh = bb.y1 - bb.y0;
  const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
  if (d.id === 'rot') {
    let ang = Math.atan2(w.y - cy, w.x - cx) + Math.PI / 2;
    if (shift) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
    return rotateM(ang, cx, cy);
  }
  const ax = d.id.includes('w') ? bb.x1 : d.id.includes('e') ? bb.x0 : cx;
  const ay = d.id.includes('n') ? bb.y1 : d.id.includes('s') ? bb.y0 : cy;
  let sx = 1, sy = 1;
  if (d.id.includes('e')) sx = (w.x - ax) / (bw || 1);
  if (d.id.includes('w')) sx = (ax - w.x) / (bw || 1);
  if (d.id.includes('s')) sy = (w.y - ay) / (bh || 1);
  if (d.id.includes('n')) sy = (ay - w.y) / (bh || 1);
  sx = Math.max(0.03, sx); sy = Math.max(0.03, sy);
  if (d.id.length === 2 && !shift) {
    // corners scale evenly unless Shift is held
    const s = bw < 1 ? sy : bh < 1 ? sx : Math.max(sx, sy);
    sx = sy = s;
  }
  if (bw < 1) sx = 1;
  if (bh < 1) sy = 1;
  return scaleM(sx, sy, ax, ay);
}

// ---------------------------------------------------------------- reshape (outline points) tool
function nodeDown(e, sp, w, pad) {
  const o = single();
  if (o && o.kind === 'path') {
    const hit = hitNode(o, sp, 10 * pad);
    if (hit) { S.nodeSel = hit; drag = { type: 'node', hit, sp }; return; }
  }
  const other = hitObject(w);
  if (other && (!o || other.id !== o.id)) { setSelection([other.id]); return; }
  S.nodeSel = null;
  if (!other) setSelection([]);
}

// ---------------------------------------------------------------- stitch tool
function stitchDown(e, sp, w, pad) {
  const o = single();
  if (!o) {
    const hit = hitObject(w);
    if (hit) setSelection([hit.id]);
    return;
  }
  if (S.appendMode) {
    checkpoint();
    o.stitches.push({ x: w.x, y: w.y });
    markEdited(o);
    S.stitchSel = new Set([o.stitches.length - 1]);
    return;
  }
  const i = hitStitch(o, sp, 9 * pad);
  if (i >= 0) {
    if (e.shiftKey) {
      const set = new Set(S.stitchSel);
      if (set.has(i)) set.delete(i); else set.add(i);
      S.stitchSel = set;
      return;
    }
    if (!S.stitchSel.has(i)) S.stitchSel = new Set([i]);
    drag = { type: 'stitches', last: w, sp };
    return;
  }
  const other = hitObject(w);
  const add = e.shiftKey ? new Set(S.stitchSel) : new Set();
  if (!e.shiftKey) S.stitchSel = new Set();
  drag = { type: 'smarquee', a: w, b: w, sp, add, other: other && other.id !== o.id ? other : null };
}

// ---------------------------------------------------------------- pen tools
function penDown(e, sp, w) {
  const pen = S.temp && S.temp.pen;
  if (!pen) {
    setSelection([]);
    S.temp = { pen: { pts: [w], cursor: w, tool: S.tool, fill: S.tool === 'shape' } };
  } else {
    const first = toScreen(pen.pts[0]);
    if (pen.pts.length >= 3 && Math.hypot(sp.x - first.x, sp.y - first.y) < 12) { finishPen(true); return; }
    const last = toScreen(pen.pts[pen.pts.length - 1]);
    if (Math.hypot(sp.x - last.x, sp.y - last.y) >= 3) pen.pts.push(w);
  }
  updateFloating();
}

// ---------------------------------------------------------------- manual ("punch") stitches
function manualDown(w) {
  let o = S.manualId ? objById(S.manualId) : null;
  checkpoint();
  if (!o) {
    o = makeStitches({ stitches: [{ x: w.x, y: w.y }], color: S.color, name: 'Hand stitches' });
    S.design.objects.push(o);
    setSelection([o.id]);
    S.manualId = o.id;
  } else {
    o.stitches.push({ x: w.x, y: w.y });
    S.stitchSel = new Set([o.stitches.length - 1]);
  }
  updateFloating();
}
export const manualActive = () => !!S.manualId;

// ---------------------------------------------------------------- commands (keyboard + panel buttons)
export function deleteSelection() {
  const o = single();
  if (S.tool === 'stitch' && o && S.stitchSel.size) {
    checkpoint();
    const first = Math.min(...S.stitchSel);
    o.stitches = o.stitches.filter((s, i) => {
      if (!S.stitchSel.has(i)) return true;
      return false;
    });
    if (o.stitches.length && o.stitches[0].j) delete o.stitches[0].j;
    markEdited(o);
    S.stitchSel = new Set(o.stitches.length ? [Math.min(first, o.stitches.length - 1)] : []);
    if (!o.stitches.length) { S.design.objects = S.design.objects.filter((x) => x !== o); setSelection([]); }
    refresh();
    return;
  }
  if (S.tool === 'node' && o && o.kind === 'path' && S.nodeSel) {
    const path = o.paths[S.nodeSel.pi];
    if (path.pts.length <= (path.closed ? 3 : 2)) { toast('A shape needs at least ' + (path.closed ? 3 : 2) + ' points.'); return; }
    checkpoint();
    warnRegenerate(o);
    path.pts.splice(S.nodeSel.ni, 1);
    S.nodeSel = null;
    regenerate(o);
    refresh();
    return;
  }
  if (!S.sel.length) return;
  checkpoint();
  S.design.objects = S.design.objects.filter((x) => !S.sel.includes(x.id));
  setSelection([]);
  refresh();
}

export function nudge(dx, dy) {
  const o = single();
  if (S.tool === 'stitch' && o && S.stitchSel.size) {
    checkpoint();
    for (const i of S.stitchSel) { o.stitches[i].x += dx; o.stitches[i].y += dy; }
    markEdited(o);
  } else if (S.tool === 'node' && o && o.kind === 'path' && S.nodeSel) {
    checkpoint();
    const p = o.paths[S.nodeSel.pi].pts[S.nodeSel.ni];
    p.x += dx; p.y += dy;
    regenerate(o);
  } else if (S.sel.length) {
    checkpoint();
    for (const ob of selected()) transformObject(ob, translateM(dx, dy));
  } else return;
  refresh();
}

export function duplicateSelection() {
  if (!S.sel.length) return;
  checkpoint();
  const copies = selected().map((o) => transformObject(cloneObject(o), translateM(50, 50)));
  S.design.objects.push(...copies);
  setSelection(copies.map((c) => c.id));
  refresh();
}

export function selectAll() {
  const o = single();
  if (S.tool === 'stitch' && o) S.stitchSel = new Set(o.stitches.map((_, i) => i));
  else setSelection(S.design.objects.filter((x) => x.visible).map((x) => x.id));
  refresh();
}

export function stepStitch(dir, extend = false) {
  const o = single();
  if (!o || !o.stitches.length) return;
  let i;
  if (!S.stitchSel.size) i = dir > 0 ? 0 : o.stitches.length - 1;
  else i = (dir > 0 ? Math.max(...S.stitchSel) : Math.min(...S.stitchSel)) + dir;
  i = Math.max(0, Math.min(o.stitches.length - 1, i));
  if (extend) { const set = new Set(S.stitchSel); set.add(i); S.stitchSel = set; }
  else S.stitchSel = new Set([i]);
  refresh();
}

export function insertStitchAfter() {
  const o = single();
  if (!o || S.stitchSel.size !== 1) return;
  const i = [...S.stitchSel][0];
  const a = o.stitches[i], b = o.stitches[i + 1];
  checkpoint();
  const p = b && !b.j ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : { x: a.x + 20, y: a.y };
  o.stitches.splice(i + 1, 0, p);
  markEdited(o);
  S.stitchSel = new Set([i + 1]);
  refresh();
}

export function toggleJump() {
  const o = single();
  if (!o || !S.stitchSel.size) return;
  checkpoint();
  for (const i of S.stitchSel) {
    if (i === 0) continue;
    if (o.stitches[i].j) delete o.stitches[i].j; else o.stitches[i].j = true;
  }
  markEdited(o);
  refresh();
}

export function splitAtStitch() {
  const o = single();
  if (!o || S.stitchSel.size !== 1) return;
  const i = [...S.stitchSel][0];
  if (i < 1 || i >= o.stitches.length - 1) { toast('Pick a stitch in the middle to split there.'); return; }
  checkpoint();
  const tail = o.stitches.slice(i).map((s) => ({ ...s }));
  delete tail[0].j;
  const second = makeStitches({ stitches: tail, color: o.color, name: `${o.name} (2)` });
  const firstPart = o.stitches.slice(0, i + 1);
  const idx = S.design.objects.indexOf(o);
  const first = makeStitches({ stitches: firstPart, color: o.color, name: o.name });
  first.id = o.id;
  S.design.objects.splice(idx, 1, first, second);
  setSelection([second.id]);
  toast('Split into two parts. Each can be moved, recoloured or reordered on its own.');
  refresh();
}

export function setStitchXY(axis, value) {
  const o = single();
  if (!o || S.stitchSel.size !== 1 || !Number.isFinite(value)) return;
  checkpoint();
  o.stitches[[...S.stitchSel][0]][axis] = value;
  markEdited(o);
  refresh();
}

export function toggleAppend() {
  S.appendMode = !S.appendMode;
  updateFloating();
  refresh();
}

export function escape() {
  if (S.temp && S.temp.pen) { S.temp = null; updateFloating(); refresh(); return; }
  if (S.manualId) { finishManual(); updateFloating(); refresh(); return; }
  if (S.appendMode) { S.appendMode = false; updateFloating(); refresh(); return; }
  if (S.stitchSel.size) { S.stitchSel = new Set(); refresh(); return; }
  if (S.nodeSel) { S.nodeSel = null; refresh(); return; }
  if (S.tool !== 'select') { setTool('select'); return; }
  setSelection([]);
  refresh();
}

export function enter() {
  if (S.temp && S.temp.pen) { finishPen(false); return true; }
  if (S.manualId) { finishManual(); updateFloating(); refresh(); return true; }
  if (S.appendMode) { S.appendMode = false; updateFloating(); refresh(); return true; }
  return false;
}

export function backspacePen() {
  const pen = S.temp && S.temp.pen;
  if (!pen) return false;
  pen.pts.pop();
  if (!pen.pts.length) S.temp = null;
  updateFloating();
  refresh();
  return true;
}
