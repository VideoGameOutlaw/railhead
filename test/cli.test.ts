import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = (...a: string[]): { code: number; out: string; err: string } => { const r = spawnSync(process.execPath, ['build/src/cli/main.js', ...a], { encoding: 'utf8' }); return { code: r.status ?? -1, out: r.stdout, err: r.stderr }; };
const J = (...a: string[]) => JSON.parse(run(...a, '--json').out);
const LOOP = 'examples/sedgewick-loop.rail', FOLD = 'examples/fold-junction.rail', TT = 'examples/sedgewick-timetable.json';

test('check, table, format and draw', () => {
  assert.equal(J('check', LOOP).routes, 8);
  assert.match(run('table', FOLD).out, /A1-East.*T1R/);
  assert.match(run('format', LOOP).out, /^network Sedgewick Loop\n/);
  assert.match(run('draw', LOOP).out, /<svg[\s\S]*S1[\s\S]*<\/svg>/);
  const d = mkdtempSync(join(tmpdir(), 'railhead-'));
  try {
    const f = join(d, 'bad.rail');
    writeFileSync(f, 'track A\ntrack A\n');
    const r = run('check', f);
    assert.equal(r.code, 1); assert.match(r.out, /line 2: error: element A is declared twice/);
    assert.equal(run('verify', f).code, 1);
    const g = run('generate', '--stations', '3', '--loops', '3', '--seed', '9');
    const h = join(d, 'gen.rail');
    writeFileSync(h, g.out);
    assert.match(run('check', h).out, /layout is valid/);
  } finally { rmSync(d, { recursive: true }); }
});
test('verify proves, refutes and finds planted faults', () => {
  const r = J('verify', FOLD, '--engine', 'both');
  assert.equal(r.results.length, 16);
  assert.ok(r.results.every((q: { holds: boolean; states: number }) => q.holds && q.states === 4168));
  const bad = run('verify', FOLD, '--property', 'AG !cleared_A1_East');
  assert.equal(bad.code, 1); assert.match(bad.out, /FAILS[\s\S]*SET A1-East[\s\S]*CLEAR A1-East/);
  assert.equal(run('verify', FOLD, '--property', 'AG (').code, 2);
  assert.equal(run('verify', FOLD, '--property', 'AG nothing').code, 2);
});
test('dispatch, simulate, timetable, crew, rolling, journey, shunt, drive', () => {
  assert.equal(J('dispatch', LOOP, TT, '--reroute').delay, 0);
  const s = J('simulate', LOOP, TT, '--reroute', '--disturb', '--failures', '--seed', '5');
  assert.ok(s.finished); assert.deepEqual(s.breaches, []);
  const t = J('timetable', 'examples/pesp.json', '--nodes', '5000');
  assert.equal(t.cost, 532); assert.equal(t.cycleTime, 29);
  const c = J('crew', 'examples/crew.json');
  assert.equal(c.cost, 3733); assert.ok(c.proven);
  assert.equal(J('rolling', 'examples/trips.json').vehicles, 5);
  assert.equal(J('journey', 'examples/services.json', 'Aldby', 'Dunmere', '370')[0].arrive, 518);
  assert.equal(J('shunt', 'examples/yard.json').moves.length, 13);
  const d = J('drive', '--time', '320');
  assert.ok(Math.abs(d.time - 320) < 0.01); assert.ok(d.kWh > 9 && d.kWh < 12);
});
test('wrong usage is reported without a stack trace', () => {
  for (const a of [['nosuch'], ['constructor'], ['toString', FOLD], ['drive', '--train', 'constructor'], ['check'], ['check', 'missing.rail'], ['verify', FOLD, '--trains', 'x'], ['crew', TT], ['timetable', LOOP], ['drive', '--length', '5'], ['simulate', LOOP, 'examples/crew.json'], ['generate', '--loops', '0'], ['journey', 'examples/crew.json', 'A', 'B', '5'], ['rolling', 'examples/crew.json'], ['shunt', 'examples/pesp.json'], ['verify', FOLD, '--trains', '1.5']]) {
    const r = run(...a);
    assert.equal(r.code, 2, a.join(' '));
    assert.doesNotMatch(r.err + r.out, /\n\s+at /);
  }
  const d = mkdtempSync(join(tmpdir(), 'railhead-')), f = join(d, 't.json');
  for (const t of [{ type: 'toString' }, { type: 'local', stops: [{ station: 'Sedgewick', dep: '08:05', dwell: -50 }] }]) {
    writeFileSync(f, JSON.stringify({ trains: [{ id: 'x', from: 'West', to: 'East', enter: '08:00', ...t }] }));
    assert.equal(run('dispatch', LOOP, f).code, 2);
  }
  for (const [cmd, o] of [['rolling', { trips: [{ id: 'a', from: 'A', to: 'B', dep: 1, arr: 5 }], turn: -9 }], ['rolling', { trips: [], turn: '5' }], ['crew', { tasks: [{ id: 'a', from: 'A', to: 'B', start: '9', end: '10' }], rules: { maxSpread: 1, maxDriving: 1, maxStretch: 1, breakLen: 1, change: 1, fixed: 1, perMinute: 1 } }],
    ['shunt', { caps: [2, 2], head: 2, start: [['A', 'A'], []], goal: { siding: 0, order: ['A'] } }], ['shunt', { caps: [1, 2], head: 2, start: [['A', 'B'], []], goal: { siding: 0, order: ['A'] } }], ['timetable', { period: 10, activities: [{ from: 'a', to: 'b', lo: 1, hi: 2, w: -3 }] }]] as const) {
    writeFileSync(f, JSON.stringify(o));
    assert.equal(run(cmd, f).code, 2, JSON.stringify(o));
  }
  rmSync(d, { recursive: true });
  assert.equal(run('--help').code, 0);
});
