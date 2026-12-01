/** Longitudinal train dynamics. SI units throughout; gradients in permille, speeds in m/s. */
export const G = 9.80665;

export interface TrainType {
  id: string; length: number; mass: number; // metres, kg
  rotating: number; // rotating mass allowance, e.g. 0.06
  a: number; b: number; c: number; // Davis resistance N, N/(m/s), N/(m/s)^2
  force: number; power: number; // starting effort N, power at rail W
  adhesive: number; // share of the weight on driven wheels
  mu: number; // adhesion coefficient when dry and slow
  vmax: number;
  service: number; emergency: number; // m/s^2, at the wheel, on level track
  jerk: number; // m/s^3
  regen: number; // share of service braking energy recovered, 0..1
  eff: number; // traction efficiency
}

export const TRAINS: Record<string, TrainType> = {
  local: { id: 'local', length: 60, mass: 110e3, rotating: 0.07, a: 1800, b: 25, c: 3.4, force: 120e3, power: 1.1e6, adhesive: 0.6, mu: 0.3, vmax: 33.3, service: 0.8, emergency: 1.2, jerk: 0.5, regen: 0.6, eff: 0.85 },
  express: { id: 'express', length: 180, mass: 380e3, rotating: 0.05, a: 5200, b: 60, c: 6.2, force: 260e3, power: 4.2e6, adhesive: 0.35, mu: 0.3, vmax: 55.6, service: 0.7, emergency: 1.1, jerk: 0.4, regen: 0.65, eff: 0.87 },
  freight: { id: 'freight', length: 320, mass: 1100e3, rotating: 0.04, a: 15000, b: 150, c: 22, force: 300e3, power: 3.2e6, adhesive: 0.08, mu: 0.33, vmax: 27.8, service: 0.4, emergency: 0.6, jerk: 0.2, regen: 0, eff: 0.85 },
};

/** Curtius-Kniffler shape, scaled so that it equals mu at standstill. */
export function adhesion(t: TrainType, v: number): number {
  const ck = (x: number): number => 7.5 / (44 + 3.6 * x) + 0.161;
  return (t.mu * ck(v)) / ck(0);
}
/** Largest tractive effort at speed v, N. */
export function effort(t: TrainType, v: number): number {
  return Math.min(t.force, v > 0.1 ? t.power / v : t.force, adhesion(t, v) * t.adhesive * t.mass * G);
}
export function davis(t: TrainType, v: number): number { return t.a + t.b * v + t.c * v * v; }
export const inertia = (t: TrainType): number => t.mass * (1 + t.rotating);

/** A line profile: gradient, curve radius and speed limit as steps in x. */
export interface Profile { length: number; grades: { at: number; permille: number }[]; curves: { at: number; radius: number }[]; limits: { at: number; v: number }[] }
export function flat(length: number, v: number): Profile {
  return { length, grades: [{ at: 0, permille: 0 }], curves: [], limits: [{ at: 0, v }] };
}
function stepValue<S extends { at: number }>(s: S[], x: number, val: (s: S) => number, first: number): number {
  let r = first;
  for (const q of s) { if (q.at > x) break; r = val(q); }
  return r;
}
/** Mean of a step function over [a, b]; before the first step the first value applies. */
function meanStep<S extends { at: number }>(s: S[], a: number, b: number, val: (s: S) => number, first: number): number {
  if (b - a < 1e-9) return stepValue(s, b, val, first);
  let sum = 0, x = a, cur = first;
  for (const q of s) {
    if (q.at <= a) { cur = val(q); continue; }
    if (q.at >= b) break;
    sum += cur * (q.at - x); x = q.at; cur = val(q);
  }
  return (sum + cur * (b - x)) / (b - a);
}
/** Gradient and curve force against a train whose head is at x, averaged over its length. */
export function trackForce(t: TrainType, p: Profile, x: number): number {
  const g = meanStep(p.grades, x - t.length, x, (q) => q.permille, p.grades[0]?.permille ?? 0);
  const c = p.curves.length === 0 ? 0 : meanStep(p.curves, x - t.length, x, (q) => curveResistance(q.radius), 0);
  return (t.mass * G * (g + c)) / 1000;
}
/** Curve resistance in N/kN (Roeckl); 0 means straight. */
export function curveResistance(radius: number): number { return radius <= 0 ? 0 : radius >= 300 ? 650 / (radius - 55) : 500 / (radius - 30); }

/** Lowest speed limit under any part of the train. */
export function limitAt(t: TrainType, p: Profile, x: number): number {
  let lim = t.vmax, cur = Infinity;
  for (const q of p.limits) {
    if (q.at <= x - t.length) { cur = q.v; continue; }
    if (q.at > x) break;
    lim = Math.min(lim, q.v);
  }
  return Math.min(lim, cur);
}

export interface Sample { t: number; x: number; v: number; e: number; mode: string }

/** Acceleration for a given wheel force (negative = braking). */
export function accel(t: TrainType, p: Profile, x: number, v: number, f: number): number {
  return (f - davis(t, v) - trackForce(t, p, x)) / inertia(t);
}

export interface Run { time: number; energy: number; traction: number; regen: number; samples: Sample[]; reached: boolean }

/** One RK4 step of (x, v) with the force as a function of the state. */
export function rk4(t: TrainType, p: Profile, x: number, v: number, dt: number, f: (x: number, v: number) => number): [number, number] {
  const A = (xx: number, vv: number): number => accel(t, p, xx, Math.max(0, vv), f(xx, vv));
  const k1v = A(x, v), k1x = v;
  const k2v = A(x + (dt / 2) * k1x, v + (dt / 2) * k1v), k2x = v + (dt / 2) * k1v;
  const k3v = A(x + (dt / 2) * k2x, v + (dt / 2) * k2v), k3x = v + (dt / 2) * k2v;
  const k4v = A(x + dt * k3x, v + dt * k3v), k4x = v + dt * k3v;
  return [x + (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x), v + (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v)];
}

/**
 * Integrates until `stop` first becomes non-negative, locating the crossing by bisection on the step length.
 * Returns the state at the event.
 */
export function integrateUntil(t: TrainType, p: Profile, s0: { t: number; x: number; v: number }, f: (x: number, v: number) => number,
  stop: (x: number, v: number) => number, dt = 0.5, onStep?: (t: number, x: number, v: number) => void): { t: number; x: number; v: number; hit: boolean } {
  let { t: tm, x, v } = s0;
  for (let i = 0; i < 200000; i++) {
    const [nx, nv] = rk4(t, p, x, v, dt, f);
    if (stop(nx, nv) >= 0) {
      let lo = 0, hi = dt;
      for (let k = 0; k < 60; k++) {
        const m = (lo + hi) / 2;
        const [mx, mv] = rk4(t, p, x, v, m, f);
        if (stop(mx, mv) >= 0) hi = m; else lo = m;
      }
      const [ex, ev] = rk4(t, p, x, v, hi, f);
      onStep?.(tm + hi, ex, ev);
      return { t: tm + hi, x: ex, v: ev, hit: true };
    }
    if (nv <= 0) return { t: tm + dt, x: nx, v: 0, hit: false };
    x = nx; v = nv; tm += dt;
    onStep?.(tm, x, v);
  }
  return { t: tm, x, v, hit: false };
}

/** Backward curve of highest speeds from which the service brake still respects every limit and the stop at the end. */
export function ceiling(t: TrainType, p: Profile, dx: number, brake = t.service, vEnd = 0): Float64Array {
  const n = Math.round(p.length / dx);
  const out = new Float64Array(n + 1);
  out[n] = Math.min(vEnd, limitAt(t, p, p.length));
  for (let i = n - 1; i >= 0; i--) {
    const x = (i + 0.5) * dx;
    const w = out[i + 1]!;
    // Work-energy over the step, with resistance at the end speed (one corrector).
    let v2 = w * w;
    for (let k = 0; k < 3; k++) {
      const vm = (w + Math.sqrt(Math.max(0, v2))) / 2;
      const dec = Math.max(0.02, brake + (davis(t, vm) + trackForce(t, p, x)) / inertia(t));
      v2 = w * w + 2 * dec * dx;
    }
    out[i] = Math.min(Math.sqrt(v2), limitAt(t, p, i * dx), limitAt(t, p, Math.min(p.length, (i + 1) * dx)));
  }
  return out;
}

/** Fastest run from rest to rest under the limits, on a distance grid. */
export function fastest(t: TrainType, p: Profile, dx = 5, v0 = 0, vEnd = 0): Run {
  const n = Math.max(1, Math.round(p.length / dx));
  const h = p.length / n;
  const cap = ceiling(t, p, h, t.service, vEnd);
  const samples: Sample[] = [{ t: 0, x: 0, v: v0, e: 0, mode: 'power' }];
  let v = v0, tm = 0, e = 0, tr = 0, rg = 0;
  for (let i = 0; i < n; i++) {
    const x = i * h;
    const vm = Math.max(v, 0.3);
    let v2 = v * v;
    let vn = v;
    for (let k = 0; k < 4; k++) {
      const mid = k === 0 ? vm : Math.max(0.15, (v + vn) / 2);
      const a = accel(t, p, x + h / 2, mid, effort(t, mid));
      v2 = v * v + 2 * a * h;
      vn = Math.sqrt(Math.max(0, v2));
    }
    if (v2 <= 0) return { time: tm, energy: e, traction: tr, regen: rg, samples, reached: false };
    const w = Math.min(vn, cap[i + 1]!);
    const mid = Math.max(0.05, (v + w) / 2);
    const force = (inertia(t) * (w * w - v * v)) / (2 * h) + davis(t, mid) + trackForce(t, p, x + h / 2);
    if (force > 0) tr += force * h; else rg += -force * h * t.regen;
    e = tr / t.eff - rg;
    tm += h / mid;
    v = w;
    samples.push({ t: tm, x: x + h, v, e, mode: w < vn - 1e-9 ? (force < 0 ? 'brake' : 'cruise') : 'power' });
  }
  return { time: tm, energy: e, traction: tr, regen: rg, samples, reached: true };
}
