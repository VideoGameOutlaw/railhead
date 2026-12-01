/** Blocking-time theory: stairways, minimum headways, compression and occupancy. */
import type { Run } from '../train/train.js';

export interface BlockSection { id: string; x0: number; x1: number }
export interface Stair { id: string; from: number; to: number; enter: number; leave: number }
export interface BlockingParams { setup: number; sight: number; release: number; approachBlocks: number }

/** Time at which the head passes x, interpolating the run. */
export function timeAt(run: Run, x: number): number {
  const s = run.samples;
  if (x <= s[0]!.x) return s[0]!.t;
  let lo = 0, hi = s.length - 1;
  if (x >= s[hi]!.x) return s[hi]!.t + (s[hi]!.v > 0.1 ? (x - s[hi]!.x) / s[hi]!.v : 0);
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m]!.x <= x) lo = m; else hi = m; }
  const a = s[lo]!, b = s[hi]!;
  return a.t + ((b.t - a.t) * (x - a.x)) / Math.max(1e-9, b.x - a.x);
}
/** Blocking time of every section: setup, sighting, approach, running, clearing and release. */
export function stairway(run: Run, length: number, blocks: BlockSection[], p: BlockingParams): Stair[] {
  return blocks.map((b, i) => {
    const ahead = blocks[Math.max(0, i - p.approachBlocks)]!.x0;
    const enter = timeAt(run, b.x0), leave = timeAt(run, b.x1 + length);
    return { id: b.id, enter, leave, from: (i === 0 ? enter : timeAt(run, ahead)) - p.sight - p.setup, to: leave + p.release };
  });
}
/** Least time that train 2 must start after train 1. */
export function minHeadway(one: Stair[], two: Stair[]): number {
  const m = new Map(one.map((s) => [s.id, s]));
  let h = 0;
  for (const s of two) { const o = m.get(s.id); if (o) h = Math.max(h, o.to - s.from); }
  return h;
}
export function overlaps(a: Stair[], ta: number, b: Stair[], tb: number): string[] {
  const m = new Map(a.map((s) => [s.id, s]));
  return b.filter((s) => { const o = m.get(s.id); return o && s.from + tb < o.to + ta - 1e-9 && o.from + ta < s.to + tb - 1e-9; }).map((s) => s.id);
}
/** Compression: push each train as early as all earlier ones allow, keeping the order. */
export function compress(seq: Stair[][], windowSeconds: number): { starts: number[]; occupied: number; share: number } {
  const starts: number[] = [];
  seq.forEach((s, i) => {
    let t = i === 0 ? 0 : -Infinity;
    for (let j = 0; j < i; j++) { const shared = s.some((q) => seq[j]!.some((r) => r.id === q.id)); t = Math.max(t, starts[j]! + (shared ? minHeadway(seq[j]!, s) : 0)); }
    starts.push(t);
  });
  // The window closes when the first train could run again behind all of them.
  let end = 0;
  if (seq.length) for (let j = 0; j < seq.length; j++) end = Math.max(end, starts[j]! + minHeadway(seq[j]!, seq[0]!));
  return { starts, occupied: end, share: end / windowSeconds };
}
