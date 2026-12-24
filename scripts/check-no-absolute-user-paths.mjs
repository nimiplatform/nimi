#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

const BANNED_PATTERNS = [
  /\/Users\/[^/\s]+\/[^\s"`']+/g,
  /\/home\/[^/\s]+\/[^\s"`']+/g,
  /[A-Za-z]:\\{1,2}Users\\{1,2}[^\s"`']+/g,
];

async function collectTargets() {
  // Include untracked guides before staging, but keep local reports, caches and
  // installed dependencies out of the repository check.
  const files = execFileSync('git', [
    'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    '*.md', '*.mdx', '.cursorrules', '.nimi/spec', '.nimi/methodology', 'examples',
  ], { cwd: repoRoot, encoding: 'utf8' });
  const targets = [];
  for (const relative of files.split('\0')) {
    if (relative !== '.cursorrules' && !/\.(?:mdx?|css|ya?ml)$/iu.test(relative)) continue;
    const file = path.join(repoRoot, relative);
    try {
      if ((await fs.lstat(file)).isFile()) targets.push(file);
    } catch (error) {
      // An unstaged deletion still appears in the Git index.
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return targets;
}

function toLineCol(content, index) {
  const prefix = content.slice(0, index);
  const lines = prefix.split('\n');
  return { line: lines.length, col: lines[lines.length - 1].length + 1 };
}

async function main() {
  const files = await collectTargets();
  const violations = [];

  for (const file of files) {
    const content = await fs.readFile(file, 'utf8');
    for (const pattern of BANNED_PATTERNS) {
      for (const match of content.matchAll(pattern)) {
        const value = String(match[0] || '');
        const index = match.index ?? -1;
        if (index < 0) continue;
        const { line, col } = toLineCol(content, index);
        violations.push({
          file: path.relative(repoRoot, file).replace(/\\/g, '/'),
          line,
          col,
          value,
        });
      }
    }
  }

  if (violations.length > 0) {
    process.stderr.write('Absolute user-home paths are forbidden:\n');
    for (const violation of violations) {
      process.stderr.write(
        `  - ${violation.file}:${violation.line}:${violation.col} -> ${violation.value}\n`,
      );
    }
    process.exit(1);
  }

  process.stdout.write(`Absolute user-home path check passed (${files.length} file(s) scanned)\n`);
}

main().catch((error) => {
  process.stderr.write(`check-no-absolute-user-paths failed: ${String(error)}\n`);
  process.exit(1);
});
