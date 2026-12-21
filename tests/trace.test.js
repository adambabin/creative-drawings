import test from 'node:test';
import assert from 'node:assert/strict';
import { traceImage } from '../js/core/trace.js';
import { routeChains } from '../js/core/route.js';
import { objectsFromTrace } from '../js/core/tracedesign.js';
import { makePath, stitchPreset, satinAngle, objectBBox } from '../js/core/model.js';
import { ringArea, longAxisAngle } from '../js/core/geom.js';
import { canvas } from './tools/synth.mjs';

const K = [0, 0, 0, 255], R = [220, 30, 40, 255], B = [30, 60, 200, 255], Y = [250, 190, 40, 255], W = [255, 255, 255, 255];
const areas = (r) => r.items.filter((i) => i.kind === 'area');
const lines = (r) => r.items.filter((i) => i.kind === 'line');
const near = (p, q, tol) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
const jumps = (o) => o.stitches.filter((s, i) => i && s.j).length;
const longest = (o) => o.stitches.reduce((m, s, i) => (i && !s.j ? Math.max(m, Math.hypot(s.x - o.stitches[i - 1].x, s.y - o.stitches[i - 1].y)) : m), 0);

test('trace: a solid shape with a hole keeps its size and the hole is wound the other way', () => {
  const r = traceImage(canvas(200, 200).disc(100, 100, 60, K).disc(100, 100, 25, W).done(), { pxPerMm: 8 });
  assert.equal(r.items.length, 1);
  const [a] = areas(r);
  assert.equal(a.rings.length, 2);
  const [outer, inner] = a.rings.map(ringArea).sort((p, q) => Math.abs(q) - Math.abs(p));
  assert.ok(outer * inner < 0, 'hole is counter-wound');
  const expected = Math.PI * (60 * 60 - 25 * 25);
  assert.ok(Math.abs(Math.abs(outer) - Math.abs(inner) - expected) < expected * 0.02);
  assert.equal(r.palette.length, 1, 'the white background is not a thread colour');
});

test('trace: a line drawing becomes centre lines that meet at the corners', () => {
  const img = canvas(300, 300).line(50, 50, 250, 50, 4, K).line(250, 50, 250, 250, 4, K).line(250, 250, 50, 250, 4, K).line(50, 250, 50, 50, 4, K).line(50, 50, 250, 250, 4, K).done();
  const r = traceImage(img, { pxPerMm: 8 });
  assert.equal(areas(r).length, 0);
  assert.equal(lines(r).length, 1);
  const [l] = lines(r);
  assert.ok(l.width > 2.5 && l.width < 5.5, `stroke width ${l.width}`);
  assert.ok(Math.abs(l.length - (800 + 283)) < 40, `length ${l.length}`);
  // every chain end lies on a corner of the square
  const corners = [{ x: 50, y: 50 }, { x: 250, y: 50 }, { x: 250, y: 250 }, { x: 50, y: 250 }];
  for (const c of l.chains) for (const p of c.closed ? [] : [c.pts[0], c.pts[c.pts.length - 1]]) assert.ok(corners.some((q) => near(p, q, 4)), `end ${p.x},${p.y}`);
  // the whole drawing sews as one network: no jumps
  const o = objectsFromTrace(r, { place: { x: 0, y: 0, w: 375 } });
  assert.equal(o.length, 1);
  assert.equal(o[0].stitch.repeats, 3, 'thin lines get a triple stitch');
  assert.equal(jumps(o[0]), 0);
});

test('trace: colours, see-through backgrounds and the three modes', () => {
  const two = traceImage(canvas(300, 200).rect(30, 40, 130, 160, R).disc(220, 100, 55, B).done(), { pxPerMm: 8 });
  assert.equal(areas(two).length, 2);
  assert.equal(new Set(two.items.map((i) => i.color)).size, 2);
  const clear = traceImage(canvas(200, 200, [0, 0, 0, 0]).disc(100, 100, 60, B).done(), { pxPerMm: 8 });
  assert.equal(areas(clear).length, 1);
  assert.equal(clear.palette.length, 1);
  // a shape with a drawn outline: the outline is a line, the inside a shape that reaches under the line
  const pic = canvas(240, 240).disc(120, 120, 80, R).ring(120, 120, 80, 5, K).done();
  const auto = traceImage(pic, { pxPerMm: 8 });
  assert.equal(lines(auto).length, 1);
  assert.equal(areas(auto).length, 1);
  assert.ok(lines(auto)[0].chains[0].closed);
  assert.ok(Math.abs(ringArea(areas(auto)[0].rings[0])) > Math.PI * 77.5 * 77.5, 'fill grows under the outline');
  assert.ok(traceImage(pic, { pxPerMm: 8, mode: 'shapes' }).items.every((i) => i.kind === 'area'));
  assert.ok(traceImage(pic, { pxPerMm: 8, mode: 'lines' }).items.every((i) => i.kind === 'line'));
  // leaving a colour out
  const skipped = traceImage(pic, { pxPerMm: 8, skip: [auto.items.find((i) => i.kind === 'line').color] });
  assert.ok(skipped.items.every((i) => i.kind === 'area'));
});

test('trace: soft halo colours around edges (JPEG) do not become thread colours', () => {
  // an orange disc with a black outline; just inside the outline a thin ring of a paler orange, like JPEG ringing
  const pic = canvas(260, 260).disc(130, 130, 90, Y).ring(130, 130, 86, 2, [255, 222, 110, 255]).ring(130, 130, 90, 6, K).disc(130, 130, 20, K).done();
  const r = traceImage(pic, { pxPerMm: 8 });
  assert.equal(r.palette.length, 2, JSON.stringify(r.palette));
  assert.equal(r.items.length, 3, 'outline, face and the dot');
  // when a number of colours is asked for, nothing is dropped
  assert.equal(traceImage(pic, { pxPerMm: 8, colors: 3 }).palette.length, 3);
});

test('route: lines that meet are sewn in one go, travel runs first', () => {
  const P = (x, y) => ({ x, y });
  // a closed loop of four lines: one pass each, nothing sewn twice
  const sq = routeChains([{ pts: [P(0, 0), P(100, 0)] }, { pts: [P(100, 0), P(100, 100)] }, { pts: [P(100, 100), P(0, 100)] }, { pts: [P(0, 100), P(0, 0)] }]);
  assert.equal(sq.length, 1);
  assert.equal(sq[0].length, 4);
  assert.ok(sq[0].every((p) => p.cover && !p.travelled));
  // a stem with four branches: needs doubling back
  const tree = [{ pts: [P(0, 0), P(0, 100)] }, { pts: [P(0, 100), P(0, 200)] }, { pts: [P(0, 100), P(-50, 60)] }, { pts: [P(0, 100), P(50, 60)] }, { pts: [P(0, 200), P(-50, 160)] }, { pts: [P(0, 200), P(50, 160)] }];
  const out = routeChains(tree);
  assert.equal(out.length, 1);
  const passes = out[0];
  // continuous: each pass starts where the one before ended
  for (let i = 1; i < passes.length; i++) assert.ok(near(passes[i].pts[0], passes[i - 1].pts[passes[i - 1].pts.length - 1], 5.01), `pass ${i} continues`);
  // each line is covered exactly once, and a travel run always comes before the cover of the same line
  const key = (p) => [p.pts[0], p.pts[p.pts.length - 1]].map((q) => `${q.x},${q.y}`).sort().join('|');
  const covered = new Map(), travelledFirst = new Set();
  for (const p of passes) {
    if (p.cover) { covered.set(key(p), (covered.get(key(p)) || 0) + 1); assert.equal(p.travelled, travelledFirst.has(key(p))); }
    else { assert.ok(!covered.has(key(p)), 'travel before cover'); travelledFirst.add(key(p)); }
  }
  assert.equal(covered.size, tree.length);
  assert.ok([...covered.values()].every((n) => n === 1));
  // lines far apart are separate networks, the nearer one first
  const far = routeChains([{ pts: [P(0, 0), P(100, 0)] }, { pts: [P(900, 0), P(1000, 0)] }, { pts: [P(120, 0), P(200, 0)] }]);
  assert.equal(far.length, 3);
  assert.equal(far[1][0].pts[0].x, 120);
});

test('route: a part made of several joined lines has no jumps, also as satin', () => {
  const P = (x, y) => ({ x, y });
  const paths = [{ pts: [P(0, 0), P(0, 300)], closed: false }, { pts: [P(0, 150), P(-120, 60)], closed: false }, { pts: [P(0, 150), P(120, 60)], closed: false }, { pts: [P(0, 0), P(0, 150)], closed: false }];
  for (const type of ['run', 'bean', 'satin']) {
    const o = makePath({ name: 't', color: 1, stitch: stitchPreset(type), paths, smooth: false });
    assert.equal(jumps(o), 0, type);
    assert.ok(o.stitches.length > 10);
  }
});

test('trace to design: stitch types follow the shape, or what was asked for', () => {
  // big disc (tatami), narrow bar (satin fill), thick stroke (satin column), thin stroke (triple)
  const pic = canvas(400, 300).disc(110, 110, 80, R).rect(230, 30, 262, 190, B).line(40, 250, 360, 250, 14, K).line(40, 280, 360, 280, 3, Y).done();
  const r = traceImage(pic, { pxPerMm: 8 });
  const objs = objectsFromTrace(r, { place: { x: 0, y: 0, w: 500 } });
  const fills = objs.filter((o) => o.stitch.type === 'fill');
  assert.equal(fills.length, 2);
  const big = fills.find((o) => objectBBox(o).x1 - objectBBox(o).x0 > 150), bar = fills.find((o) => o !== big);
  assert.ok(big.stitch.len < 60, 'big area: fill stitch');
  assert.ok(bar.stitch.len >= 60, 'narrow area: satin');
  assert.equal(bar.stitch.angle, 0, 'satin runs across the narrow side of an upright bar');
  const cols = objs.filter((o) => o.stitch.type === 'satin');
  assert.equal(cols.length, 1);
  assert.ok(Math.abs(cols[0].stitch.width - 17.5) < 4, `satin as wide as the stroke: ${cols[0].stitch.width}`);
  assert.equal(objs.filter((o) => o.stitch.type === 'run' && o.stitch.repeats === 3).length, 1);
  // sizes: 400 px -> 50 mm, so the disc is 20 mm across
  const bb = objectBBox(big);
  assert.ok(Math.abs(bb.x1 - bb.x0 - 200) < 8);
  // filled areas are sewn before the lines that sit on top
  assert.ok(objs.findIndex((o) => o.stitch.type === 'fill') < objs.findIndex((o) => o.stitch.type !== 'fill'));
  // asking for one stitch type
  const allSatin = objectsFromTrace(r, { place: { x: 0, y: 0, w: 500 }, fill: 'satin', line: 'run' });
  assert.ok(allSatin.filter((o) => o.stitch.type === 'fill').every((o) => o.stitch.len >= 60));
  assert.ok(allSatin.filter((o) => o.stitch.type !== 'fill').every((o) => o.stitch.type === 'run' && !(o.stitch.repeats > 1)));
  const allFill = objectsFromTrace(r, { place: { x: 0, y: 0, w: 500 }, fill: 'fill' });
  assert.ok(allFill.filter((o) => o.stitch.type === 'fill').every((o) => o.stitch.len < 60));
});

test('satin fill: stitches go across the shape and never exceed the longest stitch', () => {
  const rect = (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  assert.equal(longAxisAngle([rect(60, 300)]), 90);
  assert.equal(longAxisAngle([rect(300, 60)]) % 180, 0);
  assert.equal(longAxisAngle([rect(100, 100)]), null);
  for (const w of [50, 74, 100, 150, 200]) {
    const o = makePath({ name: 'bar', color: 1, stitch: stitchPreset('satinfill'), paths: [{ pts: rect(w, 300), closed: true }], smooth: false });
    o.stitch.angle = satinAngle(o);
    assert.equal(o.stitch.angle, 0);
    const again = makePath({ name: 'bar', color: 1, stitch: o.stitch, paths: o.paths, smooth: false });
    assert.ok(longest(again) <= 70.01, `width ${w}: longest ${longest(again)}`);
    if (w <= 60) assert.ok(longest(again) >= w, 'a narrow bar is crossed in one stitch');
  }
});
