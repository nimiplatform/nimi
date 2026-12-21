#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const protoRoot = path.join(repoRoot, 'proto');
const args = process.argv.slice(2);

function syncPackagedRuntimeProtos() {
  if (args[0] !== 'generate') return;
  const sourceRoot = path.join(protoRoot, 'runtime', 'v1');
  const packagedRoot = path.join(repoRoot, 'kit', 'shell', 'protected-local', 'proto', 'runtime', 'v1');
  const sources = new Set(readdirSync(sourceRoot).filter((name) => name.endsWith('.proto')));
  for (const name of sources) {
    copyFileSync(path.join(sourceRoot, name), path.join(packagedRoot, name));
  }
  for (const entry of readdirSync(packagedRoot, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.proto') || sources.has(entry.name)) continue;
    // Only remove an unchanged mirror of a deleted or renamed canonical input.
    const previous = spawnSync('git', ['show', `HEAD:proto/runtime/v1/${entry.name}`], { cwd: repoRoot });
    const file = path.join(packagedRoot, entry.name);
    if (previous.status !== 0 || !previous.stdout.equals(readFileSync(file))) {
      throw new Error(`Unrecognized packaged proto: ${entry.name}. Review it before regenerating.`);
    }
    unlinkSync(file);
  }
}

function run(command, commandArgs, options = {}) {
  return spawnSync(command, commandArgs, {
    cwd: protoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
}

let result = run('buf', args);
if ((result.status ?? 1) === 0) {
  syncPackagedRuntimeProtos();
  process.exit(0);
}

const goPath = spawnSync('go', ['env', 'GOPATH'], {
  cwd: repoRoot,
  encoding: 'utf8',
  shell: process.platform === 'win32',
  stdio: ['ignore', 'pipe', 'ignore'],
});

const gopath = String(goPath.stdout || '').trim();
if (gopath) {
  const bufBinary = path.join(gopath, 'bin', process.platform === 'win32' ? 'buf.exe' : 'buf');
  result = run(bufBinary, args, { shell: false });
  if ((result.status ?? 1) === 0) {
    syncPackagedRuntimeProtos();
    process.exit(0);
  }
}

console.error('buf is not installed. Install it via `go install github.com/bufbuild/buf/cmd/buf@latest` or add it to PATH.');
process.exit(result.status ?? 127);
