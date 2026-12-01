/** Timetables on the network: paths as route sequences, and the job-shop view used for dispatching. */
import { el, sectionOf, signalAfter, travId, type Network, type Trav } from '../net/model.js';
import type { ControlTable, Route } from '../ixl/routes.js';
import { TRAINS } from '../train/train.js';
import { solveAlt, solveWithRoutes, type AltSolution, type Job, type Op } from '../tt/altgraph.js';

export interface Stop { station: string; dep: number; dwell?: number }
export interface TrainSpec { id: string; type: string; from: string; to: string; enter: number; stops: Stop[]; due?: number }
export interface Timetable { trains: TrainSpec[] }
export interface Step { route: Route; stop?: Stop }
export interface TrainPlan { spec: TrainSpec; first: Trav; steps: Step[]; length: number }

export function parseTimetable(json: unknown, net: Network): Timetable {
  const bad = (m: string): never => { throw new Error(`timetable: ${m}`); };
  const o = json as { trains?: unknown };
  if (!o || !Array.isArray(o.trains)) return bad('expected an object with "trains"');
  const ends = [...net.boundaries.values()].filter((b) => b.kind === 'boundary').map((b) => b.id);
  const stations = new Set([...net.platforms.values()].map((p) => p.station));
  const seen = new Set<string>();
  const time = (v: unknown, what: string): number => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const m = typeof v === 'string' ? /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v) : null;
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : bad(`${what}: cannot read a time from ${JSON.stringify(v)}`);
  };
  return { trains: o.trains.map((raw: Record<string, unknown>) => {
    const id = String(raw.id ?? bad('a train has no id'));
    if (seen.has(id)) bad(`train ${id} appears twice`);
    seen.add(id);
    const type = String(raw.type ?? 'local');
    if (!Object.hasOwn(TRAINS, type)) bad(`${id}: unknown type ${type}`);
    for (const k of ['from', 'to'] as const) if (!ends.includes(String(raw[k]))) bad(`${id}: unknown boundary ${String(raw[k])}`);
    const stops = (Array.isArray(raw.stops) ? raw.stops : []).map((s: Record<string, unknown>) => {
      if (!stations.has(String(s.station))) bad(`${id}: unknown station ${String(s.station)}`);
      return { station: String(s.station), dep: time(s.dep, `${id} at ${String(s.station)}`), dwell: s.dwell === undefined ? 30 : typeof s.dwell === 'number' && s.dwell >= 0 && s.dwell < 1e5 ? s.dwell : bad(`${id} at ${String(s.station)}: dwell must be a number of seconds`) };
    });
    const t: TrainSpec = { id, type, from: String(raw.from), to: String(raw.to), enter: time(raw.enter, id), stops };
    if (raw.due !== undefined) t.due = time(raw.due, id);
    return t;
  }) };
}

/** Route sequences for a train: the shortest, then the shortest keeping to each platform number, then other short ones. */
export function pathOptions(net: Network, table: ControlTable, spec: TrainSpec, keep = 4): TrainPlan[] {
  const rank = new Map<string, number>(); // platform track -> its number at its station
  const count = new Map<string, number>();
  for (const p of net.platforms.values()) { const k = count.get(p.station) ?? 0; rank.set(p.track, k); count.set(p.station, k + 1); }
  const most = Math.max(0, ...count.values());
  const base = searchPaths(net, table, spec, keep, () => 0);
  const out: TrainPlan[] = base.slice(0, 1);
  const key = (p: TrainPlan): string => p.steps.map((s) => s.route.id).join();
  const add = (p: TrainPlan | undefined): void => { if (p && out.length < keep && !out.some((q) => key(q) === key(p))) out.push(p); };
  for (let k = 0; k < most; k++) add(searchPaths(net, table, spec, 2, (t) => { const r = rank.get(t.el); return r === undefined || r === k ? 0 : 1e5; })[0]);
  for (const p of base.slice(1)) add(p);
  return out;
}
function searchPaths(net: Network, table: ControlTable, spec: TrainSpec, keep: number, penalty: (last: Trav) => number): TrainPlan[] {
  const b = [...net.boundaries.values()].find((q) => q.id === spec.from && q.kind === 'boundary');
  if (!b) return [];
  const first: Trav = { el: b.el, from: b.port, to: b.port === 'a' ? 'b' : 'a' };
  const out: TrainPlan[] = [];
  interface Node { trav: Trav; at: number; steps: Step[]; len: number; seen: Set<string> }
  const stationAt = (t: Trav): string | undefined => { for (const p of net.platforms.values()) if (p.track === t.el) return p.station; return undefined; };
  let layer: Node[] = [{ trav: first, at: 0, steps: [], len: el(net, first.el).length, seen: new Set() }];
  for (let d = 0; d < 400 && layer.length && out.length < keep * 8; d++) {
    const next: Node[] = [];
    for (const n of layer) {
      const s = signalAfter(net, n.trav);
      if (!s) continue;
      for (const r of table.routes.values()) {
        if (r.entry !== s.id) continue;
        const last = r.path[r.path.length - 1]!;
        if (n.seen.has(travId(last))) continue;
        const len = n.len + r.length + penalty(last);
        const st = stationAt(last);
        const want = spec.stops[n.at];
        const stop = st !== undefined && want && st === want.station ? want : undefined;
        const steps = [...n.steps, stop ? { route: r, stop } : { route: r }];
        const at = n.at + (stop ? 1 : 0);
        if (r.exitKind === 'boundary') { if (r.exit === spec.to && at === spec.stops.length) out.push({ spec, first, steps, length: len }); continue; }
        if (r.exitKind === 'buffer') continue;
        next.push({ trav: last, at, steps, len, seen: new Set([...n.seen, travId(last)]) });
      }
    }
    // Beam: keep the shortest few per place.
    next.sort((x, y) => y.at - x.at || x.len - y.len);
    const per = new Map<string, number>();
    layer = next.filter((n) => { const k = `${travId(n.trav)}/${n.at}`; const c = per.get(k) ?? 0; per.set(k, c + 1); return c < keep; });
  }
  return out.sort((x, y) => x.length - y.length || (x.steps.map((s) => s.route.id).join() < y.steps.map((s) => s.route.id).join() ? -1 : 1)).slice(0, keep);
}

/** Minimum time over a route, from limits and a coarse allowance for starting or stopping. */
export function routeTime(net: Network, r: Route, type: string, stops: boolean): number {
  const t = TRAINS[type]!;
  let s = 0;
  for (const p of r.path) { const e = el(net, p.el); s += e.length / Math.min(e.speed / 3.6, t.vmax); }
  return s + (stops ? 25 : 0);
}

/** Operations: an approach, then for each route the run over it and the stay in its last section, then the exit. */
export function jobOf(net: Network, plan: TrainPlan): Job {
  const { spec } = plan;
  const type = TRAINS[spec.type]!;
  const ops: Op[] = [];
  const e0 = el(net, plan.first.el);
  ops.push({ id: `${spec.id}#0`, resources: [sectionOf(net, plan.first.el)], run: e0.length / Math.min(e0.speed / 3.6, type.vmax), clear: 5, release: spec.enter });
  plan.steps.forEach((s, k) => {
    const r = s.route;
    const last = r.sections[r.sections.length - 1]!;
    const block = r.blocks.map((b) => (b.kind === 'token' ? `token:${b.block}` : `dir:${b.block}:${b.dir}`));
    const all = [...new Set([...r.sections, ...(r.overlaps[0]?.sections ?? []), ...block])];
    ops.push({ id: `${spec.id}#${2 * k + 1}`, resources: all, run: routeTime(net, r, spec.type, s.stop !== undefined), clear: 8, release: 0 });
    // A train longer than the last track also stands across the sections behind it.
    const stand: string[] = [];
    let back = type.length + 10;
    for (let i = r.path.length - 1; i >= 0 && back > 0; i--) {
      const e = el(net, r.path[i]!.el);
      if (!stand.includes(e.section)) stand.push(e.section);
      back -= e.length;
    }
    const inBlock = r.blocks.filter((b) => net.blocks.get(b.block)!.sections.includes(last)).map((b) => (b.kind === 'token' ? `token:${b.block}` : `dir:${b.block}:${b.dir}`));
    const berth: Op = { id: `${spec.id}#${2 * k + 2}`, resources: r.exitKind === 'boundary' ? [] : [...stand, ...inBlock], run: s.stop ? s.stop.dwell ?? 30 : 0, clear: type.length / 12, release: 0 };
    ops.push(berth);
    if (s.stop) { // the next operation cannot begin before the booked departure
      berth.due = s.stop.dep - (s.stop.dwell ?? 30);
      berth.weight = 1;
    }
    const prev = plan.steps[k - 1];
    if (prev?.stop) ops[2 * k + 1]!.release = Math.max(ops[2 * k + 1]!.release, prev.stop.dep);
  });
  const exit = ops[ops.length - 1]!;
  if (spec.due !== undefined) exit.due = spec.due;
  return { id: spec.id, ops };
}

export interface Dispatch { plans: TrainPlan[]; solution: AltSolution; tried: number }
/** Chooses routes and orders for a whole timetable. Throws when a train has no path or no plan is found. */
export function dispatch(net: Network, table: ControlTable, tt: Timetable, opt: { reroute?: boolean; limit?: number; objective?: 'max' | 'sum' } = {}): Dispatch {
  const options = tt.trains.map((s) => {
    const o = pathOptions(net, table, s, opt.reroute ? 2 : 1);
    if (o.length === 0) throw new Error(`no path for train ${s.id} from ${s.from} to ${s.to}`);
    return o;
  });
  // Without rerouting still spread stopping trains over platforms: try first choices, then alternatives on failure.
  const objective = opt.objective ?? 'sum';
  if (opt.reroute && options.reduce((p, o) => p * o.length, 1) <= 4096) {
    const r = solveWithRoutes(options.map((o) => o.map((q) => jobOf(net, q))), objective, opt.limit ?? 3000);
    if (!r) throw new Error('no conflict-free plan was found');
    return { plans: r.choice.map((c, i) => options[i]![c]!), solution: r.solution, tried: r.tried };
  }
  // Greedy insertion of route choices for larger cases: fix trains one at a time.
  const all = tt.trains.map((s) => pathOptions(net, table, s, 4));
  const chosen: TrainPlan[] = [];
  let solution: AltSolution | undefined;
  let tried = 0;
  for (const opts of all) {
    let best: { p: TrainPlan; s: AltSolution } | undefined;
    for (const p of opts) {
      tried++;
      const s = solveAlt({ jobs: [...chosen, p].map((q) => jobOf(net, q)), objective }, opt.limit ?? 400);
      if (s && (!best || s.value < best.s.value - 1e-6)) best = { p, s };
      if (best && best.s.value < 1e-6) break;
    }
    if (!best) throw new Error(`no conflict-free plan was found for ${opts[0]!.spec.id}`);
    chosen.push(best.p);
    solution = best.s;
  }
  return { plans: chosen, solution: solution!, tried };
}
