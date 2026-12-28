import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const webSrc = fileURLToPath(new URL('../src', import.meta.url));

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else if (/\.(?:ts|tsx|css)$/u.test(entry.name)) out.push(full);
  }
  return out.sort();
}

test('trusted account, explore, and shared modules stay decoupled from legacy landing and public pages', () => {
  const isolatedFiles = [
    ...collectFiles(path.join(webSrc, 'auth')),
    ...collectFiles(path.join(webSrc, 'explore')),
    ...collectFiles(path.join(webSrc, 'shared')),
    path.join(webSrc, 'account-router.tsx'),
    path.join(webSrc, 'account-main.tsx'),
    path.join(webSrc, 'account-foundation.css'),
  ];

  const violations: string[] = [];
  const forbiddenImport = /(?:from\s+|import\s*\(|@import\s+)['"]([^'"]+)['"]/gu;

  for (const file of isolatedFiles) {
    const text = fs.readFileSync(file, 'utf8');
    const relFile = path.relative(webSrc, file).replaceAll('\\', '/');
    for (const match of text.matchAll(forbiddenImport)) {
      const target = match[1]!;
      if (!target.startsWith('.')) continue;
      const resolved = path.relative(webSrc, path.resolve(path.dirname(file), target)).replaceAll('\\', '/');
      if (
        resolved.startsWith('landing/')
        || resolved.startsWith('pages/')
        || resolved === 'site-router.js'
        || resolved === 'site-router.tsx'
        || resolved === 'foundation.css'
        || resolved === 'site.css'
      ) {
        violations.push(`${relFile} -> ${target} (${resolved})`);
      }
    }
    if (relFile === 'account-foundation.css') {
      if (/@source\s+['"]\.\/\*\*/u.test(text) || /@source\s+['"]\.\/(?:landing|pages)/u.test(text)) {
        violations.push(`${relFile} scans legacy landing/pages Tailwind sources`);
      }
    }
  }

  assert.deepEqual(violations, []);
});
