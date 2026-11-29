import { spawnSync } from 'node:child_process';

// Windows needs extra time to flush the SQLite fixtures in the service suites.
const timeoutArgs = process.platform === 'win32' ? ['-timeout=15m'] : [];
const result = spawnSync('go', ['test', '-count=1', ...timeoutArgs, './...'], {
  cwd: new URL('../runtime/', import.meta.url),
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
