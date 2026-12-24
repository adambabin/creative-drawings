// Right-hand side: context properties and the sew-order list.

import { S, refresh, checkpoint, undo, selected, single, setSelection, objById, scheduleSave } from './store.js';
import { h, icon, popover, closePopover, toast, mm } from './dom.js';
import { THREADS, threadHex, threadName } from '../core/threads.js';
import { DEFAULTS } from '../core/stitchgen.js';
import { regenerate, transformObject, objectBBox, cloneObject, textToPath, objectRuns, makeStitches, designStats, satinAngle } from '../core/model.js';
import { translateM, scaleM, rotateM } from '../core/geom.js';
import { HOOPS, turnOf, MACHINE_SIDE } from '../core/hoops.js';
import { optimizeDesign } from '../core/optimize.js';
import { geom, fitView, outOfHoop } from './render.js';
import * as T from './tools.js';
import { traceDialog } from './tracing.js';

let openText = () => {};
export const setOpenText = (fn) => { openText = fn; };

// ---------------------------------------------------------------- small controls
export function pickColor(anchor, current, onPick) {
  const name = h('div', { class: 'palette-name' }, threadName(current));
  const grid = h('div', { class: 'palette' },
    THREADS.filter(Boolean).map((t) =>
      h('button', {
        class: t.index === current ? 'on' : '', style: { background: t.hex }, title: `${t.name} (#${t.index})`, 'aria-label': t.name,
        onpointerenter: () => { name.textContent = `${t.name}  ·  Brother colour ${t.index}`; },
        onclick: () => { closePopover(); onPick(t.index); },
      })));
  popover(anchor, [grid, name]);
}

function colorRow(label, current, onPick) {
  const btn = h('button', { class: 'swatch', style: { background: threadHex(current) }, title: 'Change thread colour', 'aria-label': 'Thread colour' });
  btn.addEventListener('click', () => pickColor(btn, current, onPick));
  return h('div', { class: 'row' }, h('span', { class: 'lbl' }, label), h('div', { class: 'color-row' }, btn, h('span', null, threadName(current))));
}

// A slider + number box. `scale` converts stored units to the displayed unit (10 => mm).
function slider({ label, value, min, max, step, unit = 'mm', scale = 10, onInput, onBegin, title }) {
  const digits = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const shown = (v) => (v / scale).toFixed(digits);
  const range = h('input', { type: 'range', min, max, step, value: value / scale });
  const num = h('input', { type: 'number', min, max, step, value: shown(value), inputMode: 'decimal' });
  let active = false;
  const begin = () => { if (!active) { active = true; if (onBegin) onBegin(); } };
  const set = (raw, from) => {
    let v = parseFloat(raw);
    if (!Number.isFinite(v)) return;
    v = Math.max(min, Math.min(max, v));
    begin();
    if (from !== range) range.value = v;
    if (from !== num) num.value = v.toFixed(digits);
    onInput(v * scale);
    refresh({ panels: false });
  };
  range.addEventListener('input', () => set(range.value, range));
  range.addEventListener('change', () => { active = false; scheduleSave(); });
  num.addEventListener('change', () => { set(num.value, num); num.value = shown(parseFloat(range.value) * scale); active = false; scheduleSave(); });
  return h('div', { class: 'row', title: title || null }, h('label', null, label), range, h('div', { class: 'val unit', 'data-unit': unit }, num));
}

function check(label, value, onChange, title) {
  const box = h('input', { type: 'checkbox', checked: !!value });
  box.addEventListener('change', () => onChange(box.checked));
  return h('label', { class: 'row', title: title || null, style: { cursor: 'pointer' } }, h('span', { class: 'lbl' }, label), box);
}

const typeKey = (st) => (st.type === 'fill' ? (st.len >= 60 ? 'satinfill' : 'fill') : st.type === 'satin' ? 'satin' : st.repeats > 1 ? 'bean' : 'run');
const FILL_TYPES = [['fill', 'Fill stitch', 'Rows of short stitches. Best for bigger areas.'], ['satinfill', 'Satin', 'Long glossy stitches from edge to edge. Best for narrow shapes.']];
const LINE_TYPES = [['run', 'Line', 'A single line of stitches'], ['bean', 'Triple', 'Every stitch sewn three times, for a bolder line'], ['satin', 'Satin', 'A zigzag column that follows the line']];
const TYPE_HINT = {
  fill: 'Fill stitch: rows of short stitches that cover the shape. Best for bigger areas.',
  satinfill: 'Satin stitch: long, glossy stitches from edge to edge. Best for narrow shapes, up to about 7 mm across. Wider shapes get split stitches.',
  run: 'A single line of stitches along the outline.',
  bean: 'Each stitch is sewn three times, for a bolder line.',
  satin: 'A zigzag column that follows the outline. Set how wide it is below.',
};
// lettering in a digitised embroidery font: the font decides the stitches, so it has no stitch types to choose from
const isDigitised = (o) => o.kind === 'text' && !!o.cols;
const canFill = (o) => (o.kind === 'text' && !o.cols) || (o.kind === 'path' && (o.paths.some((p) => p.closed) || o.stitch.type === 'fill'));

// Switch stitch settings `st` to one of the five types, keeping what still makes sense.
function setType(st, k, autoAngle) {
  const angle = st.angle, width = st.width;
  for (const f of Object.keys(st)) delete st[f];
  Object.assign(st, DEFAULTS[k]);
  if (k === 'satinfill' && autoAngle) st.angle = autoAngle();
  else if (st.type === 'fill' && angle !== undefined) st.angle = angle;
  if (width && st.type !== 'fill') st.width = width; // a line remembers its satin width while it is a plain line
}

// Editor for stitch settings. `apply()` is called after every change; `begin()` before the first change of a gesture.
// opts: { fill: offer the fill types, autoAngle: () => degrees across the shape }
function stitchEditor(st, apply, begin, rerender, opts = {}) {
  const key = typeKey(st);
  const segOf = (list) => h('div', { class: 'seg' }, list.map(([k, label, title]) =>
    h('button', { class: k === key ? 'on' : '', title, onclick: () => { if (k === key) return; begin(); setType(st, k, opts.autoAngle); apply(); rerender(); } }, label)));
  const fills = opts.fill !== false || st.type === 'fill';
  const rows = [];
  if (fills) rows.push(h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Fill with'), h('div', { class: 'grow' }, segOf(FILL_TYPES))));
  rows.push(h('div', { class: 'row' }, h('span', { class: 'lbl' }, fills ? 'Or outline' : 'Stitch type'), h('div', { class: 'grow' }, segOf(LINE_TYPES))));
  rows.push(h('p', { class: 'type-hint' }, TYPE_HINT[key]));
  const set = (k) => (v) => { st[k] = v; apply(); };
  if (st.type === 'run') {
    rows.push(slider({ label: 'Stitch length', value: st.len, min: 1, max: 7, step: 0.1, onInput: set('len'), onBegin: begin }));
  } else if (st.type === 'satin') {
    rows.push(slider({ label: 'Width', value: st.width, min: 1, max: 10, step: 0.1, onInput: set('width'), onBegin: begin }));
    rows.push(slider({ label: 'Density', value: st.spacing, min: 0.25, max: 1.5, step: 0.05, onInput: set('spacing'), onBegin: begin, title: 'Gap between stitches. Smaller = denser.' }));
    rows.push(check('Underlay', st.underlay, (v) => { begin(); st.underlay = v; apply(); refresh(); }, 'A centre line sewn first so the satin sits on top of the fabric.'));
  } else {
    const satin = key === 'satinfill';
    rows.push(slider({ label: 'Angle', value: st.angle ?? 45, min: 0, max: 180, step: 1, unit: '°', scale: 1, onInput: set('angle'), onBegin: begin, title: 'Direction of the stitches' }));
    if (satin && opts.autoAngle) {
      rows.push(h('div', { class: 'row' }, h('span', { class: 'lbl' }), h('button', { class: 'btn outline small', title: 'Turn the stitches so they run across the narrow side of the shape', onclick: () => { begin(); st.angle = opts.autoAngle(); apply(); rerender(); } }, 'Across the shape')));
    }
    rows.push(slider({ label: 'Density', value: st.spacing, min: 0.25, max: 1.5, step: 0.05, onInput: set('spacing'), onBegin: begin, title: 'Gap between rows. Smaller = denser.' }));
    rows.push(satin
      ? slider({ label: 'Longest stitch', value: st.len, min: 6, max: 9, step: 0.1, onInput: set('len'), onBegin: begin, title: 'Stitches longer than this are split in two, so they do not snag.' })
      : slider({ label: 'Stitch length', value: st.len, min: 1.5, max: 5.9, step: 0.1, onInput: set('len'), onBegin: begin }));
    rows.push(slider({ label: 'Pull comp.', value: st.pull ?? 0, min: 0, max: 1, step: 0.05, onInput: set('pull'), onBegin: begin, title: 'Sews slightly past the outline to make up for the fabric pulling in.' }));
    rows.push(check('Underlay', st.underlay, (v) => { begin(); st.underlay = v; apply(); refresh(); }, 'A light layer sewn first, across the fill direction.'));
  }
  rows.push(check('Tie in / off', st.locks !== false, (v) => { begin(); st.locks = v; apply(); refresh(); }, 'Tiny locking stitches at the start and end so the thread cannot pull out.'));
  return rows;
}

// Settings of lettering in a digitised embroidery font.
function letteringEditor(o, apply, begin) {
  const st = o.stitch;
  const satin = o.cols.p.find((p) => p.zs);
  const rows = [h('p', { class: 'type-hint' }, satin
    ? 'Digitised lettering: every letter is sewn as satin columns that follow its strokes, the way the font’s maker drew them.'
    : 'Digitised lettering: every letter is sewn as a fine line of running stitches.')];
  if (satin) {
    rows.push(slider({ label: 'Density', value: st.spacing || satin.zs, min: 0.25, max: 1, step: 0.05, onInput: (v) => { st.spacing = v; apply(); }, onBegin: begin, title: 'Gap between stitches. Smaller = denser. The font’s own setting is the starting point.' }));
    rows.push(slider({ label: 'Widen', value: st.pull || 0, min: 0, max: 0.6, step: 0.05, onInput: (v) => { st.pull = v; apply(); }, onBegin: begin, title: 'Makes every column a little wider on both sides, on top of what the font already adds. Use it on stretchy or fluffy fabric that swallows the stitches.' }));
    rows.push(check('Underlay', st.underlay !== false, (v) => { begin(); st.underlay = v; apply(); refresh(); }, 'The stitches sewn first, under the satin, that hold the fabric and lift the lettering.'));
  }
  rows.push(check('Tie in / off', st.locks !== false, (v) => { begin(); st.locks = v; apply(); refresh(); }, 'Tiny locking stitches at the start and end so the thread cannot pull out.'));
  return rows;
}

const btn = (label, onclick, opts = {}) =>
  h('button', { class: `btn outline small ${opts.cls || ''}`, onclick, title: opts.title || null, disabled: opts.disabled || null }, opts.icon ? icon(opts.icon) : null, label);

// ---------------------------------------------------------------- hoop direction
// Look at the hoop from another side (see hoops.js: 0 = machine side on the left, 1 = on top, 2 = on the right,
// 3 = at the bottom). The drawing stays the way it looks on screen and the hoop turns under it; the export turns the
// stitches back to how the machine holds the hoop.
// Several turns in a row count as one: "Turn the design too" then turns the design all the way from where the hoop
// was when the first of them was made.
let turnedFrom = null, turnedTimer = 0;
export function turnHoop(turn) {
  const d = S.design;
  const from = turnOf(d.turn);
  turn = turnOf(turn);
  if (from === turn) return;
  const before = outOfHoop().length;
  checkpoint();
  d.turn = turn;
  fitView();
  refresh();
  const out = outOfHoop().length;
  const where = { left: 'on the left', top: 'at the top', right: 'on the right', bottom: 'at the bottom' }[MACHINE_SIDE[turn]];
  if (turnedFrom === null) turnedFrom = from;
  clearTimeout(turnedTimer);
  turnedTimer = setTimeout(() => { turnedFrom = null; }, 9000); // as long as the message stays
  const quarters = (turn - turnedFrom + 4) % 4;
  if (!d.objects.length || !quarters) {
    turnedFrom = null;
    toast(d.objects.length ? `Machine side ${where}.` : `Machine side ${where}. Draw the design the way you want to read it.`, '', null, 'hoop-turn');
    return;
  }
  // the design can follow the hoop: turn it as far, and the same way, as the hoop turned on screen
  const follow = { label: 'Turn the design too', run: () => { turnedFrom = null; turnDesign(quarters); } };
  if (out > before) toast(`Machine side ${where}, and ${out === 1 ? '1 part does' : `${out} parts do`} not fit the hoop this way.`, '', follow, 'hoop-turn');
  else toast(`Machine side ${where}. Your design stayed the way it looks on screen.`, '', follow, 'hoop-turn');
}

// Turn everything about the hoop centre, by quarter turns clockwise (the way the hoop turns on screen).
function turnDesign(quarters) {
  checkpoint();
  const m = rotateM((quarters * Math.PI) / 2);
  for (const o of S.design.objects) transformObject(o, m);
  refresh();
}

// ---------------------------------------------------------------- sewing order
// Put the parts in a better sewing order: fewer thread changes, shorter jumps to trim. Nothing moves, and colours
// that lie on top of each other keep their order.
export function optimizeOrder() {
  const d = S.design;
  if (d.objects.filter((o) => o.stitches.length).length < 2) { toast('There is nothing to optimize yet: this needs at least two parts.'); return; }
  const res = optimizeDesign(d.objects);
  if (!res.changed) { toast('The sewing order is already as good as I can make it.', '', null, 'optimize'); return; }
  checkpoint();
  d.objects = res.objects;
  setSelection(S.sel.filter((id) => d.objects.some((o) => o.id === id)));
  refresh();
  const { before, after } = res;
  const said = [`${mm(after.length, 0)} mm of jump thread instead of ${mm(before.length, 0)} mm`];
  if (after.changes < before.changes) said.push(`${after.changes} thread change${after.changes === 1 ? '' : 's'} instead of ${before.changes}`);
  if (after.jumps !== before.jumps) said.push(`${after.jumps} jumps instead of ${before.jumps}`);
  toast(`Sewing order optimized: ${said.join(', ')}.`, '', { label: 'Undo', run: () => undo() }, 'optimize');
}

// ---------------------------------------------------------------- panels
function toolPanel() {
  const tool = S.tool;
  const st = S.toolStitch[tool];
  const title = { line: 'New line', shape: 'New filled shape', free: 'New freehand line', rect: 'New box', ellipse: 'New oval' }[tool];
  const rerender = () => refresh();
  return h('div', { class: 'panel' },
    h('h3', null, title),
    colorRow('Thread', S.color, (c) => { S.color = c; scheduleSave(); refresh(); }),
    stitchEditor(st, () => {}, () => {}, rerender, { fill: ['shape', 'rect', 'ellipse'].includes(tool) }),
    tool in S.toolSmooth ? check('Smooth curves', S.toolSmooth[tool], (v) => { S.toolSmooth[tool] = v; }, 'Round the corners into flowing curves.') : null);
}

function transformRows(objs) {
  let bb = null;
  for (const o of objs) { const b = objectBBox(o); if (b) bb = bb ? { x0: Math.min(bb.x0, b.x0), y0: Math.min(bb.y0, b.y0), x1: Math.max(bb.x1, b.x1), y1: Math.max(bb.y1, b.y1) } : { ...b }; }
  if (!bb) return [];
  const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2, w = bb.x1 - bb.x0, hgt = bb.y1 - bb.y0;
  const apply = (m) => { checkpoint(); for (const o of objs) transformObject(o, m); refresh(); };
  const field = (label, value, onChange, title) => {
    const inp = h('input', { type: 'number', step: 0.1, value: ((Math.round(value) || 0) / 10).toFixed(1), inputMode: 'decimal', title });
    inp.addEventListener('change', () => { const v = parseFloat(inp.value); if (Number.isFinite(v)) onChange(v * 10); });
    return h('div', { class: 'unit grow', 'data-unit': label }, inp);
  };
  const lock = h('input', { type: 'checkbox', checked: true, title: 'Keep proportions' });
  const rot = h('input', { type: 'number', value: 90, step: 1, style: { width: '64px' }, title: 'Degrees' });
  const rotate = (sign) => apply(rotateM((sign * (parseFloat(rot.value) || 0) * Math.PI) / 180, cx, cy));
  return [
    h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Centre'),
      field('X', cx, (v) => apply(translateM(v - cx, 0)), 'Left / right position (mm from hoop centre)'),
      field('Y', cy, (v) => apply(translateM(0, v - cy)), 'Up / down position (mm from hoop centre)')),
    h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Size'),
      field('W', w, (v) => { if (v > 1 && w > 0.5) { const s = v / w; apply(scaleM(s, lock.checked ? s : 1, cx, cy)); } }, 'Width in mm'),
      field('H', hgt, (v) => { if (v > 1 && hgt > 0.5) { const s = v / hgt; apply(scaleM(lock.checked ? s : 1, s, cx, cy)); } }, 'Height in mm'),
      h('label', { class: 'lock', title: 'Keep proportions' }, lock, '1:1')),
    h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Turn / flip'),
      h('div', { class: 'grow', style: { display: 'flex', gap: '4px', alignItems: 'center' } },
        h('div', { class: 'unit', 'data-unit': '°' }, rot),
        h('button', { class: 'btn outline small icon', title: 'Rotate left', onclick: () => rotate(-1) }, (() => { const i = icon('rotate'); i.style.transform = 'scaleX(-1)'; return i; })()),
        h('button', { class: 'btn outline small icon', title: 'Rotate right', onclick: () => rotate(1) }, icon('rotate')),
        h('button', { class: 'btn outline small icon', title: 'Flip left-right', onclick: () => apply(scaleM(-1, 1, cx, cy)) }, icon('flipH')),
        h('button', { class: 'btn outline small icon', title: 'Flip top-bottom', onclick: () => apply(scaleM(1, -1, cx, cy)) }, icon('flipV')))),
  ];
}

function objectPanel(o) {
  const rerender = () => refresh();
  const begin = () => checkpoint();
  const apply = () => regenerate(o);
  const name = h('input', { type: 'text', value: o.name, maxLength: 40 });
  name.addEventListener('change', () => { checkpoint(); o.name = name.value.trim() || o.name; refresh(); });
  const rows = [
    h('div', { class: 'row' }, h('label', null, 'Name'), name),
    colorRow('Thread', o.color, (c) => { checkpoint(); o.color = c; S.color = c; refresh(); }),
  ];
  if (o.kind !== 'stitches') {
    if (o.edited) {
      rows.push(h('div', { class: 'callout' }, 'Stitches in this part were edited by hand. Changing the settings below re-creates them from the shape. ',
        h('button', { class: 'btn outline small', style: { marginTop: '6px' }, onclick: () => { checkpoint(); regenerate(o); refresh(); } }, 'Re-create stitches now')));
    }
    if (isDigitised(o)) rows.push(...letteringEditor(o, apply, begin));
    else rows.push(...stitchEditor(o.stitch, apply, begin, rerender, { fill: canFill(o), autoAngle: () => satinAngle(o) }));
  }
  if (o.kind === 'path') {
    rows.push(check('Smooth curves', o.smooth, (v) => { checkpoint(); o.smooth = v; regenerate(o); refresh(); }, 'Round the corners into flowing curves.'));
    if (o.paths.length === 1) rows.push(check('Closed shape', o.paths[0].closed, (v) => { checkpoint(); o.paths[0].closed = v; regenerate(o); refresh(); }));
  }
  rows.push(...transformRows([o]));
  const actions = [
    o.kind === 'text' ? btn('Edit text…', () => openText({ edit: o }), { icon: 'text' }) : null,
    btn('Edit stitches', () => T.setTool('stitch'), { icon: 'stitch', title: 'Move, add or delete individual stitches' }),
    o.kind === 'path' ? btn('Reshape', () => T.setTool('node'), { icon: 'node' }) : null,
    o.kind === 'text' && !o.cols ? btn('Convert to shape', () => { checkpoint(); const i = S.design.objects.indexOf(o); S.design.objects[i] = textToPath(o); refresh(); }, { title: 'Turn the letters into plain shapes so their outlines can be reshaped' }) : null,
    o.kind !== 'stitches' && o.stitch.type === 'fill' ? btn('Add outline', () => addOutline(o), { title: 'Add a matching outline on top of this fill' }) : null,
    o.kind === 'stitches' && objectRuns(o).length > 1 ? btn('Break apart', () => breakApart(o), { title: 'Split into separate parts wherever the thread jumps' }) : null,
    btn('Duplicate', () => T.duplicateSelection(), { icon: 'copy' }),
    btn('Centre in hoop', () => centreInHoop([o]), { icon: 'center' }),
    btn('Delete', () => T.deleteSelection(), { icon: 'trash', cls: 'danger' }),
  ];
  return h('div', { class: 'panel' },
    h('h3', null, o.kind === 'text' ? 'Lettering' : o.kind === 'stitches' ? 'Stitches' : 'Shape', h('span', { class: 'h-actions', style: { color: 'var(--muted)', fontSize: '12px' } }, `${o.stitches.length.toLocaleString()} stitches`)),
    rows, h('div', { class: 'btn-row' }, actions));
}

function multiPanel(objs) {
  const shapes = objs.filter((o) => o.kind !== 'stitches' && !isDigitised(o));
  const fillable = shapes.filter(canFill);
  const keys = new Set(shapes.map((o) => typeKey(o.stitch)));
  const now = keys.size === 1 ? [...keys][0] : null;
  const segOf = (list, targets) => h('div', { class: 'seg' }, list.map(([k, label, title]) =>
    h('button', {
      class: k === now ? 'on' : '', title,
      onclick: () => { checkpoint(); for (const o of targets) { setType(o.stitch, k, () => satinAngle(o)); regenerate(o); } refresh(); },
    }, label)));
  return h('div', { class: 'panel' },
    h('h3', null, `${objs.length} parts selected`),
    colorRow('Thread', objs[0].color, (c) => { checkpoint(); for (const o of objs) o.color = c; S.color = c; refresh(); }),
    fillable.length ? h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Fill with'), h('div', { class: 'grow' }, segOf(FILL_TYPES, fillable))) : null,
    shapes.length ? h('div', { class: 'row' }, h('span', { class: 'lbl' }, fillable.length ? 'Or outline' : 'Stitch type'), h('div', { class: 'grow' }, segOf(LINE_TYPES, shapes))) : null,
    shapes.length ? h('p', { class: 'type-hint' }, fillable.length && fillable.length < shapes.length ? 'Fill types only change the closed shapes in the selection.' : 'Changes every selected part.') : null,
    transformRows(objs),
    h('div', { class: 'btn-row' },
      btn('Duplicate', () => T.duplicateSelection(), { icon: 'copy' }),
      btn('Centre in hoop', () => centreInHoop(objs), { icon: 'center' }),
      btn('Delete', () => T.deleteSelection(), { icon: 'trash', cls: 'danger' })));
}

function addOutline(o) {
  checkpoint();
  const c = cloneObject(o);
  c.name = `${o.name} outline`;
  c.stitch = { ...DEFAULTS.satin, width: 20 };
  c.color = 20;
  c.edited = false;
  regenerate(c);
  S.design.objects.splice(S.design.objects.indexOf(o) + 1, 0, c);
  setSelection([c.id]);
  refresh();
}

function breakApart(o) {
  checkpoint();
  const parts = objectRuns(o).filter((r) => r.length >= 2).map((r, i) =>
    makeStitches({ name: `${o.name} · ${i + 1}`, color: o.color, stitches: r.map((s) => ({ x: s.x, y: s.y })) }));
  if (parts.length < 2) return;
  S.design.objects.splice(S.design.objects.indexOf(o), 1, ...parts);
  setSelection(parts.map((p) => p.id));
  refresh();
}

export function centreInHoop(objs) {
  let bb = null;
  for (const o of objs) { const b = objectBBox(o); if (b) bb = bb ? { x0: Math.min(bb.x0, b.x0), y0: Math.min(bb.y0, b.y0), x1: Math.max(bb.x1, b.x1), y1: Math.max(bb.y1, b.y1) } : { ...b }; }
  if (!bb) return;
  checkpoint();
  const m = translateM(-(bb.x0 + bb.x1) / 2, -(bb.y0 + bb.y1) / 2);
  for (const o of objs) transformObject(o, m);
  refresh();
}

function stitchPanel(o) {
  const n = o.stitches.length;
  const sel = [...S.stitchSel].sort((a, b) => a - b);
  const one = sel.length === 1 ? sel[0] : -1;
  const rows = [];
  if (one >= 0) {
    const s = o.stitches[one];
    const prev = one > 0 && !s.j ? o.stitches[one - 1] : null;
    const num = (axis) => {
      const inp = h('input', { type: 'number', step: 0.1, value: (s[axis] / 10).toFixed(2), inputMode: 'decimal' });
      inp.addEventListener('change', () => T.setStitchXY(axis, parseFloat(inp.value) * 10));
      return h('div', { class: 'unit grow', 'data-unit': axis.toUpperCase() }, inp);
    };
    rows.push(
      h('dl', { class: 'kv' },
        h('dt', null, 'Stitch'), h('dd', null, `${one + 1} of ${n}${s.j ? '  (after a jump)' : ''}`),
        h('dt', null, 'Length'), h('dd', null, prev ? `${mm(Math.hypot(s.x - prev.x, s.y - prev.y), 2)} mm` : '—')),
      h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Position'), num('x'), num('y')));
  } else {
    rows.push(h('dl', { class: 'kv' }, h('dt', null, 'Stitches'), h('dd', null, n.toLocaleString()), h('dt', null, 'Selected'), h('dd', null, sel.length ? sel.length.toLocaleString() : 'none')));
  }
  return h('div', { class: 'panel' },
    h('h3', null, 'Edit stitches', h('span', { class: 'h-actions' },
      h('button', { class: 'btn small icon', title: 'Previous stitch  ( [ )', onclick: () => T.stepStitch(-1) }, '‹'),
      h('button', { class: 'btn small icon', title: 'Next stitch  ( ] )', onclick: () => T.stepStitch(1) }, '›'))),
    rows,
    h('div', { class: 'btn-row' },
      btn('Add after', () => T.insertStitchAfter(), { icon: 'plus', disabled: one < 0, title: 'Insert a stitch after the selected one  ( I )' }),
      btn('Delete', () => T.deleteSelection(), { icon: 'trash', cls: 'danger', disabled: !sel.length, title: 'Delete selected stitches  ( Delete )' }),
      btn(one >= 0 && o.stitches[one].j ? 'Remove jump' : 'Jump here', () => T.toggleJump(), { disabled: !sel.length || (one === 0), title: 'Lift the needle and trim before this stitch instead of sewing to it  ( J )' }),
      btn('Split part here', () => T.splitAtStitch(), { icon: 'split', disabled: one < 1, title: 'Cut this part in two at the selected stitch' }),
      h('button', { class: `btn outline small ${S.appendMode ? 'on' : ''}`, onclick: () => T.toggleAppend(), title: 'Click on the canvas to add new stitches after the last one' }, icon('manual'), S.appendMode ? 'Adding stitches…' : 'Add stitches at end'),
      btn('Select all', () => T.selectAll())),
    o.kind !== 'stitches' && o.edited
      ? h('div', { class: 'callout' }, 'Hand-edited. Your stitch changes are kept until you change this part’s shape or stitch settings. ',
        h('button', { class: 'btn outline small', style: { marginTop: '6px' }, onclick: () => { checkpoint(); regenerate(o); S.stitchSel = new Set(); refresh(); } }, 'Discard edits'))
      : null,
    h('p', { class: 'note' }, 'Drag a point to move it. Arrow keys nudge by 0.1 mm (Shift = 1 mm). ', h('kbd', null, '['), ' ', h('kbd', null, ']'), ' step through stitches. Green = first stitch, red = last.'));
}

function nodePanel(o) {
  if (o.kind !== 'path') {
    return h('div', { class: 'panel' }, h('h3', null, 'Reshape'),
      h('p', { class: 'note' }, isDigitised(o) ? 'Lettering in an embroidery font is made of stitch columns, not outlines. Use “Edit text…” to change it, or the Stitches tool to move single stitches.'
        : o.kind === 'text' ? 'Lettering keeps its letter shapes. Convert it to a shape to move its outline points.' : 'This part is plain stitches (imported or hand-placed). Use the Stitches tool to edit it.'),
      h('div', { class: 'btn-row' },
        o.kind === 'text' && !o.cols ? btn('Convert to shape', () => { checkpoint(); const i = S.design.objects.indexOf(o); S.design.objects[i] = textToPath(o); refresh(); }) : null,
        btn('Edit stitches', () => T.setTool('stitch'), { icon: 'stitch' })));
  }
  return h('div', { class: 'panel' }, h('h3', null, 'Reshape'),
    check('Smooth curves', o.smooth, (v) => { checkpoint(); o.smooth = v; regenerate(o); refresh(); }),
    o.paths.length === 1 ? check('Closed shape', o.paths[0].closed, (v) => { checkpoint(); o.paths[0].closed = v; regenerate(o); refresh(); }) : null,
    h('div', { class: 'btn-row' }, btn('Delete point', () => T.deleteSelection(), { icon: 'trash', disabled: !S.nodeSel })),
    h('p', { class: 'note' }, 'Drag the square points. Double-click the outline to add a point; double-click a point to remove it.'));
}

function designPanel() {
  const d = S.design;
  const st = designStats(d);
  const g = geom();
  const name = h('input', { type: 'text', value: d.name, maxLength: 40 });
  name.addEventListener('change', () => { d.name = name.value.trim() || 'My design'; scheduleSave(); refresh(); });
  const hoop = h('select', { class: 'select', style: { maxWidth: 'none', width: '100%' } }, HOOPS.map((hp) => h('option', { value: hp.id, selected: hp.id === d.hoop }, hp.short)));
  hoop.addEventListener('change', () => { checkpoint(); d.hoop = hoop.value; fitView(); refresh(); });
  const fabric = h('input', { type: 'color', value: S.fabric, style: { width: '44px', height: '28px', padding: 0, border: '1px solid var(--line)', borderRadius: '6px' } });
  fabric.addEventListener('input', () => { S.fabric = fabric.value; scheduleSave(); refresh({ panels: false }); });
  const bd = d.backdrop;
  const turn = turnOf(d.turn);
  // a long hoop: upright or lying on its side (keeps the machine side on the nearer of its two places)
  const viewSeg = g.hoop.multi ? h('div', { class: 'seg' },
    [[0, 'Portrait', 'The hoop stands upright, the way it sits on the machine'], [1, 'Landscape', 'The hoop lies on its side, for designs that are wider than they are tall']].map(([v, label, title]) =>
      h('button', { class: turn % 2 === v ? 'on' : '', title, onclick: () => turnHoop(turn % 2 === v ? turn : turn ^ 1) }, label))) : null;
  // where the side that clips onto the machine is on screen
  const sideSeg = h('div', { class: 'seg' },
    [[0, 'Left', 'The hoop as it sits on the machine'], [1, 'Top', 'The hoop turned a quarter turn: its top end is on the right'], [2, 'Right', 'The hoop upside down: its top end is at the bottom'], [3, 'Bottom', 'The hoop turned the other way: its top end is on the left']].map(([v, label, title]) =>
      h('button', { class: turn === v ? 'on' : '', title, onclick: () => turnHoop(v) }, label)));
  const turnHint = [null,
    'The hoop is lying on its side: the side that clips onto the machine is at the top, and its top end is on the right.',
    'The hoop is upside down: the side that clips onto the machine is on the right, and its top end is at the bottom.',
    'The hoop is lying on its side: the side that clips onto the machine is at the bottom, and its top end is on the left.'][turn];
  return [
    h('div', { class: 'panel' }, h('h3', null, 'Design'),
      h('div', { class: 'row' }, h('label', null, 'Name'), name),
      h('div', { class: 'row' }, h('label', null, 'Hoop'), h('div', { class: 'grow' }, hoop)),
      viewSeg ? h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Hoop view'), h('div', { class: 'grow' }, viewSeg)) : null,
      h('div', { class: 'row', title: 'Which side of the screen the hoop’s machine side is on. Pick the way the hoop goes onto what you are making.' }, h('span', { class: 'lbl' }, 'Machine side'), h('div', { class: 'grow' }, sideSeg)),
      turnHint ? h('p', { class: 'type-hint' }, turnHint, ' Draw your design the right way up; the PES files are turned to match the machine when you export.') : null,
      d.objects.length ? h('div', { class: 'btn-row' }, btn('Turn the design a quarter turn', () => turnDesign(1), { icon: 'rotate', title: 'Turn everything a quarter turn clockwise about the middle of the hoop. The hoop stays as it is.' })) : null,
      h('dl', { class: 'kv', style: { marginTop: '10px' } },
        h('dt', null, 'Stitch area'), h('dd', null, `${mm(g.area.x1 - g.area.x0, 0)} × ${mm(g.area.y1 - g.area.y0, 0)} mm`),
        h('dt', null, 'Design size'), h('dd', null, st.bbox ? `${mm(st.width)} × ${mm(st.height)} mm` : '—'),
        h('dt', null, 'Stitches'), h('dd', null, st.stitches.toLocaleString()),
        h('dt', null, 'Thread stops'), h('dd', null, st.colorStops)),
      h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Fabric colour'), fabric, h('span', { class: 'note', style: { margin: 0 } }, 'preview only'))),
    bd ? h('div', { class: 'panel' }, h('h3', null, 'Tracing picture'),
      slider({ label: 'See-through', value: (bd.opacity ?? 0.5) * 100, min: 5, max: 100, step: 5, unit: '%', scale: 1, onInput: (v) => { bd.opacity = v / 100; } }),
      slider({ label: 'Width', value: bd.w, min: 10, max: 400, step: 1, onInput: (v) => { const k = v / bd.w; bd.w = v; bd.h *= k; } }),
      check('Show', S.show.backdrop, (v) => { S.show.backdrop = v; refresh(); }),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary small', onclick: () => traceDialog({ src: bd.src, place: bd }), title: 'Turn this picture into stitches automatically' }, icon('image'), 'Auto-trace…'),
        btn('Remove picture', () => { checkpoint(); d.backdrop = null; refresh(); }, { icon: 'trash' })),
      h('p', { class: 'note' }, 'The picture itself is not stitched. Auto-trace turns it into stitches, or draw over it by hand.')) : null,
    !d.objects.length ? h('div', { class: 'panel' }, h('h3', null, 'Getting started'),
      h('p', { class: 'note' }, 'Pick a drawing tool on the left (Line, Fill, Box, Oval, Text…) and draw inside the hoop, or use Import to open a PES, DST or SVG file.'),
      h('p', { class: 'note' }, 'The grey bar marked “Machine side” is the side of the hoop that clips onto the machine.'),
      g.hoop.multi ? h('p', { class: 'note' }, 'The coloured brackets beside the hoop show the three positions of the multi-position hoop. When you export, the design is split into one PES file per position.') : null) : null,
  ];
}

function listPanel() {
  const objs = S.design.objects;
  const move = (dir) => {
    const ids = S.sel.slice();
    if (!ids.length) return;
    checkpoint();
    const arr = objs.slice();
    const order = dir < 0 ? arr.map((_, i) => i) : arr.map((_, i) => i).reverse();
    for (const i of order) {
      const j = i + dir;
      if (!ids.includes(arr[i].id) || j < 0 || j >= arr.length || ids.includes(arr[j].id)) continue;
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    S.design.objects = arr;
    refresh();
  };
  const items = objs.map((o, i) => {
    const sw = h('button', { class: 'swatch sm', style: { background: threadHex(o.color) }, title: threadName(o.color) });
    sw.addEventListener('click', (e) => { e.stopPropagation(); pickColor(sw, o.color, (c) => { checkpoint(); o.color = c; refresh(); }); });
    return h('li', {
      class: `${S.sel.includes(o.id) ? 'sel' : ''} ${o.visible ? '' : 'hiddenobj'}`,
      onclick: (e) => {
        if (e.shiftKey || e.metaKey || e.ctrlKey) setSelection(S.sel.includes(o.id) ? S.sel.filter((x) => x !== o.id) : [...S.sel, o.id]);
        else setSelection([o.id]);
        if (!['select', 'stitch', 'node'].includes(S.tool)) T.setTool('select');
        refresh();
      },
    },
      h('span', { class: 'num' }, i + 1), sw,
      h('span', { class: 'nm', title: o.name }, o.name),
      o.edited ? h('span', { class: 'badge', title: 'Stitches edited by hand' }, 'edited') : null,
      h('span', { class: 'ct' }, o.stitches.length.toLocaleString()),
      h('button', { class: 'eye', title: o.visible ? 'Hide (hidden parts are not exported)' : 'Show', onclick: (e) => { e.stopPropagation(); checkpoint(); o.visible = !o.visible; refresh(); } }, icon(o.visible ? 'eye' : 'eyeoff')));
  });
  return h('div', { class: 'panel' },
    h('h3', null, 'Sew order',
      h('span', { class: 'h-actions' },
        h('button', { class: 'btn small icon', title: 'Sew earlier', disabled: !S.sel.length || null, onclick: () => move(-1) }, icon('up')),
        h('button', { class: 'btn small icon', title: 'Sew later', disabled: !S.sel.length || null, onclick: () => move(1) }, icon('down')),
        h('button', { class: 'btn small icon', title: 'Duplicate', disabled: !S.sel.length || null, onclick: () => T.duplicateSelection() }, icon('copy')),
        h('button', { class: 'btn small icon', title: 'Delete', disabled: !S.sel.length || null, onclick: () => T.deleteSelection() }, icon('trash')))),
    objs.length > 1 ? h('div', { class: 'btn-row', style: { margin: '0 0 8px' } },
      btn('Optimize sewing order', optimizeOrder, { icon: 'route', title: 'Put the parts in an order with fewer thread changes and shorter jumps to trim. Nothing moves; colours that lie on top of each other keep their order.' })) : null,
    objs.length ? h('ol', { class: 'olist' }, items) : h('div', { class: 'empty' }, 'Nothing here yet. Parts are sewn from the top of this list to the bottom.'));
}

export function renderSide() {
  const side = document.getElementById('side');
  const scroller = side.querySelector('.side-scroll');
  const top = scroller ? scroller.scrollTop : 0;
  const o = single();
  const sel = selected();
  const parts = [];
  if (S.tool === 'stitch' && o) parts.push(stitchPanel(o));
  else if (S.tool === 'node' && o) parts.push(nodePanel(o));
  else {
    if (T.DRAW_TOOLS.includes(S.tool)) parts.push(toolPanel());
    if (o) parts.push(objectPanel(o));
    else if (sel.length > 1) parts.push(multiPanel(sel));
    else if (!T.DRAW_TOOLS.includes(S.tool)) parts.push(...designPanel());
  }
  parts.push(listPanel());
  const fresh = h('div', { class: 'side-scroll' }, parts);
  side.replaceChildren(fresh);
  fresh.scrollTop = top;
}
