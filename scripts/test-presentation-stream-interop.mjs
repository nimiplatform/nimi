import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const root = path.resolve(import.meta.dirname, '..');
const dir = mkdtempSync(path.join(tmpdir(), 'nimi-presentation-'));
const peerPath = path.join(dir, process.platform === 'win32' ? 'peer.exe' : 'peer');
const env = { ...process.env, NIMI_TEST_PRESENTATION_DIR: dir };

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' failed with exit ' + result.status);
}

try {
  run('go', ['test', '-c', '-o', peerPath, './internal/services/runtimeagent'], path.join(root, 'runtime'));
  const peer = spawn(peerPath, ['-test.run=^TestPresentationInteropPeer$'], { cwd: path.join(root, "runtime/internal/services/runtimeagent"), env, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(peer, 'close');
  const lines = createInterface({ input: peer.stdout });
  try {
    const [ready] = await Promise.race([once(lines, 'line'), closed.then(() => { throw new Error('Runtime fixture exited before readiness'); })]);
    const { address, handle } = JSON.parse(ready);
    env.NIMI_TEST_PRESENTATION_ADDRESS = address;
    env.NIMI_TEST_PRESENTATION_HANDLE = handle;
    run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'ui/vitest.config.ts',
      'shell/electron/test/electron-presentation-interop.test.ts'], path.join(root, 'kit'));
    run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'src/shell/renderer/vrm/presentation-stream-interop.test.ts'],
      path.join(root, 'apps/avatar'));
    run('cargo', ['test', '--locked', '--manifest-path', 'kit/shell/protected-local/Cargo.toml',
      'presentation_interop_roundtrip', '--', '--ignored'], root);
  } finally {
    peer.stdin.end();
    const [code] = await closed;
    if (code !== 0) throw new Error('Runtime fixture exited with ' + code);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
