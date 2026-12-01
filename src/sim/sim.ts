/**
 * Deterministic microsimulation: continuous train motion between exactly located events, under the verified
 * interlocking logic, following a dispatch plan, with seeded delays and equipment failures.
 */
import { Rng } from '../core/util.js';
import { across, el, following, gradeAt, needs, sectionOf, signalAfter, travId, type Network, type Trav } from '../net/model.js';
import { chainage } from '../net/layout.js';
import type { ControlTable, Route } from '../ixl/routes.js';
import { davis, effort, G, inertia, TRAINS, type TrainType } from '../train/train.js';
import { intervene, supervise } from '../signal/braking.js';
import { Interlocking } from './runtime.js';
import { Monitor } from './monitor.js';
import { jobOf, type TrainPlan } from './plan.js';
import { solveAlt, type Job } from '../tt/altgraph.js';

export interface SimOptions {
  dt?: number; seed?: number; signalling?: 'cab' | 'lineside'; protection?: boolean;
  dwellDelay?: { prob: number; mean: number }; sectionFailures?: { perHour: number; mean: number };
  pointFailures?: { perHour: number; mean: number }; trainFailures?: { perHour: number; mean: number };
  inattentive?: string[]; autoRoutes?: boolean; replanEvery?: number;
}
export interface SimTrain {
  id: string; type: TrainType; plan: TrainPlan; state: 'waiting' | 'running' | 'done';
  body: Trav[]; offset: number; v: number; a: number; step: number; // step: index of the last route entered, -1 on approach
  served: Set<number>; departAt: number; standing: number; op: number; opStart: number[];
  authority: Route | undefined; known: number; knownFor: string; enteredAt: number; doneAt: number;
  arrivals: { station: string; arr: number; dep: number; booked: number }[]; energy: number; regen: number; failedUntil: number; braking: 'none' | 'service' | 'emergency';
  trace: { t: number; x: number }[]; moved: number;
}
export interface LogLine { t: number; text: string }
const SIGHT = 250;
const STOP_SHORT = 8;

export class Simulation {
  readonly ixl: Interlocking;
  readonly monitor: Monitor;
  readonly trains: SimTrain[];
  readonly log: LogLine[] = [];
  time: number;
  private rng: Rng;
  private before = new Map<string, string[]>(); // op -> ops that must be finished first
  private jobs: Map<string, Job>;
  readonly failedSections = new Map<string, number>();
  private chain: Map<string, number>;
  private clearedAt = new Map<string, number>();
  interventions = 0; reversions = 0; authorities = 0; replans = 0;
  private lastPlan: number;
  readonly dt: number;

  constructor(readonly net: Network, readonly table: ControlTable, plans: TrainPlan[], order: [string, string][], readonly opt: SimOptions = {}) {
    this.ixl = new Interlocking(net, table);
    this.monitor = new Monitor(net);
    this.rng = new Rng(opt.seed ?? 1);
    this.dt = opt.dt ?? 0.5;
    this.chain = chainage(net);
    this.trains = plans.map((p) => this.make(p));
    this.jobs = new Map(plans.map((p) => [p.spec.id, jobOf(net, p)]));
    this.setOrder(order);
    this.time = Math.min(...plans.map((p) => p.spec.enter), Infinity);
    if (!Number.isFinite(this.time)) this.time = 0;
    this.lastPlan = this.time;
  }
  private make(p: TrainPlan): SimTrain {
    return {
      id: p.spec.id, type: TRAINS[p.spec.type]!, plan: p, state: 'waiting', body: [], offset: 0, v: 0, a: 0, step: -1, served: new Set(), departAt: -1, standing: 0, op: -1, opStart: [],
      authority: undefined, known: 0, knownFor: '', enteredAt: NaN, doneAt: NaN, arrivals: [], energy: 0, regen: 0, failedUntil: -1, braking: 'none', trace: [], moved: 0,
    };
  }
  /** Adds a train while running. With automatic working it is refused when no order of trains lets everyone through. */
  addTrain(p: TrainPlan): boolean {
    const t = this.make(p);
    this.trains.push(t);
    this.jobs.set(t.id, jobOf(this.net, p));
    if (this.opt.autoRoutes !== false && !this.replan(60)) { this.trains.pop(); this.jobs.delete(t.id); return false; }
    return true;
  }
  /** Drops finished trains, for endless running. */
  forget(): void {
    for (let i = this.trains.length - 1; i >= 0; i--) if (this.trains[i]!.state === 'done') { this.jobs.delete(this.trains[i]!.id); this.trains.splice(i, 1); }
    if (this.log.length > 400) this.log.splice(0, 200);
  }
  failSection(s: string, seconds: number): void { this.failedSections.set(s, this.time + seconds); this.say(`section ${s} fails and shows occupied`); this.refreshOccupancy(); }
  failPoints(p: string, seconds: number): void { this.ixl.failed.add(p); this.ixl.undetected.set(p, this.time + seconds); this.say(`points ${p} lose detection`); }
  setOrder(order: [string, string][]): void {
    this.before.clear();
    for (const [i, j] of order) this.before.set(j, [...(this.before.get(j) ?? []), i]);
  }
  private say(text: string): void { this.log.push({ t: this.time, text }); }
  private opDone(id: string): boolean {
    const i = id.lastIndexOf('#');
    const t = this.trains.find((q) => q.id === id.slice(0, i));
    if (!t || t.state === 'done') return true;
    return t.op > Number(id.slice(i + 1));
  }
  /** Whether the plan lets the train start this operation now. */
  mayStart(t: SimTrain, op: number): boolean { return (this.before.get(`${t.id}#${op}`) ?? []).every((o) => this.opDone(o)); }

  private beginOp(t: SimTrain, op: number): void {
    if (op <= t.op) return;
    t.op = op; t.opStart[op] = this.time;
  }
  private occupiedSections(): Set<string> {
    const s = new Set<string>();
    for (const t of this.trains) for (const b of t.body) s.add(sectionOf(this.net, b.el));
    return s;
  }
  private refreshOccupancy(): void {
    const now = this.occupiedSections();
    for (const s of this.failedSections.keys()) now.add(s);
    const old = this.ixl.occupied;
    let changed = old.size !== now.size;
    if (!changed) for (const s of now) if (!old.has(s)) { changed = true; break; }
    if (!changed) return;
    old.clear();
    for (const s of now) old.add(s);
    this.ixl.touch();
  }
  /** Distance in metres from the left edge, for train graphs. */
  position(t: SimTrain): number {
    const h = t.body[t.body.length - 1];
    if (!h) return NaN;
    const a = this.chain.get(`${h.el}.${h.from}`)!, b = this.chain.get(`${h.el}.${h.to}`)!;
    const f = Math.min(1, t.offset / el(this.net, h.el).length);
    return a + (b - a) * f;
  }

  private enter(): void {
    for (const t of this.trains) {
      if (t.state !== 'waiting' || t.plan.spec.enter > this.time || !this.mayStart(t, 0)) continue;
      const f = t.plan.first;
      const s = sectionOf(this.net, f.el);
      if (this.ixl.occupied.has(s) || this.ixl.lockedBy(s) || this.ixl.overlapOn(s)) continue;
      t.state = 'running';
      t.body = [f]; t.offset = 0; t.enteredAt = this.time;
      const d = this.authority(t).distance;
      t.v = Math.min(el(this.net, f.el).speed / 3.6, t.type.vmax, Math.sqrt(2 * 0.6 * t.type.service * Math.max(0, d - 50)));
      this.beginOp(t, 0);
      this.say(`${t.id} enters at ${t.plan.spec.from}`);
      this.refreshOccupancy();
    }
  }
  /** End of authority measured from the head, with speed targets on the way. `hops` limits how many signals are seen through. */
  private authority(t: SimTrain, hops = 99): { distance: number; targets: { d: number; v: number }[]; signal: string; grade: number } {
    let cur = t.body[t.body.length - 1]!;
    const here = el(this.net, cur.el);
    let d = here.length - t.offset;
    const targets: { d: number; v: number }[] = [];
    let grade = Math.min(gradeAt(here, cur, t.offset), gradeAt(here, cur, here.length));
    for (let k = 0; k < 400; k++) {
      const s = signalAfter(this.net, cur);
      if (s) {
        const r = this.ixl.cleared(s.id);
        const auth = t.authority && t.authority.entry === s.id;
        if (!r && !auth) return { distance: d, targets, signal: s.id, grade };
        if (--hops < 0) return { distance: d, targets, signal: s.id, grade };
      }
      const n = following(this.net, cur).find((f) => { const q = needs(this.net, f); return !q || this.ixl.get(`pos.${f.el}`) === (q === 'R'); });
      if (!n) return { distance: across(this.net, cur.el, cur.to) ? d : this.net.boundaries.get(`${cur.el}.${cur.to}`)?.kind === 'boundary' ? Infinity : d, targets, signal: '', grade };
      const e = el(this.net, n.el);
      targets.push({ d, v: e.speed / 3.6 });
      grade = Math.min(grade, gradeAt(e, n, 0), gradeAt(e, n, e.length));
      d += e.length;
      cur = n;
      if (d > 6000) return { distance: Infinity, targets, signal: '', grade };
    }
    return { distance: d, targets, signal: '', grade };
  }
  private stopPoint(t: SimTrain): number | undefined {
    const st = t.plan.steps[t.step];
    if (!st?.stop || t.served.has(t.step)) return undefined;
    let d = -t.offset;
    const at = st.route.path.findIndex((p) => travId(p) === travId(t.body[t.body.length - 1]!));
    if (at < 0) return undefined;
    for (let i = at; i < st.route.path.length; i++) d += el(this.net, st.route.path[i]!.el).length;
    return d - STOP_SHORT;
  }
  localLimit(t: SimTrain): number {
    let v = t.type.vmax;
    for (const b of t.body) v = Math.min(v, el(this.net, b.el).speed / 3.6);
    return v;
  }
  private drive(t: SimTrain): void {
    const dt = this.dt;
    const look = this.opt.signalling === 'lineside' ? this.lineside(t) : this.authority(t);
    const ty = t.type;
    const sv = this.stopPoint(t);
    const bGrade = (G * look.grade) / 1000;
    const b = Math.max(0.15, 0.7 * ty.service + Math.min(0, bGrade));
    const cap = (d: number, v: number): number => {
      const room = d - t.v * dt * 1.5;
      return room <= 0 ? v : Math.sqrt(v * v + 2 * b * room);
    };
    let want = this.localLimit(t);
    if (t.authority) want = Math.min(want, 15 / 3.6);
    const careless = this.opt.inattentive?.includes(t.id) ?? false;
    for (const q of look.targets) want = Math.min(want, cap(q.d, q.v));
    if (look.distance < Infinity && !careless) want = Math.min(want, cap(look.distance - STOP_SHORT, 0));
    if (sv !== undefined) want = Math.min(want, cap(sv, 0));
    if (t.failedUntil > this.time) want = 0;
    if (t.departAt >= 0 && this.time < t.departAt) want = 0;
    // Creep up to a stopping point rather than halting short of it.
    const aim = Math.min(sv ?? Infinity, careless ? Infinity : look.distance - STOP_SHORT);
    if (want < 1 && aim > 3 && t.failedUntil <= this.time && !(t.departAt >= 0 && this.time < t.departAt)) want = 1;
    // Supervision by the protection equipment, on the true end of authority.
    let atEnd = false;
    if (this.opt.protection !== false) {
      const eoa = this.opt.signalling === 'lineside' ? this.authority(t) : look;
      if (eoa.distance < Infinity) {
        atEnd = eoa.distance < 4;
        const c = supervise({ service: ty.service * 0.9, emergency: ty.emergency * 0.9, jerk: ty.jerk * 2, tReact: 1, tBrake: 1, margin: 2 }, Math.max(0, eoa.distance - 1), 0, Math.min(0, look.grade));
        const k = t.v < 1.5 ? (eoa.distance < 4 ? 'emergency' : 'none') : intervene(c, t.v);
        if (k === 'emergency' || k === 'service') { if (t.braking === 'none' && t.v > 0.05) { this.interventions++; this.say(`${t.id}: ${k} brake applied by train protection`); } if (t.braking !== 'emergency') t.braking = k; }
      }
      if (t.braking !== 'none') { want = 0; if (t.v < 0.05 && !atEnd) t.braking = 'none'; }
    }
    let force = 0;
    const M = inertia(ty);
    const res = davis(ty, t.v) * (t.v > 0.01 ? 1 : 0) + this.gradeForce(t);
    let a = (want - t.v) / dt;
    if (a > 0) { const top = Math.min((effort(ty, t.v) - res) / M, t.a + 2 * ty.jerk * dt, 1.3); a = Math.min(a, top); }
    const brakeMax = t.braking === 'emergency' ? ty.emergency : ty.service;
    a = Math.max(a, -(brakeMax + Math.min(0, res / M)));
    if (t.v + a * dt < 0) a = -t.v / dt;
    force = M * a + res;
    const s = t.v * dt + (a * dt * dt) / 2;
    if (force > 0) t.energy += (force * s) / ty.eff; else t.regen += -force * s * ty.regen;
    const v0 = t.v;
    t.a = a;
    t.v = Math.max(0, v0 + a * dt);
    this.advance(t, s, v0, a);
    t.standing = t.v < 0.02 ? t.standing + dt : 0;
  }
  private lineside(t: SimTrain): ReturnType<Simulation['authority']> {
    // The driver renews what he knows only in sight of the next signal.
    const full = this.authority(t, 0);
    const toSignal = full.distance;
    const sig = full.signal;
    if (t.knownFor !== sig && t.known <= toSignal) { t.known = toSignal; t.knownFor = sig; }
    if (toSignal <= SIGHT || t.v < 0.1) {
      const asp = this.net.signals.get(sig)?.aspects ?? 3;
      const seen = this.authority(t, asp - 1);
      t.known = seen.distance; t.knownFor = sig;
      return seen;
    }
    return { ...this.authority(t), distance: Math.max(t.known, toSignal === Infinity ? Infinity : 0) };
  }
  private gradeForce(t: SimTrain): number {
    let left = t.type.length, sum = 0;
    for (let i = t.body.length - 1; i >= 0 && left > 0; i--) {
      const b = t.body[i]!;
      const e = el(this.net, b.el);
      const l = Math.min(left, i === t.body.length - 1 ? t.offset : e.length);
      sum += gradeAt(e, b, e.length / 2) * l;
      left -= l;
    }
    return (t.type.mass * G * sum) / Math.max(1, t.type.length) / 1000;
  }
  /** Moves the head by s, crossing element boundaries at exactly located times. */
  private advance(t: SimTrain, s: number, v0: number, a: number): void {
    t.moved += s; t.known -= s;
    let done = 0;
    for (;;) {
      const head = t.body[t.body.length - 1]!;
      const e = el(this.net, head.el);
      const room = e.length - t.offset;
      if (s - done < room - 1e-9) { t.offset += s - done; break; }
      const n = following(this.net, head).find((f) => { const q = needs(this.net, f); return !q || this.ixl.get(`pos.${f.el}`) === (q === 'R'); });
      if (!n) {
        if (this.net.boundaries.get(`${head.el}.${head.to}`)?.kind === 'boundary') { t.offset += s - done; break; }
        t.offset = e.length; t.v = 0; // buffer stop or points set against
        break;
      }
      done += room;
      const at = this.time + crossing(v0, a, done);
      const sig = signalAfter(this.net, head);
      if (sig) this.passSignal(t, sig.id, at);
      t.body.push(n);
      t.offset = 0;
      const st = t.plan.steps[t.step];
      if (st && travId(n) === travId(st.route.path[st.route.path.length - 1]!)) this.beginOp(t, 2 * t.step + 2);
      this.refreshOccupancy();
    }
    // Trim the tail.
    let len = t.offset;
    for (let i = 0; i < t.body.length - 1; i++) len += el(this.net, t.body[i]!.el).length;
    while (t.body.length > 1 && len - el(this.net, t.body[0]!.el).length >= t.type.length) { len -= el(this.net, t.body[0]!.el).length; t.body.shift(); }
    const h = t.body[t.body.length - 1]!;
    if (t.body.length === 1 && t.offset >= el(this.net, h.el).length + t.type.length) { t.state = 'done'; t.doneAt = this.time; t.body = []; this.say(`${t.id} leaves at ${t.plan.spec.to}`); }
  }
  private passSignal(t: SimTrain, sig: string, at: number): void {
    let r = this.ixl.cleared(sig);
    if (!r && t.authority?.entry === sig) r = t.authority;
    if (!r) {
      // A signal that a failure put back in the driver's face: the route is still locked for this train.
      r = [...this.table.routes.values()].find((q) => q.entry === sig && this.ixl.fullyLocked(q) && !this.ixl.get(`used.${q.id}`) && this.time - (this.clearedAt.get(q.id) ?? -1e9) < 120);
      if (r) { this.reversions++; t.authority = r; this.say(`${t.id} passes ${sig}, which went back to danger too late to stop`); }
      else { this.say(`${t.id} PASSES ${sig} AT DANGER`); return; }
    }
    this.ixl.passed(r);
    const k = t.plan.steps.findIndex((s, i) => i > t.step && s.route.id === r.id);
    t.step = k >= 0 ? k : t.step;
    if (k >= 0) this.beginOp(t, 2 * k + 1);
    this.log.push({ t: at, text: `${t.id} passes ${sig} on ${r.id}` });
  }
  private stationWork(t: SimTrain): void {
    const st = t.plan.steps[t.step];
    if (t.authority && t.step >= 0 && t.plan.steps[t.step]!.route !== t.authority && !t.authority.path.some((p) => t.body.some((b) => b.el === p.el)) && t.authority !== t.plan.steps[t.step + 1]?.route) t.authority = undefined;
    if (!st?.stop || t.served.has(t.step)) return;
    const d = this.stopPoint(t);
    if (t.departAt < 0) {
      if (t.v > 0.02 || d === undefined || d > 12) return;
      const o = this.opt.dwellDelay;
      const extra = o && this.rng.next() < o.prob ? this.rng.exp(o.mean) : 0;
      t.departAt = Math.max(this.time + (st.stop.dwell ?? 30) + extra, st.stop.dep);
      t.arrivals.push({ station: st.stop.station, arr: this.time, dep: t.departAt, booked: st.stop.dep });
      this.say(`${t.id} stands at ${st.stop.station}${extra > 1 ? `, held ${extra.toFixed(0)} s` : ''}`);
    } else if (this.time >= t.departAt) {
      t.served.add(t.step); t.departAt = -1;
      this.say(`${t.id} ready to leave ${st.stop.station}`);
    }
  }
  private setRoutes(t: SimTrain): void {
    for (let k = t.step + 1; k <= t.step + 3 && k < t.plan.steps.length; k++) {
      const prev = t.plan.steps[k - 1];
      if (prev?.stop && !t.served.has(k - 1) && !(k - 1 === t.step && t.departAt >= 0 && this.time >= t.departAt - 15)) return;
      const r = t.plan.steps[k]!.route;
      if (this.ixl.isSet(r)) { if (!this.ixl.get(`sig.${r.id}`)) return; continue; }
      if (!this.mayStart(t, 2 * k + 1) || !this.mayStart(t, 2 * k + 2)) return;
      if (!this.ixl.setRoute(r, this.time)) return;
    }
  }
  private degraded(t: SimTrain): void {
    // After a long stand at a signal that cannot clear because of a failure, the signaller gives written authority.
    if (t.standing < 90 || t.departAt >= 0 || t.authority) return;
    const r = t.plan.steps[t.step + 1]?.route;
    if (!r || this.ixl.get(`sig.${r.id}`) || !this.ixl.fullyLocked(r) || this.ixl.get(`used.${r.id}`)) return;
    const fault = r.sections.some((s) => this.failedSections.has(s)) || [...r.points, ...r.flank].some((n) => this.ixl.failed.has(n.points));
    if (!fault) return;
    for (const q of this.trains) if (q !== t) for (const b of q.body) if (r.sections.includes(sectionOf(this.net, b.el)) || r.overlaps.some((o) => o.sections.includes(sectionOf(this.net, b.el)))) return;
    if (![...r.points, ...r.flank].every((n) => this.ixl.get(`pos.${n.points}`) === (n.pos === 'R'))) return;
    t.authority = r; this.authorities++;
    this.say(`${t.id} gets written authority to pass ${r.entry} at caution`);
  }
  private failures(): void {
    const p = (perHour: number): boolean => this.rng.next() < (perHour * this.dt) / 3600;
    const o = this.opt;
    if (o.sectionFailures && p(o.sectionFailures.perHour)) {
      const s = this.rng.pick([...new Set([...this.net.elements.values()].map((e) => e.section))]);
      this.failedSections.set(s, this.time + this.rng.exp(o.sectionFailures.mean));
      this.say(`section ${s} fails and shows occupied`);
      this.refreshOccupancy();
    }
    for (const [s, at] of this.failedSections) if (this.time >= at) { this.failedSections.delete(s); this.say(`section ${s} repaired`); this.refreshOccupancy(); }
    if (o.pointFailures && p(o.pointFailures.perHour)) {
      const ps = [...this.net.elements.values()].filter((e) => e.kind === 'points');
      if (ps.length) {
        const q = this.rng.pick(ps).id;
        this.ixl.failed.add(q); this.ixl.undetected.set(q, this.time + this.rng.exp(o.pointFailures.mean));
        this.say(`points ${q} lose detection`);
      }
    }
    for (const q of this.ixl.failed) if ((this.ixl.undetected.get(q) ?? -1) <= this.time) { this.ixl.failed.delete(q); this.say(`points ${q} detected again`); this.ixl.touch(); }
    if (o.trainFailures && p(o.trainFailures.perHour)) {
      const run = this.trains.filter((t) => t.state === 'running');
      if (run.length) { const t = this.rng.pick(run); t.failedUntil = this.time + this.rng.exp(o.trainFailures.mean); this.say(`${t.id} fails for ${(t.failedUntil - this.time).toFixed(0)} s`); }
    }
  }
  /** Conflict detection and resolution on the state as it is: solves the remaining job shop again. */
  replan(limit = 600): boolean {
    const live = this.trains.filter((t) => t.state !== 'done');
    const jobs = live.map((t): Job => {
      const ops = this.jobs.get(t.id)!.ops;
      const k = Math.max(0, t.op);
      return { id: t.id, ops: ops.slice(k).map((o, i) => {
        if (t.op < 0 || i > 0) return { ...o, release: Math.max(o.release, i === 0 ? this.time : 0) };
        // The running operation began in the past; let it last at least until now.
        return { ...o, started: true, release: t.opStart[k] ?? this.time, run: Math.max(5, o.run, this.time - (t.opStart[k] ?? this.time) + 5) };
      }) };
    });
    const s = solveAlt({ jobs, objective: 'sum' }, limit);
    this.replans++;
    if (!s) return false;
    // Keep finished history out, take the new orders for everything still open.
    this.setOrder(s.order);
    return true;
  }
  step(): void {
    this.time += this.dt;
    this.failures();
    this.refreshOccupancy();
    this.enter();
    if (this.opt.replanEvery && this.time - this.lastPlan >= this.opt.replanEvery) { this.lastPlan = this.time; this.replan(); }
    if (this.opt.autoRoutes !== false) for (const t of this.trains) if (t.state !== 'done' && (t.state === 'running')) this.setRoutes(t);
    this.ixl.auto(this.time, (s) => this.trains.some((t) => t.v < 0.02 && t.body.some((b) => sectionOf(this.net, b.el) === s)));
    for (const r of this.table.routes.values()) if (this.ixl.get(`sig.${r.id}`)) this.clearedAt.set(r.id, this.time);
    for (const t of this.trains) {
      if (t.state !== 'running') continue;
      this.stationWork(t);
      this.degraded(t);
      this.drive(t);
      const last = t.trace[t.trace.length - 1];
      if (t.state === 'running' && (!last || this.time - last.t >= 5)) t.trace.push({ t: this.time, x: this.position(t) });
    }
    this.refreshOccupancy();
    const clear = new Set<string>();
    for (const r of this.table.routes.values()) if (this.ixl.get(`sig.${r.id}`)) clear.add(r.entry);
    this.monitor.observe({
      time: this.time, points: this.ixl.positions(), clear,
      trains: this.trains.filter((t) => t.state === 'running').map((t) => ({ id: t.id, body: t.body.slice(), v: t.v, authority: t.authority !== undefined, limit: this.localLimit(t) })),
    });
  }
  get finished(): boolean { return this.trains.every((t) => t.state === 'done'); }
  run(maxSeconds = 6 * 3600): boolean {
    const end = this.time + maxSeconds;
    while (!this.finished && this.time < end) this.step();
    return this.finished;
  }
}
/** Time at which distance s is covered from speed v with constant acceleration a. */
export function crossing(v: number, a: number, s: number): number {
  if (Math.abs(a) < 1e-9) return v > 0 ? s / v : 0;
  const q = Math.max(0, v * v + 2 * a * s);
  return (2 * s) / (v + Math.sqrt(q));
}
