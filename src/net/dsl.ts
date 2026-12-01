/**
 * Text form of a network, one statement per line.
 *   network Fennick Vale
 *   track W1 length 800 speed 100 gradient 0:4,300:-2 radius 900 section TC1
 *   points P1 length 40 speed 40
 *   crossing X1 length 30
 *   chain W1 P1:s>n D1 P2:n>s E1        join consecutive elements
 *   join P1.r L1.a
 *   signal S1 on W1 up aspects 4 overlap 180
 *   platform F1 on D1 station Fennick
 *   boundary W1.a West        buffer B1.b
 *   block Line token W2 W3
 */
import { emptyNetwork, el, exits, PORTS, type Grade, type Kind, type Network, type Port } from './model.js';

export interface Diagnostic { line: number; severity: 'error' | 'warning'; message: string }
export interface ParseResult { net: Network; diagnostics: Diagnostic[] }

const ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

export function parse(text: string): ParseResult {
  const net = emptyNetwork();
  const diagnostics: Diagnostic[] = [];
  const later: { line: number; run: () => void }[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/#.*$/, '').trim();
    if (line === '') continue;
    const w = line.split(/\s+/);
    try { statement(net, w, (run) => later.push({ line: i + 1, run })); }
    catch (e) { diagnostics.push({ line: i + 1, severity: 'error', message: (e as Error).message }); }
  }
  for (const l of later) {
    try { l.run(); } catch (e) { diagnostics.push({ line: l.line, severity: 'error', message: (e as Error).message }); }
  }
  diagnostics.sort((a, b) => a.line - b.line);
  return { net, diagnostics };
}

/** Parse, and throw on the first error. */
export function parseStrict(text: string): Network {
  const r = parse(text);
  const e = r.diagnostics.find((d) => d.severity === 'error');
  if (e) throw new Error(`line ${e.line}: ${e.message}`);
  return r.net;
}

function ident(s: string | undefined, what: string): string {
  if (!s || !ID.test(s)) throw new Error(`${what}: expected a name, got ${s === undefined ? 'nothing' : `"${s}"`}`);
  return s;
}
function num(s: string | undefined, what: string, lo: number, hi: number): number {
  if (s === undefined || !/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`${what}: expected a number, got ${s === undefined ? 'nothing' : `"${s}"`}`);
  const v = Number(s);
  if (v < lo || v > hi) throw new Error(`${what}: ${v} is outside ${lo}..${hi}`);
  return v;
}
function options(w: string[], allowed: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (let i = 0; i < w.length; i += 2) {
    const k = w[i]!;
    if (!allowed.includes(k)) throw new Error(`unknown option "${k}"`);
    if (m.has(k)) throw new Error(`option "${k}" given twice`);
    const v = w[i + 1];
    if (v === undefined) throw new Error(`option "${k}" needs a value`);
    m.set(k, v);
  }
  return m;
}
function grades(s: string, length: number): Grade[] {
  const out: Grade[] = [];
  for (const part of s.split(',')) {
    const m = part.split(':');
    const at = m.length === 2 ? num(m[0], 'gradient position', 0, length) : 0;
    out.push({ at, permille: num(m.length === 2 ? m[1] : m[0], 'gradient', -60, 60) });
  }
  for (let i = 1; i < out.length; i++) if (out[i]!.at <= out[i - 1]!.at) throw new Error('gradient positions must increase');
  if (out[0]!.at !== 0) out.unshift({ at: 0, permille: 0 });
  return out;
}

function statement(net: Network, w: string[], defer: (f: () => void) => void): void {
  const kw = w[0]!;
  switch (kw) {
    case 'network': {
      if (w.length < 2) throw new Error('network: expected a name');
      net.name = w.slice(1).join(' ');
      return;
    }
    case 'track': case 'points': case 'crossing': {
      const id = ident(w[1], kw);
      if (net.elements.has(id)) throw new Error(`element ${id} is declared twice`);
      const o = options(w.slice(2), ['length', 'speed', 'gradient', 'radius', 'section']);
      const length = o.has('length') ? num(o.get('length'), 'length', 1, 100000) : kw === 'track' ? 500 : 40;
      const kind = kw as Kind;
      net.elements.set(id, {
        id, kind, length,
        speed: o.has('speed') ? num(o.get('speed'), 'speed', 5, 400) : kw === 'track' ? 100 : 40,
        grades: o.has('gradient') ? grades(o.get('gradient')!, length) : [{ at: 0, permille: 0 }],
        radius: o.has('radius') ? num(o.get('radius'), 'radius', 60, 1e6) : 0,
        section: o.has('section') ? ident(o.get('section'), 'section') : id,
      });
      return;
    }
    case 'chain': {
      if (w.length < 3) throw new Error('chain: expected at least two elements');
      defer(() => {
        const hops = w.slice(1).map((s) => hop(net, s));
        hops.forEach((h, i) => {
          if (i > 0 && h.from === undefined) throw new Error(`chain: ${h.el} needs an entry port here`);
          if (i < hops.length - 1 && h.to === undefined) throw new Error(`chain: ${h.el} needs an exit port here`);
        });
        for (let i = 1; i < hops.length; i++) join(net, `${hops[i - 1]!.el}.${hops[i - 1]!.to}`, `${hops[i]!.el}.${hops[i]!.from}`);
      });
      return;
    }
    case 'join': {
      if (w.length !== 3) throw new Error('join: expected two ports');
      defer(() => join(net, w[1]!, w[2]!));
      return;
    }
    case 'signal': {
      const id = ident(w[1], 'signal');
      if (w[2] !== 'on') throw new Error('signal: expected "on"');
      const track = ident(w[3], 'signal');
      const dir = w[4];
      if (dir !== 'up' && dir !== 'down') throw new Error('signal: direction must be up or down');
      const o = options(w.slice(5), ['kind', 'aspects', 'overlap']);
      const kind = o.get('kind') ?? 'main';
      if (kind !== 'main' && kind !== 'shunt') throw new Error('signal: kind must be main or shunt');
      const aspects = o.has('aspects') ? num(o.get('aspects'), 'aspects', 2, 4) : 3;
      if (![2, 3, 4].includes(aspects)) throw new Error('signal: aspects must be 2, 3 or 4');
      const overlap = o.has('overlap') ? num(o.get('overlap'), 'overlap', 0, 2000) : 0;
      if (net.signals.has(id)) throw new Error(`signal ${id} is declared twice`);
      net.signals.set(id, { id, track, dir, kind, aspects: aspects as 2 | 3 | 4, overlap });
      return;
    }
    case 'platform': {
      const id = ident(w[1], 'platform');
      if (w[2] !== 'on') throw new Error('platform: expected "on"');
      const o = options(w.slice(4), ['station']);
      if (net.platforms.has(id)) throw new Error(`platform ${id} is declared twice`);
      net.platforms.set(id, { id, track: ident(w[3], 'platform'), station: ident(o.get('station') ?? id, 'station') });
      return;
    }
    case 'boundary': case 'buffer': {
      const p = port(w[1]);
      const key = `${p.el}.${p.port}`;
      if (net.boundaries.has(key)) throw new Error(`${key} is already an end`);
      if (w.length > 3) throw new Error(`${kw}: too many words`);
      net.boundaries.set(key, { id: w[2] ? ident(w[2], kw) : p.el, el: p.el, port: p.port, kind: kw });
      return;
    }
    case 'block': {
      const id = ident(w[1], 'block');
      const kind = w[2];
      if (kind !== 'token' && kind !== 'direction') throw new Error('block: kind must be token or direction');
      if (w.length < 4) throw new Error('block: expected sections');
      if (net.blocks.has(id)) throw new Error(`block ${id} is declared twice`);
      net.blocks.set(id, { id, kind, sections: w.slice(3).map((s) => ident(s, 'block')) });
      return;
    }
    default: throw new Error(`unknown statement "${kw}"`);
  }
}

function port(s: string | undefined): { el: string; port: Port } {
  const m = /^([A-Za-z][A-Za-z0-9_-]*)\.([absnrcd])$/.exec(s ?? '');
  if (!m) throw new Error(`expected element.port, got ${s === undefined ? 'nothing' : `"${s}"`}`);
  return { el: m[1]!, port: m[2] as Port };
}
function hop(net: Network, s: string): { el: string; from?: Port; to?: Port } {
  const [id, spec] = s.split(':') as [string, string | undefined];
  const e = el(net, id);
  if (spec === undefined) {
    if (e.kind === 'track') return { el: id, from: 'a', to: 'b' };
    throw new Error(`chain: ${id} needs ports, as in ${id}:${e.kind === 'points' ? 's>n' : 'a>b'}`);
  }
  const m = /^([absnrcd]?)>([absnrcd]?)$/.exec(spec);
  if (!m) throw new Error(`chain: cannot read ports "${spec}"`);
  const from = (m[1] || undefined) as Port | undefined;
  const to = (m[2] || undefined) as Port | undefined;
  for (const p of [from, to]) if (p && !PORTS[e.kind].includes(p)) throw new Error(`${e.kind} ${id} has no port ${p}`);
  if (from && to && !exits(e.kind, from).includes(to)) throw new Error(`no way over ${id} from ${from} to ${to}`);
  return { el: id, from, to };
}
function join(net: Network, x: string, y: string): void {
  for (const s of [x, y]) {
    const p = port(s);
    const e = el(net, p.el);
    if (!PORTS[e.kind].includes(p.port)) throw new Error(`${e.kind} ${p.el} has no port ${p.port}`);
  }
  if (x === y) throw new Error(`${x} cannot join itself`);
  for (const s of [x, y]) {
    const old = net.links.get(s);
    if (old !== undefined && old !== (s === x ? y : x)) throw new Error(`${s} is already joined to ${old}`);
  }
  net.links.set(x, y);
  net.links.set(y, x);
}

export function serialize(net: Network): string {
  const out: string[] = [`network ${net.name}`];
  for (const e of net.elements.values()) {
    let s = `${e.kind} ${e.id} length ${e.length} speed ${e.speed}`;
    if (e.grades.length > 1 || e.grades[0]!.permille !== 0) s += ` gradient ${e.grades.map((g) => `${g.at}:${g.permille}`).join(',')}`;
    if (e.radius > 0) s += ` radius ${e.radius}`;
    if (e.section !== e.id) s += ` section ${e.section}`;
    out.push(s);
  }
  for (const [a, b] of net.links) if (a < b) out.push(`join ${a} ${b}`);
  for (const s of net.signals.values()) out.push(`signal ${s.id} on ${s.track} ${s.dir} kind ${s.kind} aspects ${s.aspects} overlap ${s.overlap}`);
  for (const p of net.platforms.values()) out.push(`platform ${p.id} on ${p.track} station ${p.station}`);
  for (const b of net.boundaries.values()) out.push(`${b.kind} ${b.el}.${b.port} ${b.id}`);
  for (const b of net.blocks.values()) out.push(`block ${b.id} ${b.kind} ${b.sections.join(' ')}`);
  return out.join('\n') + '\n';
}

/** Structural checks that the grammar cannot express. */
export function validate(net: Network): Diagnostic[] {
  const out: Diagnostic[] = [];
  const err = (message: string): void => { out.push({ line: 0, severity: 'error', message }); };
  const warn = (message: string): void => { out.push({ line: 0, severity: 'warning', message }); };
  if (net.elements.size === 0) err('the network has no elements');
  for (const e of net.elements.values())
    for (const p of PORTS[e.kind]) {
      const k = `${e.id}.${p}`;
      const linked = net.links.has(k);
      const end = net.boundaries.get(k);
      if (!linked && !end) err(`${k} is open: join it, or declare it a boundary or buffer`);
      if (linked && end) err(`${k} is joined but also declared an end`);
    }
  for (const b of net.boundaries.values()) {
    const e = net.elements.get(b.el);
    if (!e) err(`end ${b.id}: unknown element ${b.el}`);
    else if (!PORTS[e.kind].includes(b.port)) err(`end ${b.id}: ${b.el} has no port ${b.port}`);
    else if (b.kind === 'boundary' && e.kind !== 'track') err(`boundary ${b.id} must be on plain track`);
  }
  const seen = new Map<string, string>();
  for (const s of net.signals.values()) {
    const e = net.elements.get(s.track);
    if (!e) { err(`signal ${s.id}: unknown track ${s.track}`); continue; }
    if (e.kind !== 'track') err(`signal ${s.id} must stand on plain track, not on ${e.kind} ${s.track}`);
    const k = `${s.track} ${s.dir} ${s.kind}`;
    if (seen.has(k)) err(`signals ${seen.get(k)} and ${s.id} stand at the same place`);
    seen.set(k, s.id);
  }
  for (const p of net.platforms.values()) {
    const e = net.elements.get(p.track);
    if (!e) err(`platform ${p.id}: unknown track ${p.track}`);
    else if (e.kind !== 'track') err(`platform ${p.id} must be on plain track`);
  }
  const secs = new Map<string, string[]>();
  for (const e of net.elements.values()) secs.set(e.section, [...(secs.get(e.section) ?? []), e.id]);
  for (const b of net.blocks.values()) for (const s of b.sections) if (!secs.has(s)) err(`block ${b.id}: unknown section ${s}`);
  for (const [s, ids] of secs) {
    if (ids.length < 2) continue;
    if (ids.some((i) => net.elements.get(i)!.kind === 'points')) err(`section ${s}: points need a section of their own`);
    const got = new Set([ids[0]!]);
    for (let again = true; again;) {
      again = false;
      for (const i of ids) if (!got.has(i))
        for (const p of PORTS[net.elements.get(i)!.kind]) {
          const l = net.links.get(`${i}.${p}`);
          if (l && got.has(l.slice(0, l.lastIndexOf('.')))) { got.add(i); again = true; break; }
        }
    }
    if (got.size !== ids.length) err(`section ${s} is in separate pieces`);
    for (const sg of net.signals.values()) if (ids.includes(sg.track)) {
      const l = net.links.get(`${sg.track}.${sg.dir === 'up' ? 'b' : 'a'}`);
      if (l && ids.includes(l.slice(0, l.lastIndexOf('.')))) err(`signal ${sg.id} stands inside section ${s}, not at its end`);
    }
  }
  // Reachability over links.
  const ids = [...net.elements.keys()];
  if (ids.length > 0) {
    const got = new Set([ids[0]!]);
    const st = [ids[0]!];
    while (st.length) {
      const i = st.pop()!;
      for (const p of PORTS[net.elements.get(i)!.kind]) {
        const l = net.links.get(`${i}.${p}`);
        const j = l?.slice(0, l.lastIndexOf('.'));
        if (j && !got.has(j)) { got.add(j); st.push(j); }
      }
    }
    if (got.size !== ids.length) warn(`the network is in pieces: ${ids.filter((i) => !got.has(i)).slice(0, 5).join(', ')} cannot be reached from ${ids[0]}`);
  }
  if (net.signals.size === 0) warn('there are no signals, so no routes');
  return out;
}

export function compile(text: string): ParseResult {
  const r = parse(text);
  if (!r.diagnostics.some((d) => d.severity === 'error')) r.diagnostics.push(...validate(r.net));
  return r;
}
