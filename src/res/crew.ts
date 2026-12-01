/**
 * Crew duty scheduling. Tasks are driving pieces; a duty is a chain of tasks that keeps to spread, driving and
 * break rules. Set covering by column generation: the pricing problem is a resource-constrained shortest path
 * solved by label setting, so the final linear program is a true lower bound. Integer duties come from branch and
 * bound over the generated columns; when that meets the rounded bound it is proven optimal.
 */
import { solveLp } from './lp.js';

export interface Task { id: string; from: string; to: string; start: number; end: number }
export interface Rules { maxSpread: number; maxDriving: number; maxStretch: number; breakLen: number; change: number; fixed: number; perMinute: number }
export interface Duty { tasks: number[]; cost: number }
export interface CrewPlan { duties: Duty[]; cost: number; lp: number; columns: number; rounds: number; proven: boolean; uncovered: string[] }

interface Label { last: number; cost: number; start: number; driving: number; stretch: number; tasks: number[] }

const canFollow = (a: Task, b: Task, r: Rules): boolean => a.to === b.from && a.end + r.change <= b.start;
const dutyCost = (r: Rules, spread: number): number => r.fixed + r.perMinute * spread;

function first(ts: Task[], i: number, r: Rules): Label | undefined {
  const d = ts[i]!.end - ts[i]!.start;
  return d > r.maxDriving || d > r.maxStretch || d > r.maxSpread ? undefined : { last: i, cost: 0, start: ts[i]!.start, driving: d, stretch: d, tasks: [i] };
}
function extend(ts: Task[], l: Label, j: number, r: Rules): Label | undefined {
  const a = ts[l.last]!, b = ts[j]!;
  if (!canFollow(a, b, r)) return undefined;
  const d = b.end - b.start;
  const rested = b.start - a.end >= r.breakLen;
  const stretch = rested ? d : l.stretch + d;
  if (b.end - l.start > r.maxSpread || l.driving + d > r.maxDriving || stretch > r.maxStretch) return undefined;
  return { last: j, cost: 0, start: l.start, driving: l.driving + d, stretch, tasks: [...l.tasks, j] };
}

/** All legal duties, for checking against brute force. */
export function allDuties(ts: Task[], r: Rules): Duty[] {
  const out: Duty[] = [];
  const go = (l: Label): void => {
    out.push({ tasks: l.tasks, cost: dutyCost(r, ts[l.last]!.end - l.start) });
    for (let j = 0; j < ts.length; j++) if (ts[j]!.start >= ts[l.last]!.end) { const n = extend(ts, l, j, r); if (n) go(n); }
  };
  for (let i = 0; i < ts.length; i++) { const l = first(ts, i, r); if (l) go(l); }
  return out;
}

/** Duties of most negative reduced cost, by label setting with dominance on (dual sum, driving, stretch) per start. */
export function price(ts: Task[], r: Rules, dual: number[], keep = 12): { duty: Duty; reduced: number }[] {
  const order = ts.map((_, i) => i).sort((a, b) => ts[a]!.start - ts[b]!.start || a - b);
  const labels: Label[][] = ts.map(() => []);
  const push = (l: Label): void => {
    const L = labels[l.last]!;
    // cost holds minus the collected duals; a later start is a shorter spread, hence better.
    if (L.some((m) => m.cost <= l.cost + 1e-12 && m.start >= l.start && m.driving <= l.driving && m.stretch <= l.stretch)) return;
    labels[l.last] = L.filter((m) => !(l.cost <= m.cost && l.start >= m.start && l.driving <= m.driving && l.stretch <= m.stretch));
    labels[l.last]!.push(l);
  };
  for (const i of order) { const l = first(ts, i, r); if (l) { l.cost = -dual[i]!; push(l); } }
  for (const i of order) for (const l of labels[i]!) for (const j of order) {
    const n = extend(ts, l, j, r);
    if (n) { n.cost = l.cost - dual[j]!; push(n); }
  }
  const found: { duty: Duty; reduced: number }[] = [];
  for (const i of order) for (const l of labels[i]!) {
    const c = dutyCost(r, ts[i]!.end - l.start);
    const red = c + l.cost;
    if (red < -1e-7) found.push({ duty: { tasks: l.tasks, cost: c }, reduced: red });
  }
  found.sort((a, b) => a.reduced - b.reduced);
  return found.slice(0, keep);
}

export function scheduleCrew(ts: Task[], r: Rules, nodeLimit = 4000): CrewPlan {
  const uncovered = ts.filter((_, i) => !first(ts, i, r)).map((t) => t.id);
  const tasks = ts.map((_, i) => i).filter((i) => first(ts, i, r));
  const cols: Duty[] = tasks.map((i) => ({ tasks: [i], cost: dutyCost(r, ts[i]!.end - ts[i]!.start) }));
  const row = new Map(tasks.map((t, k) => [t, k]));
  const master = (active: Duty[], need: number[]) => {
    const A = need.map(() => new Array<number>(active.length).fill(0));
    const at = new Map(need.map((t, k) => [t, k]));
    active.forEach((d, j) => { for (const t of d.tasks) { const k = at.get(t); if (k !== undefined) A[k]![j] = 1; } });
    return solveLp(active.map((d) => d.cost), A, need.map(() => 1));
  };
  let rounds = 0, lp = master(cols, tasks);
  for (; rounds < 500; rounds++) {
    const dual = ts.map((_, i) => { const k = row.get(i); return k === undefined ? -1e9 : lp.y[k]!; });
    const add = price(ts, r, dual);
    if (add.length === 0) break;
    cols.push(...add.map((a) => a.duty));
    lp = master(cols, tasks);
  }
  // Integer: depth-first branch and bound on the generated columns.
  let best: Duty[] = greedyCover(cols, tasks);
  let bestCost = total(best);
  const integral = cols.every((c) => Math.abs(c.cost - Math.round(c.cost)) < 1e-9);
  const round = (v: number): number => (integral ? Math.ceil(v - 1e-6) : v);
  let nodes = 0;
  const go = (need: number[], usable: Duty[], chosen: Duty[], c: number): void => {
    if (need.length === 0) { if (c < bestCost - 1e-9) { bestCost = c; best = chosen; } return; }
    if (++nodes > nodeLimit || round(lp.value) >= bestCost - 1e-9) return;
    const q = master(usable, need);
    if (q.status !== 'optimal' || round(c + q.value) >= bestCost - 1e-9) return;
    let j = -1, f = -1;
    q.x.forEach((v, k) => { const frac = v > 1e-6 && v < 1 - 1e-6 ? v : -1; if (frac > f) { f = frac; j = k; } });
    if (j < 0) {
      const pickd = usable.filter((_, k) => q.x[k]! > 0.5);
      const cc = c + total(pickd);
      if (cc < bestCost - 1e-9) { bestCost = cc; best = [...chosen, ...pickd]; }
      return;
    }
    const d = usable[j]!;
    const left = need.filter((t) => !d.tasks.includes(t));
    const rest = usable.filter((u) => u !== d);
    go(left, rest.filter((u) => u.tasks.some((t) => left.includes(t))), [...chosen, d], c + d.cost);
    go(need, rest, chosen, c);
  };
  go(tasks, cols, [], 0);
  return { duties: best, cost: bestCost, lp: lp.value, columns: cols.length, rounds, proven: bestCost <= round(lp.value) + 1e-6, uncovered };
}
const total = (d: Duty[]): number => d.reduce((s, x) => s + x.cost, 0);
function greedyCover(cols: Duty[], need: number[]): Duty[] {
  const left = new Set(need);
  const out: Duty[] = [];
  while (left.size) {
    let b: Duty | undefined, score = Infinity;
    for (const c of cols) { const k = c.tasks.filter((t) => left.has(t)).length; if (k && c.cost / k < score) { score = c.cost / k; b = c; } }
    if (!b) break;
    out.push(b);
    for (const t of b.tasks) left.delete(t);
  }
  return out;
}
/** Exact cover optimum over every legal duty, for small instances. */
export function bruteCrew(ts: Task[], r: Rules): number {
  const all = allDuties(ts, r);
  const n = ts.length;
  const D = new Float64Array(2 ** n).fill(Infinity);
  D[0] = 0;
  const ms = all.map((d) => ({ m: d.tasks.reduce((s, t) => s | (1 << t), 0), c: d.cost }));
  for (let s = 0; s < D.length - 1; s++) {
    if (D[s] === Infinity) continue;
    let low = 0;
    while ((s >> low) & 1) low++;
    for (const { m, c } of ms) if ((m >> low) & 1 && D[s]! + c < D[s | m]!) D[s | m] = D[s]! + c;
  }
  return D[D.length - 1]!;
}
