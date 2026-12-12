import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveKitNativeDependencies } from './build-component-package.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const semver = createRequire(path.join(repoRoot, 'app-tools', 'package.json'))('semver');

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
