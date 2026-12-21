// Auto-trace: turn a picture into stitched parts.

import { S, checkpoint, refresh, setSelection } from './store.js';
import { h, modal, toast } from './dom.js';
import { geom } from './render.js';
import { setTool } from './tools.js';
import { traceImage } from '../core/trace.js';
import { objectsFromTrace } from '../core/tracedesign.js';
import { nearestThread, threadHex, threadName } from '../core/threads.js';

// choices are remembered while the app is open
const last = { mode: 'auto', fill: 'auto', line: 'auto', keep: false };

const loadImage = (src) => new Promise((resolve, reject) => {
  const im = new Image();
  im.onload = () => resolve(im);
  im.onerror = () => reject(new Error('This picture could not be opened.'));
  im.src = src;
});

// The picture at a size the tracer likes: big pictures are shrunk (speed), tiny ones enlarged (thin lines survive).
function workingPixels(img) {
  const long = Math.max(img.naturalWidth, img.naturalHeight);
  const k = long > 900 ? 900 / long : long < 450 ? Math.min(4, 900 / long) : 1;
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(img.naturalWidth * k));
  cv.height = Math.max(1, Math.round(img.naturalHeight * k));
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.drawImage(img, 0, 0, cv.width, cv.height);
  return c.getImageData(0, 0, cv.width, cv.height);
}

const seg = (options, get, set) => {
  const el = h('div', { class: 'seg' });
  const draw = () => el.replaceChildren(...options.map(([k, label, title]) => h('button', { class: get() === k ? 'on' : '', title: title || null, onclick: () => { if (get() !== k) { set(k); draw(); } } }, label)));
  draw();
  return el;
};

// src:   the picture (data URL)
// name:  file name without extension, used to name an empty design
// place: { x, y, w, h } where the picture already sits in the design (tracing the picture on the canvas), else null
// guide: backdrop to add when the person prefers to trace by hand
export async function traceDialog({ src, name = '', place = null, guide = null }) {
  let img, pixels;
  try {
    img = await loadImage(src);
    pixels = workingPixels(img);
  } catch (e) {
    toast(e && e.message ? e.message : 'This picture could not be opened.', 'bad');
    return;
  }
  const g = geom();
  const aw = (g.area.x1 - g.area.x0) * 0.9, ah = (g.area.y1 - g.area.y0) * 0.9;
  const fitW = Math.min(aw, (ah * pixels.width) / pixels.height);
  const st = {
    colors: 0, mode: last.mode, fill: last.fill, line: last.line, keep: last.keep,
    widthMm: Math.round(place ? place.w : fitW) / 10,
    detail: 1, lineMax: 2, background: true, skip: new Set(), view: 'traced',
  };
  let res = null, timer = null, busy = false;

  const cv = h('canvas', { class: 'trace-preview' });
  const status = h('div', { class: 'trace-status' }, 'Tracing…');
  const info = h('div', { class: 'callout info' });
  const chips = h('div', { class: 'trace-chips' });
  const sizeNote = h('span', { class: 'note', style: { margin: 0 } });
  const fillRow = h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Fill shapes with'), h('div', { class: 'grow' },
    seg([['auto', 'Auto', 'Satin for narrow shapes, fill stitch for bigger ones'], ['fill', 'Fill stitch', 'Rows of short stitches. Best for bigger areas.'], ['satin', 'Satin', 'Long glossy stitches from edge to edge. Best for narrow shapes.']], () => st.fill, (v) => { st.fill = v; })));
  const lineRow = h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Sew lines as'), h('div', { class: 'grow' },
    seg([['auto', 'Auto', 'Triple stitch for thin lines, satin for thick ones'], ['run', 'Line', 'A single line of stitches'], ['bean', 'Triple', 'Every stitch sewn three times: a bold line'], ['satin', 'Satin', 'A zigzag column']], () => st.line, (v) => { st.line = v; })));

  const draw = () => {
    const r = Math.min(3, window.devicePixelRatio || 1);
    // the preview is only as tall as the picture needs, so the choices below stay in view on a phone
    const cw = cv.clientWidth || 480;
    const ch = Math.round(Math.max(110, Math.min(300, window.innerHeight * 0.36, ((cw - 16) * pixels.height) / pixels.width + 16)));
    cv.style.height = `${ch}px`;
    cv.width = cw * r; cv.height = ch * r;
    const c = cv.getContext('2d');
    c.setTransform(r, 0, 0, r, 0, 0);
    c.clearRect(0, 0, cw, ch);
    const k = Math.min((cw - 16) / pixels.width, (ch - 16) / pixels.height);
    const ox = (cw - pixels.width * k) / 2, oy = (ch - pixels.height * k) / 2;
    if (st.view === 'picture' || !res) {
      c.imageSmoothingQuality = 'high';
      c.drawImage(img, ox, oy, pixels.width * k, pixels.height * k);
      return;
    }
    c.translate(ox, oy);
    c.scale(k, k);
    c.lineJoin = c.lineCap = 'round';
    const colour = (ci) => threadHex(nearestThread(...res.palette[ci].rgb));
    for (const it of res.items) {
      if (it.kind !== 'area') continue;
      c.beginPath();
      for (const ring of it.rings) { ring.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.closePath(); }
      c.fillStyle = colour(it.color);
      c.fill('nonzero');
    }
    for (const it of res.items) {
      if (it.kind !== 'line') continue;
      c.beginPath();
      for (const ch2 of it.chains) { ch2.pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); if (ch2.closed) c.closePath(); }
      c.strokeStyle = colour(it.color);
      c.lineWidth = Math.max(1.4 / k, it.width || 0);
      c.stroke();
    }
  };

  const describe = () => {
    const hmm = (st.widthMm * pixels.height) / pixels.width;
    sizeNote.textContent = `× ${hmm.toFixed(1)} mm tall`;
    if (!res) { info.className = 'callout bad'; info.textContent = 'This picture could not be traced.'; chips.replaceChildren(); return; }
    const areas = res.items.filter((i) => i.kind === 'area').length, lines = res.items.length - areas;
    const used = new Set(res.items.map((i) => i.color));
    chips.replaceChildren(...res.palette.map((p, i) => {
      const t = nearestThread(...p.rgb), off = st.skip.has(i);
      return h('button', { class: `trace-chip ${off ? 'off' : ''}`, title: off ? 'Left out. Tap to stitch this colour.' : 'Tap to leave this colour out', onclick: () => { if (off) st.skip.delete(i); else st.skip.add(i); schedule(); } },
        h('span', { class: 'swatch sm', style: { background: threadHex(t) } }), threadName(t));
    }));
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (!res.items.length) {
      info.className = 'callout';
      info.textContent = res.palette.length ? 'Nothing left to stitch. Tap a colour below to put it back, or make the picture bigger.' : 'No shapes found. The picture may be blank, or everything in it is the background colour.';
      return;
    }
    const bits = [];
    if (lines) bits.push(plural(lines, 'line drawing part'));
    if (areas) bits.push(plural(areas, 'solid shape'));
    info.className = 'callout info';
    info.textContent = `Found ${bits.join(' and ')} in ${plural(used.size, 'thread colour')}.`
      + (used.size >= 6 && !st.colors ? ' Pictures with many shades (photos) do not trace well: try fewer colours.' : '')
      + (res.items.length > 120 ? ' That is a lot of small pieces: try “Coarse” under Fine-tuning.' : '');
  };

  const run = () => {
    busy = true;
    const pxPerMm = pixels.width / st.widthMm;
    try {
      res = traceImage(pixels, { colors: st.colors, background: st.background ? 'auto' : 'none', mode: st.mode, pxPerMm, lineMax: st.lineMax, minArea: [0.15, 0.5, 1.5][st.detail], skip: [...st.skip] });
    } catch { res = null; }
    busy = false;
    status.hidden = true;
    fillRow.hidden = st.mode === 'lines';
    lineRow.hidden = st.mode === 'shapes';
    addBtn.disabled = !res || !res.items.length;
    draw();
    describe();
  };
  function schedule() {
    status.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(run, 80);
  }

  const colourSel = h('select', { class: 'select', style: { width: '100%', maxWidth: 'none' } },
    h('option', { value: 0 }, 'Automatic'), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => h('option', { value: n }, `${n} colour${n === 1 ? '' : 's'}`)));
  colourSel.addEventListener('change', () => { st.colors = parseInt(colourSel.value, 10) || 0; st.skip = new Set(); schedule(); });
  const width = h('input', { type: 'number', min: 5, max: 400, step: 0.5, value: st.widthMm.toFixed(1), inputMode: 'decimal' });
  width.addEventListener('change', () => {
    const v = parseFloat(width.value);
    st.widthMm = Number.isFinite(v) ? Math.max(5, Math.min(400, v)) : st.widthMm;
    width.value = st.widthMm.toFixed(1);
    schedule();
  });
  const lineMax = h('input', { type: 'number', min: 0.3, max: 6, step: 0.1, value: st.lineMax.toFixed(1), inputMode: 'decimal' });
  lineMax.addEventListener('change', () => {
    const v = parseFloat(lineMax.value);
    st.lineMax = Number.isFinite(v) ? Math.max(0.3, Math.min(6, v)) : st.lineMax;
    lineMax.value = st.lineMax.toFixed(1);
    schedule();
  });
  const check = (label, small, get, set) => {
    const box = h('input', { type: 'checkbox', checked: get() });
    box.addEventListener('change', () => set(box.checked));
    return h('label', { class: 'opt' }, box, h('span', null, label, small ? h('small', null, small) : null));
  };

  const body = h('div', null,
    h('div', { class: 'trace-stage', style: { background: S.fabric } }, cv, status),
    h('div', { class: 'trace-view' }, seg([['traced', 'Traced'], ['picture', 'Picture']], () => st.view, (v) => { st.view = v; draw(); })),
    info,
    h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Thread colours'), h('div', { class: 'grow' }, colourSel)),
    chips,
    h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Turn it into'), h('div', { class: 'grow' },
      seg([['auto', 'Auto', 'Thin strokes become stitched lines, solid areas are filled'], ['lines', 'Outlines', 'Only lines: thin strokes, and the edges of solid shapes'], ['shapes', 'Filled shapes', 'Everything is filled in, even thin strokes']], () => st.mode, (v) => { st.mode = v; schedule(); }))),
    fillRow, lineRow,
    h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Width'), h('div', { class: 'unit', 'data-unit': 'mm', style: { flex: '0 0 96px' } }, width), sizeNote),
    h('details', { class: 'adv' }, h('summary', null, 'Fine-tuning'),
      h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Small details'), h('div', { class: 'grow' },
        seg([[0, 'Keep', 'Keep even tiny specks'], [1, 'Normal'], [2, 'Coarse', 'Ignore small bits, for a cleaner result']], () => st.detail, (v) => { st.detail = v; schedule(); }))),
      h('div', { class: 'row', title: 'Strokes thinner than this are sewn as lines; anything thicker is a shape to fill.' }, h('span', { class: 'lbl' }, 'Lines up to'), h('div', { class: 'unit', 'data-unit': 'mm', style: { flex: '0 0 96px' } }, lineMax), h('span', { class: 'note', style: { margin: 0 } }, 'wide')),
      check('Leave out the background colour', 'For pictures without a see-through background, the colour around the edge is not stitched.', () => st.background, (v) => { st.background = v; st.skip = new Set(); schedule(); }),
      check('Keep the picture behind the stitches', 'Handy for comparing. Hide or remove it later in the panel.', () => st.keep, (v) => { st.keep = v; })),
    h('p', { class: 'note' }, 'Works best with simple pictures: clip art, logos and line drawings. After tracing, tap any part to change its stitch type or colour.'));

  const addBtn = h('button', { class: 'btn primary', disabled: true, onclick: () => add() }, 'Add to design');
  const foot = [
    guide ? h('button', { class: 'btn outline', title: 'Show the picture under the design and draw over it yourself', onclick: () => { dlg.close(); checkpoint(); S.design.backdrop = guide; S.show.backdrop = true; setSelection([]); refresh(); toast('Picture added as a guide. Draw over it with the Line and Fill tools.'); } }, 'Trace by hand instead') : null,
    addBtn,
  ].filter(Boolean);
  const dlg = modal({ title: 'Trace a picture', body, foot, onClose: () => clearTimeout(timer) });

  function add() {
    if (busy || !res || !res.items.length) return;
    addBtn.disabled = true;
    addBtn.textContent = 'Making stitches…';
    setTimeout(() => {
      const w = st.widthMm * 10, hgt = (w * pixels.height) / pixels.width;
      const x = place ? place.x : 0, y = place ? place.y : 0;
      let objs = [];
      try { objs = objectsFromTrace(res, { place: { x, y, w }, fill: st.fill, line: st.line }); } catch { objs = []; }
      if (!objs.length) { addBtn.disabled = false; addBtn.textContent = 'Add to design'; toast('No stitches could be made from this picture.', 'bad'); return; }
      Object.assign(last, { mode: st.mode, fill: st.fill, line: st.line, keep: st.keep });
      checkpoint();
      if (!S.design.objects.length && name) S.design.name = name.slice(0, 40);
      S.design.objects.push(...objs);
      if (st.keep) { S.design.backdrop = { src, x, y, w, h: hgt, opacity: 0.35 }; S.show.backdrop = true; }
      else if (place) S.design.backdrop = null;
      setSelection(objs.map((o) => o.id));
      setTool('select');
      dlg.close();
      refresh();
      const n = objs.reduce((s, o) => s + o.stitches.length, 0);
      toast(`Traced into ${objs.length} part${objs.length === 1 ? '' : 's'} (${n.toLocaleString()} stitches). Tap a part to change its stitch type.`);
    }, 30);
  }

  requestAnimationFrame(run);
}
