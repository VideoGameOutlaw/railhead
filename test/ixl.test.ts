import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from '../src/net/dsl.js';
import { controlTable, tableText } from '../src/ixl/routes.js';
import { Interlocking } from '../src/sim/runtime.js';

const net = (f: string) => compile(readFileSync(`examples/${f}.rail`, 'utf8')).net;
const table = (text: string) => controlTable(compile(text).net);

test('the loop has exactly its eight routes', () => {
  const t = controlTable(net('sedgewick-loop'));
  assert.deepEqual([...t.routes.keys()].sort(), ['S1-S2', 'S1-S3', 'S2-East', 'S3-East', 'S4-S5', 'S4-S6', 'S5-West', 'S6-West']);
  const r = t.rows.get('S1-S3')!;
  assert.deepEqual(r.set, [{ points: 'P1', pos: 'R' }]);
  assert.deepEqual(r.clear, ['P1', 'D2']);
  assert.deepEqual(r.overlaps.map((o) => [o.sections, o.needs]), [[['P2'], [{ points: 'P2', pos: 'R' }]]]);
  assert.ok(r.conflicts.includes('S2-East') && r.conflicts.includes('S4-S5'));
  assert.ok(!t.rows.get('S2-East')!.conflicts.includes('S5-West'), 'departures at opposite ends are independent');
  assert.match(tableText(t), /S1-S2\s+P1N/);
});
test('flank protection asks for the trap points', () => {
  const t = controlTable(net('fold-junction'));
  assert.deepEqual(t.rows.get('A1-East')!.flank, [{ points: 'T1', pos: 'R', section: 'J1' }]);
  assert.deepEqual(t.rows.get('A2-East')!.flank, []);
});
test('a signal in the unused leg gives flank protection instead of points', () => {
  const t = table('track A\npoints P\ntrack B\ntrack C\nchain A P:s>n B\njoin P.r C.a\nboundary A.a W\nboundary B.b E\nboundary C.b F\nsignal S on A up\nsignal T on C down');
  const r = t.routes.get('S-E')!;
  assert.deepEqual(r.flank, []);
  assert.deepEqual(r.flankSignals, ['T']);
});
test('facing points beyond the exit give swinging overlaps', () => {
  const t = table('track A\ntrack B\npoints P length 60\ntrack C\ntrack D\nchain A B P:s>n C\njoin P.r D.a\nboundary A.a W\nboundary C.b E\nboundary D.b F\nsignal S on A up\nsignal X on B up overlap 100');
  const o = t.routes.get('S-X')!.overlaps;
  assert.deepEqual(o.map((q) => q.sections), [['P', 'C'], ['P', 'D']]);
  const n = compile('track A\ntrack B\npoints P length 60\ntrack C\ntrack D\nchain A B P:s>n C\njoin P.r D.a\nboundary A.a W\nboundary C.b E\nboundary D.b F\nsignal S on A up\nsignal X on B up overlap 100').net;
  const x = new Interlocking(n, controlTable(n));
  assert.ok(x.setRoute(x.table.routes.get('S-X')!, 0));
  assert.ok(x.get('O.S-X.o1'));
  // Setting the onward route to F swings the overlap over.
  assert.ok(x.setRoute(x.table.routes.get('X-F')!, 1));
  assert.ok(!x.get('O.S-X.o1') && x.get('O.S-X.o2') && x.get('pos.P'));
});
test('crossings conflict through their shared section', () => {
  const t = table('track A\ntrack B\ntrack C\ntrack D\ncrossing X\nchain A X:a>b B\nchain C X:c>d D\nboundary A.a W1\nboundary B.b E1\nboundary C.a W2\nboundary D.b E2\nsignal S on A up\nsignal T on C up');
  assert.deepEqual(t.rows.get('S-E1')!.conflicts, ['T-E2']);
});
test('a token block admits one route at a time, a direction block only followers', () => {
  const mk = (kind: string): Interlocking => {
    const n = compile(`track A\ntrack L1\ntrack L2\ntrack B\nchain A L1 L2 B\nboundary A.a W\nboundary B.b E\nsignal S on A up\nsignal M on L1 up\nsignal N on L2 down\nsignal T on B down\nblock K ${kind} L1 L2`).net;
    return new Interlocking(n, controlTable(n));
  };
  for (const kind of ['token', 'direction']) {
    const x = mk(kind);
    assert.ok(x.setRoute(x.table.routes.get('S-M')!, 0));
    assert.ok(!x.setRoute(x.table.routes.get('T-N')!, 0), 'opposing route into the block is refused');
    assert.ok(x.setRoute(x.table.routes.get('M-E')!, 0), 'the same train may go on');
    x.cancel(x.table.routes.get('M-E')!, 1); x.cancel(x.table.routes.get('S-M')!, 1);
    x.auto(2, () => false);
    assert.ok(x.setRoute(x.table.routes.get('T-N')!, 3), 'returned when the block is empty');
  }
});
test('approach locking holds a cleared route until the timer ends', () => {
  const n = net('sedgewick-loop');
  const x = new Interlocking(n, controlTable(n));
  const r = x.table.routes.get('S1-S2')!;
  x.setRoute(r, 0);
  x.auto(7, () => false);
  assert.ok(x.get('sig.S1-S2'));
  x.occupied.add('W1'); x.touch();
  assert.ok(x.cancel(r, 10));
  assert.ok(!x.get('sig.S1-S2') && x.fullyLocked(r), 'signal back, route still locked');
  x.auto(69, () => false);
  assert.ok(x.fullyLocked(r));
  x.auto(70, () => false);
  assert.ok(!x.isSet(r));
});
test('sections release one after another behind the train', () => {
  const n = net('sedgewick-loop');
  const x = new Interlocking(n, controlTable(n));
  const r = x.table.routes.get('S2-East')!;
  x.setRoute(r, 0); x.auto(7, () => false);
  x.occupied.add('P2'); x.passed(r); x.auto(8, () => false);
  assert.ok(x.fullyLocked(r));
  x.occupied.add('E1'); x.touch(); x.auto(9, () => false);
  assert.ok(x.fullyLocked(r));
  x.occupied.delete('P2'); x.touch(); x.auto(10, () => false);
  assert.ok(!x.get('L.S2-East.P2') && x.get('L.S2-East.E1'));
  x.occupied.delete('E1'); x.touch(); x.auto(11, () => false);
  assert.ok(!x.isSet(r) && !x.get('used.S2-East'));
});
