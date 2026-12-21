// Brother embroidery thread palette as used by the PEC section of a PES file.
// The machine only knows these 64 slots, so the app picks colours from this list.
// Index 0 is unused; indices 1..64 are the values written to the file.

const RAW = [
  null,
  [14, 31, 124, 'Prussian Blue'],
  [10, 85, 163, 'Blue'],
  [0, 135, 119, 'Teal Green'],
  [75, 107, 175, 'Cornflower Blue'],
  [237, 23, 31, 'Red'],
  [209, 92, 0, 'Reddish Brown'],
  [145, 54, 151, 'Magenta'],
  [228, 154, 203, 'Light Lilac'],
  [145, 95, 172, 'Lilac'],
  [158, 214, 125, 'Mint Green'],
  [232, 169, 0, 'Deep Gold'],
  [254, 186, 53, 'Orange'],
  [255, 255, 0, 'Yellow'],
  [112, 188, 31, 'Lime Green'],
  [186, 152, 0, 'Brass'],
  [168, 168, 168, 'Silver'],
  [125, 111, 0, 'Russet Brown'],
  [255, 255, 179, 'Cream Brown'],
  [79, 85, 86, 'Pewter'],
  [0, 0, 0, 'Black'],
  [11, 61, 145, 'Ultramarine'],
  [119, 1, 118, 'Royal Purple'],
  [41, 49, 51, 'Dark Gray'],
  [42, 19, 1, 'Dark Brown'],
  [246, 74, 138, 'Deep Rose'],
  [178, 118, 36, 'Light Brown'],
  [252, 187, 197, 'Salmon Pink'],
  [254, 55, 15, 'Vermilion'],
  [240, 240, 240, 'White'],
  [106, 28, 138, 'Violet'],
  [168, 221, 196, 'Seacrest'],
  [37, 132, 187, 'Sky Blue'],
  [254, 179, 67, 'Pumpkin'],
  [255, 243, 107, 'Cream Yellow'],
  [208, 166, 96, 'Khaki'],
  [209, 84, 0, 'Clay Brown'],
  [102, 186, 73, 'Leaf Green'],
  [19, 74, 70, 'Peacock Blue'],
  [135, 135, 135, 'Gray'],
  [216, 204, 198, 'Warm Gray'],
  [67, 86, 7, 'Dark Olive'],
  [253, 217, 222, 'Flesh Pink'],
  [249, 147, 188, 'Pink'],
  [0, 56, 34, 'Deep Green'],
  [178, 175, 212, 'Lavender'],
  [104, 106, 176, 'Wisteria Violet'],
  [239, 227, 185, 'Beige'],
  [247, 56, 102, 'Carmine'],
  [181, 75, 100, 'Amber Red'],
  [19, 43, 26, 'Olive Green'],
  [199, 1, 86, 'Dark Fuchsia'],
  [254, 158, 50, 'Tangerine'],
  [168, 222, 235, 'Light Blue'],
  [0, 103, 62, 'Emerald Green'],
  [78, 41, 144, 'Purple'],
  [47, 126, 32, 'Moss Green'],
  [255, 204, 204, 'Flesh Pink'],
  [255, 217, 17, 'Harvest Gold'],
  [9, 91, 166, 'Electric Blue'],
  [240, 249, 112, 'Lemon Yellow'],
  [227, 243, 91, 'Fresh Green'],
  [255, 153, 0, 'Orange'],
  [255, 240, 141, 'Cream Yellow'],
  [255, 200, 200, 'Applique'],
];

const hex2 = (v) => v.toString(16).padStart(2, '0');

export const THREADS = RAW.map((t, i) =>
  t ? { index: i, r: t[0], g: t[1], b: t[2], name: t[3], hex: `#${hex2(t[0])}${hex2(t[1])}${hex2(t[2])}` } : null
);

export const threadHex = (index) => (THREADS[index] || THREADS[20]).hex;
export const threadName = (index) => (THREADS[index] || THREADS[20]).name;

// "Red-mean" colour distance, the same metric common embroidery libraries use.
function colorDistance(r1, g1, b1, r2, g2, b2) {
  const rm = Math.round((r1 + r2) / 2);
  const r = r1 - r2, g = g1 - g2, b = b1 - b2;
  return (((512 + rm) * r * r) >> 8) + 4 * g * g + (((767 - rm) * b * b) >> 8);
}

export function nearestThread(r, g, b) {
  let best = 20, bestD = Infinity;
  for (let i = 1; i < THREADS.length; i++) {
    const t = THREADS[i];
    const d = colorDistance(r, g, b, t.r, t.g, t.b);
    if (d <= bestD) { bestD = d; best = i; }
  }
  return best;
}

export function nearestThreadHex(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex || '');
  if (!m) return 20;
  return nearestThread(parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16));
}
