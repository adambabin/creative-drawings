// Export check: read a finished embroidery file back, byte by byte, and compare what a machine
// would sew with what was meant to be written. Nothing here trusts the writer: the file is taken
// apart by the decoders in pes.js / dst.js and every number is looked at again.
//
// What it can prove: the file is laid out the way the format documentation and Brother's own files
// are, it holds exactly the intended stitches, it fits the machine's stitch area, and the hoop
// positions line up with each other. What it cannot prove is how one particular machine behaves:
// that needs a test on the machine.

import { decodePES, needlePoints, commandBounds, MIN_STITCH } from './pes.js';
import { decodeDST } from './dst.js';
import { measureDensity, DENSE_LIMIT } from './density.js';

const mm = (u) => (u / 10).toFixed(1);
export { DENSE_LIMIT };

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// Things worth knowing about a list of colour blocks of needle points.
function measure(blocks) {
  let shortest = Infinity, short = 0, zero = 0, n = 0;
  for (const b of blocks) {
    for (let i = 0; i < b.length; i++) {
      n++;
      if (i === 0 || b[i].j) continue; // reached by a move: no stitch was sewn on the way
      const d = Math.hypot(b[i].x - b[i - 1].x, b[i].y - b[i - 1].y);
      if (d === 0) zero++;
      else { if (d < shortest) shortest = d; if (d < MIN_STITCH) short++; }
    }
  }
  const { densest, spots } = measureDensity(blocks);
  return { stitches: n, shortest: Number.isFinite(shortest) ? shortest : 0, short, zero, densest, spots };
}

function comparePoints(got, want, errors) {
  if (got.length !== want.length) { errors.push(`The file has ${got.length} colour blocks, ${want.length} were meant.`); return; }
  for (let b = 0; b < want.length; b++) {
    if (got[b].length !== want[b].length) { errors.push(`Colour block ${b + 1} has ${got[b].length} stitches in the file, ${want[b].length} were meant.`); return; }
    for (let i = 0; i < want[b].length; i++) {
      const g = got[b][i], w = want[b][i];
      if (g.x !== w.x || g.y !== w.y || !!g.j !== !!w.j) {
        errors.push(`Stitch ${i + 1} of colour block ${b + 1} reads back as ${mm(g.x)}, ${mm(g.y)} mm instead of ${mm(w.x)}, ${mm(w.y)} mm.`);
        return;
      }
    }
  }
}

// file: { format: 'pes' | 'dst', bytes, cmds, colors, tacks?: bool, limit?: { w, h } }
//   cmds / colors   what was meant to be written (from runsToCommands)
//   limit           the machine's stitch area in 0.1 mm (default 100 x 100 mm)
// Returns { ok, errors, warnings, facts, placed }: `placed` are the needle points per colour block
// counted from the middle of the file's design box, which is where a machine puts a file.
export function verifyFile(file) {
  const errors = [], warnings = [];
  const limit = file.limit || { w: 1000, h: 1000 };
  const ext = commandBounds(file.cmds);
  const wantW = ext[2] - ext[0], wantH = ext[3] - ext[1];
  const want = needlePoints(file.cmds);
  const facts = { format: file.format, width: 0, height: 0, stitches: 0, blocks: 0 };
  let placed = [];
  try {
    if (file.format === 'dst') {
      const f = decodeDST(file.bytes);
      const b = f.bounds || { x0: 0, y0: 0, x1: 0, y1: 0 };
      Object.assign(facts, { width: b.x1 - b.x0, height: b.y1 - b.y0, stitches: f.stitches, blocks: f.blocks.length });
      if (!f.ended) errors.push('The file does not end with an end mark.');
      if (f.malformed) errors.push('The stitch list holds records that are not valid DST records.');
      if (f.size !== 512 + (f.records.length + 1) * 3) errors.push('The file is not as long as its stitch list says.');
      const num = (k) => parseInt(String(f.header[k] || '').replace(/\s+/g, ''), 10);
      if (num('ST') !== f.records.length + 1) errors.push('The stitch count in the header does not match the stitch list.');
      if (num('CO') !== f.blocks.length - 1) errors.push('The number of colour stops in the header does not match the stitch list.');
      // the header says how far the design reaches from the starting point (y upwards)
      let hx0 = 0, hx1 = 0, hy0 = 0, hy1 = 0;
      for (const r of f.records) { if (r.x < hx0) hx0 = r.x; if (r.x > hx1) hx1 = r.x; if (r.y < hy0) hy0 = r.y; if (r.y > hy1) hy1 = r.y; }
      if (num('+X') !== hx1 || num('-X') !== -hx0 || num('+Y') !== -hy0 || num('-Y') !== hy1) errors.push('The size in the header does not match the stitches.');
      if (f.records.some((r) => Math.abs(r.dx) > 121 || Math.abs(r.dy) > 121)) errors.push('A stitch or move is longer than a DST record can hold.');
      comparePoints(f.blocks, want, errors);
      if (f.blocks.length !== file.colors.length) errors.push(`The file stops ${f.blocks.length - 1} times for a new thread, ${file.colors.length - 1} were meant.`);
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      placed = f.blocks.map((blk) => blk.map((q) => ({ x: q.x - cx, y: q.y - cy, j: q.j })));
      facts.start = { x: -cx, y: -cy }; // where the file starts, seen from the middle of the design
      facts.longestMove = Math.max(0, ...f.records.filter((r) => r.kind === 'move').map((r) => Math.max(Math.abs(r.dx), Math.abs(r.dy))));
    } else {
      const f = decodePES(file.bytes);
      const b = f.bounds || { x0: 0, y0: 0, x1: 0, y1: 0 };
      Object.assign(facts, { width: f.width, height: f.height, stitches: f.stitches, blocks: f.blocks.length, hoop: f.hoop });
      // --- the fixed parts of the header, as in files made by Brother's own software
      if (f.labelTag !== 'LA:' || f.labelEnd !== 0x0d) errors.push('The label at the start of the stitch section is not laid out correctly.');
      if (f.thumb.stride !== 6 || f.thumb.height !== 38) errors.push('The preview picture size in the header is wrong.');
      if (!f.padded) errors.push('The header of the stitch section is damaged.');
      if (!same(f.marker, [0x31, 0xff, 0xf0]) || !same(f.fixed, [0x1e0, 0x1b0])) errors.push('The fixed values in front of the stitch list are wrong.');
      if (!f.ended) errors.push('The stitch list does not end with an end mark.');
      if (f.pec + 512 + f.blockLength !== f.streamEnd) errors.push('The stitch list is not as long as its header says.');
      if (f.thumbBytes !== (f.colors.length + 1) * 228) errors.push('The preview pictures after the stitch list are missing or incomplete.');
      // --- where the design sits: the box in the header, and the stitches inside it
      if (!f.hasStart) errors.push('The values that tell the machine where the first stitch is are missing.');
      if (f.width !== wantW || f.height !== wantH) errors.push(`The header says ${mm(f.width)} × ${mm(f.height)} mm, the design is ${mm(wantW)} × ${mm(wantH)} mm.`);
      if (f.stitches && (b.x0 !== 0 || b.y0 !== 0 || b.x1 !== f.width || b.y1 !== f.height)) {
        errors.push(`The stitches reach from ${mm(b.x0)}, ${mm(b.y0)} to ${mm(b.x1)}, ${mm(b.y1)} mm, but the box in the header is ${mm(f.width)} × ${mm(f.height)} mm: a machine would show the design shifted or cut off.`);
      }
      if (f.signature === '#PES0001' && f.hoop !== null && f.hoop !== (f.width <= 1000 && f.height <= 1000 ? 0 : 1)) errors.push('The hoop size named in the header does not match the design.');
      // --- the stitches themselves, and the colour blocks
      comparePoints(f.blocks.map((blk) => blk.map((q) => ({ x: q.x + ext[0], y: q.y + ext[1], j: q.j }))), want, errors);
      if (!same(f.colors, file.colors)) errors.push(`The thread list in the file is ${f.colors.join(', ')} instead of ${file.colors.join(', ')}.`);
      if (f.blocks.length !== f.colors.length) errors.push(`The file names ${f.colors.length} threads but has ${f.blocks.length} colour blocks.`);
      if (f.records.some((r) => r.kind === 'move' && (Math.abs(r.dx) > 2047 || Math.abs(r.dy) > 2047))) errors.push('A move is longer than a PES record can hold.');
      if (f.records.filter((r) => r.kind === 'color').some((r, i) => r.toggle !== (i % 2 ? 1 : 2))) errors.push('A colour change is not written correctly.');
      placed = f.blocks.map((blk) => blk.map((q) => ({ x: q.x - f.width / 2, y: q.y - f.height / 2, j: q.j })));
      facts.start = f.start;
      facts.longestMove = Math.max(0, ...f.records.filter((r) => r.kind === 'move').map((r) => Math.max(Math.abs(r.dx), Math.abs(r.dy))));
    }
  } catch (e) {
    errors.push(`The finished file could not be read back: ${e && e.message ? e.message : e}`);
    return { ok: false, errors, warnings, facts, placed, dense: [] };
  }

  if (placed.some((b) => !b.length)) errors.push('A colour block has no stitches in it.');
  if (facts.width > limit.w || facts.height > limit.h) errors.push(`The file is ${mm(facts.width)} × ${mm(facts.height)} mm: larger than the ${mm(limit.w)} × ${mm(limit.h)} mm the machine can sew.`);
  if (file.tacks) {
    if (placed.length < 2) errors.push('The positioning tacks are not a colour block of their own.');
    else {
      if (placed[0].length !== 8) errors.push('The first colour block should be the two positioning tacks and nothing else.');
      if (file.colors[0] === file.colors[1]) errors.push('The positioning tacks have the same colour as the stitching after them, so a machine might not stop in between.');
    }
  }
  const m = measure(placed);
  Object.assign(facts, { shortest: m.shortest, densest: m.densest, zero: m.zero });
  if (m.zero) errors.push(`${m.zero} stitch${m.zero === 1 ? ' is' : 'es are'} sewn twice in the same hole.`);
  if (m.short) warnings.push(`${m.short} stitch${m.short === 1 ? ' is' : 'es are'} shorter than ${mm(MIN_STITCH)} mm.`);
  // dense spots: { x, y, n }, counted from the middle of the design box like `placed`
  const dense = m.spots;
  if (dense.length === 1) warnings.push(`In one spot the needle goes down ${dense[0].n} times within a square millimetre. Thread can pile up there.`);
  else if (dense.length) warnings.push(`In ${dense.length} spots the needle goes down more than ${DENSE_LIMIT} times within a square millimetre (up to ${dense[0].n} times). Thread can pile up there.`);
  return { ok: !errors.length, errors, warnings, facts, placed, dense };
}

// Do the stitches a machine would sew lie where the design has them?
//   placed   needle points per colour block, counted from the middle of the design box
//   at       where the middle of that box ends up, in the coordinates of `source`
//   source   the runs the file was made from: [{ pts: [{x, y}] }]
// Every needle point must sit on a point of the source, or on the line between two of them (long
// stitches are divided). Returns the largest distance found, in 0.1 mm.
export function deviation(placed, at, source, { skipBlocks = 0, tol = 1.5 } = {}) {
  const pts = new Map();
  const key = (x, y) => `${x},${y}`;
  for (const r of source) for (const p of r.pts) pts.set(key(Math.round(p.x), Math.round(p.y)), true);
  let worst = 0;
  const near = (x, y) => {
    const rx = Math.round(x), ry = Math.round(y);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (pts.has(key(rx + dx, ry + dy))) return true;
    return false;
  };
  const onSegment = (x, y) => {
    let best = Infinity;
    for (const r of source) {
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1], b = r.pts[i];
        const vx = b.x - a.x, vy = b.y - a.y, l2 = vx * vx + vy * vy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / l2)) : 0;
        const d = Math.hypot(x - (a.x + vx * t), y - (a.y + vy * t));
        if (d < best) best = d;
      }
    }
    return best;
  };
  placed.forEach((blk, bi) => {
    if (bi < skipBlocks) return;
    for (const q of blk) {
      const x = q.x + at.x, y = q.y + at.y;
      if (near(x, y)) continue;
      const d = onSegment(x, y);
      if (d > worst) worst = d;
    }
  });
  return { worst, ok: worst <= tol };
}

// The whole export. files: [{ name, format, bytes, cmds, colors, tacks, source, centre, window? }]
//   centre   where the machine's needle centre is for this file, in design (hoop) coordinates
//   window   { halfW, halfH }: with tacks, the file must span exactly this window so that centring
//            it on the machine puts every stitch in its place
//   move     without tacks: how far the pattern has to be moved on the machine (from the guide)
export function verifyExport(files, { limit } = {}) {
  const results = files.map((file) => {
    const r = verifyFile({ ...file, limit });
    const at = { x: file.centre.x, y: file.centre.y };
    if (file.tacks && file.window) {
      if (r.facts.width !== file.window.halfW * 2 || r.facts.height !== file.window.halfH * 2) {
        r.errors.push(`With its positioning tacks the file should measure ${mm(file.window.halfW * 2)} × ${mm(file.window.halfH * 2)} mm, but it is ${mm(r.facts.width)} × ${mm(r.facts.height)} mm: the machine would not put it in the right place.`);
      }
    } else if (file.move) {
      at.x += file.move.dx; at.y += file.move.dy;
    }
    if (r.placed.length && file.source) {
      const dev = deviation(r.placed, at, file.source, { skipBlocks: file.tacks ? 1 : 0 });
      r.facts.deviation = dev.worst;
      if (!dev.ok) r.errors.push(`Some stitches are ${mm(dev.worst)} mm away from where the design has them.`);
    }
    r.dense = r.dense.map((d) => ({ x: d.x + at.x, y: d.y + at.y, n: d.n })); // in the coordinates of `source`
    r.ok = !r.errors.length;
    r.name = file.name;
    return r;
  });
  return { ok: results.every((r) => r.ok), files: results, warnings: results.reduce((n, r) => n + r.warnings.length, 0) };
}
