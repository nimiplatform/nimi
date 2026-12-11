import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appToolsDeclaration,
  nimicodingDeclaration,
  resolveDependencyCombination,
  validateAppScaffoldNpmRegistryVersion,
} from '../lib/app-dependency-combinations.mjs';

const versions = {
  sdkVersion: '^0.24.0-rc.20',
  appShellVersion: '^0.24.0-rc.32',
  kitVersion: '^0.24.0-rc.32',
};

test('fills only missing carrier dependencies and preserves independent selections', () => {
  const { kitVersion, ...webDefaults } = versions;
  assert.deepEqual(resolveDependencyCombination({}, versions), webDefaults);
  assert.deepEqual(resolveDependencyCombination({}, versions, { requireKit: true }), versions);
  assert.deepEqual(resolveDependencyCombination({ dependencies: {
    '@nimiplatform/sdk': '^0.25.0 || ^1.0.0',
    '@nimiplatform/app-shell': '>=1.0.0 <2.0.0',
    '@nimiplatform/kit': '1.0.0',
  } }, versions), {
    sdkVersion: '^0.25.0 || ^1.0.0',
    appShellVersion: '>=1.0.0 <2.0.0',
    kitVersion: '1.0.0',
  });
});

test('nimi-coding declarations admit any published range with a supported version', () => {
  assert.equal(nimicodingDeclaration(undefined, '^0.7.1'), '^0.7.1');
  assert.equal(nimicodingDeclaration('^0.7.2', '^0.7.1'), '^0.7.2');
  assert.equal(nimicodingDeclaration('0.7.1', '^0.7.1'), '0.7.1');
  assert.throws(() => nimicodingDeclaration('~0.6.1', '^0.7.1'), /must allow a supported version/u);
  assert.throws(() => nimicodingDeclaration('file:../pkg.tgz', '^0.7.1'), /npm registry semver/u);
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
