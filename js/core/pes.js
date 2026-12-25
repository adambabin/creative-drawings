// Brother PES (version 1) writer and PES/PEC reader.
//
// A PES file is a "#PES0001" design section (used by desktop software) followed by a PEC section,
// which is what Brother machines actually sew from.
//
// The PEC stitch list has to be written the way Brother's own software writes it, not merely so
// that viewers can open it. Two things matter and are easy to get wrong (both checked here against
// real files made by Brother software, see tests/tools/crosscheck.py):
//
//  * Stitch positions are counted from the TOP-LEFT CORNER of the design's bounding box. The two
//    16-bit values after the 0x01B0 field say where the first stitch is inside that box. A machine
//    that reads them as such shows a design written "from the centre" shifted by half its size,
//    with most of it outside its own frame.
//  * The first header field of a version 1 file says which hoop the design is for:
//    0 = 100 x 100 mm, anything else = 130 x 180 mm.
//
// Apart from those two points the layout follows the open-source pyembroidery library.

import { THREADS } from './threads.js';

import { thinDense } from './density.js';

export const STITCH = 0, JUMP = 1, TRIM = 2, END = 4, COLOR_CHANGE = 5;

const MAX_STITCH = 121;      // 12.1 mm: longer stitches are split so every machine can sew them
export const MIN_STITCH = 4; // 0.4 mm: shorter stitches are merged into their neighbours
const JOIN = 5;              // 0.5 mm: a gap this small is sewn straight across, not jumped
const MAX_MOVE = 1200;       // 120 mm: longer moves are written as several records
                             // (a record holds 12 bits; Brother's own files stay below this)

class Bytes {
  constructor() { this.a = []; }
  get pos() { return this.a.length; }
  u8(v) { this.a.push(v & 0xff); }
  u16(v) { this.a.push(v & 0xff, (v >> 8) & 0xff); }
  u16be(v) { this.a.push((v >> 8) & 0xff, v & 0xff); }
  u24(v) { this.a.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff); }
  u32(v) { this.a.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff); }
  f32(v) {
    const b = new Uint8Array(new Float32Array([v]).buffer);
    this.a.push(b[0], b[1], b[2], b[3]);
  }
  str(s) { for (let i = 0; i < s.length; i++) this.a.push(s.charCodeAt(i) & 0xff); }
  raw(arr) { for (const v of arr) this.a.push(v & 0xff); }
  fill(v, n) { for (let i = 0; i < n; i++) this.a.push(v); }
  patch16(pos, v) { this.a[pos] = v & 0xff; this.a[pos + 1] = (v >> 8) & 0xff; }
  patch24(pos, v) { this.a[pos] = v & 0xff; this.a[pos + 1] = (v >> 8) & 0xff; this.a[pos + 2] = (v >> 16) & 0xff; }
  patch32(pos, v) { this.patch24(pos, v); this.a[pos + 3] = (v >>> 24) & 0xff; }
  done() { return Uint8Array.from(this.a); }
}

// ---------------------------------------------------------------- runs -> machine commands
// Round to machine units (0.1 mm) and take out stitches that are too short to sew cleanly: needle
// holes closer together than `min` only pile thread up in one spot. The line keeps its shape and
// both of its ends.
export function cleanStitches(pts, min = MIN_STITCH) {
  const out = [];
  for (const p of pts) {
    const q = { x: Math.round(p.x) + 0, y: Math.round(p.y) + 0 }; // (+ 0 turns a rounded -0 into 0)
    const prev = out[out.length - 1];
    if (prev && Math.hypot(q.x - prev.x, q.y - prev.y) < min) continue;
    out.push(q);
  }
  if (!out.length) return out;
  const z = pts[pts.length - 1];
  const end = { x: Math.round(z.x) + 0, y: Math.round(z.y) + 0 };
  const last = out[out.length - 1];
  if (last.x !== end.x || last.y !== end.y) {
    // the true end was merged away: move the last stitch onto it, unless that makes it too short
    if (out.length >= 2 && Math.hypot(end.x - out[out.length - 2].x, end.y - out[out.length - 2].y) >= min) out[out.length - 1] = end;
  }
  return out;
}

// runs: [{ pts: [{x,y}], color: paletteIndex, stopBefore?: bool }]
// Returns { cmds: [[x, y, command]], colors: [paletteIndex per thread], merged, thinned } in integer
// 0.1 mm units. `merged` counts the too-short stitches that were taken out.
// `thin`: a number of needle holes per square millimetre; spots denser than that are thinned out
// (see density.js) and `thinned` says what was done: { removed, moved, before, after }.
export function runsToCommands(runs, { dx = 0, dy = 0, minStitch = MIN_STITCH, thin = 0 } = {}) {
  // 1. what each run adds to the file: the needle holes it sews, and how the needle gets to the first
  const parts = [];
  let last = null;
  let lastColor = null;
  let merged = 0;
  for (const run of runs) {
    const clean = cleanStitches(run.pts.map((p) => ({ x: p.x + dx, y: p.y + dy })), minStitch);
    merged += Math.max(0, run.pts.length - clean.length);
    if (clean.length < 2) continue; // nothing left to sew: a single needle hole is only a knot
    const pts = [clean[0]];
    for (let k = 1; k < clean.length; k++) {
      const prev = clean[k - 1], q = clean[k];
      // split over-long stitches
      const d = Math.hypot(q.x - prev.x, q.y - prev.y);
      if (d > MAX_STITCH) {
        const n = Math.ceil(d / MAX_STITCH);
        for (let i = 1; i < n; i++) pts.push({ x: Math.round(prev.x + ((q.x - prev.x) * i) / n) + 0, y: Math.round(prev.y + ((q.y - prev.y) * i) / n) + 0 });
      }
      pts.push(q);
    }
    const first = pts[0];
    let how = 'sew', from = 0;
    if (lastColor === null) how = 'start';
    else if (run.color !== lastColor || run.stopBefore) how = 'color';
    else {
      const gap = Math.hypot(first.x - last.x, first.y - last.y);
      if (gap > JOIN) how = 'jump';
      else if (gap < minStitch) {
        // starts where the last run ended: sew straight on (and skip a too-short first stitch)
        from = 1;
        while (from < pts.length - 1 && Math.hypot(pts[from].x - last.x, pts[from].y - last.y) < minStitch) { from++; merged++; }
      }
    }
    parts.push({ how, color: run.color, pts: from ? pts.slice(from) : pts });
    last = pts[pts.length - 1];
    lastColor = run.color;
  }

  // 2. thin out dense spots, if asked
  const thinned = thin > 0 ? thinDense(parts.map((part) => part.pts), { limit: thin, min: minStitch, maxStitch: MAX_STITCH }) : null;

  // 3. the commands
  const cmds = [];
  const colors = [];
  let prev = null;
  for (const part of parts) {
    const first = part.pts[0];
    if (part.how === 'start') { colors.push(part.color); cmds.push([first.x, first.y, JUMP]); }
    else if (part.how === 'color') { colors.push(part.color); cmds.push([prev.x, prev.y, COLOR_CHANGE], [first.x, first.y, JUMP]); }
    else if (part.how === 'jump') cmds.push([first.x, first.y, JUMP]);
    for (const q of part.pts) cmds.push([q.x, q.y, STITCH]);
    prev = part.pts[part.pts.length - 1];
  }
  if (prev) cmds.push([prev.x, prev.y, END]);
  return { cmds, colors, merged, thinned };
}

export function commandBounds(cmds) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of cmds) {
    if (c[0] < x0) x0 = c[0];
    if (c[0] > x1) x1 = c[0];
    if (c[1] < y0) y0 = c[1];
    if (c[1] > y1) y1 = c[1];
  }
  return [x0, y0, x1, y1];
}

export function commandStats(cmds, colors) {
  let stitches = 0, jumps = 0;
  for (const c of cmds) { if (c[2] === STITCH) stitches++; else if (c[2] === JUMP) jumps++; }
  const b = cmds.length ? commandBounds(cmds) : [0, 0, 0, 0];
  return { stitches, jumps, colors: colors.length, width: b[2] - b[0], height: b[3] - b[1], bounds: b };
}

// Where the needle goes down, as the machine would sew these commands: one list of points per
// colour block. `j` marks a point reached by a move (no thread laid on the way there).
export function needlePoints(cmds) {
  const blocks = [[]];
  let moved = true;
  for (const c of cmds) {
    if (c[2] === STITCH) { blocks[blocks.length - 1].push(moved ? { x: c[0], y: c[1], j: true } : { x: c[0], y: c[1] }); moved = false; }
    else if (c[2] === JUMP) moved = true;
    else if (c[2] === COLOR_CHANGE) { blocks.push([]); moved = true; }
  }
  return blocks;
}

// ---------------------------------------------------------------- PEC section
const ICON_BLANK = (() => {
  const rows = [[0x00, 0x00, 0x00, 0x00, 0x00, 0x00], [0xf0, 0xff, 0xff, 0xff, 0xff, 0x0f], [0x08, 0x00, 0x00, 0x00, 0x00, 0x10], [0x04, 0x00, 0x00, 0x00, 0x00, 0x20]];
  for (let i = 0; i < 30; i++) rows.push([0x02, 0x00, 0x00, 0x00, 0x00, 0x40]);
  rows.push([0x04, 0x00, 0x00, 0x00, 0x00, 0x20], [0x08, 0x00, 0x00, 0x00, 0x00, 0x10], [0xf0, 0xff, 0xff, 0xff, 0xff, 0x0f], [0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  return rows.flat();
})();

function drawScaled(ext, points, graphic, buffer) {
  const stride = 6, gw = 48, gh = 38;
  let w = ext[2] - ext[0], h = ext[3] - ext[1];
  if (w === 0) w = 1;
  if (h === 0) h = 1;
  const scale = Math.min((gw - buffer) / w, (gh - buffer) / h);
  const tx = -((ext[2] + ext[0]) / 2) * scale + gw / 2;
  const ty = -((ext[3] + ext[1]) / 2) * scale + gh / 2;
  for (const p of points) {
    const x = Math.floor(p[0] * scale + tx), y = Math.floor(p[1] * scale + ty);
    if (x < 0 || x >= gw || y < 0 || y >= gh) continue;
    graphic[y * stride + (x >> 3)] |= 1 << (x % 8);
  }
}

function pecValue(out, value, long, flag) {
  if (!long && value > -64 && value < 63) out.u8(value & 0x7f);
  else {
    let v = (value & 0x0fff) | 0x8000 | (flag << 8);
    out.u8((v >> 8) & 0xff);
    out.u8(v & 0xff);
  }
}

// A move without sewing. `flag`: 0x10 for the move after a colour change (the thread is already
// cut), 0x20 for a move inside a colour, which is how Brother's own files mark the two.
function pecMove(out, dx, dy, flag) {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / MAX_MOVE));
  let px = 0, py = 0;
  for (let i = 1; i <= n; i++) {
    const qx = Math.round((dx * i) / n), qy = Math.round((dy * i) / n);
    pecValue(out, qx - px, true, flag); pecValue(out, qy - py, true, flag);
    px = qx; py = qy;
  }
}

// The stitch list proper. It starts AT the first stitch (x0, y0): the two header words written
// just before it have already said where that is inside the design box.
function pecEncode(out, cmds, x0, y0) {
  let colorTwo = true, landing = true, afterColor = false, started = false;
  let xx = x0, yy = y0;
  for (const c of cmds) {
    const dx = c[0] - xx, dy = c[1] - yy;
    switch (c[2]) {
      case STITCH:
        // after a move the needle first goes down where it landed, then sews on from there
        if (landing && (dx !== 0 || dy !== 0)) { pecValue(out, 0, false, 0); pecValue(out, 0, false, 0); }
        landing = false; afterColor = false; started = true;
        pecValue(out, dx, false, 0); pecValue(out, dy, false, 0);
        xx = c[0]; yy = c[1];
        break;
      case JUMP:
        if (!started) break; // the way to the first stitch is in the header words
        if (dx !== 0 || dy !== 0) pecMove(out, dx, dy, afterColor ? 0x10 : 0x20);
        landing = true;
        xx = c[0]; yy = c[1];
        break;
      case COLOR_CHANGE:
        out.u8(0xfe); out.u8(0xb0); out.u8(colorTwo ? 2 : 1);
        colorTwo = !colorTwo;
        afterColor = true; landing = true;
        break;
      case END:
        out.u8(0xff);
        return;
      default:
        break;
    }
  }
}

function writePec(out, cmds, colors, name) {
  const ext = commandBounds(cmds);
  const label = String(name || 'Untitled').replace(/[^\x20-\x7e]/g, '').slice(0, 8);
  out.str('LA:' + label.padEnd(16, ' ') + '\r');
  out.fill(0x20, 12); out.u8(0xff); out.u8(0x00);
  out.u8(6); out.u8(38);
  if (colors.length) {
    out.fill(0x20, 12);
    out.u8(colors.length - 1);
    out.raw(colors);
  } else {
    out.raw([0x20, 0x20, 0x20, 0x20, 0x64, 0x20, 0x00, 0x20, 0x00, 0x20, 0x20, 0x20, 0xff]);
  }
  out.fill(0x20, 463 - colors.length);

  const start = out.pos;
  out.u8(0); out.u8(0);
  out.u24(0);
  out.raw([0x31, 0xff, 0xf0]);
  out.u16(Math.round(ext[2] - ext[0]));
  out.u16(Math.round(ext[3] - ext[1]));
  out.u16(0x1e0);
  out.u16(0x1b0);
  // where the first stitch is, counted from the top-left corner of the design box
  const first = cmds.find((c) => c[2] === STITCH) || [ext[0], ext[1]];
  const fx = Math.round(first[0] - ext[0]), fy = Math.round(first[1] - ext[1]);
  if (fx > 0xfff || fy > 0xfff) throw new Error('This design is too large for a PES file (more than 409 mm).');
  out.u16be(0x9000 | fx);
  out.u16be(0x9000 | fy);
  pecEncode(out, cmds, first[0], first[1]);
  out.patch24(start + 2, out.pos - start);

  // thumbnails: whole design, then one per colour (drawn from the box corner, like the stitches)
  const box = [0, 0, ext[2] - ext[0], ext[3] - ext[1]];
  const rel = cmds.map((c) => [c[0] - ext[0], c[1] - ext[1], c[2]]);
  const all = ICON_BLANK.slice();
  drawScaled(box, rel.filter((c) => c[2] === STITCH), all, 4);
  out.raw(all);
  let block = [];
  const flush = () => {
    const g = ICON_BLANK.slice();
    drawScaled(box, block.filter((c) => c[2] === STITCH), g, 5);
    out.raw(g);
    block = [];
  };
  for (const c of rel) {
    block.push(c);
    if (c[2] === COLOR_CHANGE) flush();
  }
  if (block.length) flush();
}

// ---------------------------------------------------------------- PES v1 design section
function commandBlocks(cmds) {
  const blocks = [];
  let lastPos = 0, lastCmd = -1;
  cmds.forEach((c, pos) => {
    if (c[2] === lastCmd || lastCmd === -1) { lastCmd = c[2]; return; }
    lastCmd = c[2];
    blocks.push(cmds.slice(lastPos, pos));
    lastPos = pos;
  });
  blocks.push(cmds.slice(lastPos));
  return blocks;
}

function writePesBlocks(out, cmds, colors, left, top, right, bottom, cx, cy) {
  const width = right - left, height = bottom - top;
  out.u16(7); out.str('CEmbOne');
  out.fill(0, 16);
  out.f32(1); out.f32(0); out.f32(0); out.f32(1);
  out.f32(350 + 1300 / 2 - width / 2);
  out.f32(100 + height + 1800 / 2 - height / 2);
  out.u16(1); out.u16(0); out.u16(0);
  out.u16(Math.trunc(width)); out.u16(Math.trunc(height));
  out.fill(0, 8);
  const placeholder = out.pos;
  out.u16(0);
  out.u16(0xffff); out.u16(0x0000);

  out.u16(7); out.str('CSewSeg');
  const adjX = left + cx, adjY = bottom + cy;
  let section = 0, colorIndex = 0, colorCode = colors[colorIndex++] ?? 20;
  let prevCode = -1, flag = -1, sx = left + cx, sy = top + cy; // like the stitch list, the design section starts at the top-left corner
  const colorlog = [];
  for (const blk of commandBlocks(cmds)) {
    const cmd = blk[0][2];
    let seg, f;
    if (cmd === JUMP) {
      const lastP = blk[blk.length - 1];
      seg = [[sx - adjX, sy - adjY], [lastP[0] - adjX, lastP[1] - adjY]];
      f = 1;
    } else if (cmd === COLOR_CHANGE) {
      colorCode = colors[colorIndex++] ?? colorCode;
      continue;
    } else if (cmd === STITCH) {
      seg = [];
      for (const s of blk) { sx = s[0]; sy = s[1]; seg.push([sx - adjX, sy - adjY]); }
      f = 0;
    } else continue;
    if (flag !== -1) out.u16(0x8003);
    flag = f;
    if (prevCode !== colorCode) { colorlog.push([section, colorCode]); prevCode = colorCode; }
    out.u16(flag); out.u16(colorCode); out.u16(seg.length);
    for (const s of seg) { out.u16(Math.trunc(s[0])); out.u16(Math.trunc(s[1])); }
    section++;
  }
  out.u16(colorlog.length);
  for (const l of colorlog) { out.u16(l[0]); out.u16(l[1]); }
  out.patch16(placeholder, section);
  out.u16(0); out.u16(0);
}

// cmds/colors as produced by runsToCommands(). `truncated` writes only the machine (PEC) part.
export function writePES(cmds, colors, name = 'Untitled', { truncated = false } = {}) {
  const out = new Bytes();
  out.str('#PES0001');
  if (truncated) {
    out.raw([0x16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    writePec(out, cmds, colors, name);
    return out.done();
  }
  const ext = commandBounds(cmds);
  const cx = (ext[2] + ext[0]) / 2, cy = (ext[3] + ext[1]) / 2;
  const pecPos = out.pos;
  out.u32(0);
  // hoop: 0 = 100 x 100 mm, 1 = 130 x 180 mm
  out.u16(ext[2] - ext[0] <= 1000 && ext[3] - ext[1] <= 1000 ? 0 : 1); out.u16(1); out.u16(1);
  out.u16(0xffff); out.u16(0);
  writePesBlocks(out, cmds, colors, ext[0] - cx, ext[1] - cy, ext[2] - cx, ext[3] - cy, cx, cy);
  out.patch32(pecPos, out.pos);
  writePec(out, cmds, colors, name);
  return out.done();
}

// ---------------------------------------------------------------- reader
const signed12 = (b) => { b &= 0xfff; return b > 0x7ff ? b - 0x1000 : b; };
const signed7 = (b) => (b > 63 ? b - 128 : b);
const text = (d, a, b) => String.fromCharCode(...d.subarray(a, b));

// Take a PES / PEC file apart exactly as it is stored. Nothing is corrected or moved: this is what
// the export check and the importer both build on.
//   width, height   the design box in the header (0.1 mm)
//   words           the two 16-bit values in front of the stitch list
//   start           where the first stitch is inside the box, when those values say so
//   records         every entry of the stitch list: { kind: 'stitch' | 'move' | 'color', dx, dy, flag, x, y }
//   blocks          needle points per colour block, counted from the box's top-left corner
export function decodePES(buffer) {
  const d = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const sig = text(d, 0, 8);
  let pec;
  if (sig === '#PEC0001') pec = 8;
  else if (sig.startsWith('#PES')) pec = (d[8] | (d[9] << 8) | (d[10] << 16) | (d[11] << 24)) >>> 0;
  else throw new Error('This does not look like a PES file.');
  if (pec <= 0 || pec + 532 > d.length) throw new Error('The PES file has no stitch section.');
  const out = { signature: sig, size: d.length, pec };
  out.hoop = sig === '#PES0001' && pec > 22 ? d[12] | (d[13] << 8) : null; // (a stitch-section-only file has no design header)
  out.labelTag = text(d, pec, pec + 3);
  out.name = text(d, pec + 3, pec + 19).trim();
  out.labelEnd = d[pec + 19];
  out.thumb = { stride: d[pec + 34], height: d[pec + 35] };
  const changes = d[pec + 48];
  const count = (changes + 1) & 0xff;
  out.colors = Array.from(d.subarray(pec + 49, pec + 49 + count));
  out.padded = d.subarray(pec + 49 + count, pec + 512).every((v) => v === 0x20) && d.subarray(pec + 20, pec + 32).every((v) => v === 0x20);
  const blk = pec + 512;
  out.blockLength = d[blk + 2] | (d[blk + 3] << 8) | (d[blk + 4] << 16);
  out.marker = Array.from(d.subarray(blk + 5, blk + 8));
  const s16 = (o) => { const v = d[o] | (d[o + 1] << 8); return v > 0x7fff ? v - 0x10000 : v; };
  out.width = s16(blk + 8);
  out.height = s16(blk + 10);
  out.fixed = [d[blk + 12] | (d[blk + 13] << 8), d[blk + 14] | (d[blk + 15] << 8)];
  const w1 = (d[blk + 16] << 8) | d[blk + 17], w2 = (d[blk + 18] << 8) | d[blk + 19];
  out.words = [w1, w2];
  // Brother's files carry 0x9000 | x and 0x9000 | y here: the first stitch inside the box
  out.hasStart = (w1 & 0xf000) === 0x9000 && (w2 & 0xf000) === 0x9000;
  out.start = out.hasStart ? { x: w1 & 0xfff, y: w2 & 0xfff } : { x: 0, y: 0 };

  let pos = out.hasStart ? blk + 20 : blk + 16;
  let x = out.start.x, y = out.start.y, moved = true;
  const records = [];
  const blocks = [[]];
  out.ended = false;
  while (pos < d.length) {
    let v1 = d[pos++];
    if (v1 === 0xff) { out.ended = true; break; }
    if (pos >= d.length) break;
    let v2 = d[pos++];
    if (v1 === 0xfe && v2 === 0xb0) {
      records.push({ kind: 'color', toggle: d[pos++], x, y });
      blocks.push([]);
      moved = true;
      continue;
    }
    let flag = 0, dx, dy;
    if (v1 & 0x80) { flag |= v1 & 0x70; dx = signed12((v1 << 8) | v2); v2 = d[pos++]; } else dx = signed7(v1);
    if (v2 & 0x80) { flag |= v2 & 0x70; dy = signed12((v2 << 8) | d[pos++]); } else dy = signed7(v2);
    x += dx; y += dy;
    if (flag & 0x30) { records.push({ kind: 'move', dx, dy, flag, x, y }); moved = true; continue; }
    records.push({ kind: 'stitch', dx, dy, flag, x, y, landing: moved });
    blocks[blocks.length - 1].push(moved ? { x, y, j: true } : { x, y });
    moved = false;
  }
  out.streamEnd = pos;
  out.records = records;
  out.blocks = blocks;
  out.thumbBytes = d.length - (blk + out.blockLength);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (const b of blocks) for (const q of b) { n++; if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
  out.stitches = n;
  out.bounds = n ? { x0, y0, x1, y1 } : null;
  return out;
}

// For importing: colour blocks of stitches with the design centred on (0, 0), which is how a
// machine places a file it loads. Files that say where their first stitch is (Brother's own, and
// this app's) are centred on their design box; anything else on the stitches themselves.
export function readPES(buffer) {
  const f = decodePES(buffer);
  const b = f.bounds;
  let cx = 0, cy = 0;
  if (b) {
    const inBox = f.hasStart && b.x0 >= -2 && b.y0 >= -2 && b.x1 <= f.width + 2 && b.y1 <= f.height + 2;
    cx = inBox ? f.width / 2 : (b.x0 + b.x1) / 2;
    cy = inBox ? f.height / 2 : (b.y0 + b.y1) / 2;
  }
  const blocks = [];
  f.blocks.forEach((pts, i) => {
    const raw = f.colors[i] ?? f.colors[f.colors.length - 1];
    const color = raw === undefined ? 20 : (raw % THREADS.length) || 20;
    const stitches = [];
    for (const q of pts) {
      const p = { x: q.x - cx, y: q.y - cy };
      const last = stitches[stitches.length - 1];
      if (last && !q.j && last.x === p.x && last.y === p.y) continue;
      stitches.push(q.j && stitches.length ? { ...p, j: true } : p);
    }
    if (stitches.length) blocks.push({ color, stitches });
  });
  return { name: f.name, blocks };
}
