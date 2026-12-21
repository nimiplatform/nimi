import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { macOSUpdaterBuildPublicKey } from '../scripts/build-macos-product-updater.mjs';
import { isMacOSMachO, macOSAudioCaptureRole, macOSLocalAppCaptureRole, macOSReleaseRealmBaseURL, macOSPublicProductRelease, requireMacOSProductUpdateTrust, stageMacOSBuiltInputs } from '../scripts/lib/macos-release-process.mjs';

test('packaging inputs survive a subsequent build replacing the shared outputs', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'nimi-build-inputs-'));
  try {
    const desktopRoot = path.join(directory, 'desktop');
    const nativeRoot = path.join(directory, 'native');
    const sourceRoot = path.join(directory, 'transaction', 'sources');
    const electronBundleRoot = path.join(directory, 'transaction', 'electron-bundles');
    const rendererRoot = path.join(directory, 'transaction', 'renderer');
    const files = [
      [rendererRoot, 'index.html', 'desktop-app/dist/index.html'],
      [desktopRoot, 'assets/icon.icns', 'desktop-app/assets/icon.icns'],
      [electronBundleRoot, 'main.js', 'desktop-app/dist-electron/main.js'],
      [electronBundleRoot, 'managed-web-carrier-runtime.js', 'local-app-host-build/managed-web-carrier-runtime.js'],
      [electronBundleRoot, 'managed-web-preload.cjs', 'local-app-host-build/managed-web-preload.cjs'],
      [electronBundleRoot, 'nimi-app-shell.js', 'local-app-host-build/nimi-app-shell.js'],
      [electronBundleRoot, 'nimi-agent-center.js', 'local-app-host-build/nimi-agent-center.js'],
      [electronBundleRoot, 'nimi-app-shell.meta.json', 'local-app-host-build/nimi-app-shell.meta.json'],
      [electronBundleRoot, 'preload.cjs', 'desktop-app/dist-electron/preload.cjs'],
      [electronBundleRoot, 'system-entry-preload.cjs', 'desktop-app/dist-electron/system-entry-preload.cjs'],
      [rendererRoot, 'system-entry.html', 'desktop-app/dist/system-entry.html'],
      [nativeRoot, 'index.cjs', 'native-carrier/index.cjs'],
      [nativeRoot, 'nimi_shell_protected_local.node', 'native-carrier/nimi_shell_protected_local.node'],
      [nativeRoot, 'package.json', 'native-carrier/package.json'],
      [directory, 'target/release/nimi-app-supervisor', 'nimi-app-supervisor'],
    ];
    for (const [root, relative] of files) {
      const file = path.join(root, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `first-build:${relative}`);
    }
    mkdirSync(path.join(desktopRoot, 'dist-electron'));
    writeFileSync(path.join(desktopRoot, 'dist-electron/main.js'), 'development');
    writeFileSync(path.join(electronBundleRoot, 'zhiyu-preload.cjs'), 'left over from a previous build');
    await stageMacOSBuiltInputs({
      sourceRoot, desktopRoot, rendererRoot, electronBundleRoot, nativeRoot,
      supervisorPath: path.join(directory, 'target/release/nimi-app-supervisor'),
      debugRoot: path.join(directory, 'debug'),
    });
    assert.equal(readFileSync(path.join(desktopRoot, 'dist-electron/main.js'), 'utf8'), 'development');
    assert.equal(existsSync(path.join(sourceRoot, 'desktop-app/zhiyu')), false);
    assert.equal(existsSync(path.join(sourceRoot, 'desktop-app/dist-electron/zhiyu-preload.cjs')), false);
    for (const [root, relative] of files) writeFileSync(path.join(root, relative), `next-build:${relative}`);
    for (const [, relative, staged] of files) {
      assert.equal(readFileSync(path.join(sourceRoot, staged), 'utf8'), `first-build:${relative}`);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('release Realm selection is explicit and rejects unsupported build endpoints', () => {
  assert.equal(macOSReleaseRealmBaseURL(), 'https://realm.nimi.ai');
  assert.equal(macOSReleaseRealmBaseURL('http://127.0.0.1:3002'), 'http://127.0.0.1:3002');
  for (const value of ['', 'http://127.0.0.1:3003', 'https://realm.nimi.ai/', 'http://realm.nimi.ai']) {
    assert.throws(() => macOSReleaseRealmBaseURL(value), /NIMI_MACOS_RELEASE_REALM_URL/);
  }
});

test('existing nonpublic Mac acceptance target does not require an updater publishing key', () => {
  assert.equal(macOSPublicProductRelease('http://127.0.0.1:3002'),false);
  assert.doesNotThrow(()=>requireMacOSProductUpdateTrust('http://127.0.0.1:3002',null));
  assert.equal(macOSPublicProductRelease('https://realm.nimi.ai'),true);
  assert.throws(()=>requireMacOSProductUpdateTrust('https://realm.nimi.ai',null),/UPDATE_TRUST_NOT_CONFIGURED/);
  assert.doesNotThrow(()=>requireMacOSProductUpdateTrust('https://realm.nimi.ai','admitted key input'));
  assert.equal(macOSUpdaterBuildPublicKey('http://127.0.0.1:3002','actual publishing key'),'');
  assert.equal(macOSUpdaterBuildPublicKey('https://realm.nimi.ai',null),'');
  const workflow=readFileSync(new URL('../../../.github/workflows/build-macos-production.yml',import.meta.url),'utf8');
  assert.match(workflow,/name: Require sealed product trust before signing work\n\s+if: inputs\.prepare_product \|\| inputs\.realm_target == 'production'/u);
});

test('binary resource data is not executable code', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'nimi-signing-policy-'));
  try {
    const resource = path.join(directory, 'locale.pak');
    writeFileSync(resource, Buffer.from([5, 0, 0, 0, 0, 0, 1, 0]));
    assert.equal(isMacOSMachO(resource), false);
    if (process.platform === 'darwin') assert.equal(isMacOSMachO('/usr/bin/true'), true);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('audio permission follows Home and its AudioService executable, not every Electron or native role', () => {
  const home = '/candidate/Nimi.app';
  assert.equal(macOSAudioCaptureRole(home, home), true);
  assert.equal(macOSAudioCaptureRole(home, path.join(home, 'Contents/MacOS/Nimi')), true);
  assert.equal(macOSAudioCaptureRole(home, path.join(home, 'Contents/Frameworks/Nimi Helper.app/Contents/MacOS/Nimi Helper')), true);
  for (const relative of [
    'Contents/Frameworks/Nimi Helper (Renderer).app/Contents/MacOS/Nimi Helper (Renderer)',
    'Contents/Frameworks/Nimi Helper (GPU).app/Contents/MacOS/Nimi Helper (GPU)',
    'Contents/Frameworks/Nimi Helper (Plugin).app/Contents/MacOS/Nimi Helper (Plugin)',
    'Contents/Frameworks/Nimi Local App Host.app/Contents/MacOS/Nimi Local App Host',
    'Contents/Library/LaunchServices/nimi-runtime',
    'Contents/Resources/nimi-native/protected-local/nimi_shell_protected_local.node',
  ]) assert.equal(macOSAudioCaptureRole(home, path.join(home, relative)), false, relative);
  const host = path.join(home, 'Contents/Frameworks/Nimi Local App Host.app');
  assert.equal(macOSAudioCaptureRole(host, host), false);
});

test('Local App Host media signing stays on the Host and its capture utility', () => {
  const home = path.join('Applications', 'Nimi.app');
  const host = path.join(home, 'Contents/Frameworks/Nimi Local App Host.app');
  assert.equal(macOSLocalAppCaptureRole(host, host), true);
  assert.equal(macOSLocalAppCaptureRole(home, path.join(host, 'Contents/MacOS/Nimi Local App Host')), true);
  assert.equal(macOSLocalAppCaptureRole(home, path.join(host, 'Contents/Frameworks/Nimi Local App Host Helper.app/Contents/MacOS/Nimi Local App Host Helper')), true);
  for (const candidate of [home, path.join(home, 'Contents/Library/LaunchServices/nimi-runtime'),
    path.join(host, 'Contents/Frameworks/Nimi Local App Host Helper (Renderer).app/Contents/MacOS/Nimi Local App Host Helper (Renderer)'),
    path.join(host, 'Contents/Frameworks/Nimi Local App Host Helper (GPU).app/Contents/MacOS/Nimi Local App Host Helper (GPU)')]) {
    assert.equal(macOSLocalAppCaptureRole(home, candidate), false, candidate);
  }
  assert.equal(macOSAudioCaptureRole(home, path.join(host, 'Contents/MacOS/Nimi Local App Host')), false);
});
