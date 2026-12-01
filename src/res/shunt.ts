/**
 * Yard shunting: sidings off one headshunt, the engine on the points side. A move takes k wagons from the open end of
 * one siding and sets any number of them back on another. Solved optimally by A* and checked by breadth-first search.
 */
import { Heap } from '../core/util.js';

export interface Yard { caps: number[]; head: number; start: string[][]; goal: { siding: number; order: string[] } }
export interface Move { kind: 'take' | 'set'; siding: number; count: number }
export interface Shunted { moves: Move[]; expanded: number }
/** Sidings list wagons from the buffer stop outwards; the last is at the open end. `head` lists from the engine outwards. */
export interface YardState { sidings: string[][]; head: string[]; at?: number }

export const startState = (y: Yard): YardState => ({ sidings: y.start.map((s) => s.slice()), head: [] });
export function legal(y: Yard, s: YardState, m: Move): boolean {
  const n = s.sidings[m.siding];
  if (!n || m.count < 1) return false;
  return m.kind === 'take' ? m.count <= n.length && s.head.length + m.count <= y.head : m.count <= s.head.length && n.length + m.count <= y.caps[m.siding]!;
}
/** The wagon nearest the open end couples first, so the engine's cut grows outwards and works as a stack. */
export function play(s: YardState, m: Move): YardState {
  const sidings = s.sidings.map((q) => q.slice());
  const head = s.head.slice();
  const q = sidings[m.siding]!;
  if (m.kind === 'take') head.push(...q.splice(q.length - m.count).reverse());
  else q.push(...head.splice(head.length - m.count).reverse());
  return { sidings, head, at: m.siding };
}
export function solved(y: Yard, s: YardState): boolean {
  return s.head.length === 0 && s.sidings[y.goal.siding]!.join(',') === y.goal.order.join(',');
}
const key = (s: YardState): string => s.sidings.map((q) => q.join(',')).join('|') + '#' + s.head.join(',');

/** Admissible estimate: each siding holding a wagon that must move needs its own take, and at least one set must follow. */
function estimate(y: Yard, s: YardState): number {
  if (solved(y, s)) return 0;
  const g = s.sidings[y.goal.siding]!;
  let ok = 0;
  while (ok < g.length && g[ok] === y.goal.order[ok]) ok++;
  let h = 0;
  if (ok < g.length) h++; // something must come out of the goal siding
  const inHead = new Set(s.head);
  const rest = y.goal.order.slice(ok);
  // Distinct sidings that still hold wanted wagons: each needs its own take.
  const from = new Set<number>();
  s.sidings.forEach((q, i) => { if (i !== y.goal.siding && q.some((w) => rest.includes(w))) from.add(i); });
  h += from.size;
  if (rest.length > 0 || inHead.size > 0) h++; // at least one set
  return h;
}

export function solveYard(y: Yard, limit = 2_000_000, astar = true): Shunted | undefined {
  const s0 = startState(y);
  const h = new Heap<{ s: YardState; g: number; k: string }>();
  const g = new Map<string, number>([[key(s0), 0]]);
  const par = new Map<string, { k: string; m: Move }>();
  h.push(astar ? estimate(y, s0) : 0, { s: s0, g: 0, k: key(s0) });
  let expanded = 0;
  for (let x = h.pop(); x; x = h.pop()) {
    const { s, k } = x.value;
    if (x.value.g > g.get(k)!) continue;
    if (solved(y, s)) {
      const moves: Move[] = [];
      for (let q = k; par.has(q); q = par.get(q)!.k) moves.push(par.get(q)!.m);
      return { moves: moves.reverse(), expanded };
    }
    if (++expanded > limit) return undefined;
    for (const m of movesFrom(y, s)) {
      const n = play(s, m);
      const nk = key(n);
      const c = x.value.g + 1;
      if (c >= (g.get(nk) ?? Infinity)) continue;
      g.set(nk, c);
      par.set(nk, { k, m });
      h.push(c + (astar ? estimate(y, n) : 0), { s: n, g: c, k: nk });
    }
  }
  return undefined;
}
export function movesFrom(y: Yard, s: YardState): Move[] {
  const out: Move[] = [];
  for (let i = 0; i < s.sidings.length; i++) for (const kind of ['take', 'set'] as const)
    for (let c = 1; c <= y.head; c++) { const m: Move = { kind, siding: i, count: c }; if (legal(y, s, m)) out.push(m); else break; }
  return out;
}
/** The yard used by the workbench: three sidings of 5, 3 and 3, headshunt of 3, eight wagons. */
export function classicYard(perm: number[]): Yard {
  const w = perm.map((i) => 'ABCDEFGH'[i]!);
  return { caps: [5, 3, 3], head: 3, start: [w.slice(0, 5), w.slice(5, 8), []], goal: { siding: 0, order: ['A', 'B', 'C', 'D', 'E'] } };
}
