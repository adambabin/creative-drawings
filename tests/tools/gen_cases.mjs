// Writes random stitch patterns as JSON + the PES and DST bytes produced by this app, for
// cross-checking against the pyembroidery reference implementation (see crosscheck.py).
import { writeFileSync, mkdirSync } from 'node:fs';
import { writePES, runsToCommands, commandBounds } from '../../js/core/pes.js';
import { writeDST, dstRecords } from '../../js/core/dst.js';

const outDir = process.argv[2];
mkdirSync(outDir, { recursive: true });
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

for (let c = 0; c < 40; c++) {
  const runs = [];
  const nRuns = 1 + Math.floor(rnd() * 8);
  let color = 1 + Math.floor(rnd() * 64);
  // most designs sit off-centre: where a design is drawn must not change how it is written
  const ox = c % 4 === 0 ? 0 : Math.round((rnd() - 0.5) * 600), oy = c % 4 === 0 ? 0 : Math.round((rnd() - 0.5) * 600);
  for (let r = 0; r < nRuns; r++) {
    if (rnd() < 0.5) color = 1 + Math.floor(rnd() * 64);
    let x = (rnd() - 0.5) * 900, y = (rnd() - 0.5) * 900;
    const pts = [];
    const n = 2 + Math.floor(rnd() * 200);
    for (let i = 0; i < n; i++) {
      pts.push({ x: x + ox, y: y + oy });
      const big = rnd() < 0.1 ? 110 : 30;
      x = Math.max(-480, Math.min(480, x + (rnd() - 0.5) * 2 * big));
      y = Math.max(-480, Math.min(480, y + (rnd() - 0.5) * 2 * big));
    }
    runs.push({ pts, color, stopBefore: rnd() < 0.1 });
  }
  const { cmds, colors } = runsToCommands(runs);
  writeFileSync(`${outDir}/case${c}.json`, JSON.stringify({ cmds, colors, name: `case${c}`, bounds: commandBounds(cmds), dst: dstRecords(cmds) }));
  writeFileSync(`${outDir}/case${c}.pes`, writePES(cmds, colors, `case${c}`));
  writeFileSync(`${outDir}/case${c}.trunc.pes`, writePES(cmds, colors, `case${c}`, { truncated: true }));
  writeFileSync(`${outDir}/case${c}.dst`, writeDST(cmds, `case${c}`));
}
console.log('wrote 40 cases to', outDir);
