import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildMacOSProductUpdater,
  macOSUpdaterDeploymentTarget,
} from '../build-macos-product-updater.mjs';
import {
  MACOS_MINIMUM_OS_VERSION,
  macOSReleaseCompileEnvironment,
  macOSReleaseGoCompileEnvironment,
  parseMacOSMachOMinOS,
  verifyMacOSMachOMinOS,
} from '../lib/macos-release-process.mjs';

test('macOSReleaseCompileEnvironment pins MACOSX_DEPLOYMENT_TARGET to 26.0 and controls Team ID', () => {
  const layoutEnv = macOSReleaseCompileEnvironment({
    baseEnv: {
      PATH: '/usr/bin:/bin',
      MACOSX_DEPLOYMENT_TARGET: '27.2',
      NIMI_MACOS_TEAM_ID: 'STALE12345',
    },
  });
  assert.equal(layoutEnv.MACOSX_DEPLOYMENT_TARGET, '26.0');
  assert.equal(layoutEnv.MACOSX_DEPLOYMENT_TARGET, MACOS_MINIMUM_OS_VERSION);
  assert.equal('NIMI_MACOS_TEAM_ID' in layoutEnv, false);

  const productionEnv = macOSReleaseCompileEnvironment({
    release: { teamId: 'RMZJPQQR3X' },
    baseEnv: { PATH: '/usr/bin:/bin' },
  });
  assert.equal(productionEnv.MACOSX_DEPLOYMENT_TARGET, '26.0');
  assert.equal(productionEnv.NIMI_MACOS_TEAM_ID, 'RMZJPQQR3X');

  for (const invalid of ['', '26', 'latest', '26.0-beta']) {
    assert.throws(
      () => macOSReleaseCompileEnvironment({ minimumMacOSVersion: invalid }),
      /macOS deployment target is invalid/u,
    );
  }
});

test('macOSReleaseGoCompileEnvironment sets CGo min-version flags and replaces stale host targets', () => {
  const freshEnv = macOSReleaseGoCompileEnvironment({
    baseEnv: { PATH: '/usr/bin:/bin' },
  });
  assert.equal(freshEnv.MACOSX_DEPLOYMENT_TARGET, '26.0');
  assert.equal(freshEnv.GOOS, 'darwin');
  assert.equal(freshEnv.GOARCH, 'arm64');
  assert.equal(freshEnv.CGO_ENABLED, '1');
  assert.equal(freshEnv.CGO_CFLAGS, '-O2 -g -mmacosx-version-min=26.0');
  assert.equal(freshEnv.CGO_CXXFLAGS, '-O2 -g -mmacosx-version-min=26.0');
  assert.equal(freshEnv.CGO_LDFLAGS, '-O2 -g -mmacosx-version-min=26.0');

  const overrideEnv = macOSReleaseGoCompileEnvironment({
    baseEnv: {
      MACOSX_DEPLOYMENT_TARGET: '27.2',
      CGO_CFLAGS: '-Wall -mmacosx-version-min=13.0 -mmacos-version-min=27.2 -O1',
      CGO_CXXFLAGS: '-mmacos-version-min=27.2',
      CGO_LDFLAGS: '-mmacosx-version-min=27.2',
    },
  });
  assert.equal(overrideEnv.CGO_CFLAGS, '-Wall -O1 -mmacosx-version-min=26.0');
  assert.equal(overrideEnv.CGO_CXXFLAGS, '-O2 -g -mmacosx-version-min=26.0');
  assert.equal(overrideEnv.CGO_LDFLAGS, '-O2 -g -mmacosx-version-min=26.0');
});

test('parseMacOSMachOMinOS and verifyMacOSMachOMinOS enforce minimum OS ceilings and exact matches', () => {
  const buildVersion26 = `
Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos 26.0
      sdk 27.2
   ntools 1
`;
  const buildVersion261 = `
Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos 26.1
      sdk 27.2
   ntools 1
`;
  const buildVersion27 = `
Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform MACOS
    minos 27.2
      sdk 27.2
   ntools 1
`;
  const legacyVersion14 = `
Load command 8
      cmd LC_VERSION_MIN_MACOSX
  cmdsize 16
  version 14.0
      sdk 14.5
`;
  const fatMachOOutput = `
/tmp/universal (architecture x86_64):
${buildVersion26}
/tmp/universal (architecture arm64):
${buildVersion27}
`;

  assert.equal(parseMacOSMachOMinOS(buildVersion26), '26.0');
  assert.equal(parseMacOSMachOMinOS(buildVersion261), '26.1');
  assert.equal(parseMacOSMachOMinOS(buildVersion27), '27.2');
  assert.equal(parseMacOSMachOMinOS(legacyVersion14), '14.0');
  assert.throws(() => parseMacOSMachOMinOS('no load commands'), /missing or ambiguous/u);
  assert.throws(() => parseMacOSMachOMinOS(fatMachOOutput), /missing or ambiguous/u);

  const observedCalls = [];
  const mockOtool = (stdout) => (command, args) => {
    observedCalls.push({ command, args });
    return { stdout, stderr: '' };
  };
  assert.equal(verifyMacOSMachOMinOS('/tmp/nimi-runtime', '26.0', { exact: true, runCommand: mockOtool(buildVersion26) }), '26.0');
  assert.deepEqual(observedCalls, [{ command: '/usr/bin/otool', args: ['-arch', 'all', '-l', '/tmp/nimi-runtime'] }]);
  assert.equal(verifyMacOSMachOMinOS('/tmp/libort.dylib', '26.0', { exact: false, runCommand: mockOtool(legacyVersion14) }), '14.0');
  assert.throws(
    () => verifyMacOSMachOMinOS('/tmp/nimi-runtime', '26.0', { exact: false, runCommand: mockOtool(buildVersion261) }),
    /minos 26\.1 does not satisfy maximum 26\.0/u,
  );
  assert.throws(
    () => verifyMacOSMachOMinOS('/tmp/nimi-runtime', '26.0', { exact: false, runCommand: mockOtool(buildVersion27) }),
    /minos 27\.2 does not satisfy maximum 26\.0/u,
  );
  assert.throws(
    () => verifyMacOSMachOMinOS('/tmp/universal', '26.0', { exact: false, runCommand: mockOtool(fatMachOOutput) }),
    /missing or ambiguous/u,
  );
  assert.throws(
    () => verifyMacOSMachOMinOS('/tmp/nimi-runtime', '26.0', { exact: true, runCommand: mockOtool(legacyVersion14) }),
    /minos 14\.0 does not satisfy exact 26\.0/u,
  );
});

test('macOSUpdaterDeploymentTarget resolves explicit, env, and standalone defaults', () => {
  assert.equal(macOSUpdaterDeploymentTarget('26.0', { MACOSX_DEPLOYMENT_TARGET: '27.2' }), '26.0');
  assert.equal(macOSUpdaterDeploymentTarget(undefined, { MACOSX_DEPLOYMENT_TARGET: '26.0' }), '26.0');
  assert.equal(macOSUpdaterDeploymentTarget(undefined, {}), '13.0');
  assert.throws(() => macOSUpdaterDeploymentTarget('', {}), /deployment target is invalid/u);
  assert.throws(() => macOSUpdaterDeploymentTarget(undefined, { MACOSX_DEPLOYMENT_TARGET: 'bad' }), /deployment target is invalid/u);
});

test(
  'buildMacOSProductUpdater produces Mach-O minos 26.0 under release compile environment',
  { skip: process.platform !== 'darwin' || process.arch !== 'arm64' },
  async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-updater-minos-'));
    try {
      const binary = await buildMacOSProductUpdater(
        tmpRoot,
        'https://realm.nimi.ai',
        {
          deploymentTarget: MACOS_MINIMUM_OS_VERSION,
          env: macOSReleaseCompileEnvironment(),
        },
      );
      assert.equal(verifyMacOSMachOMinOS(binary, MACOS_MINIMUM_OS_VERSION, { exact: true }), '26.0');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  },
);
