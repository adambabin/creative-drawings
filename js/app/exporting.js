// Builds the embroidery file(s) for the current design, including the multi-position hoop split,
// and checks every finished file.

import { designRuns } from '../core/model.js';
import { splitRuns, sectionRuns, tackRuns, tackFlip, tackColor } from '../core/split.js';
import { runsToCommands, writePES, commandStats, commandBounds } from '../core/pes.js';
import { writeDST } from '../core/dst.js';
import { verifyExport } from '../core/verify.js';
import { DENSE_LIMIT, DENSE_CELL } from '../core/density.js';
import { hoopGeometry, toHoop, fromHoop, turnOf } from '../core/hoops.js';
import { bboxOf, bboxUnion } from '../core/geom.js';
import { threadName } from '../core/threads.js';

export const safeName = (s) => (String(s || 'design').normalize('NFKD').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 40) || 'design');

// The design the way the machine sees it: the hoop upright. A design made with the hoop turned on
// screen is turned back by as many quarter turns.
export function machineRuns(design) {
  const g = hoopGeometry(design.hoop, { spacing: design.spacing, margin: design.margin });
  const turn = turnOf(design.turn);
  let runs = designRuns(design);
  if (turn) runs = runs.map((r) => ({ ...r, pts: r.pts.map((p) => toHoop(p, turn)) }));
  return { g, runs, turn, turned: turn % 2 === 1 };
}

// How a design drawn with the hoop turned on screen sits on the real hoop, in words.
//   end:   where the hoop's Top end was on screen
//   by:    how far the files are turned
//   sits:  where the design ends up on the hoop
const TURN_NOTES = [
  null,
  { end: 'right-hand end', by: 'a quarter turn', sits: 'the left side of your design is at the Bottom end of the hoop, and its top points to the machine side' },
  { end: 'bottom end', by: 'half a turn', sits: 'the top of your design is at the Bottom end of the hoop, the end nearest you, and its left side points away from the machine side' },
  { end: 'left-hand end', by: 'a quarter turn', sits: 'the left side of your design is at the Top end of the hoop, and its top points away from the machine side' },
];
export const turnNote = (turn) => TURN_NOTES[turnOf(turn)];

export const FORMATS = {
  pes: { ext: 'pes', name: 'PES', long: 'PES (Brother)' },
  dst: { ext: 'dst', name: 'DST', long: 'DST (Tajima)' },
};

// opts: { base, tacks, keepOrder, truncated, format, thin }
//   thin   thin out spots where the needle goes down too often (see density.js)
// Every finished file is read back and checked (plan.check, and file.check for each file).
// plan.dense lists the dense spots left in the files, in design coordinates as drawn on screen:
// [{ x, y, n, file, ids }] (ids: the objects that sew there), densest first.
export function planExport(design, opts = {}) {
  const { tacks = true, keepOrder = false, truncated = false, thin = false } = opts;
  const cap = thin ? DENSE_LIMIT : 0;
  const format = FORMATS[opts.format] ? opts.format : 'pes';
  const base = safeName(opts.base || design.name);
  const { g, runs, turn, turned } = machineRuns(design);
  const plan = { g, turn, turned, base, format, thin, multi: g.hoop.multi, files: [], problems: [], empty: !runs.length, cutCount: 0, tooBig: null, check: null, dense: [], thinned: { removed: 0, moved: 0 } };
  if (!runs.length) return plan;
  const encode = (cmds, colors, label) => (format === 'dst' ? writeDST(cmds, label) : writePES(cmds, colors, label, { truncated }));
  const limit = { w: g.hoop.fieldW, h: g.hoop.fieldH };

  if (!g.hoop.multi) {
    let bb = null;
    for (const r of runs) bb = bboxUnion(bb, bboxOf(r.pts));
    const w = bb.x1 - bb.x0, hgt = bb.y1 - bb.y0;
    if (w > g.hoop.fieldW + 0.5 || hgt > g.hoop.fieldH + 0.5) plan.tooBig = { w, h: hgt };
    const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
    const { cmds, colors, merged, thinned } = runsToCommands(runs, { dx: -cx, dy: -cy, thin: cap });
    if (!cmds.length) { plan.empty = true; return plan; }
    const ext = commandBounds(cmds);
    plan.files.push({
      name: `${base}.${format}`, index: 0, field: g.fields[0], runs, tacks: [], colors, cmds, merged, thinned, format,
      stats: commandStats(cmds, colors), bytes: encode(cmds, colors, base), tackStop: false,
      // the machine centres the file: this is where the middle of the file is in the design
      centre: { x: cx + (ext[0] + ext[2]) / 2, y: cy + (ext[1] + ext[3]) / 2 },
    });
    if (!plan.tooBig) finish(plan, limit, runs);
    return plan;
  }

  const res = splitRuns(runs, g.fields, { keepOrder });
  plan.problems = res.problems;
  plan.cutCount = res.cutCount;
  plan.forcedOrder = res.forcedOrder;
  if (res.problems.length) return plan;
  const n = res.sections.length;
  res.sections.forEach((sec, i) => {
    const f = sec.field;
    const flip = tacks && tackFlip(f, res.sections);
    const fileRuns = sectionRuns(sec, { tacks, flip });
    const { cmds, colors, merged, thinned } = runsToCommands(fileRuns, { dx: -f.cx, dy: -f.cy, thin: cap });
    const label = `${i + 1}${f.label[0]}_${base}`.slice(0, 8);
    const bb = sec.bbox;
    plan.files.push({
      name: n > 1 ? `${base}_${i + 1}of${n}_${f.id}.${format}` : `${base}_${f.id}.${format}`,
      index: i, field: f, runs: sec.runs, tacks: tacks ? tackRuns(f, tackColor(sec.runs[0].color), flip) : [], colors, cmds, merged, thinned, format,
      stats: commandStats(cmds, colors), bytes: encode(cmds, colors, label), tackStop: tacks,
      // where the stitching sits relative to the middle of this hoop position (for lining up by hand)
      offset: { dx: (bb.x0 + bb.x1) / 2 - f.cx, dy: (bb.y0 + bb.y1) / 2 - f.cy },
      size: { w: bb.x1 - bb.x0, h: bb.y1 - bb.y0 },
      centre: { x: f.cx, y: f.cy },
    });
  });
  finish(plan, limit, runs);
  return plan;
}

// Read every finished file back and check it against the design it was made from. Each file's
// stitches are compared with the whole design (`runs`), not with the piece cut out for that file:
// that is what shows that the hoop positions line up.
function finish(plan, limit, runs) {
  plan.check = verifyExport(plan.files.map((f) => ({
    name: f.name, format: f.format, bytes: f.bytes, cmds: f.cmds, colors: f.colors, tacks: f.tackStop, source: runs, centre: f.centre,
    window: plan.multi ? { halfW: f.field.halfW, halfH: f.field.halfH } : null,
    move: plan.multi && !f.tackStop ? f.offset : null,
  })), { limit });
  plan.files.forEach((f, i) => {
    f.check = plan.check.files[i];
    if (f.thinned) { plan.thinned.removed += f.thinned.removed; plan.thinned.moved += f.thinned.moved; }
    // dense spots: where they are on screen, and which objects sew there
    const reach = DENSE_CELL * 0.75;
    for (const d of f.check.dense || []) {
      const ids = [];
      for (const r of f.runs) {
        if (!r.src || ids.includes(r.src)) continue;
        if (r.pts.some((q) => Math.abs(q.x - d.x) <= reach && Math.abs(q.y - d.y) <= reach)) ids.push(r.src);
      }
      const at = fromHoop({ x: d.x, y: d.y }, plan.turn);
      plan.dense.push({ x: at.x, y: at.y, n: d.n, file: i, ids });
    }
  });
  plan.dense.sort((a, b) => b.n - a.n);
}

const mm = (u) => (u / 10).toFixed(1);

// The thread steps of one file, in the order the machine asks for them.
export function threadList(file) {
  return file.colors.map((c, i) => {
    if (file.tackStop && i === 0) {
      return file.format === 'dst'
        ? 'positioning tacks: no need to change thread, sew them with the next colour'
        : `positioning tacks (the machine calls this step ${threadName(c)}): no need to change thread, sew them with the next colour`;
    }
    return threadName(c);
  });
}

// What the machine's screen should show once a file is loaded.
export function machineSize(file) {
  const w = file.check ? file.check.facts.width : file.stats.width, h = file.check ? file.check.facts.height : file.stats.height;
  return `${mm(w)} x ${mm(h)} mm`;
}

// The notes of the stitch-out guide, one sentence group per entry (shared by the text file and the printed sheet).
export function guideNotes(plan, opts) {
  const N = [];
  const note = turnNote(plan.turn);
  const dst = plan.format === 'dst';
  if (plan.multi) {
    N.push('Hoop the fabric once, with stabiliser, and keep it in the hoop until every file is sewn: between files you only move the HOOP to another position on the machine.');
    if (note) {
      N.push(`TOP / MIDDLE / BOTTOM say which part of the hoop is under the needle. TOP is the end farthest from you on the machine (on screen it was the ${note.end} of the hoop).`);
      N.push(`This design was made with the hoop turned on screen. The files are turned ${note.by} to match the hoop on the machine: ${note.sits}.`);
    } else {
      N.push('TOP / MIDDLE / BOTTOM say which part of the hoop is under the needle, with the hoop looked at the way it is drawn on screen. TOP is the end farthest from you on the machine.');
    }
    N.push('Do not move, turn or resize the pattern on the machine screen: each file must stay centred.');
    if (opts.tacks) {
      N.push(`Each file starts with two small "positioning tacks" in opposite corners of its ${mm(plan.files[0].field.halfW * 2)} x ${mm(plan.files[0].field.halfH * 2)} mm area. They make the machine place every file in exactly the same spot, which is why every file shows the same size on the machine: the size of the whole area, not of the stitching in it.`);
      N.push(dst
        ? 'The tacks are the first step of each file and the machine stops after them. Sew them with the thread of the first colour, snip the thread that runs between the two tacks, then press start again. Pick the tacks out when you are finished.'
        : 'The tacks are the first colour step of each file (the machine names it Silver or Gray) and the machine stops after them. There is no need to change thread for them: sew them with the thread of the first real colour, snip the thread that runs between the two tacks, then press start again. Pick the tacks out when you are finished.');
    } else {
      N.push('Positioning tacks are OFF: the machine will centre each file, so you must move each pattern on the machine screen by the amount listed below before sewing.');
    }
  } else if (note) {
    N.push(`This design was made with the hoop turned on screen. The file is turned ${note.by} to match the hoop on the machine: ${note.sits}. (The Top end of the hoop is the one farthest from you on the machine.)`);
  }
  if (dst) N.push('DST files hold no thread colours: the machine shows colours of its own. Go by the thread order listed below, not by the colours on the screen.');
  N.push('Check before you sew: after loading a file, the machine should show the size listed for it below and the whole picture. If the size is different or part of the picture is missing, do not sew that file.');
  N.push('For clean stitching: stabiliser under the fabric (a cut-away or iron-on kind on T-shirt knit and other stretchy fabric), a fresh embroidery needle, and hold the end of the upper thread for the first few stitches of each file.');
  if (plan.multi) N.push('First time? Sew a test on scrap fabric to check that the sections meet.');
  return N;
}

function wrap(text, width, first, rest) {
  const out = [];
  let line = first;
  for (const word of text.split(' ')) {
    if (line.length + word.length + (line === first || line === rest ? 0 : 1) > width && line.trim() !== first.trim() && line !== rest) { out.push(line); line = rest + word; }
    else line += (line === first || line === rest ? '' : ' ') + word;
  }
  out.push(line);
  return out;
}

export function guideText(design, plan, opts) {
  const L = [];
  const fmt = FORMATS[plan.format] || FORMATS.pes;
  L.push('SPLIT STITCH STUDIO: STITCH-OUT GUIDE');
  L.push(`Design: ${design.name}`);
  L.push(`Hoop:   ${plan.g.hoop.name}`);
  L.push(`Files:  ${fmt.long}`);
  L.push('');
  if (plan.multi) {
    L.push(`This design is sewn in ${plan.files.length} step${plan.files.length === 1 ? '' : 's'}, one ${fmt.name} file per hoop position.`);
    L.push('');
  }
  L.push('BEFORE YOU START');
  for (const n of guideNotes(plan, opts)) L.push(...wrap(n, 92, '- ', '  '));
  L.push('');
  plan.files.forEach((f, i) => {
    L.push(`${plan.multi ? `STEP ${i + 1}: hoop position ${f.field.label.toUpperCase()}` : 'FILE'}`);
    L.push(`  File:     ${f.name}`);
    L.push(`  Size on the machine: ${machineSize(f)}    Stitches: ${f.stats.stitches.toLocaleString()}`);
    if (plan.multi && opts.tacks && f.size) L.push(`  (the stitching itself is ${mm(f.size.w)} x ${mm(f.size.h)} mm; the rest is the two corner tacks)`);
    if (plan.multi && !opts.tacks && f.offset) {
      const { dx, dy } = f.offset;
      L.push(`  Move the pattern on the machine: ${mm(Math.abs(dx))} mm ${dx >= 0 ? 'RIGHT' : 'LEFT'}, ${mm(Math.abs(dy))} mm ${dy >= 0 ? 'DOWN' : 'UP'} from centre.`);
    }
    L.push('  Threads in order:');
    threadList(f).forEach((t, k) => L.push(...wrap(t, 88, `    ${k + 1}. `, '       ')));
    L.push('');
  });
  if (plan.check) {
    L.push('FILE CHECK');
    for (const n of checkNotes(plan)) L.push(...wrap(n, 92, '- ', '  '));
    L.push('');
  }
  L.push(plan.format === 'dst' ? 'Thread names are the nearest Brother thread colours; use any thread you like.' : 'Colours are the nearest Brother thread colours; use any thread you like.');
  return L.join('\n');
}

// The result of the file check, in sentences.
export function checkNotes(plan) {
  const c = plan.check;
  if (!c) return [];
  const N = [];
  if (c.ok) {
    N.push(`Every file was read back after it was written and compared with the design: size, number of stitches (${plan.files.map((f) => f.check.facts.stitches.toLocaleString()).join(', ')}), colour steps, every stitch inside the machine's ${mm(plan.g.hoop.fieldW)} x ${mm(plan.g.hoop.fieldH)} mm area${plan.multi && plan.files.length > 1 ? ', and every stitch in the same place in the hoop as in the design, so the sections line up' : ''}.`);
  } else {
    for (const f of c.files) for (const e of f.errors) N.push(`${f.name}: ${e}`);
  }
  const t = plan.thinned;
  if (t && t.removed + t.moved > 0) N.push(`Dense spots were thinned: ${[t.removed ? `${t.removed} needle hole${t.removed === 1 ? '' : 's'} left out` : '', t.moved ? `${t.moved} stitch${t.moved === 1 ? '' : 'es'} shortened` : ''].filter(Boolean).join(' and ')} where thread would have piled up. The design keeps its shape.`);
  for (const f of c.files) for (const w of f.warnings) N.push(`${f.name}: ${w}`);
  N.push('This check reads the files the way the format is documented. How your own machine sews them still shows best on a test piece.');
  return N;
}
