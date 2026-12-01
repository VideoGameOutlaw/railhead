/** Chart scenes: train graph, blocking-time stairways, driving profile, trade-off front, yard. */
import type { Optimal } from '../train/optimal.js';
import type { Stair, BlockSection } from '../tt/blocking.js';
import type { YardState } from '../res/shunt.js';
import { BLUE, BRASS, CREAM, esc, frame, GREEN, hm, INK, line, n1, PALE, path, RED, svg, text, ticks, timeTicks } from './scene.js';

export interface GraphTrain { id: string; asked: { t: number; x: number }[]; planned: { t: number; x: number }[]; color: string; late: number }
export interface GraphData { stations: { name: string; x: number }[]; length: number; t0: number; t1: number; trains: GraphTrain[]; selected?: string | undefined; now?: number }

export function graphScale(d: GraphData, w: number): { x: (t: number) => number; y: (m: number) => number; inv: (px: number) => number; h: number; l: number } {
  const l = w < 560 ? 62 : 104, r = 10, t = 22, b = 12;
  const h = Math.max(300, Math.min(520, w * 0.56));
  const kx = (w - l - r) / (d.t1 - d.t0);
  return { x: (q) => l + (q - d.t0) * kx, y: (m) => t + (m / d.length) * (h - t - b), inv: (px) => px / kx, h, l };
}
export function trainGraph(d: GraphData, w: number): string {
  const s = graphScale(d, w);
  const b: string[] = [frame(w, s.h, s.l, 10, 22, 12)];
  for (const q of timeTicks(d.t0, d.t1, (w - s.l) / 62)) b.push(line(s.x(q), 22, s.x(q), s.h - 12, PALE, 0.7), text(s.x(q), 15, hm(q), 10));
  for (const st of d.stations) {
    b.push(line(s.l, s.y(st.x), w - 10, s.y(st.x), INK, 0.8));
    const short = w < 560 && st.name.length > 9 ? st.name.slice(0, 8) + '.' : st.name;
    b.push(text(s.l - 5, s.y(st.x) + 3, short, w < 560 ? 10 : 12, 'end'));
  }
  d.trains.forEach((t, i) => {
    const sel = d.selected === t.id;
    const A = t.asked.map((p) => ({ x: s.x(p.t), y: s.y(p.x) })), R = t.planned.map((p) => ({ x: s.x(p.t), y: s.y(p.x) }));
    const g = [path(A, t.color, 1.2, 'stroke-dasharray="3 4" opacity="0.75"'), path(R, t.color, sel ? 4 : 2.4, 'stroke-linejoin="round"'), path(R, '#fff', 18, 'stroke-opacity="0" pointer-events="stroke"')];
    const p = R[0];
    if (p) g.push(text(Math.min(w - 20, Math.max(s.l + 14, p.x + 3)), p.y < s.h / 2 ? p.y + 13 + 13 * (i % 3) : p.y - 5 - 13 * (i % 3), t.id, 11, 'start', t.color, 'font-weight="700"'));
    b.push(`<g class="node train" data-train="${esc(t.id)}" tabindex="0" role="slider" aria-label="Train ${esc(t.id)}, ${t.late > 0 ? `${Math.round(t.late)} seconds late` : 'on time'}; arrow keys retime it" aria-valuenow="${Math.round(t.asked[0]?.t ?? 0)}" aria-valuetext="enters at ${hm(t.asked[0]?.t ?? 0)}">${g.join('')}</g>`);
  });
  return svg(w, s.h, 'Train graph, distance against time', b, 'chart');
}

export function stairScene(blocks: BlockSection[], trains: { id: string; color: string; stairs: Stair[]; start: number; line: { t: number; x: number }[] }[], clash: Set<string>, w: number): string {
  const l = 44, r = 10, t = 24, b = 26;
  const h = Math.max(320, Math.min(520, w * 0.62));
  let t0 = Infinity, t1 = -Infinity;
  for (const q of trains) for (const s of q.stairs) { t0 = Math.min(t0, s.from + q.start); t1 = Math.max(t1, s.to + q.start); }
  if (!Number.isFinite(t0)) { t0 = 0; t1 = 1; }
  const L = blocks[blocks.length - 1]!.x1;
  const X = (m: number): number => l + (m / L) * (w - l - r);
  const Y = (q: number): number => t + ((q - t0) / (t1 - t0)) * (h - t - b);
  const out = [frame(w, h, l, r, t, b)];
  for (const q of timeTicks(t0, t1, 8)) out.push(line(l, Y(q), w - r, Y(q), PALE, 0.6), text(l - 4, Y(q) + 3, `${Math.round(q / 6) / 10}`, 10, 'end'));
  out.push(text(4, t - 10, 'min', 10, 'start'));
  for (const s of blocks) out.push(line(X(s.x0), t, X(s.x0), h - b, PALE, 0.6), text(X((s.x0 + s.x1) / 2), h - b + 14, s.id, w < 500 ? 9 : 11));
  for (const q of trains) {
    for (const s of q.stairs) {
      const k = blocks.find((z) => z.id === s.id)!;
      const bad = clash.has(s.id);
      out.push(`<rect x="${n1(X(k.x0))}" y="${n1(Y(s.from + q.start))}" width="${n1(X(k.x1) - X(k.x0))}" height="${n1(Math.max(1, Y(s.to + q.start) - Y(s.from + q.start)))}" fill="${q.color}" fill-opacity="${bad ? 0.5 : 0.22}" stroke="${bad ? RED : q.color}" stroke-width="${bad ? 2 : 1}"/>`);
      out.push(`<rect x="${n1(X(k.x0))}" y="${n1(Y(s.enter + q.start))}" width="${n1(X(k.x1) - X(k.x0))}" height="${n1(Math.max(1, Y(s.leave + q.start) - Y(s.enter + q.start)))}" fill="${q.color}" fill-opacity="0.22"/>`);
    }
    out.push(path(q.line.map((p) => ({ x: X(Math.min(L, p.x)), y: Y(p.t + q.start) })), q.color, 2.4));
    const p = q.line[0]!;
    out.push(text(X(0) + 4, Y(p.t + q.start) - 4, q.id, 11, 'start', q.color, 'font-weight="700"'));
  }
  return svg(w, h, 'Blocking-time stairways', out, 'chart');
}

const MODE: Record<string, string> = { power: GREEN, cruise: BLUE, coast: BRASS, brake: RED };
export function driveScene(o: Optimal, fast: { x: number; v: number }[], length: number, vmax: number, grades: { at: number; permille: number }[], w: number): string {
  const l = 40, r = 10, t = 18, b = 44;
  const h = Math.max(260, Math.min(400, w * 0.45));
  const X = (m: number): number => l + (m / length) * (w - l - r);
  const top = vmax * 3.6 * 1.08;
  const Y = (v: number): number => h - b - ((v * 3.6) / top) * (h - t - b);
  const out = [frame(w, h, l, r, t, b)];
  for (const q of ticks(0, top, 5)) out.push(line(l, Y(q / 3.6), w - r, Y(q / 3.6), PALE, 0.6), text(l - 4, Y(q / 3.6) + 3, String(q), 10, 'end'));
  out.push(text(4, 12, 'km/h', 10, 'start'));
  for (const q of ticks(0, length, w / 90)) out.push(text(X(q), h - b + 13, `${q / 1000}`, 10));
  out.push(text(4, h - b + 13, 'km', 10, 'start'));
  // Gradient strip.
  grades.forEach((g, i) => {
    const x0 = X(g.at), x1 = X(grades[i + 1]?.at ?? length);
    const y = h - 10;
    out.push(line(x0, y + (g.permille > 0 ? 4 : g.permille < 0 ? -4 : 0), x1, y - (g.permille > 0 ? 4 : g.permille < 0 ? -4 : 0), INK, 1.5), text((x0 + x1) / 2, y - 8, g.permille === 0 ? 'level' : `${g.permille > 0 ? 'up' : 'down'} ${Math.abs(g.permille)}`, 9, 'middle', '#6b604a'));
  });
  out.push(path(fast.map((p) => ({ x: X(p.x), y: Y(p.v) })), PALE, 1.5, 'stroke-dasharray="4 3"'));
  for (const f of o.phases) {
    const seg = o.samples.filter((s) => s.x >= f.x0 - 1e-6 && s.x <= f.x1 + 1e-6);
    out.push(path(seg.map((p) => ({ x: X(p.x), y: Y(p.v) })), MODE[f.mode]!, 3.4, 'stroke-linejoin="round"'));
    if (f.x0 > 0) out.push(line(X(f.x0), Y(f.v0) - 6, X(f.x0), h - b, MODE[f.mode]!, 0.8, 'stroke-dasharray="2 3"'));
  }
  return svg(w, h, 'Speed against distance', out, 'chart');
}
export function frontScene(pts: { time: number; kWh: number }[], at: { time: number; kWh: number }, w: number): string {
  const l = 40, r = 12, t = 18, b = 30, h = 220;
  const tHi = Math.max(at.time, ...pts.map((p) => p.time)), tLo = Math.min(at.time, ...pts.map((p) => p.time));
  const eHi = Math.max(at.kWh, ...pts.map((p) => p.kWh)) * 1.08;
  const X = (q: number): number => l + ((q - tLo) / Math.max(1, tHi - tLo)) * (w - l - r - 8) + 4;
  const Y = (e: number): number => h - b - (e / eHi) * (h - t - b);
  const out = [frame(w, h, l, r, t, b), text(4, 12, 'kWh', 10, 'start'), text(w - r, h - 3, 'seconds', 10, 'end')];
  for (const q of ticks(0, eHi, 4)) out.push(line(l, Y(q), w - r, Y(q), PALE, 0.6), text(l - 4, Y(q) + 3, String(q), 10, 'end'));
  for (const q of ticks(tLo, tHi, w / 100)) out.push(text(X(q), h - b + 13, String(q), 10));
  out.push(path(pts.map((p) => ({ x: X(p.time), y: Y(p.kWh) })), INK, 1.8));
  for (const p of pts) out.push(`<circle cx="${n1(X(p.time))}" cy="${n1(Y(p.kWh))}" r="2.6" fill="${INK}"/>`);
  out.push(`<circle cx="${n1(X(at.time))}" cy="${n1(Y(at.kWh))}" r="6.5" fill="${RED}" stroke="${CREAM}" stroke-width="2"/>`);
  return svg(w, h, 'Energy against running time', out, 'chart');
}

const WAGON = ['#8a2d20', '#244a73', '#1c5a3c', '#8a6a1c', '#5b3a6e', '#3f5560', '#7a3f15', '#4a4a3a'];
export function yardScene(s: YardState, caps: number[], head: number, goal: { siding: number; order: string[] }, w: number): string {
  const rows = caps.length;
  const maxCap = Math.max(...caps);
  const cell = Math.min(52, (w - 20 - 40) / (maxCap + head + 1.6));
  const rowH = 66, h = rows * rowH + 34;
  const left = 8;
  const neck = left + maxCap * cell + 14;
  const xh = neck + 46;
  const cy = 24 + rowH * ((rows - 1) / 2) + 12;
  const out: string[] = [];
  const wagon = (x: number, y: number, id: string): void => {
    const c = WAGON[(id.charCodeAt(0) - 65) % WAGON.length]!;
    out.push(`<rect x="${n1(x + 2)}" y="${n1(y - 25)}" width="${n1(cell - 4)}" height="20" rx="2" fill="${c}" stroke="${INK}"/>`, `<circle cx="${n1(x + cell * 0.28)}" cy="${n1(y - 3)}" r="3.2" fill="${INK}"/>`, `<circle cx="${n1(x + cell * 0.72)}" cy="${n1(y - 3)}" r="3.2" fill="${INK}"/>`,
      text(x + cell / 2, y - 10.5, id, 13, 'middle', '#fff6de', 'font-weight="700"'));
  };
  for (let i = 0; i < rows; i++) {
    const y = 24 + rowH * i + 12;
    const x0 = left + (maxCap - caps[i]!) * cell;
    out.push(line(x0, y, neck, y, INK, 3), line(x0, y - 10, x0, y + 4, INK, 4), path([{ x: neck, y }, { x: xh, y: cy }], INK, 3));
    out.push(text(x0 + 4, y + 16, `siding ${i + 1}, holds ${caps[i]}${i === goal.siding ? `: wanted ${goal.order.join(' ')}` : ''}`, 11, 'start', i === goal.siding ? RED : '#6b604a'));
    s.sidings[i]!.forEach((id, k) => wagon(x0 + k * cell, y, id));
  }
  out.push(line(xh, cy, w - 4, cy, INK, 3));
  // The cut: `head` lists from the engine outwards, so the last is nearest the points.
  s.head.forEach((id, k) => wagon(xh + 2 + (s.head.length - 1 - k) * cell, cy, id));
  const ex = Math.min(w - 8 - cell * 1.1, xh + 2 + s.head.length * cell);
  out.push(`<rect x="${n1(ex + 2)}" y="${n1(cy - 27)}" width="${n1(cell * 1.1 - 4)}" height="22" rx="3" fill="${GREEN}" stroke="${INK}"/>`, `<rect x="${n1(ex + cell * 0.62)}" y="${n1(cy - 37)}" width="${n1(cell * 0.36)}" height="12" fill="${GREEN}" stroke="${INK}"/>`,
    `<circle cx="${n1(ex + cell * 0.3)}" cy="${n1(cy - 3)}" r="4" fill="${INK}"/>`, `<circle cx="${n1(ex + cell * 0.8)}" cy="${n1(cy - 3)}" r="4" fill="${INK}"/>`);
  return svg(w, h, 'Shunting yard', out, 'chart');
}
