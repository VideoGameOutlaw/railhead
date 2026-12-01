/** Benchmarks. Prints what was measured on this machine; nothing is extrapolated. */
import { readFileSync } from 'node:fs';
import { compile } from '../net/dsl.js';
import { generate } from '../net/generate.js';
import { layout } from '../net/layout.js';
import { controlTable } from '../ixl/routes.js';
import { buildModel } from '../ixl/verify.js';
import { Explicit } from '../mc/explicit.js';
import { Symbolic } from '../mc/symbolic.js';
import { demoPesp, moduloSimplex, solveExact } from '../tt/pesp.js';
import { howard, karp, zeros } from '../tt/maxplus.js';
import { solveAlt, type AltProblem } from '../tt/altgraph.js';
import { lagrangian, type Request } from '../tt/paths.js';
import { scheduleCrew, type Task } from '../res/crew.js';
import { classicYard, solveYard } from '../res/shunt.js';
import { solveTime } from '../train/optimal.js';
import { flat, TRAINS } from '../train/train.js';
import { dispatch, parseTimetable } from '../sim/plan.js';
import { Simulation } from '../sim/sim.js';
import { Rng } from '../core/util.js';

const row = (what: string, result: string, ms: number): void => console.log(`${what.padEnd(58)} ${result.padEnd(44)} ${ms.toFixed(0).padStart(7)} ms`);
function timed<T>(what: string, f: () => T, show: (r: T) => string): T {
  const t = performance.now();
  const r = f();
  row(what, show(r), performance.now() - t);
  return r;
}
const net = (f: string) => compile(readFileSync(`examples/${f}.rail`, 'utf8')).net;
console.log(`node ${process.version}, ${process.platform} ${process.arch}`);
for (const n of [20, 120]) {
  const text = generate({ stations: n, loops: 3, seed: 1 });
  const c = timed(`parse and validate, ${n} stations`, () => compile(text), (r) => `${r.net.elements.size} elements`);
  timed('  schematic layout', () => layout(c.net), (r) => `${r.items.size} elements drawn`);
  timed('  routes and control table', () => controlTable(c.net), (r) => `${r.routes.size} routes`);
}
const cases: [string, ReturnType<typeof net>, number][] = [['junction, 2 trains', net('fold-junction'), 2], ['junction, 3 trains', net('fold-junction'), 3], ['loop, 1 train', net('sedgewick-loop'), 1], ['loop, 2 trains', net('sedgewick-loop'), 2], ['four-road station, 1 train', compile(generate({ stations: 1, loops: 4, seed: 9 })).net, 1]];
for (const [name, w, trains] of cases) {
  const m = buildModel(w, undefined, { trains });
  timed(`explicit: ${name}`, () => { const e = new Explicit(m.sys, 400_000); e.explore(); return e; }, (e) => `${e.n} states, ${e.transitions} transitions${e.complete ? '' : ' (stopped)'}`);
  timed(`symbolic: ${name}`, () => { const s = new Symbolic(m.sys, 2_000_000); try { s.explore(); return `${s.b.count(s.reach)} states, ${s.b.n} nodes`; } catch (e) { return (e as Error).message; } }, (s) => s);
}
const p = demoPesp(30);
const first = solveExact(p, 3000)!;
timed('periodic timetable, 20 events: modulo simplex', () => moduloSimplex(p, first.pi, 1), (s) => `slack ${s.cost}`);
timed('periodic timetable, 20 events: exact, 100000 nodes', () => solveExact(p, 100_000), (s) => `slack ${s!.cost}, proven ${s!.proven}`);
const rng = new Rng(5);
const A = zeros(120);
for (let i = 0; i < 120; i++) { A[(i + 1) % 120]![i] = rng.int(1, 50); for (let k = 0; k < 5; k++) A[i]![rng.int(0, 119)] = rng.int(1, 50); }
timed('cycle time, 120 events: Karp', () => karp(A), (v) => v.toFixed(4));
timed('cycle time, 120 events: Howard', () => howard(A), (v) => `${v.lambda.toFixed(4)} in ${v.iterations} iterations`);
for (const [jobs, m] of [[5, 5], [7, 6], [9, 7]] as const) {
  const q: AltProblem = { objective: 'sum', jobs: Array.from({ length: jobs }, (_, j) => { const up = j % 2 === 0; const rel = rng.int(0, 120); const run = Array.from({ length: m }, () => rng.int(30, 90)); return { id: `j${j}`, ops: [...run.map((r, k) => ({ id: `j${j}o${k}`, resources: [`s${up ? k : m - 1 - k}${k % 2 ? (up ? 'a' : 'b') : ''}`], run: r, clear: 5, release: k === 0 ? rel : 0 })), { id: `j${j}x`, resources: [], run: 0, clear: 0, release: 0, due: rel + run.reduce((a, b) => a + b, 0) }] }; }) };
  timed(`rescheduling, ${jobs} trains on ${m} sections, 3000 nodes`, () => solveAlt(q, 3000), (s) => (s ? `delay ${s.value}, bound ${s.bound}, ${s.nodes} nodes` : 'no plan'));
}
const requests: Request[] = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, stations: i % 2 ? [0, 1, 2, 3, 4, 5] : [5, 4, 3, 2, 1, 0], run: [4, 5, 4, 6, 5], dwell: [1, 1, 1, 1], maxDwell: 6, dep: rng.int(0, 90), maxShift: 10, value: 60, shiftCost: 2, dwellCost: 1, clear: 1 }));
timed('train paths, 20 requests, 5 sections, 200 iterations', () => lagrangian({ horizon: 180, sections: 5, requests }, 200), (l) => `plan ${l.value}, bound ${l.bound.toFixed(1)} (gap ${(100 * (l.bound / l.value - 1)).toFixed(1)}%)`);
const tasks: Task[] = Array.from({ length: 40 }, (_, i) => { const s = 300 + Math.floor(i / 2) * 22; return { id: `k${i}`, from: i % 2 ? 'B' : 'A', to: i % 2 ? 'A' : 'B', start: s, end: s + 40 + (i % 3) * 5 }; });
timed('crew, 40 tasks', () => scheduleCrew(tasks, { maxSpread: 540, maxDriving: 330, maxStretch: 200, breakLen: 30, change: 5, fixed: 300, perMinute: 1 }), (c) => `${c.duties.length} duties, cost ${c.cost}, bound ${c.lp.toFixed(1)}, ${c.columns} columns`);
timed('shunting, 8 wagons, A*', () => solveYard(classicYard([4, 2, 0, 6, 1, 3, 7, 5])), (s) => `${s!.moves.length} moves, ${s!.expanded} expanded`);
timed('shunting, 8 wagons, breadth first', () => solveYard(classicYard([4, 2, 0, 6, 1, 3, 7, 5]), 5e6, false), (s) => `${s!.moves.length} moves, ${s!.expanded} expanded`);
timed('optimal driving for a given time, 9 km', () => solveTime({ train: TRAINS.local!, profile: flat(9000, 33), vmax: 33, rho: 0.3 }, 380), (o) => `${o.time.toFixed(1)} s, ${(o.energy / 3.6e6).toFixed(2)} kWh`);
const loop = net('sedgewick-loop'), table = controlTable(loop);
const d = dispatch(loop, table, parseTimetable(JSON.parse(readFileSync('examples/sedgewick-timetable.json', 'utf8')), loop), { reroute: true });
timed('simulation with monitor, 4 trains, loop', () => { const s = new Simulation(loop, table, d.plans, d.solution.order); s.run(); return s; }, (s) => `${(s.time - 28800).toFixed(0)} s simulated, ${s.monitor.checks} checks`);
