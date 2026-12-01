/** Route finding and control-table generation from the layout. */
import { across, el, exits, following, needs, sectionOf, signalAfter, type Network, type Port, type Signal, type Trav } from '../net/model.js';
import { layout } from '../net/layout.js';

export type Pos = 'N' | 'R';
export interface Need { points: string; pos: Pos }
export interface FlankNeed extends Need { section: string } // needed while `section` is locked or used by the route
export interface Overlap { id: string; sections: string[]; needs: Need[]; travs: Trav[] }
export interface Route {
  id: string; entry: string; exit: string; exitKind: 'signal' | 'boundary' | 'buffer';
  path: Trav[]; berth: Trav; length: number;
  sections: string[]; // in running order
  points: Need[]; flank: FlankNeed[]; flankSignals: string[];
  overlaps: Overlap[];
  approach: string[]; // sections whose occupation applies approach locking
  blocks: { block: string; dir: 'up' | 'down'; kind: 'token' | 'direction'; enters: boolean }[];
}
/** One line of the control table: everything the interlocking will look at for the route. */
export interface Row {
  route: string;
  set: Need[]; detect: Need[]; clear: string[]; flank: FlankNeed[];
  conflicts: string[]; release: string[]; approach: string[]; overlaps: Overlap[];
}
export interface ControlTable {
  routes: Map<string, Route>; rows: Map<string, Row>;
  pointSections: Map<string, string[]>; // sections whose occupation locks the points
  warnings: string[];
}

const MAX_HOPS = 64;

export function findRoutes(net: Network, warnings: string[] = []): Map<string, Route> {
  const out = new Map<string, Route>();
  const flipped = layout(net).flipped;
  for (const s of net.signals.values()) {
    const berth: Trav = s.dir === 'up' ? { el: s.track, from: 'a', to: 'b' } : { el: s.track, from: 'b', to: 'a' };
    const walk = (path: Trav[]): void => {
      const t = path[path.length - 1]!;
      const main = s.kind === 'main';
      const stop = signalAfter(net, t, main);
      const next = following(net, t);
      if (stop || next.length === 0) {
        const end = net.boundaries.get(`${t.el}.${t.to}`);
        const exit = stop ? stop.id : end!.id;
        const kind = stop ? 'signal' : end!.kind;
        if (path.some((q) => q.el === s.track)) { warnings.push(`route from ${s.id} meets its own signal track`); return; }
        makeRoute(net, s, berth, path.slice(), exit, kind, flipped, out);
        return;
      }
      if (path.length > MAX_HOPS) { warnings.push(`a route from ${s.id} is longer than ${MAX_HOPS} elements`); return; }
      for (const n of next) if (!path.some((q) => q.el === n.el && (el(net, n.el).kind !== 'crossing' || q.from === n.from || q.to === n.from))) walk([...path, n]);
    };
    for (const n of following(net, berth)) walk([n]);
  }
  return out;
}

function makeRoute(net: Network, s: Signal, berth: Trav, path: Trav[], exit: string, exitKind: Route['exitKind'], flipped: Set<string>, all: Map<string, Route>): void {
  let id = `${s.id}-${exit}`;
  for (let k = 2; all.has(id); k++) id = `${s.id}-${exit}_${k}`;
  const secs: string[] = [];
  const points: Need[] = [];
  for (const t of path) {
    const sec = sectionOf(net, t.el);
    if (!secs.includes(sec)) secs.push(sec);
    const n = needs(net, t);
    if (n) points.push({ points: t.el, pos: n });
  }
  const flank: FlankNeed[] = [];
  const flankSignals: string[] = [];
  const onPath = new Set(path.map((t) => t.el));
  for (const t of path) {
    if (el(net, t.el).kind !== 'points') continue;
    const unused: Port = t.from === 'r' || t.to === 'r' ? 'n' : 'r';
    protect(net, t.el, unused, sectionOf(net, t.el), onPath, flank, flankSignals, 0);
  }
  const blocks: Route['blocks'] = [];
  for (const b of net.blocks.values()) {
    const i = path.findIndex((t) => b.sections.includes(sectionOf(net, t.el)));
    if (i < 0) continue;
    const t = path[i]!;
    const left = t.from === 'a' || t.from === 's' || t.from === 'c';
    blocks.push({ block: b.id, kind: b.kind, dir: left !== flipped.has(t.el) ? 'up' : 'down', enters: !b.sections.includes(sectionOf(net, berth.el)) });
  }
  const r: Route = {
    id, entry: s.id, exit, exitKind, path, berth, sections: secs, points, flank, flankSignals,
    length: path.reduce((a, t) => a + el(net, t.el).length, 0),
    overlaps: [], approach: [sectionOf(net, berth.el)], blocks,
  };
  if (exitKind === 'signal') {
    const x = net.signals.get(exit)!;
    if (x.overlap > 0) overlapsFrom(net, path[path.length - 1]!, x.overlap, r);
  }
  all.set(id, r);
}

/** Walks out of an unused leg looking for what can stop a train running into the route. */
function protect(net: Network, id: string, port: Port, forSection: string, onPath: Set<string>, flank: FlankNeed[], sigs: string[], depth: number): void {
  if (depth > 8) return;
  const n = across(net, id, port);
  if (!n || onPath.has(n.el)) return;
  const e = el(net, n.el);
  for (const from of exits(e.kind, n.port)) {
    const t: Trav = { el: n.el, from, to: n.port }; // the passage of a train coming at us
    const s = signalAfter(net, t);
    if (s) { if (!sigs.includes(s.id)) sigs.push(s.id); continue; }
    if (e.kind === 'points' && n.port !== 's') {
      const pos: Pos = n.port === 'n' ? 'R' : 'N'; // lie away from us
      if (!flank.some((f) => f.points === n.el && f.section === forSection)) flank.push({ points: n.el, pos, section: forSection });
      continue;
    }
    protect(net, n.el, from, forSection, onPath, flank, sigs, depth + 1);
  }
}

function overlapsFrom(net: Network, last: Trav, need: number, r: Route): void {
  const walk = (t: Trav, len: number, travs: Trav[]): void => {
    const next = len >= need ? [] : following(net, t);
    if (next.length === 0) {
      if (travs.length === 0) return;
      const secs: string[] = [];
      const ns: Need[] = [];
      for (const q of travs) {
        const s = sectionOf(net, q.el);
        if (!secs.includes(s)) secs.push(s);
        const n = needs(net, q);
        if (n) ns.push({ points: q.el, pos: n });
      }
      r.overlaps.push({ id: `o${r.overlaps.length + 1}`, sections: secs, needs: ns, travs });
      return;
    }
    for (const n of next) if (travs.every((q) => q.el !== n.el)) walk(n, len + el(net, n.el).length, [...travs, n]);
  };
  walk(last, 0, []);
}

/** True when the overlap lies along the route that starts at the same signal, with the same points. */
export function overlapAlong(o: Overlap, next: Route): boolean {
  return o.needs.every((n) => next.points.every((p) => p.points !== n.points || p.pos === n.pos));
}

export function controlTable(net: Network): ControlTable {
  const warnings: string[] = [];
  const routes = findRoutes(net, warnings);
  const rows = new Map<string, Row>();
  for (const r of routes.values()) {
    const conflicts: string[] = [];
    for (const q of routes.values()) {
      if (q === r) continue;
      const share = q.sections.some((s) => r.sections.includes(s));
      const ov = r.overlaps.some((o) => o.sections.some((s) => q.sections.includes(s))) || q.overlaps.some((o) => o.sections.some((s) => r.sections.includes(s)));
      const oo = r.overlaps.some((o) => q.overlaps.some((p) => p.sections.some((s) => o.sections.includes(s))));
      const pts = r.flank.some((f) => q.points.some((p) => p.points === f.points && p.pos !== f.pos)) || q.flank.some((f) => r.points.some((p) => p.points === f.points && p.pos !== f.pos));
      if (share || ov || oo || pts) conflicts.push(q.id);
    }
    rows.set(r.id, {
      route: r.id, set: r.points.slice(), detect: r.points.slice(), clear: r.sections.slice(), flank: r.flank.slice(),
      conflicts, release: r.sections.slice(), approach: r.approach.slice(), overlaps: r.overlaps,
    });
  }
  const pointSections = new Map<string, string[]>();
  for (const e of net.elements.values()) if (e.kind === 'points') pointSections.set(e.id, [e.section]);
  return { routes, rows, pointSections, warnings };
}

export function cloneTable(t: ControlTable): ControlTable {
  const rows = new Map<string, Row>();
  for (const [k, r] of t.rows) rows.set(k, {
    ...r, set: r.set.slice(), detect: r.detect.slice(), clear: r.clear.slice(), flank: r.flank.slice(), conflicts: r.conflicts.slice(),
    release: r.release.slice(), approach: r.approach.slice(), overlaps: r.overlaps.map((o) => ({ ...o, sections: o.sections.slice(), needs: o.needs.slice() })),
  });
  return { routes: t.routes, rows, warnings: t.warnings, pointSections: new Map([...t.pointSections].map(([k, v]) => [k, v.slice()])) };
}

export function tableText(t: ControlTable): string {
  const head = ['Route', 'Sets', 'Clear', 'Flank', 'Overlap', 'Conflicts', 'Approach'];
  const body = [...t.rows.values()].map((r) => [
    r.route, r.set.map((n) => n.points + n.pos).join(' ') || '-', r.clear.join(' '), r.flank.map((n) => n.points + n.pos).join(' ') || '-',
    r.overlaps.map((o) => o.sections.join('+') + (o.needs.length ? `(${o.needs.map((n) => n.points + n.pos).join(' ')})` : '')).join(' or ') || '-',
    r.conflicts.join(' ') || '-', r.approach.join(' ') || '-']);
  const w = head.map((h, i) => Math.min(44, Math.max(h.length, ...body.map((b) => b[i]!.length))));
  return [head, ...body].map((b) => b.map((c, i) => c.padEnd(w[i]!)).join('  ').trimEnd()).join('\n') + '\n';
}
