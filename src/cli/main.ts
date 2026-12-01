#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { hms } from '../core/util.js';
import { compile, serialize } from '../net/dsl.js';
import { generate } from '../net/generate.js';
import { drawSvg } from '../net/layout.js';
import type { Network } from '../net/model.js';
import { controlTable, tableText } from '../ixl/routes.js';
import { buildModel, FAULTS, trainPlaces, variants, type Model, type Place } from '../ixl/verify.js';
import { Explicit, type CheckResult } from '../mc/explicit.js';
import { Symbolic } from '../mc/symbolic.js';
import { BddLimit } from '../mc/bdd.js';
import { parseCtl } from '../mc/ctl.js';
import { parseTimetable, dispatch } from '../sim/plan.js';
import { Simulation, type SimOptions } from '../sim/sim.js';
import { moduloSimplex, solveExact, slack, type Pesp } from '../tt/pesp.js';
import { eventGraph, firstOrder, howard, karp, propagateDelays } from '../tt/maxplus.js';
import { scheduleCrew, type Rules, type Task } from '../res/crew.js';
import { circulate, type Trip } from '../res/mcf.js';
import { raptor, type Net } from '../res/routing.js';
import { solveYard, type Yard } from '../res/shunt.js';
import { TRAINS, flat } from '../train/train.js';
import { pareto, solveTime, solveLambda } from '../train/optimal.js';

class Usage extends Error {}
class Failed extends Error {}

const HELP = `railhead - a railway operations engine

  railhead check LAYOUT                     parse and validate a layout, print sections and routes
  railhead table LAYOUT                     print the control table
  railhead verify LAYOUT [--engine symbolic|explicit|both] [--trains N] [--property CTL] [--faults] [--trace]
  railhead format LAYOUT                    print the layout in canonical form
  railhead draw LAYOUT [-o FILE]            schematic as SVG
  railhead generate [--stations N] [--loops N] [--double] [--blocks N] [--token] [--seed N]
  railhead dispatch LAYOUT TIMETABLE [--reroute] [--max] [--limit N]
  railhead simulate LAYOUT TIMETABLE [--lineside] [--seed N] [--disturb] [--failures] [--replan SECONDS] [--log]
  railhead timetable PESP.json [--nodes N]  periodic timetable, cycle time and delay spread
  railhead crew TASKS.json                  crew duties with the linear bound
  railhead rolling TRIPS.json               vehicle rotations
  railhead journey SERVICES.json FROM TO MINUTE
  railhead shunt YARD.json                  shortest shunting plan
  railhead drive [--train TYPE] [--length M] [--vmax KMH] [--time S] [--regen R] [--gradient G]

Add --json to any command for machine-readable output. Exit codes: 0 fine, 1 findings, 2 wrong usage or unreadable input.
`;

interface Args { pos: string[]; opt: Map<string, string | true> }
const FLAGS = new Set(['json', 'faults', 'trace', 'double', 'token', 'reroute', 'max', 'lineside', 'disturb', 'failures', 'log', 'help']);
function parseArgs(a: string[]): Args {
  const pos: string[] = [];
  const opt = new Map<string, string | true>();
  for (let i = 0; i < a.length; i++) {
    const s = a[i]!;
    if (s === '-o') { opt.set('o', need(a, ++i, s)); continue; }
    if (!s.startsWith('--')) { pos.push(s); continue; }
    const k = s.slice(2);
    opt.set(k, FLAGS.has(k) ? true : need(a, ++i, s));
  }
  return { pos, opt };
}
function need(a: string[], i: number, s: string): string { const v = a[i]; if (v === undefined) throw new Usage(`${s} needs a value`); return v; }
function num(x: Args, k: string, d: number): number {
  const v = x.opt.get(k);
  if (v === undefined) return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Usage(`--${k} needs a number`);
  return n;
}
function file(x: Args, i: number, what: string): string {
  const f = x.pos[i];
  if (!f) throw new Usage(`expected ${what}`);
  try { return readFileSync(f, 'utf8'); } catch { throw new Usage(`cannot read ${f}`); }
}
function json<T>(x: Args, i: number, what: string): T {
  const t = file(x, i, what);
  try { return JSON.parse(t) as T; } catch (e) { throw new Usage(`${x.pos[i]}: not valid JSON (${(e as Error).message})`); }
}
function loadNet(x: Args): Network {
  const r = compile(file(x, 1, 'a layout file'));
  const errs = r.diagnostics.filter((d) => d.severity === 'error');
  if (errs.length) throw new Failed(errs.map((d) => `${x.pos[1]}:${d.line || ''} error: ${d.message}`).join('\n'));
  return r.net;
}
const print = (s: string): void => { process.stdout.write(s.endsWith('\n') ? s : s + '\n'); };
const out = (x: Args, obj: unknown, text: () => string): void => { print(x.opt.has('json') ? JSON.stringify(obj, null, 1) : text()); };

function check(x: Args): number {
  const r = compile(file(x, 1, 'a layout file'));
  const errors = r.diagnostics.filter((d) => d.severity === 'error').length;
  const t = errors ? undefined : controlTable(r.net);
  const info = { network: r.net.name, elements: r.net.elements.size, signals: r.net.signals.size, routes: t?.routes.size ?? 0, diagnostics: [...r.diagnostics, ...(t?.warnings ?? []).map((m) => ({ line: 0, severity: 'warning', message: m }))] };
  out(x, info, () => [
    `${info.network}: ${info.elements} elements, ${info.signals} signals, ${info.routes} routes`,
    ...info.diagnostics.map((d) => `${d.line ? `line ${d.line}: ` : ''}${d.severity}: ${d.message}`),
    errors ? `${errors} error${errors > 1 ? 's' : ''}` : 'layout is valid'].join('\n'));
  return errors ? 1 : 0;
}
const placeText = (p: Place): string => (p.kind === 'absent' ? 'away' : p.kind === 'derailed' ? 'DERAILED' : p.kind === 'at' ? `in ${p.head!.el}` : `across ${p.tail!.el}/${p.head!.el}`);
function traceText(m: Model, r: CheckResult): string {
  return (r.trace ?? []).map((s, i) => `    ${String(i).padStart(2)}  ${s.event.padEnd(46)} ${trainPlaces(m, s.state).map((p, k) => `train ${k + 1} ${placeText(p)}`).join(', ')}`).join('\n');
}
function verify(x: Args): number {
  const net = loadNet(x);
  const engine = String(x.opt.get('engine') ?? 'symbolic');
  if (!['symbolic', 'explicit', 'both'].includes(engine)) throw new Usage('--engine is symbolic, explicit or both');
  const trains = num(x, 'trains', 2);
  if (!(Number.isInteger(trains) && trains >= 1 && trains <= 4)) throw new Usage('--trains is a whole number from 1 to 4');
  const own = x.opt.get('property');
  if (x.opt.has('faults')) return verifyFaults(x, net, trains);
  const m = buildModel(net, controlTable(net), { trains });
  const props = own ? [{ id: 'given', text: String(own), formula: String(own) }] : m.properties;
  let bad = 0;
  const rows: { property: string; text: string; engine: string; holds: boolean | null; states: number; ms: number; trace?: unknown; note?: string }[] = [];
  const lines: string[] = [`${net.name}: ${m.sys.vars.length} variables, ${m.sys.events.length} events, ${trains} trains`];
  for (const eng of engine === 'both' ? ['explicit', 'symbolic'] : [engine]) {
    const checker = eng === 'explicit' ? new Explicit(m.sys) : new Symbolic(m.sys);
    for (const p of props) {
      let f;
      try { f = parseCtl(p.formula); } catch (e) { throw new Usage((e as Error).message); }
      const t0 = performance.now();
      let r: CheckResult | undefined, note: string | undefined;
      try { r = checker.check(f); if (!r.complete) note = `stopped after ${r.states} states`; } catch (e) { if (e instanceof BddLimit) note = e.message; else if (/unknown proposition/.test((e as Error).message)) throw new Usage((e as Error).message); else throw e; }
      const ms = Math.round(performance.now() - t0);
      const holds = r?.complete ? r.holds : null;
      if (holds !== true) bad++;
      rows.push({ property: p.id, text: p.text, engine: eng, holds, states: r?.states ?? 0, ms, ...(r?.trace ? { trace: r.trace.map((s) => s.event) } : {}), ...(note ? { note } : {}) });
      lines.push(`  ${holds === true ? 'holds ' : holds === false ? 'FAILS ' : 'open  '} ${p.id.padEnd(20)} ${p.text}  [${eng}, ${r?.states ?? '?'} states, ${ms} ms${note ? `, ${note}` : ''}]`);
      if (r?.trace) lines.push(traceText(m, r));
      if (checker instanceof Symbolic && note) break;
    }
  }
  out(x, { network: net.name, variables: m.sys.vars.length, events: m.sys.events.length, trains, results: rows }, () => lines.join('\n'));
  return bad ? 1 : 0;
}
function verifyFaults(x: Args, net: Network, trains: number): number {
  const rows: { fault: string; text: string; planted: number; caught: number; by: string[] }[] = [];
  for (const f of FAULTS) {
    const vs = variants(net, f);
    let caught = 0;
    const by = new Set<string>();
    for (const t of vs) {
      const m = buildModel(net, t, { trains });
      const held = new Symbolic(m.sys).invariants(m.properties.map((p) => parseCtl(p.formula)));
      const failing = m.properties.filter((_, i) => !held[i]);
      if (failing.length) caught++;
      for (const p of failing) by.add(p.id);
    }
    rows.push({ fault: f.id, text: f.text, planted: vs.length, caught, by: [...by] });
  }
  out(x, { network: net.name, faults: rows }, () => rows.map((r) => `${r.fault.padEnd(18)} ${r.planted === 0 ? 'not possible here' : `${r.caught} of ${r.planted} caught`.padEnd(18)} ${r.by.join(', ')}`).join('\n'));
  return 0;
}
function simOptions(x: Args): SimOptions {
  const o: SimOptions = { seed: num(x, 'seed', 1), signalling: x.opt.has('lineside') ? 'lineside' : 'cab' };
  if (x.opt.has('disturb')) o.dwellDelay = { prob: 0.3, mean: 60 };
  if (x.opt.has('failures')) { o.sectionFailures = { perHour: 6, mean: 240 }; o.pointFailures = { perHour: 6, mean: 180 }; o.trainFailures = { perHour: 2, mean: 120 }; }
  if (x.opt.has('replan')) o.replanEvery = num(x, 'replan', 120);
  return o;
}
function timetableOf(x: Args, net: Network) {
  try { return parseTimetable(json<unknown>(x, 2, 'a timetable file'), net); } catch (e) { if (e instanceof Usage) throw e; throw new Usage((e as Error).message); }
}
function doDispatch(x: Args): number {
  const net = loadNet(x);
  const d = attempt(() => dispatch(net, controlTable(net), timetableOf(x, net), { reroute: x.opt.has('reroute'), limit: num(x, 'limit', 2000), objective: x.opt.has('max') ? 'max' : 'sum' }));
  const trains = d.plans.map((p, i) => ({ id: p.spec.id, routes: p.steps.map((s) => s.route.id), start: d.solution.start[i]! }));
  out(x, { delay: d.solution.value, proven: d.solution.proven, bound: d.solution.bound, nodes: d.solution.nodes, trains }, () => [
    `${x.opt.has('max') ? 'largest' : 'total'} delay ${d.solution.value.toFixed(0)} s, ${d.solution.proven ? 'proven least' : `bound ${d.solution.bound.toFixed(0)} s`} for the chosen routes, ${d.solution.nodes} nodes`,
    ...trains.map((t) => `  ${t.id.padEnd(8)} ${t.routes.map((r, k) => `${hms(t.start[2 * k + 1]!)} ${r}`).join('  ')}`)].join('\n'));
  return 0;
}
function attempt<T>(f: () => T): T { try { return f(); } catch (e) { if (e instanceof Usage) throw e; throw new Failed((e as Error).message); } }
function simulate(x: Args): number {
  const net = loadNet(x);
  const table = controlTable(net);
  const d = attempt(() => dispatch(net, table, timetableOf(x, net), { reroute: x.opt.has('reroute'), limit: num(x, 'limit', 500) }));
  const s = new Simulation(net, table, d.plans, d.solution.order, simOptions(x));
  const done = s.run(num(x, 'seconds', 6 * 3600));
  const trains = s.trains.map((t) => ({ id: t.id, entered: t.enteredAt, left: t.doneAt, late: t.plan.spec.due === undefined ? null : Math.max(0, t.doneAt - t.plan.spec.due), energyKWh: +(t.energy / 3.6e6).toFixed(2), regenKWh: +(t.regen / 3.6e6).toFixed(2), calls: t.arrivals }));
  const res = { finished: done, end: s.time, breaches: s.monitor.breaches, checks: s.monitor.checks, interventions: s.interventions, writtenAuthorities: s.authorities, replans: s.replans, trains, ...(x.opt.has('log') ? { log: s.log } : {}) };
  out(x, res, () => [
    `${done ? 'all trains left' : 'NOT FINISHED'} at ${hms(s.time)}; monitor: ${s.monitor.checks} checks, ${s.monitor.breaches.length} breaches; ${s.interventions} protection interventions, ${s.authorities} written authorities, ${s.replans} replans`,
    ...trains.map((t) => `  ${t.id.padEnd(8)} in ${hms(t.entered)}  out ${Number.isFinite(t.left) ? hms(t.left) : '--'}  ${t.late === null ? '' : `late ${t.late.toFixed(0)} s  `}${t.energyKWh} kWh  ${t.calls.map((c) => `${c.station} ${hms(c.arr)}/${hms(c.dep)}`).join(', ')}`),
    ...s.monitor.breaches.slice(0, 10).map((b) => `  BREACH ${hms(b.time)} ${b.rule}: ${b.text}`),
    ...(x.opt.has('log') ? s.log.map((l) => `  ${hms(l.t)} ${l.text}`) : [])].join('\n'));
  return done && s.monitor.breaches.length === 0 ? 0 : 1;
}
function timetable(x: Args): number {
  const raw = json<{ period: number; activities: { from: string; to: string; lo: number; hi: number; w?: number }[] }>(x, 1, 'a periodic problem');
  if (!Number.isInteger(raw.period) || raw.period < 1 || raw.period > 1440 || !Array.isArray(raw.activities)) throw new Usage('expected {"period": whole minutes, "activities": [...]}');
  const names: string[] = [];
  const id = (s: string): number => { let i = names.indexOf(s); if (i < 0) { i = names.length; names.push(s); } return i; };
  const p: Pesp = { n: 0, T: raw.period, names, acts: raw.activities.map((a, k) => {
    if (typeof a.from !== 'string' || typeof a.to !== 'string' || !Number.isInteger(a.lo) || !Number.isInteger(a.hi) || a.hi < a.lo) throw new Usage(`activity ${k}: needs from, to, whole lo <= hi`);
    if (a.w !== undefined && !(typeof a.w === 'number' && a.w >= 0 && a.w < 1e9)) throw new Usage(`activity ${k}: w is a weight, zero or more`);
    return { from: id(a.from), to: id(a.to), lo: a.lo, hi: a.hi, w: a.w ?? 1 };
  }) };
  p.n = names.length;
  const limit = num(x, 'nodes', 300_000);
  const firstTry = solveExact(p, Math.min(limit, 3000));
  if (!firstTry) {
    const again = solveExact(p, limit);
    out(x, { feasible: false, proven: !again }, () => 'infeasible: no timetable fits these activities');
    return 1;
  }
  const improved = moduloSimplex(p, firstTry.pi, 1);
  const s = solveExact(p, limit, improved.pi) ?? improved;
  const best = s.cost <= improved.cost ? s : improved;
  const acts = p.acts.map((a) => ({ from: a.from, to: a.to, lo: a.lo }));
  const real = acts.filter((_, i) => p.acts[i]!.hi - p.acts[i]!.lo < p.T - 1);
  let cyc = NaN, crit: string[] = [], spread: ReturnType<typeof propagateDelays> | undefined;
  try {
    const A = firstOrder(p.n, eventGraph(p.T, best.pi, real));
    const h = howard(A);
    cyc = h.lambda; crit = h.cycle.map((i) => names[i] ?? `(${i})`);
    if (Math.abs(karp(A) - cyc) > 1e-6) throw new Error('the two eigenvalue methods disagree');
    spread = propagateDelays(p.T, best.pi, real, 0.1, 3, 500, 12, 1);
  } catch (e) { if (/disagree/.test((e as Error).message)) throw e; }
  const events = names.map((n, i) => ({ event: n, minute: best.pi[i]! })).sort((a, b) => (a.event < b.event ? -1 : 1));
  out(x, { feasible: true, cost: best.cost, proven: s.proven, nodes: s.nodes, events, cycleTime: cyc, criticalCycle: crit, delays: spread }, () => [
    `weighted slack ${best.cost}${s.proven ? ', proven least' : ' (best found)'}, ${s.nodes} nodes`,
    ...events.map((e) => `  ${String(e.minute).padStart(4)}  ${e.event}`),
    ...(Number.isFinite(cyc) ? [`least cycle time ${cyc.toFixed(2)} of ${p.T} min; critical: ${crit.join(' < ')}`] : []),
    ...(spread ? [`delays (10% of events, mean 3 min): mean total ${spread.meanTotal.toFixed(1)} min, 95% ${spread.p95.toFixed(1)} min, settled within 12 periods ${(100 * spread.settled).toFixed(0)}%`] : []),
    ...p.acts.filter((a) => slack(p, a, best.pi) > 0 && a.w > 0).slice(0, 12).map((a) => `  slack ${slack(p, a, best.pi)}  ${names[a.from]} to ${names[a.to]}`)].join('\n'));
  return 0;
}
function crew(x: Args): number {
  const d = json<{ tasks: Task[]; rules: Rules }>(x, 1, 'a crew file');
  if (!Array.isArray(d.tasks) || !d.rules) throw new Usage('expected {"tasks": [...], "rules": {...}}');
  for (const k of ['maxSpread', 'maxDriving', 'maxStretch', 'breakLen', 'change', 'fixed', 'perMinute'] as const) if (typeof d.rules[k] !== 'number') throw new Usage(`rules.${k} must be a number`);
  for (const t of d.tasks) if (!(Number.isFinite(t.start) && Number.isFinite(t.end) && t.end > t.start)) throw new Usage(`task ${t.id}: end must be after start`);
  const r = scheduleCrew(d.tasks, d.rules);
  out(x, { ...r, duties: r.duties.map((q) => ({ cost: q.cost, tasks: q.tasks.map((i) => d.tasks[i]!.id) })) }, () => [
    `${r.duties.length} duties, cost ${r.cost}, linear bound ${r.lp.toFixed(2)}${r.proven ? ', proven least' : `, gap ${(100 * (r.cost / r.lp - 1)).toFixed(2)}%`}; ${r.columns} columns in ${r.rounds} rounds`,
    ...r.duties.map((q, i) => `  duty ${i + 1}: ${q.tasks.map((t) => d.tasks[t]!.id).join(' ')}  (${q.cost})`),
    ...r.uncovered.map((u) => `  task ${u} breaks the rules by itself`)].join('\n'));
  return r.uncovered.length ? 1 : 0;
}
function rolling(x: Args): number {
  const d = json<{ trips: Trip[]; turn: number; empty?: Record<string, number> }>(x, 1, 'a trips file');
  if (!Array.isArray(d.trips)) throw new Usage('expected {"trips": [...], "turn": minutes}');
  for (const t of d.trips) if (!(Number.isFinite(t.dep) && Number.isFinite(t.arr) && t.arr > t.dep)) throw new Usage(`trip ${t.id}: arr must be after dep`);
  for (const v of [d.turn ?? 0, ...Object.values(d.empty ?? {})]) if (!(typeof v === 'number' && v >= 0)) throw new Usage('turn and empty running times must be numbers, zero or more');
  const r = circulate(d.trips, d.turn ?? 0, (a, b) => d.empty?.[`${a}-${b}`] ?? d.empty?.[`${b}-${a}`] ?? Infinity);
  out(x, r, () => [`${r.vehicles} vehicles${r.certified ? ', optimality certified by reduced costs' : ''}`, ...r.rotations.map((q, i) => `  ${i + 1}: ${q.join(' ')}`)].join('\n'));
  return 0;
}
function journey(x: Args): number {
  const d = json<{ services: Net['services']; change?: Record<string, number>; walks?: Net['walks'] }>(x, 1, 'a services file');
  const [from, to, at] = [x.pos[2], x.pos[3], Number(x.pos[4])];
  if (!from || !to || !Number.isFinite(at)) throw new Usage('journey SERVICES.json FROM TO MINUTE');
  const js = raptor({ services: d.services, change: (s) => (d.change && Object.hasOwn(d.change, s) ? d.change[s]! : 3), walks: d.walks ?? [] }, from, to, at);
  out(x, js, () => (js.length ? js.map((j) => `arrive ${j.arrive}, ${j.transfers} transfers: ${j.legs.map((l) => `${l.service} ${l.from} ${l.dep} - ${l.to} ${l.arr}`).join('; ')}`).join('\n') : 'no journey'));
  return js.length ? 0 : 1;
}
function shunt(x: Args): number {
  const y = json<Yard>(x, 1, 'a yard file');
  if (!Array.isArray(y.caps) || !Array.isArray(y.start) || y.start.length !== y.caps.length || !y.goal) throw new Usage('expected caps, head, start, goal');
  const wagons = [...y.start.flat(), ...y.goal.order];
  if (!wagons.every((w) => typeof w === 'string' && /^[^,|#]+$/.test(w)) || new Set(y.start.flat()).size !== y.start.flat().length) throw new Usage('wagons need different names without , | or #');
  if (!(Number.isInteger(y.head) && y.head >= 1 && y.head <= 100) || !y.caps.every((c, i) => Number.isInteger(c) && c >= y.start[i]!.length)) throw new Usage('head and caps are whole numbers, and every siding holds the wagons that start on it');
  const r = solveYard(y);
  out(x, r ?? null, () => (r ? [`${r.moves.length} moves, ${r.expanded} positions examined`, ...r.moves.map((m, i) => `  ${i + 1}. ${m.kind} ${m.count} ${m.kind === 'take' ? 'from' : 'on'} siding ${m.siding + 1}`)].join('\n') : 'no plan found'));
  return r ? 0 : 1;
}
function drive(x: Args): number {
  const kind = String(x.opt.get('train') ?? 'local');
  const tr = Object.hasOwn(TRAINS, kind) ? TRAINS[kind] : undefined;
  if (!tr) throw new Usage(`--train is one of ${Object.keys(TRAINS).join(', ')}`);
  const L = num(x, 'length', 6000);
  const vmax = Math.min(tr.vmax, num(x, 'vmax', 120) / 3.6);
  const p = { train: tr, profile: { ...flat(L, vmax), grades: [{ at: 0, permille: num(x, 'gradient', 0) }] }, vmax, rho: num(x, 'regen', 0) };
  if (!(L >= 200 && vmax > 2 && p.rho >= 0 && p.rho < 1)) throw new Usage('length >= 200, vmax > 7 km/h, 0 <= regen < 1');
  const s = x.opt.has('time') ? solveTime(p, num(x, 'time', 0)) : solveLambda(p, 1);
  const front = pareto(p, 9).map((q) => ({ time: q.time, kWh: q.energy / 3.6e6 }));
  out(x, { time: s.time, kWh: s.energy / 3.6e6, lambda: s.lambda, phases: s.phases, steep: s.steep, pareto: front }, () => [
    `${s.time.toFixed(1)} s, ${(s.energy / 3.6e6).toFixed(2)} kWh at the wheel${s.steep ? ' (gradient too steep to hold speed somewhere: not exact)' : ''}`,
    ...s.phases.map((f) => `  ${f.mode.padEnd(7)} ${f.x0.toFixed(1).padStart(8)} m to ${f.x1.toFixed(1).padStart(8)} m   ${(f.v0 * 3.6).toFixed(1).padStart(6)} to ${(f.v1 * 3.6).toFixed(1).padStart(6)} km/h   ${f.time.toFixed(1)} s`),
    'time and energy trade-off:', ...front.map((q) => `  ${q.time.toFixed(0).padStart(6)} s  ${q.kWh.toFixed(2).padStart(7)} kWh`)].join('\n'));
  return 0;
}
function gen(x: Args): number {
  for (const [k, lo, hi] of [['stations', 1, 500], ['loops', 2, 12], ['blocks', 1, 10]] as const) { const v = num(x, k, lo); if (!Number.isInteger(v) || v < lo || v > hi) throw new Usage(`--${k} is a whole number from ${lo} to ${hi}`); }
  print(generate({ stations: num(x, 'stations', 3), loops: num(x, 'loops', 2), double: x.opt.has('double'), blocks: num(x, 'blocks', 1), token: x.opt.has('token'), seed: num(x, 'seed', 1) }));
  return 0;
}
function draw(x: Args): number {
  const svg = drawSvg(loadNet(x));
  const o = x.opt.get('o');
  if (typeof o === 'string') writeFileSync(o, svg); else print(svg);
  return 0;
}

const COMMANDS: Record<string, (x: Args) => number> = {
  check, verify, draw, simulate, timetable, crew, rolling, journey, shunt, drive, dispatch: doDispatch, generate: gen,
  table: (x) => { const t = controlTable(loadNet(x)); out(x, [...t.rows.values()], () => tableText(t)); return 0; },
  format: (x) => { print(serialize(loadNet(x))); return 0; },
};
export function main(argv: string[]): number {
  try {
    const x = parseArgs(argv);
    const c = x.pos[0];
    if (!c || x.opt.has('help')) { print(HELP); return c || x.opt.has('help') ? 0 : 2; }
    const f = Object.hasOwn(COMMANDS, c) ? COMMANDS[c] : undefined;
    if (!f) throw new Usage(`unknown command ${c}`);
    return f(x);
  } catch (e) {
    if (e instanceof Failed) { process.stderr.write(e.message + '\n'); return 1; }
    if (e instanceof Usage) { process.stderr.write(`railhead: ${e.message}\n`); return 2; }
    if (process.env.RAILHEAD_DEBUG) throw e;
    process.stderr.write(`railhead: this input cannot be used (${(e as Error).message}); set RAILHEAD_DEBUG=1 for a trace\n`);
    return 2;
  }
}
process.exitCode = main(process.argv.slice(2));
