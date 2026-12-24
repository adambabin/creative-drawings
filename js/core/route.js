// Sewing order for a set of lines, so that lines which meet are sewn in one go instead of
// jumping from line to line (every jump is a thread to trim by hand).
//
// Lines whose ends meet form a network. Each network is walked in a single pass that covers
// every line exactly once. Where that is impossible (more than two dead ends or odd junctions)
// the needle first travels along a line with a plain running stitch and covers it on the way
// back, so the travel stitches end up hidden under the real ones.

import { pathLength } from './geom.js';

// chains: [{ pts, closed }]
// from:   where the needle is before the first line (optional). Without it the sewing starts with
//         the first chain, at its first point where that is possible.
// Returns one array per network: [{ pts, closed, cover, travelled, i, rev }]
//   cover: false  = plain travel run that a later pass over the same line will hide
//   travelled     = this line already has a travel run under it (it can do without underlay)
//   i, rev        = which of the chains this is, and whether it is sewn from its last point to its first
export function routeChains(chains, tol = 5, from = null) {
  const items = [];
  chains.forEach((c, i) => { if (c.pts && c.pts.length >= 2) items.push({ pts: c.pts, closed: c.closed, i }); });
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
    return { a, b, pts: c.pts, closed: !!c.closed, len: pathLength(c.pts, !!c.closed), dup: false, i: c.i };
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

  // where each network can start, and where the needle is when it is done
  for (const plan of plans) {
    const { adj } = plan;
    const degree = (n) => { let d = 0; for (const i of adj.get(n)) d += (edges[i].a === edges[i].b ? 2 : 1) * (edges[i].dup ? 2 : 1); return d; };
    const odd = [...adj.keys()].filter((n) => degree(n) % 2 === 1);
    plan.starts = odd.length ? odd : [...adj.keys()];
    plan.end = (n) => (odd.length === 2 ? (n === odd[0] ? odd[1] : odd[0]) : n);
  }
  const apart = (n, p) => Math.hypot(nodes[n].x - p.x, nodes[n].y - p.y);
  const closest = (list, p) => { let bd = Infinity, best = list[0]; for (const n of list) { const d = apart(n, p); if (d < bd) { bd = d; best = n; } } return best; };

  // the order of the networks: always on to the one closest to where the needle is now
  const order = [];
  {
    const todo = plans.slice();
    const next = (p) => {
      let bd = Infinity, bi = -1;
      todo.forEach((plan, i) => { for (const n of plan.adj.keys()) { const d = apart(n, p); if (d < bd) { bd = d; bi = i; } } });
      return bi >= 0 ? todo.splice(bi, 1)[0] : null;
    };
    let plan = from ? next(from) : todo.shift();
    let start = from ? closest(plan.starts, from) : plan.starts.includes(edges[0].a) ? edges[0].a : plan.starts[0];
    while (plan) {
      order.push({ plan, start });
      const p = nodes[plan.end(start)];
      plan = next(p);
      if (plan) start = closest(plan.starts, p);
    }
  }
  // The order the chains were given in, each network starting with its first chain, is kept instead
  // where that makes for no more jumping: a part whose lines were put in a good order stays in it.
  if (!from && plans.length > 1) {
    const given = [];
    for (const plan of plans) {
      const a = edges[plan.ids[0]].a, last = given[given.length - 1];
      given.push({ plan, start: plan.starts.includes(a) ? a : last ? closest(plan.starts, nodes[last.plan.end(last.start)]) : plan.starts[0] });
    }
    const jumps = (list) => { let t = 0; for (let i = 1; i < list.length; i++) t += apart(list[i].start, nodes[list[i - 1].plan.end(list[i - 1].start)]); return t; };
    if (jumps(given) <= jumps(order)) order.splice(0, order.length, ...given);
  }

  // walk each network (Hierholzer)
  const out = [];
  for (const { plan, start } of order) {
    const { ids } = plan;
    const inst = [];
    const at = new Map();
    for (const i of ids) {
      for (let k = 0; k < (edges[i].dup ? 2 : 1); k++) {
        const id = inst.length;
        inst.push(i);
        for (const n of edges[i].a === edges[i].b ? [edges[i].a] : [edges[i].a, edges[i].b]) { if (!at.has(n)) at.set(n, []); at.get(n).push(id); }
      }
    }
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
      passes.push({ pts: forward ? e.pts : e.pts.slice().reverse(), closed: e.closed, cover, travelled: e.dup && cover, i: e.i, rev: !forward });
    }
    if (passes.length) out.push(passes);
  }
  return out;
}
