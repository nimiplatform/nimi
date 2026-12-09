import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const source = 'app-tools/lib/tunnel-reserved-paths.json';
const json = (await readFile(new URL(source, root), 'utf8')).replaceAll('\r\n', '\n');
const groups = Object.entries(JSON.parse(json));
const banner = `// Generated from ${source}.\n`;
const literals = (items) => items.map((item) => JSON.stringify(item)).join(', ');
const go = groups.map(([key, items]) => `var ${key} = [...]string{${literals(items)}}`).join('\n');
const rust = groups.map(([key, items]) => {
  const name = key.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase();
  return `pub(super) const ${name}: &[&str] = &[\n${items.map((item) => '    ' + JSON.stringify(item) + ',').join('\n')}\n];`;
}).join('\n');
const outputs = new Map([
  ['packages/app-shell/src/core/tunnel-reserved-paths.json', json],
  ['runtime/internal/tunnelpath/reserved_generated.go', `${banner}package tunnelpath\n\n${go}\n`],
  ['kit/shell/protected-local/src/windows_local_app/tunnel_reserved.rs', `${banner}${rust}\n`],
]);
for (const [relative, text] of outputs) {
  const file = fileURLToPath(new URL(relative, root));
  if (process.argv.includes('--check')) {
    const current = (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
    if (current !== text) throw new Error(`Regenerate ${relative} with pnpm generate:tunnel-reserved-paths`);
  } else {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
}
