/** Minimum-cost flow by successive shortest paths with potentials, and rolling-stock circulation on top of it. */
import { Heap } from '../core/util.js';

export class Flow {
  readonly to: number[] = []; readonly cap: number[] = []; readonly cost: number[] = [];
  readonly out: number[][];
  potential: Float64Array;
  constructor(readonly n: number) { this.out = Array.from({ length: n }, () => []); this.potential = new Float64Array(n); }
  add(u: number, v: number, cap: number, cost: number): number {
    const id = this.to.length;
    this.to.push(v, u); this.cap.push(cap, 0); this.cost.push(cost, -cost);
    this.out[u]!.push(id); this.out[v]!.push(id + 1);
    return id;
  }
  flow(id: number): number { return this.cap[id ^ 1]!; }
  /** Sends up to `limit` units from s to t at least cost; with `onlyGain` stops when paths cost more than zero. */
  run(s: number, t: number, limit = Infinity, onlyGain = false): { flow: number; cost: number } {
    const { n } = this;
    // Bellman-Ford start, as costs may be negative (no negative cycles expected).
    const pot = this.potential;
    pot.fill(0);
    for (let it = 0, again = true; again; it++) {
      if (it > n) throw new Error('negative cycle');
      again = false;
      for (let u = 0; u < n; u++) for (const e of this.out[u]!) if (this.cap[e]! > 0 && pot[u]! + this.cost[e]! < pot[this.to[e]!]! - 1e-9) { pot[this.to[e]!] = pot[u]! + this.cost[e]!; again = true; }
    }
    let flow = 0, cost = 0;
    while (flow < limit) {
      const d = new Float64Array(n).fill(Infinity);
      const via = new Int32Array(n).fill(-1);
      d[s] = 0;
      const h = new Heap<number>();
      h.push(0, s);
      for (let x = h.pop(); x; x = h.pop()) {
        const u = x.value;
        if (x.key > d[u]! + 1e-12) continue;
        for (const e of this.out[u]!) {
          if (this.cap[e]! <= 0) continue;
          const v = this.to[e]!;
          const c = d[u]! + Math.max(0, this.cost[e]! + pot[u]! - pot[v]!);
          if (c < d[v]! - 1e-9) { d[v] = c; via[v] = e; h.push(c, v); }
        }
      }
      if (d[t] === Infinity) break;
      for (let v = 0; v < n; v++) pot[v]! += d[v] === Infinity ? d[t]! : Math.min(d[v]!, d[t]!);
      const unit = pot[t]! - pot[s]!;
      if (onlyGain && unit >= -1e-9) break;
      let f = limit - flow;
      for (let v = t; v !== s; v = this.to[via[v]! ^ 1]!) f = Math.min(f, this.cap[via[v]!]!);
      for (let v = t; v !== s; v = this.to[via[v]! ^ 1]!) { this.cap[via[v]!]! -= f; this.cap[via[v]! ^ 1]! += f; }
      flow += f; cost += f * unit;
    }
    return { flow, cost };
  }
  /** Optimality certificate: no residual arc with negative reduced cost. */
  certified(): boolean {
    for (let u = 0; u < this.n; u++) for (const e of this.out[u]!) if (this.cap[e]! > 0 && this.cost[e]! + this.potential[u]! - this.potential[this.to[e]!]! < -1e-6) return false;
    return true;
  }
}

export interface Trip { id: string; from: string; to: string; dep: number; arr: number }
export interface Circulation { vehicles: number; cost: number; rotations: string[][]; certified: boolean }
/**
 * Fewest vehicles, then least empty running: a minimum path cover as an assignment flow. Each trip end may be followed by a
 * later trip from the same place, or from another place after an empty run.
 */
export function circulate(trips: Trip[], turn: number, empty: (a: string, b: string) => number, vehicleCost = 10_000): Circulation {
  const n = trips.length;
  const f = new Flow(2 * n + 2);
  const s = 2 * n, t = 2 * n + 1;
  const links: { id: number; i: number; j: number }[] = [];
  for (let i = 0; i < n; i++) { f.add(s, i, 1, 0); f.add(n + i, t, 1, 0); }
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const e = trips[i]!.to === trips[j]!.from ? 0 : empty(trips[i]!.to, trips[j]!.from);
    if (i !== j && trips[i]!.arr + turn + e <= trips[j]!.dep) links.push({ id: f.add(i, n + j, 1, e - vehicleCost), i, j });
  }
  const r = f.run(s, t, Infinity, true);
  const next = new Int32Array(n).fill(-1);
  const has = new Uint8Array(n);
  for (const l of links) if (f.flow(l.id) > 0) { next[l.i] = l.j; has[l.j] = 1; }
  const rotations: string[][] = [];
  for (let i = 0; i < n; i++) if (!has[i]) { const q: string[] = []; for (let k = i; k >= 0; k = next[k]!) q.push(trips[k]!.id); rotations.push(q); }
  return { vehicles: rotations.length, cost: r.cost + vehicleCost * n, rotations, certified: f.certified() };
}
