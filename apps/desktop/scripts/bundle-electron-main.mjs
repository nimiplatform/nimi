import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { buildHomeHarness } from './lib/home-harness.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { electronBundleOutput } from './lib/electron-bundle-output.mjs';
import { macOSReleaseRealmBaseURL } from './lib/macos-release-process.mjs';
import { stageManagedWebPlatformShell } from './lib/managed-web-platform-shell.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appRoot, '../..');
const { releaseBuild, outDir } = electronBundleOutput(appRoot, process.argv.slice(2));
await build({
  entryPoints: [path.join(appRoot, 'src-electron/main.ts')],
  outfile: path.join(outDir, 'main.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: releaseBuild ? undefined : 'external',
  external: releaseBuild
    ? ['electron', 'sharp', '@nimiplatform/kit-protected-local-darwin-arm64']
    : ['electron', '@nimiplatform/*', 'yaml'],
  define: {
    __NIMI_ELECTRON_DEVELOPMENT_BUILD__: JSON.stringify(!releaseBuild),
    __NIMI_MACOS_RELEASE_REALM_BASE_URL__: JSON.stringify(
      releaseBuild && process.platform === 'darwin'
        ? macOSReleaseRealmBaseURL(process.env.NIMI_MACOS_RELEASE_REALM_URL)
        : 'https://realm.nimi.ai',
    ),
  },
  banner: releaseBuild ? {
    js: "import { createRequire as __nimiCreateRequire } from 'node:module'; const require = __nimiCreateRequire(import.meta.url);",
  } : undefined,
  logLevel: 'silent',
});

await build({
  entryPoints: [path.join(appRoot, 'src-electron/entry.ts')],
  outfile: path.join(outDir, 'entry.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['electron', './main.js', './managed-web-carrier.js'],
  logLevel: 'silent',
});

await build({
  entryPoints: [path.join(appRoot, 'src-electron/managed-web-carrier.ts')],
  outfile: path.join(outDir, 'managed-web-carrier.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: releaseBuild ? undefined : 'external',
  external: releaseBuild
    ? ['electron', 'original-fs', 'sharp', '@nimiplatform/kit-protected-local-darwin-arm64', '@nimiplatform/kit-protected-local-win32-x64']
    : ['electron', 'original-fs', '@nimiplatform/*', 'yaml'],
  define: {
    __NIMI_ELECTRON_DEVELOPMENT_BUILD__: JSON.stringify(!releaseBuild),
  },
  banner: releaseBuild ? {
    js: "import { createRequire as __nimiCreateRequire } from 'node:module'; const require = __nimiCreateRequire(import.meta.url);",
  } : undefined,
  logLevel: 'silent',
});

await build({
  entryPoints: [path.join(appRoot, 'src-electron/managed-web-carrier-runtime.ts')],
  outfile: path.join(outDir, 'managed-web-carrier-runtime.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: releaseBuild ? undefined : 'external',
  external: releaseBuild
    ? ['electron', 'original-fs', 'sharp', '@nimiplatform/kit-protected-local-darwin-arm64', '@nimiplatform/kit-protected-local-win32-x64']
    : ['electron', 'original-fs', '@nimiplatform/*', 'yaml'],
  define: {
    __NIMI_ELECTRON_DEVELOPMENT_BUILD__: JSON.stringify(!releaseBuild),
  },
  banner: releaseBuild ? {
    js: "import { createRequire as __nimiCreateRequire } from 'node:module'; const require = __nimiCreateRequire(import.meta.url);",
  } : undefined,
  logLevel: 'silent',
});

await build({
  entryPoints: [path.join(appRoot, 'scripts/local-development-process-guardian.mjs')],
  outfile: path.join(outDir, 'local-development-process-guardian.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  logLevel: 'silent',
});

stageManagedWebPlatformShell({
  appShellRoot: path.join(repoRoot, 'packages', 'app-shell'),
  outDir,
  allowAutoBuild: !releaseBuild,
});
await buildHomeHarness(outDir, JSON.parse(await readFile(path.join(appRoot, 'package.json'), 'utf8')).version);
