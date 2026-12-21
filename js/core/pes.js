// Brother PES (version 1) writer and PES/PEC reader.
//
// A PES file is a "#PES0001" design section (used by desktop software) followed by a PEC section,
// which is what Brother machines actually sew from. The layout here follows the widely used
// open-source implementation in pyembroidery, and the test-suite checks that this writer produces
// byte-identical files for the same stitches.

import { THREADS } from './threads.js';

export const STITCH = 0, JUMP = 1, TRIM = 2, END = 4, COLOR_CHANGE = 5;

const MAX_STITCH = 121; // 12.1 mm: longer stitches are split so every machine can sew them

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
// runs: [{ pts: [{x,y}], color: paletteIndex, stopBefore?: bool }]
// Returns { cmds: [[x, y, command]], colors: [paletteIndex per thread] } in integer 0.1 mm units.
export function runsToCommands(runs, { dx = 0, dy = 0 } = {}) {
  const cmds = [];
  const colors = [];
  let last = null;
  let lastColor = null;
  for (const run of runs) {
    const pts = [];
    for (const p of run.pts) {
      const q = { x: Math.round(p.x + dx), y: Math.round(p.y + dy) };
      const prev = pts[pts.length - 1];
      if (prev && prev.x === q.x && prev.y === q.y) continue;
      if (prev) {
        // split over-long stitches
        const d = Math.hypot(q.x - prev.x, q.y - prev.y);
        if (d > MAX_STITCH) {
          const n = Math.ceil(d / MAX_STITCH);
          for (let i = 1; i < n; i++) pts.push({ x: Math.round(prev.x + ((q.x - prev.x) * i) / n), y: Math.round(prev.y + ((q.y - prev.y) * i) / n) });
        }
      }
      pts.push(q);
    }
    if (!pts.length) continue;
    const first = pts[0];
    if (lastColor === null) {
      colors.push(run.color);
      cmds.push([first.x, first.y, JUMP], [first.x, first.y, STITCH]);
    } else if (run.color !== lastColor || run.stopBefore) {
      colors.push(run.color);
      cmds.push([last.x, last.y, COLOR_CHANGE], [first.x, first.y, JUMP], [first.x, first.y, STITCH]);
    } else if (Math.abs(first.x - last.x) <= 1 && Math.abs(first.y - last.y) <= 1) {
      if (first.x !== last.x || first.y !== last.y) cmds.push([first.x, first.y, STITCH]);
    } else {
      cmds.push([first.x, first.y, JUMP], [first.x, first.y, STITCH]);
    }
    for (let i = 1; i < pts.length; i++) cmds.push([pts[i].x, pts[i].y, STITCH]);
    last = pts[pts.length - 1];
    lastColor = run.color;
  }
  if (last) cmds.push([last.x, last.y, END]);
  return { cmds, colors };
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

function pecEncode(out, cmds) {
  let colorTwo = true, jumping = true, init = true;
  let xx = 0, yy = 0;
  for (const c of cmds) {
    const dx = c[0] - xx, dy = c[1] - yy;
    xx += dx; yy += dy;
    switch (c[2]) {
      case STITCH:
        if (jumping) {
          if (dx !== 0 && dy !== 0) { pecValue(out, 0, false, 0); pecValue(out, 0, false, 0); }
          jumping = false;
        }
        pecValue(out, dx, false, 0); pecValue(out, dy, false, 0);
        break;
      case JUMP: {
        jumping = true;
        const flag = init ? 0x10 : 0x20;
        pecValue(out, dx, true, flag); pecValue(out, dy, true, flag);
        break;
      }
      case COLOR_CHANGE:
        if (jumping) { pecValue(out, 0, false, 0); pecValue(out, 0, false, 0); jumping = false; }
        out.u8(0xfe); out.u8(0xb0); out.u8(colorTwo ? 2 : 1);
        colorTwo = !colorTwo;
        break;
      case END:
        out.u8(0xff);
        return;
      default:
        break;
    }
    init = false;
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
  pecEncode(out, cmds);
  out.patch24(start + 2, out.pos - start);

  // thumbnails: whole design, then one per colour
  const all = ICON_BLANK.slice();
  drawScaled(ext, cmds.filter((c) => c[2] === STITCH), all, 4);
  out.raw(all);
  let block = [];
  const flush = () => {
    const g = ICON_BLANK.slice();
    drawScaled(ext, block.filter((c) => c[2] === STITCH), g, 5);
    out.raw(g);
    block = [];
  };
  for (const c of cmds) {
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
  let prevCode = -1, flag = -1, sx = 0, sy = 0;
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
  out.u16(1); out.u16(1); out.u16(1);
  out.u16(0xffff); out.u16(0);
  writePesBlocks(out, cmds, colors, ext[0] - cx, ext[1] - cy, ext[2] - cx, ext[3] - cy, cx, cy);
  out.patch32(pecPos, out.pos);
  writePec(out, cmds, colors, name);
  return out.done();
}

// ---------------------------------------------------------------- reader
const signed12 = (b) => { b &= 0xfff; return b > 0x7ff ? b - 0x1000 : b; };
const signed7 = (b) => (b > 63 ? b - 128 : b);

function readPec(d, pos) {
  const name = String.fromCharCode(...d.subarray(pos + 3, pos + 19)).trim();
  pos += 3 + 16 + 0x0f;
  pos += 2; // icon stride + height
  pos += 0x0c;
  const colorChanges = d[pos++];
  const count = (colorChanges + 1) & 0xff;
  const colors = Array.from(d.subarray(pos, pos + count)).map((v) => (v % THREADS.length) || 20);
  pos += count;
  pos += 0x1d0 - colorChanges;
  pos += 3; // graphics offset
  pos += 0x0b;

  const blocks = [];
  let cur = { color: colors[0] ?? 20, stitches: [] };
  let x = 0, y = 0, jumped = true, ci = 0;
  while (pos + 1 < d.length) {
    let v1 = d[pos++], v2 = d[pos++];
    if (v1 === 0xff && v2 === 0x00) break;
    if (v1 === 0xfe && v2 === 0xb0) {
      pos++;
      if (cur.stitches.length) blocks.push(cur);
      ci++;
      cur = { color: colors[ci] ?? colors[colors.length - 1] ?? 20, stitches: [] };
      jumped = true;
      continue;
    }
    let jump = false, dx, dy;
    if (v1 & 0x80) {
      if (v1 & 0x30) jump = true;
      dx = signed12((v1 << 8) | v2);
      v2 = d[pos++];
    } else dx = signed7(v1);
    if (v2 & 0x80) {
      if (v2 & 0x30) jump = true;
      dy = signed12((v2 << 8) | d[pos++]);
    } else dy = signed7(v2);
    x += dx; y += dy;
    if (jump) { jumped = true; continue; }
    const last = cur.stitches[cur.stitches.length - 1];
    if (last && !jumped && last.x === x && last.y === y) continue;
    cur.stitches.push(jumped && cur.stitches.length ? { x, y, j: true } : { x, y });
    jumped = false;
  }
  if (cur.stitches.length) blocks.push(cur);
  return { name, blocks };
}

export function readPES(buffer) {
  const d = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const sig = String.fromCharCode(...d.subarray(0, 8));
  if (sig === '#PEC0001') return readPec(d, 8);
  if (!sig.startsWith('#PES')) throw new Error('This does not look like a PES file.');
  const pecPos = d[8] | (d[9] << 8) | (d[10] << 16) | (d[11] << 24);
  if (pecPos <= 0 || pecPos >= d.length) throw new Error('The PES file has no stitch section.');
  return readPec(d, pecPos);
}
