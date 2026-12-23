#!/usr/bin/env node

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const SCANNED_ROOTS = ['apps'];

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);
// Vite mobile outputs and Capacitor's copied WebView payload are derived
// bundles. Match complete App-relative destinations so authored mobile code
// and other Android assets remain in the source scan.
const GENERATED_MOBILE_DIRECTORY = /^apps\/[^/]+\/(?:dist-mobile(?:-release)?|android\/app\/src\/main\/assets\/public)(?:\/|$)/u;
const IGNORED_DIRS = new Set([
  'dist',
  'dist-account',
  'dist-integrated',
  'dist-web',
  'dist-electron',
  'build',
  'coverage',
  'node_modules',
  'generated',
  'gen',
  '.turbo',
  '.next',
  'spec',
  'test',
  'tests',
]);

const IGNORED_FILE_PATTERNS = [
  /\.test\.[^.]+$/,
  /\.spec\.[^.]+$/,
  /\.d\.ts$/,
];

const CHECKS = [
  {
    label: 'legacy agent-memory helper import',
    pattern: /import\s*\{[\s\S]*\b(?:commitAgentMemories|listAgentCoreMemories|listAgentDyadicMemories)\b[\s\S]*\}\s*from\s*['"]@nimiplatform\/sdk\/realm['"]/g,
    message: 'app production code must not import legacy realm agent-memory helpers; use canonical Runtime Agent conversation/configure surfaces',
  },
  {
    label: 'path literal',
    pattern: /\bpath\s*:\s*['"`]\/api\//g,
    message: 'app production code must not pass literal /api paths',
  },
  {
    label: 'url literal',
    pattern: /\burl\s*:\s*['"`]\/api\//g,
    message: 'app production code must not pass literal /api urls',
  },
  {
    label: 'fetch literal',
    pattern: /\bfetch\s*\(\s*['"`]\/api\//g,
    message: 'app production code must not fetch literal /api routes',
  },
  {
    label: 'direct Realm permission grant method',
    pattern: /\b(?:listMyAppPermissionGrants|getMyAppPermissionGrant(?:Status|Projection)?|requestMyAppPermissionGrant|revokeMyAppPermissionGrant)\s*\(/g,
    message: 'app production code must not call retired Realm App grant methods; use admitted SDK App Access operations',
  },
  {
    label: 'direct Realm permission grant module',
    pattern: /\.permissionGrants\./g,
    message: 'app production code must not access the retired Realm App grant module; use admitted SDK App Access operations',
  },
];

function getLine(source, index) {
  return source.slice(0, index).split('\n').length;
}

function shouldSkipFile(relativePath) {
  const normalized = relativePath.split(path.sep).join('/');
  if (!SCANNED_ROOTS.some((root) => normalized.startsWith(`${root}/`))) {
    return true;
  }

  if (normalized.includes('/e2e/fixtures/')) {
    return true;
  }

  if (IGNORED_FILE_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  return false;
}

async function walk(dir, visitor) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    let isDirectory = entry.isDirectory();
    let isFile = entry.isFile();

    if (entry.isSymbolicLink()) {
      const stats = await fs.stat(fullPath);
      isDirectory = stats.isDirectory();
      isFile = stats.isFile();
    }

    if (isDirectory) {
      const relativePath = path.relative(repoRoot, fullPath).split(path.sep).join('/');
      if (IGNORED_DIRS.has(entry.name) || GENERATED_MOBILE_DIRECTORY.test(relativePath)) {
        continue;
      }
      await walk(fullPath, visitor);
      continue;
    }
    if (!isFile) {
      continue;
    }
    await visitor(fullPath);
  }
}

async function main() {
  const violations = [];

  for (const root of SCANNED_ROOTS) {
    const rootPath = path.join(repoRoot, root);
    try {
      await fs.access(rootPath);
    } catch {
      continue;
    }
    await walk(rootPath, async (fullPath) => {
      const relativePath = path.relative(repoRoot, fullPath);
      const extension = path.extname(relativePath);
      if (!SOURCE_EXTENSIONS.has(extension)) {
        return;
      }
      if (shouldSkipFile(relativePath)) {
        return;
      }

      const source = await fs.readFile(fullPath, 'utf8');
      for (const check of CHECKS) {
        const pattern = new RegExp(check.pattern);
        let match = pattern.exec(source);
        while (match) {
          violations.push(
            `${relativePath}:${getLine(source, match.index)} ${check.label}: ${check.message}`,
          );
          match = pattern.exec(source);
        }
      }
    });
  }

  if (violations.length > 0) {
    process.stderr.write('App/Gateway Realm REST bypass check failed:\n');
    for (const violation of violations) {
      process.stderr.write(`- ${violation}\n`);
    }
    process.exitCode = 1;
    return;
  }

  process.stdout.write('App/Gateway Realm REST bypass check passed\n');
}

main().catch((error) => {
  process.stderr.write(`check-no-app-realm-rest-bypass failed: ${String(error)}\n`);
  process.exitCode = 1;
});
