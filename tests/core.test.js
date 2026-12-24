import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { genRun, genSatin, genFill, fillRuns, joinRuns, addLocks } from '../js/core/stitchgen.js';
import { writePES, readPES, decodePES, runsToCommands, cleanStitches, commandStats, STITCH, JUMP, END, MIN_STITCH } from '../js/core/pes.js';
import { hoopGeometry, toHoop, fromHoop, canTurn, turnOf, MACHINE_SIDE } from '../js/core/hoops.js';
import { planExport, guideText } from '../js/app/exporting.js';
import { splitRuns, sectionRuns, tackRuns, tackFlip } from '../js/core/split.js';
import { makeZip, crc32 } from '../js/core/zip.js';
import { parsePathData } from '../js/core/svg.js';
import { loadFont, layoutText, makeText, FONTS } from '../js/core/text.js';
import { makePath, stitchPreset, designRuns, newDesign, serializeDesign, hydrateDesign, transformObject, objectBBox } from '../js/core/model.js';
import { bboxOf, bboxInside, rotateM, pointInRingsNonZero, resample, distToSegment } from '../js/core/geom.js';

const square = (cx, cy, half) => [{ x: cx - half, y: cy - half }, { x: cx + half, y: cy - half }, { x: cx + half, y: cy + half }, { x: cx - half, y: cy + half }];
const circle = (cx, cy, r, n = 64, ccw = false) => Array.from({ length: n }, (_, i) => { const t = ((ccw ? -i : i) / n) * Math.PI * 2; return { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) }; });
const maxStep = (pts) => pts.reduce((m, p, i) => (i ? Math.max(m, Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y)) : 0), 0);

test('running stitch keeps corners and spacing', () => {
  const pts = genRun([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], { len: 25 });
  assert.ok(pts.some((p) => p.x === 100 && p.y === 0), 'corner kept');
  assert.ok(maxStep(pts) <= 26);
  assert.equal(pts.length, 9);
  const bean = genRun([{ x: 0, y: 0 }, { x: 100, y: 0 }], { len: 25, repeats: 3 });
  assert.equal(bean.length, 1 + 4 * 3);
});

test('satin column has the requested width', () => {
  const pts = genSatin([{ x: 0, y: 0 }, { x: 300, y: 0 }], { width: 40, spacing: 4, underlay: false });
  const ys = pts.map((p) => p.y);
  assert.ok(Math.abs(Math.max(...ys) - 20) < 0.01 && Math.abs(Math.min(...ys) + 20) < 0.01);
  assert.ok(pts.length > 140 && pts.length < 160, `count ${pts.length}`);
});

test('fill covers a square and stays inside it', () => {
  const ring = square(0, 0, 100);
  const runs = fillRuns([ring], { angle: 0, spacing: 4, len: 35, pull: 0 });
  assert.equal(runs.length, 1, 'a convex shape sews in one run');
  for (const p of runs[0]) assert.ok(Math.abs(p.x) <= 100.01 && Math.abs(p.y) <= 100.01);
  const ys = new Set(runs[0].map((p) => Math.round(p.y * 10)));
  assert.ok(ys.size >= 49 && ys.size <= 51, `rows ${ys.size}`);
  assert.ok(maxStep(runs[0]) <= 35 * 1.3);
  // angled
  const r45 = fillRuns([ring], { angle: 45, spacing: 4, len: 35, pull: 0 });
  for (const p of r45.flat()) assert.ok(Math.abs(p.x) <= 100.01 && Math.abs(p.y) <= 100.01);
});

test('fill leaves holes empty and sews every row', () => {
  const rings = [circle(0, 0, 200), circle(0, 0, 80, 48, true)];
  const runs = fillRuns(rings, { angle: 0, spacing: 4, len: 35, pull: 0 });
  let inHole = 0, total = 0;
  for (const r of runs) for (let i = 1; i < r.length; i++) {
    const a = r[i - 1], b = r[i];
    if (Math.abs(a.y - b.y) > 0.01) continue; // only real fill rows
    total++;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (Math.hypot(mx, my) < 70) inHole++;
  }
  assert.equal(inHole, 0);
  assert.ok(total > 500, `rows stitched: ${total}`);
  // overlapping same-direction rings fill solid (non-zero rule)
  const over = fillRuns([circle(-50, 0, 100), circle(50, 0, 100)], { angle: 0, spacing: 4, len: 400 });
  const mid = over.flat().filter((p) => Math.abs(p.y) < 3);
  assert.ok(Math.min(...mid.map((p) => p.x)) < -140 && Math.max(...mid.map((p) => p.x)) > 140);
});

test('PES files round-trip through our own reader', () => {
  const runs = [
    { color: 5, pts: genRun([{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }], { len: 25 }) },
    { color: 5, pts: genRun([{ x: -200, y: 200 }, { x: 200, y: 200 }], { len: 25 }) },
    { color: 20, pts: genSatin([{ x: -200, y: 0 }, { x: 200, y: 0 }], { width: 40 }) },
  ];
  const { cmds, colors } = runsToCommands(runs);
  assert.deepEqual(colors, [5, 20]);
  const bytes = writePES(cmds, colors, 'roundtrip');
  assert.equal(String.fromCharCode(...bytes.subarray(0, 8)), '#PES0001');
  const back = readPES(bytes);
  assert.equal(back.name, 'roundtri');
  assert.equal(back.blocks.length, 2);
  assert.deepEqual(back.blocks.map((b) => b.color), [5, 20]);
  // a file is read back centred, the way a machine places it
  const st = commandStats(cmds, colors);
  const cx = (st.bounds[0] + st.bounds[2]) / 2, cy = (st.bounds[1] + st.bounds[3]) / 2;
  const want = cmds.filter((c) => c[2] === STITCH).map((c) => [c[0] - cx, c[1] - cy]);
  const got = back.blocks.flatMap((b) => b.stitches.map((s) => [s.x, s.y]));
  assert.deepEqual(got, want);
  assert.equal(back.blocks[0].stitches.filter((s) => s.j).length, 1, 'jump between the two red runs survives');
});

test('PES stitch list is written the way Brother machines read it', () => {
  // a design drawn off-centre, starting neither at its left nor at its top edge
  const runs = [
    { color: 5, pts: [{ x: 40, y: -30 }, { x: -210, y: 55 }, { x: 15, y: 300 }] },
    { color: 20, pts: [{ x: 330, y: 0 }, { x: 330, y: 60 }, { x: 300, y: 90 }] },
    { color: 20, pts: [{ x: -100, y: 200 }, { x: -60, y: 200 }] },
  ];
  const { cmds, colors } = runsToCommands(runs);
  const st = commandStats(cmds, colors);
  assert.deepEqual(st.bounds, [-210, -30, 330, 300]);
  const f = decodePES(writePES(cmds, colors, 'origin'));
  assert.equal(f.hoop, 0, 'a design that fits is marked for the 100 x 100 mm hoop');
  assert.deepEqual([f.width, f.height], [540, 330]);
  // the two words in front of the stitches: the first stitch, counted from the top-left corner of the box
  assert.deepEqual(f.words, [0x9000 | (40 + 210), 0x9000 | (-30 + 30)]);
  assert.deepEqual(f.start, { x: 250, y: 0 });
  // so every needle point lies inside the box the header announces, touching all four sides
  assert.deepEqual(f.bounds, { x0: 0, y0: 0, x1: 540, y1: 330 });
  const want = cmds.filter((c) => c[2] === STITCH).map((c) => [c[0] + 210, c[1] + 30]);
  assert.deepEqual(f.blocks.flat().map((q) => [q.x, q.y]), want);
  // the stitch list opens with the needle going down on the spot, as in Brother's own files
  assert.deepEqual([f.records[0].kind, f.records[0].dx, f.records[0].dy], ['stitch', 0, 0]);
  // moves: flag 0x10 right after a colour change, 0x20 inside a colour, each followed by a landing stitch
  const kinds = f.records.map((r) => (r.kind === 'move' ? `move${r.flag.toString(16)}` : r.kind));
  assert.deepEqual(kinds.filter((k) => k !== 'stitch'), ['color', 'move10', 'move20']);
  f.records.forEach((r, i) => { if (r.kind === 'move') assert.deepEqual([f.records[i + 1].kind, f.records[i + 1].dx, f.records[i + 1].dy], ['stitch', 0, 0]); });
  assert.deepEqual(f.colors, [5, 20]);
  assert.ok(f.ended && f.thumbBytes === 3 * 228, 'stitch list ends, one picture per colour plus the overview');

  // a design too big for the small hoop says so; a very long move is written in several records
  const big = runsToCommands([{ color: 2, pts: [{ x: -1400, y: 0 }, { x: -1300, y: 0 }] }, { color: 2, pts: [{ x: 1300, y: 900 }, { x: 1400, y: 900 }] }]);
  const g = decodePES(writePES(big.cmds, big.colors, 'big'));
  assert.equal(g.hoop, 1);
  const moves = g.records.filter((r) => r.kind === 'move');
  assert.equal(moves.length, 3);
  assert.ok(moves.every((m) => Math.abs(m.dx) <= 1200 && Math.abs(m.dy) <= 1200));
  assert.deepEqual([moves.reduce((n, m) => n + m.dx, 0), moves.reduce((n, m) => n + m.dy, 0)], [2600, 900]);
  assert.deepEqual(g.bounds, { x0: 0, y0: 0, x1: 2800, y1: 900 });
});

test('export leaves out stitches too short to sew cleanly', () => {
  // a line with needle holes 0.1 - 0.3 mm apart in the middle, and a doubled start
  const pts = [{ x: 0, y: 0 }, { x: 0.4, y: 0.2 }, { x: 25, y: 0 }, { x: 26, y: 0 }, { x: 28, y: 0 }, { x: 29.4, y: 0 }, { x: 50, y: 0 }, { x: 75, y: 0 }, { x: 76, y: 1 }];
  const clean = cleanStitches(pts);
  assert.deepEqual(clean, [{ x: 0, y: 0 }, { x: 25, y: 0 }, { x: 29, y: 0 }, { x: 50, y: 0 }, { x: 76, y: 1 }], 'short stitches merge, both ends stay where they were');
  for (let i = 1; i < clean.length; i++) assert.ok(Math.hypot(clean[i].x - clean[i - 1].x, clean[i].y - clean[i - 1].y) >= MIN_STITCH);
  // generated stitches with locks: nothing below 0.4 mm is left, and the tie stitches survive
  const run = addLocks(genRun([{ x: 0, y: 0 }, { x: 300, y: 40 }, { x: 310, y: 300 }], { len: 25 }));
  const { cmds, merged } = runsToCommands([{ color: 5, pts: run }]);
  assert.equal(merged, 0, 'ordinary stitching is not touched');
  const st = cmds.filter((c) => c[2] === STITCH);
  assert.equal(st.length, run.length);
  // two runs that meet end to start are sewn straight through, without a jump or a doubled stitch
  const joined = runsToCommands([{ color: 5, pts: [{ x: 0, y: 0 }, { x: 30, y: 0 }] }, { color: 5, pts: [{ x: 31, y: 1 }, { x: 60, y: 0 }] }, { color: 5, pts: [{ x: 64, y: 3 }, { x: 90, y: 0 }] }]);
  assert.deepEqual(joined.cmds.map((c) => c[2]), [JUMP, STITCH, STITCH, STITCH, STITCH, STITCH, END]);
  assert.deepEqual(joined.cmds.filter((c) => c[2] === STITCH).map((c) => c[0]), [0, 30, 60, 64, 90]);
  // a run that is nothing but one spot is left out
  assert.equal(runsToCommands([{ color: 5, pts: [{ x: 5, y: 5 }, { x: 5.2, y: 5.1 }, { x: 5, y: 5 }] }]).cmds.length, 0);
});

test('multi-position hoop geometry (SA434 / EF71)', () => {
  const g = hoopGeometry('sa434', { margin: 0 });
  assert.equal(g.fields.length, 3);
  assert.deepEqual(g.fields.map((f) => f.cy), [-360, 0, 360]);
  assert.deepEqual(g.outer, { x0: -500, y0: -860, x1: 500, y1: 860 }); // 100 x 172 mm
  const m = hoopGeometry('sa434', { margin: 10 });
  assert.equal(m.fields[0].y0, -850);
  assert.equal(m.fields[0].y1, 130);
});

const fieldsOf = (margin = 10) => hoopGeometry('sa434', { margin }).fields;
const allInside = (res) => {
  for (const s of res.sections) for (const u of s.runs) assert.ok(bboxInside(u.bb, s.field, 0.02), `run fits the ${s.field.label} window`);
};

test('split: small design needs a single hooping', () => {
  const runs = [{ color: 5, pts: genRun(circle(0, 0, 300), { len: 25, closed: true }) }];
  const res = splitRuns(runs, fieldsOf());
  assert.equal(res.sections.length, 1);
  assert.equal(res.sections[0].field.id, 'middle');
  assert.equal(res.problems.length, 0);
});

test('split: tall design is divided between top and bottom and nothing is lost', () => {
  const tall = joinRuns(genFill([[{ x: -300, y: -800 }, { x: 300, y: -800 }, { x: 300, y: 800 }, { x: -300, y: 800 }]], { angle: 0, spacing: 4, len: 35, underlay: false }), false);
  const runs = [{ color: 2, pts: tall }];
  const res = splitRuns(runs, fieldsOf());
  assert.equal(res.problems.length, 0);
  assert.deepEqual(res.sections.map((s) => s.field.id), ['top', 'bottom']);
  allInside(res);
  const rowsCovered = new Set();
  for (const s of res.sections) for (const u of s.runs) for (const p of u.pts) rowsCovered.add(Math.round(p.y));
  assert.ok(rowsCovered.has(-798) && rowsCovered.has(798));
  // vertical rows cross the cut once each: still only two hoopings, joined by short stitches not jumps
  const vert = joinRuns(genFill([[{ x: -300, y: -800 }, { x: 300, y: -800 }, { x: 300, y: 800 }, { x: -300, y: 800 }]], { angle: 90, spacing: 4, len: 35, underlay: false }), false);
  const res2 = splitRuns([{ color: 2, pts: vert }], fieldsOf());
  assert.equal(res2.sections.length, 2);
  assert.ok(res2.sections[0].runs.length <= 3, `pieces in top: ${res2.sections[0].runs.length}`);
  allInside(res2);
});

test('split: layering order is preserved and hoop moves are minimised', () => {
  const runs = [
    { color: 2, pts: genRun(circle(0, -600, 150), { len: 25, closed: true }) }, // top only
    { color: 5, pts: genRun(circle(0, 600, 150), { len: 25, closed: true }) },  // bottom only
    { color: 20, pts: genRun(circle(0, -600, 100), { len: 25, closed: true }) }, // top, over run 0
    { color: 13, pts: genRun(circle(0, 600, 100), { len: 25, closed: true }) },  // bottom, over run 1
  ];
  const res = splitRuns(runs, fieldsOf());
  assert.equal(res.sections.length, 2, 'two hoopings instead of four');
  for (const s of res.sections) assert.ok(s.runs[0].run < s.runs[1].run, 'under-layer first');
  const strict = splitRuns(runs, fieldsOf(), { keepOrder: true });
  assert.equal(strict.sections.length, 4);
  assert.deepEqual(strict.sections.flatMap((s) => s.runs.map((u) => u.run)), [0, 1, 2, 3]);
});

test('split: stitches outside the hoop are reported', () => {
  const res = splitRuns([{ color: 2, pts: [{ x: 0, y: 0 }, { x: 600, y: 0 }] }], fieldsOf());
  assert.equal(res.problems.length, 1);
  assert.equal(res.sections.length, 0);
});

test('section files are centred on their hoop position by the corner tacks', () => {
  const runs = [{ color: 5, pts: genRun(circle(120, -500, 200), { len: 25, closed: true }) }];
  const res = splitRuns(runs, fieldsOf(10));
  const sec = res.sections[0];
  const withTacks = sectionRuns(sec, { tacks: true });
  const { cmds, colors } = runsToCommands(withTacks, { dx: -sec.field.cx, dy: -sec.field.cy });
  const st = commandStats(cmds, colors);
  assert.deepEqual(st.bounds, [-490, -490, 490, 490], 'extent is symmetric about the window centre');
  assert.deepEqual(colors, [16, 5], 'tacks are a colour block of their own, in another colour than the stitching');
  assert.deepEqual(runsToCommands(sectionRuns({ ...sec, runs: sec.runs.map((u) => ({ ...u, color: 16 })) }, { tacks: true })).colors, [39, 16]);
  const bytes = writePES(cmds, colors, 'sec');
  const back = readPES(bytes);
  assert.equal(back.blocks.length, 2);
  // read back, the design sits exactly where it was drawn, measured from the middle of the window
  const want = cmds.filter((c) => c[2] === STITCH).map((c) => [c[0], c[1]]);
  assert.deepEqual(back.blocks.flatMap((b) => b.stitches.map((q) => [q.x, q.y])), want);
  const f = decodePES(bytes);
  assert.deepEqual([f.width, f.height, f.hoop], [980, 980, 0]);
  assert.deepEqual(f.blocks[0].length, 8, 'the first block is the two tacks and nothing else');
});

test('zip writer', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const z = makeZip([{ name: 'a.pes', data: new Uint8Array([1, 2, 3]) }, { name: 'b.pes', data: new Uint8Array(10) }]);
  assert.equal(z[0], 0x50); assert.equal(z[1], 0x4b);
  const dv = new DataView(z.buffer);
  assert.equal(dv.getUint32(z.length - 22, true), 0x06054b50);
  assert.equal(dv.getUint16(z.length - 22 + 10, true), 2);
});

test('SVG path data parser', () => {
  const s = parsePathData('M10 10 h20 v20 h-20 z M50,50 L60,60');
  assert.equal(s.length, 2);
  assert.equal(s[0].closed, true);
  assert.deepEqual(s[0].pts, [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }]);
  const c = parsePathData('M0 0 C 0 50 100 50 100 0 S 200 -50 200 0 A 50 50 0 0 1 300 0');
  assert.equal(c.length, 1);
  const last = c[0].pts[c[0].pts.length - 1];
  assert.ok(Math.abs(last.x - 300) < 1e-6 && Math.abs(last.y) < 1e-6);
  const arcTop = Math.min(...c[0].pts.filter((p) => p.x > 200).map((p) => p.y));
  assert.ok(Math.abs(arcTop + 50) < 1, `arc apex ${arcTop}`);
});

test('lettering produces filled glyphs for every bundled font', async () => {
  const loader = async (file) => { const b = readFileSync(new URL('../' + file, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  for (const f of FONTS) {
    const font = await loadFont(f.id, loader);
    const glyphs = layoutText(font, 'Abc', { size: 15 });
    assert.equal(glyphs.length, 3, f.id);
    const obj = makeText(font, { text: 'Hello', fontId: f.id, size: 15, stitch: stitchPreset('satinfill'), color: 5 });
    assert.ok(obj.stitches.length > 300, `${f.id}: ${obj.stitches.length} stitches`);
    const bb = objectBBox(obj);
    assert.ok(bb.y1 - bb.y0 > 140 && bb.y1 - bb.y0 < 320, `${f.id} height ${(bb.y1 - bb.y0) / 10} mm`);
  }
});

test('design model: save/load and transforms', () => {
  const d = newDesign();
  const a = makePath({ paths: [{ closed: true, pts: square(0, 0, 100) }], stitch: stitchPreset('fill'), color: 5, name: 'sq' });
  const b = makePath({ paths: [{ closed: false, pts: [{ x: -200, y: 0 }, { x: 0, y: -150 }, { x: 200, y: 0 }] }], smooth: true, stitch: stitchPreset('satin'), color: 2, name: 'arc' });
  d.objects.push(a, b);
  b.stitches[5].x += 3; b.edited = true;
  const json = JSON.parse(JSON.stringify(serializeDesign(d)));
  assert.equal(json.objects[0].stitches, undefined, 'generated stitches are not stored');
  const back = hydrateDesign(json);
  assert.equal(back.objects[0].stitches.length, a.stitches.length);
  assert.equal(back.objects[1].edited, true);
  assert.ok(Math.abs(back.objects[1].stitches[5].x - b.stitches[5].x) < 0.06);
  const before = objectBBox(a);
  transformObject(a, rotateM(Math.PI / 2));
  const after = objectBBox(a);
  assert.ok(Math.abs(after.x1 - after.x0 - (before.y1 - before.y0)) < 3);
  assert.equal(a.stitch.angle, 135);
  const runs = designRuns(d);
  assert.ok(runs.length >= 2);
  assert.ok(pointInRingsNonZero({ x: 0, y: 0 }, [square(0, 0, 100)]));
});

test('running stitches shorten on tight curves so they follow the drawn line', () => {
  const ring = circle(0, 0, 20, 96); // a 4 mm circle
  const st = genRun(ring, { len: 25, closed: true });
  assert.ok(st.length >= 8, `a tiny circle needs many short stitches, got ${st.length}`);
  for (let i = 1; i < st.length; i++) {
    const mid = { x: (st[i].x + st[i - 1].x) / 2, y: (st[i].y + st[i - 1].y) / 2 };
    assert.ok(Math.abs(Math.hypot(mid.x, mid.y) - 20) < 2.2, 'chord stays within 0.2 mm of the circle');
  }
  // straight lines keep the full stitch length
  const line = resample([{ x: 0, y: 0 }, { x: 100, y: 0 }], 25, false, 28, 1.5);
  assert.equal(line.length, 5);
});

test('fill travel never crosses the hole of a ring or leaves the shape', () => {
  for (const angle of [0, 30, 45, 90, 135]) {
    const rings = [circle(0, 0, 150, 96), circle(0, 0, 70, 64, true)];
    const runs = fillRuns(rings, { angle, spacing: 4, len: 70, pull: 0 });
    assert.equal(runs.length, 1, `a ring is one connected piece: no jumps (angle ${angle})`);
    const pts = runs[0];
    for (let i = 1; i < pts.length; i++) {
      for (const t of [0.25, 0.5, 0.75]) {
        const q = { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
        const r = Math.hypot(q.x, q.y);
        assert.ok(r > 66 && r < 152, `stitch ${i} strays to radius ${r.toFixed(1)} (angle ${angle})`);
      }
    }
  }
});

test('split: divided parts overlap slightly at the joint', () => {
  const line = [{ x: 0, y: -800 }, { x: 0, y: 800 }];
  const res = splitRuns([{ color: 1, pts: genRun(line, { len: 25 }) }], fieldsOf(), { locks: false });
  assert.equal(res.sections.length, 2);
  const [a, b] = res.sections.map((s) => bboxOf(s.runs[0].pts));
  const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  assert.ok(overlap > 5 && overlap < 20, `pieces overlap by about 1 mm, got ${overlap / 10} mm`);
});

test('split: picks the hoop positions that need the fewest hoopings', () => {
  // flower: a head that only fits Top, leaves that only fit Bottom, and a stem crossing both
  const stem = { color: 1, pts: genSatin([{ x: 0, y: 780 }, { x: 0, y: -280 }], { width: 30, spacing: 4 }) };
  const head = { color: 2, pts: joinRuns(genFill([circle(0, -520, 250, 48)], { angle: 90, spacing: 6, len: 35 }), false) };
  const leaf = { color: 3, pts: joinRuns(genFill([square(-150, 400, 180)], { angle: 60, spacing: 6, len: 35 }), false) };
  const res = splitRuns([stem, leaf, head], fieldsOf());
  assert.equal(res.problems.length, 0);
  assert.deepEqual(res.sections.map((s) => s.field.id).sort(), ['bottom', 'top']);
  allInside(res);
});

test('positioning tacks avoid the design when a corner is stitched over', () => {
  const field = fieldsOf(10)[1];
  const blob = { runs: [{ pts: square(field.cx - field.halfW + 30, field.cy - field.halfH + 30, 25), bb: bboxOf(square(field.cx - field.halfW + 30, field.cy - field.halfH + 30, 25)) }] };
  assert.equal(tackFlip(field, [blob]), true, 'top-left corner is covered: use the other diagonal');
  assert.equal(tackFlip(field, [{ runs: [{ pts: square(0, 0, 50), bb: bboxOf(square(0, 0, 50)) }] }]), false);
  for (const flip of [false, true]) {
    const bb = bboxOf(tackRuns(field, 1, flip).flatMap((t) => t.pts));
    assert.deepEqual([bb.x0, bb.y0, bb.x1, bb.y1], [field.x0, field.y0, field.x1, field.y1], 'either diagonal spans the whole window');
  }
});

test('landscape hoop: drawn lying on its side, exported the way the machine holds it', () => {
  const up = hoopGeometry('sa434'), side = hoopGeometry('sa434', { turned: true });
  assert.equal(side.turned, true);
  assert.equal(side.area.x1 - side.area.x0, up.area.y1 - up.area.y0);
  assert.equal(side.area.y1 - side.area.y0, up.area.x1 - up.area.x0);
  // a quarter turn clockwise: the top end of the hoop is on the right
  const at = (id) => side.fields.find((f) => f.id === id);
  assert.ok(at('top').cx > 0 && at('bottom').cx < 0 && at('middle').cx === 0 && at('top').cy === 0);
  for (const f of side.fields) {
    const u = up.fields[f.index];
    const a = toHoop({ x: f.x0, y: f.y0 }), b = toHoop({ x: f.x1, y: f.y1 });
    assert.deepEqual([Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)], [u.x0, u.y0, u.x1, u.y1], `${f.id} window`);
  }
  assert.deepEqual(fromHoop(toHoop({ x: 12, y: -34 })), { x: 12, y: -34 });
  const q = { x: 12, y: -34 }, m = rotateM(Math.PI / 2);
  assert.deepEqual({ x: Math.round(m[0] * q.x + m[2] * q.y + m[4]), y: Math.round(m[1] * q.x + m[3] * q.y + m[5]) }, fromHoop(q), 'turning the design follows the hoop');
  assert.equal(canTurn('sa434'), true);
  assert.equal(canTurn('4x4'), true);
  assert.equal(side.turn, 1);
  assert.equal(side.side, 'top');

  // 160 mm wide: too wide for the upright hoop, fine once the hoop lies on its side
  const d = newDesign();
  d.objects.push(makePath({ color: 5, stitch: stitchPreset('fill'), paths: [{ pts: [{ x: -800, y: -300 }, { x: 800, y: -300 }, { x: 800, y: 300 }, { x: -800, y: 300 }], closed: true }] }));
  d.objects.push(makePath({ color: 20, stitch: stitchPreset('run'), paths: [{ pts: [{ x: -780, y: -420 }, { x: -600, y: -420 }], closed: false }] })); // a mark at the top left
  assert.ok(planExport(d).problems.length > 0, 'does not fit upright');
  d.turn = true;
  const plan = planExport(d);
  assert.equal(plan.turned, true);
  assert.equal(plan.problems.length, 0);
  assert.ok(plan.files.length >= 2, 'still split over hoop positions');
  for (const f of plan.files) {
    const bb = bboxOf(f.runs.flatMap((r) => r.pts));
    assert.ok(bboxInside(bb, f.field, 0.05), `${f.field.id} file stays inside its window`);
    assert.ok(bb.x1 - bb.x0 <= 1000 && bb.y1 - bb.y0 <= 1000);
  }
  // the left side of the drawing is at the bottom end of the hoop, its top points left
  const mark = plan.files.flatMap((f) => f.runs.filter((r) => r.color === 20).map((r) => ({ f, r })));
  assert.ok(mark.length >= 1);
  for (const { f, r } of mark) {
    assert.equal(f.field.id, 'bottom');
    assert.ok(r.pts.every((p) => p.x < -400 && p.y > 550), 'mark is at the bottom left on the machine');
  }
  assert.match(guideText(d, plan, { tacks: true }), /turned a quarter turn/);
  // saved with the design; turning the drawing itself gives the same thing in the upright hoop
  assert.equal(hydrateDesign(JSON.parse(JSON.stringify(serializeDesign(d)))).turn, 1);
  assert.equal(hydrateDesign(JSON.parse(JSON.stringify(serializeDesign(newDesign())))).turn, 0);
  const e = hydrateDesign(JSON.parse(JSON.stringify(serializeDesign(d))));
  e.turn = false;
  for (const o of e.objects) transformObject(o, rotateM(-Math.PI / 2));
  const plan2 = planExport(e);
  assert.equal(plan2.problems.length, 0);
  const used = (pl) => [...new Set(pl.files.map((f) => f.field.id))].sort();
  assert.deepEqual(used(plan2), used(plan));
  const whole = (pl) => bboxOf(pl.files.flatMap((f) => f.runs.flatMap((r) => r.pts)));
  for (const k of ['x0', 'y0', 'x1', 'y1']) assert.ok(Math.abs(whole(plan2)[k] - whole(plan)[k]) < 8, `${k}: ${whole(plan2)[k]} vs ${whole(plan)[k]}`);
});

test('hoop seen from all four sides: machine side left, top, right or bottom', () => {
  assert.deepEqual([false, true, 0, 1, 2, 3, 4, 5, -1, undefined, null, 'x'].map(turnOf), [0, 1, 0, 1, 2, 3, 0, 1, 3, 0, 0, 0]);
  assert.deepEqual(MACHINE_SIDE, ['left', 'top', 'right', 'bottom']);
  const up = hoopGeometry('sa434');
  const centre = (r) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
  for (let t = 0; t < 4; t++) {
    const g = hoopGeometry('sa434', { turned: t });
    assert.equal(g.turn, t);
    assert.equal(g.side, MACHINE_SIDE[t]);
    assert.equal(g.turned, t % 2 === 1);
    // the hoop's top end: up, right, down, left
    const top = g.fields.find((f) => f.id === 'top');
    assert.deepEqual([Math.sign(top.cx), Math.sign(top.cy)], [[0, -1], [1, 0], [0, 1], [-1, 0]][t], `top end, turn ${t}`);
    // the machine side (the left edge of the upright hoop) is where `side` says
    const edge = fromHoop({ x: up.outer.x0, y: 0 }, t);
    assert.deepEqual([Math.sign(edge.x), Math.sign(edge.y)], { left: [-1, 0], top: [0, -1], right: [1, 0], bottom: [0, 1] }[g.side], `machine side, turn ${t}`);
    // every window is the upright window, turned
    for (const f of g.fields) {
      const u = up.fields[f.index];
      const a = toHoop({ x: f.x0, y: f.y0 }, t), b = toHoop({ x: f.x1, y: f.y1 }, t);
      assert.deepEqual([Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)], [u.x0, u.y0, u.x1, u.y1], `${f.id} window, turn ${t}`);
      assert.ok(!Object.is(f.cx, -0) && !Object.is(f.cy, -0));
    }
    assert.deepEqual(centre(g.area), { x: 0, y: 0 });
    assert.deepEqual(fromHoop(toHoop({ x: 12, y: -34 }, t), t), { x: 12, y: -34 });
    // turning the design by as many quarter turns keeps it in step with the hoop
    const q = { x: 12, y: -34 }, m = rotateM((t * Math.PI) / 2), r = fromHoop(q, t);
    assert.deepEqual([Math.round(m[0] * q.x + m[2] * q.y + m[4]), Math.round(m[1] * q.x + m[3] * q.y + m[5])], [r.x, r.y], `turn ${t}`);
  }
  // an old project file that says `turn: true` is the hoop on its side with the machine side on top
  assert.equal(hoopGeometry('sa434', { turned: true }).side, 'top');
  // the square hoop can be looked at from every side too
  for (let t = 0; t < 4; t++) assert.equal(hoopGeometry('4x4', { turned: t }).side, MACHINE_SIDE[t]);

  // One design, drawn the same way on screen, exported with the hoop seen from each side: an L-shaped mark near the
  // top left of the drawing ends up in a different corner of the real hoop each time.
  const where = [
    (p) => p.x < 0 && p.y < 0,  // machine side left: as drawn
    (p) => p.x < 0 && p.y > 0,  // on top: left of the drawing at the Bottom end, its top towards the machine side
    (p) => p.x > 0 && p.y > 0,  // on the right: upside down
    (p) => p.x > 0 && p.y < 0,  // at the bottom: left of the drawing at the Top end, its top away from the machine side
  ];
  const ends = [['top'], ['bottom'], ['bottom'], ['top']];
  for (let t = 0; t < 4; t++) {
    const long = t % 2 === 1; // the hoop's long side runs left-right on screen
    const d = newDesign();
    d.turn = t;
    const box = long ? [{ x: -700, y: -350 }, { x: 700, y: -350 }, { x: 700, y: 350 }, { x: -700, y: 350 }] : [{ x: -350, y: -700 }, { x: 350, y: -700 }, { x: 350, y: 700 }, { x: -350, y: 700 }];
    d.objects.push(makePath({ color: 5, stitch: stitchPreset('run'), paths: [{ pts: box, closed: true }] }));
    const c = box[0];
    d.objects.push(makePath({ color: 20, stitch: stitchPreset('run'), paths: [{ pts: [{ x: c.x + 20, y: c.y + 120 }, { x: c.x + 20, y: c.y + 20 }, { x: c.x + 220, y: c.y + 20 }], closed: false }] }));
    const plan = planExport(d);
    assert.equal(plan.turn, t);
    assert.equal(plan.problems.length, 0, `fits, turn ${t}`);
    assert.ok(plan.files.length >= 2);
    const marks = plan.files.flatMap((f) => f.runs.filter((r) => r.color === 20).map((r) => ({ f, r })));
    assert.ok(marks.length >= 1);
    for (const { f, r } of marks) {
      assert.ok(ends[t].includes(f.field.id), `mark sewn at the ${ends[t]} end, turn ${t} (was ${f.field.id})`);
      assert.ok(r.pts.every(where[t]), `mark corner, turn ${t}`);
    }
    for (const f of plan.files) assert.ok(bboxInside(bboxOf(f.runs.flatMap((r) => r.pts)), f.field, 0.05));
    const guide = guideText(d, plan, { tacks: true });
    if (t === 0) assert.doesNotMatch(guide, /turned on screen/);
    else assert.match(guide, [null, /turned a quarter turn[\s\S]*BOTTOM|turned a quarter turn[\s\S]*Bottom end/, /turned half a turn/, /turned a quarter turn[\s\S]*Top end/][t]);
    assert.equal(hydrateDesign(JSON.parse(JSON.stringify(serializeDesign(d)))).turn, t);
    // turning the drawing back and standing the hoop upright gives the same files
    const e = hydrateDesign(JSON.parse(JSON.stringify(serializeDesign(d))));
    e.turn = 0;
    for (const o of e.objects) transformObject(o, rotateM((-t * Math.PI) / 2));
    const plan2 = planExport(e);
    assert.deepEqual(plan2.files.map((f) => [f.field.id, f.stats.stitches]), plan.files.map((f) => [f.field.id, f.stats.stitches]), `same files, turn ${t}`);
  }
  // the square hoop: one file, turned the same way
  for (let t = 0; t < 4; t++) {
    const d = newDesign();
    d.hoop = '4x4';
    d.turn = t;
    d.objects.push(makePath({ color: 5, stitch: stitchPreset('run'), paths: [{ pts: [{ x: -300, y: -200 }, { x: 100, y: -200 }, { x: 100, y: 0 }], closed: false }] }));
    const plan = planExport(d);
    assert.equal(plan.files.length, 1);
    const pts = plan.files[0].runs.flatMap((r) => r.pts);
    const first = pts[0];
    assert.deepEqual([Math.sign(Math.round(first.x)), Math.sign(Math.round(first.y))], [[-1, -1], [-1, 1], [1, 1], [1, -1]][t], `4x4 start corner, turn ${t}`);
    if (t) assert.match(guideText(d, plan, { tacks: true }), /turned on screen/);
  }
});
