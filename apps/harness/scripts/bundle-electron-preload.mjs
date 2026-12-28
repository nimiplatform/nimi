import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMacIconPng, encodeWindowsIcon, readAppIcon } from '../../../app-tools/lib/app-icons.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function buildHarnessPreload(outDir) {
  const artwork = readAppIcon(appRoot);
  const [name, icon] = process.platform === 'win32' ? ['app-icon.ico', encodeWindowsIcon(artwork)]
    : process.platform === 'darwin' ? ['app-icon-macos.png', createMacIconPng(artwork)]
    : ['app-icon.png', artwork];
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, name), icon);
  await build({
    entryPoints: [path.join(appRoot, 'src-electron/preload.cts')],
    outfile: path.join(outDir, 'preload.cjs'),
    bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'],
  });
}

if (import.meta.main) await buildHarnessPreload(path.join(appRoot, 'dist-electron'));
