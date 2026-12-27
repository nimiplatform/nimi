import type {
  NimiAIConfigDeleteSlotInput,
  NimiAIConfigDeleteSlotResult,
  NimiAIConfigOptionsQuery,
  NimiAIConfigOptionsResult,
  NimiAIConfigOverwriteInput,
  NimiAIConfigOverwriteResult,
  NimiAIConfigQuery,
  NimiAIConfigSeedInput,
  NimiAIConfigSeedResult,
  NimiAIConfigSnapshot,
  NimiAppCharacterDiscoveryShell,
  NimiAppPersonaMediaShell,
  NimiHostLocale,
  NimiLocalAppAgentWorkShell,
  NimiLocalAppArtifactUploadShellInput,
  NimiLocalAppConversationFollowUpCancelInput,
  NimiLocalAppIntegrationShell,
  NimiLocalAppLifeSpaceShell,
} from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { invokeChecked } from './invoke.js';
import {
  ackNimiLocalAppRealmRealtime,
  appendNimiLocalAppAgentRealtimeInput,
  appendNimiLocalAppAiRealtimeInput,
  closeNimiLocalAppAgentRealtime,
  closeNimiLocalAppAiRealtime,
  closeNimiLocalAppRealmRealtimeChannel,
  closeNimiLocalAppRealmRealtimeSubscription,
  commitNimiLocalAppAgentPresentation,
  completeNimiLocalAppActivityOpenRequest,
  correctNimiLocalAppAgentMemory,
  deleteAllNimiLocalAppAgentMemory,
  forgetNimiLocalAppAgentMemory,
  getNimiLocalAppAgentAutonomySnapshot,
  getNimiLocalAppAgentManagerSnapshot,
  getNimiLocalAppAgentPresentationSnapshot,
  getNimiLocalAppAgentRealtimeStatus,
  inspectNimiLocalAppAgentMemory,
  interruptNimiLocalAppAgentRealtimeOutput,
  interruptNimiLocalAppAiRealtimeOutput,
  listNimiLocalAppActivities,
  listNimiLocalAppAgentReferences,
  markNimiLocalAppActivityRead,
  openNimiLocalAppActivity,
  openNimiLocalAppAgentRealtime,
  openNimiLocalAppAiRealtime,
  openNimiLocalAppRealmRealtime,
  putNimiLocalAppActivity,
  readNimiLocalAppAgentPresentationAsset,
  setNimiLocalAppAgentMemoryEnabled,
  submitNimiLocalAppAiRealtimeOwnerControl,
  subscribeNimiLocalAppActivityChanges,
  subscribeNimiLocalAppActivityOpenRequests,
  subscribeNimiLocalAppAgentRealtime,
  subscribeNimiLocalAppAiRealtime,
  subscribeNimiLocalAppRealmRealtime,
  updateNimiLocalAppAgentAutonomy,
  updateNimiLocalAppAgentConversationContext,
  type NimiLocalAppActivityShellSurface,
  type NimiLocalAppAgentConfigureShellSurface,
  type NimiLocalAppAgentReference,
} from './local-app-agent-activity.js';
import {
  deleteNimiLocalAppAIConfigSlot,
  getNimiLocalAppAIConfig,
  getNimiLocalAppSharedAgentAIConfig,
  listNimiLocalAppAIConfigOptions,
  listNimiLocalAppSharedAgentAIConfigOptions,
  overwriteNimiLocalAppAIConfig,
  overwriteNimiLocalAppSharedAgentAIConfig,
  seedNimiLocalAppAIConfigFromAccountDefault,
} from './local-app-ai-config.js';
import {
  cancelNimiLocalAppScenarioJob,
  deleteNimiLocalAppVoiceAsset,
  executeNimiLocalAppScenario,
  getNimiLocalAppScenarioJob,
  listNimiLocalAppVoiceAssets,
  readNimiLocalAppScenarioArtifact,
  streamNimiLocalAppTextTurn,
  submitNimiLocalAppScenarioJob,
  subscribeNimiLocalAppScenarioJob,
  uploadNimiLocalAppScenarioArtifact,
  type NimiLocalAppArtifactUploadResult,
  type NimiLocalAppScenarioExecuteOptions,
  type NimiLocalAppScenarioExecuteResult,
  type NimiLocalAppScenarioExecuteSpec,
  type NimiLocalAppScenarioJob,
  type NimiLocalAppScenarioJobEvent,
  type NimiLocalAppScenarioJobGetResult,
  type NimiLocalAppScenarioJobSpec,
  type NimiLocalAppScenarioJobSubmitOptions,
  type NimiLocalAppScenarioJobSubmitResult,
  type NimiLocalAppTextTurnEvent,
  type NimiLocalAppTextTurnInput,
  type NimiLocalAppVoiceAsset,
} from './local-app-ai.js';
import {
  cancelNimiLocalAppConversationFollowUp,
  getNimiLocalAppConversationSnapshot,
  getNimiLocalAppEmbodimentSnapshot,
  interruptNimiLocalAppConversationTurn,
  openNimiLocalAppConversation,
  readNimiLocalAppConversationArtifact,
  readNimiLocalAppConversationMessage,
  renderNimiLocalAppConversationVoice,
  sendNimiLocalAppConversationTurn,
  subscribeNimiLocalAppConversation,
  subscribeNimiLocalAppEmbodiment,
  transcribeNimiLocalAppConversationVoice,
  uploadNimiLocalAppConversationAttachment,
  type ConversationSendInput,
  type NimiLocalAppConversationArtifactReadResult,
  type NimiLocalAppConversationScopeInput,
  type NimiLocalAppEmbodimentShellSurface,
} from './local-app-conversation.js';
import {
  createNimiLocalAppPersonaCharacter,
  createNimiLocalAppWorldCharacter,
  createNimiLocalAppWorldCore,
  createNimiLocalAppWorldEntity,
  deleteNimiLocalAppPersonaCharacter,
  getNimiLocalAppOwnedPersonaCharacter,
  getNimiLocalAppWorldCharacter,
  getNimiLocalAppWorldCore,
  getNimiLocalAppWorldCreationEligibility,
  getNimiLocalAppWorldEntity,
  getNimiLocalAppWorldRelationship,
  listNimiLocalAppOwnedPersonaCharacters,
  listNimiLocalAppRealmChats,
  listNimiLocalAppWorldCharacters,
  listNimiLocalAppWorldCores,
  listNimiLocalAppWorldEntities,
  listNimiLocalAppWorldRelationships,
  parseOpaquePersonaProjection,
  replaceNimiLocalAppPersonaCharacter,
  replaceNimiLocalAppWorldCharacter,
  replaceNimiLocalAppWorldCore,
  type NimiLocalAppPersonaCharacterListOwnedInput,
  type NimiLocalAppWorldCharacterListInput,
  type NimiLocalAppWorldCoreListInput,
  type NimiLocalAppWorldEntityListInput,
  type NimiLocalAppWorldRelationshipListInput,
} from './local-app-realm.js';
import {
  createNimiLocalAppAssetShell,
  readNimiLocalAppStorageJson,
  removeNimiLocalAppStorageJson,
  writeNimiLocalAppStorageJson,
  type NimiLocalAppAssetShell,
  type NimiLocalAppStorageDocument,
  type NimiLocalAppStorageRemoveResult,
} from './local-app-storage.js';
import {
  LocalAppPullSubscription,
  type NimiLocalAppConversationSubscription,
  type NimiLocalAppRealtimeSubscription,
  type NimiLocalAppStream,
} from './local-app-streams.js';
import {
  MAX_IDENTIFIER_LENGTH,
  getNimiLocalAppSessionStatus,
  invokeLocalAppRecord,
  requiredText,
  type NimiLocalAppSessionStatus,
} from './local-app-validation.js';
import { assertRecord } from './types.js';
import type { JsonObject, JsonValue } from './types.js';
import { getShellHostLocale } from './ui.js';

export type NimiLocalAppStandardShellSurface = {
  readonly session: {
    readonly status: () => Promise<NimiLocalAppSessionStatus>;
  };
  readonly host: {
    readonly getLocale: () => Promise<NimiHostLocale | null>;
  };
  readonly ai: {
    readonly text: {
      readonly streamTurn: (
        input: NimiLocalAppTextTurnInput,
      ) => Promise<NimiLocalAppStream<NimiLocalAppTextTurnEvent>>;
    };
    readonly scenario: {
      readonly execute: (
        spec: NimiLocalAppScenarioExecuteSpec,
        options?: NimiLocalAppScenarioExecuteOptions,
      ) => Promise<NimiLocalAppScenarioExecuteResult>;
    };
    readonly scenarioJobs: {
      readonly submit: (
        spec: NimiLocalAppScenarioJobSpec,
        options?: NimiLocalAppScenarioJobSubmitOptions,
      ) => Promise<NimiLocalAppScenarioJobSubmitResult>;
      readonly get: (jobId: string, clientSubmissionId?: string) => Promise<NimiLocalAppScenarioJobGetResult>;
      readonly subscribe: (jobId: string) => Promise<NimiLocalAppStream<NimiLocalAppScenarioJobEvent>>;
      readonly cancel: (jobId: string, reason?: string) => Promise<{ readonly job: NimiLocalAppScenarioJob }>;
    };
    readonly artifacts: {
      readonly read: (artifactId: string) => Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number }>;
      readonly upload: (input: NimiLocalAppArtifactUploadShellInput) => Promise<NimiLocalAppArtifactUploadResult>;
      readonly uploadStream: (mimeType: Exclude<NimiLocalAppArtifactUploadShellInput['mimeType'], 'text/vnd.abc'>, chunks: AsyncIterable<Uint8Array>, signal?: AbortSignal) => Promise<unknown>;
    };
    readonly voiceAssets: {
      readonly delete: (voiceAssetId: string) => Promise<{ readonly deleted: true }>;
      readonly list: (input?: { readonly pageSize?: number; readonly pageToken?: string }) => Promise<{ readonly assets: readonly NimiLocalAppVoiceAsset[]; readonly nextPageToken: string }>;
    };
    readonly realtime: {
      readonly open: (input: JsonObject) => Promise<JsonObject>;
      readonly appendInput: (input: JsonObject) => Promise<JsonObject>;
      readonly submitOwnerControl: (input: JsonObject) => Promise<JsonObject>;
      readonly subscribe: (input: JsonObject) => Promise<NimiLocalAppRealtimeSubscription>;
      readonly interruptOutput: (input: JsonObject) => Promise<JsonObject>;
      readonly close: (input: JsonObject) => Promise<JsonObject>;
    };
    readonly visualSessions: import('@nimiplatform/kit/core/sdk-contract').NimiVisualSessionShell;
    readonly videoSessions: {
      readonly open: (input: JsonObject) => Promise<JsonObject>;
      readonly submitFrame: (input: JsonObject) => Promise<JsonObject>;
      readonly read: (input: JsonObject) => Promise<JsonObject>;
      readonly close: (input: JsonObject) => Promise<JsonObject>;
    };
  };
  readonly aiConfig: {
    readonly get: (query?: NimiAIConfigQuery) => Promise<NimiAIConfigSnapshot>;
    readonly overwrite: (input: NimiAIConfigOverwriteInput) => Promise<NimiAIConfigOverwriteResult>;
    readonly listOptions: (query: NimiAIConfigOptionsQuery) => Promise<NimiAIConfigOptionsResult>;
    readonly seedFromAccountDefault: (input: NimiAIConfigSeedInput) => Promise<NimiAIConfigSeedResult>;
    readonly deleteSlot: (input: NimiAIConfigDeleteSlotInput) => Promise<NimiAIConfigDeleteSlotResult>;
  };
  readonly storage: {
    readonly readJson: (relativePath: string) => Promise<NimiLocalAppStorageDocument>;
    readonly writeJson: (relativePath: string, value: JsonValue) => Promise<NimiLocalAppStorageDocument>;
    readonly removeJson: (relativePath: string) => Promise<NimiLocalAppStorageRemoveResult>;
    readonly assets: NimiLocalAppAssetShell;
  };
  readonly realm: {
    readonly personaMedia: NimiAppPersonaMediaShell;
    readonly chat: {
      readonly list: (input?: { readonly cursor?: string; readonly limit?: number }) => Promise<JsonObject>;
    };
    readonly worldCore: {
      readonly getCreationEligibility: () => Promise<JsonObject>;
      readonly list: (input?: NimiLocalAppWorldCoreListInput) => Promise<readonly JsonObject[]>;
      readonly create: (input: unknown) => Promise<JsonObject>;
      readonly get: (worldId: string) => Promise<JsonObject>;
      readonly replace: (worldId: string, input: unknown) => Promise<JsonObject>;
      readonly listCharacters: (worldId: string, input?: NimiLocalAppWorldCharacterListInput) => Promise<readonly JsonObject[]>;
      readonly getCharacter: (characterId: string) => Promise<JsonObject>;
      readonly createCharacter: (worldId: string, input: unknown) => Promise<JsonObject>;
      readonly replaceCharacter: (characterId: string, input: unknown) => Promise<JsonObject>;
      readonly listEntities: (worldId: string, input?: NimiLocalAppWorldEntityListInput) => Promise<readonly JsonObject[]>;
      readonly getEntity: (entityId: string) => Promise<JsonObject>;
      readonly createEntity: (worldId: string, input: unknown) => Promise<JsonObject>;
      readonly listRelationships: (worldId: string, input?: NimiLocalAppWorldRelationshipListInput) => Promise<readonly JsonObject[]>;
      readonly getRelationship: (relationshipId: string) => Promise<JsonObject>;
    };
    readonly personaCharacter: {
      readonly getReadiness: (input: { personaCharacterId: string }) => Promise<JsonObject>;
      readonly listOwned: (input?: NimiLocalAppPersonaCharacterListOwnedInput) => Promise<readonly JsonObject[]>;
      readonly getOwned: (personaCharacterId: string) => Promise<JsonObject>;
      readonly create: (input: JsonObject) => Promise<JsonObject>;
      readonly replace: (input: JsonObject) => Promise<JsonObject>;
      readonly delete: (personaCharacterId: string) => Promise<JsonObject>;
    };
    readonly realtime: {
      readonly open: () => Promise<JsonObject>;
      readonly subscribe: (input: JsonObject) => Promise<NimiLocalAppRealtimeSubscription>;
      readonly ack: (input: JsonObject) => Promise<JsonObject>;
      readonly closeSubscription: (input: JsonObject) => Promise<JsonObject>;
      readonly closeChannel: (input: JsonObject) => Promise<JsonObject>;
    };
  };
  readonly agents: NimiAppCharacterDiscoveryShell & {
    readonly getIntroduction: (input: { readonly agentHandle: string }) => Promise<JsonObject>;
    readonly listReferences: () => Promise<readonly NimiLocalAppAgentReference[]>;
  };
  readonly agentWork: NimiLocalAppAgentWorkShell;
  readonly integration: NimiLocalAppIntegrationShell;
  readonly agentConfigure: NimiLocalAppAgentConfigureShellSurface;
  readonly lifeSpace: NimiLocalAppLifeSpaceShell;
  readonly conversation: {
    readonly readMessage: (input: NimiLocalAppConversationScopeInput & { readonly messageId: string }) => Promise<JsonObject>;
    readonly cancelFollowUp: (input: NimiLocalAppConversationFollowUpCancelInput) => Promise<JsonObject>;
    readonly open: (input: { readonly agentHandle: string }) => Promise<JsonObject>;
    readonly send: (input: ConversationSendInput) => Promise<JsonObject>;
    readonly uploadAttachment: (input: NimiLocalAppConversationScopeInput & {
      readonly mimeType: string;
      readonly displayName?: string;
      readonly bytes: Uint8Array;
    }) => Promise<JsonObject>;
    readonly readArtifact: (input: NimiLocalAppConversationScopeInput & {
      readonly artifactId: string;
    }) => Promise<NimiLocalAppConversationArtifactReadResult>;
    readonly transcribeVoice: (input: NimiLocalAppConversationScopeInput & {
      readonly requestId: string;
      readonly mimeType: string;
      readonly audioBytes: Uint8Array;
    }, options?: { readonly signal?: AbortSignal }) => Promise<JsonObject>;
    readonly renderVoice: (input: NimiLocalAppConversationScopeInput & {
      readonly messageId: string;
      readonly requestId: string;
    }) => Promise<JsonObject>;
    readonly interruptTurn: (input: NimiLocalAppConversationScopeInput & { readonly expectedTurnId?: string }) => Promise<JsonObject>;
    readonly subscribe: (input: NimiLocalAppConversationScopeInput) => Promise<NimiLocalAppConversationSubscription>;
    readonly snapshot: (input: NimiLocalAppConversationScopeInput) => Promise<JsonObject>;
  };
  readonly embodiment: NimiLocalAppEmbodimentShellSurface;
  readonly activity: NimiLocalAppActivityShellSurface;
  readonly agentRealtime: {
    readonly open: (input: JsonObject) => Promise<JsonObject>;
    readonly appendInput: (input: JsonObject) => Promise<JsonObject>;
    readonly subscribe: (input: JsonObject) => Promise<NimiLocalAppRealtimeSubscription>;
    readonly status: (input: JsonObject) => Promise<JsonObject>;
    readonly interruptOutput: (input: JsonObject) => Promise<JsonObject>;
    readonly close: (input: JsonObject) => Promise<JsonObject>;
  };
};

export function createNimiLocalAppStandardShellSurface(): NimiLocalAppStandardShellSurface {
  return {
    session: { status: getNimiLocalAppSessionStatus },
    host: { getLocale: getShellHostLocale },
    lifeSpace: {
      snapshot: () => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentLifeSpaceSnapshot'], {}),
      update: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentLifeSpaceUpdate'], input),
    },
    ai: {
      text: {
        streamTurn: streamNimiLocalAppTextTurn,
      },
      scenario: {
        execute: executeNimiLocalAppScenario,
      },
      scenarioJobs: {
        submit: submitNimiLocalAppScenarioJob,
        get: getNimiLocalAppScenarioJob,
        subscribe: subscribeNimiLocalAppScenarioJob,
        cancel: cancelNimiLocalAppScenarioJob,
      },
      artifacts: {
        read: readNimiLocalAppScenarioArtifact,
        upload: uploadNimiLocalAppScenarioArtifact,
        async uploadStream(mimeType, chunks, signal) {
          const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.artifactUploadStream'];
          const opened = await invokeLocalAppRecord(command, { action: 'open', mimeType });
          const streamId = opened.streamId;
          if (typeof streamId !== 'string' || !streamId) throw new Error('Invalid artifact upload stream');
          const abort = () => invokeLocalAppRecord(command, { action: 'abort', streamId }).catch(() => undefined);
          const onAbort = () => { void abort(); };
          signal?.addEventListener('abort', onAbort, { once: true });
          try {
            if (signal?.aborted) {
              onAbort();
              signal.throwIfAborted();
            }
            for await (const bodyChunk of chunks) {
              await invokeChecked(command, { payload: { action: 'chunk', streamId, bodyChunk } }, value => {
                if (typeof value !== 'object' || value === null || !('accepted' in value) || value.accepted !== true) {
                  throw new Error('Artifact upload rejected a chunk');
                }
              });
            }
            const result = await invokeLocalAppRecord(command, { action: 'commit', streamId });
            signal?.throwIfAborted();
            return result;
          } catch (error) {
            signal?.throwIfAborted();
            await abort();
            throw error;
          } finally {
            signal?.removeEventListener('abort', onAbort);
          }
        },
      },
      voiceAssets: {
        delete: deleteNimiLocalAppVoiceAsset,
        list: listNimiLocalAppVoiceAssets,
      },
      realtime: {
        open: openNimiLocalAppAiRealtime,
        appendInput: appendNimiLocalAppAiRealtimeInput,
        submitOwnerControl: submitNimiLocalAppAiRealtimeOwnerControl,
        subscribe: subscribeNimiLocalAppAiRealtime,
        interruptOutput: interruptNimiLocalAppAiRealtimeOutput,
        close: closeNimiLocalAppAiRealtime,
      },
      visualSessions: {
        waitForEnd: input => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.visualSessionEventsRead'], { ...input }),
        open: input => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.visualSessionOpen'], { ...input }),
        append: input => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.visualSessionAppend'], { ...input }),
        interrupt: input => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.visualSessionInterrupt'], { ...input }),
        close: input => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.visualSessionClose'], { ...input }),
      },
      videoSessions: {
        open: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionOpen'], input),
        submitFrame: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionSubmit'], input),
        read: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionRead'], input),
        close: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionClose'], input),
      },
    },
    aiConfig: {
      get: getNimiLocalAppAIConfig,
      overwrite: overwriteNimiLocalAppAIConfig,
      listOptions: listNimiLocalAppAIConfigOptions,
      seedFromAccountDefault: seedNimiLocalAppAIConfigFromAccountDefault,
      deleteSlot: deleteNimiLocalAppAIConfigSlot,
    },
    storage: {
      readJson: readNimiLocalAppStorageJson,
      writeJson: writeNimiLocalAppStorageJson,
      removeJson: removeNimiLocalAppStorageJson,
      assets: createNimiLocalAppAssetShell(),
    },
    realm: {
      personaMedia: {
        inspectMedia: input => {
          const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.personaMediaInspect'];
          return invokeChecked(command, input, value => parseOpaquePersonaProjection(value, command));
        },
        setAccess: input => {
          const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.personaMediaAccess'];
          return invokeChecked(command, input, value => parseOpaquePersonaProjection(value, command));
        },
        storeMedia: (input) => {
          const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.personaMediaStore'];
          return invokeChecked(command, input, value => parseOpaquePersonaProjection(value, command));
        },
      },
      chat: {
        list: listNimiLocalAppRealmChats,
      },
      worldCore: {
        getCreationEligibility: getNimiLocalAppWorldCreationEligibility,
        list: listNimiLocalAppWorldCores,
        create: createNimiLocalAppWorldCore,
        get: getNimiLocalAppWorldCore,
        replace: replaceNimiLocalAppWorldCore,
        listCharacters: listNimiLocalAppWorldCharacters,
        getCharacter: getNimiLocalAppWorldCharacter,
        createCharacter: createNimiLocalAppWorldCharacter,
        replaceCharacter: replaceNimiLocalAppWorldCharacter,
        listEntities: listNimiLocalAppWorldEntities,
        getEntity: getNimiLocalAppWorldEntity,
        createEntity: createNimiLocalAppWorldEntity,
        listRelationships: listNimiLocalAppWorldRelationships,
        getRelationship: getNimiLocalAppWorldRelationship,
      },
      personaCharacter: {
        getReadiness: input => {
          const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.personaReadiness'];
          return invokeChecked(command, input, value => parseOpaquePersonaProjection(value, command));
        },
        listOwned: listNimiLocalAppOwnedPersonaCharacters,
        getOwned: getNimiLocalAppOwnedPersonaCharacter,
        create: createNimiLocalAppPersonaCharacter,
        replace: replaceNimiLocalAppPersonaCharacter,
        delete: deleteNimiLocalAppPersonaCharacter,
      },
      realtime: {
        open: openNimiLocalAppRealmRealtime,
        subscribe: subscribeNimiLocalAppRealmRealtime,
        ack: ackNimiLocalAppRealmRealtime,
        closeSubscription: closeNimiLocalAppRealmRealtimeSubscription,
        closeChannel: closeNimiLocalAppRealmRealtimeChannel,
      },
    },
    agents: {
      listCharacters: (input) => {
        const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.characterSourceList'];
        return invokeChecked(command, input, (value) => parseOpaquePersonaProjection(value, command));
      },
      connectCharacter: (input) => {
        const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.characterSourceConnect'];
        return invokeChecked(command, input, (value) => parseOpaquePersonaProjection(value, command));
      },
      getIntroduction: (input) => {
        const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentIntroductionGet'];
        return invokeChecked(command, input, (value) => parseOpaquePersonaProjection(value, command));
      },
      listReferences: listNimiLocalAppAgentReferences,
    },
    agentConfigure: {
      conversationContext: { update: updateNimiLocalAppAgentConversationContext },
      manager: {
        snapshot: getNimiLocalAppAgentManagerSnapshot,
      },
      sharedAIConfig: {
        get: getNimiLocalAppSharedAgentAIConfig,
        overwrite: overwriteNimiLocalAppSharedAgentAIConfig,
        listOptions: listNimiLocalAppSharedAgentAIConfigOptions,
      },
      autonomy: {
        snapshot: getNimiLocalAppAgentAutonomySnapshot,
        update: updateNimiLocalAppAgentAutonomy,
      },
      presentation: {
        snapshot: getNimiLocalAppAgentPresentationSnapshot,
        readAsset: readNimiLocalAppAgentPresentationAsset,
        commit: commitNimiLocalAppAgentPresentation,
      },
      memory: {
        inspect: inspectNimiLocalAppAgentMemory,
        correct: correctNimiLocalAppAgentMemory,
        forget: forgetNimiLocalAppAgentMemory,
        setEnabled: setNimiLocalAppAgentMemoryEnabled,
        deleteAll: deleteAllNimiLocalAppAgentMemory,
      },
    },
    agentWork: {
      listReferences: async () => {
        const value = await invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkReferenceList'], {});
        return value.references;
      },
      start: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkStart'], input as unknown as JsonObject),
      get: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkGet'], input as unknown as JsonObject),
      status: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkStatus'], input as unknown as JsonObject),
      listToolCalls: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkToolCallsList'], input as unknown as JsonObject),
      submitToolResult: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkToolResultSubmit'], input as unknown as JsonObject),
      cancel: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkCancel'], input as unknown as JsonObject),
      subscribe: (input) => invokeChecked(
        NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkSubscribe'],
        { payload: input as unknown as JsonObject },
        (value) => {
          const record = assertRecord(value, 'Agent work subscription');
          return new LocalAppPullSubscription(
            NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkSubscribe'],
            requiredText(record.subscriptionId, 'subscriptionId', 'Agent work', MAX_IDENTIFIER_LENGTH),
            'Agent work',
          );
        },
      ),
    },
    integration: {
      listCatalog: () => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListCatalog'], {}),
      listConnections: () => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListConnections'], {}),
      invoke: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationInvoke'], input as unknown as JsonObject),
      getCall: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetCall'], input as unknown as JsonObject),
      listCalls: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListCalls'], input as unknown as JsonObject),
      cancelCall: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCancelCall'], input as unknown as JsonObject),
      registerProvider: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationRegisterProvider'], input as unknown as JsonObject),
      unregisterProvider: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationUnregisterProvider'], input as unknown as JsonObject),
      pollProvider: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPollProvider'], input as unknown as JsonObject),
      completeProvider: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCompleteProvider'], input as unknown as JsonObject),
      getManagement: () => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetManagement'], {}),
      putConnection: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPutConnection'], input as unknown as JsonObject),
      removeConnection: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationRemoveConnection'], input as unknown as JsonObject),
      setPermission: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationSetPermission'], input as unknown as JsonObject),
      startConnectionSetup: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationStartConnectionSetup'], input as unknown as JsonObject),
      getConnectionSetup: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetConnectionSetup'], input as unknown as JsonObject),
      submitConnectionSetup: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationSubmitConnectionSetup'], input as unknown as JsonObject),
      cancelConnectionSetup: (input) => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCancelConnectionSetup'], input as unknown as JsonObject),
    },
    conversation: {
      cancelFollowUp: cancelNimiLocalAppConversationFollowUp,
      open: openNimiLocalAppConversation,
      send: sendNimiLocalAppConversationTurn,
      uploadAttachment: uploadNimiLocalAppConversationAttachment,
      readArtifact: readNimiLocalAppConversationArtifact,
      transcribeVoice: transcribeNimiLocalAppConversationVoice,
      renderVoice: renderNimiLocalAppConversationVoice,
      interruptTurn: interruptNimiLocalAppConversationTurn,
      subscribe: subscribeNimiLocalAppConversation,
      snapshot: getNimiLocalAppConversationSnapshot,
      readMessage: readNimiLocalAppConversationMessage,
    },
    embodiment: {
      request: input => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.displayRequest'], input),
      receive: input => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.displayReceive'], input),
      snapshot: getNimiLocalAppEmbodimentSnapshot,
      subscribe: subscribeNimiLocalAppEmbodiment,
    },
    activity: {
      put: putNimiLocalAppActivity,
      list: listNimiLocalAppActivities,
      subscribe: subscribeNimiLocalAppActivityChanges,
      markRead: markNimiLocalAppActivityRead,
      open: openNimiLocalAppActivity,
      openRequests: {
        subscribe: subscribeNimiLocalAppActivityOpenRequests,
        complete: completeNimiLocalAppActivityOpenRequest,
      },
    },
    agentRealtime: {
      open: openNimiLocalAppAgentRealtime,
      appendInput: appendNimiLocalAppAgentRealtimeInput,
      subscribe: subscribeNimiLocalAppAgentRealtime,
      status: getNimiLocalAppAgentRealtimeStatus,
      interruptOutput: interruptNimiLocalAppAgentRealtimeOutput,
      close: closeNimiLocalAppAgentRealtime,
    },
  };
}
