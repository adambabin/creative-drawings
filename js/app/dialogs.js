// Dialogs: lettering, export (with multi-position hoop split), help and welcome.

import { S, checkpoint, refresh, setSelection, setDesign, markWelcome, scheduleSave } from './store.js';
import { h, icon, modal, toast, mm } from './dom.js';
import { FONTS, loadFont, layoutText, makeText, updateText, makeStitchText, updateStitchText } from '../core/text.js';
import { STITCH_FONTS, loadStitchFont, layoutStitchText, missingChars, sizeSuits, cutFor } from '../core/stitchfont.js';
import { columnRuns } from '../core/satin.js';
import { stitchPreset, newDesign, makePath } from '../core/model.js';
import { threadHex, threadName } from '../core/threads.js';
import { makeZip } from '../core/zip.js';
import { planExport, guideText, guideNotes, checkNotes, machineSize, threadList, safeName, turnNote, FORMATS } from './exporting.js';
import { drawPreview, fitView, lookAt } from './render.js';
import { download, canShareFiles, shareFiles } from './io.js';
import { setTool } from './tools.js';

// ---------------------------------------------------------------- lettering
const lastText = { fontId: 'caffeine', size: 15, style: 'satin' };
const styleOf = (st) => (st.type === 'fill' ? (st.len >= 60 ? 'satin' : 'tatami') : 'outline');
const styleStitch = (style) => (style === 'satin' ? stitchPreset('satinfill') : style === 'tatami' ? stitchPreset('fill') : stitchPreset('bean'));
const sizesOf = (def) => def.cuts.map((c) => `${fmt1(c.lo)}–${fmt1(c.hi)} mm`).join(' and ');
const fmt1 = (v) => (v >= 20 ? String(Math.round(v)) : String(Math.round(v * 2) / 2));

export function textDialog({ x = 0, y = 0, edit = null } = {}) {
  const scale = edit ? Math.sqrt(Math.abs(edit.m[0] * edit.m[3] - edit.m[1] * edit.m[2])) || 1 : 1;
  const st = {
    text: edit ? edit.text : '',
    fontId: edit ? edit.font : lastText.fontId,
    size: edit ? Math.round(edit.size * scale * 10) / 10 : lastText.size,
    spacing: edit ? Math.round(edit.spacing * scale * 10) / 10 : 0,
    style: edit && !edit.cols ? styleOf(edit.stitch) : lastText.style,
  };
  const color = edit ? edit.color : S.color;
  let seq = 0;

  const area = h('textarea', { placeholder: 'Type your words here', rows: 2, value: st.text, autocapitalize: 'sentences' });
  const opt = (f) => h('option', { value: f.id, selected: f.id === st.fontId }, f.name);
  const fontSel = h('select', { class: 'select' },
    h('optgroup', { label: 'Embroidery fonts (sew best)' }, STITCH_FONTS.map(opt)),
    h('optgroup', { label: 'Outline fonts (filled in)' }, FONTS.map(opt)));
  const size = h('input', { class: 'input', type: 'number', min: 3, max: 120, step: 0.5, value: st.size, inputMode: 'decimal' });
  const spacing = h('input', { class: 'input', type: 'number', min: -3, max: 20, step: 0.1, value: st.spacing, inputMode: 'decimal' });
  const cv = h('canvas', { style: { width: '100%', height: '150px', background: S.fabric, borderRadius: '10px', border: '1px solid var(--line)' } });
  const info = h('p', { class: 'note' });
  const seg = h('div', { class: 'seg' });
  const made = h('p', { class: 'type-hint', style: { margin: 0 } });
  const styleField = h('div', { class: 'field' }, h('span', null, 'Stitch style'), seg, made);
  const styles = [['satin', 'Satin', 'Long glossy stitches across each letter. Best for most lettering.'], ['tatami', 'Fill stitch', 'Rows of shorter stitches. Best for big, bold letters.'], ['outline', 'Outline only', 'Just the outline of each letter, sewn three times.']];
  const drawSeg = () => seg.replaceChildren(...styles.map(([k, label, title]) => h('button', { class: st.style === k ? 'on' : '', title, onclick: () => { st.style = k; drawSeg(); preview(); } }, label)));

  function read() {
    st.text = area.value;
    st.fontId = fontSel.value;
    st.size = Math.max(3, Math.min(120, parseFloat(size.value) || 15));
    st.spacing = Math.max(-3, Math.min(20, parseFloat(spacing.value) || 0));
    const def = STITCH_FONTS.find((f) => f.id === st.fontId);
    seg.style.display = def ? 'none' : '';
    made.style.display = def ? '' : 'none';
    if (def) made.textContent = `Set by the font: ${def.line ? 'a fine line of running stitches' : 'satin columns that follow each stroke'}. Made for letters ${sizesOf(def)} tall.`;
    return def;
  }

  // Lettering in a digitised font: its stitches, for the preview and for the design.
  async function stitched(def) {
    const font = await loadStitchFont(def.id, st.size);
    return { font, cols: layoutStitchText(font, st.text, { size: st.size / scale, spacing: st.spacing / scale }), miss: missingChars(font, st.text) };
  }

  async function preview() {
    const my = ++seq;
    const def = read();
    let glyphs = [], runs = [], miss = [];
    try {
      if (def) {
        const res = st.text.trim() ? await stitched(def) : null;
        if (res) { runs = columnRuns(res.cols, [scale, 0, 0, scale, 0, 0]); miss = res.miss; }
      } else {
        const font = await loadFont(st.fontId);
        glyphs = st.text.trim() ? layoutText(font, st.text, { size: st.size, spacing: st.spacing }) : [];
      }
    } catch { if (my === seq) info.textContent = 'This font could not be loaded. Check your connection and try again.'; return; }
    if (my !== seq) return;
    const r = Math.min(3, window.devicePixelRatio || 1);
    const cw = cv.clientWidth || 500, ch = cv.clientHeight || 150;
    cv.width = cw * r; cv.height = ch * r;
    const c = cv.getContext('2d');
    c.setTransform(r, 0, 0, r, 0, 0);
    c.clearRect(0, 0, cw, ch);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const see = (p) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); };
    for (const rings of glyphs) for (const ring of rings) ring.forEach(see);
    for (const run of runs) run.forEach(see);
    if (!glyphs.length && !runs.length) {
      info.textContent = st.text.trim() ? 'This font has none of these characters.' : 'Height is the height of a capital letter.';
      return;
    }
    const w = x1 - x0, hgt = y1 - y0;
    const k = Math.min((cw - 30) / w, (ch - 30) / hgt, 1.2);
    c.translate(cw / 2 - ((x0 + x1) / 2) * k, ch / 2 - ((y0 + y1) / 2) * k);
    c.scale(k, k);
    c.fillStyle = threadHex(color);
    c.strokeStyle = threadHex(color);
    if (def) {
      c.lineWidth = Math.max(2.6, 1 / k);
      c.lineJoin = 'round';
      c.lineCap = 'round';
      for (const run of runs) { c.beginPath(); run.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.stroke(); }
    } else {
      c.lineWidth = 3;
      for (const rings of glyphs) {
        c.beginPath();
        for (const ring of rings) { ring.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.closePath(); }
        if (st.style === 'outline') c.stroke(); else c.fill('nonzero');
      }
    }
    let extra = '';
    if (def && !sizeSuits(def.id, st.size)) extra = ` This font was digitised for letters ${sizesOf(def)} tall; at ${fmt1(st.size)} mm its columns may sew too ${st.size < cutFor(def.id, st.size).lo ? 'thin' : 'wide'}.`;
    else if (!def && st.size < 6) extra = ' Letters under 6 mm tall are hard to sew cleanly.';
    if (miss.length) extra += ` Not in this font, so left out: ${miss.slice(0, 12).join(' ')}`;
    info.textContent = `${mm(w)} × ${mm(hgt)} mm.${extra}`;
  }

  async function apply() {
    await preview();
    if (!st.text.trim()) { toast('Type some text first.'); area.focus(); return; }
    const def = read();
    let font;
    try { font = def ? await loadStitchFont(def.id, st.size) : await loadFont(st.fontId); } catch { toast('This font could not be loaded.', 'bad'); return; }
    const args = { text: st.text, fontId: st.fontId, size: st.size / scale, spacing: st.spacing / scale };
    checkpoint();
    if (edit) {
      if (def) updateStitchText(edit, font, args);
      else {
        if (edit.cols || styleOf(edit.stitch) !== st.style) {
          const angle = edit.stitch.angle;
          edit.stitch = styleStitch(st.style);
          if (edit.stitch.type === 'fill' && angle !== undefined) edit.stitch.angle = angle;
        }
        updateText(edit, font, args);
      }
      setSelection([edit.id]);
    } else {
      const obj = def
        ? makeStitchText(font, { ...args, color, x, y })
        : makeText(font, { ...args, stitch: styleStitch(st.style), color, x, y });
      S.design.objects.push(obj);
      setSelection([obj.id]);
      Object.assign(lastText, { fontId: st.fontId, size: st.size, style: st.style });
    }
    dlg.close();
    setTool('select');
    if (!S.design.objects.find((o) => S.sel.includes(o.id)).stitches.length) {
      toast(def ? 'This font has none of these characters. Try another font.' : 'These letters are too small or thin to fill. Try a bigger size or the Outline style.', 'bad');
    }
  }

  const body = [
    h('label', { class: 'field' }, h('span', null, 'Text (press Enter for a new line)'), area),
    h('div', { class: 'grid2' },
      h('label', { class: 'field' }, h('span', null, 'Font'), fontSel),
      styleField),
    h('div', { class: 'grid2' },
      h('label', { class: 'field' }, h('span', null, 'Letter height (mm)'), size),
      h('label', { class: 'field' }, h('span', null, 'Extra space between letters (mm)'), spacing)),
    cv, info,
  ];
  const dlg = modal({
    title: edit ? 'Edit lettering' : 'Add lettering', body,
    foot: [h('button', { class: 'btn outline', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: apply }, edit ? 'Update' : 'Add to design')],
    onClose: () => { if (!edit && S.tool === 'text') setTool('select'); },
  });
  for (const el of [area, size, spacing]) el.addEventListener('input', preview);
  fontSel.addEventListener('change', preview);
  drawSeg();
  preview();
  setTimeout(() => area.focus(), 30);
}

// ---------------------------------------------------------------- export
const exportOpts = { tacks: true, keepOrder: false, format: 'pes', thin: false };

function previewCanvas(plan, file, single) {
  const cv = h('canvas');
  requestAnimationFrame(() => drawPreview(cv, { runs: file.runs, g: plan.g, field: plan.multi ? file.field : null, tackRuns: file.tacks }));
  if (single) cv.style.cssText = 'width:120px;height:120px';
  return cv;
}

function chips(colors) {
  return h('div', { class: 'chips' }, colors.map((c) => h('span', { class: 'swatch sm', style: { background: threadHex(c), cursor: 'default' }, title: threadName(c) })));
}

function printGuide(design, plan, opts) {
  document.getElementById('print-root')?.remove();
  const thumbs = plan.files.map((f) => {
    const cv = document.createElement('canvas');
    cv.width = 180; cv.height = 300;
    drawPreview(cv, { runs: f.runs, g: plan.g, field: plan.multi ? f.field : null, tackRuns: f.tacks });
    return cv.toDataURL('image/png');
  });
  const steps = plan.files.map((f, i) => h('div', { class: 'p-step' },
    h('img', { src: thumbs[i], alt: '' }),
    h('div', null,
      h('h2', { style: { marginTop: 0 } }, plan.multi ? `Step ${i + 1}: hoop position ${f.field.label.toUpperCase()}` : 'File'),
      h('div', null, `File: ${f.name}`),
      h('div', null, `Size on the machine: ${machineSize(f)} · ${f.stats.stitches.toLocaleString()} stitches`),
      plan.multi && opts.tacks && f.size ? h('div', null, `(the stitching itself is ${mm(f.size.w)} × ${mm(f.size.h)} mm; the rest is the two corner tacks)`) : null,
      plan.multi && !opts.tacks && f.offset ? h('div', null, h('b', null, `Move the pattern on the machine ${mm(Math.abs(f.offset.dx))} mm ${f.offset.dx >= 0 ? 'right' : 'left'} and ${mm(Math.abs(f.offset.dy))} mm ${f.offset.dy >= 0 ? 'down' : 'up'} from centre.`)) : null,
      h('div', { style: { marginTop: '4pt' } }, 'Threads in order:'),
      h('ol', null, threadList(f).map((t) => h('li', null, t))))));
  const notes = guideNotes(plan, opts);
  if (plan.multi) notes.splice(Math.min(notes.length, 3), 0, 'In the pictures, the grey bar with round pegs is the side of the hoop that clips onto the machine. The pictures show the hoop upright, as it sits on the machine.');
  const root = h('div', { id: 'print-root' },
    h('h1', null, `${design.name}: stitch-out guide`),
    h('div', null, `${plan.g.hoop.name} · ${(FORMATS[plan.format] || FORMATS.pes).long} files`),
    h('ul', null, notes.map((n) => h('li', null, n))), steps,
    h('h2', null, 'File check'), h('ul', null, checkNotes(plan).map((n) => h('li', null, n))),
    h('p', null, 'Colours are the nearest Brother thread colours; use any thread you like.'));
  document.body.append(root);
  const done = () => { root.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 150);
}

export function exportDialog() {
  const design = S.design;
  if (S.spot) { S.spot = null; refresh(); }
  let base = safeName(design.name);
  let plan = null;
  const body = h('div');
  const dlg = modal({ title: 'Export for the machine', body, wide: true });
  const files = () => plan.files.map((f) => ({ name: f.name, data: f.bytes }));
  const guideFile = () => ({ name: `${plan.base}_guide.txt`, data: new TextEncoder().encode(guideText(design, plan, exportOpts)) });

  const showProblems = () => {
    const ids = [...new Set(plan.problems.map((p) => p.src).filter(Boolean))];
    dlg.close();
    setTool('select');
    setSelection(ids);
    refresh();
  };

  // close the window and point at the densest spot on the design
  const showDense = () => {
    const d = plan.dense[0];
    if (!d) return;
    dlg.close();
    setTool('select');
    setSelection(d.ids);
    S.spot = { x: d.x, y: d.y, n: d.n };
    lookAt(d, 2.6);
    refresh();
    toast(`Marked: the needle goes down ${d.n} times within one millimetre here. Fix it in the export window thins it for you.`, '', { label: 'Back to export', run: exportDialog }, 'dense');
  };

  function render() {
    try {
      plan = planExport(design, { ...exportOpts, base });
    } catch (e) {
      body.replaceChildren(h('div', { class: 'callout bad' }, `Something went wrong while preparing the files: ${e && e.message ? e.message : e}`));
      dlg.foot.replaceChildren(h('button', { class: 'btn outline', onclick: () => dlg.close() }, 'Close'));
      return;
    }
    const g = plan.g;
    const size = [g.area.x1 - g.area.x0, g.area.y1 - g.area.y0].map((v) => mm(v, 0));
    if (plan.turned) size.reverse(); // say it the way the hoop is drawn
    const out = [];
    const ready = !plan.empty && !plan.problems.length && !plan.tooBig && plan.files.length > 0;
    const ok = ready && !!plan.check && plan.check.ok; // only files that passed the check can be downloaded
    const fmt = FORMATS[plan.format] || FORMATS.pes;

    if (plan.empty) {
      out.push(h('div', { class: 'callout info' }, 'There is nothing to export yet. Draw something, add lettering, or import a design first.'));
    } else if (plan.problems.length) {
      const n = new Set(plan.problems.map((p) => p.src)).size;
      out.push(h('div', { class: 'callout bad' },
        h('b', null, `${n} part${n === 1 ? '' : 's'} of the design ${n === 1 ? 'reaches' : 'reach'} outside the area this hoop can sew `),
        `(${size[0]} × ${size[1]} mm). ${n === 1 ? 'It is' : 'They are'} outlined in red on the hoop. Move or shrink ${n === 1 ? 'it' : 'them'}, then export again. `,
        h('div', { style: { marginTop: '8px' } }, h('button', { class: 'btn outline small', onclick: showProblems }, 'Show me'))));
    } else if (plan.tooBig) {
      out.push(h('div', { class: 'callout bad' },
        h('b', null, `The design is ${mm(plan.tooBig.w)} × ${mm(plan.tooBig.h)} mm, too big for the 100 × 100 mm hoop. `),
        'Make it smaller, or switch to the SA434 / EF71 multi-position hoop (Design panel → Hoop).'));
    }

    if (ready) {
      const name = h('input', { class: 'input', type: 'text', value: base, maxLength: 40, spellcheck: false });
      name.addEventListener('change', () => { base = safeName(name.value); render(); });
      out.push(h('label', { class: 'field' }, h('span', null, 'File name'), name));
      out.push(h('div', { class: 'field' }, h('span', null, 'File type'),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'File type' }, Object.keys(FORMATS).map((k) =>
          h('button', { class: exportOpts.format === k ? 'on' : '', 'aria-pressed': String(exportOpts.format === k), onclick: () => { exportOpts.format = k; render(); } }, FORMATS[k].long)))));
      if (plan.format === 'dst') out.push(h('div', { class: 'callout' }, 'DST is a second file type the machine reads, for when a PES file gives trouble. It holds the same stitches but no thread colours: the machine shows colours of its own, so go by the thread order in the stitch-out guide.'));

      const c = plan.check;
      if (c && !c.ok) {
        out.push(h('div', { class: 'callout bad', id: 'export-check' },
          h('b', null, 'These files did not pass the check, so they cannot be downloaded. '),
          'Each finished file is read back and compared with the design. Please report this, with the saved project, so it can be fixed.',
          h('ul', null, c.files.flatMap((f) => f.errors.map((e) => h('li', null, `${f.name}: ${e}`))))));
      } else if (c) {
        const warn = c.files.flatMap((f) => f.warnings.map((w) => `${f.name}: ${w}`));
        out.push(h('details', { class: 'callout info check', id: 'export-check' },
          h('summary', null, h('b', null, plan.files.length > 1 ? 'All files checked. ' : 'File checked. '),
            `Read back after writing: size, stitches, colour steps${plan.multi && plan.files.length > 1 ? ', inside the machine’s area, and lined up between hoop positions.' : ' and inside the machine’s area.'}`),
          h('ul', null, c.files.map((f) => h('li', null,
            `${f.name}: ${f.facts.stitches.toLocaleString()} stitches in ${f.facts.blocks} colour step${f.facts.blocks === 1 ? '' : 's'}, ${mm(f.facts.width)} × ${mm(f.facts.height)} mm, shortest stitch ${mm(f.facts.shortest)} mm, longest move ${mm(f.facts.longestMove, 0)} mm${f.facts.deviation !== undefined ? `, placed within ${mm(Math.max(f.facts.deviation, 0.5), 2)} mm of the design` : ''}.`))),
          h('p', { class: 'note', style: { margin: '4px 0 0' } }, 'The check reads the files the way the format is documented and the way Brother’s own files are laid out. It cannot stand in for a test on your machine.')));
        const t = plan.thinned;
        if (plan.thin && t.removed + t.moved > 0) {
          out.push(h('div', { class: 'callout info', id: 'export-thinned' },
            h('b', null, plan.dense.length ? 'Dense spots thinned as far as possible. ' : 'Dense spots fixed. '),
            `${[t.removed ? `${t.removed} needle hole${t.removed === 1 ? ' is' : 's are'} left out` : '', t.moved ? `${t.moved} stitch${t.moved === 1 ? ' is' : 'es are'} shortened` : ''].filter(Boolean).join(' and ')} where thread would have piled up. The design keeps its shape; your drawing is not changed, only the files. `,
            h('button', { class: 'linkbtn', onclick: () => { exportOpts.thin = false; render(); } }, 'Undo')));
        }
        if (warn.length) {
          const dense = plan.dense.length > 0;
          out.push(h('div', { class: 'callout', id: 'export-warn' }, h('b', null, 'Worth a look: '), h('ul', null, warn.map((w) => h('li', null, w))),
            dense && plan.thin ? h('p', { style: { margin: '6px 0 0' } }, 'What is left cannot be thinned without changing how the design looks: parts of the design lie on top of each other there, or many lines start in the same place. Show me points to the spot, so you can move a part or take one out.') : null,
            dense ? h('div', { class: 'callout-actions' },
              !plan.thin ? h('button', { class: 'btn primary small', id: 'fix-dense', onclick: () => { exportOpts.thin = true; render(); }, title: 'Leave out needle holes the design does not need in that spot' }, 'Fix it') : null,
              h('button', { class: 'btn outline small', id: 'show-dense', onclick: showDense, title: 'Close this window and mark the spot on the design' }, 'Show me')) : null));
        }
      }

      if (plan.multi) {
        const n = plan.files.length;
        const route = plan.files.map((f) => f.field.label).join(' → ');
        out.push(h('div', { class: 'callout info' },
          n === 1
            ? h('span', null, h('b', null, `Everything fits in one hoop position (${route}). `), 'One file, no hoop moves.')
            : h('span', null, h('b', null, `${n} files, sewn in this order: ${route}. `), 'Hoop the fabric once; between files only the hoop moves on the machine.'),
          plan.cutCount ? h('div', { style: { marginTop: '4px' } }, `${plan.cutCount} long part${plan.cutCount === 1 ? ' is' : 's are'} divided between two positions. The pieces meet where the positions overlap.`) : null,
          turnNote(plan.turn) ? h('div', { style: { marginTop: '4px' } }, `You drew this with the hoop turned on screen, so the files are turned ${turnNote(plan.turn).by} to match the machine. The pictures below show the hoop upright, as it sits on the machine: ${turnNote(plan.turn).sits}.`) : null,
          plan.forcedOrder ? h('div', { style: { marginTop: '4px' } }, 'This design has a great many separate pieces, so it is exported in its exact sewing order.') : null));
      }

      out.push(h('div', { class: 'sections' }, plan.files.map((f, i) =>
        h('div', { class: `sec-card ${plan.multi ? '' : 'single'}` },
          previewCanvas(plan, f, !plan.multi),
          h('div', { class: 'sec-info' },
            h('div', { class: 't' }, plan.multi ? [`Step ${i + 1}`, h('span', { class: `pos-tag ${f.field.id}` }, f.field.label)] : 'Design'),
            h('div', { class: 'fn' }, f.name),
            h('div', null, `${f.stats.stitches.toLocaleString()} stitches`),
            h('div', { title: f.tackStop ? 'With its two corner tacks every file is the size of the whole sewing area. The machine should show this size.' : 'The machine should show this size.' }, `${mm(f.stats.width)} × ${mm(f.stats.height)} mm on the machine`),
            chips(f.colors.slice(f.tackStop ? 1 : 0)),
            h('button', { class: 'btn outline small', disabled: !ok, onclick: () => download(f.name, f.bytes) }, icon('import'), 'Download'))))));

      if (plan.multi) {
        const tacks = h('input', { type: 'checkbox', checked: exportOpts.tacks });
        tacks.addEventListener('change', () => { exportOpts.tacks = tacks.checked; render(); });
        const keep = h('input', { type: 'checkbox', checked: exportOpts.keepOrder });
        keep.addEventListener('change', () => { exportOpts.keepOrder = keep.checked; render(); });
        const spacing = h('input', { class: 'input', type: 'number', step: 0.1, min: 20, max: 60, value: (design.spacing / 10).toFixed(1), style: { width: '90px' } });
        spacing.addEventListener('change', () => {
          const v = parseFloat(spacing.value);
          if (!Number.isFinite(v) || v < 20 || v > 60) { spacing.value = (design.spacing / 10).toFixed(1); return; }
          checkpoint(); design.spacing = Math.round(v * 10); refresh(); render();
        });
        const margin = h('input', { class: 'input', type: 'number', step: 0.5, min: 0, max: 10, value: (design.margin / 10).toFixed(1), style: { width: '90px' } });
        margin.addEventListener('change', () => {
          const v = parseFloat(margin.value);
          if (!Number.isFinite(v) || v < 0 || v > 10) { margin.value = (design.margin / 10).toFixed(1); return; }
          checkpoint(); design.margin = Math.round(v * 10); refresh(); render();
        });
        out.push(
          h('label', { class: 'opt' }, tacks, h('span', null, 'Add positioning tacks (recommended)',
            h('small', null, 'Two small marks in opposite corners at the start of each file. They make the machine place every file in exactly the same spot, so the sections line up. They are a step of their own: the machine stops after them so you can snip the thread between them.'))),
          !exportOpts.tacks ? h('div', { class: 'callout' }, 'Without tacks the machine centres each file by itself. Before sewing each file you must move the pattern on the machine screen by the amounts in the stitch-out guide.') : null,
          h('label', { class: 'opt' }, keep, h('span', null, 'Keep my exact sewing order',
            h('small', null, 'Off: parts that do not touch are regrouped so the hoop moves as few times as possible. Overlapping parts always keep their order.'))),
          h('details', { class: 'adv' }, h('summary', null, 'Hoop fine-tuning'),
            h('div', { class: 'row' }, h('span', { class: 'lbl', style: { flex: '0 0 190px' } }, 'Distance between positions'), h('div', { class: 'unit', 'data-unit': 'mm' }, spacing)),
            h('div', { class: 'row' }, h('span', { class: 'lbl', style: { flex: '0 0 190px' } }, 'Safety margin at the edges'), h('div', { class: 'unit', 'data-unit': 'mm' }, margin)),
            h('p', { class: 'note' }, 'The SA434 / EF71 positions are 36 mm apart. If a test sew-out shows a small gap or overlap where sections meet, nudge the distance by that amount and export again.')));
      }
      out.push(h('p', { class: 'note' }, `To send a file to your machine with Artspira: in the app open My Creations, tap +, choose Import External Files and pick the .${fmt.ext} file. ${plan.format === 'dst' ? 'DST files carry no thread colours.' : 'Thread colours are the nearest Brother colours.'} Files exported before this version should be exported again: they placed the design wrongly on some machines.`));
    }

    body.replaceChildren(...out.flat().filter(Boolean));

    const foot = [];
    if (ok) {
      const many = plan.files.length > 1;
      if (plan.multi) foot.push(h('button', { class: 'btn outline', onclick: () => printGuide(design, plan, exportOpts), title: 'A printable sheet with the order, hoop positions and thread colours' }, 'Print guide'));
      if (canShareFiles()) foot.push(h('button', { class: 'btn outline', onclick: () => shareFiles(files(), design.name) }, icon('share'), 'Share'));
      if (many) {
        foot.push(h('button', { class: 'btn outline', onclick: () => download(`${plan.base}.zip`, makeZip([...files(), guideFile()]), 'application/zip') }, 'Download as ZIP'));
        foot.push(h('button', { class: 'btn primary', onclick: () => { plan.files.forEach((f, i) => setTimeout(() => download(f.name, f.bytes), i * 450)); toast(`Downloading ${plan.files.length} ${fmt.name} files…`); } }, icon('import'), `Download ${plan.files.length} files`));
      } else {
        foot.push(h('button', { class: 'btn primary', onclick: () => download(plan.files[0].name, plan.files[0].bytes) }, icon('import'), `Download ${fmt.name}`));
      }
    } else {
      foot.push(h('button', { class: 'btn outline', onclick: () => dlg.close() }, 'Close'));
    }
    dlg.foot.replaceChildren(...foot.filter(Boolean));
  }
  render();
}

// ---------------------------------------------------------------- example design
export function exampleDesign() {
  const d = newDesign();
  d.name = 'Tulip';
  const P = (list) => list.map(([x, y]) => ({ x: x * 10, y: y * 10 }));
  const add = (name, color, stitch, pts, closed, smooth = true) => d.objects.push(makePath({ name, color, stitch, smooth, paths: [{ pts: P(pts), closed }] }));
  add('Stem', 54, { ...stitchPreset('satin'), width: 32 }, [[0, 78], [1.5, 40], [-1, 5], [0, -28]], false);
  add('Left leaf', 56, { ...stitchPreset('fill'), angle: 60 }, [[-1, 62], [-14, 44], [-25, 18], [-28, -2], [-16, 14], [-4, 38]], true);
  add('Right leaf', 37, { ...stitchPreset('fill'), angle: 120 }, [[1, 50], [12, 34], [22, 10], [24, -8], [13, 6], [3, 28]], true);
  add('Petal left', 5, { ...stitchPreset('fill'), angle: 80 }, [[-2, -26], [-16, -34], [-22, -52], [-18, -72], [-9, -58], [-3, -44]], true);
  add('Petal right', 5, { ...stitchPreset('fill'), angle: 100 }, [[2, -26], [16, -34], [22, -52], [18, -72], [9, -58], [3, -44]], true);
  add('Petal middle', 25, { ...stitchPreset('fill'), angle: 90 }, [[0, -24], [-10, -40], [-9, -60], [0, -78], [9, -60], [10, -40]], true);
  add('Petal outline', 51, stitchPreset('bean'), [[-18, -72], [-9, -58], [0, -78], [9, -58], [18, -72]], false);
  return d;
}

export function loadExample() {
  setDesign(exampleDesign());
  fitView();
  refresh();
  toast('Example loaded. It is taller than one hoop position, so Export splits it into two files.');
}

// ---------------------------------------------------------------- help
const K = (...keys) => keys.map((k, i) => [i ? ' ' : '', h('kbd', null, k)]);

function helpBody() {
  return [
    h('h4', { style: { marginTop: 0 } }, 'Making a design'),
    h('ul', null,
      h('li', null, h('b', null, 'Line, Fill, Draw, Box, Oval'), ' draw shapes that are turned into stitches straight away. Change the stitch type, density, angle and thread colour in the panel on the right.'),
      h('li', null, h('b', null, 'Text'), ' adds lettering. The ', h('b', null, 'embroidery fonts'), ' were digitised by hand for embroidery: every letter is sewn as satin columns that follow its strokes, with underlay, so they sew much cleaner than ordinary fonts. Each one is made for a range of letter heights, shown under the font list. The ', h('b', null, 'outline fonts'), ' are ordinary type whose letter shapes are filled with stitches.'),
      h('li', null, h('b', null, 'File → Import'), ' opens PES and DST embroidery files and SVG artwork (turned into shapes).'),
      h('li', null, 'Parts are sewn in the order of the ', h('b', null, 'Sew order'), ' list. Use the arrows there to change it.'),
      h('li', null, h('b', null, 'Preview'), ' plays the stitch-out so you can watch how it will sew.')),
    h('h4', null, 'Tracing a picture'),
    h('ul', null,
      h('li', null, h('b', null, 'File → Trace a picture'), ' turns a PNG or JPEG into stitches. Thin strokes become stitched lines, solid areas become filled shapes, and every colour gets the closest thread. Simple pictures work best: clip art, logos and line drawings. Lines that do not touch are joined by a jump to trim; the parts are sewn in a short route, one drawing after the other, to keep those jumps short (View → Show jumps between parts draws them).'),
      h('li', null, h('b', null, 'Optimize sewing order'), ' (above the Sew order list, and in the View menu) puts the parts of a design in a better order: threads of the same colour are sewn together where that is possible, and the jumps between parts become as short as they can be. No stitch moves, colours that lie on top of each other keep their order, and Undo brings the old order back. Use it after drawing or importing, and on pictures traced before.'),
      h('li', null, 'In the trace window, choose how many thread colours to use, tap a colour to leave it out, set the size, and pick the stitches: fill stitch or satin for shapes; line, triple or satin for lines. ', h('b', null, 'Outlines'), ' traces only the edges, ', h('b', null, 'Filled shapes'), ' fills everything.'),
      h('li', null, 'Every traced piece is a normal part afterwards: tap it to change its stitch type or colour, reshape it, or edit single stitches. To change several at once, drag a box around them (or Shift-click) with the Select tool.'),
      h('li', null, h('b', null, 'Trace by hand instead'), ' only shows the picture under the hoop so you can draw over it yourself.')),
    h('h4', null, 'Fill stitch or satin?'),
    h('ul', null,
      h('li', null, h('b', null, 'Fill stitch'), ' covers a shape with rows of short stitches. It lies flat and holds up on areas of any size. Use it for anything wider than about 7 mm.'),
      h('li', null, h('b', null, 'Satin'), ' sews long stitches from one edge of the shape to the other, which gives a raised, glossy look. It is best for narrow shapes, letters and borders. On wider shapes the stitches are split so that none is longer than the “Longest stitch” setting; “Across the shape” turns them to run over the narrow side.'),
      h('li', null, 'Pick either one under ', h('b', null, 'Fill with'), ' in the panel. ', h('b', null, 'Or outline'), ' sews only the edge of the shape: as a single line, a bolder triple line, or a satin border.')),
    h('h4', null, 'Editing individual stitches'),
    h('ul', null,
      h('li', null, 'Select a part and choose the ', h('b', null, 'Stitches'), ' tool (or double-click the part). Every needle point becomes a dot.'),
      h('li', null, 'Drag a dot to move it. Shift-click or drag a box to select several. Double-click a thread to add a stitch there. ', K('Delete'), ' removes the selected stitches.'),
      h('li', null, K('[', ']'), ' step through the stitches one by one, arrow keys nudge by 0.1 mm, ', K('I'), ' inserts a stitch, ', K('J'), ' turns a stitch into a jump (trim).'),
      h('li', null, 'The ', h('b', null, 'Punch'), ' tool places stitches one click at a time for fully hand-made details.'),
      h('li', null, 'Hand-edited parts are marked “edited”. They keep your changes until you change the part’s shape or stitch settings.')),
    h('h4', null, 'The multi-position hoop (SA434 / EF71)'),
    h('ul', null,
      h('li', null, 'The hoop is 100 × 172 mm, but the machine sews 100 × 100 mm at a time. The hoop clips on in three positions: ', h('span', { class: 'pos-tag top' }, 'Top'), ' ', h('span', { class: 'pos-tag middle' }, 'Middle'), ' ', h('span', { class: 'pos-tag bottom' }, 'Bottom'), ', shown by the brackets next to the hoop.'),
      h('li', null, 'The grey bar with round pegs marked ', h('b', null, 'Machine side'), ' is the side of the hoop that clips onto the machine’s embroidery arm: the left side of the upright hoop. Use it to see which way round your design sits on the real hoop, and choose where it is on screen with Machine side in the Design panel.'),
      h('li', null, h('b', null, 'Export'), ' splits the design into one file per position and tells you the order. Parts too tall for one position are divided where two positions overlap.'),
      h('li', null, h('b', null, 'Portrait or landscape: '), 'for a design that is wider than it is tall, set ', h('b', null, 'Hoop view'), ' to Landscape in the Design panel. The hoop is then drawn lying down and you draw the design the right way up.'),
      h('li', null, h('b', null, 'Which way round: '), 'the hoop goes onto different things in different ways, so ', h('b', null, 'Machine side'), ' in the Design panel lets you look at it from all four sides: Left (as it sits on the machine), Top, Right or Bottom. View → Turn the hoop a quarter turn steps through them. Pick the one where your design reads the right way up. Your drawing stays as it is on screen when the hoop turns; tap ', h('b', null, 'Turn the design too'), ' in the message if it should turn with the hoop. Export turns the files back to match the machine and tells you how the design sits on the real hoop.'),
      h('li', null, 'Hoop the fabric once. Sew the first file, move the hoop to the next position on the machine (do not unhoop the fabric), then sew the next file.'),
      h('li', null, 'Each file begins with two small ', h('b', null, 'positioning tacks'), ' in opposite corners. The machine centres every file it loads; the tacks make each file exactly the size of the whole sewing area, so the sections land in the right place. That is why the machine shows the same size (98 × 98 mm) for every file. The tacks are a colour step of their own (shown as Silver or Gray): the machine stops after them so you can snip the thread between the two. You do not need to change thread for them. Do not move or resize the pattern on the machine screen.'),
      h('li', null, 'Sew a test on scrap fabric the first time. If sections are slightly apart or overlapping, adjust “Distance between positions” under Hoop fine-tuning in the export window.')),
    h('h4', null, 'Export: file types and the file check'),
    h('ul', null,
      h('li', null, h('b', null, 'PES'), ' is the Brother file type and keeps the thread colours. ', h('b', null, 'DST'), ' is a second type the machine also reads: the same stitches, but no thread colours, so go by the thread order in the stitch-out guide. Try DST if a PES file gives trouble on your machine.'),
      h('li', null, 'Every finished file is read back and compared with your design before you can download it: its size, the number of stitches, the colour steps, that every stitch is inside the 100 × 100 mm the machine can sew, and that the hoop positions line up. The result is shown at the top of the export window.'),
      h('li', null, 'Stitches shorter than 0.4 mm are left out when the file is written, and no stitch is sewn twice in the same hole: very short stitches make thread pile up under the fabric.'),
      h('li', null, h('b', null, 'Dense spots: '), 'if the needle would go down more than 24 times within one square millimetre, thread can pile up there, and the export window says so. ', h('b', null, 'Fix it'), ' thins the spot in the files: it leaves out needle holes the design does not need there (repeated passes of a bold line, holes the thread only passes through), and where stitches fan out from one point it stops some of them a little short. The design keeps its shape and your drawing is not changed. ', h('b', null, 'Show me'), ' closes the window and rings the spot on the design. If Fix it cannot thin a spot far enough, parts of the design lie on top of each other there: move one, or take one out.'),
      h('li', null, h('b', null, 'Check on the machine: '), 'after loading a file, the machine should show the size named in the stitch-out guide and the whole picture. If it shows another size or part of the picture is missing, do not sew that file.'),
      h('li', null, 'Files exported before this check was added should be exported again.')),
    h('h4', null, 'Getting files into Artspira'),
    h('ol', null,
      h('li', null, 'Export and save the .pes (or .dst) file(s) to your phone or tablet (on a computer, send them to your phone, for example through a cloud drive or email).'),
      h('li', null, 'In Artspira open ', h('b', null, 'My Creations'), ', tap ', h('b', null, '+'), ' and choose ', h('b', null, 'Import External Files'), '.'),
      h('li', null, 'Pick the file, then transfer it to the machine as usual. Import each split file separately and sew them in the numbered order.')),
    h('h4', null, 'Saving'),
    h('p', null, 'Your work is kept automatically in this browser. Use File → Save project to keep a copy as a file (it can be opened again and stays fully editable). PES and DST files hold stitches only.'),
    h('h4', null, 'Keyboard'),
    h('p', null, K('V'), ' select · ', K('S'), ' stitches · ', K('A'), ' reshape · ', K('L'), ' line · ', K('F'), ' fill · ', K('D'), ' draw · ', K('R'), ' box · ', K('E'), ' oval · ', K('T'), ' text · ', K('M'), ' punch · ', K('H'), ' or hold ', K('Space'), ' move view'),
    h('p', null, K('Ctrl', 'Z'), ' undo · ', K('Ctrl', 'Y'), ' redo · ', K('Ctrl', 'D'), ' duplicate · ', K('Ctrl', 'A'), ' select all · ', K('Ctrl', 'E'), ' export · ', K('+', '−'), ' zoom · ', K('0'), ' fit hoop · ', K('Enter'), ' finish · ', K('Esc'), ' cancel'),
    h('p', { class: 'note' }, 'Split Stitch Studio is an independent, free tool. It is not affiliated with Brother or any other embroidery software maker. Always test a new design on scrap fabric.'),
  ];
}

export function helpDialog() {
  const dlg = modal({ title: 'How to use Split Stitch Studio', body: helpBody(), wide: true, foot: [h('button', { class: 'btn primary', onclick: () => dlg.close() }, 'Got it')] });
}

export function welcomeDialog() {
  const done = () => { markWelcome(); scheduleSave(); };
  const dlg = modal({
    title: 'Welcome to Split Stitch Studio',
    onClose: done,
    body: [
      h('p', { style: { marginTop: 0 } }, 'Draw embroidery designs, edit them stitch by stitch, and export Brother ', h('b', null, 'PES'), ' files that you can import into Artspira.'),
      h('ul', null,
        h('li', null, 'It is set up for the ', h('b', null, 'SA434 / EF71 multi-position hoop'), ' (100 × 172 mm) on 4" × 4" machines like the SE700. Export splits your design into one file per hoop position.'),
        h('li', null, 'Draw with the tools on the left, import a PES, DST or SVG file, or let ', h('b', null, 'File → Trace a picture'), ' turn a PNG into stitches.'),
        h('li', null, 'Pick the ', h('b', null, 'Stitches'), ' tool to move, add or delete single stitches.'),
        h('li', null, 'Everything runs in your browser. Nothing is uploaded.')),
      h('p', { class: 'note' }, 'The Help button (?) explains the hoop positions and the Artspira steps in detail.'),
    ],
    foot: [
      h('button', { class: 'btn outline', onclick: () => { dlg.close(); loadExample(); } }, 'Open the example'),
      h('button', { class: 'btn primary', onclick: () => dlg.close() }, 'Start with an empty hoop'),
    ],
  });
}
