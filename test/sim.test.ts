import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from '../src/net/dsl.js';
import { generate } from '../src/net/generate.js';
import { controlTable } from '../src/ixl/routes.js';
import { dispatch, parseTimetable, pathOptions, type Timetable, type TrainSpec } from '../src/sim/plan.js';
import { crossing, Simulation, type SimOptions } from '../src/sim/sim.js';
import { Monitor, type Seen } from '../src/sim/monitor.js';
import { fastest, flat, TRAINS } from '../src/train/train.js';
import type { Network } from '../src/net/model.js';

const line = (s: string): { net: Network; table: ReturnType<typeof controlTable> } => { const net = compile(s).net; return { net, table: controlTable(net) }; };
const PLAIN = 'track A length 2000 speed 72\ntrack B length 3000 speed 72\ntrack C length 2000 speed 72\nchain A B C\nboundary A.a W\nboundary C.b E\nsignal S on A up\nsignal T on B up';
const loop = line(readFileSync('examples/sedgewick-loop.rail', 'utf8'));
const loopTt = parseTimetable(JSON.parse(readFileSync('examples/sedgewick-timetable.json', 'utf8')), loop.net);

function make(w: ReturnType<typeof line>, tt: Timetable, o: SimOptions = {}, limit = 150): Simulation {
  const d = dispatch(w.net, w.table, tt, { limit });
  return new Simulation(w.net, w.table, d.plans, d.solution.order, o);
}
const one = (extra: Partial<TrainSpec> = {}): Timetable => ({ trains: [{ id: 'X', type: 'local', from: 'W', to: 'E', enter: 0, stops: [], ...extra }] });

test('a single train at line speed takes exactly the analytic time', () => {
  for (const signalling of ['cab', 'lineside'] as const) {
    const s = make(line(PLAIN), one(), { signalling });
    assert.ok(s.run(3600));
    const t = s.trains[0]!;
    // Enters and is gone when the tail clears 7000 m at 20 m/s, with at most two steps of rounding.
    assert.ok(Math.abs(t.doneAt - t.enteredAt - (7000 + TRAINS.local!.length) / 20) <= 1.5, `${t.doneAt - t.enteredAt}`);
    assert.deepEqual(s.monitor.breaches, []);
  }
});
test('crossing times solve the motion equation', () => {
  for (const [v, a, d] of [[10, 0.5, 100], [20, -0.5, 120], [15, 0, 60], [0, 1, 8]] as const) { const t = crossing(v, a, d); assert.ok(Math.abs(v * t + (a * t * t) / 2 - d) < 1e-9); }
});
test('a stopping run is slower than the theoretical least by no more than the cautious braking allows', () => {
  const w = line(PLAIN.replace('signal S', 'platform F on B station Mid\nsignal S'));
  const s = make(w, one({ stops: [{ station: 'Mid', dep: 0, dwell: 30 }] }));
  assert.ok(s.run(3600));
  const call = s.trains[0]!.arrivals[0]!;
  const least = fastest(TRAINS.local!, flat(5000, 20), 5, 20, 0).time;
  assert.ok(call.arr >= least - 2 && call.arr < least + 25, `${call.arr} against ${least}`);
  assert.ok(Math.abs(call.dep - call.arr - 30) < 1e-9);
  const from = fastest(TRAINS.local!, flat(2000, 20), 5, 0, 20).time;
  const out = s.trains[0]!.doneAt - call.dep;
  assert.ok(out >= from && out < from + 25, `${out} against ${from}`);
});
test('the example timetable runs to plan on both kinds of signalling', () => {
  for (const signalling of ['cab', 'lineside'] as const) {
    const d = dispatch(loop.net, loop.table, loopTt, { reroute: true });
    assert.equal(d.solution.value, 0);
    const s = new Simulation(loop.net, loop.table, d.plans, d.solution.order, { signalling });
    assert.ok(s.run());
    assert.deepEqual(s.monitor.breaches, []);
    for (const t of s.trains) for (const a of t.arrivals) assert.ok(a.dep >= a.booked);
    assert.deepEqual(s.trains.map((t) => t.arrivals.length), [1, 1, 0, 1]);
  }
});
test('the same seed gives the same run, another seed a different one', () => {
  const run = (seed: number): string => { const s = make(loop, loopTt, { seed, dwellDelay: { prob: 0.6, mean: 60 } }); s.run(); return JSON.stringify(s.log); };
  assert.equal(run(3), run(3));
  assert.notEqual(run(3), run(4));
});
function busy(seed: number): { w: ReturnType<typeof line>; tt: Timetable } {
  const double = seed % 4 === 0;
  const w = line(generate({ stations: 2 + (seed % 3), loops: 2 + (seed % 2), seed, token: seed % 4 === 2, blocks: seed % 4 === 1 ? 2 : 1, double }));
  const st = [...new Set([...w.net.platforms.values()].map((p) => p.station))];
  const ends = double ? ['WestUp', 'EastUp', 'EastDown', 'WestDown'] : ['West', 'East', 'East', 'West'];
  return { w, tt: { trains: [0, 1, 2, 3, 4].map((i) => {
    const up = i % 2 === 0, enter = 28800 + i * 150;
    return { id: `T${i}`, type: ['local', 'express', 'freight', 'local'][(i + seed) % 4]!, from: up ? ends[0]! : ends[2]!, to: up ? ends[1]! : ends[3]!, enter, stops: i === 4 ? [] : (up ? st : st.slice().reverse()).map((s, k) => ({ station: s, dep: enter + (k + 1) * 140, dwell: 30 })), due: enter + 800 };
  }) } };
}
test('sixteen disturbed runs with failures: everyone gets home and the monitor sees nothing unsafe', () => {
  let checks = 0, authorities = 0, interventions = 0;
  for (let seed = 1; seed <= 16; seed++) {
    const { w, tt } = busy(seed);
    const s = make(w, tt, { dwellDelay: { prob: 0.3, mean: 60 }, sectionFailures: { perHour: 10, mean: 200 }, pointFailures: { perHour: 10, mean: 120 }, trainFailures: { perHour: 4, mean: 100 }, replanEvery: 120, seed, signalling: seed % 2 ? 'cab' : 'lineside', inattentive: seed % 3 === 0 ? ['T1'] : [] }, 60);
    assert.ok(s.run(4 * 3600), `seed ${seed} did not finish`);
    assert.deepEqual(s.monitor.breaches, [], `seed ${seed}`);
    checks += s.monitor.checks; authorities += s.authorities; interventions += s.interventions;
  }
  assert.ok(checks > 500_000 && authorities > 0 && interventions > 0, 'the interesting cases did occur');
});
test('planted: without train protection a careless driver is caught by the monitor', () => {
  let caught = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const { w, tt } = busy(seed);
    const s = make(w, tt, { protection: false, inattentive: ['T0', 'T1', 'T2'], seed }, 60);
    s.run(1800);
    if (s.monitor.breaches.some((b) => b.rule === 'signal')) caught++;
  }
  assert.ok(caught > 0);
});
test('the monitor reports each kind of breach by itself', () => {
  const mk = (over: Partial<Seen> = {}, train: Partial<Seen['trains'][number]> = {}): Seen => ({ time: 0, points: new Map([['P1', false], ['P2', false]]), clear: new Set<string>(), trains: [{ id: 'A', body: [{ el: 'W1', from: 'a', to: 'b' }], v: 10, authority: false, limit: 20, ...train }], ...over });
  const rules = (...seen: Seen[]): string[] => { const m = new Monitor(loop.net); for (const s of seen) m.observe(s); return [...new Set(m.breaches.map((b) => b.rule))]; };
  assert.deepEqual(rules(mk()), []);
  const second = { id: 'B', body: [{ el: 'W1', from: 'b' as const, to: 'a' as const }], v: 0, authority: false, limit: 20 };
  assert.deepEqual(rules(mk({ trains: [mk().trains[0]!, second] })), ['separation']);
  assert.deepEqual(rules(mk({}, { v: 25 })), ['speed']);
  const on: Seen['trains'][number]['body'] = [{ el: 'W1', from: 'a', to: 'b' }, { el: 'P1', from: 's', to: 'n' }];
  assert.deepEqual(rules(mk(), mk({}, { body: on })), ['signal']);
  assert.deepEqual(rules(mk({ clear: new Set(['S1']) }), mk({}, { body: on })), []);
  assert.deepEqual(rules(mk({}, { body: on }), mk({ points: new Map([['P1', true], ['P2', false]]) }, { body: on })).sort(), ['moved', 'points']);
  assert.deepEqual(rules(mk({}, { body: [{ el: 'W1', from: 'a', to: 'b' }, { el: 'E1', from: 'a', to: 'b' }] })), ['continuity']);
  assert.deepEqual(rules(mk({ clear: new Set(['S4']), trains: [{ ...second, body: [{ el: 'D1', from: 'a', to: 'b' }] }] })), ['path']);
});
test('a failed section is passed only with written authority, at caution speed', () => {
  const s = make(line(PLAIN), one());
  s.step();
  s.failSection('B', 2000);
  let top = 0;
  while (!s.finished && s.time < 3600) { s.step(); const t = s.trains[0]!; if (t.body.some((b) => b.el === 'B') && t.authority) top = Math.max(top, t.v); }
  assert.ok(s.finished);
  assert.equal(s.authorities, 1);
  assert.ok(top > 2 && top <= 15 / 3.6 + 0.05, `${top}`);
  assert.deepEqual(s.monitor.breaches, []);
});
test('timetables are checked on reading', () => {
  for (const [bad, re] of [[{}, /trains/], [{ trains: [{ id: 'a', from: 'West', to: 'Nowhere', enter: 0 }] }, /unknown boundary/], [{ trains: [{ id: 'a', type: 'rocket', from: 'West', to: 'East', enter: 0 }] }, /unknown type/], [{ trains: [{ id: 'a', from: 'West', to: 'East', enter: 'noon' }] }, /cannot read a time/]] as const)
    assert.throws(() => parseTimetable(bad, loop.net), re);
  assert.equal(pathOptions(loop.net, loop.table, { id: 'q', type: 'local', from: 'West', to: 'East', enter: 0, stops: [] }).length, 2);
});
