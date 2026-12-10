import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parseAppManifestV2, projectShellBootstrapAiSlots } from './app-manifest-v2.mjs';

// Custom packagers call this on the staging app root before building the ASAR.
export function stageElectronHostManifest(projectRoot, outputRoot) {
  const manifest = parseAppManifestV2(readFileSync(path.join(projectRoot, 'nimi.app.yaml'), 'utf8'));
  if (!manifest.hasNative) throw new Error('An Electron host projection requires a native App carrier.');
  writeElectronHostProjection(outputRoot, manifest);
}

// The native dev host and packaged Electron main consume the same manifest projection.
export function writeElectronHostProjection(root, manifest) {
  const dir = path.join(root, '.nimi', 'local');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'electron-host.json');
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify({ appId: manifest.app_id, aiSlots: projectShellBootstrapAiSlots(manifest.ai_slots) }), { flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
