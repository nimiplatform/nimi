import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import {
  aggregateAppTargetCandidates,
  hashAppArchive,
  packAppTarget,
  readNimiAppArchive,
  writeNimiAppArchive,
} from '../lib/app-pack.mjs';
import { SCAFFOLD_LOCK_PATH, SCAFFOLD_RETIRED_INTENT_PATH } from '../lib/app-scaffold.mjs';
import { validateManifestDesktop } from '../lib/desktop-window.mjs';
import { isManagedWebProject } from '../scripts/dev-shell.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(testDir, '..', 'bin', 'nimi-app.mjs');

function runCli(args, cwd, env = process.env) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: 'utf8',
    env,
  });
}

function writeFakeNimicodingAndLock(target) {
  const pkg = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8'));
  const codingPackage = path.join(target, 'node_modules', '@nimiplatform', 'nimi-coding');
  mkdirSync(path.join(codingPackage, 'bin'), { recursive: true });
  writeFileSync(
    path.join(codingPackage, 'package.json'),
    JSON.stringify({
      name: '@nimiplatform/nimi-coding',
      version: pkg.devDependencies['@nimiplatform/nimi-coding'].replace(/^\^/u, ''),
      bin: { nimicoding: 'bin/nimicoding.mjs' },
    }),
  );
  writeFileSync(
    path.join(codingPackage, 'bin', 'nimicoding.mjs'),
    [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'if (process.argv.slice(2).join(" ") === "sync --apply --json") {',
      '  mkdirSync(".nimi/methodology", { recursive: true });',
      '  writeFileSync(".nimi/methodology/authority-authoring.yaml", "source: test\\n");',
      '}',
      'process.stdout.write(JSON.stringify({ ok: true, summary: { total: 1, created: 1 } }) + "\\n");',
      '',
    ].join('\n'),
  );
  const importer = {};
  for (const sectionName of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const entries = Object.entries(pkg[sectionName] || {});
    if (entries.length === 0) continue;
    importer[sectionName] = Object.fromEntries(
      entries.map(([name, specifier]) => [name, { specifier, version: specifier.replace(/^[~^]/u, '') }]),
    );
    for (const [name, specifier] of entries) {
      if (!name.startsWith('@nimiplatform/') || name === '@nimiplatform/nimi-coding') continue;
      const pkgDir = path.join(target, 'node_modules', ...name.split('/'));
      mkdirSync(pkgDir, { recursive: true });
      const installed = { name, version: specifier.replace(/^[~^]/u, '') };
      if (name === '@nimiplatform/app-shell') {
        installed.main = './dist/index.js';
        mkdirSync(path.join(pkgDir, 'dist/browser'), { recursive: true });
        writeFileSync(path.join(pkgDir, 'dist/index.js'), '');
        writeFileSync(path.join(pkgDir, 'dist/browser/shell.js'), '');
      }
      writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(installed));
    }
  }
  const lockText = stringifyYaml({ lockfileVersion: '9.0', importers: { '.': importer } });
  writeFileSync(path.join(target, 'pnpm-lock.yaml'), lockText);
  mkdirSync(path.join(target, 'node_modules', '.pnpm'), { recursive: true });
  writeFileSync(path.join(target, 'node_modules', '.modules.yaml'), stringifyYaml({ virtualStoreDir: '.pnpm' }));
  writeFileSync(path.join(target, 'node_modules', '.pnpm', 'lock.yaml'), lockText);
}

function createManagedWebPackFixture(options = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-managed-web-pack-'));
  const outputDir = options.payloadPath || 'dist/renderer';
  mkdirSync(path.join(root, ...outputDir.split('/'), 'assets'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    `${JSON.stringify({ name: 'example-managed-web', version: options.version || '0.1.12', license: 'Apache-2.0', private: true }, null, 2)}\n`,
  );
  writeFileSync(path.join(root, 'LICENSE'), 'Apache License 2.0\n');
  writeFileSync(path.join(root, 'icon.png'), PNG.sync.write({ width: 128, height: 128, data: Buffer.alloc(128 * 128 * 4, 255) }));
  writeFileSync(path.join(root, 'NIMI_APP.md'), '# Example Managed Web App\nUse the app.\n');
  writeFileSync(path.join(root, 'RELEASE_NOTES.md'), 'Release 0.1.12.\n');
  const manifestDoc = {
    schema_version: 2,
    app_id: 'example.managed-web',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['managed-web'],
    locales: {
      en: {
        display_name: 'Example Managed Web',
        summary: 'A lightweight managed-web App.',
      },
    },
    surface_tone: 'auto',
    ...(options.crossOriginIsolation !== undefined ? { cross_origin_isolation: options.crossOriginIsolation } : {}),
    app_access: ['runtime.consume'],
    ai_slots: [
      { slot_id: 'main', capability_contract: 'text.generate', label: 'Main Model', required: true },
    ],
    storage_policy: options.storagePolicy || { kind: 'nimi-mediated-default' },
    build: {
      output_dir: outputDir,
      build_command: 'pnpm run build',
      test_command: 'node --test',
    },
    ...(options.desktop === undefined ? {
      desktop: {
        window: {
          width: 1320,
          height: 900,
          min_width: 390,
          min_height: 620,
          title_bar_style: 'hidden',
        },
      },
    } : options.desktop === null ? {} : { desktop: options.desktop }),
    metadata: {
      icon: 'icon.png',
      release_notes: 'RELEASE_NOTES.md',
    },
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifestDoc));
  writeFileSync(path.join(root, ...outputDir.split('/'), 'index.html'), '<!doctype html><html><body>ok</body></html>\n');
  writeFileSync(path.join(root, ...outputDir.split('/'), 'assets', 'app.js'), 'export const ready = true;\n');
  return root;
}

test('default create produces clean <10-file managed-web @nimiplatform/app-shell starter and survives init/sync/check with custom desktop.window', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'nimi-managed-web-create-'));
  const target = path.join(tempRoot, 'app');
  try {
    const created = runCli([
      'create', '--dir', target, '--app-id', 'acme.shijing-like', '--title', 'Shijing Like', '--json',
    ], tempRoot);
    assert.equal(created.status, 0, created.stderr);
    const createdPayload = JSON.parse(created.stdout);
    assert.ok(createdPayload.createFileCount < 10, `expected <10 starter files, got ${createdPayload.createFileCount}`);
    assert.deepEqual(createdPayload.carriers, ['managed-web']);

    assert.equal(existsSync(path.join(target, 'src-electron')), false);
    assert.equal(existsSync(path.join(target, 'tsconfig.electron.json')), false);
    assert.equal(existsSync(path.join(target, 'scripts', 'package-electron-production.mjs')), false);
    assert.equal(existsSync(path.join(target, SCAFFOLD_RETIRED_INTENT_PATH)), false);
    assert.equal(existsSync(path.join(target, '.nimi/config/build-profile.yaml')), false);

    const pkg = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8'));
    assert.equal(pkg.main, undefined);
    assert.ok(pkg.dependencies['@nimiplatform/app-shell']);
    assert.ok(pkg.dependencies['@nimiplatform/sdk']);
    assert.equal(pkg.dependencies['@nimiplatform/kit'], undefined);
    assert.equal(pkg.devDependencies.electron, undefined);
    assert.equal(pkg.devDependencies['@electron/packager'], undefined);
    assert.equal(pkg.scripts.postinstall, undefined);
    assert.equal(pkg.scripts['build:electron'], undefined);
    assert.equal(pkg.scripts.build, 'tsc --noEmit && vite build');
    assert.equal(pkg.scripts.dev, 'nimi-app dev --shell electron');

    const viteConfig = readFileSync(path.join(target, 'vite.config.ts'), 'utf8');
    assert.match(viteConfig, /nimiAppVitePlugin/);
    assert.match(viteConfig, /outDir: 'dist\/renderer'/);
    assert.match(viteConfig, /emptyOutDir: true/);

    const indexHtml = readFileSync(path.join(target, 'index.html'), 'utf8');
    assert.match(indexHtml, /<nimi-shell><\/nimi-shell>/);
    assert.doesNotMatch(indexHtml, /<nimi-status-pill/);
    assert.doesNotMatch(indexHtml, /<nimi-model-pill/);

    const manifest = parseYaml(readFileSync(path.join(target, 'nimi.app.yaml'), 'utf8'));
    assert.equal(manifest.schema_version, 2);
    assert.deepEqual(manifest.carriers, ['managed-web']);
    assert.equal(manifest.version, undefined);
    assert.equal(manifest.platform, undefined);
    assert.equal(manifest.locales.en.display_name, 'Shijing Like');
    assert.equal(manifest.ai_slots[0].slot_id, 'main');
    assert.deepEqual(manifest.desktop, { window: { title_bar_style: 'hidden' } });

    writeFakeNimicodingAndLock(target);
    const initialized = runCli(['init', '--dir', target], tempRoot);
    assert.equal(initialized.status, 0, initialized.stderr);

    const workflow = readFileSync(path.join(target, '.github/workflows/nimi-app-release.yml'), 'utf8');
    const route = parseYaml(workflow).jobs.policy.steps.find(step => step.id === 'matrix');
    const output = path.join(tempRoot, 'matrix');
    const selected = spawnSync(process.execPath, ['-e', route.run], {
      cwd: target, env: { DECLARED_TARGETS: '["desktop-universal"]', GITHUB_OUTPUT: output },
    });
    assert.equal(selected.status, 0, selected.stderr.toString());
    assert.deepEqual(JSON.parse(readFileSync(output, 'utf8').slice('matrix='.length)).include, [
      { target: 'desktop-universal', runner: 'ubuntu-latest' },
    ]);
    assert.doesNotMatch(workflow, /storefront-media\.zip/);

    const lock = JSON.parse(readFileSync(path.join(target, SCAFFOLD_LOCK_PATH), 'utf8'));
    assert.deepEqual(lock.carriers, ['managed-web']);

    // Author customizes desktop.window, surface_tone, and ai_slots; sync & check preserve them without drift.
    manifest.desktop = {
      window: { width: 1320, height: 900, min_width: 390, min_height: 620, title_bar_style: 'hidden' },
    };
    manifest.surface_tone = 'dark';
    writeFileSync(path.join(target, 'nimi.app.yaml'), stringifyYaml(manifest));
    const synced = runCli(['sync', '--dir', target], tempRoot);
    assert.equal(synced.status, 0, synced.stderr);
    const checked = runCli(['check', '--dir', target], tempRoot);
    assert.equal(checked.status, 0, checked.stderr);
    const afterSync = parseYaml(readFileSync(path.join(target, 'nimi.app.yaml'), 'utf8'));
    assert.deepEqual(afterSync.desktop, manifest.desktop);
    assert.equal(afterSync.surface_tone, 'dark');

    // Invalid desktop.window fails check closed.
    manifest.desktop = { window: { width: 500, min_width: 600 } };
    writeFileSync(path.join(target, 'nimi.app.yaml'), stringifyYaml(manifest));
    const invalidCheck = runCli(['check', '--dir', target], tempRoot);
    assert.notEqual(invalidCheck.status, 0);
    assert.match(invalidCheck.stderr, /min_width/u);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('create rejects retired --features and --platform flags pre-write', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'nimi-managed-web-retired-'));
  const rejectedTarget = path.join(tempRoot, 'rejected-app');
  try {
    const feat = runCli(['create', '--dir', rejectedTarget, '--features', 'studio-create'], tempRoot);
    assert.notEqual(feat.status, 0);
    assert.match(feat.stderr, /--features is retired/u);
    assert.equal(existsSync(rejectedTarget), false, 'must fail before writing files');

    const plat = runCli(['create', '--dir', rejectedTarget, '--platform', 'web'], tempRoot);
    assert.notEqual(plat.status, 0);
    assert.match(plat.stderr, /--platform is retired on create/u);
    assert.equal(existsSync(rejectedTarget), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('managed-web pack is byte-identical across consecutive runs, projects v2 ai_slots/carriers/surface_tone, and enforces SEC-4 red lines', async () => {
  const root = createManagedWebPackFixture();
  try {
    const first = await packAppTarget(root, { target: 'desktop-universal', production: true });
    const firstBytes = readFileSync(first.artifactPath);
    const second = await packAppTarget(root, { target: 'desktop-universal', production: true });
    const secondBytes = readFileSync(second.artifactPath);
    assert.equal(first.sha256, second.sha256);
    assert.equal(Buffer.compare(firstBytes, secondBytes), 0, 'consecutive packs must produce identical bytes');

    const entries = readNimiAppArchive(firstBytes);
    assert.equal(entries.get('payload/index.html')?.mode, 0o644);
    assert.equal([...entries.keys()].some((name) => name.includes('nimi-app/')), false, 'must never self-nest dist/nimi-app');
    const manifest = JSON.parse(entries.get('manifest.json').bytes.toString('utf8'));
    assert.equal(manifest.target_id, 'desktop-universal');
    assert.equal(manifest.os, 'any');
    assert.equal(manifest.arch, 'any');
    assert.deepEqual(manifest.native_trust, { posture: 'nimi-managed-carrier', certificate_subject: null });
    assert.deepEqual(manifest.execution_profile, { launch_mode: 'nimi-managed-web-v1' });
    const declaration = parseYaml(entries.get('nimi.app.yaml').bytes.toString('utf8'));
    assert.equal(declaration.schema_version, 2);
    assert.deepEqual(declaration.carriers, ['managed-web']);
    assert.equal(declaration.ai_slots[0].slot_id, 'main');
    assert.deepEqual(declaration.desktop, {
      window: { width: 1320, height: 900, min_width: 390, min_height: 620, title_bar_style: 'hidden' },
    });
    const appInfo = JSON.parse(entries.get('app-info.json').bytes.toString('utf8'));
    assert.deepEqual(appInfo.carriers, ['managed-web']);
    assert.equal(appInfo.ai_slots[0].slot_id, 'main');
    assert.deepEqual(appInfo.capability_contract_refs, ['text.generate']);
    assert.equal(Object.hasOwn(appInfo, 'desktop'), false, 'app-info.json omits desktop window geometry');

    const aggregate = await aggregateAppTargetCandidates(root);
    assert.equal(aggregate.targets.length, 1);
    assert.equal(aggregate.targets[0].target_id, 'desktop-universal');

    // Tampering payload/index.html to 0o755 fails aggregate verification.
    const tampered = new Map([...entries.entries()]);
    tampered.set('payload/index.html', { bytes: entries.get('payload/index.html').bytes, mode: 0o755 });
    const tamperedArchive = writeNimiAppArchive([...tampered.entries()].map(([name, value]) => ({ name, ...value })));
    writeFileSync(first.artifactPath, tamperedArchive);
    const targetMeta = JSON.parse(readFileSync(first.metadataPath, 'utf8'));
    targetMeta.size = tamperedArchive.length;
    targetMeta.sha256 = hashAppArchive(tamperedArchive);
    writeFileSync(first.metadataPath, JSON.stringify(targetMeta));
    await assert.rejects(() => aggregateAppTargetCandidates(root), /missing or not 0644/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('managed-web pack and aggregation enforce snapshot path, directory, and forbidden __nimi/_releases HTML constraints', async (t) => {
  const root = createManagedWebPackFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const deepest = path.join(root, 'dist', 'renderer', ...Array(63).fill('d'));
  mkdirSync(deepest, { recursive: true });
  writeFileSync(path.join(deepest, 'asset.txt'), 'boundary');
  const packaged = await packAppTarget(root, { target: 'desktop-universal' });
  assert.equal((await aggregateAppTargetCandidates(root)).targets.length, 1);

  mkdirSync(path.join(deepest, 'extra'));
  writeFileSync(path.join(deepest, 'extra', 'asset.txt'), 'over depth');
  await assert.rejects(() => packAppTarget(root, { target: 'desktop-universal' }), /directory depth exceeds 64/u);
  rmSync(path.join(deepest, 'extra'), { recursive: true, force: true });

  // Forbidden __nimi/** payload entry fails pack
  mkdirSync(path.join(root, 'dist', 'renderer', '__nimi', 'shell'), { recursive: true });
  writeFileSync(path.join(root, 'dist', 'renderer', '__nimi', 'shell', 'spoof.js'), 'bad');
  await assert.rejects(() => packAppTarget(root, { target: 'desktop-universal' }), /reserved __nimi\//u);
  rmSync(path.join(root, 'dist', 'renderer', '__nimi'), { recursive: true, force: true });

  const entries = [...readNimiAppArchive(readFileSync(packaged.artifactPath))]
    .map(([name, entry]) => ({ name, ...entry }));
  const metadata = JSON.parse(readFileSync(packaged.metadataPath, 'utf8'));
  async function checkAggregate(extra, expectedError) {
    const bytes = writeNimiAppArchive([...entries, ...extra]);
    writeFileSync(packaged.artifactPath, bytes);
    writeFileSync(packaged.metadataPath, JSON.stringify({ ...metadata, size: bytes.length, sha256: hashAppArchive(bytes) }));
    await assert.rejects(() => aggregateAppTargetCandidates(root), expectedError);
  }
  await checkAggregate([
    { name: 'payload/Straße.txt', mode: 0o644, bytes: Buffer.from('lower') },
    { name: 'payload/STRAẞE.txt', mode: 0o644, bytes: Buffer.from('upper') },
  ], /path collision/u);

  assert.throws(
    () => writeNimiAppArchive([...entries, { name: `payload/${'d/'.repeat(64)}asset.txt`, mode: 0o644, bytes: Buffer.alloc(0) }]),
    /directory depth exceeds 64/u,
  );
  const wideTree = Array.from({ length: 160 }, (_, group) => ({
    name: `payload/group${group}/${'d/'.repeat(62)}asset.txt`, mode: 0o644, bytes: Buffer.alloc(0),
  }));
  await checkAggregate(wideTree, /exceeds 10000 directories/u);
});

test('managed-web pack rejects overlapping output directory, app-owned-os-storage, Windows reserved names, invalid semver, and >64 MiB payloads', async () => {
  const overlapRoot = createManagedWebPackFixture({ payloadPath: 'dist' });
  try {
    writeFileSync(path.join(overlapRoot, 'dist', 'index.html'), '<html></html>');
    await assert.rejects(() => packAppTarget(overlapRoot, { target: 'desktop-universal' }), /must not overlap dist\/nimi-app/u);
  } finally {
    rmSync(overlapRoot, { recursive: true, force: true });
  }

  const storageRoot = createManagedWebPackFixture({
    storagePolicy: {
      kind: 'app-owned-os-storage',
      os_storage_disclosure: [{ path_pattern: '~/data', purpose: 'cache', expected_size_band: '<10MiB' }],
    },
  });
  try {
    await assert.rejects(() => packAppTarget(storageRoot, { target: 'desktop-universal' }), /nimi-mediated-default/u);
  } finally {
    rmSync(storageRoot, { recursive: true, force: true });
  }

  assert.throws(() => validateManifestDesktop({ extra: true }), /unsupported field/u);
  assert.throws(() => validateManifestDesktop({ window: { title_bar_style: 'frameless' } }), /native.*hidden/u);
  assert.throws(() => validateManifestDesktop({ window: { width: 399 } }), /400 and 2560/u);
  assert.throws(() => validateManifestDesktop({ window: { width: 420 } }), /min_width/u);
  assert.throws(
    () => validateManifestDesktop({ window: { width: 1280 } }, 'nimi.app.yaml', 'desktop:\n  window:\n    width: 1280.0\n'),
    /base-10 YAML integer/u,
  );

  const badRoot = createManagedWebPackFixture();
  try {
    writeFileSync(path.join(badRoot, 'dist', 'renderer', 'CON.js'), 'bad');
    await assert.rejects(() => packAppTarget(badRoot, { target: 'desktop-universal' }), /invalid Windows segment/u);
  } finally {
    rmSync(badRoot, { recursive: true, force: true });
  }

  const badSemverRoot = createManagedWebPackFixture({ version: '0.1.12-01' });
  try {
    await assert.rejects(() => packAppTarget(badSemverRoot, { target: 'desktop-universal' }), /exact semantic version/u);
  } finally {
    rmSync(badSemverRoot, { recursive: true, force: true });
  }

  const hugeRoot = createManagedWebPackFixture();
  try {
    writeFileSync(path.join(hugeRoot, 'dist', 'renderer', 'huge.bin'), Buffer.alloc(64 * 1024 * 1024 + 1));
    await assert.rejects(() => packAppTarget(hugeRoot, { target: 'desktop-universal' }), /exceeds 67108864 bytes/u);
  } finally {
    rmSync(hugeRoot, { recursive: true, force: true });
  }
});

test('dev-shell detects managed-web projects from nimi.app.yaml v2 carriers without build-profile.yaml', async () => {
  const managedRoot = createManagedWebPackFixture();
  const nativeRoot = mkdtempSync(path.join(os.tmpdir(), 'nimi-native-dev-check-'));
  try {
    writeFileSync(
      path.join(nativeRoot, 'nimi.app.yaml'),
      stringifyYaml({
        schema_version: 2,
        app_id: 'example.native',
        carriers: ['native'],
        locales: { en: { display_name: 'Native', summary: '' } },
        app_access: ['runtime.consume'],
        storage_policy: { kind: 'nimi-mediated-default' },
      }),
    );
    assert.equal(await isManagedWebProject(managedRoot), true);
    assert.equal(await isManagedWebProject(nativeRoot), false);
  } finally {
    rmSync(managedRoot, { recursive: true, force: true });
    rmSync(nativeRoot, { recursive: true, force: true });
  }
});

test('cross_origin_isolation validates boolean/carrier rules, survives sync/check, and propagates into .nimiapp packaged declaration', async (t) => {
  const { parseAppManifestV2 } = await import('../lib/app-manifest-v2.mjs');
  const baseManifest = {
    schema_version: 2,
    app_id: 'example.audio-studio',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['managed-web'],
    locales: { en: { display_name: 'Audio Studio', summary: 'DAW' } },
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
  };
  assert.equal(parseAppManifestV2(baseManifest).cross_origin_isolation, false);
  assert.equal(parseAppManifestV2({ ...baseManifest, cross_origin_isolation: false }).cross_origin_isolation, false);
  assert.equal(parseAppManifestV2({ ...baseManifest, cross_origin_isolation: true }).cross_origin_isolation, true);
  assert.equal(parseAppManifestV2({ ...baseManifest, carriers: ['web'], cross_origin_isolation: true }).cross_origin_isolation, true);
  assert.equal(parseAppManifestV2({ ...baseManifest, carriers: ['native'], cross_origin_isolation: false }).cross_origin_isolation, false);

  for (const invalid of ['true', 'false', 1, 0, null, {}, []]) {
    assert.throws(
      () => parseAppManifestV2({ ...baseManifest, cross_origin_isolation: invalid }),
      /cross_origin_isolation must be a boolean/u,
    );
  }
  assert.throws(
    () => parseAppManifestV2({ ...baseManifest, carriers: ['native'], cross_origin_isolation: true }),
    /requires a managed-web or web carrier/u,
  );
  assert.throws(
    () => parseAppManifestV2({ ...baseManifest, carriers: ['mobile'], cross_origin_isolation: true }),
    /requires a managed-web or web carrier/u,
  );

  // Pack with cross_origin_isolation: true carries it into archived nimi.app.yaml and passes aggregate.
  const isolatedRoot = createManagedWebPackFixture({ crossOriginIsolation: true });
  t.after(() => rmSync(isolatedRoot, { recursive: true, force: true }));
  const packed = await packAppTarget(isolatedRoot, { target: 'desktop-universal', production: true });
  const entries = readNimiAppArchive(readFileSync(packed.artifactPath));
  const archivedDecl = parseYaml(entries.get('nimi.app.yaml').bytes.toString('utf8'));
  assert.equal(archivedDecl.cross_origin_isolation, true);
  assert.equal((await aggregateAppTargetCandidates(isolatedRoot)).targets.length, 1);

  // Pack without cross_origin_isolation omits it from archived nimi.app.yaml.
  const defaultRoot = createManagedWebPackFixture();
  t.after(() => rmSync(defaultRoot, { recursive: true, force: true }));
  const defaultPacked = await packAppTarget(defaultRoot, { target: 'desktop-universal', production: true });
  const defaultEntries = readNimiAppArchive(readFileSync(defaultPacked.artifactPath));
  const defaultDecl = parseYaml(defaultEntries.get('nimi.app.yaml').bytes.toString('utf8'));
  assert.equal(defaultDecl.cross_origin_isolation, undefined);

  // Tampering cross_origin_isolation mismatch between repo nimi.app.yaml and archive fails aggregate closed.
  const editedYaml = parseYaml(readFileSync(path.join(isolatedRoot, 'nimi.app.yaml'), 'utf8'));
  editedYaml.cross_origin_isolation = false;
  writeFileSync(path.join(isolatedRoot, 'nimi.app.yaml'), stringifyYaml(editedYaml));
  await assert.rejects(() => aggregateAppTargetCandidates(isolatedRoot), /cross_origin_isolation differs/u);
});
