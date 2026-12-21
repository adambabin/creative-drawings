// SVG import: path data parsing/flattening (pure) and DOM-based conversion into design objects.

import { simplify, simplifyRing, ringArea, pointInRings, bboxOf, bboxUnion } from './geom.js';
import { makePath, stitchPreset } from './model.js';
import { nearestThread } from './threads.js';

// ---------------------------------------------------------------- path data -> polylines
function tokenize(d) {
  const out = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  let m;
  while ((m = re.exec(d))) out.push(m[1] ? m[1] : parseFloat(m[2]));
  return out;
}

function arcPoints(x0, y0, rx, ry, phi, large, sweep, x, y) {
  // SVG arc (endpoint form) -> points
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry) return [{ x, y }];
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
  const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy;
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let co = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) co = -co;
  const cxp = (co * rx * y1) / ry, cyp = (-co * ry * x1) / rx;
  const cx = cp * cxp - sp * cyp + (x0 + x) / 2, cy = sp * cxp + cp * cyp + (y0 + y) / 2;
  const ang = (ux, uy, vx, vy) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
  let dt = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(4, Math.ceil(Math.abs(dt) / (Math.PI / 18)));
  const pts = [];
  for (let i = 1; i <= n; i++) {
    const t = t1 + (dt * i) / n;
    const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
    pts.push({ x: cp * ex - sp * ey + cx, y: sp * ex + cp * ey + cy });
  }
  return pts;
}

// Returns [{ pts, closed }] in the path's own coordinate system. `seg` = curve subdivisions.
export function parsePathData(d, seg = 16) {
  const tk = tokenize(d || '');
  const subs = [];
  let cur = null, x = 0, y = 0, sx = 0, sy = 0, cmd = null, i = 0, lcx = null, lcy = null, lastType = '';
  const num = () => tk[i++];
  const start = (nx, ny) => { cur = { pts: [{ x: nx, y: ny }], closed: false }; subs.push(cur); sx = nx; sy = ny; };
  const ensure = () => { if (!cur) start(x, y); };
  while (i < tk.length) {
    if (typeof tk[i] === 'string') cmd = tk[i++];
    else if (cmd === null) break;
    else if (cmd === 'M') cmd = 'L';
    else if (cmd === 'm') cmd = 'l';
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'Z') {
      if (cur) cur.closed = true;
      x = sx; y = sy; cur = null; lastType = 'Z';
      if (typeof tk[i] !== 'string') cmd = null;
      continue;
    }
    if (C === 'M') {
      const nx = num() + (rel ? x : 0), ny = num() + (rel ? y : 0);
      x = nx; y = ny; start(x, y);
    } else if (C === 'L') {
      const nx = num() + (rel ? x : 0), ny = num() + (rel ? y : 0);
      ensure(); x = nx; y = ny; cur.pts.push({ x, y });
    } else if (C === 'H') {
      const nx = num() + (rel ? x : 0);
      ensure(); x = nx; cur.pts.push({ x, y });
    } else if (C === 'V') {
      const ny = num() + (rel ? y : 0);
      ensure(); y = ny; cur.pts.push({ x, y });
    } else if (C === 'C' || C === 'S') {
      let x1, y1;
      if (C === 'C') { x1 = num() + (rel ? x : 0); y1 = num() + (rel ? y : 0); }
      else if (lastType === 'C' && lcx !== null) { x1 = 2 * x - lcx; y1 = 2 * y - lcy; }
      else { x1 = x; y1 = y; }
      const x2 = num() + (rel ? x : 0), y2 = num() + (rel ? y : 0);
      const nx = num() + (rel ? x : 0), ny = num() + (rel ? y : 0);
      ensure();
      for (let k = 1; k <= seg; k++) {
        const t = k / seg, u = 1 - t;
        cur.pts.push({
          x: u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * nx,
          y: u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ny,
        });
      }
      lcx = x2; lcy = y2; x = nx; y = ny; lastType = 'C';
      continue;
    } else if (C === 'Q' || C === 'T') {
      let x1, y1;
      if (C === 'Q') { x1 = num() + (rel ? x : 0); y1 = num() + (rel ? y : 0); }
      else if (lastType === 'Q' && lcx !== null) { x1 = 2 * x - lcx; y1 = 2 * y - lcy; }
      else { x1 = x; y1 = y; }
      const nx = num() + (rel ? x : 0), ny = num() + (rel ? y : 0);
      ensure();
      for (let k = 1; k <= seg; k++) {
        const t = k / seg, u = 1 - t;
        cur.pts.push({ x: u * u * x + 2 * u * t * x1 + t * t * nx, y: u * u * y + 2 * u * t * y1 + t * t * ny });
      }
      lcx = x1; lcy = y1; x = nx; y = ny; lastType = 'Q';
      continue;
    } else if (C === 'A') {
      const rx = num(), ry = num(), rot = (num() * Math.PI) / 180, large = !!num(), sweep = !!num();
      const nx = num() + (rel ? x : 0), ny = num() + (rel ? y : 0);
      ensure();
      for (const p of arcPoints(x, y, rx, ry, rot, large, sweep, nx, ny)) cur.pts.push(p);
      x = nx; y = ny;
    } else {
      break;
    }
    lastType = C;
    if (Number.isNaN(x) || Number.isNaN(y)) break;
  }
  return subs.filter((s) => s.pts.length >= 2 && s.pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
}

// ---------------------------------------------------------------- DOM import (browser only)
function elementSubpaths(el) {
  const n = (a) => parseFloat(el.getAttribute(a)) || 0;
  const tag = el.tagName.toLowerCase();
  if (tag === 'path') return parsePathData(el.getAttribute('d'));
  if (tag === 'rect') {
    const x = n('x'), y = n('y'), w = n('width'), h = n('height');
    let rx = n('rx'), ry = n('ry');
    if (!w || !h) return [];
    if (rx && !ry) ry = rx;
    if (ry && !rx) rx = ry;
    rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
    if (!rx) return [{ closed: true, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }];
    return parsePathData(`M${x + rx},${y} H${x + w - rx} A${rx},${ry} 0 0 1 ${x + w},${y + ry} V${y + h - ry} A${rx},${ry} 0 0 1 ${x + w - rx},${y + h} H${x + rx} A${rx},${ry} 0 0 1 ${x},${y + h - ry} V${y + ry} A${rx},${ry} 0 0 1 ${x + rx},${y} Z`);
  }
  if (tag === 'circle' || tag === 'ellipse') {
    const cx = n('cx'), cy = n('cy');
    const rx = tag === 'circle' ? n('r') : n('rx'), ry = tag === 'circle' ? n('r') : n('ry');
    if (!rx || !ry) return [];
    const pts = [];
    for (let i = 0; i < 48; i++) { const t = (i / 48) * Math.PI * 2; pts.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) }); }
    return [{ closed: true, pts }];
  }
  if (tag === 'line') return [{ closed: false, pts: [{ x: n('x1'), y: n('y1') }, { x: n('x2'), y: n('y2') }] }];
  if (tag === 'polyline' || tag === 'polygon') {
    const v = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(parseFloat).filter(Number.isFinite);
    const pts = [];
    for (let i = 0; i + 1 < v.length; i += 2) pts.push({ x: v[i], y: v[i + 1] });
    return pts.length >= 2 ? [{ closed: tag === 'polygon', pts }] : [];
  }
  return [];
}

function parseColor(str) {
  if (!str || str === 'none' || str === 'transparent') return null;
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/.exec(str);
  if (!m) return null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
  return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
}

function unitToMm(value) {
  const m = /^([\d.]+)\s*(mm|cm|in|pt|pc|px)?$/.exec(String(value || '').trim());
  if (!m) return null;
  const v = parseFloat(m[1]);
  switch (m[2]) {
    case 'mm': return v;
    case 'cm': return v * 10;
    case 'in': return v * 25.4;
    case 'pt': return (v * 25.4) / 72;
    case 'pc': return (v * 25.4) / 6;
    default: return (v * 25.4) / 96;
  }
}

// Make inner rings wind the opposite way so even-odd artwork fills correctly with the non-zero rule.
function normaliseEvenOdd(subs) {
  const rings = subs.map((s) => s.pts);
  subs.forEach((s, i) => {
    const others = rings.filter((_, j) => j !== i);
    const depth = others.reduce((n, r) => n + (pointInRings(s.pts[0], [r]) ? 1 : 0), 0);
    const wantPositive = depth % 2 === 0;
    if (ringArea(s.pts) > 0 !== wantPositive) s.pts.reverse();
  });
}

// svgText -> design objects, centred on the hoop. fitW/fitH (0.1 mm) limit the size.
export function importSVG(svgText, { fitW = 900, fitH = 1600 } = {}) {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg') throw new Error('This file is not an SVG drawing.');
  const holder = document.createElement('div');
  holder.style.cssText = 'position:absolute;left:-99999px;top:0;width:10px;height:10px;overflow:hidden;opacity:0;pointer-events:none';
  const svg = document.importNode(root, true);
  let unit = 25.4 / 96; // mm per user unit
  const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(parseFloat);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    const wmm = unitToMm(svg.getAttribute('width'));
    if (wmm) unit = wmm / vb[2];
    svg.setAttribute('width', vb[2]);
    svg.setAttribute('height', vb[3]);
    svg.removeAttribute('preserveAspectRatio');
  }
  holder.appendChild(svg);
  document.body.appendChild(holder);
  const items = [];
  try {
    for (const el of svg.querySelectorAll('path,rect,circle,ellipse,line,polyline,polygon')) {
      if (el.closest('defs,clipPath,mask,symbol,pattern,marker')) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      let subs = elementSubpaths(el);
      if (!subs.length) continue;
      const m = el.getCTM();
      if (m) subs = subs.map((s) => ({ closed: s.closed, pts: s.pts.map((p) => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f })) }));
      const scale = m ? Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) : 1;
      const fill = parseFloat(cs.fillOpacity) === 0 ? null : parseColor(cs.fill);
      const strokeW = (parseFloat(cs.strokeWidth) || 0) * scale;
      const stroke = strokeW > 0 && parseFloat(cs.strokeOpacity) !== 0 ? parseColor(cs.stroke) : null;
      items.push({ subs, fill, stroke, strokeW, evenodd: cs.fillRule === 'evenodd', name: el.id || el.tagName.toLowerCase() });
    }
  } finally {
    holder.remove();
  }
  if (!items.length) throw new Error('No shapes found in this SVG. (Text must be converted to outlines first.)');

  let bb = null;
  for (const it of items) for (const s of it.subs) bb = bboxUnion(bb, bboxOf(s.pts));
  const w = (bb.x1 - bb.x0) * unit * 10, h = (bb.y1 - bb.y0) * unit * 10;
  let k = unit * 10;
  if (w > fitW || h > fitH) k *= Math.min(fitW / w, fitH / h);
  const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
  const map = (p) => ({ x: (p.x - cx) * k, y: (p.y - cy) * k });

  const objects = [];
  for (const it of items) {
    const subs = it.subs.map((s) => ({ closed: s.closed, pts: s.closed ? simplifyRing(s.pts.map(map), 0.5) : simplify(s.pts.map(map), 0.5) })).filter((s) => s.pts.length >= 2);
    if (!subs.length) continue;
    if (it.fill) {
      const closed = subs.filter((s) => s.pts.length >= 3).map((s) => ({ closed: true, pts: s.pts.slice() }));
      if (it.evenodd) normaliseEvenOdd(closed);
      if (closed.length) objects.push(makePath({ paths: closed, stitch: stitchPreset('fill'), color: nearestThread(...it.fill), name: `${it.name} fill` }));
    }
    if (it.stroke) {
      const wUnits = it.strokeW * k;
      const stitch = wUnits >= 12 ? { ...stitchPreset('satin'), width: Math.min(90, Math.round(wUnits)) } : stitchPreset('run');
      objects.push(makePath({ paths: subs.map((s) => ({ closed: s.closed, pts: s.pts.slice() })), stitch, color: nearestThread(...it.stroke), name: `${it.name} outline` }));
    }
  }
  if (!objects.length) throw new Error('The shapes in this SVG have no fill or outline colour to stitch.');
  return objects;
}
