import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const appRoot = fileURLToPath(new URL('../', import.meta.url));

export async function buildZhiyuHomeIntegration() {
  const options = { absWorkingDir: appRoot, bundle: true, platform: 'node', target: 'node22', logLevel: 'silent' };
  await Promise.all([
    build({
      ...options, entryPoints: ['home-integration/index.ts'], outfile: 'dist-electron/home.js',
      format: 'esm', external: ['electron', '@nimiplatform/kit/*', '@nimiplatform/sdk/*'],
    }),
    build({
      ...options, entryPoints: ['src-electron/preload.cts'], outfile: 'dist-electron/preload.cjs',
      format: 'cjs', external: ['electron'],
    }),
  ]);
}
