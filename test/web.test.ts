import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { El } from './minidom.js';

const body = new El('body');
const widths = { w: 375 };
Object.assign(globalThis, {
  window: { get innerWidth() { return widths.w + 44; } }, location: { hash: '' }, history: { replaceState() { /* none */ } }, addEventListener() { /* none */ },
  getComputedStyle: () => ({ paddingLeft: '4px', paddingRight: '4px' }),
  document: { activeElement: null, createElement: (t: string) => { const e = new El(t); Object.defineProperty(e, 'clientWidth', { get: () => widths.w }); return e; }, querySelector: (s: string) => body.querySelector(s) },
});
// Elements made by innerHTML also need a live width.
Object.defineProperty(El.prototype, 'clientWidth', { get: () => widths.w, set() { /* fixed */ } });

const S = await import('../src/web/state.js');
const { panelScene } = await import('../src/web/scene.js');
const charts = await import('../src/web/charts.js');
const { graphView, stairsView, stairRuns, STAIR_BLOCKS } = await import('../src/web/views-timetable.js');
const { checkView, driveView, yardView } = await import('../src/web/views-lab.js');

function sound(svg: string, w: number, what: string): void {
  assert.doesNotMatch(svg, /NaN|Infinity|undefined/, what);
  const root = new El('root');
  root.innerHTML = svg;
  const box = root.children[0]!.attrs.get('viewBox')!.split(' ').map(Number);
  assert.ok(box[2]! >= Math.min(w, 300) && box[3]! > 60, `${what} has a size`);
  const marks = root.all((e) => ['polyline', 'line', 'rect', 'circle'].includes(e.tag));
  assert.ok(marks.length > 8, `${what} draws something`);
  for (const t of root.all((e) => e.tag === 'text')) {
    const x = Number(t.attrs.get('x')), size = Number(t.attrs.get('font-size')), len = t.textContent.length * size * 0.56;
    const a = t.attrs.get('text-anchor');
    const lo = a === 'start' ? x : a === 'end' ? x - len : x - len / 2;
    assert.ok(lo > -4 && lo + len < box[2]! + 8, `${what}: label "${t.textContent}" leaves the drawing at width ${w}: ${lo}..${lo + len} of ${box[2]}`);
    const y = Number(t.attrs.get('y'));
    assert.ok(y > 5 && y < box[3]! + 1, `${what}: label "${t.textContent}" at y ${y}`);
  }
}
test('the panel draws every layout at phone and tablet width while trains run', () => {
  for (const n of S.NETWORKS) {
    const m = new S.PanelModel(n.id);
    let trains = 0;
    for (let k = 0; k < 30; k++) {
      m.advance(40);
      trains = Math.max(trains, m.sim.trains.filter((t) => t.state === 'running').length);
      if (k % 10 === 0) for (const w of [335, 960]) sound(panelScene(m.w.net, m.w.schematic, m.view(), w).svg, w, `${n.id} panel`);
    }
    assert.ok(trains >= 1, `${n.id}: trains ran`);
    assert.deepEqual(m.sim.monitor.breaches, [], n.id);
  }
  // The default layout fits a phone without scrolling inside its frame.
  const m = new S.PanelModel('loop');
  assert.ok(panelScene(m.w.net, m.w.schematic, m.view(), 335).width <= 335);
});
test('long unattended running never locks up', () => {
  for (const id of ['loop', 'line', 'double']) {
    const m = new S.PanelModel(id);
    let seen = 0;
    let lastDone = m.sim.time;
    const ids = new Set<string>();
    for (let k = 0; k < 360; k++) {
      const before = m.sim.trains.map((t) => t.id);
      m.advance(20);
      for (const t of m.sim.trains) ids.add(t.id);
      if (before.some((b) => !m.sim.trains.some((t) => t.id === b))) lastDone = m.sim.time;
      assert.ok(m.sim.time - lastDone < 1500, `${id}: nothing has left since ${lastDone}`);
    }
    seen = ids.size;
    assert.ok(seen > 15, `${id}: ${seen} trains in two hours`);
    assert.deepEqual(m.sim.monitor.breaches, []);
  }
});
test('entrance-exit working by hand', () => {
  const m = new S.PanelModel('loop');
  m.setAuto(false);
  m.press('West');
  assert.match(m.message, /entrance signal first/);
  m.press('S1');
  assert.deepEqual([...m.view().exits!].sort(), ['S2', 'S3']);
  m.press('S3');
  assert.match(m.message, /S1-S3 set/);
  m.advance(10);
  assert.equal(m.lamp('S1'), 'yellow');
  assert.ok(!m.setRoute('S4', 'S5'));
  assert.match(m.message, /refused: /);
  m.press('S1');
  assert.match(m.message, /cancelled/);
  assert.ok(m.setRoute('S4', 'S5'));
  assert.ok(!m.setRoute('S4', 'West'));
  assert.ok(m.send('West'));
  m.advance(30);
  assert.equal(m.sim.trains[0]!.state, 'running');
});
test('the train graph re-solves when a train is moved', () => {
  const g = new S.GraphModel();
  for (const w of [335, 960]) sound(charts.trainGraph(g.data(), w), w, 'train graph');
  const v0 = g.solution!.value;
  g.shift('2B02', 400);
  assert.notEqual(g.solution!.value, v0);
  g.shift('2B02', -400);
  assert.equal(g.solution!.value, v0);
  for (const t of g.data().trains) for (let i = 1; i < t.planned.length; i++) assert.ok(t.planned[i]!.t >= t.planned[i - 1]!.t);
});
test('charts of the other views are sound at both widths', () => {
  const r = stairRuns(['express', 'freight', 'local'], 1);
  for (const w of [335, 960]) sound(charts.stairScene(STAIR_BLOCKS, r.map((q, i) => ({ ...q, color: '#000', start: i * 100 })), new Set(['A']), w), w, 'stairs');
});
test('the checker view model explores, checks and replays', () => {
  const m = new S.CheckModel('fold');
  m.run('symbolic');
  assert.ok(m.verdicts.every((v) => v.holds) && m.states === 4168);
  const e = m.enabled();
  assert.ok(e.includes('SET A1-East'));
  m.take('SET A1-East'); m.take('CLEAR A1-East');
  assert.equal(m.view().lamp('A1'), 'green');
  m.plant('approach-missing/0'); m.run('explicit');
  assert.match(m.title, /Counterexample/);
  m.at = m.trace.length - 1;
  assert.ok(m.labels().includes('released_in_face'));
  for (const w of [335, 500]) sound(panelScene(m.w.net, m.w.schematic, m.view(), w, false).svg, w, 'checker');
});
for (const w of [355, 1000]) test(`all views mount, draw and respond at ${w}px`, async () => {
  widths.w = w;
  const svgOf = (e: El, id: string): string => { assert.ok(e.querySelector(id)!.children.length > 0, `${id} drew nothing`); return id; };
  const g = graphView() as unknown as { el: El; draw: () => void };
  g.draw(); svgOf(g.el, '#p');
  const t = g.el.querySelector('[data-train="2A05"]')!;
  t.fire('keydown', { key: 'ArrowRight' });
  t.fire('pointerdown', { clientX: 10, pointerId: 1 }); g.el.querySelector('#p')!.fire('pointermove', { clientX: 60 }); g.el.querySelector('#p')!.fire('pointerup');
  assert.match(g.el.querySelector('#say')!.textContent, /Total lateness \d+ s/);
  const s = stairsView() as unknown as { el: El; draw: () => void };
  s.draw(); svgOf(s.el, '#p');
  assert.match(s.el.querySelector('#say')!.textContent, /Conflict/);
  s.el.querySelector('#c')!.fire('click');
  assert.match(s.el.querySelector('#say')!.textContent, /No conflict/);
  const c = checkView() as unknown as { el: El; draw: () => void };
  c.draw(); svgOf(c.el, '#p');
  c.el.querySelector('#fault')!.value = 'conflict-missing/0';
  c.el.querySelector('#fault')!.fire('change');
  await new Promise((r) => setTimeout(r, 400));
  assert.match(c.el.querySelector('#say')!.textContent, /properties fail/);
  c.el.querySelector('#next')!.fire('click');
  assert.match(c.el.querySelector('#pos')!.textContent, /step 1 of/);
  const d = driveView() as unknown as { el: El; draw: () => void };
  d.draw(); svgOf(d.el, '#p'); svgOf(d.el, '#f');
  assert.match(d.el.querySelector('#t')!.textContent, /power[\s\S]*coast[\s\S]*brake/);
  for (const [k, v] of [['#G', '-6'], ['#G', '6'], ['#L', '1500'], ['#L', '14000'], ['#T', '1'], ['#T', '80'], ['#R', '80']] as const) {
    d.el.querySelector(k)!.value = v; d.el.fire('input');
    assert.doesNotMatch(d.el.querySelector('#say')!.textContent, /NaN|Infinity/);
  }
  const y = yardView() as unknown as { el: El; draw: () => void };
  y.draw(); svgOf(y.el, '#p');
  y.el.querySelector('[data-m="take,0,2"]')!.fire('click');
  assert.match(y.el.querySelector('#say')!.textContent, /1 moves/);
  y.el.querySelector('#undo')!.fire('click');
  y.el.querySelector('#solve')!.fire('click');
  await new Promise((r) => setTimeout(r, 60));
  assert.match(y.el.querySelector('#say')!.textContent, /13 moves from here/);
  for (let i = 0; i < 13; i++) y.el.querySelector('#step')!.fire('click');
  assert.match(y.el.querySelector('#say')!.textContent, /Done in 13 moves; the fewest possible is 13/);
});
test('the whole page starts, switches views and ticks', async () => {
  widths.w = 355;
  const html = readFileSync('web/index.html', 'utf8');
  body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  let tick: (() => void) | undefined;
  const real = globalThis.setInterval;
  (globalThis as { setInterval: unknown }).setInterval = (f: () => void) => { tick = f; return 0; };
  await import('../src/web/main.js');
  (globalThis as { setInterval: unknown }).setInterval = real;
  const nav = body.querySelector('#levers')!, main = body.querySelector('#view')!;
  assert.equal(nav.children.length, 6);
  assert.ok(main.querySelector('#p')!.children.length > 0);
  main.querySelector('[data-node="S1"]')!.fire('keydown', { key: 'Enter' });
  main.querySelector('[data-node="S4"]')!.fire('pointerdown', { clientX: 5, clientY: 5 });
  tick!();
  main.querySelector('#p')!.fire('pointerup', { clientX: 6, clientY: 6 });
  assert.match(main.querySelector('#say')!.textContent, /S4/);
  main.querySelector('#auto')!.checked = false; main.querySelector('#auto')!.fire('change');
  main.querySelector('#send')!.fire('click');
  await new Promise((r) => setTimeout(r, 300));
  tick!();
  assert.match(main.querySelector('#mon')!.textContent, /0 breaches/);
  for (const id of ['fold', 'line', 'double', 'throat']) { main.querySelector('#net')!.value = id; main.querySelector('#net')!.fire('change'); assert.ok(main.querySelector('#p')!.children.length > 0); main.querySelector('#set')!.fire('click'); main.querySelector('#cancel')!.fire('click'); main.querySelector('#fail')!.fire('click'); tick!(); }
  for (let i = 1; i < 6; i++) { nav.children[i]!.fire('click'); assert.ok(main.querySelector('#p')!.children.length > 0, `view ${i + 1}`); tick!(); }
});
test('the stylesheet keeps the page from scrolling sideways and words from breaking', () => {
  const css = readFileSync('web/style.css', 'utf8');
  assert.match(css, /\.plate \{[^}]*overflow-x: auto/);
  assert.doesNotMatch(css, /word-break:\s*break-all|min-width:\s*[4-9]\d\dpx/);
  assert.ok(existsSync('web/index.html'));
});
test('background work: results survive being posted, the worker shell answers, and the page falls back without workers', async () => {
  const { inBackground, perform } = await import('../src/web/background.js');
  const yard = { caps: [3, 2], head: 2, start: [['B', 'A'], []], goal: { siding: 0, order: ['A', 'B'] } };
  const r = perform('yard', { yard, limit: 1000 }), c = perform('check', { net: 'fold', fault: 'release-early/0', engine: 'symbolic' });
  assert.ok(r && r.moves.length > 0);
  assert.ok(c.verdicts.some((v) => v.trace && v.trace.length > 1 && v.trace[0]!.state instanceof Set));
  assert.deepEqual(structuredClone(c), c);
  assert.deepEqual(await inBackground('yard', { yard, limit: 1000 }), r);
  const sent: { id: number; value?: unknown; error?: string }[] = [], scope = globalThis as unknown as { postMessage?: unknown; onmessage?: ((e: unknown) => void) | null };
  scope.postMessage = (m: { id: number }) => { sent.push(m); };
  await import('../src/web/worker.js');
  scope.onmessage!({ data: { id: 4, kind: 'yard', args: { yard, limit: 1000 } } });
  scope.onmessage!({ data: { id: 5, kind: 'check', args: { net: 'nowhere', fault: 'none', engine: 'symbolic' } } });
  delete scope.postMessage; scope.onmessage = null;
  assert.deepEqual(sent[0], { id: 4, value: r });
  assert.equal(typeof sent[1]!.error, 'string');
});
