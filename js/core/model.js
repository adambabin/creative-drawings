// Design model: a design is an ordered list of objects (the sewing order).
//
// object kinds
//   path     - drawn shape: { paths: [{ pts, closed }], smooth }
//   text     - lettering:   { text, font, size, spacing, glyphs: [[ring...]...] (local outlines), m: matrix }
//              lettering in a digitised embroidery font has `cols` (satin columns and running stitches,
//              see stitchfont.js) instead of outlines, and stitch settings of type 'efont'
//   stitches - raw stitches (imported files, manual stitches)
// Every object carries `stitches` ([{x, y, j?}]) and `color` (Brother palette index).
// Generated objects keep `stitch` settings; `edited: true` means the stitches were changed by hand
// and must not be regenerated behind the user's back.

import { smoothPath, bboxOf, bboxUnion, applyM, mulM, IDENTITY, simplifyRing, longAxisAngle } from './geom.js';
import { genRun, genSatin, genFill, joinRuns, DEFAULTS } from './stitchgen.js';
import { routeChains } from './route.js';
import { columnRuns } from './satin.js';
import { turnOf } from './hoops.js';

let counter = 0;
export const uid = () => `o${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function newDesign() {
  return { version: 1, name: 'My design', hoop: 'sa434', turn: 0, spacing: 360, margin: 10, objects: [], backdrop: null };
}

export function makePath({ paths, smooth = false, stitch, color = 20, name = 'Shape' }) {
  const obj = { id: uid(), kind: 'path', name, color, visible: true, smooth, paths, stitch: { ...stitch }, stitches: [], edited: false };
  regenerate(obj);
  return obj;
}

export function makeStitches({ stitches, color = 20, name = 'Stitches' }) {
  return { id: uid(), kind: 'stitches', name, color, visible: true, stitches, edited: false };
}

export const stitchPreset = (key) => ({ ...DEFAULTS[key] });

// Outline(s) of an object in design coordinates: [{ pts, closed, g }] (g groups rings that belong together)
export function flatPaths(obj) {
  if (obj.kind === 'path') {
    return obj.paths.map((p) => ({ pts: obj.smooth ? smoothPath(p.pts, p.closed) : p.pts, closed: p.closed, g: 0 }));
  }
  if (obj.kind === 'text') {
    const out = [];
    (obj.glyphs || []).forEach((rings, g) => {
      for (const r of rings) out.push({ pts: r.map((p) => applyM(obj.m, p)), closed: true, g });
    });
    return out;
  }
  return [];
}

export function regenerate(obj) {
  if (obj.kind === 'stitches') return obj;
  const st = obj.stitch || DEFAULTS.run;
  if (obj.kind === 'text' && obj.cols) {
    // digitised lettering: the font says where every column goes, the settings only tune it
    obj.stitches = joinRuns(columnRuns(obj.cols, obj.m, { spacing: st.spacing, pull: st.pull, underlay: st.underlay }), st.locks !== false);
    obj.edited = false;
    return obj;
  }
  const subs = flatPaths(obj).filter((s) => s.pts.length >= 2);
  const runs = [];
  if (st.type === 'fill') {
    const groups = new Map();
    for (const s of subs) {
      if (s.pts.length < 3) continue;
      if (!groups.has(s.g)) groups.set(s.g, []);
      groups.get(s.g).push(s.pts);
    }
    for (const rings of groups.values()) for (const r of genFill(rings, st)) runs.push(r);
  } else if (obj.kind === 'path' && subs.length > 1) {
    // several lines in one part: lines that meet are sewn in one go, without jumps
    for (const passes of routeChains(subs, 5)) {
      const run = [];
      const add = (pts) => { for (const p of pts) { const q = run[run.length - 1]; if (!q || Math.hypot(q.x - p.x, q.y - p.y) > 0.5) run.push(p); } };
      for (const pass of passes) {
        if (!pass.cover) add(genRun(pass.pts, { len: 25, closed: pass.closed }));
        else if (st.type === 'satin') add(genSatin(pass.pts, { width: st.width, spacing: st.spacing, underlay: st.underlay && !pass.travelled, closed: pass.closed }));
        else add(genRun(pass.pts, { len: st.len, repeats: st.repeats, closed: pass.closed }));
      }
      runs.push(run);
    }
  } else if (st.type === 'satin') {
    for (const s of subs) runs.push(genSatin(s.pts, { width: st.width, spacing: st.spacing, underlay: st.underlay, closed: s.closed }));
  } else {
    for (const s of subs) runs.push(genRun(s.pts, { len: st.len, repeats: st.repeats, closed: s.closed }));
  }
  obj.stitches = joinRuns(runs, st.locks !== false);
  obj.edited = false;
  return obj;
}

// Stitch angle for a satin fill: across the shape, at right angles to its long axis.
export function satinAngle(obj) {
  const rings = flatPaths(obj).filter((s) => s.pts.length >= 3).map((s) => s.pts);
  const a = longAxisAngle(rings);
  return a === null ? 45 : Math.round(a + 90) % 180;
}

export function objectBBox(obj) {
  if (obj.stitches && obj.stitches.length) return bboxOf(obj.stitches);
  let bb = null;
  for (const s of flatPaths(obj)) bb = bboxUnion(bb, bboxOf(s.pts));
  return bb;
}

export function designBBox(design, ids = null) {
  let bb = null;
  for (const o of design.objects) {
    if (ids ? !ids.includes(o.id) : !o.visible) continue;
    bb = bboxUnion(bb, objectBBox(o));
  }
  return bb;
}

// Apply an affine transform to an object.
export function transformObject(obj, m) {
  const rot = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
  const flipped = m[0] * m[3] - m[1] * m[2] < 0;
  if (obj.kind === 'path') {
    for (const p of obj.paths) p.pts = p.pts.map((q) => applyM(m, q));
  } else if (obj.kind === 'text') {
    obj.m = mulM(m, obj.m);
  }
  if (obj.stitch && obj.stitch.type === 'fill') {
    let a = obj.stitch.angle ?? 45;
    a = flipped ? rot - a : a + rot;
    a = ((a % 180) + 180) % 180;
    obj.stitch.angle = Math.round(a * 10) / 10;
  }
  if (obj.kind === 'stitches' || obj.edited) {
    obj.stitches = obj.stitches.map((s) => { const q = applyM(m, s); return s.j ? { x: q.x, y: q.y, j: true } : q; });
  } else {
    regenerate(obj);
  }
  return obj;
}

export function cloneObject(obj) {
  const c = JSON.parse(JSON.stringify(obj));
  c.id = uid();
  return c;
}

// Split an object's stitches into unbroken runs.
export function objectRuns(obj) {
  const runs = [];
  let cur = null;
  for (const s of obj.stitches) {
    if (!cur || s.j) { cur = []; runs.push(cur); }
    cur.push(s);
  }
  return runs;
}

// The whole design as runs in sewing order: [{ pts, color, src (object id) }]
export function designRuns(design) {
  const out = [];
  for (const obj of design.objects) {
    if (!obj.visible) continue;
    for (const r of objectRuns(obj)) {
      if (r.length < 2) continue;
      const prev = out[out.length - 1];
      if (prev && prev.color === obj.color) {
        const e = prev.pts[prev.pts.length - 1];
        if (Math.hypot(e.x - r[0].x, e.y - r[0].y) <= 5) {
          // touching the previous run: keep sewing instead of jumping
          prev.pts = prev.pts.concat(r);
          continue;
        }
      }
      out.push({ pts: r, color: obj.color, src: obj.id });
    }
  }
  return out;
}

export function designStats(design) {
  let stitches = 0;
  const colors = [];
  for (const o of design.objects) {
    if (!o.visible || !o.stitches.length) continue;
    stitches += o.stitches.length;
    if (colors[colors.length - 1] !== o.color) colors.push(o.color);
  }
  const bb = designBBox(design);
  return { stitches, colorStops: colors.length, bbox: bb, width: bb ? bb.x1 - bb.x0 : 0, height: bb ? bb.y1 - bb.y0 : 0 };
}

// Turn a text object into a plain shape so its outline points can be edited.
export function textToPath(obj) {
  const paths = [];
  obj.glyphs.forEach((rings) => {
    for (const r of rings) paths.push({ pts: simplifyRing(r.map((p) => applyM(obj.m, p)), 0.4), closed: true });
  });
  return { id: obj.id, kind: 'path', name: obj.name, color: obj.color, visible: obj.visible, smooth: false, paths, stitch: { ...obj.stitch }, stitches: obj.stitches, edited: obj.edited };
}

// ---------------------------------------------------------------- save / load
const r1 = (v) => Math.round(v * 10) / 10;

export function serializeDesign(design) {
  return {
    app: 'split-stitch-studio',
    version: 1,
    name: design.name, hoop: design.hoop, turn: turnOf(design.turn), spacing: design.spacing, margin: design.margin,
    backdrop: design.backdrop || null,
    objects: design.objects.map((o) => {
      const c = { ...o };
      if (o.kind !== 'stitches' && !o.edited) delete c.stitches;
      else c.stitches = o.stitches.map((s) => (s.j ? [r1(s.x), r1(s.y), 1] : [r1(s.x), r1(s.y)]));
      return c;
    }),
  };
}

export function hydrateDesign(data) {
  if (!data || !Array.isArray(data.objects)) throw new Error('This is not a Split Stitch Studio project file.');
  const d = newDesign();
  d.name = data.name || d.name;
  d.hoop = data.hoop || d.hoop;
  d.turn = turnOf(data.turn); // older files hold true / false
  d.spacing = Number.isFinite(data.spacing) ? data.spacing : d.spacing;
  d.margin = Number.isFinite(data.margin) ? data.margin : d.margin;
  d.backdrop = data.backdrop || null;
  d.objects = data.objects.map((o) => {
    const c = { ...o, id: o.id || uid(), visible: o.visible !== false };
    if (c.kind === 'text' && !c.m) c.m = IDENTITY.slice();
    if (Array.isArray(c.stitches)) {
      c.stitches = c.stitches.map((s) => (Array.isArray(s) ? (s[2] ? { x: s[0], y: s[1], j: true } : { x: s[0], y: s[1] }) : s));
    } else {
      c.stitches = [];
      regenerate(c);
    }
    return c;
  });
  return d;
}

// Objects from an imported stitch file ({ blocks: [{ color, stitches }] }), centred on the hoop.
export function objectsFromBlocks(blocks, baseName = 'Import') {
  let bb = null;
  for (const b of blocks) bb = bboxUnion(bb, bboxOf(b.stitches));
  if (!bb) return [];
  const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
  return blocks.map((b, i) =>
    makeStitches({
      name: `${baseName} ${i + 1}`,
      color: b.color,
      stitches: b.stitches.map((s) => (s.j ? { x: s.x - cx, y: s.y - cy, j: true } : { x: s.x - cx, y: s.y - cy })),
    })
  );
}
