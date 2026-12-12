import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createPackage } from '@electron/asar';
import { parseAppManifestV2 } from '../../../app-tools/lib/app-manifest-v2.mjs';

const run = promisify(execFile);
const bridgeModule = new URL('../../../kit/dist/shell/electron/main/index.js', import.meta.url).href;
const entry = `
  const { app } = require('electron');
  (async () => {
    const { createNimiElectronLocalAiBridge } = await import(${JSON.stringify(bridgeModule)});
    const services = {
      aiConfig: {
        get: async () => ({
          record: { slotId: 'main', revision: '1' },
          records: [{ slotId: 'main', revision: '1' }],
          revision: '1',
          config: { capabilities: [{ capabilityContract: 'text.generate' }] },
          effectiveSelections: [{ capabilityContract: 'text.generate', state: 'ready', resource: { oneofKind: 'local', local: {} }, reasons: [] }],
        }),
      },
      ai: {
        scenario: {
          execute: async () => ({
            traceId: 'trace-layout-main',
            output: { type: 'text-generate', items: [{ type: 'text', text: 'ok' }], finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } },
          }),
        },
      },
    };
    const bridge = createNimiElectronLocalAiBridge({ appId: 'nimi.test.local-ai-layout', getServices: () => services });
    try {
      const env = await bridge.ready;
      const unauth = await fetch(env.NIMI_AI_BASE_URL + '/models');
      if (unauth.status !== 401) throw new Error('Unexpected unauthenticated response ' + unauth.status);
      const undeclared = await fetch(env.NIMI_AI_BASE_URL + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + env.NIMI_AI_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'slot:undeclared', messages: [{ role: 'user', content: 'hi' }] }),
      });
      const undeclaredBody = await undeclared.json();
      if (undeclared.status !== 400 || undeclaredBody?.error?.code !== 'NIMI_AI_SLOT_NOT_DECLARED') {
        throw new Error('Unexpected undeclared slot response ' + undeclared.status);
      }
      const admitted = await fetch(env.NIMI_AI_BASE_URL + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + env.NIMI_AI_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'slot:main', messages: [{ role: 'user', content: 'hi' }] }),
      });
      const admittedBody = await admitted.json();
      if (admitted.status !== 200 || admittedBody?.model !== 'slot:main') {
        throw new Error('Expected declared slot to execute with 200, got ' + admitted.status);
      }
      console.log(JSON.stringify({ appPath: app.getAppPath(), admittedModel: admittedBody.model, undeclaredCode: undeclaredBody.error.code }));
    } finally { await bridge.close(); }
  })().then(() => app.exit(0), error => { console.error(error.message); app.exit(1); });
`;

const fixtureManifestYaml = `
schema_version: 2
app_id: nimi.test.local-ai-layout
profile: standalone
manifest_role: submitted-input
carriers:
  - native
locales:
  en:
    display_name: Local AI Layout Fixture
    summary: Fixture manifest declaring a main text.generate slot for Electron host layout checks.
surface_tone: auto
ai_slots:
  - slot_id: main
    capability_contract: text.generate
    label: Main Text Model
    description: Text generation slot for local AI bridge layout verification.
    required: true
storage_policy:
  kind: nimi-mediated-default
app_access:
  - runtime.consume
`;

test('Nimi Harness manifest declares only the transcription AI slot', async () => {
  const manifest = parseAppManifestV2(await readFile(new URL('../../harness/nimi.app.yaml', import.meta.url), 'utf8'));
  const slots = manifest.ai_slots.map(slot => slot.slot_id);
  assert.deepEqual(slots, ['transcription']);
  assert.equal(manifest.ai_slots[0]?.capability_contract, 'audio.transcribe');
});

test('Electron main receives the declared slots in development, managed host and app.asar layouts', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async () => {
  const { default: electron } = await import('electron');
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), 'nimi-bridge-layout-'));
  try {
    const manifest = parseAppManifestV2(fixtureManifestYaml);
    const slots = manifest.ai_slots.map(slot => slot.slot_id);
    assert.ok(slots.includes('main'));
    const dev = path.join(root, 'project', 'dist-electron');
    const managed = path.join(root, 'Nimi Local App Host.app', 'Contents', 'Resources', 'app');
    for (const dir of [dev, managed]) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'slot-layout-test', main: 'main.cjs' }));
      await writeFile(path.join(dir, 'main.cjs'), entry);
    }
    const archive = path.join(root, 'app.asar');
    await createPackage(managed, archive);
    for (const launch of [path.join(dev, 'main.cjs'), managed, archive]) {
      const { stdout } = await run(electron, ['--user-data-dir=' + path.join(root, 'profile'), launch], {
        cwd: root, env: { ...process.env, NIMI_APP_DECLARED_AI_SLOTS: slots.join(',') }, timeout: 30_000,
      });
      const report = JSON.parse(stdout.trim().split(/\r?\n/).find(line => line.startsWith('{')));
      assert.equal(report.admittedModel, 'slot:main');
      assert.equal(report.undeclaredCode, 'NIMI_AI_SLOT_NOT_DECLARED');
      assert.equal(path.normalize(report.appPath), launch.endsWith('main.cjs') ? dev : launch);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
