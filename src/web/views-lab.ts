/** Model checker, optimal driving and shunting views. */
import { Rng } from '../core/util.js';
import { fastest, flat, TRAINS, type Profile } from '../train/train.js';
import { pareto, solveLambda, solveTime, type Problem } from '../train/optimal.js';
import { classicYard, legal, play, solved, startState, type Move, type Yard, type YardState } from '../res/shunt.js';
import { driveScene, frontScene, yardScene } from './charts.js';
import { esc, panelScene } from './scene.js';
import { inBackground } from './background.js';
import { CheckModel } from './state.js';
import { $, h, inner, paint, type View } from './dom.js';

export function checkView(): View {
  const m = new CheckModel('fold');
  m.run('symbolic');
  const root = h(`<h2>The safety proof</h2>
    <p>Two trains move as they please under every order of commands. The checker visits every state that can arise. Plant a fault in the control table and it finds a run that ends in danger; step through it on the diagram.</p>
    <div class="row"><label>Layout<select id="net"><option value="fold">Foldgate Junction</option><option value="loop">Sedgewick Loop</option></select></label>
      <label>Engine<select id="eng"><option value="symbolic">decision diagrams</option><option value="explicit">explicit states</option></select></label></div>
    <div class="row"><label>Planted fault<select id="fault"></select></label><button id="go" class="go">Check</button></div>
    <div class="say" id="say" aria-live="polite"></div>
    <div class="two"><div><h3 id="title"></h3><div class="plate" id="p"></div>
      <div class="row"><button id="first">Start</button><button id="prev">Back</button><button id="next">Forward</button><span id="pos"></span></div><div class="say" id="ev"></div>
      <h3>What can happen next</h3><div class="list" id="opts"></div></div>
      <div><h3>Properties</h3><table id="t"></table><h3>Run so far</h3><div class="list" id="run"></div></div></div>`);
  const plate = $(root, '#p');
  const sel = (s: string): HTMLSelectElement => $<HTMLSelectElement>(root, s);
  const fill = (): void => { sel('#fault').innerHTML = m.faults.map((f) => `<option value="${f.key}">${esc(f.label)}</option>`).join(''); };
  const draw = (): void => {
    paint(plate, panelScene(m.w.net, m.w.schematic, m.view(), inner(plate), false).svg);
    $(root, '#title').textContent = m.title;
    $(root, '#pos').textContent = `step ${m.at} of ${m.trace.length - 1}`;
    const bad = m.labels();
    const ev = $(root, '#ev');
    ev.className = bad.length ? 'say bad' : 'say';
    ev.textContent = `${m.trace[m.at]!.event}${bad.length ? `. True here: ${bad.map((b) => b.replace(/_/g, ' ')).join(', ')}` : ''}`;
    $<HTMLButtonElement>(root, '#prev').disabled = $<HTMLButtonElement>(root, '#first').disabled = m.at === 0;
    $<HTMLButtonElement>(root, '#next').disabled = m.at >= m.trace.length - 1;
    $(root, '#run').innerHTML = m.trace.map((s, i) => `<button data-i="${i}"${i === m.at ? ' aria-current="true"' : ''}>${i}. ${esc(s.event)}</button>`).join('');
    $(root, '#opts').innerHTML = m.enabled().map((e) => `<button data-e="${esc(e)}">${esc(e)}</button>`).join('') || '<p>Nothing: this state is dead.</p>';
    $(root, '#t').innerHTML = `<tbody>${(m.verdicts.length ? m.verdicts : m.m.properties.map((p) => ({ ...p, holds: undefined, trace: undefined }))).map((v) => `<tr><td>${esc(v.text)}</td><td class="${v.holds === undefined ? '' : v.holds ? 'ok' : 'no'}">${v.holds === undefined ? 'unchecked' : v.holds ? 'holds' : 'fails'}${v.trace ? ` <button data-v="${v.id}">Replay</button>` : ''}</td></tr>`).join('')}</tbody>`;
  };
  const say = (): void => {
    const f = m.verdicts.filter((v) => !v.holds).length;
    const s = $(root, '#say');
    s.className = f ? 'say bad' : 'say';
    s.textContent = f ? `${f} of ${m.verdicts.length} properties fail. A run that breaks one is on the diagram.` : `All ${m.verdicts.length} properties hold in all ${m.states.toLocaleString('en')} reachable states (${m.m.sys.vars.length} variables, ${m.ms.toFixed(0)} ms).`;
  };
  let asked = 0;
  const check = (): void => {
    const mine = ++asked, s = $(root, '#say');
    s.className = 'say';
    s.textContent = 'Checking…';
    inBackground('check', { net: m.netId, fault: m.fault, engine: sel('#eng').value as 'explicit' | 'symbolic' }).then(
      (r) => { if (mine === asked) { m.accept(r); say(); draw(); } },
      (e: Error) => { if (mine === asked) { s.textContent = e.message; draw(); } });
  };
  $(root, '#go').onclick = check;
  sel('#net').onchange = () => { m.load(sel('#net').value); fill(); check(); draw(); };
  sel('#fault').onchange = () => { m.plant(sel('#fault').value); check(); draw(); };
  const go = (i: number): void => { m.at = Math.max(0, Math.min(m.trace.length - 1, i)); draw(); };
  $(root, '#first').onclick = () => go(0);
  $(root, '#prev').onclick = () => go(m.at - 1);
  $(root, '#next').onclick = () => go(m.at + 1);
  root.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button[data-i],button[data-e],button[data-v]');
    if (!b) return;
    if (b.dataset.i !== undefined) go(Number(b.dataset.i));
    else if (b.dataset.e !== undefined) { m.take(b.dataset.e); draw(); }
    else { const v = m.verdicts.find((q) => q.id === b.dataset.v); if (v) { m.replay(v); draw(); } }
  });
  fill(); say();
  return { el: root, draw };
}

export function driveView(): View {
  const root = h(`<h2>Economical driving</h2>
    <p>Between two stops the least-energy run is made of full power, steady speed, coasting and braking. The points where one gives way to the next come from the maximum principle, not from a search. The faint dashed line is the fastest run.</p>
    <div class="plate" id="p"></div>
    <div class="key"><span style="--c:#1c5a3c">power</span><span style="--c:#244a73">hold speed</span><span style="--c:#c8962a">coast</span><span style="--c:#a8261c">brake</span></div>
    <div class="say" id="say" aria-live="polite"></div>
    <div class="row"><label>Train<select id="ty">${Object.keys(TRAINS).map((k) => `<option>${k}</option>`).join('')}</select></label></div>
    <div class="sliders">
      <label class="sl">Distance<input type="range" id="L" min="1500" max="14000" step="250" value="9000"><output></output></label>
      <label class="sl">Time allowed over the fastest run<input type="range" id="T" min="1" max="80" step="1" value="10"><output></output></label>
      <label class="sl">Gradient in the middle third<input type="range" id="G" min="-6" max="6" step="1" value="2"><output></output></label>
      <label class="sl">Braking energy recovered<input type="range" id="R" min="0" max="80" step="5" value="0"><output></output></label></div>
    <div class="two"><table id="t"></table><div><h3>Time against energy</h3><div class="plate" id="f"></div></div></div>`);
  const plate = $(root, '#p'), fp = $(root, '#f');
  const val = (k: string): number => Number($<HTMLInputElement>(root, k).value);
  const draw = (): void => {
    const tr = TRAINS[$<HTMLSelectElement>(root, '#ty').value]!;
    const L = val('#L');
    const g = val('#G');
    const vmax = Math.min(tr.vmax, 33.3);
    const profile: Profile = { ...flat(L, vmax), grades: g === 0 ? [{ at: 0, permille: 0 }] : [{ at: 0, permille: 0 }, { at: L / 3, permille: g }, { at: (2 * L) / 3, permille: 0 }] };
    const p: Problem = { train: tr, profile, vmax, rho: val('#R') / 100 };
    // The quickest extremal sets the scale for the time allowance.
    const quick = solveLambda(p, 4000);
    const o = solveTime(p, quick.time * (1 + val('#T') / 100));
    const fast = fastest(tr, profile, Math.max(5, L / 600));
    $(root, '#L + output').textContent = `${(L / 1000).toFixed(2)} km`;
    $(root, '#T + output').textContent = `${val('#T')}% (${o.time.toFixed(0)} s)`;
    $(root, '#G + output').textContent = g === 0 ? 'level' : `${g > 0 ? 'up' : 'down'} ${Math.abs(g)} in 1000`;
    $(root, '#R + output').textContent = `${val('#R')}%`;
    paint(plate, driveScene(o, fast.samples.filter((_, i) => i % 4 === 0), L, vmax, profile.grades, inner(plate)));
    const front = pareto(p, 10, -2.5, 5).map((q) => ({ time: q.time, kWh: q.energy / 3.6e6 })).filter((q) => q.time < quick.time * 2.2);
    paint(fp, frontScene(front, { time: o.time, kWh: o.energy / 3.6e6 }, inner(fp)));
    $(root, '#say').textContent = `${(o.energy / 3.6e6).toFixed(2)} kWh at the wheel in ${o.time.toFixed(1)} s; the quickest run takes ${quick.time.toFixed(0)} s and ${(quick.energy / 3.6e6).toFixed(2)} kWh.${o.steep ? ' The gradient is too steep to hold the speed, so this run is not exactly optimal.' : ''}`;
    $(root, '#t').innerHTML = `<caption>Switching points</caption><thead><tr><th>Phase</th><th class="n">from m</th><th class="n">to m</th><th class="n">km/h at end</th><th class="n">s</th></tr></thead><tbody>${o.phases.map((f) => `<tr><td>${f.mode === 'cruise' ? 'hold speed' : f.mode}</td><td class="n">${f.x0.toFixed(0)}</td><td class="n">${f.x1.toFixed(0)}</td><td class="n">${(f.v1 * 3.6).toFixed(1)}</td><td class="n">${f.time.toFixed(1)}</td></tr>`).join('')}</tbody>`;
  };
  root.addEventListener('input', draw);
  return { el: root, draw };
}

export function yardView(): View {
  let yard: Yard, state: YardState, done: Move[] = [], plan: Move[] | undefined, least: number | undefined;
  const rng = new Rng(Date.now() & 0xffff);
  const fresh = (perm: number[]): void => { yard = classicYard(perm); state = startState(yard); done = []; plan = undefined; least = undefined; };
  fresh([4, 2, 0, 6, 1, 3, 7, 5]);
  const root = h(`<h2>Shunting</h2>
    <p>Make up wagons A B C D E on siding 1, A at the buffer stop, engine clear with no wagons. The headshunt holds three. The yard works as stacks: what goes in last comes out first.</p>
    <div class="plate" id="p"></div><div class="say" id="say" aria-live="polite"></div>
    <div id="moves"></div>
    <div class="row"><button id="undo">Undo</button><button id="again">Start again</button><button id="new">New wagons</button><button id="solve" class="go">Show the shortest way</button><button id="step">Next move of it</button></div>`);
  const plate = $(root, '#p');
  let msg = '';
  const draw = (): void => {
    paint(plate, yardScene(state, yard.caps, yard.head, yard.goal, inner(plate)));
    $(root, '#say').textContent = solved(yard, state) ? `Done in ${done.length} moves${least !== undefined ? `; the fewest possible is ${least}` : ''}.` : msg || `${done.length} moves made.`;
    $(root, '#moves').innerHTML = yard.caps.map((_, i) => `<div class="row"><span>Siding ${i + 1}</span>${(['take', 'set'] as const).flatMap((k) => [1, 2, 3].map((c) => { const mv: Move = { kind: k, siding: i, count: c }; return `<button data-m="${k},${i},${c}"${legal(yard, state, mv) ? '' : ' disabled'}>${k} ${c}</button>`; })).join('')}</div>`).join('');
    $<HTMLButtonElement>(root, '#undo').disabled = done.length === 0;
    $<HTMLButtonElement>(root, '#step').disabled = !plan || plan.length === 0;
  };
  const make = (m: Move): void => { state = play(state, m); done.push(m); msg = ''; };
  root.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-m]');
    if (!b) return;
    const [k, i, c] = b.dataset.m!.split(',') as ['take' | 'set', string, string];
    make({ kind: k, siding: Number(i), count: Number(c) });
    plan = undefined;
    draw();
    (root.querySelector(`button[data-m="${b.dataset.m}"]`) as HTMLButtonElement | null)?.focus();
  });
  $(root, '#undo').onclick = () => { const keep = done.slice(0, -1); state = startState(yard); done = []; for (const m of keep) make(m); plan = undefined; draw(); };
  $(root, '#again').onclick = () => { state = startState(yard); done = []; plan = undefined; msg = ''; draw(); };
  $(root, '#new').onclick = () => { const p = [0, 1, 2, 3, 4, 5, 6, 7]; for (let i = 7; i > 0; i--) { const j = rng.int(0, i); [p[i], p[j]] = [p[j]!, p[i]!]; } fresh(p); msg = ''; draw(); };
  $(root, '#solve').onclick = () => {
    if (state.head.length) { msg = 'Set all wagons down first.'; draw(); return; }
    msg = 'Searching…'; draw();
    const from = state;
    void inBackground('yard', { yard: { ...yard, start: state.sidings }, limit: 400_000 }).then((r) => {
      if (state !== from) return; // a wagon was moved meanwhile
      if (!r) msg = 'No way found within the search limit.';
      else { plan = r.moves.slice(); if (done.length === 0) least = r.moves.length; msg = `${r.moves.length} moves from here: ${r.moves.map((m) => `${m.kind} ${m.count} ${m.kind === 'take' ? 'from' : 'on'} ${m.siding + 1}`).join(', ')}.`; }
      draw();
    });
  };
  $(root, '#step').onclick = () => { const m = plan?.shift(); if (m) { const keep = msg; make(m); msg = plan!.length ? keep : ''; draw(); } };
  return { el: root, draw };
}
