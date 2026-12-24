// Optimising the sewing order of a design.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePath, makeStitches, stitchPreset, regenerate } from '../js/core/model.js';
import { optimizeDesign, sewStats } from '../js/core/optimize.js';

const line = (pts, color = 20, name = 'Line') => makePath({ name, color, stitch: stitchPreset('run'), paths: [{ pts: pts.map(([x, y]) => ({ x, y })), closed: false }] });
const box = (x, y, w, h, color, name = 'Box') => makePath({ name, color, stitch: stitchPreset('fill'), paths: [{ pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], closed: true }] });
const ids = (objs) => objs.map((o) => o.id);
const first = (o) => o.stitches[0], last = (o) => o.stitches[o.stitches.length - 1];
// every line that was drawn is still there, once, whichever way round it is sewn now
const lineKeys = (objs) => objs.flatMap((o) => (o.paths || []).map((p) => { const a = p.pts[0], b = p.pts[p.pts.length - 1]; return [`${a.x},${a.y}`, `${b.x},${b.y}`].sort().join('|') + `#${p.pts.length}`; })).sort();

test('optimize: two drawings sewn in turns are sewn one after the other', () => {
  // strokes of drawing A (left) and drawing B (right, 100 mm away), in turns
  const objs = [];
  for (let i = 0; i < 4; i++) {
    objs.push(line([[0, i * 60], [200, i * 60]], 20, `A${i}`));
    objs.push(line([[1000, i * 60], [1200, i * 60]], 20, `B${i}`));
  }
  const snapshot = JSON.stringify(objs);
  const r = optimizeDesign(objs);
  assert.equal(r.changed, true);
  assert.equal(JSON.stringify(objs), snapshot, 'the parts passed in are left alone');
  assert.deepEqual(ids(r.objects).slice().sort(), ids(objs).slice().sort(), 'the same parts');
  const names = r.objects.map((o) => o.name[0]).join('');
  assert.ok(names === 'AAAABBBB' || names === 'BBBBAAAA', `one drawing, then the other (${names})`);
  assert.equal(r.after.jumps, r.before.jumps);
  assert.ok(r.after.length < r.before.length / 2, `${r.after.length} < half of ${r.before.length}`);
  assert.deepEqual(r.after, sewStats(r.objects));
  assert.deepEqual(lineKeys(r.objects), lineKeys(objs));
  // lines are turned round where that is the shorter way: no jump is longer than the gap between the drawings
  for (let i = 1; i < r.objects.length; i++) {
    const d = Math.hypot(first(r.objects[i]).x - last(r.objects[i - 1]).x, first(r.objects[i]).y - last(r.objects[i - 1]).y);
    assert.ok(d <= 1010, `jump ${i}: ${d}`);
  }
  // nothing more to gain the second time
  assert.equal(optimizeDesign(r.objects).changed, false);
});

test('optimize: fewer thread changes, but colours that lie on top of each other keep their order', () => {
  // red, blue, red far apart: the two reds can be sewn with one thread
  const apart = [box(0, 0, 200, 200, 5, 'red 1'), box(600, 0, 200, 200, 10, 'blue'), box(1200, 0, 200, 200, 5, 'red 2')];
  const a = optimizeDesign(apart);
  assert.equal(a.before.changes, 2);
  assert.equal(a.after.changes, 1);
  assert.deepEqual(a.objects.map((o) => o.name), ['red 1', 'red 2', 'blue']);
  assert.ok(a.objects.every((o, i) => apart.includes(o)), 'filled shapes are not remade');

  // the second red lies on the blue: it has to stay after it
  const stacked = [box(0, 0, 200, 200, 5, 'red 1'), box(600, 0, 300, 300, 10, 'blue'), box(700, 100, 100, 100, 5, 'red on blue')];
  const s = optimizeDesign(stacked);
  assert.equal(s.changed, false);
  assert.equal(s.objects, stacked);

  // a line of another colour across a shape stays on top of it, wherever the route goes
  const mixed = [
    line([[1500, 0], [1700, 0]], 20, 'far line'),
    box(0, 0, 300, 300, 5, 'shape'),
    line([[-50, 150], [350, 150]], 20, 'line across the shape'),
    box(1500, 200, 200, 200, 5, 'far shape'),
  ];
  const m = optimizeDesign(mixed);
  const at = (name) => m.objects.findIndex((o) => o.name === name);
  assert.ok(at('shape') < at('line across the shape'));
  assert.ok(m.after.changes <= m.before.changes);
});

test('optimize: a part with lines all over the design is sewn where its lines are', () => {
  // two drawings, and one part that holds small lines of both (as an older trace made them)
  const A = line([[0, 0], [300, 0]], 20, 'A'), B = line([[1200, 0], [1500, 0]], 20, 'B');
  const small = makePath({ name: 'Small lines', color: 20, stitch: stitchPreset('run'), paths: [
    { pts: [{ x: 0, y: 80 }, { x: 100, y: 80 }], closed: false },
    { pts: [{ x: 1300, y: 80 }, { x: 1400, y: 80 }], closed: false },
    { pts: [{ x: 150, y: 80 }, { x: 250, y: 80 }], closed: false },
    { pts: [{ x: 1200, y: 160 }, { x: 1300, y: 160 }], closed: false },
  ] });
  const other = line([[0, 300], [300, 300]], 20, 'thicker');
  other.stitch.type = 'satin'; other.stitch.width = 30; regenerate(other);
  const objs = [A, B, small, other];
  const r = optimizeDesign(objs);
  assert.equal(r.changed, true);
  assert.ok(r.after.length < r.before.length * 0.6, `${r.after.length} vs ${r.before.length}`);
  assert.deepEqual(lineKeys(r.objects), lineKeys(objs), 'every line is still there, once');
  assert.equal(r.after.jumps, r.before.jumps);
  // the small lines joined the parts they are sewn next to; the satin line was left as it was
  assert.ok(r.objects.length <= objs.length, `${r.objects.length} parts`);
  assert.ok(r.objects.includes(other));
  assert.equal(new Set(ids(r.objects)).size, r.objects.length, 'no id twice');
  for (const o of r.objects) assert.ok(o.stitches.length >= 2);
  // the route does not come back to a drawing it has left
  const side = r.objects.flatMap((o) => o.stitches.map((p) => (p.x < 700 ? 'L' : 'R'))).join('').replace(/(.)\1+/g, '$1');
  assert.ok(side.length <= 2, `left and right once each (${side})`);
});

test('optimize: parts that cannot be re-routed are moved whole, and nothing is lost', () => {
  const edited = line([[1000, 0], [1200, 0]], 20, 'edited by hand');
  edited.edited = true;
  const imported = makeStitches({ name: 'imported', color: 20, stitches: [{ x: 0, y: 200 }, { x: 30, y: 200 }, { x: 60, y: 200 }] });
  const hidden = line([[1000, 100], [1200, 100]], 20, 'hidden');
  hidden.visible = false;
  const empty = makePath({ name: 'empty', color: 20, stitch: stitchPreset('run'), paths: [{ pts: [{ x: 5, y: 5 }], closed: false }] });
  const objs = [line([[0, 0], [200, 0]], 20, 'a'), edited, imported, hidden, empty, line([[1000, 200], [1200, 200]], 20, 'b')];
  const r = optimizeDesign(objs);
  assert.equal(r.changed, true);
  assert.deepEqual(ids(r.objects).slice().sort(), ids(objs).slice().sort());
  for (const o of [edited, imported, empty]) assert.ok(r.objects.includes(o), `${o.name} is the same object`);
  assert.deepEqual(edited.stitches.map((p) => [p.x, p.y]), r.objects.find((o) => o.id === edited.id).stitches.map((p) => [p.x, p.y]));
  assert.equal(r.objects[r.objects.length - 1], empty, 'a part with nothing to sew goes last');
  assert.equal(optimizeDesign([objs[0]]).changed, false);
  assert.equal(optimizeDesign([]).changed, false);
});
