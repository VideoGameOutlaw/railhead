/** Executes the same guarded commands that the model checkers verify. */
import type { Event, Expr } from '../mc/expr.js';
import { sectionOf, type Network } from '../net/model.js';
import { buildLogic } from '../ixl/logic.js';
import type { ControlTable, Route } from '../ixl/routes.js';

type Guard = () => boolean;

export class Interlocking {
  readonly on = new Set<string>(); // true variables
  readonly occupied = new Set<string>();
  private guards = new Map<string, Guard>();
  private events = new Map<string, Event>();
  private byPrefix: { clear: string[]; release: string[]; back: string[] } = { clear: [], release: [], back: [] };
  /** Points still moving or failed, by the time they will be detected again. */
  readonly undetected = new Map<string, number>();
  readonly failed = new Set<string>();
  readonly timers = new Map<string, number>();
  readonly lapTimers = new Map<string, number>();
  log: { t: number; event: string }[] = [];
  private dirty = true;

  constructor(readonly net: Network, readonly table: ControlTable, readonly opt = { throwTime: 6, approachTime: 60, overlapTime: 20 }) {
    for (const e of buildLogic(net, table).events) {
      this.events.set(e.name, e);
      this.guards.set(e.name, this.compile(e.guard));
      if (e.name.startsWith('CLEAR ')) this.byPrefix.clear.push(e.name);
      else if (e.name.startsWith('RELEASE ')) this.byPrefix.release.push(e.name);
      else if (e.name.startsWith('RETURN ')) this.byPrefix.back.push(e.name);
    }
  }
  private compile(x: Expr): Guard {
    switch (x.k) {
      case 'c': { const v = x.v; return () => v; }
      case 'v': {
        if (x.n.startsWith('occ.')) { const s = x.n.slice(4); return () => this.occupied.has(s); }
        const n = x.n;
        return () => this.on.has(n);
      }
      case 'not': { const f = this.compile(x.x); return () => !f(); }
      case 'and': { const fs = x.xs.map((y) => this.compile(y)); return () => { for (const f of fs) if (!f()) return false; return true; }; }
      case 'or': { const fs = x.xs.map((y) => this.compile(y)); return () => { for (const f of fs) if (f()) return true; return false; }; }
    }
  }
  get(v: string): boolean { return this.on.has(v); }
  touch(): void { this.dirty = true; }
  can(name: string): boolean { return this.guards.get(name)?.() ?? false; }
  fire(name: string, t: number): boolean {
    if (!this.can(name)) return false;
    for (const [v, b] of this.events.get(name)!.set) {
      if (v.startsWith('pos.') && this.on.has(v) !== b) {
        const p = v.slice(4);
        if (!this.failed.has(p)) this.undetected.set(p, Math.max(this.undetected.get(p) ?? 0, t + this.opt.throwTime));
      }
      if (b) this.on.add(v); else this.on.delete(v);
    }
    this.log.push({ t, event: name });
    if (this.log.length > 4000) this.log.splice(0, 2000);
    this.dirty = true;
    return true;
  }
  /** Sets a route, trying each overlap and swinging one already held when that is what stands in the way. */
  setRoute(r: Route, t: number): boolean {
    const row = this.table.rows.get(r.id)!;
    const names = row.overlaps.length ? row.overlaps.map((o) => `SET ${r.id} ${o.id}`) : [`SET ${r.id}`];
    for (const n of names) if (this.fire(n, t)) return true;
    for (const q of this.table.rows.values()) for (const a of q.overlaps) if (this.get(`O.${q.route}.${a.id}`)) for (const b of q.overlaps) {
      if (a === b || this.table.routes.get(q.route)!.exit !== r.entry) continue;
      if (b.needs.every((n) => r.points.every((p) => p.points !== n.points || p.pos === n.pos)) && this.fire(`SWING ${q.route} ${a.id} ${b.id}`, t))
        for (const n of names) if (this.fire(n, t)) return true;
    }
    return false;
  }
  cancel(r: Route, t: number): boolean {
    if (this.fire(`CANCEL ${r.id}`, t)) return true;
    if (!this.fire(`HOLD ${r.id}`, t)) return false;
    this.timers.set(r.id, t + this.opt.approachTime);
    return true;
  }
  isSet(r: Route): boolean { return r.sections.some((s) => this.get(`L.${r.id}.${s}`)); }
  fullyLocked(r: Route): boolean { return r.sections.every((s) => this.get(`L.${r.id}.${s}`)); }
  cleared(signal: string): Route | undefined {
    for (const r of this.table.routes.values()) if (r.entry === signal && this.get(`sig.${r.id}`)) return r;
    return undefined;
  }
  /** Points of the route that cannot be proved right now. */
  detected(r: Route): boolean {
    return [...r.points, ...r.flank].every((n) => !this.undetected.has(n.points) && !this.failed.has(n.points));
  }
  /** Equipment events: signals clear, sections release, tokens return, timers run out. */
  auto(t: number, stopped: (section: string) => boolean): void {
    for (const [p, at] of this.undetected) if (t >= at) { this.undetected.delete(p); this.dirty = true; }
    for (const [r, at] of this.timers) {
      if (!this.get(`tim.${r}`)) this.timers.delete(r);
      else if (t >= at) { this.timers.delete(r); this.fire(`TIMEOUT ${r}`, t); }
    }
    for (const row of this.table.rows.values()) for (const o of row.overlaps) {
      const v = `O.${row.route}.${o.id}`;
      if (!this.get(v) || !this.get(`used.${row.route}`)) { this.lapTimers.delete(v); continue; }
      const secs = this.table.routes.get(row.route)!.sections;
      if (!stopped(secs[secs.length - 1]!)) { this.lapTimers.delete(v); continue; }
      const due = this.lapTimers.get(v);
      if (due === undefined) this.lapTimers.set(v, t + this.opt.overlapTime);
      else if (t >= due && this.fire(`UNLAP ${row.route} ${o.id}`, t)) this.lapTimers.delete(v);
    }
    // A failed section or an undetected set of points holds or returns the signal to danger.
    for (const r of this.table.routes.values()) if (this.get(`sig.${r.id}`) && (!this.detected(r) || r.sections.some((s) => this.occupied.has(s)))) { this.on.delete(`sig.${r.id}`); this.dirty = true; }
    if (!this.dirty) return;
    this.dirty = false;
    for (let again = true; again;) {
      again = false;
      for (const n of this.byPrefix.release) if (this.fire(n, t)) again = true;
      for (const n of this.byPrefix.back) if (this.fire(n, t)) again = true;
      for (const n of this.byPrefix.clear) {
        const r = this.table.routes.get(n.slice(6))!;
        if (this.detected(r) && this.fire(n, t)) again = true;
      }
    }
    this.dirty = false;
  }
  /** Train passes the signal at the head of a cleared route (or under written authority). */
  passed(r: Route): void { this.on.delete(`sig.${r.id}`); this.on.delete(`tim.${r.id}`); this.on.add(`used.${r.id}`); this.dirty = true; }
  positions(): Map<string, boolean> {
    const m = new Map<string, boolean>();
    for (const e of this.net.elements.values()) if (e.kind === 'points') m.set(e.id, this.get(`pos.${e.id}`));
    return m;
  }
  lockedBy(section: string): string | undefined {
    for (const r of this.table.routes.values()) if (this.get(`L.${r.id}.${section}`)) return r.id;
    return undefined;
  }
  overlapOn(section: string): boolean {
    for (const row of this.table.rows.values()) for (const o of row.overlaps) if (o.sections.includes(section) && this.get(`O.${row.route}.${o.id}`)) return true;
    return false;
  }
  sectionOf(id: string): string { return sectionOf(this.net, id); }
}
