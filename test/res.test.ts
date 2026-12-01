import test from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/core/util.js';
import { circulate, Flow, type Trip } from '../src/res/mcf.js';
import { solveLp } from '../src/res/lp.js';
import { allDuties, bruteCrew, price, scheduleCrew, type Rules, type Task } from '../src/res/crew.js';
import { delayed, earliest, raptor, type Net, type Service } from '../src/res/routing.js';
import { classicYard, legal, movesFrom, play, solved, solveYard, startState, type Yard } from '../src/res/shunt.js';

test('min-cost flow equals enumeration of integer flows and certifies itself', () => {
  const rng = new Rng(2);
  for (let k = 0; k < 250; k++) {
    const arcs = Array.from({ length: 9 }, () => ({ u: rng.int(0, 4), v: rng.int(0, 4), cap: 1, cost: rng.int(0, 6) })).filter((a) => a.u !== a.v);
    const f = new Flow(5);
    const ids = arcs.map((a) => f.add(a.u, a.v, a.cap, a.cost));
    const r = f.run(0, 4);
    let bf = -1, bc = Infinity;
    const x = arcs.map(() => 0);
    const go = (i: number): void => {
      if (i === arcs.length) {
        const net = [0, 0, 0, 0, 0];
        arcs.forEach((a, j) => { net[a.u]! -= x[j]!; net[a.v]! += x[j]!; });
        if (net[1] !== 0 || net[2] !== 0 || net[3] !== 0) return;
        const c = arcs.reduce((s, a, j) => s + a.cost * x[j]!, 0);
        if (net[4]! > bf || (net[4] === bf && c < bc)) { bf = net[4]!; bc = c; }
        return;
      }
      for (x[i] = 0; x[i]! <= arcs[i]!.cap; x[i]!++) go(i + 1);
      x[i] = 0;
    };
    go(0);
    assert.equal(r.flow, bf); assert.equal(r.cost, bc);
    assert.equal(ids.reduce((s, id, j) => s + f.flow(id) * arcs[j]!.cost, 0), bc);
    assert.ok(f.certified());
  }
});
test('min-cost flow takes back a first choice when a second unit needs it', () => {
  const f = new Flow(4);
  f.add(0, 1, 1, 1); f.add(0, 2, 1, 10); f.add(1, 2, 1, 1); f.add(1, 3, 1, 10); f.add(2, 3, 1, 1);
  assert.deepEqual(f.run(0, 3), { flow: 2, cost: 22 });
  assert.ok(f.certified());
});
test('rolling stock: fewest vehicles and least empty running, against brute force', () => {
  const rng = new Rng(8);
  for (let k = 0; k < 60; k++) {
    const ts: Trip[] = Array.from({ length: 6 }, (_, i) => { const d = rng.int(0, 60); return { id: `${i}`, from: 'ABC'[rng.int(0, 2)]!, to: 'ABC'[rng.int(0, 2)]!, dep: d, arr: d + rng.int(5, 20) }; });
    const em = (a: string, b: string): number => 7 + (a.charCodeAt(0) % 3) + (b.charCodeAt(0) % 2);
    const c = circulate(ts, 3, em);
    let best = Infinity;
    const used = new Set<number>();
    const go = (i: number, cst: number): void => {
      if (i === 6) { best = Math.min(best, cst); return; }
      go(i + 1, cst);
      for (let j = 0; j < 6; j++) {
        if (used.has(j) || j === i) continue;
        const e = ts[i]!.to === ts[j]!.from ? 0 : em(ts[i]!.to, ts[j]!.from);
        if (ts[i]!.arr + 3 + e <= ts[j]!.dep) { used.add(j); go(i + 1, cst + e - 10000); used.delete(j); }
      }
    };
    go(0, 60000);
    assert.equal(c.cost, best);
    assert.equal(c.vehicles, Math.round(best / 10000));
    assert.deepEqual(c.rotations.flat().sort(), ts.map((t) => t.id).sort());
    assert.ok(c.certified);
  }
});
test('simplex: strong duality, dual feasibility, and the three outcomes', () => {
  const rng = new Rng(6);
  let opt = 0;
  for (let k = 0; k < 200; k++) {
    const m = rng.int(1, 4), n = rng.int(1, 5);
    const A = Array.from({ length: m }, () => Array.from({ length: n }, () => rng.int(-3, 6)));
    const b = Array.from({ length: m }, () => rng.int(-4, 8)), c = Array.from({ length: n }, () => rng.int(0, 9));
    const r = solveLp(c, A, b);
    assert.notEqual(r.status, 'unbounded');
    if (r.status !== 'optimal') continue;
    opt++;
    for (let i = 0; i < m; i++) { assert.ok(A[i]!.reduce((s, a, j) => s + a * r.x[j]!, 0) >= b[i]! - 1e-6); assert.ok(r.y[i]! >= -1e-7); }
    for (let j = 0; j < n; j++) assert.ok(A.reduce((s, row, i) => s + row[j]! * r.y[i]!, 0) <= c[j]! + 1e-6);
    assert.ok(Math.abs(r.y.reduce((s, y, i) => s + y * b[i]!, 0) - r.value) < 1e-6);
  }
  assert.ok(opt > 80);
  assert.equal(solveLp([-1], [[1]], [0]).status, 'unbounded');
  assert.equal(solveLp([1], [[0]], [1]).status, 'infeasible');
});
const rules: Rules = { maxSpread: 420, maxDriving: 240, maxStretch: 150, breakLen: 30, change: 5, fixed: 300, perMinute: 1 };
const randomTasks = (rng: Rng, n: number): Task[] => Array.from({ length: n }, (_, i) => { const s = rng.int(0, 400); return { id: `k${i}`, from: 'AB'[rng.int(0, 1)]!, to: 'AB'[rng.int(0, 1)]!, start: s, end: s + rng.int(20, 90) }; });
test('crew: pricing finds the most negative duty that enumeration finds', () => {
  const rng = new Rng(12);
  for (let k = 0; k < 400; k++) {
    const ts = Array.from({ length: 12 }, (_, i): Task => { const st = Math.floor(i / 2) * 60 + rng.int(0, 20); return { id: `${i}`, from: 'A', to: 'A', start: st, end: st + rng.int(10, 40) }; });
    const dual = ts.map(() => rng.int(0, 400));
    const tight = { ...rules, maxDriving: 130 + 10 * (k % 8), maxStretch: 90 + 10 * (k % 5), breakLen: 15 };
    const best = Math.min(...allDuties(ts, tight).map((d) => d.cost - d.tasks.reduce((s, t) => s + dual[t]!, 0)));
    const got = price(ts, tight, dual, 1)[0]?.reduced ?? 0;
    assert.ok(Math.abs(got - Math.min(0, best)) < 1e-9, `${got} ${best}`);
  }
});
test('crew: column generation against the exact cover of all legal duties', () => {
  const rng = new Rng(13);
  let proven = 0;
  for (let k = 0; k < 30; k++) {
    const ts = randomTasks(rng, 10);
    const b = bruteCrew(ts, rules), s = scheduleCrew(ts, rules);
    assert.ok(s.lp <= b + 1e-6 && s.cost >= b - 1e-6);
    // The final linear program is the full one: solve it over all duties.
    const all = allDuties(ts, rules);
    const full = solveLp(all.map((d) => d.cost), ts.map((_, i) => all.map((d) => (d.tasks.includes(i) ? 1 : 0))), ts.map(() => 1));
    assert.ok(Math.abs(full.value - s.lp) < 1e-5, `${full.value} ${s.lp}`);
    if (s.proven) { proven++; assert.equal(s.cost, b); }
    assert.deepEqual([...new Set(s.duties.flatMap((d) => d.tasks))].sort((x, y) => x - y), ts.map((_, i) => i));
  }
  assert.ok(proven >= 25);
  assert.deepEqual(scheduleCrew([{ id: 'long', from: 'A', to: 'B', start: 0, end: 500 }], rules).uncovered, ['long']);
});
function randomNet(rng: Rng): Net {
  const services: Service[] = [];
  for (let i = 0; i < 14; i++) {
    let t = rng.int(0, 100);
    const st = ['A', 'B', 'C', 'D', 'E', 'F'].filter(() => rng.next() < 0.6);
    if (rng.next() < 0.5) st.reverse();
    if (st.length < 2) continue;
    services.push({ id: `s${i}`, line: 'x', calls: st.map((s) => { const arr = t, dep = t + rng.int(0, 2); t = dep + rng.int(3, 12); return { stop: s, arr, dep }; }) });
  }
  return { services, change: (s) => (s === 'C' ? 6 : 3), walks: [{ a: 'B', b: 'E', time: rng.int(1, 5) }] };
}
test('journeys: the round-based search equals a label search for every number of services, with delays', () => {
  const rng = new Rng(14);
  let found = 0;
  for (let k = 0; k < 250; k++) {
    let n = randomNet(rng);
    if (k % 3 === 0) n = delayed(n, { s1: rng.int(1, 30), s2: 7 });
    const js = raptor(n, 'A', 'F', 5, 4);
    for (let r = 1; r <= 4; r++) assert.equal(Math.min(Infinity, ...js.filter((q) => q.transfers < r).map((q) => q.arrive)), earliest(n, 'A', 'F', 5, r), `#${k} rides ${r}`);
    for (let i = 1; i < js.length; i++) assert.ok(js[i]!.arrive < js[i - 1]!.arrive && js[i]!.transfers > js[i - 1]!.transfers);
    for (const j of js) { found++; for (let i = 1; i < j.legs.length; i++) assert.ok(j.legs[i]!.dep >= j.legs[i - 1]!.arr && j.legs[i]!.from === j.legs[i - 1]!.to); }
  }
  assert.ok(found > 100);
});
test('shunting: A* is as short as breadth-first search, and plans replay', () => {
  const rng = new Rng(15);
  for (let k = 0; k < 12; k++) {
    const pm = [0, 1, 2, 3, 4];
    for (let i = 4; i > 0; i--) { const j = rng.int(0, i); [pm[i], pm[j]] = [pm[j]!, pm[i]!]; }
    const w = pm.map((i) => 'ABCDE'[i]!);
    const y: Yard = { caps: [3, 2, 2], head: 2, start: [w.slice(0, 3), w.slice(3), []], goal: { siding: 0, order: ['A', 'B', 'C'] } };
    const a = solveYard(y), b = solveYard(y, 1e6, false);
    assert.equal(a?.moves.length, b?.moves.length);
    if (!a) continue;
    let s = startState(y);
    for (const m of a.moves) { assert.ok(legal(y, s, m)); s = play(s, m); assert.equal([...s.sidings.flat(), ...s.head].sort().join(''), 'ABCDE'); }
    assert.ok(solved(y, s));
    assert.ok(a.expanded <= b!.expanded);
  }
  assert.equal(solveYard(classicYard([0, 1, 2, 3, 4, 5, 6, 7]))!.moves.length, 0);
  const s = play(startState(classicYard([0, 1, 2, 3, 4, 5, 6, 7])), { kind: 'take', siding: 0, count: 2 });
  assert.deepEqual(s.head, ['E', 'D']);
  assert.ok(movesFrom(classicYard([0, 1, 2, 3, 4, 5, 6, 7]), s).every((m) => m.kind === 'set' || m.count === 1));
});
