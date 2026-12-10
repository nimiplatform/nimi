import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import YAML from 'yaml';
import { initApp } from '../lib/app-doctor-update.mjs';
import {
  adoptAppProject,
  buildAppProject,
  checkAppProject,
  syncAppProject,
  testAppProject,
  validateAppInitialization,
} from '../lib/app-project-lifecycle.mjs';
import {
  SCAFFOLD_LOCK_PATH,
  SCAFFOLD_RETIRED_INTENT_PATH,
} from '../lib/app-scaffold.mjs';
import { appScaffoldVersions, createApp } from '../lib/index.mjs';

function makeTempDir(prefix = 'nimi-app-lifecycle-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function writeValidAppIcon(targetDir, relativePath = 'assets/app-icon.png') {
  const png = new PNG({ width: 256, height: 256 });
  for (let y = 0; y < 256; y += 1) {
    for (let x = 0; x < 256; x += 1) {
      const idx = (256 * y + x) << 2;
      png.data[idx] = (x + y) % 255;
      png.data[idx + 1] = 120;
      png.data[idx + 2] = 220;
      png.data[idx + 3] = 255;
    }
  }
  const dest = path.join(targetDir, relativePath);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, PNG.sync.write(png));
}

function stripRange(spec) {
  return String(spec || '').replace(/^[~^]/u, '');
}

function installFakePnpmState(targetDir, options = {}) {
  const pkg = JSON.parse(readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
  const localOverrides = options.localOverrides || {};
  const overrideInstalledVersions = options.overrideInstalledVersions || {};
  const missingInstalledPackages = new Set(options.missingInstalledPackages || []);
  const importer = { dependencies: {}, devDependencies: {} };
  const packages = {};
  const lockOverrides = {};

  for (const section of ['dependencies', 'devDependencies']) {
    for (const [name, spec] of Object.entries(pkg[section] || {})) {
      const localEntry = localOverrides[name];
      if (localEntry) {
        const archiveSpec = localEntry.tarball;
        const localVersion = localEntry.version || stripRange(spec);
        const integrity = localEntry.integrity || 'sha512-fakeLocalTarballIntegrity==';
        lockOverrides[name] = archiveSpec;
        importer[section][name] = { specifier: archiveSpec, version: archiveSpec };
        packages[`${name}@${archiveSpec}`] = {
          version: localVersion,
          resolution: { tarball: archiveSpec, integrity },
        };
        if (!missingInstalledPackages.has(name)) {
          const pkgDir = path.join(targetDir, 'node_modules', ...name.split('/'));
          mkdirSync(pkgDir, { recursive: true });
          const installedVer = overrideInstalledVersions[name] ?? localVersion;
          writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version: installedVer }, null, 2));
        }
      } else {
        const resolved = options.overrideLockedVersions?.[name] ?? stripRange(spec);
        importer[section][name] = { specifier: spec, version: resolved };
        if (name.startsWith('@nimiplatform/') && !missingInstalledPackages.has(name)) {
          const pkgDir = path.join(targetDir, 'node_modules', ...name.split('/'));
          mkdirSync(pkgDir, { recursive: true });
          const installedVer = overrideInstalledVersions[name] ?? resolved;
          const pkgData = { name, version: installedVer };
          if (name === '@nimiplatform/nimi-coding') {
            pkgData.bin = { nimicoding: './bin/nimicoding.mjs' };
            mkdirSync(path.join(pkgDir, 'bin'), { recursive: true });
            writeFileSync(path.join(pkgDir, 'bin/nimicoding.mjs'), 'console.log(JSON.stringify({ ok: true, summary: {} }));\n');
          }
          writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(pkgData, null, 2));
        }
      }
    }
  }

  const rootLock = {
    lockfileVersion: '9.0',
    ...(Object.keys(lockOverrides).length > 0 ? { overrides: lockOverrides } : {}),
    importers: { '.': importer },
    ...(Object.keys(packages).length > 0 ? { packages } : {}),
  };
  writeFileSync(path.join(targetDir, 'pnpm-lock.yaml'), YAML.stringify(rootLock, { lineWidth: 0 }));

  if (!options.skipModulesYaml) {
    mkdirSync(path.join(targetDir, 'node_modules/.pnpm'), { recursive: true });
    writeFileSync(path.join(targetDir, 'node_modules/.modules.yaml'), 'virtualStoreDir: .pnpm\n');
    const installedLock = options.staleInstalledLock
      ? options.staleInstalledLock(structuredClone(rootLock))
      : rootLock;
    writeFileSync(path.join(targetDir, 'node_modules/.pnpm/lock.yaml'), YAML.stringify(installedLock, { lineWidth: 0 }));
  }
}

function makeRunners(onCommand) {
  const calls = [];
  return {
    calls,
    runNimicodingSync(_targetDir, mode) {
      calls.push({ kind: 'nimicoding', mode });
      return { ok: true, summary: { mode } };
    },
    async runAppCommand(targetDir, command, options) {
      calls.push({ kind: 'command', command, options });
      if (onCommand) return await onCommand(targetDir, command, options);
      return { status: 0, stdout: 'ok\n', stderr: '' };
    },
  };
}

function createAndInitApp(tempRoot, opts = {}) {
  const versions = appScaffoldVersions();
  const targetDir = path.join(tempRoot, opts.folder || 'demo-app');
  createApp(tempRoot, {
    dir: targetDir,
    appId: opts.appId || 'acme.lifecycle',
    name: opts.name || 'Acme Lifecycle',
    carrier: opts.carrier || 'managed-web',
    silent: true,
  });
  const runners = makeRunners(opts.onCommand);
  const workflows = validateAppInitialization(targetDir, versions);
  initApp(tempRoot, { dir: targetDir }, versions, runners, workflows);
  installFakePnpmState(targetDir, opts.pnpm);
  return { targetDir, versions, runners };
}

test('managed-web and web-only full lifecycle: create -> init -> sync -> check -> test -> build (dev & production)', async () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions } = createAndInitApp(tempRoot, { folder: 'managed-web-app' });
    const runners = makeRunners((dir, command) => {
      if (command.includes('build')) {
        mkdirSync(path.join(dir, 'dist/renderer'), { recursive: true });
        writeFileSync(path.join(dir, 'dist/renderer/index.html'), '<!doctype html><html></html>\n');
      }
      return { status: 0, stdout: 'built\n', stderr: '' };
    });

    const synced = syncAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(synced.ok, true);
    assert.equal(synced.dependencyCombination.source, 'mainline');
    assert.deepEqual(synced.carriers, ['managed-web']);

    const checked = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.targets, ['desktop-universal']);
    assert.deepEqual(checked.warnings, []);

    const tested = await testAppProject(tempRoot, { dir: targetDir, json: true }, runners);
    assert.equal(tested.ok, true);
    assert.equal(tested.ownerCommand, 'pnpm run test:app');

    const built = await buildAppProject(tempRoot, { dir: targetDir, json: true }, runners);
    assert.equal(built.ok, true);
    assert.equal(built.target, 'desktop-universal');

    // Production check & build require non-empty summary + valid icon
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, production: true, json: true }, versions, runners),
      /summary must be non-empty/u,
    );
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.locales.en.summary = 'Production ready Nimi app.';
    writeFileSync(manifestPath, YAML.stringify(manifest, { lineWidth: 0 }));
    writeValidAppIcon(targetDir);

    const prodChecked = checkAppProject(tempRoot, { dir: targetDir, production: true, json: true }, versions, runners);
    assert.equal(prodChecked.ok, true);
    assert.equal(prodChecked.production, true);

    const prodBuilt = await buildAppProject(tempRoot, { dir: targetDir, production: true, json: true }, runners);
    assert.equal(prodBuilt.ok, true);
    assert.equal(prodBuilt.target, 'desktop-universal');

    // Web-only carrier: check --production requires public_slug; build --production directs to build:release
    const webCtx = createAndInitApp(tempRoot, { folder: 'web-only-app', appId: 'acme.webonly', carrier: 'web' });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: webCtx.targetDir, production: true, json: true }, versions, runners),
      /requires a hosted public_slug/u,
    );
    const webManifestPath = path.join(webCtx.targetDir, 'nimi.app.yaml');
    const webManifest = YAML.parse(readFileSync(webManifestPath, 'utf8'));
    webManifest.public_slug = 'acme-webonly';
    writeFileSync(webManifestPath, YAML.stringify(webManifest, { lineWidth: 0 }));
    syncAppProject(tempRoot, { dir: webCtx.targetDir, json: true }, versions, runners);
    assert.equal(existsSync(path.join(webCtx.targetDir, '.github/workflows/nimi-web-release.yml')), true);
    const webProdCheck = checkAppProject(tempRoot, { dir: webCtx.targetDir, production: true, json: true }, versions, runners);
    assert.equal(webProdCheck.ok, true);
    await assert.rejects(
      () => buildAppProject(tempRoot, { dir: webCtx.targetDir, production: true, json: true }, runners),
      /use nimi-app check --production and your build:release script/u,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('unconditional node_modules staleness check catches registry and .tgz drift across ALL @nimiplatform/* packages', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot, { folder: 'stale-app' });

    // 1. Stale installed @nimiplatform/sdk version in node_modules
    installFakePnpmState(targetDir, { overrideInstalledVersions: { '@nimiplatform/sdk': '0.1.0' } });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Installed Nimi package is stale: @nimiplatform\/sdk/u,
    );

    // 2. Stale installed @nimiplatform/app-shell version in node_modules
    installFakePnpmState(targetDir, { overrideInstalledVersions: { '@nimiplatform/app-shell': '0.0.1' } });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Installed Nimi package is stale: @nimiplatform\/app-shell/u,
    );

    // 3. Missing node_modules/@nimiplatform/app-shell
    rmSync(path.join(targetDir, 'node_modules/@nimiplatform/app-shell'), { recursive: true, force: true });
    installFakePnpmState(targetDir, { missingInstalledPackages: ['@nimiplatform/app-shell'] });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Nimi package is not installed in node_modules: @nimiplatform\/app-shell/u,
    );

    // 4. Stale node_modules/.pnpm/lock.yaml for registry dependency
    installFakePnpmState(targetDir, {
      staleInstalledLock: (lock) => {
        lock.importers['.'].dependencies['@nimiplatform/sdk'].version = '0.1.0';
        return lock;
      },
    });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Installed Nimi package lock is stale: dependencies\.@nimiplatform\/sdk/u,
    );

    // 5. Missing node_modules/.modules.yaml
    rmSync(path.join(targetDir, 'node_modules'), { recursive: true, force: true });
    installFakePnpmState(targetDir, { skipModulesYaml: true });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /pnpm installation metadata is missing/u,
    );

    // 6. Stale local .tgz integrity between pnpm-lock.yaml and node_modules/.pnpm/lock.yaml
    mkdirSync(path.join(targetDir, 'local-packages'), { recursive: true });
    writeFileSync(path.join(targetDir, 'local-packages/app-shell.tgz'), 'fake-tgz');
    writeFileSync(
      path.join(targetDir, 'pnpm-workspace.yaml'),
      YAML.stringify({ overrides: { '@nimiplatform/app-shell': 'file:local-packages/app-shell.tgz' } }),
    );
    installFakePnpmState(targetDir, {
      localOverrides: {
        '@nimiplatform/app-shell': {
          tarball: 'file:local-packages/app-shell.tgz',
          version: stripRange(versions.appShellVersion),
          integrity: 'sha512-newIntegrity==',
        },
      },
      staleInstalledLock: (lock) => {
        lock.packages['@nimiplatform/app-shell@file:local-packages/app-shell.tgz'].resolution.integrity = 'sha512-oldIntegrity==';
        return lock;
      },
    });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Local Nimi package installation is stale: @nimiplatform\/app-shell/u,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('.tgz local overrides are allowed in dev check/build and HARD-BLOCKED in check/build --production', async () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions } = createAndInitApp(tempRoot, { folder: 'tgz-gate-app' });
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.locales.en.summary = 'App testing local tgz gates.';
    writeFileSync(manifestPath, YAML.stringify(manifest, { lineWidth: 0 }));
    writeValidAppIcon(targetDir);

    mkdirSync(path.join(targetDir, 'local-packages'), { recursive: true });
    writeFileSync(path.join(targetDir, 'local-packages/app-shell.tgz'), 'fake-tgz-bytes');
    writeFileSync(
      path.join(targetDir, 'pnpm-workspace.yaml'),
      YAML.stringify({ overrides: { '@nimiplatform/app-shell': 'file:local-packages/app-shell.tgz' } }),
    );
    installFakePnpmState(targetDir, {
      localOverrides: {
        '@nimiplatform/app-shell': {
          tarball: 'file:local-packages/app-shell.tgz',
          version: stripRange(versions.appShellVersion),
        },
      },
    });

    const runners = makeRunners((dir) => {
      mkdirSync(path.join(dir, 'dist/renderer'), { recursive: true });
      writeFileSync(path.join(dir, 'dist/renderer/index.html'), '<!doctype html><html></html>\n');
      return { status: 0, stdout: '', stderr: '' };
    });

    // Dev check & build allow local .tgz overrides
    const devCheck = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(devCheck.ok, true);
    const devBuild = await buildAppProject(tempRoot, { dir: targetDir, json: true }, runners);
    assert.equal(devBuild.ok, true);

    // Production check & build hard-block local .tgz overrides
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, production: true, json: true }, versions, runners),
      /Production release preflight requires published registry dependencies/u,
    );
    await assert.rejects(
      () => buildAppProject(tempRoot, { dir: targetDir, production: true, json: true }, runners),
      /requires published Nimi dependencies/iu,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('retired legacy scaffold state files fail closed across every lifecycle command', async () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot, { folder: 'retired-state-app' });
    for (const retiredRel of [
      '.nimi/scaffold.lock.json',
      SCAFFOLD_RETIRED_INTENT_PATH,
      '.nimi/config/app-identity.yaml',
      '.nimi/config/build-profile.yaml',
      '.nimi/admission/submission.yaml',
      '.nimi/contracts/scaffold-boundary.yaml',
    ]) {
      const fullPath = path.join(targetDir, retiredRel);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, 'retired: true\n');
      assert.throws(() => syncAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners), /Retired legacy scaffold file is unsupported/u);
      assert.throws(() => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners), /Retired legacy scaffold file is unsupported/u);
      await assert.rejects(() => testAppProject(tempRoot, { dir: targetDir, json: true }, runners), /Retired legacy scaffold file is unsupported/u);
      await assert.rejects(() => buildAppProject(tempRoot, { dir: targetDir, json: true }, runners), /Retired legacy scaffold file is unsupported/u);
      rmSync(fullPath);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('adoptAppProject supports native apps with optional build.targets and build.test_command and rejects retired build_profile input', async () => {
  const tempRoot = makeTempDir();
  try {
    const versions = appScaffoldVersions();
    const targetDir = path.join(tempRoot, 'adopted-native');
    mkdirSync(path.join(targetDir, 'src'), { recursive: true });
    writeFileSync(path.join(targetDir, 'NIMI_APP.md'), '# Adopted Native App\n\nRuns on Nimi.\n');
    writeFileSync(path.join(targetDir, 'LICENSE'), 'Copyright (c) 2026 Existing Author\n');
    writeFileSync(path.join(targetDir, 'index.html'), '<!doctype html><html><body><nimi-shell></nimi-shell></body></html>\n');
    writeFileSync(path.join(targetDir, 'src/main.ts'), "import '@nimiplatform/app-shell/runtime';\nexport const ok = true;\n");
    writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({
      name: 'adopted-native',
      version: '1.0.0',
      private: true,
      license: 'MIT',
      type: 'module',
      packageManager: versions.packageManager,
      scripts: {
        'dev:renderer': 'vite --host 127.0.0.1 --port 1455 --strictPort',
        'build:electron': 'node -e "process.exit(0)"',
        'build:electron:production': 'node -e "process.exit(0)"',
      },
      dependencies: {
        '@nimiplatform/sdk': versions.sdkVersion,
        '@nimiplatform/app-shell': versions.appShellVersion,
        '@nimiplatform/kit': versions.kitVersion,
      },
      devDependencies: {
        '@nimiplatform/app-tools': versions.appToolsVersion,
        '@nimiplatform/nimi-coding': versions.nimicodingVersion,
      },
    }, null, 2));

    const manifestObj = {
      schema_version: 2,
      app_id: 'acme.adopted-native',
      profile: 'standalone',
      manifest_role: 'submitted-input',
      carriers: ['native'],
      locales: { en: { display_name: 'Adopted Native', summary: 'Existing Electron app.' } },
      app_access: ['runtime.consume'],
      storage_policy: { kind: 'nimi-mediated-default' },
      local_development: { electron: { renderer_origin: 'http://127.0.0.1:1455' } },
    };

    // Retired build_profile in adoption --input is rejected
    const badInput = path.join(tempRoot, 'bad-adopt.json');
    writeFileSync(badInput, JSON.stringify({ manifest: manifestObj, build_profile: { targets: {} } }));
    assert.throws(
      () => adoptAppProject(tempRoot, { dir: targetDir, input: badInput, json: true }, versions, makeRunners()),
      /adoption input contains unsupported field: build_profile/u,
    );

    // Valid { manifest } adoption succeeds without creating a scaffold lock
    const goodInput = path.join(tempRoot, 'good-adopt.json');
    writeFileSync(goodInput, JSON.stringify({ manifest: manifestObj }));
    const adopted = adoptAppProject(tempRoot, { dir: targetDir, input: goodInput, json: true }, versions, makeRunners());
    assert.equal(adopted.ok, true);
    assert.equal(adopted.managed, false);
    assert.equal(existsSync(path.join(targetDir, SCAFFOLD_LOCK_PATH)), false);
    assert.equal(existsSync(path.join(targetDir, '.github/workflows/nimi-app-release.yml')), true);
    assert.equal(existsSync(path.join(targetDir, '.agents/skills/nimi-app-lifecycle/SKILL.md')), true);
    assert.equal(readFileSync(path.join(targetDir, 'LICENSE'), 'utf8'), 'Copyright (c) 2026 Existing Author\n');

    installFakePnpmState(targetDir);
    const checked = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, makeRunners());
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.targets, ['macos-aarch64', 'windows-x86_64']);

    // Optional build.test_command for native: testAppProject skips cleanly instead of failing
    const tested = await testAppProject(tempRoot, { dir: targetDir, json: true }, makeRunners());
    assert.equal(tested.ok, true);
    assert.equal(tested.skipped, true);
    assert.equal(tested.ownerCommand, null);

    // Optional build.targets for native: buildAppProject infers host Electron target & payload entry
    const isWin = process.platform === 'win32' && process.arch === 'x64';
    const isMac = process.platform === 'darwin' && process.arch === 'arm64';
    if (isWin || isMac) {
      const expectedTarget = isWin ? 'windows-x86_64' : 'macos-aarch64';
      const buildRunners = makeRunners((dir) => {
        if (isWin) {
          const exePath = path.join(dir, 'dist-electron-package/adopted-native-shell-win32-x64/adopted-native-shell.exe');
          mkdirSync(path.dirname(exePath), { recursive: true });
          writeFileSync(exePath, 'MZ');
        } else {
          const binPath = path.join(dir, 'dist-electron-package/adopted-native-shell-darwin-arm64/adopted-native-shell.app/Contents/MacOS/adopted-native-shell');
          mkdirSync(path.dirname(binPath), { recursive: true });
          writeFileSync(binPath, 'mach-o');
        }
        return { status: 0, stdout: '', stderr: '' };
      });
      const built = await buildAppProject(tempRoot, { dir: targetDir, json: true }, buildRunners);
      const projectionPath = path.join(targetDir, '.nimi/local/electron-host.json');
      const projected = JSON.parse(readFileSync(projectionPath, 'utf8'));
      const declaration = YAML.parse(readFileSync(path.join(targetDir, 'nimi.app.yaml'), 'utf8'));
      assert.equal(projected.appId, declaration.app_id);
      assert.deepEqual(projected.aiSlots.map(slot => slot.slotId), (declaration.ai_slots ?? []).map(slot => slot.slot_id));
      assert.equal(built.ok, true);
      assert.equal(built.target, expectedTarget);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('AST checks in checkAppProject enforce hard errors, emit non-blocking warnings, and allow third-party /api/* fetches', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot, { folder: 'ast-lifecycle-app' });
    const indexPath = path.join(targetDir, 'index.html');
    const mainPath = path.join(targetDir, 'src/main.ts');
    const origIndex = readFileSync(indexPath, 'utf8');
    const origMain = readFileSync(mainPath, 'utf8');

    // 1. Third-party relative /api/* fetches and WebSocket pass with ZERO errors or warnings
    writeFileSync(mainPath, `${origMain}\nexport async function load() { await fetch('/api/items'); new WebSocket('/ws/live'); }\n`);
    const clean = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(clean.ok, true);
    assert.deepEqual(clean.warnings, []);

    // 2. Hard error on <nimi-model-pill slot="main">
    writeFileSync(indexPath, origIndex.replace('<nimi-shell></nimi-shell>', '<nimi-shell></nimi-shell><nimi-model-pill slot="main"></nimi-model-pill>'));
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App AST check failed.*slot-id/u,
    );
    writeFileSync(indexPath, origIndex);

    // 3. Hard error on @nimiplatform/app-shell/runtime inside managed-web
    writeFileSync(mainPath, `import '@nimiplatform/app-shell/runtime';\n${origMain}`);
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App AST check failed.*@nimiplatform\/app-shell\/runtime/u,
    );

    // 4. Hard error on deleted legacy SDK/Kit symbols (NimiAppClient)
    writeFileSync(mainPath, `import { NimiAppClient } from '@nimiplatform/sdk';\nvoid NimiAppClient;\n`);
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App AST check failed.*NimiAppClient/u,
    );

    // 5. Warning (surface_tone_mismatch) does NOT fail checkAppProject, and hub-managed ai_slots do NOT warn
    writeFileSync(mainPath, origMain);
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.surface_tone = 'dark';
    manifest.ai_slots.push({ slot_id: 'embed_slot', capability_contract: 'text.embed' });
    writeFileSync(manifestPath, YAML.stringify(manifest, { lineWidth: 0 }));
    writeFileSync(indexPath, origIndex.replace('body {', 'body { background: #ffffff;'));
    const withWarnings = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(withWarnings.ok, true);
    const codes = withWarnings.warnings.map((w) => w.code);
    assert.equal(codes.includes('unused_ai_slot'), false);
    assert.ok(codes.includes('surface_tone_mismatch'), `expected surface_tone_mismatch warning, got: ${JSON.stringify(codes)}`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('single mainline dependency enforcement, parallel workflow guard, and scripts/pack.mjs rejection', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot, { folder: 'guard-app' });

    // 1. Outdated SDK version in package.json is rejected (no historical multi-RC fallback)
    const pkgPath = path.join(targetDir, 'package.json');
    const originalPkg = readFileSync(pkgPath, 'utf8');
    const outdatedPkg = JSON.parse(originalPkg);
    outdatedPkg.dependencies['@nimiplatform/sdk'] = '0.20.0';
    writeFileSync(pkgPath, `${JSON.stringify(outdatedPkg, null, 2)}\n`);
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /single mainline contract|must be/iu,
    );

    // syncAppProject restores the single mainline contract cleanly
    const synced = syncAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(synced.ok, true);
    assert.equal(JSON.parse(readFileSync(pkgPath, 'utf8')).dependencies['@nimiplatform/sdk'], versions.sdkVersion);
    installFakePnpmState(targetDir);

    // 2. Parallel GitHub release workflow is rejected
    const parallelWorkflow = path.join(targetDir, '.github/workflows/custom-release.yml');
    writeFileSync(parallelWorkflow, 'name: custom\non: push\njobs:\n  pub:\n    runs-on: ubuntu-latest\n    steps:\n      - run: gh release create v1.0.0\n');
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Parallel App production workflow is forbidden/u,
    );
    rmSync(parallelWorkflow);

    // 3. App-local scripts/pack.mjs is forbidden
    mkdirSync(path.join(targetDir, 'scripts'), { recursive: true });
    writeFileSync(path.join(targetDir, 'scripts/pack.mjs'), 'console.log("bypass");\n');
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App-local scripts\/pack\.mjs is forbidden/u,
    );
    rmSync(path.join(targetDir, 'scripts/pack.mjs'));

    // 4. Retired doctor script fails check
    const retiredPkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    retiredPkg.scripts.doctor = 'nimi-app doctor';
    writeFileSync(pkgPath, `${JSON.stringify(retiredPkg, null, 2)}\n`);
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /retains a retired nimi-app command/u,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
