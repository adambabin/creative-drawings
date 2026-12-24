// Turns the result of traceImage() into design parts with sensible stitches.

import { makePath, stitchPreset, satinAngle } from './model.js';
import { nearestThread } from './threads.js';
import { JOIN, dist, sewingOrder, startOf, lineUnit as lineUnitOf } from './seworder.js';

const KEEP = 16;          // most parts of one colour and kind; where a picture has more, neighbours are combined
const SATIN_FILL_MAX = 6; // mm: areas no wider than this get satin stitches when the choice is left to the app
const SATIN_LINE_MIN = 1.5; // mm: strokes at least this wide become satin columns

// res:   result of traceImage()
// place: { x, y, w } centre and width of the picture in design units (0.1 mm)
// fill:  'auto' | 'fill' | 'satin'            stitch for solid areas
// line:  'auto' | 'run' | 'bean' | 'satin'    stitch for lines
// threads: optional Brother colour index per palette entry
export function objectsFromTrace(res, { place, fill = 'auto', line = 'auto', threads = null } = {}) {
  const k = place.w / res.width;
  const pxPerMm = 10 / k;
  const map = (p) => ({ x: place.x + (p.x - res.width / 2) * k, y: place.y + (p.y - res.height / 2) * k });
  const thread = (ci) => (threads && threads[ci]) || nearestThread(...res.palette[ci].rgb);

  // stitch settings for one traced item, or for several that are combined into one part
  const stitchFor = (kind, items, paths) => {
    if (kind === 'area') {
      const thick = Math.max(...items.map((it) => it.thick)) / pxPerMm;
      const satin = fill === 'satin' || (fill === 'auto' && thick <= SATIN_FILL_MAX);
      const stitch = stitchPreset(satin ? 'satinfill' : 'fill');
      if (satin) stitch.angle = satinAngle({ kind: 'path', smooth: false, paths });
      return stitch;
    }
    const widths = items.map((it) => it.width / pxPerMm).sort((a, b) => a - b);
    const width = widths[widths.length >> 1];
    const outline = items.every((it) => it.outline);
    const type = line === 'auto' ? (!outline && width >= SATIN_LINE_MIN ? 'satin' : 'bean') : line;
    const stitch = stitchPreset(type);
    // the column width is kept on thin lines too, so switching one to satin later starts from a width that suits it
    stitch.width = Math.round(Math.max(15, Math.min(80, (outline ? 2.5 : width < SATIN_LINE_MIN ? 2 : width) * 10)));
    return stitch;
  };
  // items that get different stitches on their own are not combined into one part
  const classOf = (it) => {
    if (it.kind === 'area') return fill === 'satin' || (fill === 'auto' && it.thick / pxPerMm <= SATIN_FILL_MAX) ? 'satin' : 'fill';
    return line === 'auto' ? (!it.outline && it.width / pxPerMm >= SATIN_LINE_MIN ? 'satin' : 'bean') : line;
  };

  // ---- one traced item, ready to be put in sewing order
  // A solid area starts and ends where its stitches do, so they are made straight away.
  const areaUnit = (it) => {
    const paths = it.rings.map((r) => ({ pts: r.map(map), closed: true }));
    const obj = makePath({ name: 'Shape', color: thread(it.color), stitch: stitchFor('area', [it], paths), paths, smooth: false });
    if (obj.stitches.length < 2) return null;
    const entry = obj.stitches[0], exit = obj.stitches[obj.stitches.length - 1];
    return { kind: 'area', it, cls: classOf(it), paths, obj, entry, exit, starts: [entry], near: (p) => dist(p, entry), enter() {} };
  };
  const lineUnit = (it) => {
    const u = lineUnitOf(it.chains.map((c) => ({ pts: c.pts.map(map), closed: c.closed })));
    return u && Object.assign(u, { it, cls: classOf(it) });
  };

  // ---- parts: neighbours on the way stay together, split where the jumps are longest
  const split = (seq, most) => {
    const cut = new Set();
    for (let i = 1; i < seq.length; i++) if (seq[i].cls !== seq[i - 1].cls) cut.add(i);
    const free = seq.map((_, i) => i).filter((i) => i && !cut.has(i)).sort((a, b) => seq[b].gap - seq[a].gap);
    for (const i of free) { if (cut.size >= most - 1) break; cut.add(i); }
    const groups = [];
    seq.forEach((u, i) => { if (!i || cut.has(i)) groups.push([]); groups[groups.length - 1].push(u); });
    return groups;
  };
  const arrange = (units, from) => {
    if (!units.length) return [];
    const seq = sewingOrder(units, from, true);
    if (seq.filter((u, i) => !i || u.cls !== seq[i - 1].cls).length <= KEEP) return split(seq, KEEP);
    // the stitch types take turns too often to keep them apart in one go: one type after the other
    const classes = [...new Set(seq.map((u) => u.cls))], groups = [];
    let left = KEEP;
    classes.forEach((cls, i) => {
      const mine = units.filter((u) => u.cls === cls), later = classes.length - 1 - i;
      const share = later ? Math.max(1, Math.min(left - later, Math.round((KEEP * mine.length) / units.length))) : left;
      left -= share;
      const s = sewingOrder(mine, from, !i);
      from = s[s.length - 1].exit;
      groups.push(...split(s, share));
    });
    return groups;
  };
  // Shapes and lines of one colour never touch, so each shape is sewn on the way past instead of in a round of its own.
  const weave = (lines, shapes, from) => {
    const seq = lines.slice();
    const head = (g) => g[0].entry, tail = (g) => g[g.length - 1].exit;
    for (const g of shapes) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i <= seq.length; i++) {
        const a = i ? tail(seq[i - 1]) : from, b = i < seq.length ? head(seq[i]) : null, w = i ? 1 : 0.2;
        const d = dist(a, head(g)) * w + (b ? dist(tail(g), b) - dist(a, b) * w : 0);
        if (d < bd) { bd = d; bi = i; }
      }
      seq.splice(bi, 0, g);
    }
    return seq;
  };
  // ---- the design
  const objects = [];
  const count = { area: 0, line: 0 };
  let needle = null;
  const add = (group, after) => {
    const kind = group[0].kind, many = group.length > 1, colour = thread(group[0].it.color), items = group.map((u) => u.it);
    let obj;
    if (kind === 'area') {
      obj = group[0].obj;
      if (many) {
        const paths = group.flatMap((u) => u.paths);
        obj = makePath({ name: 'Shapes', color: colour, stitch: stitchFor('area', items, paths), paths, smooth: false });
      }
    } else {
      // the plan can be a little off, for one where a shape is sewn in between: start from where the needle really is
      if (needle && dist(needle, group[0].from) > JOIN) group[0].enter(needle, group[1] || after);
      const chains = group.flatMap((u) => u.chains);
      const paths = chains.map((c) => ({ pts: c.pts, closed: c.closed }));
      obj = makePath({ name: 'Lines', color: colour, stitch: stitchFor('line', items, paths), paths, smooth: false });
    }
    if (obj.stitches.length < 2) return;
    obj.name = `${kind === 'area' ? 'Shape' : 'Line'}${many ? 's' : ''} ${++count[kind]}`;
    objects.push(obj);
    needle = obj.stitches[obj.stitches.length - 1];
  };

  const colours = res.palette.map((_, i) => i);
  const units = { area: colours.map(() => []), line: colours.map(() => []) };
  for (const it of res.items) {
    if (!units[it.kind] || !units[it.kind][it.color]) continue;
    const u = it.kind === 'area' ? areaUnit(it) : lineUnit(it);
    if (u) units[it.kind][it.color].push(u);
  }
  // Solid areas are sewn before the lines that sit on top of them. One colour can have its areas last and its
  // lines first: that saves a change of thread, and its shapes and lines are then sewn in a single round.
  const both = colours.find((ci) => units.area[ci].length && units.line[ci].length);
  const rounds = [];
  for (const ci of colours) if (ci !== both && units.area[ci].length) rounds.push({ area: units.area[ci], line: [] });
  if (both !== undefined) rounds.push({ area: units.area[both], line: units.line[both] });
  for (const ci of colours) if (ci !== both && units.line[ci].length) rounds.push({ area: [], line: units.line[ci] });
  for (const r of rounds) {
    const from = startOf([...r.area, ...r.line], needle);
    const shapes = arrange(r.area, from), lines = arrange(r.line, from);
    const groups = lines.length ? weave(lines, shapes, from) : shapes;
    groups.forEach((group, i) => add(group, groups[i + 1] && groups[i + 1][0]));
  }
  return objects;
}
