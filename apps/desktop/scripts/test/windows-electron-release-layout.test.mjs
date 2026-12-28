import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { electronBundleOutput } from '../lib/electron-bundle-output.mjs';
import {
  REQUIRED_WINDOWS_ELECTRON_ASAR_ENTRIES,
  WINDOWS_ELECTRON_LAYOUT_DIRECTORY,
  assertNativeWindowsX64,
  assertWindowsElectronAsarInventory,
  assertWindowsX64Pe,
  resolveWindowsElectronLayoutOutput,
  stageWindowsElectronBundles,
  windowsElectronCandidateNotice,
  windowsElectronPackagerOptions,
} from '../lib/windows-electron-release-layout.mjs';

test('Electron release bundles require an explicit directory separate from the development host', () => {
  const desktopRoot = path.resolve('workspace', 'apps', 'desktop');
  const developmentDir = path.join(desktopRoot, 'dist-electron');
  assert.deepEqual(electronBundleOutput(desktopRoot, []), { releaseBuild: false, outDir: developmentDir });
  for (const args of [['--release'], ['--release', 'relative'], ['--release', developmentDir], ['--release', developmentDir.toUpperCase()]]) {
    assert.throws(() => electronBundleOutput(desktopRoot, args));
  }
});

test('Windows staging takes only the release bundles for its ASAR from this transaction', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'nimi-windows-bundles-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const desktopRoot = path.join(temp, 'desktop');
  const sourceRoot = path.join(temp, 'transaction', 'desktop-app');
  const electronBundleRoot = path.join(temp, 'transaction', 'electron-bundles');
  const release = electronBundleOutput(desktopRoot, ['--release', electronBundleRoot]);
  assert.equal(release.releaseBuild, true);
  await mkdir(release.outDir, { recursive: true });
  const files = [
    'entry.js', 'local-development-process-guardian.js', 'main.js', 'managed-web-carrier.js',
    'managed-web-preload.cjs', 'nimi-agent-center.js', 'nimi-app-shell.js', 'nimi-app-shell.meta.json',
    'preload.cjs', 'system-entry-preload.cjs',
  ];
  for (const file of [...files, 'managed-web-carrier-runtime.js']) {
    await writeFile(path.join(release.outDir, file), `release:${file}`);
  }
  const worker = path.join('harness', 'dist-electron', 'engine-worker.js');
  await mkdir(path.dirname(path.join(release.outDir, worker)), { recursive: true });
  await writeFile(path.join(release.outDir, worker), 'release:worker');
  await stageWindowsElectronBundles({ sourceRoot, electronBundleRoot });
  const staged = path.join(sourceRoot, 'dist-electron');
  assert.deepEqual((await readdir(staged)).sort(), [...files, 'harness'].sort());
  assert.equal(await readFile(path.join(staged, worker), 'utf8'), 'release:worker');
  for (const file of files) {
    assert.equal(await readFile(path.join(staged, file), 'utf8'), `release:${file}`);
  }
});

test('Windows Electron layout target and output are exact and deterministic', () => {
  assert.doesNotThrow(() => assertNativeWindowsX64('win32', 'x64'));
  assert.throws(() => assertNativeWindowsX64('win32', 'arm64'), /win32\/arm64/u);
  assert.throws(() => assertNativeWindowsX64('darwin', 'x64'), /darwin\/x64/u);

  const desktopRoot = path.resolve('workspace', 'apps', 'desktop');
  assert.equal(
    resolveWindowsElectronLayoutOutput(desktopRoot),
    path.join(desktopRoot, 'dist', 'windows', WINDOWS_ELECTRON_LAYOUT_DIRECTORY),
  );
});

test('Windows Electron packager configuration is an unpacked local-development x64 app layout', () => {
  const options = windowsElectronPackagerOptions({
    dir: 'source',
    electronVersion: '42.10.1',
    icon: 'favicon.ico',
    out: 'output',
    resource: 'favicon.png',
    version: '0.2.0-preview.1',
  });

  assert.equal(options.platform, 'win32');
  assert.equal(options.arch, 'x64');
  assert.equal(options.prune, false);
  assert.deepEqual(options.asar, { unpack: '**/*.{node,dll}' });
  assert.equal(options.name, 'Nimi');
  assert.equal(options.executableName, 'Nimi');
  assert.equal(options.win32metadata.ProductName, 'Nimi');
  assert.equal(options.win32metadata['requested-execution-level'], 'asInvoker');
  assert.equal('windowsSign' in options, false);
});

test('Windows Electron candidate notice cannot be mistaken for an installer or production signing', () => {
  const notice = windowsElectronCandidateNotice({
    electronVersion: '42.10.1',
    version: '0.2.0-preview.1',
  });
  assert.match(notice, /NON-PRODUCT CANDIDATE/u);
  assert.match(notice, /not an installer or uninstaller/u);
  assert.match(notice, /local-development Authenticode identity only/u);
  assert.match(notice, /not SignPath\/production signed/u);
});

test('Windows Electron ASAR inventory carries the current shell and rejects retired product-control native code', () => {
  const entries = [
    ...REQUIRED_WINDOWS_ELECTRON_ASAR_ENTRIES,
    'node_modules/@img/sharp-win32-x64/lib/libvips-42.dll',
    'node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64-0.35.4.node',
  ];
  const mainSource = [
    '@nimiplatform/kit-protected-local-win32-x64',
    'product_control_record_get',
    'product_control_record_admit_ready_for_use',
  ].join('\n');
  assert.doesNotThrow(() => assertWindowsElectronAsarInventory(
    entries.map((entry) => `\\${entry.replaceAll('/', '\\')}`),
    mainSource,
  ));
  assert.equal(entries.some(entry => entry.includes('zhiyu')), false);
  for (const required of ['dist/index.html', 'dist-electron/main.js', 'dist-electron/preload.cjs']) {
    assert.throws(
      () => assertWindowsElectronAsarInventory(entries.filter(entry => entry !== required), mainSource),
      error => error.message.includes(required),
    );
  }
  assert.throws(
    () => assertWindowsElectronAsarInventory([...entries, 'dist/assets/main.js.map'], mainSource),
    /compiler source maps/u,
  );
  assert.throws(
    () => assertWindowsElectronAsarInventory(entries.filter((entry) => !entry.endsWith('local-development-process-guardian.js')), mainSource),
    /local-development-process-guardian\.js/u,
  );
  for (const required of ['dist/system-entry.html', 'dist-electron/system-entry-preload.cjs']) {
    assert.throws(() => assertWindowsElectronAsarInventory(entries.filter(entry => entry !== required), mainSource), /system-entry/u);
  }
  for (const required of ['dist-electron/nimi-app-shell.js', 'dist-electron/nimi-agent-center.js', 'dist-electron/nimi-app-shell.meta.json']) {
    assert.throws(() => assertWindowsElectronAsarInventory(entries.filter(entry => entry !== required), mainSource), (error) => error.message.includes(required));
  }
  assert.throws(
    () => assertWindowsElectronAsarInventory([
      ...entries,
      'node_modules/@nimiplatform/desktop-product-control-win32-x64/index.cjs',
    ], mainSource),
    /retired product-control native placeholder/u,
  );
});

test('Windows Electron PE validation admits only x64 Windows images', () => {
  const x64 = Buffer.alloc(128);
  x64.writeUInt16LE(0x5a4d, 0);
  x64.writeUInt32LE(64, 0x3c);
  x64.writeUInt32LE(0x00004550, 64);
  x64.writeUInt16LE(0x8664, 68);
  assert.doesNotThrow(() => assertWindowsX64Pe(x64, 'x64 fixture'));

  const arm64 = Buffer.from(x64);
  arm64.writeUInt16LE(0xaa64, 68);
  assert.throws(() => assertWindowsX64Pe(arm64, 'arm64 fixture'), /not an x64 Windows PE image/u);
  assert.throws(() => assertWindowsX64Pe(Buffer.alloc(8), 'short fixture'), /not a Windows PE image/u);
});
