/** Train graph with draggable trains, and blocking-time stairways. */
import { compress, minHeadway, overlaps, stairway, type BlockSection, type Stair } from '../tt/blocking.js';
import { fastest, TRAINS, type Profile } from '../train/train.js';
import { graphScale, stairScene, trainGraph } from './charts.js';
import { hm } from './scene.js';
import { GraphModel } from './state.js';
import { $, h, inner, paint, type View } from './dom.js';

export function graphView(): View {
  const m = new GraphModel();
  const root = h(`<h2>The train graph</h2>
    <p>Dotted lines are what each train would do with the railway to itself. Solid lines are the plan: every meeting and overtaking is decided by branch and bound on the alternative graph. Drag a train sideways, or focus it and use the arrow keys.</p>
    <div class="plate graphplate" id="p"></div><div class="say" id="say" aria-live="polite"></div>
    <div class="row"><button id="reset">Put back</button></div>
    <table id="t"></table>`);
  const plate = $(root, '#p');
  const draw = (): void => {
    const d = m.data();
    paint(plate, trainGraph(d, inner(plate)));
    const s = m.solution;
    $(root, '#say').textContent = s ? `Total lateness ${Math.round(s.value)} s, ${s.proven ? 'proven least for these routes' : `lower bound ${Math.round(s.bound)} s`} (${s.nodes} nodes). First come, first served: ${m.first === undefined ? 'ends in a deadlock' : `${Math.round(m.first)} s`}.` : 'No conflict-free order was found.';
    $(root, '#t').innerHTML = `<thead><tr><th>Train</th><th>Type</th><th class="n">Enters</th><th class="n">Leaves</th><th class="n">Held up</th></tr></thead><tbody>${d.trains.map((t, i) => `<tr><td>${t.id}</td><td>${m.plans[i]!.spec.type}</td><td class="n">${hm(t.planned[0]!.t)}</td><td class="n">${hm(t.planned[t.planned.length - 1]!.t)}</td><td class="n">${Math.round(t.late)} s</td></tr>`).join('')}</tbody>`;
  };
  let drag: { id: string; x: number } | undefined;
  const of = (e: Event): string | undefined => (e.target as Element).closest<SVGElement>('[data-train]')?.dataset.train;
  plate.addEventListener('pointerdown', (e) => { const id = of(e); if (!id) return; drag = { id, x: e.clientX }; m.selected = id; plate.setPointerCapture(e.pointerId); draw(); });
  plate.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const sec = graphScale(m.data(), inner(plate)).inv(e.clientX - drag.x);
    if (Math.abs(sec) < 10) return;
    drag.x = e.clientX;
    m.shift(drag.id, sec);
    draw();
  });
  for (const k of ['pointerup', 'pointercancel']) plate.addEventListener(k, () => { drag = undefined; });
  plate.addEventListener('keydown', (e) => {
    const id = of(e);
    const s = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 30 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -30 : 0;
    if (!id || !s) return;
    e.preventDefault();
    m.selected = id; m.shift(id, s); draw();
  });
  $(root, '#reset').onclick = () => { const f = new GraphModel(); m.plans = f.plans; m.selected = undefined; m.solve(); draw(); };
  return { el: root, draw };
}

export const STAIR_BLOCKS: BlockSection[] = [1200, 1000, 1400, 900, 1100, 1300, 1000].reduce<BlockSection[]>((a, L, i) => { const x0 = a[i - 1]?.x1 ?? 0; return [...a, { id: 'ABCDEFG'[i]!, x0, x1: x0 + L }]; }, []);
export function stairRuns(types: string[], approach: number): { id: string; stairs: Stair[]; line: { t: number; x: number }[] }[] {
  const L = STAIR_BLOCKS[STAIR_BLOCKS.length - 1]!.x1;
  const p: Profile = { length: L, grades: [{ at: 0, permille: 0 }, { at: 3000, permille: 6 }, { at: 5500, permille: -4 }], curves: [], limits: [{ at: 0, v: 33 }] };
  return types.map((ty, i) => {
    const t = TRAINS[ty]!;
    const run = fastest(t, p, 10, 20, 20);
    return { id: `${ty} ${i + 1}`, stairs: stairway(run, t.length, STAIR_BLOCKS, { setup: 4, sight: 8, release: 3, approachBlocks: approach }), line: run.samples.filter((_, k) => k % 10 === 0 || k === run.samples.length - 1).map((s) => ({ t: s.t, x: s.x })) };
  });
}
export function stairsView(): View {
  const root = h(`<h2>Blocking times</h2>
    <p>Each step is the time a section is denied to every other train: route setting, sighting, approach, running, clearing and release. Two trains fit when no steps touch.</p>
    <div class="plate" id="p"></div><div class="say" id="say" aria-live="polite"></div>
    <div class="row">${['express', 'freight', 'local'].map((t, i) => `<label>Train ${i + 1}<select class="ty">${Object.keys(TRAINS).map((k) => `<option${k === t ? ' selected' : ''}>${k}</option>`).join('')}</select></label>`).join('')}
      <label>Signalling<select id="ap"><option value="1">three-aspect</option><option value="2">four-aspect</option><option value="0">two-aspect, at the signal</option></select></label></div>
    <div class="sliders"><label class="sl">Second train after <input type="range" id="a" min="0" max="600" step="5" value="60"><output id="ao"></output></label><label class="sl">Third train after the first <input type="range" id="b" min="0" max="900" step="5" value="260"><output id="bo"></output></label></div>
    <div class="row"><button id="c" class="go">Compress</button></div>
    <table id="t"></table>`);
  const plate = $(root, '#p');
  const A = $<HTMLInputElement>(root, '#a'), B = $<HTMLInputElement>(root, '#b');
  const runs = () => stairRuns([...root.querySelectorAll<HTMLSelectElement>('.ty')].map((s) => s.value), Number($<HTMLSelectElement>(root, '#ap').value));
  const colors = ['#1c5a3c', '#244a73', '#8a4a12'];
  const draw = (): void => {
    const r = runs();
    const st = [0, Number(A.value), Number(B.value)];
    const clash = new Set<string>();
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) for (const s of overlaps(r[i]!.stairs, st[i]!, r[j]!.stairs, st[j]!)) clash.add(s);
    paint(plate, stairScene(STAIR_BLOCKS, r.map((q, i) => ({ ...q, color: colors[i]!, start: st[i]! })), clash, inner(plate)));
    $(root, '#ao').textContent = `${A.value} s`; $(root, '#bo').textContent = `${B.value} s`;
    const c = compress(r.map((q) => q.stairs), 3600);
    const say = $(root, '#say');
    say.className = clash.size ? 'say bad' : 'say';
    say.textContent = `${clash.size ? `Conflict in section${clash.size > 1 ? 's' : ''} ${[...clash].sort().join(', ')}.` : 'No conflict.'} Compressed, the cycle of three trains takes ${Math.round(c.occupied)} s: ${(100 * c.share).toFixed(0)}% of an hour.`;
    $(root, '#t').innerHTML = `<caption>Least headway in seconds, first train in the row</caption><thead><tr><th></th>${r.map((q) => `<th class="n">${q.id}</th>`).join('')}</tr></thead><tbody>${r.map((q) => `<tr><th>${q.id}</th>${r.map((z) => `<td class="n">${Math.round(minHeadway(q.stairs, z.stairs))}</td>`).join('')}</tr>`).join('')}</tbody>`;
  };
  root.addEventListener('input', draw);
  $(root, '#c').onclick = () => { const c = compress(runs().map((q) => q.stairs), 3600); A.value = String(Math.ceil(c.starts[1]! / 5) * 5); B.value = String(Math.ceil(Math.max(c.starts[2]!, c.starts[2]! - c.starts[1]! + Number(A.value)) / 5) * 5); draw(); };
  return { el: root, draw };
}
