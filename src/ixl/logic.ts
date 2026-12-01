/**
 * The interlocking as guarded commands generated from a control table. The same commands are
 * verified by the model checkers (with trains added) and executed by the simulator.
 *
 * Variables:  pos.P true = reverse    sig.R signal cleared for route R    used.R train has passed the signal
 *             tim.R approach-lock timer running    L.R.S section S locked by route R
 *             O.R.k overlap k of R held    dir.B.up / dir.B.down block direction or token taken
 * Occupation atoms occ.S are inputs.
 */
import { and, or, not, V, F, type Event, type Expr } from '../mc/expr.js';
import { sectionOf, type Network } from '../net/model.js';
import { overlapAlong, type ControlTable, type Need, type Route, type Row } from './routes.js';

export interface Logic { vars: string[]; events: Event[] }

export const occ = (s: string): Expr => V(`occ.${s}`);
export const lockVar = (r: string, s: string): string => `L.${r}.${s}`;
export const ovVar = (r: string, k: string): string => `O.${r}.${k}`;
export const inPos = (n: Need): Expr => (n.pos === 'R' ? V(`pos.${n.points}`) : not(V(`pos.${n.points}`)));

export function pointLocked(net: Network, t: ControlTable, p: string, exceptOverlap?: string): Expr {
  const secs = t.pointSections.get(p);
  if (!secs) return F;
  const xs: Expr[] = secs.map(occ);
  const own = sectionOf(net, p);
  for (const row of t.rows.values()) {
    if (row.release.includes(own)) xs.push(V(lockVar(row.route, own)));
    for (const o of row.overlaps) if (o.sections.includes(own) && ovVar(row.route, o.id) !== exceptOverlap) xs.push(V(ovVar(row.route, o.id)));
    for (const f of row.flank) if (f.points === p && row.release.includes(f.section)) xs.push(V(lockVar(row.route, f.section)));
  }
  return or(...xs);
}

const idle = (r: Route, row: Row): Expr => and(
  ...r.sections.map((s) => not(V(lockVar(r.id, s)))), ...row.overlaps.map((o) => not(V(ovVar(r.id, o.id)))),
  not(V(`used.${r.id}`)), not(V(`tim.${r.id}`)), not(V(`sig.${r.id}`)));

export function buildLogic(net: Network, t: ControlTable): Logic {
  const vars: string[] = [];
  const events: Event[] = [];
  const points = [...net.elements.values()].filter((e) => e.kind === 'points').map((e) => e.id);
  for (const p of points) vars.push(`pos.${p}`);
  for (const b of net.blocks.values()) vars.push(`dir.${b.id}.up`, `dir.${b.id}.down`);
  for (const r of t.routes.values()) {
    vars.push(`sig.${r.id}`, `used.${r.id}`, `tim.${r.id}`);
    for (const s of r.sections) vars.push(lockVar(r.id, s));
    for (const o of t.rows.get(r.id)!.overlaps) vars.push(ovVar(r.id, o.id));
  }
  const held = (q: Route, s: string, along?: Route): Expr => {
    // Section s is held by q; a held overlap does not count against the route leading on from the same signal.
    const xs: Expr[] = [];
    if (q.sections.includes(s)) xs.push(V(lockVar(q.id, s)));
    for (const o of t.rows.get(q.id)!.overlaps) if (o.sections.includes(s) && !(along && along.entry === q.exit && overlapAlong(o, along))) xs.push(V(ovVar(q.id, o.id)));
    return or(...xs);
  };
  const movable = (n: Need, except?: string): Expr => or(inPos(n), not(pointLocked(net, t, n.points, except)));
  for (const r of t.routes.values()) {
    const row = t.rows.get(r.id)!;
    const others = row.conflicts.map((c) => t.routes.get(c)!);
    const guard = [idle(r, row)];
    for (const s of r.sections) for (const q of others) guard.push(not(held(q, s, r)));
    for (const n of [...row.set, ...row.flank]) guard.push(movable(n));
    const effects: [string, boolean][] = [];
    for (const n of [...row.set, ...row.flank]) effects.push([`pos.${n.points}`, n.pos === 'R']);
    for (const s of r.sections) effects.push([lockVar(r.id, s), true]);
    for (const b of r.blocks) {
      const opp = V(`dir.${b.block}.${b.dir === 'up' ? 'down' : 'up'}`);
      guard.push(not(opp));
      if (b.kind === 'token' && b.enters) guard.push(not(V(`dir.${b.block}.${b.dir}`)));
      effects.push([`dir.${b.block}.${b.dir}`, true]);
    }
    const overlapGuard = (o: Row['overlaps'][number], except?: string): Expr => {
      const g: Expr[] = o.needs.map((n) => movable(n, except));
      for (const s of o.sections) for (const q of t.routes.values()) {
        if (q === r || (!row.conflicts.includes(q.id) && q.entry !== r.exit)) continue;
        if (q.entry === r.exit && overlapAlong(o, q)) { // the route ahead may already hold it, along the same way
          for (const p of t.rows.get(q.id)!.overlaps) if (p.sections.includes(s)) g.push(not(V(ovVar(q.id, p.id))));
          continue;
        }
        g.push(not(held(q, s)));
      }
      return and(...g);
    };
    if (row.overlaps.length === 0) events.push({ name: `SET ${r.id}`, guard: and(...guard), set: merge(effects) });
    for (const o of row.overlaps) {
      const eff: [string, boolean][] = [...effects, ...o.needs.map((n): [string, boolean] => [`pos.${n.points}`, n.pos === 'R']), [ovVar(r.id, o.id), true]];
      events.push({ name: `SET ${r.id} ${o.id}`, guard: and(...guard, overlapGuard(o)), set: merge(eff) });
    }
    // Clearing the signal.
    const ovHeld = row.overlaps.length === 0 ? [] : [or(...row.overlaps.map((o) => and(V(ovVar(r.id, o.id)), ...o.needs.map(inPos),
      ...o.sections.map((s) => not(occ(s))))))];
    events.push({
      name: `CLEAR ${r.id}`,
      guard: and(not(V(`sig.${r.id}`)), not(V(`used.${r.id}`)), not(V(`tim.${r.id}`)), ...r.sections.map((s) => V(lockVar(r.id, s))),
        ...row.detect.map(inPos), ...row.flank.map(inPos), ...row.clear.map((s) => not(occ(s))), ...ovHeld),
      set: [[`sig.${r.id}`, true]],
    });
    // Cancelling, with approach locking.
    const all = r.sections.map((s) => V(lockVar(r.id, s)));
    const freeAll: [string, boolean][] = [...r.sections.map((s): [string, boolean] => [lockVar(r.id, s), false]), ...row.overlaps.map((o): [string, boolean] => [ovVar(r.id, o.id), false])];
    const approach = or(...row.approach.map(occ));
    const pending = and(...all, not(V(`used.${r.id}`)), not(V(`tim.${r.id}`)));
    events.push({ name: `CANCEL ${r.id}`, guard: and(pending, or(not(V(`sig.${r.id}`)), not(approach))), set: [[`sig.${r.id}`, false], ...freeAll] });
    if (approach !== F) events.push({ name: `HOLD ${r.id}`, guard: and(pending, V(`sig.${r.id}`), approach), set: [[`sig.${r.id}`, false], [`tim.${r.id}`, true]] });
    events.push({ name: `TIMEOUT ${r.id}`, guard: and(V(`tim.${r.id}`), not(V(`used.${r.id}`))), set: [[`tim.${r.id}`, false], ...freeAll] });
    // Sequential release behind the train.
    r.sections.forEach((s, i) => {
      const prevFree = i === 0 || !row.release.includes(s) ? [] : [not(V(lockVar(r.id, r.sections[i - 1]!)))];
      const last = i === r.sections.length - 1;
      const eff: [string, boolean][] = [[lockVar(r.id, s), false]];
      if (last) eff.push([`used.${r.id}`, false], ...row.overlaps.map((o): [string, boolean] => [ovVar(r.id, o.id), false]));
      events.push({ name: `RELEASE ${r.id} ${s}`, guard: and(V(lockVar(r.id, s)), V(`used.${r.id}`), not(occ(s)), ...prevFree), set: eff });
    });
    const lastSec = r.sections[r.sections.length - 1]!;
    for (const o of row.overlaps) {
      events.push({
        name: `UNLAP ${r.id} ${o.id}`,
        guard: and(V(ovVar(r.id, o.id)), V(`used.${r.id}`), occ(lastSec), ...r.sections.slice(0, -1).map((s) => not(V(lockVar(r.id, s))))),
        set: [[ovVar(r.id, o.id), false]],
      });
      for (const q of row.overlaps) if (q !== o) {
        const ex = ovVar(r.id, o.id);
        events.push({
          name: `SWING ${r.id} ${o.id} ${q.id}`,
          guard: and(V(ex), not(V(`used.${r.id}`)), overlapGuard(q, ex), ...q.sections.map((s) => not(occ(s)))),
          set: merge([...q.needs.map((n): [string, boolean] => [`pos.${n.points}`, n.pos === 'R']), [ex, false], [ovVar(r.id, q.id), true]]),
        });
      }
    }
  }
  for (const p of points) {
    const l = not(pointLocked(net, t, p));
    events.push({ name: `MOVE ${p} R`, guard: and(not(V(`pos.${p}`)), l), set: [[`pos.${p}`, true]] });
    events.push({ name: `MOVE ${p} N`, guard: and(V(`pos.${p}`), l), set: [[`pos.${p}`, false]] });
  }
  for (const b of net.blocks.values()) {
    const g: Expr[] = b.sections.map((s) => not(occ(s)));
    for (const r of t.routes.values()) for (const s of b.sections) if (r.sections.includes(s)) g.push(not(V(lockVar(r.id, s))));
    for (const d of ['up', 'down']) events.push({ name: `RETURN ${b.id} ${d}`, guard: and(V(`dir.${b.id}.${d}`), ...g), set: [[`dir.${b.id}.${d}`, false]] });
  }
  return { vars, events };
}

function merge(xs: [string, boolean][]): [string, boolean][] {
  return [...new Map(xs).entries()];
}
