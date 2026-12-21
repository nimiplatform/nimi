import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSyncCommand } from './lib/command-runner.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const sdkRoot = path.join(repoRoot, 'sdks', 'typescript');

function envWithThrowDeprecation() {
  return envWithThrowDeprecationOverrides({});
}

function envWithThrowDeprecationOverrides(overrides) {
  const current = String(process.env.NODE_OPTIONS || '').trim();
  return {
    ...process.env,
    NODE_OPTIONS: current ? `${current} --throw-deprecation` : '--throw-deprecation',
    ...overrides,
  };
}

function assertSuccessful(result) {
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
  assert.equal(result.status, 0, output);
  assert.equal(result.error, undefined, output);
  assert.doesNotMatch(output, /DEP0190/);
}

function sdkDistLockEnv(lockDir) {
  const env = envWithThrowDeprecationOverrides({
    NIMI_SDK_DIST_LOCK_DIR: lockDir,
    NIMI_SDK_DIST_LOCK_POLL_MS: '10',
    NIMI_SDK_DIST_LOCK_STALE_MS: '60000',
    NIMI_SDK_DIST_LOCK_TIMEOUT_MS: '100',
    NIMI_SDK_DIST_LOCK_WAIT_LOG_MS: '60000',
  });
  delete env.NIMI_SDK_DIST_LOCK_TOKEN;
  return env;
}

function runSdkDistLock(lockDir) {
  return spawnSync(
    process.execPath,
    [
      'scripts/with-sdk-dist-lock.mjs',
      '--',
      process.execPath,
      '-e',
      'process.stdout.write("locked")',
    ],
    {
      cwd: repoRoot,
      env: sdkDistLockEnv(lockDir),
      encoding: 'utf8',
      stdio: 'pipe',
    },
  );
}

function waitForOutput(stream, expected) {
  return new Promise((resolve, reject) => {
    const onData = (chunk) => {
      if (!String(chunk).includes(expected)) return;
      cleanup();
      resolve();
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      stream.off('data', onData);
      stream.off('error', onError);
    };
    stream.on('data', onData);
    stream.on('error', onError);
  });
}

test('SDK dist lock runner does not use deprecated shell args on Windows', () => {
  const lockDir = path.join(os.tmpdir(), `nimi-package-build-runner-lock-${process.pid}-${Date.now()}`);
  const result = runSdkDistLock(lockDir);

  assertSuccessful(result);
  assert.equal(result.stdout, 'locked');
});

function buildFixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-build-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, value) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, value);
  };
  const copy = file => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    copyFileSync(path.join(repoRoot, file), path.join(root, file));
  };
  for (const file of ['sdk-dist-lock', 'workspace-surfaces', 'command-runner', 'build-output-publisher']) {
    copy(`scripts/lib/${file}.mjs`);
  }
  const lockDir = path.join(root, 'lock');
  const env = sdkDistLockEnv(lockDir);
  delete env.NIMI_WORKSPACE_SURFACES_PREPARED;
  delete env.NIMI_SDK_DIST_PREPARED;
  return { root, write, copy, lockDir, env };
}

test('root and adapter builds prepare each shared package once and keep one lock through consumers', t => {
  const { root, write, copy, lockDir, env } = buildFixture(t);
  copy('scripts/with-workspace-surfaces.mjs');
  const { name, scripts } = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  write('package.json', JSON.stringify({ name, private: true, scripts }));
  write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n  - sdks/typescript/adapters/*\nverifyDepsBeforeRun: false\n');
  const surfaces = ['sdk', 'kit', 'app-shell'];
  const consumers = ['install-gateway', 'desktop', 'web', 'lab'];
  const adapter = 'sdk-adapter-vercel-ai';
  const log = path.join(root, 'builds.log');
  const record = `
    import { readFileSync, appendFileSync } from 'node:fs';
    const env = process.env;
    const owner = JSON.parse(readFileSync(env.NIMI_SDK_DIST_LOCK_DIR + '/owner.json'));
    if (!owner.token || owner.token !== env.NIMI_SDK_DIST_LOCK_TOKEN) throw Error('missing build lock');
    const name = JSON.parse(readFileSync('package.json')).name.split('/').at(-1);
    appendFileSync(env.BUILD_LOG, JSON.stringify({ name, token: owner.token, prepared: env.NIMI_WORKSPACE_SURFACES_PREPARED }) + '\\n');
  `;
  for (const pkg of [...surfaces, ...consumers]) {
    write(`packages/${pkg}/package.json`, JSON.stringify({ name: '@nimiplatform/' + pkg, scripts: { build: 'node record.mjs' } }));
    write(`packages/${pkg}/record.mjs`, record);
  }
  // Exercise the adapter's actual nested workspace runner, stopping at its compiler boundary.
  copy('sdks/typescript/adapters/vercel-ai/package.json');
  write('scripts/build-typescript-package.mjs', record);
  for (const [args, expected] of [
    [['run', 'build'], consumers],
    [['run', 'build:all'], [...consumers, adapter]],
    [['--filter', '@nimiplatform/' + adapter, 'build'], [adapter]],
  ]) {
    writeFileSync(log, '');
    assertSuccessful(spawnSyncCommand('pnpm', args, {
      cwd: root, env: { ...env, BUILD_LOG: log, COREPACK_ENABLE_NETWORK: '0' }, encoding: 'utf8',
    }));
    const events = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(events.slice(0, 3).map(row => row.name), surfaces);
    assert.deepEqual(events.slice(3).map(row => row.name).sort(), [...expected].sort());
    assert.ok(events.slice(3).every(row => row.prepared === '1'));
    assert.equal(new Set(events.map(row => row.token)).size, 1);
    assert.equal(existsSync(lockDir), false);
  }
});

test('App Shell validates staged files before replacing the last usable build', async t => {
  const { root, write, copy, lockDir, env } = buildFixture(t);
  const pkg = 'packages/app-shell';
  const cwd = path.join(root, pkg);
  copy(`${pkg}/scripts/build.mjs`);
  copy(`${pkg}/package.json`);
  symlinkSync(path.join(repoRoot, pkg, 'node_modules'), path.join(cwd, 'node_modules'), 'junction');
  write('kit/scripts/embedded-agent-center-css.mjs', 'export const embeddedAgentCenterCss = () => "";');
  write(`${pkg}/tsconfig.build.json`, JSON.stringify({
    compilerOptions: { rootDir: 'src', target: 'ES2022', module: 'ESNext', declaration: true, types: [] },
    include: ['src/**/*.ts'],
  }));
  for (const entry of ['runtime', 'mobile', 'core/renderer-bridge', 'browser/shell-entry', 'browser/preload-entry']) {
    write(`${pkg}/src/${entry}.ts`, 'export const ready = true;');
  }
  write(`${pkg}/scripts/agent-center-entry.mjs`, 'export const mount = () => {};');
  const build = () => spawnSync(process.execPath, ['scripts/build.mjs'], { cwd, env, encoding: 'utf8' });
  write(`${pkg}/src/index.ts`, 'export const value = "working";');
  assertSuccessful(build());
  const manifest = readFileSync(path.join(cwd, 'dist/browser/manifest.json'), 'utf8');
  write(`${pkg}/src/index.ts`, `export const value = "${'x'.repeat(2100)}";`);
  const failure = build();
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /exceeded 2 KB budget/);
  assert.equal((await import(pathToFileURL(path.join(cwd, 'dist/index.js')).href)).value, 'working');
  assert.equal(readFileSync(path.join(cwd, 'dist/browser/manifest.json'), 'utf8'), manifest);
  assert.ok(!readdirSync(cwd).some(name => name.startsWith('.dist.')));
  assert.equal(existsSync(lockDir), false);
});

test('SDK dist lock immediately reclaims a fresh lock owned by a dead process', () => {
  const lockDir = mkdtempSync(path.join(os.tmpdir(), 'nimi-sdk-dist-dead-owner-'));
  const exitedChild = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  assert.equal(exitedChild.status, 0);
  assert.ok(Number.isInteger(exitedChild.pid));
  writeFileSync(
    path.join(lockDir, 'owner.json'),
    `${JSON.stringify({ token: 'dead-owner', label: 'dead owner', pid: exitedChild.pid })}\n`,
  );

  try {
    const result = runSdkDistLock(lockDir);
    assertSuccessful(result);
    assert.equal(result.stdout, 'locked');
    assert.equal(existsSync(lockDir), false);
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
});

test('SDK dist lock preserves a fresh lock without an owner', () => {
  const lockDir = mkdtempSync(path.join(os.tmpdir(), 'nimi-sdk-dist-no-owner-'));
  try {
    const result = runSdkDistLock(lockDir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /timed out waiting for SDK dist lock/);
    assert.equal(existsSync(lockDir), true);
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
});

test('SDK dist lock preserves a lock owned by a live process', () => {
  const lockDir = mkdtempSync(path.join(os.tmpdir(), 'nimi-sdk-dist-live-owner-'));
  writeFileSync(
    path.join(lockDir, 'owner.json'),
    `${JSON.stringify({ token: 'live-owner', label: 'live owner', pid: process.pid })}\n`,
  );

  try {
    const result = runSdkDistLock(lockDir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /timed out waiting for SDK dist lock/);
    assert.equal(existsSync(lockDir), true);
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
});

test('TypeScript package build runner does not use deprecated shell args on Windows', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'nimi-package-build-runner-'));
  try {
    mkdirSync(path.join(tempRoot, 'src'));
    mkdirSync(path.join(tempRoot, 'dist'));
    writeFileSync(path.join(tempRoot, 'src', 'index.ts'), 'export const value = 1;\n');
    writeFileSync(path.join(tempRoot, 'dist', 'stale.js'), 'export const stale = true;\n');
    writeFileSync(
      path.join(tempRoot, 'tsconfig.json'),
      `${JSON.stringify({
        compilerOptions: {
          declaration: true,
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          outDir: 'dist',
          rootDir: 'src',
          target: 'ES2022',
        },
        include: ['src/**/*.ts'],
      }, null, 2)}\n`,
    );

    const result = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, 'scripts/build-typescript-package.mjs'),
        '--tsconfig',
        'tsconfig.json',
        '--out-dir',
        'dist',
        '--tsc-cwd',
        sdkRoot,
      ],
      {
        cwd: tempRoot,
        env: envWithThrowDeprecation(),
        encoding: 'utf8',
        stdio: 'pipe',
      },
    );

    assertSuccessful(result);
    assert.match(result.stdout, /\[build-typescript-package\] built dist/);
    assert.equal(existsSync(path.join(tempRoot, 'dist', 'index.js')), true);
    assert.equal(existsSync(path.join(tempRoot, 'dist', 'stale.js')), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('TypeScript package build runner publishes while a consumer holds the output directory', async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'nimi-package-build-runner-live-consumer-'));
  const distRoot = path.join(tempRoot, 'dist');
  let consumer;
  try {
    mkdirSync(path.join(tempRoot, 'src'));
    mkdirSync(distRoot);
    writeFileSync(path.join(tempRoot, 'src', 'index.ts'), 'export const value = 2;\n');
    writeFileSync(path.join(distRoot, 'stale.js'), 'export const stale = true;\n');
    writeFileSync(
      path.join(tempRoot, 'tsconfig.json'),
      `${JSON.stringify({
        compilerOptions: {
          declaration: true,
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          outDir: 'dist',
          rootDir: 'src',
          target: 'ES2022',
        },
        include: ['src/**/*.ts'],
      }, null, 2)}\n`,
    );

    consumer = spawn(
      process.execPath,
      ['-e', 'process.stdout.write("ready\\n"); setInterval(() => {}, 1000)'],
      { cwd: distRoot, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    await waitForOutput(consumer.stdout, 'ready');

    const result = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, 'scripts/build-typescript-package.mjs'),
        '--tsconfig',
        'tsconfig.json',
        '--out-dir',
        'dist',
        '--tsc-cwd',
        sdkRoot,
      ],
      {
        cwd: tempRoot,
        env: envWithThrowDeprecation(),
        encoding: 'utf8',
        stdio: 'pipe',
      },
    );

    assertSuccessful(result);
    assert.equal(existsSync(path.join(distRoot, 'index.js')), true);
    assert.equal(existsSync(path.join(distRoot, 'stale.js')), false);
  } finally {
    if (consumer && consumer.exitCode === null) {
      const exited = new Promise((resolve) => consumer.once('exit', resolve));
      consumer.kill();
      await exited;
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('TypeScript package build runner preserves the previous output when compilation fails', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'nimi-package-build-runner-failure-'));
  try {
    mkdirSync(path.join(tempRoot, 'src'));
    mkdirSync(path.join(tempRoot, 'dist'));
    writeFileSync(path.join(tempRoot, 'src', 'index.ts'), 'export const value: string = 1;\n');
    writeFileSync(path.join(tempRoot, 'dist', 'index.js'), 'export const value = "last-success";\n');
    writeFileSync(
      path.join(tempRoot, 'tsconfig.json'),
      `${JSON.stringify({
        compilerOptions: {
          declaration: true,
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          outDir: 'dist',
          rootDir: 'src',
          target: 'ES2022',
        },
        include: ['src/**/*.ts'],
      }, null, 2)}\n`,
    );

    const result = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, 'scripts/build-typescript-package.mjs'),
        '--tsconfig',
        'tsconfig.json',
        '--out-dir',
        'dist',
        '--tsc-cwd',
        sdkRoot,
      ],
      {
        cwd: tempRoot,
        env: envWithThrowDeprecation(),
        encoding: 'utf8',
        stdio: 'pipe',
      },
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /tsc failed for/);
    assert.equal(
      readFileSync(path.join(tempRoot, 'dist', 'index.js'), 'utf8'),
      'export const value = "last-success";\n',
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
