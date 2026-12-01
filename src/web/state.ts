/** Page logic without the DOM: the panel simulation, the train graph, the model explorer. */
import { compile } from '../net/dsl.js';
import { generate } from '../net/generate.js';
import { chainage, layout, type Schematic } from '../net/layout.js';
import { el, type Network } from '../net/model.js';
import { controlTable, type ControlTable, type Route } from '../ixl/routes.js';
import { buildModel, FAULTS, trainPlaces, variants, type Model } from '../ixl/verify.js';
import { evaluate } from '../mc/expr.js';
import { parseCtl } from '../mc/ctl.js';
import { Explicit, type TraceStep } from '../mc/explicit.js';
import { Symbolic } from '../mc/symbolic.js';
import { Rng } from '../core/util.js';
import { aspect } from '../signal/braking.js';
import { jobOf, pathOptions, type TrainPlan, type TrainSpec } from '../sim/plan.js';
import { Simulation } from '../sim/sim.js';
import { fcfs, solveAlt, type AltSolution } from '../tt/altgraph.js';
import type { GraphData } from './charts.js';
import type { PanelState } from './scene.js';

export const LOOP = `network Sedgewick Loop
track W1 length 900 speed 100 gradient 2
points P1 length 40 speed 50
track D1 length 340 speed 80
track D2 length 340 speed 50
points P2 length 40 speed 50
track E1 length 900 speed 100 gradient -3
chain W1 P1:s>n D1 P2:n>s E1
chain P1:>r D2 P2:r>
boundary W1.a West
boundary E1.b East
signal S1 on W1 up
signal S2 on D1 up overlap 40
signal S3 on D2 up overlap 40
signal S4 on E1 down
signal S5 on D1 down overlap 40
signal S6 on D2 down overlap 40
platform One on D1 station Sedgewick
platform Two on D2 station Sedgewick
`;
export const FOLD = `network Foldgate Junction
track M1 length 700 speed 110
points J1 length 50 speed 60
track M2 length 800 speed 110
track B1 length 500 speed 60
points T1 length 30 speed 30
track N1 length 60 speed 30
chain M1 J1:n>s M2
chain B1 T1:s>n J1:r>
chain T1:>r N1
boundary M1.a Main
boundary B1.a Branch
boundary M2.b East
buffer N1.b Trap
signal A1 on M1 up aspects 4
signal A2 on B1 up
signal A3 on M2 down aspects 4
`;
export interface World { net: Network; table: ControlTable; schematic: Schematic }
export function world(text: string): World {
  const r = compile(text);
  const e = r.diagnostics.find((d) => d.severity === 'error');
  if (e) throw new Error(`line ${e.line}: ${e.message}`);
  return { net: r.net, table: controlTable(r.net), schematic: layout(r.net) };
}
export const NETWORKS: { id: string; name: string; text: () => string }[] = [
  { id: 'loop', name: 'Sedgewick Loop', text: () => LOOP },
  { id: 'fold', name: 'Foldgate Junction', text: () => FOLD },
  { id: 'line', name: 'Three stations, single line', text: () => generate({ stations: 3, loops: 2, seed: 6 }) },
  { id: 'double', name: 'Two stations, double line', text: () => generate({ stations: 2, loops: 2, double: true, seed: 11 }) },
  { id: 'throat', name: 'Four-road station', text: () => generate({ stations: 1, loops: 4, seed: 9 }) },
];

export class PanelModel {
  w: World;
  sim!: Simulation;
  picked: string | undefined;
  message = '';
  private rng = new Rng(7);
  private count = 0;
  private nextAt = 0;
  auto = true;
  constructor(public id = 'loop') { this.w = world(NETWORKS[0]!.text()); this.load(id); }
  load(id: string): void {
    this.id = id;
    this.w = world(NETWORKS.find((n) => n.id === id)!.text());
    this.sim = new Simulation(this.w.net, this.w.table, [], [], { dt: 0.5, autoRoutes: this.auto, replanEvery: 45, dwellDelay: { prob: 0.25, mean: 40 } });
    this.sim.time = 8 * 3600;
    this.picked = undefined;
    this.nextAt = this.sim.time;
    this.message = 'Choose an entrance signal, then an exit.';
  }
  setAuto(on: boolean): void {
    this.auto = on;
    this.sim.opt.autoRoutes = on;
    if (on) this.sim.replan(60);
  }
  private through(from: string): string | undefined {
    const ends = [...this.w.net.boundaries.values()].filter((b) => b.kind === 'boundary').map((b) => b.id);
    for (const to of ends) if (to !== from && pathOptions(this.w.net, this.w.table, { id: 'x', type: 'local', from, to, enter: 0, stops: [] }, 1).length) return to;
    return undefined;
  }
  send(from: string, type?: string): boolean {
    const to = this.through(from);
    if (!to) { this.message = `No train can run from ${from}.`; return false; }
    const ty = type ?? this.rng.pick(['local', 'local', 'express', 'freight']);
    const id = `${{ local: '2L', express: '1E', freight: '6G' }[ty] ?? '0X'}${String(++this.count).padStart(2, '0')}`;
    const stations = ty === 'local' ? [...new Set([...this.w.net.platforms.values()].map((p) => p.station))] : [];
    const tryStops = [stations, stations.slice().reverse(), []];
    const tried = new Set<string>();
    for (const names of tryStops) {
      const spec: TrainSpec = { id, type: ty, from, to, enter: this.sim.time, due: this.sim.time + 600, stops: names.map((s, i) => ({ station: s, dep: this.sim.time + 60 * (i + 1), dwell: 30 })) };
      for (const p of pathOptions(this.w.net, this.w.table, spec, 4)) {
        const k = p.steps.map((s) => s.route.id).join();
        if (tried.has(k)) continue;
        tried.add(k);
        if (this.sim.addTrain(p)) { this.message = `${id} offered from ${from}.`; return true; }
      }
    }
    this.count--;
    this.message = `No room yet for another train from ${from}.`;
    return false;
  }
  advance(seconds: number): void {
    const end = this.sim.time + Math.min(seconds, 120);
    while (this.sim.time < end) {
      if (this.auto && this.sim.time >= this.nextAt) {
        this.sim.forget();
        const ends = [...this.w.net.boundaries.values()].filter((b) => b.kind === 'boundary').map((b) => b.id).filter((b) => this.through(b));
        if (ends.length && this.sim.trains.length < Math.min(5, 2 + Math.floor(this.w.net.elements.size / 8))) this.send(this.rng.pick(ends));
        this.nextAt = this.sim.time + this.rng.int(50, 130);
      }
      this.sim.step();
    }
    this.sim.forget();
  }
  exitsFrom(signal: string): Route[] { return [...this.w.table.routes.values()].filter((r) => r.entry === signal); }
  /** Entrance-exit working: first press picks the entrance, second the exit; pressing a set route's entrance cancels it. */
  press(node: string): void {
    const set = [...this.w.table.routes.values()].find((r) => r.entry === node && this.sim.ixl.fullyLocked(r) && !this.sim.ixl.get(`used.${r.id}`));
    if (this.picked === undefined) {
      if (!this.w.net.signals.has(node)) { this.message = `${node} is an exit; choose an entrance signal first.`; return; }
      if (set) {
        this.message = this.sim.ixl.cancel(set, this.sim.time) ? (this.sim.ixl.get(`tim.${set.id}`) ? `${set.id} put back; approach locked, timing out.` : `${set.id} cancelled.`) : `${set.id} cannot be cancelled now.`;
        return;
      }
      this.picked = node;
      this.message = `Entrance ${node}. Choose an exit: ${[...new Set(this.exitsFrom(node).map((r) => r.exit))].join(', ')}.`;
      return;
    }
    const from = this.picked;
    this.picked = undefined;
    if (node === from) { this.message = 'Entrance released.'; return; }
    this.setRoute(from, node);
  }
  setRoute(from: string, exit: string): boolean {
    const rs = this.exitsFrom(from).filter((r) => r.exit === exit);
    if (rs.length === 0) { this.message = `There is no route from ${from} to ${exit}.`; return false; }
    for (const r of rs) if (this.sim.ixl.setRoute(r, this.sim.time)) { this.message = `${r.id} set.`; return true; }
    this.message = `${rs[0]!.id} is refused: ${this.why(rs[0]!)}.`;
    return false;
  }
  private why(r: Route): string {
    const x = this.sim.ixl;
    if (x.isSet(r)) return 'it is already set';
    for (const s of r.sections) { const o = x.lockedBy(s); if (o) return `${s} is locked by ${o}`; if (x.overlapOn(s)) return `${s} is held as an overlap`; }
    for (const n of r.points) if (x.get(`pos.${n.points}`) !== (n.pos === 'R') && x.occupied.has(el(this.w.net, n.points).section)) return `${n.points} is occupied`;
    for (const b of r.blocks) if (x.get(`dir.${b.block}.up`) || x.get(`dir.${b.block}.down`)) return `the ${b.kind} of ${b.block} is out`;
    return 'its overlap or flank is not free';
  }
  lamp(signal: string): string {
    const g = this.w.net.signals.get(signal)!;
    let n = 0, s = signal;
    for (; n < 4; n++) {
      const r = this.sim.ixl.cleared(s);
      if (!r) break;
      if (r.exitKind !== 'signal') { n = 4; break; }
      s = r.exit;
    }
    return aspect(g.aspects, n);
  }
  view(): PanelState {
    const x = this.sim.ixl;
    return {
      occupied: (s) => x.occupied.has(s), locked: (s) => x.lockedBy(s) !== undefined, overlap: (s) => x.overlapOn(s), reverse: (p) => x.get(`pos.${p}`), moving: (p) => x.undetected.has(p),
      lamp: (s) => this.lamp(s), picked: this.picked, exits: new Set(this.picked === undefined ? [] : this.exitsFrom(this.picked).map((r) => r.exit)),
      trains: this.sim.trains.filter((t) => t.state === 'running').map((t) => ({ id: t.id, body: t.body, head: t.offset, length: t.type.length })),
    };
  }
}

export class GraphModel {
  w: World;
  plans: TrainPlan[] = [];
  solution: AltSolution | undefined;
  first: number | undefined;
  selected: string | undefined;
  private chain: Map<string, number>;
  readonly base = 8 * 3600;
  constructor(seed = 3) {
    this.w = world(generate({ stations: 4, loops: 2, seed }));
    this.chain = chainage(this.w.net);
    const st = this.stations();
    const names = st.map((s) => s.name);
    const mk = (id: string, type: string, up: boolean, enter: number, all: boolean): TrainPlan => {
      const ss = all ? (up ? names : names.slice().reverse()) : [];
      const spec: TrainSpec = { id, type, from: up ? 'West' : 'East', to: up ? 'East' : 'West', enter: this.base + enter, stops: ss.map((s, i) => ({ station: s, dep: this.base + enter + 100 + 105 * i, dwell: 30 })) };
      const opts = pathOptions(this.w.net, this.w.table, spec, 4);
      const loops = (o: TrainPlan): number => o.steps.filter((q) => q.route.path.some((t) => /^D\d+b$/.test(t.el))).length;
      return opts.reduce((a, b) => ((up ? loops(b) < loops(a) : loops(b) > loops(a)) ? b : a));
    };
    this.plans = [mk('2A01', 'local', true, 0, true), mk('2B02', 'local', false, 40, true), mk('1C03', 'express', true, 260, false), mk('6F04', 'freight', false, 420, false), mk('2A05', 'local', true, 560, true)];
    this.solve();
  }
  stations(): { name: string; x: number }[] {
    const m = new Map<string, number[]>();
    for (const p of this.w.net.platforms.values()) m.set(p.station, [...(m.get(p.station) ?? []), (this.chain.get(`${p.track}.a`)! + this.chain.get(`${p.track}.b`)!) / 2]);
    return [...m].map(([name, xs]) => ({ name, x: xs.reduce((a, b) => a + b, 0) / xs.length })).sort((a, b) => a.x - b.x);
  }
  solve(): void {
    const jobs = this.plans.map((p) => jobOf(this.w.net, p));
    this.solution = solveAlt({ jobs, objective: 'sum' }, 150);
    this.first = fcfs({ jobs, objective: 'sum' })?.value;
  }
  shift(id: string, seconds: number): void {
    const p = this.plans.find((q) => q.spec.id === id);
    if (!p) return;
    const d = Math.max(this.base - p.spec.enter, Math.min(this.base + 1500 - p.spec.enter, Math.round(seconds / 10) * 10));
    if (d === 0) return;
    p.spec.enter += d;
    for (const s of p.spec.stops) s.dep += d;
    this.solve();
  }
  private line(plan: TrainPlan, start: number[]): { t: number; x: number }[] {
    const c = (t: { el: string }, port: string): number => this.chain.get(`${t.el}.${port}`)!;
    const out = [{ t: start[0]!, x: c(plan.first, plan.first.from) }];
    plan.steps.forEach((s, k) => {
      const a = s.route.path[0]!, z = s.route.path[s.route.path.length - 1]!;
      out.push({ t: start[2 * k + 1]!, x: c(a, a.from) });
      const end = start[2 * k + 2]!;
      out.push({ t: end, x: c(z, z.to) });
      if (start[2 * k + 3] !== undefined && start[2 * k + 3]! > end) out.push({ t: start[2 * k + 3]!, x: c(z, z.to) });
    });
    return out;
  }
  data(): GraphData {
    const colors = ['#1c5a3c', '#a8261c', '#244a73', '#6b4a12', '#5b3a6e', '#3f5560'];
    let t1 = 0;
    const trains = this.plans.map((p, i) => {
      const alone = solveAlt({ jobs: [jobOf(this.w.net, p)], objective: 'sum' }, 10)!;
      const asked = this.line(p, alone.start[0]!);
      const planned = this.solution ? this.line(p, this.solution.start[i]!) : asked;
      t1 = Math.max(t1, planned[planned.length - 1]!.t, asked[asked.length - 1]!.t);
      return { id: p.spec.id, asked, planned, color: colors[i % colors.length]!, late: planned[planned.length - 1]!.t - asked[asked.length - 1]!.t };
    });
    return { stations: this.stations(), length: Math.max(...this.chain.values()), t0: this.base - 60, t1: t1 + 60, trains, selected: this.selected };
  }
}

export interface Checked { verdicts: Verdict[]; states: number; ms: number }
export interface Verdict { id: string; text: string; holds: boolean; trace?: TraceStep[] }
export class CheckModel {
  w!: World; m!: Model;
  faults: { key: string; label: string }[] = [];
  verdicts: Verdict[] = [];
  trace: TraceStep[] = [];
  at = 0;
  title = '';
  states = 0; ms = 0;
  fault = 'none';
  constructor(public netId = 'fold') { this.load(netId); }
  load(id: string): void {
    this.netId = id;
    this.w = world(NETWORKS.find((n) => n.id === id)!.text());
    this.faults = [{ key: 'none', label: 'No fault: the generated table' }];
    for (const f of FAULTS) variants(this.w.net, f).forEach((_, i) => { if (i < 3) this.faults.push({ key: `${f.id}/${i}`, label: `${f.text} (${i + 1})` }); });
    this.plant('none');
  }
  plant(key: string): void {
    this.fault = key;
    const [id, i] = key.split('/');
    const f = FAULTS.find((q) => q.id === id);
    const t = f ? variants(this.w.net, f)[Number(i)]! : this.w.table;
    this.m = buildModel(this.w.net, t, { trains: 2 });
    this.verdicts = [];
    this.trace = [{ event: 'start', state: new Set(this.m.sys.init) }];
    this.at = 0;
    this.title = 'Free exploration';
  }
  run(engine: 'explicit' | 'symbolic'): void { this.accept(this.check(engine)); }
  check(engine: 'explicit' | 'symbolic'): Checked {
    const t0 = performance.now();
    const c = engine === 'explicit' ? new Explicit(this.m.sys, 400_000) : new Symbolic(this.m.sys);
    const fs = this.m.properties.map((p) => parseCtl(p.formula));
    const held = c.invariants(fs);
    if (!held) throw new Error('Stopped: too many states for this page.');
    const states = c instanceof Explicit ? c.n : c.b.count(c.reach);
    const verdicts = this.m.properties.map((p, i) => {
      const trace = held[i] ? undefined : c.check(fs[i]!).trace;
      return { id: p.id, text: p.text, holds: held[i]!, ...(trace ? { trace } : {}) };
    });
    return { verdicts, states, ms: performance.now() - t0 };
  }
  accept(r: Checked): void {
    this.verdicts = r.verdicts;
    this.states = r.states;
    this.ms = r.ms;
    const bad = this.verdicts.find((v) => v.trace);
    if (bad) this.replay(bad);
  }
  replay(v: Verdict): void { if (v.trace) { this.trace = v.trace; this.at = 0; this.title = `Counterexample: ${v.text}`; } }
  get state(): Set<string> { return this.trace[this.at]!.state; }
  enabled(): string[] {
    const s = this.state;
    return this.m.sys.events.filter((e) => evaluate(e.guard, (n) => s.has(n))).map((e) => e.name);
  }
  take(name: string): void {
    const e = this.m.sys.events.find((q) => q.name === name);
    if (!e) return;
    const s = new Set(this.state);
    for (const [v, b] of e.set) if (b) s.add(v); else s.delete(v);
    this.trace = [...this.trace.slice(0, this.at + 1), { event: name, state: s }];
    this.at++;
    this.title = 'Free exploration';
  }
  labels(): string[] {
    const s = this.state;
    return [...this.m.sys.labels].filter(([k, x]) => !k.startsWith('cleared_') && evaluate(x, (n) => s.has(n))).map(([k]) => k);
  }
  view(): PanelState {
    const s = this.state;
    const pl = trainPlaces(this.m, s);
    const occ = new Set<string>();
    for (const p of pl) for (const t of [p.head, p.tail]) if (t) occ.add(el(this.w.net, t.el).section);
    const routes = [...this.w.table.routes.values()];
    return {
      occupied: (q) => occ.has(q), locked: (q) => routes.some((r) => s.has(`L.${r.id}.${q}`)), reverse: (p) => s.has(`pos.${p}`),
      overlap: (q) => routes.some((r) => this.w.table.rows.get(r.id)!.overlaps.some((o) => o.sections.includes(q) && s.has(`O.${r.id}.${o.id}`))),
      lamp: (g) => (routes.some((r) => r.entry === g && s.has(`sig.${r.id}`)) ? 'green' : 'red'),
      trains: pl.flatMap((p, i) => (p.head ? [{ id: `T${i + 1}`, body: p.tail ? [p.tail, p.head] : [p.head], head: el(this.w.net, p.head.el).length * (p.tail ? 0.35 : 0.7), length: p.tail ? el(this.w.net, p.head.el).length * 0.35 + Math.min(200, el(this.w.net, p.tail.el).length * 0.4) : el(this.w.net, p.head.el).length * 0.4 }] : [])),
    };
  }
}
