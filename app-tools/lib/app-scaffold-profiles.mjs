import { buildWebStarterFiles } from './web-scaffold.mjs';
import path from 'node:path';
import { readFileSync } from 'node:fs';

export const SUPPORTED_APP_SCAFFOLD_PROFILES = ['standalone'];

export function rebaseLocalPackagePaths(value, sourceDir, targetDir) {
  // Parsed pnpm documents retain complete locators in overrides, specifiers
  // and resolutions. Reuse those exact strings in package/peer keys instead
  // of guessing whether a parenthesis belongs to a path or a peer suffix.
  const replacements = new Map();
  const collect = (item) => {
    if (typeof item === 'string' && /^file:[^\r\n]+\.(?:tgz|tar\.gz)$/u.test(item)) {
      replacements.set(item, 'file:' + path.relative(targetDir, path.resolve(sourceDir, item.slice(5))).split(path.sep).join('/'));
    } else if (Array.isArray(item)) item.forEach(collect);
    else if (item && typeof item === 'object') Object.values(item).forEach(collect);
  };
  collect(value);
  if (replacements.size === 0) return value;
  const pattern = new RegExp([...replacements.keys()].sort((a, b) => b.length - a.length)
    .map((locator) => locator.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|'), 'gu');
  const rebase = (text) => text.replace(pattern, (locator) => replacements.get(locator));
  const rewrite = (item) => {
    if (typeof item === 'string') return rebase(item);
    if (Array.isArray(item)) return item.map(rewrite);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item)
      .map(([key, child]) => [rebase(key), rewrite(child)]));
    return item;
  };
  return rewrite(value);
}

export function resolveWindowsResourceVersion(appVersion) {
  const semverPattern = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u;
  if (typeof appVersion !== 'string' || !semverPattern.test(appVersion)) {
    throw new Error(`Windows production packaging requires an exact semantic App version: ${String(appVersion)}`);
  }
  const coreComponents = appVersion.split(/[+-]/u, 1)[0].split('.');
  if (coreComponents.some((component) => BigInt(component) > 65535n)) {
    throw new Error(`Windows production packaging requires App version core components in the 0..65535 range: ${appVersion}`);
  }
  return `${coreComponents.join('.')}.0`;
}

export function buildDefaultStarterFiles(identity) {
  if (identity.platform === 'web') return [...buildWebStarterFiles(identity, { productArea: renderDefaultProductArea(identity), navigation: renderDefaultAppNavigation() }), ...buildGeneratedModuleCompositionFiles(identity)];
  if (identity.carrier === 'managed-web') {
    return [
      {
        path: 'src/main.tsx',
        content: renderDefaultMain(identity),
        mutationClass: 'scaffold-managed glue',
      },
      {
        path: 'src/shell/routes/product-area.tsx',
        content: renderDefaultProductArea(identity),
        mutationClass: 'app-owned product code',
      },
      {
        path: 'src/shell/routes/app-navigation.tsx',
        content: renderDefaultAppNavigation(),
        mutationClass: 'app-owned product code',
      },
      ...buildGeneratedModuleCompositionFiles(identity),
      {
        path: 'vite.config.ts',
        content: MANAGED_WEB_VITE_CONFIG,
        mutationClass: 'scaffold-managed glue',
      },
    ];
  }
  return [
    {
      path: 'src/main.tsx',
      content: renderDefaultMain(identity),
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'src/shell/routes/product-area.tsx',
      content: renderDefaultProductArea(identity),
      mutationClass: 'app-owned product code',
    },
    {
      path: 'src/shell/routes/app-navigation.tsx',
      content: renderDefaultAppNavigation(),
      mutationClass: 'app-owned product code',
    },
    ...buildGeneratedModuleCompositionFiles(identity),
    {
      path: 'src-electron/main.ts',
      content: renderDefaultElectronMain(identity),
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'src-electron/preload.cts',
      content: DEFAULT_ELECTRON_PRELOAD,
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'scripts/bundle-electron-preload.mjs',
      content: DEFAULT_ELECTRON_PRELOAD_BUNDLER,
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'scripts/app-icons.mjs',
      content: readFileSync(new URL('./app-icons.mjs', import.meta.url), 'utf8'),
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'scripts/clean-electron-production.mjs',
      content: DEFAULT_ELECTRON_PRODUCTION_CLEANER,
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'scripts/package-electron-production.mjs',
      content: renderDefaultElectronProductionPackager(identity),
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'tsconfig.electron.json',
      content: DEFAULT_ELECTRON_TSCONFIG,
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'vite.config.ts',
      content: DEFAULT_VITE_CONFIG,
      mutationClass: 'scaffold-managed glue',
    },
  ];
}

const DEFAULT_VITE_CONFIG = [
  "import { defineConfig } from 'vite';",
  "import react from '@vitejs/plugin-react';",
  "import tailwindcss from '@tailwindcss/vite';",
  '',
  'export default defineConfig({',
  "  base: './',",
  "  cacheDir: '.vite',",
  "  optimizeDeps: { entries: ['index.html'] },",
  '  // The bootstrap creates the root once; only components participate in Fast Refresh.',
  "  plugins: [react({ exclude: [/\\/node_modules\\//, /\\/src\\/main\\.tsx$/] }), tailwindcss()],",
  '  server: {',
  "    watch: { ignored: ['**/.nimi/local/**', '**/dist/**', '**/dist-electron/**', '**/dist-electron-package/**', '**/dist-web/**', '**/dist-mobile/**', '**/android/**/build/**', '**/android/app/src/main/assets/public/**'] },",
  '  },',
  '  resolve: {',
  "    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],",
  '  },',
  '});',
  '',
].join('\n');

const MANAGED_WEB_VITE_CONFIG = [
  "import { defineConfig } from 'vite';",
  "import react from '@vitejs/plugin-react';",
  "import tailwindcss from '@tailwindcss/vite';",
  '',
  'export default defineConfig({',
  "  base: './',",
  "  cacheDir: '.vite',",
  "  optimizeDeps: { entries: ['index.html'] },",
  '  // The bootstrap creates the root once; only components participate in Fast Refresh.',
  "  plugins: [react({ exclude: [/\\/node_modules\\//, /\\/src\\/main\\.tsx$/] }), tailwindcss()],",
  '  build: {',
  "    outDir: 'dist/renderer',",
  '    emptyOutDir: true,',
  '  },',
  '  server: {',
  "    watch: { ignored: ['**/.nimi/local/**', '**/dist/**', '**/dist-web/**', '**/dist-mobile/**', '**/android/**/build/**', '**/android/app/src/main/assets/public/**'] },",
  '  },',
  '  resolve: {',
  "    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],",
  '  },',
  '});',
  '',
].join('\n');

const DEFAULT_ELECTRON_PRELOAD = [
  "import { contextBridge, ipcRenderer } from 'electron';",
  "import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs';",
  '',
  'installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });',
  '',
].join('\n');

const DEFAULT_ELECTRON_PRELOAD_BUNDLER = [
  "import { build } from 'esbuild';",
  "import { prepareElectronIcons } from './app-icons.mjs';",
  "import path from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  '',
  "const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');",
  'prepareElectronIcons(appRoot);',
  '',
  'const result = await build({',
  "  entryPoints: [path.join(appRoot, 'src-electron/preload.cts')],",
  "  outfile: path.join(appRoot, 'dist-electron/preload.cjs'),",
  '  bundle: true,',
  "  platform: 'node',",
  "  target: 'node22',",
  "  format: 'cjs',",
  "  external: ['electron'],",
  '  metafile: true,',
  "  logLevel: 'silent',",
  '});',
  "for (const output of Object.values(result.metafile?.outputs || {})) {",
  '  for (const imp of output.imports || []) {',
  "    if (imp.external && imp.path.startsWith('@nimiplatform/')) {",
  '      throw new Error(`Electron preload bundle must not retain external Nimi import: ${imp.path}`);',
  '    }',
  '  }',
  '}',
  '',
].join('\n');

const DEFAULT_ELECTRON_PRODUCTION_CLEANER = [
  "import { rm } from 'node:fs/promises';",
  "import path from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  '',
  "const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');",
  "await rm(path.join(appRoot, 'dist-electron-package'), { recursive: true, force: true });",
  '',
].join('\n');

function renderDefaultElectronProductionPackager(identity) {
  return [
    "import { spawn } from 'node:child_process';",
    "import { copyFile, cp, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';",
    "import { createRequire } from 'node:module';",
    "import path from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "import { packager } from '@electron/packager';",
    "import { prepareElectronIcons } from './app-icons.mjs';",
    "import { build } from 'esbuild';",
    '',
    `const APP_EXECUTABLE_NAME = ${JSON.stringify(identity.cargoPackageName)};`,
    `const APP_PRODUCT_NAME = ${JSON.stringify(identity.appTitle)};`,
    resolveWindowsResourceVersion.toString(),
    "const MACOS_BUILD = process.platform === 'darwin' && process.arch === 'arm64';",
    "const NATIVE_PLATFORM = MACOS_BUILD ? 'darwin' : 'win32';",
    "const NATIVE_ARCH = MACOS_BUILD ? 'arm64' : 'x64';",
    "const NATIVE_BINDING_PACKAGE = MACOS_BUILD ? '@nimiplatform/kit-protected-local-darwin-arm64' : '@nimiplatform/kit-protected-local-win32-x64';",
    "const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');",
    "const outputRoot = path.join(appRoot, 'dist-electron-package');",
    "const requireFromApp = createRequire(path.join(appRoot, 'package.json'));",
    '',
    "if (!MACOS_BUILD && (process.platform !== 'win32' || process.arch !== 'x64')) {",
    "  throw new Error('Electron production packaging requires a windows-x86_64 or macos-aarch64 build host.');",
    '}',
    '',
    "const appPackage = JSON.parse(await readFile(path.join(appRoot, 'package.json'), 'utf8'));",
    'const APP_VERSION = appPackage.version;',
    'const RESOURCE_VERSION = MACOS_BUILD ? APP_VERSION : resolveWindowsResourceVersion(APP_VERSION);',
    "const APP_DECLARES_SHARP = Object.hasOwn(appPackage.dependencies || {}, 'sharp');",
    "for (const sectionName of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {",
    '  if (Object.hasOwn(appPackage[sectionName] || {}, NATIVE_BINDING_PACKAGE)) {',
    "    throw new Error('The protected native binding must arrive through the Kit optional dependency.');",
    '  }',
    '}',
    "const electronPackage = JSON.parse(await readFile(requireFromApp.resolve('electron/package.json'), 'utf8'));",
    "const kitEntry = requireFromApp.resolve('@nimiplatform/kit/shell/electron/main');",
    "const kitRoot = await findPackageRoot(kitEntry, '@nimiplatform/kit');",
    "const kitPackage = JSON.parse(await readFile(path.join(kitRoot, 'package.json'), 'utf8'));",
    'if (!Object.hasOwn(kitPackage.optionalDependencies || {}, NATIVE_BINDING_PACKAGE)) {',
    "  throw new Error('Kit does not declare the current-platform protected native binding as optional.');",
    '}',
    "const requireFromKit = createRequire(path.join(kitRoot, 'package.json'));",
    'const nativeEntry = requireFromKit.resolve(NATIVE_BINDING_PACKAGE);',
    'const nativePackageRoot = await findPackageRoot(nativeEntry, NATIVE_BINDING_PACKAGE);',
    '',
    'await rm(outputRoot, { recursive: true, force: true });',
    '// Use the physical staging root: pnpm canonicalizes cwd before resolving relative tarballs.',
    '// Staging is this project\'s ignored work area, not OS temp; finally removes it.',
    "const stagingParent = path.join(appRoot, '.nimi', 'local', 'build');",
    'await mkdir(stagingParent, { recursive: true });',
    "const stagingRoot = await realpath(await mkdtemp(path.join(stagingParent, 'electron-')));",
    "const productionSourceRoot = path.join(stagingRoot, 'app');",
    "const packagerTempRoot = path.join(stagingRoot, 'packager');",
    'let packageCompleted = false;',
    '',
    'try {',
    '  const icons = prepareElectronIcons(appRoot, { required: true });',
    "  const mainBundlePath = path.join(stagingRoot, 'production-main.mjs');",
    '  await build({',
    "    entryPoints: [path.join(appRoot, 'src-electron/main.ts')],",
    '    outfile: mainBundlePath,',
    '    bundle: true,',
    "    platform: 'node',",
    "    target: 'node22',",
    "    format: 'esm',",
    "    external: ['electron', 'original-fs', 'sharp', '@nimiplatform/kit-protected-local-win32-x64', '@nimiplatform/kit-protected-local-darwin-arm64'],",
    '    banner: {',
    '      js: "import { createRequire as __nimiCreateRequire } from \'node:module\'; const require = __nimiCreateRequire(import.meta.url);",',
    '    },',
    "    define: { __NIMI_ELECTRON_PRODUCTION__: 'true' },",
    "    logLevel: 'silent',",
    '  });',
    '  await verifyNodeSyntax(mainBundlePath);',
    '',
    "  await realpath(path.join(appRoot, 'dist', 'index.html'));",
    "  await realpath(path.join(appRoot, 'dist-electron', 'preload.cjs'));",
    '  const preloadCheck = await build({',
    "    entryPoints: [path.join(appRoot, 'src-electron/preload.cts')],",
    "    outfile: path.join(stagingRoot, 'preload-check.cjs'),",
    '    bundle: true,',
    "    platform: 'node',",
    "    target: 'node22',",
    "    format: 'cjs',",
    "    external: ['electron'],",
    '    metafile: true,',
    '    write: false,',
    "    logLevel: 'silent',",
    '  });',
    '  for (const output of Object.values(preloadCheck.metafile?.outputs || {})) {',
    '    for (const imp of output.imports || []) {',
    "      if (imp.external && imp.path.startsWith('@nimiplatform/')) {",
    '        throw new Error(`Electron preload bundle must not retain external Nimi import: ${imp.path}`);',
    '      }',
    '    }',
    '  }',
    '',
    '  await mkdir(path.join(productionSourceRoot, \'dist-electron\'), { recursive: true });',
    '  const productionManifest = {',
    '    name: appPackage.name,',
    '    version: APP_VERSION,',
    "    type: 'module',",
    "    main: 'dist-electron/main.js',",
    '    ...(appPackage.license ? { license: appPackage.license } : {}),',
    '    ...(appPackage.author ? { author: appPackage.author } : {}),',
    '  };',
    "  await writeFile(path.join(productionSourceRoot, 'package.json'), `${JSON.stringify(productionManifest, null, 2)}\\n`);",
    "  await cp(path.join(appRoot, 'dist'), path.join(productionSourceRoot, 'dist'), { recursive: true, force: false });",
    "  await copyFile(mainBundlePath, path.join(productionSourceRoot, 'dist-electron', 'main.js'));",
    "  await copyFile(path.join(appRoot, 'dist-electron', 'preload.cjs'), path.join(productionSourceRoot, 'dist-electron', 'preload.cjs'));",
    "  await copyFile(icons.png, path.join(productionSourceRoot, 'dist-electron', 'app-icon.png'));",
    "  await copyFile(icons.macPng, path.join(productionSourceRoot, 'dist-electron', 'app-icon-macos.png'));",
    "  await copyFile(icons.ico, path.join(productionSourceRoot, 'dist-electron', 'app-icon.ico'));",
    '',
    "  const installedNativePackage = path.join(productionSourceRoot, 'node_modules', ...NATIVE_BINDING_PACKAGE.split('/'));",
    '  const nativeDestination = MACOS_BUILD',
    "    ? path.join(stagingRoot, 'nimi-native', 'protected-local')",
    '    : installedNativePackage;',
    '  await mkdir(path.dirname(nativeDestination), { recursive: true });',
    '  await cp(nativePackageRoot, nativeDestination, { recursive: true, dereference: true, force: false });',
    '  if (APP_DECLARES_SHARP) {',
    '    await stageDeclaredSharpRuntime(productionSourceRoot);',
    '  }',
    '  await mkdir(packagerTempRoot, { recursive: true });',
    '',
    '  const packagePaths = await packager({',
    '    dir: productionSourceRoot,',
    '    icon: MACOS_BUILD ? icons.icns : icons.ico,',
    '    platform: NATIVE_PLATFORM,',
    '    arch: NATIVE_ARCH,',
    `    appBundleId: ${JSON.stringify(identity.nativeBundleIdentifier)},`,
    '    name: APP_EXECUTABLE_NAME,',
    '    executableName: APP_EXECUTABLE_NAME,',
    '    appVersion: RESOURCE_VERSION,',
    '    buildVersion: RESOURCE_VERSION,',
    '    electronVersion: electronPackage.version,',
    '    out: outputRoot,',
    '    tmpdir: packagerTempRoot,',
    '    overwrite: false,',
    '    // Native add-ons and their shared libraries must remain accessible to the OS loader.',
    '    // asar matches absolute paths with matchBase; a slash-free pattern matches file names,',
    "    // because '**' does not cross the dot directories of this staging or the App's path.",
    "    asar: { unpack: '*.{node,dylib,dll}' },",
    "    ...(MACOS_BUILD ? { extraResource: [path.join(stagingRoot, 'nimi-native')] } : {}),",
    '    prune: false,',
    '    quiet: true,',
    '    derefSymlinks: true,',
    '    // Publisher-side ad-hoc sealing supplies no Developer ID or notarization.',
    '    // Runtime preserves these bytes; Nimi never signs installed third-party code.',
    '    ...(MACOS_BUILD ? { osxSign: {',
    "      identity: '-', identityValidation: false, preAutoEntitlements: false,",
    '      preEmbedProvisioningProfile: false, strictVerify: true, continueOnError: false,',
    "      optionsForFile: () => ({ entitlements: [], hardenedRuntime: false, timestamp: 'none' }),",
    '    } } : {}),',
    '    beforeAsar: [async ({ buildPath }) => {',
    "      const packagedManifestPath = path.join(buildPath, 'package.json');",
    "      const packagedManifest = JSON.parse(await readFile(packagedManifestPath, 'utf8'));",
    '      packagedManifest.version = APP_VERSION;',
    "      await writeFile(packagedManifestPath, `${JSON.stringify(packagedManifest, null, 2)}\\n`);",
    '    }],',
    '    win32metadata: {',
    '      // Match the starter license holder when the App omits its optional author.',
    '      ...(appPackage.author ? {} : { CompanyName: APP_PRODUCT_NAME }),',
    '      ProductName: APP_PRODUCT_NAME,',
    '      FileDescription: APP_PRODUCT_NAME,',
    '      InternalName: APP_EXECUTABLE_NAME,',
    '      OriginalFilename: `${APP_EXECUTABLE_NAME}.exe`,',
    "      'requested-execution-level': 'asInvoker',",
    '    },',
    '  });',
    "  if (!Array.isArray(packagePaths) || packagePaths.length !== 1) throw new Error('Electron packager returned an ambiguous production package.');",
    '  const expectedPackageRoot = path.join(outputRoot, `${APP_EXECUTABLE_NAME}-${NATIVE_PLATFORM}-${NATIVE_ARCH}`);',
    '  if (path.resolve(packagePaths[0]).toLowerCase() !== path.resolve(expectedPackageRoot).toLowerCase()) {',
    "    throw new Error('Electron packager returned an unexpected production package path.');",
    '  }',
    '  await realpath(MACOS_BUILD',
    "    ? path.join(expectedPackageRoot, `${APP_EXECUTABLE_NAME}.app`, 'Contents', 'MacOS', APP_EXECUTABLE_NAME)",
    '    : path.join(expectedPackageRoot, `${APP_EXECUTABLE_NAME}.exe`));',
    '  const resourcesRoot = MACOS_BUILD',
    "    ? path.join(expectedPackageRoot, `${APP_EXECUTABLE_NAME}.app`, 'Contents', 'Resources')",
    "    : path.join(expectedPackageRoot, 'resources');",
    '  await assertCleanAppBundle(resourcesRoot);',
    '  packageCompleted = true;',
    '  process.stdout.write(`[nimi-app] Electron production package: ${expectedPackageRoot}\\n`);',
    '} finally {',
    '  const cleanupTasks = [rm(stagingRoot, { recursive: true, force: true })];',
    '  if (!packageCompleted) cleanupTasks.push(rm(outputRoot, { recursive: true, force: true }));',
    '  await Promise.all(cleanupTasks);',
    '}',
    '',
    'async function verifyNodeSyntax(scriptPath) {',
    '  await new Promise((resolve, reject) => {',
    "    const child = spawn(process.execPath, ['--check', scriptPath], { stdio: 'inherit', windowsHide: true });",
    "    child.once('error', reject);",
    "    child.once('exit', (code, signal) => {",
    '      if (code === 0) { resolve(); return; }',
    '      reject(new Error(`Node syntax check failed for ${scriptPath} (${signal || `exit ${String(code)}`}).`));',
    '    });',
    '  });',
    '}',
    '',
    'async function listAsarPaths(asarPath) {',
    "  const handle = await open(asarPath, 'r');",
    '  try {',
    '    const headerPrefix = Buffer.alloc(16);',
    '    const prefixRead = await handle.read(headerPrefix, 0, 16, 0);',
    "    if (prefixRead.bytesRead !== 16) throw new Error('Invalid app.asar header.');",
    '    const jsonLength = headerPrefix.readUInt32LE(12);',
    "    if (jsonLength === 0 || jsonLength > 64 * 1024 * 1024) throw new Error('Invalid app.asar header length.');",
    '    const jsonBuffer = Buffer.alloc(jsonLength);',
    '    const jsonRead = await handle.read(jsonBuffer, 0, jsonLength, 16);',
    "    if (jsonRead.bytesRead !== jsonLength) throw new Error('Truncated app.asar header.');",
    "    const root = JSON.parse(jsonBuffer.toString('utf8'));",
    '    const entries = [];',
    '    const walk = (node, prefix) => {',
    '      for (const [name, child] of Object.entries(node?.files || {})) {',
    '        const next = prefix ? `${prefix}/${name}` : name;',
    "        if (child && typeof child === 'object' && child.files) walk(child, next);",
    '        else entries.push(next);',
    '      }',
    '    };',
    "    walk(root, '');",
    '    return entries;',
    '  } finally {',
    '    await handle.close();',
    '  }',
    '}',
    '',
    "async function listTreePaths(rootDir, prefix = '') {",
    '  let items;',
    '  try {',
    '    items = await readdir(rootDir, { withFileTypes: true });',
    '  } catch (error) {',
    "    if (error?.code === 'ENOENT') return [];",
    '    throw error;',
    '  }',
    '  const paths = [];',
    '  for (const item of items) {',
    '    const rel = prefix ? `${prefix}/${item.name}` : item.name;',
    '    if (item.isDirectory()) paths.push(...(await listTreePaths(path.join(rootDir, item.name), rel)));',
    '    else paths.push(rel);',
    '  }',
    '  return paths;',
    '}',
    '',
    'async function assertCleanAppBundle(resourcesRoot) {',
    "  const asarPaths = await listAsarPaths(path.join(resourcesRoot, 'app.asar'));",
    "  const unpackedPaths = await listTreePaths(path.join(resourcesRoot, 'app.asar.unpacked'));",
    '  const allPaths = [...asarPaths, ...unpackedPaths];',
    '  const forbiddenPatterns = [',
    '    /(?:^|\\/)@electron-internal(?:\\/|$)/,',
    '    /(?:^|\\/)node_modules\\/typescript(?:\\/|$)/,',
    '    ...(APP_DECLARES_SHARP',
    '      ? [MACOS_BUILD',
    '        ? /(?:^|\\/)@img\\/sharp-(?:libvips-)?(?!darwin-arm64(?:\\/|$))/',
    '        : /(?:^|\\/)@img\\/sharp-(?:libvips-)?(?!win32-x64(?:\\/|$))/]',
    '      : [/(?:^|\\/)@img\\/sharp-/]),',
    '    ...(MACOS_BUILD',
    '      ? [/\\.dll$/i, /(?:^|\\/)kit-protected-local-win32-x64(?:\\/|$)/, /win32-x64.*\\.node$/i, /linux-.*\\.node$/i]',
    '      : [/\\.dylib$/i, /(?:^|\\/)kit-protected-local-darwin-arm64(?:\\/|$)/, /darwin-arm64.*\\.node$/i, /linux-.*\\.node$/i]),',
    '  ];',
    '  for (const entryPath of allPaths) {',
    '    for (const pattern of forbiddenPatterns) {',
    '      if (pattern.test(entryPath)) {',
    '        throw new Error(`Unexpected contaminated payload entry in Electron bundle: ${entryPath}`);',
    '      }',
    '    }',
    '  }',
    '}',
    '',
    'async function resolveInstalledPackageDir(packageName, fromRoot) {',
    "  const parts = packageName.split('/');",
    '  let current = fromRoot;',
    '  for (;;) {',
    "    const candidates = [path.join(current, 'node_modules', ...parts)];",
    "    if (path.basename(current) === 'node_modules') {",
    '      candidates.unshift(path.join(current, ...parts));',
    '    }',
    '    for (const candidate of candidates) {',
    '      try {',
    '        return await realpath(candidate);',
    '      } catch (error) {',
    "        if (error?.code !== 'ENOENT') throw error;",
    '      }',
    '    }',
    '    const parent = path.dirname(current);',
    '    if (parent === current) break;',
    '    current = parent;',
    '  }',
    '  try {',
    "    return await realpath(path.join(appRoot, 'node_modules', ...parts));",
    '  } catch (error) {',
    "    if (error?.code === 'ENOENT') return null;",
    '    throw error;',
    '  }',
    '}',
    '',
    'async function stageDeclaredSharpRuntime(sourceRoot) {',
    "  const sharpRoot = await resolveInstalledPackageDir('sharp', appRoot);",
    '  if (!sharpRoot) {',
    "    throw new Error('App declares sharp in dependencies, but node_modules/sharp could not be resolved.');",
    '  }',
    '  const platformSuffix = `-${NATIVE_PLATFORM}-${NATIVE_ARCH}`;',
    '  const staged = new Set();',
    "  const queue = [['sharp', sharpRoot]];",
    '  while (queue.length > 0) {',
    '    const [pkgName, pkgRoot] = queue.shift();',
    '    if (staged.has(pkgName)) continue;',
    '    staged.add(pkgName);',
    "    const destination = path.join(sourceRoot, 'node_modules', ...pkgName.split('/'));",
    '    await mkdir(path.dirname(destination), { recursive: true });',
    '    await cp(pkgRoot, destination, { recursive: true, dereference: true, force: false });',
    "    const manifest = JSON.parse(await readFile(path.join(pkgRoot, 'package.json'), 'utf8'));",
    '    for (const depName of Object.keys(manifest.dependencies || {})) {',
    '      if (staged.has(depName)) continue;',
    '      const depRoot = await resolveInstalledPackageDir(depName, pkgRoot);',
    '      if (!depRoot) {',
    '        throw new Error(`Unable to resolve declared sharp dependency ${depName} from ${pkgName}.`);',
    '      }',
    '      queue.push([depName, depRoot]);',
    '    }',
    '    for (const optName of Object.keys(manifest.optionalDependencies || {})) {',
    '      if (!optName.endsWith(platformSuffix) || staged.has(optName)) continue;',
    '      const optRoot = await resolveInstalledPackageDir(optName, pkgRoot);',
    '      if (!optRoot) {',
    '        throw new Error(`Unable to resolve declared sharp platform package ${optName} from ${pkgName}.`);',
    '      }',
    '      queue.push([optName, optRoot]);',
    '    }',
    '  }',
    '}',
    '',
    'async function findPackageRoot(entry, expectedName) {',
    '  let current = path.dirname(await realpath(entry));',
    '  for (;;) {',
    "    const manifestPath = path.join(current, 'package.json');",
    '    try {',
    "      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));",
    '      if (manifest.name === expectedName) return current;',
    '    } catch (error) {',
    "      if (error?.code !== 'ENOENT') throw error;",
    '    }',
    '    const parent = path.dirname(current);',
    "    if (parent === current) throw new Error(`Unable to locate installed package ${expectedName}.`);",
    '    current = parent;',
    '  }',
    '}',
    '',
  ].join('\n');
}

const DEFAULT_ELECTRON_TSCONFIG = `${JSON.stringify({
  extends: './tsconfig.json',
  compilerOptions: {
    target: 'ES2022',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    strict: true,
    skipLibCheck: true,
    noEmit: false,
    outDir: 'dist-electron',
    rootDir: 'src-electron',
    types: ['node', 'electron'],
  },
  include: ['src-electron/**/*.ts', 'src-electron/**/*.cts'],
}, null, 2)}\n`;

function renderDefaultMain(identity) {
  return [
    "import React, { Suspense, lazy } from 'react';",
    "import { createRoot } from 'react-dom/client';",
    "import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';",
    "import { installNimiShellRuntimeBridge } from '@nimiplatform/kit/shell/renderer/bridge';",
    'import {',
    '  DEFAULT_DEV_RENDERER_ENTRY_IMPORT_RETRY_DELAYS_MS,',
    '  createRendererEntryModuleLoader,',
    "} from '@nimiplatform/kit/shell/renderer/bootstrap';",
    "import { getTargetAppSession, endTargetAppSession } from './shell/workbench-target-adapter.js';",
    "import './styles.css';",
    '',
    'installNimiShellRuntimeBridge();',
    'const session = getTargetAppSession();',
    '',
    'const entryModuleLoader = createRendererEntryModuleLoader({',
    '  retryDelaysMs: DEFAULT_DEV_RENDERER_ENTRY_IMPORT_RETRY_DELAYS_MS,',
    '});',
    '',
    'const App = lazy(async () => {',
    `  const mod = await entryModuleLoader.load('entry:${identity.rendererEntryId}', () => import('./shell/App.js'));`,
    '  return { default: mod.App };',
    '});',
    '',
    "const rendererRoot = document.getElementById('root') as HTMLElement;",
    '/* Admitted workbench styles use this module scope, including body-portaled controls. */',
    "document.body.classList.add('nimi-ui-module--lab');",
    "rendererRoot.classList.add('nimi-workbench-host', 'nimi-ui-module--lab');",
    'const reactRoot = createRoot(rendererRoot);',
    'reactRoot.render(',
    '  <React.StrictMode>',
    `    <NimiThemeProvider accentPack="${identity.accentPack}">`,
    '      <TooltipProvider>',
    '        <Suspense fallback={null}>',
    '          <App />',
    '        </Suspense>',
    '      </TooltipProvider>',
    '    </NimiThemeProvider>',
    '  </React.StrictMode>,',
    ');',
    'void session.start();',
    'if (import.meta.hot) import.meta.hot.dispose(() => { endTargetAppSession(session); reactRoot.unmount(); });',
    '',
  ].join('\n');
}

function renderDefaultProductArea(_identity) {
  return [
    "import { WorkbenchCore, WorkbenchEmptyState } from '../../workbench-core/index.js';",
    "import { appTitle } from '../auth/app-identity.js';",
    "import { GeneratedModuleHost, GeneratedRouteRegistry } from '../../scaffold/generated/route-registry.js';",
    'import {',
    '  generatedNavigationGroups,',
    '  hasGeneratedViews,',
    "} from '../../scaffold/generated/navigation.js';",
    "import { useCallback } from 'react';",
    "import { useNimiNavigationSnapshot } from '@nimiplatform/kit/ui/app-chrome';",
    "import { useAppNavigation } from './app-navigation.js';",
    '',
    'export function ProductArea() {',
    '  const { navigation, sidebarVisible } = useAppNavigation();',
    '  const activeViewId = useNimiNavigationSnapshot().current.destination.id;',
    '  const selectView = useCallback((viewId: string, runId?: string) => {',
    '    void navigation.push({ id: viewId, ...(runId ? { runId } : {}) });',
    '  }, [navigation]);',
    '  return (',
    '    <GeneratedModuleHost onSelectView={selectView}>',
    '      <WorkbenchCore<string>',
    '      activeViewId={activeViewId}',
    '      sidebarVisible={hasGeneratedViews && sidebarVisible}',
    '      navigationLabel="App modules"',
    '      navigationGroups={generatedNavigationGroups}',
    '      onSelectView={selectView}',
    '      rootTestId="nimi-app-workbench"',
    '    >',
    '        {hasGeneratedViews && activeViewId ? (',
    '          <GeneratedRouteRegistry activeViewId={activeViewId} onSelectView={selectView} />',
    '        ) : (',
    '          <WorkbenchEmptyState',
    '            appTitle={appTitle}',
    '            eyebrow="Nimi App"',
    '            title="Ready for product modules"',
    '            description="This identity-neutral workbench is ready. Add a coarse product module when the App needs one."',
    '            status="Runtime ready"',
    '          />',
    '        )}',
    '      </WorkbenchCore>',
    '    </GeneratedModuleHost>',
    '  );',
    '}',
    '',
  ].join('\n');
}

function renderDefaultAppNavigation() {
  return `import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createNimiNavigation } from '@nimiplatform/kit/core/navigation';
import { NimiNavigationProvider } from '@nimiplatform/kit/ui/app-chrome';
import { generatedInitialViewId, hasGeneratedViews, isGeneratedViewId, generatedHistoryViewIds } from '../../scaffold/generated/navigation.js';

// App-owned destinations: extend this catalog when adding product screens.
export function createAppNavigation() {
  return createNimiNavigation<{ id: string; runId?: string }>({
    initial: { id: generatedInitialViewId ?? 'welcome' },
    validate(value: unknown) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid App destination.');
      const input = value as Record<string, unknown>;
      if (Object.keys(input).some(key => key !== 'id' && key !== 'runId') || typeof input.id !== 'string'
        || !(isGeneratedViewId(input.id) || !hasGeneratedViews && input.id === 'welcome')) throw new Error('Unknown App destination.');
      if (input.runId !== undefined && (!generatedHistoryViewIds.includes(input.id) || typeof input.runId !== 'string' || !input.runId.trim() || input.runId.length > 512)) throw new Error('Invalid run reference.');
      return { id: input.id, ...(input.runId === undefined ? {} : { runId: input.runId as string }) };
    },
  });
}
type NavigationOwner = {
  navigation: ReturnType<typeof createAppNavigation>;
  locale: 'en' | 'zh';
  ready: boolean; setReady: (value: boolean) => void;
  sidebarAvailable: boolean;
  sidebarVisible: boolean; setSidebarVisible: (value: boolean) => void;
};
const Context = createContext<NavigationOwner | null>(null);
export function useAppNavigation(): NavigationOwner {
  const owner = useContext(Context);
  if (!owner) throw new Error('App navigation owner is missing.');
  return owner;
}
export function AppNavigationProvider({ children }: { children: ReactNode }) {
  const locale = navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  const [navigation] = useState(createAppNavigation);
  const [ready, updateReady] = useState(false);
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const lifetime = useRef(0);
  useEffect(() => {
    const generation = ++lifetime.current;
    return () => {
      navigation.reset({ id: generatedInitialViewId ?? 'welcome' });
      queueMicrotask(() => { if (lifetime.current === generation) navigation.dispose(); });
    };
  }, [navigation]);
  const setReady = useCallback((value: boolean) => {
    if (!value) navigation.reset({ id: generatedInitialViewId ?? 'welcome' });
    updateReady(value);
  }, [navigation]);
  return <Context.Provider value={{ navigation, locale, ready, sidebarAvailable: hasGeneratedViews, sidebarVisible, setSidebarVisible, setReady }}><NimiNavigationProvider controller={navigation}>{children}</NimiNavigationProvider></Context.Provider>;
}
`;
}

function buildGeneratedModuleCompositionFiles(identity) {
  const resolution = identity.capabilityResolution;
  const files = [
    generatedFile('capability-registry.ts', renderGeneratedCapabilityRegistry(resolution)),
    generatedFile('runtime-registry.ts', renderGeneratedRuntimeRegistry(resolution)),
    generatedFile('navigation.ts', renderGeneratedNavigation(resolution)),
    generatedFile('route-registry.tsx', renderGeneratedRouteRegistry(resolution)),
    generatedFile('module-styles.css', renderGeneratedModuleStyles(resolution)),
  ];
  if (hasAIStudioResolution(resolution)) {
    files.push(generatedFile('i18n.ts', renderGeneratedAIStudioI18n()));
    files.push(generatedFile('host-adapters.tsx', renderGeneratedAIStudioHostAdapter(resolution, identity.platform)));
  }
  return files;
}

function generatedFile(filename, content) {
  return {
    path: `src/scaffold/generated/${filename}`,
    content,
    mutationClass: 'scaffold-managed glue',
  };
}

function aiStudioFeatureModules(resolution) {
  return resolution.modules.filter((module) => (
    module.kind === 'feature' && module.productEntry.kind === 'ai-studio-module'
  ));
}

function componentFeatureModules(resolution) {
  return resolution.modules.filter((module) => (
    module.kind === 'feature' && module.productEntry.kind === 'component'
  ));
}

function hasAIStudioResolution(resolution) {
  return aiStudioFeatureModules(resolution).length > 0;
}

function generatedModuleImportPath(module) {
  const modulePath = module.productEntry.modulePath;
  const mapping = module.sourceMappings.find((candidate) => (
    modulePath === candidate.sourceRoot || modulePath.startsWith(`${candidate.sourceRoot}/`)
  ));
  if (!mapping) throw new Error(`Generated module entry is outside its source mappings: ${module.id}`);
  const suffix = modulePath.slice(mapping.sourceRoot.length).replace(/^\//u, '');
  const target = `${mapping.targetRoot}${suffix ? `/${suffix}` : ''}`
    .replace(/^src\//u, '')
    .replace(/\.(?:tsx?|jsx?)$/u, '.js');
  return `../../${target}`;
}

function resolvedAIStudioCore(resolution) {
  const core = resolution.modules.find((module) => module.id === 'ai-studio-core');
  if (!core || core.productEntry.kind !== 'ai-studio-core') {
    throw new Error('Generated AI Studio composition requires the internal AI core');
  }
  return core;
}

function renderGeneratedCapabilityRegistry(resolution) {
  const modules = aiStudioFeatureModules(resolution);
  if (modules.length === 0) {
    return [
      'export const generatedAIStudioModules = Object.freeze([]);',
      'export const generatedAIStudioRegistrations = Object.freeze([]);',
      'export const generatedAIStudioMessageBundles = Object.freeze({ en: Object.freeze({}), zh: Object.freeze({}) });',
      '',
    ].join('\n');
  }
  const core = resolvedAIStudioCore(resolution);
  const imports = [
    'import {',
    `  ${core.productEntry.messageExport},`,
    '  composeAIStudioModules,',
    '  mergeAIStudioMessageBundles,',
    `} from '${generatedModuleImportPath(core)}';`,
  ];
  for (const module of modules) {
    imports.push(
      `import { ${module.productEntry.registrationExport}, ${module.productEntry.messageExport} } from '${generatedModuleImportPath(module)}';`,
    );
  }
  const registrations = modules.map((module) => module.productEntry.registrationExport);
  const messageBundles = modules.map((module) => module.productEntry.messageExport);
  return [
    ...imports,
    '',
    `export const generatedAIStudioModules = Object.freeze([${registrations.join(', ')}]);`,
    'export const generatedAIStudioComposition = composeAIStudioModules(generatedAIStudioModules);',
    'export const generatedAIStudioRegistrations = generatedAIStudioComposition.capabilities;',
    'export const generatedAIStudioMessageBundles = Object.freeze({',
    `  en: mergeAIStudioMessageBundles([${core.productEntry.messageExport}.en, ${messageBundles.map((name) => `${name}.en`).join(', ')}]),`,
    `  zh: mergeAIStudioMessageBundles([${core.productEntry.messageExport}.zh, ${messageBundles.map((name) => `${name}.zh`).join(', ')}]),`,
    '});',
    '',
  ].join('\n');
}

function renderGeneratedRuntimeRegistry(resolution) {
  const modules = aiStudioFeatureModules(resolution);
  if (modules.length === 0) {
    return ['export const generatedStudioRuntimeHandlers = Object.freeze({});', ''].join('\n');
  }
  const imports = [
    `import { composeStudioCapabilityRuntimeHandlers } from '${generatedModuleImportPath(resolvedAIStudioCore(resolution))}';`,
  ];
  for (const module of modules) {
    imports.push(
      `import { ${module.productEntry.runtimeExport} } from '${generatedModuleImportPath(module)}';`,
    );
  }
  return [
    ...imports,
    '',
    'export const generatedStudioRuntimeHandlers = composeStudioCapabilityRuntimeHandlers([',
    ...modules.map((module) => `  ${module.productEntry.runtimeExport},`),
    ']);',
    '',
  ].join('\n');
}

function renderGeneratedNavigation(resolution) {
  const aiModules = aiStudioFeatureModules(resolution);
  const componentModules = componentFeatureModules(resolution);
  const imports = [
    "import type { WorkbenchNavigationGroup } from '../../workbench-core/index.js';",
  ];
  if (aiModules.length > 0) {
    imports.push(
      "import { generatedAIStudioModules } from './capability-registry.js';",
      "import { translateGeneratedMessage } from './i18n.js';",
    );
  }
  if (componentModules.length > 0) {
    imports.push("import { Boxes } from 'lucide-react';");
  }
  const groups = [];
  if (aiModules.length > 0) {
    groups.push(
      '  ...generatedAIStudioModules.map((module) => ({',
      '    id: module.id,',
      '    items: module.capabilities.map((registration) => ({',
      '      id: registration.descriptor.id,',
      '      label: translateGeneratedMessage(registration.descriptor.labelKey),',
      '      icon: registration.icon,',
      '    })),',
      '  })),',
    );
  }
  for (const module of componentModules) {
    groups.push(
      `  { id: ${JSON.stringify(module.id)}, items: [{ id: ${JSON.stringify(module.views[0])}, label: ${JSON.stringify(module.label)}, icon: Boxes }] },`,
    );
  }
  return [
    ...imports,
    ...(imports.length > 0 ? [''] : []),
    'export const generatedNavigationGroups: readonly WorkbenchNavigationGroup<string>[] = Object.freeze([',
    ...groups,
    ']);',
    aiStudioFeatureModules(resolution).length > 0
      ? 'export const generatedHistoryViewIds: readonly string[] = Object.freeze(generatedAIStudioModules.flatMap(module => module.capabilities.map(registration => registration.descriptor.id)));'
      : 'export const generatedHistoryViewIds: readonly string[] = Object.freeze([]);',
    'export const generatedInitialViewId = generatedNavigationGroups[0]?.items[0]?.id ?? null;',
    'export const hasGeneratedViews = generatedInitialViewId !== null;',
    'export function isGeneratedViewId(viewId: string): boolean {',
    '  return generatedNavigationGroups.some((group) => group.items.some((item) => item.id === viewId));',
    '}',
    'export function generatedViewLabel(viewId: string): string {',
    '  for (const group of generatedNavigationGroups) {',
    '    const item = group.items.find((candidate) => candidate.id === viewId);',
    '    if (item) return item.label;',
    '  }',
    '  return viewId;',
    '}',
    '',
  ].join('\n');
}

function renderGeneratedRouteRegistry(resolution) {
  const aiModules = aiStudioFeatureModules(resolution);
  const componentModules = componentFeatureModules(resolution);
  const imports = [
    "import { useEffect, useRef, type ReactNode } from 'react';",
    "import { generatedViewLabel } from './navigation.js';",
  ];
  if (aiModules.length > 0) {
    imports.push(
      "import { generatedAIStudioRegistrations } from './capability-registry.js';",
      "import { GeneratedAIStudioHost, GeneratedAIStudioRoute } from './host-adapters.js';",
    );
  }
  for (const module of componentModules) {
    imports.push(
      `import { ${module.productEntry.componentExport} } from '${generatedModuleImportPath(module)}';`,
    );
  }
  if (componentModules.some((module) => module.productEntry.identityProp)) {
    imports.push("import { appId } from '../../shell/auth/app-identity.js';");
  }
  if (componentModules.some((module) => module.productEntry.clientProp)) {
    imports.push("import { getNimiLocalAppClient } from '../../shell/auth/local-app-client.js';");
  }
  const branches = [];
  if (aiModules.length > 0) {
    branches.push(
      '  if (generatedAIStudioRegistrations.some((registration) => registration.descriptor.id === activeViewId)) {',
      '    content = <GeneratedAIStudioRoute capabilityId={activeViewId} />;',
      '  }',
    );
  }
  for (const module of componentModules) {
    const identityProp = module.productEntry.identityProp
      ? ` ${module.productEntry.identityProp}={appId}`
      : '';
    const clientProp = module.productEntry.clientProp
      ? ` ${module.productEntry.clientProp}={getNimiLocalAppClient()}`
      : '';
    branches.push(
      `  if (activeViewId === ${JSON.stringify(module.views[0])}) content = <${module.productEntry.componentExport}${identityProp}${clientProp} />;`,
    );
  }
  return [
    ...imports,
    ...(imports.length > 0 ? [''] : []),
    'export function GeneratedModuleHost({',
    '  onSelectView,',
    '  children,',
    '}: {',
    '  readonly onSelectView: (viewId: string, runId?: string) => void;',
    '  readonly children: ReactNode;',
    '}) {',
    ...(aiModules.length > 0
      ? ['  return <GeneratedAIStudioHost onSelectCapability={onSelectView}>{children}</GeneratedAIStudioHost>;']
      : ['  return <>{children}</>;']),
    '}',
    '',
    'export function GeneratedRouteRegistry({',
    '  activeViewId,',
    '  onSelectView,',
    '}: {',
    '  readonly activeViewId: string;',
    '  readonly onSelectView: (viewId: string, runId?: string) => void;',
    '}) {',
    '  const rootRef = useRef<HTMLDivElement>(null);',
    '  useEffect(() => { rootRef.current?.focus(); }, [activeViewId]);',
    '  let content: ReactNode = null;',
    ...branches,
    '  if (!content) return null;',
    '  return (',
    '    <div',
    '      ref={rootRef}',
    '      tabIndex={-1}',
    '      role="region"',
    '      aria-label={generatedViewLabel(activeViewId)}',
    '      data-generated-view-id={activeViewId}',
    '      className="h-full min-h-0 outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--nimi-focus-ring-color)]"',
    '    >',
    '      {content}',
    '    </div>',
    '  );',
    '}',
    '',
  ].join('\n');
}

function renderGeneratedModuleStyles(resolution) {
  const imports = [];
  if (hasAIStudioResolution(resolution)) {
    const core = resolvedAIStudioCore(resolution);
    for (const style of core.styles) {
      const mapping = core.sourceMappings.find((candidate) => (
        style === candidate.sourceRoot || style.startsWith(`${candidate.sourceRoot}/`)
        || style === candidate.targetRoot || style.startsWith(`${candidate.targetRoot}/`)
      ));
      if (!mapping) throw new Error(`Generated AI Studio style is outside the AI core source mappings: ${style}`);
      const sourceBased = style === mapping.sourceRoot || style.startsWith(`${mapping.sourceRoot}/`);
      const suffix = sourceBased
        ? style.slice(mapping.sourceRoot.length).replace(/^\//u, '')
        : style.slice(mapping.targetRoot.length).replace(/^\//u, '');
      const target = `${mapping.targetRoot}${suffix ? `/${suffix}` : ''}`.replace(/^src\//u, '');
      imports.push(`@import "../../${target}";`);
    }
  }
  return `${imports.join('\n')}${imports.length > 0 ? '\n' : ''}`;
}

function renderGeneratedAIStudioI18n() {
  return [
    "import i18next from 'i18next';",
    "import { generatedAIStudioMessageBundles } from './capability-registry.js';",
    '',
    "export const generatedLocale = globalThis.navigator?.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';",
    'const generatedI18n = i18next.createInstance();',
    'void generatedI18n.init({',
    '  lng: generatedLocale,',
    "  fallbackLng: 'en',",
    '  initAsync: false,',
    '  interpolation: { escapeValue: false },',
    '  resources: {',
    '    en: { translation: generatedAIStudioMessageBundles.en },',
    '    zh: { translation: generatedAIStudioMessageBundles.zh },',
    '  },',
    '});',
    '',
    'export function translateGeneratedMessage(',
    '  key: string,',
    '  values?: Readonly<Record<string, unknown>>,',
    '): string {',
    '  return String(generatedI18n.t(key, values ? { ...values } : undefined));',
    '}',
    '',
  ].join('\n');
}

function renderGeneratedAIStudioHostAdapter(resolution, platform = 'desktop') {
  const core = resolvedAIStudioCore(resolution);
  const coreImportPath = generatedModuleImportPath(core);
  const workspaceExport = core.productEntry.componentExport;
  return [
    "import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';",
    "import { useNimiNavigationSnapshot } from '@nimiplatform/kit/ui/app-chrome';",
    "import type { NimiAIConfigSnapshot } from '@nimiplatform/sdk/ai';",
    "import { createNimiClientId } from '@nimiplatform/sdk/types';",
    "import { ModelConfigAIConfigSurface } from '@nimiplatform/kit/features/model-config';",
    platform === 'web' ? "import { requestDownload, downloadAsset, openAssetMediaUrl } from '../../shell/web-download.js';" : "import { openDesktopIntent, openNimiLocalAppAssetMediaUrl } from '@nimiplatform/kit/shell/renderer/bridge';",
    "import { StatusBadge } from '@nimiplatform/kit/ui';",
    'import {',
    '  AIStudioHostProvider,',
    `  ${workspaceExport},`,
    '  DEFAULT_AI_STUDIO_HISTORY_PANEL_PREFERENCES,',
    '  cleanupStudioHistoryArtifacts,',
    '  clearStudioHistoryWithPolicy,',
    '  createStudioNonSuccess,',
    '  createStudioRunTargetSummary,',
    '  createStudioPromptDraftRepository,',
    '  loadStudioAIConfig,',
    '  parseAIStudioHistoryPanelPreferences,',
    '  parseStudioRunHistoryRecord,',
    '  studioHistoryFromRecords,',
    '  projectStudioManagedHistory,',
    '  requireStudioAIConfigOwner,',
    '  removeStudioHistoryWithPolicy,',
    '  runStudioCapability,',
    '  subscribeStudioAIConfigRefresh,',
    '  useAIStudioWorkspaceController,',
    '  type AIStudioHistoryMutationOutcome,',
    '  type AIStudioHistoryPanelPreferences,',
    '  type AIStudioHistoryProjection,',
    '  type AIStudioHistoryRepository,',
    '  type AIStudioHostPort,',
    '  type AIStudioWorkspaceController,',
    '  type StudioRunHistory,',
    '  type StudioRunHistoryRecord,',
    '  type StudioRuntimeInspection,',
    `} from '${coreImportPath}';`,
    "import { createNimiAppRecordStore } from '@nimiplatform/kit/core/app-record-storage';",
    "import { appId, appTitle } from '../../shell/auth/app-identity.js';",
    "import { getNimiLocalAppClient } from '../../shell/auth/local-app-client.js';",
    "import { getRuntimePlatformProjection } from '../../shell/auth/runtime-platform.js';",
    'import {',
    '  generatedAIStudioComposition,',
    '  generatedAIStudioRegistrations,',
    "} from './capability-registry.js';",
    "import { generatedStudioRuntimeHandlers } from './runtime-registry.js';",
    "import { generatedLocale, translateGeneratedMessage } from './i18n.js';",
    '',
    'const translate: AIStudioHostPort[\'translate\'] = translateGeneratedMessage;',
    '',
    'function createGeneratedServices(client: ReturnType<typeof getNimiLocalAppClient>) {',
    platform === 'web'
      ? 'const storageScope = appId; // Only non-sensitive panel preferences use browser storage.'
      : "const storageScope = '';",
    'async function inspectTargetRuntime(): Promise<StudioRuntimeInspection> {',
    '  const projection = await getRuntimePlatformProjection();',
    "  if (projection.status === 'ready') {",
    "    return { status: 'connected', mode: projection.mode, detail: 'The protected local-app Runtime session is connected.' };",
    '  }',
    "  return { status: 'unavailable', mode: projection.mode, detail: projection.message };",
    '}',
    '',
    'function reasonCode(error: unknown): string {',
    "  if (!error || typeof error !== 'object') return '';",
    '  const value = (error as { readonly reasonCode?: unknown; readonly code?: unknown }).reasonCode',
    '    ?? (error as { readonly code?: unknown }).code;',
    "  return typeof value === 'string' ? value.trim().toUpperCase().replaceAll('-', '_') : '';",
    '}',
    '',
    'function isStorageEntryNotFound(error: unknown): boolean {',
    '  const normalized = reasonCode(error);',
    '  return normalized === \'APP_STORAGE_ENTRY_NOT_FOUND\'',
    "    || normalized === 'NOT_FOUND'",
    "    || normalized === 'ENTRY_NOT_FOUND'",
    "    || normalized.endsWith('_STORAGE_JSON_NOT_FOUND')",
    "    || normalized.endsWith('_STORAGE_ENTRY_NOT_FOUND')",
    "    || normalized.endsWith('_LOCAL_ASSET_NOT_FOUND');",
    '}',
    '',
    "const historyRecords = createNimiAppRecordStore(client.storage.assets, 'ai-studio/history', parseStudioRunHistoryRecord);",
    'async function loadRunHistory(): Promise<StudioRunHistory> {',
    '  return studioHistoryFromRecords((await historyRecords.list()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));',
    '}',
    '',
    'let historyMutationTail: Promise<unknown> = Promise.resolve();',
    'function mutateHistory<TValue>(operation: () => Promise<TValue>): Promise<TValue> {',
    '  const next = historyMutationTail.then(operation, operation);',
    '  historyMutationTail = next.then(() => undefined, () => undefined);',
    '  return next;',
    '}',
    '',
    'const cleanupArtifacts: AIStudioHistoryRepository[\'cleanupArtifacts\'] = (relativePaths) => cleanupStudioHistoryArtifacts({',
    '  relativePaths,',
    '  removeArtifact: (relativePath) => client.storage.assets.remove(relativePath),',
    '  isNotFound: isStorageEntryNotFound,',
    '});',
    '',
    'async function verifyHistoryProjection(runHistory: StudioRunHistory): Promise<AIStudioHistoryProjection> {',
    '  return projectStudioManagedHistory({',
    '    runHistory,',
    '    resolveCapabilityLabel: (capabilityId) => generatedAIStudioRegistrations.find((entry) => (',
    '      entry.descriptor.id === capabilityId',
    '    ))?.descriptor.label ?? capabilityId,',
    '    statArtifact: (artifact) => client.storage.assets.stat(artifact.relativePath),',
    '  });',
    '}',
    '',
    'async function loadVerifiedHistory(): Promise<AIStudioHistoryProjection> {',
    '  return verifyHistoryProjection(await loadRunHistory());',
    '}',
    '',
    'async function appendRecord(record: StudioRunHistoryRecord) {',
    '  return mutateHistory(async () => {',
    '    const saved = await historyRecords.read(record.id);',
    '    if (!saved) await historyRecords.write(record, null);',
    '    try { return await verifyHistoryProjection(await loadRunHistory()); }',
    "    catch (error) { return { record: saved ?? record, refreshError: error instanceof Error ? error.message : String(error || 'History refresh failed.') }; }",
    '  });',
    '}',
    '',
    'async function persistHistory({ result, record }: { readonly result: Parameters<AIStudioHistoryRepository[\'persist\']>[0][\'result\']; readonly record: StudioRunHistoryRecord }) {',
    '  try {',
    '    const saved = await appendRecord(record);',
    "    return 'refreshError' in saved ? { ok: true as const, ...saved } : { ok: true as const, projection: saved, record };",
    '  } catch (error) {',
    "    const message = error instanceof Error ? error.message : String(error || 'History persistence failed.');",
    '    // A lost publish response must not delete assets of a committed record.',
    '    return { ok: false as const, message, retryRecord: true, remainingCleanupPaths: [] };',
    '  }',
    '}',
    '',
    'async function removeHistoryRecord(recordId: string, deleteAssets: boolean): Promise<AIStudioHistoryMutationOutcome> {',
    '  return mutateHistory(async () => {',
    '    const current = await loadRunHistory();',
    '    return removeStudioHistoryWithPolicy({',
    '      history: current,',
    '      recordId,',
    '      deleteAssets,',
    '      removeArtifact: (relativePath) => client.storage.assets.remove(relativePath),',
    '      isNotFound: isStorageEntryNotFound,',
    '      commit: async (next) => {',
    '        const retained = new Set(Object.values(next).flat().map(record => record.id));',
    '        for (const record of Object.values(current).flat()) if (!retained.has(record.id)) await historyRecords.remove(record.id);',
    '      },',
    '      project: verifyHistoryProjection,',
    '    });',
    '  });',
    '}',
    '',
    'async function clearHistory(capabilityId: string | null, deleteAssets: boolean): Promise<AIStudioHistoryMutationOutcome> {',
    '  return mutateHistory(async () => {',
    '    const current = await loadRunHistory();',
    '    return clearStudioHistoryWithPolicy({',
    '      history: current,',
    '      capabilityId,',
    '      deleteAssets,',
    '      removeArtifact: (relativePath) => client.storage.assets.remove(relativePath),',
    '      isNotFound: isStorageEntryNotFound,',
    '      commit: async (next) => {',
    '        const retained = new Set(Object.values(next).flat().map(record => record.id));',
    '        for (const record of Object.values(current).flat()) if (!retained.has(record.id)) await historyRecords.remove(record.id);',
    '      },',
    '      project: verifyHistoryProjection,',
    '    });',
    '  });',
    '}',
    '',
    "const HISTORY_PANEL_STORAGE_KEY = 'nimi.ai-studio.history-panel.v1';",
    'function loadPanelPreferences(): AIStudioHistoryPanelPreferences {',
    '  try {',
    '    const raw = globalThis.localStorage?.getItem(HISTORY_PANEL_STORAGE_KEY + storageScope);',
    '    if (!raw) return DEFAULT_AI_STUDIO_HISTORY_PANEL_PREFERENCES;',
    '    return parseAIStudioHistoryPanelPreferences(JSON.parse(raw));',
    '  } catch { return DEFAULT_AI_STUDIO_HISTORY_PANEL_PREFERENCES; }',
    '}',
    'function savePanelPreferences(preferences: AIStudioHistoryPanelPreferences): void {',
    '  try { globalThis.localStorage?.setItem(HISTORY_PANEL_STORAGE_KEY + storageScope, JSON.stringify(preferences)); } catch { /* UI state remains session-local. */ }',
    '}',
    '',
    'const historyRepository: AIStudioHistoryRepository = Object.freeze({',
    '  load: loadVerifiedHistory,',
    '  persist: persistHistory,',
    '  appendRecord,',
    '  cleanupArtifacts,',
    '  remove: removeHistoryRecord,',
    '  clear: clearHistory,',
    "  nextIdentity: async () => ({ runId: createNimiClientId('run'), createdAt: new Date().toISOString() }),",
    '  loadPanelPreferences,',
    '  savePanelPreferences,',
    '});',
    '',
    'const promptDrafts = createStudioPromptDraftRepository(client.storage);',
    '',
    ...(platform === 'web' ? [
      "const exportText: AIStudioHostPort['app']['commands']['exportText'] = async ({ filename, body }) => {",
      "  try { return { ok: true, value: requestDownload(filename, new Blob([body], { type: 'text/plain' })) }; } catch (error) { return { ok: false, error }; }",
      '};', '',
    ] : [
    "const exportText: AIStudioHostPort['app']['commands']['exportText'] = async ({ filename, body }) => {",
    '  try {',
    '    const assets = client.storage.assets;',
    "    const saved = await assets.write({ relativePath: `exports/${crypto.randomUUID()}/${filename}`,",
    "      body: new Blob([body], { type: 'text/plain' }), mediaType: 'text/plain', overwrite: false });",
    '    let revealed = false;',
    '    try { await assets.reveal(saved.relativePath); revealed = true; } catch { /* The file remains saved. */ }',
    "    return { ok: true, value: { destination: 'runtime-asset', filename, artifactPath: saved.relativePath, byteSize: saved.sizeBytes, revealed } };",
    '  } catch (error) { return { ok: false, error }; }',
    '};',
    '',
    ]),
    'const RUN_STATUS_LABEL_KEYS: Readonly<Record<string, string>> = Object.freeze({',
    "    ready: 'StudioShell.runStatusReady',",
    "    unavailable: 'StudioShell.runStatusUnavailable',",
    "    failed: 'StudioShell.runStatusFailed',",
    "    canceled: 'StudioShell.runStatusCanceled',",
    "    'timed-out': 'StudioShell.runStatusTimedOut',",
    '});',
    'function runStatusLabel(status: string): string {',
    '  const key = RUN_STATUS_LABEL_KEYS[status];',
    '  return key ? translate(key) : status;',
    '}',
    '',
    'const hostValue: AIStudioHostPort = {',
    '  appTitle,',
    '  translate,',
    '  locale: generatedLocale,',
    '  clock: { now: () => Date.now() },',
    '  app: {',
    '    projection: {',
    '      promptDraft: promptDrafts.load,',
    `      assetExportAction: () => '${platform === 'web' ? 'download' : 'reveal'}',`,
    '      projectRunTarget: createStudioRunTargetSummary,',
    '      runStatusLabel,',
    '    },',
    '    events: {',
    '      subscribeAIConfigRefresh: (listener) => subscribeStudioAIConfigRefresh(listener, window, document),',
    '    },',
    '    commands: {',
    '      savePromptDraft: promptDrafts.save,',
    '      async copyText(text) {',
    '        try {',
    '          await navigator.clipboard.writeText(text);',
    '          return { ok: true, value: { copied: true } };',
    '        } catch (error) {',
    '          return { ok: false, error };',
    '        }',
    '      },',
    '      exportText,',
    platform === 'web' ? '      exportAsset: async relativePath => { await downloadAsset(relativePath); },' : '      exportAsset: async (relativePath) => { await client.storage.assets.reveal(relativePath); },',
    platform === 'web' ? '      openAssetMediaUrl,' : '      openAssetMediaUrl: openNimiLocalAppAssetMediaUrl,',
    '    },',
    '  },',
    '  sdk: {',
    '    runCapability: (input) => runStudioCapability(input, {',
    '      appId,',
    "      surfaceId: 'ai-capabilities',",
    "      abortReason: 'studio-user-canceled',",
    '      translate,',
    '      handlers: generatedStudioRuntimeHandlers,',
    '      resolveCapability: (capabilityId) => generatedAIStudioComposition.getCapability(capabilityId).descriptor,',
    '      inspectRuntime: inspectTargetRuntime,',
    '      getClient: () => client,',
    "      createScenarioId: (capability) => `studio:${capability.id}`,",
    '      nonSuccess: (capability, reason, message, diagnostics) => (',
    '        createStudioNonSuccess(capability, reason, message, translate, diagnostics)',
    '      ),',
    '    }),',
    '    deleteLocalAppVoiceAsset: (voiceAssetId) => client.ai.voiceAssets.delete(voiceAssetId),',
    '    async listLocalAppVoiceAssets() {',
    "      const result = await client.ai.voiceAssets.list({ pageSize: 100, pageToken: '' });",
    '      return result.assets.map((asset) => ({',
    '        voiceAssetId: asset.voiceAssetId,',
    '        creationSource: asset.creationSource,',
    '        status: asset.status,',
    '      }));',
    '    },',
    '    uploadLocalAppArtifact: (input) => client.ai.artifacts.upload(input),',
    '    assets: client.storage.assets,',
    '    storage: client.storage,',
    '    aiConfig: {',
    '      getSnapshot: () => client.aiConfig.get(),',
    '      get: () => loadStudioAIConfig({',
    '        get: async () => (await client.aiConfig.get()).config,',
    '      }, appId),',
    '    },',
    '  },',
    '};',
    '',
    'return { hostValue, historyRepository, inspectTargetRuntime };',
    '}',
    '',
    'const generatedCapabilityContracts = Object.freeze([',
    '  ...new Set(generatedAIStudioRegistrations.flatMap((registration) => (',
    '    registration.descriptor.capabilityContract ? [registration.descriptor.capabilityContract] : []',
    '  ))),',
    ']);',
    '',
    'function GeneratedAIConfigPanel({',
    '  runtime,',
    '  capabilityId,',
    '  onCommitted,',
    '}: {',
    '  readonly runtime: StudioRuntimeInspection | null;',
    '  readonly capabilityId: string;',
    '  // Absent when the App-owned ai-studio-core predates commit reporting.',
    '  readonly onCommitted?: () => void;',
    '}) {',
    '  const [client] = useState(getNimiLocalAppClient);',
    '  const [snapshot, setSnapshot] = useState<NimiAIConfigSnapshot | null>(null);',
    '  const [loading, setLoading] = useState(true);',
    '  const [loadError, setLoadError] = useState<string | null>(null);',
    '  const refresh = async () => {',
    '    setLoading(true);',
    '    setLoadError(null);',
    '    try {',
    '      const next = await client.aiConfig.get();',
    '      if (next.config) requireStudioAIConfigOwner(next.config, appId);',
    '      setSnapshot(next);',
    '    } catch (error) {',
    "      setLoadError(error instanceof Error ? error.message : String(error || 'AIConfig load failed.'));",
    '    } finally {',
    '      setLoading(false);',
    '    }',
    '  };',
    '  useEffect(() => {',
    '    void refresh();',
    '    return subscribeStudioAIConfigRefresh(() => { void refresh(); }, window, document);',
    '  }, []);',
    '  const runtimeLabel = runtime?.status === \'connected\'',
    "    ? translate('StudioShell.statusConfigured')",
    "    : translate('StudioShell.statusNotAdmitted');",
    '  return (',
    '    <section className="flex h-full min-h-0 flex-col" aria-label={translate(\'StudioModelConfig.drawerDescription\', { appTitle })}>',
    '      <div className="min-h-0 flex-1 overflow-y-auto p-5">',
    '        <ModelConfigAIConfigSurface',
    "          context={{ owner: 'app-ai-config', appId }}",
    '          capabilityContracts={generatedCapabilityContracts}',
    '          initialCapabilityContract={capabilityId}',
    '          capabilities={snapshot?.config ? snapshot.config.capabilities as never : snapshot ? null : undefined}',
    '          revision={snapshot?.revision}',
    '          effectiveSelections={snapshot?.effectiveSelections}',
    '          listOptions={(query) => client.aiConfig.listOptions(query)}',
    '          loading={loading && !snapshot}',
    '          loadError={loadError}',
    '          onRetry={() => { void refresh(); }}',
    '          onOverwrite={async (input) => {',
    '            const result = await client.aiConfig.overwrite(input);',
    '            setSnapshot({ config: result.config, revision: result.revision, effectiveSelections: [] });',
    '            // A commit re-reads every mounted consumer, this panel included,',
    '            // even when the drawer closed before the write finished.',
    "            if (result.outcome === 'committed') {",
    '              if (onCommitted) onCommitted();',
    '              else void refresh();',
    '            }',
    '            return result;',
    '          }}',
    ...(platform === 'web' ? [] : [
    '          onOpenOwnerConfiguration={() => {',
    '            void openDesktopIntent({',
    "              requestId: createNimiClientId('desktop-open'),",
    "              intent: { kind: 'open-apps', appId, section: 'ai-models' },",
    '            });',
    '          }}',
    ]),
    '          copy={{',
    "            title: translate('StudioModelConfig.drawerTitle'),",
    "            description: translate('StudioModelConfig.drawerDescription', { appTitle }),",
    '            capabilityLabel: (contract, fallback) => (',
    '              generatedAIStudioRegistrations.find((entry) => entry.descriptor.capabilityContract === contract)',
    '                ? translate(generatedAIStudioRegistrations.find((entry) => entry.descriptor.capabilityContract === contract)!.descriptor.labelKey)',
    '                : fallback',
    '            ),',
    '          }}',
    '          headerSlot={<StatusBadge tone={runtime?.status === \'connected\' ? \'neutral\' : \'warning\'} shape="dot">{runtimeLabel}</StatusBadge>}',
    '        />',
    '      </div>',
    '    </section>',
    '  );',
    '}',
    '',
    'type GeneratedAIStudioState = {',
    '  readonly runtime: StudioRuntimeInspection | null;',
    '  readonly controller: AIStudioWorkspaceController;',
    '};',
    'const GeneratedAIStudioStateContext = createContext<GeneratedAIStudioState | null>(null);',
    '',
    'export function GeneratedAIStudioHost({',
    '  onSelectCapability,',
    '  children,',
    '}: {',
    '  readonly onSelectCapability: (capabilityId: string, runId?: string) => void;',
    '  readonly children: ReactNode;',
    '}) {',
    '  const [{ hostValue, historyRepository, inspectTargetRuntime }] = useState(() => createGeneratedServices(getNimiLocalAppClient()));',
    '  const snapshot = useNimiNavigationSnapshot<{ id: string; runId?: string }>();',
    '  const [runtime, setRuntime] = useState<StudioRuntimeInspection | null>(null);',
    '  useEffect(() => {',
    '    let active = true;',
    '    void inspectTargetRuntime().then((next) => { if (active) setRuntime(next); });',
    '    return () => { active = false; };',
    '  }, []);',
    '  const controller = useAIStudioWorkspaceController({',
    '    historyRepository,',
    '    registrations: generatedAIStudioRegistrations,',
    '    onSelectCapability,',
    '    historyPosition: snapshot.current.destination.runId ? { runId: snapshot.current.destination.runId, entryKey: snapshot.current.key, capabilityId: snapshot.current.destination.id } : undefined,',
    '    translate,',
    '  });',
    '  const state = useMemo(() => ({ runtime, controller }), [controller, runtime]);',
    '  return (',
    '    <AIStudioHostProvider value={hostValue}>',
    '      <GeneratedAIStudioStateContext.Provider value={state}>',
    '        {children}',
    '      </GeneratedAIStudioStateContext.Provider>',
    '    </AIStudioHostProvider>',
    '  );',
    '}',
    '',
    'function useGeneratedAIStudioState(): GeneratedAIStudioState {',
    '  const state = useContext(GeneratedAIStudioStateContext);',
    "  if (!state) throw new Error('GENERATED_AI_STUDIO_HOST_UNAVAILABLE');",
    '  return state;',
    '}',
    '',
    'export function GeneratedAIStudioRoute({',
    '  capabilityId,',
    '}: {',
    '  readonly capabilityId: string;',
    '}) {',
    '  const { runtime, controller } = useGeneratedAIStudioState();',
    '  const registration = useMemo(() => (',
    '    generatedAIStudioRegistrations.find((entry) => entry.descriptor.id === capabilityId)',
    '      ?? generatedAIStudioRegistrations[0]',
    '  ), [capabilityId]);',
    '  if (!registration) return null;',
    '  return (',
    `    <${workspaceExport}`,
    '        registration={registration}',
    '        registrations={generatedAIStudioRegistrations}',
    '        runtime={runtime}',
    '        controller={controller}',
    '        renderAIConfigPanel={(input) => <GeneratedAIConfigPanel {...input} />}',
    '        rootTestId="nimi-app-ai-studio"',
    '      />',
    '  );',
    '}',
    '',
  ].join('\n');
}

function renderDefaultElectronMain(identity) {
  return [
    "import path from 'node:path';",
    "import { existsSync } from 'node:fs';",
    "import { fileURLToPath, pathToFileURL } from 'node:url';",
    "import { app, BrowserWindow, ipcMain, Menu, protocol, session, webContents } from 'electron';",
    "import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';",
    '',
    'declare const __NIMI_ELECTRON_PRODUCTION__: boolean;',
    '',
    '// Bind user data, session data and temp to the Host profile Nimi Desktop',
    '// prepared under the selected data root, before any session or window and',
    '// before the rest of Kit loads: a module that failed to load first would',
    "// leave Electron on its default paths in the OS user's profile.",
    'try {',
    '  configureNimiElectronAppHostProfile(app);',
    '} catch (error) {',
    '  process.stderr.write(`[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\\n`);',
    '  app.exit(78);',
    '  throw error;',
    '}',
    '',
    'const {',
    '  createNimiElectronAppChromeHost,',
    '  createNimiElectronAppChromeWindowOptions,',
    '  isAllowedElectronRendererUrl,',
    '  registerNimiElectronAppAssetProtocolScheme,',
    '  registerNimiElectronAppBridge,',
    "} = await import('@nimiplatform/kit/shell/electron/main');",
    '',
    `const APP_ID = '${identity.appId}';`,
    `const NATIVE_BUNDLE_IDENTIFIER = ${JSON.stringify(identity.nativeBundleIdentifier)};`,
    "const IS_PRODUCTION_BUNDLE = typeof __NIMI_ELECTRON_PRODUCTION__ !== 'undefined'",
    '  && __NIMI_ELECTRON_PRODUCTION__;',
    "const currentDir = path.dirname(fileURLToPath(import.meta.url));",
    "const appRoot = path.resolve(currentDir, '..');",
    "const appIconPath = path.join(currentDir, process.platform === 'win32' ? 'app-icon.ico' : process.platform === 'darwin' ? 'app-icon-macos.png' : 'app-icon.png');",
    "if (IS_PRODUCTION_BUNDLE && !existsSync(appIconPath)) throw new Error('Packaged App icon is missing.');",
    'const windowIcon = existsSync(appIconPath) ? appIconPath : undefined;',
    "const preloadPath = path.join(currentDir, 'preload.cjs');",
    "const productionRendererUrl = pathToFileURL(path.join(appRoot, 'dist', 'index.html')).toString();",
    'const developmentRendererUrl = readDevelopmentRendererUrl();',
    'const rendererUrl = developmentRendererUrl || productionRendererUrl;',
    'const allowedRendererUrls = [rendererUrl];',
    'let resettingRenderer = false;',
    'let quitting = false;',
    '',
    `app.setName(${JSON.stringify(identity.appTitle)});`,
    "if (process.platform === 'win32') {",
    '  app.setAppUserModelId(IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`);',
    '}',
    'const chromeHost = createNimiElectronAppChromeHost({',
    `  metadata: { name: ${JSON.stringify(identity.appTitle)}, version: ${JSON.stringify(identity.version)} },`,
    '  allowedRendererUrls, app,',
    "  appCommands: [{ id: 'app.nimi-account', menu: 'file', labels: { en: 'Nimi account', zh: 'Nimi 账号' } }],",
    '  menu: { buildFromTemplate: template => Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]), setApplicationMenu: menu => Menu.setApplicationMenu(menu as Electron.Menu | null) },',
    '});',
    'registerNimiElectronAppAssetProtocolScheme(protocol);',
    '',
    'void app.whenReady().then(async () => {',
    "  if (process.platform === 'darwin' && !IS_PRODUCTION_BUNDLE && windowIcon) app.dock?.setIcon(windowIcon);",
    '  registerNimiElectronAppBridge({',
    '    chromeHost,',
    '    appId: APP_ID,',
    '    allowedRendererUrls,',
    '    assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },',
    '    ipcMain,',
    '    onSessionInvalidated: resetAccountScopedRenderer,',
    '  });',
    '  await createMainWindow();',
    '  app.on(\'activate\', () => {',
    '    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();',
    '  });',
    '});',
    '',
    "app.on('window-all-closed', () => {",
    "  if (process.platform !== 'darwin' && !resettingRenderer && BrowserWindow.getAllWindows().length === 0) app.quit();",
    '});',
    "app.on('before-quit', () => { quitting = true; });",
    '',
    '// A revoked/account-changed scope must not leave renderer timers or queued',
    '// promises alive to use the rebound Host. This does not run on normal renewal.',
    'function resetAccountScopedRenderer(): void {',
    '  const windows = BrowserWindow.getAllWindows();',
    '  if (quitting || windows.length === 0) return;',
    '  resettingRenderer = true;',
    '  try {',
    '    for (const window of windows) window.destroy();',
    '    void createMainWindow().catch((error: unknown) => {',
    '      process.stderr.write(`[nimi-app-session-reset] ${error instanceof Error ? error.message : String(error)}\\n`);',
    '    });',
    '  } finally { resettingRenderer = false; }',
    '}',
    '',
    'async function createMainWindow(): Promise<void> {',
    '  const window = new BrowserWindow({',
    '    ...createNimiElectronAppChromeWindowOptions(),',
    '    width: 1180,',
    '    height: 780,',
    '    minWidth: 360,',
    '    minHeight: 560,',
    `    title: ${JSON.stringify(identity.appTitle)},`,
    '    icon: windowIcon,',
    '    autoHideMenuBar: true,',
    '    webPreferences: {',
    '      preload: preloadPath,',
    '      contextIsolation: true,',
    '      nodeIntegration: false,',
    '      sandbox: true,',
    '    },',
    '  });',
    '  chromeHost.bindWindow(window);',
    '  window.webContents.setWindowOpenHandler(() => ({ action: \'deny\' }));',
    "  window.webContents.on('will-navigate', (event, url) => {",
    '    if (!isAllowedElectronRendererUrl(url, allowedRendererUrls)) event.preventDefault();',
    '  });',
    '  try {',
    '    await window.loadURL(rendererUrl);',
    '  } catch (error) {',
    '    if (!window.isDestroyed()) throw error;',
    '  }',
    '}',
    '',
    'function readDevelopmentRendererUrl(): string {',
    "  const flag = '--nimi-dev-renderer-url';",
    "  const prefix = '--nimi-dev-renderer-url=';",
    '  const hasDevelopmentRendererArgument = process.argv.some((value) => value === flag || value.startsWith(prefix));',
    '  if (IS_PRODUCTION_BUNDLE && hasDevelopmentRendererArgument) {',
    "    throw new Error('The production Electron bundle rejects --nimi-dev-renderer-url.');",
    '  }',
    '  if (process.argv.includes(flag)) throw new Error(\'Nimi development renderer URL is missing.\');',
    '  const values = process.argv.filter((value) => value.startsWith(prefix));',
    '  if (values.length === 0) return \'\';',
    "  if (values.length !== 1) throw new Error('Nimi development renderer URL must be singular.');",
    '  const selected = values[0];',
    "  if (!selected) throw new Error('Nimi development renderer URL is missing.');",
    '  const raw = selected.slice(prefix.length);',
    '  const parsed = new URL(raw);',
    '  if (',
    "    parsed.protocol !== 'http:'",
    "    || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase())",
    '    || !parsed.port',
    '    || parsed.username',
    '    || parsed.password',
    "    || (parsed.pathname !== '/' && parsed.pathname !== '')",
    '    || parsed.search',
    '    || parsed.hash',
    '  ) {',
    "    throw new Error('Nimi development renderer URL must be exact loopback.');",
    '  }',
    '  return parsed.origin;',
    '}',
    '',
  ].join('\n');
}

function escapeJsxText(input) {
  return String(input)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('{', '&#123;')
    .replaceAll('}', '&#125;');
}
