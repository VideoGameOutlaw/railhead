/** Boolean expressions over named variables, and the transition systems built from them. */
export type Expr =
  | { k: 'c'; v: boolean } | { k: 'v'; n: string } | { k: 'not'; x: Expr }
  | { k: 'and'; xs: Expr[] } | { k: 'or'; xs: Expr[] };

export const T: Expr = { k: 'c', v: true };
export const F: Expr = { k: 'c', v: false };
export const V = (n: string): Expr => ({ k: 'v', n });
export function not(x: Expr): Expr {
  if (x.k === 'c') return x.v ? F : T;
  if (x.k === 'not') return x.x;
  return { k: 'not', x };
}
export function and(...xs: Expr[]): Expr {
  const o: Expr[] = [];
  for (const x of xs) {
    if (x.k === 'c') { if (!x.v) return F; continue; }
    if (x.k === 'and') o.push(...x.xs); else o.push(x);
  }
  return o.length === 0 ? T : o.length === 1 ? o[0]! : { k: 'and', xs: o };
}
export function or(...xs: Expr[]): Expr {
  const o: Expr[] = [];
  for (const x of xs) {
    if (x.k === 'c') { if (x.v) return T; continue; }
    if (x.k === 'or') o.push(...x.xs); else o.push(x);
  }
  return o.length === 0 ? F : o.length === 1 ? o[0]! : { k: 'or', xs: o };
}
export function subst(x: Expr, f: (n: string) => Expr | undefined): Expr {
  switch (x.k) {
    case 'c': return x;
    case 'v': return f(x.n) ?? x;
    case 'not': return not(subst(x.x, f));
    case 'and': return and(...x.xs.map((y) => subst(y, f)));
    case 'or': return or(...x.xs.map((y) => subst(y, f)));
  }
}
export function evaluate(x: Expr, get: (n: string) => boolean): boolean {
  switch (x.k) {
    case 'c': return x.v;
    case 'v': return get(x.n);
    case 'not': return !evaluate(x.x, get);
    case 'and': return x.xs.every((y) => evaluate(y, get));
    case 'or': return x.xs.some((y) => evaluate(y, get));
  }
}

/** A guarded command; every effect is a constant assignment. */
export interface Event { name: string; guard: Expr; set: [string, boolean][] }
export interface System {
  vars: string[];
  init: Set<string>; // variables true at the start
  events: Event[];
  labels: Map<string, Expr>; // named state predicates
}
