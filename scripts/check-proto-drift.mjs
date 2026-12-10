#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { extractRuntimeProto } from '../sdks/generators/lib/runtime-proto.mjs';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const targets = [
  'runtime/gen',
];
const forbiddenTargets = [
  'sdk/src/runtime/generated',
];

function normalizePath(input) {
  return input.replace(/\\/g, '/');
}

async function listFilesRecursively(dir) {
  const output = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      output.push(...(await listFilesRecursively(fullPath)));
      continue;
    }
    if (entry.isFile()) {
      output.push(fullPath);
    }
  }
  return output;
}

async function snapshotTarget(targetDir) {
  const absRoot = path.join(repoRoot, targetDir);
  const files = await listFilesRecursively(absRoot);
  const map = new Map();
  for (const absPath of files) {
    const rel = normalizePath(path.relative(repoRoot, absPath));
    const data = await fs.readFile(absPath);
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    map.set(rel, hash);
  }
  return map;
}

function diffSnapshots(before, after) {
  const changed = [];
  const keys = new Set([...before.keys(), ...after.keys()]);
  for (const key of keys) {
    const prev = before.get(key);
    const next = after.get(key);
    if (prev !== next) {
      changed.push(key);
    }
  }
  changed.sort();
  return changed;
}

async function main() {
  // The native carrier compiles a packaged copy. Go regeneration alone cannot
  // detect a stale copy, which otherwise first fails at Electron startup.
  const canonicalRoot = path.join(repoRoot, 'proto/runtime/v1');
  const packagedRoot = path.join(repoRoot, 'kit/shell/protected-local/proto/runtime/v1');
  const protoNames = async (root) => (await fs.readdir(root)).filter((name) => name.endsWith('.proto')).sort();
  const canonicalNames = await protoNames(canonicalRoot);
  const packagedNames = await protoNames(packagedRoot);
  if (JSON.stringify(canonicalNames) !== JSON.stringify(packagedNames)) {
    throw new Error('native carrier packaged Runtime proto inventory differs from canonical inputs');
  }
  for (const name of canonicalNames) {
    const [canonical, packaged] = await Promise.all([
      fs.readFile(path.join(canonicalRoot, name)), fs.readFile(path.join(packagedRoot, name)),
    ]);
    if (!canonical.equals(packaged)) {
      throw new Error(`native carrier packaged Runtime proto drifted: ${name}; synchronize it from proto/runtime/v1`);
    }
  }

  const methods = new Set(extractRuntimeProto().method_ids);
  const nativeSources = await listFilesRecursively(path.join(repoRoot, 'kit/shell/protected-local/src'));
  for (const file of nativeSources.filter((file) => file.endsWith('.rs'))) {
    const source = await fs.readFile(file, 'utf8');
    for (const [method] of source.matchAll(/\/nimi\.runtime\.v1\.\w+\/\w+/gu)) {
      if (!methods.has(method)) {
        throw new Error(path.relative(repoRoot, file) + ' references undeclared RPC ' + method);
      }
    }
  }

  for (const target of forbiddenTargets) {
    try {
      await fs.access(path.join(repoRoot, target));
      process.stderr.write(`proto drift check failed: archived SDK output root exists before generation: ${target}\n`);
      process.exitCode = 1;
      return;
    } catch {
      // Expected before generation.
    }
  }

  const beforeSnapshots = new Map();
  for (const target of targets) {
    beforeSnapshots.set(target, await snapshotTarget(target));
  }

  const run = process.platform === 'win32'
    ? spawnSync('pnpm proto:generate', {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: 'pipe',
      shell: true,
      maxBuffer: 32 * 1024 * 1024,
    })
    : spawnSync('pnpm', ['proto:generate'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: 'pipe',
    maxBuffer: 32 * 1024 * 1024,
    });
  if ((run.status ?? 1) !== 0) {
    process.stderr.write(run.stdout || '');
    process.stderr.write(run.stderr || '');
    process.exit(run.status ?? 1);
  }

  const drifted = [];
  for (const target of targets) {
    const after = await snapshotTarget(target);
    const before = beforeSnapshots.get(target) || new Map();
    const diff = diffSnapshots(before, after);
    if (diff.length > 0) {
      drifted.push(...diff);
    }
  }

  const recreatedForbiddenTargets = [];
  for (const target of forbiddenTargets) {
    try {
      await fs.access(path.join(repoRoot, target));
      recreatedForbiddenTargets.push(target);
    } catch {
      // Expected: archived SDK generated roots must not be recreated.
    }
  }
  if (recreatedForbiddenTargets.length > 0) {
    process.stderr.write('proto drift check failed: proto generation recreated archived SDK output roots\n');
    for (const target of recreatedForbiddenTargets) {
      process.stderr.write(`  - ${target}\n`);
    }
    process.exitCode = 1;
    return;
  }

  if (drifted.length > 0) {
    process.stderr.write('proto drift check failed: generated files changed after proto:generate\n');
    for (const file of drifted) {
      process.stderr.write(`  - ${file}\n`);
    }
    process.exitCode = 1;
    return;
  }

  process.stdout.write('proto drift check passed\n');
}

main().catch((error) => {
  process.stderr.write(`check-proto-drift failed: ${String(error)}\n`);
  process.exitCode = 1;
});
