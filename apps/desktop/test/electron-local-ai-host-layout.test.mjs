import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createPackage } from '@electron/asar';
import electron from 'electron';
import { parseAppManifestV2 } from '../../../app-tools/lib/app-manifest-v2.mjs';

const run = promisify(execFile);
const bridgeModule = new URL('../../../kit/dist/shell/electron/main/local-ai-bridge.js', import.meta.url).href;
const entry = `
  const { app } = require('electron');
  (async () => {
    const { createNimiElectronLocalAiBridge, managedHostDeclaredSlotIds } = await import(${JSON.stringify(bridgeModule)});
    const declaredSlotIds = managedHostDeclaredSlotIds(process.env);
    const bridge = createNimiElectronLocalAiBridge({ appId: 'nimi.harness', declaredSlotIds, getServices: () => undefined });
    try {
      const env = await bridge.ready;
      const response = await fetch(env.NIMI_AI_BASE_URL + '/models');
      if (response.status !== 401) throw new Error('Unexpected loopback response ' + response.status);
      console.log(JSON.stringify({ appPath: app.getAppPath(), slots: [...declaredSlotIds] }));
    } finally { await bridge.close(); }
  })().then(() => app.exit(0), error => { console.error(error.message); app.exit(1); });
`;

test('Electron main receives the declared slots in development, managed host and app.asar layouts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-bridge-layout-'));
  try {
    const manifest = parseAppManifestV2(await readFile(new URL('../../harness/nimi.app.yaml', import.meta.url), 'utf8'));
    const slots = manifest.ai_slots.map(slot => slot.slot_id);
    assert.ok(slots.length > 0);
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
      assert.deepEqual(report.slots, slots);
      assert.equal(path.normalize(report.appPath), launch.endsWith('main.cjs') ? dev : launch);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
