#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { embeddedAgentCenterCss } from '../../../kit/scripts/embedded-agent-center-css.mjs';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(pkgRoot, '../..');
const distDir = path.join(pkgRoot, 'dist');
const browserDir = path.join(distDir, 'browser');
const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));

function resolveTscBin() {
  const candidates = [
    path.join(pkgRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc'),
    path.join(repoRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc'),
    path.join(pkgRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
    path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not locate TypeScript compiler (tsc).');
}

function runTsc() {
  const tscBin = resolveTscBin();
  if (tscBin.endsWith('.cmd')) {
    execFileSync('cmd.exe', ['/c', tscBin, '-p', 'tsconfig.build.json'], {
      cwd: pkgRoot,
      stdio: 'inherit',
    });
  } else if (tscBin.endsWith('tsc') && !tscBin.includes('.bin')) {
    execFileSync(process.execPath, [tscBin, '-p', 'tsconfig.build.json'], {
      cwd: pkgRoot,
      stdio: 'inherit',
    });
  } else {
    execFileSync(tscBin, ['-p', 'tsconfig.build.json'], {
      cwd: pkgRoot,
      stdio: 'inherit',
    });
  }
}

function hashFile(filePath) {
  const bytes = fs.readFileSync(filePath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const integrity = `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
  return { bytes: bytes.byteLength, sha256, integrity };
}

function sdkAliasPlugin() {
  const sdkRoot = path.join(repoRoot, 'sdks', 'typescript');
  const map = new Map([
    ['@nimiplatform/sdk', path.join(sdkRoot, 'index.ts')],
    ['@nimiplatform/sdk/app', path.join(sdkRoot, 'core/app/index.ts')],
    ['@nimiplatform/sdk/ai', path.join(sdkRoot, 'core/ai/index.ts')],
    ['@nimiplatform/sdk/types', path.join(sdkRoot, 'types/index.ts')],
    ['@nimiplatform/sdk/contracts', path.join(sdkRoot, 'core/contracts/index.ts')],
    ['@nimiplatform/sdk/realm', path.join(sdkRoot, 'realm/index.ts')],
    ['@nimiplatform/sdk/realm/runtime-client', path.join(sdkRoot, 'realm/runtime-client.ts')],
    ['@nimiplatform/sdk/realm/generated', path.join(sdkRoot, 'realm/generated.ts')],
    ['@nimiplatform/sdk/runtime', path.join(sdkRoot, 'runtime/index.ts')],
    ['@nimiplatform/sdk/runtime/remote', path.join(sdkRoot, 'runtime/remote.ts')],
    ['@nimiplatform/sdk/runtime/generated', path.join(sdkRoot, 'runtime/generated.ts')],
    ['@nimiplatform/sdk/runtime/host', path.join(sdkRoot, 'runtime/host.ts')],
    ['@nimiplatform/sdk/runtime/wire-types', path.join(sdkRoot, 'runtime/wire-types/index.ts')],
    ['@nimiplatform/sdk/features/conversation', path.join(sdkRoot, 'features/conversation/index.ts')],
    ['@nimiplatform/sdk/features/generation', path.join(sdkRoot, 'features/generation/index.ts')],
  ]);
  return {
    name: 'nimi-sdk-source-alias',
    setup(build) {
      build.onResolve({ filter: /^@nimiplatform\/sdk(?:\/.*)?$/ }, (args) => {
        const target = map.get(args.path);
        if (target && fs.existsSync(target)) {
          return { path: target };
        }
        return null;
      });
    },
  };
}

async function buildBrowserBundles() {
  fs.mkdirSync(browserDir, { recursive: true });

  // 1. Standalone ESM shell bundle (`dist/browser/shell.js`)
  // Uses splitting: false + inline dynamic imports so shell.js is a single immutable file.
  const browser = await esbuild.build({
    metafile: true,
    entryPoints: [path.join(pkgRoot, 'src/browser/shell-entry.ts')],
    outfile: path.join(browserDir, 'shell.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    treeShaking: true,
    legalComments: 'none',
    plugins: [sdkAliasPlugin()],
    external: ['@grpc/grpc-js', 'node:*'],
  });

  for (const file of Object.values(browser.metafile.outputs).flatMap(output => Object.keys(output.inputs))) {
    if (/(?:^|\/)node_modules\/(?:react|react-dom)(?:\/|$)/u.test(file)) {
      throw new Error('React entered the standalone browser shell through ' + file);
    }
  }

  // 2. Standalone classic blocking preload script (`dist/browser/shell-preload.js`)
  await esbuild.build({
    entryPoints: [path.join(pkgRoot, 'src/browser/preload-entry.ts')],
    outfile: path.join(browserDir, 'shell-preload.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    treeShaking: true,
    legalComments: 'none',
  });

  const agent = await esbuild.build({
    entryPoints: [path.join(pkgRoot, 'scripts/agent-center-entry.mjs')],
    outfile: path.join(browserDir, 'agent-center.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    metafile: true,
    legalComments: 'none',
    define: { NIMI_AGENT_CENTER_CSS: JSON.stringify(await embeddedAgentCenterCss()) },
  });
  if (Object.values(agent.metafile.outputs).some(file => file.imports.length !== 0)) {
    throw new Error('Agent Center must be a standalone browser module.');
  }

  const shellInfo = hashFile(path.join(browserDir, 'shell.js'));
  const agentInfo = hashFile(path.join(browserDir, 'agent-center.js'));
  const preloadInfo = hashFile(path.join(browserDir, 'shell-preload.js'));

  const manifest = {
    package: pkgJson.name,
    version: pkgJson.version,
    files: {
      'shell.js': {
        path: 'shell.js',
        ...shellInfo,
      },
      'agent-center.js': { path: 'agent-center.js', ...agentInfo },
      'shell-preload.js': {
        path: 'shell-preload.js',
        ...preloadInfo,
      },
    },
  };

  fs.writeFileSync(
    path.join(browserDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );

  return { shellInfo, preloadInfo, agentInfo };
}

function verifyBuildInvariants() {
  const rootEntryPath = path.join(distDir, 'index.js');
  const rootEntry = fs.readFileSync(rootEntryPath, 'utf8');
  const rootBytes = Buffer.byteLength(rootEntry, 'utf8');
  if (rootBytes >= 2048) {
    throw new Error(`Root entrypoint dist/index.js exceeded 2 KB budget: ${rootBytes} bytes`);
  }
  if (/customElements\.define|attachShadow|@nimiplatform\/sdk/u.test(rootEntry)) {
    throw new Error('Root entrypoint dist/index.js must remain runtime-free (no customElements.define, attachShadow, or SDK runtime imports)');
  }

  const shellPath = path.join(browserDir, 'shell.js');
  const shellCode = fs.readFileSync(shellPath, 'utf8');
  if (
    shellCode.includes('@grpc/grpc-js')
    || shellCode.includes('@nimiplatform/kit')
    || /["']node:/u.test(shellCode)
    || /\brequire\s*\(/u.test(shellCode)
  ) {
    throw new Error('dist/browser/shell.js must be a standalone zero-Kit, zero-Node browser bundle');
  }

  const preloadPath = path.join(browserDir, 'shell-preload.js');
  const preloadCode = fs.readFileSync(preloadPath, 'utf8');
  if (/extends\s+WebSocket/u.test(preloadCode)) {
    throw new Error('shell-preload.js must use a WebSocket factory proxy, NEVER `class extends WebSocket`');
  }

  if (fs.existsSync(path.join(browserDir, 'tunnel-sw.js'))) {
    throw new Error('tunnel-sw.js must not be emitted (single-track preload bridge only)');
  }

  const requiredFiles = [
    'index.js',
    'index.d.ts',
    'runtime.js',
    'runtime.d.ts',
    'mobile.js',
    'mobile.d.ts',
    'browser/shell.js',
    'browser/shell-preload.js',
    'browser/agent-center.js',
    'browser/manifest.json',
  ];
  for (const rel of requiredFiles) {
    const abs = path.join(distDir, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing required build output: dist/${rel}`);
    }
  }
  return rootBytes;
}

fs.rmSync(distDir, { recursive: true, force: true });
runTsc();
await esbuild.build({
  entryPoints: [path.join(pkgRoot, 'src/index.ts')],
  outfile: path.join(distDir, 'index.js'),
  bundle: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
});
await esbuild.build({
  entryPoints: [path.join(pkgRoot, 'src/core/renderer-bridge.ts')],
  outfile: path.join(distDir, 'core/renderer-bridge.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  external: ['@nimiplatform/sdk', '@nimiplatform/sdk/*'],
});
const { shellInfo, preloadInfo, agentInfo } = await buildBrowserBundles();
const rootBytes = verifyBuildInvariants();

process.stdout.write(
  `[app-shell] built successfully:\n`
  + `  dist/index.js              ${rootBytes} B (<2 KB runtime-free)\n`
  + `  dist/browser/shell.js      ${shellInfo.bytes} B (sha256:${shellInfo.sha256.slice(0, 12)})\n`
  + `  dist/browser/agent-center.js ${agentInfo.bytes} B (sha256:${agentInfo.sha256.slice(0, 12)})\n`
  + `  dist/browser/shell-preload.js ${preloadInfo.bytes} B (sha256:${preloadInfo.sha256.slice(0, 12)})\n`,
);
