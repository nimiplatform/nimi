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
  assertRuntimeOfflineRepair,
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
  localAgentChatRepairHelperMatchesCandidate: true,
  localAgentChatRepairHelperSignatureStatus: 'Valid',
  signerCertificateSha256: 'cd'.repeat(32),
  localAgentChatRepairHelperSignerCertificateSha256: 'cd'.repeat(32),
  signatureStatus: 'Valid',
  runtimeCandidateId: 'runtime-0123456789abcdef0123456789abcdef',
  runtimeBinarySha256: 'ab'.repeat(32),
  deploymentProfile: 'local-development',
  realmOrigin: 'http://127.0.0.1:3002',
  offlineRepair: {
    status: 'no-change',
    skipReason: null,
    duplicateGroups: 0,
    reactivatedAnchors: 0,
    rewrittenAnchorRefs: 0,
    rewrittenTargetRefs: 0,
    removedLegacyIdentityFields: 0,
    originalVersion: 176,
    repairedVersion: 176,
    backupPath: null,
  },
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

test('current Windows service update runs signed offline repair, installs, and checks the resulting service', async () => {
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
    offlineRepair: healthyStatus.offlineRepair,
  });
});

test('post-update status fails closed on signature, build record, or candidate mismatch', () => {
  assertRuntimeServiceInstalled(healthyStatus);
  assertRuntimeServiceHealthy(healthyStatus);
  assertRuntimeServiceDeploymentProfile(healthyStatus);
  assertRuntimeOfflineRepair(healthyStatus.offlineRepair);
  // The fixed repair tool reports current v2 conversation row storage as
  // not applicable; that current format must not block install or update.
  assertRuntimeOfflineRepair({
    ...healthyStatus.offlineRepair,
    status: 'not-applicable',
    skipReason: 'conversation_row_storage',
    backupPath: null,
  });
  assertRuntimeOfflineRepair({
    ...healthyStatus.offlineRepair,
    status: 'applied',
    rewrittenAnchorRefs: 1,
    originalVersion: 176,
    repairedVersion: 177,
    backupPath: 'D:\\NimiRuntime\\runtime.sqlite.pre-local-agent-chat-repair.sqlite',
  });
  for (const status of [
    { ...healthyStatus, signatureStatus: 'UnknownError' },
    { ...healthyStatus, runtimeBuildRecordMatchesCandidate: false },
    { ...healthyStatus, localAgentChatRepairHelperMatchesCandidate: false },
    { ...healthyStatus, localAgentChatRepairHelperSignerCertificateSha256: 'ef'.repeat(32) },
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
  for (const repair of [
    undefined,
    { ...healthyStatus.offlineRepair, status: 'applied', backupPath: null },
    { ...healthyStatus.offlineRepair, status: 'not-applicable', skipReason: 'unknown' },
    { ...healthyStatus.offlineRepair, status: 'not-applicable', skipReason: 'conversation_row_storage', duplicateGroups: 1 },
    { ...healthyStatus.offlineRepair, status: 'not-applicable', skipReason: 'conversation_row_storage', backupPath: 'D:\\NimiRuntime\\runtime.sqlite.pre-local-agent-chat-repair.sqlite' },
  ]) {
    assert.throws(
      () => assertRuntimeOfflineRepair(repair),
      (error) => error.reasonCode === 'dev-runtime-offline-repair-invalid',
    );
  }
});
