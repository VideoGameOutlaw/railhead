/** Microscopic network: elements with ports, joined port to port. */
export type Kind = 'track' | 'points' | 'crossing';
export type Port = 'a' | 'b' | 's' | 'n' | 'r' | 'c' | 'd';

export interface Grade { at: number; permille: number }
export interface Element {
  id: string; kind: Kind; length: number; speed: number; // metres, km/h
  grades: Grade[]; radius: number; section: string; // grades positive = rising from a to b (or stem outwards)
}
export interface Signal {
  id: string; track: string; dir: 'up' | 'down'; kind: 'main' | 'shunt'; aspects: 2 | 3 | 4; overlap: number;
}
export interface Platform { id: string; track: string; station: string }
export interface Boundary { id: string; el: string; port: Port; kind: 'boundary' | 'buffer' }
export interface Block { id: string; kind: 'token' | 'direction'; sections: string[] }
export interface Network {
  name: string;
  elements: Map<string, Element>;
  links: Map<string, string>; // "el.port" -> "el.port", symmetric
  signals: Map<string, Signal>;
  platforms: Map<string, Platform>;
  boundaries: Map<string, Boundary>; // keyed by "el.port"
  blocks: Map<string, Block>;
}
/** One directed passage over an element. */
export interface Trav { el: string; from: Port; to: Port }

export function emptyNetwork(name = 'unnamed'): Network {
  return {
    name, elements: new Map(), links: new Map(), signals: new Map(),
    platforms: new Map(), boundaries: new Map(), blocks: new Map(),
  };
}
export const PORTS: Record<Kind, Port[]> = { track: ['a', 'b'], points: ['s', 'n', 'r'], crossing: ['a', 'b', 'c', 'd'] };

export function exits(kind: Kind, from: Port): Port[] {
  if (kind === 'track') return from === 'a' ? ['b'] : ['a'];
  if (kind === 'points') return from === 's' ? ['n', 'r'] : ['s'];
  return from === 'a' ? ['b'] : from === 'b' ? ['a'] : from === 'c' ? ['d'] : ['c'];
}
export const travId = (t: Trav): string => `${t.el}:${t.from}>${t.to}`;
export const reverse = (t: Trav): Trav => ({ el: t.el, from: t.to, to: t.from });
export function el(net: Network, id: string): Element {
  const e = net.elements.get(id);
  if (!e) throw new Error(`unknown element ${id}`);
  return e;
}
/** The element and port met on leaving `id` by `port`, if any. */
export function across(net: Network, id: string, port: Port): { el: string; port: Port } | undefined {
  const l = net.links.get(`${id}.${port}`);
  if (!l) return undefined;
  const i = l.lastIndexOf('.');
  return { el: l.slice(0, i), port: l.slice(i + 1) as Port };
}
/** All passages that can follow `t`, over all point positions. */
export function following(net: Network, t: Trav): Trav[] {
  const n = across(net, t.el, t.to);
  if (!n) return [];
  return exits(el(net, n.el).kind, n.port).map((to) => ({ el: n.el, from: n.port, to }));
}
/** Position of the points that this passage needs. */
export function needs(net: Network, t: Trav): 'N' | 'R' | undefined {
  if (el(net, t.el).kind !== 'points') return undefined;
  return t.from === 'r' || t.to === 'r' ? 'R' : 'N';
}
/** Signal read by a train leaving over passage `t`. */
export function signalAfter(net: Network, t: Trav, mainOnly = true): Signal | undefined {
  for (const s of net.signals.values()) {
    if (s.track !== t.el || (mainOnly && s.kind !== 'main')) continue;
    if ((s.dir === 'up' ? 'b' : 'a') === t.to) return s;
  }
  return undefined;
}
export const sectionOf = (net: Network, id: string): string => el(net, id).section;
export function sections(net: Network): string[] {
  return [...new Set([...net.elements.values()].map((e) => e.section))];
}
export function allTraversals(net: Network): Trav[] {
  const out: Trav[] = [];
  for (const e of net.elements.values())
    for (const from of PORTS[e.kind]) for (const to of exits(e.kind, from)) out.push({ el: e.id, from, to });
  return out;
}
/** Gradient in permille (positive = climbing) at distance `x` into passage `t`. */
export function gradeAt(e: Element, t: Trav, x: number): number {
  const fwd = t.from === 'a' || t.from === 's' || t.from === 'c';
  const pos = fwd ? x : e.length - x;
  let g = 0;
  for (const q of e.grades) if (q.at <= pos) g = q.permille;
  return fwd ? g : -g;
}
