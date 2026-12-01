import test from 'node:test';
import assert from 'node:assert/strict';
import { mod, Rng } from '../src/core/util.js';
import { cost, demoPesp, feasible, moduloSimplex, slack, solveExact, type Pesp } from '../src/tt/pesp.js';
import { apply, eventGraph, firstOrder, howard, karp, propagateDelays, recovery, simulateRate, zeros, EPS } from '../src/tt/maxplus.js';
import { compress, minHeadway, overlaps, stairway, timeAt } from '../src/tt/blocking.js';
import { exactPaths, lagrangian, platforming, type PathProblem, type Request, type Stay } from '../src/tt/paths.js';
import { exhaustiveAlt, fcfs, groupBound, pairCount, scheduleFaults, solveAlt, solveWithRoutes, type AltProblem, type Job, type Op } from '../src/tt/altgraph.js';
import { fastest, flat, TRAINS } from '../src/train/train.js';

function randomPesp(rng: Rng): Pesp {
  const T = rng.int(4, 7), n = rng.int(2, 5);
  return { n, T, acts: Array.from({ length: rng.int(2, 9) }, () => { const lo = rng.int(-3, T); return { from: rng.int(0, n - 1), to: rng.int(0, n - 1), lo, hi: lo + rng.int(0, T - 1), w: rng.int(0, 4) }; }) };
}
function enumerate(p: Pesp): number {
  let best = Infinity;
  const pi = new Array<number>(p.n).fill(0);
  for (let c = 0; c < p.T ** p.n; c++) {
    let q = c;
    for (let i = 0; i < p.n; i++) { pi[i] = q % p.T; q = Math.floor(q / p.T); }
    if (feasible(p, pi)) best = Math.min(best, cost(p, pi));
  }
  return best;
}
test('periodic timetables: exact search equals enumeration', () => {
  const rng = new Rng(11);
  let inf = 0;
  for (let k = 0; k < 250; k++) {
    const p = randomPesp(rng);
    const s = solveExact(p), e = enumerate(p);
    assert.equal(s?.cost ?? Infinity, e, `#${k}`);
    if (!s) { inf++; continue; }
    assert.ok(s.proven && feasible(p, s.pi));
    const m = moduloSimplex(p, s.pi.map((x) => mod(x + 1, p.T)), k);
    assert.ok(feasible(p, m.pi) && m.cost === e);
  }
  assert.ok(inf > 30 && inf < 220, 'both kinds occur');
});
test('modulo simplex improves a bad start and never ends below the optimum', () => {
  const rng = new Rng(5);
  let improved = 0, exact = 0, total = 0;
  for (let k = 0; k < 60; k++) {
    const p = randomPesp(rng);
    const s = solveExact(p);
    if (!s) continue;
    // A feasible but poor start: maximise instead.
    const worst = solveExact({ ...p, acts: p.acts.map((a) => ({ ...a, w: 0 })) })!;
    const m = moduloSimplex(p, worst.pi, k);
    assert.ok(feasible(p, m.pi) && m.cost >= s.cost);
    total++;
    if (m.cost < cost(p, worst.pi)) improved++;
    if (m.cost === s.cost) exact++;
  }
  assert.ok(improved > 5 && exact / total > 0.9, `${improved} ${exact}/${total}`);
});
test('metamorphic: shifting all events or reversing time keeps the optimum', () => {
  const rng = new Rng(21);
  for (let k = 0; k < 60; k++) {
    const p = randomPesp(rng);
    const s = solveExact(p);
    const rev = solveExact({ ...p, acts: p.acts.map((a) => ({ ...a, from: a.to, to: a.from })) });
    assert.equal(s?.cost, rev?.cost);
    if (s) { const q = s.pi.map((x) => mod(x + 3, p.T)); assert.equal(cost(p, q), s.cost); assert.deepEqual(p.acts.map((a) => slack(p, a, q)), p.acts.map((a) => slack(p, a, s.pi))); }
    const wide = solveExact({ ...p, acts: p.acts.map((a) => ({ ...a, hi: a.hi + 1 })) });
    if (s) assert.ok(wide && wide.cost <= s.cost, 'relaxing cannot cost more');
  }
});
test('max-plus: Karp, Howard and simulation give the same cycle time', () => {
  const rng = new Rng(9);
  for (let k = 0; k < 200; k++) {
    const n = rng.int(2, 7);
    const a = zeros(n);
    for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) if (rng.next() < 0.4) a[i]![j] = rng.int(1, 20); a[(i + 1) % n]![i] = rng.int(1, 20); }
    const h = howard(a);
    assert.ok(Math.abs(karp(a) - h.lambda) < 1e-9);
    assert.ok(Math.abs(simulateRate(a, 400, 5040) - h.lambda) < 1e-9);
    // The reported cycle really has that mean.
    let w = 0;
    h.cycle.forEach((i, c) => { w += a[i]![h.cycle[(c + 1) % h.cycle.length]!]!; });
    assert.ok(Math.abs(w / h.cycle.length - h.lambda) < 1e-9);
    const R = recovery(a, h.lambda + 1);
    for (let i = 0; i < n; i++) assert.ok(R[i]![i]! < 0, 'with slack every loop recovers');
  }
  assert.equal(karp(zeros(3)), EPS);
  assert.equal(howard(zeros(3)).lambda, EPS);
  // A known two-train example: 3+5 around one loop with one train = 8; with two tokens = 4.
  assert.equal(howard(firstOrder(2, [{ from: 0, to: 1, time: 3, tokens: 0 }, { from: 1, to: 0, time: 5, tokens: 1 }])).lambda, 8);
  assert.equal(howard(firstOrder(2, [{ from: 0, to: 1, time: 3, tokens: 0 }, { from: 1, to: 0, time: 5, tokens: 2 }])).lambda, 4);
  assert.deepEqual([...apply([Float64Array.of(1, EPS), Float64Array.of(2, 5)], [10, 3])], [11, 12]);
});
test('delays: none without primary delays, more with less slack, settled when slack exists', () => {
  const p = demoPesp(30);
  const s = moduloSimplex(p, solveExact(p, 3000)!.pi, 1);
  const acts = p.acts.filter((a) => a.hi - a.lo < p.T - 1);
  assert.ok(howard(firstOrder(p.n, eventGraph(p.T, s.pi, acts))).lambda <= p.T + 1e-9);
  assert.equal(propagateDelays(p.T, s.pi, acts, 0, 5, 20, 6, 1).meanTotal, 0);
  const tight = propagateDelays(p.T, s.pi, acts, 0.2, 3, 300, 8, 2).meanTotal;
  const loose = propagateDelays(p.T, s.pi, acts.map((a) => ({ ...a, lo: a.lo - 1 })), 0.2, 3, 300, 8, 2).meanTotal;
  assert.ok(loose < tight);
});
const blocks = [0, 1, 2, 3].map((i) => ({ id: `B${i}`, x0: i * 1000, x1: (i + 1) * 1000 }));
test('blocking times: hand-computed stairway for constant speed', () => {
  const run = { time: 200, energy: 0, traction: 0, regen: 0, reached: true, samples: [{ t: 0, x: 0, v: 20, e: 0, mode: '' }, { t: 200, x: 4000, v: 20, e: 0, mode: '' }] };
  const s = stairway(run, 100, blocks, { setup: 4, sight: 6, release: 3, approachBlocks: 1 });
  // Section 2: approach from 1000 (50 s), so from 50-10=40 to head at 3000 (150) + 100 m (5) + 3.
  assert.deepEqual([s[2]!.from, s[2]!.enter, s[2]!.leave, s[2]!.to], [40, 100, 155, 158]);
  assert.equal(minHeadway(s, s), 118);
  assert.deepEqual(overlaps(s, 0, s, 118), []);
  assert.ok(overlaps(s, 0, s, 117).length > 0);
  const c = compress([s, s, s], 3600);
  assert.deepEqual(c.starts, [0, 118, 236]);
  assert.ok(Math.abs(c.share - 354 / 3600) < 1e-12);
  assert.equal(timeAt(run, 500), 25);
});
test('blocking times: headway of mixed trains is exactly the first clash-free start', () => {
  const p = flat(4000, 30);
  const mk = (id: string) => stairway(fastest(TRAINS[id]!, p, 10, 15, 15), TRAINS[id]!.length, blocks, { setup: 4, sight: 6, release: 3, approachBlocks: 2 });
  for (const a of ['local', 'express', 'freight']) for (const b of ['local', 'express', 'freight']) {
    const A = mk(a), B = mk(b), h = minHeadway(A, B);
    assert.deepEqual(overlaps(A, 0, B, h + 1e-6), []);
    assert.ok(overlaps(A, 0, B, h - 1).length > 0);
  }
});
test('train paths: Lagrangian bound above and plan below the exact optimum', () => {
  const rng = new Rng(3);
  let gap = 0;
  for (let k = 0; k < 30; k++) {
    const requests: Request[] = Array.from({ length: 4 }, (_, i) => ({ id: `t${i}`, stations: rng.next() < 0.5 ? [0, 1, 2] : [2, 1, 0], run: [rng.int(3, 5), rng.int(3, 5)], dwell: [1], maxDwell: 4, dep: rng.int(0, 10), maxShift: 4, value: 30, shiftCost: 2, dwellCost: 1, clear: 1 }));
    const p: PathProblem = { horizon: 40, sections: 2, requests };
    const e = exactPaths(p), l = lagrangian(p, 200);
    assert.ok(l.bound >= e - 1e-6 && l.value <= e + 1e-6, `${l.bound} ${e} ${l.value}`);
    const used = new Set<number>();
    for (const q of l.paths) for (const u of q?.uses ?? []) { assert.ok(!used.has(u), 'capacity'); used.add(u); }
    gap += (l.bound - l.value) / e / 30;
  }
  assert.ok(gap < 0.25, `mean gap ${gap}`);
});
test('platforming equals brute force', () => {
  const rng = new Rng(4);
  for (let k = 0; k < 80; k++) {
    const P = rng.int(2, 3);
    const stays: Stay[] = Array.from({ length: 6 }, (_, i) => { const arr = rng.int(0, 40); return { id: `${i}`, arr, dep: arr + rng.int(3, 12), cost: Array.from({ length: P }, () => (rng.next() < 0.15 ? Infinity : rng.int(0, 9))) }; });
    let best = Infinity;
    for (let m = 0; m < P ** 6; m++) {
      const pl = Array.from({ length: 6 }, (_, i) => Math.floor(m / P ** i) % P);
      const c = pl.reduce((s, q, i) => s + stays[i]!.cost[q]!, 0);
      if (c < best && pl.every((q, i) => pl.every((r, j) => j <= i || q !== r || stays[i]!.dep + 2 <= stays[j]!.arr || stays[j]!.dep + 2 <= stays[i]!.arr))) best = c;
    }
    assert.equal(platforming(stays, P, 2)?.cost ?? Infinity, best);
  }
});
function randomAlt(rng: Rng, objective: 'max' | 'sum'): AltProblem {
  const jobs: Job[] = Array.from({ length: rng.int(2, 4) }, (_, j) => {
    const ops: Op[] = Array.from({ length: rng.int(2, 3) }, (_, o) => ({ id: `j${j}o${o}`, resources: rng.next() < 0.2 ? [`r${rng.int(0, 3)}`, `r${rng.int(0, 3)}`] : [`r${rng.int(0, 3)}`], run: rng.int(2, 9), clear: rng.int(0, 3), release: o === 0 ? rng.int(0, 15) : 0 }));
    ops.push({ id: `j${j}x`, resources: [], run: 0, clear: 0, release: 0, due: rng.int(0, 20), weight: rng.int(1, 3) });
    return { id: `j${j}`, ops };
  });
  return { jobs, objective };
}
test('rescheduling: branch and bound equals exhaustive order enumeration', () => {
  const rng = new Rng(17);
  let n = 0, better = 0;
  for (let k = 0; n < 150; k++) {
    const p = randomAlt(rng, k % 2 ? 'max' : 'sum');
    if (pairCount(p) > 11) continue;
    n++;
    const e = exhaustiveAlt(p), s = solveAlt(p);
    assert.ok(s === undefined ? e === Infinity : Math.abs(s.value - e) < 1e-6, `#${k} ${s?.value} ${e}`);
    if (!s) continue;
    assert.ok(s.proven && s.bound === s.value);
    assert.deepEqual(scheduleFaults(p, s.start), []);
    const f = fcfs(p);
    if (f) { assert.deepEqual(scheduleFaults(p, f.start), []); assert.ok(f.value >= e - 1e-6); if (f.value > e + 1e-6) better++; }
    // Metamorphic: a later clock changes nothing; a stopped search still reports a valid bound.
    const q: AltProblem = { ...p, jobs: p.jobs.map((j) => ({ ...j, ops: j.ops.map((o) => ({ ...o, release: o.release + 100, ...(o.due === undefined ? {} : { due: o.due + 100 }) })) })) };
    assert.ok(Math.abs(solveAlt(q)!.value - e) < 1e-6);
    assert.ok(groupBound(p) <= e + 1e-6, 'bound from groups of trains');
    const cut = solveAlt(p, 2);
    if (cut) assert.ok(cut.bound <= e + 1e-6 && cut.value >= e - 1e-6);
  }
  assert.ok(better > 10, 'the optimum beats first come, first served often enough to matter');
});
test('rescheduling: trains already inside go first, and opposite directions of a block exclude each other', () => {
  const op = (id: string, resources: string[], run: number, extra: Partial<Op> = {}): Op => ({ id, resources, run, clear: 0, release: 0, ...extra });
  const p: AltProblem = { objective: 'sum', jobs: [
    { id: 'A', ops: [op('A1', ['s'], 100, { started: true }), op('A2', [], 0)] },
    { id: 'B', ops: [op('B1', ['s'], 1), op('B2', [], 0, { due: 0, weight: 100 })] }] };
  const s = solveAlt(p)!;
  assert.equal(s.start[1]![0], 100);
  const d = (x: string, y: string): number => solveAlt({ objective: 'sum', jobs: [
    { id: 'A', ops: [op('A1', [x], 10), op('A2', [], 0, { due: 0 })] }, { id: 'B', ops: [op('B1', [y], 10), op('B2', [], 0, { due: 0 })] }] })!.value;
  assert.equal(d('dir:K:up', 'dir:K:up'), 20);
  assert.equal(d('dir:K:up', 'dir:K:down'), 30);
});
test('rerouting finds the free platform', () => {
  const job = (id: string, r: string): Job => ({ id, ops: [{ id: `${id}1`, resources: [r], run: 50, clear: 0, release: 0 }, { id: `${id}2`, resources: [], run: 0, clear: 0, release: 0, due: 50 }] });
  const r = solveWithRoutes([[job('A', 'p1'), job('A', 'p2')], [job('B', 'p1'), job('B', 'p2')]], 'sum')!;
  assert.equal(r.solution.value, 0);
  assert.notEqual(r.choice[0], r.choice[1]);
});
