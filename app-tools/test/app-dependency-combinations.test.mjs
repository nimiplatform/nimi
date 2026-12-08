import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appToolsDeclaration,
  assertCompatibleLockedDependencies,
  defaultMainlineDependencies,
  resolveDependencyCombination,
  validateAppScaffoldNpmRegistryVersion,
} from '../lib/app-dependency-combinations.mjs';

const mainline = {
  sdkVersion: '^0.24.0-rc.20',
  appShellVersion: '^0.24.0-rc.32',
  kitVersion: '^0.24.0-rc.32',
};

const app = (deps) => ({ dependencies: deps });

test('single mainline contract resolves default mainline for web/managed-web (without Kit) and native (with Kit)', () => {
  assert.deepEqual(defaultMainlineDependencies(mainline), {
    sdkVersion: '^0.24.0-rc.20',
    appShellVersion: '^0.24.0-rc.32',
    source: 'mainline',
  });
  assert.deepEqual(defaultMainlineDependencies(mainline, { includeKit: true }), {
    sdkVersion: '^0.24.0-rc.20',
    appShellVersion: '^0.24.0-rc.32',
    kitVersion: '^0.24.0-rc.32',
    source: 'mainline',
  });

  assert.deepEqual(resolveDependencyCombination({}, mainline), {
    sdkVersion: '^0.24.0-rc.20',
    appShellVersion: '^0.24.0-rc.32',
    source: 'mainline',
  });
  assert.deepEqual(resolveDependencyCombination({}, mainline, { requireKit: true }), {
    sdkVersion: '^0.24.0-rc.20',
    appShellVersion: '^0.24.0-rc.32',
    kitVersion: '^0.24.0-rc.32',
    source: 'mainline',
  });
});

test('accepts exact pins or narrower ranges within the single mainline contract', () => {
  assert.deepEqual(
    resolveDependencyCombination(
      app({ '@nimiplatform/sdk': '0.24.0-rc.20', '@nimiplatform/app-shell': '0.24.0-rc.32' }),
      mainline,
    ),
    {
      sdkVersion: '0.24.0-rc.20',
      appShellVersion: '0.24.0-rc.32',
      source: 'mainline',
    },
  );
  assert.deepEqual(
    resolveDependencyCombination(
      app({
        '@nimiplatform/sdk': '^0.24.0-rc.21',
        '@nimiplatform/app-shell': '^0.24.0-rc.33',
        '@nimiplatform/kit': '0.24.0-rc.32',
      }),
      mainline,
      { requireKit: true },
    ),
    {
      sdkVersion: '^0.24.0-rc.21',
      appShellVersion: '^0.24.0-rc.33',
      kitVersion: '0.24.0-rc.32',
      source: 'mainline',
    },
  );
});

test('rejects retired historical RC pairs, disjunctive ranges, strict > comparators, and mismatched mainline deps', () => {
  for (const deps of [
    { '@nimiplatform/sdk': '^0.24.0-rc.19', '@nimiplatform/app-shell': '^0.24.0-rc.32' },
    { '@nimiplatform/sdk': '^0.24.0-rc.20', '@nimiplatform/app-shell': '^0.24.0-rc.31' },
    { '@nimiplatform/sdk': '^0.24.0-rc.20', '@nimiplatform/app-shell': '^0.24.0-rc.32', '@nimiplatform/kit': '^0.24.0-rc.31' },
    { '@nimiplatform/sdk': '^0.22.0', '@nimiplatform/app-shell': '^0.24.0-rc.32' },
    { '@nimiplatform/sdk': '0.24.0-rc.19 || 0.24.0-rc.20', '@nimiplatform/app-shell': '^0.24.0-rc.32' },
    { '@nimiplatform/sdk': '>0.24.0-rc.20 <0.25.0-0', '@nimiplatform/app-shell': '^0.24.0-rc.32' },
    { '@nimiplatform/sdk': '*', '@nimiplatform/app-shell': '^0.24.0-rc.32' },
    { '@nimiplatform/sdk': 'latest', '@nimiplatform/app-shell': '^0.24.0-rc.32' },
  ]) {
    assert.throws(
      () => resolveDependencyCombination(app(deps), mainline),
      /single mainline contract/u,
      `expected rejection for ${JSON.stringify(deps)}`,
    );
  }
});

test('assertCompatibleLockedDependencies enforces mainline floors on locked versions', () => {
  assert.deepEqual(
    assertCompatibleLockedDependencies(
      { sdk: '0.24.0-rc.20', appShell: '0.24.0-rc.32' },
      mainline,
    ),
    { sdkVersion: '0.24.0-rc.20', appShellVersion: '0.24.0-rc.32' },
  );
  assert.deepEqual(
    assertCompatibleLockedDependencies(
      { sdk: '0.24.0-rc.21', appShell: '0.24.0-rc.32', kit: '0.24.0-rc.32' },
      mainline,
      { requireKit: true },
    ),
    { sdkVersion: '0.24.0-rc.21', appShellVersion: '0.24.0-rc.32', kitVersion: '0.24.0-rc.32' },
  );

  assert.throws(
    () => assertCompatibleLockedDependencies({ sdk: '0.24.0-rc.19', appShell: '0.24.0-rc.32' }, mainline),
    /Unsupported locked @nimiplatform\/sdk/u,
  );
  assert.throws(
    () => assertCompatibleLockedDependencies({ sdk: '0.24.0-rc.20', appShell: '0.24.0-rc.31' }, mainline),
    /Unsupported locked @nimiplatform\/app-shell/u,
  );
  assert.throws(
    () => assertCompatibleLockedDependencies({ sdk: '0.24.0-rc.20', appShell: '0.24.0-rc.32' }, mainline, { requireKit: true }),
    /Missing locked @nimiplatform\/kit/u,
  );
  assert.throws(
    () => assertCompatibleLockedDependencies({ sdk: '0.24.0-rc.20', appShell: '0.24.0-rc.32', kit: '0.24.0-rc.31' }, mainline, { requireKit: true }),
    /Unsupported locked @nimiplatform\/kit/u,
  );
});

test('validateAppScaffoldNpmRegistryVersion and appToolsDeclaration enforce registry ranges and compatible tool patches', () => {
  assert.equal(validateAppScaffoldNpmRegistryVersion('^0.24.0-rc.32', '@nimiplatform/app-shell'), '^0.24.0-rc.32');
  for (const bad of ['file:../pkg.tgz', 'workspace:*', 'link:../sdk', 'latest', '*', 'https://example.com/a.tgz']) {
    assert.throws(() => validateAppScaffoldNpmRegistryVersion(bad, '@nimiplatform/sdk'), /npm registry semver/u);
  }
  assert.equal(appToolsDeclaration('^0.16.0-rc.37', '^0.16.0-rc.37'), '^0.16.0-rc.37');
  assert.equal(appToolsDeclaration('^0.16.0-rc.35', '^0.16.0-rc.37'), '^0.16.0-rc.35');
  assert.throws(() => appToolsDeclaration('^0.16.0-rc.99', '^0.16.0-rc.37'), /requires app-tools/u);
});
