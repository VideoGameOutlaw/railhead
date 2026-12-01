/** Page shell: the lever frame that switches views, and the six views. */
import { hms } from '../core/util.js';
import { $, h, inner, onNodes, paint, type View } from './dom.js';
import { panelScene, esc } from './scene.js';
import { NETWORKS, PanelModel } from './state.js';
import { graphView, stairsView } from './views-timetable.js';
import { checkView, driveView, yardView } from './views-lab.js';

function panelView(): View {
  const m = new PanelModel('loop');
  m.advance(120);
  const root = h(`<h2>The signal box</h2>
    <p>Press an entrance signal, then an exit, to set a route. Press the entrance of a set route to take it back. The interlocking that answers is the one the model checker proves in lever 4.</p>
    <div class="plate" id="p"></div>
    <div class="key"><span style="--c:#a8261c">train on the section</span><span style="--c:#c8962a">locked route</span><span style="--c:#e7cf8a">overlap</span></div>
    <div class="say" aria-live="polite" id="say"></div>
    <div class="row"><label>Layout<select id="net">${NETWORKS.map((n) => `<option value="${n.id}">${n.name}</option>`).join('')}</select></label>
      <label>Speed<select id="sp"><option value="1">1 ×</option><option value="5">5 ×</option><option value="15" selected>15 ×</option><option value="40">40 ×</option></select></label>
      <button id="pause">Pause</button><label class="tick"><input type="checkbox" id="auto" checked>Automatic working</label></div>
    <div class="row"><label>From<select id="from"></select></label><label>To<select id="to"></select></label><button id="set" class="go">Set route</button><button id="cancel">Cancel route</button></div>
    <div class="row"><label>Send a train from<select id="end"></select></label><button id="send">Send</button><label>Fail for 3 minutes<select id="what"></select></label><button id="fail">Fail it</button></div>
    <div class="two"><div><h3>Trains</h3><div id="trains"></div></div><div><h3>Register</h3><div class="list" id="log"></div><p class="note" id="mon"></p></div></div>`);
  const plate = $(root, '#p');
  const sel = (s: string): HTMLSelectElement => $<HTMLSelectElement>(root, s);
  // Trains that move by themselves wait for the Run button when the reader asks for less motion.
  let paused = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches, carry = 0;
  if (paused) $(root, '#pause').textContent = 'Run';
  let logged: unknown;
  const options = (xs: string[]): string => xs.map((x) => `<option>${esc(x)}</option>`).join('');
  const fillTo = (): void => { sel('#to').innerHTML = options([...new Set(m.exitsFrom(sel('#from').value).map((r) => r.exit))]); };
  const fill = (): void => {
    sel('#from').innerHTML = options([...new Set([...m.w.table.routes.values()].map((r) => r.entry))]);
    sel('#end').innerHTML = options([...m.w.net.boundaries.values()].filter((b) => b.kind === 'boundary').map((b) => b.id));
    sel('#what').innerHTML = options([...m.w.net.elements.values()].flatMap((e) => (e.kind === 'points' ? [`points ${e.id}`, `section ${e.section}`] : [`section ${e.section}`])));
    fillTo();
  };
  const draw = (): void => {
    paint(plate, panelScene(m.w.net, m.w.schematic, m.view(), inner(plate)).svg);
    const s = $(root, '#say');
    if (s.textContent !== m.message) s.textContent = m.message;
    $(root, '#trains').innerHTML = `<table><thead><tr><th>Train</th><th>Where</th><th class="n">km/h</th><th class="n">Entered</th></tr></thead><tbody>${m.sim.trains.map((t) => `<tr><td>${t.id}</td><td>${t.state === 'waiting' ? 'waiting outside' : esc(t.body[t.body.length - 1]?.el ?? 'gone')}</td><td class="n">${(t.v * 3.6).toFixed(0)}</td><td class="n">${Number.isFinite(t.enteredAt) ? hms(t.enteredAt) : '-'}</td></tr>`).join('') || '<tr><td colspan="4">None in the area</td></tr>'}</tbody></table>`;
    const last = m.sim.log[m.sim.log.length - 1];
    if (last !== logged) { logged = last; $(root, '#log').innerHTML = m.sim.log.slice(-40).reverse().map((l) => `<div class="logline"><time>${hms(l.t)}</time><span>${esc(l.text)}</span></div>`).join(''); }
    $(root, '#mon').innerHTML = `${hms(m.sim.time)}. Independent monitor: ${m.sim.monitor.checks.toLocaleString('en')} checks, <span class="${m.sim.monitor.breaches.length ? 'no' : 'ok'}">${m.sim.monitor.breaches.length} breaches</span>.`;
  };
  onNodes(plate, (id) => { m.press(id); draw(); });
  sel('#net').onchange = () => { m.load(sel('#net').value); m.advance(60); fill(); draw(); };
  sel('#from').onchange = fillTo;
  $(root, '#set').onclick = () => { m.picked = undefined; m.setRoute(sel('#from').value, sel('#to').value); draw(); };
  $(root, '#cancel').onclick = () => {
    const r = m.exitsFrom(sel('#from').value).find((q) => m.sim.ixl.isSet(q));
    m.message = !r ? `No route is set from ${sel('#from').value}.` : m.sim.ixl.cancel(r, m.sim.time) ? `${r.id} taken back${m.sim.ixl.get(`tim.${r.id}`) ? '; approach locked, timing out' : ''}.` : `${r.id} cannot be taken back now.`;
    draw();
  };
  $(root, '#send').onclick = () => { m.send(sel('#end').value); draw(); };
  $(root, '#fail').onclick = () => { const [k, id] = sel('#what').value.split(' ') as [string, string]; if (k === 'points') m.sim.failPoints(id, 180); else m.sim.failSection(id, 180); m.message = `${sel('#what').value} failed.`; draw(); };
  $(root, '#pause').onclick = () => { paused = !paused; $(root, '#pause').textContent = paused ? 'Run' : 'Pause'; };
  const auto = $<HTMLInputElement>(root, '#auto');
  auto.onchange = () => { m.setAuto(auto.checked); m.message = auto.checked ? 'Trains are routed by the dispatcher.' : 'You have the frame: set every route yourself.'; draw(); };
  fill();
  return { el: root, draw, tick: (s) => { if (paused) return; carry += s * Number(sel('#sp').value); if (carry >= 0.5) { m.advance(carry); carry = 0; draw(); } } };
}

const VIEWS: { name: string; color: string; make: () => View }[] = [
  { name: 'Signal box', color: '#a8261c', make: panelView },
  { name: 'Train graph', color: '#1c1914', make: graphView },
  { name: 'Blocking times', color: '#1c1914', make: stairsView },
  { name: 'Safety proof', color: '#244a73', make: checkView },
  { name: 'Driving', color: '#1c5a3c', make: driveView },
  { name: 'Shunting', color: '#8a6a1c', make: yardView },
];

function start(): void {
  const nav = $(document, '#levers'), main = $(document, '#view');
  const made: (View | undefined)[] = VIEWS.map(() => undefined);
  let cur = 0;
  const show = (i: number): void => {
    cur = i;
    [...nav.children].forEach((b, k) => { b.setAttribute('aria-selected', String(k === i)); (b as HTMLElement).tabIndex = k === i ? 0 : -1; });
    made[i] ??= VIEWS[i]!.make();
    main.replaceChildren(made[i]!.el);
    main.setAttribute('aria-label', VIEWS[i]!.name);
    made[i]!.draw();
  };
  VIEWS.forEach((v, i) => {
    const b = document.createElement('button');
    b.className = 'lever';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', 'view');
    b.innerHTML = `<b style="background:${v.color}">${i + 1}</b><span>${v.name}</span>`;
    b.onclick = () => { history.replaceState(null, '', `#${i + 1}`); show(i); };
    nav.append(b);
  });
  nav.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const i = (cur + d + VIEWS.length) % VIEWS.length;
    (nav.children[i] as HTMLElement).click();
    (nav.children[i] as HTMLElement).focus();
  });
  const fromHash = (): number => Math.max(0, Math.min(VIEWS.length - 1, (Number(location.hash.slice(1)) || 1) - 1));
  addEventListener('hashchange', () => show(fromHash()));
  addEventListener('resize', () => made[cur]?.draw());
  show(fromHash());
  // A plain timer with wall-clock catch-up: works when the tab is throttled.
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const s = Math.min(2, (now - last) / 1000);
    last = now;
    if (document.hidden) return;
    made[cur]?.tick?.(s);
  }, 100);
}
start();
