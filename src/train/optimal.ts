/**
 * Energy-optimal driving from stop to stop by the maximum principle.
 *
 * Work per unit inertia, with distance as the independent variable:
 *   v dv/dx = u - r(v) - g(x),    minimise  integral u+ - rho u- dx + lambda * time.
 * With theta = (costate of v)/v:    dtheta/dx = theta r'(v)/v - lambda/v^3
 *   theta > 1 full power,  theta = 1 hold speed V where V^2 r'(V) = lambda,
 *   rho < theta < 1 coast,  theta = rho  partial (regenerative) braking hold,  theta < rho full brake.
 * For each lambda one extremal is built by a shooting bisection on the point where coasting begins.
 */
import { davis, effort, inertia, trackForce, type Profile, type TrainType } from './train.js';

export interface Phase { mode: 'power' | 'cruise' | 'coast' | 'brake'; x0: number; x1: number; v0: number; v1: number; time: number }
export interface Optimal { lambda: number; cruise: number; time: number; energy: number; phases: Phase[]; samples: { x: number; v: number; t: number }[]; steep: boolean; residual: number }

export interface Problem { train: TrainType; profile: Profile; vmax: number; rho: number }

export const specific = (t: TrainType) => ({
  r: (v: number): number => davis(t, v) / inertia(t),
  dr: (v: number): number => (t.b + 2 * t.c * v) / inertia(t),
  power: (v: number): number => effort(t, v) / inertia(t),
  brake: t.service,
});
/** Speed that the costate holds: V^2 r'(V) = lambda, V strictly increasing in lambda. */
export function cruiseSpeed(t: TrainType, lambda: number): number {
  const { dr } = specific(t);
  let lo = 0, hi = 400;
  for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (m * m * dr(m) < lambda) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
/** Level track without regeneration: braking starts at U = lambda V / (lambda + V r(V)). */
export function brakeSpeed(t: TrainType, lambda: number, v: number): number {
  return (lambda * v) / (lambda + v * specific(t).r(v));
}

interface Pt { x: number; v: number; t: number }
const STEP = 4;

/** Integrates dv/dx style arcs with RK4 in x until `stop`; event located by bisection of the last step. */
function arc(p: Problem, from: Pt, u: (v: number) => number, stop: (x: number, v: number) => boolean, dir: 1 | -1, limit: number): { pts: Pt[]; hit: boolean } {
  const { r } = specific(p.train);
  const M = inertia(p.train);
  // State is (w = v^2 / 2, t); dw/dx = u - r - g.
  const dw = (x: number, w: number): number => { const v = Math.sqrt(Math.max(2 * w, 1e-8)); return u(v) - r(v) - trackForce(p.train, p.profile, x) / M; };
  const pts: Pt[] = [from];
  let x = from.x, w = (from.v * from.v) / 2, t = from.t;
  const step = (h: number): [number, number, number] => {
    const k1 = dw(x, w), k2 = dw(x + h / 2, w + (h / 2) * k1), k3 = dw(x + h / 2, w + (h / 2) * k2), k4 = dw(x + h, w + h * k3);
    const nw = w + (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
    const v0 = Math.sqrt(Math.max(0, 2 * w)), v1 = Math.sqrt(Math.max(0, 2 * nw));
    return [x + h, nw, t + (2 * Math.abs(h)) / Math.max(1e-6, v0 + v1) * dir];
  };
  for (let i = 0; i < 100000; i++) {
    if (dir > 0 ? x >= limit - 1e-9 : x <= limit + 1e-9) return { pts, hit: false };
    const h = dir * Math.min(STEP, Math.abs(limit - x));
    const s = step(h);
    const v = Math.sqrt(Math.max(0, 2 * s[1]));
    if (s[1] <= 0 || stop(s[0], v)) {
      let lo = 0, hi = h;
      for (let k = 0; k < 50; k++) {
        const m = (lo + hi) / 2;
        const q = step(m);
        if (q[1] <= 0 || stop(q[0], Math.sqrt(Math.max(0, 2 * q[1])))) hi = m; else lo = m;
      }
      const q = step(hi);
      pts.push({ x: q[0], v: Math.sqrt(Math.max(0, 2 * q[1])), t: q[2] });
      return { pts, hit: true };
    }
    x = s[0]; w = s[1]; t = s[2];
    pts.push({ x, v, t });
  }
  return { pts, hit: false };
}

const interp = (pts: Pt[], x: number): number => { // pts increasing in x; linear in v^2
  let lo = 0, hi = pts.length - 1;
  if (x <= pts[0]!.x) return pts[0]!.v;
  if (x >= pts[hi]!.x) return pts[hi]!.v;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m]!.x <= x) lo = m; else hi = m; }
  const a = pts[lo]!, b = pts[hi]!;
  const f = (x - a.x) / Math.max(1e-12, b.x - a.x);
  return Math.sqrt(Math.max(0, a.v * a.v + (b.v * b.v - a.v * a.v) * f));
};

export function solveLambda(p: Problem, lambda: number): Optimal {
  const { train: tr, profile } = p;
  const sp = specific(tr);
  const L = profile.length;
  const cs = Math.max(2, L / 1000); // coasting step, refined near the braking curve
  const V = cruiseSpeed(tr, lambda);
  const hold = Math.min(V, p.vmax, tr.vmax);
  const up = arc(p, { x: 0, v: 0, t: 0 }, sp.power, (_x, v) => v >= hold, 1, L);
  const down = arc(p, { x: L, v: 0, t: 0 }, () => -sp.brake, (_x, v) => v >= hold, -1, 0);
  const brakePts = down.pts.slice().reverse();
  const xHold = up.hit ? up.pts[up.pts.length - 1]!.x : Infinity;
  // Where the power curve or the hold line meets the braking curve.
  const top = (x: number): number => (x >= xHold ? hold : interp(up.pts, x));
  let lo = 0, hi = L;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; const b = m < brakePts[0]!.x ? Infinity : interp(brakePts, m); if (top(m) < b) lo = m; else hi = m; }
  const xMeet = lo;
  /** Coast from xc with theta = 1 and report theta - rho at the braking curve (positive: coasting began too late). */
  const coast = (xc: number): { theta: number; pts: Pt[] } => {
    let x = xc, v = top(xc), th = 1;
    const M = inertia(tr);
    const pts: Pt[] = [{ x, v, t: 0 }];
    const f = (xx: number, vv: number, tt: number): [number, number] => {
      const q = Math.max(vv, 0.2);
      return [(-sp.r(q) - trackForce(tr, profile, xx) / M) / q, (tt * sp.dr(q)) / q - lambda / (q * q * q)];
    };
    let tm = 0;
    for (let i = 0; i < 100000; i++) {
      const gap = x < brakePts[0]!.x ? Infinity : interp(brakePts, x) - v;
      if (gap <= 1e-9 || x >= L || v <= 0.3) return { theta: v <= 0.3 ? -1 : th, pts };
      const room = Math.max(1e-4, Math.min(cs, gap === Infinity ? Math.max(0.5, Math.min(cs, brakePts[0]!.x - x)) : Math.max(0.002, (gap * v) / (sp.brake + 1) / 2)));
      const h = Math.min(room, L - x);
      const [a1, b1] = f(x, v, th), [a2, b2] = f(x + h / 2, v + (h / 2) * a1, th + (h / 2) * b1);
      const nv = v + h * a2;
      tm += h / Math.max(0.1, (v + nv) / 2);
      x += h; v = nv; th += h * b2;
      pts.push({ x, v, t: tm });
    }
    return { theta: th, pts };
  };
  // theta at braking decreases as coasting starts earlier; find theta = rho.
  let a = 0, b = xMeet;
  for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (coast(m).theta < p.rho) a = m; else b = m; }
  const xc = (a + b) / 2;
  const c = coast(xc);
  const residual = c.theta - p.rho;
  // Assemble.
  const phases: Phase[] = [];
  const samples: { x: number; v: number; t: number }[] = [];
  let tm = 0;
  const add = (mode: Phase['mode'], pts: Pt[]): void => {
    if (pts.length < 2) return;
    const t0 = tm;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) tm += (2 * (pts[i]!.x - pts[i - 1]!.x)) / Math.max(1e-6, pts[i]!.v + pts[i - 1]!.v);
      samples.push({ x: pts[i]!.x, v: pts[i]!.v, t: tm });
    }
    phases.push({ mode, x0: pts[0]!.x, x1: pts[pts.length - 1]!.x, v0: pts[0]!.v, v1: pts[pts.length - 1]!.v, time: tm - t0 });
  };
  const upEnd = Math.min(xc, xHold);
  add('power', [...up.pts.filter((q) => q.x < upEnd - 1e-9), { x: upEnd, v: top(upEnd), t: 0 }]);
  let steep = false;
  if (xc > xHold + 1e-6) {
    const n = Math.max(2, Math.ceil((xc - xHold) / 20));
    const pts: Pt[] = [];
    for (let i = 0; i <= n; i++) {
      const x = xHold + ((xc - xHold) * i) / n;
      pts.push({ x, v: hold, t: 0 });
      const need = sp.r(hold) + trackForce(tr, profile, x) / inertia(tr);
      if (need > sp.power(hold) + 1e-9 || need < 0) steep = true;
    }
    add('cruise', pts);
  }
  add('coast', c.pts);
  const xb = c.pts[c.pts.length - 1]!.x;
  add('brake', [{ x: xb, v: c.pts[c.pts.length - 1]!.v, t: 0 }, ...brakePts.filter((q) => q.x > xb + 1e-9)]);
  // Energy as mechanical work at the wheel per unit inertia.
  let E = 0;
  const M = inertia(tr);
  for (const ph of phases) {
    const seg = samples.filter((s) => s.x >= ph.x0 - 1e-9 && s.x <= ph.x1 + 1e-9);
    for (let i = 1; i < seg.length; i++) {
      const h = seg[i]!.x - seg[i - 1]!.x;
      if (h <= 0) continue;
      const v = (seg[i]!.v + seg[i - 1]!.v) / 2;
      if (ph.mode === 'power') E += sp.power(Math.max(v, 1e-3)) * h;
      else if (ph.mode === 'cruise') { const n = sp.r(v) + trackForce(tr, profile, (seg[i]!.x + seg[i - 1]!.x) / 2) / M; E += n > 0 ? n * h : p.rho * n * h; }
      else if (ph.mode === 'brake') E -= p.rho * sp.brake * h;
    }
  }
  return { lambda, cruise: hold, time: tm, energy: E * M, phases, samples, steep, residual };
}

/** Energy-optimal run that takes the given time, by bisection on lambda. */
export function solveTime(p: Problem, time: number): Optimal {
  // Illinois iteration on log lambda; time falls as lambda grows.
  let lo = -9, hi = 8;
  let fl = solveLambda(p, Math.exp(lo)).time - time, fh = solveLambda(p, Math.exp(hi)).time - time;
  if (fl <= 0) return solveLambda(p, Math.exp(lo));
  if (fh >= 0) return solveLambda(p, Math.exp(hi));
  let side = 0;
  for (let i = 0; i < 60; i++) {
    // Early on the curve is far from straight, so begin with bisection.
    const m = i < 4 ? (lo + hi) / 2 : (lo * fh - hi * fl) / (fh - fl);
    const o = solveLambda(p, Math.exp(m));
    const f = o.time - time;
    if (Math.abs(f) < 1e-4 || hi - lo < 1e-10) return o;
    if (f > 0) { lo = m; fl = f; if (side === 1) fh /= 2; side = 1; } else { hi = m; fh = f; if (side === -1) fl /= 2; side = -1; }
  }
  return solveLambda(p, Math.exp((lo + hi) / 2));
}
export function pareto(p: Problem, n = 12, lo = -4, hi = 4): Optimal[] {
  return Array.from({ length: n }, (_, i) => solveLambda(p, Math.exp(lo + ((hi - lo) * i) / (n - 1))));
}

/**
 * Independent check: dynamic programming on a grid of distance and kinetic energy, minimising energy + lambda * time.
 * Controls are the moves between energy levels that the train can make over one step.
 */
export function dpCost(p: Problem, lambda: number, nx = 200, nw = 400): number {
  const sp = specific(p.train);
  const M = inertia(p.train);
  const L = p.profile.length;
  const h = L / nx;
  const vmax = Math.min(p.vmax, p.train.vmax);
  const wMax = (vmax * vmax) / 2;
  const dw = wMax / nw;
  let J = new Float64Array(nw + 1).fill(Infinity);
  J[0] = 0;
  for (let i = nx - 1; i >= 0; i--) {
    const N = new Float64Array(nw + 1).fill(Infinity);
    const g = trackForce(p.train, p.profile, (i + 0.5) * h) / M;
    for (let a = 0; a <= nw; a++) {
      const va = Math.sqrt(2 * a * dw);
      const vm0 = Math.max(va, 0.5);
      const hiW = a * dw + (sp.power(vm0) + 1) * h;
      const loW = a * dw - (sp.brake + sp.r(vm0) + Math.abs(g) + 0.2) * h;
      const b0 = Math.max(0, Math.floor(loW / dw)), b1 = Math.min(nw, Math.ceil(hiW / dw));
      for (let b = b0; b <= b1; b++) {
        if (J[b] === Infinity) continue;
        const vb = Math.sqrt(2 * b * dw);
        const vm = (va + vb) / 2;
        if (vm <= 0) continue;
        const u = ((b - a) * dw) / h + sp.r(vm) + g;
        if (u > sp.power(vm) + 1e-12 || u < -sp.brake - 1e-12) continue;
        const c = (u > 0 ? u : p.rho * u) * h + (lambda * h) / vm + J[b]!;
        if (c < N[a]!) N[a] = c;
      }
    }
    J = N;
  }
  return J[0]! * M;
}
