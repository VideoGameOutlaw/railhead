/**
 * Planted bugs: changes one line of the compiled engine at a time in a scratch copy and requires the named tests to fail.
 * Run after `npm run compile` from the repository root.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Bug { what: string; file: string; find: string; put: string; test: string; name?: string }
const BUGS: Bug[] = [
  { what: 'BDD: restrict takes the wrong branch', file: 'mc/bdd.js', find: 'go(b ? this.hi[g] : this.lo[g])', put: 'go(b ? this.lo[g] : this.hi[g])', test: 'mc', name: 'truth tables' },
  { what: 'BDD: quantification drops the high branch', file: 'mc/bdd.js', find: 'this.or(l, r) : this.mk', put: 'l : this.mk', test: 'mc', name: 'truth tables' },
  { what: 'Symbolic: image forgets the assigned values', file: 'mc/symbolic.js', find: 'this.b.and(this.b.exists(g, t.q), t.cube)', put: 'this.b.exists(g, t.q)', test: 'mc', name: 'naive one' },
  { what: 'Explicit: EG counts no successors', file: 'mc/explicit.js', find: 'if (out[q] && --deg[q] === 0)', put: 'if (out[q] && --deg[q] < 0)', test: 'mc', name: 'naive one' },
  { what: 'CTL: A[p U q] without the EG part', file: 'mc/ctl.js', find: "y: { k: 'EG', x: neg(q) } });", put: "y: neg({ k: 'true' }) });", test: 'mc', name: 'until operators' },
  { what: 'Interlocking: release without the section clear', file: 'ixl/logic.js', find: 'not(occ(s)), ...prevFree)', put: '...prevFree)', test: 'mc', name: 'equal state counts' },
  { what: 'Interlocking: routes are not checked against each other', file: 'ixl/logic.js', find: 'guard.push(not(held(q, s, r)))', put: 'guard.push(held(q, s, r), not(held(q, s, r))) && guard.splice(-2)', test: 'mc', name: 'equal state counts' },
  { what: 'Control table: flank protection asks for the wrong way', file: 'ixl/routes.js', find: "n.port === 'n' ? 'R' : 'N'", put: "n.port === 'n' ? 'N' : 'R'", test: 'ixl', name: 'flank' },
  { what: 'Token: second route into a token block is allowed', file: 'ixl/logic.js', find: 'guard.push(not(opp));', put: '', test: 'ixl', name: 'token' },
  { what: 'Dynamics: gradient ignored', file: 'train/train.js', find: 'return (t.mass * G * (g + c)) / 1000;', put: 'return (t.mass * G * (c)) / 1000;', test: 'train', name: 'track force' },
  { what: 'Dynamics: RK4 weights wrong', file: 'train/train.js', find: '(k1v + 2 * k2v + 2 * k3v + k4v)', put: '(k1v + k2v + 3 * k3v + k4v)', test: 'train', name: 'quadratic' },
  { what: 'Braking: jerk phase shortened', file: 'signal/braking.js', find: '(j * tr * tr * tr) / 6;', put: '(j * tr * tr * tr) / 3;', test: 'train', name: 'braking distances' },
  { what: 'Optimal driving: costate equation sign', file: 'train/optimal.js', find: '(tt * sp.dr(q)) / q - lambda', put: '(tt * sp.dr(q)) / q - 1.6 * lambda', test: 'train', name: 'switching conditions' },
  { what: 'Headway: overlap left out', file: 'signal/headway.js', find: 'sighting + 2 * Math.max(l.block, bd) + l.overlap', put: 'sighting + 2 * Math.max(l.block, bd)', test: 'train', name: 'headway' },
  { what: 'PESP: propagation window one short', file: 'tt/pesp.js', find: 'for (let k = 0; k <= span; k++)', put: 'for (let k = 0; k < span; k++)', test: 'tt', name: 'enumeration' },
  { what: 'PESP: bound counts too much', file: 'tt/pesp.js', find: 's += a.w * k;', put: 's += a.w * (k + 1);', test: 'tt', name: 'exact search' },
  { what: 'Max-plus: Karp takes the maximum twice', file: 'tt/maxplus.js', find: 'm = Math.min(m, (D[n][v]', put: 'm = Math.max(m === Infinity ? -Infinity : m, (D[n][v]', test: 'tt', name: 'Karp' },
  { what: 'Max-plus: Howard stops after one round', file: 'tt/maxplus.js', find: 'if (!changed)\n            break;', put: 'break;', test: 'tt', name: 'Karp' },
  { what: 'Rescheduling: blocking arc leaves from the operation itself', file: 'tt/altgraph.js', find: '{ from: g.next[i], w: g.clear[i] }', put: '{ from: i, w: g.run[i] + g.clear[i] }', test: 'tt', name: 'branch and bound' },
  { what: 'Rescheduling: prunes ties and near ties', file: 'tt/altgraph.js', find: 'const dx = x.v >= best - 1e-9', put: 'const dx = x.v >= best - 4', test: 'tt', name: 'branch and bound' },
  { what: 'Lagrangian: prices left out of the bound', file: 'tt/paths.js', find: 'L += x;', put: '', test: 'tt', name: 'Lagrangian' },
  { what: 'Blocking time: clearing ignores train length', file: 'tt/blocking.js', find: 'b.x1 + length', put: 'b.x1', test: 'tt', name: 'hand-computed' },
  { what: 'Flow: residual cost not negated', file: 'res/mcf.js', find: 'this.cost.push(cost, -cost)', put: 'this.cost.push(cost, 0)', test: 'res', name: 'min-cost' },
  { what: 'Simplex: dual values of the wrong columns', file: 'res/lp.js', find: 'z2[n + i])', put: 'z2[Math.max(0, n + i - 1)])', test: 'res', name: 'duality' },
  { what: 'Crew: dominance ignores driving time', file: 'res/crew.js', find: 'm.driving <= l.driving && m.stretch <= l.stretch)', put: 'true)', test: 'res', name: 'pricing' },
  { what: 'Journeys: change time ignored', file: 'res/routing.js', find: 'ready: arr + net.change(stop)', put: 'ready: arr', test: 'res', name: 'round-based' },
  { what: 'Shunting: estimate too large', file: 'res/shunt.js', find: 'h += from.size;', put: 'h += 3 * from.size;', test: 'res', name: 'shunting' },
  { what: 'Simulator: red signals are not obeyed', file: 'sim/sim.js', find: 'if (!r && !auth)\n                    return { distance: d', put: 'if (!r && !auth && k > 999)\n                    return { distance: d', test: 'sim', name: 'disturbed' },
  { what: 'Simulator: tail forgotten when occupying sections', file: 'sim/sim.js', find: 'for (const b of t.body)\n                s.add', put: 'for (const b of t.body.slice(-1))\n                s.add', test: 'sim', name: 'disturbed' },
  { what: 'Layout language: gradient order not checked', file: 'net/dsl.js', find: "throw new Error('gradient positions must increase')", put: '0', test: 'net', name: 'errors name' },
];

const dir = mkdtempSync(join(tmpdir(), 'railhead-planted-'));
let missed = 0, found = 0;
try {
  for (const d of ['build', 'examples', 'web']) cpSync(d, join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const b of BUGS) {
    const f = join(dir, 'build/src', b.file);
    const text = readFileSync(f, 'utf8');
    const i = text.indexOf(b.find);
    if (i < 0) { console.log(`STALE   ${b.what}: the line to change is not there`); missed++; continue; }
    writeFileSync(f, text.slice(0, i) + b.put + text.slice(i + b.find.length));
    const args = ['--test', ...(b.name ? ['--test-name-pattern', b.name] : []), `build/test/${b.test}.test.js`];
    const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: 120_000 });
    writeFileSync(f, text);
    const matched = !/# tests 0/.test(r.stdout);
    const caught = r.status !== 0 && matched;
    if (caught) found++; else missed++;
    console.log(`${caught ? 'caught ' : 'MISSED '} ${b.what}`);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(`${found} of ${BUGS.length} planted bugs caught`);
process.exitCode = missed ? 1 : 0;
