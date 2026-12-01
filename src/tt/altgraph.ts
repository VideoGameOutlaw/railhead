/**
 * Train rescheduling as a job shop with blocking, on an alternative graph.
 * Operation = occupation of a set of resources. It starts when the train enters, and its resources are free
 * `clear` seconds after the train enters its next operation (no-store blocking).
 * For every pair of operations of different trains that share a resource exactly one order is chosen:
 *   i before j:  start(j) >= start(next(i)) + clear(i)
 * Objective: the largest (or with `sum`, the total weighted) delay at the checkpoints.
 */
export interface Op { id: string; resources: string[]; run: number; clear: number; release: number; due?: number; weight?: number; started?: boolean }
export interface Job { id: string; ops: Op[] } // the last operation is normally the exit, with no resources
export interface AltProblem { jobs: Job[]; objective: 'max' | 'sum' }
export interface AltSolution { value: number; start: number[][]; order: [string, string][]; proven: boolean; nodes: number; bound: number }

interface Pair { a: number; b: number } // operation indices
interface Graph { n: number; base: { from: number; to: number; w: number }[]; pairs: Pair[]; forced: [number, number][]; next: Int32Array; clear: Float64Array; release: Float64Array; due: Float64Array; weight: Float64Array; ids: string[]; loc: [number, number][]; run: Float64Array; res: string[][]; job: Int32Array }

/** Resources clash when equal, or when they are opposite directions of one block ("dir:B:up" and "dir:B:down"). */
function clash(x: string[], y: string[]): boolean {
  return x.some((r) => {
    if (!r.startsWith('dir:')) return y.includes(r);
    const o = r.endsWith(':up') ? r.slice(0, -2) + 'down' : r.slice(0, -4) + 'up';
    return y.includes(o);
  });
}
function build(p: AltProblem): Graph {
  const ids: string[] = [], loc: [number, number][] = [];
  p.jobs.forEach((j, a) => j.ops.forEach((o, b) => { ids.push(o.id); loc.push([a, b]); }));
  const n = ids.length;
  const g: Graph = { n, base: [], pairs: [], forced: [], next: new Int32Array(n).fill(-1), clear: new Float64Array(n), release: new Float64Array(n), due: new Float64Array(n).fill(Infinity), weight: new Float64Array(n).fill(1), ids, loc, run: new Float64Array(n), res: [], job: new Int32Array(n) };
  const started = loc.map(([a, b]) => p.jobs[a]!.ops[b]!.started ?? false);
  loc.forEach(([a, b], i) => {
    const o = p.jobs[a]!.ops[b]!;
    g.clear[i] = o.clear; g.release[i] = o.release; g.run[i] = o.run; g.res.push(o.resources); g.job[i] = a;
    if (o.due !== undefined) { g.due[i] = o.due; g.weight[i] = o.weight ?? 1; }
    if (b + 1 < p.jobs[a]!.ops.length) { g.next[i] = i + 1; g.base.push({ from: i, to: i + 1, w: o.run }); }
  });
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (g.job[i] === g.job[j] || !clash(g.res[i]!, g.res[j]!)) continue;
    const si = started[i]!, sj = started[j]!;
    if (si && sj) continue;
    if (si || sj) { // a train already inside goes first
      const [x, y] = si ? [i, j] : [j, i];
      const a = arcOf(g, x);
      g.base.push({ from: a.from, to: y, w: a.w });
      g.forced.push([x, y]);
    } else g.pairs.push({ a: i, b: j });
  }
  return g;
}

/** Longest-path starts with a selection; undefined on a positive cycle. Incremental from `s`. */
function relax(g: Graph, out: { to: number; w: number }[][], s: Float64Array, from: number[]): boolean {
  const cnt = new Int32Array(g.n);
  const q = from.slice();
  const inq = new Uint8Array(g.n);
  for (const v of q) inq[v] = 1;
  for (let h = 0; h < q.length; h++) {
    const v = q[h]!;
    inq[v] = 0;
    for (const e of out[v]!) {
      const t = s[v]! + e.w;
      if (t > s[e.to]! + 1e-9) {
        s[e.to] = t;
        if (!inq[e.to]) { if (++cnt[e.to]! > g.n + 1) return false; inq[e.to] = 1; q.push(e.to); }
      }
    }
  }
  return true;
}
/** Arc weights for choosing i before j; blocking until the train leaves i (or, for a last operation, its run ends). */
const arcOf = (g: Graph, i: number): { from: number; w: number } => (g.next[i]! >= 0 ? { from: g.next[i]!, w: g.clear[i]! } : { from: i, w: g.run[i]! + g.clear[i]! });

function objectiveOf(g: Graph, s: Float64Array, kind: 'max' | 'sum'): number {
  let v = 0;
  for (let i = 0; i < g.n; i++) if (g.due[i]! < Infinity) { const d = Math.max(0, s[i]! - g.due[i]!) * g.weight[i]!; v = kind === 'max' ? Math.max(v, d) : v + d; }
  return v;
}

/**
 * Branch and bound. `fixed` pre-decides pairs by operation ids ("a|b" means a first). When the node limit stops the
 * search, the bound comes from the open nodes and from optimal solutions of small groups of trains.
 */
export function solveAlt(p: AltProblem, limit = 200_000, incumbent = Infinity, fixed?: Set<string>): AltSolution | undefined {
  const g = build(p);
  const K = g.pairs.length;
  const state = new Int8Array(K); // 0 open, 1 a first, 2 b first
  const out: { to: number; w: number }[][] = Array.from({ length: g.n }, () => []);
  for (const e of g.base) out[e.from]!.push({ to: e.to, w: e.w });
  if (fixed) g.pairs.forEach((q, k) => {
    const ab = fixed.has(`${g.ids[q.a]}|${g.ids[q.b]}`);
    if (!ab && !fixed.has(`${g.ids[q.b]}|${g.ids[q.a]}`)) return;
    state[k] = ab ? 1 : 2;
    const a = arcOf(g, ab ? q.a : q.b);
    out[a.from]!.push({ to: ab ? q.b : q.a, w: a.w });
  });
  const s0 = Float64Array.from(g.release);
  if (!relax(g, out, s0, [...s0.keys()])) return undefined;
  const root = objectiveOf(g, s0, p.objective);
  let best = incumbent, bestStart: Float64Array | undefined, bestState: Int8Array | undefined;
  let nodes = 0, stopped = false;
  // First incumbent: one train after another in order of their first release. Always feasible unless trains are already entangled.
  const rank = p.jobs.map((_, a) => a).sort((a, b) => p.jobs[a]!.ops[0]!.release - p.jobs[b]!.ops[0]!.release || a - b);
  const place = new Int32Array(p.jobs.length);
  rank.forEach((a, k) => { place[a] = k; });
  {
    const serial = out.map((o) => o.slice());
    const st = new Int8Array(K);
    g.pairs.forEach((q, k) => {
      if (state[k]) { st[k] = state[k]!; return; }
      const aFirst = place[g.job[q.a]!]! < place[g.job[q.b]!]!;
      st[k] = aFirst ? 1 : 2;
      const a = arcOf(g, aFirst ? q.a : q.b);
      serial[a.from]!.push({ to: aFirst ? q.b : q.a, w: a.w });
    });
    const s = Float64Array.from(g.release);
    if (relax(g, serial, s, [...s.keys()])) {
      const v = objectiveOf(g, s, p.objective);
      if (v < best - 1e-9) { best = v; bestStart = s; bestState = st; }
    }
  }
  const openBound: number[] = [];
  // Better incumbent for larger cases: insert the trains one by one, keeping the orders already found.
  if (!fixed && K > 30 && limit > 50) {
    let kept = new Set<string>();
    for (let n = 2; n <= p.jobs.length; n++) {
      const part = solveAlt({ ...p, jobs: rank.slice(0, n).map((a) => p.jobs[a]!) }, 40, Infinity, kept);
      if (!part) break;
      kept = new Set(part.order.map(([a, b]) => `${a}|${b}`));
      if (n === p.jobs.length && part.value < best - 1e-9) {
        best = part.value;
        bestStart = new Float64Array(g.n);
        g.loc.forEach(([a, b], i) => { bestStart![i] = part.start[place[a]!]![b]!; });
        bestState = Int8Array.from(g.pairs, (q) => (kept.has(`${g.ids[q.a]}|${g.ids[q.b]}`) ? 1 : 2));
      }
    }
  }
  const add = (i: number, j: number): void => { const a = arcOf(g, i); out[a.from]!.push({ to: j, w: a.w }); };
  const pop = (i: number): void => { out[arcOf(g, i).from]!.pop(); };
  const lower = (s: Float64Array): number => objectiveOf(g, s, p.objective);
  /** Value if pair k is decided this way; Infinity when impossible. Leaves the graph unchanged. */
  const probe = (k: number, dir: 1 | 2, s: Float64Array): { v: number; s: Float64Array } => {
    const { a, b } = g.pairs[k]!;
    const [i, j] = dir === 1 ? [a, b] : [b, a];
    add(i, j);
    const t = Float64Array.from(s);
    const ok = relax(g, out, t, [arcOf(g, i).from]);
    pop(i);
    return { v: ok ? lower(t) : Infinity, s: t };
  };
  const dfs = (s: Float64Array): void => {
    if (stopped) return;
    if (++nodes > limit) { stopped = true; openBound.push(lower(s)); return; }
    const undo: [number, number][] = [];
    const restore = (): void => { for (const [k, i] of undo.reverse()) { pop(i); state[k] = 0; } };
    // Implications: decide pairs with only one possible order, and pick the pair with the largest regret.
    let pick = -1, regret = -1, first: 1 | 2 = 1;
    for (let again = true; again;) {
      again = false; pick = -1; regret = -1;
      for (let k = 0; k < K; k++) {
        if (state[k]) continue;
        const { a, b } = g.pairs[k]!;
        const x = probe(k, 1, s), y = probe(k, 2, s);
        const dx = x.v >= best - 1e-9, dy = y.v >= best - 1e-9;
        if (dx && dy) { restore(); return; }
        if (dx || dy) {
          const dir = dx ? 2 : 1;
          const i = dir === 1 ? a : b;
          add(i, dir === 1 ? b : a);
          state[k] = dir; undo.push([k, i]);
          s = dir === 1 ? x.s : y.s;
          again = true;
          continue;
        }
        let shift = 0;
        for (let q = 0; q < g.n; q++) shift += Math.abs(x.s[q]! - y.s[q]!);
        const r = Math.abs(x.v - y.v) * 1e6 + shift;
        if (r > regret) { regret = r; pick = k; first = x.v < y.v || (x.v === y.v && sum(x.s) <= sum(y.s)) ? 1 : 2; }
      }
    }
    if (pick < 0) {
      const v = lower(s);
      if (v < best - 1e-9) { best = v; bestStart = Float64Array.from(s); bestState = Int8Array.from(state); }
      restore();
      return;
    }
    const { a, b } = g.pairs[pick]!;
    for (const dir of [first, (3 - first) as 1 | 2]) {
      const c = probe(pick, dir, s);
      if (c.v >= best - 1e-9) continue;
      const i = dir === 1 ? a : b;
      add(i, dir === 1 ? b : a);
      state[pick] = dir;
      dfs(c.s);
      state[pick] = 0;
      pop(i);
      if (stopped) { openBound.push(lower(s)); break; }
    }
    restore();
  };
  dfs(s0);
  if (!bestStart) return undefined;
  const start = p.jobs.map(() => [] as number[]);
  g.loc.forEach(([a, b], i) => { start[a]![b] = bestStart![i]!; });
  const order = g.pairs.map((q, k): [string, string] => (bestState![k] === 1 ? [g.ids[q.a]!, g.ids[q.b]!] : [g.ids[q.b]!, g.ids[q.a]!]));
  for (const [x, y] of g.forced) order.push([g.ids[x]!, g.ids[y]!]);
  let bound = best;
  if (stopped) {
    bound = Math.max(root, Math.min(...openBound));
    if (!fixed && limit > 50) bound = Math.max(bound, groupBound(p));
    bound = Math.min(best, bound);
  }
  return { value: best, start, order, proven: !stopped || bound >= best - 1e-9, nodes, bound };
}
const sum = (s: Float64Array): number => s.reduce((x, y) => x + y, 0);

/**
 * Lower bound from groups: any two or three trains alone are delayed at least as much as their own optimum. For the
 * sum objective the best disjoint partition of the trains into groups adds up; for the maximum the worst group counts.
 */
export function groupBound(p: AltProblem): number {
  const n = p.jobs.length;
  if (n < 2 || n > 14 || p.jobs.some((j) => j.ops.some((o) => o.started))) return 0;
  const val = new Map<number, number>();
  const take = (ids: number[]): void => {
    const r = solveAlt({ ...p, jobs: ids.map((i) => p.jobs[i]!) }, 50);
    val.set(ids.reduce((m, i) => m | (1 << i), 0), r ? r.bound : 0);
  };
  for (let i = 0; i < n; i++) { take([i]); for (let j = i + 1; j < n; j++) { take([i, j]); if (n <= 10) for (let k = j + 1; k < n; k++) take([i, j, k]); } }
  if (p.objective === 'max') return Math.max(0, ...val.values());
  const f = new Float64Array(1 << n);
  const groups = [...val];
  for (let m = 1; m < f.length; m++) {
    const low = m & -m;
    for (const [g, v] of groups) if (g & low && (g & m) === g) f[m] = Math.max(f[m]!, f[m ^ g]! + v);
  }
  return f[f.length - 1]!;
}

/** Exhaustive check: every combination of orders. */
export function exhaustiveAlt(p: AltProblem): number {
  const g = build(p);
  let best = Infinity;
  const K = g.pairs.length;
  for (let m = 0; m < 2 ** K; m++) {
    const out: { to: number; w: number }[][] = Array.from({ length: g.n }, () => []);
    for (const e of g.base) out[e.from]!.push({ to: e.to, w: e.w });
    for (let k = 0; k < K; k++) { const q = g.pairs[k]!; const [i, j] = (m >> k) & 1 ? [q.a, q.b] : [q.b, q.a]; const a = arcOf(g, i); out[a.from]!.push({ to: j, w: a.w }); }
    const s = Float64Array.from(g.release);
    if (relax(g, out, s, [...s.keys()])) best = Math.min(best, objectiveOf(g, s, p.objective));
  }
  return best;
}
export function pairCount(p: AltProblem): number { return build(p).pairs.length; }

/** First come, first served: always advance the train that can enter its next operation earliest. Undefined on deadlock. */
export function fcfs(p: AltProblem): { value: number; start: number[][] } | undefined {
  const pos = p.jobs.map(() => 0);
  const start = p.jobs.map(() => [] as number[]);
  const freeAt = new Map<string, number>();
  const holder = new Map<string, number>();
  const lastUser = new Map<string, number>();
  for (;;) {
    let bj = -1, bt = Infinity;
    p.jobs.forEach((j, a) => {
      const k = pos[a]!;
      if (k >= j.ops.length) return;
      const o = j.ops[k]!;
      if (o.resources.some((r) => holder.has(r) && holder.get(r) !== a)) return;
      let t = Math.max(o.release, k > 0 ? start[a]![k - 1]! + j.ops[k - 1]!.run : 0);
      for (const r of o.resources) if (lastUser.get(r) !== a) t = Math.max(t, freeAt.get(r) ?? -Infinity);
      if (t < bt) { bt = t; bj = a; }
    });
    if (bj < 0) break;
    const j = p.jobs[bj]!;
    const k = pos[bj]!;
    start[bj]!.push(bt);
    for (const r of j.ops[k]!.resources) holder.set(r, bj);
    if (k > 0) for (const r of j.ops[k - 1]!.resources) { if (!j.ops[k]!.resources.includes(r)) holder.delete(r); freeAt.set(r, Math.max(freeAt.get(r) ?? -Infinity, bt + j.ops[k - 1]!.clear)); lastUser.set(r, bj); }
    if (k === j.ops.length - 1) for (const r of j.ops[k]!.resources) { holder.delete(r); freeAt.set(r, Math.max(freeAt.get(r) ?? -Infinity, bt + j.ops[k]!.run + j.ops[k]!.clear)); lastUser.set(r, bj); }
    pos[bj]!++;
  }
  if (pos.some((k, a) => k < p.jobs[a]!.ops.length)) return undefined;
  let v = 0;
  p.jobs.forEach((j, a) => j.ops.forEach((o, k) => { if (o.due !== undefined) { const d = Math.max(0, start[a]![k]! - o.due) * (o.weight ?? 1); v = p.objective === 'max' ? Math.max(v, d) : v + d; } }));
  return { value: v, start };
}

/** Checks a schedule against the problem directly: no two trains share a resource. Returns violations. */
export function scheduleFaults(p: AltProblem, start: number[][]): string[] {
  const out: string[] = [];
  const held: { r: string; from: number; to: number; job: number; id: string }[] = [];
  p.jobs.forEach((j, a) => j.ops.forEach((o, k) => {
    const s = start[a]![k]!;
    if (s < o.release - 1e-6) out.push(`${o.id} starts before its release`);
    if (k > 0 && s < start[a]![k - 1]! + j.ops[k - 1]!.run - 1e-6) out.push(`${o.id} starts before the train gets there`);
    const end = k + 1 < j.ops.length ? start[a]![k + 1]! : s + o.run;
    for (const r of o.resources) held.push({ r, from: s, to: end + o.clear, job: a, id: o.id });
  }));
  for (let i = 0; i < held.length; i++) for (let j = i + 1; j < held.length; j++) {
    const x = held[i]!, y = held[j]!;
    if (x.r === y.r && x.job !== y.job && x.from < y.to - 1e-6 && y.from < x.to - 1e-6) out.push(`${x.id} and ${y.id} share ${x.r}`);
  }
  return out;
}

/** Retiming, reordering and rerouting: tries route choices in order of their own lower bound, pruning with the incumbent. */
export function solveWithRoutes(options: Job[][], objective: 'max' | 'sum', limit = 50_000): { choice: number[]; solution: AltSolution; tried: number } | undefined {
  const combos: number[][] = [[]];
  for (const o of options) combos.splice(0, combos.length, ...combos.flatMap((c) => o.map((_, i) => [...c, i])));
  const scored = combos.map((c) => {
    const p: AltProblem = { jobs: c.map((k, a) => options[a]![k]!), objective };
    const g = build(p);
    const out: { to: number; w: number }[][] = Array.from({ length: g.n }, () => []);
    for (const e of g.base) out[e.from]!.push({ to: e.to, w: e.w });
    const s = Float64Array.from(g.release);
    relax(g, out, s, [...s.keys()]);
    return { c, p, lb: objectiveOf(g, s, objective) };
  }).sort((x, y) => x.lb - y.lb);
  let best: { choice: number[]; solution: AltSolution } | undefined;
  let tried = 0;
  for (const q of scored) {
    if (best && q.lb >= best.solution.value - 1e-9) break;
    tried++;
    const r = solveAlt(q.p, limit, best?.solution.value ?? Infinity);
    if (r && (!best || r.value < best.solution.value)) best = { choice: q.c, solution: r };
  }
  return best ? { ...best, tried } : undefined;
}
