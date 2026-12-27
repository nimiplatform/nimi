import type { NimiStandardShellErrorCode } from './errors.js';

export const NIMI_STANDARD_SHELL_CAPABILITY_IDS = [
  'runtime',
  'runtime-lifecycle',
  'runtime-defaults',
  'oauth',
  'desktop-open',
  'shell-ui',
  'diagnostics',
  'data',
  'storage',
  'config',
  'local-assets',
  'local-app',
  'ai-profile',
  'agent-center',
  'platform-projection',
  'file-dialog',
  'file-reveal',
  'export',
  'artifacts',
  'floating-window',
] as const;

export type NimiStandardShellCapabilityId = (typeof NIMI_STANDARD_SHELL_CAPABILITY_IDS)[number];

export type NimiStandardShellNegativeState =
  | NimiStandardShellErrorCode
  | 'process-replaced'
  | 'account-changed'
  | 'runtime-restarted'
  | 'revoked'
  | 'invalid-input'
  | 'session-invalid'
  | 'access-denied'
  | 'owner-authority-missing'
  | 'content-conflict'
  | 'realm-unavailable'
  | 'rate-limited'
  | 'upstream-failed'
  | 'contract-invalid'
  | 'request-too-large'
  | 'response-too-large'
  | 'already-exists'
  | 'object-too-large'
  | 'invalid-range'
  | 'invalid-cursor'
  | 'integrity-failure'
  | 'artifact-unavailable'
  | 'canceled'
  | 'timeout';

export interface NimiStandardShellOperation {
  id: string;
  command: string;
  negativeStates: readonly NimiStandardShellNegativeState[];
}

export interface NimiStandardShellCapability {
  id: NimiStandardShellCapabilityId;
  operations: readonly NimiStandardShellOperation[];
}

export const NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID = 'local-app-standard-shell-v1';

export interface NimiStandardShellCapabilitySet {
  readonly setId: string;
  readonly hostClass: string;
  readonly appPackageKind: string;
  readonly launchResolution: string;
  readonly authBinding: string;
  readonly authorityStatus: string;
  readonly allowedOperations: readonly string[];
  readonly plannedOperations: readonly string[];
  readonly plannedOperationsDisposition: string;
  readonly forbiddenOperations: readonly string[];
  readonly allowedCommands: readonly string[];
  readonly forbiddenCommands: readonly string[];
  readonly negativeTests: readonly string[];
  readonly sourceRule: string;
}

export const NIMI_STANDARD_SHELL_CAPABILITIES = [
  {
    id: 'runtime',
    operations: [
      { id: 'unary', command: 'nimi.shell.runtime.unary', negativeStates: ['capability-unavailable', 'external-daemon-required', 'runtime-permission-denied', 'runtime-unauthenticated', 'resource-exhausted', 'invalid-payload', 'host-internal-error'] },
      { id: 'streamOpen', command: 'nimi.shell.runtime.stream.open', negativeStates: ['capability-unavailable', 'external-daemon-required', 'runtime-permission-denied', 'runtime-unauthenticated', 'resource-exhausted', 'invalid-payload', 'host-internal-error'] },
      { id: 'streamClose', command: 'nimi.shell.runtime.stream.close', negativeStates: ['capability-unavailable', 'not-found', 'invalid-payload', 'host-internal-error'] },
    ],
  },
  {
    id: 'runtime-lifecycle',
    operations: [
      { id: 'status', command: 'nimi.shell.runtimeLifecycle.status', negativeStates: ['resource-exhausted', 'capability-unavailable', 'external-daemon-required', 'runtime-permission-denied', 'runtime-unauthenticated'] },
      { id: 'start', command: 'nimi.shell.runtimeLifecycle.start', negativeStates: ['resource-exhausted', 'external-daemon-required'] },
      { id: 'restart', command: 'nimi.shell.runtimeLifecycle.restart', negativeStates: ['resource-exhausted', 'external-daemon-required'] },
    ],
  },
  {
    id: 'runtime-defaults',
    operations: [
      { id: 'get', command: 'nimi.shell.runtimeDefaults.get', negativeStates: ['capability-unavailable', 'invalid-payload'] },
    ],
  },
  {
    id: 'oauth',
    operations: [
      { id: 'openExternalUrl', command: 'nimi.shell.oauth.openExternalUrl', negativeStates: ['capability-unavailable', 'forbidden-renderer-access', 'invalid-payload'] },
      { id: 'listenForCode', command: 'nimi.shell.oauth.listenForCode', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
    ],
  },
  {
    id: 'desktop-open',
    operations: [
      { id: 'openIntent', command: 'nimi.shell.desktopOpen.openIntent', negativeStates: ['capability-unavailable', 'forbidden-renderer-access', 'invalid-payload', 'host-internal-error'] },
    ],
  },
  {
    id: 'shell-ui',
    operations: [
      { id: 'confirmDialog', command: 'nimi.shell.ui.confirmDialog', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
      { id: 'startWindowDrag', command: 'nimi.shell.ui.startWindowDrag', negativeStates: ['capability-unavailable', 'host-internal-error'] },
      { id: 'focusMainWindow', command: 'nimi.shell.ui.focusMainWindow', negativeStates: ['capability-unavailable', 'host-internal-error'] },
      { id: 'chromeBind', command: 'nimi.shell.ui.chromeBind', negativeStates: ['capability-unavailable', 'invalid-payload', 'forbidden-renderer-access', 'session-invalid', 'host-internal-error'] },
      { id: 'chromeStateSet', command: 'nimi.shell.ui.chromeStateSet', negativeStates: ['capability-unavailable', 'invalid-payload', 'forbidden-renderer-access', 'session-invalid', 'host-internal-error'] },
      { id: 'chromeCommand', command: 'nimi.shell.ui.chromeCommand', negativeStates: ['capability-unavailable', 'invalid-payload', 'forbidden-renderer-access', 'session-invalid', 'host-internal-error'] },
      { id: 'chromeUnbind', command: 'nimi.shell.ui.chromeUnbind', negativeStates: ['capability-unavailable', 'invalid-payload', 'forbidden-renderer-access', 'session-invalid', 'host-internal-error'] },
      { id: 'hostLocaleGet', command: 'nimi.shell.ui.hostLocaleGet', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
    ],
  },
  {
    id: 'diagnostics',
    operations: [
      { id: 'rendererEntryProbe', command: 'nimi.shell.diagnostics.rendererEntryProbe', negativeStates: ['capability-unavailable', 'invalid-payload'] },
    ],
  },
  {
    id: 'data',
    operations: [
      { id: 'pathResolve', command: 'nimi.shell.data.pathResolve', negativeStates: ['capability-unavailable', 'invalid-path', 'invalid-payload'] },
    ],
  },
  {
    id: 'storage',
    operations: [
      { id: 'readJson', command: 'nimi.shell.storage.readJson', negativeStates: ['capability-unavailable', 'invalid-path', 'not-found', 'invalid-payload'] },
      { id: 'writeJson', command: 'nimi.shell.storage.writeJson', negativeStates: ['capability-unavailable', 'invalid-path', 'invalid-payload'] },
      { id: 'removeJson', command: 'nimi.shell.storage.removeJson', negativeStates: ['capability-unavailable', 'invalid-path', 'invalid-payload'] },
      { id: 'assetStat', command: 'nimi.shell.storage.assetStat', negativeStates: ['capability-unavailable', 'invalid-path', 'not-found', 'invalid-payload'] },
      { id: 'assetList', command: 'nimi.shell.storage.assetList', negativeStates: ['capability-unavailable', 'invalid-path', 'invalid-cursor', 'invalid-payload'] },
      { id: 'assetWriteOpen', command: 'nimi.shell.storage.assetWriteOpen', negativeStates: ['capability-unavailable', 'invalid-path', 'resource-exhausted', 'invalid-payload'] },
      { id: 'assetWriteChunk', command: 'nimi.shell.storage.assetWriteChunk', negativeStates: ['capability-unavailable', 'canceled', 'not-found', 'invalid-payload'] },
      { id: 'assetWriteCommit', command: 'nimi.shell.storage.assetWriteCommit', negativeStates: ['capability-unavailable', 'already-exists', 'object-too-large', 'resource-exhausted', 'integrity-failure', 'canceled', 'not-found'] },
      { id: 'assetWriteAbort', command: 'nimi.shell.storage.assetWriteAbort', negativeStates: ['capability-unavailable', 'invalid-payload'] },
      { id: 'assetReadOpen', command: 'nimi.shell.storage.assetReadOpen', negativeStates: ['capability-unavailable', 'invalid-path', 'invalid-range', 'not-found', 'integrity-failure', 'invalid-payload'] },
      { id: 'assetReadNext', command: 'nimi.shell.storage.assetReadNext', negativeStates: ['capability-unavailable', 'canceled', 'not-found', 'integrity-failure'] },
      { id: 'assetReadClose', command: 'nimi.shell.storage.assetReadClose', negativeStates: ['capability-unavailable', 'invalid-payload'] },
      { id: 'assetRemove', command: 'nimi.shell.storage.assetRemove', negativeStates: ['capability-unavailable', 'invalid-path', 'invalid-payload'] },
      { id: 'assetMove', command: 'nimi.shell.storage.assetMove', negativeStates: ['capability-unavailable', 'invalid-path', 'already-exists', 'not-found', 'invalid-payload'] },
      { id: 'assetReveal', command: 'nimi.shell.storage.assetReveal', negativeStates: ['capability-unavailable', 'invalid-path', 'not-found', 'integrity-failure', 'host-internal-error', 'invalid-payload'] },
      { id: 'assetAdopt', command: 'nimi.shell.storage.assetAdopt', negativeStates: ['capability-unavailable', 'invalid-path', 'already-exists', 'artifact-unavailable', 'resource-exhausted', 'canceled', 'invalid-payload'] },
      { id: 'assetMediaOpen', command: 'nimi.shell.storage.assetMediaOpen', negativeStates: ['capability-unavailable', 'forbidden-renderer-access', 'invalid-path', 'not-found', 'integrity-failure', 'invalid-payload'] },
      { id: 'assetMediaRevoke', command: 'nimi.shell.storage.assetMediaRevoke', negativeStates: ['capability-unavailable', 'forbidden-renderer-access', 'invalid-payload'] },
    ],
  },
  {
    id: 'config',
    operations: [
      { id: 'get', command: 'nimi.shell.config.get', negativeStates: ['capability-unavailable', 'not-found'] },
      { id: 'set', command: 'nimi.shell.config.set', negativeStates: ['external-daemon-required', 'capability-unavailable', 'invalid-payload'] },
    ],
  },
  {
    id: 'local-assets',
    operations: [
      { id: 'resolveUrl', command: 'nimi.shell.localAssets.resolveUrl', negativeStates: ['capability-unavailable', 'invalid-path', 'not-found'] },
    ],
  },
  {
    id: 'local-app',
    operations: [
      { id: 'sessionStatus', command: 'nimi.shell.localApp.sessionStatus', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'revoked'] },
      { id: 'aiConfigGet', command: 'nimi.shell.localApp.aiConfigGet', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'host-internal-error'] },
      { id: 'aiConfigOverwrite', command: 'nimi.shell.localApp.aiConfigOverwrite', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'aiConfigLocalOptions', command: 'nimi.shell.localApp.aiConfigLocalOptions', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'aiConfigSeedFromAccountDefault', command: 'nimi.shell.localApp.aiConfigSeedFromAccountDefault', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'aiConfigDeleteSlot', command: 'nimi.shell.localApp.aiConfigDeleteSlot', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'textTurnStream', command: 'nimi.shell.localApp.textTurnStream', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'upstream-failed', 'timeout', 'host-internal-error'] },
      { id: 'scenarioExecute', command: 'nimi.shell.localApp.scenarioExecute', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'canceled', 'timeout', 'upstream-failed', 'session-invalid', 'host-internal-error'] },
      { id: 'scenarioJobSubmit', command: 'nimi.shell.localApp.scenarioJobSubmit', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'scenarioJobGet', command: 'nimi.shell.localApp.scenarioJobGet', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'scenarioJobSubscribe', command: 'nimi.shell.localApp.scenarioJobSubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'scenarioJobCancel', command: 'nimi.shell.localApp.scenarioJobCancel', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'artifactRead', command: 'nimi.shell.localApp.artifactRead', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'resource-exhausted', 'host-internal-error'] },
      { id: 'artifactUpload', command: 'nimi.shell.localApp.artifactUpload', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'artifactUploadStream', command: 'nimi.shell.localApp.artifactUploadStream', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'voiceAssetsList', command: 'nimi.shell.localApp.voiceAssetsList', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'voiceAssetsDelete', command: 'nimi.shell.localApp.voiceAssetsDelete', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCoreList', command: 'nimi.shell.localApp.realmWorldCoreList', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCoreCreate', command: 'nimi.shell.localApp.realmWorldCoreCreate', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCreationEligibilityGet', command: 'nimi.shell.localApp.realmWorldCreationEligibilityGet', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCoreGet', command: 'nimi.shell.localApp.realmWorldCoreGet', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCoreReplace', command: 'nimi.shell.localApp.realmWorldCoreReplace', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCharacterList', command: 'nimi.shell.localApp.realmWorldCharacterList', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCharacterGet', command: 'nimi.shell.localApp.realmWorldCharacterGet', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCharacterCreate', command: 'nimi.shell.localApp.realmWorldCharacterCreate', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldCharacterReplace', command: 'nimi.shell.localApp.realmWorldCharacterReplace', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldEntityList', command: 'nimi.shell.localApp.realmWorldEntityList', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldEntityGet', command: 'nimi.shell.localApp.realmWorldEntityGet', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldEntityCreate', command: 'nimi.shell.localApp.realmWorldEntityCreate', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldRelationshipList', command: 'nimi.shell.localApp.realmWorldRelationshipList', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmWorldRelationshipGet', command: 'nimi.shell.localApp.realmWorldRelationshipGet', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-input', 'invalid-payload', 'session-invalid', 'access-denied', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmPersonaCharacterListOwned', command: 'nimi.shell.localApp.realmPersonaCharacterListOwned', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'invalid-input', 'session-invalid', 'access-denied', 'owner-authority-missing', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'response-too-large', 'host-internal-error'] },
      { id: 'realmPersonaCharacterGetOwned', command: 'nimi.shell.localApp.realmPersonaCharacterGetOwned', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'invalid-input', 'session-invalid', 'access-denied', 'owner-authority-missing', 'not-found', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'response-too-large', 'host-internal-error'] },
      { id: 'realmPersonaCharacterCreate', command: 'nimi.shell.localApp.realmPersonaCharacterCreate', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'invalid-input', 'session-invalid', 'access-denied', 'owner-authority-missing', 'not-found', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'host-internal-error'] },
      { id: 'realmPersonaCharacterReplace', command: 'nimi.shell.localApp.realmPersonaCharacterReplace', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'invalid-input', 'session-invalid', 'access-denied', 'owner-authority-missing', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large', 'host-internal-error'] },
      { id: 'realmPersonaCharacterDelete', command: 'nimi.shell.localApp.realmPersonaCharacterDelete', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'invalid-input', 'session-invalid', 'access-denied', 'owner-authority-missing', 'not-found', 'content-conflict', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'response-too-large', 'host-internal-error'] },
      { id: 'realmChatList', command: 'nimi.shell.localApp.realmChatList', negativeStates: ['protected-carrier-required', 'capability-unavailable', 'invalid-input', 'session-invalid', 'access-denied', 'owner-authority-missing', 'realm-unavailable', 'rate-limited', 'upstream-failed', 'contract-invalid', 'response-too-large', 'host-internal-error'] },
      { id: 'realmRealtimeOpen', command: 'nimi.shell.localApp.realmRealtimeOpen', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'resource-exhausted', 'host-internal-error'] },
      { id: 'realmRealtimeSubscribe', command: 'nimi.shell.localApp.realmRealtimeSubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'realmRealtimeAck', command: 'nimi.shell.localApp.realmRealtimeAck', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'realmRealtimeSubscriptionClose', command: 'nimi.shell.localApp.realmRealtimeSubscriptionClose', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'realmRealtimeChannelClose', command: 'nimi.shell.localApp.realmRealtimeChannelClose', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'agentIntroductionGet', command: 'nimi.shell.localApp.agentIntroductionGet', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'characterSourceList', command: 'nimi.shell.localApp.characterSourceList', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'characterSourceConnect', command: 'nimi.shell.localApp.characterSourceConnect', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'personaMediaStore', command: 'nimi.shell.localApp.personaMediaStore', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'personaMediaInspect', command: 'nimi.shell.localApp.personaMediaInspect', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'personaMediaAccess', command: 'nimi.shell.localApp.personaMediaAccess', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'content-conflict', 'host-internal-error'] },
      { id: 'personaReadiness', command: 'nimi.shell.localApp.personaReadiness', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentReferenceList', command: 'nimi.shell.localApp.agentReferenceList', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'runtime-permission-denied', 'resource-exhausted', 'host-internal-error'] },
      { id: 'agentWorkReferenceList', command: 'nimi.shell.localApp.agentWorkReferenceList', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentWorkStart', command: 'nimi.shell.localApp.agentWorkStart', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentWorkGet', command: 'nimi.shell.localApp.agentWorkGet', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentWorkStatus', command: 'nimi.shell.localApp.agentWorkStatus', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentWorkToolCallsList', command: 'nimi.shell.localApp.agentWorkToolCallsList', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentWorkToolResultSubmit', command: 'nimi.shell.localApp.agentWorkToolResultSubmit', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentWorkCancel', command: 'nimi.shell.localApp.agentWorkCancel', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentWorkSubscribe', command: 'nimi.shell.localApp.agentWorkSubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationListCatalog', command: 'nimi.shell.localApp.integrationListCatalog', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationListConnections', command: 'nimi.shell.localApp.integrationListConnections', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationInvoke', command: 'nimi.shell.localApp.integrationInvoke', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationGetCall', command: 'nimi.shell.localApp.integrationGetCall', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationListCalls', command: 'nimi.shell.localApp.integrationListCalls', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationCancelCall', command: 'nimi.shell.localApp.integrationCancelCall', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationRegisterProvider', command: 'nimi.shell.localApp.integrationRegisterProvider', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationUnregisterProvider', command: 'nimi.shell.localApp.integrationUnregisterProvider', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationPollProvider', command: 'nimi.shell.localApp.integrationPollProvider', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationCompleteProvider', command: 'nimi.shell.localApp.integrationCompleteProvider', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationGetManagement', command: 'nimi.shell.localApp.integrationGetManagement', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationPutConnection', command: 'nimi.shell.localApp.integrationPutConnection', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationRemoveConnection', command: 'nimi.shell.localApp.integrationRemoveConnection', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationSetPermission', command: 'nimi.shell.localApp.integrationSetPermission', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationStartConnectionSetup', command: 'nimi.shell.localApp.integrationStartConnectionSetup', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationGetConnectionSetup', command: 'nimi.shell.localApp.integrationGetConnectionSetup', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationSubmitConnectionSetup', command: 'nimi.shell.localApp.integrationSubmitConnectionSetup', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'integrationCancelConnectionSetup', command: 'nimi.shell.localApp.integrationCancelConnectionSetup', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'conversationOpen', command: 'nimi.shell.localApp.conversationOpen', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'conversationSendTurn', command: 'nimi.shell.localApp.conversationSendTurn', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'conversationAttachmentUpload', command: 'nimi.shell.localApp.conversationAttachmentUpload', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'conversationArtifactRead', command: 'nimi.shell.localApp.conversationArtifactRead', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'conversationVoiceTranscribe', command: 'nimi.shell.localApp.conversationVoiceTranscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'conversationVoiceRender', command: 'nimi.shell.localApp.conversationVoiceRender', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'conversationInterruptTurn', command: 'nimi.shell.localApp.conversationInterruptTurn', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'conversationSubscribe', command: 'nimi.shell.localApp.conversationSubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'conversationSnapshot', command: 'nimi.shell.localApp.conversationSnapshot', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'conversationMessageRead', command: 'nimi.shell.localApp.conversationMessageRead', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'displayRequest', command: 'nimi.shell.localApp.displayRequest', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'displayReceive', command: 'nimi.shell.localApp.displayReceive', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'embodimentSnapshot', command: 'nimi.shell.localApp.embodimentSnapshot', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'embodimentSubscribe', command: 'nimi.shell.localApp.embodimentSubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'aiRealtimeOpen', command: 'nimi.shell.localApp.aiRealtimeOpen', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'visualSessionOpen', command: 'nimi.shell.localApp.visualSessionOpen', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'visualSessionAppend', command: 'nimi.shell.localApp.visualSessionAppend', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'visualSessionInterrupt', command: 'nimi.shell.localApp.visualSessionInterrupt', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'visualSessionClose', command: 'nimi.shell.localApp.visualSessionClose', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'visualSessionEventsRead', command: 'nimi.shell.localApp.visualSessionEventsRead', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'videoSessionOpen', command: 'nimi.shell.localApp.videoSessionOpen', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'videoSessionSubmit', command: 'nimi.shell.localApp.videoSessionSubmit', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'videoSessionRead', command: 'nimi.shell.localApp.videoSessionRead', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'videoSessionClose', command: 'nimi.shell.localApp.videoSessionClose', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-unauthenticated', 'runtime-permission-denied', 'invalid-payload', 'host-internal-error'] },
      { id: 'aiRealtimeAppendInput', command: 'nimi.shell.localApp.aiRealtimeAppendInput', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'aiRealtimeSubmitOwnerControl', command: 'nimi.shell.localApp.aiRealtimeSubmitOwnerControl', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'aiRealtimeSubscribe', command: 'nimi.shell.localApp.aiRealtimeSubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'aiRealtimeInterruptOutput', command: 'nimi.shell.localApp.aiRealtimeInterruptOutput', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'aiRealtimeClose', command: 'nimi.shell.localApp.aiRealtimeClose', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'agentRealtimeOpen', command: 'nimi.shell.localApp.agentRealtimeOpen', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'agentRealtimeAppendInput', command: 'nimi.shell.localApp.agentRealtimeAppendInput', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'host-internal-error'] },
      { id: 'agentRealtimeSubscribe', command: 'nimi.shell.localApp.agentRealtimeSubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentRealtimeStatus', command: 'nimi.shell.localApp.agentRealtimeStatus', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'agentRealtimeInterruptOutput', command: 'nimi.shell.localApp.agentRealtimeInterruptOutput', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'agentRealtimeClose', command: 'nimi.shell.localApp.agentRealtimeClose', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'activityPut', command: 'nimi.shell.localApp.activityPut', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'content-conflict', 'not-found', 'object-too-large', 'invalid-cursor', 'host-internal-error'] },
      { id: 'activityList', command: 'nimi.shell.localApp.activityList', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'content-conflict', 'not-found', 'object-too-large', 'invalid-cursor', 'host-internal-error'] },
      { id: 'activitySubscribe', command: 'nimi.shell.localApp.activitySubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'invalid-cursor', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'activityMarkRead', command: 'nimi.shell.localApp.activityMarkRead', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'content-conflict', 'not-found', 'object-too-large', 'invalid-cursor', 'host-internal-error'] },
      { id: 'activityOpen', command: 'nimi.shell.localApp.activityOpen', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'content-conflict', 'not-found', 'object-too-large', 'invalid-cursor', 'host-internal-error'] },
      { id: 'activityOpenRequestsSubscribe', command: 'nimi.shell.localApp.activityOpenRequestsSubscribe', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'invalid-cursor', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'activityOpenRequestComplete', command: 'nimi.shell.localApp.activityOpenRequestComplete', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'content-conflict', 'not-found', 'object-too-large', 'invalid-cursor', 'host-internal-error'] },
      { id: 'sharedAgentAIConfigGet', command: 'nimi.shell.localApp.sharedAgentAIConfigGet', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'host-internal-error'] },
      { id: 'sharedAgentAIConfigOverwrite', command: 'nimi.shell.localApp.sharedAgentAIConfigOverwrite', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'sharedAgentAIConfigLocalOptions', command: 'nimi.shell.localApp.sharedAgentAIConfigLocalOptions', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentManagerSnapshot', command: 'nimi.shell.localApp.agentManagerSnapshot', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'not-found', 'host-internal-error'] },
      { id: 'agentLifeSpaceSnapshot', command: 'nimi.shell.localApp.agentLifeSpaceSnapshot', negativeStates: ['protected-carrier-required', 'runtime-permission-denied', 'runtime-service-unavailable', 'runtime-service-untrusted', 'session-invalid', 'account-changed', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentLifeSpaceUpdate', command: 'nimi.shell.localApp.agentLifeSpaceUpdate', negativeStates: ['protected-carrier-required', 'runtime-permission-denied', 'runtime-service-unavailable', 'runtime-service-untrusted', 'session-invalid', 'account-changed', 'invalid-payload', 'content-conflict', 'host-internal-error'] },
      { id: 'agentAutonomySnapshot', command: 'nimi.shell.localApp.agentAutonomySnapshot', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentUpdateAutonomy', command: 'nimi.shell.localApp.agentUpdateAutonomy', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'content-conflict', 'host-internal-error'] },
      { id: 'conversationFollowUpCancel', command: 'nimi.shell.localApp.conversationFollowUpCancel', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentUpdateConversationContext', command: 'nimi.shell.localApp.agentUpdateConversationContext', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'content-conflict', 'host-internal-error'] },
      { id: 'agentPresentationSnapshot', command: 'nimi.shell.localApp.agentPresentationSnapshot', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentPresentationReadAsset', command: 'nimi.shell.localApp.agentPresentationReadAsset', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'resource-exhausted', 'not-found', 'host-internal-error'] },
      { id: 'agentCommitPresentation', command: 'nimi.shell.localApp.agentCommitPresentation', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'content-conflict', 'resource-exhausted', 'host-internal-error'] },
      { id: 'agentMemoryInspect', command: 'nimi.shell.localApp.agentMemoryInspect', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentMemoryCorrect', command: 'nimi.shell.localApp.agentMemoryCorrect', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentMemoryForget', command: 'nimi.shell.localApp.agentMemoryForget', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentMemorySwitch', command: 'nimi.shell.localApp.agentMemorySwitch', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
      { id: 'agentMemoryDelete', command: 'nimi.shell.localApp.agentMemoryDelete', negativeStates: ['protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-unauthenticated', 'runtime-permission-denied', 'process-replaced', 'account-changed', 'runtime-restarted', 'invalid-payload', 'host-internal-error'] },
    ],
  },
  {
    id: 'ai-profile',
    operations: [
      { id: 'get', command: 'nimi.shell.aiProfile.get', negativeStates: ['capability-unavailable', 'not-found'] },
    ],
  },
  {
    id: 'agent-center',
    operations: [
      { id: 'avatarAssetImport', command: 'nimi.shell.agentCenter.avatarAssetImport', negativeStates: ['capability-unavailable', 'invalid-payload', 'invalid-path', 'resource-exhausted', 'forbidden-renderer-access', 'host-internal-error'] },
      { id: 'backgroundImport', command: 'nimi.shell.agentCenter.backgroundImport', negativeStates: ['capability-unavailable', 'invalid-payload', 'invalid-path', 'resource-exhausted', 'forbidden-renderer-access', 'host-internal-error'] },
      { id: 'resourcePackImport', command: 'nimi.shell.agentCenter.resourcePackImport', negativeStates: ['capability-unavailable', 'invalid-payload', 'invalid-path', 'resource-exhausted', 'forbidden-renderer-access', 'host-internal-error'] },
      { id: 'resourcePackOpenConversation', command: 'nimi.shell.agentCenter.resourcePackOpenConversation', negativeStates: ['capability-unavailable', 'invalid-payload', 'forbidden-renderer-access', 'host-internal-error'] },
    ],
  },
  {
    id: 'platform-projection',
    operations: [
      { id: 'get', command: 'nimi.shell.platformProjection.get', negativeStates: ['capability-unavailable', 'not-found'] },
    ],
  },
  {
    id: 'file-dialog',
    operations: [
      { id: 'open', command: 'nimi.shell.fileDialog.open', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
    ],
  },
  {
    id: 'file-reveal',
    operations: [
      { id: 'reveal', command: 'nimi.shell.fileReveal.reveal', negativeStates: ['capability-unavailable', 'invalid-path', 'not-found', 'host-internal-error'] },
    ],
  },
  {
    id: 'export',
    operations: [
      { id: 'saveFile', command: 'nimi.shell.export.saveFile', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
    ],
  },
  {
    id: 'artifacts',
    operations: [
      { id: 'write', command: 'nimi.shell.artifacts.write', negativeStates: ['capability-unavailable', 'invalid-path', 'invalid-payload', 'host-internal-error'] },
      { id: 'readRuntimeBytes', command: 'nimi.shell.artifacts.readRuntimeBytes', negativeStates: ['capability-unavailable', 'protected-carrier-required', 'runtime-service-unavailable', 'runtime-service-untrusted', 'runtime-service-error-unclassified', 'runtime-service-repair-required', 'runtime-permission-denied', 'not-found', 'resource-exhausted', 'invalid-payload'] },
    ],
  },
  {
    id: 'floating-window',
    operations: [
      { id: 'setBounds', command: 'nimi.shell.floatingWindow.setBounds', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
      { id: 'setIgnoreCursorEvents', command: 'nimi.shell.floatingWindow.setIgnoreCursorEvents', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
      { id: 'setAlwaysOnTop', command: 'nimi.shell.floatingWindow.setAlwaysOnTop', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
      { id: 'hide', command: 'nimi.shell.floatingWindow.hide', negativeStates: ['capability-unavailable', 'host-internal-error'] },
      { id: 'close', command: 'nimi.shell.floatingWindow.close', negativeStates: ['capability-unavailable', 'host-internal-error'] },
      { id: 'beginManualDrag', command: 'nimi.shell.floatingWindow.beginManualDrag', negativeStates: ['capability-unavailable', 'host-internal-error'] },
      { id: 'moveManualDrag', command: 'nimi.shell.floatingWindow.moveManualDrag', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
      { id: 'constrainToVisibleArea', command: 'nimi.shell.floatingWindow.constrainToVisibleArea', negativeStates: ['capability-unavailable', 'invalid-payload', 'host-internal-error'] },
    ],
  },
] as const satisfies readonly NimiStandardShellCapability[];

const LOCAL_APP_PLANNED_OPERATIONS = [
  'data.pathResolve',
  'config.get',
  'config.set',
  'local-assets.resolveUrl',
  'shell-ui.confirmDialog',
  'shell-ui.startWindowDrag',
  'shell-ui.focusMainWindow',
] as const;

const LOCAL_APP_ALLOWED_OPERATIONS = [
  'local-app.sessionStatus',
  'local-app.aiConfigGet',
  'local-app.aiConfigOverwrite',
  'local-app.aiConfigLocalOptions',
  'local-app.aiConfigSeedFromAccountDefault',
  'local-app.aiConfigDeleteSlot',
  'local-app.textTurnStream',
  'local-app.scenarioExecute',
  'local-app.scenarioJobSubmit',
  'local-app.scenarioJobGet',
  'local-app.scenarioJobSubscribe',
  'local-app.scenarioJobCancel',
  'local-app.artifactRead',
  'local-app.artifactUpload',
  'local-app.artifactUploadStream',
  'local-app.voiceAssetsList',
  'local-app.voiceAssetsDelete',
  'local-app.agentIntroductionGet',
  'local-app.characterSourceList',
  'local-app.characterSourceConnect',
  'local-app.personaMediaStore',
  'local-app.personaMediaInspect',
  'local-app.personaMediaAccess',
  'local-app.personaReadiness',
  'local-app.agentReferenceList',
  'local-app.agentWorkReferenceList',
  'local-app.agentWorkStart',
  'local-app.agentWorkGet',
  'local-app.agentWorkStatus',
  'local-app.agentWorkToolCallsList',
  'local-app.agentWorkToolResultSubmit',
  'local-app.agentWorkCancel',
  'local-app.agentWorkSubscribe',
  'local-app.integrationListCatalog',
  'local-app.integrationListConnections',
  'local-app.integrationInvoke',
  'local-app.integrationGetCall',
  'local-app.integrationListCalls',
  'local-app.integrationCancelCall',
  'local-app.integrationRegisterProvider',
  'local-app.integrationUnregisterProvider',
  'local-app.integrationPollProvider',
  'local-app.integrationCompleteProvider',
  'local-app.integrationGetManagement',
  'local-app.integrationPutConnection',
  'local-app.integrationRemoveConnection',
  'local-app.integrationSetPermission',
  'local-app.integrationStartConnectionSetup',
  'local-app.integrationGetConnectionSetup',
  'local-app.integrationSubmitConnectionSetup',
  'local-app.integrationCancelConnectionSetup',
  'local-app.conversationOpen',
  'local-app.conversationSendTurn',
  'local-app.conversationAttachmentUpload',
  'local-app.conversationArtifactRead',
  'local-app.conversationVoiceTranscribe',
  'local-app.conversationVoiceRender',
  'local-app.conversationInterruptTurn',
  'local-app.conversationSubscribe',
  'local-app.conversationSnapshot',
  'local-app.conversationMessageRead',
  'local-app.displayRequest',
  'local-app.displayReceive',
  'local-app.embodimentSnapshot',
  'local-app.embodimentSubscribe',
  'local-app.aiRealtimeOpen',
  'local-app.visualSessionOpen',
  'local-app.visualSessionAppend',
  'local-app.visualSessionInterrupt',
  'local-app.visualSessionClose',
  'local-app.visualSessionEventsRead',
  'local-app.videoSessionOpen',
  'local-app.videoSessionSubmit',
  'local-app.videoSessionRead',
  'local-app.videoSessionClose',
  'local-app.aiRealtimeAppendInput',
  'local-app.aiRealtimeSubmitOwnerControl',
  'local-app.aiRealtimeSubscribe',
  'local-app.aiRealtimeInterruptOutput',
  'local-app.aiRealtimeClose',
  'local-app.agentRealtimeOpen',
  'local-app.agentRealtimeAppendInput',
  'local-app.agentRealtimeSubscribe',
  'local-app.agentRealtimeStatus',
  'local-app.agentRealtimeInterruptOutput',
  'local-app.agentRealtimeClose',
  'local-app.activityPut',
  'local-app.activityList',
  'local-app.activitySubscribe',
  'local-app.activityMarkRead',
  'local-app.activityOpen',
  'local-app.activityOpenRequestsSubscribe',
  'local-app.activityOpenRequestComplete',
  'local-app.sharedAgentAIConfigGet',
  'local-app.sharedAgentAIConfigOverwrite',
  'local-app.sharedAgentAIConfigLocalOptions',
  'local-app.agentManagerSnapshot',
  'local-app.agentLifeSpaceSnapshot',
  'local-app.agentLifeSpaceUpdate',
  'local-app.agentAutonomySnapshot',
  'local-app.agentUpdateAutonomy',
  'local-app.conversationFollowUpCancel',
  'local-app.agentUpdateConversationContext',
  'local-app.agentPresentationSnapshot',
  'local-app.agentPresentationReadAsset',
  'local-app.agentCommitPresentation',
  'local-app.agentMemoryInspect',
  'local-app.agentMemoryCorrect',
  'local-app.agentMemoryForget',
  'local-app.agentMemorySwitch',
  'local-app.agentMemoryDelete',
  'local-app.realmWorldCoreList',
  'local-app.realmWorldCoreCreate',
  'local-app.realmWorldCreationEligibilityGet',
  'local-app.realmWorldCoreGet',
  'local-app.realmWorldCoreReplace',
  'local-app.realmWorldCharacterList',
  'local-app.realmWorldCharacterGet',
  'local-app.realmWorldCharacterCreate',
  'local-app.realmWorldCharacterReplace',
  'local-app.realmWorldEntityList',
  'local-app.realmWorldEntityGet',
  'local-app.realmWorldEntityCreate',
  'local-app.realmWorldRelationshipList',
  'local-app.realmWorldRelationshipGet',
  'local-app.realmPersonaCharacterListOwned',
  'local-app.realmPersonaCharacterGetOwned',
  'local-app.realmPersonaCharacterCreate',
  'local-app.realmPersonaCharacterReplace',
  'local-app.realmPersonaCharacterDelete',
  'local-app.realmChatList',
  'local-app.realmRealtimeOpen',
  'local-app.realmRealtimeSubscribe',
  'local-app.realmRealtimeAck',
  'local-app.realmRealtimeSubscriptionClose',
  'local-app.realmRealtimeChannelClose',
  'storage.readJson',
  'storage.writeJson',
  'storage.removeJson',
  'storage.assetStat',
  'storage.assetList',
  'storage.assetWriteOpen',
  'storage.assetWriteChunk',
  'storage.assetWriteCommit',
  'storage.assetWriteAbort',
  'storage.assetReadOpen',
  'storage.assetReadNext',
  'storage.assetReadClose',
  'storage.assetRemove',
  'storage.assetMove',
  'storage.assetReveal',
  'storage.assetAdopt',
  'storage.assetMediaOpen',
  'storage.assetMediaRevoke',
  'agent-center.avatarAssetImport',
  'agent-center.backgroundImport',
  'agent-center.resourcePackImport',
  'agent-center.resourcePackOpenConversation',
  'desktop-open.openIntent',
  'shell-ui.chromeBind',
  'shell-ui.chromeStateSet',
  'shell-ui.chromeCommand',
  'shell-ui.chromeUnbind',
  'shell-ui.hostLocaleGet',
];

const LOCAL_APP_FORBIDDEN_OPERATIONS = [
  'runtime.unary',
  'runtime.streamOpen',
  'runtime.streamClose',
  'runtime-lifecycle.status',
  'runtime-lifecycle.start',
  'runtime-lifecycle.restart',
  'runtime-defaults.get',
  'auth.sessionLoad',
  'auth.sessionSave',
  'auth.sessionClear',
  'oauth.openExternalUrl',
  'oauth.listenForCode',
  'diagnostics.rendererEntryProbe',
  'ai-profile.get',
  'platform-projection.get',
  'file-dialog.open',
  'file-reveal.reveal',
  'export.saveFile',
  'artifacts.write',
  'floating-window.setBounds',
  'floating-window.setIgnoreCursorEvents',
  'floating-window.setAlwaysOnTop',
  'floating-window.hide',
  'floating-window.close',
  'floating-window.beginManualDrag',
  'floating-window.moveManualDrag',
  'floating-window.constrainToVisibleArea',
  'desktop-private.product-control',
  'electron.raw-ipc',
  'node.raw-fs',
] as const;

export const NIMI_STANDARD_SHELL_CAPABILITY_SETS = [
  {
    setId: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
    hostClass: 'protected-local-app-host',
    appPackageKind: 'nimi-app',
    launchResolution: 'runtime_prepare_local_app_launch_and_verified_process_binding',
    authBinding: 'runtime_owned_request_empty_local_app_session',
    authorityStatus: 'app_access_declarations_with_protected_operations_unavailable_until_admission',
    allowedOperations: LOCAL_APP_ALLOWED_OPERATIONS,
    plannedOperations: LOCAL_APP_PLANNED_OPERATIONS,
    plannedOperationsDisposition: 'deny_until_separate_operation_admission',
    forbiddenOperations: LOCAL_APP_FORBIDDEN_OPERATIONS,
    allowedCommands: LOCAL_APP_ALLOWED_OPERATIONS.map(resolveStandardShellOperationCommand),
    forbiddenCommands: LOCAL_APP_FORBIDDEN_OPERATIONS
      .map(resolveOptionalStandardShellOperationCommand)
      .filter((command): command is string => Boolean(command)),
    negativeTests: [
      'local-app-session-does-not-imply-protected-operation-authority',
      'local-app-protected-operation-fails-closed-while-access-is-unavailable',
      'local-app-denies-runtime-lifecycle',
      'local-app-denies-generic-runtime-proxy',
      'local-app-denies-auth-session-custody',
      'local-app-denies-oauth-token-exchange',
      'local-app-denies-platform-projection',
      'local-app-denies-desktop-private-bridge',
      'local-app-denies-tauri-only-commands',
      'local-app-denies-file-system-handoff',
      'local-app-denies-floating-window',
      'local-app-process-mismatch_denied',
      'local-app-access-unavailable-on-protected-operation',
    ],
    sourceRule: 'P-KIT-044',
  },
] as const satisfies readonly NimiStandardShellCapabilitySet[];

function resolveStandardShellOperationCommand(operationRef: string): string {
  const command = resolveOptionalStandardShellOperationCommand(operationRef);
  if (!command) {
    throw new Error(`Unknown standard shell operation ref: ${operationRef}`);
  }
  return command;
}

function resolveOptionalStandardShellOperationCommand(operationRef: string): string | undefined {
  const separator = operationRef.indexOf('.');
  const capabilityId = operationRef.slice(0, separator);
  const operationId = operationRef.slice(separator + 1);
  const capability = NIMI_STANDARD_SHELL_CAPABILITIES.find((entry) => entry.id === capabilityId);
  const operation = capability?.operations.find((entry) => entry.id === operationId);
  return operation?.command;
}
