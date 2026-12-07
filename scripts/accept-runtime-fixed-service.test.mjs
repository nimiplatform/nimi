import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  assertRuntimeServiceDeploymentProfile,
  assertRuntimeServiceHealthy,
  assertRuntimeServiceInstalled,
  parseDevRuntimeArguments,
  runDevRuntimeService,
} from './accept-runtime-fixed-service.mjs';

const healthyStatus = {
  status: 'present',
  serviceName: 'NimiRuntime',
  state: 'running',
  serviceAccountMatches: true,
  binaryPathMatches: true,
  serviceSidMatches: true,
  restrictedSid: true,
  desktopPipePresent: true,
  localAppPipePresent: true,
  runtimeBinaryMatchesCandidate: true,
  runtimeBuildRecordMatchesCandidate: true,
  signerCertificateSha256: 'cd'.repeat(32),
  signatureStatus: 'Valid',
  runtimeCandidateId: 'runtime-0123456789abcdef0123456789abcdef',
  runtimeBinarySha256: 'ab'.repeat(32),
  deploymentProfile: 'local-development',
  realmOrigin: 'http://127.0.0.1:3002',
};

test('missing fixed service fails before any build or install mutation', async () => {
  const calls = [];
  await assert.rejects(
    runDevRuntimeService({
      platform: 'win32',
      queryInstalled: async () => ({ status: 'absent' }),
      buildRuntime: async () => calls.push('build-runtime'),
      buildInstaller: async () => calls.push('build-installer'),
      install: async () => calls.push('install'),
    }),
    (error) => error.reasonCode === 'dev-runtime-service-not-installed'
      && error.actionHint === 'run_the_windows_runtime_service_installer_from_an_elevated_terminal',
  );
  assert.deepEqual(calls, []);
});

test('accept:runtime:fixed-service accepts no Windows update overrides', () => {
  assert.deepEqual(parseDevRuntimeArguments([]), {});
  for (const args of [
    ['--binary-only'],
    ['--development-data-root', 'D:/DataNimi'],
    ['--product-root', 'D:/DataNimi'],
  ]) {
    assert.throws(
      () => parseDevRuntimeArguments(args),
      (error) => error.reasonCode === 'dev-runtime-argument-invalid'
        && error.actionHint === 'run_pnpm_accept_runtime_fixed_service_without_overrides',
    );
  }
});

test('current Windows service update installs and checks the resulting service', async () => {
  const calls = [];
  const result = await runDevRuntimeService({
    platform: 'win32',
    queryInstalled: async () => ({ status: 'present' }),
    buildRuntime: async () => calls.push('build-runtime'),
    buildInstaller: async () => calls.push('build-installer'),
    install: async () => {
      calls.push('install');
      return healthyStatus;
    },
    queryStatus: async () => {
      calls.push('status');
      return healthyStatus;
    },
  });
  assert.deepEqual(calls, ['build-runtime', 'build-installer', 'install', 'status']);
  assert.deepEqual(result, {
    status: 'updated',
    serviceName: 'NimiRuntime',
    state: 'running',
    runtimeCandidateId: healthyStatus.runtimeCandidateId,
    runtimeBinarySha256: healthyStatus.runtimeBinarySha256,
    signatureStatus: 'Valid',
    deploymentProfile: healthyStatus.deploymentProfile,
    realmOrigin: healthyStatus.realmOrigin,
  });
});

test('post-update status fails closed on signature, build record, or candidate mismatch', () => {
  assertRuntimeServiceInstalled(healthyStatus);
  assertRuntimeServiceHealthy(healthyStatus);
  assertRuntimeServiceDeploymentProfile(healthyStatus);
  for (const status of [
    { ...healthyStatus, signatureStatus: 'UnknownError' },
    { ...healthyStatus, runtimeBuildRecordMatchesCandidate: false },
    { ...healthyStatus, runtimeCandidateId: 'invalid' },
  ]) {
    assert.throws(
      () => assertRuntimeServiceHealthy(status),
      (error) => error.reasonCode === 'dev-runtime-service-update-unhealthy',
    );
  }
  assert.throws(
    () => assertRuntimeServiceDeploymentProfile({
      ...healthyStatus,
      deploymentProfile: 'production',
      realmOrigin: 'https://realm.nimi.ai',
    }),
    (error) => error.reasonCode === 'dev-runtime-deployment-profile-mismatch',
  );
});
