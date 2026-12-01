// Copies the compiled modules the page needs, and the page itself, into site/.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const from = join(root, 'build/src'), to = join(root, 'site');
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
// Follow the static imports from the entry module, so nothing else is shipped.
const seen = new Set();
const visit = (f) => {
  if (seen.has(f)) return;
  seen.add(f);
  const text = readFileSync(join(from, f), 'utf8');
  if (/from '(node:|[^./])/.test(text)) throw new Error(`${f} imports a package`);
  for (const m of text.matchAll(/from '(\.[^']+)'/g)) visit(normalize(join(dirname(f), m[1])));
};
visit('web/main.js');
visit('web/worker.js');
let bytes = 0;
for (const f of seen) {
  mkdirSync(dirname(join(to, 'js', f)), { recursive: true });
  const text = readFileSync(join(from, f), 'utf8').replace(/^\/\/# sourceMappingURL.*$/m, '');
  writeFileSync(join(to, 'js', f), text);
  bytes += text.length;
}
for (const f of readdirSync(join(root, 'web'))) if (statSync(join(root, 'web', f)).isFile()) cpSync(join(root, 'web', f), join(to, f));
// Every local reference in the page must exist.
const html = readFileSync(join(to, 'index.html'), 'utf8');
for (const m of html.matchAll(/(?:src|href)="([^":#]+)"/g)) statSync(join(to, m[1]));
console.log(`site: ${seen.size} modules, ${(bytes / 1024).toFixed(0)} KiB of script`);
