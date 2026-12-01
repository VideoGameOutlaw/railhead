/** Dense two-phase primal simplex: minimise c x, A x >= b, x >= 0. Returns primal and dual values. */
export interface LpResult { status: 'optimal' | 'infeasible' | 'unbounded'; x: number[]; y: number[]; value: number }
const E = 1e-9;

export function solveLp(c: number[], A: number[][], b: number[]): LpResult {
  const m = A.length, n = c.length;
  // Columns: n structural, m surplus, m artificial, rhs. Rows are scaled so that b >= 0.
  const W = n + 2 * m + 1;
  const sign = b.map((v) => (v < 0 ? -1 : 1));
  const T = A.map((row, i) => {
    const r = new Float64Array(W);
    for (let j = 0; j < n; j++) r[j] = sign[i]! * row[j]!;
    r[n + i] = -sign[i]!;
    r[n + m + i] = 1;
    r[W - 1] = sign[i]! * b[i]!;
    return r;
  });
  const basis = A.map((_, i) => n + m + i);
  const cost1 = new Float64Array(W), cost2 = new Float64Array(W);
  for (let i = 0; i < m; i++) cost1[n + m + i] = 1;
  for (let j = 0; j < n; j++) cost2[j] = c[j]!;
  const z1 = Float64Array.from(cost1), z2 = Float64Array.from(cost2);
  for (let i = 0; i < m; i++) for (let j = 0; j < W; j++) z1[j]! -= T[i]![j]!;
  const pivot = (r: number, q: number): void => {
    const pr = T[r]!;
    const d = pr[q]!;
    for (let j = 0; j < W; j++) pr[j]! /= d;
    for (const row of [...T, z1, z2]) {
      if (row === pr) continue;
      const f = row[q]!;
      if (Math.abs(f) > 1e-13) for (let j = 0; j < W; j++) row[j]! -= f * pr[j]!;
    }
    basis[r] = q;
  };
  const iterate = (z: Float64Array, cols: number): boolean => {
    for (let it = 0; it < 50000; it++) {
      let q = -1, bestz = -E;
      if (it < 2000) { for (let j = 0; j < cols; j++) if (z[j]! < bestz) { bestz = z[j]!; q = j; } }
      else for (let j = 0; j < cols; j++) if (z[j]! < -E) { q = j; break; } // Bland, against cycling
      if (q < 0) return true;
      let r = -1, br = Infinity;
      for (let i = 0; i < m; i++) if (T[i]![q]! > E) { const v = T[i]![W - 1]! / T[i]![q]!; if (v < br - 1e-12 || (v < br + 1e-12 && r >= 0 && basis[i]! < basis[r]!)) { br = v; r = i; } }
      if (r < 0) return false;
      pivot(r, q);
    }
    throw new Error('simplex did not finish');
  };
  iterate(z1, n + m);
  const none = { x: new Array<number>(n).fill(0), y: new Array<number>(m).fill(0), value: NaN };
  if (-z1[W - 1]! > 1e-7) return { status: 'infeasible', ...none };
  for (let i = 0; i < m; i++) if (basis[i]! >= n + m) { let q = -1; for (let j = 0; j < n + m; j++) if (Math.abs(T[i]![j]!) > 1e-7) { q = j; break; } if (q >= 0) pivot(i, q); }
  if (!iterate(z2, n + m)) return { status: 'unbounded', ...none };
  const x = new Array<number>(n).fill(0);
  basis.forEach((j, i) => { if (j < n) x[j] = T[i]![W - 1]!; });
  // The reduced cost of surplus i is the dual of row i.
  const y = Array.from({ length: m }, (_, i) => z2[n + i]!);
  return { status: 'optimal', x, y, value: -z2[W - 1]! };
}
