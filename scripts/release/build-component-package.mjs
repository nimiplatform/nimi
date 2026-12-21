#!/usr/bin/env node

import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { requireComponentVersion } from './component-version.mjs';
import { spawnSyncCommand } from '../lib/command-runner.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..', '..');
const outputRoot = path.join(repoRoot, 'dist', 'component-release');
const candidate = process.env.GITHUB_EVENT_NAME === 'pull_request' || process.env.NIMI_NPM_RELEASE_RC === 'true' || (!process.env.GITHUB_ACTIONS && process.argv.includes('--candidate'));
const COMPONENTS = new Set(['sdk', 'kit', 'app-shell', 'app-tools', 'sdk-adapter-vercel-ai']);

function run(command, args, { cwd = repoRoot, stdio = 'inherit' } = {}) {
  const result = spawnSyncCommand(command, args, { cwd, stdio, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${String(result.status)}`);
  }
  return result;
}

function capture(command, args) {
  return String(run(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }).stdout || '').trim();
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--' || token === '--candidate' && candidate) continue;
    if (!token.startsWith('--')) throw new Error(`unexpected argument: ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${token} requires a value`);
    values[token.slice(2)] = value;
    index += 1;
  }
  const component = String(values.component || '');
  if (!COMPONENTS.has(component)) {
    throw new Error(`--component must be one of ${[...COMPONENTS].join(', ')}`);
  }
  const outputDir = path.resolve(repoRoot, String(values['output-dir'] || ''));
  const relativeOutput = path.relative(outputRoot, outputDir);
  if (!relativeOutput || relativeOutput.startsWith('..') || path.isAbsolute(relativeOutput)) {
    throw new Error('--output-dir must be a component directory under dist/component-release');
  }
  return { component, outputDir };
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(repoRoot, relativePath), 'utf8'));
}

function packageVersion(relativePath) {
  const version = String(readJson(relativePath).version || '');
  return requireComponentVersion(version, candidate);
}

function copyPackage(sourceRoot, destinationRoot) {
  cpSync(sourceRoot, destinationRoot, {
    recursive: true,
    filter(source) {
      const relative = path.relative(sourceRoot, source);
      if (!relative) return true;
      return !relative.split(path.sep).some((part) => part === 'node_modules' || part === 'target');
    },
  });
}

function tarballArgument(tarball) {
  const relative = path.relative(repoRoot, tarball);
  return (
    relative && !relative.startsWith('..') && !path.isAbsolute(relative)
      ? relative
      : tarball
  ).replaceAll('\\', '/');
}

export function verifyPackedDependencies(packed) {
  if (packed.name === '@nimiplatform/app-shell' && Object.hasOwn(packed, 'devDependencies')) {
    throw new Error('app-shell tarball must omit devDependencies');
  }
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies', 'nimiScaffoldVersions']) {
    for (const [name, spec] of Object.entries(packed[field] ?? {})) {
      const value = spec.trim();
      if (/^(?:workspace:|file:|link:|portal:|catalog:|(?:\.{1,2}|~)[\\/])/iu.test(value) || path.win32.isAbsolute(value)) {
        throw new Error(`${packed.name} tarball has a local reference in ${field}.${name}: ${value}`);
      }
    }
  }
}

function stageAndPack(sourceRoot, outputDir, mutate) {
  const stagingRoot = mkdtempSync(path.join(tmpdir(), 'nimi-component-package-'));
  const packageRoot = path.join(stagingRoot, 'package');
  try {
    copyPackage(sourceRoot, packageRoot);
    const manifestPath = path.join(packageRoot, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    mutate(manifest);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    run('npm', ['pack', packageRoot, '--pack-destination', outputDir, '--ignore-scripts']);
    const created = readdirSync(outputDir).filter((name) => name.endsWith('.tgz'));
    if (created.length !== 1) {
      throw new Error(`npm pack must create exactly one tarball; found ${created.join(', ')}`);
    }
    const tarball = path.join(outputDir, created[0]);
    const packed = JSON.parse(capture('tar', ['-xOf', tarballArgument(tarball), 'package/package.json']));
    verifyPackedDependencies(packed);
    return { tarball, packed };
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}

function buildSdk(outputDir) {
  const version = packageVersion('sdks/typescript/package.json');
  run('pnpm', ['--filter', '@nimiplatform/sdk', 'build']);
  const { tarball } = stageAndPack(path.join(repoRoot, 'sdks', 'typescript'), outputDir, (manifest) => {
    manifest.version = version;
  });
  run(process.execPath, [
    path.join(repoRoot, 'scripts', 'check-sdk-kit-pack-audit.mjs'),
    '--package', 'sdk',
    '--tarball', tarball,
  ]);
  return { version, tarball };
}

export function resolveKitNativeDependencies(version, readManifest = readJson) {
  const nativeDependencies = {};
  for (const platform of ['win32-x64', 'darwin-arm64']) {
    const nativeManifest = readManifest(`kit/shell/protected-local-node/npm/${platform}/package.json`);
    const name = `@nimiplatform/kit-protected-local-${platform}`;
    if (nativeManifest.name !== name || nativeManifest.version !== version) {
      throw new Error(`${platform} native package identity must match Kit`);
    }
    nativeDependencies[name] = version;
  }
  return nativeDependencies;
}

function buildKit(outputDir) {
  const version = packageVersion('kit/package.json');
  const sdkVersion = packageVersion('sdks/typescript/package.json');
  const nativeDependencies = resolveKitNativeDependencies(version);
  run('pnpm', ['--filter', '@nimiplatform/sdk', 'build']);
  run('pnpm', ['--filter', '@nimiplatform/kit', 'build']);
  const { tarball } = stageAndPack(path.join(repoRoot, 'kit'), outputDir, (manifest) => {
    manifest.version = version;
    manifest.dependencies['@nimiplatform/sdk'] = `^${sdkVersion}`;
    manifest.optionalDependencies = nativeDependencies;
  });
  run(process.execPath, [
    path.join(repoRoot, 'scripts', 'check-sdk-kit-pack-audit.mjs'),
    '--package', 'kit',
    '--tarball', tarball,
  ]);
  return { version, tarball };
}

function smokeAppTools(tarball) {
  const smokeRoot = mkdtempSync(path.join(tmpdir(), 'nimi-app-tools-package-'));
  try {
    writeFileSync(path.join(smokeRoot, 'package.json'), '{"private":true}\n', 'utf8');
    const nodeTypes = readJson('app-tools/package.json').devDependencies['@types/node'];
    run('npm', ['install', '--ignore-scripts', '--no-package-lock', tarball, `@types/node@${nodeTypes}`], { cwd: smokeRoot });
    writeFileSync(path.join(smokeRoot, 'web-server.mts'), [
      "import { createServer } from 'node:http';",
      "import { createNimiLocalWebDevServer } from '@nimiplatform/app-tools/web/server';",
      "const dev = await createNimiLocalWebDevServer({ root: process.cwd() });",
      "createServer((req, res) => dev.middleware(req, res, () => { res.end(); }));",
    ].join('\n'));
    run('npm', ['exec', '--offline', '--', 'tsc', '--noEmit', '--strict', '--module', 'NodeNext',
      '--target', 'ES2022', '--types', 'node', 'web-server.mts'], { cwd: smokeRoot });
    const command = path.join(
      smokeRoot,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'nimi-app.cmd' : 'nimi-app',
    );
    run(command, ['--help'], { cwd: smokeRoot });
    const appRoot = path.join(smokeRoot, 'component-release-smoke');
    run(command, [
      'create', '--dir', appRoot, '--profile', 'standalone', '--title', 'Component Release Smoke',
    ], { cwd: smokeRoot });
    const scaffold = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
    const packed = JSON.parse(readFileSync(path.join(smokeRoot, 'node_modules/@nimiplatform/app-tools/package.json'), 'utf8'));
    const scaffoldVersions = packed.nimiScaffoldVersions;
    const appToolsVersion = packed.version;
    const expected = {
      '@nimiplatform/sdk': scaffoldVersions.sdkVersion,
      '@nimiplatform/app-shell': scaffoldVersions.appShellVersion,
      '@nimiplatform/app-tools': `^${appToolsVersion}`,
    };
    for (const [name, version] of Object.entries(expected)) {
      const actual = scaffold.dependencies?.[name] ?? scaffold.devDependencies?.[name];
      if (actual !== version) throw new Error(`scaffold emitted ${name}=${String(actual)}; expected ${version}`);
    }
  } finally {
    rmSync(smokeRoot, { recursive: true, force: true });
  }
}

function verifyAppShellTarball(tarball, packed, expectedVersion, expectedSdkRange) {
  const listing = capture('tar', ['-tf', tarballArgument(tarball)]);
  const entries = new Set(
    listing
      .split(/\r?\n/u)
      .map((line) => line.trim().replaceAll('\\', '/'))
      .filter(Boolean),
  );
  const requiredEntries = [
    'package/package.json',
    'package/dist/index.js',
    'package/dist/index.d.ts',
    'package/dist/runtime.js',
    'package/dist/runtime.d.ts',
    'package/dist/mobile.js',
    'package/dist/mobile.d.ts',
    'package/dist/browser/shell.js',
    'package/dist/browser/shell-preload.js',
    'package/dist/browser/agent-center.js',
    'package/dist/browser/manifest.json',
    'package/android/build.gradle',
  ];
  for (const requiredEntry of requiredEntries) {
    if (!entries.has(requiredEntry)) {
      throw new Error(`app-shell tarball is missing ${requiredEntry}`);
    }
  }
  for (const entry of entries) {
    if (entry.startsWith('package/src/') || entry.startsWith('package/test/') || entry.endsWith('/tunnel-sw.js')) {
      throw new Error(`app-shell tarball contains forbidden entry: ${entry}`);
    }
  }
  if (packed.version !== expectedVersion) {
    throw new Error(`app-shell tarball version=${String(packed.version)}; expected ${expectedVersion}`);
  }
  if (packed.dependencies?.['@nimiplatform/sdk'] !== expectedSdkRange) {
    throw new Error(
      `app-shell tarball @nimiplatform/sdk=${String(packed.dependencies?.['@nimiplatform/sdk'])}; expected ${expectedSdkRange}`,
    );
  }
}

function buildAppShell(outputDir) {
  const version = packageVersion('packages/app-shell/package.json');
  const sdkVersion = packageVersion('sdks/typescript/package.json');
  const sdkRange = `^${sdkVersion}`;
  run('pnpm', ['--filter', '@nimiplatform/app-shell...', 'build']);
  const { tarball, packed } = stageAndPack(path.join(repoRoot, 'packages', 'app-shell'), outputDir, (manifest) => {
    manifest.version = version;
    manifest.dependencies['@nimiplatform/sdk'] = sdkRange;
    delete manifest.devDependencies;
  });
  verifyAppShellTarball(tarball, packed, version, sdkRange);
  return { version, tarball };
}

function buildAppTools(outputDir) {
  const version = packageVersion('app-tools/package.json');
  run('pnpm', ['--filter', '@nimiplatform/app-tools', 'build']);
  const { tarball } = stageAndPack(path.join(repoRoot, 'app-tools'), outputDir, (manifest) => {
    manifest.version = version;
  });
  smokeAppTools(tarball);
  return { version, tarball };
}

function buildVercelAdapter(outputDir) {
  const packagePath = 'sdks/typescript/adapters/vercel-ai';
  const version = packageVersion(`${packagePath}/package.json`);
  const sdkVersion = packageVersion('sdks/typescript/package.json');
  const manifest = readJson(`${packagePath}/package.json`);
  if (manifest.peerDependencies?.['@nimiplatform/sdk'] !== `^${sdkVersion}`) throw new Error('Vercel adapter SDK peer must match the selected SDK release');
  run('pnpm', ['--filter', '@nimiplatform/sdk', 'build']);
  run('pnpm', ['--filter', '@nimiplatform/sdk-adapter-vercel-ai', 'run', 'build:prepared']);
  const { tarball } = stageAndPack(path.join(repoRoot, packagePath), outputDir, (published) => {
    delete published.devDependencies;
    delete published.scripts;
  });
  run(process.execPath, [path.join(repoRoot, 'scripts/check-sdk-kit-pack-audit.mjs'), '--package', 'sdk-adapter-vercel-ai', '--tarball', tarball]);
  return { version, tarball };
}

function main(argv) {
  const { component, outputDir } = parseArgs(argv);
  const statusBefore = capture('git', ['status', '--porcelain', '--untracked-files=all']);
  mkdirSync(outputDir, { recursive: true });
  if (readdirSync(outputDir).length) {
    throw new Error(`Choose an empty component output directory to preserve existing files: ${outputDir}`);
  }

  const result = component === 'sdk'
    ? buildSdk(outputDir)
    : component === 'kit'
      ? buildKit(outputDir)
      : component === 'app-shell'
        ? buildAppShell(outputDir)
        : component === 'sdk-adapter-vercel-ai'
          ? buildVercelAdapter(outputDir)
          : buildAppTools(outputDir);

  const statusAfter = capture('git', ['status', '--porcelain', '--untracked-files=all']);
  if (statusAfter !== statusBefore) {
    throw new Error('component package build changed tracked or untracked source files');
  }
  process.stdout.write(`${JSON.stringify({ component, version: result.version, tarball: result.tarball })}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[build-component-package] ${error.stack ?? error.message ?? String(error)}\n`);
    process.exit(1);
  }
}
