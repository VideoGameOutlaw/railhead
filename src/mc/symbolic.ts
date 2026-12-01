/**
 * Symbolic model checker. Effects are constants, so images need no primed variables:
 *   image_e(S) = (exists W . S & guard) & W=c        preimage_e(T) = guard & T[W:=c]
 * Reachability is chained event by event, and every growth step is kept for trace rebuilding.
 */
import { Bdd } from './bdd.js';
import type { Expr, System } from './expr.js';
import { invariantViolation, type Ctl } from './ctl.js';
import type { CheckResult, TraceStep } from './explicit.js';

interface Ev { guard: number; q: Uint8Array; val: Int8Array; cube: number; name: string }

export class Symbolic {
  readonly b: Bdd;
  private index = new Map<string, number>();
  private ev: Ev[];
  reach = 0;
  private steps: { event: number; set: number }[] = [];
  private exprs = new Map<string, number>();
  init: number;

  constructor(readonly sys: System, limit?: number) {
    this.b = new Bdd(sys.vars.length, limit);
    sys.vars.forEach((v, i) => this.index.set(v, i));
    this.ev = sys.events.map((e) => {
      const q = new Uint8Array(sys.vars.length);
      const val = new Int8Array(sys.vars.length).fill(-1);
      for (const [v, x] of e.set) { const i = this.idx(v); q[i] = 1; val[i] = x ? 1 : 0; }
      return { guard: this.bdd(e.guard), q, val, cube: this.cube(val), name: e.name };
    });
    const val = new Int8Array(sys.vars.length);
    for (const v of sys.init) val[this.idx(v)] = 1;
    this.init = this.cube(val);
  }
  private idx(v: string): number {
    const i = this.index.get(v);
    if (i === undefined) throw new Error(`unknown variable ${v}`);
    return i;
  }
  private cube(val: Int8Array): number {
    let f = 1;
    for (let i = val.length - 1; i >= 0; i--) if (val[i]! >= 0) f = this.b.and(val[i] ? this.b.variable(i) : this.b.nvariable(i), f);
    return f;
  }
  bdd(x: Expr): number {
    switch (x.k) {
      case 'c': return x.v ? 1 : 0;
      case 'v': return this.b.variable(this.idx(x.n));
      case 'not': return this.b.not(this.bdd(x.x));
      case 'and': return x.xs.map((y) => this.bdd(y)).reduce((p, q) => this.b.and(p, q), 1);
      case 'or': return x.xs.map((y) => this.bdd(y)).reduce((p, q) => this.b.or(p, q), 0);
    }
  }
  image(s: number, e: number): number {
    const t = this.ev[e]!;
    const g = this.b.and(s, t.guard);
    return g === 0 ? 0 : this.b.and(this.b.exists(g, t.q), t.cube);
  }
  preimage(s: number, e: number): number {
    const t = this.ev[e]!;
    return this.b.and(t.guard, this.b.restrict(s, t.val));
  }
  /** Drops dead nodes, keeping everything this object refers to and the extra sets given. */
  private collect(extra: number[]): number[] {
    const labels = [...this.exprs];
    const roots = [this.init, this.reach, ...this.ev.flatMap((e) => [e.guard, e.cube]), ...labels.map(([, f]) => f), ...this.steps.map((q) => q.set), ...extra];
    const to = this.b.collect(roots);
    let i = 0;
    this.init = to[i++]!; this.reach = to[i++]!;
    for (const e of this.ev) { e.guard = to[i++]!; e.cube = to[i++]!; }
    for (const [n] of labels) this.exprs.set(n, to[i++]!);
    for (const q of this.steps) q.set = to[i++]!;
    this.deadSet = -1;
    return to.slice(i);
  }
  /**
   * Least fixpoint of reachability; stops early once `bad` is met. Returns the met states or 0.
   * The growth steps needed for a trace are kept only when asked for.
   */
  explore(bad = 0, keep = false): number {
    let r = this.init;
    this.reach = r;
    this.steps = keep ? [{ event: -1, set: r }] : [];
    const m0 = this.b.and(r, bad);
    if (m0) return m0;
    const E = this.ev.length;
    let quiet = 0;
    let due = Math.max(400_000, 4 * this.b.n);
    for (let e = 0; quiet < E; e = (e + 1) % E) {
      let grew = false;
      // Saturate one event while it keeps adding states.
      for (;;) {
        if (this.b.n > due) {
          const [r2, b2] = this.collect([r, bad]) as [number, number];
          r = r2; bad = b2;
          due = Math.max(400_000, 4 * this.b.n);
        }
        const n = this.b.or(r, this.image(r, e));
        if (n === r) break;
        grew = true;
        r = n;
        if (keep) this.steps.push({ event: e, set: r });
        const m = this.b.and(r, bad);
        if (m) { this.reach = r; return m; }
      }
      quiet = grew ? 0 : quiet + 1;
    }
    this.reach = r;
    return 0;
  }
  private point(a: Uint8Array): number { return this.cube(Int8Array.from(a)); }
  private names(a: Uint8Array): Set<string> { return new Set(this.sys.vars.filter((_, i) => a[i])); }
  /** Rebuilds a run from the start to a state in `target` (a subset of the last set explored). */
  trace(target: number): TraceStep[] {
    let a = this.b.pick(target)!;
    const out: TraceStep[] = [];
    for (;;) {
      let k = 0;
      while (!this.b.evaluate(this.steps[k]!.set, (i) => a[i] === 1)) k++;
      const e = this.steps[k]!.event;
      if (e < 0) { out.push({ event: 'start', state: this.names(a) }); return out.reverse(); }
      out.push({ event: this.ev[e]!.name, state: this.names(a) });
      a = this.b.pick(this.b.and(this.preimage(this.point(a), e), this.steps[k - 1]!.set))!;
    }
  }
  private label(n: string): number {
    let f = this.exprs.get(n);
    if (f === undefined) {
      const x = this.sys.labels.get(n) ?? (this.index.has(n) ? { k: 'v' as const, n } : undefined);
      if (!x) throw new Error(`unknown proposition ${n}`);
      f = this.bdd(x);
      this.exprs.set(n, f);
    }
    return f;
  }
  private ex(s: number): number {
    let out = this.b.and(s, this.dead());
    for (let e = 0; e < this.ev.length; e++) out = this.b.or(out, this.preimage(s, e));
    return this.b.and(out, this.reach);
  }
  private deadSet = -1;
  private dead(): number {
    if (this.deadSet < 0) {
      let g = 0;
      for (const e of this.ev) g = this.b.or(g, e.guard);
      this.deadSet = this.b.not(g);
    }
    return this.deadSet;
  }
  /** States of the reachable set satisfying f. */
  sat(f: Ctl): number {
    const b = this.b;
    switch (f.k) {
      case 'true': return this.reach;
      case 'atom': return b.and(this.label(f.n), this.reach);
      case 'not': return b.diff(this.reach, this.sat(f.x));
      case 'and': return b.and(this.sat(f.x), this.sat(f.y));
      case 'or': return b.or(this.sat(f.x), this.sat(f.y));
      case 'EX': return this.ex(this.sat(f.x));
      case 'EU': {
        const p = this.sat(f.x);
        let z = this.sat(f.y);
        let quiet = 0;
        const E = this.ev.length;
        for (let e = 0; quiet < E; e = (e + 1) % E) {
          const n = b.or(z, b.and(b.and(this.preimage(z, e), p), this.reach));
          quiet = n === z ? quiet + 1 : 0;
          z = n;
        }
        return z;
      }
      case 'EG': {
        let z = this.sat(f.x);
        for (;;) { const n = b.and(z, this.ex(z)); if (n === z) return z; z = n; }
      }
    }
  }
  private prop(f: Ctl): number {
    switch (f.k) {
      case 'true': return 1;
      case 'atom': return this.label(f.n);
      case 'not': return this.b.not(this.prop(f.x));
      case 'and': return this.b.and(this.prop(f.x), this.prop(f.y));
      case 'or': return this.b.or(this.prop(f.x), this.prop(f.y));
      default: throw new Error('not propositional');
    }
  }
  /** Decides several AG-of-propositional formulas with a single exploration. */
  invariants(fs: Ctl[]): boolean[] {
    this.explore();
    return fs.map((f) => {
      const bad = invariantViolation(f);
      if (!bad) throw new Error('not an invariant');
      return this.b.and(this.reach, this.prop(bad)) === 0;
    });
  }
  check(f: Ctl): CheckResult {
    const bad = invariantViolation(f);
    if (bad) {
      let m = this.explore(this.prop(bad));
      if (m) m = this.explore(this.prop(bad), true); // once more, keeping the steps
      const r: CheckResult = { holds: m === 0, states: this.b.count(this.reach), complete: true, transitions: 0 };
      if (m) r.trace = this.trace(m);
      return r;
    }
    this.explore();
    return { holds: this.b.and(this.sat(f), this.init) !== 0, states: this.b.count(this.reach), complete: true, transitions: 0 };
  }
}
