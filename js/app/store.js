// Application state, undo/redo and autosave.

import { newDesign, serializeDesign, hydrateDesign, stitchPreset, objectBBox } from '../core/model.js';
import { bboxUnion } from '../core/geom.js';

export const S = {
  design: newDesign(),
  sel: [],                 // selected object ids
  tool: 'select',
  stitchSel: new Set(),    // selected stitch indices (stitch tool)
  nodeSel: null,           // { pi, ni } selected outline point (node tool)
  view: { zoom: 0.4, ox: 0, oy: 0 },
  show: { grid: true, realistic: true, jumps: false, backdrop: true },
  fabric: '#f6f3ec',
  color: 5,                // thread for new objects
  toolStitch: {
    line: stitchPreset('run'),
    shape: stitchPreset('fill'),
    rect: stitchPreset('fill'),
    ellipse: stitchPreset('fill'),
    free: stitchPreset('run'),
  },
  toolSmooth: { line: false, shape: false, free: true },
  sim: null,               // { pos } while the stitch simulator is open
  preview: null,           // { m } transform preview while dragging a selection
  appendMode: false,       // stitch tool: clicks add stitches at the end
  cursor: null,            // last pointer position in design units
  temp: null,              // shape being drawn right now (pen / freehand / box)
  manualId: null,          // object receiving hand-placed stitches (Punch tool)
  spot: null,              // { x, y, n } a spot pointed out from the export window, until the next change
};

// ---------------------------------------------------------------- change notification
const listeners = [];
export const onRefresh = (fn) => listeners.push(fn);
let pending = null;
export function refresh(what = {}) {
  const w = { canvas: true, panels: true, ...what };
  if (pending) { pending.canvas ||= w.canvas; pending.panels ||= w.panels; return; }
  pending = w;
  requestAnimationFrame(() => {
    const p = pending;
    pending = null;
    for (const fn of listeners) fn(p);
  });
}

// ---------------------------------------------------------------- selection helpers
export const objById = (id) => S.design.objects.find((o) => o.id === id);
export const selected = () => S.design.objects.filter((o) => S.sel.includes(o.id));
export const single = () => (S.sel.length === 1 ? objById(S.sel[0]) : null);
export function setSelection(ids) {
  S.sel = ids.filter((id) => objById(id));
  S.stitchSel = new Set();
  S.nodeSel = null;
  S.appendMode = false;
}
export function selectionBBox() {
  let bb = null;
  for (const o of selected()) bb = bboxUnion(bb, objectBBox(o));
  return bb;
}

// ---------------------------------------------------------------- undo / redo
const undoStack = [];
const redoStack = [];
const MAX_BYTES = 40e6;
const snap = () => JSON.stringify({ d: serializeDesign(S.design), sel: S.sel });
function restore(json) {
  const data = JSON.parse(json);
  S.design = hydrateDesign(data.d);
  setSelection(data.sel || []);
  S.preview = null;
  S.temp = null;
  S.manualId = null;
}
function trim(stack) {
  let total = 0;
  for (const s of stack) total += s.length;
  while (stack.length > 2 && (total > MAX_BYTES || stack.length > 120)) total -= stack.shift().length;
}
// Call BEFORE changing the design.
export function checkpoint() {
  S.spot = null; // the design is about to change: a spot pointed out earlier no longer applies
  undoStack.push(snap());
  trim(undoStack);
  redoStack.length = 0;
  scheduleSave();
}
export function undo() {
  if (!undoStack.length) return false;
  redoStack.push(snap());
  restore(undoStack.pop());
  scheduleSave();
  refresh();
  return true;
}
export function redo() {
  if (!redoStack.length) return false;
  undoStack.push(snap());
  restore(redoStack.pop());
  scheduleSave();
  refresh();
  return true;
}
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;
export function resetHistory() { undoStack.length = 0; redoStack.length = 0; }

// ---------------------------------------------------------------- autosave (this browser only)
const KEY = 'split-stitch-studio.design.v1';
const PREF = 'split-stitch-studio.prefs.v1';
let saveTimer = null;
export function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 700);
}
export function saveNow() {
  try {
    localStorage.setItem(KEY, JSON.stringify(serializeDesign(S.design)));
    localStorage.setItem(PREF, JSON.stringify({ show: S.show, fabric: S.fabric, color: S.color }));
  } catch {
    // storage full or unavailable: the design simply is not autosaved
    try { const d = serializeDesign(S.design); d.backdrop = null; localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* ignore */ }
  }
}
export function loadSaved() {
  try {
    const prefs = JSON.parse(localStorage.getItem(PREF) || 'null');
    if (prefs) { Object.assign(S.show, prefs.show || {}); S.fabric = prefs.fabric || S.fabric; S.color = prefs.color || S.color; }
    const raw = localStorage.getItem(KEY);
    if (!raw) return false;
    S.design = hydrateDesign(JSON.parse(raw));
    return S.design.objects.length > 0;
  } catch {
    return false;
  }
}
export const hasSeenWelcome = () => { try { return !!localStorage.getItem('split-stitch-studio.welcome'); } catch { return true; } };
export const markWelcome = () => { try { localStorage.setItem('split-stitch-studio.welcome', '1'); } catch { /* ignore */ } };

// Replace the whole design (new / open).
export function setDesign(design) {
  S.design = design;
  setSelection([]);
  S.sim = null;
  S.preview = null;
  S.temp = null;
  S.manualId = null;
  S.spot = null;
  resetHistory();
  scheduleSave();
  refresh();
}
