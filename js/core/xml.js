// A very small XML reader: enough for well-formed SVG files, and it works without a browser.
// Returns the root element as { tag, attrs, children, text }.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[e] ?? all;
  });
}

const TOKEN = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s>/!?]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseXML(text) {
  const root = { tag: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  let last = 0, m;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(text))) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.text += decodeEntities(text.slice(last, m.index));
    last = TOKEN.lastIndex;
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2] !== undefined) {
      // closing tag: unwind to the matching element
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === m[2]) { stack.length = i; break; }
      }
    } else if (m[3] !== undefined) {
      const el = { tag: m[3], attrs: {}, children: [], text: '' };
      if (m[4]) {
        let a;
        ATTR.lastIndex = 0;
        while ((a = ATTR.exec(m[4]))) el.attrs[a[1]] = decodeEntities(a[2] !== undefined ? a[2] : a[3]);
      }
      top.children.push(el);
      if (!m[5]) stack.push(el);
    }
  }
  return root.children.find((c) => c.tag) || root;
}

// Depth-first walk; `visit(el, parents)` may return false to skip the element's children.
export function walkXML(el, visit, parents = []) {
  if (visit(el, parents) === false) return;
  parents.push(el);
  for (const c of el.children) walkXML(c, visit, parents);
  parents.pop();
}
