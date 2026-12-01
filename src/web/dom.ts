/** Small DOM helpers shared by the views. */
export interface View { el: HTMLElement; draw: () => void; tick?: (seconds: number) => void }
export const h = (html: string): HTMLElement => { const d = document.createElement('div'); d.innerHTML = html; return d; };
export const $ = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => r.querySelector<T>(s)!;
/** Inner width available to a drawing inside a plate. */
export const inner = (plate: HTMLElement): number => {
  const cs = getComputedStyle(plate);
  const w = plate.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  return w > 40 ? w : Math.max(300, Math.min(1080, window.innerWidth - 44));
};
/** Replaces a drawing but keeps keyboard focus on the node that had it. */
const shown = new WeakMap<HTMLElement, string>();
export function paint(plate: HTMLElement, svg: string): void {
  if (shown.get(plate) === svg) return;
  shown.set(plate, svg);
  const a = document.activeElement;
  const key = a && plate.contains(a) ? (a.getAttribute('data-node') ?? a.getAttribute('data-train')) : null;
  plate.innerHTML = svg;
  if (key !== null) for (const n of plate.querySelectorAll<SVGElement>('.node')) if ((n.dataset.node ?? n.dataset.train) === key) n.focus({ preventScroll: true });
}
export function onNodes(plate: HTMLElement, f: (id: string) => void): void {
  const id = (e: Event): string | undefined => (e.target as Element).closest<SVGElement>('[data-node]')?.dataset.node;
  // Not `click`: the drawing may be replaced between press and release, and then no click arrives.
  let down: { id: string; x: number; y: number } | undefined;
  plate.addEventListener('pointerdown', (e) => { const i = id(e); down = i ? { id: i, x: e.clientX, y: e.clientY } : undefined; });
  plate.addEventListener('pointerup', (e) => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 12) f(down.id); down = undefined; });
  plate.addEventListener('pointercancel', () => { down = undefined; });
  plate.addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; const i = id(e); if (i) { e.preventDefault(); f(i); } });
}

