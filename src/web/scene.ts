/** Pure drawing code: every view is an SVG string built from data, so it can be tested without a browser. */
import { along, type Pt, type Schematic } from '../net/layout.js';
import { el, needs, type Network, type Trav } from '../net/model.js';

export const INK = '#1c1914', RED = '#a8261c', GREEN = '#1c5a3c', BRASS = '#c8962a', BLUE = '#244a73', PALE = '#b9ad90', CREAM = '#f8f1df';
export const n1 = (v: number): string => String(Math.round(v * 10) / 10);
export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export function svg(w: number, h: number, label: string, body: string[], cls = ''): string {
  return `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" width="${n1(w)}" height="${n1(h)}" viewBox="0 0 ${n1(w)} ${n1(h)}" role="group" aria-label="${esc(label)}">${body.join('')}</svg>`;
}
export const text = (x: number, y: number, s: string, size: number, anchor = 'middle', fill = INK, extra = ''): string =>
  `<text x="${n1(x)}" y="${n1(y)}" font-size="${size}" text-anchor="${anchor}" fill="${fill}" ${extra}>${esc(s)}</text>`;
export const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, w: number, extra = ''): string =>
  `<line x1="${n1(x1)}" y1="${n1(y1)}" x2="${n1(x2)}" y2="${n1(y2)}" stroke="${stroke}" stroke-width="${w}" ${extra}/>`;
export const path = (pts: Pt[], stroke: string, w: number, extra = ''): string =>
  `<polyline points="${pts.map((p) => `${n1(p.x)},${n1(p.y)}`).join(' ')}" fill="none" stroke="${stroke}" stroke-width="${w}" ${extra}/>`;

export interface PanelState {
  occupied: (section: string) => boolean;
  locked: (section: string) => boolean;
  overlap: (section: string) => boolean;
  reverse: (points: string) => boolean;
  moving?: (points: string) => boolean;
  lamp: (signal: string) => string; // red, yellow, double-yellow, green
  trains: { id: string; body: Trav[]; head: number; length: number }[]; // head: metres into the last passage
  picked?: string | undefined;
  exits?: Set<string>;
}
const LAMPS: Record<string, string[]> = { red: ['#d22c1f'], yellow: ['#e8ac1c'], 'double-yellow': ['#e8ac1c', '#e8ac1c'], green: ['#1f9a58'] };

/** The signal-box diagram. Signals and line ends carry data-node so that the page can make them work as buttons. */
export function panelScene(net: Network, s: Schematic, st: PanelState, width: number, buttons = true): { svg: string; width: number; height: number } {
  const m = 34;
  const sx = Math.max(26, Math.min(90, (width - 2 * m) / Math.max(1, s.width)));
  const sy = 62;
  const top = 44;
  const W = Math.max(width, s.width * sx + 2 * m), H = s.height * sy + top + 58;
  const off = (W - s.width * sx) / 2;
  const P = (p: Pt): Pt => ({ x: off + p.x * sx, y: top + p.y * sy });
  const legOf = (t: Trav): Pt[] => {
    const d = s.items.get(t.el)!;
    const l = d.legs.find((q) => (q.from === t.from && q.to === t.to) || (q.from === t.to && q.to === t.from))!;
    const pts = l.pts.map(P);
    return l.from === t.from ? pts : pts.slice().reverse();
  };
  const body: string[] = [];
  const under: string[] = [];
  for (const d of s.items.values()) {
    const e = el(net, d.id);
    const sec = e.section;
    const occ = st.occupied(sec), lock = st.locked(sec), ov = st.overlap(sec);
    for (const l of d.legs) {
      let pts = l.pts.map(P);
      const need = needs(net, { el: d.id, from: l.from, to: l.to });
      const lies = need === undefined || (need === 'R') === st.reverse(d.id);
      if (!lies) { const a = pts[0]!, b = pts[pts.length - 1]!; pts = [{ x: a.x + (b.x - a.x) * 0.42, y: a.y + (b.y - a.y) * 0.42 }, b]; }
      under.push(path(pts, INK, lies ? 8 : 4, 'stroke-linecap="butt"'));
      const color = occ && lies ? RED : lock && lies ? BRASS : ov && lies ? '#e7cf8a' : undefined;
      if (color) body.push(path(pts, color, occ ? 5 : 4, occ ? '' : 'stroke-dasharray="9 4"'));
      if (need && lies && st.moving?.(d.id)) body.push(path(pts, '#fff', 2, 'stroke-dasharray="2 5"'));
    }
    // Section joints.
    for (const l of d.legs) for (const q of [l.pts[0]!, l.pts[l.pts.length - 1]!]) { const p = P(q); under.push(line(p.x, p.y - 6, p.x, p.y + 6, CREAM, 2)); }
    if (d.kind === 'points') { const g = d.legs[0]!.pts.map(P), p = along(g, 0.8); body.push(text(p.x, g[0]!.y + 17, d.id, 9, 'middle', BLUE)); }
    else if (d.kind === 'track' && sx > 40) { const p = along(d.legs[0]!.pts.map(P), 0.5); body.push(text(p.x, p.y - 9, d.id, 9, 'middle', '#6b604a')); }
  }
  for (const p of net.platforms.values()) {
    const q = along(s.items.get(p.track)!.legs[0]!.pts.map(P), 0.5);
    const w = Math.min(58, sx * 1.4);
    body.push(`<rect x="${n1(q.x - w / 2)}" y="${n1(q.y + 9)}" width="${n1(w)}" height="6" fill="#c9b98c" stroke="${INK}" stroke-width="0.8"/>`);
    const first = [...net.platforms.values()].filter((z) => z.station === p.station);
    if (first[0] === p) {
      const low = first.reduce((a, b) => (s.items.get(a.track)!.legs[0]!.pts[0]!.y >= s.items.get(b.track)!.legs[0]!.pts[0]!.y ? a : b));
      const c = along(s.items.get(low.track)!.legs[0]!.pts.map(P), 0.5);
      body.push(text(c.x, c.y + 47, p.station.toUpperCase(), 11, 'middle', GREEN, 'letter-spacing="1" font-weight="700"'));
    }
  }
  const plates: { x: number; y: number; w: number }[] = [];
  for (const t of st.trains) {
    if (t.body.length === 0) continue;
    let left = t.length;
    const pts: Pt[] = [];
    for (let i = t.body.length - 1; i >= 0 && left > 0; i--) {
      const b = t.body[i]!;
      const L = el(net, b.el).length;
      const hi = i === t.body.length - 1 ? Math.min(L, t.head) : L;
      const lo = Math.max(0, hi - left);
      const g = legOf(b);
      if (pts.length === 0) pts.push(along(g, hi / L));
      pts.push(along(g, lo / L));
      left -= hi - lo;
    }
    body.push(path(pts, '#5f120b', 10, 'stroke-linecap="round"'));
    const h = pts[0]!;
    const w = 8 + t.id.length * 7;
    const x = Math.max(w / 2 + 2, Math.min(W - w / 2 - 2, h.x));
    let y = h.y - 31;
    while (plates.some((q) => Math.abs(q.x - x) < (q.w + w) / 2 && Math.abs(q.y - y) < 15)) y += 46;
    plates.push({ x, y, w });
    body.push(`<rect x="${n1(x - w / 2)}" y="${n1(y)}" width="${n1(w)}" height="15" rx="2" fill="${INK}"/>`, text(x, y + 11, t.id, 11, 'middle', '#fff6de', 'font-weight="700"'));
  }
  for (const g of net.signals.values()) {
    const pts = s.items.get(g.track)!.legs[0]!.pts.map(P);
    const a = along(pts, g.dir === 'up' ? 1 : 0);
    const right = (g.dir === 'up') !== s.flipped.has(g.track);
    const dx = right ? -9 : 9, side = right ? 1 : -1;
    const x = a.x + dx, y = a.y, hy = y + side * 17;
    const lamps = LAMPS[st.lamp(g.id)] ?? LAMPS.red!;
    const pick = st.picked === g.id, exit = st.exits?.has(g.id);
    const parts = [line(x, y + side * 4, x, hy, INK, 1.6), line(x, hy, x + (right ? 7 : -7), hy, INK, 1.6)];
    lamps.forEach((c, k) => parts.push(`<circle cx="${n1(x + (right ? 10 : -10) * (k + 1) + (right ? -3 : 3))}" cy="${n1(hy)}" r="5" fill="${c}" stroke="${INK}" stroke-width="1.2"/>`));
    parts.push(text(x + (right ? 4 : -4), hy + (side > 0 ? 17 : -10), g.id, 9, 'middle', pick ? RED : INK, pick || exit ? 'font-weight="700"' : ''));
    if (pick || exit) parts.push(`<circle cx="${n1(x + (right ? 5 : -5))}" cy="${n1(hy)}" r="13" fill="none" stroke="${pick ? RED : BLUE}" stroke-width="2" stroke-dasharray="${pick ? '0' : '3 3'}"/>`);
    parts.push(`<circle cx="${n1(x + (right ? 5 : -5))}" cy="${n1(hy)}" r="15" fill="#fff" fill-opacity="0"/>`);
    body.push(buttons ? `<g class="node" data-node="${esc(g.id)}" tabindex="0" role="button" aria-label="Signal ${esc(g.id)}, ${st.lamp(g.id)}${pick ? ', chosen as entrance' : exit ? ', possible exit' : ''}">${parts.join('')}</g>` : parts.join(''));
  }
  for (const b of net.boundaries.values()) {
    const d = s.items.get(b.el)!;
    const leg = d.legs.find((l) => l.from === b.port || l.to === b.port)!;
    const p = P(leg.from === b.port ? leg.pts[0]! : leg.pts[leg.pts.length - 1]!);
    const atLeft = p.x < W / 2;
    if (b.kind === 'buffer') { body.push(line(p.x, p.y - 8, p.x, p.y + 8, INK, 4)); continue; }
    const exit = st.exits?.has(b.id);
    const q = [line(p.x, p.y - 9, p.x, p.y + 9, exit ? BLUE : INK, exit ? 4 : 2), text(atLeft ? 4 : W - 4, p.y + 32, b.id, 10, atLeft ? 'start' : 'end', exit ? BLUE : INK, 'font-style="italic"'), `<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="15" fill="#fff" fill-opacity="0"/>`];
    body.push(buttons ? `<g class="node" data-node="${esc(b.id)}" tabindex="0" role="button" aria-label="Line end ${esc(b.id)}${exit ? ', possible exit' : ''}">${q.join('')}</g>` : q.join(''));
  }
  return { svg: svg(W, H, `Signal-box diagram of ${net.name}`, [...under, ...body], 'diagram'), width: W, height: H };
}

/** Axes shared by the charts. */
export function frame(w: number, h: number, l: number, r: number, t: number, b: number): string {
  return `<rect x="${l}" y="${t}" width="${n1(w - l - r)}" height="${n1(h - t - b)}" fill="#fffaf0" stroke="${INK}" stroke-width="1"/>`;
}
export function ticks(lo: number, hi: number, want: number): number[] {
  const raw = (hi - lo) / Math.max(1, want);
  const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const st = [1, 2, 5, 10].map((k) => k * mag).find((k) => k >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / st - 1e-9) * st; v <= hi + 1e-9; v += st) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
export function timeTicks(lo: number, hi: number, want: number): number[] {
  const raw = (hi - lo) / Math.max(1, want);
  const st = [30, 60, 120, 300, 600, 900, 1800, 3600].find((k) => k >= raw) ?? 7200;
  const out: number[] = [];
  for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) out.push(v);
  return out;
}
export const hm = (t: number): string => `${String(Math.floor(t / 3600) % 24).padStart(2, '0')}.${String(Math.floor(t / 60) % 60).padStart(2, '0')}`;
