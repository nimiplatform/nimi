import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readFileSync } from 'node:fs';
import { artwork } from './storefront-fixture.mjs';
import { parseAppManifestV2 } from '../lib/app-manifest-v2.mjs';
import { isAppId, isClientId, hostedWebIdentity } from '../lib/app-identifiers.mjs';
import { assertPublishedNimiDependencies, hostedWebViteConfig, packHostedWeb } from '../lib/hosted-web-release.mjs';
import { readNimiAppArchive } from '../lib/app-pack.mjs';

const PUBLISHED_LOCK = JSON.stringify({
  lockfileVersion: '9.0',
  importers: {
    '.': {
      dependencies: {
        '@nimiplatform/sdk': { specifier: '^0.24.0-rc.20', version: '0.24.0-rc.20' },
        '@nimiplatform/app-shell': { specifier: '^0.24.0-rc.32', version: '0.24.0-rc.32' },
      },
    },
  },
});

function releaseConfig({ root, env, credentialMode, outDir }) {
  const manifest = parseAppManifestV2(readFileSync(path.join(root, 'nimi.app.yaml'), 'utf8'));
  return hostedWebViteConfig(manifest, env, credentialMode, { root, outDir });
}

test('Web release checks out nested product dependencies and permits only published Nimi dependencies', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-web-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workflow = parseYaml(await readFile(new URL('../templates/hosted-web-release.yml', import.meta.url), 'utf8'));
  const steps = workflow.jobs.build.steps;
  assert.equal(steps.find(step => step.uses?.startsWith('actions/checkout@')).with.submodules, 'recursive');
  assert.ok(steps.find(step => step.name === 'Check published Nimi dependency resolutions').run.includes('assertPublishedNimiDependencies'));
  const deps = { reader: { specifier: 'workspace:*', version: 'link:../../packages/reader' } };
  const lock = () => writeFile(path.join(root, 'pnpm-lock.yaml'), JSON.stringify({ importers: { '.': { dependencies: deps } } }));
  assert.throws(() => assertPublishedNimiDependencies(root), /requires pnpm-lock.yaml/);
  await lock();
  assert.doesNotThrow(() => assertPublishedNimiDependencies(root));
  deps['@nimiplatform/sdk'] = { specifier: 'workspace:*', version: 'link:../sdk' };
  await lock();
  assert.throws(() => assertPublishedNimiDependencies(root), /local resolution @nimiplatform\/sdk/);
  deps['@nimiplatform/sdk'] = { specifier: 'https://example.test/sdk.tgz', version: 'https://example.test/sdk.tgz' };
  await lock();
  assert.throws(() => assertPublishedNimiDependencies(root), /requires a published version/);
  deps['@nimiplatform/sdk'] = { specifier: '^1.0.0', version: '1.2.0(react@19.3.1)' };
  await lock();
  assert.doesNotThrow(() => assertPublishedNimiDependencies(root));
  deps.api = { specifier: 'workspace:@nimiplatform/sdk@*', version: 'link:packages/sdk' };
  await lock();
  assert.throws(() => assertPublishedNimiDependencies(root), /local resolution @nimiplatform\/sdk/);
});

test('published asset verification retries missing proofs and fails on other verification errors', async (t) => {
  const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git/bin/bash.exe') : 'bash';
  if (spawnSync(bash, ['--version']).error?.code === 'ENOENT') return t.skip('requires Bash');
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-release-proof-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workflow = parseYaml(await readFile(new URL('../templates/hosted-web-release.yml', import.meta.url), 'utf8'));
  const publish = workflow.jobs.publish.steps.find(step => step.name === 'Publish exact assets').run;
  const command = `sleep() { :; }
gh() {
  case "$2" in
    view) echo false ;;
    verify-asset)
      echo attempt >> calls
      if [[ "$CASE" == mismatch ]]; then echo 'asset digest mismatch' >&2; return 1; fi
      if [[ "$CASE" == available && $(wc -l < calls) -ge 2 ]]; then return 0; fi
      echo "no attestations found for tag $GITHUB_REF_NAME (sha1:abc)" >&2; return 1 ;;
    *) return 2 ;;
  esac
}
` + publish;
  for (const [scenario, status, attempts] of [['available', 0, 2], ['mismatch', 1, 1], ['missing', 1, 6]]) {
    await writeFile(path.join(root, 'calls'), '');
    const run = spawnSync(bash, ['-s'], { cwd: root, encoding: 'utf8', input: command,
      env: { ...process.env, CASE: scenario, WEB_VERSION: '1.0.0', GITHUB_REF_NAME: 'web-v1.0.0', GITHUB_REPOSITORY: 'example/app' } });
    assert.equal(run.status, status, run.stderr);
    assert.equal((await readFile(path.join(root, 'calls'), 'utf8')).trim().split('\n').length, attempts);
  }
});

test('hosted input pins product, official account and release asset paths together', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-hosted-app-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: '3d-studio', version: '1.0.0', private: true }),
  );
  await writeFile(path.join(root, 'pnpm-lock.yaml'), PUBLISHED_LOCK);
  await writeFile(
    path.join(root, 'nimi.app.yaml'),
    [
      'schema_version: 2',
      'app_id: 3d.studio',
      'profile: standalone',
      'manifest_role: submitted-input',
      'carriers: [web]',
      'locales:',
      '  en:',
      '    display_name: 3D Studio',
      '    summary: 3D Studio web app',
      'public_slug: studio',
      'app_access: [runtime.consume]',
      'ai_slots:',
      '  - slot_id: main',
      '    capability_contract: text.generate',
      'storage_policy:',
      '  kind: nimi-mediated-default',
      '',
    ].join('\n'),
  );
  const icon = artwork(128, 128, [20, 90, 130, 255]);
  await writeFile(path.join(root, 'app-icon.png'), icon);
  await writeFile(path.join(root, 'nimi.app.yaml'), (await readFile(path.join(root, 'nimi.app.yaml'), 'utf8')) + 'metadata: { icon: app-icon.png }\n');
  const options = { root, serve: false, release: true, credentialMode: 'same-origin-cookie', env: {} },
    vite = releaseConfig(options);
  const config = JSON.parse(vite.define.__NIMI_APP_WEB_CONFIG__);
  assert.equal(config.credentialMode, 'same-origin-cookie');
  assert.equal(config.officialWebBaseUrl, 'https://nimi.ai');
  assert.equal(config.realmEnvironmentId, 'production');
  assert.equal(config.redirectUri, 'https://studio.nimi.xyz/');
  assert.ok(isClientId(config.clientId));
  assert.ok(isAppId('3d.studio'));
  assert.ok(!isAppId('acme_draw'));
  assert.ok(!isAppId('a.' + 'x'.repeat(119)));
  assert.equal(hostedWebIdentity('nimi.shijing', 'shijing').clientId, 'nimi.shijing.web');
  assert.throws(
    () => releaseConfig({ ...options, env: { NIMI_WEB_OFFICIAL_WEB_URL: 'https://other.example' } }),
    /conflicts/,
  );
  assert.equal(vite.base, '/');
  assert.equal(vite.build.outDir, 'dist/renderer');
  assert.equal(vite.build.assetsDir, '_releases/1.0.0/assets');
  const customOutVite = releaseConfig({ ...options, outDir: 'dist-web' });
  assert.equal(customOutVite.build.outDir, 'dist-web');
  assert.equal(customOutVite.build.assetsDir, '_releases/1.0.0/assets');
  let info;
  vite.plugins[0].generateBundle.call({
    emitFile(file) {
      if (file.fileName.endsWith('.png')) assert.deepEqual(file.source, icon);
      else info = JSON.parse(file.source);
    },
  });
  assert.equal(info.shell_bootstrap.iconUrl, '/_releases/1.0.0/app-icon.png');
  assert.equal(info.shell_bootstrap.description, '3D Studio web app');
  assert.equal(info.shell_bootstrap.introductionUrl, 'https://nimi.ai/apps/studio');
  assert.equal(info.client_id, config.clientId);
  assert.equal(info.coordination_protocol, undefined);
  assert.equal(info.official_web_url, config.officialWebBaseUrl);
  assert.equal(info.shell_bootstrap.appId, '3d.studio');
  assert.equal(info.shell_bootstrap.slug, 'studio');
  assert.equal(info.shell_bootstrap.displayName, '3D Studio');
  assert.equal(info.shell_bootstrap.accessMode, 'auth-required');
  assert.equal(info.shell_bootstrap.surfaceTone, 'auto');
  assert.equal(info.shell_bootstrap.aiSlots[0].slotId, 'main');
  const bearer = releaseConfig({ ...options, credentialMode: undefined });
  assert.equal(JSON.parse(bearer.define.__NIMI_APP_WEB_CONFIG__).credentialMode, undefined);
  const dir = path.join(root, 'dist-web');
  await mkdir(dir);
  await mkdir(path.join(dir, '_releases/1.0.0'), { recursive: true });
  await writeFile(path.join(dir, '_releases/1.0.0/app-icon.png'), icon);
  await writeFile(path.join(dir, 'index.html'), '<main>App</main>');
  await writeFile(path.join(dir, 'nimi-web-bundle.json'), JSON.stringify(info));
  await writeFile(path.join(dir, '_routes.json'), '{}');
  const archive = path.join(root, 'app.zip');
  await packHostedWeb(dir, archive);
  const entries = readNimiAppArchive(await readFile(archive));
  assert.deepEqual([...entries.keys()].sort(), ['_releases/1.0.0/app-icon.png', 'index.html', 'nimi-web-bundle.json']);
});

test('hosted Web release validates optional routing_mode in bundle metadata and archive packing', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-hosted-routing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: '3d-studio', version: '1.0.0', private: true }),
  );
  await writeFile(path.join(root, 'pnpm-lock.yaml'), PUBLISHED_LOCK);
  const writeManifest = (extra = '') =>
    writeFile(
      path.join(root, 'nimi.app.yaml'),
      [
        'schema_version: 2',
        'app_id: 3d.studio',
        'profile: standalone',
        'manifest_role: submitted-input',
        'carriers: [web]',
        'locales:',
        '  en:',
        '    display_name: 3D Studio',
        '    summary: 3D Studio web app',
        'public_slug: studio',
        'app_access: [runtime.consume]',
        'storage_policy:',
        '  kind: nimi-mediated-default',
        extra,
      ].join('\n'),
    );
  const emitInfo = (vite) => {
    let info;
    vite.plugins[0].generateBundle.call({
      emitFile(file) {
        info = JSON.parse(file.source);
      },
    });
    return info;
  };

  await writeManifest('routing_mode: spa\n');
  const spaVite = releaseConfig({ root, serve: false, release: true, env: {} });
  const spaInfo = emitInfo(spaVite);
  assert.equal(spaInfo.routing_mode, 'spa');

  await writeManifest('routing_mode: static-pages\n');
  const staticVite = releaseConfig({ root, serve: false, release: true, env: {} });
  assert.equal(emitInfo(staticVite).routing_mode, 'static-pages');

  assert.throws(
    () => releaseConfig({ root, serve: false, release: true, env: { NIMI_WEB_ROUTING_MODE: 'spa' } }),
    /conflicts/,
  );

  await writeManifest('routing_mode: invalid\n');
  assert.throws(() => releaseConfig({ root, serve: false, release: true, env: {} }), /routing_mode/);

  await writeManifest('');
  const envSpaVite = releaseConfig({ root, serve: false, release: true, env: { NIMI_WEB_ROUTING_MODE: 'spa' } });
  assert.equal(emitInfo(envSpaVite).routing_mode, 'spa');
  assert.throws(
    () => releaseConfig({ root, serve: false, release: true, env: { NIMI_WEB_ROUTING_MODE: 'custom' } }),
    /routing_mode/,
  );

  // packHostedWeb rejects invalid routing_mode or spa with exported HTML pages, while permitting _releases/*.html and static-pages.
  const badDir = path.join(root, 'dist-bad-mode');
  await mkdir(badDir);
  await writeFile(path.join(badDir, 'index.html'), '<main>App</main>');
  await writeFile(path.join(badDir, 'nimi-web-bundle.json'), JSON.stringify({ ...spaInfo, routing_mode: 'bogus' }));
  await assert.rejects(packHostedWeb(badDir, path.join(root, 'bad-mode.zip')), /routing_mode/);

  const conflictDir = path.join(root, 'dist-conflict');
  await mkdir(conflictDir);
  await writeFile(path.join(conflictDir, 'index.html'), '<main>App</main>');
  await writeFile(path.join(conflictDir, 'about.html'), '<main>About</main>');
  await writeFile(path.join(conflictDir, 'nimi-web-bundle.json'), JSON.stringify(spaInfo));
  await assert.rejects(packHostedWeb(conflictDir, path.join(root, 'conflict.zip')), /exported HTML pages/);

  const staticDir = path.join(root, 'dist-static');
  await mkdir(staticDir);
  await writeFile(path.join(staticDir, 'index.html'), '<main>App</main>');
  await writeFile(path.join(staticDir, 'about.html'), '<main>About</main>');
  await writeFile(path.join(staticDir, 'nimi-web-bundle.json'), JSON.stringify({ ...spaInfo, routing_mode: 'static-pages' }));
  await packHostedWeb(staticDir, path.join(root, 'static.zip'));

  // packHostedWeb hard-blocks __nimi/** and _releases/**/*.html entries.
  const forbiddenReleaseHtmlDir = path.join(root, 'dist-forbidden-release-html');
  await mkdir(path.join(forbiddenReleaseHtmlDir, '_releases/1.0.0/assets'), { recursive: true });
  await writeFile(path.join(forbiddenReleaseHtmlDir, 'index.html'), '<main>App</main>');
  await writeFile(path.join(forbiddenReleaseHtmlDir, '_releases/1.0.0/assets/template.html'), '<p>chunk</p>');
  await writeFile(path.join(forbiddenReleaseHtmlDir, 'nimi-web-bundle.json'), JSON.stringify(spaInfo));
  await assert.rejects(
    packHostedWeb(forbiddenReleaseHtmlDir, path.join(root, 'forbidden-release-html.zip')),
    /_releases\//,
  );

  const forbiddenNimiDir = path.join(root, 'dist-forbidden-nimi');
  await mkdir(path.join(forbiddenNimiDir, '__nimi/shell'), { recursive: true });
  await writeFile(path.join(forbiddenNimiDir, 'index.html'), '<main>App</main>');
  await writeFile(path.join(forbiddenNimiDir, '__nimi/shell/spoof.js'), 'console.log(1);');
  await writeFile(path.join(forbiddenNimiDir, 'nimi-web-bundle.json'), JSON.stringify(spaInfo));
  await assert.rejects(
    packHostedWeb(forbiddenNimiDir, path.join(root, 'forbidden-nimi.zip')),
    /__nimi\//,
  );

  // Local .tgz override in pnpm-workspace.yaml is rejected by hostedWebViteConfig, releaseConfig, and packHostedWeb.
  await writeFile(
    path.join(root, 'pnpm-workspace.yaml'),
    'overrides:\n  "@nimiplatform/app-shell": "file:./local/app-shell.tgz"\n',
  );
  assert.throws(
    () => releaseConfig({ root, serve: false, release: true, env: {} }),
    /published Nimi dependencies|local override/iu,
  );
  assert.throws(
    () => hostedWebViteConfig(
      {
        schema_version: 2,
        app_id: '3d.studio',
        profile: 'standalone',
        manifest_role: 'submitted-input',
        carriers: ['web'],
        locales: { en: { display_name: '3D Studio', summary: '3D Studio web app' } },
        public_slug: 'studio',
        app_access: ['runtime.consume'],
        storage_policy: { kind: 'nimi-mediated-default' },
      },
      { NIMI_WEB_VERSION: '1.0.0' },
      'same-origin-cookie',
      { root, outDir: 'dist-web' },
    ),
    /published Nimi dependencies|local override/iu,
  );
  await assert.rejects(
    packHostedWeb(staticDir, path.join(root, 'tgz-blocked.zip')),
    /published Nimi dependencies|local override/iu,
  );

  // Staging directory outside any project root fails closed in production packHostedWeb.
  const orphanStaging = await mkdtemp(path.join(os.tmpdir(), 'nimi-hosted-orphan-'));
  t.after(() => rm(orphanStaging, { recursive: true, force: true }));
  await writeFile(path.join(orphanStaging, 'index.html'), '<main>Orphan</main>');
  await writeFile(path.join(orphanStaging, 'nimi-web-bundle.json'), JSON.stringify(spaInfo));
  await assert.rejects(
    packHostedWeb(orphanStaging, path.join(orphanStaging, '..', 'orphan.zip')),
    /requires options\.root/iu,
  );

  // packHostedWeb blocks JS chunks leaking @nimiplatform/app-shell/runtime.
  const cleanRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-hosted-leak-'));
  t.after(() => rm(cleanRoot, { recursive: true, force: true }));
  await writeFile(path.join(cleanRoot, 'pnpm-lock.yaml'), PUBLISHED_LOCK);
  const leakOut = path.join(cleanRoot, 'dist-web');
  await mkdir(path.join(leakOut, 'assets'), { recursive: true });
  await writeFile(path.join(leakOut, 'index.html'), '<main>App</main>');
  await writeFile(path.join(leakOut, 'nimi-web-bundle.json'), JSON.stringify(spaInfo));
  await writeFile(path.join(leakOut, 'assets', 'index.js'), "Symbol.for('@nimiplatform/app-shell/runtime-loaded');");
  await assert.rejects(
    packHostedWeb(leakOut, path.join(cleanRoot, 'leak.zip'), { root: cleanRoot }),
    /leaks host-injected shell runtime/iu,
  );

  // packHostedWeb strictly requires complete canonical shell_bootstrap (rejects omitted, {}, and partial objects before writing archive).
  const strictRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-hosted-strict-bootstrap-'));
  t.after(() => rm(strictRoot, { recursive: true, force: true }));
  await writeFile(path.join(strictRoot, 'pnpm-lock.yaml'), PUBLISHED_LOCK);
  const omitField = (field) => {
    const copy = { ...spaInfo.shell_bootstrap };
    delete copy[field];
    return copy;
  };
  const badBootstraps = [
    ['omitted', undefined, /Missing or invalid hosted Web shell_bootstrap/u],
    ['null', null, /Missing or invalid hosted Web shell_bootstrap/u],
    ['empty-object', {}, /shell_bootstrap\.appId/u],
    ['mismatched-appId', { ...spaInfo.shell_bootstrap, appId: 'other.app' }, /shell_bootstrap\.appId/u],
    ['missing-slug', omitField('slug'), /shell_bootstrap\.slug/u],
    ['missing-clientId', omitField('clientId'), /shell_bootstrap\.clientId/u],
    ['mismatched-clientId', { ...spaInfo.shell_bootstrap, clientId: 'other.app.web' }, /shell_bootstrap\.clientId/u],
    ['missing-displayName', omitField('displayName'), /shell_bootstrap\.displayName/u],
    ['missing-accessMode', omitField('accessMode'), /shell_bootstrap\.accessMode/u],
    ['invalid-accessMode', { ...spaInfo.shell_bootstrap, accessMode: 'required' }, /shell_bootstrap\.accessMode/u],
    ['missing-surfaceTone', omitField('surfaceTone'), /shell_bootstrap\.surfaceTone/u],
    ['missing-aiSlots', omitField('aiSlots'), /shell_bootstrap\.aiSlots/u],
    ['missing-remoteAccess', omitField('remoteAccess'), /shell_bootstrap\.remoteAccess/u],
    ['missing-remoteAccess-mode', { ...spaInfo.shell_bootstrap, remoteAccess: {} }, /shell_bootstrap\.remoteAccess\.mode/u],
  ];
  for (const [label, badBootstrap, expectedPattern] of badBootstraps) {
    const caseDir = path.join(strictRoot, `dist-${label}`);
    const outZip = path.join(strictRoot, `${label}.zip`);
    await mkdir(caseDir, { recursive: true });
    await writeFile(path.join(caseDir, 'index.html'), '<main>App</main>');
    const bundlePayload = { ...spaInfo };
    if (badBootstrap === undefined) {
      delete bundlePayload.shell_bootstrap;
    } else {
      bundlePayload.shell_bootstrap = badBootstrap;
    }
    await writeFile(path.join(caseDir, 'nimi-web-bundle.json'), JSON.stringify(bundlePayload));
    await assert.rejects(
      packHostedWeb(caseDir, outZip, { root: strictRoot }),
      expectedPattern,
      `expected packHostedWeb rejection for shell_bootstrap=${label}`,
    );
  }
});

test('hosted Web release carries cross_origin_isolation into nimi-web-bundle.json and validates boolean in packHostedWeb', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-hosted-coi-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'daw-web', version: '1.0.0', private: true }));
  await writeFile(path.join(root, 'pnpm-lock.yaml'), PUBLISHED_LOCK);
  const writeManifest = (extra = '') =>
    writeFile(
      path.join(root, 'nimi.app.yaml'),
      [
        'schema_version: 2',
        'app_id: daw.studio',
        'profile: standalone',
        'manifest_role: submitted-input',
        'carriers: [web]',
        'locales:',
        '  en:',
        '    display_name: DAW Studio',
        '    summary: Audio workstation',
        'public_slug: dawstudio',
        'app_access: [runtime.consume]',
        'storage_policy:',
        '  kind: nimi-mediated-default',
        extra,
      ].join('\n'),
    );
  const emitInfo = (vite) => {
    let info;
    vite.plugins[0].generateBundle.call({ emitFile(file) { info = JSON.parse(file.source); } });
    return info;
  };

  await writeManifest('cross_origin_isolation: true\n');
  const isolatedInfo = emitInfo(releaseConfig({ root, serve: false, release: true, env: {} }));
  assert.equal(isolatedInfo.cross_origin_isolation, true);

  await writeManifest('cross_origin_isolation: false\n');
  const nonIsolatedInfo = emitInfo(releaseConfig({ root, serve: false, release: true, env: {} }));
  assert.equal(nonIsolatedInfo.cross_origin_isolation, undefined);

  const okDir = path.join(root, 'dist-ok');
  await mkdir(okDir);
  await writeFile(path.join(okDir, 'index.html'), '<main>DAW</main>');
  await writeFile(path.join(okDir, 'nimi-web-bundle.json'), JSON.stringify(isolatedInfo));
  await packHostedWeb(okDir, path.join(root, 'ok.zip'), { root });

  const badDir = path.join(root, 'dist-bad-coi');
  await mkdir(badDir);
  await writeFile(path.join(badDir, 'index.html'), '<main>DAW</main>');
  await writeFile(path.join(badDir, 'nimi-web-bundle.json'), JSON.stringify({ ...isolatedInfo, cross_origin_isolation: 'true' }));
  await assert.rejects(
    packHostedWeb(badDir, path.join(root, 'bad-coi.zip'), { root }),
    /Invalid hosted Web cross_origin_isolation/u,
  );
});
