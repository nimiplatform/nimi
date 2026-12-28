import { build } from 'esbuild';
import { build as buildRenderer } from 'vite';
import { mkdir, open, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHarnessPreload } from '../../../harness/scripts/bundle-electron-preload.mjs';

const banner = "import { createRequire as __nimiRequire } from 'node:module'; const require = __nimiRequire(import.meta.url);";

// Home builds before starting the workbench. Close it before rebuilding
// manually because the running process can still load its old split chunks.
async function pruneWorkbenchChunks(main, outputs) {
  const current = new Set(Object.keys(outputs).map(file => path.basename(file)));
  for (const entry of await readdir(main, { withFileTypes: true })) {
    if (!entry.isFile() || current.has(entry.name) || !/^[\w-]+-[A-Z2-7]{8}\.js$/u.test(entry.name)) continue;
    const file = path.join(main, entry.name);
    const handle = await open(file, 'r');
    const header = Buffer.alloc(banner.length);
    try { await handle.read(header); }
    finally { await handle.close(); }
    if (header.toString() === banner) await unlink(file);
  }
}

// Harness runs inside the product's existing Local App Host. Its renderer,
// preload and isolated worker ship in that host's signed application archive.
export async function buildHomeHarness(outDir, version) {
  const root = fileURLToPath(new URL('../../../harness/', import.meta.url));
  const output = path.join(outDir, 'harness');
  const main = path.join(output, 'dist-electron');
  await mkdir(main, { recursive: true });
  await writeFile(path.join(output, 'package.json'), JSON.stringify({ type: 'module', version }));
  await buildHarnessPreload(main);
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: ['src-electron/main.ts', 'src-electron/engine-worker.ts'],
    outdir: main, bundle: true, splitting: true, platform: 'node', target: 'node22', format: 'esm',
    external: ['electron', 'original-fs', 'sharp', '@nimiplatform/kit-protected-local-*'],
    define: { __NIMI_ELECTRON_PRODUCTION__: 'true' },
    banner: { js: banner }, metafile: true,
  });
  await buildRenderer({
    root, build: { outDir: path.join(output, 'dist'), emptyOutDir: true }, logLevel: 'warn',
    define: { __NIMI_HARNESS_VERSION__: JSON.stringify(version) },
  });
  await pruneWorkbenchChunks(main, metafile.outputs);
}
