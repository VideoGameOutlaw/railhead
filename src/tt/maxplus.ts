/** Max-plus algebra of cyclic timetables: cycle time, eigenvalue, recovery times, delay propagation. */
import { Rng } from '../core/util.js';

export type Mat = Float64Array[]; // a[i][j]: x_i >= x_j + a[i][j]
export const EPS = -Infinity;
export function zeros(n: number): Mat { return Array.from({ length: n }, () => new Float64Array(n).fill(EPS)); }

/** y = A (x) x. */
export function apply(a: Mat, x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(a.length).fill(EPS);
  for (let i = 0; i < a.length; i++) for (let j = 0; j < x.length; j++) { const s = a[i]![j]! + x[j]!; if (s > y[i]!) y[i] = s; }
  return y;
}
/** Maximum cycle mean by Karp's recurrence (walks may start anywhere). EPS if there is no cycle. */
export function karp(a: Mat): number {
  const n = a.length;
  const D: Float64Array[] = [new Float64Array(n)];
  for (let k = 1; k <= n; k++) D.push(apply(a, D[k - 1]!));
  let best = EPS;
  for (let v = 0; v < n; v++) {
    if (D[n]![v] === EPS) continue;
    let m = Infinity;
    for (let k = 0; k < n; k++) if (D[k]![v]! > EPS) m = Math.min(m, (D[n]![v]! - D[k]![v]!) / (n - k));
    best = Math.max(best, m);
  }
  return best;
}
/** Maximum cycle mean by Howard's policy iteration, with a critical cycle. */
export function howard(a: Mat): { lambda: number; cycle: number[]; iterations: number } {
  const n = a.length;
  // Keep only nodes that lie on some cycle: prune nodes without predecessors repeatedly.
  const alive = new Uint8Array(n).fill(1);
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < n; i++) if (alive[i] && !a[i]!.some((w, j) => alive[j] && w > EPS)) { alive[i] = 0; again = true; }
  }
  const nodes = [...alive.keys()].filter((i) => alive[i]);
  if (nodes.length === 0) return { lambda: EPS, cycle: [], iterations: 0 };
  const pi = new Int32Array(n).fill(-1);
  for (const i of nodes) { let b = EPS; for (const j of nodes) if (a[i]![j]! > b) { b = a[i]![j]!; pi[i] = j; } }
  let eta = new Float64Array(n), val = new Float64Array(n);
  let it = 0;
  for (; it < 10000; it++) {
    // Evaluate the policy: each component ends in one cycle.
    const color = new Int32Array(n).fill(-1);
    const ne = new Float64Array(n), nv = new Float64Array(n);
    const order: number[] = [];
    for (const s of nodes) {
      const path: number[] = [];
      let u = s;
      while (color[u] === -1) { color[u] = s + n; path.push(u); u = pi[u]!; }
      if (color[u] === s + n) { // new cycle through u
        const cyc = path.slice(path.indexOf(u));
        const mean = cyc.reduce((t, i) => t + a[i]![pi[i]!]!, 0) / cyc.length;
        ne[u] = mean; nv[u] = val[u]!;
        color[u] = -2;
        order.push(u);
        for (let k = cyc.length - 1; k >= 1; k--) { const i = cyc[k]!; const j = pi[i]!; ne[i] = mean; nv[i] = a[i]![j]! - mean + nv[j]!; color[i] = -2; }
        for (let k = path.indexOf(u) - 1; k >= 0; k--) { const i = path[k]!; const j = pi[i]!; ne[i] = ne[j]!; nv[i] = a[i]![j]! - ne[i]! + nv[j]!; color[i] = -2; }
      } else for (let k = path.length - 1; k >= 0; k--) { const i = path[k]!; const j = pi[i]!; ne[i] = ne[j]!; nv[i] = a[i]![j]! - ne[i]! + nv[j]!; color[i] = -2; }
    }
    eta = ne; val = nv;
    let changed = false;
    for (const i of nodes) {
      let e = eta[pi[i]!]!;
      for (const j of nodes) if (a[i]![j]! > EPS && eta[j]! > e + 1e-9) { e = eta[j]!; pi[i] = j; changed = true; }
    }
    if (!changed) for (const i of nodes) {
      let b = a[i]![pi[i]!]! + val[pi[i]!]!;
      for (const j of nodes) if (a[i]![j]! > EPS && Math.abs(eta[j]! - eta[i]!) <= 1e-9 && a[i]![j]! + val[j]! > b + 1e-9) { b = a[i]![j]! + val[j]!; pi[i] = j; changed = true; }
    }
    if (!changed) break;
  }
  let s = nodes[0]!;
  for (const i of nodes) if (eta[i]! > eta[s]!) s = i;
  for (let k = 0; k < n; k++) s = pi[s]!;
  const cycle = [s];
  for (let u = pi[s]!; u !== s; u = pi[u]!) cycle.push(u);
  return { lambda: eta[s]!, cycle, iterations: it + 1 };
}
/** Growth rate seen by running x(k+1) = A x(k): exact once the periodic regime is reached. */
export function simulateRate(a: Mat, steps: number, window: number): number {
  let x: Float64Array = new Float64Array(a.length);
  const peak = (y: Float64Array): number => y.reduce((p, q) => Math.max(p, q), EPS);
  let mark = 0;
  for (let k = 1; k <= steps + window; k++) { x = apply(a, x); if (k === steps) mark = peak(x); }
  return (peak(x) - mark) / window;
}
/** A* with lambda removed: longest paths in A - period; requires period >= eigenvalue. */
export function recovery(a: Mat, period: number): Mat {
  const n = a.length;
  const d = a.map((r) => Float64Array.from(r, (w) => w - period));
  for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) { const p = d[i]![k]!; if (p === EPS) continue; for (let j = 0; j < n; j++) { const s = p + d[k]![j]!; if (s > d[i]![j]!) d[i]![j] = s; } }
  return d;
}

/** Timed event graph: arcs with a minimum time and a token count, reduced to a first-order matrix. */
export interface Arc { from: number; to: number; time: number; tokens: number }
export function firstOrder(n: number, arcs: Arc[]): Mat {
  // Extra states delay arcs with more than one token; zero-token arcs are closed by a longest-path star.
  const extra: Arc[] = [];
  let m = n;
  const zero: Arc[] = [];
  for (const a of arcs) {
    if (a.tokens === 0) { zero.push(a); continue; }
    let f = a.from;
    for (let k = 1; k < a.tokens; k++) { extra.push({ from: f, to: m, time: 0, tokens: 1 }); f = m++; }
    extra.push({ from: f, to: a.to, time: a.time, tokens: 1 });
  }
  const A0 = zeros(m), A1 = zeros(m);
  for (const a of zero) A0[a.to]![a.from] = Math.max(A0[a.to]![a.from]!, a.time);
  for (const a of extra) A1[a.to]![a.from] = Math.max(A1[a.to]![a.from]!, a.time);
  const S = recovery(A0, 0);
  for (let i = 0; i < m; i++) { if (S[i]![i]! > 1e-9) throw new Error('zero-token cycle of positive length'); S[i]![i] = Math.max(0, S[i]![i]!); }
  return S.map((row) => { const r = new Float64Array(m).fill(EPS); for (let k = 0; k < m; k++) if (row[k]! > EPS) for (let j = 0; j < m; j++) { const s = row[k]! + A1[k]![j]!; if (s > r[j]!) r[j] = s; } return r; });
}
/** Arcs of a periodic timetable: activity minimum times with tokens = period crossings. */
export function eventGraph(T: number, pi: number[], acts: { from: number; to: number; lo: number }[]): Arc[] {
  return acts.map((a) => ({ from: a.from, to: a.to, time: a.lo, tokens: Math.max(0, Math.ceil((pi[a.from]! + a.lo - pi[a.to]!) / T - 1e-9)) }));
}

export interface Spread { meanTotal: number; p95: number; settled: number }
/** Monte Carlo propagation of exponential primary delays in a periodic timetable. */
export function propagateDelays(T: number, pi: number[], acts: { from: number; to: number; lo: number }[], prob: number, mean: number, runs: number, periods: number, seed: number): Spread {
  const arcs = eventGraph(T, pi, acts);
  const rng = new Rng(seed);
  const order = topo(pi.length, arcs.filter((a) => a.tokens === 0));
  const into: Arc[][] = Array.from({ length: pi.length }, () => []);
  for (const a of arcs) into[a.to]!.push(a);
  const totals: number[] = [];
  let settled = 0;
  for (let r = 0; r < runs; r++) {
    const hist: Float64Array[] = [];
    let total = 0, last = 0;
    for (let k = 0; k < periods; k++) {
      const x = new Float64Array(pi.length);
      let here = 0;
      for (const v of order) {
        let t = pi[v]! + k * T;
        for (const a of into[v]!) if (k - a.tokens >= 0) t = Math.max(t, (a.tokens === 0 ? x : hist[k - a.tokens]!)[a.from]! + a.time);
        if (k === 0 && rng.next() < prob) t += rng.exp(mean);
        x[v] = t;
        here += t - (pi[v]! + k * T);
      }
      hist.push(x);
      total += here;
      last = here;
    }
    totals.push(total);
    if (last < 1e-9) settled++;
  }
  totals.sort((a, b) => a - b);
  return { meanTotal: totals.reduce((a, b) => a + b, 0) / runs, p95: totals[Math.min(runs - 1, Math.floor(0.95 * runs))]!, settled: settled / runs };
}
function topo(n: number, arcs: Arc[]): number[] {
  const deg = new Int32Array(n);
  for (const a of arcs) deg[a.to]!++;
  const q = [...deg.keys()].filter((v) => deg[v] === 0);
  for (let i = 0; i < q.length; i++) for (const a of arcs) if (a.from === q[i] && --deg[a.to]! === 0) q.push(a.to);
  if (q.length !== n) throw new Error('events wait for each other in the same period');
  return q;
}
