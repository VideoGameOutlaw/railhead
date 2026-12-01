/** Deterministic 32-bit generator (mulberry32). */
export class Rng {
  private s: number;
  constructor(seed: number) { this.s = seed >>> 0; }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(lo: number, hi: number): number { return lo + Math.floor(this.next() * (hi - lo + 1)); }
  pick<T>(xs: readonly T[]): T { return xs[Math.floor(this.next() * xs.length)]!; }
  exp(mean: number): number { return -mean * Math.log(1 - this.next()); }
}

/** Binary min-heap on numeric keys, ties broken by insertion order so runs are deterministic. */
export class Heap<T> {
  private a: { k: number; s: number; v: T }[] = [];
  private n = 0;
  get size(): number { return this.a.length; }
  push(k: number, v: T): void {
    const a = this.a;
    const e = { k, s: this.n++, v };
    let i = a.length;
    a.push(e);
    while (i > 0) {
      const p = (i - 1) >> 1;
      const q = a[p]!;
      if (q.k < e.k || (q.k === e.k && q.s < e.s)) break;
      a[i] = q; i = p;
    }
    a[i] = e;
  }
  pop(): { key: number; value: T } | undefined {
    const a = this.a;
    if (a.length === 0) return undefined;
    const top = a[0]!;
    const e = a.pop()!;
    if (a.length > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= a.length) break;
        const r = c + 1;
        if (r < a.length && less(a[r]!, a[c]!)) c = r;
        if (!less(a[c]!, e)) break;
        a[i] = a[c]!; i = c;
      }
      a[i] = e;
    }
    return { key: top.k, value: top.v };
  }
}
function less(x: { k: number; s: number }, y: { k: number; s: number }): boolean {
  return x.k < y.k || (x.k === y.k && x.s < y.s);
}

export function mod(x: number, m: number): number { return ((x % m) + m) % m; }

export function hms(t: number): string {
  const s = Math.round(t);
  const p = (n: number): string => String(n).padStart(2, '0');
  const neg = s < 0 ? '-' : '';
  const a = Math.abs(s);
  return `${neg}${p(Math.floor(a / 3600))}:${p(Math.floor(a / 60) % 60)}:${p(a % 60)}`;
}
