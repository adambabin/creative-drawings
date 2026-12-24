// Tiny DOM helpers, icons, toasts, popovers and modals.

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k in el && k !== 'list') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

const ICONS = {
  select: '<path d="M5 3l14 8-6 1.6L9.6 19z"/>',
  node: '<path d="M5 18C7 8 14 6 19 6"/><rect x="3" y="16" width="4" height="4"/><rect x="17" y="4" width="4" height="4"/><circle cx="11" cy="9.5" r="1.6" fill="currentColor"/>',
  stitch: '<path d="M3 17l4-9 4 9 4-9 4 9" stroke-dasharray="0"/><circle cx="3" cy="17" r="1.5" fill="currentColor"/><circle cx="7" cy="8" r="1.5" fill="currentColor"/><circle cx="11" cy="17" r="1.5" fill="currentColor"/><circle cx="15" cy="8" r="1.5" fill="currentColor"/><circle cx="19" cy="17" r="1.5" fill="currentColor"/>',
  line: '<path d="M4 19L20 5" stroke-dasharray="3.2 2.6"/>',
  shape: '<path d="M12 3l8 6-3 10H7L4 9z" fill="currentColor" fill-opacity="0.22"/>',
  free: '<path d="M3 16c3-8 5 4 8-3s4-7 6-3 3 3 4 1"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1.5" fill="currentColor" fill-opacity="0.22"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5" fill="currentColor" fill-opacity="0.22"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  manual: '<path d="M12 3v11"/><path d="M12 14l-2 3h4z" fill="currentColor"/><circle cx="12" cy="20" r="1.4" fill="currentColor"/><path d="M9 5h6"/>',
  pan: '<path d="M8 11V6a1.5 1.5 0 013 0v4-6a1.5 1.5 0 013 0v6-4.5a1.5 1.5 0 013 0V14c0 4-2.5 7-6.5 7-3 0-4.6-1.4-6-4l-2-4a1.4 1.4 0 012.4-1.4L8 13.5"/>',
  undo: '<path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 010 12" transform="translate(0 -5)"/>',
  redo: '<path d="M15 7l5 5-5 5"/><path d="M20 12H10a6 6 0 000 12" transform="translate(0 -5)"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  open: '<path d="M3 7h6l2 2h10v10H3z"/>',
  save: '<path d="M5 3h12l2 2v16H5z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>',
  import: '<path d="M12 3v12M7 10l5 5 5-5M4 20h16"/>',
  export: '<path d="M12 15V3M7 8l5-5 5 5M4 20h16"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 114 2c-1 .7-1.5 1.2-1.5 2.5"/><circle cx="12" cy="17" r="0.8" fill="currentColor"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M3 3l18 18M10.6 5.2A10.6 10.6 0 0112 5c6 0 10 7 10 7a17 17 0 01-3.2 3.9M6.5 6.6C3.7 8.4 2 12 2 12s4 7 10 7c1.6 0 3-.4 4.300-1"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3"/>',
  play: '<path d="M7 4l13 8-13 8z" fill="currentColor"/>',
  pause: '<path d="M7.5 5h2.500v14H7.500zM14 5h2.500v14H14z" fill="currentColor"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  grid: '<path d="M4 4h16v16H4zM4 9.3h16M4 14.6h16M9.3 4v16M14.6 4v16"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 16l-5-5-8 8"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.9l7.600-3.800M8.2 13.100l7.600 3.800"/>',
  sim: '<circle cx="12" cy="12" r="9"/><path d="M10 8l6 4-6 4z" fill="currentColor"/>',
  hoop: '<rect x="6" y="3" width="12" height="18" rx="3"/><path d="M6 9h12M6 15h12" stroke-dasharray="2 2"/>',
  flipH: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 7L4 12l5 5zM15 7l5 5-5 5z"/>',
  flipV: '<path d="M3 12h18" stroke-dasharray="2 2"/><path d="M7 9l5-5 5 5zM7 15l5 5 5-5z"/>',
  route: '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="M7 18h7.500a3 3 0 000-6h-5a3 3 0 010-6H17"/>',
  rotate: '<path d="M20 12a8 8 0 11-3-6.200"/><path d="M20 4v5h-5"/>',
  center: '<circle cx="12" cy="12" r="3"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>',
  split: '<path d="M4 12h6M14 12h6M12 4v16" stroke-dasharray="0"/><path d="M10 8l-4 4 4 4M14 8l4 4-4 4"/>',
  check: '<path d="M5 12.500l4.500 4.500L19 7"/>',
};

export function icon(name) {
  const span = document.createElement('span');
  span.style.display = 'contents';
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  return span.firstChild;
}

// A short message at the bottom of the screen. `action` ({ label, run }) adds a button and keeps it up longer.
// tag: a new message takes the place of an earlier one with the same tag
export function toast(msg, kind = '', action = null, tag = '') {
  const root = document.getElementById('toasts');
  if (tag) for (const old of root.querySelectorAll('.toast')) if (old.dataset.tag === tag) old.remove();
  const el = h('div', { class: `toast ${kind} ${action ? 'has-action' : ''}` }, h('span', null, msg));
  if (tag) el.dataset.tag = tag;
  const close = () => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 320); };
  if (action) el.append(h('button', { onclick: () => { el.remove(); action.run(); } }, action.label));
  root.append(el);
  setTimeout(close, action ? 9000 : kind === 'bad' ? 5200 : 2800);
}

// ---------------------------------------------------------------- popover
let openPop = null;
export function closePopover() {
  if (openPop) { openPop.el.remove(); document.removeEventListener('pointerdown', openPop.off, true); openPop = null; }
}
export function popover(anchor, content, cls = '') {
  closePopover();
  const el = h('div', { class: `popover ${cls}` }, content);
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth, hh = el.offsetHeight;
  let x = Math.min(window.innerWidth - w - 8, Math.max(8, r.left));
  let y = r.bottom + 6;
  if (y + hh > window.innerHeight - 8) y = Math.max(8, r.top - hh - 6);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  const off = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closePopover(); };
  openPop = { el, off };
  setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
  return el;
}

// ---------------------------------------------------------------- modal
export function modal({ title, body, foot, wide = false, onClose }) {
  const root = document.getElementById('modal-root');
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); if (onClose) onClose(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const bodyEl = h('div', { class: 'modal-body' }, body);
  const footEl = h('div', { class: 'modal-foot' }, foot || []);
  const back = h('div', { class: 'modal-back', onpointerdown: (e) => { if (e.target === back) close(); } },
    h('div', { class: `modal ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'btn icon', onclick: close, title: 'Close', 'aria-label': 'Close' }, icon('close'))),
      bodyEl, footEl));
  root.append(back);
  document.addEventListener('keydown', onKey, true);
  return { close, body: bodyEl, foot: footEl, el: back };
}

export const mm = (units, digits = 1) => (units / 10).toFixed(digits);
