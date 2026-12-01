/** Reduced ordered binary decision diagrams with a unique table and a shared operation cache. */
export class BddLimit extends Error {}

export class Bdd {
  static readonly F = 0;
  static readonly T = 1;
  private v: Int32Array;
  private lo: Int32Array;
  private hi: Int32Array;
  private table: Int32Array;
  n = 2;
  private cacheBits = 18;
  private ck: Float64Array;
  private ck2: Int32Array;
  private cr: Int32Array;

  constructor(readonly nvars: number, readonly limit = 6_000_000) {
    const cap = 1 << 14;
    this.v = new Int32Array(cap); this.lo = new Int32Array(cap); this.hi = new Int32Array(cap);
    this.v[0] = this.v[1] = nvars;
    this.table = new Int32Array(cap * 2).fill(-1);
    const c = 1 << this.cacheBits;
    this.ck = new Float64Array(c).fill(-1); this.ck2 = new Int32Array(c); this.cr = new Int32Array(c);
  }
  private mk(v: number, l: number, h: number): number {
    if (l === h) return l;
    let mask = this.table.length - 1;
    let i = hash3(v, l, h) & mask;
    for (;;) {
      const s = this.table[i]!;
      if (s < 0) break;
      if (this.v[s] === v && this.lo[s] === l && this.hi[s] === h) return s;
      i = (i + 1) & mask;
    }
    if (this.n >= this.limit) throw new BddLimit(`more than ${this.limit} decision nodes`);
    const id = this.n++;
    if (id >= this.v.length) {
      for (const k of ['v', 'lo', 'hi'] as const) { const b = new Int32Array(this[k].length * 2); b.set(this[k]); this[k] = b; }
    }
    this.v[id] = v; this.lo[id] = l; this.hi[id] = h;
    this.table[i] = id;
    if (this.n * 2 > this.table.length) {
      this.table = new Int32Array(this.table.length * 2).fill(-1);
      mask = this.table.length - 1;
      for (let s = 2; s < this.n; s++) {
        let j = hash3(this.v[s]!, this.lo[s]!, this.hi[s]!) & mask;
        while (this.table[j]! >= 0) j = (j + 1) & mask;
        this.table[j] = s;
      }
    }
    return id;
  }
  variable(i: number): number { return this.mk(i, 0, 1); }
  nvariable(i: number): number { return this.mk(i, 1, 0); }
  not(f: number): number { return this.ite(f, 0, 1); }
  and(f: number, g: number): number { return f < g ? this.ite(f, g, 0) : this.ite(g, f, 0); }
  or(f: number, g: number): number { return f < g ? this.ite(f, 1, g) : this.ite(g, 1, f); }
  diff(f: number, g: number): number { return this.ite(g, 0, f); }
  ite(f: number, g: number, h: number): number {
    if (f === 1) return g;
    if (f === 0) return h;
    if (g === h) return g;
    if (g === 1 && h === 0) return f;
    if (f === g) g = 1;
    if (f === h) h = 0;
    if (g === h) return g;
    if (g === 1 && h === 0) return f;
    const slot = hash3(f, g, h) & ((1 << this.cacheBits) - 1);
    const key = f * 8388608 + g;
    if (this.ck[slot] === key && this.ck2[slot] === h) return this.cr[slot]!;
    const top = Math.min(this.v[f]!, this.v[g]!, this.v[h]!);
    const l = this.ite(this.c0(f, top), this.c0(g, top), this.c0(h, top));
    const r = this.ite(this.c1(f, top), this.c1(g, top), this.c1(h, top));
    const out = this.mk(top, l, r);
    this.ck[slot] = key; this.ck2[slot] = h; this.cr[slot] = out;
    return out;
  }
  private c0(f: number, v: number): number { return this.v[f] === v ? this.lo[f]! : f; }
  private c1(f: number, v: number): number { return this.v[f] === v ? this.hi[f]! : f; }

  /**
   * Garbage collection: keeps what `roots` reach and renumbers. Children always have smaller numbers than their
   * parents, so one pass in order is enough. Returns the new numbers of the roots.
   */
  collect(roots: number[]): number[] {
    const live = new Uint8Array(this.n);
    live[0] = live[1] = 1;
    for (const r of roots) live[r] = 1;
    for (let i = this.n - 1; i >= 2; i--) if (live[i]) { live[this.lo[i]!] = 1; live[this.hi[i]!] = 1; }
    const to = new Int32Array(this.n);
    to[1] = 1;
    this.table.fill(-1);
    const mask = this.table.length - 1;
    let k = 2;
    for (let i = 2; i < this.n; i++) {
      if (!live[i]) continue;
      to[i] = k;
      this.v[k] = this.v[i]!; this.lo[k] = to[this.lo[i]!]!; this.hi[k] = to[this.hi[i]!]!;
      let j = hash3(this.v[k]!, this.lo[k]!, this.hi[k]!) & mask;
      while (this.table[j]! >= 0) j = (j + 1) & mask;
      this.table[j] = k++;
    }
    this.n = k;
    this.ck.fill(-1);
    return roots.map((r) => to[r]!);
  }
  /** Existential quantification over the variables marked in `q`. */
  exists(f: number, q: Uint8Array): number {
    let last = -1;
    for (let i = 0; i < q.length; i++) if (q[i]) last = i;
    const memo = new Map<number, number>();
    const go = (g: number): number => {
      if (this.v[g]! > last) return g;
      const m = memo.get(g);
      if (m !== undefined) return m;
      const l = go(this.lo[g]!);
      const r = q[this.v[g]!] && l === 1 ? 1 : go(this.hi[g]!);
      const out = q[this.v[g]!] ? this.or(l, r) : this.mk(this.v[g]!, l, r);
      memo.set(g, out);
      return out;
    };
    return go(f);
  }
  /** Cofactor: fixes variables; `val[i]` is -1 (free), 0 or 1. */
  restrict(f: number, val: Int8Array): number {
    let last = -1;
    for (let i = 0; i < val.length; i++) if (val[i]! >= 0) last = i;
    const memo = new Map<number, number>();
    const go = (g: number): number => {
      if (this.v[g]! > last) return g;
      const m = memo.get(g);
      if (m !== undefined) return m;
      const b = val[this.v[g]!]!;
      const out = b < 0 ? this.mk(this.v[g]!, go(this.lo[g]!), go(this.hi[g]!)) : go(b ? this.hi[g]! : this.lo[g]!);
      memo.set(g, out);
      return out;
    };
    return go(f);
  }
  /** Number of satisfying assignments over all variables. */
  count(f: number): number {
    const memo = new Map<number, number>();
    const go = (g: number): number => { // fraction of assignments
      if (g < 2) return g;
      let m = memo.get(g);
      if (m === undefined) { m = (go(this.lo[g]!) + go(this.hi[g]!)) / 2; memo.set(g, m); }
      return m;
    };
    return Math.round(go(f) * 2 ** this.nvars);
  }
  size(f: number): number {
    const seen = new Set<number>();
    const st = [f];
    while (st.length) { const g = st.pop()!; if (g < 2 || seen.has(g)) continue; seen.add(g); st.push(this.lo[g]!, this.hi[g]!); }
    return seen.size;
  }
  evaluate(f: number, bit: (i: number) => boolean): boolean {
    while (f >= 2) f = bit(this.v[f]!) ? this.hi[f]! : this.lo[f]!;
    return f === 1;
  }
  /** One satisfying assignment (unmentioned variables false), or undefined. */
  pick(f: number): Uint8Array | undefined {
    if (f === 0) return undefined;
    const out = new Uint8Array(this.nvars);
    while (f >= 2) {
      if (this.lo[f] !== 0) f = this.lo[f]!;
      else { out[this.v[f]!] = 1; f = this.hi[f]!; }
    }
    return out;
  }
}
function hash3(a: number, b: number, c: number): number {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  return (h ^ (h >>> 15)) >>> 0;
}
