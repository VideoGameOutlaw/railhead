/** Explicit-state model checker: states are bit vectors in a flat pool with open addressing. */
import type { Expr, System } from './expr.js';
import { invariantViolation, propositional, type Ctl } from './ctl.js';

export interface TraceStep { event: string; state: Set<string> }
export interface CheckResult { holds: boolean; states: number; trace?: TraceStep[]; complete: boolean; transitions: number }

type Pred = (p: Uint32Array, o: number) => boolean;

export class Explicit {
  readonly W: number;
  private index = new Map<string, number>();
  private guards: Pred[];
  private masks: { word: number; clear: number; set: number }[][];
  private pool: Uint32Array;
  private table: Int32Array;
  private parent: Int32Array;
  private via: Int32Array;
  n = 0;
  transitions = 0;
  complete = false;
  private labels = new Map<string, Pred>();
  private predStart: Int32Array | undefined;
  private pred: Int32Array | undefined;

  constructor(readonly sys: System, readonly maxStates = 2_000_000) {
    sys.vars.forEach((v, i) => this.index.set(v, i));
    this.W = Math.max(1, Math.ceil(sys.vars.length / 32));
    this.guards = sys.events.map((e) => this.compile(e.guard));
    this.masks = sys.events.map((e) => {
      const m = new Map<number, { word: number; clear: number; set: number }>();
      for (const [v, b] of e.set) {
        const i = this.idx(v);
        const w = i >> 5;
        let q = m.get(w);
        if (!q) { q = { word: w, clear: 0, set: 0 }; m.set(w, q); }
        q.clear |= 1 << (i & 31);
        if (b) q.set |= 1 << (i & 31);
      }
      return [...m.values()];
    });
    this.pool = new Uint32Array(this.W * 1024);
    this.parent = new Int32Array(1024);
    this.via = new Int32Array(1024);
    this.table = new Int32Array(4096).fill(-1);
  }
  private idx(v: string): number {
    const i = this.index.get(v);
    if (i === undefined) throw new Error(`unknown variable ${v}`);
    return i;
  }
  /** Compiles an expression to a predicate on a packed state. */
  compile(x: Expr): Pred {
    const js = (e: Expr): string => {
      switch (e.k) {
        case 'c': return e.v ? 'true' : 'false';
        case 'v': { const i = this.idx(e.n); return `((p[o+${i >> 5}]&${1 << (i & 31)})!==0)`; }
        case 'not': return `!${js(e.x)}`;
        case 'and': return `(${e.xs.map(js).join('&&')})`;
        case 'or': return `(${e.xs.map(js).join('||')})`;
      }
    };
    return new Function('p', 'o', `return ${js(x)};`) as Pred;
  }
  private hash(p: Uint32Array, o: number): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < this.W; i++) { h = Math.imul(h ^ p[o + i]!, 0x9e3779b1); h ^= h >>> 15; }
    return h >>> 0;
  }
  /** Inserts the state at p[o..]; returns its id, with fresh ids equal to the old count. */
  private add(p: Uint32Array, o: number, parent: number, via: number): number {
    let mask = this.table.length - 1;
    let h = this.hash(p, o) & mask;
    const W = this.W;
    for (;;) {
      const s = this.table[h]!;
      if (s < 0) break;
      let eq = true;
      for (let i = 0; i < W; i++) if (this.pool[s * W + i] !== p[o + i]) { eq = false; break; }
      if (eq) return s;
      h = (h + 1) & mask;
    }
    const id = this.n++;
    if ((id + 1) * W > this.pool.length) this.pool = grow(this.pool, Uint32Array);
    if (id >= this.parent.length) { this.parent = grow(this.parent, Int32Array); this.via = grow(this.via, Int32Array); }
    for (let i = 0; i < W; i++) this.pool[id * W + i] = p[o + i]!;
    this.parent[id] = parent; this.via[id] = via;
    this.table[h] = id;
    if (this.n * 2 > this.table.length) {
      this.table = new Int32Array(this.table.length * 2).fill(-1);
      mask = this.table.length - 1;
      for (let s = 0; s < this.n; s++) {
        let g = this.hash(this.pool, s * W) & mask;
        while (this.table[g]! >= 0) g = (g + 1) & mask;
        this.table[g] = s;
      }
    }
    return id;
  }
  private start(): void {
    this.n = 0; this.transitions = 0;
    this.table.fill(-1);
    const s = new Uint32Array(this.W);
    for (const v of this.sys.init) { const i = this.idx(v); s[i >> 5]! |= 1 << (i & 31); }
    this.add(s, 0, -1, -1);
  }
  /** Breadth-first search; stops at the first state satisfying `bad`. Returns that state or -1. */
  explore(bad?: Pred, edges?: (from: number, to: number) => void): number {
    this.start();
    this.complete = false;
    const W = this.W;
    const t = new Uint32Array(W);
    if (bad?.(this.pool, 0)) return 0;
    for (let s = 0; s < this.n; s++) {
      if (this.n > this.maxStates) return -1;
      let any = false;
      for (let e = 0; e < this.guards.length; e++) {
        if (!this.guards[e]!(this.pool, s * W)) continue;
        any = true;
        this.transitions++;
        for (let i = 0; i < W; i++) t[i] = this.pool[s * W + i]!;
        for (const m of this.masks[e]!) t[m.word] = (t[m.word]! & ~m.clear) | m.set;
        const before = this.n;
        const q = this.add(t, 0, s, e);
        edges?.(s, q);
        if (q === before && bad?.(this.pool, q * W)) return q;
      }
      if (!any) edges?.(s, s);
    }
    this.complete = true;
    return -1;
  }
  stateSet(s: number): Set<string> {
    const out = new Set<string>();
    this.sys.vars.forEach((v, i) => { if (this.pool[s * this.W + (i >> 5)]! & (1 << (i & 31))) out.add(v); });
    return out;
  }
  trace(s: number): TraceStep[] {
    const out: TraceStep[] = [];
    for (let q = s; q >= 0; q = this.parent[q]!) out.push({ event: this.via[q]! < 0 ? 'start' : this.sys.events[this.via[q]!]!.name, state: this.stateSet(q) });
    return out.reverse();
  }
  private label(n: string): Pred {
    let p = this.labels.get(n);
    if (!p) {
      const x = this.sys.labels.get(n) ?? (this.index.has(n) ? { k: 'v' as const, n } : undefined);
      if (!x) throw new Error(`unknown proposition ${n}`);
      p = this.compile(x);
      this.labels.set(n, p);
    }
    return p;
  }
  private prop(f: Ctl): Pred {
    switch (f.k) {
      case 'true': return () => true;
      case 'atom': return this.label(f.n);
      case 'not': { const x = this.prop(f.x); return (p, o) => !x(p, o); }
      case 'and': { const x = this.prop(f.x), y = this.prop(f.y); return (p, o) => x(p, o) && y(p, o); }
      case 'or': { const x = this.prop(f.x), y = this.prop(f.y); return (p, o) => x(p, o) || y(p, o); }
      default: throw new Error('not propositional');
    }
  }
  /** Decides several AG-of-propositional formulas with a single exploration; undefined when the state limit stopped it. */
  invariants(fs: Ctl[]): boolean[] | undefined {
    const bad = fs.map((f) => {
      const b = invariantViolation(f);
      if (!b) throw new Error('not an invariant');
      return this.prop(b);
    });
    this.explore();
    if (!this.complete) return undefined;
    return bad.map((p) => { for (let s = 0; s < this.n; s++) if (p(this.pool, s * this.W)) return false; return true; });
  }
  check(f: Ctl): CheckResult {
    const bad = invariantViolation(f);
    if (bad) {
      const s = this.explore(this.prop(bad));
      const r: CheckResult = { holds: s < 0 && this.complete, states: this.n, complete: s >= 0 || this.complete, transitions: this.transitions };
      if (s >= 0) r.trace = this.trace(s);
      return r;
    }
    this.buildGraph();
    if (!this.complete) return { holds: false, states: this.n, complete: false, transitions: this.transitions };
    const set = this.sat(f);
    return { holds: set[0] === 1, states: this.n, complete: true, transitions: this.transitions };
  }
  private buildGraph(): void {
    let from = new Int32Array(1 << 16);
    let m = 0;
    let to = new Int32Array(1 << 16);
    this.explore(undefined, (a, b) => {
      if (m >= from.length) { from = grow(from, Int32Array) as Int32Array<ArrayBuffer>; to = grow(to, Int32Array) as Int32Array<ArrayBuffer>; }
      from[m] = a; to[m++] = b;
    });
    // Compressed predecessor lists.
    const st = new Int32Array(this.n + 1);
    for (let i = 0; i < m; i++) st[to[i]! + 1]!++;
    for (let i = 0; i < this.n; i++) st[i + 1]! += st[i]!;
    const pr = new Int32Array(m);
    const fill = st.slice();
    for (let i = 0; i < m; i++) pr[fill[to[i]!]!++] = from[i]!;
    this.predStart = st; this.pred = pr;
  }
  private preds(s: number, f: (q: number) => void): void {
    for (let i = this.predStart![s]!; i < this.predStart![s + 1]!; i++) f(this.pred![i]!);
  }
  private sat(f: Ctl): Uint8Array {
    const n = this.n;
    const out = new Uint8Array(n);
    if (propositional(f)) {
      const p = this.prop(f);
      for (let s = 0; s < n; s++) out[s] = p(this.pool, s * this.W) ? 1 : 0;
      return out;
    }
    switch (f.k) {
      case 'not': { const x = this.sat(f.x); for (let s = 0; s < n; s++) out[s] = x[s] ? 0 : 1; return out; }
      case 'and': { const x = this.sat(f.x), y = this.sat(f.y); for (let s = 0; s < n; s++) out[s] = x[s]! & y[s]!; return out; }
      case 'or': { const x = this.sat(f.x), y = this.sat(f.y); for (let s = 0; s < n; s++) out[s] = x[s]! | y[s]!; return out; }
      case 'EX': { const x = this.sat(f.x); for (let s = 0; s < n; s++) if (x[s]) this.preds(s, (q) => { out[q] = 1; }); return out; }
      case 'EU': {
        const x = this.sat(f.x), y = this.sat(f.y);
        const st: number[] = [];
        for (let s = 0; s < n; s++) if (y[s]) { out[s] = 1; st.push(s); }
        while (st.length) this.preds(st.pop()!, (q) => { if (!out[q] && x[q]) { out[q] = 1; st.push(q); } });
        return out;
      }
      case 'EG': {
        // Remove states with no successor left inside the set.
        const x = this.sat(f.x);
        const deg = new Int32Array(n);
        for (let s = 0; s < n; s++) if (x[s]) this.preds(s, (q) => { deg[q]!++; });
        const st: number[] = [];
        for (let s = 0; s < n; s++) { out[s] = x[s]!; if (x[s] && deg[s] === 0) st.push(s); }
        for (const s of st) out[s] = 0;
        while (st.length) this.preds(st.pop()!, (q) => { if (out[q] && --deg[q]! === 0) { out[q] = 0; st.push(q); } });
        return out;
      }
      default: return out;
    }
  }
  /** Calls f for every reachable state after a complete exploration. */
  forEachState(f: (get: (v: string) => boolean) => void): void {
    for (let s = 0; s < this.n; s++) f((v) => { const i = this.idx(v); return (this.pool[s * this.W + (i >> 5)]! & (1 << (i & 31))) !== 0; });
  }
}
function grow<A extends Uint32Array | Int32Array>(a: A, C: new (n: number) => A): A {
  const b = new C(a.length * 2);
  b.set(a as never);
  return b;
}
