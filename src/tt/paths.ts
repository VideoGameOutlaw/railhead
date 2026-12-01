/**
 * Train path allocation on a time-space grid. Each request may depart late, dwell longer, or be refused.
 * Capacity: one train per section and minute. Lagrangian relaxation prices sections; each train then solves a
 * shortest path; subgradient steps give an upper bound and a greedy repair gives feasible plans.
 */
import { Rng } from '../core/util.js';

export interface Request { id: string; stations: number[]; run: number[]; dwell: number[]; maxDwell: number; dep: number; maxShift: number; value: number; shiftCost: number; dwellCost: number; clear: number }
export interface PathProblem { horizon: number; sections: number; requests: Request[] }
export interface TrainPath { deps: number[]; arrs: number[]; profit: number; uses: number[] } // uses: section * horizon + minute

const sectionBetween = (a: number, b: number): number => Math.min(a, b);
function usesOf(p: PathProblem, q: Request, leg: number, dep: number): number[] | undefined {
  const s = sectionBetween(q.stations[leg]!, q.stations[leg + 1]!);
  const end = dep + q.run[leg]! + q.clear;
  if (end > p.horizon) return undefined;
  const out: number[] = [];
  for (let t = dep; t < end; t++) out.push(s * p.horizon + t);
  return out;
}

/** Best path of one request under the given prices, skipping minutes in `taken`. Zero profit means refuse. */
export function bestPath(p: PathProblem, q: Request, price: Float64Array, taken?: Uint8Array): TrainPath | undefined {
  // Value of leaving station k at time t, backwards.
  const n = q.stations.length - 1;
  const H = p.horizon;
  const val: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(H + 1).fill(-Infinity));
  const next: Int32Array[] = Array.from({ length: n }, () => new Int32Array(H + 1).fill(-1));
  val[n]!.fill(0);
  for (let k = n - 1; k >= 0; k--) for (let t = 0; t <= H; t++) {
    const u = usesOf(p, q, k, t);
    if (!u || (taken && u.some((x) => taken[x]))) continue;
    let c = 0;
    for (const x of u) c += price[x]!;
    const arr = t + q.run[k]!;
    if (k === n - 1) { val[k]![t] = -c; next[k]![t] = arr; continue; }
    const base = q.dwell[k]!;
    for (let d = 0; d <= q.maxDwell; d++) {
      const dep = arr + base + d;
      if (dep > H) break;
      const v = val[k + 1]![dep]! - c - d * q.dwellCost;
      if (v > val[k]![t]!) { val[k]![t] = v; next[k]![t] = dep; }
    }
  }
  let best = -Infinity, at = -1;
  for (let s = 0; s <= q.maxShift; s++) {
    if (q.dep + s > H) break;
    const v = val[0]![q.dep + s]! + q.value - s * q.shiftCost;
    if (v > best) { best = v; at = q.dep + s; }
  }
  if (best <= 0 || at < 0) return undefined;
  const deps = [at], arrs: number[] = [], uses: number[] = [];
  let profit = q.value - (at - q.dep) * q.shiftCost;
  for (let k = 0; k < n; k++) {
    uses.push(...usesOf(p, q, k, deps[k]!)!);
    arrs.push(deps[k]! + q.run[k]!);
    if (k < n - 1) { const d = next[k]![deps[k]!]!; profit -= (d - arrs[k]! - q.dwell[k]!) * q.dwellCost; deps.push(d); }
  }
  return { deps, arrs, profit, uses };
}

export interface Allocation { bound: number; value: number; paths: (TrainPath | undefined)[]; iterations: number }

export function lagrangian(p: PathProblem, iterations = 200): Allocation {
  const price = new Float64Array(p.sections * p.horizon);
  let bound = Infinity, value = -1;
  let paths: (TrainPath | undefined)[] = [];
  let theta = 1, stall = 0, it = 0;
  for (; it < iterations; it++) {
    const load = new Int32Array(price.length);
    let L = 0;
    for (const x of price) L += x;
    const gain = p.requests.map((q) => {
      const b = bestPath(p, q, price);
      if (!b) return 0;
      let red = b.profit;
      for (const u of b.uses) { load[u]!++; red -= price[u]!; }
      L += red;
      return red;
    });
    if (L < bound - 1e-9) { bound = L; stall = 0; } else if (++stall > 8) { theta /= 2; stall = 0; }
    // Primal: greedy by reduced profit per minute used, and once by plain profit.
    const order = p.requests.map((_, i) => i).sort((a, b) => gain[b]! - gain[a]! || a - b);
    const g = greedy(p, order, price);
    if (g.value > value + 1e-9) { value = g.value; paths = g.paths; }
    if (bound - value < 1e-6) { it++; break; }
    let norm = 0;
    for (let i = 0; i < load.length; i++) { const s = load[i]! - 1; if (s > 0 || price[i]! > 0) norm += s * s; }
    if (norm === 0) { it++; break; }
    const step = (theta * Math.max(1e-6, bound - value)) / norm;
    for (let i = 0; i < load.length; i++) price[i] = Math.max(0, price[i]! + step * (load[i]! - 1));
  }
  // Improve the plan by reinserting requests in slightly changed orders.
  const rng = new Rng(1);
  let order = p.requests.map((_, i) => i).sort((a, b) => (paths[b]?.profit ?? -1) - (paths[a]?.profit ?? -1) || a - b);
  for (let k = 0; k < 40 * p.requests.length && bound - value > 1e-6; k++) {
    const next = order.slice();
    for (let m = rng.int(1, 3); m > 0; m--) { const [x] = next.splice(rng.int(0, next.length - 1), 1); next.splice(rng.int(0, next.length), 0, x!); }
    const g = greedy(p, next, price);
    if (g.value >= value - 1e-9) { order = next; if (g.value > value + 1e-9) { value = g.value; paths = g.paths; } }
  }
  return { bound, value, paths, iterations: it };
}
function greedy(p: PathProblem, order: number[], price: Float64Array): { value: number; paths: (TrainPath | undefined)[] } {
  const taken = new Uint8Array(p.sections * p.horizon);
  const paths: (TrainPath | undefined)[] = p.requests.map(() => undefined);
  let value = 0;
  const zero = new Float64Array(price.length);
  for (const i of order) {
    const b = bestPath(p, p.requests[i]!, zero, taken);
    if (!b) continue;
    paths[i] = b; value += b.profit;
    for (const u of b.uses) taken[u] = 1;
  }
  return { value, paths };
}
/** Exact optimum by enumerating every path of every request, with a sum-of-best bound. Small instances only. */
export function exactPaths(p: PathProblem): number {
  const all = p.requests.map((q) => enumerate(p, q).sort((a, b) => b.profit - a.profit));
  const tail: number[] = new Array(all.length + 1).fill(0);
  for (let i = all.length - 1; i >= 0; i--) tail[i] = tail[i + 1]! + Math.max(0, all[i]![0]?.profit ?? 0);
  const taken = new Uint8Array(p.sections * p.horizon);
  let best = 0;
  const go = (i: number, v: number): void => {
    if (v > best) best = v;
    if (i === all.length || v + tail[i]! <= best + 1e-9) return;
    for (const c of all[i]!) {
      if (v + c.profit + tail[i + 1]! <= best + 1e-9) break;
      if (c.uses.some((u) => taken[u])) continue;
      for (const u of c.uses) taken[u] = 1;
      go(i + 1, v + c.profit);
      for (const u of c.uses) taken[u] = 0;
    }
    go(i + 1, v);
  };
  go(0, 0);
  return best;
}
function enumerate(p: PathProblem, q: Request): TrainPath[] {
  const out: TrainPath[] = [];
  const n = q.stations.length - 1;
  const go = (k: number, dep: number, deps: number[], arrs: number[], uses: number[], profit: number): void => {
    const u = usesOf(p, q, k, dep);
    if (!u) return;
    const arr = dep + q.run[k]!;
    const d2 = [...deps, dep], a2 = [...arrs, arr], u2 = [...uses, ...u];
    if (k === n - 1) { if (profit > 0) out.push({ deps: d2, arrs: a2, uses: u2, profit }); return; }
    for (let d = 0; d <= q.maxDwell; d++) go(k + 1, arr + q.dwell[k]! + d, d2, a2, u2, profit - d * q.dwellCost);
  };
  for (let s = 0; s <= q.maxShift; s++) go(0, q.dep + s, [], [], [], q.value - s * q.shiftCost);
  return out;
}

/** Platform allocation: exact branch and bound over trains in order of arrival. */
export interface Stay { id: string; arr: number; dep: number; cost: number[] } // cost per platform, Infinity = not allowed
export function platforming(stays: Stay[], platforms: number, gap: number): { plan: number[]; cost: number; nodes: number } | undefined {
  const order = stays.map((_, i) => i).sort((a, b) => stays[a]!.arr - stays[b]!.arr || a - b);
  const low = new Array<number>(order.length + 1).fill(0);
  for (let k = order.length - 1; k >= 0; k--) low[k] = low[k + 1]! + Math.min(...stays[order[k]!]!.cost);
  let best = Infinity, plan: number[] | undefined, nodes = 0;
  const cur = new Array<number>(stays.length).fill(-1);
  const go = (k: number, c: number): void => {
    nodes++;
    if (c + low[k]! >= best - 1e-9) return;
    if (k === order.length) { best = c; plan = cur.slice(); return; }
    const i = order[k]!;
    const s = stays[i]!;
    const opts = Array.from({ length: platforms }, (_, p) => p).filter((p) => s.cost[p]! < Infinity).sort((a, b) => s.cost[a]! - s.cost[b]! || a - b);
    for (const p of opts) {
      if (order.slice(0, k).some((j) => cur[j] === p && stays[j]!.dep + gap > s.arr && s.dep + gap > stays[j]!.arr)) continue;
      cur[i] = p;
      go(k + 1, c + s.cost[p]!);
      cur[i] = -1;
    }
  };
  go(0, 0);
  return plan ? { plan, cost: best, nodes } : undefined;
}
