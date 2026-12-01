/** A small branching-time logic: !, &, |, ->, EX AX EF AF EG AG, E[p U q], A[p U q]. */
export type Ctl =
  | { k: 'true' } | { k: 'atom'; n: string } | { k: 'not'; x: Ctl } | { k: 'and' | 'or'; x: Ctl; y: Ctl }
  | { k: 'EX'; x: Ctl } | { k: 'EG'; x: Ctl } | { k: 'EU'; x: Ctl; y: Ctl };

const tt: Ctl = { k: 'true' };
const neg = (x: Ctl): Ctl => (x.k === 'not' ? x.x : { k: 'not', x });
const EF = (x: Ctl): Ctl => ({ k: 'EU', x: tt, y: x });
const AF = (x: Ctl): Ctl => neg({ k: 'EG', x: neg(x) });

export function parseCtl(text: string): Ctl {
  const toks = text.match(/->|[()[\]!&|]|[A-Za-z_][A-Za-z0-9_.-]*/g) ?? [];
  if (toks.join('') !== text.replace(/\s+/g, '')) throw new Error(`property: cannot read "${text}"`);
  let i = 0;
  const eat = (t: string): void => { if (toks[i] !== t) throw new Error(`property: expected "${t}" but found "${toks[i] ?? 'the end'}"`); i++; };
  const imp = (): Ctl => {
    const l = disj();
    if (toks[i] !== '->') return l;
    i++;
    return { k: 'or', x: neg(l), y: imp() };
  };
  const disj = (): Ctl => { let l = conj(); while (toks[i] === '|') { i++; l = { k: 'or', x: l, y: conj() }; } return l; };
  const conj = (): Ctl => { let l = un(); while (toks[i] === '&') { i++; l = { k: 'and', x: l, y: un() }; } return l; };
  const un = (): Ctl => {
    const t = toks[i];
    if (t === undefined) throw new Error('property: unexpected end');
    i++;
    switch (t) {
      case '!': return neg(un());
      case '(': { const x = imp(); eat(')'); return x; }
      case 'EX': return { k: 'EX', x: un() };
      case 'AX': return neg({ k: 'EX', x: neg(un()) });
      case 'EF': return EF(un());
      case 'AG': return neg(EF(neg(un())));
      case 'EG': return { k: 'EG', x: un() };
      case 'AF': return AF(un());
      case 'E': case 'A': {
        eat('['); const p = imp(); eat('U'); const q = imp(); eat(']');
        if (t === 'E') return { k: 'EU', x: p, y: q };
        // A[p U q] = !(E[!q U (!p & !q)] | EG !q)
        return neg({ k: 'or', x: { k: 'EU', x: neg(q), y: { k: 'and', x: neg(p), y: neg(q) } }, y: { k: 'EG', x: neg(q) } });
      }
      case 'true': return tt;
      case 'false': return neg(tt);
      default:
        if (!/^[A-Za-z_]/.test(t) || t === 'U') throw new Error(`property: unexpected "${t}"`);
        return { k: 'atom', n: t };
    }
  };
  const r = imp();
  if (i !== toks.length) throw new Error(`property: unexpected "${toks[i]}"`);
  return r;
}

/** If the formula is AG of a purely propositional p, returns !p; used for the early-exit searches. */
export function invariantViolation(f: Ctl): Ctl | undefined {
  if (f.k === 'not' && f.x.k === 'EU' && f.x.x.k === 'true' && propositional(f.x.y)) return f.x.y;
  return undefined;
}
export function propositional(f: Ctl): boolean {
  switch (f.k) {
    case 'true': case 'atom': return true;
    case 'not': return propositional(f.x);
    case 'and': case 'or': return propositional(f.x) && propositional(f.y);
    default: return false;
  }
}
export function atoms(f: Ctl, out = new Set<string>()): Set<string> {
  if (f.k === 'atom') out.add(f.n);
  if ('x' in f) atoms(f.x, out);
  if ('y' in f) atoms(f.y, out);
  return out;
}
