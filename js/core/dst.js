// Tajima DST reader (stitches only: DST files carry no thread colours).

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

export function readDST(buffer) {
  const d = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (d.length < 515) throw new Error('This does not look like a DST file.');
  let name = '';
  const head = String.fromCharCode(...d.subarray(0, 20));
  const m = /LA:([^\r\n]*)/.exec(head);
  if (m) name = m[1].trim();
  const blocks = [];
  let ci = 0;
  let cur = { color: DEFAULT_COLOR_CYCLE[0], stitches: [] };
  let x = 0, y = 0, jumped = true;
  for (let pos = 512; pos + 2 < d.length; pos += 3) {
    const b0 = d[pos], b1 = d[pos + 1], b2 = d[pos + 2];
    x += decodeDx(b0, b1, b2);
    y += decodeDy(b0, b1, b2);
    if ((b2 & 0xf3) === 0xf3) break;
    if ((b2 & 0xc3) === 0xc3) {
      if (cur.stitches.length) blocks.push(cur);
      ci++;
      cur = { color: DEFAULT_COLOR_CYCLE[ci % DEFAULT_COLOR_CYCLE.length], stitches: [] };
      jumped = true;
      continue;
    }
    if ((b2 & 0x83) === 0x83) { jumped = true; continue; }
    const last = cur.stitches[cur.stitches.length - 1];
    if (last && !jumped && last.x === x && last.y === y) continue;
    cur.stitches.push(jumped && cur.stitches.length ? { x, y, j: true } : { x, y });
    jumped = false;
  }
  if (cur.stitches.length) blocks.push(cur);
  return { name, blocks };
}
