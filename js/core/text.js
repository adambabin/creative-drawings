// Lettering. Two kinds of bundled, open-licensed fonts:
//   - digitised embroidery fonts (stitchfont.js): every letter was drawn as satin columns by a person
//   - outline fonts (below): ordinary type, whose letter shapes are filled with stitches

import { parse } from '../../vendor/opentype.min.mjs';
import { simplifyRing, bboxOf, bboxUnion } from './geom.js';
import { regenerate, uid } from './model.js';
import { layoutStitchText } from './stitchfont.js';

// Stitch settings of lettering in a digitised font. spacing 0 = the spacing the font was made with.
export const STITCH_FONT_STITCH = { type: 'efont', spacing: 0, pull: 0, underlay: true, locks: true };
const nameOf = (text) => String(text).replace(/\s+/g, ' ').trim().slice(0, 24) || 'Text';

export const FONTS = [
  { id: 'poppins', name: 'Poppins Bold', file: 'fonts/poppins-bold.woff' },
  { id: 'fredoka', name: 'Fredoka (rounded)', file: 'fonts/fredoka-semibold.woff' },
  { id: 'playfair', name: 'Playfair Display (serif)', file: 'fonts/playfair-bold.woff' },
  { id: 'alfa', name: 'Alfa Slab One (block)', file: 'fonts/alfa-slab-one.woff' },
  { id: 'bebas', name: 'Bebas Neue (tall caps)', file: 'fonts/bebas-neue.woff' },
  { id: 'pacifico', name: 'Pacifico (script)', file: 'fonts/pacifico.woff' },
  { id: 'dancing', name: 'Dancing Script (script)', file: 'fonts/dancing-script-bold.woff' },
];

const cache = new Map();

// loader(file) must return an ArrayBuffer; in the browser it defaults to fetch().
export async function loadFont(id, loader) {
  if (cache.has(id)) return cache.get(id);
  const def = FONTS.find((f) => f.id === id) || FONTS[0];
  const load = loader || (async (file) => (await fetch(file)).arrayBuffer());
  const promise = Promise.resolve(load(def.file)).then((buf) => parse(buf));
  cache.set(id, promise);
  try { return await promise; } catch (e) { cache.delete(id); throw e; }
}

function flatten(commands) {
  const rings = [];
  let cur = null, px = 0, py = 0;
  const close = () => { if (cur && cur.length >= 3) { const r = simplifyRing(cur, 0.35); if (r.length >= 3) rings.push(r); } cur = null; };
  for (const c of commands) {
    if (c.type === 'M') { close(); cur = [{ x: c.x, y: c.y }]; px = c.x; py = c.y; }
    else if (c.type === 'L') { cur.push({ x: c.x, y: c.y }); px = c.x; py = c.y; }
    else if (c.type === 'Q') {
      const n = Math.max(3, Math.min(24, Math.ceil((Math.hypot(c.x1 - px, c.y1 - py) + Math.hypot(c.x - c.x1, c.y - c.y1)) / 6)));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        cur.push({ x: u * u * px + 2 * u * t * c.x1 + t * t * c.x, y: u * u * py + 2 * u * t * c.y1 + t * t * c.y });
      }
      px = c.x; py = c.y;
    } else if (c.type === 'C') {
      const n = Math.max(4, Math.min(30, Math.ceil((Math.hypot(c.x1 - px, c.y1 - py) + Math.hypot(c.x2 - c.x1, c.y2 - c.y1) + Math.hypot(c.x - c.x2, c.y - c.y2)) / 6)));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        cur.push({
          x: u * u * u * px + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
          y: u * u * u * py + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
        });
      }
      px = c.x; py = c.y;
    } else if (c.type === 'Z') close();
  }
  close();
  return rings;
}

// Returns glyph outlines ([[ring, ...], ...]) in local coordinates, centred on (0, 0).
// size = height of capital letters in mm; spacing = extra letter spacing in mm.
export function layoutText(font, text, { size = 15, spacing = 0 } = {}) {
  const capRatio = ((font.tables.os2 && font.tables.os2.sCapHeight) || font.unitsPerEm * 0.7) / font.unitsPerEm;
  const fontSize = (size * 10) / capRatio;
  const scale = fontSize / font.unitsPerEm;
  const lineHeight = size * 10 * 1.45;
  const glyphs = [];
  const lines = String(text).split('\n');
  lines.forEach((line, li) => {
    const gs = font.stringToGlyphs(line);
    let x = 0;
    const lineGlyphs = [];
    gs.forEach((g, i) => {
      if (i > 0) x += font.getKerningValue(gs[i - 1], g) * scale + spacing * 10;
      const rings = flatten(g.getPath(x, li * lineHeight, fontSize).commands);
      if (rings.length) lineGlyphs.push(rings);
      x += (g.advanceWidth || 0) * scale;
    });
    // centre the line
    let bb = null;
    for (const rings of lineGlyphs) for (const r of rings) bb = bboxUnion(bb, bboxOf(r));
    if (bb) {
      const cx = (bb.x0 + bb.x1) / 2;
      for (const rings of lineGlyphs) { for (const r of rings) for (const p of r) p.x -= cx; glyphs.push(rings); }
    }
  });
  let bb = null;
  for (const rings of glyphs) for (const r of rings) bb = bboxUnion(bb, bboxOf(r));
  if (bb) {
    const cy = (bb.y0 + bb.y1) / 2;
    for (const rings of glyphs) for (const r of rings) for (const p of r) p.y -= cy;
  }
  return glyphs;
}

export function makeText(font, { text, fontId, size = 15, spacing = 0, stitch, color = 20, x = 0, y = 0 }) {
  const obj = {
    id: uid(), kind: 'text', name: String(text).replace(/\s+/g, ' ').slice(0, 24) || 'Text', color, visible: true,
    text, font: fontId, size, spacing,
    glyphs: layoutText(font, text, { size, spacing }),
    m: [1, 0, 0, 1, x, y],
    stitch: { ...stitch }, stitches: [], edited: false,
  };
  regenerate(obj);
  return obj;
}

export function updateText(obj, font, { text, fontId, size, spacing }) {
  obj.text = text; obj.font = fontId; obj.size = size; obj.spacing = spacing;
  obj.name = String(text).replace(/\s+/g, ' ').slice(0, 24) || 'Text';
  delete obj.cols;
  obj.glyphs = layoutText(font, text, { size, spacing });
  regenerate(obj);
  return obj;
}

// ---------------------------------------------------------------- lettering in a digitised embroidery font
// `font` comes from loadStitchFont(); size = height of a capital letter in mm.
export function makeStitchText(font, { text, fontId, size = 15, spacing = 0, stitch, color = 20, x = 0, y = 0 }) {
  const obj = {
    id: uid(), kind: 'text', name: nameOf(text), color, visible: true,
    text, font: fontId, size, spacing,
    glyphs: [], cols: layoutStitchText(font, text, { size, spacing }),
    m: [1, 0, 0, 1, x, y],
    stitch: { ...STITCH_FONT_STITCH, ...(stitch && stitch.type === 'efont' ? stitch : {}) }, stitches: [], edited: false,
  };
  regenerate(obj);
  return obj;
}

export function updateStitchText(obj, font, { text, fontId, size, spacing }) {
  obj.text = text; obj.font = fontId; obj.size = size; obj.spacing = spacing;
  obj.name = nameOf(text);
  obj.glyphs = [];
  obj.cols = layoutStitchText(font, text, { size, spacing });
  if (!obj.stitch || obj.stitch.type !== 'efont') obj.stitch = { ...STITCH_FONT_STITCH };
  regenerate(obj);
  return obj;
}
