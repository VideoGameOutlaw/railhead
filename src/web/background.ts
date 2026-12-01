/** Searches that can take seconds, run in a module worker so that the page stays responsive, or on the page where there are no workers. */
import { solveYard, type Shunted, type Yard } from '../res/shunt.js';
import { CheckModel, type Checked } from './state.js';

export interface Jobs {
  check: { in: { net: string; fault: string; engine: 'explicit' | 'symbolic' }; out: Checked };
  yard: { in: { yard: Yard; limit: number }; out: Shunted | undefined };
}
export type Kind = keyof Jobs;
const run: { [K in Kind]: (a: Jobs[K]['in']) => Jobs[K]['out'] } = {
  check: (a) => { const m = new CheckModel(a.net); m.plant(a.fault); return m.check(a.engine); },
  yard: (a) => solveYard(a.yard, a.limit),
};
export function perform<K extends Kind>(kind: K, a: Jobs[K]['in']): Jobs[K]['out'] { return run[kind](a); }

export interface Call { id: number; kind: Kind; args: Jobs[Kind]['in'] }
export interface Reply { id: number; value?: unknown; error?: string }
interface Wait { call: Call; done: (v: unknown) => void; failed: (e: Error) => void }
let worker: Worker | null | undefined, next = 0;
const waiting = new Map<number, Wait>();
// A short rest first, so that the page can show that it is searching.
const here = (w: Wait): void => { setTimeout(() => { try { w.done(perform(w.call.kind, w.call.args as never)); } catch (e) { w.failed(e as Error); } }, 20); };
function start(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Reply>) => {
      const q = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (e.data.error !== undefined) q?.failed(new Error(e.data.error)); else q?.done(e.data.value);
    };
    w.onerror = () => { worker = null; w.terminate(); for (const q of waiting.values()) here(q); waiting.clear(); };
    return w;
  } catch { return null; }
}
export function inBackground<K extends Kind>(kind: K, args: Jobs[K]['in']): Promise<Jobs[K]['out']> {
  if (worker === undefined) worker = start();
  return new Promise((done, failed) => {
    const w: Wait = { call: { id: next++, kind, args }, done: done as (v: unknown) => void, failed };
    if (!worker) { here(w); return; }
    waiting.set(w.call.id, w);
    worker.postMessage(w.call);
  });
}
