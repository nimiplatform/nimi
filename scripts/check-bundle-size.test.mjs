import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Account Web counts shared chunks once across entry/login/account routes while deferring Runtime Manager', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-web-size-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'apps/web/dist-account');
  for (const dir of ['scripts', 'apps/web/dist-account/.vite', 'apps/web/dist-account/account-assets']) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const file of ['check-bundle-size.mjs', 'bundle-size-baseline.json']) {
    copyFileSync(new URL(file, import.meta.url), path.join(root, 'scripts', file));
  }
  const check = () => spawnSync(process.execPath, ['scripts/check-bundle-size.mjs', 'web'], { cwd: root, encoding: 'utf8' });
  writeFileSync(path.join(dist, 'account.html'), '<script type="module" src="/account-assets/account.js"></script>');
  const accountPage = { file: 'account-assets/account-management-page.js', imports: ['shared'], dynamicImports: ['manager'] };
  const manifest = {
    'account.html': { file: 'account-assets/account.js', imports: ['shared'] },
    'src/auth/i18n.ts': { file: 'account-assets/i18n.js', imports: ['shared'] },
    'src/auth/web-account-page.tsx': { file: 'account-assets/web-account-page.js', imports: ['shared'] },
    'src/auth/account-management-page.tsx': accountPage,
    shared: { file: 'account-assets/vendor-shared.js' },
    manager: { file: 'account-assets/vendor-runtime-manager.js' },
  };
  for (const chunk of Object.values(manifest)) {
    writeFileSync(path.join(dist, chunk.file), Buffer.alloc(chunk.file.includes('vendor-') ? 1_000_000 : 100));
  }
  const save = () => writeFileSync(path.join(dist, '.vite/manifest.json'), JSON.stringify(manifest));
  save();
  const pass = check();
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /web login: 4 chunks, 1000300 bytes/);
  assert.match(pass.stdout, /web account: 4 chunks, 1000300 bytes/);
  accountPage.imports.push('manager');
  save();
  assert.match(check().stderr, /web account exceeds startup budget/);
  accountPage.imports.pop();
  save();

  // A stale public site build must never stand in for the trusted account build.
  renameSync(path.join(dist, 'account.html'), path.join(dist, 'index.html'));
  assert.match(check().stderr, /account\.html/);
  renameSync(path.join(dist, 'index.html'), path.join(dist, 'account.html'));
  renameSync(dist, path.join(root, 'apps/web/dist'));
  assert.match(check().stderr, /dist directory not found for target "web"/);
});

test('only the deferred, byte-identical App Shell asset has a separate Lab budget', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-bundle-size-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const assets = path.join(root, 'apps/lab/dist/assets');
  const shell = path.join(root, 'packages/app-shell/dist/browser');
  for (const dir of [assets, shell, path.join(root, 'scripts')]) mkdirSync(dir, { recursive: true });
  for (const file of ['check-bundle-size.mjs', 'bundle-size-baseline.json']) {
    copyFileSync(new URL(file, import.meta.url), path.join(root, 'scripts', file));
  }
  const check = () => spawnSync(process.execPath, ['scripts/check-bundle-size.mjs', 'lab'], { cwd: root, encoding: 'utf8' });
  const page = path.join(assets, '../index.html');
  const entry = '<script type="module" src="./assets/index.js"></script>';
  writeFileSync(page, entry);
  for (const prefix of ['index', 'vendor-react', 'vendor-aliyun-rtc', 'vendor-spark', 'vendor-rapier']) {
    writeFileSync(path.join(assets, prefix === 'index' ? 'index.js' : `${prefix}-hash.js`), 'export {};');
  }
  const platform = (bytes) => {
    writeFileSync(path.join(shell, 'agent-center.js'), Buffer.alloc(bytes));
    copyFileSync(path.join(shell, 'agent-center.js'), path.join(assets, 'agent-center-platform.js'));
  };
  const app = path.join(assets, 'agent-center-app.js');
  platform(1_450_000);
  writeFileSync(app, Buffer.alloc(180_000));
  const pass = check();
  assert.equal(pass.status, 0, pass.stderr);
  writeFileSync(app, Buffer.alloc(180_001));
  assert.match(check().stderr, /largest app chunk 180001 exceeds max 180000/);
  writeFileSync(app, 'export {};');
  writeFileSync(page, entry + '<link rel="modulepreload" href="./assets/agent-center-platform.js">');
  assert.match(check().stderr, /must not load at startup/);
  writeFileSync(page, entry);
  platform(1_450_001);
  assert.match(check().stderr, /Agent Center asset 1450001 exceeds max 1450000/);
});
