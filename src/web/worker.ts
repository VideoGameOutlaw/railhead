/** Worker shell around `perform`. */
import { perform, type Call, type Reply } from './background.js';

const scope = globalThis as unknown as { onmessage: (e: { data: Call }) => void; postMessage(r: Reply): void };
scope.onmessage = (e) => {
  const { id, kind, args } = e.data;
  try { scope.postMessage({ id, value: perform(kind, args as never) }); } catch (err) { scope.postMessage({ id, error: (err as Error).message }); }
};
