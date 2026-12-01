import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Rng } from '../src/core/util.js';
import { compile, parse, parseStrict, serialize } from '../src/net/dsl.js';
import { generate } from '../src/net/generate.js';
import { chainage, drawSvg, layout } from '../src/net/layout.js';
import { gradeAt, PORTS } from '../src/net/model.js';

const LOOP = readFileSync('examples/sedgewick-loop.rail', 'utf8');
const FOLD = readFileSync('examples/fold-junction.rail', 'utf8');

test('the examples are valid and survive a round trip', () => {
  for (const t of [LOOP, FOLD]) {
    const r = compile(t);
    assert.deepEqual(r.diagnostics, []);
    const s = serialize(r.net);
    assert.equal(serialize(parseStrict(s)), s);
  }
});
test('errors name the line', () => {
  const cases: [string, number, RegExp][] = [
    ['track A length 5x', 1, /length/], ['network N\ntrack A\ntrack A', 3, /declared twice/], ['track A\njoin A.a B.b', 2, /unknown element B/],
    ['points P\njoin P.a P.s', 2, /no port a/], ['track A\nsignal S on A sideways', 2, /up or down/], ['bogus', 1, /unknown statement/], ['track A gradient 5:1,2:3', 1, /increase/],
    ['track A\ntrack B\ntrack C\njoin A.b B.a\njoin A.b C.a', 5, /already joined/], ['track A speed', 1, /needs a value/], ['track A colour red', 1, /unknown option/],
  ];
  for (const [t, line, re] of cases) {
    const d = parse(t).diagnostics;
    assert.ok(d.length >= 1, t);
    assert.equal(d[0]!.line, line, t);
    assert.match(d[0]!.message, re);
  }
});
test('the validator finds structural mistakes', () => {
  const bad = (t: string, re: RegExp): void => assert.ok(compile(t).diagnostics.some((d) => re.test(d.message)), `${t} should give ${re}`);
  bad('track A\nboundary A.a W', /A.b is open/);
  bad('points P\ntrack A\njoin P.s A.b\nboundary A.a W\nboundary P.n E\nbuffer P.r Z', /must be on plain track/);
  bad('track A\nboundary A.a W\nboundary A.b E\nsignal S on A up\nsignal T on A up', /same place/);
  bad('track A\ntrack B\nboundary A.a W\nboundary A.b E\nboundary B.a X\nboundary B.b Y', /in pieces/);
  bad('track A section Q\ntrack B section Q\nboundary A.a W\nboundary A.b E\nboundary B.a X\nboundary B.b Y', /separate pieces/);
  bad('track A section Q\ntrack B section Q\nchain A B\nboundary A.a W\nboundary B.b E\nsignal S on A up', /inside section/);
  bad('track A\nboundary A.a W\nboundary A.b E\nsignal S on Z up', /unknown track/);
});
test('gradients reverse with direction of travel', () => {
  const n = parseStrict('track A length 100 gradient 0:4,40:-2');
  const e = n.elements.get('A')!;
  assert.equal(gradeAt(e, { el: 'A', from: 'a', to: 'b' }, 10), 4);
  assert.equal(gradeAt(e, { el: 'A', from: 'a', to: 'b' }, 50), -2);
  assert.equal(gradeAt(e, { el: 'A', from: 'b', to: 'a' }, 10), 2); // at 90 from a, running downhill direction reversed
  assert.equal(gradeAt(e, { el: 'A', from: 'b', to: 'a' }, 90), -4);
});
test('generated networks of many sizes are valid', () => {
  for (let k = 0; k < 24; k++) {
    const t = generate({ stations: 1 + (k % 9), loops: 2 + (k % 4), seed: k, double: k % 3 === 0, blocks: 1 + (k % 3), token: k % 4 === 1 });
    const r = compile(t);
    assert.deepEqual(r.diagnostics, [], `seed ${k}`);
    assert.equal(serialize(parseStrict(serialize(r.net))), serialize(r.net));
  }
  assert.ok(compile(generate({ stations: 120, loops: 3, seed: 2 })).net.elements.size > 900);
});
test('layout runs left to right, keeps lanes apart and agrees with chainage', () => {
  for (const t of [LOOP, FOLD, generate({ stations: 4, loops: 3, seed: 5 }), generate({ stations: 3, loops: 2, double: true, seed: 5 })]) {
    const { net } = compile(t);
    const s = layout(net);
    assert.ok(s.orientable);
    const ch = chainage(net, s.flipped);
    for (const d of s.items.values()) for (const l of d.legs) {
      const a = l.pts[0]!, b = l.pts[l.pts.length - 1]!;
      assert.ok(Math.abs(a.x - b.x) > 0.3, `${d.id} has no width`);
      assert.equal(Math.sign(b.x - a.x), Math.sign(ch.get(`${d.id}.${l.to}`)! - ch.get(`${d.id}.${l.from}`)!), d.id);
    }
    // Level legs of different elements may touch at joints but never lie on top of each other.
    const level = [...s.items.values()].flatMap((d) => d.legs.map((l) => ({ id: d.id, y0: l.pts[0]!.y, y1: l.pts[1]!.y, lo: Math.min(l.pts[0]!.x, l.pts[1]!.x), hi: Math.max(l.pts[0]!.x, l.pts[1]!.x) }))).filter((q) => q.y0 === q.y1);
    for (const p of level) for (const q of level) if (p.id < q.id && p.y0 === q.y0) assert.ok(Math.min(p.hi, q.hi) - Math.max(p.lo, q.lo) < 1e-6, `${p.id} and ${q.id} overlap`);
    assert.match(drawSvg(net), /^<svg[\s\S]*<\/svg>\n$/);
  }
});
test('fuzzing the text form never throws and never accepts an inconsistent network', () => {
  const rng = new Rng(99);
  const words = ['track', 'points', 'join', 'chain', 'signal', 'A', 'W1', 'P1:s>n', 'P1.r', 'length', '-3', '1e9', 'on', 'up', 'block', 'token', '#', '>', ':', 'speed', 'boundary', 'section', '\u0000', '\ud83d'];
  let accepted = 0;
  for (let k = 0; k < 3000; k++) {
    const lines = (k % 2 ? LOOP : FOLD).split('\n');
    for (let e = rng.int(1, 4); e > 0; e--) {
      const i = rng.int(0, lines.length - 1);
      const op = rng.int(0, 4);
      if (op === 0) lines.splice(i, 1);
      else if (op === 1) lines.splice(i, 0, lines[rng.int(0, lines.length - 1)]!);
      else if (op === 2) { const w = lines[i]!.split(' '); w[rng.int(0, w.length - 1)] = rng.pick(words); lines[i] = w.join(' '); }
      else if (op === 3) { const c = lines[i]!; const j = rng.int(0, c.length); lines[i] = c.slice(0, j) + rng.pick(words) + c.slice(j + rng.int(0, 3)); }
      else lines[i] = Array.from({ length: rng.int(1, 6) }, () => rng.pick(words)).join(' ');
    }
    const r = compile(lines.join('\n'));
    if (r.diagnostics.some((d) => d.severity === 'error')) continue;
    accepted++;
    for (const [a, b] of r.net.links) assert.equal(r.net.links.get(b), a);
    for (const e of r.net.elements.values()) for (const p of PORTS[e.kind]) assert.ok(r.net.links.has(`${e.id}.${p}`) !== r.net.boundaries.has(`${e.id}.${p}`));
    assert.equal(serialize(parseStrict(serialize(r.net))), serialize(r.net));
    layout(r.net);
  }
  assert.ok(accepted > 50 && accepted < 2500);
});
