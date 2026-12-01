/**
 * Independent safety monitor. It knows the layout and what it sees (train bodies, points, signals), not the control
 * table or the interlocking state, and reports every breach.
 */
import { el, following, needs, sectionOf, signalAfter, travId, type Network, type Trav } from '../net/model.js';

export interface Seen {
  time: number;
  trains: { id: string; body: Trav[]; v: number; authority: boolean; limit: number }[];
  points: Map<string, boolean>; // true = reverse
  clear: Set<string>; // signals not at danger
}
export interface Breach { time: number; rule: string; text: string }

export class Monitor {
  readonly breaches: Breach[] = [];
  checks = 0;
  private last: Seen | undefined;
  constructor(private readonly net: Network) {}

  observe(s: Seen): void {
    const bad = (rule: string, text: string): void => { if (this.breaches.length < 200) this.breaches.push({ time: s.time, rule, text }); };
    const owner = new Map<string, string>();
    for (const t of s.trains) {
      const mine = new Set(t.body.map((b) => sectionOf(this.net, b.el)));
      for (const q of mine) {
        this.checks++;
        const o = owner.get(q);
        if (o) bad('separation', `${o} and ${t.id} are both in section ${q}`);
        owner.set(q, t.id);
      }
      // The body must lie along joined track with points set for it.
      for (let i = 0; i < t.body.length; i++) {
        const b = t.body[i]!;
        this.checks++;
        const n = needs(this.net, b);
        if (n && s.points.get(b.el) !== (n === 'R')) bad('points', `${t.id} is on ${travId(b)} but ${b.el} is not set for it`);
        if (i > 0 && !following(this.net, t.body[i - 1]!).some((f) => travId(f) === travId(b))) bad('continuity', `${t.id} jumped from ${travId(t.body[i - 1]!)} to ${travId(b)}`);
      }
      this.checks++;
      if (t.v > t.limit + 0.5) bad('speed', `${t.id} runs at ${(t.v * 3.6).toFixed(0)} km/h where ${(t.limit * 3.6).toFixed(0)} is allowed`);
      const p = this.last?.trains.find((q) => q.id === t.id);
      if (p && this.last) {
        const head = p.body[p.body.length - 1]!;
        const same = t.body.findIndex((b) => travId(b) === travId(head));
        // Every passage that the head has since left is checked for a signal at danger.
        for (let i = same; i >= 0 && i < t.body.length - 1; i++) {
          const sig = signalAfter(this.net, t.body[i]!);
          this.checks++;
          if (sig && !this.last.clear.has(sig.id) && !t.authority) bad('signal', `${t.id} passed ${sig.id} at danger`);
        }
      }
    }
    if (this.last) for (const [p, r] of s.points) {
      this.checks++;
      if (this.last.points.get(p) === r) continue;
      const sec = sectionOf(this.net, p);
      for (const q of [...this.last.trains, ...s.trains]) if (q.body.some((b) => sectionOf(this.net, b.el) === sec)) bad('moved', `${p} moved under ${q.id}`);
    }
    // A clear signal must lead over a vacant, aligned path to the next signal.
    for (const id of s.clear) {
      this.checks++;
      const g = this.net.signals.get(id)!;
      let t: Trav = g.dir === 'up' ? { el: g.track, from: 'a', to: 'b' } : { el: g.track, from: 'b', to: 'a' };
      for (let k = 0; k < 64; k++) {
        const nx = following(this.net, t);
        if (nx.length === 0) break;
        const n = nx.find((f) => { const q = needs(this.net, f); return !q || s.points.get(f.el) === (q === 'R'); });
        if (!n) { bad('path', `${id} is clear but the path is broken after ${travId(t)}`); break; }
        const o = owner.get(sectionOf(this.net, n.el));
        if (o && el(this.net, n.el)) { bad('path', `${id} is clear towards ${o} in ${n.el}`); break; }
        t = n;
        if (signalAfter(this.net, t)) break;
      }
    }
    this.last = s;
  }
}
