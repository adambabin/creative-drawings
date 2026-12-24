// Tajima DST reader and writer (stitches only: DST files carry no thread colours).
//
// A DST file is a 512-byte text header followed by 3-byte records. Each record moves the needle by
// at most 12.1 mm in x and y (a balanced-ternary code spread over the three bytes) and says
// whether that move is a stitch, a jump, a stop for the next colour, or the end. Positions are
// counted from where the file starts, with y pointing up; this app writes every file so that this
// starting point is the middle of the design area.

import { STITCH, JUMP, COLOR_CHANGE, END } from './pes.js';

const bit = (b, n) => (b >> n) & 1;

function decodeDx(b0, b1, b2) {
  return bit(b2, 2) * 81 - bit(b2, 3) * 81 + bit(b1, 2) * 27 - bit(b1, 3) * 27 + bit(b0, 2) * 9 - bit(b0, 3) * 9 +
    bit(b1, 0) * 3 - bit(b1, 1) * 3 + bit(b0, 0) - bit(b0, 1);
}
function decodeDy(b0, b1, b2) {
  const y = bit(b2, 5) * 81 - bit(b2, 4) * 81 + bit(b1, 5) * 27 - bit(b1, 4) * 27 + bit(b0, 5) * 9 - bit(b0, 4) * 9 +
    bit(b1, 7) * 3 - bit(b1, 6) * 3 + bit(b0, 7) - bit(b0, 6);
  return -y; // DST has y pointing up
}

// A pleasant default colour order for formats without colour information (Brother palette indices).
export const DEFAULT_COLOR_CYCLE = [20, 5, 2, 56, 12, 30, 43, 24, 32, 13, 7, 39];

// ---------------------------------------------------------------- writer
const DST_MAX = 121;

// One record: bits for +-1, +-3, +-9, +-27, +-81 in each direction. dy is in screen sense (down).
function encodeRecord(dx, dy, kind) {
  let x = dx, y = -dy, b0 = 0, b1 = 0, b2 = 0;
  if (kind === COLOR_CHANGE) return [0, 0, 0xc3];
  if (kind === END) return [0, 0, 0xf3];
  b2 = kind === JUMP ? 0x83 : 0x03;
  if (x > 40) { b2 |= 4; x -= 81; } if (x < -40) { b2 |= 8; x += 81; }
  if (x > 13) { b1 |= 4; x -= 27; } if (x < -13) { b1 |= 8; x += 27; }
  if (x > 4) { b0 |= 4; x -= 9; } if (x < -4) { b0 |= 8; x += 9; }
  if (x > 1) { b1 |= 1; x -= 3; } if (x < -1) { b1 |= 2; x += 3; }
  if (x > 0) { b0 |= 1; x -= 1; } if (x < 0) { b0 |= 2; x += 1; }
  if (y > 40) { b2 |= 0x20; y -= 81; } if (y < -40) { b2 |= 0x10; y += 81; }
  if (y > 13) { b1 |= 0x20; y -= 27; } if (y < -13) { b1 |= 0x10; y += 27; }
  if (y > 4) { b0 |= 0x20; y -= 9; } if (y < -4) { b0 |= 0x10; y += 9; }
  if (y > 1) { b1 |= 0x80; y -= 3; } if (y < -1) { b1 |= 0x40; y += 3; }
  if (y > 0) { b0 |= 0x80; y -= 1; } if (y < 0) { b0 |= 0x40; y += 1; }
  if (x !== 0 || y !== 0) throw new Error('A stitch is too long for a DST file.');
  return [b0, b1, b2];
}

// The commands as DST records: [dx, dy, kind]. A move longer than a record can hold becomes a row
// of jumps, and the needle goes down where each move lands.
export function dstRecords(cmds) {
  const out = [];
  let xx = 0, yy = 0, landing = false;
  const step = (dx, dy, kind) => {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / DST_MAX));
    let px = 0, py = 0;
    for (let i = 1; i <= n; i++) {
      const qx = Math.round((dx * i) / n), qy = Math.round((dy * i) / n);
      out.push([qx - px, qy - py, kind]);
      px = qx; py = qy;
    }
  };
  for (const c of cmds) {
    const dx = c[0] - xx, dy = c[1] - yy;
    if (c[2] === STITCH) {
      if (landing && (dx !== 0 || dy !== 0)) out.push([0, 0, STITCH]);
      landing = false;
      step(dx, dy, STITCH);
      xx = c[0]; yy = c[1];
    } else if (c[2] === JUMP) {
      if (dx !== 0 || dy !== 0) step(dx, dy, JUMP);
      landing = true;
      xx = c[0]; yy = c[1];
    } else if (c[2] === COLOR_CHANGE) {
      out.push([0, 0, COLOR_CHANGE]);
      landing = true;
    } else if (c[2] === END) {
      out.push([0, 0, END]);
      break;
    }
  }
  return out;
}

// cmds as produced by runsToCommands(). Thread colours cannot be stored: every colour change
// becomes a stop, and the machine shows its own colours.
export function writeDST(cmds, name = 'Untitled') {
  const recs = dstRecords(cmds);
  let x = 0, y = 0, x0 = 0, x1 = 0, y0 = 0, y1 = 0, stops = 0;
  for (const r of recs) {
    x += r[0]; y += r[1];
    if (r[2] === COLOR_CHANGE) stops++;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const pad = (v, n) => String(v).padStart(n, ' ');
  const signed = (v) => `${v < 0 ? '-' : '+'}${pad(Math.abs(v), 5)}`;
  const label = String(name || 'Untitled').replace(/[^\x20-\x7e]/g, '').slice(0, 16).padEnd(16, ' ');
  const head = [
    `LA:${label}`, `ST:${pad(recs.length, 7)}`, `CO:${pad(stops, 3)}`,
    // how far the design reaches from the starting point; y counts upwards in a DST file
    `+X:${pad(x1, 5)}`, `-X:${pad(-x0, 5)}`, `+Y:${pad(-y0, 5)}`, `-Y:${pad(y1, 5)}`,
    `AX:${signed(x)}`, `AY:${signed(-y)}`, `MX:${signed(0)}`, `MY:${signed(0)}`, 'PD:******',
  ].map((l) => `${l}\r`).join('');
  const out = new Uint8Array(512 + recs.length * 3);
  out.fill(0x20, 0, 512);
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out[head.length] = 0x1a;
  recs.forEach((r, i) => out.set(encodeRecord(r[0], r[1], r[2]), 512 + i * 3));
  return out;
}

// ---------------------------------------------------------------- reader
// Take a DST file apart exactly as it is stored (y turned to point down, like the rest of the app).
//   header   the text fields, e.g. { LA, ST, CO, '+X', '-X', '+Y', '-Y', AX, AY }
//   records  [{ kind: 'stitch' | 'move' | 'color', dx, dy, x, y }]
//   blocks   needle points per colour block, counted from the starting point
export function decodeDST(buffer) {
  const d = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (d.length < 515) throw new Error('This does not look like a DST file.');
  const header = {};
  const text = String.fromCharCode(...d.subarray(0, 512)).split('\x1a')[0];
  for (const line of text.split(/[\r\n]+/)) { const m = /^(..):(.*)$/.exec(line); if (m) header[m[1]] = m[2]; }
  const records = [];
  const blocks = [[]];
  let x = 0, y = 0, moved = true, ended = false, pos = 512, malformed = 0;
  for (; pos + 2 < d.length; pos += 3) {
    const b0 = d[pos], b1 = d[pos + 1], b2 = d[pos + 2];
    if ((b2 & 0x03) !== 0x03) malformed++; // every record has its two lowest bits set
    if ((b2 & 0xf3) === 0xf3) { if (b0 || b1 || b2 !== 0xf3) malformed++; ended = true; pos += 3; break; }
    const dx = decodeDx(b0, b1, b2), dy = decodeDy(b0, b1, b2);
    x += dx; y += dy;
    if ((b2 & 0xc3) === 0xc3) { records.push({ kind: 'color', dx, dy, x, y }); blocks.push([]); moved = true; continue; }
    if ((b2 & 0x83) === 0x83) { records.push({ kind: 'move', dx, dy, x, y }); moved = true; continue; }
    records.push({ kind: 'stitch', dx, dy, x, y, landing: moved });
    blocks[blocks.length - 1].push(moved ? { x, y, j: true } : { x, y });
    moved = false;
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (const b of blocks) for (const q of b) { n++; if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
  return { header, name: (header.LA || '').trim(), records, blocks, ended, malformed, streamEnd: pos, size: d.length, stitches: n, bounds: n ? { x0, y0, x1, y1 } : null };
}

export function readDST(buffer) {
  const f = decodeDST(buffer);
  const blocks = [];
  f.blocks.forEach((pts) => {
    const stitches = [];
    for (const q of pts) {
      const last = stitches[stitches.length - 1];
      if (last && !q.j && last.x === q.x && last.y === q.y) continue;
      stitches.push(q.j && stitches.length ? { x: q.x, y: q.y, j: true } : { x: q.x, y: q.y });
    }
    if (stitches.length) blocks.push({ color: DEFAULT_COLOR_CYCLE[blocks.length % DEFAULT_COLOR_CYCLE.length], stitches });
  });
  return { name: f.name, blocks };
}
