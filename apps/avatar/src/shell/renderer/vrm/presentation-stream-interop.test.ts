// @vitest-environment node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { VRM } from '@pixiv/three-vrm';
import { expect, it } from 'vitest';
import { getVrmLoader } from './vrm-loader.js';

it.skipIf(!process.env.NIMI_TEST_PRESENTATION_DIR)('loads the humanoid and mesh from both committed VRM streams', async () => {
  for (const mib of [12, 40]) {
    const file = path.join(process.env.NIMI_TEST_PRESENTATION_DIR!, String(mib) + '-committed.vrm');
    const bytes = await readFile(file);
    expect(bytes.byteLength).toBe(mib * 1024 * 1024);
    const gltf = await getVrmLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
    const vrm = gltf.userData.vrm as VRM;
    expect(vrm).toBeDefined();
    expect(vrm.meta).toMatchObject({ name: 'Presentation stream fixture' });
    expect(vrm.humanoid.getRawBoneNode('hips')).toBeTruthy();
    expect(vrm.scene.getObjectByProperty('isMesh', true)).toBeTruthy();
  }
});
