#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkWorkspacePackage } from './lib/sdk-consumer-link.mjs';
import { isSdkDistPrepared, withSdkDistLock } from './lib/sdk-dist-lock.mjs';

const PNPM_BIN = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const vnextRoot = path.join(repoRoot, 'sdks', 'typescript');
let tempRoot = '';

function cleanup() {
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
}

function run(label, command, args, options = {}) {
  process.stdout.write(`[check-sdk-vnext-public-surface-smoke] ${label}\n`);
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env: process.env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${String(result.status ?? 1)}`);
  }
}

function writeConsumerFiles() {
  tempRoot = mkdtempSync(path.join(os.tmpdir(), 'nimi-sdk-vnext-public-surface-'));
  const packageDir = path.join(tempRoot, 'node_modules', '@nimiplatform');
  mkdirSync(packageDir, { recursive: true });
  linkWorkspacePackage(vnextRoot, path.join(packageDir, 'sdk'));
  writeFileSync(path.join(tempRoot, 'package.json'), JSON.stringify({ private: true, type: 'module' }, null, 2));

  writeFileSync(path.join(tempRoot, 'consumer.mjs'), `
import assert from 'node:assert/strict';

const checks = [
  ['@nimiplatform/sdk', 'createNimiClient'],
  ['@nimiplatform/sdk/runtime', 'createRuntime'],
  ['@nimiplatform/sdk/realm', 'createRealm'],
  ['@nimiplatform/sdk/app', 'createNimiAppClient'],
  ['@nimiplatform/sdk/types', 'createNimiError'],
  ['@nimiplatform/sdk/contracts', 'textPart'],
  ['@nimiplatform/sdk/ai', 'createNimiRuntimeAIModel'],
  ['@nimiplatform/sdk/ai-runner', 'runNimiAiRunner'],
  ['@nimiplatform/sdk/testing', 'createNimiMockModel'],
  ['@nimiplatform/sdk/features/conversation', 'buildNimiConversationHistoryMessages'],
  ['@nimiplatform/sdk/features/generation', 'createNimiGenerationJob'],
  ['@nimiplatform/sdk/features/evaluation', 'createNimiGoldenRun'],
  ['@nimiplatform/sdk/features/toolkits', 'createNimiToolRegistry'],
];

for (const [specifier, exportName] of checks) {
  const module = await import(specifier);
  assert.equal(typeof module[exportName], 'function', specifier + ' must export ' + exportName);
}

const realmGeneratedModule = await import('@nimiplatform/sdk/realm/generated');
assert.equal('RealmTypedClient' in realmGeneratedModule, false);
assert.equal('SourceMaterializationPacketV3Dto' in realmGeneratedModule, false);

const runtimeWireTypesModule = await import('@nimiplatform/sdk/runtime/wire-types');
assert.equal(runtimeWireTypesModule.ScenarioType.TEXT_GENERATE, 1);
assert.equal(runtimeWireTypesModule.AccountSessionState.AUTHENTICATED, 3);

const runtimeGeneratedModule = await import('@nimiplatform/sdk/runtime/generated');
const hostPrivateRuntimeMethodIds = [
  '/nimi.runtime.v1.RuntimeAgentService/ResolveLocalAppAvatarHostTarget',
  '/nimi.runtime.v1.RuntimeAgentService/RevalidateLocalAppAvatarHostTarget',
];
for (const methodId of hostPrivateRuntimeMethodIds) {
  assert.equal(runtimeGeneratedModule.RUNTIME_METHOD_BY_ID.has(methodId), false);
  assert.equal(methodId in runtimeGeneratedModule.RUNTIME_WIRE_CODECS, false);
  assert.equal(runtimeGeneratedModule.hasRuntimeWireCodec(methodId), false);
  assert.equal(runtimeGeneratedModule.runtimeRpcAuthPosture(methodId), null);
  assert.throws(
    () => runtimeGeneratedModule.getRuntimeWireCodec(methodId),
    { code: 'SDK_RUNTIME_CODEC_MISSING' },
  );
}

const rootModule = await import('@nimiplatform/sdk');
for (const retiredRootExport of ['createPlatformClient', 'getPlatformClient', 'clearPlatformClient']) {
  assert.equal(retiredRootExport in rootModule, false, 'root must not export ' + retiredRootExport);
}

let dummyTransportCalls = 0;
const dummyTransport = {
  async unary() { dummyTransportCalls += 1; return {}; },
  async *serverStream() { dummyTransportCalls += 1; },
};

const rootClient = rootModule.createNimiClient({
  appId: 'dev.nimi.surface',
  runtime: { transport: dummyTransport },
});
for (const retiredProp of ['scopes', 'permissions', 'requirePermissions']) {
  assert.equal(retiredProp in rootClient, false, 'NimiClient must not expose ' + retiredProp);
}
assert.equal('knowledge' in rootClient.features, false);

const runtimeModule = await import('@nimiplatform/sdk/runtime');
assert.equal('createRuntimeNodeGrpcTransport' in runtimeModule, false);
assert.equal('createRuntimeTauriIpcTransport' in runtimeModule, false);
assert.equal('RuntimeCore' in runtimeModule, false);
assert.equal('createNimiRuntimeInstalledAppSessionMetadataProvider' in runtimeModule, false);
assert.equal('createNimiDesktopLaunchedNimiAppRuntimeAccountCaller' in runtimeModule, false);
assert.equal('createNimiHostRuntimeTypedClient' in runtimeModule, false);

const runtimeInstance = runtimeModule.createRuntime({ appId: 'dev.nimi.surface', transport: dummyTransport });
assert.equal('generate' in runtimeInstance, false);
assert.equal('stream' in runtimeInstance, false);
assert.equal('core' in runtimeInstance, false);
assert.equal(Object.getPrototypeOf(runtimeInstance.generated), null);
assert.equal(Object.isFrozen(runtimeInstance.generated), true);
for (const privateRuntimeMethod of [
  'createSourceMaterializationChallenge',
  'beginSourceMaterializationUpload',
  'putSourceMaterializationChunk',
  'commitSourceMaterialization',
  'abortSourceMaterializationUpload',
]) {
  assert.equal(privateRuntimeMethod in runtimeInstance.generated, false);
}
for (const hostOnlyOp of [() => runtimeInstance.health(), () => runtimeInstance.ready()]) {
  await assert.rejects(hostOnlyOp, {
    reasonCode: 'SDK_RUNTIME_METHOD_UNAVAILABLE',
    actionHint: 'use_admitted_protected_runtime_carrier',
  });
}
assert.equal(dummyTransportCalls, 0);

const aiModule = await import('@nimiplatform/sdk/ai');
const aiCalls = [];
const aiModel = aiModule.createNimiRuntimeAIModel({
  appId: 'dev.nimi.surface',
  subjectUserId: 'surface-user',
  runtime: {
    async executeScenario(request) {
      aiCalls.push(request);
      return {
        output: {
          output: {
            oneofKind: 'textGenerate',
            textGenerate: {
              text: 'ok',
              toolCalls: [],
              sources: [],
              rawChunks: [],
              items: [{ item: { oneofKind: 'text', text: { text: 'ok' } } }],
              reasoningSummary: '',
            },
          },
        },
        finishReason: 1,
        usage: { inputTokens: '1', outputTokens: '1', computeMs: '1' },
        routeDecision: 1,
        modelResolved: 'runtime-owned',
        traceId: 'trace-surface',
        ignoredExtensions: [],
      };
    },
    async *streamScenario() {},
  },
});
const aiGenerated = await aiModel.generateText({
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
});
assert.equal(aiGenerated.text, 'ok');
assert.deepEqual(aiCalls[0].head, { appId: 'dev.nimi.surface', subjectUserId: 'surface-user', timeoutMs: 0 });
assert.doesNotMatch(JSON.stringify(aiCalls), /modelId|routePolicy|connectorId|targetRef|fallbackPolicy/);

const realmModule = await import('@nimiplatform/sdk/realm');
const realmInstance = realmModule.createRealm({ transport: dummyTransport });
assert.equal('core' in realmInstance, false);
assert.equal(Object.getPrototypeOf(realmInstance.generated), null);
assert.equal(Object.isFrozen(realmInstance.generated), true);
for (const privateRealmMethod of [
  'requestMyAppPermissionGrant',
  'grantMyAppPermissionGrant',
  'getSourceMaterializationJwks',
  'issueRuntimeRealmGrant',
  'worldCoreControllerCreateSourceMaterializationPacket',
]) {
  assert.equal(privateRealmMethod in realmInstance.generated, false);
}

const runtimeHostModule = await import('@nimiplatform/sdk/runtime/host');
assert.equal(typeof runtimeHostModule.createNimiHostRuntimeTypedClient, 'function');
for (const retiredSubpath of [
  '@nimiplatform/sdk/ai-app',
  '@nimiplatform/sdk/ai-provider',
  '@nimiplatform/sdk/features/memory-context',
  '@nimiplatform/sdk/features/knowledge-context',
]) {
  const subpath = './' + retiredSubpath.slice('@nimiplatform/sdk/'.length);
  await assert.rejects(
    import(retiredSubpath),
    new RegExp("Package subpath '" + subpath.replaceAll('/', '\\\\/') + "' is not defined"),
  );
}

const appModule = await import('@nimiplatform/sdk/app');
assert.equal('createNimiAppRuntimePlatformClient' in appModule, false);
assert.equal('createInstalledNimiAppBootstrap' in appModule, false);
assert.equal('PermissionClient' in appModule, false);
assert.equal('createPermissionClient' in appModule, false);

const typesModule = await import('@nimiplatform/sdk/types');
assert.equal(typesModule.ReasonCode.REALM_UNAVAILABLE, 'REALM_UNAVAILABLE');
assert.equal(typeof typesModule.ReasonCode.RUNTIME_UNAVAILABLE, 'string');
`);

  writeFileSync(path.join(tempRoot, 'consumer.ts'), `
import { createNimiClient, type NimiClientConfig, type NimiLocalAppStandardShell } from '@nimiplatform/sdk';
import { createRuntime, type CoreTransport } from '@nimiplatform/sdk/runtime';
import { ReasonCode as RuntimeGeneratedReasonCode } from '@nimiplatform/sdk/runtime/generated';
// @ts-expect-error Host-private Avatar target messages are not public generated types.
import type { ResolveLocalAppAvatarHostTargetRequest as GeneratedResolveLocalAppAvatarHostTargetRequest } from '@nimiplatform/sdk/runtime/generated';
// @ts-expect-error Host-private Avatar target revalidation messages are not public generated types.
import type { RevalidateLocalAppAvatarHostTargetRequest as GeneratedRevalidateLocalAppAvatarHostTargetRequest } from '@nimiplatform/sdk/runtime/generated';
import { ScenarioType, type ExecuteScenarioRequest } from '@nimiplatform/sdk/runtime/wire-types';
// @ts-expect-error Host-private Avatar target messages are not public wire types.
import type { ResolveLocalAppAvatarHostTargetRequest } from '@nimiplatform/sdk/runtime/wire-types';
// @ts-expect-error Host-private Avatar target revalidation messages are not public wire types.
import type { RevalidateLocalAppAvatarHostTargetRequest } from '@nimiplatform/sdk/runtime/wire-types';
import { createRealm, type Realm } from '@nimiplatform/sdk/realm';
import { type RealmModel, type RealmModelName } from '@nimiplatform/sdk/realm/generated';
import {
  createNimiAppClient,
  type NimiAppInventoryEntry,
} from '@nimiplatform/sdk/app';
import { ReasonCode, createNimiError, type JsonObject, type NimiError } from '@nimiplatform/sdk/types';
import { textPart, type NimiCapabilityManifest, type NimiMessage } from '@nimiplatform/sdk/contracts';
import {
  collectNimiTextStream,
  createNimiRuntimeAIModel,
  type NimiAiModel,
  type NimiGenerateTextRequest,
  type NimiRuntimeAIScenarioClient,
} from '@nimiplatform/sdk/ai';
import { runNimiAiRunner, type NimiAiRunnerSpec } from '@nimiplatform/sdk/ai-runner';
import { createNimiMockModel, userTextMessage } from '@nimiplatform/sdk/testing';
import { buildNimiConversationHistoryWindow } from '@nimiplatform/sdk/features/conversation';
import { createNimiGenerationJob } from '@nimiplatform/sdk/features/generation';
import { createNimiGoldenRun } from '@nimiplatform/sdk/features/evaluation';
import { createNimiToolRegistry } from '@nimiplatform/sdk/features/toolkits';

const transport: CoreTransport = {
  async unary<Response>() { return { status: 3 } as Response; },
  async *serverStream<Response>() { yield { status: 3 } as Response; },
};
const config: NimiClientConfig = { appId: 'dev.nimi.surface', runtime: { transport } };
const client = createNimiClient(config);
const runtime = createRuntime({ transport });
const realm: Realm = createRealm({ transport });
const appEntry: NimiAppInventoryEntry = {
  appId: 'dev.nimi.surface',
  displayName: 'Surface',
  trustClass: 'local_development',
  source: {
    status: 'present',
    value: {
      appId: 'dev.nimi.surface',
      displayName: 'Surface',
      trustClass: 'local_development',
      recordState: 'active',
      sessionState: 'session-bound',
    },
  },
  localRecordState: 'active',
  openReadiness: 'ready',
  nextActions: ['open'],
};
const appClient = createNimiAppClient({
  async list(): Promise<readonly NimiAppInventoryEntry[]> { return [appEntry]; },
  async get(): Promise<NimiAppInventoryEntry> { return appEntry; },
  async status() { return { appId: 'dev.nimi.surface', launchReadiness: 'ready' }; },
});
const unavailableCarrier = async (): Promise<never> => {
  throw new Error('public surface smoke carrier is not executable');
};
const localAppStandardShell: NimiLocalAppStandardShell = {
  session: { async status() { return { state: 'ready', reasonCode: 'ACTION_EXECUTED', retryable: false }; } },
  utopia: { snapshot: unavailableCarrier, update: unavailableCarrier },
  ai: {
    text: {
      async generateCandidate() { return {}; },
      streamTurn: unavailableCarrier,
    },
    scenario: { execute: unavailableCarrier },
    scenarioJobs: {
      submit: unavailableCarrier,
      get: unavailableCarrier,
      subscribe: unavailableCarrier,
      cancel: unavailableCarrier,
    },
    artifacts: { read: unavailableCarrier, upload: unavailableCarrier },
    voiceAssets: { list: unavailableCarrier, delete: unavailableCarrier },
    videoSessions: {
      open: unavailableCarrier,
      submitFrame: unavailableCarrier,
      read: unavailableCarrier,
      close: unavailableCarrier,
    },
    realtime: {
      open: unavailableCarrier,
      appendInput: unavailableCarrier,
      submitOwnerControl: unavailableCarrier,
      subscribe: unavailableCarrier,
      interruptOutput: unavailableCarrier,
      close: unavailableCarrier,
    },
  },
  aiConfig: {
    async get() { return {}; },
    overwrite: unavailableCarrier,
    listOptions: unavailableCarrier,
  },
  storage: {
    async readJson() { return {}; },
    async writeJson() { return {}; },
    async removeJson() { return {}; },
    assets: {
      stat: unavailableCarrier,
      list: unavailableCarrier,
      write: unavailableCarrier,
      read: unavailableCarrier,
      remove: unavailableCarrier,
      move: unavailableCarrier,
      adoptArtifact: unavailableCarrier,
      reveal: unavailableCarrier,
    },
  },
  realm: {
    chat: { list: unavailableCarrier },
    worldCore: {
      async list() { return []; },
      async create() { return {}; },
      getCreationEligibility: unavailableCarrier,
      get: unavailableCarrier,
      replace: unavailableCarrier,
      listCharacters: unavailableCarrier,
      getCharacter: unavailableCarrier,
      createCharacter: unavailableCarrier,
      replaceCharacter: unavailableCarrier,
      listEntities: unavailableCarrier,
      getEntity: unavailableCarrier,
      createEntity: unavailableCarrier,
      listRelationships: unavailableCarrier,
      getRelationship: unavailableCarrier,
    },
    personaCharacter: {
      async listOwned() { return []; },
      async getOwned() { return {}; },
      async create() { return {}; },
      async replace() { return {}; },
      async delete() { return {}; },
    },
    realtime: {
      open: unavailableCarrier,
      subscribe: unavailableCarrier,
      ack: unavailableCarrier,
      closeSubscription: unavailableCarrier,
      closeChannel: unavailableCarrier,
    },
  },
  agents: {
    async listReferences() { return []; },
    getIntroduction: unavailableCarrier,
    listCharacters: unavailableCarrier,
    connectCharacter: unavailableCarrier,
  },
  agentWork: {
    listReferences: unavailableCarrier,
    start: unavailableCarrier,
    get: unavailableCarrier,
    status: unavailableCarrier,
    listToolCalls: unavailableCarrier,
    submitToolResult: unavailableCarrier,
    cancel: unavailableCarrier,
    subscribe: unavailableCarrier,
  },
  integration: {
    listCatalog: unavailableCarrier,
    listConnections: unavailableCarrier,
    invoke: unavailableCarrier,
    getCall: unavailableCarrier,
    listCalls: unavailableCarrier,
    cancelCall: unavailableCarrier,
    registerProvider: unavailableCarrier,
    unregisterProvider: unavailableCarrier,
    pollProvider: unavailableCarrier,
    completeProvider: unavailableCarrier,
    getManagement: unavailableCarrier,
    putConnection: unavailableCarrier,
    removeConnection: unavailableCarrier,
    setPermission: unavailableCarrier,
    startConnectionSetup: unavailableCarrier,
    getConnectionSetup: unavailableCarrier,
    submitConnectionSetup: unavailableCarrier,
    cancelConnectionSetup: unavailableCarrier,
  },
  conversation: {
    readMessage: unavailableCarrier,
    async open() { return { conversationAnchorId: 'anchor-1', activeTurnId: null }; },
    async send() { return { turnId: 'turn-1' }; },
    cancelFollowUp: unavailableCarrier,
    uploadAttachment: unavailableCarrier,
    readArtifact: unavailableCarrier,
    transcribeVoice: unavailableCarrier,
    renderVoice: unavailableCarrier,
    async interruptTurn() { return { turnId: 'turn-1' }; },
    async subscribe() {
      return {
        events: { async *[Symbol.asyncIterator]() {} },
        async cancel() { return undefined; },
      };
    },
    async snapshot() { return {}; },
  },
  embodiment: {
    snapshot: unavailableCarrier,
    subscribe: unavailableCarrier,
  },
  agentRealtime: {
    open: unavailableCarrier,
    appendInput: unavailableCarrier,
    subscribe: unavailableCarrier,
    status: unavailableCarrier,
    interruptOutput: unavailableCarrier,
    close: unavailableCarrier,
  },
  agentConfigure: {
    conversationContext: { update: unavailableCarrier },
    sharedAIConfig: { get: unavailableCarrier, overwrite: unavailableCarrier, listOptions: unavailableCarrier },
    autonomy: { snapshot: unavailableCarrier, update: unavailableCarrier },
    presentation: {
      snapshot: unavailableCarrier,
      readAsset: unavailableCarrier,
      commit: unavailableCarrier,
    },
    memory: {
      inspect: unavailableCarrier,
      correct: unavailableCarrier,
      forget: unavailableCarrier,
      setEnabled: unavailableCarrier,
      deleteAll: unavailableCarrier,
    },
    manager: { snapshot: unavailableCarrier },
  },
  activity: {
    put: unavailableCarrier,
    list: unavailableCarrier,
    subscribe: unavailableCarrier,
    markRead: unavailableCarrier,
    open: unavailableCarrier,
    openRequests: { subscribe: unavailableCarrier, complete: unavailableCarrier },
  },
};
const localApp = createNimiClient({ localApp: { standardShell: localAppStandardShell } });
const error: NimiError = createNimiError({ message: 'x', reasonCode: 'SDK_SURFACE', source: 'sdk' });
const json: JsonObject = { reasonCode: ReasonCode.REALM_UNAVAILABLE };
const generatedReason = RuntimeGeneratedReasonCode.REASON_CODE_UNSPECIFIED;
const scenarioRequest: Partial<ExecuteScenarioRequest> = { scenarioType: ScenarioType.TEXT_GENERATE };
const resolveAvatarHostTargetRequest: ResolveLocalAppAvatarHostTargetRequest = {};
const revalidateAvatarHostTargetRequest: RevalidateLocalAppAvatarHostTargetRequest = {};
const generatedResolveAvatarHostTargetRequest: GeneratedResolveLocalAppAvatarHostTargetRequest = {};
const generatedRevalidateAvatarHostTargetRequest: GeneratedRevalidateLocalAppAvatarHostTargetRequest = {};
const realmModelName: RealmModelName = 'WorldPublicSourceCardDto';
const sourceCard: Partial<RealmModel<'WorldPublicSourceCardDto'>> = {};
// @ts-expect-error Packet transport models are Runtime-internal authority.
const packetModelName: RealmModelName = 'SourceMaterializationPacketV3Dto';
// @ts-expect-error Realm grant transport models are Runtime-internal authority.
const grantModelName: RealmModelName = 'AppPermissionGrantDto';
// @ts-expect-error Raw Realm source refs are not exposed through the Realm facade model barrel.
const sourceRefModelName: RealmModelName = 'CharacterSourceRefV3Dto';
const message: NimiMessage = { role: 'user', content: [textPart('hello')] };
const manifest: NimiCapabilityManifest = {
  adapterId: 'surface',
  targetLibrary: 'surface',
  capabilityLevel: 'L1',
  capabilities: { generate: { support: 'supported', mode: 'adapter-mapped' } },
  unsupportedBehavior: 'throw',
};
const model: NimiAiModel = createNimiMockModel({ text: 'ok' });
const aiScenarioClient: NimiRuntimeAIScenarioClient = {
  async executeScenario() { throw new Error('typed only'); },
  async *streamScenario() { throw new Error('typed only'); },
};
createNimiRuntimeAIModel({
  appId: 'dev.nimi.surface',
  runtime: aiScenarioClient,
  // @ts-expect-error Runtime chooses the implementation; callers cannot provide a model target.
  model: { modelId: 'retired-target' },
});
const retiredModelRequest: NimiGenerateTextRequest = {
  messages: [],
  // @ts-expect-error Text requests cannot carry caller-owned model selection.
  model: { modelId: 'retired-target' },
};
// @ts-expect-error Retired knowledge interfaces must not reappear on the root client.
void client.features.knowledge;
// @ts-expect-error Runtime does not expose its raw CoreClient.
void runtime.core;
// @ts-expect-error Source materialization acquisition is Runtime-private.
void runtime.generated.createSourceMaterializationChallenge({});
// @ts-expect-error Retired Realm app-grant methods are absent from the first-party API.
void realm.generated.requestMyAppPermissionGrant({ path: {}, body: {} });
// @ts-expect-error Packet acquisition is Runtime-internal authority.
void realm.generated.worldCoreControllerCreateSourceMaterializationPacket({ path: {}, body: {} });
// @ts-expect-error Realm does not expose its raw CoreClient transport.
void realm.core;
const runner: NimiAiRunnerSpec = { id: 'runner', name: 'Runner' };
const registry = createNimiToolRegistry([]);

void client; void runtime; void realm; void appClient; void localApp; void error; void json; void generatedReason; void scenarioRequest; void resolveAvatarHostTargetRequest; void revalidateAvatarHostTargetRequest; void generatedResolveAvatarHostTargetRequest; void generatedRevalidateAvatarHostTargetRequest; void realmModelName; void sourceCard; void packetModelName; void grantModelName; void sourceRefModelName; void message;
void manifest; void model; void retiredModelRequest; void runner; void registry;
void collectNimiTextStream; void runNimiAiRunner; void userTextMessage;
void buildNimiConversationHistoryWindow; void createNimiGenerationJob; void createNimiGoldenRun;
`);
}

function main() {
  if (!isSdkDistPrepared()) {
    run('build sdks/typescript', PNPM_BIN, ['--dir', vnextRoot, 'run', 'build']);
  }
  writeConsumerFiles();
  run('execute public surface consumer', 'node', [path.join(tempRoot, 'consumer.mjs')]);
  run('typecheck public surface declarations', PNPM_BIN, [
    '--dir', vnextRoot, 'exec', 'tsc',
    '--ignoreConfig',
    '--module', 'NodeNext',
    '--moduleResolution', 'NodeNext',
    '--target', 'ES2022',
    '--strict',
    '--skipLibCheck',
    '--noEmit',
    path.join(tempRoot, 'consumer.ts'),
  ]);
  process.stdout.write('SDK vNext public surface smoke passed\n');
}

try {
  await withSdkDistLock('check-sdk-vnext-public-surface-smoke build+consumer', main);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`check-sdk-vnext-public-surface-smoke failed: ${message}\n`);
  process.exitCode = 1;
} finally {
  cleanup();
}
