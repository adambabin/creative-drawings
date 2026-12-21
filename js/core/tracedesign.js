// Turns the result of traceImage() into design parts with sensible stitches.

import { makePath, stitchPreset, satinAngle } from './model.js';
import { nearestThread } from './threads.js';

const KEEP = 16;          // parts of one colour and kind that stay separate; the smallest of the rest are combined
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
  const centre = (pts) => { let x = 0, y = 0; for (const p of pts) { x += p.x; y += p.y; } return { x: x / pts.length, y: y / pts.length }; };

  // sew order within a group: always go to the nearest part next
  const chain = (list) => {
    const rest = list.slice(), out = [];
    let cur = null;
    while (rest.length) {
      let bi = 0;
      if (cur) { let bd = Infinity; rest.forEach((it, i) => { const dd = Math.hypot(it.c.x - cur.x, it.c.y - cur.y); if (dd < bd) { bd = dd; bi = i; } }); }
      else rest.forEach((it, i) => { if (it.c.y + it.c.x * 0.2 < rest[bi].c.y + rest[bi].c.x * 0.2) bi = i; });
      cur = rest[bi].c;
      out.push(rest.splice(bi, 1)[0]);
    }
    return out;
  };

  const objects = [];
  const colours = res.palette.map((_, i) => i);
  for (const kind of ['area', 'line']) {
    let n = 0;
    for (const ci of colours) {
      let items = res.items.filter((it) => it.kind === kind && it.color === ci)
        .map((it) => ({ it, size: kind === 'area' ? it.area : it.length, c: centre(kind === 'area' ? it.rings[0] : it.chains[0].pts) }));
      if (!items.length) continue;
      items.sort((a, b) => b.size - a.size);
      const small = items.length > KEEP ? items.splice(KEEP - 1) : [];
      const groups = chain(items).map((g) => [g]);
      if (small.length) groups.push(chain(small));
      for (const group of groups) {
        n++;
        const many = group.length > 1;
        const paths = [];
        for (const g of group) {
          if (kind === 'area') for (const r of g.it.rings) paths.push({ pts: r.map(map), closed: true });
          else for (const c of g.it.chains) paths.push({ pts: c.pts.map(map), closed: c.closed });
        }
        let stitch, name;
        if (kind === 'area') {
          const thick = Math.max(...group.map((g) => g.it.thick)) / pxPerMm;
          const satin = fill === 'satin' || (fill === 'auto' && thick <= SATIN_FILL_MAX);
          stitch = stitchPreset(satin ? 'satinfill' : 'fill');
          if (satin) stitch.angle = satinAngle({ kind: 'path', smooth: false, paths });
          name = many ? 'Small shapes' : `Shape ${n}`;
        } else {
          const widths = group.map((g) => g.it.width / pxPerMm).sort((a, b) => a - b);
          const width = widths[widths.length >> 1];
          const outline = group.every((g) => g.it.outline);
          const type = line === 'auto' ? (!outline && width >= SATIN_LINE_MIN ? 'satin' : 'bean') : line;
          stitch = stitchPreset(type);
          // the column width is kept on thin lines too, so switching one to satin later starts from a width that suits it
          stitch.width = Math.round(Math.max(15, Math.min(80, (outline ? 2.5 : width < SATIN_LINE_MIN ? 2 : width) * 10)));
          name = many ? 'Small lines' : `Line ${n}`;
        }
        const obj = makePath({ name, color: thread(ci), stitch, paths, smooth: false });
        if (obj.stitches.length >= 2) objects.push(obj);
      }
    }
  }
  return objects;
}
