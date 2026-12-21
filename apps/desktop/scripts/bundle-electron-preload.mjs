import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { electronBundleOutput } from './lib/electron-bundle-output.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { outDir } = electronBundleOutput(appRoot, process.argv.slice(2));

await build({
  entryPoints: {
    preload: path.join(appRoot, 'src-electron/preload.cts'),
    'system-entry-preload': path.join(appRoot, 'src-electron/system-entry-preload.cts'),
    'managed-web-preload': path.join(appRoot, 'src-electron/managed-web-preload.cts'),
  },
  outdir: outDir,
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'silent',
});
