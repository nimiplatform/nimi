import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assertLocalDevelopmentPackageScripts,
  readElectronAIConfigAllowedRoutes,
  readElectronCapabilityContractRefs,
  resolveElectronLocalDevelopmentPlan,
  resolveLocalDevelopmentCarrier,
  resolveLocalDevelopmentHostSourceDirectory,
} from '../src-electron/local-development-plan.js';

const scripts = {
  dev: 'nimi-app dev --shell electron',
  'dev:shell': 'nimi-app dev',
  'dev:renderer': 'next dev --hostname 127.0.0.1 --port 6002',
  'build:electron': 'node scripts/build-electron.mjs',
};

test('supervised development accepts the existing Next renderer without changing its command', () => {
  const original = structuredClone(scripts);
  assert.doesNotThrow(() => assertLocalDevelopmentPackageScripts(scripts));
  assert.deepEqual(scripts, original);
  assert.doesNotThrow(() => assertLocalDevelopmentPackageScripts({ ...scripts, 'dev:renderer': 'vite --host 127.0.0.1 --port 6002 --strictPort' }));
});

test('framework-neutral renderer support still requires the official supervisor and real commands', () => {
  for (const changes of [
    { dev: 'electron .' },
    { 'dev:renderer': '' },
    { 'dev:renderer': 'pnpm run dev:renderer' },
    { 'dev:renderer': 'nimi-app dev' },
    { 'dev:renderer': 'next dev\nnode extra.mjs' },
    { 'build:electron': '' },
  ]) {
    assert.throws(() => assertLocalDevelopmentPackageScripts({ ...scripts, ...changes }), /local-development-project-changed/);
  }
});

test('resolves an App-owned Host source directory before launch and keeps the scaffold default', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-host-source-'));
  try {
    for (const name of ['src-electron', 'electron']) await mkdir(path.join(root, name));
    assert.equal(await resolveLocalDevelopmentHostSourceDirectory(root, undefined), await realpath(path.join(root, 'src-electron')));
    assert.equal(await resolveLocalDevelopmentHostSourceDirectory(root, 'electron'), await realpath(path.join(root, 'electron')));
    await writeFile(path.join(root, 'file.ts'), 'export {};');
    for (const invalid of ['missing', 'file.ts', '../other', '/tmp', '.', 'electron/../src-electron', 'electron\\main']) {
      await assert.rejects(resolveLocalDevelopmentHostSourceDirectory(root, invalid), /local-development-host-source-unavailable/);
    }
    if (process.platform !== 'win32') {
      await symlink(os.tmpdir(), path.join(root, 'outside'));
      await assert.rejects(resolveLocalDevelopmentHostSourceDirectory(root, 'outside'), /local-development-host-source-unavailable/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolves local development carrier strictly from v2 nimi.app.yaml#carriers without v1 fallback', () => {
  assert.equal(resolveLocalDevelopmentCarrier({ carriers: ['managed-web'] }), 'managed-web');
  assert.equal(resolveLocalDevelopmentCarrier({ carriers: ['managed-web', 'web'] }), 'managed-web');
  assert.equal(resolveLocalDevelopmentCarrier({ carriers: ['native'] }), 'native');
  assert.equal(resolveLocalDevelopmentCarrier({ carriers: ['native', 'web', 'mobile'] }), 'native');
  assert.throws(() => resolveLocalDevelopmentCarrier({}), /local-development-project-changed/u);
  assert.throws(() => resolveLocalDevelopmentCarrier({ carriers: [] }), /local-development-project-changed/u);
  assert.throws(() => resolveLocalDevelopmentCarrier({ carriers: ['managed-web', 'native'] }), /local-development-project-changed/u);
  assert.throws(() => resolveLocalDevelopmentCarrier({ carriers: ['web'] }), /local-development-platform-unsupported/u);
  assert.throws(() => resolveLocalDevelopmentCarrier({ carriers: ['desktop'] }), /local-development-project-changed/u);
});

test('local development manifest readers accept only schema_version: 2 ai_slots and reject retired v1 fields', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-plan-v2-'));
  try {
    const manifestPath = path.join(root, 'nimi.app.yaml');
    await writeFile(manifestPath, [
      'schema_version: 2',
      'app_id: example.v2',
      'carriers: [managed-web]',
      'locales:',
      '  en: { display_name: Example V2, summary: V2 app }',
      'ai_slots:',
      '  - slot_id: main',
      '    capability_contract: text.generate',
      '    local_only: true',
      '  - slot_id: voice',
      '    capability_contract: audio.synthesize',
      '    allowed_routes: [local]',
    ].join('\n'), 'utf8');
    assert.deepEqual(await readElectronAIConfigAllowedRoutes(manifestPath), ['local']);
    assert.deepEqual(await readElectronCapabilityContractRefs(manifestPath), ['text.generate', 'audio.synthesize']);

    for (const unsupported of [
      'app_id: example.v1\ndisplay_name: Legacy\n',
      'schema_version: 1\napp_id: example.v1\ndisplay_name: Legacy\n',
      'schema_version: 3\napp_id: example.v3\n',
    ]) {
      await writeFile(manifestPath, unsupported, 'utf8');
      const expected = { reasonCode: 'local-development-manifest-version-unsupported', message: /nimi\.app\.yaml.*schema_version: 2/u };
      await assert.rejects(readElectronAIConfigAllowedRoutes(manifestPath), expected);
      await assert.rejects(readElectronCapabilityContractRefs(manifestPath), expected);
    }
    for (const retired of [
      'schema_version: 2\napp_id: example.v2\nai_config_ui:\n  allowed_routes: [local]\n',
      'schema_version: 2\napp_id: example.v2\ncapability_contract_refs: [text.generate]\n',
      'schema_version: 2\napp_id: example.v2\ndisplay_name: Legacy\n',
    ]) {
      await writeFile(manifestPath, retired, 'utf8');
      await assert.rejects(readElectronAIConfigAllowedRoutes(manifestPath), /local-development-project-changed/u);
      await assert.rejects(readElectronCapabilityContractRefs(manifestPath), /local-development-project-changed/u);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a v2 App ID change remains a project change when preparing a launch', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-plan-id-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'nimi.app.yaml'), [
    'schema_version: 2',
    'app_id: example.changed',
    'locales: { en: { display_name: Changed } }',
  ].join('\n'));
  await assert.rejects(resolveElectronLocalDevelopmentPlan(root, 'example.original', 'electron'), {
    reasonCode: 'local-development-project-changed',
  });
});
