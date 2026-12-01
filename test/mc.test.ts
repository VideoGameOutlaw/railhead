import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Rng } from '../src/core/util.js';
import { compile } from '../src/net/dsl.js';
import { Bdd, BddLimit } from '../src/mc/bdd.js';
import { parseCtl, type Ctl } from '../src/mc/ctl.js';
import { and, evaluate, not, or, V, type Expr, type System } from '../src/mc/expr.js';
import { Explicit } from '../src/mc/explicit.js';
import { Symbolic } from '../src/mc/symbolic.js';
import { buildModel, FAULTS, trainPlaces, variants, type Model } from '../src/ixl/verify.js';
import { controlTable } from '../src/ixl/routes.js';

const net = (f: string) => compile(readFileSync(`examples/${f}.rail`, 'utf8')).net;
const names = ['a', 'b', 'c', 'd', 'e', 'f'];
function randomExpr(rng: Rng, depth: number, vars: string[]): Expr {
  if (depth === 0 || rng.next() < 0.2) return rng.next() < 0.5 ? V(rng.pick(vars)) : not(V(rng.pick(vars)));
  const xs = [randomExpr(rng, depth - 1, vars), randomExpr(rng, depth - 1, vars)];
  return rng.next() < 0.45 ? and(...xs) : rng.next() < 0.8 ? or(...xs) : not(and(...xs));
}
function randomSystem(rng: Rng, n: number): System {
  const vars = names.slice(0, n);
  return {
    vars, init: new Set(vars.filter(() => rng.next() < 0.3)), labels: new Map([['p', randomExpr(rng, 2, vars)], ['q', randomExpr(rng, 2, vars)]]),
    events: Array.from({ length: rng.int(2, 7) }, (_, i) => ({ name: `e${i}`, guard: randomExpr(rng, 2, vars), set: vars.filter(() => rng.next() < 0.4).map((v): [string, boolean] => [v, rng.next() < 0.5]) })),
  };
}
/** Naive reference: sets of strings, and fixpoints straight from the definitions. */
function naive(sys: System) {
  const key = (s: Set<string>): string => sys.vars.map((v) => (s.has(v) ? 1 : 0)).join('');
  const states = new Map<string, Set<string>>([[key(sys.init), sys.init]]);
  const succ = new Map<string, Set<string>>();
  for (const [k, s] of states) {
    const out = new Set<string>();
    for (const e of sys.events) if (evaluate(e.guard, (v) => s.has(v))) {
      const t = new Set(s);
      for (const [v, b] of e.set) if (b) t.add(v); else t.delete(v);
      out.add(key(t));
      if (!states.has(key(t))) states.set(key(t), t);
    }
    if (out.size === 0) out.add(k);
    succ.set(k, out);
  }
  const all = [...states.keys()];
  const sat = (f: Ctl): Set<string> => {
    switch (f.k) {
      case 'true': return new Set(all);
      case 'atom': { const x = sys.labels.get(f.n) ?? V(f.n); return new Set(all.filter((k) => evaluate(x, (v) => states.get(k)!.has(v)))); }
      case 'not': { const x = sat(f.x); return new Set(all.filter((k) => !x.has(k))); }
      case 'and': { const x = sat(f.x), y = sat(f.y); return new Set(all.filter((k) => x.has(k) && y.has(k))); }
      case 'or': { const x = sat(f.x), y = sat(f.y); return new Set(all.filter((k) => x.has(k) || y.has(k))); }
      case 'EX': { const x = sat(f.x); return new Set(all.filter((k) => [...succ.get(k)!].some((t) => x.has(t)))); }
      case 'EU': { const x = sat(f.x); const z = sat(f.y); for (let n = -1; n !== z.size;) { n = z.size; for (const k of all) if (x.has(k) && [...succ.get(k)!].some((t) => z.has(t))) z.add(k); } return z; }
      case 'EG': { const z = sat(f.x); for (let n = -1; n !== z.size;) { n = z.size; for (const k of [...z]) if (![...succ.get(k)!].some((t) => z.has(t))) z.delete(k); } return z; }
    }
  };
  return { states, holds: (f: Ctl) => sat(f).has(key(sys.init)) };
}
const FORMULAS = ['AG !p', 'EF p', 'AF p', 'EG !q', 'AG (p -> EF q)', 'AG (p -> AF q)', 'E[p U q]', 'A[!p U q]', 'A[true U p]', 'EF A[p U q]', 'EX p & AX !q', 'AG EF !p', 'EF EG q', '!(E[true U p & q])', 'AX AX (p | q)'];

test('decision diagrams agree with truth tables', () => {
  const rng = new Rng(1);
  for (let k = 0; k < 300; k++) {
    const x = randomExpr(rng, 4, names), y = randomExpr(rng, 3, names);
    const sys: System = { vars: names, init: new Set(), events: [], labels: new Map() };
    const s = new Symbolic(sys);
    const b = s.b;
    const f = s.bdd(x), g = s.bdd(y);
    let count = 0;
    const q = new Uint8Array(6), val = new Int8Array(6).fill(-1);
    q[rng.int(0, 5)] = 1; q[rng.int(0, 5)] = 1;
    val[rng.int(0, 5)] = rng.int(0, 1) as 0 | 1;
    const ex = b.exists(f, q), rs = b.restrict(f, val), ite = b.ite(f, g, b.not(g));
    for (let m = 0; m < 64; m++) {
      const bit = (z: number) => (i: number): boolean => ((z >> i) & 1) === 1;
      const ev = (e: Expr, z: number): boolean => evaluate(e, (v) => bit(z)(names.indexOf(v)));
      const fx = ev(x, m), gx = ev(y, m);
      if (fx) count++;
      assert.equal(b.evaluate(f, bit(m)), fx);
      assert.equal(b.evaluate(ite, bit(m)), fx ? gx : !gx);
      let any = false, r = m;
      for (let z = 0; z < 64; z++) if ([0, 1, 2, 3, 4, 5].every((i) => q[i] || bit(z)(i) === bit(m)(i)) && ev(x, z)) any = true;
      for (let i = 0; i < 6; i++) if (val[i]! >= 0) r = val[i] ? r | (1 << i) : r & ~(1 << i);
      assert.equal(b.evaluate(ex, bit(m)), any);
      assert.equal(b.evaluate(rs, bit(m)), ev(x, r));
    }
    assert.equal(b.count(f), count);
    // Canonicity: equal functions are the same node.
    assert.equal(b.or(b.not(f), b.not(g)), b.not(b.and(f, g)));
    const p = b.pick(f);
    assert.equal(p !== undefined, count > 0);
    if (p) assert.ok(b.evaluate(f, (i) => p[i] === 1));
  }
  // Garbage collection keeps functions and canonicity.
  for (let k = 0; k < 40; k++) {
    const b = new Symbolic({ vars: names, init: new Set(), events: [], labels: new Map() });
    const x = randomExpr(rng, 4, names);
    b.bdd(randomExpr(rng, 4, names));
    const f = b.bdd(x);
    b.bdd(randomExpr(rng, 4, names));
    const [g] = b.b.collect([f]) as [number];
    for (let m = 0; m < 64; m++) assert.equal(b.b.evaluate(g, (i) => ((m >> i) & 1) === 1), evaluate(x, (v) => ((m >> names.indexOf(v)) & 1) === 1));
    assert.equal(b.bdd(x), g, 'rebuilding gives the same node');
  }
  const tiny = new Bdd(40, 60);
  assert.throws(() => { let f = 0; for (let i = 0; i < 20; i++) f = tiny.or(f, tiny.and(tiny.variable(i), tiny.variable(39 - i))); }, BddLimit);
});
test('both checkers agree with a naive one on random systems and formulas', () => {
  const rng = new Rng(7);
  for (let k = 0; k < 150; k++) {
    const sys = randomSystem(rng, rng.int(3, 6));
    const ref = naive(sys);
    const e = new Explicit(sys), s = new Symbolic(sys);
    for (const t of FORMULAS) {
      const f = parseCtl(t);
      const want = ref.holds(f);
      const a = e.check(f), b = s.check(f);
      assert.equal(a.holds, want, `explicit ${t} #${k}`);
      assert.equal(b.holds, want, `symbolic ${t} #${k}`);
      for (const r of [a, b]) if (r.trace) replay(sys, r.trace);
    }
    e.explore(); s.explore();
    assert.equal(e.n, ref.states.size);
    assert.equal(s.b.count(s.reach), ref.states.size);
  }
});
function replay(sys: System, trace: { event: string; state: Set<string> }[]): void {
  assert.deepEqual([...trace[0]!.state].sort(), [...sys.init].sort());
  for (let i = 1; i < trace.length; i++) {
    const e = sys.events.find((q) => q.name === trace[i]!.event)!;
    const s = trace[i - 1]!.state;
    assert.ok(evaluate(e.guard, (v) => s.has(v)), `${e.name} was not enabled`);
    const t = new Set(s);
    for (const [v, b] of e.set) if (b) t.add(v); else t.delete(v);
    assert.deepEqual([...t].sort(), [...trace[i]!.state].sort());
  }
}
test('the property parser rejects nonsense', () => {
  for (const t of ['', 'AG', 'p &', '(p', 'E[p q]', 'p q', 'AG $']) assert.throws(() => parseCtl(t), /property/);
});
test('the until operators mean what they should on hand-made systems', () => {
  // A chain a -> b -> c that may also stop for ever at b.
  const sys: System = { vars: ['a', 'b', 'c'], init: new Set(['a']), labels: new Map(), events: [
    { name: 'ab', guard: V('a'), set: [['a', false], ['b', true]] }, { name: 'bc', guard: V('b'), set: [['b', false], ['c', true]] }, { name: 'bb', guard: V('b'), set: [] }] };
  const want: [string, boolean][] = [['A[a U b]', true], ['A[true U c]', false], ['E[(a | b) U c]', true], ['E[a U c]', false], ['AF b', true], ['AF c', false], ['EG !c', true], ['AG (c -> AG c)', true], ['A[b U a]', true], ['AX b', true], ['AX AX c', false], ['EX EX c', true]];
  for (const [f, w] of want) for (const c of [new Explicit(sys), new Symbolic(sys)]) assert.equal(c.check(parseCtl(f)).holds, w, f);
});
test('event names are unique, so traces can be replayed by name', () => {
  for (const f of ['fold-junction', 'sedgewick-loop']) { const n = buildModel(net(f)).sys.events.map((e) => e.name); assert.equal(new Set(n).size, n.length); }
});
test('the junction: all properties hold, and the state space matches brute force', () => {
  const m = buildModel(net('fold-junction'), undefined, { trains: 1 });
  const ref = naive(m.sys);
  const e = new Explicit(m.sys), s = new Symbolic(m.sys);
  e.explore(); s.explore();
  assert.equal(e.n, ref.states.size);
  assert.equal(s.b.count(s.reach), ref.states.size);
  for (const p of m.properties) assert.ok(ref.holds(parseCtl(p.formula)), p.id);
  assert.deepEqual(s.invariants(m.properties.map((p) => parseCtl(p.formula))), m.properties.map(() => true));
  for (const c of [s, e]) assert.deepEqual(c.invariants([parseCtl('AG !cleared_A1_East'), parseCtl('AG !collision')]), [false, true]);
});
function safe(m: Model): void {
  const e = new Explicit(m.sys), s = new Symbolic(m.sys);
  for (const p of m.properties) {
    const f = parseCtl(p.formula);
    const a = e.check(f), b = s.check(f);
    assert.ok(a.complete && a.holds, `explicit ${p.id}`);
    assert.ok(b.holds, `symbolic ${p.id}`);
    assert.equal(a.states, b.states);
  }
}
test('the generated interlockings are safe, with equal state counts from both engines', () => {
  safe(buildModel(net('fold-junction')));
  const loop = buildModel(net('sedgewick-loop'));
  safe(loop);
  // Known count, kept as a regression value.
  const e = new Explicit(loop.sys);
  e.explore();
  assert.equal(e.n, 74912);
});
test('the proofs are not vacuous: every signal can clear and every route can be released', () => {
  const m = buildModel(net('fold-junction'));
  const e = new Explicit(m.sys);
  for (const r of m.table.routes.values()) {
    const n = `cleared_${r.id.replace(/[^A-Za-z0-9_]/g, '_')}`;
    assert.ok(e.check(parseCtl(`EF ${n}`)).holds, n);
    assert.ok(e.check(parseCtl(`AG (${n} -> EF !${n})`)).holds, n);
  }
});
test('every planted control-table fault that is not masked is found, with a replayable run', () => {
  for (const f of FAULTS) {
    let planted = 0, caught = 0;
    for (const file of ['fold-junction', 'sedgewick-loop']) for (const t of variants(net(file), f).slice(0, file === 'fold-junction' ? 5 : 2)) {
      if (caught > 0) break;
      planted++;
      const m = buildModel(net(file), t, { manual: f.id.startsWith('points') });
      const s = new Symbolic(m.sys);
      for (const p of m.properties) {
        const r = s.check(parseCtl(p.formula));
        if (r.holds) continue;
        caught++;
        replay(m.sys, r.trace!);
        assert.equal(trainPlaces(m, r.trace![0]!.state)[0]!.kind, 'absent');
        break;
      }
      if (caught > 0) break;
    }
    assert.ok(planted > 0, f.id);
    if (f.masked) assert.equal(caught, 0, f.id);
    else assert.ok(caught > 0, `${f.id} was never found`);
  }
});
test('a hand-made hole is found by brute force and by both engines', () => {
  const t = controlTable(net('fold-junction'));
  t.rows.get('A1-East')!.conflicts = [];
  t.rows.get('A1-East')!.set = [];
  t.rows.get('A1-East')!.detect = [];
  const m = buildModel(net('fold-junction'), t, { trains: 1, cancel: false });
  const ref = naive(m.sys);
  for (const p of m.properties) {
    const f = parseCtl(p.formula);
    const want = ref.holds(f);
    assert.equal(new Explicit(m.sys).check(f).holds, want, p.id);
    assert.equal(new Symbolic(m.sys).check(f).holds, want, p.id);
  }
  assert.ok(!ref.holds(parseCtl('AG !signal_unproven')));
});
