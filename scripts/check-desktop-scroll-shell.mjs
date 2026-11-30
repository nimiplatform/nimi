#!/usr/bin/env node

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const rendererRoot = path.join(repoRoot, 'apps/desktop/src/shell/renderer');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.css']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const ALLOWLIST_FILES = new Set([
  'apps/desktop/src/shell/renderer/system-entry/system-entry.css',
]);

const BANNED_SCRIPT_PATTERNS = [
  {
    label: 'legacy app-scroll-shell class',
    regex: /\bapp-scroll-shell\b/g,
  },
  {
    label: 'raw overflow-y-auto class',
    regex: /\boverflow-y-auto\b/g,
  },
  {
    label: 'raw overflow-auto class',
    regex: /\boverflow-auto\b/g,
  },
  {
    label: "inline overflowY: 'auto' style",
    regex: /\boverflowY\s*:\s*['"]auto['"]/g,
  },
  {
    label: "inline overflow: 'auto' style",
    regex: /\boverflow\s*:\s*['"]auto['"]/g,
  },
];

const BANNED_CSS_PATTERNS = [
  {
    label: 'raw CSS overflow-y: auto',
    regex: /\boverflow-y\s*:\s*auto\b/gi,
  },
  {
    label: 'raw CSS overflow: auto',
    regex: /(?<![a-z-])overflow\s*:\s*auto\b/gi,
  },
];

function toRepoRelative(filePath) {
  return path.relative(repoRoot, filePath).replaceAll(path.sep, '/');
}

function toLineColumn(source, index) {
  const prefix = source.slice(0, index);
  const lines = prefix.split('\n');
  return {
    line: lines.length,
    column: lines[lines.length - 1].length + 1,
  };
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

function shouldSkipFile(relativePath) {
  return ALLOWLIST_FILES.has(relativePath);
}

export function findDesktopScrollShellViolations(source, relativePath) {
  if (shouldSkipFile(relativePath)) {
    return [];
  }
  const isCss = relativePath.endsWith('.css');
  const scrubbed = isCss ? stripCssComments(source) : source;
  const patterns = isCss ? BANNED_CSS_PATTERNS : BANNED_SCRIPT_PATTERNS;
  const violations = [];
  for (const { label, regex } of patterns) {
    regex.lastIndex = 0;
    let match = regex.exec(scrubbed);
    while (match) {
      const { line, column } = toLineColumn(scrubbed, match.index ?? 0);
      violations.push(`${relativePath}:${line}:${column} ${label}`);
      match = regex.exec(scrubbed);
    }
  }
  return violations;
}

async function collectSourceFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectSourceFiles(fullPath));
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    if (!SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      continue;
    }

    files.push(fullPath);
  }
  return files;
}

async function main() {
  const files = await collectSourceFiles(rendererRoot);
  const violations = [];

  for (const file of files) {
    const relativePath = toRepoRelative(file);
    if (shouldSkipFile(relativePath)) {
      continue;
    }

    const source = await fs.readFile(file, 'utf8');
    violations.push(...findDesktopScrollShellViolations(source, relativePath));
  }

  if (violations.length > 0) {
    process.stderr.write('Desktop scroll containers must use ScrollShell / Kit ScrollArea:\n');
    for (const violation of violations) {
      process.stderr.write(`  - ${violation}\n`);
    }
    process.exit(1);
  }

  process.stdout.write(`Desktop scroll shell check passed (${files.length} file(s) scanned)\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`check-desktop-scroll-shell failed: ${String(error)}\n`);
    process.exit(1);
  });
}
