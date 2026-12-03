import { parseNimiAppRerankSpec } from '@nimiplatform/kit/core/sdk-contract';
import { validateAIConfigEdit } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiAppCharacterQuery, validateNimiAppCharacterConnect } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppAgentWorkStart, validateNimiLocalAppAgentWorkScope, validateNimiLocalAppAgentWorkToolResult, validateNimiLocalAppAgentWorkSubscribe, validateNimiLocalAppIntegrationInput, type NimiLocalAppIntegrationMethod } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppMusicGenerateSpec, validateNimiLocalAppMusicTranscribeSpec, validateNimiLocalAppVoiceConvertSpec } from '@nimiplatform/kit/core/sdk-contract';
import { Buffer } from 'node:buffer';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { validateNimiLocalAppTextInput } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppArtifactUploadShellInput } from '@nimiplatform/kit/core/sdk-contract';
import { isNimiLocalAppByteView } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppConversationQuoteInput } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppTextDecideShellSpec } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppSpeakerEmbedSpec } from '@nimiplatform/kit/core/sdk-contract';
import {
  NimiElectronLocalAppHostError,
  type NimiElectronLocalAppHost,
  type NimiElectronLocalAppJson,
  type NimiElectronLocalAppRecord,
} from './local-app-host.js';
import { NimiElectronShellHostError } from './types.js';

const AIC_COMMANDS = {
  textTurnStream: NIMI_STANDARD_SHELL_COMMANDS['local-app.textTurnStream'],
  scenarioExecute: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
  scenarioJobSubmit: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
  scenarioJobGet: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobGet'],
  scenarioJobSubscribe: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubscribe'],
  scenarioJobCancel: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobCancel'],
  artifactRead: NIMI_STANDARD_SHELL_COMMANDS['local-app.artifactRead'],
  artifactUpload: NIMI_STANDARD_SHELL_COMMANDS['local-app.artifactUpload'],
  voiceAssetsList: NIMI_STANDARD_SHELL_COMMANDS['local-app.voiceAssetsList'],
  voiceAssetsDelete: NIMI_STANDARD_SHELL_COMMANDS['local-app.voiceAssetsDelete'],
} as const;

const MAX_IDENTIFIER_LENGTH = 512;
const MAX_TEXT_CANDIDATE_MESSAGES = 8;
const MAX_TEXT_CANDIDATE_MESSAGE_BYTES = 32 * 1024;
const MAX_TEXT_CANDIDATE_PROMPT_BYTES = 64 * 1024;
const MAX_TEXT_CANDIDATE_TOKENS = 4096;
const LOCAL_APP_PRESENTATION_COMMIT_MAX_BYTES = 32 * 1024 * 1024;
const FORBIDDEN_PORTABLE_APP_AI_CONFIG_FIELDS = new Set([
  'account', 'accountid', 'accesstoken', 'apipromptjson', 'authorization', 'baseurl',
  'bearertoken', 'binding', 'bindingid', 'connectorgrant', 'connectorgrantid',
  'credential', 'custody', 'custodymaterial', 'grantid', 'owner', 'appid',
  'providercredential', 'refreshtoken', 'targetrevision', 'token',
]);
const FORBIDDEN_RENDERER_FIELDS = new Set([
  'endpoint', 'authorization', 'token', 'localAppPrincipalId', 'localAppRecordId',
  'trustClass', 'provenanceRevision', 'launchLease', 'bootstrap', 'processId',
  'sessionId', 'sessionProof', 'accountId', 'grantId', 'runtimeBootEpoch',
  'registeredAppSubject', 'registrationHandle', 'sourceGeneration', 'declarationGeneration',
  'accountGeneration', 'snapshot', 'snapshotId', 'credential', 'peerProof', 'appOperationId',
  'operationId', 'appAccessDomainId', 'domainId', 'classification', 'subject', 'account',
]);

type RendererLocalAppHostMethod = Exclude<
  keyof NimiElectronLocalAppHost,
  | 'renewTechnicalSession'
  | 'avatarHostTargetResolve'
  | 'conversationStreamNext' | 'conversationStreamClose'
  | 'realtimeStreamNext' | 'realtimeStreamClose'
  | 'activityStreamNext' | 'activityStreamClose'
  | 'agentSessionUnary' | 'agentSessionStreamOpen'
  | 'agentSessionStreamNext' | 'agentSessionStreamClose'
  | 'textTurnStreamNext' | 'textTurnStreamClose'
  | 'scenarioJobStreamNext' | 'scenarioJobStreamClose'
>;

const ACTIVE_CONVERSATION_STREAMS = new WeakMap<NimiElectronLocalAppHost, Set<string>>();
const ACTIVE_SCENARIO_STREAMS = new WeakMap<
  NimiElectronLocalAppHost,
  Map<string, 'textTurnSubscribe' | 'scenarioJobSubscribe'>
>();
const ACTIVE_REALTIME_STREAMS = new WeakMap<NimiElectronLocalAppHost, Set<string>>();
// Renderer-owned App activity pull streams by kind. Host-private open streams
// are never registered here, so renderer code cannot pull or close them.
const ACTIVE_ACTIVITY_STREAMS = new WeakMap<NimiElectronLocalAppHost, Map<string, 'changes' | 'deliveries'>>();
// In-flight synchronous Scenario calls per Host and renderer sender. A renderer
// call correlation only names its own call for cancel; the Host generates the
// native call identity.
type ActiveScenarioExecution = { readonly controller: AbortController };
const ACTIVE_SCENARIO_EXECUTIONS = new WeakMap<
  NimiElectronLocalAppHost,
  Map<object, Map<string, ActiveScenarioExecution>>
>();
const DEFAULT_SCENARIO_EXECUTION_SENDER: object = Object.freeze({});
const SCENARIO_EXECUTIONS_INVALIDATED: object = Object.freeze({});
const MAX_SCENARIO_EXECUTIONS_PER_SENDER = 32;
let scenarioExecutionSequence = 0;
const MAX_SCENARIO_EXECUTE_TIMEOUT_MS = 120_000;

const COMMAND_METHODS = new Map<string, RendererLocalAppHostMethod>([
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.sessionStatus'], 'sessionStatus'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigGet'], 'aiConfigGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigOverwrite'], 'aiConfigOverwrite'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigLocalOptions'], 'aiConfigLocalOptions'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.textGenerateCandidate'], 'textGenerateCandidate'],
  [AIC_COMMANDS.textTurnStream, 'textTurnSubscribe'],
  [AIC_COMMANDS.scenarioExecute, 'scenarioExecute'],
  [AIC_COMMANDS.scenarioJobSubmit, 'scenarioJobSubmit'],
  [AIC_COMMANDS.scenarioJobGet, 'scenarioJobGet'],
  [AIC_COMMANDS.scenarioJobSubscribe, 'scenarioJobSubscribe'],
  [AIC_COMMANDS.scenarioJobCancel, 'scenarioJobCancel'],
  [AIC_COMMANDS.artifactRead, 'artifactRead'],
  [AIC_COMMANDS.artifactUpload, 'artifactUpload'],
  [AIC_COMMANDS.voiceAssetsList, 'voiceAssetsList'],
  [AIC_COMMANDS.voiceAssetsDelete, 'voiceAssetsDelete'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreList'], 'realmWorldCoreList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreCreate'], 'realmWorldCoreCreate'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCreationEligibilityGet'], 'realmWorldCreationEligibilityGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreGet'], 'realmWorldCoreGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreReplace'], 'realmWorldCoreReplace'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterList'], 'realmWorldCharacterList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterGet'], 'realmWorldCharacterGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterCreate'], 'realmWorldCharacterCreate'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterReplace'], 'realmWorldCharacterReplace'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityList'], 'realmWorldEntityList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityGet'], 'realmWorldEntityGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityCreate'], 'realmWorldEntityCreate'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldRelationshipList'], 'realmWorldRelationshipList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldRelationshipGet'], 'realmWorldRelationshipGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterListOwned'], 'realmPersonaCharacterListOwned'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterGetOwned'], 'realmPersonaCharacterGetOwned'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterCreate'], 'realmPersonaCharacterCreate'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterReplace'], 'realmPersonaCharacterReplace'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterDelete'], 'realmPersonaCharacterDelete'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmChatList'], 'realmChatList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeOpen'], 'realmRealtimeOpen'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscribe'], 'realmRealtimeSubscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeAck'], 'realmRealtimeAck'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscriptionClose'], 'realmRealtimeSubscriptionClose'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeChannelClose'], 'realmRealtimeChannelClose'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentIntroductionGet'], 'agentIntroductionGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.characterSourceList'], 'characterSourceList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.characterSourceConnect'], 'characterSourceConnect'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentReferenceList'], 'agentReferenceList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkReferenceList'], 'agentWorkReferenceList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkStart'], 'agentWorkStart'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkGet'], 'agentWorkGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkStatus'], 'agentWorkStatus'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkToolCallsList'], 'agentWorkToolCallsList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkToolResultSubmit'], 'agentWorkToolResultSubmit'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkCancel'], 'agentWorkCancel'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkSubscribe'], 'agentWorkSubscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListCatalog'], 'integrationListCatalog'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListConnections'], 'integrationListConnections'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationInvoke'], 'integrationInvoke'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetCall'], 'integrationGetCall'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListCalls'], 'integrationListCalls'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCancelCall'], 'integrationCancelCall'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationRegisterProvider'], 'integrationRegisterProvider'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationUnregisterProvider'], 'integrationUnregisterProvider'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPollProvider'], 'integrationPollProvider'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCompleteProvider'], 'integrationCompleteProvider'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetManagement'], 'integrationGetManagement'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPutConnection'], 'integrationPutConnection'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationRemoveConnection'], 'integrationRemoveConnection'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationSetPermission'], 'integrationSetPermission'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationStartConnectionSetup'], 'integrationStartConnectionSetup'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetConnectionSetup'], 'integrationGetConnectionSetup'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationSubmitConnectionSetup'], 'integrationSubmitConnectionSetup'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCancelConnectionSetup'], 'integrationCancelConnectionSetup'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationOpen'], 'conversationOpen'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSendTurn'], 'conversationSendTurn'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationAttachmentUpload'], 'conversationAttachmentUpload'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationArtifactRead'], 'conversationArtifactRead'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationVoiceTranscribe'], 'conversationVoiceTranscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationVoiceRender'], 'conversationVoiceRender'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationInterruptTurn'], 'conversationInterruptTurn'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSubscribe'], 'conversationSubscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSnapshot'], 'conversationSnapshot'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationMessageRead'], 'conversationMessageRead'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSnapshot'], 'embodimentSnapshot'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'], 'embodimentSubscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.activityPut'], 'activityPut'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.activityList'], 'activityList'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.activitySubscribe'], 'activitySubscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.activityMarkRead'], 'activityMarkRead'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpen'], 'activityOpen'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpenRequestsSubscribe'], 'activityOpenDeliveriesSubscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpenRequestComplete'], 'activityOpenDeliveryComplete'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeOpen'], 'aiRealtimeOpen'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionOpen'], 'videoSessionOpen'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionSubmit'], 'videoSessionSubmit'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionRead'], 'videoSessionRead'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionClose'], 'videoSessionClose'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeAppendInput'], 'aiRealtimeAppendInput'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeSubmitOwnerControl'], 'aiRealtimeSubmitOwnerControl'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeSubscribe'], 'aiRealtimeSubscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeInterruptOutput'], 'aiRealtimeInterruptOutput'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeClose'], 'aiRealtimeClose'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeOpen'], 'agentRealtimeOpen'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeAppendInput'], 'agentRealtimeAppendInput'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeSubscribe'], 'agentRealtimeSubscribe'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeStatus'], 'agentRealtimeStatus'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeInterruptOutput'], 'agentRealtimeInterruptOutput'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeClose'], 'agentRealtimeClose'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigGet'], 'sharedAgentAIConfigGet'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigOverwrite'], 'sharedAgentAIConfigOverwrite'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigLocalOptions'], 'sharedAgentAIConfigLocalOptions'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentManagerSnapshot'], 'agentManagerSnapshot'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUtopiaSnapshot'], 'agentUtopiaSnapshot'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUtopiaUpdate'], 'agentUtopiaUpdate'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentAutonomySnapshot'], 'agentAutonomySnapshot'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUpdateAutonomy'], 'agentUpdateAutonomy'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationFollowUpCancel'], 'conversationFollowUpCancel'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUpdateConversationContext'], 'agentUpdateConversationContext'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentPresentationSnapshot'], 'agentPresentationSnapshot'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentPresentationReadAsset'], 'agentPresentationReadAsset'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentCommitPresentation'], 'agentCommitPresentation'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryInspect'], 'agentMemoryInspect'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryCorrect'], 'agentMemoryCorrect'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryForget'], 'agentMemoryForget'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemorySwitch'], 'agentMemorySwitch'],
  [NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryDelete'], 'agentMemoryDelete'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'], 'storageReadJson'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'], 'storageWriteJson'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.removeJson'], 'storageRemoveJson'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetStat'], 'assetStat'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetList'], 'assetList'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteOpen'], 'assetWriteOpen'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteChunk'], 'assetWriteChunk'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteCommit'], 'assetWriteCommit'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteAbort'], 'assetWriteAbort'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadOpen'], 'assetReadOpen'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadNext'], 'assetReadNext'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadClose'], 'assetReadClose'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetRemove'], 'assetRemove'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetMove'], 'assetMove'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetReveal'], 'assetReveal'],
  [NIMI_STANDARD_SHELL_COMMANDS['storage.assetAdopt'], 'assetAdopt'],
]);

export function isElectronLocalAppCommand(command: string): boolean {
  return COMMAND_METHODS.has(command);
}

/** True for the synchronous Scenario command, whose cancel must not wait behind its own call. */
export function isElectronLocalAppScenarioExecute(command: string): boolean {
  return COMMAND_METHODS.get(command) === 'scenarioExecute';
}

const CANCELABLE_METHODS: ReadonlySet<RendererLocalAppHostMethod> = new Set<RendererLocalAppHostMethod>([
  'textTurnSubscribe', 'scenarioExecute', 'scenarioJobSubscribe', 'conversationVoiceTranscribe',
  'conversationSubscribe', 'activitySubscribe', 'activityOpenDeliveriesSubscribe', 'agentWorkSubscribe',
  'embodimentSubscribe', 'aiRealtimeSubscribe', 'agentRealtimeSubscribe', 'realmRealtimeSubscribe',
]);

/**
 * A cancel or close ends work that was already admitted. It must stay
 * reachable while a data-root switch waits for that work to settle.
 */
export function isElectronLocalAppCancel(command: string, payload: Readonly<Record<string, unknown>>): boolean {
  const method = COMMAND_METHODS.get(command);
  return method !== undefined && CANCELABLE_METHODS.has(method) && payload.action === 'cancel';
}

/** Waits must leave the root gate free for cancellation and invalidation. */
export function isElectronLocalAppPullWait(command: string, payload: Readonly<Record<string, unknown>>): boolean {
  const method = COMMAND_METHODS.get(command);
  return method === 'integrationPollProvider'
    || ((method === 'activitySubscribe' || method === 'activityOpenDeliveriesSubscribe' || method === 'agentWorkSubscribe') && payload.action === 'next');
}

export async function dispatchElectronLocalAppCommand(input: {
  readonly host: NimiElectronLocalAppHost | undefined;
  readonly command: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly sendEvent?: (eventName: string, payload: NimiElectronLocalAppRecord) => void;
  /** Renderer sender that owns in-flight call correlations. */
  readonly sender?: object;
  /** Host operation gate applied to the native call after its cancel handle is registered. */
  readonly operationGate?: <T>(operation: () => Promise<T>) => Promise<T>;
}): Promise<unknown> {
  const method = COMMAND_METHODS.get(input.command);
  if (!method) throw invalidPayload(input.command, 'unknown local-app operation');
  if (method === 'integrationPutConnection') { const { endpoint: _endpoint, secret: _secret, ...scope } = input.payload; assertNoForbiddenAuthority(scope, input.command); }
  else assertNoForbiddenAuthority(input.payload, input.command);
  let payload: NimiElectronLocalAppRecord;
  try { payload = validatePayload(method, input.payload, input.command); }
  catch (error) {
    if (error instanceof NimiElectronShellHostError) throw error;
    throw invalidPayload(input.command, 'local-app input violates its typed contract');
  }
  if (!input.host) throw carrierRequired(input.command);
  try {
    if (method === 'sessionStatus') return await input.host.sessionStatus();
    if (method === 'realmWorldCreationEligibilityGet') return await input.host.realmWorldCreationEligibilityGet();
    if (method === 'aiConfigGet') return await input.host.aiConfigGet(payload);
    if (method === 'aiConfigOverwrite') return await input.host.aiConfigOverwrite(payload);
    if (method === 'aiConfigLocalOptions') return await input.host.aiConfigLocalOptions(payload);
    if (method === 'agentReferenceList') return await input.host.agentReferenceList();
    if (method === 'realmRealtimeOpen') return await input.host.realmRealtimeOpen();
    if (method === 'sharedAgentAIConfigGet') return await input.host.sharedAgentAIConfigGet();
    if (method === 'sharedAgentAIConfigLocalOptions') return await input.host.sharedAgentAIConfigLocalOptions(payload);
    if (method === 'storageReadJson') return await input.host.storageReadJson(payload);
    if (method === 'storageWriteJson') return await input.host.storageWriteJson(payload);
    if (method === 'storageRemoveJson') return await input.host.storageRemoveJson(payload);
    if (method === 'assetStat') return await input.host.assetStat(payload);
    if (method === 'assetList') return await input.host.assetList(payload);
    if (method === 'assetWriteOpen') return await input.host.assetWriteOpen(payload);
    if (method === 'assetWriteChunk') return await input.host.assetWriteChunk(payload as Readonly<Record<string, unknown>>);
    if (method === 'assetWriteCommit') return await input.host.assetWriteCommit(payload);
    if (method === 'assetWriteAbort') return await input.host.assetWriteAbort(payload);
    if (method === 'assetReadOpen') return await input.host.assetReadOpen(payload);
    if (method === 'assetReadNext') return await input.host.assetReadNext(payload);
    if (method === 'assetReadClose') return await input.host.assetReadClose(payload);
    if (method === 'assetRemove') return await input.host.assetRemove(payload);
    if (method === 'assetMove') return await input.host.assetMove(payload);
    if (method === 'assetReveal') return await input.host.assetReveal(payload);
    if (method === 'assetAdopt') return await input.host.assetAdopt(payload);
    if (method === 'scenarioExecute') {
      return await dispatchScenarioExecute(input.host, input.sender ?? DEFAULT_SCENARIO_EXECUTION_SENDER, payload, input.operationGate);
    }
    if (method === 'textTurnSubscribe' || method === 'scenarioJobSubscribe') {
      const streams = activeScenarioStreams(input.host);
      if (payload.action === 'cancel') {
        const subscriptionId = String(payload.subscriptionId);
        // The pump removes a naturally completed stream before notifying
        // the renderer. Iterator cleanup can arrive after that completion.
        if (!streams.delete(subscriptionId)) return { subscriptionId, closed: false };
        const result = method === 'textTurnSubscribe'
          ? await input.host.textTurnStreamClose({ streamId: subscriptionId })
          : await input.host.scenarioJobStreamClose({ streamId: subscriptionId });
        return { subscriptionId, closed: result.closed };
      }
      if (!input.sendEvent) throw carrierRequired(input.command);
      const opened = method === 'textTurnSubscribe'
        ? await input.host.textTurnSubscribe(payload)
        : await input.host.scenarioJobSubscribe(payload);
      const subscriptionId = String(opened.streamId);
      const eventName = `local-app-ai.${subscriptionId}`;
      streams.set(subscriptionId, method);
      const pumpTimer = setTimeout(() => {
        void pumpScenarioStream(
          input.host!, method, subscriptionId, eventName, input.sendEvent!, input.command,
        );
      }, 0);
      pumpTimer.unref?.();
      return { subscriptionId, eventName };
    }
    if (method === 'conversationSubscribe') {
      if (payload.action === 'cancel') {
        const subscriptionId = String(payload.subscriptionId);
        activeConversationStreams(input.host).delete(subscriptionId);
        const result = await input.host.conversationStreamClose({ streamId: subscriptionId });
        return { subscriptionId, closed: result.closed };
      }
      if (!input.sendEvent) throw carrierRequired(input.command);
      const opened = await input.host.conversationSubscribe(payload);
      const subscriptionId = String(opened.streamId);
      const eventName = `local-app-conversation.${subscriptionId}`;
      activeConversationStreams(input.host).add(subscriptionId);
      const pumpTimer = setTimeout(() => {
        void pumpConversationStream(input.host!, subscriptionId, eventName, input.sendEvent!, input.command);
      }, 0);
      pumpTimer.unref?.();
      return { subscriptionId, eventName };
    }
    if (method === 'activitySubscribe' || method === 'activityOpenDeliveriesSubscribe') {
      const kind = method === 'activitySubscribe' ? 'changes' : 'deliveries';
      const streams = activeActivityStreams(input.host);
      if (payload.action === 'cancel' || payload.action === 'next') {
        const subscriptionId = String(payload.subscriptionId);
        if (streams.get(subscriptionId) !== kind) throw new NimiElectronLocalAppHostError('invalid-payload', false);
        if (payload.action === 'cancel') {
          streams.delete(subscriptionId);
          const result = await input.host.activityStreamClose({ streamId: subscriptionId });
          return { subscriptionId, closed: result.closed };
        }
        const result = await input.host.activityStreamNext({ streamId: subscriptionId });
        if (result.completed === true) {
          streams.delete(subscriptionId);
        } else if (!isActivityStreamEvent(kind, result.event)) {
          streams.delete(subscriptionId);
          await input.host.activityStreamClose({ streamId: subscriptionId }).catch(() => undefined);
          throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
        }
        return { subscriptionId, ...result };
      }
      const opened = method === 'activitySubscribe'
        ? await input.host.activitySubscribe(payload)
        : await input.host.activityOpenDeliveriesSubscribe(payload);
      const subscriptionId = String(opened.streamId);
      streams.set(subscriptionId, kind);
      return { subscriptionId };
    }
    if (method === 'embodimentSubscribe' || method === 'agentWorkSubscribe') {
      if (payload.action === 'cancel') {
        const subscriptionId = String(payload.subscriptionId);
        activeRealtimeStreams(input.host).delete(subscriptionId);
        const result = await input.host.realtimeStreamClose({ streamId: subscriptionId });
        return { subscriptionId, closed: result.closed };
      }
      if (payload.action === 'next') {
        const subscriptionId = String(payload.subscriptionId);
        const result = await input.host.realtimeStreamNext({ streamId: subscriptionId });
        if (result.completed === true) activeRealtimeStreams(input.host).delete(subscriptionId);
        return { subscriptionId, ...result };
      }
      const opened = method === 'agentWorkSubscribe' ? await input.host.agentWorkSubscribe(payload) : await input.host.embodimentSubscribe(payload);
      const subscriptionId = String(opened.streamId);
      activeRealtimeStreams(input.host).add(subscriptionId);
      return { subscriptionId };
    }
    if (method === 'aiRealtimeSubscribe' || method === 'agentRealtimeSubscribe' || method === 'realmRealtimeSubscribe') {
      if (payload.action === 'cancel') {
        const subscriptionId = String(payload.subscriptionId);
        activeRealtimeStreams(input.host).delete(subscriptionId);
        const result = await input.host.realtimeStreamClose({ streamId: subscriptionId });
        return { subscriptionId, closed: result.closed };
      }
      if (!input.sendEvent) throw carrierRequired(input.command);
	  const opened = method === 'aiRealtimeSubscribe'
		? await input.host.aiRealtimeSubscribe(payload)
		: method === 'agentRealtimeSubscribe'
		  ? await input.host.agentRealtimeSubscribe(payload)
		  : await input.host.realmRealtimeSubscribe(payload);
      const subscriptionId = String(opened.streamId);
      const eventName = `local-app-realtime.${subscriptionId}`;
      activeRealtimeStreams(input.host).add(subscriptionId);
      const pumpTimer = setTimeout(() => {
        void pumpRealtimeStream(input.host!, subscriptionId, eventName, input.sendEvent!, input.command);
      }, 0);
      pumpTimer.unref?.();
      return { subscriptionId, eventName };
    }
    return await input.host[method](payload);
  } catch (error) {
    if (error instanceof NimiElectronLocalAppHostError) throw mapHostError(error, input.command);
    throw new NimiElectronShellHostError({
      code: 'runtime-service-untrusted',
      message: 'Electron local-app carrier returned an untrusted failure',
      reasonCode: 'runtime-service-untrusted',
      actionHint: 'restart_fixed_runtime_service',
      details: { command: input.command },
    });
  }
}

function validatePayload(
  method: RendererLocalAppHostMethod,
  payload: Readonly<Record<string, unknown>>,
  command: string,
): NimiElectronLocalAppRecord {
  switch (method) {
    case 'sessionStatus':
      assertExactKeys(payload, [], command);
      return {};
    case 'aiConfigGet':
      assertExactKeys(payload, ['configRef','includeRecords'].filter(key=>Object.hasOwn(payload,key)), command);
      if ((payload.configRef !== undefined && (typeof payload.configRef !== 'string' || !/^(main|[a-f0-9]{32})$/.test(payload.configRef)))
        || (payload.includeRecords !== undefined && typeof payload.includeRecords !== 'boolean')) throw invalidPayload(command,'Invalid config selection');
      return payload as NimiElectronLocalAppRecord;
    case 'agentReferenceList':
    case 'sharedAgentAIConfigGet':
      assertExactKeys(payload, [], command);
      return {};
    case 'aiConfigOverwrite':
      assertExactKeys(payload, ['expectedRevision', 'capabilities', ...(payload.record===undefined?[]:['record'])], command);
      if (typeof payload.expectedRevision !== 'string'
        || !/^(0|[1-9][0-9]*)$/u.test(payload.expectedRevision)
        || !Array.isArray(payload.capabilities)) {
        throw invalidPayload(command, 'AIConfig overwrite input is invalid');
      }
      assertNoPortableAppAIConfigFields(payload.capabilities, command);
      validateJsonValue(payload.capabilities, command, 4 * 1024 * 1024);
      validateAIConfigCapabilities(payload.capabilities, command);
      return {
        ...(payload.record===undefined?{}:{record:validateAIConfigEdit(payload.record)}),
        expectedRevision: payload.expectedRevision,
        capabilities: payload.capabilities as NimiElectronLocalAppRecord[string],
      };
    case 'aiConfigLocalOptions':
      return aiConfigOptionsPayload(payload, command);
    case 'sharedAgentAIConfigOverwrite':
      assertExactKeys(payload, ['expectedRevision', 'capabilities'], command);
      if (typeof payload.expectedRevision !== 'string'
        || !/^(0|[1-9][0-9]*)$/u.test(payload.expectedRevision)
        || !Array.isArray(payload.capabilities)) {
        throw invalidPayload(command, 'shared AIConfig overwrite input is invalid');
      }
      assertNoPortableAppAIConfigFields(payload.capabilities, command);
      validateJsonValue(payload.capabilities, command, 4 * 1024 * 1024);
      validateAIConfigCapabilities(payload.capabilities, command);
      return {
        expectedRevision: payload.expectedRevision,
        capabilities: payload.capabilities as NimiElectronLocalAppRecord[string],
      };
    case 'sharedAgentAIConfigLocalOptions':
      return sharedAIConfigOptionsPayload(payload, command);
    case 'textGenerateCandidate':
      return textCandidatePayload(payload, command);
    case 'textTurnSubscribe':
      if (payload.action === 'cancel') {
        return {
          ...identifiers(payload, ['subscriptionId'], command, new Set(), ['action', 'subscriptionId']),
          action: 'cancel',
        };
      }
      return textTurnPayload(payload, command);
    case 'scenarioExecute': {
      // @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
      if (payload.action === 'cancel') {
        assertExactKeys(payload, ['action', 'callId'], command);
        return { action: 'cancel', callId: scenarioCallId(payload.callId, command) };
      }
      assertAllowedKeys(payload, ['spec', 'callId', 'timeoutMs'], ['spec'], command);
      return {
        spec: validateScenarioSpec(payload.spec, command, true),
        ...(payload.callId !== undefined ? { callId: scenarioCallId(payload.callId, command) } : {}),
        ...(payload.timeoutMs !== undefined
          ? { timeoutMs: boundedSafeInteger(payload.timeoutMs, 'timeoutMs', command, 1, MAX_SCENARIO_EXECUTE_TIMEOUT_MS) }
          : {}),
      };
    }
    case 'scenarioJobSubmit': {
      assertExactKeys(payload, [
        'spec',
        'timeoutMs',
        ...(Object.hasOwn(payload, 'clientSubmissionId') ? ['clientSubmissionId'] : []),
        ...(Object.hasOwn(payload, 'configRef') ? ['configRef'] : []),
      ], command);
      validateScenarioSpec(payload.spec, command, false);
      const clientSubmissionId = payload.clientSubmissionId;
      if (clientSubmissionId !== undefined && (typeof clientSubmissionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientSubmissionId))) {
        throw invalidPayload(command, 'invalid Job clientSubmissionId');
      }
      const configRef = payload.configRef;
      if (configRef !== undefined && (typeof configRef !== 'string' || !/^(main|[0-9a-f]{32})$/.test(configRef))) {
        throw invalidPayload(command, 'invalid Job configRef');
      }
      return {
        spec: payload.spec as NimiElectronLocalAppRecord[string],
        timeoutMs: boundedSafeInteger(payload.timeoutMs, 'timeoutMs', command, 0, 0),
        ...(clientSubmissionId !== undefined ? { clientSubmissionId } : {}),
        ...(configRef !== undefined ? { configRef } : {}),
      };
    }
    case 'scenarioJobGet': {
      if (Object.hasOwn(payload, 'clientSubmissionId')) {
        assertExactKeys(payload, ['clientSubmissionId'], command);
        if (typeof payload.clientSubmissionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.clientSubmissionId)) throw invalidPayload(command, 'invalid clientSubmissionId');
        return { clientSubmissionId: payload.clientSubmissionId };
      }
      return identifiers(payload, ['jobId'], command);
    }
    case 'scenarioJobCancel': {
      assertExactKeys(payload, ['jobId', 'reason'], command);
      const reason = typeof payload.reason === 'string' ? payload.reason : '';
      if (reason.length > 512 || reason.trim() !== reason || reason.includes('\0')) {
        throw invalidPayload(command, 'reason is invalid');
      }
      return {
        jobId: requiredText(payload.jobId, 'jobId', command, 128),
        reason,
      };
    }
    case 'scenarioJobSubscribe':
      if (payload.action === 'cancel') {
        return {
          ...identifiers(payload, ['subscriptionId'], command, new Set(), ['action', 'subscriptionId']),
          action: 'cancel',
        };
      }
      return identifiers(payload, ['jobId'], command);
    case 'artifactRead':
      return identifiers(payload, ['artifactId'], command);
    case 'artifactUpload': {
      try {
        return validateNimiLocalAppArtifactUploadShellInput(payload) as NimiElectronLocalAppRecord;
      } catch {
        throw invalidPayload(command, 'artifact upload is invalid');
      }
    }
    case 'voiceAssetsDelete': return identifiers(payload, ['voiceAssetId'], command);
    case 'voiceAssetsList': {
      assertExactKeys(payload, ['pageSize', 'pageToken'], command);
      const pageSize = nonNegativeInteger(payload.pageSize, command, 'pageSize');
      if (pageSize > 200 || typeof payload.pageToken !== 'string' || !/^[0-9]{0,10}$/u.test(payload.pageToken)) {
        throw invalidPayload(command, 'voice asset page is invalid');
      }
      return { pageSize, pageToken: payload.pageToken };
    }
    case 'realmWorldCreationEligibilityGet':
      assertExactKeys(payload, [], command);
      return {};
    case 'realmWorldCoreGet': {
      assertAllowedKeys(payload, ['worldId'], ['worldId'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { worldId: requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
      return result;
    }
    case 'realmWorldCoreReplace': {
      assertAllowedKeys(payload, ['worldId', 'body'], ['worldId', 'body'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { worldId: requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
      if (!isPlainRecord(payload.body)) throw invalidPayload(command, 'body must be an object');
      validateWorldCreatorBodyInput(payload.body, 'world-core', true, command);
      result.body = payload.body as NimiElectronLocalAppJson;
      return result;
    }
    case 'realmWorldCharacterList': {
      assertAllowedKeys(payload, ['worldId', 'visibility', 'afterId', 'take'], ['worldId'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { worldId: requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
      if (payload.visibility !== undefined) result.visibility = worldVisibility(payload.visibility, command);
      if (payload.afterId !== undefined) result.afterId = requiredText(payload.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
      if (payload.take !== undefined) result.take = boundedSafeInteger(payload.take, 'take', command, 1, 500);      return result;
    }
    case 'realmWorldCharacterGet': {
      assertAllowedKeys(payload, ['characterId'], ['characterId'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { characterId: requiredText(payload.characterId, 'characterId', command, MAX_IDENTIFIER_LENGTH) };
      return result;
    }
    case 'realmWorldCharacterCreate': {
      assertAllowedKeys(payload, ['worldId', 'body'], ['worldId', 'body'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { worldId: requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
      if (!isPlainRecord(payload.body)) throw invalidPayload(command, 'body must be an object');
      validateWorldCreatorBodyInput(payload.body, 'world-character', false, command);
      result.body = payload.body as NimiElectronLocalAppJson;
      return result;
    }
    case 'realmWorldCharacterReplace': {
      assertAllowedKeys(payload, ['characterId', 'body'], ['characterId', 'body'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { characterId: requiredText(payload.characterId, 'characterId', command, MAX_IDENTIFIER_LENGTH) };
      if (!isPlainRecord(payload.body)) throw invalidPayload(command, 'body must be an object');
      validateWorldCreatorBodyInput(payload.body, 'world-character', true, command);
      result.body = payload.body as NimiElectronLocalAppJson;
      return result;
    }
    case 'realmWorldEntityList': {
      assertAllowedKeys(payload, ['worldId', 'kind', 'afterId', 'take'], ['worldId'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { worldId: requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
      if (payload.kind !== undefined) result.kind = requiredText(payload.kind, 'kind', command, MAX_IDENTIFIER_LENGTH);
      if (payload.afterId !== undefined) result.afterId = requiredText(payload.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
      if (payload.take !== undefined) result.take = boundedSafeInteger(payload.take, 'take', command, 1, 500);      return result;
    }
    case 'realmWorldEntityGet': {
      assertAllowedKeys(payload, ['entityId'], ['entityId'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { entityId: requiredText(payload.entityId, 'entityId', command, MAX_IDENTIFIER_LENGTH) };
      return result;
    }
    case 'realmWorldEntityCreate': {
      assertAllowedKeys(payload, ['worldId', 'body'], ['worldId', 'body'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { worldId: requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
      if (!isPlainRecord(payload.body)) throw invalidPayload(command, 'body must be an object');
      validateWorldCreatorBodyInput(payload.body, 'world-entity', false, command);
      result.body = payload.body as NimiElectronLocalAppJson;
      return result;
    }
    case 'realmWorldRelationshipList': {
      assertAllowedKeys(payload, ['worldId', 'entityId', 'sourceEntityId', 'targetEntityId', 'type', 'afterId', 'take'], ['worldId'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { worldId: requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
      if (payload.entityId !== undefined) result.entityId = requiredText(payload.entityId, 'entityId', command, MAX_IDENTIFIER_LENGTH);
      if (payload.sourceEntityId !== undefined) result.sourceEntityId = requiredText(payload.sourceEntityId, 'sourceEntityId', command, MAX_IDENTIFIER_LENGTH);
      if (payload.targetEntityId !== undefined) result.targetEntityId = requiredText(payload.targetEntityId, 'targetEntityId', command, MAX_IDENTIFIER_LENGTH);
      if (payload.type !== undefined) result.type = requiredText(payload.type, 'type', command, MAX_IDENTIFIER_LENGTH);
      if (payload.afterId !== undefined) result.afterId = requiredText(payload.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
      if (payload.take !== undefined) result.take = boundedSafeInteger(payload.take, 'take', command, 1, 500);      return result;
    }
    case 'realmWorldRelationshipGet': {
      assertAllowedKeys(payload, ['relationshipId'], ['relationshipId'], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = { relationshipId: requiredText(payload.relationshipId, 'relationshipId', command, MAX_IDENTIFIER_LENGTH) };
      return result;
    }
    case 'realmWorldCoreList': {
      assertAllowedKeys(payload, ['take', 'visibility'], [], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = {};
      if (payload.take !== undefined) result.take = nonNegativeInteger(payload.take, command, 'take');
      if (payload.visibility !== undefined) result.visibility = worldVisibility(payload.visibility, command);
      return result;
    }
    case 'realmWorldCoreCreate':
      assertAllowedKeys(
        payload,
        ['core', 'id', 'lorebookDeclaration', 'origin', 'visibility'],
        ['core', 'lorebookDeclaration', 'origin'],
        command,
      );
      if (!isPlainRecord(payload.core) || !isPlainRecord(payload.lorebookDeclaration) || !isPlainRecord(payload.origin)) {
        throw invalidPayload(command, 'core, lorebookDeclaration, and origin must be objects');
      }
      assertAllowedKeys(
        payload.origin,
        ['kind', 'parentCharacterId', 'parentWorldId', 'sourceContentHash', 'sourceId', 'sourceVersion'],
        ['kind'],
        command,
      );
      if (!['manual', 'forge', 'worldCharacterDerivation', 'import', 'system'].includes(String(payload.origin.kind))) {
        throw invalidPayload(command, 'origin.kind is invalid');
      }
      for (const key of ['parentCharacterId', 'parentWorldId', 'sourceContentHash', 'sourceId', 'sourceVersion']) {
        if (payload.origin[key] !== undefined) {
          requiredText(payload.origin[key], `origin.${key}`, command, MAX_IDENTIFIER_LENGTH);
        }
      }
      if (payload.id !== undefined) requiredText(payload.id, 'id', command, MAX_IDENTIFIER_LENGTH);
      if (payload.visibility !== undefined) worldVisibility(payload.visibility, command);
      validateJsonValue(payload, command, 2 * 1024 * 1024);
      return payload as NimiElectronLocalAppRecord;
    case 'realmPersonaCharacterListOwned': {
      assertAllowedKeys(payload, ['worldId', 'visibility', 'afterId', 'take'], [], command);
      const result: Record<string, NimiElectronLocalAppRecord[string]> = {};
      if (payload.worldId !== undefined) result.worldId = requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH);
      if (payload.visibility !== undefined) result.visibility = personaWritableVisibility(payload.visibility, command);
      if (payload.afterId !== undefined) result.afterId = requiredText(payload.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
      if (payload.take !== undefined) result.take = boundedSafeInteger(payload.take, 'take', command, 1, 500);
      return result;
    }
    case 'realmPersonaCharacterGetOwned':
      return identifiers(payload, ['personaCharacterId'], command);
    case 'realmPersonaCharacterCreate':
      validatePersonaCharacterWrite(payload, false, command);
      return payload as NimiElectronLocalAppRecord;
    case 'realmPersonaCharacterReplace': {
      validatePersonaCharacterWrite(payload, true, command);
      const { personaCharacterId, ...body } = payload;
      return {
        personaCharacterId: requiredText(personaCharacterId, 'personaCharacterId', command, MAX_IDENTIFIER_LENGTH),
        body: body as NimiElectronLocalAppRecord,
      };
    }
    case 'realmPersonaCharacterDelete':
      return identifiers(payload, ['personaCharacterId'], command);
    case 'agentWorkReferenceList':
      assertExactKeys(payload, [], command); return {};
    case 'agentWorkStart': return validateNimiLocalAppAgentWorkStart(payload as never) as unknown as NimiElectronLocalAppRecord;
    case 'agentWorkGet': case 'agentWorkToolCallsList': case 'agentWorkCancel':
      return validateNimiLocalAppAgentWorkScope(payload as never) as unknown as NimiElectronLocalAppRecord;
    case 'agentWorkStatus': return identifiers(payload, ['agentHandle'], command);
    case 'agentWorkToolResultSubmit': return validateNimiLocalAppAgentWorkToolResult(payload as never) as unknown as NimiElectronLocalAppRecord;
    case 'agentWorkSubscribe':
      if (payload.action === 'next' || payload.action === 'cancel') {
        assertExactKeys(payload, ['action', 'subscriptionId'], command);
        return { action: payload.action, subscriptionId: requiredText(payload.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH) };
      }
      return validateNimiLocalAppAgentWorkSubscribe(payload as never) as unknown as NimiElectronLocalAppRecord;
    case 'integrationListCatalog': return validateNimiLocalAppIntegrationInput('listCatalog', payload) as NimiElectronLocalAppRecord;
    case 'integrationListConnections': return validateNimiLocalAppIntegrationInput('listConnections', payload) as NimiElectronLocalAppRecord;
    case 'integrationInvoke': return validateNimiLocalAppIntegrationInput('invoke', payload) as NimiElectronLocalAppRecord;
    case 'integrationGetCall': return validateNimiLocalAppIntegrationInput('getCall', payload) as NimiElectronLocalAppRecord;
    case 'integrationListCalls': return validateNimiLocalAppIntegrationInput('listCalls', payload) as NimiElectronLocalAppRecord;
    case 'integrationCancelCall': return validateNimiLocalAppIntegrationInput('cancelCall', payload) as NimiElectronLocalAppRecord;
    case 'integrationRegisterProvider': return validateNimiLocalAppIntegrationInput('registerProvider', payload) as NimiElectronLocalAppRecord;
    case 'integrationUnregisterProvider': return validateNimiLocalAppIntegrationInput('unregisterProvider', payload) as NimiElectronLocalAppRecord;
    case 'integrationPollProvider': return validateNimiLocalAppIntegrationInput('pollProvider', payload) as NimiElectronLocalAppRecord;
    case 'integrationCompleteProvider': return validateNimiLocalAppIntegrationInput('completeProvider', payload) as NimiElectronLocalAppRecord;
    case 'integrationGetManagement': return validateNimiLocalAppIntegrationInput('getManagement', payload) as NimiElectronLocalAppRecord;
    case 'integrationPutConnection': return validateNimiLocalAppIntegrationInput('putConnection', payload) as NimiElectronLocalAppRecord;
    case 'integrationRemoveConnection': return validateNimiLocalAppIntegrationInput('removeConnection', payload) as NimiElectronLocalAppRecord;
    case 'integrationSetPermission': return validateNimiLocalAppIntegrationInput('setPermission', payload) as NimiElectronLocalAppRecord;
    case 'integrationStartConnectionSetup': return validateNimiLocalAppIntegrationInput('startConnectionSetup', payload) as NimiElectronLocalAppRecord;
    case 'integrationGetConnectionSetup': return validateNimiLocalAppIntegrationInput('getConnectionSetup', payload) as NimiElectronLocalAppRecord;
    case 'integrationSubmitConnectionSetup': return validateNimiLocalAppIntegrationInput('submitConnectionSetup', payload) as NimiElectronLocalAppRecord;
    case 'integrationCancelConnectionSetup': return validateNimiLocalAppIntegrationInput('cancelConnectionSetup', payload) as NimiElectronLocalAppRecord;
    case 'conversationOpen':
      return identifiers(payload, ['agentHandle'], command);
    case 'conversationSendTurn': {
      const regenerate = payload.retryOfTurnId !== undefined;
      const required = ['agentHandle', 'conversationAnchorId', 'requestId', regenerate ? 'retryOfTurnId' : 'parts'];
      const keys = !regenerate && payload.quote !== undefined ? [...required, 'quote'] : required;
      assertAllowedKeys(payload, keys, required, command);
      const scope = { ...identifiers(payload, ['agentHandle', 'conversationAnchorId', 'requestId'], command, new Set(), keys) };
      return regenerate
        ? { ...scope, retryOfTurnId: requiredText(payload.retryOfTurnId, 'retryOfTurnId', command, MAX_IDENTIFIER_LENGTH) }
        : { ...scope, parts: conversationInputParts(payload.parts, command), ...(payload.quote !== undefined ? { quote: { ...validateNimiLocalAppConversationQuoteInput(payload.quote) } } : {}) };
    }
    case 'conversationAttachmentUpload': {
      assertAllowedKeys(payload, ['agentHandle', 'conversationAnchorId', 'mimeType', 'displayName', 'bytes'], ['agentHandle', 'conversationAnchorId', 'mimeType', 'bytes'], command);
      if (!isNimiLocalAppByteView(payload.bytes) || payload.bytes.byteLength === 0 || payload.bytes.byteLength > 4 * 1024 * 1024) {
        throw invalidPayload(command, 'conversation attachment bytes are invalid');
      }
      const displayName = payload.displayName === undefined
        ? undefined
        : requiredUtf8Text(payload.displayName, 'displayName', command, 255).trim();
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        conversationAnchorId: requiredText(payload.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
        mimeType: boundedImageMime(payload.mimeType, command),
        ...(displayName ? { displayName } : {}),
        bytes: payload.bytes,
      };
    }
    case 'conversationArtifactRead':
      return identifiers(payload, ['agentHandle', 'conversationAnchorId', 'artifactId'], command);
    case 'conversationVoiceTranscribe': {
      if (payload.action === 'cancel') {
        assertExactKeys(payload, ['action', 'requestId'], command);
        return {
          action: 'cancel',
          requestId: requiredText(payload.requestId, 'requestId', command, MAX_IDENTIFIER_LENGTH),
        };
      }
      assertExactKeys(payload, ['agentHandle', 'conversationAnchorId', 'requestId', 'mimeType', 'audioBytes'], command);
      if (!isNimiLocalAppByteView(payload.audioBytes) || payload.audioBytes.byteLength === 0 || payload.audioBytes.byteLength > 6 * 1024 * 1024
        || typeof payload.mimeType !== 'string' || !payload.mimeType.startsWith('audio/')
        || payload.mimeType.trim() !== payload.mimeType || /[\u0000-\u001f\u007f]/u.test(payload.mimeType)) {
        throw invalidPayload(command, 'conversation voice input is invalid');
      }
      return {
        ...identifiers(payload, ['agentHandle', 'conversationAnchorId', 'requestId'], command,
          new Set(), ['agentHandle', 'conversationAnchorId', 'requestId', 'mimeType', 'audioBytes']),
        mimeType: payload.mimeType,
        audioBytes: payload.audioBytes,
      };
    }
    case 'conversationVoiceRender':
      return identifiers(payload, ['agentHandle', 'conversationAnchorId', 'messageId', 'requestId'], command);
    case 'conversationInterruptTurn':
      assertAllowedKeys(payload, ['agentHandle', 'conversationAnchorId', 'expectedTurnId'], ['agentHandle', 'conversationAnchorId'], command);
      return {
        ...identifiers({ agentHandle: payload.agentHandle, conversationAnchorId: payload.conversationAnchorId }, ['agentHandle', 'conversationAnchorId'], command),
        ...(payload.expectedTurnId !== undefined ? { expectedTurnId: requiredText(payload.expectedTurnId, 'expectedTurnId', command, MAX_IDENTIFIER_LENGTH) } : {}),
      };
    case 'conversationSubscribe':
      if (payload.action === 'cancel') {
        return {
          ...identifiers(payload, ['subscriptionId'], command, new Set(), ['action', 'subscriptionId']),
          action: 'cancel',
        };
      }
      return identifiers(payload, ['agentHandle', 'conversationAnchorId'], command);
    case 'conversationSnapshot':
      return identifiers(payload, ['agentHandle', 'conversationAnchorId'], command);
    case 'conversationMessageRead':
      return identifiers(payload, ['agentHandle', 'conversationAnchorId', 'messageId'], command);
    case 'embodimentSnapshot':
      return identifiers(payload, ['agentHandle', 'conversationAnchorId'], command);
    case 'activityPut':
      return validateActivityPut(payload, command);
    case 'activityList':
      return validateActivityList(payload, command);
    case 'activitySubscribe':
      if (payload.action === 'cancel' || payload.action === 'next') {
        return { ...identifiers(payload, ['subscriptionId'], command, new Set(), ['action', 'subscriptionId']), action: payload.action };
      }
      assertExactKeys(payload, ['afterChangeSeq'], command);
      return { afterChangeSeq: decimalUint64(payload.afterChangeSeq, 'afterChangeSeq', command, true) };
    case 'activityMarkRead':
      assertExactKeys(payload, ['activityId', 'displayedRevision'], command);
      return {
        activityId: requiredText(payload.activityId, 'activityId', command, MAX_IDENTIFIER_LENGTH),
        displayedRevision: activityRevision(payload.displayedRevision, 'displayedRevision', command),
      };
    case 'activityOpen':
      return identifiers(payload, ['activityId'], command);
    case 'activityOpenDeliveriesSubscribe':
      if (payload.action === 'cancel' || payload.action === 'next') {
        return { ...identifiers(payload, ['subscriptionId'], command, new Set(), ['action', 'subscriptionId']), action: payload.action };
      }
      assertExactKeys(payload, [], command);
      return {};
    case 'activityOpenDeliveryComplete':
      assertExactKeys(payload, ['deliveryId', 'completion'], command);
      if (payload.completion !== 'opened' && payload.completion !== 'object-unavailable') {
        throw invalidPayload(command, 'App activity completion is invalid');
      }
      return {
        deliveryId: requiredText(payload.deliveryId, 'deliveryId', command, MAX_IDENTIFIER_LENGTH),
        completion: payload.completion,
      };
    case 'embodimentSubscribe':
      if (payload.action === 'cancel' || payload.action === 'next') {
        return { ...identifiers(payload, ['subscriptionId'], command, new Set(), ['action', 'subscriptionId']), action: payload.action };
      }
      return {
        ...identifiers(payload, ['agentHandle', 'conversationAnchorId'], command, new Set(), ['agentHandle', 'conversationAnchorId', 'afterSequence']),
        afterSequence: decimalUint64(payload.afterSequence, 'afterSequence', command, true),
      };
    case 'realmChatList': {
      assertAllowedKeys(payload, ['cursor', 'limit'], [], command);
      const cursor = payload.cursor === undefined ? undefined : requiredText(payload.cursor, 'cursor', command, MAX_IDENTIFIER_LENGTH);
      if (payload.limit !== undefined && (!Number.isSafeInteger(payload.limit) || Number(payload.limit) < 1 || Number(payload.limit) > 50)) {
        throw invalidPayload(command, 'Realm Chat list limit is invalid');
      }
      return {
        ...(cursor === undefined ? {} : { cursor }),
        ...(payload.limit === undefined ? {} : { limit: Number(payload.limit) }),
      };
    }
    case 'realmRealtimeOpen':
	  assertExactKeys(payload, [], command);
	  return {};
    case 'realmRealtimeSubscribe': {
	  if (payload.action === 'cancel') {
		return { ...identifiers(payload, ['subscriptionId'], command, new Set(), ['action', 'subscriptionId']), action: 'cancel' };
	  }
	  assertExactKeys(payload, ['channelId', 'target'], command);
	  const target = payload.target;
	  if (!isPlainRecord(target) || typeof target.type !== 'string') throw invalidPayload(command, 'Realm Realtime target is invalid');
	  if (target.type === 'chat') {
		assertExactKeys(target, ['type', 'chatId'], command);
		requiredText(target.chatId, 'target.chatId', command, MAX_IDENTIFIER_LENGTH);
	  } else if (target.type === 'presence' || target.type === 'inbox') {
		assertExactKeys(target, ['type'], command);
	  } else {
		throw invalidPayload(command, 'Realm Realtime target is invalid');
	  }
	  return { channelId: requiredText(payload.channelId, 'channelId', command, MAX_IDENTIFIER_LENGTH), target: target as NimiElectronLocalAppJson };
    }
    case 'realmRealtimeAck':
	  assertExactKeys(payload, ['channelId', 'subscriptionId', 'cursor'], command);
	  if (typeof payload.cursor !== 'string' || !/^[1-9][0-9]*$/u.test(payload.cursor)) throw invalidPayload(command, 'Realm Realtime cursor is invalid');
	  return { ...identifiers(payload, ['channelId', 'subscriptionId'], command, new Set(), ['channelId', 'subscriptionId', 'cursor']), cursor: payload.cursor };
    case 'realmRealtimeSubscriptionClose':
	  return identifiers(payload, ['channelId', 'subscriptionId'], command);
    case 'realmRealtimeChannelClose':
	  return identifiers(payload, ['channelId'], command);
    case 'aiRealtimeOpen': {
      assertAllowedKeys(payload, ['inputAudio', 'audioOutputEnabled', 'turnDetection', 'initialInstruction', 'interactionMode'], ['inputAudio', 'audioOutputEnabled', 'turnDetection', 'initialInstruction'], command);
      if (typeof payload.audioOutputEnabled !== 'boolean') throw invalidPayload(command, 'audioOutputEnabled is invalid');
      const interactionMode = payload.interactionMode ?? 'owner-controlled';
      if (interactionMode !== 'owner-controlled' && interactionMode !== 'continuous') throw invalidPayload(command, 'Realtime interaction mode is invalid');
      if (interactionMode === 'continuous' && payload.turnDetection !== null) throw invalidPayload(command, 'Continuous mode has no turn detector');
      return {
        interactionMode,
        inputAudio: realtimeAudioFormat(payload.inputAudio, command),
        audioOutputEnabled: payload.audioOutputEnabled,
        turnDetection: interactionMode === 'continuous' ? null : realtimeTurnDetection(payload.turnDetection, command),
        initialInstruction: optionalExactText(payload.initialInstruction, 'initialInstruction', command, 16 * 1024),
      };
    }
    case 'videoSessionOpen':
      assertExactKeys(payload, ['referenceImageArtifactId', 'width', 'height', 'pixelFormat'], command);
      if (payload.width !== 1280 || payload.height !== 720 || payload.pixelFormat !== 'rgb8') throw invalidPayload(command, 'video format is invalid');
      return { referenceImageArtifactId: requiredText(payload.referenceImageArtifactId, 'referenceImageArtifactId', command, 128), width: 1280, height: 720, pixelFormat: 'rgb8' };
    case 'videoSessionSubmit': {
      assertExactKeys(payload, ['videoSessionId', 'generation', 'sequence', 'timestampUs', 'frameBase64'], command);
      if (typeof payload.frameBase64 !== 'string' || payload.frameBase64.length !== 1280 * 720 * 4) throw invalidPayload(command, 'video frame size is invalid');
      return { ...videoSessionScope(payload, command), sequence: videoInteger(payload.sequence, false, command), timestampUs: videoInteger(payload.timestampUs, true, command), frameBase64: payload.frameBase64 };
    }
    case 'videoSessionRead':
    case 'videoSessionClose':
      assertExactKeys(payload, ['videoSessionId', 'generation'], command);
      return videoSessionScope(payload, command);
    case 'agentRealtimeOpen': {
      assertAllowedKeys(payload, ['agentHandle', 'conversationAnchorId', 'inputAudio', 'turnDetection'], ['agentHandle', 'inputAudio', 'turnDetection'], command);
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        ...(payload.conversationAnchorId === undefined ? {} : { conversationAnchorId: requiredText(payload.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH) }),
        inputAudio: realtimeAudioFormat(payload.inputAudio, command),
        turnDetection: realtimeTurnDetection(payload.turnDetection, command),
      };
    }
    case 'aiRealtimeAppendInput':
      return { ...realtimeScope(payload, command, false, ['input']), input: realtimeInput(payload.input, command, true) };
    case 'agentRealtimeAppendInput':
      return { ...realtimeScope(payload, command, true, ['input']), input: realtimeInput(payload.input, command, false) };
    case 'aiRealtimeSubmitOwnerControl': {
      const scope = realtimeScope(payload, command, false, ['requestId', 'control']);
      if (!['commit-input', 'start-response', 'continue-response', 'pause-response', 'cancel-response', 'mute-input', 'unmute-input'].includes(String(payload.control))) {
        throw invalidPayload(command, 'Realtime owner control is invalid');
      }
      return { ...scope, requestId: requiredText(payload.requestId, 'requestId', command, MAX_IDENTIFIER_LENGTH), control: payload.control as string };
    }
    case 'aiRealtimeSubscribe':
    case 'agentRealtimeSubscribe':
      if (payload.action === 'cancel') {
        return { ...identifiers(payload, ['subscriptionId'], command, new Set(), ['action', 'subscriptionId']), action: 'cancel' };
      }
      return realtimeScope(payload, command, method === 'agentRealtimeSubscribe');
    case 'agentRealtimeStatus':
    case 'agentRealtimeClose':
      return realtimeScope(payload, command, true);
    case 'aiRealtimeClose':
      return realtimeScope(payload, command, false);
    case 'aiRealtimeInterruptOutput':
      return { ...realtimeScope(payload, command, false, ['outputTrackId']), outputTrackId: requiredText(payload.outputTrackId, 'outputTrackId', command, MAX_IDENTIFIER_LENGTH) };
    case 'agentRealtimeInterruptOutput': {
      const scope = realtimeScope(payload, command, true, ['outputTrackId', 'interruptAgentTurn']);
      if (typeof payload.interruptAgentTurn !== 'boolean') throw invalidPayload(command, 'interruptAgentTurn is invalid');
      return { ...scope, outputTrackId: requiredText(payload.outputTrackId, 'outputTrackId', command, MAX_IDENTIFIER_LENGTH), interruptAgentTurn: payload.interruptAgentTurn };
    }
    case 'agentUtopiaSnapshot':
      assertAllowedKeys(payload, [], [], command);
      return {};
    case 'agentUtopiaUpdate': {
      assertAllowedKeys(payload, ['expectedRevision', 'intent'], ['expectedRevision', 'intent'], command);
      if (!isPlainRecord(payload.intent)) throw invalidPayload(command, 'Utopia intent is invalid');
      validateJsonValue(payload.intent, command, 32 * 1024);
      return { expectedRevision: decimalUint64(payload.expectedRevision, 'expectedRevision', command, false), intent: payload.intent as NimiElectronLocalAppRecord };
    }
    case 'agentManagerSnapshot': {
      assertAllowedKeys(payload, ['agentHandle', 'conversationAnchorId'], ['agentHandle'], command);
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        ...(payload.conversationAnchorId === undefined
          ? {}
          : { conversationAnchorId: requiredText(payload.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH) }),
      };
    }
    case 'characterSourceList':
      validateNimiAppCharacterQuery(payload); return payload as NimiElectronLocalAppRecord;
    case 'characterSourceConnect':
      validateNimiAppCharacterConnect(payload as never); return payload as NimiElectronLocalAppRecord;
    case 'agentIntroductionGet':
    case 'agentAutonomySnapshot':
    case 'agentPresentationSnapshot':
      return identifiers(payload, ['agentHandle'], command);
    case 'agentPresentationReadAsset':
      return identifiers(payload, ['agentHandle', 'assetRef'], command);
    case 'agentMemoryInspect': {
      assertAllowedKeys(payload, ['agentHandle', 'limit', 'pageToken'], ['agentHandle'], command);
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        limit: boundedSafeInteger(payload.limit ?? 100, 'limit', command, 1, 100),
        pageToken: memoryPageToken(payload.pageToken ?? '', command),
      };
    }
    case 'conversationFollowUpCancel': {
      assertExactKeys(payload, ['agentHandle', 'conversationAnchorId', 'taskId', 'expectedRevision'], command);
      return { agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH), conversationAnchorId: requiredText(payload.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH), taskId: requiredText(payload.taskId, 'taskId', command, MAX_IDENTIFIER_LENGTH), expectedRevision: decimalRevision(payload.expectedRevision, 'expectedRevision', command, false) };
    }
    case 'agentUpdateConversationContext':
      assertExactKeys(payload, ['agentHandle', 'conversationAnchorId', 'expectedContextRevision', 'firstTurnSequence', 'omitSupplementalContext'], command);
      if (typeof payload.omitSupplementalContext !== 'boolean') throw invalidPayload(command, 'omitSupplementalContext must be boolean');
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        conversationAnchorId: requiredText(payload.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
        expectedContextRevision: decimalRevision(payload.expectedContextRevision, 'expectedContextRevision', command, false),
        firstTurnSequence: decimalRevision(payload.firstTurnSequence, 'firstTurnSequence', command, true),
        omitSupplementalContext: payload.omitSupplementalContext,
      };
    case 'agentUpdateAutonomy':
      assertExactKeys(payload, ['agentHandle', 'expectedAutonomyRevision', 'intent'], command);
      assertNoForbiddenAuthorityValue(payload.intent, command);
      validateJsonValue(payload.intent, command, 64 * 1024);
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        expectedAutonomyRevision: decimalRevision(
          payload.expectedAutonomyRevision,
          'expectedAutonomyRevision',
          command,
          false,
        ),
        intent: payload.intent as NimiElectronLocalAppRecord[string],
      };
    case 'agentCommitPresentation': {
      assertExactKeys(payload, ['agentHandle', 'expectedPresentationRevision', 'intent', 'importedAssets'], command);
      assertNoForbiddenAuthorityValue(payload.intent, command);
      assertNoForbiddenAuthorityValue(payload.importedAssets, command);
      const importedAssets = presentationAssetsPayload(payload.importedAssets, command);
      const intent = presentationIntentPayload(
        payload.intent,
        command,
        Array.isArray(importedAssets) && importedAssets.length > 0,
      );
      const assetRows = importedAssets as unknown as Array<{ readonly role: string }>;
      if (intent.selectImportedResourcePack === true
        && (assetRows.length !== 1 || assetRows[0]?.role !== 'resource-pack')) {
        throw invalidPayload(command, 'Resource Pack Apply requires exactly one Resource Pack archive');
      }
      if (intent.clearResourcePackSelection === true && assetRows.length !== 0) {
        throw invalidPayload(command, 'Resource Pack Clear cannot import assets');
      }
      if (intent.selectImportedResourcePack !== true
        && intent.clearResourcePackSelection !== true
        && assetRows.some((asset) => asset.role === 'resource-pack')) {
        throw invalidPayload(command, 'Resource Pack material requires Resource Pack Apply intent');
      }
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        expectedPresentationRevision: decimalRevision(
          payload.expectedPresentationRevision,
          'expectedPresentationRevision',
          command,
          true,
        ),
        intent,
        importedAssets,
      };
    }
    case 'agentMemoryCorrect':
      assertExactKeys(payload, ['agentHandle', 'memoryId', 'correctedContent'], command);
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        memoryId: requiredText(payload.memoryId, 'memoryId', command, MAX_IDENTIFIER_LENGTH),
        correctedContent: requiredText(payload.correctedContent, 'correctedContent', command, 16 * 1024),
      };
    case 'agentMemoryForget':
      assertExactKeys(payload, ['agentHandle', 'memoryIds', 'confirmed'], command);
      if (payload.confirmed !== true || !Array.isArray(payload.memoryIds) || payload.memoryIds.length === 0 || payload.memoryIds.length > 100) throw invalidPayload(command, 'confirmed exact Memory targets are required');
      return {
        agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
        memoryIds: payload.memoryIds.map((id, index) => requiredText(id, `memoryIds[${index}]`, command, MAX_IDENTIFIER_LENGTH)),
        confirmed: true,
      };
    case 'agentMemorySwitch':
      assertExactKeys(payload, ['agentHandle', 'enabled'], command);
      if (typeof payload.enabled !== 'boolean') throw invalidPayload(command, 'enabled is invalid');
      return { agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH), enabled: payload.enabled };
    case 'agentMemoryDelete':
      assertExactKeys(payload, ['agentHandle', 'confirmed'], command);
      if (payload.confirmed !== true) throw invalidPayload(command, 'confirmation is required');
      return { agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH), confirmed: true };
    case 'storageReadJson':
    case 'storageRemoveJson':
      return storagePathPayload(payload, command);
    case 'storageWriteJson':
      assertExactKeys(payload, ['relativePath', 'value'], command);
      validateStorageJsonValue(payload.value, command);
      return { ...storagePathPayload({ relativePath: payload.relativePath }, command), value: payload.value as NimiElectronLocalAppRecord[string] };
    case 'assetStat':
    case 'assetRemove':
    case 'assetReveal':
      return assetPathPayload(payload, command);
    case 'assetList': {
      assertExactKeys(payload, ['prefix', 'cursor', 'pageSize'], command);
      const prefix = typeof payload.prefix === 'string' ? payload.prefix : '';
      if (prefix && !isCanonicalAssetPrefix(prefix)) throw invalidPayload(command, 'prefix is invalid');
      if (typeof payload.cursor !== 'string' || payload.cursor.length > 4096) throw invalidPayload(command, 'cursor is invalid');
      const pageSize = nonNegativeInteger(payload.pageSize, command, 'pageSize');
      if (pageSize > 500) throw invalidPayload(command, 'pageSize is invalid');
      return { prefix, cursor: payload.cursor, pageSize };
    }
    case 'assetWriteOpen': {
      assertAllowedKeys(payload, ['relativePath', 'mediaType', 'overwrite', 'expectedSha256'], ['relativePath', 'mediaType', 'overwrite'], command);
      const path = assetPathPayload({ relativePath: payload.relativePath }, command);
      const mediaType = payload.mediaType === '' ? '' : validAssetMediaType(payload.mediaType, command);
      if (typeof payload.overwrite !== 'boolean') throw invalidPayload(command, 'overwrite is invalid');
      const expectedSha256 = payload.expectedSha256;
      if (expectedSha256 !== undefined && (typeof expectedSha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(expectedSha256) || payload.overwrite)) {
        throw invalidPayload(command, 'expectedSha256 is invalid');
      }
      return { ...path, mediaType, overwrite: payload.overwrite, ...(expectedSha256 === undefined ? {} : { expectedSha256 }) };
    }
    case 'assetWriteChunk': {
      assertExactKeys(payload, ['streamId', 'bodyChunk'], command);
      const streamId = requiredText(payload.streamId, 'streamId', command, 128);
      if (!(payload.bodyChunk instanceof Uint8Array) || payload.bodyChunk.byteLength === 0
        || payload.bodyChunk.byteLength > 1024 * 1024) throw invalidPayload(command, 'bodyChunk is invalid');
      return { streamId, bodyChunk: payload.bodyChunk } as unknown as NimiElectronLocalAppRecord;
    }
    case 'assetWriteCommit':
    case 'assetWriteAbort':
    case 'assetReadNext':
    case 'assetReadClose':
      return identifiers(payload, ['streamId'], command);
    case 'assetReadOpen': {
      assertAllowedKeys(payload, ['relativePath', 'offset', 'length'], ['relativePath'], command);
      const result: Record<string, NimiElectronLocalAppJson> = { ...assetPathPayload({ relativePath: payload.relativePath }, command) };
      if (payload.offset !== undefined) result.offset = boundedSafeInteger(payload.offset, 'offset', command, 0, Number.MAX_SAFE_INTEGER);
      if (payload.length !== undefined) result.length = boundedSafeInteger(payload.length, 'length', command, 1, Number.MAX_SAFE_INTEGER);
      return result;
    }
    case 'assetMove': {
      assertExactKeys(payload, ['fromRelativePath', 'toRelativePath', 'overwrite'], command);
      if (typeof payload.overwrite !== 'boolean') throw invalidPayload(command, 'overwrite is invalid');
      return {
        fromRelativePath: assetPath(payload.fromRelativePath, 'fromRelativePath', command),
        toRelativePath: assetPath(payload.toRelativePath, 'toRelativePath', command),
        overwrite: payload.overwrite,
      };
    }
    case 'assetAdopt': {
      assertExactKeys(payload, ['artifactId', 'relativePath', 'overwrite'], command);
      if (typeof payload.overwrite !== 'boolean') throw invalidPayload(command, 'overwrite is invalid');
      return { artifactId: requiredText(payload.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
        relativePath: assetPath(payload.relativePath, 'relativePath', command), overwrite: payload.overwrite };
    }
  }
}

function presentationIntentPayload(
  value: unknown,
  command: string,
  allowEmptyForImportedAsset = false,
): NimiElectronLocalAppRecord {
  if (!isPlainRecord(value)) throw invalidPayload(command, 'intent must be an object');
  if (Object.hasOwn(value, 'selectImportedResourcePack')) {
    assertExactKeys(value, ['selectImportedResourcePack'], command);
    if (value.selectImportedResourcePack !== true) {
      throw invalidPayload(command, 'intent.selectImportedResourcePack must be true');
    }
    return { selectImportedResourcePack: true };
  }
  if (Object.hasOwn(value, 'clearResourcePackSelection')) {
    assertExactKeys(value, ['clearResourcePackSelection'], command);
    if (value.clearResourcePackSelection !== true) {
      throw invalidPayload(command, 'intent.clearResourcePackSelection must be true');
    }
    return { clearResourcePackSelection: true };
  }
  const allowed = [
    'backendKind', 'avatarAssetRef', 'expressionProfileRef', 'idlePreset',
    'interactionPolicyRef', 'defaultVoiceReference', 'avatarAutoplay', 'backgroundAssetRef',
  ];
  assertAllowedKeys(value, allowed, [], command);
  if (Object.keys(value).length === 0 && !allowEmptyForImportedAsset) {
    throw invalidPayload(command, 'intent requires a patch field');
  }
  if (value.backendKind !== undefined
    && !['vrm', 'live2d', 'sprite2d', 'canvas2d', 'video'].includes(String(value.backendKind))) {
    throw invalidPayload(command, 'intent.backendKind is invalid');
  }
  if (value.avatarAutoplay !== undefined && typeof value.avatarAutoplay !== 'boolean') {
    throw invalidPayload(command, 'intent.avatarAutoplay is invalid');
  }
  const projected: Record<string, string | boolean> = {};
  if (value.backendKind !== undefined) projected.backendKind = value.backendKind as string;
  for (const key of [
    'avatarAssetRef', 'expressionProfileRef', 'idlePreset', 'interactionPolicyRef',
    'defaultVoiceReference', 'backgroundAssetRef',
  ]) {
    if (value[key] !== undefined) {
      projected[key] = optionalExactText(value[key], `intent.${key}`, command, MAX_IDENTIFIER_LENGTH);
    }
  }
  if (value.avatarAutoplay !== undefined) projected.avatarAutoplay = value.avatarAutoplay;
  validateJsonValue(projected, command, 64 * 1024);
  return projected;
}

function validateAIConfigCapabilities(capabilities: readonly unknown[], command: string): void {
  for (let index = 0; index < capabilities.length; index += 1) {
    const entry = capabilities[index];
    if (!isPlainRecord(entry)) {
      throw invalidPayload(command, `capabilities[${index}] is invalid`);
    }
    assertAllowedKeys(
      entry,
      ['capabilityContract', 'requiredFeatures', 'defaults', 'route'],
      ['capabilityContract', 'requiredFeatures', 'route'],
      command,
    );
    requiredText(entry.capabilityContract, `capabilities[${index}].capabilityContract`, command, MAX_IDENTIFIER_LENGTH);
    if (!Array.isArray(entry.requiredFeatures)) {
      throw invalidPayload(command, `capabilities[${index}].requiredFeatures is invalid`);
    }
    for (const feature of entry.requiredFeatures) {
      requiredText(feature, `capabilities[${index}].requiredFeatures`, command, MAX_IDENTIFIER_LENGTH);
    }
    if (entry.defaults !== undefined && !isPlainRecord(entry.defaults)) {
      throw invalidPayload(command, `capabilities[${index}].defaults is invalid`);
    }
    validateAIConfigRoute(entry.route, index, command);
  }
}

function validateAIConfigRoute(value: unknown, index: number, command: string): void {
  if (!isPlainRecord(value)) {
    throw invalidPayload(command, `capabilities[${index}].route is invalid`);
  }
  if (value.oneofKind === 'local') {
    assertExactKeys(value, ['oneofKind', 'local'], command);
    if (!isPlainRecord(value.local)) {
      throw invalidPayload(command, `capabilities[${index}].route.local is invalid`);
    }
    assertExactKeys(value.local, [], command);
    return;
  }
  if (value.oneofKind === 'cloud') {
    assertExactKeys(value, ['oneofKind', 'cloud'], command);
    if (!isPlainRecord(value.cloud)) {
      throw invalidPayload(command, `capabilities[${index}].route.cloud is invalid`);
    }
    assertAllowedKeys(
      value.cloud,
      ['connectorRef', 'implementation', 'providerModelTarget'],
      ['connectorRef', 'implementation'],
      command,
    );
    requiredText(value.cloud.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH);
    if (!isPlainRecord(value.cloud.implementation)) {
      throw invalidPayload(command, `capabilities[${index}].route.cloud.implementation is invalid`);
    }
    assertExactKeys(
      value.cloud.implementation,
      ['implementationId', 'driverId', 'driverDialect'],
      command,
    );
    requiredText(value.cloud.implementation.implementationId, 'implementationId', command, MAX_IDENTIFIER_LENGTH);
    requiredText(value.cloud.implementation.driverId, 'driverId', command, MAX_IDENTIFIER_LENGTH);
    requiredText(value.cloud.implementation.driverDialect, 'driverDialect', command, MAX_IDENTIFIER_LENGTH);
    if (value.cloud.providerModelTarget !== undefined && !isPlainRecord(value.cloud.providerModelTarget)) {
      throw invalidPayload(command, `capabilities[${index}].route.cloud.providerModelTarget is invalid`);
    }
    return;
  }
  if (value.oneofKind === 'external') {
    assertExactKeys(value, ['oneofKind', 'external'], command);
    if (!isPlainRecord(value.external)) {
      throw invalidPayload(command, `capabilities[${index}].route.external is invalid`);
    }
    assertExactKeys(value.external, ['executorRef', 'targetRef'], command);
    requiredText(value.external.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH);
    requiredText(value.external.targetRef, 'targetRef', command, MAX_IDENTIFIER_LENGTH);
    return;
  }
  throw invalidPayload(command, `capabilities[${index}].route is invalid`);
}

function aiConfigOptionsPayload(
  payload: Readonly<Record<string, unknown>>,
  command: string,
): NimiElectronLocalAppRecord {
  const kind = payload.kind;
  if (kind === 'preset-voices') {
    assertExactKeys(payload, ['kind', 'capabilityContract', 'search'], command);
    if (payload.capabilityContract !== '' || payload.search !== '') {
      throw invalidPayload(command, 'App preset voice options input is invalid');
    }
    return { kind, capabilityContract: '', search: '' };
  }
  if (
    kind !== 'local-loadouts'
    && kind !== 'cloud-connectors'
    && kind !== 'cloud-targets'
    && kind !== 'external-executors'
    && kind !== 'external-targets'
  ) {
    throw invalidPayload(command, 'AIConfig options kind is invalid');
  }
  assertExactKeys(
    payload,
    kind === 'cloud-targets'
      ? ['kind', 'capabilityContract', 'connectorRef', 'search']
      : kind === 'external-targets'
        ? ['kind', 'capabilityContract', 'executorRef', 'search']
        : ['kind', 'capabilityContract', 'search'],
    command,
  );
  return {
    kind,
    capabilityContract: requiredText(payload.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH),
    ...(kind === 'cloud-targets'
      ? { connectorRef: requiredText(payload.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH) }
      : {}),
    ...(kind === 'external-targets'
      ? { executorRef: requiredText(payload.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH) }
      : {}),
    search: optionalExactText(payload.search, 'search', command, 256),
  };
}

function sharedAIConfigOptionsPayload(
  payload: Readonly<Record<string, unknown>>,
  command: string,
): NimiElectronLocalAppRecord {
  if (payload.kind !== 'preset-voices' && payload.kind !== 'voice-assets') {
    return aiConfigOptionsPayload(payload, command);
  }
  assertExactKeys(payload, ['kind', 'capabilityContract', 'search'], command);
  if (payload.capabilityContract !== '' || payload.search !== '') {
    throw invalidPayload(command, 'shared voice options input is invalid');
  }
  return { kind: payload.kind, capabilityContract: '', search: '' };
}

function textCandidatePayload(
  payload: Readonly<Record<string, unknown>>,
  command: string,
): NimiElectronLocalAppRecord {
  return textInputBasePayload(
    payload,
    command,
    ['messages', 'temperature', 'topP', 'maxTokens'],
  );
}

function textTurnPayload(
  payload: Readonly<Record<string, unknown>>,
  command: string,
): NimiElectronLocalAppRecord {
  // @nimi-authority: rule.nimi.sdks.feature-clients.local-app-text-behaviors
  try {
    return validateNimiLocalAppTextInput(payload) as unknown as NimiElectronLocalAppRecord;
  } catch {
    throw invalidPayload(command, 'text input is invalid');
  }
}

function textInputBasePayload(
  payload: Readonly<Record<string, unknown>>,
  command: string,
  allowedKeys: readonly string[],
): Record<string, NimiElectronLocalAppJson> {
  assertAllowedKeys(
    payload,
    allowedKeys,
    ['messages'],
    command,
  );
  if (!Array.isArray(payload.messages)
    || payload.messages.length === 0
    || payload.messages.length > MAX_TEXT_CANDIDATE_MESSAGES) {
    throw invalidPayload(command, 'messages is invalid');
  }
  let promptBytes = 0;
  let sawSystem = false;
  let sawUser = false;
  const messages = payload.messages.map((entry, index) => {
    if (!isPlainRecord(entry)) throw invalidPayload(command, `messages[${index}] is invalid`);
    assertExactKeys(entry, ['role', 'text'], command);
    const role = entry.role;
    if (role === 'system') {
      if (sawSystem || sawUser) throw invalidPayload(command, 'system message order is invalid');
      sawSystem = true;
    } else if (role === 'user') {
      sawUser = true;
    } else {
      throw invalidPayload(command, `messages[${index}].role is invalid`);
    }
    const text = requiredUtf8Text(
      entry.text,
      `messages[${index}].text`,
      command,
      MAX_TEXT_CANDIDATE_MESSAGE_BYTES,
    );
    promptBytes += Buffer.byteLength(role, 'utf8') + Buffer.byteLength(text, 'utf8');
    if (promptBytes > MAX_TEXT_CANDIDATE_PROMPT_BYTES) {
      throw invalidPayload(command, 'messages exceed the prompt bound');
    }
    return { role, text };
  });
  if (!sawUser) throw invalidPayload(command, 'at least one user message is required');
  const output: Record<string, NimiElectronLocalAppJson> = {
    messages: messages as unknown as NimiElectronLocalAppRecord[string],
  };
  if (payload.temperature !== undefined) output.temperature = boundedFiniteNumber(payload.temperature, 'temperature', command, 0, 2);
  if (payload.topP !== undefined) output.topP = boundedFiniteNumber(payload.topP, 'topP', command, 0, 1);
  if (payload.maxTokens !== undefined) output.maxTokens = boundedSafeInteger(payload.maxTokens, 'maxTokens', command, 0, MAX_TEXT_CANDIDATE_TOKENS);
  return output;
}

function validateScenarioSpec(value: unknown, command: string, execute: boolean): NimiElectronLocalAppJson {
  if (isPlainRecord(value) && value.type === 'audio-speaker-embed') {
    if (execute) throw invalidPayload(command, 'Speaker representation requires an asynchronous Job');
    try { return validateNimiLocalAppSpeakerEmbedSpec(value) as unknown as NimiElectronLocalAppJson; }
    catch { throw invalidPayload(command, 'Speaker representation input is invalid'); }
  }
  if (isPlainRecord(value) && value.type === 'text-decide') {
    // @nimi-authority: rule.nimi.runtime.ai-provider.text-decision
    // JSON content is canonical text, so App keys never read as authority
    // fields. The validated carrier form omits absent optional fields.
    if (!execute) throw invalidPayload(command, 'text-decide is a synchronous Scenario');
    try {
      return validateNimiLocalAppTextDecideShellSpec(value) as unknown as NimiElectronLocalAppJson;
    } catch {
      throw invalidPayload(command, 'text decision input is invalid');
    }
  }
  assertScenarioSpec(value, command, execute);
  return value as NimiElectronLocalAppJson;
}

function assertScenarioSpec(value: unknown, command: string, execute: boolean): void {
  if (!isPlainRecord(value) || typeof value.type !== 'string') {
    throw invalidPayload(command, 'scenario spec is invalid');
  }
  if (value.type === 'text-generate' && execute) {
    const { type: _type, ...input } = value;
    textTurnPayload(input, command);
    return;
  }
  assertNoForbiddenAuthorityValue(value, command);
  const acceptsInlineAudio = !execute
    && (value.type === 'local-speech-transcribe' || value.type === 'speech-transcribe' || value.type === 'voice-create' || value.type === 'audio-separate');
  validateJsonValue(value, command, 40 * 1024 * 1024, acceptsInlineAudio);
  if (value.type === 'text-rerank' && execute) {
    parseNimiAppRerankSpec(value);
    return;
  }
  if (value.type === 'text-embed' && execute) {
    const images = value.imageArtifactIds !== undefined;
    assertExactKeys(value, ['type', images ? 'imageArtifactIds' : 'inputs', ...(value.dimensions !== undefined ? ['dimensions'] : []), ...(value.purpose !== undefined ? ['purpose'] : [])], command);
    if (value.purpose !== undefined && value.purpose !== 'retrieval-document' && value.purpose !== 'retrieval-query') throw invalidPayload(command, 'embed purpose is invalid');
    if (value.dimensions !== undefined) boundedSafeInteger(value.dimensions, 'dimensions', command, 1, 0xffff_ffff);
    if (images) {
      if (!Array.isArray(value.imageArtifactIds) || !value.imageArtifactIds.length || value.imageArtifactIds.length > 16) throw invalidPayload(command, 'invalid embedding image batch');
      for (const id of value.imageArtifactIds) {
        if (!optionalBoundedIdentifier(id, 'embedding image artifact', command)) throw invalidPayload(command, 'embedding image artifact is required');
      }
      return;
    }
    if (!Array.isArray(value.inputs) || value.inputs.length === 0 || value.inputs.length > 16) {
      throw invalidPayload(command, 'embed inputs are invalid');
    }
    let total = 0;
    for (const input of value.inputs) {
      requiredUtf8Text(input, 'inputs', command, 32 * 1024);
      total += Buffer.byteLength(String(input), 'utf8');
    }
    if (total > 64 * 1024) throw invalidPayload(command, 'embed inputs exceed the prompt bound');
    return;
  }
  if (value.type === 'image-generate') {
    validateImageSpec(value, command);
    return;
  }
  if (execute) throw invalidPayload(command, 'execute scenario type is invalid');
  switch (value.type) {
    // @nimi-authority: rule.nimi.runtime.ai-provider.text-annotation
    case 'text-annotate': {
      assertExactKeys(value, ['type', 'language', 'texts'], command);
      if (typeof value.language !== 'string' || !/^[a-z-]{2,16}$/.test(value.language)
        || !Array.isArray(value.texts) || value.texts.length < 1 || value.texts.length > 64) {
        throw invalidPayload(command, 'annotation language or document batch is invalid');
      }
      let bytes = 0;
      for (const text of value.texts) {
        if (typeof text !== 'string' || /[\uD800-\uDFFF]/u.test(text)) throw invalidPayload(command, 'annotation requires valid Unicode');
        bytes += Buffer.byteLength(text, 'utf8');
      }
      if (bytes > 512 * 1024) throw invalidPayload(command, 'annotation input exceeds 512 KiB');
      return;
    }
    // @nimi-authority: rule.nimi.runtime.ai-provider.audio-separation
    case 'audio-separate': {
      assertAllowedKeys(value, ['type', 'mimeType', 'audioSource', 'sourceAudio', 'includeInstrumentParts'], ['type', 'mimeType'], command);
      if ((value.audioSource === undefined) === (value.sourceAudio === undefined)) throw invalidPayload(command, 'Audio separation requires exactly one source');
      if (value.includeInstrumentParts !== undefined && typeof value.includeInstrumentParts !== 'boolean') throw invalidPayload(command, 'Audio separation instrument request is invalid');
      if (value.sourceAudio !== undefined) {
        const source = value.sourceAudio;
        if (!isPlainRecord(source)) throw invalidPayload(command, 'Audio separation source is invalid');
        assertAllowedKeys(source, ['artifactId', 'range'], ['artifactId'], command);
        if (!optionalBoundedIdentifier(source.artifactId, 'sourceAudio artifactId', command)) throw invalidPayload(command, 'Audio separation source artifact is required');
        if (source.range !== undefined) {
          const range = source.range;
          if (!isPlainRecord(range)) throw invalidPayload(command, 'Audio separation range is invalid');
          assertExactKeys(range, ['startFrame', 'endFrame'], command);
          const startFrame = boundedSafeInteger(range.startFrame, 'sourceAudio startFrame', command, 0, 57600000);
          const endFrame = boundedSafeInteger(range.endFrame, 'sourceAudio endFrame', command, 1, 57600000);
          if (startFrame >= endFrame) throw invalidPayload(command, 'Audio separation source range is invalid');
        }
        return;
      }
      validateSpeechTranscribeSpec({ type: value.type, mimeType: value.mimeType, language: '', prompt: '', responseFormat: '', audioSource: value.audioSource }, command);
      return;
    }
    // @nimi-authority: rule.nimi.runtime.ai-provider.media-upscale-contract
    case 'image-upscale':
    case 'video-upscale':
      assertAllowedKeys(value, ['type', 'sourceArtifactId', 'scale', 'seed'], ['type', 'sourceArtifactId', 'scale'], command);
      if (!optionalBoundedIdentifier(value.sourceArtifactId, 'sourceArtifactId', command) || (value.scale !== 2 && value.scale !== 4)) throw invalidPayload(command, 'Super-resolution requires a source artifact and scale 2 or 4');
      if (value.seed !== undefined && (typeof value.seed !== 'number' || !Number.isInteger(value.seed) || value.seed < 0 || value.seed > 2147483647)) throw invalidPayload(command, 'Super-resolution seed is invalid');
      return;
    // @nimi-authority: rule.nimi.runtime.ai-provider.face-swap-video-job
    case 'video-face-swap':
      assertExactKeys(value, ['type', 'referenceImageArtifactId', 'targetVideoArtifactId', 'noFacePolicy'], command);
      if (!optionalBoundedIdentifier(value.referenceImageArtifactId, 'referenceImageArtifactId', command) || !optionalBoundedIdentifier(value.targetVideoArtifactId, 'targetVideoArtifactId', command) || (value.noFacePolicy !== 'fail' && value.noFacePolicy !== 'preserve-frame')) throw invalidPayload(command, 'video face replacement references and policy are required');
      return;
    // @nimi-authority: rule.nimi.runtime.ai-provider.face-swap-image-job
    case 'image-face-swap':
      assertExactKeys(value, ['type', 'referenceImageArtifactId', 'targetImageArtifactId'], command);
      if (!optionalBoundedIdentifier(value.referenceImageArtifactId, 'referenceImageArtifactId', command) || !optionalBoundedIdentifier(value.targetImageArtifactId, 'targetImageArtifactId', command)) throw invalidPayload(command, 'reference and target artifacts are required');
      return;
    // @nimi-authority: rule.nimi.runtime.ai-provider.r126
    case 'document-layout':
    case 'document-ocr':
      assertExactKeys(value, value.type === 'document-ocr' ? ['type','imageArtifactId','languages'] : ['type','imageArtifactId'], command);
      if (!optionalBoundedIdentifier(value.imageArtifactId, 'imageArtifactId', command)) throw invalidPayload(command, 'Document page image is required');
      if (value.type === 'document-ocr' && (!Array.isArray(value.languages) || !value.languages.length || value.languages.length > 8 ||
          value.languages.some(l => typeof l !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(l)) || new Set(value.languages).size !== value.languages.length)) throw invalidPayload(command, 'Invalid OCR language selection');
      return;
    case 'vision-hand-landmarks':
    case 'image-normal-map':
      assertExactKeys(value, value.type === 'image-normal-map' ? ['type', 'imageArtifactId', ...(value.convention === undefined ? [] : ['convention']), ...(value.strength === undefined ? [] : ['strength'])] : ['type', 'imageArtifactId'], command);
      if (!optionalBoundedIdentifier(value.imageArtifactId, 'imageArtifactId', command)) throw invalidPayload(command, 'an input image is required');
      if (value.type === 'image-normal-map') {
        if (value.convention !== undefined && value.convention !== 'opengl' && value.convention !== 'directx') throw invalidPayload(command, 'invalid normal convention');
        if (value.strength !== undefined) boundedFiniteNumber(value.strength, 'strength', command, 0.1, 2);
      }
      return;
    case 'vision-locate':
      assertExactKeys(value, ['type', 'imageArtifactId', 'query', 'geometry'], command);
      if (!optionalBoundedIdentifier(value.imageArtifactId, 'imageArtifactId', command)) throw invalidPayload(command, 'Locate image artifact is required');
      requiredUtf8Text(value.query, 'query', command, 8 * 1024);
      if (value.geometry !== 'box' && value.geometry !== 'point') throw invalidPayload(command, 'Locate geometry is invalid');
      return;
    case 'video-generate': validateVideoSpec(value, command); return;
    case 'speech-synthesize': validateSpeechSynthesizeSpec(value, command); return;
    case 'local-speech-transcribe':
    case 'speech-transcribe': validateSpeechTranscribeSpec(value, command); return;
    case 'voice-create': validateVoiceCreateSpec(value, command); return;
    case 'music-transcribe':
      try { validateNimiLocalAppMusicTranscribeSpec(value); } catch { throw invalidPayload(command, 'Music transcription input is invalid'); }
      return;
    case 'audio-voice-convert':
      try { validateNimiLocalAppVoiceConvertSpec(value); } catch { throw invalidPayload(command, 'Voice conversion input is invalid'); }
      return;
    case 'music-generate': validateMusicSpec(value, command); return;
    case 'sound-effect-generate':
      assertAllowedKeys(value, ['type', 'prompt', 'durationSeconds', 'loop', 'promptInfluence'], ['type', 'prompt'], command);
      requiredUtf8Text(value.prompt, 'prompt', command, 16 * 1024);
      if (value.durationSeconds !== undefined) boundedFiniteNumber(value.durationSeconds, 'durationSeconds', command, Number.MIN_VALUE, 600);
      if (value.promptInfluence !== undefined) boundedFiniteNumber(value.promptInfluence, 'promptInfluence', command, 0, 1);
      if (value.loop !== undefined && typeof value.loop !== 'boolean') throw invalidPayload(command, 'Invalid loop intent');
      return;
    case 'world-generate':
      assertAllowedKeys(value, ['type', 'prompt', 'displayName', 'image'], ['type', 'displayName'], command);
      optionalExactText(value.prompt, 'prompt', command, 32 * 1024);
      if (value.image !== undefined) {
        if (!isPlainRecord(value.image)) throw invalidPayload(command, 'World image is invalid');
        assertExactKeys(value.image, ['artifactId', 'projection'], command);
        if (!optionalBoundedIdentifier(value.image.artifactId, 'artifactId', command) ||
            !['ordinary', 'equirectangular-360'].includes(String(value.image.projection))) throw invalidPayload(command, 'World image requires its owned artifact and explicit projection');
      } else requiredUtf8Text(value.prompt, 'prompt', command, 32 * 1024);
      optionalExactText(value.displayName, 'displayName', command, 256);
      return;
    default: throw invalidPayload(command, 'job scenario type is invalid');
  }
}

function validateMusicSpec(value: Record<string, unknown>, command: string): void {
  try { validateNimiLocalAppMusicGenerateSpec(value); }
  catch { throw invalidPayload(command, 'Music generation input is invalid'); }
}

function validateImageSpec(value: Record<string, unknown>, command: string): void {
  assertAllowedKeys(
    value,
    ['type', 'prompt', 'negativePrompt', 'n', 'size', 'aspectRatio', 'quality', 'style', 'seed', 'referenceImages', 'referenceImageArtifactId', 'referenceImageArtifactIds', 'mask', 'responseFormat', 'maskArtifactId', 'strength', 'complexity', 'outputFormat', 'markup', 'markupArtifactId', 'frameCount', 'frameDurationMs', 'controlImage'],
    ['type', 'prompt', 'negativePrompt', 'size', 'aspectRatio', 'quality', 'style', 'referenceImages', 'referenceImageArtifactId', 'mask', 'responseFormat'],
    command,
  );
  requiredUtf8Text(value.prompt, 'prompt', command, 32 * 1024);
  if (value.controlImage !== undefined) {
    if (!isPlainRecord(value.controlImage)) throw invalidPayload(command, 'controlImage must be an object');
    const control = value.controlImage;
    assertAllowedKeys(control, ['imageArtifactId', 'type', 'strength'], ['imageArtifactId', 'type'], command);
    if (!optionalBoundedIdentifier(control.imageArtifactId, 'control image artifact', command)) throw invalidPayload(command, 'control image artifact is required');
    boundedSafeInteger(control.type, 'control image type', command, 1, 8);
    if (control.strength !== undefined && (typeof control.strength !== 'number' || !Number.isFinite(control.strength) || control.strength < 0 || control.strength > 2)) {
      throw invalidPayload(command, 'control image strength must be between zero and two');
    }
  }
  optionalExactText(value.negativePrompt, 'negativePrompt', command, 32 * 1024);
  for (const key of ['size', 'aspectRatio', 'quality', 'style']) optionalExactText(value[key], key, command, 128);
  if (value.n !== undefined) boundedSafeInteger(value.n, 'n', command, 0, 4);
  if (value.seed !== undefined) boundedSafeInteger(value.seed, 'seed', command, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(value.referenceImages) || value.referenceImages.length > 1) {
    throw invalidPayload(command, 'referenceImages is invalid');
  }
  for (const reference of value.referenceImages) requiredHttpsUrl(reference, 'referenceImages', command);
  const referenceImageArtifactId = optionalBoundedIdentifier(
    value.referenceImageArtifactId,
    'referenceImageArtifactId',
    command,
  );
  if (value.referenceImageArtifactIds !== undefined) {
    const ids = value.referenceImageArtifactIds;
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 14 || referenceImageArtifactId || value.referenceImages.length) {
      throw invalidPayload(command, 'ordered image references require 2 to 14 owned images and no other reference carrier');
    }
    for (const id of ids) {
      if (!optionalBoundedIdentifier(id, 'referenceImageArtifactIds', command)) throw invalidPayload(command, 'empty image reference');
    }
  }
  if (referenceImageArtifactId !== '' && value.referenceImages.length !== 0) {
    throw invalidPayload(command, 'image reference carriers are mutually exclusive');
  }
  const mask = optionalExactText(value.mask, 'mask', command, 2048);
  if (mask !== '') requiredHttpsUrl(mask, 'mask', command);
  const maskArtifactId = value.maskArtifactId === undefined ? '' : optionalBoundedIdentifier(value.maskArtifactId, 'maskArtifactId', command);
  if (mask && maskArtifactId || maskArtifactId && !referenceImageArtifactId) throw invalidPayload(command, 'mask requires one compatible source carrier');
  if (value.strength !== undefined && (typeof value.strength !== 'number' || !Number.isFinite(value.strength) || !referenceImageArtifactId)) throw invalidPayload(command, 'image strength requires a source artifact and finite value');
  const complexity = value.complexity === undefined ? '' : optionalExactText(value.complexity, 'complexity', command, 16);
  const outputFormat = value.outputFormat === undefined ? '' : optionalExactText(value.outputFormat, 'outputFormat', command, 16);
  if (!['', 'low', 'medium', 'high'].includes(complexity) || !['', 'png', 'jpeg', 'webp', 'gif', 'svg'].includes(outputFormat)) throw invalidPayload(command, 'image render options are invalid');
  const markup = value.markup === undefined ? '' : optionalExactText(value.markup, 'markup', command, 2048);
  if (markup) requiredHttpsUrl(markup, 'markup', command);
  const markupArtifactId = value.markupArtifactId === undefined ? '' : optionalBoundedIdentifier(value.markupArtifactId, 'markupArtifactId', command);
  if (markup && markupArtifactId || (markup || markupArtifactId) && (mask || maskArtifactId || !referenceImageArtifactId && value.referenceImages.length === 0)) throw invalidPayload(command, 'markup requires a source and excludes masks');
  if (value.frameCount !== undefined) boundedSafeInteger(value.frameCount, 'frameCount', command, 2, 16);
  if (value.frameDurationMs !== undefined) boundedSafeInteger(value.frameDurationMs, 'frameDurationMs', command, 20, 2000);
  if ((value.frameCount !== undefined || value.frameDurationMs !== undefined) && outputFormat !== 'gif') throw invalidPayload(command, 'animation controls require GIF output');
  if (!['', 'b64_json', 'url'].includes(String(value.responseFormat))) {
    throw invalidPayload(command, 'responseFormat is invalid');
  }
}

function validateVideoSpec(value: Record<string, unknown>, command: string): void {
  assertExactKeys(value, ['type', 'prompt', 'negativePrompt', 'mode', 'content', 'options'], command);
  optionalExactText(value.prompt, 'prompt', command, 32 * 1024);
  optionalExactText(value.negativePrompt, 'negativePrompt', command, 32 * 1024);
  if (!['t2v', 'i2v-first-frame', 'i2v-first-last', 'i2v-reference'].includes(String(value.mode))
    || !Array.isArray(value.content) || value.content.length > 51
    || (value.prompt === '' && value.content.length === 0)) throw invalidPayload(command, 'video spec is invalid');
  for (const itemValue of value.content) {
    if (!isPlainRecord(itemValue) || typeof itemValue.type !== 'string'
      || !['prompt', 'first-frame', 'last-frame', 'reference-image', 'reference-video', 'reference-audio'].includes(String(itemValue.role))) {
      throw invalidPayload(command, 'video content is invalid');
    }
    if (itemValue.type === 'text') {
      assertExactKeys(itemValue, ['type', 'role', 'text'], command);
      requiredUtf8Text(itemValue.text, 'content.text', command, 8 * 1024);
    } else if (['image-url', 'video-url', 'audio-url'].includes(itemValue.type)) {
      assertExactKeys(itemValue, ['type', 'role', 'url'], command);
      requiredHttpsUrl(itemValue.url, 'content.url', command);
    } else if (itemValue.type === 'artifact-ref') {
      assertExactKeys(itemValue, ['type', 'role', 'artifactId'], command);
      requiredText(itemValue.artifactId, 'artifactId', command, 128);
    } else throw invalidPayload(command, 'video content type is invalid');
  }
  if (!isPlainRecord(value.options)) throw invalidPayload(command, 'video options are invalid');
  assertAllowedKeys(
    value.options,
    ['resolution', 'ratio', 'durationSec', 'frames', 'fps', 'seed', 'cameraFixed', 'watermark', 'generateAudio', 'draft', 'returnLastFrame'],
    ['resolution', 'ratio'],
    command,
  );
  optionalExactText(value.options.resolution, 'resolution', command, 64);
  optionalExactText(value.options.ratio, 'ratio', command, 64);
  if (value.options.durationSec !== undefined) boundedSafeInteger(value.options.durationSec, 'durationSec', command, -1, 600);
  if (value.options.frames !== undefined) boundedSafeInteger(value.options.frames, 'frames', command, 0, 100_000);
  if (value.options.fps !== undefined) boundedSafeInteger(value.options.fps, 'fps', command, 0, 120);
  if (value.options.seed !== undefined) boundedSafeInteger(value.options.seed, 'seed', command, -1, 4_294_967_295);
  for (const key of ['cameraFixed', 'watermark', 'generateAudio', 'draft', 'returnLastFrame']) {
    if (value.options[key] !== undefined && typeof value.options[key] !== 'boolean') throw invalidPayload(command, `${key} is invalid`);
  }
}

function validateSpeechSynthesizeSpec(value: Record<string, unknown>, command: string): void {
  assertAllowedKeys(
    value,
    ['type', 'text', 'language', 'audioFormat', 'sampleRateHz', 'speed', 'pitch', 'volume', 'emotion', 'voiceRef', 'timingMode', 'voiceRenderHints'],
    ['type', 'text', 'language', 'audioFormat', 'emotion', 'voiceRef', 'timingMode', 'voiceRenderHints'],
    command,
  );
  requiredUtf8Text(value.text, 'text', command, 32 * 1024);
  optionalExactText(value.language, 'language', command, 64);
  optionalExactText(value.audioFormat, 'audioFormat', command, 64);
  optionalExactText(value.emotion, 'emotion', command, 128);
  if (value.sampleRateHz !== undefined) boundedSafeInteger(value.sampleRateHz, 'sampleRateHz', command, 0, 192_000);
  if (!['none', 'word', 'char'].includes(String(value.timingMode))) throw invalidPayload(command, 'speech options are invalid');
  if (value.speed !== undefined) boundedFiniteNumber(value.speed, 'speed', command, 0, 4);
  if (value.pitch !== undefined) boundedFiniteNumber(value.pitch, 'pitch', command, -24, 24);
  if (value.volume !== undefined) boundedFiniteNumber(value.volume, 'volume', command, 0, 4);
  if (value.voiceRef !== null) {
    if (!isPlainRecord(value.voiceRef)) throw invalidPayload(command, 'voiceRef is invalid');
    assertExactKeys(value.voiceRef, ['type', 'id'], command);
    if (!['preset', 'voice-asset'].includes(String(value.voiceRef.type))) throw invalidPayload(command, 'voiceRef type is invalid');
    requiredText(value.voiceRef.id, 'voiceRef.id', command, 128);
  }
  if (value.voiceRenderHints !== null) {
    if (!isPlainRecord(value.voiceRenderHints)) throw invalidPayload(command, 'voiceRenderHints is invalid');
    assertExactKeys(value.voiceRenderHints, ['stability', 'similarityBoost', 'style', 'useSpeakerBoost', 'speed'], command);
    for (const key of ['stability', 'similarityBoost', 'style', 'speed']) boundedFiniteNumber(value.voiceRenderHints[key], key, command, 0, 10);
    if (typeof value.voiceRenderHints.useSpeakerBoost !== 'boolean') throw invalidPayload(command, 'useSpeakerBoost is invalid');
  }
}

function validateSpeechTranscribeSpec(value: Record<string, unknown>, command: string): void {
  assertAllowedKeys(
    value,
    ['type', 'mimeType', 'language', 'timestamps', 'diarization', 'speakerCount', 'prompt', 'audioSource', 'responseFormat'],
    ['type', 'mimeType', 'language', 'prompt', 'audioSource', 'responseFormat'],
    command,
  );
  optionalExactText(value.mimeType, 'mimeType', command, 128);
  optionalExactText(value.language, 'language', command, 64);
  optionalExactText(value.prompt, 'prompt', command, 4 * 1024);
  optionalExactText(value.responseFormat, 'responseFormat', command, 64);
  if ((value.timestamps !== undefined && typeof value.timestamps !== 'boolean')
    || (value.diarization !== undefined && typeof value.diarization !== 'boolean')
    || !isPlainRecord(value.audioSource)) throw invalidPayload(command, 'transcription spec is invalid');
  if (value.speakerCount !== undefined) boundedSafeInteger(value.speakerCount, 'speakerCount', command, 0, 32);
  if (value.audioSource.type === 'bytes') {
    assertExactKeys(value.audioSource, ['type', 'bytes'], command);
    validateInputBytes(value.audioSource.bytes, 32 * 1024 * 1024, command);
    if (value.mimeType === '') throw invalidPayload(command, 'mimeType is required for bytes');
  } else if (value.audioSource.type === 'uri') {
    assertExactKeys(value.audioSource, ['type', 'uri'], command);
    requiredHttpsUrl(value.audioSource.uri, 'audioSource.uri', command);
  } else throw invalidPayload(command, 'audioSource type is invalid');
}

function validateVoiceCreateSpec(value: Record<string, unknown>, command: string): void {
  if (value.creationSource === 'reference-audio') {
    assertExactKeys(value, ['type', 'creationSource', 'referenceAudio', 'referenceAudioMime', 'languageHints', 'preferredName', 'text'], command);
    optionalExactText(value.referenceAudioMime, 'referenceAudioMime', command, 128);
    optionalExactText(value.preferredName, 'preferredName', command, 256);
    optionalExactText(value.text, 'text', command, 32 * 1024);
    if (!Array.isArray(value.languageHints) || value.languageHints.length > 8 || !isPlainRecord(value.referenceAudio)) {
      throw invalidPayload(command, 'voice reference-audio input is invalid');
    }
    for (const hint of value.languageHints) requiredText(hint, 'languageHint', command, 64);
    if (value.referenceAudio.type === 'bytes') {
      assertExactKeys(value.referenceAudio, ['type', 'bytes'], command);
      validateInputBytes(value.referenceAudio.bytes, 20 * 1024 * 1024, command);
      if (value.referenceAudioMime === '') throw invalidPayload(command, 'referenceAudioMime is required');
    } else if (value.referenceAudio.type === 'uri') {
      assertExactKeys(value.referenceAudio, ['type', 'uri'], command);
      requiredHttpsUrl(value.referenceAudio.uri, 'referenceAudio.uri', command);
    } else throw invalidPayload(command, 'referenceAudio type is invalid');
    return;
  }
  if (value.creationSource === 'text-description') {
    assertExactKeys(value, ['type', 'creationSource', 'instructionText', 'previewText', 'language', 'preferredName'], command);
    requiredUtf8Text(value.instructionText, 'instructionText', command, 8 * 1024);
    optionalExactText(value.previewText, 'previewText', command, 8 * 1024);
    optionalExactText(value.language, 'language', command, 64);
    optionalExactText(value.preferredName, 'preferredName', command, 256);
    return;
  }
  throw invalidPayload(command, 'voice creationSource is invalid');
}

function optionalExactText(value: unknown, field: string, command: string, maxBytes: number): string {
  if (typeof value !== 'string' || value.trim() !== value || value.includes('\0')
    || Buffer.byteLength(value, 'utf8') > maxBytes) throw invalidPayload(command, `${field} is invalid`);
  return value;
}

function optionalBoundedIdentifier(value: unknown, field: string, command: string): string {
  const text = optionalExactText(value, field, command, 128);
  if (/[\u0000-\u001f\u007f]/u.test(text)) throw invalidPayload(command, `${field} is invalid`);
  return text;
}

function memoryPageToken(value: unknown, command: string): string {
  if (typeof value !== 'string' || value.trim() !== value
    || Buffer.byteLength(value, 'utf8') > 1024
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw invalidPayload(command, 'pageToken is invalid');
  }
  return value;
}

function validateInputBytes(value: unknown, maximum: number, command: string): void {
  if (!isNimiLocalAppByteView(value) || value.byteLength === 0 || value.byteLength > maximum) {
    throw invalidPayload(command, 'inline bytes are invalid');
  }
}

function requiredHttpsUrl(value: unknown, field: string, command: string): string {
  const text = requiredText(value, field, command, 2048);
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'https:' || !parsed.hostname) throw new Error('invalid');
  } catch {
    throw invalidPayload(command, `${field} is invalid`);
  }
  return text;
}

function boundedFiniteNumber(
  value: unknown,
  field: string,
  command: string,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw invalidPayload(command, `${field} is invalid`);
  }
  return value;
}

function boundedSafeInteger(
  value: unknown,
  field: string,
  command: string,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw invalidPayload(command, `${field} is invalid`);
  }
  return value;
}

function identifiers(
  payload: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  command: string,
  optional = new Set<string>(),
  exactKeys: readonly string[] = keys,
): NimiElectronLocalAppRecord {
  assertExactKeys(payload, exactKeys, command);
  const record: Record<string, string> = {};
  for (const key of keys) {
    const value = typeof payload[key] === 'string' ? payload[key] : '';
    if (optional.has(key) && value === '') {
      record[key] = '';
      continue;
    }
    record[key] = requiredText(payload[key], key, command, MAX_IDENTIFIER_LENGTH);
  }
  return record;
}

function storagePathPayload(
  payload: Readonly<Record<string, unknown>>,
  command: string,
): NimiElectronLocalAppRecord {
  assertExactKeys(payload, ['relativePath'], command);
  const relativePath = typeof payload.relativePath === 'string' ? payload.relativePath : '';
  if (!isCanonicalStoragePath(relativePath)) throw invalidPayload(command, 'relativePath is invalid');
  return { relativePath };
}

function assetPathPayload(payload: Readonly<Record<string, unknown>>, command: string): NimiElectronLocalAppRecord {
  assertExactKeys(payload, ['relativePath'], command);
  return { relativePath: assetPath(payload.relativePath, 'relativePath', command) };
}

function assetPath(value: unknown, field: string, command: string): string {
  const path = typeof value === 'string' ? value : '';
  if (!isCanonicalAssetPath(path)) throw invalidPayload(command, `${field} is invalid`);
  return path;
}

function isCanonicalAssetPath(value: string): boolean {
  const components = value.split('/');
  if (!value || value.trim() !== value || !isWellFormedUnicode(value) || value.normalize('NFC') !== value
    || Buffer.byteLength(value, 'utf8') > 1024 || value.startsWith('/') || value.endsWith('/')
    || /[\\\0<>:"|?*]/u.test(value) || components.length > 32) return false;
  return components.every((segment) => {
    if (!segment || segment === '.' || segment === '..' || Buffer.byteLength(segment, 'utf8') > 255
      || segment.endsWith('.') || segment.endsWith(' ') || /[\u0000-\u001f\u007f]/u.test(segment)) return false;
    const base = segment.split('.', 1)[0]?.toUpperCase() ?? '';
    return !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(base);
  });
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    if (unit > 0xdbff || index + 1 >= value.length) return false;
    const next = value.charCodeAt(index + 1);
    if (next < 0xdc00 || next > 0xdfff) return false;
    index += 1;
  }
  return true;
}

function isCanonicalAssetPrefix(value: string): boolean {
  return isCanonicalAssetPath(value.endsWith('/') ? value.slice(0, -1) : value);
}

function validAssetMediaType(value: unknown, command: string): string {
  const mediaType = requiredText(value, 'mediaType', command, 255);
  if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/u.test(mediaType)) {
    throw invalidPayload(command, 'mediaType is invalid');
  }
  return mediaType.toLowerCase();
}

function isCanonicalStoragePath(value: string): boolean {
  if (!value || value.trim() !== value || Buffer.byteLength(value, 'utf8') > 240 || !value.endsWith('.json') || value.startsWith('/') || /[\\:\0]/u.test(value)) return false;
  return value.split('/').every((segment) => {
    if (!segment || segment === '.' || segment === '..' || segment.length > 128 || segment.endsWith('.')) return false;
    const base = segment.split('.', 1)[0]?.toUpperCase() ?? '';
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(base)) return false;
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(segment);
  });
}

function validateStorageJsonValue(value: unknown, command: string): void {
  validateJsonValue(value, command, 256 * 1024);
}

function validateJsonValue(
  value: unknown,
  command: string,
  maxBytes: number,
  admitInlineBytes = false,
): void {
  const state = { nodes: 0, ancestors: new Set<object>() };
  const inlineBytes = new WeakSet<object>();
  const visit = (entry: unknown, depth = 0): void => {
    state.nodes += 1;
    if (depth > 32 || state.nodes > 100_000) {
      throw invalidPayload(command, 'value exceeds structural bounds');
    }
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return;
    if (typeof entry === 'number' && Number.isFinite(entry)) return;
    if (!entry || typeof entry !== 'object' || state.ancestors.has(entry)) {
      throw invalidPayload(command, 'value is not JSON-compatible');
    }
    // Inline media is an exact byte view bounded at its own field; it is not
    // charged against the JSON document budget.
    if (admitInlineBytes && isNimiLocalAppByteView(entry)) {
      inlineBytes.add(entry);
      return;
    }
    state.ancestors.add(entry);
    if (Array.isArray(entry)) {
      for (const item of entry) visit(item, depth + 1);
    } else if (Object.getPrototypeOf(entry) === Object.prototype) {
      for (const item of Object.values(entry as Record<string, unknown>)) visit(item, depth + 1);
    } else {
      throw invalidPayload(command, 'value is not JSON-compatible');
    }
    state.ancestors.delete(entry);
  };
  visit(value);
  const encoded = JSON.stringify(value, admitInlineBytes
    ? (_key, entry: unknown) => (
        entry && typeof entry === 'object' && inlineBytes.has(entry)
          ? `[inline-bytes:${(entry as Uint8Array).byteLength}]`
          : entry
      )
    : undefined);
  if (typeof encoded !== 'string' || Buffer.byteLength(encoded, 'utf8') > maxBytes) {
    throw invalidPayload(command, 'value exceeds the JSON document bound');
  }
}

function assertNoPortableAppAIConfigFields(value: unknown, command: string): void {
  if (Array.isArray(value)) {
    for (const entry of value) assertNoPortableAppAIConfigFields(entry, command);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.replace(/[^a-z0-9]/giu, '').toLowerCase();
    if (FORBIDDEN_PORTABLE_APP_AI_CONFIG_FIELDS.has(normalized)) {
      throw invalidPayload(command, `portable App AIConfig field ${key} is forbidden`);
    }
    assertNoPortableAppAIConfigFields(entry, command);
  }
}

function assertNoForbiddenAuthorityValue(value: unknown, command: string): void {
  if (ArrayBuffer.isView(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) assertNoForbiddenAuthorityValue(entry, command);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_RENDERER_FIELDS.has(key)) {
      throw invalidPayload(command, `renderer authority field ${key} is forbidden`);
    }
    assertNoForbiddenAuthorityValue(entry, command);
  }
}

function presentationAssetsPayload(
  value: unknown,
  command: string,
): NimiElectronLocalAppRecord[string] {
  if (!Array.isArray(value) || value.length > 2) {
    throw invalidPayload(command, 'importedAssets is invalid');
  }
  let totalImportedBytes = 0;
  return value.map((entry, index) => {
    if (!isPlainRecord(entry)) {
      throw invalidPayload(command, `importedAssets[${index}] is invalid`);
    }
    assertExactKeys(entry, ['role', 'fileName', 'mediaType', 'content', 'sha256'], command);
    if (entry.role !== 'avatar' && entry.role !== 'background' && entry.role !== 'resource-pack') {
      throw invalidPayload(command, `importedAssets[${index}].role is invalid`);
    }
    const contentLimit = entry.role === 'resource-pack' ? 2 * 1024 * 1024 : 64 * 1024 * 1024;
    if (!isNimiLocalAppByteView(entry.content)
      || entry.content.byteLength === 0
      || entry.content.byteLength > contentLimit) {
      throw invalidPayload(command, `importedAssets[${index}].content is invalid`);
    }
    totalImportedBytes += entry.content.byteLength;
    if (totalImportedBytes > LOCAL_APP_PRESENTATION_COMMIT_MAX_BYTES) {
      throw invalidPayload(command, 'importedAssets exceed the protected carrier byte limit');
    }
    return {
      role: entry.role,
      fileName: requiredText(entry.fileName, `importedAssets[${index}].fileName`, command, 512),
      mediaType: requiredText(entry.mediaType, `importedAssets[${index}].mediaType`, command, 512),
      content: Buffer.from(entry.content),
      sha256: requiredText(entry.sha256, `importedAssets[${index}].sha256`, command, 512),
    };
  }) as unknown as NimiElectronLocalAppRecord[string];
}

function assertNoForbiddenAuthority(payload: Readonly<Record<string, unknown>>, command: string): void {
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_RENDERER_FIELDS.has(key)) {
      throw invalidPayload(command, `renderer authority field ${key} is forbidden`);
    }
  }
}

function assertExactKeys(payload: Readonly<Record<string, unknown>>, keys: readonly string[], command: string): void {
  if (JSON.stringify(Object.keys(payload).sort()) !== JSON.stringify([...keys].sort())) {
    throw invalidPayload(command, `payload fields must be exactly ${keys.join(', ') || '<empty>'}`);
  }
}

function assertAllowedKeys(
  payload: Readonly<Record<string, unknown>>,
  allowedKeys: readonly string[],
  requiredKeys: readonly string[],
  command: string,
): void {
  const keys = Object.keys(payload);
  if (keys.some((key) => !allowedKeys.includes(key))
    || requiredKeys.some((key) => !Object.hasOwn(payload, key))) {
    throw invalidPayload(command, `payload fields must be limited to ${allowedKeys.join(', ')}`);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function nonNegativeInteger(value: unknown, command: string, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalidPayload(command, `${field} is invalid`);
  }
  return value;
}

function worldVisibility(value: unknown, command: string): 'private' | 'unlisted' | 'public' | 'system' {
  if (value !== 'private' && value !== 'unlisted' && value !== 'public' && value !== 'system') {
    throw invalidPayload(command, 'visibility is invalid');
  }
  return value;
}

function personaWritableVisibility(value: unknown, command: string): 'private' | 'unlisted' | 'public' {
  if (value !== 'private' && value !== 'unlisted' && value !== 'public') {
    throw invalidPayload(command, 'visibility is invalid');
  }
  return value;
}

function requiredText(value: unknown, field: string, command: string, maxLength: number): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value || normalized.length > maxLength) {
    throw invalidPayload(command, `${field} is invalid`);
  }
  return normalized;
}

function decimalRevision(value: unknown, field: string, command: string, allowZero: boolean): string {
  if (typeof value !== 'string'
    || !/^(?:0|[1-9][0-9]*)$/u.test(value)
    || (!allowZero && value === '0')) {
    throw invalidPayload(command, `${field} is invalid`);
  }
  return value;
}

function decimalUint64(value: unknown, field: string, command: string, allowZero: boolean): string {
  const normalized = decimalRevision(value, field, command, allowZero);
  if (BigInt(normalized) > 18_446_744_073_709_551_615n) {
    throw invalidPayload(command, `${field} is invalid`);
  }
  return normalized;
}

function requiredUtf8Text(value: unknown, field: string, command: string, maxBytes: number): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value || Buffer.byteLength(normalized, 'utf8') > maxBytes) {
    throw invalidPayload(command, `${field} is invalid`);
  }
  return normalized;
}

function conversationInputParts(value: unknown, command: string): NimiElectronLocalAppJson {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) {
    throw invalidPayload(command, 'conversation parts are invalid');
  }
  let textSeen = false;
  let artifactSeen = false;
  return value.map((part, index) => {
    if (!isPlainRecord(part) || typeof part.kind !== 'string') {
      throw invalidPayload(command, `conversation part ${index} is invalid`);
    }
    if (part.kind === 'text') {
      assertExactKeys(part, ['kind', 'text'], command);
      if (textSeen || artifactSeen || index !== 0 || typeof part.text !== 'string'
        || !part.text.trim() || part.text.includes('\0') || Buffer.byteLength(part.text, 'utf8') > 64 * 1024) {
        throw invalidPayload(command, `conversation text part ${index} is invalid`);
      }
      textSeen = true;
      return { kind: 'text', text: part.text } as NimiElectronLocalAppRecord;
    }
    if (part.kind === 'artifact-ref') {
      assertExactKeys(part, ['kind', 'artifactId'], command);
      if (artifactSeen) throw invalidPayload(command, `conversation artifact part ${index} is invalid`);
      artifactSeen = true;
      return {
        kind: 'artifact-ref',
        artifactId: requiredText(part.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
      } as NimiElectronLocalAppRecord;
    }
    throw invalidPayload(command, `conversation part ${index} kind is invalid`);
  });
}

function boundedImageMime(value: unknown, command: string): string {
  const mimeType = typeof value === 'string' ? value : '';
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
    throw invalidPayload(command, 'image MIME is invalid');
  }
  return mimeType;
}

function videoInteger(value: unknown, zero: boolean, command: string): string {
  if (typeof value !== 'string' || !(zero ? /^(0|[1-9][0-9]{0,19})$/u : /^[1-9][0-9]{0,19}$/u).test(value) || BigInt(value) > 18446744073709551615n) throw invalidPayload(command, 'video integer is invalid');
  return value;
}

function videoSessionScope(value: Readonly<Record<string, unknown>>, command: string): NimiElectronLocalAppRecord {
  return { videoSessionId: requiredText(value.videoSessionId, 'videoSessionId', command, 128), generation: videoInteger(value.generation, false, command) };
}

function realtimeScope(
  payload: Readonly<Record<string, unknown>>,
  command: string,
  agent: boolean,
  extraKeys: readonly string[] = [],
): NimiElectronLocalAppRecord {
  const keys = [...(agent ? ['agentHandle'] : []), 'realtimeSessionId', 'generation', ...extraKeys];
  assertExactKeys(payload, keys, command);
  const generation = typeof payload.generation === 'string' && /^[1-9][0-9]*$/u.test(payload.generation)
    ? payload.generation
    : '';
  if (!generation) throw invalidPayload(command, 'Realtime generation is invalid');
  return {
    ...(agent ? { agentHandle: requiredText(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH) } : {}),
    realtimeSessionId: requiredText(payload.realtimeSessionId, 'realtimeSessionId', command, MAX_IDENTIFIER_LENGTH),
    generation,
  };
}

function realtimeAudioFormat(value: unknown, command: string): NimiElectronLocalAppRecord {
  if (!isPlainRecord(value)) throw invalidPayload(command, 'Realtime audio format is invalid');
  assertExactKeys(value, ['codec', 'sampleRateHz', 'channelCount', 'frameDurationMs', 'maximumFrameBytes'], command);
  if (value.codec !== 'pcm-s16le') throw invalidPayload(command, 'Realtime audio codec is invalid');
  return {
    codec: value.codec,
    sampleRateHz: boundedSafeInteger(value.sampleRateHz, 'sampleRateHz', command, 8_000, 192_000),
    channelCount: boundedSafeInteger(value.channelCount, 'channelCount', command, 1, 2),
    frameDurationMs: boundedSafeInteger(value.frameDurationMs, 'frameDurationMs', command, 1, 100),
    maximumFrameBytes: boundedSafeInteger(value.maximumFrameBytes, 'maximumFrameBytes', command, 1, 64 * 1024),
  };
}

function realtimeTurnDetection(value: unknown, command: string): 'server-vad' | 'manual' {
  if (value !== 'server-vad' && value !== 'manual') throw invalidPayload(command, 'Realtime turn detection is invalid');
  return value;
}

function realtimeInput(value: unknown, command: string, allowOwnerContext: boolean): NimiElectronLocalAppRecord {
  if (!isPlainRecord(value) || typeof value.type !== 'string') throw invalidPayload(command, 'Realtime input is invalid');
  if (value.type === 'text') {
    assertExactKeys(value, ['type', 'requestId', 'text'], command);
    return {
      type: 'text',
      requestId: requiredText(value.requestId, 'requestId', command, MAX_IDENTIFIER_LENGTH),
      text: requiredText(value.text, 'text', command, 64 * 1024),
    };
  }
  if (value.type === 'audio-frame') {
    assertExactKeys(value, ['type', 'inputTrackId', 'utteranceId', 'frameSequence', 'frame'], command);
    if (!Array.isArray(value.frame) || value.frame.length === 0 || value.frame.length > 64 * 1024
      || value.frame.some((entry) => !Number.isInteger(entry) || Number(entry) < 0 || Number(entry) > 255)
      || typeof value.frameSequence !== 'string' || !/^[1-9][0-9]*$/u.test(value.frameSequence)) {
      throw invalidPayload(command, 'Realtime audio frame is invalid');
    }
    return {
      type: 'audio-frame',
      inputTrackId: requiredText(value.inputTrackId, 'inputTrackId', command, MAX_IDENTIFIER_LENGTH),
      utteranceId: allowOwnerContext && value.utteranceId === '' ? '' : requiredText(value.utteranceId, 'utteranceId', command, MAX_IDENTIFIER_LENGTH),
      frameSequence: value.frameSequence,
      frame: [...value.frame] as NimiElectronLocalAppJson,
    };
  }
  if (!allowOwnerContext && value.type === 'capture-stopped') {
    assertExactKeys(value, ['type', 'inputTrackId', 'utteranceId'], command);
    return {
      type: 'capture-stopped',
      inputTrackId: requiredText(value.inputTrackId, 'inputTrackId', command, MAX_IDENTIFIER_LENGTH),
      utteranceId: requiredText(value.utteranceId, 'utteranceId', command, MAX_IDENTIFIER_LENGTH),
    };
  }
  if (allowOwnerContext && value.type === 'owner-context') {
    assertAllowedKeys(value, ['type', 'requestId', 'kind', 'text', 'contextRequestId'], ['type', 'requestId', 'kind', 'text'], command);
    if (!['instruction', 'context', 'sanitized-result'].includes(String(value.kind))) {
      throw invalidPayload(command, 'Realtime owner context kind is invalid');
    }
    return {
      type: 'owner-context',
      requestId: requiredText(value.requestId, 'requestId', command, MAX_IDENTIFIER_LENGTH),
      kind: value.kind as string,
      ...(value.contextRequestId === undefined ? {} : { contextRequestId: requiredText(value.contextRequestId, 'contextRequestId', command, MAX_IDENTIFIER_LENGTH) }),
      text: requiredText(value.text, 'text', command, 64 * 1024),
    };
  }
  throw invalidPayload(command, 'Realtime input variant is invalid');
}

function activeConversationStreams(host: NimiElectronLocalAppHost): Set<string> {
  let streams = ACTIVE_CONVERSATION_STREAMS.get(host);
  if (!streams) {
    streams = new Set();
    ACTIVE_CONVERSATION_STREAMS.set(host, streams);
  }
  return streams;
}

function activeScenarioStreams(
  host: NimiElectronLocalAppHost,
): Map<string, 'textTurnSubscribe' | 'scenarioJobSubscribe'> {
  let streams = ACTIVE_SCENARIO_STREAMS.get(host);
  if (!streams) {
    streams = new Map();
    ACTIVE_SCENARIO_STREAMS.set(host, streams);
  }
  return streams;
}

// @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
async function dispatchScenarioExecute(
  host: NimiElectronLocalAppHost,
  sender: object,
  payload: NimiElectronLocalAppRecord,
  operationGate: (<T>(operation: () => Promise<T>) => Promise<T>) | undefined,
): Promise<unknown> {
  const owners = ACTIVE_SCENARIO_EXECUTIONS.get(host) ?? new Map<object, Map<string, ActiveScenarioExecution>>();
  ACTIVE_SCENARIO_EXECUTIONS.set(host, owners);
  const executions = owners.get(sender) ?? new Map<string, ActiveScenarioExecution>();
  if (payload.action === 'cancel') {
    const callId = String(payload.callId);
    const active = executions.get(callId);
    if (active && !active.controller.signal.aborted) active.controller.abort();
    return { callId, canceled: Boolean(active) };
  }
  // Every call is tracked so session invalidation can cancel it; a call without
  // a renderer correlation gets a Host-local key that no callId can spell.
  const callId = typeof payload.callId === 'string' ? payload.callId : undefined;
  if (callId !== undefined && executions.has(callId)) {
    throw new NimiElectronLocalAppHostError('invalid-payload', false);
  }
  if (executions.size >= MAX_SCENARIO_EXECUTIONS_PER_SENDER) {
    throw new NimiElectronLocalAppHostError('resource-exhausted', true);
  }
  scenarioExecutionSequence += 1;
  const key = callId ?? `#host-${scenarioExecutionSequence}`;
  const controller = new AbortController();
  const active: ActiveScenarioExecution = { controller };
  executions.set(key, active);
  owners.set(sender, executions);
  const record: NimiElectronLocalAppRecord = {
    spec: payload.spec as NimiElectronLocalAppJson,
    ...(payload.timeoutMs !== undefined ? { timeoutMs: payload.timeoutMs } : {}),
  };
  try {
    const run = () => {
      if (controller.signal.aborted) return Promise.reject(scenarioExecutionStopped(controller));
      return host.scenarioExecute(record, { signal: controller.signal });
    };
    return await (operationGate ? operationGate(run) : run());
  } catch (error) {
    if (controller.signal.aborted) throw scenarioExecutionStopped(controller);
    throw error;
  } finally {
    if (executions.get(key) === active) executions.delete(key);
    if (executions.size === 0 && owners.get(sender) === executions) owners.delete(sender);
  }
}

function scenarioExecutionStopped(controller: AbortController): NimiElectronLocalAppHostError {
  return controller.signal.reason === SCENARIO_EXECUTIONS_INVALIDATED
    ? new NimiElectronLocalAppHostError('session-invalid', false)
    : new NimiElectronLocalAppHostError('canceled', false);
}

function scenarioCallId(value: unknown, command: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)) {
    throw invalidPayload(command, 'scenario execute callId is invalid');
  }
  return value;
}

function activeActivityStreams(host: NimiElectronLocalAppHost): Map<string, 'changes' | 'deliveries'> {
  let streams = ACTIVE_ACTIVITY_STREAMS.get(host);
  if (!streams) {
    streams = new Map();
    ACTIVE_ACTIVITY_STREAMS.set(host, streams);
  }
  return streams;
}

function isActivityStreamEvent(kind: 'changes' | 'deliveries', event: unknown): boolean {
  if (!isPlainRecord(event)) return false;
  const keys = Object.keys(event).sort().join(',');
  return kind === 'changes'
    ? keys === 'activityId,changeSeq,kind,record' || keys === 'activityId,changeSeq,kind'
    : keys === 'activityId,deliveryId,objectRef,type';
}

function activeRealtimeStreams(host: NimiElectronLocalAppHost): Set<string> {
  let streams = ACTIVE_REALTIME_STREAMS.get(host);
  if (!streams) {
    streams = new Set();
    ACTIVE_REALTIME_STREAMS.set(host, streams);
  }
  return streams;
}

/** @internal Clears renderer-owned local-App resources without adding a renderer lifecycle port. */
export async function invalidateElectronLocalAppCommandResources(
  registryHost: NimiElectronLocalAppHost,
  closeHost: NimiElectronLocalAppHost = registryHost,
): Promise<void> {
  const results = await Promise.allSettled(takeElectronLocalAppCommandClosers(registryHost, closeHost).map(close => close()));
  if (results.some(result => result.status === 'rejected')) throw new Error('formal-app-command-resource-cleanup-failed');
}

/** Retire renderer handles immediately; the formal owner retains failed close operations for retry. */
export function takeElectronLocalAppCommandClosers(registryHost: NimiElectronLocalAppHost, closeHost: NimiElectronLocalAppHost): Array<() => Promise<unknown>> {
  const scenarios = [...activeScenarioStreams(registryHost).entries()];
  const conversations = [...activeConversationStreams(registryHost)];
  const realtime = [...activeRealtimeStreams(registryHost)];
  const activity = [...activeActivityStreams(registryHost).keys()];
  // Session invalidation cancels every outstanding renderer Scenario call.
  const executions = ACTIVE_SCENARIO_EXECUTIONS.get(registryHost);
  ACTIVE_SCENARIO_EXECUTIONS.delete(registryHost);
  for (const owned of executions?.values() ?? []) {
    for (const active of owned.values()) {
      if (!active.controller.signal.aborted) active.controller.abort(SCENARIO_EXECUTIONS_INVALIDATED);
    }
  }
  activeScenarioStreams(registryHost).clear();
  activeConversationStreams(registryHost).clear();
  activeRealtimeStreams(registryHost).clear();
  activeActivityStreams(registryHost).clear();
  return [
    ...scenarios.map(([streamId, method]) => () => (
      method === 'textTurnSubscribe'
        ? closeHost.textTurnStreamClose({ streamId })
        : closeHost.scenarioJobStreamClose({ streamId })
    )),
    ...conversations.map(streamId => () => closeHost.conversationStreamClose({ streamId })),
    ...realtime.map(streamId => () => closeHost.realtimeStreamClose({ streamId })),
    ...activity.map(streamId => () => closeHost.activityStreamClose({ streamId })),
  ];
}

async function pumpScenarioStream(
  host: NimiElectronLocalAppHost,
  method: 'textTurnSubscribe' | 'scenarioJobSubscribe',
  subscriptionId: string,
  eventName: string,
  sendEvent: (eventName: string, payload: NimiElectronLocalAppRecord) => void,
  command: string,
): Promise<void> {
  const streams = activeScenarioStreams(host);
  try {
    while (streams.has(subscriptionId)) {
      const next = method === 'textTurnSubscribe'
        ? await host.textTurnStreamNext({ streamId: subscriptionId })
        : await host.scenarioJobStreamNext({ streamId: subscriptionId });
      if (!streams.has(subscriptionId)) return;
      if (next.completed === true) {
        streams.delete(subscriptionId);
        sendEvent(eventName, { subscriptionId, eventType: 'completed' });
        return;
      }
      sendEvent(eventName, { subscriptionId, eventType: 'next', event: next.event ?? null });
    }
  } catch (error) {
    if (!streams.delete(subscriptionId)) return;
    const mapped = error instanceof NimiElectronLocalAppHostError
      ? mapHostError(error, command)
      : new NimiElectronShellHostError({
          code: 'runtime-service-untrusted',
          message: 'Electron local-app AI stream returned an untrusted failure',
          reasonCode: 'runtime-service-untrusted',
          actionHint: 'restart_fixed_runtime_service',
          details: { command },
        });
    sendEvent(eventName, {
      subscriptionId,
      eventType: 'error',
      error: {
        code: mapped.code,
        reasonCode: mapped.reasonCode,
        actionHint: mapped.actionHint,
        source: mapped.source,
		details: {
			command,
			retryable: error instanceof NimiElectronLocalAppHostError && error.retryable,
			...(error instanceof NimiElectronLocalAppHostError && Object.keys(error.reasonMetadata).length > 0
				? { reasonMetadata: error.reasonMetadata }
				: {}),
		},
      },
    });
  } finally {
    if (!streams.has(subscriptionId)) {
      const close = method === 'textTurnSubscribe' ? host.textTurnStreamClose : host.scenarioJobStreamClose;
      await close.call(host, { streamId: subscriptionId }).catch(() => undefined);
    }
  }
}

async function pumpConversationStream(
  host: NimiElectronLocalAppHost,
  subscriptionId: string,
  eventName: string,
  sendEvent: (eventName: string, payload: NimiElectronLocalAppRecord) => void,
  command: string,
): Promise<void> {
  const streams = activeConversationStreams(host);
  try {
    while (streams.has(subscriptionId)) {
      const next = await host.conversationStreamNext({ streamId: subscriptionId });
      if (!streams.has(subscriptionId)) return;
      if (next.completed === true) {
        streams.delete(subscriptionId);
        sendEvent(eventName, { subscriptionId, eventType: 'completed' });
        return;
      }
      sendEvent(eventName, { subscriptionId, eventType: 'next', event: next.event ?? null });
    }
  } catch (error) {
    if (!streams.delete(subscriptionId)) return;
    const mapped = error instanceof NimiElectronLocalAppHostError
      ? mapHostError(error, command)
      : new NimiElectronShellHostError({
          code: 'runtime-service-untrusted',
          message: 'Electron local-app stream returned an untrusted failure',
          reasonCode: 'runtime-service-untrusted',
          actionHint: 'restart_fixed_runtime_service',
          details: { command },
        });
    sendEvent(eventName, {
      subscriptionId,
      eventType: 'error',
      error: {
        code: mapped.code,
        reasonCode: mapped.reasonCode,
        actionHint: mapped.actionHint,
        source: mapped.source,
        details: {
          command,
          retryable: error instanceof NimiElectronLocalAppHostError && error.retryable,
          ...(error instanceof NimiElectronLocalAppHostError && Object.keys(error.reasonMetadata).length > 0
            ? { reasonMetadata: error.reasonMetadata }
            : {}),
        },
      },
    });
  } finally {
    if (!streams.has(subscriptionId)) {
      await host.conversationStreamClose({ streamId: subscriptionId }).catch(() => undefined);
    }
  }
}

async function pumpRealtimeStream(
  host: NimiElectronLocalAppHost,
  subscriptionId: string,
  eventName: string,
  sendEvent: (eventName: string, payload: NimiElectronLocalAppRecord) => void,
  command: string,
): Promise<void> {
  const streams = activeRealtimeStreams(host);
  try {
    while (streams.has(subscriptionId)) {
      const next = await host.realtimeStreamNext({ streamId: subscriptionId });
      if (!streams.has(subscriptionId)) return;
      if (next.completed === true) {
        streams.delete(subscriptionId);
        sendEvent(eventName, { subscriptionId, eventType: 'completed' });
        return;
      }
      sendEvent(eventName, { subscriptionId, eventType: 'next', event: next.event ?? null });
    }
  } catch (error) {
    if (!streams.delete(subscriptionId)) return;
    const mapped = error instanceof NimiElectronLocalAppHostError
      ? mapHostError(error, command)
      : new NimiElectronShellHostError({
          code: 'runtime-service-untrusted',
          message: 'Electron local-app Realtime stream returned an untrusted failure',
          reasonCode: 'runtime-service-untrusted',
          actionHint: 'restart_fixed_runtime_service',
          details: { command },
        });
    sendEvent(eventName, {
      subscriptionId,
      eventType: 'error',
      error: {
        code: mapped.code,
        reasonCode: mapped.reasonCode,
        actionHint: mapped.actionHint,
        source: mapped.source,
        details: {
          command,
          retryable: error instanceof NimiElectronLocalAppHostError && error.retryable,
          ...(error instanceof NimiElectronLocalAppHostError && Object.keys(error.reasonMetadata).length > 0
            ? { reasonMetadata: error.reasonMetadata }
            : {}),
        },
      },
    });
  } finally {
    if (!streams.has(subscriptionId)) {
      await host.realtimeStreamClose({ streamId: subscriptionId }).catch(() => undefined);
    }
  }
}

function mapHostError(error: NimiElectronLocalAppHostError, command: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: standardCode(error.reasonCode),
    message: error.reasonCode,
    reasonCode: error.reasonCode,
    actionHint: actionHint(error.reasonCode),
    source: error.reasonCode === 'protected-carrier-required' ? 'electron' : 'runtime',
    details: {
      command,
      retryable: error.retryable,
      ...(Object.keys(error.reasonMetadata).length > 0
        ? { reasonMetadata: error.reasonMetadata }
        : {}),
    },
  });
}

function standardCode(reasonCode: string) {
  switch (reasonCode) {
    case 'capability-unavailable': return 'capability-unavailable' as const;
    case 'invalid-input': return 'invalid-input' as const;
    case 'session-invalid': return 'session-invalid' as const;
    case 'access-denied': return 'access-denied' as const;
    case 'owner-authority-missing': return 'owner-authority-missing' as const;
    case 'content-conflict': return 'content-conflict' as const;
    case 'agent-presentation-revision-conflict':
    case 'agent-utopia-revision-conflict':
    case 'agent-conversation-context-revision-conflict': return 'content-conflict' as const;
    case 'ai-config-revision-conflict': return 'content-conflict' as const;
    case 'realm-unavailable': return 'realm-unavailable' as const;
    case 'rate-limited': return 'rate-limited' as const;
    case 'upstream-failed': return 'upstream-failed' as const;
    case 'contract-invalid': return 'contract-invalid' as const;
    case 'request-too-large': return 'request-too-large' as const;
    case 'response-too-large': return 'response-too-large' as const;
    case 'protected-carrier-required': return 'protected-carrier-required' as const;
    case 'runtime-service-unavailable':
    case 'local-app-owner-unavailable': return 'runtime-service-unavailable' as const;
    case 'runtime-service-untrusted': return 'runtime-service-untrusted' as const;
    case 'runtime-service-error-unclassified': return 'runtime-service-error-unclassified' as const;
    case 'runtime-service-repair-required': return 'runtime-service-repair-required' as const;
    case 'runtime-unauthenticated': return 'runtime-unauthenticated' as const;
    case 'invalid-payload':
    case 'agent-presentation-asset-type-invalid':
    case 'agent-presentation-asset-structure-invalid':
    case 'agent-presentation-asset-dependency-missing':
    case 'agent-presentation-asset-not-validated':
    case 'ai-config-invalid':
    case 'capability-catalog-mismatch':
    case 'ai-remote-model-catalog-stale':
    case 'ai-connector-disabled':
    case 'ai-connector-credential-missing':
    case 'ai-voice-input-invalid':
    case 'ai-voice-workflow-unsupported':
    case 'ai-voice-asset-expired':
    case 'ai-voice-target-model-mismatch':
    case 'ai-media-job-not-cancellable':
    case 'ai-voice-job-not-cancellable': return 'invalid-payload' as const;
    case 'invalid-path': return 'invalid-path' as const;
    case 'not-found':
    case 'ai-config-not-found':
    case 'ai-connector-not-found':
    case 'ai-voice-asset-not-found':
    case 'ai-media-job-not-found':
    case 'ai-voice-job-not-found': return 'not-found' as const;
    case 'ai-config-persistence-unavailable': return 'runtime-service-unavailable' as const;
    case 'agent-presentation-asset-too-large': return 'resource-exhausted' as const;
    case 'agent-presentation-asset-integrity-mismatch': return 'invalid-payload' as const;
    case 'agent-presentation-backend-incompatible': return 'contract-invalid' as const;
    case 'resource-exhausted': return 'resource-exhausted' as const;
    default: return 'runtime-permission-denied' as const;
  }
}

function validatePersonaCharacterWrite(
  payload: Readonly<Record<string, unknown>>,
  replace: boolean,
  command: string,
): void {
  const allowed = replace
    ? ['personaCharacterId', 'baseContentHash', 'worldId', 'visibility', 'origin', 'lorebookDeclaration', 'profile']
    : ['worldId', 'visibility', 'origin', 'lorebookDeclaration', 'profile'];
  assertAllowedKeys(payload, allowed, allowed, command);
  if (replace) {
    requiredText(payload.personaCharacterId, 'personaCharacterId', command, MAX_IDENTIFIER_LENGTH);
    if (typeof payload.baseContentHash !== 'string' || !/^[a-f0-9]{64}$/u.test(payload.baseContentHash)) {
      throw invalidPayload(command, 'baseContentHash is invalid');
    }
  }
  requiredText(payload.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH);
  personaWritableVisibility(payload.visibility, command);
  if (!isPlainRecord(payload.origin) || !isPlainRecord(payload.lorebookDeclaration) || !isPlainRecord(payload.profile)) {
    throw invalidPayload(command, 'origin, lorebookDeclaration, and profile must be objects');
  }
  if (Object.hasOwn(payload.profile, 'profileHash') || Object.hasOwn(payload.profile, 'profileCoverage')) {
    throw invalidPayload(command, 'profile contains output-only fields');
  }
  validateJsonValue(payload, command, 2 * 1024 * 1024);
}

// Mirrors Tauri's `action_hint`; tests hold both to
// shell/capabilities/test/local-app-action-hint-fixtures.json.
function actionHint(reasonCode: string): string {
  switch (reasonCode) {
    case 'protected-carrier-required': return 'install_verified_electron_protected_carrier';
    case 'runtime-service-unavailable': return 'start_fixed_runtime_service';
    case 'runtime-service-untrusted': return 'restart_fixed_runtime_service';
    case 'runtime-service-error-unclassified': return 'inspect_runtime_service_error';
    case 'runtime-service-repair-required': return 'repair_fixed_runtime_service';
    case 'runtime-unauthenticated': return 'open_request_empty_local_app_session';
    // The App acted on a session, App Access or owner projection that no
    // longer holds; reading that projection again shows the next step.
    case 'process-replaced':
    case 'account-changed':
    case 'runtime-restarted':
    case 'revoked':
    case 'project-changed':
    case 'presence-expired':
    case 'session-invalid':
    case 'runtime-access-denied':
    case 'access-denied':
    case 'local-app-access-denied':
    case 'local-app-operation-unavailable':
    case 'local-app-snapshot-unavailable':
    case 'local-app-owner-unavailable':
    case 'owner-authority-missing':
    case 'current-user-display-unavailable': return 'refresh_local_app_runtime_projection';
    case 'ai-remote-model-catalog-stale':
    case 'capability-catalog-mismatch':
    case 'ai-config-invalid':
    case 'ai-config-revision-conflict':
    case 'ai-connector-not-found': return 'reselect_app_ai_config_target';
    case 'ai-connector-disabled': return 'enable_cloud_connector_or_reselect_target';
    case 'ai-connector-credential-missing': return 'add_cloud_connector_credential_or_reselect_target';
    case 'ai-media-storage-not-configured': return 'configure_oss_media_storage';
    case 'ai-media-storage-auth-failed': return 'update_oss_media_storage_credentials';
    case 'ai-media-storage-unavailable': return 'check_oss_media_storage';
    case 'ai-media-storage-option-unsupported': return 'configure_unversioned_oss_bucket';
    case 'ai-media-storage-cleanup-unconfirmed': return 'inspect_oss_media_cleanup';
    // The provider, the network path to it, the Agent or Realm is busy or
    // unreachable for now; the same request can succeed on a later retry.
    case 'ai-provider-unavailable':
    case 'ai-provider-timeout':
    case 'ai-provider-rate-limited':
    case 'agent-busy':
    case 'realm-unavailable':
    case 'rate-limited': return 'retry_later';
    case 'agent-presentation-revision-conflict': return 'refresh_presentation_snapshot';
    case 'agent-conversation-context-revision-conflict': return 'refresh_conversation_context_snapshot';
    case 'agent-utopia-revision-conflict': return 'refresh_utopia_snapshot';
    case 'agent-presentation-asset-type-invalid':
    case 'agent-presentation-asset-too-large':
    case 'agent-presentation-asset-structure-invalid':
    case 'agent-presentation-asset-dependency-missing':
    case 'agent-presentation-asset-integrity-mismatch':
    case 'agent-presentation-backend-incompatible':
    case 'agent-presentation-asset-not-validated': return 'repair_agent_presentation_material';
    // Runtime's own default hint. The carrier does not pass on Runtime's
    // per-error hint, so every other reason keeps this one; most are
    // request-level, such as ai-media-option-unsupported or ai-input-invalid,
    // and only a corrected request can succeed.
    default: return 'inspect_reason_code_and_retry_with_corrected_request';
  }
}

function carrierRequired(command: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'protected-carrier-required',
    message: 'Electron local-app operation requires the native protected carrier',
    reasonCode: 'protected-carrier-required',
    actionHint: 'install_verified_electron_protected_carrier',
    details: { command },
  });
}

const ACTIVITY_PUT_FIELDS = [
  'key', 'revision', 'kind', 'todoState', 'attention', 'title', 'summary', 'objectRef', 'type', 'dataJson',
  'occurredAt', 'agentHandle',
] as const;

function activityRevision(value: unknown, field: string, command: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw invalidPayload(command, `App activity ${field} is invalid`);
  }
  return value;
}

function activityNullableString(value: unknown, field: string, command: string, maxBytes: number): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || Buffer.byteLength(value, 'utf8') > maxBytes) {
    throw invalidPayload(command, `App activity ${field} is invalid`);
  }
  return value;
}

function requiredActivityString(value: unknown, field: string, command: string, maxBytes: number): string {
  const text = activityNullableString(value, field, command, maxBytes);
  if (text === null) throw invalidPayload(command, `App activity ${field} is required`);
  return text;
}

// Publisher data travels as opaque JSON text; only its size is checked here.
function validateActivityPut(payload: Readonly<Record<string, unknown>>, command: string): NimiElectronLocalAppRecord {
  assertExactKeys(payload, [...ACTIVITY_PUT_FIELDS], command);
  if ((payload.kind !== 'activity' && payload.kind !== 'todo') || typeof payload.attention !== 'boolean') {
    throw invalidPayload(command, 'App activity kind or attention is invalid');
  }
  return {
    key: requiredText(payload.key, 'key', command, MAX_IDENTIFIER_LENGTH),
    revision: activityRevision(payload.revision, 'revision', command),
    kind: payload.kind,
    todoState: activityNullableString(payload.todoState, 'todoState', command, 16),
    attention: payload.attention,
    title: requiredActivityString(payload.title, 'title', command, 4096),
    summary: activityNullableString(payload.summary, 'summary', command, 4096),
    objectRef: activityNullableString(payload.objectRef, 'objectRef', command, MAX_IDENTIFIER_LENGTH),
    type: requiredText(payload.type, 'type', command, 128),
    dataJson: activityNullableString(payload.dataJson, 'dataJson', command, 32 * 1024),
    occurredAt: requiredText(payload.occurredAt, 'occurredAt', command, 64),
    agentHandle: activityNullableString(payload.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
  };
}

function validateActivityList(payload: Readonly<Record<string, unknown>>, command: string): NimiElectronLocalAppRecord {
  assertExactKeys(payload, ['filter', 'pageSize', 'pageToken'], command);
  const filter = payload.filter;
  if (!isPlainRecord(filter)) throw invalidPayload(command, 'App activity filter is invalid');
  assertExactKeys(filter, ['sourceRef', 'kind', 'todoStates', 'agentRef', 'occurredAfter', 'occurredBefore'], command);
  if (!Array.isArray(filter.todoStates) || filter.todoStates.length > 3
    || filter.todoStates.some((state) => state !== 'open' && state !== 'completed' && state !== 'cancelled')) {
    throw invalidPayload(command, 'App activity todo states are invalid');
  }
  if (typeof payload.pageSize !== 'number' || !Number.isSafeInteger(payload.pageSize) || payload.pageSize < 1 || payload.pageSize > 100) {
    throw invalidPayload(command, 'App activity page size is invalid');
  }
  return {
    filter: {
      sourceRef: activityNullableString(filter.sourceRef, 'sourceRef', command, 64),
      kind: activityNullableString(filter.kind, 'kind', command, 16),
      todoStates: [...filter.todoStates] as string[],
      agentRef: activityNullableString(filter.agentRef, 'agentRef', command, 64),
      occurredAfter: activityNullableString(filter.occurredAfter, 'occurredAfter', command, 64),
      occurredBefore: activityNullableString(filter.occurredBefore, 'occurredBefore', command, 64),
    },
    pageSize: payload.pageSize,
    pageToken: activityNullableString(payload.pageToken, 'pageToken', command, 512),
  };
}

function invalidPayload(command: string, reason: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'invalid-payload',
    message: `Electron local-app payload is invalid: ${reason}`,
    reasonCode: 'invalid-payload',
    actionHint: 'send_only_declared_local_app_operation_fields',
    details: { command },
  });
}

function validateWorldCreatorBodyInput(body: Readonly<Record<string, unknown>>, family: string, replace: boolean, command: string): void {
  const required = family === 'world-core' ? ['core', 'origin', 'lorebookDeclaration'] : family === 'world-character' ? ['profile', 'origin', 'lorebookDeclaration', 'worldEntityRef'] : ['core', 'origin', 'kind'];
  assertAllowedKeys(body, [...required, 'id', ...(family === 'world-entity' ? [] : ['visibility']), ...(replace ? ['baseContentHash'] : [])], [...required, ...(replace ? ['baseContentHash'] : [])], command);
  if (replace) requiredText(body.baseContentHash, 'baseContentHash', command, MAX_IDENTIFIER_LENGTH);
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 2 * 1024 * 1024) throw invalidPayload(command, 'world creator request is too large');
}
