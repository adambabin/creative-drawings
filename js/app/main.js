// Split Stitch Studio: boot, top bar, tool bar, status bar, keyboard and the stitch-out preview.

import { S, onRefresh, refresh, checkpoint, undo, redo, canUndo, canRedo, setDesign, loadSaved, saveNow, scheduleSave, hasSeenWelcome, setSelection } from './store.js';
import { h, icon, popover, closePopover, toast, mm } from './dom.js';
import { initView, resize, resized, draw, fitView, isFitted, zoomAt, viewSize, geom, outOfHoop } from './render.js';
import * as T from './tools.js';
import { renderSide, setOpenText, turnHoop, optimizeOrder } from './panels.js';
import { textDialog, exportDialog, helpDialog, welcomeDialog, loadExample } from './dialogs.js';
import { pickFile, importFile, saveProject, initDrop } from './io.js';
import { machineRuns } from './exporting.js';
import { newDesign, designStats } from '../core/model.js';
import { splitRuns } from '../core/split.js';
import { HOOPS, turnOf } from '../core/hoops.js';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const IMPORT_TYPES = '.pes,.pec,.dst,.svg,.png,.jpg,.jpeg,.gif,.webp,.bmp,image/*';

// ---------------------------------------------------------------- top bar
const el = {};

function menu(anchor, items) {
  popover(anchor, items.map((it) => (it === '-' ? h('hr') : h('button', { onclick: () => { closePopover(); it.run(); } }, it.icon ? icon(it.icon) : h('span', { style: { width: '17px' } }), it.label))), 'menu');
}

function newDesignCmd() {
  if (S.design.objects.length && !window.confirm('Start a new design? The current one will be cleared (save it first if you want to keep it).')) return;
  const d = newDesign();
  d.hoop = S.design.hoop;
  d.turn = S.design.turn;
  setDesign(d);
  fitView();
  refresh();
}

function fileMenu(anchor) {
  menu(anchor, [
    { label: 'New design', icon: 'file', run: newDesignCmd },
    { label: 'Open project…', icon: 'open', run: async () => importFile(await pickFile('.json,application/json')) },
    { label: 'Save project', icon: 'save', run: saveProject },
    '-',
    { label: 'Import PES, DST or SVG…', icon: 'import', run: async () => importFile(await pickFile(IMPORT_TYPES)) },
    { label: 'Trace a picture…', icon: 'image', run: async () => importFile(await pickFile('image/*')) },
    '-',
    { label: 'Export for the machine…', icon: 'export', run: exportDialog },
    '-',
    { label: 'Open the example design', icon: 'layers', run: () => { if (!S.design.objects.length || window.confirm('Replace the current design with the example?')) loadExample(); } },
    { label: 'Help', icon: 'help', run: helpDialog },
  ]);
}

function viewMenu(anchor) {
  const toggle = (key, label) => ({ label: `${S.show[key] ? '✓  ' : '     '}${label}`, run: () => { S.show[key] = !S.show[key]; scheduleSave(); refresh(); } });
  menu(anchor, [
    toggle('realistic', 'Thread shading'),
    toggle('grid', 'Grid (10 mm)'),
    toggle('jumps', 'Show jumps between parts'),
    toggle('backdrop', 'Tracing picture'),
    '-',
    { label: 'Optimize sewing order', icon: 'route', run: () => optimizeOrder() },
    { label: 'Turn the hoop a quarter turn', icon: 'rotate', run: () => turnHoop(turnOf(S.design.turn) + 1) },
    { label: 'Fit hoop to screen', icon: 'fit', run: () => { fitView(); refresh(); } },
    { label: 'Zoom in', icon: 'plus', run: () => zoomBy(1.4) },
    { label: 'Zoom out', icon: 'minus', run: () => zoomBy(1 / 1.4) },
  ]);
}

function zoomBy(f) {
  const { W, H } = viewSize();
  zoomAt(W / 2, H / 2, f);
  refresh({ panels: false });
  updateStatus();
}

function buildTopbar() {
  const fileBtn = h('button', { class: 'btn', title: 'New, open, save, import' }, icon('file'), h('span', { class: 'lbl-wide' }, 'File'));
  fileBtn.addEventListener('click', () => fileMenu(fileBtn));
  const viewBtn = h('button', { class: 'btn', title: 'View options' }, icon('eye'), h('span', { class: 'lbl-wide' }, 'View'));
  viewBtn.addEventListener('click', () => viewMenu(viewBtn));
  el.undo = h('button', { class: 'btn icon', title: 'Undo  (Ctrl+Z)', 'aria-label': 'Undo', onclick: () => doUndo() }, icon('undo'));
  el.redo = h('button', { class: 'btn icon', title: 'Redo  (Ctrl+Y)', 'aria-label': 'Redo', onclick: () => doRedo() }, icon('redo'));
  el.hoop = h('select', { class: 'select', id: 'hoop-select', title: 'Hoop' }, HOOPS.map((hp) => h('option', { value: hp.id }, hp.short)));
  el.hoop.addEventListener('change', () => { checkpoint(); S.design.hoop = el.hoop.value; fitView(); refresh(); });
  el.sim = h('button', { class: 'btn', title: 'Watch the design sew, stitch by stitch', onclick: () => toggleSim() }, icon('sim'), h('span', { class: 'lbl-wide' }, 'Preview'));
  $('topbar').append(
    h('div', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '' }), h('span', null, 'Split Stitch Studio')),
    h('div', { class: 'tb-group' }, fileBtn, el.undo, el.redo),
    h('div', { class: 'tb-group hoop-pick hide-narrow' }, h('label', { for: 'hoop-select' }, 'Hoop'), el.hoop),
    h('div', { class: 'tb-group' }, viewBtn, el.sim),
    h('div', { class: 'tb-spacer' }),
    h('button', { class: 'btn primary', title: 'Make the PES or DST file(s) for your machine  (Ctrl+E)', onclick: exportDialog }, icon('export'), h('span', null, 'Export', h('span', { class: 'lbl-pes' }, ' PES'))),
    h('button', { class: 'btn icon hide-narrow', title: 'Help', 'aria-label': 'Help', onclick: helpDialog }, icon('help')),
    h('button', { class: 'btn icon side-toggle', title: 'Settings and sew order', 'aria-label': 'Settings and sew order', onclick: () => $('side').classList.toggle('open') }, icon('sliders')));
}

// ---------------------------------------------------------------- tool bar
function buildToolbar() {
  const bar = $('toolbar');
  for (const t of T.TOOLS) {
    if (t.sep) { bar.append(h('div', { class: 'tool-sep' })); continue; }
    bar.append(h('button', { class: 'tool', 'data-tool': t.id, title: `${t.label}  (${t.key.toUpperCase()})\n${t.hint}`, 'aria-label': t.label, onclick: () => pickTool(t.id) }, icon(t.id), h('span', null, t.label)));
  }
}

function pickTool(id) {
  if (S.sim) closeSim();
  T.setTool(id);
  if (id === 'stitch' || id === 'node') {
    if (!S.sel.length && S.design.objects.length === 1) setSelection([S.design.objects[0].id]);
    else if (S.sel.length > 1) setSelection([S.sel[0]]);
    refresh();
  }
}

// ---------------------------------------------------------------- status bar
let splitInfo = null;
let splitTimer = null;

function buildStatus() {
  el.stZoom = h('b');
  el.stSize = h('b');
  el.stCount = h('b');
  el.stStops = h('b');
  el.stHoop = h('span');
  $('status').append(
    h('span', { id: 'st-cursor', class: 'hide-narrow', style: { minWidth: '130px' } }, ''),
    h('span', { class: 'hide-narrow' }, 'Zoom ', el.stZoom),
    h('span', null, 'Size ', el.stSize),
    h('span', null, 'Stitches ', el.stCount),
    h('span', { class: 'hide-narrow' }, 'Thread stops ', el.stStops),
    h('span', { class: 'spacer' }),
    el.stHoop);
}

function computeSplit() {
  splitInfo = null;
  try {
    const { g, runs } = machineRuns(S.design); // split the way the machine sees it, whichever way the hoop is drawn
    if (runs.length && g.hoop.multi) {
      const res = splitRuns(runs, g.fields, {});
      splitInfo = { n: res.sections.length, problems: res.problems.length, route: res.sections.map((s) => s.field.label).join(' → ') };
    }
  } catch { /* status only */ }
  updateStatus();
}

function updateStatus() {
  const st = designStats(S.design);
  el.stZoom.textContent = `${Math.round(S.view.zoom * 100 / 0.378)}%`;
  el.stSize.textContent = st.bbox ? `${mm(st.width)} × ${mm(st.height)} mm` : '—';
  el.stCount.textContent = st.stitches.toLocaleString();
  el.stStops.textContent = String(st.colorStops);
  const g = geom();
  const out = outOfHoop(g).length;
  el.stHoop.className = '';
  if (!st.stitches) el.stHoop.textContent = g.hoop.short;
  else if (out) { el.stHoop.className = 'st-warn'; el.stHoop.textContent = `${out} part${out === 1 ? '' : 's'} outside the hoop area`; }
  else if (!g.hoop.multi) { el.stHoop.className = 'st-ok'; el.stHoop.textContent = 'Fits the hoop'; }
  else if (splitInfo && !splitInfo.problems) { el.stHoop.className = 'st-ok'; el.stHoop.textContent = splitInfo.n === 1 ? `1 hoop position (${splitInfo.route})` : `${splitInfo.n} hoop positions: ${splitInfo.route}`; }
  else el.stHoop.textContent = g.hoop.short;
}

function updateChrome() {
  for (const b of $('toolbar').querySelectorAll('.tool')) b.classList.toggle('active', b.dataset.tool === S.tool && !S.sim);
  el.undo.disabled = !canUndo();
  el.redo.disabled = !canRedo();
  el.hoop.value = S.design.hoop;
  el.sim.classList.toggle('on', !!S.sim);
  showHint(T.hintText());
  document.title = `${S.design.name} · Split Stitch Studio`;
  updateStatus();
  clearTimeout(splitTimer);
  splitTimer = setTimeout(computeSplit, 350);
}

// The hint bubble shows what the current tool does, then gets out of the way.
let hintTimer = null;
function showHint(text) {
  const el2 = $('hint');
  if (el2.textContent === text) return;
  el2.textContent = text;
  el2.style.opacity = text ? '1' : '0';
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { el2.style.opacity = '0'; }, 7000);
}

// Undo and redo can bring back another hoop, or the hoop the other way round: show all of it again.
function stepHistory(step, none) {
  const before = `${S.design.hoop}/${turnOf(S.design.turn)}`;
  if (!step()) toast(none);
  else if (before !== `${S.design.hoop}/${turnOf(S.design.turn)}`) { fitView(); refresh(); }
  T.updateFloating();
}
function doUndo() { stepHistory(undo, 'Nothing to undo.'); }
function doRedo() { stepHistory(redo, 'Nothing to redo.'); }

// ---------------------------------------------------------------- stitch-out preview (simulator)
let simRaf = 0;
let simPlaying = false;
let simSpeed = 12;
const simTotal = () => S.design.objects.reduce((n, o) => n + (o.visible ? o.stitches.length : 0), 0);

function toggleSim() { if (S.sim) closeSim(); else openSim(); }

function openSim() {
  const total = simTotal();
  if (!total) { toast('Nothing to preview yet.'); return; }
  T.setTool('select');
  setSelection([]);
  S.sim = { pos: 0 };
  const bar = $('simbar');
  const range = h('input', { type: 'range', min: 0, max: total, step: 1, value: 0, 'aria-label': 'Stitch position' });
  const count = h('span', { class: 'sim-count' });
  const play = h('button', { class: 'btn icon', title: 'Play / pause  (Space)' }, icon('pause'));
  const speed = h('select', { class: 'select', title: 'Speed', style: { maxWidth: '96px' } }, [['Slow', 3], ['Normal', 12], ['Fast', 50], ['Very fast', 200]].map(([l, v]) => h('option', { value: v, selected: v === simSpeed }, l)));
  const show = () => { range.value = S.sim.pos; count.textContent = `${Math.floor(S.sim.pos).toLocaleString()} / ${total.toLocaleString()}`; };
  const setPlaying = (on) => { simPlaying = on; play.replaceChildren(icon(on ? 'pause' : 'play')); if (on) tick(); };
  const tick = () => {
    cancelAnimationFrame(simRaf);
    if (!S.sim || !simPlaying) return;
    S.sim.pos = Math.min(total, S.sim.pos + simSpeed);
    show();
    draw();
    if (S.sim.pos >= total) { setPlaying(false); return; }
    simRaf = requestAnimationFrame(tick);
  };
  range.addEventListener('input', () => { S.sim.pos = +range.value; setPlaying(false); show(); draw(); });
  play.addEventListener('click', () => { if (!simPlaying && S.sim.pos >= total) S.sim.pos = 0; setPlaying(!simPlaying); });
  speed.addEventListener('change', () => { simSpeed = +speed.value; });
  const step = (d) => h('button', { class: 'btn icon', title: d < 0 ? 'Back one stitch' : 'Forward one stitch', onclick: () => { setPlaying(false); S.sim.pos = Math.max(0, Math.min(total, Math.floor(S.sim.pos) + d)); show(); draw(); } }, d < 0 ? '‹' : '›');
  bar.replaceChildren(play, step(-1), range, step(1), count, speed, h('button', { class: 'btn icon', title: 'Close preview  (Esc)', onclick: closeSim }, icon('close')));
  bar.hidden = false;
  bar._toggle = () => play.click();
  T.updateFloating();
  refresh();
  setPlaying(true);
}

function closeSim() {
  cancelAnimationFrame(simRaf);
  simPlaying = false;
  S.sim = null;
  $('simbar').hidden = true;
  refresh();
}

// ---------------------------------------------------------------- keyboard
function onKey(e) {
  if ($('modal-root').childElementCount) return;
  const typing = T.isTyping(e);
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;

  if (mod && !e.altKey) {
    if (k === 'z' && !typing) { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (k === 'y' && !typing) { e.preventDefault(); doRedo(); return; }
    if (k === 's') { e.preventDefault(); saveProject(); return; }
    if (k === 'e') { e.preventDefault(); exportDialog(); return; }
    if (k === 'o') { e.preventDefault(); pickFile(`.json,${IMPORT_TYPES}`).then(importFile); return; }
    if (typing) return;
    if (k === 'd') { e.preventDefault(); T.duplicateSelection(); return; }
    if (k === 'a') { e.preventDefault(); T.selectAll(); return; }
    return;
  }
  if (typing) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur();
    return;
  }
  if (S.sim) {
    if (e.key === 'Escape') { closeSim(); e.preventDefault(); }
    else if (e.code === 'Space') { $('simbar')._toggle?.(); e.preventDefault(); }
    return;
  }
  switch (e.key) {
    case 'Escape': T.escape(); e.preventDefault(); return;
    case 'Enter': if (T.enter()) e.preventDefault(); return;
    case 'Delete': T.deleteSelection(); e.preventDefault(); return;
    case 'Backspace': if (!T.backspacePen()) T.deleteSelection(); e.preventDefault(); return;
    case 'ArrowLeft': T.nudge(e.shiftKey ? -10 : -1, 0); e.preventDefault(); return;
    case 'ArrowRight': T.nudge(e.shiftKey ? 10 : 1, 0); e.preventDefault(); return;
    case 'ArrowUp': T.nudge(0, e.shiftKey ? -10 : -1); e.preventDefault(); return;
    case 'ArrowDown': T.nudge(0, e.shiftKey ? 10 : 1); e.preventDefault(); return;
    case '[': T.stepStitch(-1, e.shiftKey); return;
    case ']': T.stepStitch(1, e.shiftKey); return;
    case '{': T.stepStitch(-1, true); return;
    case '}': T.stepStitch(1, true); return;
    case '+': case '=': zoomBy(1.3); return;
    case '-': case '_': zoomBy(1 / 1.3); return;
    case '0': fitView(); refresh(); return;
    case '?': helpDialog(); return;
    default:
  }
  if (e.altKey) return;
  if (S.tool === 'stitch') {
    if (k === 'i') { T.insertStitchAfter(); return; }
    if (k === 'j') { T.toggleJump(); return; }
  }
  const tool = T.TOOLS.find((t) => t.key === k);
  if (tool) pickTool(tool.id);
}

// ---------------------------------------------------------------- boot
function boot() {
  buildTopbar();
  buildToolbar();
  buildStatus();
  initView(canvas);
  T.initTools(canvas);
  T.setTextDialog(textDialog);
  setOpenText(textDialog);
  initDrop();
  loadSaved();

  // one tap back to the whole hoop, shown whenever the view has been zoomed or moved
  el.fit = h('button', { id: 'fit-btn', class: 'btn icon', hidden: true, title: 'Fit hoop to screen  (0)', 'aria-label': 'Fit hoop to screen', onclick: () => { fitView(); refresh(); } }, icon('fit'));
  $('stage').append(el.fit);

  onRefresh((p) => {
    if (p.canvas) draw();
    if (p.panels) { renderSide(); updateChrome(); }
    else el.stZoom.textContent = `${Math.round(S.view.zoom * 100 / 0.378)}%`;
    el.fit.hidden = isFitted() || !!S.sim;
  });

  // keep the hoop in view when the screen changes: a turned phone or tablet, a resized window, or a
  // home-screen web app that reports its real size only after it has started
  const onResize = () => { if (resized()) { draw(); updateStatus(); el.fit.hidden = isFitted() || !!S.sim; } };
  new ResizeObserver(onResize).observe($('stage'));
  for (const ev of ['resize', 'orientationchange', 'pageshow']) window.addEventListener(ev, () => setTimeout(onResize, 60));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);
  window.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', saveNow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
  // close the slide-over panel when the canvas is used on small screens
  canvas.addEventListener('pointerdown', () => $('side').classList.remove('open'));

  resize();
  fitView();
  T.setTool('select');
  refresh();
  if (!hasSeenWelcome()) welcomeDialog();
  window.__studio = { S, refresh };
}

boot();
