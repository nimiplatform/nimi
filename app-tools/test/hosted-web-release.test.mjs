import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { nimiWebViteConfig } from '../lib/web-development.mjs';
import { isAppId, isClientId, hostedWebIdentity } from '../lib/app-identifiers.mjs';
import { assertPublishedNimiDependencies, packHostedWeb } from '../lib/hosted-web-release.mjs';
import { readNimiAppArchive } from '../lib/app-pack.mjs';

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
    path.join(root, 'nimi.app.yaml'),
    'app_id: 3d.studio\npublic_slug: studio\nversion: 1.0.0\napp_access: [runtime.consume]\n',
  );
  const options = { root, serve: false, release: true, credentialMode: 'same-origin-cookie', env: {} },
    vite = nimiWebViteConfig(options);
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
    () => nimiWebViteConfig({ ...options, env: { NIMI_WEB_OFFICIAL_WEB_URL: 'https://other.example' } }),
    /conflicts/,
  );
  assert.equal(vite.base, '/');
  assert.equal(vite.build.assetsDir, '_releases/1.0.0/assets');
  let info;
  vite.plugins[0].generateBundle.call({
    emitFile(file) {
      info = JSON.parse(file.source);
    },
  });
  assert.equal(info.client_id, config.clientId);
  assert.equal(info.coordination_protocol, undefined);
  assert.equal(info.official_web_url, config.officialWebBaseUrl);
  const bearer = nimiWebViteConfig({ ...options, credentialMode: undefined });
  assert.equal(JSON.parse(bearer.define.__NIMI_APP_WEB_CONFIG__).credentialMode, undefined);
  const dir = path.join(root, 'dist-web');
  await mkdir(dir);
  await writeFile(path.join(dir, 'index.html'), '<main>App</main>');
  await writeFile(path.join(dir, 'nimi-web-bundle.json'), JSON.stringify(info));
  await writeFile(path.join(dir, '_routes.json'), '{}');
  const archive = path.join(root, 'app.zip');
  await packHostedWeb(dir, archive);
  const entries = readNimiAppArchive(await readFile(archive));
  assert.deepEqual([...entries.keys()], ['index.html', 'nimi-web-bundle.json']);
});
