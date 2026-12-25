// Export: DST files, the check that reads every finished file back, and alignment between hoop positions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { genRun, genSatin, addLocks } from '../js/core/stitchgen.js';
import { writePES, decodePES, runsToCommands, commandStats, commandBounds, needlePoints, STITCH, JUMP, COLOR_CHANGE, END } from '../js/core/pes.js';
import { writeDST, decodeDST, readDST, dstRecords } from '../js/core/dst.js';
import { verifyFile, verifyExport, deviation } from '../js/core/verify.js';
import { planExport, guideText, machineRuns } from '../js/app/exporting.js';
import { measureDensity, thinDense, DENSE_LIMIT } from '../js/core/density.js';
import { makePath, stitchPreset, newDesign } from '../js/core/model.js';

const sample = () => runsToCommands([
  { color: 5, pts: addLocks(genRun([{ x: -300, y: -200 }, { x: 250, y: -180 }, { x: 260, y: 240 }], { len: 25 })) },
  { color: 5, pts: genRun([{ x: -100, y: 300 }, { x: 180, y: 320 }], { len: 25 }) },
  { color: 20, pts: genSatin([{ x: -200, y: 0 }, { x: 200, y: 40 }], { width: 40 }) },
]);

test('DST export: header, records and stitches', () => {
  const { cmds, colors } = sample();
  const bytes = writeDST(cmds, 'sample design name');
  assert.equal(bytes.length, 512 + 3 * dstRecords(cmds).length);
  const f = decodeDST(bytes);
  assert.equal(f.name, 'sample design na', 'label is cut to 16 characters');
  assert.ok(f.ended);
  assert.equal(Number(f.header.ST), f.records.length + 1, 'ST counts every record, the end mark included');
  assert.equal(Number(f.header.CO), 1);
  // the header says how far the design reaches from its starting point; y counts upwards
  const b = commandBounds(cmds);
  assert.deepEqual([Number(f.header['+X']), Number(f.header['-X']), Number(f.header['+Y']), Number(f.header['-Y'])], [b[2], -b[0], -b[1], b[3]]);
  assert.ok(f.records.every((r) => Math.abs(r.dx) <= 121 && Math.abs(r.dy) <= 121), 'no record moves more than 12.1 mm');
  // the long way to the first stitch and between parts is a row of jumps, each landing with the needle down
  assert.ok(f.records.filter((r) => r.kind === 'move').length >= 6);
  assert.deepEqual(f.blocks, needlePoints(cmds), 'same needle points, same colour blocks');
  assert.equal(readDST(bytes).blocks.length, colors.length);
  assert.deepEqual(readDST(bytes).blocks.flatMap((blk) => blk.stitches.map((q) => [q.x, q.y])), cmds.filter((c) => c[2] === STITCH).map((c) => [c[0], c[1]]));
});

test('the export check passes good files and catches damaged ones', () => {
  const { cmds, colors } = sample();
  for (const format of ['pes', 'dst']) {
    const bytes = format === 'pes' ? writePES(cmds, colors, 'ok') : writeDST(cmds, 'ok');
    const good = verifyFile({ format, bytes, cmds, colors });
    assert.deepEqual(good.errors, []);
    assert.ok(good.ok);
    const st = commandStats(cmds, colors);
    assert.deepEqual([good.facts.width, good.facts.height, good.facts.stitches, good.facts.blocks], [st.width, st.height, st.stitches, 2]);
    assert.equal(good.facts.zero, 0, 'no stitch is sewn twice in the same hole');
    assert.ok(good.facts.shortest >= 4, 'no stitch under 0.4 mm');
    // change any single byte of the stitch data: the check must notice every time
    const from = format === 'pes' ? decodePES(bytes).pec + 512 + 8 : 512;
    const to = format === 'pes' ? decodePES(bytes).streamEnd : bytes.length;
    let missed = 0;
    for (let i = from; i < to; i++) {
      const bad = bytes.slice();
      bad[i] ^= 0x01;
      if (verifyFile({ format, bytes: bad, cmds, colors }).ok) missed++;
    }
    assert.equal(missed, 0, `${format}: every damaged byte between ${from} and ${to} is noticed`);
    // cut the file short
    assert.equal(verifyFile({ format, bytes: bytes.slice(0, to - 40), cmds, colors }).ok, false);
    // a file that holds other stitches than intended
    const other = runsToCommands([{ color: 5, pts: [{ x: 0, y: 0 }, { x: 50, y: 0 }] }]);
    assert.equal(verifyFile({ format, bytes, cmds: other.cmds, colors: other.colors }).ok, false);
  }
  // too big for the machine
  const big = runsToCommands([{ color: 2, pts: genRun([{ x: -600, y: 0 }, { x: 600, y: 0 }], { len: 25 }) }]);
  const r = verifyFile({ format: 'pes', bytes: writePES(big.cmds, big.colors, 'big'), cmds: big.cmds, colors: big.colors });
  assert.ok(r.errors.some((e) => /larger than/.test(e)));
});

test('the export check rejects a PES file whose stitches are counted from the centre', () => {
  // This is how the files were written before: readable by viewers, but a Brother machine takes the
  // first two values of the stitch list as "where the first stitch is inside the box".
  const { cmds, colors } = sample();
  const bytes = writePES(cmds, colors, 'old');
  const f = decodePES(bytes);
  const first = cmds.find((c) => c[2] === STITCH);
  const old = bytes.slice();
  const at = f.pec + 512 + 16;
  const w1 = 0x9000 | (first[0] & 0xfff), w2 = 0x9000 | (first[1] & 0xfff);
  old[at] = w1 >> 8; old[at + 1] = w1 & 0xff; old[at + 2] = w2 >> 8; old[at + 3] = w2 & 0xff;
  const r = verifyFile({ format: 'pes', bytes: old, cmds, colors });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /shifted or cut off/.test(e)), r.errors.join(' | '));
  // tacks in the same colour as the stitching after them are not a reliable stop
  const tacky = runsToCommands([{ color: 5, pts: [{ x: -490, y: -490 }, { x: -478, y: -490 }, { x: -490, y: -478 }, { x: -490, y: -490 }] }, { color: 5, pts: [{ x: 490, y: 490 }, { x: 478, y: 490 }, { x: 490, y: 478 }, { x: 490, y: 490 }] }, { color: 5, stopBefore: true, pts: [{ x: 0, y: 0 }, { x: 50, y: 0 }] }]);
  const t = verifyFile({ format: 'pes', bytes: writePES(tacky.cmds, tacky.colors, 't'), cmds: tacky.cmds, colors: tacky.colors, tacks: true });
  assert.ok(t.errors.some((e) => /might not stop/.test(e)));
});

// A design sewn in three steps, one per position of the multi-position hoop: a line that only the
// middle position can sew in one piece, parts that only the top or the bottom position reaches,
// and a long line that has to be divided between two positions.
function tallDesign() {
  const d = newDesign();
  d.name = 'Tall test';
  d.hoop = 'sa434';
  const add = (o) => d.objects.push(o);
  add(makePath({ name: 'spine', color: 20, stitch: stitchPreset('bean'), paths: [{ pts: [{ x: -300, y: -400 }, { x: 200, y: -100 }, { x: -250, y: 150 }, { x: 300, y: 400 }], closed: false }] }));
  add(makePath({ name: 'middle box', color: 37, stitch: stitchPreset('fill'), paths: [{ pts: [{ x: -80, y: -60 }, { x: 120, y: -60 }, { x: 120, y: 90 }, { x: -80, y: 90 }], closed: true }] }));
  add(makePath({ name: 'top leaf', color: 5, stitch: stitchPreset('satin'), paths: [{ pts: [{ x: 100, y: -760 }, { x: 380, y: -640 }], closed: false }] }));
  add(makePath({ name: 'long line', color: 20, stitch: stitchPreset('run'), paths: [{ pts: [{ x: 420, y: -820 }, { x: 440, y: 0 }, { x: 420, y: 820 }], closed: false }] }));
  add(makePath({ name: 'bottom leaf', color: 5, stitch: stitchPreset('satin'), paths: [{ pts: [{ x: -380, y: 620 }, { x: -120, y: 770 }], closed: false }] }));
  return d;
}

test('three hoop positions: every file checked, and every stitch where the design has it', () => {
  const d = tallDesign();
  const { runs } = machineRuns(d);
  for (const format of ['pes', 'dst']) {
    const plan = planExport(d, { format, tacks: true, keepOrder: true });
    assert.deepEqual(plan.files.map((f) => f.field.id), ['middle', 'top', 'bottom']);
    assert.equal(plan.cutCount, 1, 'the long line is divided where two positions overlap');
    assert.ok(plan.check.ok, JSON.stringify(plan.check.files.map((f) => f.errors)));
    let total = 0;
    plan.files.forEach((f) => {
      assert.ok(f.name.endsWith(`.${format}`));
      assert.deepEqual([f.check.facts.width, f.check.facts.height], [980, 980], 'every file spans the whole window, so the machine centres all of them alike');
      assert.ok(f.check.facts.deviation <= 1, 'no stitch more than 0.1 mm from the design (rounding to the 0.1 mm grid of the file)');
      // Independently of the exporter: take the file apart, put its middle on the middle of the
      // hoop position, and compare with the design itself (not with the pieces the exporter made).
      const placed = format === 'pes'
        ? decodePES(f.bytes).blocks.map((blk) => blk.map((q) => ({ x: q.x - 490, y: q.y - 490 })))
        : decodeDST(f.bytes).blocks.map((blk) => blk.map((q) => ({ x: q.x, y: q.y })));
      assert.equal(placed[0].length, 8, 'first colour block: the two tacks');
      const dev = deviation(placed, { x: f.field.cx, y: f.field.cy }, runs, { skipBlocks: 1 });
      assert.ok(dev.worst <= 1, `${f.name}: furthest stitch ${dev.worst.toFixed(2)} units from the design`);
      // ... and the check would notice a file put 0.5 mm off
      assert.ok(deviation(placed, { x: f.field.cx + 5, y: f.field.cy }, runs, { skipBlocks: 1 }).worst > 3);
      // inside the machine's 100 x 100 mm area
      for (const blk of placed) for (const q of blk) assert.ok(Math.abs(q.x) <= 500 && Math.abs(q.y) <= 500);
      total += placed.slice(1).reduce((n, blk) => n + blk.length, 0);
    });
    assert.ok(total > 300);
    // the tack step never has the colour of the stitching that follows it
    for (const f of plan.files) assert.notEqual(f.colors[0], f.colors[1]);
    const guide = guideText(d, plan, { tacks: true });
    assert.match(guide, /Size on the machine: 98\.0 x 98\.0 mm/);
    assert.match(guide, /FILE CHECK/);
    assert.match(guide, format === 'pes' ? /the machine calls this step Silver/ : /DST files hold no thread colours/);
  }
  // without tacks the machine centres each file on its own stitching: the guide gives the move
  const loose = planExport(d, { tacks: false, keepOrder: true });
  assert.ok(loose.check.ok, JSON.stringify(loose.check.files.map((f) => f.errors)));
  assert.ok(loose.files.every((f) => f.check.facts.width < 980 && f.check.facts.deviation <= 1.5));
  assert.match(guideText(d, loose, { tacks: false }), /Move the pattern on the machine/);
});

test('single hoop: one checked file, centred, in either format', () => {
  const d = tallDesign();
  d.hoop = '4x4';
  d.objects = d.objects.filter((o) => o.name === 'middle box');
  for (const format of ['pes', 'dst']) {
    const plan = planExport(d, { format });
    assert.equal(plan.files.length, 1);
    assert.ok(plan.check.ok, JSON.stringify(plan.check.files[0].errors));
    assert.equal(plan.files[0].name, `Tall_test.${format}`);
    assert.ok(plan.files[0].check.facts.deviation <= 1);
  }
  const f = decodePES(planExport(d, {}).files[0].bytes);
  assert.equal(f.hoop, 0);
  assert.deepEqual([f.bounds.x0, f.bounds.y0, f.bounds.x1, f.bounds.y1], [0, 0, f.width, f.height]);
});

// ---------------------------------------------------------------- dense spots
const lineTo = (a, b, step = 25) => { const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / step)); const out = []; for (let i = 0; i <= n; i++) out.push({ x: Math.round(a.x + ((b.x - a.x) * i) / n), y: Math.round(a.y + ((b.y - a.y) * i) / n) }); return out; };
// every hole of `after` lies on the line that `before` drew (within 0.1 mm)
const onPath = (after, before) => after.every((q) => before.some((p, i) => i > 0 && (() => {
  const a = before[i - 1], vx = p.x - a.x, vy = p.y - a.y, l2 = vx * vx + vy * vy;
  const t = l2 ? Math.max(0, Math.min(1, ((q.x - a.x) * vx + (q.y - a.y) * vy) / l2)) : 0;
  return Math.hypot(q.x - (a.x + vx * t), q.y - (a.y + vy * t)) <= 1;
})()));

test('thinning dense spots: what is left out, and what never is', () => {
  // 1. lines passing straight through one point: the hole in the middle is left out of the later ones
  const through = [];
  for (let k = 0; k < 30; k++) { const a = (k / 30) * Math.PI; through.push(lineTo({ x: Math.round(-200 * Math.cos(a)), y: Math.round(-200 * Math.sin(a)) }, { x: Math.round(200 * Math.cos(a)), y: Math.round(200 * Math.sin(a)) })); }
  let copy = through.map((L) => L.map((p) => ({ ...p })));
  assert.ok(measureDensity(copy).densest > DENSE_LIMIT);
  let r = thinDense(copy);
  assert.ok(r.removed > 0 && r.after <= DENSE_LIMIT, JSON.stringify(r));
  assert.equal(measureDensity(copy).densest, r.after, 'the count it reports is the count that is measured');
  copy.forEach((L, i) => {
    assert.deepEqual([L[0], L[L.length - 1]], [through[i][0], through[i][through[i].length - 1]], 'both ends of every line stay');
    assert.ok(onPath(L, through[i]), 'what is left lies on the line that was drawn');
    for (let k = 1; k < L.length; k++) { const d = Math.hypot(L[k].x - L[k - 1].x, L[k].y - L[k - 1].y); assert.ok(d >= 4 && d <= 121); }
  });

  // 2. a bold line (sewn three times over) that many others cross: the extra passes go, the line stays
  const bold = [];
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2, tip = { x: Math.round(60 * Math.cos(a)), y: Math.round(60 * Math.sin(a)) }, o = { x: 3, y: 3 };
    bold.push([o, tip, o, tip, { x: tip.x * 2, y: tip.y * 2 }]);
  }
  copy = bold.map((L) => L.map((p) => ({ ...p })));
  r = thinDense(copy);
  assert.ok(r.removed > 0);
  assert.ok(copy.every((L) => L.length === 5 || L.length === 3), 'a whole there-and-back is left out, never half of one');
  copy.forEach((L, i) => assert.ok(onPath(L, bold[i])));

  // 3. the tip of a line is never cut off, however dense it is there: out to a point and back
  const tips = [];
  for (let k = 0; k < 30; k++) { const a = (k / 30) * Math.PI * 2, far = { x: Math.round(300 * Math.cos(a)), y: Math.round(300 * Math.sin(a)) }, mid = { x: Math.round(8 * Math.cos(a)), y: Math.round(8 * Math.sin(a)) }; tips.push([far, mid, { x: 5, y: 5 }, mid, far]); }
  copy = tips.map((L) => L.map((p) => ({ ...p })));
  r = thinDense(copy);
  assert.equal(r.removed, 0, 'nothing can be left out here without losing part of a line');
  assert.ok(copy.every((L) => L.length === 5));

  // 4. stitches fanning out from one point are stopped short of it, not removed
  const fan = [[]];
  for (let k = 0; k < 60; k++) { const a = (k / 60) * Math.PI * 2; fan[0].push({ x: Math.round(60 * Math.cos(a)) + 5, y: Math.round(60 * Math.sin(a)) + 5 }, { x: 5, y: 5 }); }
  fan[0].push({ x: 65, y: 5 });
  copy = fan.map((L) => L.map((p) => ({ ...p })));
  const n0 = copy[0].length;
  r = thinDense(copy);
  assert.ok(r.moved > 0 && r.after < r.before, JSON.stringify(r));
  assert.equal(copy[0].length, n0 - r.removed);
  assert.ok(onPath(copy[0], fan[0]));

  // 5. nothing dense: nothing is touched
  const calm = [lineTo({ x: 0, y: 0 }, { x: 300, y: 40 })];
  const same = calm.map((L) => L.map((p) => ({ ...p })));
  assert.deepEqual(thinDense(same), { removed: 0, moved: 0, before: 1, after: 1 });
  assert.deepEqual(same, calm);
});

test('Fix it: an export with a dense spot is thinned, checked and still lined up', () => {
  const d = newDesign();
  d.name = 'Dense';
  d.hoop = 'sa434';
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * Math.PI * 2;
    d.objects.push(makePath({ name: `ray ${k}`, color: 5, stitch: stitchPreset('bean'), paths: [{ pts: [{ x: 0, y: 0 }, { x: Math.cos(a) * 250, y: Math.sin(a) * 250 }], closed: false }] }));
  }
  for (const format of ['pes', 'dst']) {
    const plain = planExport(d, { format });
    assert.ok(plain.check.ok);
    assert.equal(plain.dense.length, 1);
    assert.ok(plain.dense[0].n > DENSE_LIMIT);
    assert.ok(Math.abs(plain.dense[0].x) <= 10 && Math.abs(plain.dense[0].y) <= 10, 'the spot is where the lines meet');
    assert.equal(plain.dense[0].ids.length, 9, 'and it names the parts that sew there');
    assert.match(plain.check.files[0].warnings.join(' '), /In one spot the needle goes down \d+ times/);

    const fixed = planExport(d, { format, thin: true });
    assert.ok(fixed.check.ok, JSON.stringify(fixed.check.files[0].errors));
    assert.equal(fixed.dense.length, 0);
    assert.deepEqual(fixed.check.files[0].warnings, []);
    assert.ok(fixed.thinned.removed > 0);
    assert.ok(fixed.files[0].check.facts.densest <= DENSE_LIMIT);
    assert.equal(fixed.files[0].stats.stitches, plain.files[0].stats.stitches - fixed.thinned.removed);
    assert.deepEqual([fixed.files[0].check.facts.width, fixed.files[0].check.facts.height], [plain.files[0].check.facts.width, plain.files[0].check.facts.height], 'the file keeps its size');
    assert.ok(fixed.files[0].check.facts.deviation <= 1, 'every stitch still lies on the design');
    assert.match(guideText(d, fixed, { tacks: true }), /Dense spots were thinned: \d+ needle holes left out/);
  }
  // a design drawn with the hoop turned: the spot is reported where it is on screen
  d.turn = 1;
  for (const o of d.objects) for (const s of o.stitches) { s.x += 300; s.y += 100; }
  const turned = planExport(d, {});
  assert.equal(turned.dense.length, 1);
  assert.ok(Math.abs(turned.dense[0].x - 300) <= 10 && Math.abs(turned.dense[0].y - 100) <= 10, JSON.stringify(turned.dense[0]));
});
