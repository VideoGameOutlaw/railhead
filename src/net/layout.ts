/**
 * Automatic schematic layout. Elements are oriented left to right, joints get x by longest path,
 * straight runs (normal legs) become chains, and chains get lanes by a small exact-cost local search.
 */
import { el, PORTS, type Network, type Port } from './model.js';

export interface Pt { x: number; y: number }
export interface Drawn { id: string; kind: string; legs: { from: Port; to: Port; pts: Pt[] }[] }
export interface Schematic {
  width: number; height: number; items: Map<string, Drawn>; joints: Map<string, Pt>; orientable: boolean;
  flipped: Set<string>;
}

const LEFT: Record<string, Port[]> = { track: ['a'], points: ['s'], crossing: ['a', 'c'] };

export function layout(net: Network): Schematic {
  // 1. Orientation: flipped means that the natural left side is drawn on the right.
  const flip = new Map<string, boolean>();
  let orientable = true;
  const sideLeft = (id: string, p: Port): boolean => LEFT[el(net, id).kind]!.includes(p) !== (flip.get(id) ?? false);
  for (const root of net.elements.keys()) {
    if (flip.has(root)) continue;
    flip.set(root, false);
    const q = [root];
    while (q.length) {
      const i = q.shift()!;
      for (const p of PORTS[el(net, i).kind]) {
        const l = net.links.get(`${i}.${p}`);
        if (!l) continue;
        const j = l.slice(0, l.lastIndexOf('.'));
        const jp = l.slice(l.lastIndexOf('.') + 1) as Port;
        const want = LEFT[el(net, j).kind]!.includes(jp) === sideLeft(i, p); // joined ports must be on opposite sides
        if (!flip.has(j)) { flip.set(j, want); q.push(j); } else if (flip.get(j) !== want) orientable = false;
      }
    }
  }
  // 2. Joints.
  const joint = (id: string, p: Port): string => {
    const k = `${id}.${p}`;
    const l = net.links.get(k);
    return l && l < k ? l : k;
  };
  const joints = new Set<string>();
  for (const e of net.elements.values()) for (const p of PORTS[e.kind]) joints.add(joint(e.id, p));
  // 3. x by longest path with a relaxation cap, so a cyclic network still ends.
  const x = new Map<string, number>();
  for (const j of joints) x.set(j, 0);
  const arcs: { a: string; b: string; w: number }[] = [];
  for (const e of net.elements.values()) {
    const ls = PORTS[e.kind].filter((p) => sideLeft(e.id, p));
    const rs = PORTS[e.kind].filter((p) => !sideLeft(e.id, p));
    const w = e.kind === 'track' ? 1 + Math.min(3, Math.log2(1 + e.length / 250)) : 0.8;
    for (const l of ls) for (const r of rs) arcs.push({ a: joint(e.id, l), b: joint(e.id, r), w });
  }
  for (let it = 0, again = true; again && it < joints.size; it++) {
    again = false;
    for (const c of arcs) if (x.get(c.b)! < x.get(c.a)! + c.w - 1e-9) { x.set(c.b, x.get(c.a)! + c.w); again = true; }
  }
  // 4. Chains along straight legs.
  const chainOf = new Map<string, number>(); // "element/leg" -> chain
  const chains: { members: string[]; lo: number; hi: number }[] = [];
  const legs = (id: string): [Port, Port][] => {
    const k = el(net, id).kind;
    return k === 'track' ? [['a', 'b']] : k === 'points' ? [['s', 'n']] : [['a', 'b'], ['c', 'd']];
  };
  const legAt = (id: string, p: Port): [Port, Port] | undefined => legs(id).find((l) => l.includes(p));
  const key = (id: string, l: [Port, Port]): string => `${id}/${l[0]}`;
  for (const e of net.elements.values()) for (const l0 of legs(e.id)) {
    if (chainOf.has(key(e.id, l0))) continue;
    const c = chains.length;
    const members: string[] = [];
    const st: [string, [Port, Port]][] = [[e.id, l0]];
    let lo = Infinity, hi = -Infinity;
    while (st.length) {
      const [id, l] = st.pop()!;
      if (chainOf.has(key(id, l))) continue;
      chainOf.set(key(id, l), c); members.push(key(id, l));
      for (const p of l) {
        const xx = x.get(joint(id, p))!;
        lo = Math.min(lo, xx); hi = Math.max(hi, xx);
        const n = net.links.get(`${id}.${p}`);
        if (!n) continue;
        const ni = n.slice(0, n.lastIndexOf('.'));
        const nl = legAt(ni, n.slice(n.lastIndexOf('.') + 1) as Port);
        if (nl) st.push([ni, nl]);
      }
    }
    chains.push({ members, lo, hi });
  }
  // 5. Lanes: pulls come from reverse legs and from the two legs of a crossing.
  const pulls: [number, number][] = [];
  const chainAt = (id: string, p: Port): number | undefined => { const l = legAt(id, p); return l ? chainOf.get(key(id, l)) : undefined; };
  for (const e of net.elements.values()) {
    if (e.kind !== 'points') continue;
    const own = chainOf.get(key(e.id, ['s', 'n']))!;
    const n = net.links.get(`${e.id}.r`);
    if (!n) continue;
    const ni = n.slice(0, n.lastIndexOf('.'));
    const np = n.slice(n.lastIndexOf('.') + 1) as Port;
    const other = chainAt(ni, np) ?? (el(net, ni).kind === 'points' ? chainOf.get(key(ni, ['s', 'n'])) : undefined);
    if (other !== undefined && other !== own) pulls.push([own, other]);
  }
  const order = chains.map((_, i) => i).sort((a, b) => (chains[b]!.hi - chains[b]!.lo) - (chains[a]!.hi - chains[a]!.lo) || a - b);
  const lane = new Map<number, number>();
  const free = (c: number, y: number): boolean => [...lane].every(([d, yy]) => d === c || yy !== y || chains[d]!.hi <= chains[c]!.lo + 0.2 || chains[d]!.lo >= chains[c]!.hi - 0.2);
  const cost = (c: number, y: number): number => {
    let s = 0.01 * Math.abs(y) + (y < 0 ? 0.005 : 0);
    for (const [a, b] of pulls) {
      const o = a === c ? b : b === c ? a : -1;
      if (o >= 0 && lane.has(o)) { const d = Math.abs(y - lane.get(o)!); s += d === 0 ? 1.5 : d; }
    }
    return s;
  };
  const best = (c: number): number => {
    let by = 0, bc = Infinity;
    const span = Math.min(chains.length, 12);
    for (let y = -span; y <= span; y++) if (free(c, y)) { const v = cost(c, y); if (v < bc - 1e-9) { bc = v; by = y; } }
    return by;
  };
  for (const c of order) lane.set(c, best(c));
  for (let it = 0; it < 6; it++) for (const c of order) { lane.delete(c); lane.set(c, best(c)); }
  // 6. Coordinates.
  const yMin = Math.min(...lane.values(), 0);
  const yMax = Math.max(...lane.values(), 0);
  const xMax = Math.max(...x.values(), 1);
  const jy = new Map<string, number>();
  for (const e of net.elements.values()) for (const l of legs(e.id)) for (const p of l) jy.set(joint(e.id, p), lane.get(chainOf.get(key(e.id, l))!)! - yMin);
  for (const j of joints) if (!jy.has(j)) { // a reverse leg joined to a reverse leg: half way between
    const ends = [j, net.links.get(j)].filter((s): s is string => !!s).map((s) => lane.get(chainOf.get(`${s.slice(0, s.lastIndexOf('.'))}/s`)!)! - yMin);
    jy.set(j, ends.reduce((a, b) => a + b, 0) / ends.length);
  }
  const pt = (id: string, p: Port): Pt => { const j = joint(id, p); return { x: x.get(j)!, y: jy.get(j)! }; };
  const items = new Map<string, Drawn>();
  for (const e of net.elements.values()) {
    const d: Drawn = { id: e.id, kind: e.kind, legs: [] };
    if (e.kind === 'track') d.legs.push({ from: 'a', to: 'b', pts: [pt(e.id, 'a'), pt(e.id, 'b')] });
    else if (e.kind === 'points') {
      const s = pt(e.id, 's'), n = pt(e.id, 'n'), r = pt(e.id, 'r');
      d.legs.push({ from: 's', to: 'n', pts: [s, n] }, { from: 's', to: 'r', pts: [s, r] });
    } else for (const [a, b] of legs(e.id)) d.legs.push({ from: a, to: b, pts: [pt(e.id, a), pt(e.id, b)] });
    items.set(e.id, d);
  }
  const js = new Map<string, Pt>();
  for (const j of joints) js.set(j, { x: x.get(j)!, y: jy.get(j)! });
  return { width: xMax, height: yMax - yMin, items, joints: js, orientable, flipped: new Set([...flip].filter(([, f]) => f).map(([i]) => i)) };
}


/** Distance in metres from the left edge for every port, by longest path over real lengths. */
export function chainage(net: Network, flipped = layout(net).flipped): Map<string, number> {
  const at = new Map<string, number>();
  for (const e of net.elements.values()) for (const p of PORTS[e.kind]) at.set(`${e.id}.${p}`, 0);
  for (let it = 0, again = true; again && it <= at.size; it++) {
    again = false;
    const lift = (k: string, v: number): void => { if (v > at.get(k)! + 1e-6) { at.set(k, v); again = true; } };
    for (const e of net.elements.values()) {
      const left = LEFT[e.kind]!;
      const ls = PORTS[e.kind].filter((p) => left.includes(p) !== flipped.has(e.id));
      const rs = PORTS[e.kind].filter((p) => left.includes(p) === flipped.has(e.id));
      for (const l of ls) for (const r of rs) lift(`${e.id}.${r}`, at.get(`${e.id}.${l}`)! + e.length);
    }
    for (const [a, b] of net.links) lift(b, at.get(a)!);
  }
  return at;
}

/** Point at fraction f along a polyline, with the unit direction there. */
export function along(pts: Pt[], f: number): Pt & { dx: number; dy: number } {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  let want = Math.max(0, Math.min(1, f)) * total;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (want <= l || i === pts.length - 1) {
      const u = l > 0 ? want / l : 0;
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, dx: l ? (b.x - a.x) / l : 1, dy: l ? (b.y - a.y) / l : 0 };
    }
    want -= l;
  }
  return { ...pts[0]!, dx: 1, dy: 0 };
}

/** Standalone SVG of the plain diagram. */
export function drawSvg(net: Network, scale = 70): string {
  const s = layout(net);
  const m = 50;
  const X = (p: Pt): number => m + p.x * scale;
  const Y = (p: Pt): number => m + p.y * scale * 0.8;
  const w = s.width * scale + 2 * m, h = s.height * scale * 0.8 + 2 * m;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r(w)} ${r(h)}" role="img" aria-label="Track diagram of ${net.name}">`,
    `<rect width="100%" height="100%" fill="#f4ecd8"/>`];
  for (const d of s.items.values()) for (const l of d.legs)
    out.push(`<polyline points="${l.pts.map((p) => `${r(X(p))},${r(Y(p))}`).join(' ')}" fill="none" stroke="#1d1a16" stroke-width="5" stroke-linecap="round"/>`);
  for (const p of net.platforms.values()) {
    const q = along(s.items.get(p.track)!.legs[0]!.pts, 0.5);
    out.push(`<rect x="${r(X(q) - 24)}" y="${r(Y(q) + 8)}" width="48" height="7" fill="#b9a36b"/>`, `<text x="${r(X(q))}" y="${r(Y(q) + 28)}" font-size="11" font-family="Georgia,serif" text-anchor="middle">${p.station}</text>`);
  }
  for (const g of net.signals.values()) {
    const pts = s.items.get(g.track)!.legs[0]!.pts;
    const q = along(pts, g.dir === 'up' ? 0.92 : 0.08);
    const sgn = g.dir === 'up' ? 1 : -1;
    const fl = s.flipped.has(g.track) ? -1 : 1;
    const x0 = X(q), y0 = Y(q) - 12 * sgn * fl;
    out.push(`<line x1="${r(X(q))}" y1="${r(Y(q))}" x2="${r(x0)}" y2="${r(y0)}" stroke="#1d1a16" stroke-width="2"/>`, `<circle cx="${r(x0)}" cy="${r(y0)}" r="5" fill="#b3261e"/>`,
      `<text x="${r(x0)}" y="${r(y0 - 8 * sgn * fl + 3)}" font-size="9" font-family="Georgia,serif" text-anchor="middle">${g.id}</text>`);
  }
  out.push('</svg>');
  return out.join('\n') + '\n';
}
const r = (v: number): string => String(Math.round(v * 10) / 10);
