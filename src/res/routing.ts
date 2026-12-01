/** Passenger routing: a round-based search over routes, and a plain label search used to check it. */
import { Heap } from '../core/util.js';

export interface Call { stop: string; arr: number; dep: number }
export interface Service { id: string; line: string; calls: Call[] }
export interface Leg { service: string; from: string; to: string; dep: number; arr: number }
export interface Journey { arrive: number; transfers: number; legs: Leg[] }
export interface Net { services: Service[]; change: (stop: string) => number; walks: { a: string; b: string; time: number }[] }

/** Pareto set over (arrival, transfers). A connection needs the stop's change time, except on first boarding. */
export function raptor(net: Net, from: string, to: string, at: number, rounds = 6): Journey[] {
  // Group services with the same stop pattern into routes, sorted by time.
  const routes = new Map<string, Service[]>();
  for (const s of net.services) { const k = s.calls.map((c) => c.stop).join('>'); routes.set(k, [...(routes.get(k) ?? []), s]); }
  for (const list of routes.values()) list.sort((a, b) => a.calls[0]!.dep - b.calls[0]!.dep || (a.id < b.id ? -1 : 1));
  // At each stop keep the earliest arrival and, separately, the earliest readiness to board (they can differ after a walk).
  interface Lab { t: number; ready: number; legs: Leg[] }
  interface Stop { arr: Lab; board: Lab }
  const best = new Map<string, { t: number; ready: number }>();
  const note = (m: Map<string, Stop>, stop: string, l: Lab): void => {
    const b = best.get(stop);
    if (b && l.t >= b.t && l.ready >= b.ready) return;
    best.set(stop, { t: Math.min(l.t, b?.t ?? Infinity), ready: Math.min(l.ready, b?.ready ?? Infinity) });
    const c = m.get(stop);
    if (!c) { m.set(stop, { arr: l, board: l }); return; }
    if (l.t < c.arr.t) c.arr = l;
    if (l.ready < c.board.ready) c.board = l;
  };
  const walkAll = (m: Map<string, Stop>): void => {
    const seeds = [...m].map(([s, c]) => [s, c.arr] as const);
    for (const [s, l] of seeds) for (const w of net.walks) {
      const o = w.a === s ? w.b : w.b === s ? w.a : undefined;
      if (o !== undefined) note(m, o, { t: l.t + w.time, ready: l.t + w.time, legs: [...l.legs, { service: 'walk', from: s, to: o, dep: l.t, arr: l.t + w.time }] });
    }
  };
  let prev = new Map<string, Stop>();
  note(prev, from, { t: at, ready: at, legs: [] });
  walkAll(prev);
  const out: Journey[] = [];
  const collect = (m: Map<string, Stop>, rides: number): void => {
    const p = m.get(to)?.arr;
    if (p && p.t < Math.min(Infinity, ...out.map((j) => j.arrive))) out.push({ arrive: p.t, transfers: Math.max(0, rides - 1), legs: p.legs });
  };
  collect(prev, 0);
  for (let k = 1; k <= rounds && prev.size > 0; k++) {
    const cur = new Map<string, Stop>();
    for (const list of routes.values()) {
      const stops = list[0]!.calls.map((c) => c.stop);
      // Delayed services may overtake each other, so every service that can be boarded is followed.
      const on = new Map<Service, { i: number; lab: Lab }>();
      stops.forEach((stop, i) => {
        for (const [s, b] of on) {
          const arr = s.calls[i]!.arr, c = s.calls[b.i]!;
          note(cur, stop, { t: arr, ready: arr + net.change(stop), legs: [...b.lab.legs, { service: s.id, from: c.stop, to: stop, dep: c.dep, arr }] });
        }
        const lab = prev.get(stop)?.board;
        if (lab) for (const s of list) if (s.calls[i]!.dep >= lab.ready && !on.has(s)) on.set(s, { i, lab });
      });
    }
    walkAll(cur);
    collect(cur, k);
    prev = cur;
  }
  return out;
}

/** Earliest arrival with at most `rides` services, by Dijkstra over (stop event, rides) states. */
export function earliest(net: Net, from: string, to: string, at: number, rides: number): number {
  const h = new Heap<{ stop: string; k: number; ready: number }>();
  let best = Infinity;
  const seen = new Set<string>();
  const arrive = (stop: string, t: number, ready: number, k: number): void => {
    if (stop === to) best = Math.min(best, t);
    const key = `${stop}/${k}/${ready}`;
    if (!seen.has(key)) { seen.add(key); h.push(t, { stop, k, ready }); }
  };
  const land = (stop: string, t: number, ready: number, k: number): void => {
    arrive(stop, t, ready, k);
    for (const w of net.walks) { const o = w.a === stop ? w.b : w.b === stop ? w.a : undefined; if (o !== undefined) arrive(o, t + w.time, t + w.time, k); }
  };
  land(from, at, at, 0);
  for (let x = h.pop(); x; x = h.pop()) {
    const { stop, k, ready } = x.value;
    if (k >= rides) continue;
    for (const s of net.services) s.calls.forEach((c, i) => {
      if (c.stop !== stop || c.dep < ready) return;
      for (let j = i + 1; j < s.calls.length; j++) { const a = s.calls[j]!; land(a.stop, a.arr, a.arr + net.change(a.stop), k + 1); }
    });
  }
  return best;
}
/** Applies delays in minutes to whole services. */
export function delayed(net: Net, delays: Record<string, number>): Net {
  return { ...net, services: net.services.map((s) => { const d = delays[s.id] ?? 0; return d ? { ...s, calls: s.calls.map((c) => ({ ...c, arr: c.arr + d, dep: c.dep + d })) } : s; }) };
}
