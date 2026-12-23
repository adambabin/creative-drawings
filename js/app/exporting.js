// Builds the PES file(s) for the current design, including the multi-position hoop split.

import { designRuns } from '../core/model.js';
import { splitRuns, sectionRuns, tackRuns, tackFlip } from '../core/split.js';
import { runsToCommands, writePES, commandStats } from '../core/pes.js';
import { hoopGeometry, toHoop, turnOf } from '../core/hoops.js';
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

// opts: { base, tacks, keepOrder, truncated }
export function planExport(design, opts = {}) {
  const { tacks = true, keepOrder = false, truncated = false } = opts;
  const base = safeName(opts.base || design.name);
  const { g, runs, turn, turned } = machineRuns(design);
  const plan = { g, turn, turned, base, multi: g.hoop.multi, files: [], problems: [], empty: !runs.length, cutCount: 0, tooBig: null };
  if (!runs.length) return plan;

  if (!g.hoop.multi) {
    let bb = null;
    for (const r of runs) bb = bboxUnion(bb, bboxOf(r.pts));
    const w = bb.x1 - bb.x0, hgt = bb.y1 - bb.y0;
    if (w > g.hoop.fieldW + 0.5 || hgt > g.hoop.fieldH + 0.5) plan.tooBig = { w, h: hgt };
    const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
    const { cmds, colors } = runsToCommands(runs, { dx: -cx, dy: -cy });
    plan.files.push({
      name: `${base}.pes`, index: 0, field: g.fields[0], runs, tacks: [], colors,
      stats: commandStats(cmds, colors), bytes: writePES(cmds, colors, base, { truncated }), tackStop: false,
    });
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
    const { cmds, colors } = runsToCommands(fileRuns, { dx: -f.cx, dy: -f.cy });
    const label = `${i + 1}${f.label[0]}_${base}`.slice(0, 8);
    const bb = sec.bbox;
    plan.files.push({
      name: n > 1 ? `${base}_${i + 1}of${n}_${f.id}.pes` : `${base}_${f.id}.pes`,
      index: i, field: f, runs: sec.runs, tacks: tacks ? tackRuns(f, sec.runs[0].color, flip) : [], colors,
      stats: commandStats(cmds, colors), bytes: writePES(cmds, colors, label, { truncated }), tackStop: tacks,
      // where the stitching sits relative to the middle of this hoop position (for lining up by hand)
      offset: { dx: (bb.x0 + bb.x1) / 2 - f.cx, dy: (bb.y0 + bb.y1) / 2 - f.cy },
      size: { w: bb.x1 - bb.x0, h: bb.y1 - bb.y0 },
    });
  });
  return plan;
}

const mm = (u) => (u / 10).toFixed(1);

export function threadList(file) {
  return file.colors.map((c, i) => (file.tackStop && i === 0 ? `positioning tacks (${threadName(c)})` : threadName(c)));
}

export function guideText(design, plan, opts) {
  const L = [];
  L.push('SPLIT STITCH STUDIO: STITCH-OUT GUIDE');
  L.push(`Design: ${design.name}`);
  L.push(`Hoop:   ${plan.g.hoop.name}`);
  L.push('');
  if (plan.multi) {
    L.push(`This design is sewn in ${plan.files.length} step${plan.files.length === 1 ? '' : 's'}, one PES file per hoop position.`);
    L.push('');
    L.push('BEFORE YOU START');
    L.push('- Hoop the fabric once, with stabiliser. Keep it in the hoop until every file is sewn:');
    L.push('  between files you only move the HOOP to another position on the machine.');
    const note = turnNote(plan.turn);
    if (note) {
      L.push('- TOP / MIDDLE / BOTTOM say which part of the hoop is under the needle. TOP is the end');
      L.push(`  farthest from you on the machine (on screen it was the ${note.end} of the hoop).`);
      L.push(`- This design was made with the hoop turned on screen. The files are turned ${note.by}`);
      L.push(`  to match the hoop on the machine: ${note.sits}.`);
    } else {
      L.push('- TOP / MIDDLE / BOTTOM say which part of the hoop is under the needle, with the hoop');
      L.push('  looked at the way it is drawn on screen. TOP is the end farthest from you on the machine.');
    }
    L.push('- Do not move or resize the pattern on the machine screen: each file must stay centred.');
    if (opts.tacks) {
      L.push('- Each file starts with two tiny "positioning tacks" in opposite corners of its 100 x 100 mm');
      L.push('  area. They make the machine place every file in exactly the same spot. The machine stops');
      L.push('  after them: snip the thread running between the two tacks, then press start again.');
      L.push('  Pick the tacks out when you are finished.');
    } else {
      L.push('- Positioning tacks are OFF: the machine will centre each file, so you must move each');
      L.push('  pattern on the machine screen by the amount listed below before sewing.');
    }
    L.push('- First time? Sew a test on scrap fabric to check that the sections meet.');
    L.push('');
  }
  if (!plan.multi && turnNote(plan.turn)) {
    const note = turnNote(plan.turn);
    L.push(`This design was made with the hoop turned on screen. The file is turned ${note.by} to match`);
    L.push(`the hoop on the machine: ${note.sits}.`);
    L.push('(The Top end of the hoop is the one farthest from you on the machine.)');
    L.push('');
  }
  plan.files.forEach((f, i) => {
    L.push(`${plan.multi ? `STEP ${i + 1}: hoop position ${f.field.label.toUpperCase()}` : 'FILE'}`);
    L.push(`  File:     ${f.name}`);
    L.push(`  Stitches: ${f.stats.stitches.toLocaleString()}    Size: ${mm(f.stats.width)} x ${mm(f.stats.height)} mm`);
    if (plan.multi && !opts.tacks && f.offset) {
      const { dx, dy } = f.offset;
      L.push(`  Move the pattern on the machine: ${mm(Math.abs(dx))} mm ${dx >= 0 ? 'RIGHT' : 'LEFT'}, ${mm(Math.abs(dy))} mm ${dy >= 0 ? 'DOWN' : 'UP'} from centre.`);
    }
    L.push('  Threads in order:');
    threadList(f).forEach((t, k) => L.push(`    ${k + 1}. ${t}`));
    L.push('');
  });
  L.push('Colours are the nearest Brother thread colours; use any thread you like.');
  return L.join('\n');
}
