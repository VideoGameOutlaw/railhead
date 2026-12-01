/** Writes random cases and the engine's answers as JSON for the independent Python oracle. */
import { readFileSync } from 'node:fs';
import { Rng } from '../core/util.js';
import { compile } from '../net/dsl.js';
import { buildModel, FAULTS, variants } from '../ixl/verify.js';
import { controlTable } from '../ixl/routes.js';
import { Explicit } from '../mc/explicit.js';
import { Symbolic } from '../mc/symbolic.js';
import { solveExact } from '../tt/pesp.js';
import { EPS, howard, zeros } from '../tt/maxplus.js';
import { pairCount, solveAlt, type AltProblem, type Job } from '../tt/altgraph.js';
import { jerkStop } from '../signal/braking.js';
import { solveLambda } from '../train/optimal.js';
import { flat, TRAINS } from '../train/train.js';
import { scheduleCrew } from '../res/crew.js';
import { raptor } from '../res/routing.js';
import { solveYard, type Yard } from '../res/shunt.js';
import { dispatch, parseTimetable } from '../sim/plan.js';
import { Simulation } from '../sim/sim.js';
import { sectionOf } from '../net/model.js';

const rng = new Rng(20261);
const load = (f: string) => compile(readFileSync(`examples/${f}.rail`, 'utf8')).net;
const fold = load('fold-junction');

const systems = [controlTable(fold), ...FAULTS.slice(0, 5).map((f) => variants(fold, f)[0]!).filter(Boolean)].map((t, i) => {
  const m = buildModel(fold, t, { trains: i === 0 ? 2 : 1 });
  const e = new Explicit(m.sys);
  e.explore();
  const s = new Symbolic(m.sys);
  s.explore();
  const reached: Record<string, boolean> = {};
  for (const [k, x] of m.sys.labels) reached[k] = s.b.and(s.reach, s.bdd(x)) !== 0;
  return { name: i === 0 ? 'junction' : `fault ${i}`, init: [...m.sys.init], events: m.sys.events, labels: Object.fromEntries(m.sys.labels), states: e.n, reached };
});
const pesp = Array.from({ length: 80 }, () => {
  const T = rng.int(4, 7), n = rng.int(2, 5);
  const acts = Array.from({ length: rng.int(2, 9) }, () => { const lo = rng.int(0, T); return { from: rng.int(0, n - 1), to: rng.int(0, n - 1), lo, hi: lo + rng.int(0, T - 1), w: rng.int(0, 4) }; });
  return { T, n, acts, cost: solveExact({ T, n, acts })?.cost ?? null };
});
const maxplus = Array.from({ length: 80 }, () => {
  const n = rng.int(2, 6), a = zeros(n);
  for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) if (rng.next() < 0.4) a[i]![j] = rng.int(1, 20); a[(i + 1) % n]![i] = rng.int(1, 20); }
  return { a: a.map((r) => [...r].map((v) => (v === EPS ? null : v))), lambda: howard(a).lambda };
});
const alt: (AltProblem & { value: number | null })[] = [];
while (alt.length < 60) {
  const jobs: Job[] = Array.from({ length: rng.int(2, 4) }, (_, j) => ({ id: `j${j}`, ops: [...Array.from({ length: rng.int(2, 3) }, (_, o) => ({ id: `j${j}o${o}`, resources: [`r${rng.int(0, 3)}`], run: rng.int(2, 9), clear: rng.int(0, 3), release: o === 0 ? rng.int(0, 15) : 0 })), { id: `j${j}x`, resources: [], run: 0, clear: 0, release: 0, due: rng.int(0, 20), weight: rng.int(1, 3) }] }));
  const p: AltProblem = { jobs, objective: alt.length % 2 ? 'max' : 'sum' };
  if (pairCount(p) <= 9) alt.push({ ...p, value: solveAlt(p)?.value ?? null });
}
const stops = Array.from({ length: 40 }, () => { const v = 2 + rng.next() * 45, b = 0.4 + rng.next(), j = 0.1 + rng.next(), base = rng.next() * 0.1; return { v, b, j, base, distance: jerkStop(v, b, j, base).distance }; });
const drives = [0.1, 0.4, 1, 4].flatMap((lambda) => [4000, 9000].map((length) => {
  const o = solveLambda({ train: TRAINS.local!, profile: flat(length, 30), vmax: 30, rho: 0 }, lambda);
  return { train: TRAINS.local!, length, time: o.time, energy: o.energy, phases: o.phases };
}));
const rules = { maxSpread: 420, maxDriving: 240, maxStretch: 150, breakLen: 30, change: 5, fixed: 300, perMinute: 1 };
const crew = Array.from({ length: 25 }, () => {
  const tasks = Array.from({ length: 10 }, (_, i) => { const s = rng.int(0, 400); return { id: `k${i}`, from: 'AB'[rng.int(0, 1)]!, to: 'AB'[rng.int(0, 1)]!, start: s, end: s + rng.int(20, 90) }; });
  const r = scheduleCrew(tasks, rules);
  return { tasks, rules, lp: r.lp, cost: r.cost, proven: r.proven };
});
const journeys = Array.from({ length: 100 }, () => {
  const services = Array.from({ length: 14 }, (_, i) => {
    let t = rng.int(0, 100);
    const st = ['A', 'B', 'C', 'D', 'E', 'F'].filter(() => rng.next() < 0.6);
    if (rng.next() < 0.5) st.reverse();
    return { id: `s${i}`, line: 'x', calls: st.map((s) => { const arr = t, dep = t + rng.int(0, 2); t = dep + rng.int(3, 12); return { stop: s, arr, dep }; }) };
  }).filter((s) => s.calls.length > 1);
  const walks = [{ a: 'B', b: 'E', time: rng.int(1, 5) }];
  const js = raptor({ services, walks, change: (s) => (s === 'C' ? 6 : 3) }, 'A', 'F', 5, 4);
  return { services, walks, at: 5, arrive: js.length ? Math.min(...js.map((j) => j.arrive)) : null };
});
const yards = Array.from({ length: 10 }, () => {
  const w = ['A', 'B', 'C', 'D', 'E'];
  for (let i = 4; i > 0; i--) { const j = rng.int(0, i); [w[i], w[j]] = [w[j]!, w[i]!]; }
  const y: Yard = { caps: [3, 2, 2], head: 2, start: [w.slice(0, 3), w.slice(3), []], goal: { siding: 0, order: ['A', 'B', 'C'] } };
  return { ...y, moves: solveYard(y)?.moves.length ?? null };
});
const loop = load('sedgewick-loop');
const table = controlTable(loop);
const tt = parseTimetable(JSON.parse(readFileSync('examples/sedgewick-timetable.json', 'utf8')), loop);
const plan = dispatch(loop, table, tt, { reroute: true });
const runs = [1, 2, 3].map((seed) => {
  const s = new Simulation(loop, table, plan.plans, plan.solution.order, { seed, dwellDelay: { prob: 0.5, mean: 60 }, sectionFailures: { perHour: 10, mean: 200 }, replanEvery: 60 });
  const frames: Record<string, string[]>[] = [];
  while (!s.finished && frames.length < 8000) { s.step(); frames.push(Object.fromEntries(s.trains.filter((t) => t.state === 'running').map((t) => [t.id, [...new Set(t.body.map((b) => sectionOf(loop, b.el)))]]))); }
  return { finished: s.finished, frames };
});
process.stdout.write(JSON.stringify({ systems, pesp, maxplus, alt, stops, drives, crew, journeys, yards, runs }));
