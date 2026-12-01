/** Braking distances, closed forms and the supervision curves of a cab-signalled train. */
import { G } from '../train/train.js';

/** Stopping distance under a constant deceleration. */
export const stopDistance = (v: number, b: number): number => (v * v) / (2 * b);

/** Deceleration on a gradient (permille, positive = uphill). */
export const onGrade = (b: number, permille: number, rotating = 0): number => b + (G * permille) / 1000 / (1 + rotating);

/**
 * Stopping distance when the deceleration grows at the jerk limit to b (closed form).
 * Phase 1: a = -j t. If the train would stop before b is reached, v = j t^2 / 2 ends it.
 */
export function jerkStop(v: number, b: number, j: number, base = 0): { distance: number; time: number } {
  // `base` is a constant deceleration always present (gradient); the brake adds up to b on top.
  const tr = b / j;
  const vEnd = v - base * tr - (b * tr) / 2;
  if (vEnd > 0) {
    const d1 = v * tr - (base * tr * tr) / 2 - (j * tr * tr * tr) / 6;
    const a = b + base;
    return { distance: d1 + (vEnd * vEnd) / (2 * a), time: tr + vEnd / a };
  }
  const t = (-base + Math.sqrt(base * base + 2 * j * v)) / j;
  return { distance: v * t - (base * t * t) / 2 - (j * t * t * t) / 6, time: t };
}

export interface Supervision { service: number; emergency: number; jerk: number; tReact: number; tBrake: number; margin: number }
export interface Curves { permitted: number; warning: number; service: number; emergency: number }

/** Highest speed from which distance d suffices, by bisection on a monotone distance law. */
function invert(d: number, law: (v: number) => number, vmax = 150): number {
  if (d <= law(0)) return 0;
  let lo = 0, hi = vmax;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (law(m) <= d) lo = m; else hi = m; }
  return lo;
}
/**
 * Speeds at distance d before a target of speed vt: permitted < warning < service intervention < emergency intervention.
 * `permille` is the gradient on the approach.
 */
export function supervise(s: Supervision, d: number, vt: number, permille: number): Curves {
  const base = (G * permille) / 1000;
  // Distance to come down from v to the target with the jerk-limited brake; never counts on less than 0.05 m/s^2 net.
  const down = (b: number) => (v: number): number => {
    const q = Math.max(base, 0.05 - b);
    return v <= vt ? 0 : Math.max(0, jerkStop(v, b, s.jerk, q).distance - (vt * vt) / (2 * (b + q)));
  };
  const ds = down(s.service);
  const e = invert(d - s.margin / 2, down(s.emergency));
  const sv = Math.min(e, invert(d - s.margin, ds));
  const w = Math.min(sv, invert(d - s.margin, (v) => ds(v) + v * s.tBrake));
  const p = Math.min(w, invert(d - s.margin, (v) => ds(v) + v * (s.tBrake + s.tReact)));
  return { permitted: Math.max(p, Math.min(vt, sv)), warning: Math.max(w, Math.min(vt, sv)), service: sv, emergency: e };
}

export type Intervention = 'none' | 'warn' | 'service' | 'emergency';
export function intervene(c: Curves, v: number): Intervention {
  return v > c.emergency ? 'emergency' : v > c.service ? 'service' : v > c.warning ? 'warn' : 'none';
}

export type Aspect = 'red' | 'yellow' | 'double-yellow' | 'green';
/** Aspect of a signal given how many signals in succession from it are cleared (0 = this one is not). */
export function aspect(aspects: 2 | 3 | 4, clearedAhead: number): Aspect {
  if (clearedAhead === 0) return 'red';
  if (aspects === 2) return 'green';
  if (clearedAhead === 1) return 'yellow';
  if (aspects === 4 && clearedAhead === 2) return 'double-yellow';
  return 'green';
}
