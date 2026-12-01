/** Trains added to the interlocking logic, and the safety properties stated over the physical layout. */
import { and, or, not, subst, V, F, type Event, type Expr, type System } from '../mc/expr.js';
import { allTraversals, following, needs, sectionOf, signalAfter, travId, type Network, type Trav } from '../net/model.js';
import { buildLogic, inPos, lockVar, ovVar } from './logic.js';
import { cloneTable, controlTable, type ControlTable, type Row } from './routes.js';

export interface Place { kind: 'absent' | 'at' | 'span' | 'derailed'; head?: Trav; tail?: Trav }
export interface Property { id: string; text: string; formula: string }
export interface Model { sys: System; places: Place[]; trains: number; properties: Property[]; net: Network; table: ControlTable }

export interface ModelOptions { trains?: number; manual?: boolean; cancel?: boolean }

export function buildModel(net: Network, table = controlTable(net), opt: ModelOptions = {}): Model {
  const trains = opt.trains ?? 2;
  const truth = controlTable(net);
  const logic = buildLogic(net, table);
  let events = logic.events;
  if (opt.manual === false) events = events.filter((e) => !e.name.startsWith('MOVE'));
  if (opt.cancel === false) events = events.filter((e) => !/^(CANCEL|HOLD|TIMEOUT)/.test(e.name));
  // Places.
  const travs = allTraversals(net);
  const places: Place[] = [{ kind: 'absent' }, { kind: 'derailed' }];
  for (const t of travs) places.push({ kind: 'at', head: t });
  for (const t of travs) for (const n of following(net, t)) places.push({ kind: 'span', head: n, tail: t });
  const bits = Math.max(1, Math.ceil(Math.log2(places.length)));
  const id = new Map<string, number>();
  places.forEach((p, i) => id.set(placeKey(p), i));
  const bit = (i: number, k: number): string => `t${i}.b${k}`;
  const at = (i: number, pl: number): Expr => and(...range(bits).map((k) => ((pl >> k) & 1 ? V(bit(i, k)) : not(V(bit(i, k))))));
  const put = (i: number, pl: number): [string, boolean][] => range(bits).map((k) => [bit(i, k), ((pl >> k) & 1) === 1]);
  const inSec = (i: number, s: string): Expr => or(...places.map((p, j) => ((p.head && sectionOf(net, p.head.el) === s) || (p.tail && sectionOf(net, p.tail.el) === s) ? at(i, j) : F)));
  const occMap = new Map<string, Expr>();
  const secs = [...new Set([...net.elements.values()].map((e) => e.section))];
  for (const s of secs) occMap.set(`occ.${s}`, or(...range(trains).map((i) => inSec(i, s))));
  const ground = (x: Expr): Expr => subst(x, (n) => occMap.get(n));
  const out: Event[] = events.map((e) => ({ ...e, guard: ground(e.guard) }));
  const facing = (n: Trav): Expr => { const q = needs(net, n); return q ? inPos({ points: n.el, pos: q }) : and(); };
  const platforms = new Set([...net.platforms.values()].map((p) => p.track));
  for (const i of range(trains)) {
    const pl = (p: Place): number => id.get(placeKey(p))!;
    for (const b of net.boundaries.values()) {
      if (b.kind !== 'boundary') continue;
      const t = travs.find((q) => q.el === b.el && q.from === b.port)!;
      const s = sectionOf(net, b.el);
      const locks = [...table.routes.values()].filter((r) => r.sections.includes(s)).map((r) => not(V(lockVar(r.id, s))));
      const ovs = [...table.rows.values()].flatMap((r) => r.overlaps.filter((o) => o.sections.includes(s)).map((o) => not(V(ovVar(r.route, o.id)))));
      out.push({ name: `train ${i + 1} enters at ${b.id}`, guard: and(at(i, 0), ground(not(V(`occ.${s}`))), ...locks, ...ovs), set: put(i, pl({ kind: 'at', head: t })) });
      const x = travs.find((q) => q.el === b.el && q.to === b.port)!;
      out.push({ name: `train ${i + 1} leaves at ${b.id}`, guard: at(i, pl({ kind: 'at', head: x })), set: put(i, 0) });
    }
    for (const d of travs) {
      const here = at(i, pl({ kind: 'at', head: d }));
      if (platforms.has(d.el)) out.push({ name: `train ${i + 1} reverses in ${travId(d)}`, guard: here, set: put(i, pl({ kind: 'at', head: { el: d.el, from: d.to, to: d.from } })) });
      const s = signalAfter(net, d);
      const from = s ? [...table.routes.values()].filter((r) => r.entry === s.id) : [];
      for (const n of following(net, d)) {
        const move = `train ${i + 1} ${travId(d)} to ${travId(n)}`;
        const trailing = n.from === 'n' || n.from === 'r';
        const go = (name: string, g: Expr, eff: [string, boolean][]): void => {
          out.push({ name, guard: and(here, g, facing(n)), set: [...put(i, pl({ kind: 'span', head: n, tail: d })), ...eff] });
          if (trailing) out.push({ name: `${name} (run through)`, guard: and(here, g, not(facing(n))), set: [...put(i, 1), ...eff] });
        };
        if (!s) go(move, and(), []);
        for (const r of from) {
          go(`${move} on ${r.id}`, V(`sig.${r.id}`), [[`sig.${r.id}`, false], [`used.${r.id}`, true]]);
          go(`${move} past ${s!.id} while ${r.id} times out`, V(`tim.${r.id}`), [[`tim.${r.id}`, false], [`used.${r.id}`, true]]);
        }
      }
    }
    places.forEach((p, j) => {
      if (p.kind === 'span') out.push({ name: `train ${i + 1} clears ${travId(p.tail!)}, all in ${travId(p.head!)}`, guard: at(i, j), set: put(i, pl({ kind: 'at', head: p.head! })) });
    });
  }
  // Labels.
  const labels = new Map<string, Expr>();
  const two: Expr[] = [];
  for (const s of secs) for (let i = 0; i < trains; i++) for (let j = i + 1; j < trains; j++) two.push(and(inSec(i, s), inSec(j, s)));
  labels.set('collision', or(...two));
  labels.set('derailed', or(...range(trains).map((i) => at(i, 1))));
  const moves: Expr[] = [];
  const lockedMoves: Expr[] = [];
  const route = [...truth.routes.values()];
  for (const e of out) for (const [v, b] of e.set) {
    if (!v.startsWith('pos.')) continue;
    const p = v.slice(4);
    const sec = sectionOf(net, p);
    const would = and(e.guard, b ? not(V(v)) : V(v));
    moves.push(and(would, ground(V(`occ.${sec}`))));
    lockedMoves.push(and(would, or(...route.filter((r) => r.sections.includes(sec)).map((r) => V(lockVar(r.id, sec))))));
  }
  labels.set('moves_under_train', or(...moves));
  labels.set('moves_locked_points', or(...lockedMoves));
  const unproven: Expr[] = [];
  const unlapped: Expr[] = [];
  const doubly: Expr[] = [];
  for (const r of route) {
    const sig = V(`sig.${r.id}`);
    unproven.push(and(sig, not(and(...r.points.map(inPos), ...r.flank.map(inPos), ...r.sections.map((s) => ground(not(V(`occ.${s}`))))))));
    if (r.overlaps.length) unlapped.push(and(sig, not(or(...r.overlaps.map((o) => and(...o.needs.map(inPos), ...o.sections.map((s) => ground(not(V(`occ.${s}`))))))))));
    for (const q of route) if (q.id < r.id) for (const s of r.sections) if (q.sections.includes(s)) doubly.push(and(V(lockVar(r.id, s)), V(lockVar(q.id, s))));
    labels.set(`cleared_${clean(r.id)}`, sig);
  }
  labels.set('signal_unproven', or(...unproven));
  labels.set('overlap_unproven', or(...unlapped));
  labels.set('conflicting_locks', or(...doubly));
  const cancelHoles = route.map((r) => and(...(out.find((e) => e.name === `CANCEL ${r.id}`) ? [out.find((e) => e.name === `CANCEL ${r.id}`)!.guard] : [F]),
    V(`sig.${r.id}`), or(...r.approach.map((s) => ground(V(`occ.${s}`))))));
  labels.set('released_in_face', or(...cancelHoles));
  const properties: Property[] = [
    { id: 'no-collision', text: 'two trains never share a section', formula: 'AG !collision' },
    { id: 'no-derailment', text: 'no train runs through points set against it', formula: 'AG !derailed' },
    { id: 'points-under-train', text: 'no points can move under a train', formula: 'AG !moves_under_train' },
    { id: 'points-locked', text: 'no points can move inside a locked route', formula: 'AG !moves_locked_points' },
    { id: 'signal-proved', text: 'no signal shows clear without its route proved', formula: 'AG !signal_unproven' },
    { id: 'overlap-proved', text: 'no signal shows clear without an overlap proved', formula: 'AG !overlap_unproven' },
    { id: 'no-conflict', text: 'no two routes lock the same section', formula: 'AG !conflicting_locks' },
    { id: 'approach-locked', text: 'a route is never released in the face of a train', formula: 'AG !released_in_face' },
  ];
  // Variable order: breadth-first by shared guards, so related variables sit together.
  const trainVars = range(trains).flatMap((i) => range(bits).map((k) => bit(i, k)));
  const vars = [...trainVars, ...orderVars(net, logic.vars)];
  return { sys: { vars, init: new Set(), events: out, labels }, places, trains, properties, net, table };
}

function orderVars(net: Network, vars: string[]): string[] {
  const rank = new Map<string, number>();
  [...net.elements.values()].forEach((e, i) => { rank.set(e.id, i); if (!rank.has(e.section)) rank.set(e.section, i); });
  const key = (v: string): number => {
    const p = v.split('.');
    if (p[0] === 'pos') return rank.get(p[1]!) ?? 0;
    if (p[0] === 'L') return (rank.get(p[2]!) ?? 0) + 0.5;
    return -1;
  };
  // Signals, timers and overlaps follow the first locked section of their route.
  const first = new Map<string, number>();
  for (const v of vars) { const p = v.split('.'); if (p[0] === 'L' && !first.has(p[1]!)) first.set(p[1]!, key(v)); }
  const k2 = (v: string): number => { const k = key(v); return k >= 0 ? k : (first.get(v.split('.')[1]!) ?? 0) - 0.2; };
  return vars.map((v, i) => ({ v, k: k2(v), i })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.v);
}
export const clean = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, '_');
const placeKey = (p: Place): string => `${p.kind}${p.tail ? travId(p.tail) : ''}/${p.head ? travId(p.head) : ''}`;
export const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

/** Where each train is in a model state. */
export function trainPlaces(m: Model, state: Set<string>): Place[] {
  return range(m.trains).map((i) => {
    let p = 0;
    for (let k = 0; k < 16; k++) if (state.has(`t${i}.b${k}`)) p |= 1 << k;
    return m.places[p]!;
  });
}

type Mutate = (t: ControlTable, i: number) => boolean;
export interface Fault { id: string; text: string; masked?: boolean; apply: Mutate }
const onRow = (pick: (r: Row) => boolean, f: (r: Row) => void): Mutate => (t, i) => {
  const r = [...t.rows.values()].filter(pick)[i];
  if (r) f(r);
  return r !== undefined;
};
const onPoints = (f: (t: ControlTable, p: string) => void): Mutate => (t, i) => {
  const p = [...t.pointSections.keys()][i];
  if (p !== undefined) f(t, p);
  return p !== undefined;
};

/** Deliberate control-table errors; each must be caught by at least one property. */
export const FAULTS: Fault[] = [
  { id: 'clear-missing', text: 'a route does not check that its last section is clear', apply: onRow((r) => r.clear.length > 1, (r) => { r.clear.pop(); }) },
  { id: 'detect-missing', text: 'a route does not detect its points', apply: onRow((r) => r.detect.length > 0, (r) => { r.detect.shift(); r.set.shift(); }) },
  { id: 'conflict-missing', text: 'conflicts of one route are not checked', apply: onRow((r) => r.conflicts.length > 0, (r) => { r.conflicts = []; }) },
  { id: 'flank-missing', text: 'flank points are neither set nor detected', apply: onRow((r) => r.flank.length > 0, (r) => { r.flank = []; }) },
  { id: 'approach-missing', text: 'approach locking is left out', apply: onRow(() => true, (r) => { r.approach = []; }) },
  { id: 'points-unlocked', text: 'one set of points is never locked', apply: onPoints((t, p) => { t.pointSections.delete(p); }) },
  { id: 'points-route-only', masked: true, text: 'occupation does not lock one set of points (masked: route locking still covers it)', apply: onPoints((t, p) => { t.pointSections.set(p, []); }) },
  { id: 'overlap-missing', text: 'a route has no overlap in the table', apply: onRow((r) => r.overlaps.length > 0, (r) => { r.overlaps = []; }) },
  { id: 'release-early', text: 'the second section of a route may release before the first', apply: onRow((r) => r.release.length > 1, (r) => { r.release.splice(1, 1); }) },
];
/** Every way of planting the fault in this network, one row or one set of points at a time. */
export function variants(net: Network, f: Fault): ControlTable[] {
  const out: ControlTable[] = [];
  for (let i = 0; ; i++) {
    const t = cloneTable(controlTable(net));
    if (!f.apply(t, i)) return out;
    out.push(t);
  }
}
