import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { parseXML, walkXML, decodeEntities } from '../js/core/xml.js';
import { STITCH_FONTS, isStitchFont, cutFor, sizeSuits, parseCurves, loadStitchFont, layoutStitchText, missingChars, stitchFontRange, glyphOf } from '../js/core/stitchfont.js';
import { satinStitches, runStitches, columnRuns } from '../js/core/satin.js';
import { makeStitchText, updateStitchText, makeText, updateText, loadFont } from '../js/core/text.js';
import { newDesign, serializeDesign, hydrateDesign, transformObject, objectBBox, designRuns, regenerate, cloneObject } from '../js/core/model.js';
import { planExport } from '../js/app/exporting.js';

const root = new URL('../', import.meta.url);
const loader = (file) => readFileSync(new URL(file, root), 'utf8');
const I = [1, 0, 0, 1, 0, 0];
const boxOf = (runs) => { const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; for (const r of runs) for (const p of r) { b.x0 = Math.min(b.x0, p.x); b.y0 = Math.min(b.y0, p.y); b.x1 = Math.max(b.x1, p.x); b.y1 = Math.max(b.y1, p.y); } return b; };
const longest = (runs) => { let m = 0; for (const r of runs) for (let i = 1; i < r.length; i++) m = Math.max(m, Math.hypot(r[i].x - r[i - 1].x, r[i].y - r[i - 1].y)); return m; };
const count = (runs) => runs.reduce((n, r) => n + r.length, 0);

test('xml reader: elements, attributes, entities, comments and CDATA', () => {
  const doc = parseXML(`<?xml version="1.0"?><!-- top --><svg xmlns:a="urn:a" width="10mm" a:label="x &gt; y &amp; z">
    <g id="one" title='say "hi"'><path d="M0 0 L1 1"/><!-- <path d="no"/> --><text>a &lt; b<![CDATA[ <raw> ]]></text></g><g id="two"/></svg>`);
  assert.equal(doc.tag, 'svg');
  assert.equal(doc.attrs.width, '10mm');
  assert.equal(doc.attrs['a:label'], 'x > y & z');
  assert.equal(doc.children.length, 2);
  assert.equal(doc.children[0].attrs.title, 'say "hi"');
  assert.deepEqual(doc.children[0].children.map((c) => c.tag), ['path', 'text']);
  assert.equal(doc.children[0].children[1].text, 'a < b <raw> ');
  const seen = [];
  walkXML(doc, (el) => { seen.push(el.tag + (el.attrs.id ? '#' + el.attrs.id : '')); return el.attrs.id !== 'one'; });
  assert.deepEqual(seen, ['svg', 'g#one', 'g#two']);
  assert.equal(decodeEntities('&#65;&#x42;&quot;&apos;'), 'AB"\'');
});

test('path data keeps its nodes: lines, curves, relative and shorthand commands', () => {
  const subs = parseCurves('M 0,0 L 10,0 l 0,10 H 0 Z m 20,0 c 0,5 5,10 10,10 s 10,-5 10,-10 q 5,-5 10,0 t 10,0 v 5 h -5');
  assert.equal(subs.length, 2);
  assert.equal(subs[0].closed, true);
  assert.equal(subs[0].segs.length, 4); // three lines and the closing one
  assert.equal(subs[1].closed, false);
  assert.equal(subs[1].segs.length, 6);
  const end = subs[1].segs.at(-1)[3];
  assert.deepEqual([end.x, end.y], [55, 5]);
  // the smooth curve mirrors the previous control point
  assert.deepEqual([subs[1].segs[1][1].x, subs[1].segs[1][1].y], [35, 10]);
});

test('a satin column zigzags between its rails with underlay first', () => {
  const A = [{ x: 0, y: 0 }, { x: 300, y: 0 }], B = [{ x: 0, y: 40 }, { x: 300, y: 40 }];
  const cut = [[0, 0], [1, 1]];
  const prm = { zs: 4, pc: [0, 0], pp: [0, 0], ms: 0, si: 15, sd: 2.5, mj: 30 };
  const plain = satinStitches(A, B, cut, prm, {});
  const ys = plain.map((p) => p.y);
  assert.ok(Math.min(...ys) >= -0.01 && Math.max(...ys) <= 40.01);
  // one stitch per half cycle of 0.2 mm, each crossing the column
  assert.ok(Math.abs(plain.length - 150) <= 6, `stitches ${plain.length}`);
  let crossings = 0;
  for (let i = 1; i < plain.length; i++) if (Math.abs(plain[i].y - plain[i - 1].y) > 35) crossings++;
  assert.ok(crossings >= plain.length - 4);
  // pull compensation widens it, underlay adds stitches sewn first, a wider spacing gives fewer stitches
  const wide = satinStitches(A, B, cut, { ...prm, pc: [3, 3] }, {});
  assert.ok(Math.min(...wide.map((p) => p.y)) < -2.5 && Math.max(...wide.map((p) => p.y)) > 42.5);
  const under = satinStitches(A, B, cut, { ...prm, cw: [30, 2], ct: [30, 4] }, {});
  assert.ok(under.length > plain.length + 20);
  assert.equal(satinStitches(A, B, cut, { ...prm, cw: [30, 2], ct: [30, 4] }, { underlay: false }).length, plain.length);
  const sparse = satinStitches(A, B, cut, prm, { spacing: 8 });
  assert.ok(Math.abs(sparse.length - 75) <= 6);
  // a very wide column is split so no stitch is longer than 7 mm
  const big = satinStitches(A, [{ x: 0, y: 150 }, { x: 300, y: 150 }], cut, prm, {});
  assert.ok(longest([big]) <= 70.5);
  const run = runStitches([{ x: 0, y: 0 }, { x: 100, y: 0 }], { len: 25, rep: 1, bean: 0 });
  assert.equal(run.length, 5);
});

test('the font list: every font has its files and a licence, and the right cut is chosen by letter height', () => {
  assert.ok(STITCH_FONTS.length >= 8);
  for (const f of STITCH_FONTS) {
    assert.ok(isStitchFont(f.id));
    for (const c of f.cuts) {
      for (const file of ['ltr.svg', 'font.json', 'LICENSE']) assert.ok(existsSync(new URL(`${c.dir}/${file}`, root)), `${c.dir}/${file}`);
      assert.ok(c.lo < c.hi);
    }
  }
  assert.ok(!isStitchFont('poppins'));
  assert.match(cutFor('caffeine', 7).dir, /tiny/);
  assert.match(cutFor('caffeine', 20).dir, /KOR/);
  assert.match(cutFor('caffeine', 3).dir, /tiny/);
  assert.match(cutFor('caffeine', 60).dir, /KOR/);
  assert.ok(sizeSuits('caffeine', 7) && sizeSuits('caffeine', 20) && !sizeSuits('caffeine', 11.5) && !sizeSuits('glacial', 15));
});

test('every embroidery font loads, has the basic characters and sews clean lettering', async () => {
  for (const def of STITCH_FONTS) {
    for (const cut of def.cuts) {
      const size = Math.min(cut.hi, Math.max(cut.lo, (cut.lo + cut.hi) / 2));
      const font = await loadStitchFont(def.id, size, loader);
      const where = `${def.id} (${cut.dir})`;
      // the size range in the list is the one the font itself gives
      const range = stitchFontRange(font);
      assert.ok(Math.abs(range.min - cut.lo) < 0.35 && Math.abs(range.max - cut.hi) < 0.6, `${where}: range ${range.min.toFixed(1)}-${range.max.toFixed(1)}`);
      const upper = font.meta.letter_case === 'upper';
      for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,!?&\'') assert.ok(glyphOf(font, ch), `${where}: missing ${ch}`);
      assert.deepEqual(missingChars(font, 'Hello World, it\u2019s 2026!'), [], `${where}: plain text`);
      if (!upper) for (const ch of 'abcdefghijklmnopqrstuvwxyz') assert.ok(glyphOf(font, ch), `${where}: missing ${ch}`);
      const cols = layoutStitchText(font, 'Hello World\nQuick 123', { size });
      const runs = columnRuns(cols, I);
      const n = count(runs);
      assert.ok(n > 400, `${where}: ${n} stitches`);
      for (const r of runs) for (const p of r) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${where}: bad stitch`);
      assert.ok(longest(runs) <= 100, `${where}: longest stitch ${(longest(runs) / 10).toFixed(1)} mm`);
      // jumps: a handful per letter at most
      assert.ok(runs.length <= 19 * 4, `${where}: ${runs.length} runs`);
      // a capital letter is as tall as asked for
      const H = boxOf(columnRuns(layoutStitchText(font, 'H', { size }), I));
      const h = (H.y1 - H.y0) / 10;
      assert.ok(Math.abs(h - size) / size < 0.22, `${where}: H is ${h.toFixed(1)} mm for ${size} mm`); // script capitals vary
      // centred on the origin
      const bb = boxOf(runs);
      assert.ok(Math.abs(bb.x0 + bb.x1) < 30 && Math.abs(bb.y0 + bb.y1) < 60, `${where}: not centred`);
      // two lines are taller than one, wider letter spacing makes a line longer
      const one = boxOf(columnRuns(layoutStitchText(font, 'Hello', { size }), I));
      const two = boxOf(columnRuns(layoutStitchText(font, 'Hello\nHello', { size }), I));
      assert.ok(two.y1 - two.y0 > (one.y1 - one.y0) * 1.5, `${where}: line spacing`);
      const spaced = boxOf(columnRuns(layoutStitchText(font, 'Hello', { size, spacing: 2 }), I));
      assert.ok(Math.abs((spaced.x1 - spaced.x0) - (one.x1 - one.x0) - 80) < 12, `${where}: letter spacing`);
    }
  }
});

test('lettering in an embroidery font: characters the font lacks are skipped', async () => {
  const font = await loadStitchFont('caffeine', 20, loader);
  assert.equal(columnRuns(layoutStitchText(font, '', { size: 20 }), I).length, 0);
  assert.equal(columnRuns(layoutStitchText(font, '   \n  ', { size: 20 }), I).length, 0);
  const a = count(columnRuns(layoutStitchText(font, 'Hi', { size: 20 }), I));
  const b = count(columnRuns(layoutStitchText(font, 'H\u{1F600}i\u4E2D', { size: 20 }), I));
  assert.equal(a, b);
  assert.ok(a > 100);
  assert.deepEqual(missingChars(font, 'H\u{1F600}i\u4E2D #'), ['\u{1F600}', '\u4E2D', '#']);
  // a phone keyboard's curly apostrophe and long dash sew as the plain ones; a letter with an accent
  // the font lacks sews as the plain letter but is reported
  const plain = count(columnRuns(layoutStitchText(font, "It's a-b", { size: 20 }), I));
  assert.ok(Math.abs(count(columnRuns(layoutStitchText(font, 'It\u2019s a\u2013b', { size: 20 }), I)) - plain) < plain * 0.05);
  assert.deepEqual(missingChars(font, 'It\u2019s a\u2013b\u2026'), []);
  assert.deepEqual(missingChars(font, 'pi\u00F1a'), ['\u00F1']);
  assert.equal(count(columnRuns(layoutStitchText(font, 'pi\u00F1a', { size: 20 }), I)), count(columnRuns(layoutStitchText(font, 'pina', { size: 20 }), I)));
});

test('lettering in an embroidery font is a design part: settings, resize, save and load, export', async () => {
  const font = await loadStitchFont('caffeine', 18, loader);
  const obj = makeStitchText(font, { text: 'Stitch', fontId: 'caffeine', size: 18, color: 5, x: 30, y: -200 });
  assert.equal(obj.kind, 'text');
  assert.equal(obj.stitch.type, 'efont');
  assert.ok(obj.cols.e.length > 6 && obj.glyphs.length === 0);
  const n0 = obj.stitches.length;
  assert.ok(n0 > 800, `stitches ${n0}`);
  const bb0 = objectBBox(obj);
  assert.ok(Math.abs((bb0.x0 + bb0.x1) / 2 - 30) < 12 && Math.abs((bb0.y0 + bb0.y1) / 2 + 200) < 20);
  assert.ok(obj.stitches.filter((s) => s.j).length <= 12, 'few jumps');

  // settings
  obj.stitch.spacing = 8; regenerate(obj);
  assert.ok(obj.stitches.length < n0 * 0.7);
  obj.stitch.spacing = 0; obj.stitch.underlay = false; regenerate(obj);
  assert.ok(obj.stitches.length < n0);
  obj.stitch.underlay = true; obj.stitch.pull = 4; regenerate(obj);
  const wide = objectBBox(obj);
  assert.ok(wide.x1 - wide.x0 > bb0.x1 - bb0.x0 + 5);
  obj.stitch.pull = 0; regenerate(obj);
  assert.equal(obj.stitches.length, n0);

  // save and load gives the same stitches back
  const design = newDesign();
  design.objects.push(obj);
  const json = JSON.stringify(serializeDesign(design));
  assert.ok(!json.includes('"stitches":[{'), 'generated stitches are not stored');
  const back = hydrateDesign(JSON.parse(json));
  assert.deepEqual(back.objects[0].stitches, obj.stitches);
  const copy = cloneObject(obj);
  assert.notEqual(copy.id, obj.id);
  assert.equal(copy.stitches.length, n0);

  // resizing keeps the density: twice the size, about twice the stitches along each column
  transformObject(back.objects[0], [2, 0, 0, 2, 0, 0]);
  const bb2 = objectBBox(back.objects[0]);
  assert.ok(Math.abs((bb2.x1 - bb2.x0) / (bb0.x1 - bb0.x0) - 2) < 0.08);
  assert.ok(back.objects[0].stitches.length > n0 * 1.6);

  // edit the text, then switch to an outline font and back
  updateStitchText(obj, font, { text: 'Go', fontId: 'caffeine', size: 18, spacing: 0 });
  assert.ok(obj.stitches.length > 150 && obj.stitches.length < n0);
  assert.equal(obj.name, 'Go');
  const outline = await loadFont('poppins', (file) => { const b = readFileSync(new URL(file, root)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); });
  obj.stitch = { type: 'fill', spacing: 4, len: 30, angle: 0, underlay: true, locks: true };
  updateText(obj, outline, { text: 'Go', fontId: 'poppins', size: 18, spacing: 0 });
  assert.ok(!obj.cols && obj.glyphs.length === 2 && obj.stitches.length > 100);
  updateStitchText(obj, font, { text: 'Go', fontId: 'caffeine', size: 18, spacing: 0 });
  assert.equal(obj.stitch.type, 'efont');
  assert.ok(obj.cols && obj.glyphs.length === 0);

  // a tall block of lettering splits over the hoop positions like any other part
  const tall = newDesign();
  tall.objects.push(makeStitchText(font, { text: 'One\nTwo\nSix\nTen\nJoy', fontId: 'caffeine', size: 18, color: 5 }));
  const bbT = objectBBox(tall.objects[0]);
  assert.ok(bbT.y1 - bbT.y0 > 1000 && bbT.y1 - bbT.y0 < 1700, `height ${bbT.y1 - bbT.y0}`);
  assert.ok(designRuns(tall).length >= 1);
  const plan = planExport(tall, {});
  assert.ok(plan.files.length >= 2);
  for (const f of plan.files) assert.ok(f.bytes.length > 500 && f.stats.width <= 1000 && f.stats.height <= 1000);
});
