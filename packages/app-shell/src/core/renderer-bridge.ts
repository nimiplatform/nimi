import {
  FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS,
  projectPlainCloudModelTarget,
  validateAIConfigSlotId,
  validateAppAIConfigSelection,
  validateRoutePolicyConstraint,
  type NimiAIConfigDeleteSlotInput,
  type NimiAIConfigDeleteSlotResult,
  type NimiAIConfigOptionsQuery,
  type NimiAIConfigOptionsResult,
  type NimiAIConfigOverwriteInput,
  type NimiAIConfigOverwriteResult,
  type NimiAIConfigQuery,
  type NimiAIConfigSeedInput,
  type NimiAIConfigSeedResult,
  type NimiAIConfigSnapshot,
  type NimiSharedLocalAgentAIConfigOptionsQuery,
  type NimiSharedLocalAgentAIConfigOptionsResult,
  type NimiSharedLocalAgentAIConfigOverwriteResult,
  type NimiSharedLocalAgentAIConfigSnapshot,
} from '@nimiplatform/sdk/ai';
import {
  copyNimiLocalAppBytes,
  exactNimiLocalAppBytes,
  isNimiLocalAppByteView,
  parseNimiDesktopOpenRendererRequest,
  parseNimiDesktopOpenResult,
  parseNimiHostLocaleResult,
  projectNimiLocalAppAIConfigDeleteSlot,
  projectNimiLocalAppAIConfigOptions,
  projectNimiLocalAppAIConfigOverwrite,
  projectNimiLocalAppAIConfigSeed,
  projectNimiLocalAppAIConfigSnapshot,
  projectNimiLocalAppArtifactReadResult,
  projectNimiLocalAppConversationEvent,
  projectNimiLocalAppConversationMessageReadResult,
  projectNimiLocalAppConversationSnapshot,
  projectNimiLocalAppScenarioExecuteResult,
  projectNimiLocalAppScenarioJobEnvelope,
  projectNimiLocalAppScenarioJobEvent,
  projectNimiLocalAppScenarioJobGetResult,
  projectNimiLocalAppScenarioJobSubmitResult,
  projectNimiLocalAppSharedAgentAIConfigOptions,
  projectNimiLocalAppSharedAgentAIConfigOverwrite,
  projectNimiLocalAppSharedAgentAIConfigSnapshot,
  projectNimiLocalAppTextTurnEvent,
  projectNimiLocalAppVoiceAssetsListResult,
  validateNimiAppActivityShellListInput,
  validateNimiAppActivityShellPutInput,
  validateNimiLocalAppAIConfigCapabilities,
  validateNimiLocalAppAIConfigDeleteSlotInput,
  validateNimiLocalAppAIConfigSeedInput,
  validateNimiLocalAppArtifactUploadResult,
  validateNimiLocalAppArtifactUploadShellInput,
  validateNimiLocalAppConversationInputParts,
  validateNimiLocalAppConversationQuoteInput,
  validateNimiLocalAppScenarioSpec,
  validateNimiLocalAppSpeechAlignment,
  validateNimiLocalAppTextDecideShellSpec,
  validateNimiLocalAppTextInput,
  validateNimiLocalAppTextSpecInput,
  type NimiDesktopOpenResult,
  type NimiHostLocale,
  type NimiLocalAppAIConfigIntentInput,
  type NimiLocalAppAgentHandle,
  type NimiLocalAppArtifactUploadResult,
  type NimiLocalAppArtifactUploadShellInput,
  type NimiLocalAppAssetBody,
  type NimiLocalAppAssetReadResult,
  type NimiLocalAppAssetRecord,
  type NimiLocalAppConversationFollowUpCancelInput,
  type NimiLocalAppConversationQuoteInput,
  type NimiLocalAppScenarioExecuteOptions,
  type NimiLocalAppScenarioExecuteResult,
  type NimiLocalAppScenarioExecuteShellSpec,
  type NimiLocalAppScenarioJob,
  type NimiLocalAppScenarioJobEvent,
  type NimiLocalAppScenarioJobGetResult,
  type NimiLocalAppScenarioJobSpec,
  type NimiLocalAppScenarioJobSubmitOptions,
  type NimiLocalAppScenarioJobSubmitResult,
  type NimiLocalAppStandardShell,
  type NimiLocalAppTextDecideShellSpec,
  type NimiLocalAppTextTurnEvent,
  type NimiLocalAppTextTurnInput,
  type NimiLocalAppVoiceAsset,
} from '@nimiplatform/sdk/app';
import {
  readNimiExecutionDiagnostic,
  type JsonValue,
  type NimiExecutionDiagnostic,
} from '@nimiplatform/sdk/types';

export type ShellInvoke = (command: string, payload?: unknown) => Promise<unknown>;
export type ShellEventUnsubscribe = () => void;
export type ElectronEventListen = (
  eventName: string,
  handler: (event: { payload: unknown }) => void,
) => ShellEventUnsubscribe;

export type NimiElectronRuntimeHook = {
  invoke?: ShellInvoke;
  listen?: ElectronEventListen;
};

export type ShellRuntimeGlobal = typeof globalThis & {
  __NIMI_ELECTRON_TEST__?: NimiElectronRuntimeHook;
  __NIMI_ELECTRON_RUNTIME__?: NimiElectronRuntimeHook;
  window?: {
    __NIMI_ELECTRON_TEST__?: NimiElectronRuntimeHook;
    __NIMI_ELECTRON_RUNTIME__?: NimiElectronRuntimeHook;
  };
};

type JsonObject = Record<string, unknown>;

export interface StandardShellErrorEnvelope {
  readonly code: string;
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly source: 'renderer' | 'tauri' | 'electron' | 'runtime' | 'host';
  readonly details?: Record<string, unknown>;
  readonly diagnostic?: Record<string, unknown>;
}

const VALID_ERROR_SOURCES = new Set(['renderer', 'tauri', 'electron', 'runtime', 'host']);

export class RendererBridgeError extends Error {
  readonly code?: string;
  readonly reasonCode?: string;
  readonly actionHint?: string;
  readonly source?: string;
  readonly details?: Record<string, unknown>;
  readonly diagnostic?: NimiExecutionDiagnostic;
  readonly envelope?: StandardShellErrorEnvelope;

  constructor(
    message: string,
    public readonly command: string,
    envelope?: StandardShellErrorEnvelope,
  ) {
    super(message);
    this.name = 'RendererBridgeError';
    this.envelope = envelope;
    this.code = envelope?.code;
    this.reasonCode = envelope?.reasonCode;
    this.actionHint = envelope?.actionHint;
    this.source = envelope?.source;
    this.details = envelope?.details;
    this.diagnostic =
      readNimiExecutionDiagnostic(envelope?.diagnostic)
      ?? readNimiExecutionDiagnostic(envelope?.details?.diagnostic);
  }
}

const MAX_IDENTIFIER_LENGTH = 512;
const MAX_TEXT_CANDIDATE_RESULT_BYTES = 256 * 1024;
const MAX_STORAGE_PATH_BYTES = 240;
const MAX_ASSET_PATH_BYTES = 1024;
const MAX_ASSET_PATH_COMPONENTS = 32;
const MAX_ASSET_COMPONENT_BYTES = 255;
const MAX_STORAGE_DOCUMENT_BYTES = 256 * 1024;
const MAX_SCENARIO_EXECUTE_TIMEOUT_MS = 120_000;

const FORBIDDEN_PROJECTION_KEYS = new Set([
  'endpoint', 'authorization', 'token', 'localappprincipalid', 'localapprecordid',
  'trustclass', 'provenancerevision', 'launchlease', 'bootstrap', 'processid',
  'sessionid', 'sessionproof', 'accountid', 'grantid', 'runtimebootepoch',
]);

const FORBIDDEN_AI_CONFIG_INPUT_KEYS = new Set([
  ...FORBIDDEN_PROJECTION_KEYS,
  'owner', 'appid',
]);

const CMD = {
  desktopOpenIntent: 'nimi.shell.desktopOpen.openIntent',
  hostLocaleGet: 'nimi.shell.ui.hostLocaleGet',
  sessionStatus: 'nimi.shell.localApp.sessionStatus',
  aiConfigGet: 'nimi.shell.localApp.aiConfigGet',
  aiConfigOverwrite: 'nimi.shell.localApp.aiConfigOverwrite',
  aiConfigLocalOptions: 'nimi.shell.localApp.aiConfigLocalOptions',
  aiConfigSeedFromAccountDefault: 'nimi.shell.localApp.aiConfigSeedFromAccountDefault',
  aiConfigDeleteSlot: 'nimi.shell.localApp.aiConfigDeleteSlot',
  sharedAgentAIConfigGet: 'nimi.shell.localApp.sharedAgentAIConfigGet',
  sharedAgentAIConfigOverwrite: 'nimi.shell.localApp.sharedAgentAIConfigOverwrite',
  sharedAgentAIConfigLocalOptions: 'nimi.shell.localApp.sharedAgentAIConfigLocalOptions',
  textTurnStream: 'nimi.shell.localApp.textTurnStream',
  scenarioExecute: 'nimi.shell.localApp.scenarioExecute',
  scenarioJobSubmit: 'nimi.shell.localApp.scenarioJobSubmit',
  scenarioJobGet: 'nimi.shell.localApp.scenarioJobGet',
  scenarioJobSubscribe: 'nimi.shell.localApp.scenarioJobSubscribe',
  scenarioJobCancel: 'nimi.shell.localApp.scenarioJobCancel',
  artifactRead: 'nimi.shell.localApp.artifactRead',
  artifactUpload: 'nimi.shell.localApp.artifactUpload',
  voiceAssetsList: 'nimi.shell.localApp.voiceAssetsList',
  voiceAssetsDelete: 'nimi.shell.localApp.voiceAssetsDelete',
  videoSessionOpen: 'nimi.shell.localApp.videoSessionOpen',
  videoSessionSubmit: 'nimi.shell.localApp.videoSessionSubmit',
  videoSessionRead: 'nimi.shell.localApp.videoSessionRead',
  videoSessionClose: 'nimi.shell.localApp.videoSessionClose',
  aiRealtimeOpen: 'nimi.shell.localApp.aiRealtimeOpen',
  aiRealtimeAppendInput: 'nimi.shell.localApp.aiRealtimeAppendInput',
  aiRealtimeSubmitOwnerControl: 'nimi.shell.localApp.aiRealtimeSubmitOwnerControl',
  aiRealtimeSubscribe: 'nimi.shell.localApp.aiRealtimeSubscribe',
  aiRealtimeInterruptOutput: 'nimi.shell.localApp.aiRealtimeInterruptOutput',
  aiRealtimeClose: 'nimi.shell.localApp.aiRealtimeClose',
  agentRealtimeOpen: 'nimi.shell.localApp.agentRealtimeOpen',
  agentRealtimeAppendInput: 'nimi.shell.localApp.agentRealtimeAppendInput',
  agentRealtimeSubscribe: 'nimi.shell.localApp.agentRealtimeSubscribe',
  agentRealtimeStatus: 'nimi.shell.localApp.agentRealtimeStatus',
  agentRealtimeInterruptOutput: 'nimi.shell.localApp.agentRealtimeInterruptOutput',
  agentRealtimeClose: 'nimi.shell.localApp.agentRealtimeClose',
  realmRealtimeOpen: 'nimi.shell.localApp.realmRealtimeOpen',
  realmRealtimeSubscribe: 'nimi.shell.localApp.realmRealtimeSubscribe',
  realmRealtimeAck: 'nimi.shell.localApp.realmRealtimeAck',
  realmRealtimeSubscriptionClose: 'nimi.shell.localApp.realmRealtimeSubscriptionClose',
  realmRealtimeChannelClose: 'nimi.shell.localApp.realmRealtimeChannelClose',
  realmChatList: 'nimi.shell.localApp.realmChatList',
  realmWorldCreationEligibilityGet: 'nimi.shell.localApp.realmWorldCreationEligibilityGet',
  realmWorldCoreList: 'nimi.shell.localApp.realmWorldCoreList',
  realmWorldCoreCreate: 'nimi.shell.localApp.realmWorldCoreCreate',
  realmWorldCoreGet: 'nimi.shell.localApp.realmWorldCoreGet',
  realmWorldCoreReplace: 'nimi.shell.localApp.realmWorldCoreReplace',
  realmWorldCharacterList: 'nimi.shell.localApp.realmWorldCharacterList',
  realmWorldCharacterGet: 'nimi.shell.localApp.realmWorldCharacterGet',
  realmWorldCharacterCreate: 'nimi.shell.localApp.realmWorldCharacterCreate',
  realmWorldCharacterReplace: 'nimi.shell.localApp.realmWorldCharacterReplace',
  realmWorldEntityList: 'nimi.shell.localApp.realmWorldEntityList',
  realmWorldEntityGet: 'nimi.shell.localApp.realmWorldEntityGet',
  realmWorldEntityCreate: 'nimi.shell.localApp.realmWorldEntityCreate',
  realmWorldRelationshipList: 'nimi.shell.localApp.realmWorldRelationshipList',
  realmWorldRelationshipGet: 'nimi.shell.localApp.realmWorldRelationshipGet',
  realmPersonaCharacterListOwned: 'nimi.shell.localApp.realmPersonaCharacterListOwned',
  realmPersonaCharacterGetOwned: 'nimi.shell.localApp.realmPersonaCharacterGetOwned',
  realmPersonaCharacterCreate: 'nimi.shell.localApp.realmPersonaCharacterCreate',
  realmPersonaCharacterReplace: 'nimi.shell.localApp.realmPersonaCharacterReplace',
  realmPersonaCharacterDelete: 'nimi.shell.localApp.realmPersonaCharacterDelete',
  storageReadJson: 'nimi.shell.storage.readJson',
  storageWriteJson: 'nimi.shell.storage.writeJson',
  storageRemoveJson: 'nimi.shell.storage.removeJson',
  storageAssetStat: 'nimi.shell.storage.assetStat',
  storageAssetList: 'nimi.shell.storage.assetList',
  storageAssetWriteOpen: 'nimi.shell.storage.assetWriteOpen',
  storageAssetWriteChunk: 'nimi.shell.storage.assetWriteChunk',
  storageAssetWriteCommit: 'nimi.shell.storage.assetWriteCommit',
  storageAssetWriteAbort: 'nimi.shell.storage.assetWriteAbort',
  storageAssetReadOpen: 'nimi.shell.storage.assetReadOpen',
  storageAssetReadNext: 'nimi.shell.storage.assetReadNext',
  storageAssetReadClose: 'nimi.shell.storage.assetReadClose',
  storageAssetRemove: 'nimi.shell.storage.assetRemove',
  storageAssetMove: 'nimi.shell.storage.assetMove',
  storageAssetReveal: 'nimi.shell.storage.assetReveal',
  storageAssetAdopt: 'nimi.shell.storage.assetAdopt',
  characterSourceList: 'nimi.shell.localApp.characterSourceList',
  characterSourceConnect: 'nimi.shell.localApp.characterSourceConnect',
  agentIntroductionGet: 'nimi.shell.localApp.agentIntroductionGet',
  agentReferenceList: 'nimi.shell.localApp.agentReferenceList',
  agentManagerSnapshot: 'nimi.shell.localApp.agentManagerSnapshot',
  agentUpdateConversationContext: 'nimi.shell.localApp.agentUpdateConversationContext',
  agentAutonomySnapshot: 'nimi.shell.localApp.agentAutonomySnapshot',
  agentUpdateAutonomy: 'nimi.shell.localApp.agentUpdateAutonomy',
  agentPresentationSnapshot: 'nimi.shell.localApp.agentPresentationSnapshot',
  agentPresentationReadAsset: 'nimi.shell.localApp.agentPresentationReadAsset',
  agentCommitPresentation: 'nimi.shell.localApp.agentCommitPresentation',
  agentMemoryInspect: 'nimi.shell.localApp.agentMemoryInspect',
  agentMemoryCorrect: 'nimi.shell.localApp.agentMemoryCorrect',
  agentMemoryForget: 'nimi.shell.localApp.agentMemoryForget',
  agentMemorySwitch: 'nimi.shell.localApp.agentMemorySwitch',
  agentMemoryDelete: 'nimi.shell.localApp.agentMemoryDelete',
  agentUtopiaSnapshot: 'nimi.shell.localApp.agentUtopiaSnapshot',
  agentUtopiaUpdate: 'nimi.shell.localApp.agentUtopiaUpdate',
  agentWorkReferenceList: 'nimi.shell.localApp.agentWorkReferenceList',
  agentWorkStart: 'nimi.shell.localApp.agentWorkStart',
  agentWorkGet: 'nimi.shell.localApp.agentWorkGet',
  agentWorkStatus: 'nimi.shell.localApp.agentWorkStatus',
  agentWorkToolCallsList: 'nimi.shell.localApp.agentWorkToolCallsList',
  agentWorkToolResultSubmit: 'nimi.shell.localApp.agentWorkToolResultSubmit',
  agentWorkCancel: 'nimi.shell.localApp.agentWorkCancel',
  agentWorkSubscribe: 'nimi.shell.localApp.agentWorkSubscribe',
  integrationListCatalog: 'nimi.shell.localApp.integrationListCatalog',
  integrationListConnections: 'nimi.shell.localApp.integrationListConnections',
  integrationInvoke: 'nimi.shell.localApp.integrationInvoke',
  integrationGetCall: 'nimi.shell.localApp.integrationGetCall',
  integrationListCalls: 'nimi.shell.localApp.integrationListCalls',
  integrationCancelCall: 'nimi.shell.localApp.integrationCancelCall',
  integrationRegisterProvider: 'nimi.shell.localApp.integrationRegisterProvider',
  integrationUnregisterProvider: 'nimi.shell.localApp.integrationUnregisterProvider',
  integrationPollProvider: 'nimi.shell.localApp.integrationPollProvider',
  integrationCompleteProvider: 'nimi.shell.localApp.integrationCompleteProvider',
  integrationGetManagement: 'nimi.shell.localApp.integrationGetManagement',
  integrationPutConnection: 'nimi.shell.localApp.integrationPutConnection',
  integrationRemoveConnection: 'nimi.shell.localApp.integrationRemoveConnection',
  integrationSetPermission: 'nimi.shell.localApp.integrationSetPermission',
  integrationStartConnectionSetup: 'nimi.shell.localApp.integrationStartConnectionSetup',
  integrationGetConnectionSetup: 'nimi.shell.localApp.integrationGetConnectionSetup',
  integrationSubmitConnectionSetup: 'nimi.shell.localApp.integrationSubmitConnectionSetup',
  integrationCancelConnectionSetup: 'nimi.shell.localApp.integrationCancelConnectionSetup',
  conversationOpen: 'nimi.shell.localApp.conversationOpen',
  conversationSendTurn: 'nimi.shell.localApp.conversationSendTurn',
  conversationFollowUpCancel: 'nimi.shell.localApp.conversationFollowUpCancel',
  conversationMessageRead: 'nimi.shell.localApp.conversationMessageRead',
  conversationAttachmentUpload: 'nimi.shell.localApp.conversationAttachmentUpload',
  conversationArtifactRead: 'nimi.shell.localApp.conversationArtifactRead',
  conversationVoiceTranscribe: 'nimi.shell.localApp.conversationVoiceTranscribe',
  conversationVoiceRender: 'nimi.shell.localApp.conversationVoiceRender',
  conversationInterruptTurn: 'nimi.shell.localApp.conversationInterruptTurn',
  conversationSubscribe: 'nimi.shell.localApp.conversationSubscribe',
  conversationSnapshot: 'nimi.shell.localApp.conversationSnapshot',
  embodimentSnapshot: 'nimi.shell.localApp.embodimentSnapshot',
  embodimentSubscribe: 'nimi.shell.localApp.embodimentSubscribe',
  activityPut: 'nimi.shell.localApp.activityPut',
  activityList: 'nimi.shell.localApp.activityList',
  activitySubscribe: 'nimi.shell.localApp.activitySubscribe',
  activityMarkRead: 'nimi.shell.localApp.activityMarkRead',
  activityOpen: 'nimi.shell.localApp.activityOpen',
  activityOpenRequestsSubscribe: 'nimi.shell.localApp.activityOpenRequestsSubscribe',
  activityOpenRequestComplete: 'nimi.shell.localApp.activityOpenRequestComplete',
} as const;

function electronHook(): NimiElectronRuntimeHook | undefined {
  const g = globalThis as ShellRuntimeGlobal;
  return (
    g.__NIMI_ELECTRON_TEST__
    || g.window?.__NIMI_ELECTRON_TEST__
    || g.__NIMI_ELECTRON_RUNTIME__
    || g.window?.__NIMI_ELECTRON_RUNTIME__
  );
}

export function hasElectronRuntime(): boolean {
  const hook = electronHook();
  return Boolean(hook?.invoke || hook?.listen);
}

export function hasElectronInvoke(): boolean {
  return Boolean(electronHook()?.invoke);
}

export function hasShellHostInvoke(): boolean {
  return hasElectronRuntime();
}

export async function invokeShell<T>(command: string, payload: unknown = {}): Promise<T> {
  const electronInvoke = electronHook()?.invoke;
  if (!electronInvoke) {
    throw new RendererBridgeError('Standard shell host invoke is not available', command, {
      code: 'capability-unavailable',
      reasonCode: 'renderer-standard-shell-host-unavailable',
      actionHint: 'install_standard_shell_host_bridge',
      source: 'renderer',
      details: { command },
    });
  }
  return (await electronInvoke(command, payload)) as T;
}

export async function listenShell(
  eventName: string,
  handler: (event: { event?: string; id?: number; payload: unknown }) => void,
): Promise<ShellEventUnsubscribe> {
  const electronListen = electronHook()?.listen;
  if (!electronListen) {
    throw new Error(`Standard shell host listen is not available for ${eventName}`);
  }
  const unsubscribe = electronListen(eventName, (event) => handler(event));
  if (typeof unsubscribe !== 'function') {
    throw new Error(`Electron event listener for "${eventName}" did not return an unsubscribe function`);
  }
  return unsubscribe;
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function assertRecord(value: unknown, errorMessage: string): JsonObject {
  const record = optionalRecord(value);
  if (!record) throw new Error(errorMessage);
  return record;
}

function normalizeStructuredText(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '[object Object]' ? '' : text;
}

function structuredErrorMessage(error: unknown): string {
  if (error instanceof Error) return normalizeStructuredText(error.message);
  if (!error || typeof error !== 'object') return normalizeStructuredText(error);
  const record = error as Record<string, unknown>;
  const envelope = optionalRecord(record.envelope);
  const details = optionalRecord(record.details) ?? optionalRecord(envelope?.details);
  return (
    normalizeStructuredText(record.message)
    || normalizeStructuredText(envelope?.message)
    || normalizeStructuredText(details?.cause)
    || normalizeStructuredText(details?.message)
  );
}

function parseEnvelope(error: unknown): StandardShellErrorEnvelope | undefined {
  if (typeof error === 'string') {
    const trimmed = error.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        return parseEnvelope(JSON.parse(trimmed));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  const record = optionalRecord(error);
  if (!record) return undefined;
  if (typeof record.message === 'string') {
    const fromMessage = parseEnvelope(record.message);
    if (fromMessage) return fromMessage;
  }
  const envelope = optionalRecord(record.envelope);
  const code = normalizeStructuredText(record.code) || normalizeStructuredText(envelope?.code);
  const reasonCode = normalizeStructuredText(record.reasonCode) || normalizeStructuredText(envelope?.reasonCode);
  const actionHint = normalizeStructuredText(record.actionHint) || normalizeStructuredText(envelope?.actionHint);
  const source = normalizeStructuredText(record.source) || normalizeStructuredText(envelope?.source) || 'host';
  if (!code || !reasonCode || !actionHint || !VALID_ERROR_SOURCES.has(source)) return undefined;
  const details = optionalRecord(record.details) ?? optionalRecord(envelope?.details);
  const diagnostic =
    readNimiExecutionDiagnostic(record.diagnostic)
    ?? readNimiExecutionDiagnostic(envelope?.diagnostic)
    ?? readNimiExecutionDiagnostic(details?.diagnostic);
  return {
    code,
    reasonCode,
    actionHint,
    source: source as StandardShellErrorEnvelope['source'],
    details,
    ...(diagnostic ? { diagnostic: { ...diagnostic } } : {}),
  };
}

export async function invokeBridge(command: string, payload: unknown = {}): Promise<unknown> {
  try {
    return await invokeShell(command, payload);
  } catch (error) {
    if (error instanceof RendererBridgeError) throw error;
    const message = structuredErrorMessage(error);
    const envelope = parseEnvelope(error) ?? {
      code: 'host-internal-error',
      reasonCode: 'standard-shell-host-error-envelope-missing',
      actionHint: 'inspect_standard_shell_host_error',
      source: 'host' as const,
      details: { command, cause: message || 'unknown host error' },
    };
    throw new RendererBridgeError(message || `invoke ${command} failed`, command, envelope);
  }
}

async function invokeChecked<T>(
  command: string,
  payload: unknown,
  parseResult: (value: unknown) => T,
): Promise<T> {
  const value = await invokeBridge(command, payload);
  try {
    return parseResult(value);
  } catch (error) {
    if (error instanceof RendererBridgeError) throw error;
    throw new RendererBridgeError(
      structuredErrorMessage(error) || `${command} returned invalid payload`,
      command,
      {
        code: 'invalid-payload',
        reasonCode: 'renderer-standard-shell-result-invalid',
        actionHint: 'inspect_standard_shell_host_result',
        source: 'renderer',
        details: { command, cause: structuredErrorMessage(error) || 'result parser rejected host payload' },
      },
    );
  }
}

function invalidInput(command: string, reason: string): RendererBridgeError {
  return new RendererBridgeError(`Local-app operation input is invalid: ${reason}`, command, {
    code: 'invalid-payload',
    reasonCode: 'renderer-local-app-payload-invalid',
    actionHint: 'send_only_declared_local_app_operation_fields',
    source: 'renderer',
  });
}

function normalizeFieldName(value: string): string {
  return value.replace(/[^a-z0-9]/giu, '').toLowerCase();
}

function requiredText(value: unknown, field: string, command: string, maxLength = MAX_IDENTIFIER_LENGTH): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value || normalized.length > maxLength) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return normalized;
}

function assertProjectionKeys(record: JsonObject, keys: readonly string[], command: string, label: string): void {
  if (JSON.stringify(Object.keys(record).sort()) !== JSON.stringify([...keys].sort())) {
    throw new Error(`${command}: ${label} fields are invalid`);
  }
}

function validateProjectionValue(value: unknown, command: string): void {
  if (value === undefined) throw new Error(`${command}: result cannot contain undefined`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateProjectionValue(entry, command);
    return;
  }
  if (!value || typeof value !== 'object') throw new Error(`${command}: result is not JSON-compatible`);
  if (ArrayBuffer.isView(value)) {
    if (isNimiLocalAppByteView(value)) return;
    throw new Error(`${command}: result is not JSON-compatible`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'speechAlignment') {
      validateNimiLocalAppSpeechAlignment(entry);
      continue;
    }
    if (FORBIDDEN_PROJECTION_KEYS.has(normalizeFieldName(key))) {
      throw new Error(`${command}: protected field ${key} is forbidden`);
    }
    validateProjectionValue(entry, command);
  }
}

function parseSafeProjection(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command} returned invalid payload`);
  validateProjectionValue(record, command);
  return record;
}

function invokeLocalAppRecord(command: string, payload: JsonObject): Promise<JsonObject> {
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

function rejectAIConfigAuthorityFields(value: unknown, command: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) rejectAIConfigAuthorityFields(entry, command);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AI_CONFIG_INPUT_KEYS.has(normalizeFieldName(key))) {
      throw invalidInput(command, `AIConfig authority field ${key} is forbidden`);
    }
    rejectAIConfigAuthorityFields(entry, command);
  }
}

function rejectPortableAppAIConfigFields(value: unknown, command: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) rejectPortableAppAIConfigFields(entry, command);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS.has(normalizeFieldName(key))) {
      throw new Error(`${command}: portable App AIConfig field ${key} is forbidden`);
    }
    rejectPortableAppAIConfigFields(entry, command);
  }
}

function canonicalAIConfigCapabilities(
  capabilities: readonly NimiLocalAppAIConfigIntentInput[],
  command: string,
): JsonObject[] {
  if (!Array.isArray(capabilities)) throw invalidInput(command, 'capabilities must be an array');
  const cloned = capabilities.map((intent, index) => {
    rejectAIConfigAuthorityFields(intent, command);
    const record = assertRecord(intent, `${command}: capabilities[${index}] is invalid`);
    const route = assertRecord(record.route, `${command}: capabilities[${index}].route is invalid`);
    const clonedRoute: JsonObject =
      route.oneofKind === 'cloud'
        ? (() => {
            const cloud = assertRecord(route.cloud, `${command}: capabilities[${index}].route.cloud is invalid`);
            const nextCloud: JsonObject = { ...cloud };
            if (cloud.target !== undefined) {
              nextCloud.target = {
                ...projectPlainCloudModelTarget(cloud.target, (detail) => {
                  throw invalidInput(command, detail);
                }),
              };
            }
            return { ...route, cloud: nextCloud };
          })()
        : { ...route };
    return {
      ...record,
      ...(Array.isArray(record.requiredFeatures) ? { requiredFeatures: [...record.requiredFeatures] } : {}),
      route: clonedRoute,
    };
  });
  validateNimiLocalAppAIConfigCapabilities(
    cloned as unknown as readonly NimiLocalAppAIConfigIntentInput[],
    { requireRuntimeStruct: false },
  );
  return cloned;
}

class LocalAppEventStream<T> {
  readonly events: AsyncIterable<T> = this;
  private readonly queued: T[] = [];
  private readonly waiting: Array<{ resolve: (result: IteratorResult<T>) => void; reject: (error: unknown) => void }> = [];
  private unlisten: (() => void) | undefined;
  private terminalError: unknown;
  private done = false;
  private remoteCompleted = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
    private readonly parser: (value: unknown) => T,
  ) {}

  attach(unlisten: () => void): void {
    if (this.done) unlisten();
    else this.unlisten = unlisten;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    if (this.remoteCompleted) return (this.cancelPromise = Promise.resolve());
    this.finish();
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      () => undefined,
    );
    return this.cancelPromise;
  }

  accept(value: unknown): void {
    if (this.done) return;
    try {
      const record = assertRecord(value, `${this.command}: stream event is invalid`);
      if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription mismatch`);
      if (record.eventType === 'completed') {
        this.remoteCompleted = true;
        this.finish();
        return;
      }
      if (record.eventType === 'error') {
        const env = parseEnvelope(record.error);
        this.fail(new RendererBridgeError(env?.reasonCode || `${this.command} failed`, this.command, env));
        return;
      }
      if (record.eventType !== 'next') throw new Error(`${this.command}: stream event type is invalid`);
      const parsed = this.parser(record.event);
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve({ done: false, value: parsed });
      else if (this.queued.length < 32) this.queued.push(parsed);
      else throw new Error(`${this.command}: stream buffer exhausted`);
    } catch (error) {
      this.fail(error);
      void this.cancel().catch(() => undefined);
    }
  }

  private next(): Promise<IteratorResult<T>> {
    if (this.queued.length > 0) return Promise.resolve({ done: false, value: this.queued.shift()! });
    if (this.terminalError) return Promise.reject(this.terminalError);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }

  private finish(): void {
    if (this.done) return;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.resolve({ done: true, value: undefined });
  }

  private fail(error: unknown): void {
    if (this.done) return;
    this.terminalError = error;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }
}

class LocalAppPullStream {
  readonly events: AsyncIterable<unknown> = this;
  private done = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
  ) {}

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    this.done = true;
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      () => undefined,
    );
    return this.cancelPromise;
  }

  private async next(): Promise<IteratorResult<unknown>> {
    if (this.done) return { done: true, value: undefined };
    const result = await invokeChecked(
      this.command,
      { payload: { action: 'next', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command}: next result is invalid`);
        if (record.completed === true) return { completed: true as const };
        return { completed: false as const, event: parseSafeProjection(record.event, this.command) };
      },
    );
    if (result.completed) {
      this.done = true;
      return { done: true, value: undefined };
    }
    return { done: false, value: result.event };
  }
}

async function openEventStream<T>(
  command: string,
  payload: JsonObject,
  parser: (value: unknown) => T,
): Promise<{ readonly events: AsyncIterable<T>; readonly cancel: () => Promise<void> }> {
  const opened = await invokeChecked(command, { payload }, (value) => {
    const record = assertRecord(value, `${command}: stream open is invalid`);
    return {
      subscriptionId: requiredText(record.subscriptionId, 'subscriptionId', command),
      eventName: requiredText(record.eventName, 'eventName', command),
    };
  });
  const stream = new LocalAppEventStream(command, opened.subscriptionId, parser);
  try {
    stream.attach(await listenShell(opened.eventName, ({ payload: event }) => stream.accept(event)));
  } catch (error) {
    await stream.cancel().catch(() => undefined);
    throw error;
  }
  return Object.freeze({ events: stream.events, cancel: () => stream.cancel() });
}

async function openPullStream(
  command: string,
  payload: JsonObject,
): Promise<{ readonly events: AsyncIterable<unknown>; readonly cancel: () => Promise<void> }> {
  const subscriptionId = await invokeChecked(command, { payload }, (value) => {
    const record = assertRecord(value, `${command}: pull subscription open is invalid`);
    return requiredText(record.subscriptionId, 'subscriptionId', command);
  });
  const stream = new LocalAppPullStream(command, subscriptionId);
  return Object.freeze({ events: stream.events, cancel: () => stream.cancel() });
}

function canonicalStoragePath(value: string, command: string): string {
  if (
    !value
    || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > MAX_STORAGE_PATH_BYTES
    || !value.endsWith('.json')
    || value.startsWith('/')
    || /[\\:\0]/u.test(value)
  ) {
    throw invalidInput(command, 'relativePath is invalid');
  }
  return value;
}

function canonicalAssetPath(value: string, command: string): string {
  const components = value.split('/');
  if (
    !value
    || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > MAX_ASSET_PATH_BYTES
    || value.startsWith('/')
    || value.endsWith('/')
    || /[\\\0<>:"|?*]/u.test(value)
    || components.length > MAX_ASSET_PATH_COMPONENTS
    || components.some(
      (segment) =>
        !segment
        || segment === '.'
        || segment === '..'
        || new TextEncoder().encode(segment).byteLength > MAX_ASSET_COMPONENT_BYTES,
    )
  ) {
    throw invalidInput(command, 'relativePath is invalid');
  }
  return value;
}

async function* assetBodyChunks(body: NimiLocalAppAssetBody, command: string): AsyncGenerator<Uint8Array> {
  if (body instanceof Uint8Array) {
    for (let offset = 0; offset < body.byteLength; offset += 1024 * 1024) {
      yield new Uint8Array(body.slice(offset, offset + 1024 * 1024));
    }
    return;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    const reader = body.stream().getReader();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) return;
        yield new Uint8Array(next.value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  if (!body || typeof body !== 'object' || typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] !== 'function') {
    throw invalidInput(command, 'body is invalid');
  }
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    if (!(chunk instanceof Uint8Array)) throw invalidInput(command, 'body chunk is invalid');
    yield new Uint8Array(chunk);
  }
}

export async function openDesktopIntent(request: unknown): Promise<NimiDesktopOpenResult> {
  const payload = parseNimiDesktopOpenRendererRequest(request);
  return invokeChecked(
    CMD.desktopOpenIntent,
    { payload: payload as unknown as JsonObject },
    parseNimiDesktopOpenResult,
  );
}

export async function getShellHostLocale(): Promise<NimiHostLocale | null> {
  if (!hasElectronInvoke()) return null;
  const result = await invokeChecked(CMD.hostLocaleGet, {}, parseNimiHostLocaleResult);
  return result.locale;
}

let scenarioExecuteSequence = 0;

/**
 * Zero-Kit, zero-React Electron renderer IPC bridge matching
 * `NimiLocalAppStandardShell` for `createNimiLocalAppClient`.
 */
export function createNimiLocalAppStandardShellSurface(): NimiLocalAppStandardShell {
  return {
    session: {
      status: () => invokeChecked(CMD.sessionStatus, {}, (value) => parseSafeProjection(value, CMD.sessionStatus)),
    },
    host: {
      getLocale: getShellHostLocale,
    },
    utopia: {
      snapshot: () => invokeLocalAppRecord(CMD.agentUtopiaSnapshot, {}),
      update: (input) => invokeLocalAppRecord(CMD.agentUtopiaUpdate, input as unknown as JsonObject),
    },
    ai: {
      text: {
        streamTurn: async (input: NimiLocalAppTextTurnInput) => {
          const payload = validateNimiLocalAppTextInput(input) as unknown as JsonObject;
          let deltaBytes = 0;
          return openEventStream<NimiLocalAppTextTurnEvent>(CMD.textTurnStream, payload, (value) => {
            const event = projectNimiLocalAppTextTurnEvent(value);
            if ((event.type === 'delta' || event.type === 'reasoning-summary') && typeof event.text === 'string') {
              deltaBytes += new TextEncoder().encode(event.text).byteLength;
            }
            if (deltaBytes > MAX_TEXT_CANDIDATE_RESULT_BYTES) {
              throw new Error(`${CMD.textTurnStream}: text-turn output is too large`);
            }
            return event;
          });
        },
      },
      scenario: {
        execute: (
          spec: NimiLocalAppScenarioExecuteShellSpec,
          options?: NimiLocalAppScenarioExecuteOptions,
        ): Promise<NimiLocalAppScenarioExecuteResult> => {
          const record = assertRecord(spec, `${CMD.scenarioExecute}: scenario spec must be an object`);
          let canonical: JsonObject;
          if (record.type === 'text-decide') {
            canonical = validateNimiLocalAppTextDecideShellSpec(record) as unknown as JsonObject;
          } else if (record.type === 'text-generate') {
            const { type, ...rest } = record;
            canonical = { type, ...(validateNimiLocalAppTextSpecInput(rest as never) as unknown as JsonObject) };
          } else {
            canonical = { ...(validateNimiLocalAppScenarioSpec(record, true) as JsonObject) };
          }
          const signal = options?.signal;
          if (signal?.aborted) {
            const error = new Error('Local-app scenario execution was canceled.');
            error.name = 'AbortError';
            return Promise.reject(error);
          }
          const timeoutMs =
            options?.timeoutMs !== undefined
              ? Math.max(1, Math.min(MAX_SCENARIO_EXECUTE_TIMEOUT_MS, Math.floor(options.timeoutMs)))
              : undefined;
          const selection =
            options?.selection !== undefined ? validateAppAIConfigSelection(options.selection) : undefined;
          const routePolicy =
            options?.routePolicy !== undefined ? validateRoutePolicyConstraint(options.routePolicy) : undefined;
          const callId = signal ? `scenario-execute-${Date.now().toString(36)}-${++scenarioExecuteSequence}` : undefined;
          const operation = invokeChecked(
            CMD.scenarioExecute,
            {
              payload: {
                spec: canonical,
                ...(callId ? { callId } : {}),
                ...(timeoutMs ? { timeoutMs } : {}),
                ...(selection !== undefined ? { selection } : {}),
                ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
              },
            },
            (value) => {
              const res = assertRecord(value, `${CMD.scenarioExecute}: execute result is invalid`);
              if (canonical.type !== 'text-decide' && canonical.type !== 'text-generate') {
                validateProjectionValue(res, CMD.scenarioExecute);
              }
              return projectNimiLocalAppScenarioExecuteResult(res, {
                ...(canonical.type === 'text-decide' ? { decide: canonical as unknown as NimiLocalAppTextDecideShellSpec } : {}),
              });
            },
          );
          if (!signal || !callId) return operation;
          return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (cb: () => void) => {
              if (settled) return;
              settled = true;
              signal.removeEventListener('abort', onAbort);
              cb();
            };
            const onAbort = () => {
              void invokeBridge(CMD.scenarioExecute, { payload: { action: 'cancel', callId } }).catch(() => undefined);
              const error = new Error('Local-app scenario execution was canceled.');
              error.name = 'AbortError';
              finish(() => reject(error));
            };
            signal.addEventListener('abort', onAbort, { once: true });
            operation.then(
              (v) => finish(() => resolve(v)),
              (e) => finish(() => reject(e)),
            );
          });
        },
      },
      scenarioJobs: {
        submit: (
          spec: NimiLocalAppScenarioJobSpec,
          options: NimiLocalAppScenarioJobSubmitOptions = {},
        ): Promise<NimiLocalAppScenarioJobSubmitResult> => {
          const validated = validateNimiLocalAppScenarioSpec(spec, false) as JsonObject;
          const selection =
            options.selection !== undefined ? validateAppAIConfigSelection(options.selection) : undefined;
          const routePolicy =
            options.routePolicy !== undefined ? validateRoutePolicyConstraint(options.routePolicy) : undefined;
          return invokeChecked(
            CMD.scenarioJobSubmit,
            {
              payload: {
                spec: validated,
                ...(options.clientSubmissionId !== undefined ? { clientSubmissionId: options.clientSubmissionId } : {}),
                ...(selection !== undefined ? { selection } : {}),
                ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
              },
            },
            (value) => {
              parseSafeProjection(value, CMD.scenarioJobSubmit);
              return projectNimiLocalAppScenarioJobSubmitResult(value);
            },
          );
        },
        get: (jobId: string, clientSubmissionId?: string): Promise<NimiLocalAppScenarioJobGetResult> =>
          invokeChecked(
            CMD.scenarioJobGet,
            {
              payload:
                clientSubmissionId === undefined
                  ? { jobId: requiredText(jobId, 'jobId', CMD.scenarioJobGet, 128) }
                  : { clientSubmissionId },
            },
            (value) => {
              parseSafeProjection(value, CMD.scenarioJobGet);
              return projectNimiLocalAppScenarioJobGetResult(value);
            },
          ),
        subscribe: (jobId: string) =>
          openEventStream<NimiLocalAppScenarioJobEvent>(
            CMD.scenarioJobSubscribe,
            { jobId: requiredText(jobId, 'jobId', CMD.scenarioJobSubscribe, 128) },
            (value) => {
              parseSafeProjection(value, CMD.scenarioJobSubscribe);
              return projectNimiLocalAppScenarioJobEvent(value);
            },
          ),
        cancel: (jobId: string, reason = ''): Promise<{ readonly job: NimiLocalAppScenarioJob }> =>
          invokeChecked(
            CMD.scenarioJobCancel,
            { payload: { jobId: requiredText(jobId, 'jobId', CMD.scenarioJobCancel, 128), reason } },
            (value) => {
              parseSafeProjection(value, CMD.scenarioJobCancel);
              return projectNimiLocalAppScenarioJobEnvelope(value);
            },
          ),
      },
      artifacts: {
        read: (artifactId: string) =>
          invokeChecked(
            CMD.artifactRead,
            { payload: { artifactId: requiredText(artifactId, 'artifactId', CMD.artifactRead, 128) } },
            (value) => {
              parseSafeProjection(value, CMD.artifactRead);
              return projectNimiLocalAppArtifactReadResult(value);
            },
          ),
        upload: (input: NimiLocalAppArtifactUploadShellInput): Promise<NimiLocalAppArtifactUploadResult> => {
          const prepared = validateNimiLocalAppArtifactUploadShellInput(input);
          return invokeChecked(CMD.artifactUpload, { payload: prepared }, (value) =>
            validateNimiLocalAppArtifactUploadResult(value, prepared),
          );
        },
      },
      voiceAssets: {
        delete: (voiceAssetId: string) =>
          invokeChecked(
            CMD.voiceAssetsDelete,
            { payload: { voiceAssetId: requiredText(voiceAssetId, 'voiceAssetId', CMD.voiceAssetsDelete, 128) } },
            (value) => {
              const record = assertRecord(value, CMD.voiceAssetsDelete);
              if (record.deleted !== true) throw new Error(`${CMD.voiceAssetsDelete}: deletion not confirmed`);
              return { deleted: true as const };
            },
          ),
        list: (input: { readonly pageSize?: number; readonly pageToken?: string } = {}): Promise<{
          readonly assets: readonly NimiLocalAppVoiceAsset[];
          readonly nextPageToken: string;
        }> =>
          invokeChecked(
            CMD.voiceAssetsList,
            { payload: { pageSize: input.pageSize ?? 0, pageToken: input.pageToken ?? '' } },
            (value) => {
              parseSafeProjection(value, CMD.voiceAssetsList);
              return projectNimiLocalAppVoiceAssetsListResult(value);
            },
          ),
      },
      realtime: {
        open: (input) => invokeLocalAppRecord(CMD.aiRealtimeOpen, input as JsonObject),
        appendInput: (input) => invokeLocalAppRecord(CMD.aiRealtimeAppendInput, input as JsonObject),
        submitOwnerControl: (input) => invokeLocalAppRecord(CMD.aiRealtimeSubmitOwnerControl, input as JsonObject),
        subscribe: (input) => openEventStream(CMD.aiRealtimeSubscribe, input as JsonObject, (v) => parseSafeProjection(v, CMD.aiRealtimeSubscribe)),
        interruptOutput: (input) => invokeLocalAppRecord(CMD.aiRealtimeInterruptOutput, input as JsonObject),
        close: (input) => invokeLocalAppRecord(CMD.aiRealtimeClose, input as JsonObject),
      },
      videoSessions: {
        open: (input) => invokeLocalAppRecord(CMD.videoSessionOpen, input as JsonObject),
        submitFrame: (input) => invokeLocalAppRecord(CMD.videoSessionSubmit, input as JsonObject),
        read: (input) => invokeLocalAppRecord(CMD.videoSessionRead, input as JsonObject),
        close: (input) => invokeLocalAppRecord(CMD.videoSessionClose, input as JsonObject),
      },
    },
    aiConfig: {
      get: (query?: NimiAIConfigQuery): Promise<NimiAIConfigSnapshot> =>
        invokeChecked(CMD.aiConfigGet, query ?? {}, (value) => {
          const snapshot = parseSafeProjection(value, CMD.aiConfigGet);
          rejectPortableAppAIConfigFields(snapshot, CMD.aiConfigGet);
          return projectNimiLocalAppAIConfigSnapshot(snapshot);
        }),
      overwrite: (input: NimiAIConfigOverwriteInput): Promise<NimiAIConfigOverwriteResult> => {
        const slotId = input.slotId !== undefined ? validateAIConfigSlotId(input.slotId) : undefined;
        const payload = {
          ...(slotId !== undefined ? { slotId } : {}),
          expectedRevision: requiredText(input.expectedRevision, 'expectedRevision', CMD.aiConfigOverwrite),
          capabilities: canonicalAIConfigCapabilities(input.capabilities, CMD.aiConfigOverwrite),
        };
        return invokeChecked(CMD.aiConfigOverwrite, payload, (value) => {
          const result = parseSafeProjection(value, CMD.aiConfigOverwrite);
          rejectPortableAppAIConfigFields(result, CMD.aiConfigOverwrite);
          return projectNimiLocalAppAIConfigOverwrite(result);
        });
      },
      listOptions: (query: NimiAIConfigOptionsQuery): Promise<NimiAIConfigOptionsResult> => {
        const presetSlotId =
          query.kind === 'preset-voices' && query.slotId !== undefined
            ? validateAIConfigSlotId(query.slotId)
            : undefined;
        const payload =
          query.kind === 'preset-voices'
            ? {
                kind: query.kind,
                capabilityContract: '',
                search: '',
                ...(presetSlotId !== undefined ? { slotId: presetSlotId } : {}),
              }
            : {
                kind: query.kind,
                capabilityContract: requiredText(query.capabilityContract, 'capabilityContract', CMD.aiConfigLocalOptions),
                ...(query.kind === 'cloud-targets'
                  ? { connectorRef: requiredText(query.connectorRef, 'connectorRef', CMD.aiConfigLocalOptions) }
                  : {}),
                ...(query.kind === 'external-targets'
                  ? { executorRef: requiredText(query.executorRef, 'executorRef', CMD.aiConfigLocalOptions) }
                  : {}),
                search: query.search ?? '',
              };
        return invokeChecked(CMD.aiConfigLocalOptions, payload, (value) => {
          const result = parseSafeProjection(value, CMD.aiConfigLocalOptions);
          rejectPortableAppAIConfigFields(result, CMD.aiConfigLocalOptions);
          return projectNimiLocalAppAIConfigOptions(result);
        });
      },
      seedFromAccountDefault: (input: NimiAIConfigSeedInput): Promise<NimiAIConfigSeedResult> => {
        const payload = validateNimiLocalAppAIConfigSeedInput(input) as unknown as JsonObject;
        return invokeChecked(CMD.aiConfigSeedFromAccountDefault, payload, (value) => {
          const result = parseSafeProjection(value, CMD.aiConfigSeedFromAccountDefault);
          return projectNimiLocalAppAIConfigSeed(result);
        });
      },
      deleteSlot: (input: NimiAIConfigDeleteSlotInput): Promise<NimiAIConfigDeleteSlotResult> => {
        const payload = validateNimiLocalAppAIConfigDeleteSlotInput(input) as unknown as JsonObject;
        return invokeChecked(CMD.aiConfigDeleteSlot, payload, (value) => {
          const result = parseSafeProjection(value, CMD.aiConfigDeleteSlot);
          return projectNimiLocalAppAIConfigDeleteSlot(result);
        });
      },
    },
    storage: {
      readJson: (relativePath: string) =>
        invokeChecked(
          CMD.storageReadJson,
          { payload: { relativePath: canonicalStoragePath(relativePath, CMD.storageReadJson) } },
          (value) => parseSafeProjection(value, CMD.storageReadJson),
        ),
      writeJson: (relativePath: string, value: JsonValue) => {
        const normalizedPath = canonicalStoragePath(relativePath, CMD.storageWriteJson);
        if (new TextEncoder().encode(JSON.stringify(value)).byteLength > MAX_STORAGE_DOCUMENT_BYTES) {
          throw invalidInput(CMD.storageWriteJson, 'value exceeds the JSON document bound');
        }
        return invokeChecked(
          CMD.storageWriteJson,
          { payload: { relativePath: normalizedPath, value } },
          (res) => parseSafeProjection(res, CMD.storageWriteJson),
        );
      },
      removeJson: (relativePath: string) =>
        invokeChecked(
          CMD.storageRemoveJson,
          { payload: { relativePath: canonicalStoragePath(relativePath, CMD.storageRemoveJson) } },
          (value) => parseSafeProjection(value, CMD.storageRemoveJson),
        ),
      assets: {
        stat: (relativePath: string) =>
          invokeChecked(
            CMD.storageAssetStat,
            { payload: { relativePath: canonicalAssetPath(relativePath, CMD.storageAssetStat) } },
            (value) => parseSafeProjection(value, CMD.storageAssetStat) as unknown as NimiLocalAppAssetRecord,
          ),
        list: (input) =>
          invokeChecked(
            CMD.storageAssetList,
            { payload: { prefix: input.prefix, cursor: input.cursor ?? '', pageSize: input.pageSize ?? 0 } },
            (value) => parseSafeProjection(value, CMD.storageAssetList) as unknown as {
              readonly assets: readonly NimiLocalAppAssetRecord[];
              readonly nextCursor: string;
            },
          ),
        write: async (input) => {
          const opened = await invokeChecked(
            CMD.storageAssetWriteOpen,
            {
              payload: {
                relativePath: canonicalAssetPath(input.relativePath, CMD.storageAssetWriteOpen),
                mediaType: input.mediaType ?? '',
                overwrite: input.overwrite ?? false,
                ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }),
              },
            },
            (value) => requiredText(assertRecord(value, CMD.storageAssetWriteOpen).streamId, 'streamId', CMD.storageAssetWriteOpen),
          );
          let committed = false;
          try {
            for await (const chunk of assetBodyChunks(input.body, CMD.storageAssetWriteChunk)) {
              await invokeBridge(CMD.storageAssetWriteChunk, { payload: { streamId: opened, bodyChunk: chunk } });
            }
            const asset = await invokeChecked(
              CMD.storageAssetWriteCommit,
              { payload: { streamId: opened } },
              (value) => parseSafeProjection(value, CMD.storageAssetWriteCommit) as unknown as NimiLocalAppAssetRecord,
            );
            committed = true;
            return asset;
          } finally {
            if (!committed) {
              await invokeBridge(CMD.storageAssetWriteAbort, { payload: { streamId: opened } }).catch(() => undefined);
            }
          }
        },
        read: async (input): Promise<NimiLocalAppAssetReadResult> => {
          const opened = await invokeChecked(
            CMD.storageAssetReadOpen,
            {
              payload: {
                relativePath: canonicalAssetPath(input.relativePath, CMD.storageAssetReadOpen),
                ...(input.offset !== undefined ? { offset: input.offset } : {}),
                ...(input.length !== undefined ? { length: input.length } : {}),
              },
            },
            (value) => {
              const record = assertRecord(value, CMD.storageAssetReadOpen);
              return {
                streamId: requiredText(record.streamId, 'streamId', CMD.storageAssetReadOpen),
                asset: parseSafeProjection(record.asset, CMD.storageAssetReadOpen) as unknown as NimiLocalAppAssetRecord,
                range: parseSafeProjection(record.range, CMD.storageAssetReadOpen) as unknown as NimiLocalAppAssetReadResult['range'],
              };
            },
          );
          let closing: Promise<unknown> | undefined;
          const close = () =>
            (closing ??= invokeBridge(CMD.storageAssetReadClose, { payload: { streamId: opened.streamId } }).catch(() => undefined));
          const body: AsyncIterable<Uint8Array> = {
            [Symbol.asyncIterator]() {
              const reader = (async function* () {
                try {
                  for (;;) {
                    const next = await invokeChecked(
                      CMD.storageAssetReadNext,
                      { payload: { streamId: opened.streamId } },
                      (value) => assertRecord(value, CMD.storageAssetReadNext),
                    );
                    if (next.completed === true) return;
                    yield new Uint8Array(next.bodyChunk as Uint8Array);
                  }
                } finally {
                  await close();
                }
              })();
              return {
                next: () => reader.next(),
                return: async () => {
                  await close();
                  return reader.return(undefined);
                },
                throw: async (error) => {
                  await close();
                  return reader.throw(error);
                },
              };
            },
          };
          return Object.freeze({ asset: opened.asset, range: opened.range, body });
        },
        remove: (relativePath: string) =>
          invokeChecked(
            CMD.storageAssetRemove,
            { payload: { relativePath: canonicalAssetPath(relativePath, CMD.storageAssetRemove) } },
            (value) => parseSafeProjection(value, CMD.storageAssetRemove) as unknown as { readonly removed: boolean },
          ),
        move: (input) =>
          invokeChecked(
            CMD.storageAssetMove,
            {
              payload: {
                fromRelativePath: canonicalAssetPath(input.from, CMD.storageAssetMove),
                toRelativePath: canonicalAssetPath(input.to, CMD.storageAssetMove),
                overwrite: input.overwrite ?? false,
              },
            },
            (value) => parseSafeProjection(value, CMD.storageAssetMove) as unknown as NimiLocalAppAssetRecord,
          ),
        reveal: (relativePath: string) =>
          invokeChecked(
            CMD.storageAssetReveal,
            { payload: { relativePath: canonicalAssetPath(relativePath, CMD.storageAssetReveal) } },
            () => ({ revealed: true as const }),
          ),
        adoptArtifact: (input) =>
          invokeChecked(
            CMD.storageAssetAdopt,
            {
              payload: {
                artifactId: requiredText(input.artifactId, 'artifactId', CMD.storageAssetAdopt),
                relativePath: canonicalAssetPath(input.relativePath, CMD.storageAssetAdopt),
                overwrite: input.overwrite ?? false,
              },
            },
            (value) => parseSafeProjection(value, CMD.storageAssetAdopt) as unknown as NimiLocalAppAssetRecord,
          ),
      },
    },
    realm: {
      chat: {
        list: (input = {}) => invokeLocalAppRecord(CMD.realmChatList, input as JsonObject),
      },
      worldCore: {
        getCreationEligibility: () => invokeChecked(CMD.realmWorldCreationEligibilityGet, {}, (v) => parseSafeProjection(v, CMD.realmWorldCreationEligibilityGet)),
        list: (input = {}) => invokeChecked(CMD.realmWorldCoreList, { payload: input }, (v) => v as readonly JsonObject[]),
        create: (input) => invokeLocalAppRecord(CMD.realmWorldCoreCreate, input as JsonObject),
        get: (worldId) => invokeLocalAppRecord(CMD.realmWorldCoreGet, { worldId }),
        replace: (worldId, input) => invokeLocalAppRecord(CMD.realmWorldCoreReplace, { worldId, body: input }),
        listCharacters: (worldId, input = {}) => invokeChecked(CMD.realmWorldCharacterList, { payload: { worldId, ...input } }, (v) => v as readonly JsonObject[]),
        getCharacter: (characterId) => invokeLocalAppRecord(CMD.realmWorldCharacterGet, { characterId }),
        createCharacter: (worldId, input) => invokeLocalAppRecord(CMD.realmWorldCharacterCreate, { worldId, body: input }),
        replaceCharacter: (characterId, input) => invokeLocalAppRecord(CMD.realmWorldCharacterReplace, { characterId, body: input }),
        listEntities: (worldId, input = {}) => invokeChecked(CMD.realmWorldEntityList, { payload: { worldId, ...input } }, (v) => v as readonly JsonObject[]),
        getEntity: (entityId) => invokeLocalAppRecord(CMD.realmWorldEntityGet, { entityId }),
        createEntity: (worldId, input) => invokeLocalAppRecord(CMD.realmWorldEntityCreate, { worldId, body: input }),
        listRelationships: (worldId, input = {}) => invokeChecked(CMD.realmWorldRelationshipList, { payload: { worldId, ...input } }, (v) => v as readonly JsonObject[]),
        getRelationship: (relationshipId) => invokeLocalAppRecord(CMD.realmWorldRelationshipGet, { relationshipId }),
      },
      personaCharacter: {
        listOwned: (input = {}) => invokeChecked(CMD.realmPersonaCharacterListOwned, { payload: input }, (v) => v as readonly JsonObject[]),
        getOwned: (personaCharacterId) => invokeLocalAppRecord(CMD.realmPersonaCharacterGetOwned, { personaCharacterId }),
        create: (input) => invokeLocalAppRecord(CMD.realmPersonaCharacterCreate, input as unknown as JsonObject),
        replace: (input) => invokeLocalAppRecord(CMD.realmPersonaCharacterReplace, input as unknown as JsonObject),
        delete: (personaCharacterId) => invokeLocalAppRecord(CMD.realmPersonaCharacterDelete, { personaCharacterId }),
      },
      realtime: {
        open: () => invokeLocalAppRecord(CMD.realmRealtimeOpen, {}),
        subscribe: (input) => openEventStream(CMD.realmRealtimeSubscribe, input as JsonObject, (v) => parseSafeProjection(v, CMD.realmRealtimeSubscribe)),
        ack: (input) => invokeLocalAppRecord(CMD.realmRealtimeAck, input as JsonObject),
        closeSubscription: (input) => invokeLocalAppRecord(CMD.realmRealtimeSubscriptionClose, input as JsonObject),
        closeChannel: (input) => invokeLocalAppRecord(CMD.realmRealtimeChannelClose, input as JsonObject),
      },
    },
    agents: {
      listCharacters: (input) => invokeChecked(CMD.characterSourceList, input, (v) => assertRecord(v, CMD.characterSourceList)),
      connectCharacter: (input) => invokeChecked(CMD.characterSourceConnect, input, (v) => assertRecord(v, CMD.characterSourceConnect)),
      getIntroduction: (input) => invokeChecked(CMD.agentIntroductionGet, input, (v) => assertRecord(v, CMD.agentIntroductionGet)),
      listReferences: () =>
        invokeChecked(CMD.agentReferenceList, {}, (v) => {
          if (!Array.isArray(v)) throw new Error(`${CMD.agentReferenceList}: expected array`);
          return v as readonly {
            readonly agentBinding: string;
            readonly activityAgentRef: string;
            readonly agentHandle: NimiLocalAppAgentHandle;
            readonly displayName: string;
            readonly avatarUrl: string | null;
          }[];
        }),
    },
    agentConfigure: {
      conversationContext: {
        update: (input) => invokeLocalAppRecord(CMD.agentUpdateConversationContext, input as unknown as JsonObject),
      },
      manager: {
        snapshot: (input) => invokeLocalAppRecord(CMD.agentManagerSnapshot, input as unknown as JsonObject),
      },
      sharedAIConfig: {
        get: (): Promise<NimiSharedLocalAgentAIConfigSnapshot> =>
          invokeChecked(CMD.sharedAgentAIConfigGet, {}, (value) =>
            projectNimiLocalAppSharedAgentAIConfigSnapshot(parseSafeProjection(value, CMD.sharedAgentAIConfigGet)),
          ),
        overwrite: (input: NimiAIConfigOverwriteInput): Promise<NimiSharedLocalAgentAIConfigOverwriteResult> =>
          invokeChecked(
            CMD.sharedAgentAIConfigOverwrite,
            {
              payload: {
                expectedRevision: input.expectedRevision,
                capabilities: canonicalAIConfigCapabilities(input.capabilities, CMD.sharedAgentAIConfigOverwrite),
              },
            },
            (value) =>
              projectNimiLocalAppSharedAgentAIConfigOverwrite(
                parseSafeProjection(value, CMD.sharedAgentAIConfigOverwrite),
              ),
          ),
        listOptions: (query: NimiSharedLocalAgentAIConfigOptionsQuery): Promise<NimiSharedLocalAgentAIConfigOptionsResult> => {
          const voiceQuery = query.kind === 'preset-voices' || query.kind === 'voice-assets';
          return invokeChecked(
            CMD.sharedAgentAIConfigLocalOptions,
            {
              kind: query.kind,
              capabilityContract: voiceQuery ? '' : query.capabilityContract,
              ...(query.kind === 'cloud-targets' ? { connectorRef: query.connectorRef } : {}),
              ...(query.kind === 'external-targets' ? { executorRef: query.executorRef } : {}),
              search: voiceQuery ? '' : (query.search ?? ''),
            },
            (value) =>
              projectNimiLocalAppSharedAgentAIConfigOptions(
                parseSafeProjection(value, CMD.sharedAgentAIConfigLocalOptions),
              ),
          );
        },
      },
      autonomy: {
        snapshot: (input) => invokeLocalAppRecord(CMD.agentAutonomySnapshot, input as unknown as JsonObject),
        update: (input) => invokeLocalAppRecord(CMD.agentUpdateAutonomy, input as unknown as JsonObject),
      },
      presentation: {
        snapshot: (input) => invokeLocalAppRecord(CMD.agentPresentationSnapshot, input as unknown as JsonObject),
        readAsset: (input) => invokeLocalAppRecord(CMD.agentPresentationReadAsset, input as unknown as JsonObject),
        commit: (input) => invokeLocalAppRecord(CMD.agentCommitPresentation, input as unknown as JsonObject),
      },
      memory: {
        inspect: (input) => invokeLocalAppRecord(CMD.agentMemoryInspect, input as unknown as JsonObject),
        correct: (input) => invokeLocalAppRecord(CMD.agentMemoryCorrect, input as unknown as JsonObject),
        forget: (input) => invokeLocalAppRecord(CMD.agentMemoryForget, input as unknown as JsonObject),
        setEnabled: (input) => invokeLocalAppRecord(CMD.agentMemorySwitch, input as unknown as JsonObject),
        deleteAll: (input) => invokeLocalAppRecord(CMD.agentMemoryDelete, input as unknown as JsonObject),
      },
    },
    agentWork: {
      listReferences: async () => (await invokeLocalAppRecord(CMD.agentWorkReferenceList, {})).references,
      start: (input) => invokeLocalAppRecord(CMD.agentWorkStart, input as unknown as JsonObject),
      get: (input) => invokeLocalAppRecord(CMD.agentWorkGet, input as unknown as JsonObject),
      status: (input) => invokeLocalAppRecord(CMD.agentWorkStatus, input as unknown as JsonObject),
      listToolCalls: (input) => invokeLocalAppRecord(CMD.agentWorkToolCallsList, input as unknown as JsonObject),
      submitToolResult: (input) => invokeLocalAppRecord(CMD.agentWorkToolResultSubmit, input as unknown as JsonObject),
      cancel: (input) => invokeLocalAppRecord(CMD.agentWorkCancel, input as unknown as JsonObject),
      subscribe: (input) => openPullStream(CMD.agentWorkSubscribe, input as unknown as JsonObject),
    },
    integration: {
      listCatalog: () => invokeLocalAppRecord(CMD.integrationListCatalog, {}),
      listConnections: () => invokeLocalAppRecord(CMD.integrationListConnections, {}),
      invoke: (input) => invokeLocalAppRecord(CMD.integrationInvoke, input as unknown as JsonObject),
      getCall: (input) => invokeLocalAppRecord(CMD.integrationGetCall, input as unknown as JsonObject),
      listCalls: (input) => invokeLocalAppRecord(CMD.integrationListCalls, input as unknown as JsonObject),
      cancelCall: (input) => invokeLocalAppRecord(CMD.integrationCancelCall, input as unknown as JsonObject),
      registerProvider: (input) => invokeLocalAppRecord(CMD.integrationRegisterProvider, input as unknown as JsonObject),
      unregisterProvider: (input) => invokeLocalAppRecord(CMD.integrationUnregisterProvider, input as unknown as JsonObject),
      pollProvider: (input) => invokeLocalAppRecord(CMD.integrationPollProvider, input as unknown as JsonObject),
      completeProvider: (input) => invokeLocalAppRecord(CMD.integrationCompleteProvider, input as unknown as JsonObject),
      getManagement: () => invokeLocalAppRecord(CMD.integrationGetManagement, {}),
      putConnection: (input) => invokeLocalAppRecord(CMD.integrationPutConnection, input as unknown as JsonObject),
      removeConnection: (input) => invokeLocalAppRecord(CMD.integrationRemoveConnection, input as unknown as JsonObject),
      setPermission: (input) => invokeLocalAppRecord(CMD.integrationSetPermission, input as unknown as JsonObject),
      startConnectionSetup: (input) => invokeLocalAppRecord(CMD.integrationStartConnectionSetup, input as unknown as JsonObject),
      getConnectionSetup: (input) => invokeLocalAppRecord(CMD.integrationGetConnectionSetup, input as unknown as JsonObject),
      submitConnectionSetup: (input) => invokeLocalAppRecord(CMD.integrationSubmitConnectionSetup, input as unknown as JsonObject),
      cancelConnectionSetup: (input) => invokeLocalAppRecord(CMD.integrationCancelConnectionSetup, input as unknown as JsonObject),
    },
    conversation: {
      cancelFollowUp: (input: NimiLocalAppConversationFollowUpCancelInput) =>
        invokeLocalAppRecord(CMD.conversationFollowUpCancel, input as unknown as JsonObject),
      open: (input) => invokeLocalAppRecord(CMD.conversationOpen, input as unknown as JsonObject),
      send: (input) => {
        const record = input as unknown as JsonObject;
        if (record.retryOfTurnId !== undefined) {
          return invokeLocalAppRecord(CMD.conversationSendTurn, record);
        }
        return invokeLocalAppRecord(CMD.conversationSendTurn, {
          ...record,
          parts: validateNimiLocalAppConversationInputParts(record.parts as never),
          ...(record.quote !== undefined
            ? { quote: validateNimiLocalAppConversationQuoteInput(record.quote as NimiLocalAppConversationQuoteInput) }
            : {}),
        });
      },
      uploadAttachment: (input) =>
        invokeLocalAppRecord(CMD.conversationAttachmentUpload, {
          ...input,
          bytes: copyNimiLocalAppBytes(input.bytes),
        }),
      readArtifact: (input) =>
        invokeChecked(CMD.conversationArtifactRead, { payload: input }, (value) => {
          const record = assertRecord(value, CMD.conversationArtifactRead);
          assertProjectionKeys(record, ['artifactId', 'bytes', 'mimeType', 'byteLength'], CMD.conversationArtifactRead, 'artifact read');
          return Object.freeze({
            artifactId: requiredText(record.artifactId, 'artifactId', CMD.conversationArtifactRead),
            bytes: exactNimiLocalAppBytes(record.bytes as Uint8Array),
            mimeType: requiredText(record.mimeType, 'mimeType', CMD.conversationArtifactRead, 128),
            byteLength: record.byteLength as number,
          });
        }),
      transcribeVoice: (input, options) => {
        const operation = invokeLocalAppRecord(CMD.conversationVoiceTranscribe, {
          ...input,
          audioBytes: copyNimiLocalAppBytes(input.audioBytes),
        });
        const signal = options?.signal;
        if (!signal) return operation;
        return new Promise((resolve, reject) => {
          let settled = false;
          const finish = (cb: () => void) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            cb();
          };
          const onAbort = () => {
            void invokeBridge(CMD.conversationVoiceTranscribe, {
              payload: { action: 'cancel', requestId: input.requestId },
            }).catch(() => undefined);
            const error = new Error('Local-app conversation voice transcription was canceled.');
            error.name = 'AbortError';
            finish(() => reject(error));
          };
          signal.addEventListener('abort', onAbort, { once: true });
          operation.then(
            (v) => finish(() => resolve(v)),
            (e) => finish(() => reject(e)),
          );
        });
      },
      renderVoice: (input) => invokeLocalAppRecord(CMD.conversationVoiceRender, input as unknown as JsonObject),
      interruptTurn: (input) => invokeLocalAppRecord(CMD.conversationInterruptTurn, input as unknown as JsonObject),
      subscribe: (input) =>
        openEventStream(CMD.conversationSubscribe, input as unknown as JsonObject, (event) => {
          parseSafeProjection(event, CMD.conversationSubscribe);
          return projectNimiLocalAppConversationEvent(event);
        }),
      snapshot: (input) =>
        invokeChecked(CMD.conversationSnapshot, { payload: input }, (value) => {
          parseSafeProjection(value, CMD.conversationSnapshot);
          return projectNimiLocalAppConversationSnapshot(value);
        }),
      readMessage: (input) =>
        invokeChecked(CMD.conversationMessageRead, { payload: input }, (value) =>
          projectNimiLocalAppConversationMessageReadResult(value),
        ),
    },
    embodiment: {
      snapshot: (input) => invokeLocalAppRecord(CMD.embodimentSnapshot, input as unknown as JsonObject),
      subscribe: (input) => openPullStream(CMD.embodimentSubscribe, input as unknown as JsonObject),
    },
    activity: {
      put: (input) => invokeLocalAppRecord(CMD.activityPut, validateNimiAppActivityShellPutInput(input) as unknown as JsonObject),
      list: (input) => invokeLocalAppRecord(CMD.activityList, validateNimiAppActivityShellListInput(input) as unknown as JsonObject),
      subscribe: (input) => openPullStream(CMD.activitySubscribe, input as unknown as JsonObject),
      markRead: (input) => invokeLocalAppRecord(CMD.activityMarkRead, input as unknown as JsonObject),
      open: (input) => invokeLocalAppRecord(CMD.activityOpen, input as unknown as JsonObject),
      openRequests: {
        subscribe: () => openPullStream(CMD.activityOpenRequestsSubscribe, {}),
        complete: (input) => invokeLocalAppRecord(CMD.activityOpenRequestComplete, input as unknown as JsonObject),
      },
    },
    agentRealtime: {
      open: (input) => invokeLocalAppRecord(CMD.agentRealtimeOpen, input as JsonObject),
      appendInput: (input) => invokeLocalAppRecord(CMD.agentRealtimeAppendInput, input as JsonObject),
      subscribe: (input) => openEventStream(CMD.agentRealtimeSubscribe, input as JsonObject, (v) => parseSafeProjection(v, CMD.agentRealtimeSubscribe)),
      status: (input) => invokeLocalAppRecord(CMD.agentRealtimeStatus, input as JsonObject),
      interruptOutput: (input) => invokeLocalAppRecord(CMD.agentRealtimeInterruptOutput, input as JsonObject),
      close: (input) => invokeLocalAppRecord(CMD.agentRealtimeClose, input as JsonObject),
    },
  };
}
