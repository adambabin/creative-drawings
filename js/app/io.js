// Files: open / save / import / download / share.

import { S, checkpoint, setDesign, setSelection, refresh } from './store.js';
import { hydrateDesign, serializeDesign, objectsFromBlocks, designBBox } from '../core/model.js';
import { readPES } from '../core/pes.js';
import { readDST } from '../core/dst.js';
import { importSVG } from '../core/svg.js';
import { toast } from './dom.js';
import { geom, fitView } from './render.js';
import { safeName } from './exporting.js';

export function pickFile(accept) {
  return new Promise((resolve) => {
    const input = document.getElementById('file-input');
    input.value = '';
    input.accept = accept;
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    input.click();
  });
}

export function download(name, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function canShareFiles() {
  try {
    return !!(navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(4)], 'test.pes', { type: 'application/octet-stream' })] }));
  } catch { return false; }
}

export async function shareFiles(files, title) {
  const list = files.map((f) => new File([f.data], f.name, { type: 'application/octet-stream' }));
  try { await navigator.share({ files: list, title }); } catch (e) { if (e && e.name !== 'AbortError') toast('Sharing is not available here. Use Download instead.', 'bad'); }
}

export function saveProject() {
  download(`${safeName(S.design.name)}.stitch.json`, JSON.stringify(serializeDesign(S.design)), 'application/json');
  toast('Project saved to your downloads. Open it again with File → Open project.');
}

const readAs = (file, how) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = () => reject(new Error('Could not read the file.'));
  fr[how](file);
});

async function imageBackdrop(file) {
  const url = await readAs(file, 'readAsDataURL');
  const img = await new Promise((resolve, reject) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = () => reject(new Error('This picture could not be opened.')); im.src = url; });
  const max = 1400;
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = document.createElement('canvas');
  cv.width = Math.round(img.naturalWidth * k);
  cv.height = Math.round(img.naturalHeight * k);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  const src = cv.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.85);
  const g = geom();
  const aw = (g.area.x1 - g.area.x0) * 0.95, ah = (g.area.y1 - g.area.y0) * 0.95;
  const s = Math.min(aw / cv.width, ah / cv.height);
  return { src, x: 0, y: 0, w: cv.width * s, h: cv.height * s, opacity: 0.5 };
}

export async function importFile(file) {
  if (!file) return;
  const name = file.name || 'file';
  const ext = (name.split('.').pop() || '').toLowerCase();
  const base = name.replace(/\.[^.]+$/, '').replace(/\.stitch$/, '');
  try {
    if (ext === 'json') {
      const design = hydrateDesign(JSON.parse(await readAs(file, 'readAsText')));
      setDesign(design);
      fitView();
      toast(`Opened “${design.name}”.`);
      return;
    }
    if (ext === 'pes' || ext === 'pec' || ext === 'dst') {
      const buf = new Uint8Array(await readAs(file, 'readAsArrayBuffer'));
      const data = ext === 'dst' ? readDST(buf) : readPES(buf);
      const objs = objectsFromBlocks(data.blocks, base.slice(0, 20));
      if (!objs.length) throw new Error('No stitches found in this file.');
      checkpoint();
      if (!S.design.objects.length) S.design.name = base.slice(0, 40);
      S.design.objects.push(...objs);
      setSelection(objs.map((o) => o.id));
      S.tool = 'select';
      const bb = designBBox(S.design, objs.map((o) => o.id));
      toast(`Imported ${objs.reduce((n, o) => n + o.stitches.length, 0).toLocaleString()} stitches (${((bb.x1 - bb.x0) / 10).toFixed(0)} × ${((bb.y1 - bb.y0) / 10).toFixed(0)} mm).${ext === 'dst' ? ' DST files have no colours, so pick threads in the sew order list.' : ''}`);
      refresh();
      return;
    }
    if (ext === 'svg') {
      const g = geom();
      const objs = importSVG(await readAs(file, 'readAsText'), { fitW: (g.area.x1 - g.area.x0) * 0.95, fitH: (g.area.y1 - g.area.y0) * 0.95 });
      checkpoint();
      if (!S.design.objects.length) S.design.name = base.slice(0, 40);
      S.design.objects.push(...objs);
      setSelection(objs.map((o) => o.id));
      S.tool = 'select';
      toast(`Imported ${objs.length} shape${objs.length === 1 ? '' : 's'} from the SVG. Adjust stitch types in the panel.`);
      refresh();
      return;
    }
    if ((file.type || '').startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) {
      const backdrop = await imageBackdrop(file);
      checkpoint();
      S.design.backdrop = backdrop;
      S.show.backdrop = true;
      setSelection([]);
      toast('Picture added as a tracing guide. Draw over it with the Line and Fill tools.');
      refresh();
      return;
    }
    throw new Error('This file type is not supported. Use PES, DST, SVG, a picture, or a saved project.');
  } catch (e) {
    toast(e && e.message ? e.message : 'Could not open this file.', 'bad');
  }
}

export function initDrop() {
  let depth = 0;
  const app = document.getElementById('app');
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { depth++; app.classList.add('drop-over'); } });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) app.classList.remove('drop-over'); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    app.classList.remove('drop-over');
    for (const f of e.dataTransfer.files) await importFile(f);
  });
}
