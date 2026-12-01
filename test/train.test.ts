import test from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/core/util.js';
import { accel, adhesion, curveResistance, davis, effort, fastest, flat, G, inertia, integrateUntil, limitAt, rk4, trackForce, TRAINS, type Profile, type TrainType } from '../src/train/train.js';
import { brakeSpeed, cruiseSpeed, dpCost, pareto, solveLambda, solveTime, specific, type Problem } from '../src/train/optimal.js';
import { aspect, intervene, jerkStop, onGrade, stopDistance, supervise } from '../src/signal/braking.js';
import { headway, runsFree, spacing, type Line, type System } from '../src/signal/headway.js';

const near = (a: number, b: number, tol: number, m = ''): void => assert.ok(Math.abs(a - b) <= tol, `${m} ${a} vs ${b}`);
const bare: TrainType = { ...TRAINS.local!, a: 0, b: 0, c: 0, force: 100e3, power: 1e12, adhesive: 1, mu: 10, rotating: 0, mass: 100e3, regen: 0, eff: 1 };
const L = TRAINS.local!;

test('constant force without resistance matches the closed forms', () => {
  const p = flat(1e5, 100);
  let x = 0, v = 0;
  for (let i = 0; i < 100; i++) [x, v] = rk4(bare, p, x, v, 0.5, () => 100e3);
  near(v, 50, 1e-9); near(x, 1250, 1e-8);
  const e = integrateUntil(bare, p, { t: 0, x: 0, v: 0 }, () => 100e3, (q) => q - 1000, 0.7);
  near(e.t, Math.sqrt(2000), 1e-9, 'event time'); near(e.v, Math.sqrt(2000), 1e-9);
});
test('coasting against quadratic resistance matches v(x) = v0 exp(-c x / M)', () => {
  const t = { ...bare, c: 20 };
  const e = integrateUntil(t, flat(1e5, 100), { t: 0, x: 0, v: 40 }, () => 0, (x) => x - 3000, 0.5);
  near(e.v, 40 * Math.exp((-20 * 3000) / inertia(t)), 1e-7);
});
test('work equals change of energy plus resistance along a hilly run', () => {
  const p: Profile = { length: 8000, grades: [{ at: 0, permille: 5 }, { at: 3000, permille: -7 }], curves: [{ at: 2000, radius: 500 }, { at: 2600, radius: 0 }], limits: [{ at: 0, v: 50 }] };
  let x = 0, v = 0, w = 0, r = 0;
  const dt = 0.05;
  while (x < 6000) {
    const f = effort(L, v), [nx, nv] = rk4(L, p, x, v, dt, (_x, vv) => effort(L, vv));
    const m = (v + nv) / 2, h = nx - x;
    w += ((f + effort(L, nv)) / 2) * h;
    r += (davis(L, m) + trackForce(L, p, (x + nx) / 2)) * h;
    x = nx; v = nv;
  }
  near((w - r) / (0.5 * inertia(L) * v * v), 1, 2e-4);
});
test('track force averages over the train, adhesion and curves behave', () => {
  const p: Profile = { length: 1000, grades: [{ at: 0, permille: 0 }, { at: 500, permille: 10 }], curves: [], limits: [{ at: 0, v: 30 }, { at: 400, v: 10 }, { at: 450, v: 30 }] };
  near(trackForce(L, p, 530), (L.mass * G * 0.01 * 30) / L.length, 1e-6);
  assert.equal(limitAt(L, p, 399), 30); assert.equal(limitAt(L, p, 401), 10);
  assert.equal(limitAt(L, p, 505), 10, 'the tail is still in the restriction'); assert.equal(limitAt(L, p, 512), 30);
  near(adhesion(L, 0), L.mu, 1e-12); assert.ok(adhesion(L, 30) < adhesion(L, 10));
  near(curveResistance(600), 650 / 545, 1e-12); assert.equal(curveResistance(0), 0);
  near(accel(bare, flat(100, 9), 0, 0, 5e4), 0.5, 1e-12);
});
test('fastest run respects limits and matches the analytic bang-bang run', () => {
  const t = { ...bare, service: 0.8, vmax: 100 };
  const r = fastest(t, flat(2000, 100), 0.5); // accelerate at 1, brake at 0.8, no limit reached
  const v = Math.sqrt((2 * 2000) / (1 / 1 + 1 / 0.8));
  near(r.time, v / 1 + v / 0.8, 0.5);
  const lim: Profile = { length: 4000, grades: [{ at: 0, permille: 0 }], curves: [], limits: [{ at: 0, v: 25 }, { at: 1500, v: 12 }, { at: 2000, v: 25 }] };
  for (const s of fastest(L, lim, 5).samples) assert.ok(s.v <= limitAt(L, lim, s.x) + 1e-6, `at ${s.x}`);
  assert.ok(!fastest({ ...TRAINS.freight!, force: 10e3 }, { ...flat(5000, 20), grades: [{ at: 0, permille: 20 }] }, 5).reached, 'stalls on the bank');
});
test('braking distances match closed forms and integration', () => {
  assert.equal(stopDistance(30, 0.9), 500);
  near(onGrade(0.8, -10), 0.8 - 0.0980665, 1e-12);
  const rng = new Rng(3);
  for (let k = 0; k < 60; k++) {
    const v0 = 1 + rng.next() * 50, b = 0.4 + rng.next(), j = 0.1 + rng.next(), g = rng.next() * 0.1;
    let v = v0, x = 0, t = 0;
    const dt = 1e-4;
    while (v > 0) { const a = Math.min(b, j * (t + dt / 2)) + g; x += v * dt - 0.5 * a * dt * dt; v -= a * dt; t += dt; }
    const c = jerkStop(v0, b, j, g);
    near(c.distance, x, 0.01 + 1e-4 * x); near(c.time, t, 0.002);
  }
  near(jerkStop(30, 0.8, 1e6).distance, stopDistance(30, 0.8), 0.01);
});
test('supervision curves are ordered, monotone, and sufficient to stop', () => {
  const s = { service: 0.7, emergency: 1, jerk: 0.5, tReact: 2, tBrake: 1, margin: 5 };
  let last = -1;
  for (let d = 0; d < 3000; d += 25) for (const g of [-12, 0, 8]) {
    const c = supervise(s, d, 0, g);
    assert.ok(c.permitted <= c.warning + 1e-9 && c.warning <= c.service + 1e-9 && c.service <= c.emergency + 1e-9);
    // From the service limit the jerk-limited brake must stop within d.
    if (c.service > 0) assert.ok(jerkStop(c.service, s.service, s.jerk, (G * g) / 1000).distance <= d + 1, `d ${d} g ${g}`);
    if (g === 0) { assert.ok(c.permitted >= last - 1e-9); last = c.permitted; }
  }
  assert.equal(intervene(supervise(s, 100, 0, 0), 60), 'emergency');
  assert.deepEqual([0, 1, 2, 3].map((k) => aspect(4, k)), ['red', 'yellow', 'double-yellow', 'green']);
  assert.deepEqual([0, 1, 2].map((k) => aspect(3, k)), ['red', 'yellow', 'green']);
  assert.deepEqual([0, 1].map((k) => aspect(2, k)), ['red', 'green']);
});
test('headway closed forms are exactly enough in a following simulation', () => {
  const l: Line = { v: 30, length: 200, block: 900, overlap: 180, brake: 0.7, sight: 8, setup: 4, reaction: 3, margin: 50 };
  for (const sys of ['three', 'four', 'cab', 'moving'] as System[]) for (const block of [500, 900, 1500]) {
    const q = { ...l, block };
    const h = headway(sys, q);
    assert.ok(runsFree(sys, q, h + 0.1), `${sys} ${block} at ${h.toFixed(1)}`);
    assert.ok(!runsFree(sys, q, h - 0.6), `${sys} ${block} just under ${h.toFixed(1)}`);
  }
  const two = { ...l, block: 2000 };
  assert.ok(runsFree('two', two, headway('two', two) + 0.1) && !runsFree('two', two, headway('two', two) - 0.6));
  assert.ok(spacing('moving', l) < spacing('cab', l) && spacing('cab', l) < spacing('three', l));
});

const hills: Profile = { ...flat(6000, 30), grades: [{ at: 0, permille: 0 }, { at: 2500, permille: 3 }, { at: 4000, permille: -2 }] };
test('optimal driving: level track satisfies the known switching conditions', () => {
  const p: Problem = { train: L, profile: flat(9000, 30), vmax: 30, rho: 0 };
  for (const lambda of [0.05, 0.2, 0.6]) {
    const o = solveLambda(p, lambda);
    assert.deepEqual(o.phases.map((f) => f.mode), ['power', 'cruise', 'coast', 'brake']);
    const V = cruiseSpeed(L, lambda);
    near(V * V * specific(L).dr(V), lambda, 1e-9);
    near(o.cruise, V, 1e-12);
    near(o.phases[2]!.v1, brakeSpeed(L, lambda, V), 0.03, 'braking begins at lambda V / (lambda + V r)');
  }
  const short = solveLambda({ ...p, profile: flat(3000, 30) }, 1);
  assert.deepEqual(short.phases.map((f) => f.mode), ['power', 'coast', 'brake']);
  near(short.phases[1]!.v1, brakeSpeed(L, 1, short.phases[0]!.v1), 0.03);
});
test('optimal driving: the extremal is never worse than dense dynamic programming, and close to it', () => {
  for (const profile of [flat(6000, 30), hills]) for (const rho of [0, 0.5]) for (const lambda of [0.1, 0.6, 4]) {
    const p: Problem = { train: L, profile, vmax: 30, rho };
    const o = solveLambda(p, lambda);
    assert.ok(!o.steep);
    near(o.residual, 0, 1e-3);
    const J = o.energy + lambda * o.time * inertia(L);
    const D = dpCost(p, lambda, 150, 500);
    assert.ok(J <= D * 1.001, `rho ${rho} lambda ${lambda}: ${J} against ${D}`);
    assert.ok(J >= D * 0.94, `rho ${rho} lambda ${lambda}: ${J} against ${D}`);
  }
});
test('optimal driving: refining the dynamic program converges towards the extremal', () => {
  const p: Problem = { train: L, profile: hills, vmax: 30, rho: 0 };
  const o = solveLambda(p, 0.6);
  const J = o.energy + 0.6 * o.time * inertia(L);
  const D = [[60, 150], [60, 400], [60, 1200]].map(([a, b]) => dpCost(p, 0.6, a, b));
  assert.ok(D[0]! > D[1]! && D[1]! > D[2]! && D[2]! >= J * 0.999);
  assert.ok(D[2]! - J < 0.5 * (D[0]! - J) && D[2]! < J * 1.01, D.map((d) => (d / J).toFixed(4)).join(' '));
});
test('optimal driving: perturbing the coasting point never helps', () => {
  // Same power, hold, coast, brake family with a shifted coasting start, evaluated independently.
  const p: Problem = { train: L, profile: flat(8000, 30), vmax: 30, rho: 0 };
  const lambda = 0.3;
  const o = solveLambda(p, lambda);
  const sp = specific(L);
  const evalAt = (xc: number, V: number): number => {
    let x = 0, v = 0.001, E = 0, T = 0;
    const h = 0.5;
    let w = 0;
    while (x < 8000 - 1e-9 && v >= 0) {
      const toEnd = 8000 - x;
      const brakeNow = v * v / 2 >= sumBrake(toEnd);
      const u = brakeNow ? -sp.brake : x >= xc ? 0 : v < V ? sp.power(v) : sp.r(v);
      if (u > 0) E += u * h;
      w = Math.max(1e-9, (v * v) / 2 + (u - sp.r(v)) * h);
      const n = Math.sqrt(2 * w);
      T += (2 * h) / (v + n);
      v = n; x += h;
    }
    return E + lambda * T;
  };
  const table = new Float64Array(8002);
  for (let i = 1; i < table.length; i++) { const v = Math.sqrt(2 * table[i - 1]!); table[i] = table[i - 1]! + sp.brake + sp.r(v); }
  const sumBrake = (d: number): number => table[Math.max(0, Math.round(d))]!;
  const xc = o.phases[2]!.x0;
  const J0 = evalAt(xc, o.cruise);
  for (const dx of [-900, -500, 500, 900]) assert.ok(evalAt(xc + dx, o.cruise) > J0, `shift ${dx}`);
  for (const dv of [-3, 3]) assert.ok(evalAt(xc, o.cruise + dv) > J0 * 0.9999, `speed ${dv}`);
});
test('optimal driving: time-energy front is monotone and convex, and a time can be asked for', () => {
  const p: Problem = { train: L, profile: hills, vmax: 30, rho: 0.3 };
  const f = pareto(p, 14, -3, 3);
  for (let i = 1; i < f.length; i++) { assert.ok(f[i]!.time < f[i - 1]!.time); assert.ok(f[i]!.energy > f[i - 1]!.energy); }
  for (let i = 1; i < f.length - 1; i++) {
    const s = (f[i]!.energy - f[i - 1]!.energy) / (f[i]!.time - f[i - 1]!.time), q = (f[i + 1]!.energy - f[i]!.energy) / (f[i + 1]!.time - f[i]!.time);
    assert.ok(q <= s + 1e-3 * Math.abs(s));
  }
  near(solveTime(p, 320).time, 320, 0.01);
  // Slope of the front is minus lambda times the inertia.
  const a = solveLambda(p, 0.5), b = solveLambda(p, 0.52);
  near(-(a.energy - b.energy) / (a.time - b.time) / inertia(L), 0.51, 0.02);
});
