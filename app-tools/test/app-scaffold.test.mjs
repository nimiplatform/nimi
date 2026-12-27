import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import YAML from 'yaml';
import { APP_ACCESS_DOMAINS, TIER1_APP_ACCESS_DOMAINS } from '../lib/app-access-declaration.mjs';
import { runAppAstChecks } from '../lib/app-ast-checks.mjs';
import { initApp, validateAppProject } from '../lib/app-doctor-update.mjs';
import {
  DEFAULT_BUILD_OUTPUT_DIR,
  MANIFEST_SCHEMA_VERSION,
  assertNoForbiddenIntroductionFiles,
  parseAppManifestV2,
  resolveBuildTargetsFromManifest,
  resolveTestCommandFromManifest,
} from '../lib/app-manifest-v2.mjs';
import { resolveWindowsResourceVersion } from '../lib/app-scaffold-profiles.mjs';
import {
  SCAFFOLD_LOCK_PATH,
  SCAFFOLD_LOCK_VERSION,
  SCAFFOLD_RETIRED_INTENT_PATH,
  SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH,
  SCAFFOLD_VERSION,
  hashScaffoldManagedContent,
  renderInitialAppLicense,
  validateScaffoldFileOwnership,
} from '../lib/app-scaffold.mjs';
import { appScaffoldVersions, createApp, resolveAppCreateInput } from '../lib/index.mjs';

const CLI_PATH = path.resolve(import.meta.dirname, '../bin/nimi-app.mjs');

function makeTempDir(prefix = 'nimi-app-scaffold-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function collectRelativeFiles(rootDir, currentDir = rootDir) {
  const out = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRelativeFiles(rootDir, full));
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, full).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

function stubRunners() {
  const calls = [];
  return {
    calls,
    runNimicodingSync(_targetDir, mode) {
      calls.push(mode);
      return { ok: true, summary: { mode, managed: 0 } };
    },
  };
}

function minimalV2Manifest(overrides = {}) {
  return {
    schema_version: 2,
    app_id: 'acme.demo',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['managed-web'],
    locales: {
      en: {
        display_name: 'Acme Demo',
        summary: 'A clean Nimi App v2.',
      },
    },
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    ...overrides,
  };
}

test('createApp defaults to managed-web with a lean <10-file @nimiplatform/app-shell starter', () => {
  const tempRoot = makeTempDir();
  try {
    const versions = appScaffoldVersions();
    const targetDir = path.join(tempRoot, 'demo-app');
    const result = createApp(tempRoot, {
      dir: targetDir,
      appId: 'acme.demo-app',
      name: 'Acme Demo <App>',
      author: 'Acme Studio',
      silent: true,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.carriers, ['managed-web']);

    const files = collectRelativeFiles(targetDir);
    assert.ok(files.length < 10, `expected <10 starter files, got ${files.length}: ${files.join(', ')}`);
    assert.deepEqual(files, [
      '.gitignore',
      'LICENSE',
      'NIMI_APP.md',
      'index.html',
      'nimi.app.yaml',
      'package.json',
      'src/main.ts',
      'tsconfig.json',
      'vite.config.ts',
    ]);

    // Total starter source LOC stays compact (~<= 250 LOC across html/ts/vite/yaml/md)
    const starterLoc = ['index.html', 'src/main.ts', 'vite.config.ts', 'nimi.app.yaml', 'NIMI_APP.md']
      .reduce((sum, rel) => sum + readFileSync(path.join(targetDir, rel), 'utf8').split(/\r?\n/u).length, 0);
    assert.ok(starterLoc <= 250, `expected starter <=250 LOC, got ${starterLoc}`);

    // Zero retired legacy scaffold state files created
    for (const retired of [
      SCAFFOLD_RETIRED_INTENT_PATH,
      '.nimi/config/app-identity.yaml',
      '.nimi/config/build-profile.yaml',
      '.nimi/admission/submission.yaml',
      '.nimi/contracts/scaffold-boundary.yaml',
    ]) {
      assert.equal(existsSync(path.join(targetDir, retired)), false, `retired file should not exist: ${retired}`);
    }

    const indexHtml = readFileSync(path.join(targetDir, 'index.html'), 'utf8');
    assert.match(indexHtml, /<title>Acme Demo &lt;App&gt;<\/title>/u);
    assert.match(indexHtml, /<nimi-shell><\/nimi-shell>/u);
    assert.doesNotMatch(indexHtml, /<nimi-status-pill/u);
    assert.doesNotMatch(indexHtml, /<nimi-model-pill/u);

    const mainTs = readFileSync(path.join(targetDir, 'src/main.ts'), 'utf8');
    assert.match(mainTs, /from '@nimiplatform\/app-shell'/u);
    assert.match(mainTs, /\bwaitForNimiShell\s*\(/u);
    assert.match(mainTs, /item\.type === 'delta'/u);
    assert.doesNotMatch(mainTs, /@nimiplatform\/app-shell\/runtime/u);
    assert.doesNotMatch(mainTs, /@nimiplatform\/kit/u);

    const viteConfig = readFileSync(path.join(targetDir, 'vite.config.ts'), 'utf8');
    assert.match(viteConfig, /from '@nimiplatform\/app-tools\/vite'/u);
    assert.match(viteConfig, /\bnimiAppVitePlugin\s*\(/u);

    const pkg = JSON.parse(readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
    assert.equal(pkg.private, true);
    assert.equal(pkg.version, '0.1.0');
    assert.equal(pkg.author, 'Acme Studio');
    assert.equal(pkg.packageManager, versions.packageManager);
    assert.equal(pkg.engines.node, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).engines.node);
    assert.equal(pkg.dependencies['@nimiplatform/sdk'], versions.sdkVersion);
    assert.equal(pkg.dependencies['@nimiplatform/app-shell'], versions.appShellVersion);
    assert.equal(pkg.dependencies['@nimiplatform/kit'], undefined);
    assert.equal(pkg.devDependencies['@nimiplatform/app-tools'], versions.appToolsVersion);
    assert.equal(pkg.devDependencies['@nimiplatform/nimi-coding'], versions.nimicodingVersion);
    assert.equal(pkg.devDependencies.electron, undefined);
    assert.equal(pkg.scripts.pack, 'nimi-app pack');

    const rawManifest = YAML.parse(readFileSync(path.join(targetDir, 'nimi.app.yaml'), 'utf8'));
    assert.equal(rawManifest.schema_version, MANIFEST_SCHEMA_VERSION);
    assert.deepEqual(rawManifest.carriers, ['managed-web']);
    assert.equal(rawManifest.locales.en.display_name, 'Acme Demo <App>');
    assert.equal(rawManifest.surface_tone, 'auto');
    assert.equal(rawManifest.build.output_dir, DEFAULT_BUILD_OUTPUT_DIR);
    assert.equal(rawManifest.desktop.window.title_bar_style, 'hidden');
    assert.equal(rawManifest.ai_slots[0].slot_id, 'main');
    assert.equal(rawManifest.platform, undefined);
    assert.equal(rawManifest.version, undefined);
    assert.equal(rawManifest.display_name, undefined);
    assert.equal(rawManifest.summary, undefined);
    assert.equal(rawManifest.storage, undefined);
    assert.equal(rawManifest.ai_config_ui, undefined);

    const license = readFileSync(path.join(targetDir, 'LICENSE'), 'utf8');
    assert.match(license, /Copyright \(c\) \d{4} Acme Studio/u);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('createApp supports web, native, and multi-carrier combinations cleanly', () => {
  const tempRoot = makeTempDir();
  try {
    const versions = appScaffoldVersions();

    // 1. web-only carrier (<10 files, no Electron, no pack script, has build:release)
    const webDir = path.join(tempRoot, 'web-app');
    createApp(tempRoot, { dir: webDir, appId: 'acme.web', name: 'Acme Web', carrier: 'web', silent: true });
    assert.ok(collectRelativeFiles(webDir).length < 10);
    const webManifest = YAML.parse(readFileSync(path.join(webDir, 'nimi.app.yaml'), 'utf8'));
    assert.deepEqual(webManifest.carriers, ['web']);
    assert.ok(webManifest.local_development?.web);
    assert.equal(webManifest.local_development?.electron, undefined);
    assert.equal(webManifest.desktop, undefined);
    const webPkg = JSON.parse(readFileSync(path.join(webDir, 'package.json'), 'utf8'));
    assert.equal(webPkg.scripts.dev, 'nimi-app dev --platform web');
    assert.equal(webPkg.scripts.pack, undefined);
    assert.ok(webPkg.scripts['build:release']);

    // 2. native carrier (includes @nimiplatform/kit, Electron host, @nimiplatform/app-shell/runtime import)
    const nativeDir = path.join(tempRoot, 'native-app');
    createApp(tempRoot, { dir: nativeDir, appId: 'acme.native', name: 'Acme Native', carrier: 'native', silent: true });
    const nativePkg = JSON.parse(readFileSync(path.join(nativeDir, 'package.json'), 'utf8'));
    assert.equal(nativePkg.dependencies['@nimiplatform/kit'], versions.kitVersion);
    assert.equal(nativePkg.devDependencies.electron, versions.electronVersion);
    assert.ok(existsSync(path.join(nativeDir, 'src-electron/main.ts')));
    assert.ok(existsSync(path.join(nativeDir, 'src-electron/preload.cts')));
    assert.ok(existsSync(path.join(nativeDir, 'scripts/package-electron-production.mjs')));
    const nativeMain = readFileSync(path.join(nativeDir, 'src/main.ts'), 'utf8');
    assert.match(nativeMain, /^import '@nimiplatform\/app-shell\/runtime';/u);
    const nativeManifest = YAML.parse(readFileSync(path.join(nativeDir, 'nimi.app.yaml'), 'utf8'));
    assert.deepEqual(nativeManifest.carriers, ['native']);
    assert.equal(nativeManifest.build.build_command, 'pnpm run build:electron:production');
    assert.equal(nativeManifest.desktop, undefined);

    // 3. multi-carrier managed-web,web
    const hybridDir = path.join(tempRoot, 'hybrid-app');
    createApp(tempRoot, { dir: hybridDir, appId: 'acme.hybrid', name: 'Acme Hybrid', carrier: 'managed-web,web', silent: true });
    const hybridManifest = YAML.parse(readFileSync(path.join(hybridDir, 'nimi.app.yaml'), 'utf8'));
    assert.deepEqual(hybridManifest.carriers, ['managed-web', 'web']);
    assert.ok(hybridManifest.local_development?.electron);
    assert.ok(hybridManifest.local_development?.web);
    const hybridPkg = JSON.parse(readFileSync(path.join(hybridDir, 'package.json'), 'utf8'));
    assert.equal(hybridPkg.scripts.pack, 'nimi-app pack');
    assert.ok(hybridPkg.scripts['build:release']);
    assert.equal(hybridPkg.dependencies['@nimiplatform/kit'], undefined);

    // 4. hybrid native,web: clean carrier separation (src/main.ts vs src/main.desktop.ts) and explicit build.targets
    const nativeWebDir = path.join(tempRoot, 'native-web-app');
    createApp(tempRoot, { dir: nativeWebDir, appId: 'acme.native-web', name: 'Acme Native Web', carrier: 'native,web', silent: true });
    const nativeWebMain = readFileSync(path.join(nativeWebDir, 'src/main.ts'), 'utf8');
    assert.match(nativeWebMain, /from '@nimiplatform\/app-shell'/u);
    assert.doesNotMatch(nativeWebMain, /@nimiplatform\/app-shell\/runtime/u, 'shared src/main.ts must NOT import /runtime on native,web');
    const nativeWebDesktopMain = readFileSync(path.join(nativeWebDir, 'src/main.desktop.ts'), 'utf8');
    assert.match(nativeWebDesktopMain, /^import '@nimiplatform\/app-shell\/runtime';/u);
    assert.match(nativeWebDesktopMain, /import '\.\/main';/u);
    const nativeWebVite = readFileSync(path.join(nativeWebDir, 'vite.config.ts'), 'utf8');
    assert.match(nativeWebVite, /\/src\/main\.desktop\.ts/u);
    assert.match(nativeWebVite, /const isWebTarget = mode === 'web-release' \|\| process\.env\.NIMI_APP_CARRIER === 'web';/u);
    assert.match(nativeWebVite, /outDir: isWebTarget \? 'dist-web' : 'dist\/renderer'/u);
    const nativeWebPkg = JSON.parse(readFileSync(path.join(nativeWebDir, 'package.json'), 'utf8'));
    assert.match(nativeWebPkg.scripts['dev:renderer'], /--mode desktop/u);
    assert.equal(nativeWebPkg.scripts['build:desktop'], 'tsc --noEmit && vite build --mode desktop-release');
    assert.match(nativeWebPkg.scripts['build:electron:production'], /pnpm run build:desktop/u);
    assert.equal(nativeWebPkg.scripts['build:web'], 'tsc --noEmit && vite build');
    assert.equal(nativeWebPkg.scripts['build:web:release'], 'tsc --noEmit && vite build --mode web-release');
    const nativeWebManifestRaw = YAML.parse(readFileSync(path.join(nativeWebDir, 'nimi.app.yaml'), 'utf8'));
    assert.deepEqual(nativeWebManifestRaw.carriers, ['native', 'web']);
    assert.equal(nativeWebManifestRaw.build.build_command, undefined);
    assert.equal(nativeWebManifestRaw.build.targets['windows-x86_64'].build_command, 'pnpm run build:electron:production');
    assert.equal(nativeWebManifestRaw.build.targets['macos-aarch64'].build_command, 'pnpm run build:electron:production');
    assert.equal(nativeWebManifestRaw.build.targets.web.build_command, 'pnpm run build:web');
    assert.equal(nativeWebManifestRaw.build.targets.web.payload_path, 'dist-web');
    const nativeWebParsed = parseAppManifestV2(readFileSync(path.join(nativeWebDir, 'nimi.app.yaml'), 'utf8'));
    const nativeWebResolvedTargets = resolveBuildTargetsFromManifest(nativeWebParsed, nativeWebPkg);
    assert.equal(nativeWebResolvedTargets['windows-x86_64'].build_command, 'pnpm run build:electron:production');
    assert.equal(nativeWebResolvedTargets['macos-aarch64'].build_command, 'pnpm run build:electron:production');
    assert.equal(nativeWebResolvedTargets.web.build_command, 'pnpm run build:web');
    assert.equal(nativeWebResolvedTargets.web.payload_path, 'dist-web');
    const nativeWebAst = runAppAstChecks(nativeWebDir, nativeWebParsed);
    assert.equal(nativeWebAst.ok, true, `unexpected AST errors on native,web scaffold: ${nativeWebAst.errors.join('; ')}`);
    const nativeWebInit = initApp(tempRoot, { dir: nativeWebDir }, versions, stubRunners());
    assert.equal(nativeWebInit.ok, true);
    const nativeWebChecked = validateAppProject(tempRoot, { dir: nativeWebDir, silent: true }, versions, stubRunners());
    assert.equal(nativeWebChecked.ok, true);

    // 5. hybrid native,managed-web: clean carrier separation and explicit build.targets
    const nativeManagedDir = path.join(tempRoot, 'native-managed-app');
    createApp(tempRoot, { dir: nativeManagedDir, appId: 'acme.native-managed', name: 'Acme Native Managed', carrier: 'native,managed-web', silent: true });
    assert.doesNotMatch(readFileSync(path.join(nativeManagedDir, 'src/main.ts'), 'utf8'), /@nimiplatform\/app-shell\/runtime/u);
    assert.match(readFileSync(path.join(nativeManagedDir, 'src/main.desktop.ts'), 'utf8'), /^import '@nimiplatform\/app-shell\/runtime';/u);
    const nativeManagedParsed = parseAppManifestV2(readFileSync(path.join(nativeManagedDir, 'nimi.app.yaml'), 'utf8'));
    const nativeManagedTargets = resolveBuildTargetsFromManifest(
      nativeManagedParsed,
      JSON.parse(readFileSync(path.join(nativeManagedDir, 'package.json'), 'utf8')),
    );
    assert.equal(nativeManagedTargets['desktop-universal'].build_command, 'pnpm run build');
    assert.equal(nativeManagedTargets['windows-x86_64'].build_command, 'pnpm run build:electron:production');
    assert.equal(nativeManagedTargets['macos-aarch64'].build_command, 'pnpm run build:electron:production');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('createApp rejects retired --platform and --features flags and duplicate/unknown carriers', () => {
  const tempRoot = makeTempDir();
  try {
    assert.throws(
      () => resolveAppCreateInput(tempRoot, { appId: 'acme.old', platform: 'desktop' }),
      /--platform is retired on create; use --carrier/u,
    );
    assert.throws(
      () => resolveAppCreateInput(tempRoot, { appId: 'acme.old', features: 'conversation' }),
      /--features is retired in nimi\.app\.yaml v2; declare ai_slots/u,
    );
    assert.throws(
      () => resolveAppCreateInput(tempRoot, { appId: 'acme.dup', carrier: 'web,web' }),
      /Duplicate App carrier: web/u,
    );
    assert.throws(
      () => resolveAppCreateInput(tempRoot, { appId: 'acme.bad', carrier: 'electron' }),
      /Unsupported App carrier: electron/u,
    );

    const help = execFileSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
    assert.match(help, /--carrier/u);
    assert.doesNotMatch(help, /--features/u);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('parseAppManifestV2 enforces schema_version 2, retired fields, ai_slots, remote_access, and optional native build fields', () => {
  // Reject schema_version 1
  assert.throws(() => parseAppManifestV2(minimalV2Manifest({ schema_version: 1 })), /requires schema_version: 2/u);

  // Reject every retired top-level field explicitly
  for (const [field, value, pattern] of [
    ['platform', 'desktop', /platform is retired/u],
    ['storage', { kind: 'nimi-mediated-default' }, /storage is not supported; use storage_policy/u],
    ['version', '0.1.0', /version is retired/u],
    ['display_name', 'Acme', /top-level display_name is retired/u],
    ['summary', 'Acme', /top-level summary is retired/u],
    ['required_standardized_feature_refs', ['x'], /required_standardized_feature_refs is retired/u],
    ['capability_contract_refs', ['text.generate'], /capability_contract_refs is superseded by ai_slots/u],
    ['ai_config_ui', { allowed_routes: ['local'] }, /ai_config_ui is retired/u],
  ]) {
    assert.throws(() => parseAppManifestV2(minimalV2Manifest({ [field]: value })), pattern);
  }

  // Reject retired nested fields
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({ remote_access: { mode: 'direct', wake_on_demand: true } })),
    /wake_on_demand is retired/u,
  );
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({ metadata: { readme: 'README.md' } })),
    /metadata\.readme is not supported/u,
  );
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({ metadata: { summary: 'dup' } })),
    /metadata\.summary is retired/u,
  );
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({ metadata: { storefront: { schema_version: 1 } } })),
    /Storefront v1 is retired/u,
  );

  // Validate ai_slots rules
  const withSlots = parseAppManifestV2(minimalV2Manifest({
    ai_slots: [
      { slot_id: 'main', capability_contract: 'text.generate', label: 'Chat', required: true, allowed_routes: ['local', 'cloud'] },
      { slot_id: 'embed_local', capability_contract: 'text.embed', local_only: true },
    ],
  }));
  assert.deepEqual(withSlots.capability_contract_refs, ['text.generate', 'text.embed']);

  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({
      ai_slots: [{ slot_id: 'BadSlot', capability_contract: 'text.generate' }],
    })),
    /slot_id must match/u,
  );
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({
      ai_slots: [
        { slot_id: 'main', capability_contract: 'text.generate' },
        { slot_id: 'main', capability_contract: 'text.embed' },
      ],
    })),
    /duplicate slot_id: main/u,
  );
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({
      ai_slots: [{ slot_id: 'main', capability_contract: 'not.a.real.capability' }],
    })),
    /capability_contract is unknown/u,
  );
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({
      ai_slots: [{ slot_id: 'main', capability_contract: 'text.generate', local_only: true, allowed_routes: ['cloud'] }],
    })),
    /local_only: true and cannot include non-local/u,
  );

  // Validate remote_access.routes allowlist safety (explicit segments and :param only; same-path HTTP + WS allowed)
  const withTunnel = parseAppManifestV2(minimalV2Manifest({
    app_access: ['runtime.consume', 'remote.tunnel'],
    remote_access: {
      mode: 'pc-app-tunnel',
      routes: [
        { path: '/api/chat/:id', methods: ['GET', 'POST'], kind: 'http' },
        { path: '/api/session/:id', methods: ['GET'], kind: 'http' },
        { path: '/api/session/:id', kind: 'websocket' },
        { path: '/ws/stream', kind: 'websocket' },
      ],
    },
  }));
  assert.equal(withTunnel.remote_access.mode, 'pc-app-tunnel');
  assert.equal(withTunnel.remote_access.routes.length, 4);

  // Duplicate same-path + same-kind route is still rejected
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({
      app_access: ['runtime.consume', 'remote.tunnel'],
      remote_access: {
        mode: 'pc-app-tunnel',
        routes: [
          { path: '/api/session/:id', methods: ['GET'], kind: 'http' },
          { path: '/api/session/:id', methods: ['POST'], kind: 'http' },
        ],
      },
    })),
    /duplicate route/u,
  );

  // pc-app-tunnel requires remote.tunnel in app_access
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({
      remote_access: { mode: 'pc-app-tunnel', routes: [{ path: '/api/chat/:id', methods: ['GET'] }] },
    })),
    /requires remote\.tunnel in app_access/u,
  );

  for (const unsafePath of [
    '/*',
    '/api/*',
    '/api/chat/*',
    '/api/*/messages',
    '/api/chat/**',
    '/api/chat/foo*bar',
    '/__nimi/bootstrap.json',
    '/admin/users',
    '/api/admin/users',
    '/api/system/status',
    '/api/mcp/tools',
    '/api/runtime-access/token',
    '/api/v1/chat/completions',
    '/api/internal/health',
  ]) {
    assert.throws(
      () => parseAppManifestV2(minimalV2Manifest({
        app_access: ['runtime.consume', 'remote.tunnel'],
        remote_access: { mode: 'pc-app-tunnel', routes: [{ path: unsafePath, methods: ['GET'] }] },
      })),
      /forbidden|wildcard|blanket/iu,
      `expected unsafe tunnel path to be rejected: ${unsafePath}`,
    );
  }
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({
      app_access: ['runtime.consume', 'remote.tunnel'],
      remote_access: { mode: 'pc-app-tunnel', routes: [{ path: '/ws/stream', kind: 'websocket', methods: ['GET'] }] },
    })),
    /methods is not allowed for websocket routes/u,
  );
  assert.throws(
    () => parseAppManifestV2(minimalV2Manifest({
      remote_access: { mode: 'direct', routes: [{ path: '/api/chat', methods: ['GET'] }] },
    })),
    /must not declare tunnel routes/u,
  );

  // Default build.output_dir and optional build.targets + build.test_command for native
  const nativeMin = parseAppManifestV2(minimalV2Manifest({ carriers: ['native'] }));
  assert.equal(nativeMin.build.output_dir, 'dist/renderer');
  const inferredTargets = resolveBuildTargetsFromManifest(nativeMin, { name: 'acme-native' });
  assert.deepEqual(Object.keys(inferredTargets).sort(), ['macos-aarch64', 'windows-x86_64']);
  assert.equal(inferredTargets['windows-x86_64'].runtime_entry, 'payload/acme-native-shell.exe');
  assert.equal(resolveTestCommandFromManifest(nativeMin, { scripts: {} }), null);
  assert.equal(resolveTestCommandFromManifest(nativeMin, { scripts: { test: 'vitest run' } }), 'pnpm run test');
});

test('assertNoForbiddenIntroductionFiles enforces canonical root NIMI_APP.md and strictly bans NIMI_APP.en.md', () => {
  const tempRoot = makeTempDir();
  try {
    writeFileSync(path.join(tempRoot, 'NIMI_APP.md'), '# English Intro\n');
    writeFileSync(path.join(tempRoot, 'NIMI_APP.zh.md'), '# 中文介绍\n');
    assert.doesNotThrow(() => assertNoForbiddenIntroductionFiles(tempRoot));

    writeFileSync(path.join(tempRoot, 'NIMI_APP.en.md'), '# Duplicate English\n');
    assert.throws(
      () => assertNoForbiddenIntroductionFiles(tempRoot),
      /NIMI_APP\.en\.md is strictly forbidden/u,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('App declarations stay author-editable without triggering managed nimi.app.yaml drift', () => {
  const tempRoot = makeTempDir();
  try {
    const targetDir = path.join(tempRoot, 'author-edit');
    createApp(tempRoot, { dir: targetDir, appId: 'acme.author', name: 'Acme Author', silent: true });
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const original = readFileSync(manifestPath, 'utf8');
    const originalHash = hashScaffoldManagedContent('nimi.app.yaml', original);

    const edited = YAML.parse(original);
    edited.locales.en.display_name = 'Renamed Author App';
    edited.locales.en.summary = 'Author-supplied description.';
    edited.embodiment_formats = ['glb'];
    edited.accepts_pc_work_handoff = true;
    edited.surface_tone = 'dark';
    edited.access_mode = 'guest-preview';
    edited.routing_mode = 'static-pages';
    edited.ai_slots.push({ slot_id: 'embed', capability_contract: 'text.embed', local_only: true });
    edited.remote_access = { mode: 'pc-app-tunnel', routes: [{ path: '/api/items/:id', methods: ['GET'] }] };
    edited.storage_policy = {
      kind: 'app-owned-os-storage',
      os_storage_disclosure: [{ path_pattern: '~/AcmeData/**', purpose: 'Projects', expected_size_band: '<50MB' }],
    };
    const editedHash = hashScaffoldManagedContent('nimi.app.yaml', YAML.stringify(edited, { lineWidth: 0 }));
    assert.equal(editedHash, originalHash);

    // Changing managed identity fields DOES change the hash
    edited.app_id = 'acme.mutated';
    const mutatedHash = hashScaffoldManagedContent('nimi.app.yaml', YAML.stringify(edited, { lineWidth: 0 }));
    assert.notEqual(mutatedHash, originalHash);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('initApp dry-run and apply initialize lock v5, lifecycle guidance, and pass validateAppProject', () => {
  const tempRoot = makeTempDir();
  try {
    const versions = appScaffoldVersions();
    const targetDir = path.join(tempRoot, 'init-app');
    createApp(tempRoot, { dir: targetDir, appId: 'acme.init', name: 'Acme Init', silent: true });

    // Author edits surface_tone + locales summary before init
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.locales.en.summary = 'Initialized summary.';
    manifest.surface_tone = 'light';
    writeFileSync(manifestPath, YAML.stringify(manifest, { lineWidth: 0 }));

    // Dry-run leaves disk clean
    const preview = initApp(tempRoot, { dir: targetDir, dryRun: true, json: false }, versions, stubRunners());
    assert.equal(preview.ok, true);
    assert.equal(preview.dryRun, true);
    assert.equal(existsSync(path.join(targetDir, SCAFFOLD_LOCK_PATH)), false);
    assert.ok(preview.changes.some((c) => c.path === SCAFFOLD_LOCK_PATH));
    assert.ok(preview.changes.some((c) => c.path === SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH));
    assert.ok(preview.changes.some((c) => c.path === '.github/workflows/nimi-app-release.yml'));
    assert.ok(preview.changes.some((c) => c.path === 'AGENTS.md'));

    // Apply writes lock v5, guidance, workflow, license notice; preserves author fields
    const runners = stubRunners();
    const applied = initApp(tempRoot, { dir: targetDir }, versions, runners);
    assert.equal(applied.ok, true);
    assert.equal(applied.scaffoldVersion, SCAFFOLD_VERSION);
    assert.deepEqual(applied.carriers, ['managed-web']);
    assert.deepEqual(runners.calls, ['apply', 'check']);

    const lock = JSON.parse(readFileSync(path.join(targetDir, SCAFFOLD_LOCK_PATH), 'utf8'));
    assert.equal(lock.lockVersion, SCAFFOLD_LOCK_VERSION);
    assert.equal(lock.scaffoldVersion, SCAFFOLD_VERSION);
    assert.deepEqual(lock.carriers, ['managed-web']);
    assert.equal(existsSync(path.join(targetDir, SCAFFOLD_RETIRED_INTENT_PATH)), false);
    assert.equal(existsSync(path.join(targetDir, SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH)), true);
    assert.equal(existsSync(path.join(targetDir, '.agents/skills/nimi-app-lifecycle/SKILL.md')), true);
    assert.match(readFileSync(path.join(targetDir, 'AGENTS.md'), 'utf8'), /nimi-app-lifecycle/u);

    const postManifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(postManifest.locales.en.summary, 'Initialized summary.');
    assert.equal(postManifest.surface_tone, 'light');

    // validateAppProject passes cleanly
    const checked = validateAppProject(tempRoot, { dir: targetDir, silent: true }, versions, stubRunners());
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.carriers, ['managed-web']);

    // Authors may change the build configuration, but managed glue stays checked.
    writeFileSync(path.join(targetDir, 'vite.config.ts'), 'export default {};\n');
    validateAppProject(tempRoot, { dir: targetDir, silent: true }, versions, stubRunners());
    writeFileSync(path.join(targetDir, SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH), 'changed');
    assert.throws(
      () => validateAppProject(tempRoot, { dir: targetDir, silent: true }, versions, stubRunners()),
      /Managed scaffold drift detected: licenses\/nimi-app-template\.txt/u,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('identity validation, Nimi Lab reservation, license rendering, Windows resource version, ownership, and access domains', () => {
  const tempRoot = makeTempDir();
  try {
    for (const carrier of ['mobile', 'native,mobile', 'web,mobile']) {
      assert.throws(() => createApp(tempRoot, { carrier, dir: 'mobile-starter', silent: true }), /Capacitor.*local_development.mobile.command/u);
      assert.equal(existsSync(path.join(tempRoot, 'mobile-starter')), false);
    }
    // Reserved Nimi Lab identities rejected
    for (const opts of [
      { appId: 'nimi.lab', name: 'Other' },
      { appId: 'acme.other', name: 'Nimi Lab' },
      { appId: 'acme.other', name: 'Other', packageName: '@nimiplatform/lab' },
      { appId: 'acme.other', name: 'Other', packageName: 'nimiapp-lab' },
    ]) {
      assert.throws(() => resolveAppCreateInput(tempRoot, opts), /Nimi Lab canonical identity is reserved/u);
    }

    // Native bundle identifier preserves hyphens (required by check-app-identity-surfaces.mjs)
    const targetDir = path.join(tempRoot, 'hyphen-app');
    const created = createApp(tempRoot, { dir: targetDir, appId: 'my.nimi-app', name: 'My App', silent: true });
    assert.equal(created.preview.identity.nativeBundleIdentifier, 'ai.nimi.apps.my.nimi-app');

    // renderInitialAppLicense
    assert.equal(
      renderInitialAppLicense('MIT License\n\nCopyright (c) 2026 Nimi\n\nPermission is hereby granted.', 'Acme Corp'),
      'MIT License\n\nCopyright (c) 2026 Acme Corp\n\nPermission is hereby granted.',
    );
    assert.throws(() => renderInitialAppLicense('No copyright line', 'Acme Corp'), /exactly one copyright line/u);

    // resolveWindowsResourceVersion
    assert.equal(resolveWindowsResourceVersion('1.2.3-rc.1+build.4'), '1.2.3.0');
    assert.throws(() => resolveWindowsResourceVersion('65536.0.0'), /0\.\.65535/u);
    assert.throws(() => resolveWindowsResourceVersion('not-semver'), /exact semantic App version/u);

    // validateScaffoldFileOwnership detects case-insensitive & prefix collisions
    assert.throws(
      () => validateScaffoldFileOwnership([
        { path: 'src/Main.ts', ownerKind: 'a', ownerId: '1' },
        { path: 'src/main.ts', ownerKind: 'b', ownerId: '2' },
      ]),
      /ownership collision/u,
    );
    assert.throws(
      () => validateScaffoldFileOwnership([
        { path: 'src', ownerKind: 'a', ownerId: '1' },
        { path: 'src/main.ts', ownerKind: 'b', ownerId: '2' },
      ]),
      /prefix collision/u,
    );

    // Body work and session management remain independently declarable.
    assert.ok(APP_ACCESS_DOMAINS.includes('agent.body.pc'));
    assert.ok(APP_ACCESS_DOMAINS.includes('agent.body.app'));
    assert.ok(APP_ACCESS_DOMAINS.includes('agent.session.manage'));
    assert.ok(APP_ACCESS_DOMAINS.includes('agent.personal'));
    assert.equal(APP_ACCESS_DOMAINS.includes('agent.trigger.delegate'), false);
    assert.ok(APP_ACCESS_DOMAINS.includes('remote.tunnel'));
    assert.deepEqual(TIER1_APP_ACCESS_DOMAINS, ['runtime.consume', 'realm.data', 'app.activity']);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('generated tsconfig.json compiles starter TypeScript options with DOM and strict mode', () => {
  const tempRoot = makeTempDir();
  try {
    const targetDir = path.join(tempRoot, 'ts-app');
    createApp(tempRoot, { dir: targetDir, appId: 'acme.ts', name: 'Acme TS', silent: true });
    // Provide ambient shims for @nimiplatform/app-shell & vite/client so tsc checks starter syntax & types standalone
    const typesDir = path.join(targetDir, 'node_modules/@types/node');
    mkdirSync(typesDir, { recursive: true });
    writeFileSync(path.join(typesDir, 'package.json'), JSON.stringify({ name: '@types/node', types: 'index.d.ts' }));
    writeFileSync(path.join(typesDir, 'index.d.ts'), 'declare const process: { env: Record<string, string | undefined> };\n');
    const viteDir = path.join(targetDir, 'node_modules/vite');
    mkdirSync(viteDir, { recursive: true });
    writeFileSync(path.join(viteDir, 'package.json'), JSON.stringify({ name: 'vite', exports: { './client': './client.d.ts' } }));
    writeFileSync(path.join(viteDir, 'client.d.ts'), '/// <reference lib="dom" />\ninterface ImportMeta { readonly env: Record<string, string>; }\n');
    const shellDir = path.join(targetDir, 'node_modules/@nimiplatform/app-shell');
    mkdirSync(shellDir, { recursive: true });
    writeFileSync(path.join(shellDir, 'package.json'), JSON.stringify({
      name: '@nimiplatform/app-shell',
      exports: {
        '.': { types: './index.d.ts' },
        './runtime': { types: './runtime.d.ts' },
      },
    }));
    writeFileSync(path.join(shellDir, 'runtime.d.ts'), 'export {};\n');
    writeFileSync(path.join(shellDir, 'index.d.ts'), [
      'export type NimiAppScope = Readonly<{',
      '  features: { modelSettings: boolean; localAgents: boolean; agentManagement: boolean };',
      '  signal: AbortSignal;',
      '  client: { ai: { text: { streamTurn(input: { messages: Array<{ role: string; text: string }> }): Promise<AsyncIterable<{ type: "delta"; text: string } | { type: "failed"; reasonCode: string; actionHint: string }>> } } };',
      '}>;',
      'export type NimiScopeChangeReason = "connected" | "transient-disconnect" | "manual-disconnect" | "signed-out" | "revoked" | "session-changed";',
      'export interface NimiShellElement extends HTMLElement {',
      '  readonly scope: NimiAppScope | null;',
      '  openCenter(target: { section: "models"; slotId: string }): void;',
      '  addEventListener(type: "nimi:revoked", listener: () => void): void;',
      '  getSlotState(slotId: string): { source: "local" | "cloud" | "local-service" | "unset"; modelName: string; posture: string; ready: boolean } | null;',
      '  addEventListener(type: "nimi:scope-change", listener: (ev: CustomEvent<{ scope: NimiAppScope | null; viewKey: string | null; retained: boolean; reason: NimiScopeChangeReason }>) => void): void;',
      '  addEventListener(type: "nimi:slot-change", listener: (ev: CustomEvent<{ slotId: string; slot: { modelName: string } }>) => void): void;',
      '}',
      'export type NimiRequireRuntimeResult = { readonly ok: true; readonly scope: NimiAppScope } | { readonly ok: false; readonly reason: string; readonly reasonCode: "NIMI_CONNECTION_REQUIRED"; readonly prompted: boolean; readonly slotId?: string };',
      'export function waitForNimiShell(): Promise<NimiShellElement>;',
      'export function requireNimiRuntime(options?: { feature?: string; action?: string; slotId?: string; silent?: boolean }): Promise<NimiRequireRuntimeResult>;',
      'export function isNimiConnectionRequiredResult(value: unknown): boolean;',
    ].join('\n'));

    const configPath = path.join(targetDir, 'tsconfig.json');
    const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
    assert.equal(readResult.error, undefined);
    const parsed = ts.parseJsonConfigFileContent(readResult.config, ts.sys, targetDir);
    assert.deepEqual(parsed.errors, []);
    const host = ts.createCompilerHost(parsed.options);
    host.getCurrentDirectory = () => targetDir;
    const program = ts.createProgram(parsed.fileNames, parsed.options, host);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    assert.deepEqual(
      diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
      [],
    );

    // Also verify native,web hybrid scaffold (src/main.ts + src/main.desktop.ts) compiles cleanly
    const hybridTargetDir = path.join(tempRoot, 'ts-hybrid-app');
    createApp(tempRoot, { dir: hybridTargetDir, appId: 'acme.ts-hybrid', name: 'Acme TS Hybrid', carrier: 'native,web', silent: true });
    mkdirSync(path.join(hybridTargetDir, 'node_modules/@types/node'), { recursive: true });
    writeFileSync(path.join(hybridTargetDir, 'node_modules/@types/node/package.json'), JSON.stringify({ name: '@types/node', types: 'index.d.ts' }));
    writeFileSync(path.join(hybridTargetDir, 'node_modules/@types/node/index.d.ts'), 'declare const process: { env: Record<string, string | undefined> };\n');
    mkdirSync(path.join(hybridTargetDir, 'node_modules/vite'), { recursive: true });
    writeFileSync(path.join(hybridTargetDir, 'node_modules/vite/package.json'), JSON.stringify({ name: 'vite', exports: { './client': './client.d.ts' } }));
    writeFileSync(path.join(hybridTargetDir, 'node_modules/vite/client.d.ts'), '/// <reference lib="dom" />\ninterface ImportMeta { readonly env: Record<string, string>; }\n');
    mkdirSync(path.join(hybridTargetDir, 'node_modules/@nimiplatform/app-shell'), { recursive: true });
    writeFileSync(path.join(hybridTargetDir, 'node_modules/@nimiplatform/app-shell/package.json'), readFileSync(path.join(shellDir, 'package.json')));
    writeFileSync(path.join(hybridTargetDir, 'node_modules/@nimiplatform/app-shell/index.d.ts'), readFileSync(path.join(shellDir, 'index.d.ts')));
    writeFileSync(path.join(hybridTargetDir, 'node_modules/@nimiplatform/app-shell/runtime.d.ts'), 'export {};\n');
    const hybridConfig = ts.readConfigFile(path.join(hybridTargetDir, 'tsconfig.json'), ts.sys.readFile);
    const hybridParsed = ts.parseJsonConfigFileContent(hybridConfig.config, ts.sys, hybridTargetDir);
    const hybridHost = ts.createCompilerHost(hybridParsed.options);
    hybridHost.getCurrentDirectory = () => hybridTargetDir;
    const hybridProgram = ts.createProgram(hybridParsed.fileNames, hybridParsed.options, hybridHost);
    assert.deepEqual(
      ts.getPreEmitDiagnostics(hybridProgram).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
      [],
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('freshly scaffolded native,web app builds web target to dist-web/index.html via build:web without release-only dependency preflight', async () => {
  const { buildAppProject } = await import('../lib/app-project-lifecycle.mjs');
  const { nimiAppVitePlugin } = await import('../lib/vite-plugin.mjs');
  const { build: viteBuild } = await import('vite');

  const tempRoot = makeTempDir('nimi-native-web-build-');
  const shellDir = makeTempDir('nimi-native-web-shell-');
  try {
    writeFileSync(path.join(shellDir, 'shell.js'), 'export const nimiShell = true;\n', 'utf8');
    const targetDir = path.join(tempRoot, 'hybrid-app');
    createApp(tempRoot, {
      dir: targetDir,
      appId: 'acme.hybrid-build',
      name: 'Acme Hybrid Build',
      carrier: 'native,web',
      silent: true,
    });
    // Add a local .tgz override (which MUST fail web-release preflight, but MUST succeed in ordinary `nimi-app build --target web`!).
    writeFileSync(
      path.join(targetDir, 'pnpm-workspace.yaml'),
      YAML.stringify({ overrides: { '@nimiplatform/app-shell': 'file:./vendor/local.tgz' } }),
      'utf8',
    );
    // Stub @nimiplatform/app-shell module so viteBuild bundles src/main.ts in tempDir.
    mkdirSync(path.join(targetDir, 'node_modules/@nimiplatform/app-shell'), { recursive: true });
    writeFileSync(
      path.join(targetDir, 'node_modules/@nimiplatform/app-shell/package.json'),
      JSON.stringify({ name: '@nimiplatform/app-shell', type: 'module', main: 'index.js' }),
      'utf8',
    );
    writeFileSync(
      path.join(targetDir, 'node_modules/@nimiplatform/app-shell/index.js'),
      'export async function waitForNimiShell() { return null; }\nexport async function requireNimiRuntime() { return { ok: false, reason: "shell-unavailable", reasonCode: "NIMI_CONNECTION_REQUIRED", prompted: false }; }\nexport function isNimiConnectionRequiredResult(v) { return Boolean(v && v.ok === false); }\n',
      'utf8',
    );

    const observed = [];
    const buildResult = await buildAppProject(
      tempRoot,
      { dir: targetDir, target: 'web', silent: true },
      {
        async runAppCommand(dir, command, opts) {
          observed.push({ dir, command, env: opts?.env });
          assert.equal(command, 'pnpm run build:web');
          assert.equal(opts?.env?.NIMI_APP_CARRIER, 'web');
          await viteBuild({
            root: dir,
            base: './',
            configFile: false,
            logLevel: 'silent',
            plugins: [
              nimiAppVitePlugin({
                root: dir,
                shellDistDir: shellDir,
                env: { NIMI_APP_CARRIER: opts?.env?.NIMI_APP_CARRIER },
              }),
            ],
          });
          return { status: 0, stdout: '', stderr: '' };
        },
      },
    );
    assert.equal(buildResult.ok, true);
    assert.equal(buildResult.target, 'web');
    assert.equal(buildResult.ownerCommand, 'pnpm run build:web');
    assert.equal(observed.length, 1);
    assert.ok(existsSync(path.join(targetDir, 'dist-web', 'index.html')), 'expected dist-web/index.html');
    const html = readFileSync(path.join(targetDir, 'dist-web', 'index.html'), 'utf8');
    assert.ok(html.includes('id="nimi-shell-bootstrap"'));
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
    rmSync(shellDir, { recursive: true, force: true });
  }
});
