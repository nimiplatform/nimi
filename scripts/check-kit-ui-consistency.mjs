#!/usr/bin/env node

// Strict gate for Kit UI token, contrast, and glass material contracts.
//
// Scans kit/features/** and kit/ui/src/components/** and fails on every
// occurrence of the structural/contrast-bypass pattern families below:
//
//   hex-color                        literal hex colors (use --nimi-* tokens so
//                                    theme & WCAG contrast matrices hold)
//   backdrop-filter-inline           inline backdrop-filter / backdropBlur style
//   backdrop-blur-arbitrary-literal  backdrop-blur-[<literal>] (token form
//                                    backdrop-blur-[var(--nimi-*)] stays legal)
//   backdrop-blur-named-utility      backdrop-blur-sm..backdrop-blur-3xl
//                                    (use an admitted Surface glass material)
//
// Test/tooling files are exempt: assertions and fixtures legitimately quote
// class-name strings.

import fs from 'node:fs';
import path from 'node:path';

const repoRoot = process.cwd();
const violations = [];

function rel(absPath) {
  return path.relative(repoRoot, absPath).split(path.sep).join('/');
}

function listFilesRecursively(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && ['dist', 'node_modules', 'target'].includes(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursively(abs, predicate));
    } else if (!predicate || predicate(abs)) {
      out.push(abs);
    }
  }
  return out;
}

function isTestOrToolingFile(fileRel) {
  return /(?:^|\/)(?:test|tests|__tests__)\//u.test(fileRel)
    || /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(fileRel)
    || /\/(?:vitest|vite|eslint)\.config\.[cm]?[jt]s$/u.test(fileRel);
}

const RULES = [
  {
    id: 'hex-color',
    pattern: /#[0-9a-fA-F]{3,8}\b/gu,
    guidance: 'use --nimi-* color tokens instead of literal hex colors',
  },
  {
    id: 'backdrop-filter-inline',
    pattern: /\bbackdropBlur\b|\bbackdrop-filter\s*:/gu,
    guidance: 'use an admitted Surface material instead of inline backdrop-filter',
  },
  {
    id: 'backdrop-blur-arbitrary-literal',
    pattern: /backdrop-blur-\[(?!var\(--nimi-)/gu,
    guidance: 'use an admitted Surface material (backdrop-blur-[var(--nimi-*)] stays legal)',
  },
  {
    id: 'backdrop-blur-named-utility',
    pattern: /\bbackdrop-blur-(?:sm|md|lg|2xl|3xl|xl)\b/gu,
    guidance: 'replace named backdrop-blur utilities with an admitted Surface glass material',
  },
];

function lineNumberAt(content, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

const sourceFiles = ['kit/features', 'kit/ui/src/components']
  .map((entry) => path.join(repoRoot, entry))
  .flatMap((root) => listFilesRecursively(root, (absPath) => /\.(?:ts|tsx|cts|mts|css)$/u.test(absPath)));

for (const rule of RULES) {
  for (const absPath of sourceFiles) {
    const fileRel = rel(absPath);
    if (isTestOrToolingFile(fileRel)) continue;
    const content = fs.readFileSync(absPath, 'utf8');
    const matches = [...content.matchAll(rule.pattern)]
      .map((match) => ({ text: match[0], index: match.index ?? 0 }));
    if (matches.length > 0) {
      const locations = matches
        .map((match) => `    ${fileRel}:${lineNumberAt(content, match.index)}: ${match.text}`)
        .join('\n');
      violations.push(
        `${fileRel}: ${rule.id}; ${rule.guidance}\n${locations}`,
      );
    }
  }
}

if (violations.length > 0) {
  process.stderr.write(`kit-ui-consistency check failed:\n${violations.map((item) => `- ${item}`).join('\n')}\n`);
  process.exit(1);
}

process.stdout.write('kit-ui-consistency check passed\n');
