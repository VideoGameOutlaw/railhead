/**
 * Periodic event scheduling: find pi in Z_T with (pi_j - pi_i - lo) mod T <= hi - lo for every activity,
 * minimising the weighted slack. Exact search by constraint propagation and branch and bound, and a
 * modulo network simplex (fundamental cuts of a spanning tree) for larger instances.
 */
import { mod, Rng } from '../core/util.js';

export interface Activity { from: number; to: number; lo: number; hi: number; w: number; name?: string }
export interface Pesp { n: number; T: number; acts: Activity[]; names?: string[] }

export const slack = (p: Pesp, a: Activity, pi: ArrayLike<number>): number => mod(pi[a.to]! - pi[a.from]! - a.lo, p.T);
export function feasible(p: Pesp, pi: ArrayLike<number>): boolean { return p.acts.every((a) => slack(p, a, pi) <= a.hi - a.lo); }
export function cost(p: Pesp, pi: ArrayLike<number>): number { return p.acts.reduce((s, a) => s + a.w * slack(p, a, pi), 0); }

export interface Solution { pi: number[]; cost: number; proven: boolean; nodes: number }

/** Exact minimum, or undefined when infeasible. `limit` caps search nodes; `proven` tells whether it was reached. */
export function solveExact(p: Pesp, limit = 2_000_000, incumbent?: number[]): Solution | undefined {
  const { n, T } = p;
  const touching: Activity[][] = Array.from({ length: n }, () => []);
  for (const a of p.acts) { touching[a.from]!.push(a); if (a.to !== a.from) touching[a.to]!.push(a); }
  for (const a of p.acts) if (a.from === a.to && mod(-a.lo, T) > a.hi - a.lo) return undefined;
  let best: number[] | undefined = incumbent && feasible(p, incumbent) ? incumbent.slice() : undefined;
  let bestCost = best ? cost(p, best) : Infinity;
  let nodes = 0;
  const dom: Uint8Array[] = Array.from({ length: n }, () => new Uint8Array(T).fill(1));
  const size = new Int32Array(n).fill(T);
  const val = new Int32Array(n).fill(-1);
  const trail: [number, number][] = [];
  const remove = (v: number, t: number): void => { dom[v]![t] = 0; size[v]!--; trail.push([v, t]); };
  /** Arc consistency from v; false when a domain empties. */
  const propagate = (start: number[]): boolean => {
    const q = start.slice();
    while (q.length) {
      const v = q.pop()!;
      for (const a of touching[v]!) {
        if (a.from === a.to || a.hi - a.lo >= T - 1) continue;
        const u = a.from === v ? a.to : a.from;
        const span = a.hi - a.lo;
        // Support of each value of u: a window over v's domain, counted with a sliding sum.
        const dv = dom[v]!, du = dom[u]!;
        let changed = false;
        let c = 0;
        // u = to: pi_u in [pi_v + lo, pi_v + hi] -> pi_v in [pi_u - hi, pi_u - lo];  u = from: pi_v in [pi_u + lo, pi_u + hi]
        const off = a.to === u ? -a.hi : a.lo;
        for (let k = 0; k <= span; k++) c += dv[mod(off + k, T)]!;
        for (let t = 0; t < T; t++) {
          if (du[t] && c === 0) { remove(u, t); changed = true; }
          c += dv[mod(t + off + span + 1, T)]! - dv[mod(t + off, T)]!;
        }
        if (size[u] === 0) return false;
        if (changed) q.push(u);
      }
    }
    return true;
  };
  const undo = (mark: number): void => { while (trail.length > mark) { const [v, t] = trail.pop()!; dom[v]![t] = 1; size[v]!++; } };
  /** Least slack that each activity can still have, given the domains. */
  const bound = (): number => {
    let s = 0;
    for (const a of p.acts) {
      if (a.w === 0) continue;
      const df = dom[a.from]!, dt = dom[a.to]!;
      if (a.from === a.to) { s += a.w * mod(-a.lo, T); continue; }
      const f = val[a.from]!, g = val[a.to]!;
      if (f >= 0 && g >= 0) { s += a.w * mod(g - f - a.lo, T); continue; }
      if (f < 0 && g < 0) continue;
      let k = 0;
      if (f >= 0) while (k <= a.hi - a.lo && !dt[mod(f + a.lo + k, T)]) k++;
      else while (k <= a.hi - a.lo && !df[mod(g - a.lo - k, T)]) k++;
      s += a.w * k;
    }
    return s;
  };
  const assign = (v: number, t: number): boolean => {
    for (let s = 0; s < T; s++) if (s !== t && dom[v]![s]) remove(v, s);
    val[v] = t;
    return propagate([v]);
  };
  let stopped = false;
  const dfs = (k: number): void => {
    if (stopped) return;
    if (++nodes > limit) { stopped = true; return; }
    if (bound() >= bestCost - 1e-9) return;
    if (k === n) { best = Array.from(val); bestCost = cost(p, best); return; }
    let v = -1, key = Infinity;
    for (let i = 0; i < n; i++) if (val[i]! < 0) {
      const tied = touching[i]!.some((a) => val[a.from === i ? a.to : a.from]! >= 0) ? 0 : 1;
      const q = tied * 1e6 + size[i]! * 100 - touching[i]!.length;
      if (q < key) { key = q; v = i; }
    }
    // Values in order of the cost they add against fixed neighbours.
    const vals: { t: number; c: number }[] = [];
    for (let t = 0; t < T; t++) if (dom[v]![t]) {
      let c = 0;
      for (const a of touching[v]!) {
        const o = a.from === v ? a.to : a.from;
        if (o === v || val[o]! < 0) continue;
        c += a.w * (a.from === v ? mod(val[o]! - t - a.lo, T) : mod(t - val[o]! - a.lo, T));
      }
      vals.push({ t, c });
    }
    vals.sort((x, y) => x.c - y.c || x.t - y.t);
    for (const { t } of vals) {
      const mark = trail.length;
      if (assign(v, t)) dfs(k + 1);
      val[v] = -1;
      undo(mark);
      if (stopped) return;
    }
  };
  if (n > 0 && propagate(range(n))) {
    // One event per connected component can be fixed at zero.
    const comp = components(p);
    const seen = new Set<number>();
    let ok = true, k = 0;
    for (let i = 0; i < n && ok; i++) if (!seen.has(comp[i]!)) { seen.add(comp[i]!); if (dom[i]![0]) { ok = assign(i, 0); k++; } else ok = false; }
    if (ok) dfs(k);
  }
  return best ? { pi: best, cost: bestCost, proven: !stopped, nodes } : undefined;
}
const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
function components(p: Pesp): number[] {
  const c = range(p.n);
  const find = (x: number): number => { while (c[x] !== x) x = c[x] = c[c[x]!]!; return x; };
  for (const a of p.acts) c[find(a.from)] = find(a.to);
  return range(p.n).map(find);
}

/** Modulo network simplex from a feasible timetable: shift one side of a fundamental cut, with random multi-node cuts as escape. */
export function moduloSimplex(p: Pesp, start: number[], seed = 1, escapes = 40): Solution {
  const { n, T } = p;
  const rng = new Rng(seed);
  const adj: Activity[][] = range(n).map(() => []);
  for (const a of p.acts) { adj[a.from]!.push(a); adj[a.to]!.push(a); }
  let pi = start.map((x) => mod(x, T));
  let best = pi.slice();
  let bestCost = cost(p, pi);
  let nodes = 0;
  /** Best improving shift of the node set, or 0. */
  const shift = (inside: Uint8Array, cur: number[], allowWorse = false): { d: number; gain: number } => {
    const cut = p.acts.filter((a) => inside[a.from] !== inside[a.to]);
    let bd = 0, bg = allowWorse ? -Infinity : 1e-9;
    for (let d = 1; d < T; d++) {
      let g = 0, ok = true;
      for (const a of cut) {
        const s0 = slack(p, a, cur);
        const s1 = mod(s0 + (inside[a.to] ? d : -d), T);
        if (s1 > a.hi - a.lo) { ok = false; break; }
        g += a.w * (s0 - s1);
      }
      if (ok && g > bg) { bg = g; bd = d; }
    }
    return { d: bd, gain: bd ? bg : 0 };
  };
  const descend = (): void => {
    for (;;) {
      nodes++;
      // Spanning forest that prefers activities at a bound.
      const order = p.acts.map((a, i) => ({ i, k: Math.min(slack(p, a, pi), a.hi - a.lo - slack(p, a, pi)) })).sort((x, y) => x.k - y.k || x.i - y.i);
      const c = range(n);
      const find = (x: number): number => { while (c[x] !== x) x = c[x] = c[c[x]!]!; return x; };
      const tree: Activity[] = [];
      for (const o of order) { const a = p.acts[o.i]!; const f = find(a.from), t = find(a.to); if (f !== t) { c[f] = t; tree.push(a); } }
      const tadj: Activity[][] = range(n).map(() => []);
      for (const a of tree) { tadj[a.from]!.push(a); tadj[a.to]!.push(a); }
      let bs: Uint8Array | undefined, bd = 0, bg = 1e-9;
      const tryCut = (ins: Uint8Array): void => { const s = shift(ins, pi); if (s.d && s.gain > bg) { bg = s.gain; bd = s.d; bs = ins; } };
      for (const e of tree) {
        const ins = new Uint8Array(n);
        const st = [e.to];
        ins[e.to] = 1;
        while (st.length) { const v = st.pop()!; for (const a of tadj[v]!) if (a !== e) { const u = a.from === v ? a.to : a.from; if (!ins[u]) { ins[u] = 1; st.push(u); } } }
        tryCut(ins);
      }
      for (let v = 0; v < n; v++) { const ins = new Uint8Array(n); ins[v] = 1; tryCut(ins); }
      if (!bs) return;
      const side = bs;
      pi = pi.map((x, i) => (side[i] ? mod(x + bd, T) : x));
    }
  };
  descend();
  const keep = (): void => { const c = cost(p, pi); if (c < bestCost - 1e-9) { bestCost = c; best = pi.slice(); } };
  keep();
  for (let k = 0; k < escapes; k++) {
    pi = best.slice();
    const ins = new Uint8Array(n);
    const size = rng.int(1, Math.max(1, n >> 1));
    let frontier = [rng.int(0, n - 1)];
    ins[frontier[0]!] = 1;
    for (let m = 1; m < size && frontier.length; m++) {
      const v = rng.pick(frontier);
      const nb = adj[v]!.map((a) => (a.from === v ? a.to : a.from)).filter((u) => !ins[u]);
      if (nb.length === 0) { frontier = frontier.filter((x) => x !== v); m--; continue; }
      const u = rng.pick(nb);
      ins[u] = 1; frontier.push(u);
    }
    const s = shift(ins, pi, true);
    if (!s.d) continue;
    pi = pi.map((x, i) => (ins[i] ? mod(x + s.d, T) : x));
    descend();
    keep();
  }
  return { pi: best, cost: bestCost, proven: false, nodes };
}

/** A line plan on a single chain of stations: two directions, transfers, headways. */
export function demoPesp(T = 30): Pesp {
  const names: string[] = [];
  const acts: Activity[] = [];
  const ev = (s: string): number => { let i = names.indexOf(s); if (i < 0) { i = names.length; names.push(s); } return i; };
  const add = (a: string, b: string, lo: number, hi: number, w: number, name: string): void => { acts.push({ from: ev(a), to: ev(b), lo, hi, w, name }); };
  for (const [line, stops, run] of [['Vale', ['Ald', 'Bri', 'Cop', 'Dun'], [6, 9, 7]], ['Moor', ['Ham', 'Bri', 'Ess'], [11, 8]]] as [string, string[], number[]][]) {
    for (const dir of ['o', 'i']) {
      const ss = dir === 'o' ? stops : stops.slice().reverse();
      const rr = dir === 'o' ? run : run.slice().reverse();
      for (let i = 0; i + 1 < ss.length; i++) {
        add(`${line}${dir} dep ${ss[i]}`, `${line}${dir} arr ${ss[i + 1]}`, rr[i]!, rr[i]! + 2, 3, 'run');
        if (i + 2 < ss.length) add(`${line}${dir} arr ${ss[i + 1]}`, `${line}${dir} dep ${ss[i + 1]}`, 1, 5, 4, 'dwell');
      }
    }
    const end = stops[stops.length - 1]!, first = stops[0]!;
    add(`${line}o arr ${end}`, `${line}i dep ${end}`, 5, 14, 1, 'turn');
    add(`${line}i arr ${first}`, `${line}o dep ${first}`, 5, 14, 1, 'turn');
  }
  for (const d of ['o', 'i']) for (const e of ['o', 'i']) {
    add(`Vale${d} arr Bri`, `Moor${e} dep Bri`, 3, 3 + T - 1, 5, 'transfer');
    add(`Moor${e} arr Bri`, `Vale${d} dep Bri`, 3, 3 + T - 1, 5, 'transfer');
    add(`Vale${d} dep Bri`, `Moor${e} dep Bri`, 3, T - 3, 0, 'headway');
  }
  return { n: names.length, T, acts, names };
}
