import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { composePnpmSpawn } from './lib/pnpm-command.mjs';

const [kitTarball, sdkTarball] = process.argv.slice(2);
if (!kitTarball || !sdkTarball) throw new Error('Expected packed Kit and SDK tarball paths.');
const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-packed-auth-'));
try {
  copyFileSync(kitTarball, path.join(root, 'kit.tgz'));
  copyFileSync(sdkTarball, path.join(root, 'sdk.tgz'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'packed-auth-consumer', private: true, packageManager: 'pnpm@10.34.9',
    dependencies: {
      '@nimiplatform/kit': 'file:kit.tgz', react: '19.3.1', 'react-dom': '19.3.1',
      i18next: '26.7.2', 'react-i18next': '17.1.13',
    },
  }));
  // Use the matching unpublished SDK and omit platform binaries unrelated to browser auth.
  writeFileSync(path.join(root, 'pnpm-workspace.yaml'), [
    'overrides:', "  '@nimiplatform/sdk': file:sdk.tgz", 'ignoredOptionalDependencies:',
    "  - '@nimiplatform/kit-protected-local-darwin-arm64'", "  - '@nimiplatform/kit-protected-local-win32-x64'", '',
  ].join('\n'));
  const install = composePnpmSpawn(['install', '--ignore-scripts', '--prefer-offline']);
  execFileSync(install.command, install.args, { cwd: root, stdio: 'inherit', windowsVerbatimArguments: process.platform === 'win32' });
  const entry = path.join(root, 'entry.mjs');
  writeFileSync(entry, "export * from '@nimiplatform/kit/auth';");
  const consumer = createRequire(entry);
  const fromKit = createRequire(consumer.resolve('@nimiplatform/kit/auth'));
  assert.throws(() => fromKit.resolve('three'), { code: 'MODULE_NOT_FOUND' });
  const tools = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
  tools('esbuild').buildSync({ entryPoints: [entry], outfile: path.join(root, 'auth.js'), bundle: true, platform: 'browser' });
  console.log('Packed Kit auth bundled with no three and no external modules.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
