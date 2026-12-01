import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Home stages its supervisor after the native package builds successfully.
// Replacing a running executable changes the inode used for process binding.
export function stageMacSourceSupervisor(built, destination) {
  const target = fileURLToPath(destination);
  if (existsSync(target)) {
    if (readFileSync(built).equals(readFileSync(target))) return;
    const active = spawnSync(
      '/usr/sbin/lsof',
      ['-nP', '-a', '-d', 'txt', '-t', '--', target],
      { encoding: 'utf8' },
    );
    if (active.status === 0) {
      throw new Error(
        'Stop the running source Nimi Home before updating its App Supervisor.',
      );
    }
    if (active.error || active.status !== 1 || active.stderr.trim()) {
      throw new Error(
        'Could not establish whether the source App Supervisor is running.',
        { cause: active.error },
      );
    }
  }
  mkdirSync(path.dirname(target), { recursive: true });
  const staging = target + '.' + process.pid;
  try {
    copyFileSync(built, staging);
    renameSync(staging, target);
  } finally {
    rmSync(staging, { force: true });
  }
}
