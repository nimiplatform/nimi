import assert from 'node:assert/strict';
import test from 'node:test';
import * as sdkRoot from './index';
import {
  createNimiClient,
  isNimiError,
  type NimiLocalAppStandardShell,
} from './index';

function stubStandardShell(): NimiLocalAppStandardShell {
  const unavailable = async (): Promise<never> => {
    throw Object.assign(new Error('unavailable'), {
      reasonCode: 'local-app-owner-unavailable',
      retryable: false,
    });
  };
  return {
    lifeSpace: { snapshot: unavailable, update: unavailable },
    session: {
      async status() {
        return {
          state: 'runtime-unavailable',
          reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE',
          retryable: true,
          currentUser: {
            state: 'unavailable',
            value: null,
            reasonCode: 'current-user-display-unavailable',
            retryable: true,
          },
        };
      },
    },
    ai: {
      text: { streamTurn: unavailable },
      scenario: { execute: unavailable },
      scenarioJobs: { submit: unavailable, get: unavailable, subscribe: unavailable, cancel: unavailable },
      artifacts: { read: unavailable, upload: unavailable, uploadStream: unavailable },
      voiceAssets: { list: unavailable, delete: unavailable },
      visualSessions: { waitForEnd: unavailable, open: unavailable, append: unavailable, interrupt: unavailable, close: unavailable },
      videoSessions: { open: unavailable, submitFrame: unavailable, read: unavailable, close: unavailable },
      realtime: {
        open: unavailable,
        appendInput: unavailable,
        submitOwnerControl: unavailable,
        subscribe: unavailable,
        interruptOutput: unavailable,
        close: unavailable,
      },
    },
    aiConfig: {
      get: unavailable,
      overwrite: unavailable,
      listOptions: unavailable,
      seedFromAccountDefault: unavailable,
      deleteSlot: unavailable,
    },
    storage: {
      readJson: unavailable,
      writeJson: unavailable,
      removeJson: unavailable,
      assets: {
        stat: unavailable,
        list: unavailable,
        write: unavailable,
        read: unavailable,
        remove: unavailable,
        move: unavailable,
        reveal: unavailable,
        adoptArtifact: unavailable,
      },
    },
    realm: {
      chat: { list: unavailable },
      worldCore: {
        list: unavailable,
        create: unavailable,
        getCreationEligibility: unavailable,
        get: unavailable,
        replace: unavailable,
        listCharacters: unavailable,
        getCharacter: unavailable,
        createCharacter: unavailable,
        replaceCharacter: unavailable,
        listEntities: unavailable,
        getEntity: unavailable,
        createEntity: unavailable,
        listRelationships: unavailable,
        getRelationship: unavailable,
      },
      personaCharacter: {
        listOwned: unavailable,
        getOwned: unavailable,
        create: unavailable,
        replace: unavailable,
        delete: unavailable,
      },
      realtime: {
        open: unavailable,
        subscribe: unavailable,
        ack: unavailable,
        closeSubscription: unavailable,
        closeChannel: unavailable,
      },
    },
    agents: {
      listReferences: unavailable,
      getIntroduction: unavailable,
      listCharacters: unavailable,
      connectCharacter: unavailable,
    },
    agentWork: {
      listReferences: unavailable,
      start: unavailable,
      get: unavailable,
      status: unavailable,
      listToolCalls: unavailable,
      submitToolResult: unavailable,
      cancel: unavailable,
      subscribe: unavailable,
    },
    integration: {
      listCatalog: unavailable,
      listConnections: unavailable,
      invoke: unavailable,
      getCall: unavailable,
      listCalls: unavailable,
      cancelCall: unavailable,
      registerProvider: unavailable,
      unregisterProvider: unavailable,
      pollProvider: unavailable,
      completeProvider: unavailable,
      getManagement: unavailable,
      putConnection: unavailable,
      removeConnection: unavailable,
      setPermission: unavailable,
      startConnectionSetup: unavailable,
      getConnectionSetup: unavailable,
      submitConnectionSetup: unavailable,
      cancelConnectionSetup: unavailable,
    },
    conversation: {
      cancelFollowUp: unavailable,
      open: unavailable,
      send: unavailable,
      uploadAttachment: unavailable,
      readArtifact: unavailable,
      transcribeVoice: unavailable,
      renderVoice: unavailable,
      interruptTurn: unavailable,
      subscribe: unavailable,
      snapshot: unavailable,
      readMessage: unavailable,
    },
    embodiment: {
      request: async () => { throw new Error("unexpected request"); }, receive: async () => { throw new Error("unexpected receipt"); },
      snapshot: unavailable,
      subscribe: unavailable,
    },
    agentRealtime: {
      open: unavailable,
      appendInput: unavailable,
      subscribe: unavailable,
      status: unavailable,
      interruptOutput: unavailable,
      close: unavailable,
    },
    agentConfigure: {
      conversationContext: { update: unavailable },
      sharedAIConfig: { get: unavailable, overwrite: unavailable, listOptions: unavailable },
      autonomy: { snapshot: unavailable, update: unavailable },
      presentation: { snapshot: unavailable, readAsset: unavailable, commit: unavailable },
      memory: { inspect: unavailable, correct: unavailable, forget: unavailable, setEnabled: unavailable, deleteAll: unavailable },
      manager: { snapshot: unavailable },
    },
    activity: {
      put: unavailable,
      list: unavailable,
      subscribe: unavailable,
      markRead: unavailable,
      open: unavailable,
      openRequests: {
        subscribe: unavailable,
        complete: unavailable,
      },
    },
  };
}

test('root entry hard-cuts direct NimiClient facade, ai-runner, and runtime platform client exports', () => {
  assert.equal('NimiClient' in sdkRoot, false);
  assert.equal('createNimiRuntimePlatformClient' in sdkRoot, false);
  assert.equal('createNimiAiRunner' in sdkRoot, false);
  assert.equal('runNimiAi' in sdkRoot, false);
  assert.equal('streamNimiAi' in sdkRoot, false);
  assert.equal('runNimiTextGenerate' in sdkRoot, false);
  assert.equal('runNimiTextTurn' in sdkRoot, false);
});

test('createNimiClient creates isolated Local App clients and rejects retired direct client config', () => {
  const first = createNimiClient({ localApp: { standardShell: stubStandardShell() } });
  const second = createNimiClient({ localApp: { standardShell: stubStandardShell() } });

  assert.notEqual(first, second);
  assert.equal(typeof first.ai.text.streamTurn, 'function');
  assert.equal(typeof first.aiConfig.seedFromAccountDefault, 'function');
  assert.equal(typeof first.aiConfig.deleteSlot, 'function');
  assert.equal('generateCandidate' in first.ai.text, false);
  assert.equal('permissions' in first, false);

  assert.throws(
    () => createNimiClient({ appId: 'dev.nimi.root', runtime: {} } as never),
    (error: unknown) => isNimiError(error) && error.reasonCode === 'SDK_CLIENT_CONFIG_INVALID',
  );
  assert.throws(
    () => createNimiClient({} as never),
    (error: unknown) => isNimiError(error) && error.reasonCode === 'SDK_CLIENT_CONFIG_INVALID',
  );
});
