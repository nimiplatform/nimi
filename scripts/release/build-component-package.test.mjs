import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveKitNativeDependencies, verifyPackedDependencies } from './build-component-package.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const semver = createRequire(path.join(repoRoot, 'app-tools', 'package.json'))('semver');

test('packed component manifests reject local references in each dependency section', () => {
  for (const [field, spec] of [
    ['dependencies', 'workspace:^'],
    ['optionalDependencies', 'file:../candidate.tgz'],
    ['peerDependencies', 'link:../sdk'],
    ['devDependencies', 'portal:./kit'],
    ['nimiScaffoldVersions', 'catalog:'],
    ['dependencies', '../sdk'],
    ['dependencies', '/tmp/sdk'],
    ['dependencies', 'C:\\temp\\kit.tgz'],
  ]) {
    assert.throws(
      () => verifyPackedDependencies({ name: '@nimiplatform/app-tools', [field]: { sdk: spec } }),
      (error) => error.message.includes(`local reference in ${field}.sdk`),
    );
  }
});

test('only App Shell must omit the devDependencies field entirely', () => {
  const shell = { name: '@nimiplatform/app-shell', dependencies: { '@nimiplatform/sdk': '^0.27.0' } };
  assert.doesNotThrow(() => verifyPackedDependencies(shell));
  for (const devDependencies of [{}, { typescript: '^6.0.3' }]) {
    assert.throws(() => verifyPackedDependencies({ ...shell, devDependencies }), /omit devDependencies/u);
  }
  const kit = {
    name: '@nimiplatform/kit',
    dependencies: { '@nimiplatform/sdk': '^0.27.0' },
    optionalDependencies: { '@nimiplatform/kit-protected-local-win32-x64': '0.27.0' },
    peerDependencies: { react: '^19.0.0' },
    devDependencies: { typescript: '^6.0.3' },
  };
  verifyPackedDependencies(kit);
  assert.deepEqual(kit.devDependencies, { typescript: '^6.0.3' });
});

test('resolveKitNativeDependencies pins native optionalDependencies to exact Kit version', () => {
  const version = '0.25.0-rc.4';
  const deps = resolveKitNativeDependencies(version, (relativePath) => {
    const platform = relativePath.includes('win32-x64') ? 'win32-x64' : 'darwin-arm64';
    return {
      name: `@nimiplatform/kit-protected-local-${platform}`,
      version,
    };
  });

  assert.deepEqual(deps, {
    '@nimiplatform/kit-protected-local-win32-x64': '0.25.0-rc.4',
    '@nimiplatform/kit-protected-local-darwin-arm64': '0.25.0-rc.4',
  });
  for (const pinned of Object.values(deps)) {
    assert.equal(pinned.startsWith('^'), false);
    assert.equal(semver.satisfies('0.25.0-rc.4', pinned), true);
    assert.equal(semver.satisfies('0.25.0-rc.5', pinned), false);
    assert.equal(semver.satisfies('0.25.0', pinned), false);
  }
});

test('resolveKitNativeDependencies rejects mismatched native package version or identity', () => {
  assert.throws(
    () => resolveKitNativeDependencies('0.25.0-rc.4', () => ({
      name: '@nimiplatform/kit-protected-local-win32-x64',
      version: '0.25.0-rc.3',
    })),
    /win32-x64 native package identity must match Kit/u,
  );
});
