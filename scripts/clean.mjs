import { rmSync } from 'node:fs';
for (const d of process.argv.slice(2)) rmSync(new URL('../' + d, import.meta.url), { recursive: true, force: true });
