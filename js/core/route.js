// Sewing order for a set of lines, so that lines which meet are sewn in one go instead of
// jumping from line to line (every jump is a thread to trim by hand).
//
// Lines whose ends meet form a network. Each network is walked in a single pass that covers
// every line exactly once. Where that is impossible (more than two dead ends or odd junctions)
// the needle first travels along a line with a plain running stitch and covers it on the way
// back, so the travel stitches end up hidden under the real ones.

import { pathLength } from './geom.js';

// chains: [{ pts, closed }]
// Returns one array per network: [{ pts, closed, cover, travelled }]
//   cover: false  = plain travel run that a later pass over the same line will hide
//   travelled     = this line already has a travel run under it (it can do without underlay)
export function routeChains(chains, tol = 5) {
  const items = chains.filter((c) => c.pts && c.pts.length >= 2);
  if (!items.length) return [];

  // nodes: end points that coincide (within tol)
  const nodes = [], grid = new Map();
  const cell = Math.max(tol, 1e-6);
  const nodeAt = (p) => {
    const gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const ids = grid.get(`${gx + dx},${gy + dy}`);
      if (ids) for (const id of ids) if (Math.hypot(nodes[id].x - p.x, nodes[id].y - p.y) <= tol) return id;
    }
    const id = nodes.length;
    nodes.push({ x: p.x, y: p.y });
    const key = `${gx},${gy}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(id);
    return id;
  };
  const edges = items.map((c) => {
    const a = nodeAt(c.pts[0]);
    const b = c.closed ? a : nodeAt(c.pts[c.pts.length - 1]);
    return { a, b, pts: c.pts, closed: !!c.closed, len: pathLength(c.pts, !!c.closed), dup: false };
  });

  // networks
  const parent = nodes.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (const e of edges) parent[find(e.a)] = find(e.b);
  const groups = new Map();
  edges.forEach((e, i) => { const r = find(e.a); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });

  const plans = [];
  for (const ids of groups.values()) {
    const adj = new Map();
    const link = (n, v) => { if (!adj.has(n)) adj.set(n, []); adj.get(n).push(v); };
    for (const i of ids) { const e = edges[i]; link(e.a, i); if (e.b !== e.a) link(e.b, i); }
    const degree = (n) => { let d = 0; for (const i of adj.get(n)) d += edges[i].a === edges[i].b ? 2 : 1; return d; };
    const odd = [...adj.keys()].filter((n) => degree(n) % 2 === 1);

    if (odd.length > 2) {
      // Some lines must be walked twice. Take them from a spanning tree made of the shortest
      // lines, and leave the two odd nodes that are furthest apart as the start and the end.
      const up = new Map();
      const root = (n) => { while (up.has(n) && up.get(n) !== n) n = up.get(n); return n; };
      const tree = new Map();
      const sorted = ids.filter((i) => edges[i].a !== edges[i].b).sort((p, q) => edges[p].len - edges[q].len);
      for (const i of sorted) {
        const e = edges[i], ra = root(e.a), rb = root(e.b);
        if (ra === rb) continue;
        up.set(ra, rb);
        for (const [n, v] of [[e.a, e.b], [e.b, e.a]]) { if (!tree.has(n)) tree.set(n, []); tree.get(n).push({ edge: i, to: v }); }
      }
      const isOdd = new Set(odd);
      const sweep = (src) => {
        const dist = new Map([[src, 0]]), via = new Map(), order = [src];
        for (let k = 0; k < order.length; k++) {
          const n = order[k];
          for (const l of tree.get(n) || []) if (!dist.has(l.to)) { dist.set(l.to, dist.get(n) + edges[l.edge].len); via.set(l.to, l.edge); order.push(l.to); }
        }
        let far = src, fd = -1;
        for (const [n, d] of dist) if (n !== src && isOdd.has(n) && d > fd) { fd = d; far = n; }
        return { far, via, order };
      };
      const s = sweep(odd[0]).far;
      const { far: t, via, order } = sweep(s);
      const carry = new Map();
      for (const n of odd) if (n !== s && n !== t) carry.set(n, 1);
      for (let k = order.length - 1; k > 0; k--) {
        const n = order[k];
        if (!carry.get(n)) continue;
        const e = edges[via.get(n)], parentNode = e.a === n ? e.b : e.a;
        e.dup = !e.dup;
        carry.set(parentNode, (carry.get(parentNode) || 0) ^ 1);
      }
    }
    plans.push({ ids, adj });
  }

  // walk each network (Hierholzer), starting near where the previous one ended
  const out = [];
  let cursor = null;
  const first = plans.find((p) => p.ids.includes(0)) || plans[0];
  const todo = plans.filter((p) => p !== first);
  let plan = first;
  while (plan) {
    const { ids, adj } = plan;
    const inst = [];
    const at = new Map();
    for (const i of ids) {
      for (let k = 0; k < (edges[i].dup ? 2 : 1); k++) {
        const id = inst.length;
        inst.push(i);
        for (const n of edges[i].a === edges[i].b ? [edges[i].a] : [edges[i].a, edges[i].b]) { if (!at.has(n)) at.set(n, []); at.get(n).push(id); }
      }
    }
    const deg = (n) => { let d = 0; for (const id of at.get(n)) d += edges[inst[id]].a === edges[inst[id]].b ? 2 : 1; return d; };
    let starts = [...adj.keys()].filter((n) => deg(n) % 2 === 1);
    if (!starts.length) starts = [...adj.keys()];
    let start = starts[0];
    if (cursor) { let bd = Infinity; for (const n of starts) { const dd = Math.hypot(nodes[n].x - cursor.x, nodes[n].y - cursor.y); if (dd < bd) { bd = dd; start = n; } } }
    else if (starts.includes(edges[0].a)) start = edges[0].a;

    const used = new Uint8Array(inst.length), ptr = new Map();
    const stack = [{ node: start, via: null }], tour = [];
    while (stack.length) {
      const top = stack[stack.length - 1], list = at.get(top.node);
      let k = ptr.get(top.node) || 0;
      while (k < list.length && used[list[k]]) k++;
      ptr.set(top.node, k);
      if (k < list.length) {
        const id = list[k], e = edges[inst[id]];
        used[id] = 1;
        stack.push({ node: e.a === top.node ? e.b : e.a, via: { edge: inst[id], from: top.node } });
      } else {
        stack.pop();
        if (top.via) tour.push(top.via);
      }
    }
    tour.reverse();
    const seen = new Set(), passes = [];
    for (const step of tour) {
      const e = edges[step.edge];
      const forward = e.closed || e.a === e.b || step.from === e.a;
      const cover = !e.dup || seen.has(step.edge);
      seen.add(step.edge);
      passes.push({ pts: forward ? e.pts : e.pts.slice().reverse(), closed: e.closed, cover, travelled: e.dup && cover });
    }
    if (passes.length) {
      out.push(passes);
      const last = passes[passes.length - 1];
      cursor = last.closed ? last.pts[0] : last.pts[last.pts.length - 1];
    }
    // next: the network that starts closest to where the needle is now
    plan = null;
    let bd = Infinity, bi = -1;
    todo.forEach((p, i) => {
      for (const n of p.adj.keys()) { const dd = cursor ? Math.hypot(nodes[n].x - cursor.x, nodes[n].y - cursor.y) : 0; if (dd < bd) { bd = dd; bi = i; } }
    });
    if (bi >= 0) plan = todo.splice(bi, 1)[0];
  }
  return out;
}
