/** A very small document, enough to mount the views in Node: parsing, selectors used by the views, events. */
export class El {
  parent: El | undefined;
  children: El[] = [];
  texts: string[] = [];
  attrs = new Map<string, string>();
  listeners = new Map<string, ((e: unknown) => void)[]>();
  onclick: ((e?: unknown) => void) | undefined;
  onchange: ((e?: unknown) => void) | undefined;
  tabIndex = 0;
  clientWidth = 375;
  private val: string | undefined;
  constructor(readonly tag: string) {}
  get className(): string { return this.attrs.get('class') ?? ''; }
  set className(v: string) { this.attrs.set('class', v); }
  get disabled(): boolean { return this.attrs.has('disabled'); }
  set disabled(b: boolean) { if (b) this.attrs.set('disabled', ''); else this.attrs.delete('disabled'); }
  get checked(): boolean { return this.attrs.has('checked'); }
  set checked(b: boolean) { if (b) this.attrs.set('checked', ''); else this.attrs.delete('checked'); }
  get dataset(): Record<string, string> { return Object.fromEntries([...this.attrs].filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5), v])); }
  get value(): string {
    if (this.tag === 'select') {
      const o = this.all((e) => e.tag === 'option');
      const v = (e: El): string => e.attrs.get('value') ?? e.textContent;
      if (this.val !== undefined && o.some((e) => v(e) === this.val)) return this.val;
      const s = o.find((e) => e.attrs.has('selected')) ?? o[0];
      return s ? v(s) : '';
    }
    return this.val ?? this.attrs.get('value') ?? '';
  }
  set value(v: string) { this.val = v; }
  get textContent(): string { return this.texts.join('') + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.children = []; this.texts = [v]; }
  set innerHTML(html: string) { this.children = []; this.texts = []; parseInto(this, html); }
  setAttribute(k: string, v: string): void { this.attrs.set(k, v); }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  append(c: El): void { c.parent = this; this.children.push(c); }
  replaceChildren(...c: El[]): void { this.children = []; for (const x of c) this.append(x); }
  addEventListener(k: string, f: (e: unknown) => void): void { this.listeners.set(k, [...(this.listeners.get(k) ?? []), f]); }
  contains(e: El | null): boolean { for (let q: El | undefined = e ?? undefined; q; q = q.parent) if (q === this) return true; return false; }
  setPointerCapture(): void { /* nothing to capture */ }
  focus(): void { (globalThis as unknown as { document: { activeElement: El } }).document.activeElement = this; }
  fire(type: string, extra: Record<string, unknown> = {}): void {
    const e = { type, target: this, preventDefault() { /* none */ }, ...extra };
    for (let q: El | undefined = this; q; q = q.parent) {
      if (type === 'click') q.onclick?.(e);
      if (type === 'change') q.onchange?.(e);
      for (const f of q.listeners.get(type) ?? []) f(e);
    }
  }
  all(f: (e: El) => boolean): El[] { const out: El[] = []; const go = (e: El): void => { for (const c of e.children) { if (f(c)) out.push(c); go(c); } }; go(this); return out; }
  private matches(s: string): boolean {
    const m = /^([a-z]*)((?:#[\w-]+|\.[\w-]+|\[[^\]]+\])*)$/.exec(s);
    if (!m) throw new Error(`selector ${s}`);
    if (m[1] && m[1] !== this.tag) return false;
    for (const p of m[2]!.match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]/g) ?? []) {
      if (p[0] === '#' && this.attrs.get('id') !== p.slice(1)) return false;
      if (p[0] === '.' && !this.className.split(' ').includes(p.slice(1))) return false;
      if (p[0] === '[') { const [k, v] = p.slice(1, -1).split('=') as [string, string | undefined]; if (!this.attrs.has(k) || (v !== undefined && this.attrs.get(k) !== v.replace(/"/g, ''))) return false; }
    }
    return true;
  }
  querySelectorAll(s: string): El[] {
    const alts = s.split(/,(?![^[]*\])/);
    return alts.flatMap((a) => {
      const [x, y] = a.split('+').map((q) => q.trim()) as [string, string | undefined];
      if (y === undefined) return this.all((e) => e.matches(x));
      return this.all((e) => e.matches(x)).flatMap((e) => { const k = e.parent!.children; const n = k[k.indexOf(e) + 1]; return n && n.matches(y) ? [n] : []; });
    });
  }
  querySelector(s: string): El | null { return this.querySelectorAll(s)[0] ?? null; }
  closest(s: string): El | null { for (let q: El | undefined = this; q; q = q.parent) if (s.split(/,(?![^[]*\])/).some((a) => q!.matches(a.trim()))) return q; return null; }
}
const VOID = new Set(['input', 'br', 'meta', 'link']);
export function parseInto(root: El, html: string): void {
  const st = [root];
  const re = /<\/([\w-]+)>|<([\w-]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)|(<)/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const top = st[st.length - 1]!;
    if (m[6]) throw new Error(`bad markup near ${html.slice(m.index, m.index + 60)}`);
    if (m[1]) { if (top.tag !== m[1]) throw new Error(`</${m[1]}> closes <${top.tag}>`); st.pop(); continue; }
    if (m[5] !== undefined) { top.texts.push(m[5].replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&')); continue; }
    const e = new El(m[2]!);
    for (const a of m[3]!.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) e.attrs.set(a[1]!, a[2] ?? '');
    top.append(e);
    if (!m[4] && !VOID.has(e.tag)) st.push(e);
  }
  if (st.length !== 1) throw new Error(`<${st[st.length - 1]!.tag}> is never closed`);
}
