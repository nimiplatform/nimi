import assert from 'node:assert/strict';
import test from 'node:test';

import type { CoreTransport } from '../core-client';
import type { AIConfigCapabilityIntent } from '../core-generated/runtime-protobuf/runtime/v1/capability_configuration';
import { AppPackageJobPhase } from '../core-generated/runtime-protobuf/runtime/v1/app';
import { RemoteAppWakeOutcome } from '../core-generated/runtime-protobuf/runtime/v1/remote_access';
import type { CoreStreamRequest, CoreUnaryRequest } from '../types';
import { createNimiDesktopFirstPartyRuntimeClients } from './desktop-first-party-runtime';
import { createRuntime } from './index';
import { NIMI_FIRST_PARTY_PROTECTED_RUNTIME_TYPED_METHOD_GROUPS } from './first-party-protected-runtime-profiles.generated';
import { createNimiSharedLocalAgentAISurface } from './shared-local-agent-ai-config';

test('Desktop protected Host runtime does not expose an App Product Plane client', () => {
  const calls: CoreUnaryRequest[] = [];
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      calls.push(request);
      throw new Error(`unexpected Runtime method: ${request.methodId}`);
    },
    async *serverStream<Response>(_request: CoreStreamRequest): AsyncIterable<Response> {
      throw new Error('unexpected Runtime stream');
    },
  };
  const clients = createNimiDesktopFirstPartyRuntimeClients({
    appId: 'nimi.desktop',
    transport,
  });

  assert.equal('localAppProduct' in clients, false);
  assert.equal('aiExecution' in clients, false);
  for (const retiredRawMethod of [
    'listLocalAppAgentReferences',
    'getLocalAppAgentManagerSnapshot',
    'inspectLocalAppAgentMemory',
    'openLocalAppConversation',
    'openLocalAppAgentRealtime',
  ]) {
    assert.equal(retiredRawMethod in clients.accountProduct.agents, false);
    assert.equal(retiredRawMethod in clients.agentPurpose, false);
  }
  assert.equal(calls.length, 0);
});

test('receiver management stays on the Desktop account carrier and Host session mechanics stay private', async () => {
  const calls: string[] = [];
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      calls.push(request.methodId);
      return {} as Response;
    },
    async *serverStream<Response>(): AsyncIterable<Response> { throw new Error('unexpected stream'); },
  };
  const ordinary = createRuntime({ appId: 'ordinary.app', transport }).generated;
  const unavailable = { reasonCode: 'SDK_RUNTIME_METHOD_UNAVAILABLE' };
  await assert.rejects(ordinary.getPartnerChatReceiver({}), unavailable);
  await assert.rejects(ordinary.setPartnerChatReceiver({ sourceRef: '' }), unavailable);
  await assert.rejects(ordinary.getPcWorkHandoffReceiver({}), unavailable);
  await assert.rejects(ordinary.setPcWorkHandoffReceiver({ launchSelector: new Uint8Array() }), unavailable);
  const peer = { registrationHandle: new Uint8Array(), supervisorRunId: new Uint8Array() };
  await assert.rejects(ordinary.connectLocalDevelopmentWebPeer({ ...peer, origin: '', offerSdp: '' }), unavailable);
  await assert.rejects(ordinary.disconnectLocalDevelopmentWebPeers({ ...peer, connectionIds: [] }), unavailable);
  assert.deepEqual(calls, []);
  const { sessions } = createNimiDesktopFirstPartyRuntimeClients({ appId: 'nimi.desktop', transport }).accountProduct;
  await sessions.getPartnerChatReceiver({});
  await sessions.getPcWorkHandoffReceiver({});
  assert.deepEqual(calls, [
    '/nimi.runtime.v1.AgentSessionService/GetPartnerChatReceiver',
    '/nimi.runtime.v1.AgentSessionService/GetPcWorkHandoffReceiver',
  ]);
  const groups = Object.values(NIMI_FIRST_PARTY_PROTECTED_RUNTIME_TYPED_METHOD_GROUPS).flat();
  assert.equal(groups.some(name => String(name) === 'rebindLocalAppSession' || String(name) === 'importSelectedModelFile'), false);
});

test('Desktop personal reads stay separate from the account management view', async () => {
  const included = { appId: 'nimi.harness', displayName: 'Work', activitySourceRef: 'home', includedWithHome: true };
  const separate = { appId: 'worker', displayName: 'Worker', activitySourceRef: 'app', includedWithHome: false };
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      if (request.methodId.endsWith('/GetSelectedPcWorkHandoffReceiver')) {
        return { selected: { ...included, launchSelector: Uint8Array.of(1) } } as Response;
      }
      assert.deepEqual(request.body, { workSessionRef: 'ws', includeRecentEvents: false, maxEvents: 0, personalOnly: true });
      return {
        workSessionRecord: { workSessionRef: 'ws', title: 'trip', deviceId: 'private',
          handoffReceiver: { ...separate, launchSelector: Uint8Array.of(2) } },
        instructions: [], attentionItems: [],
      } as Response;
    },
    async *serverStream<Response>(): AsyncIterable<Response> { throw new Error('unexpected stream'); },
  };
  const { personal } = createNimiDesktopFirstPartyRuntimeClients({ appId: 'nimi.desktop', transport }).accountProduct;
  assert.deepEqual(await personal.selectedReceiver(), included);
  const detail = await personal.get('ws');
  assert.deepEqual(detail?.handoffReceiver, separate);
  assert.equal(detail?.title, 'trip');
  assert.ok(detail && !('deviceId' in detail));
});

test('Desktop termination sends the selected local ref with only the host app in context', async () => {
  const calls: CoreUnaryRequest[] = [];
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      calls.push(request);
      return { ack: { ok: true } } as Response;
    },
    async *serverStream<Response>(): AsyncIterable<Response> {
      throw new Error('unexpected Runtime stream');
    },
  };
  const { accountProduct } = createNimiDesktopFirstPartyRuntimeClients({ appId: 'nimi.desktop', transport });
  const result = await accountProduct.agents.terminateAgent({
    agentId: 'local-agent:selected',
    reason: 'partner-removed',
    context: { appId: 'other', subjectUserId: 'other', ownerUserId: 'other', localAgentRef: 'local-agent:other', runtimeSourceRef: 'other' },
  });
  assert.equal(result.ack?.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.methodId, '/nimi.runtime.v1.RuntimeAgentService/TerminateAgent');
  assert.deepEqual(calls[0]?.body, {
    agentId: 'local-agent:selected', reason: 'partner-removed', context: { appId: 'nimi.desktop' },
  });
});

test('Desktop machine product exposes Catalog and package intents without native completion', async () => {
  const calls: CoreUnaryRequest[] = [];
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      calls.push(request);
      if (['GetAppPackageInfo', 'PrepareLocalAppPackage', 'DiscardLocalAppPackage', 'StartLocalAppPackageInstall', 'StartLocalAppPackageUpdate'].some((name) => request.methodId.endsWith(`/${name}`))) {
        throw new Error('local-package-owner-failure');
      }
      if (request.methodId.endsWith('/ResolveApprovedAppTarget')) {
        return { target: { approvedTargetSelector: Uint8Array.of(42) }, reasonCode: 1 } as Response;
      }
      if (request.methodId.endsWith('/ListApprovedAppCatalogTargets')) {
        return { targets: [], reasonCode: 1 } as Response;
      }
      if (request.methodId.endsWith('/StartAppPackageInstall') || request.methodId.endsWith('/StartAppPackageUninstall') || request.methodId.endsWith('/StartAppPackageUpdate')) {
        return { job: { jobId: Uint8Array.from([1]), phase: AppPackageJobPhase.QUEUED }, reasonCode: 1 } as Response;
      }
      if (request.methodId.endsWith('/ListCommittedAppReleases')) {
        return { releases: [], reasonCode: 1 } as Response;
      }
      if (request.methodId.endsWith('/ListAppPackageJobs')) {
        return { jobs: [], reasonCode: 1 } as Response;
      }
      if (request.methodId.endsWith('/GetAppPackageJob')) {
        return { job: { jobId: Uint8Array.from([1]), phase: AppPackageJobPhase.QUEUED }, reasonCode: 1 } as Response;
      }
      if (request.methodId.endsWith('/CancelAppPackageJob')) {
        return { job: { jobId: Uint8Array.from([1]), phase: AppPackageJobPhase.CANCELED }, reasonCode: 1 } as Response;
      }
      if (request.methodId.endsWith('/PauseAppPackageJob')) {
        return { job: { jobId: Uint8Array.from([1]), phase: AppPackageJobPhase.PAUSED }, reasonCode: 1 } as Response;
      }
      if (request.methodId.endsWith('/ResumeAppPackageJob') || request.methodId.endsWith('/ReorderAppPackageJob')) {
        return { job: { jobId: Uint8Array.from([1]), phase: AppPackageJobPhase.QUEUED }, reasonCode: 1 } as Response;
      }
      throw new Error(`unexpected Runtime method: ${request.methodId}`);
    },
    async *serverStream<Response>(_request: CoreStreamRequest): AsyncIterable<Response> {
      throw new Error('unexpected Runtime stream');
    },
  };
  const clients = createNimiDesktopFirstPartyRuntimeClients({ appId: 'nimi.desktop', transport });

  assert.deepEqual(Object.keys(clients.machineProduct.apps).sort(), [
    'cancelAppPackageJob',
    'discardLocalAppPackage',
    'getAppPackageInfo',
    'getAppPackageJob',
    'listAppPackageJobs',
    'listApprovedAppCatalogTargets',
    'listCommittedAppReleases',
    'pauseAppPackageJob',
    'prepareLocalAppPackage',
    'reorderAppPackageJob',
    'resolveApprovedAppTarget',
    'resumeAppPackageJob',
    'startAppPackageInstall',
    'startAppPackageRepair',
    'startAppPackageUninstall',
    'startAppPackageUpdate',
    'startLocalAppPackageInstall',
    'startLocalAppPackageUpdate',
  ]);
  const approvedTargetSelector = Uint8Array.from([4, 8, 15, 16, 23, 42]);
  await clients.machineProduct.apps.listApprovedAppCatalogTargets({});
  await clients.machineProduct.apps.startAppPackageInstall({ approvedTargetSelector });
  assert.deepEqual(calls[1]?.body, { approvedTargetSelector });
  const launchSelector = Uint8Array.from([17, 29, 37]);
  await clients.machineProduct.apps.startAppPackageUninstall({ launchSelector });
  assert.deepEqual(calls[2]?.body, { launchSelector });
  await clients.machineProduct.apps.startAppPackageUpdate({ approvedTargetSelector, launchSelector, installedVersion: '1.2.3' });
  assert.deepEqual(calls[3]?.body, { approvedTargetSelector, launchSelector, installedVersion: '1.2.3' });
  await clients.machineProduct.apps.listCommittedAppReleases({});
  await clients.machineProduct.apps.listAppPackageJobs({});
  await clients.machineProduct.apps.getAppPackageJob({ jobId: Uint8Array.from([1]) });
  await clients.machineProduct.apps.cancelAppPackageJob({
    jobId: Uint8Array.from([1]),
    expectedPhase: AppPackageJobPhase.QUEUED,
    reasonCode: 'user-canceled',
  });
  const jobId = Uint8Array.from([1]);
  await clients.machineProduct.apps.pauseAppPackageJob({ jobId });
  await clients.machineProduct.apps.resumeAppPackageJob({ jobId });
  await clients.machineProduct.apps.reorderAppPackageJob({ jobId, beforeJobId: new Uint8Array() });
  assert.deepEqual(calls[8]?.body, { jobId });
  assert.deepEqual(calls[9]?.body, { jobId });
  assert.deepEqual(calls[10]?.body, { jobId, beforeJobId: new Uint8Array() });
  const selection = { appId: 'publisher.app', targetId: 'desktop-universal', version: '1.2.4' };
  const resolved = await clients.machineProduct.apps.resolveApprovedAppTarget(selection);
  assert.deepEqual(calls[11]?.body, selection);
  assert.deepEqual(resolved.target?.approvedTargetSelector, Uint8Array.of(42));

  assert.deepEqual(calls.map((call) => call.methodId), [
    '/nimi.runtime.v1.RuntimeAppPackageService/ListApprovedAppCatalogTargets',
    '/nimi.runtime.v1.RuntimeAppPackageService/StartAppPackageInstall',
    '/nimi.runtime.v1.RuntimeAppPackageService/StartAppPackageUninstall',
    '/nimi.runtime.v1.RuntimeAppPackageService/StartAppPackageUpdate',
    '/nimi.runtime.v1.RuntimeAppPackageService/ListCommittedAppReleases',
    '/nimi.runtime.v1.RuntimeAppPackageService/ListAppPackageJobs',
    '/nimi.runtime.v1.RuntimeAppPackageService/GetAppPackageJob',
    '/nimi.runtime.v1.RuntimeAppPackageService/CancelAppPackageJob',
    '/nimi.runtime.v1.RuntimeAppPackageService/PauseAppPackageJob',
    '/nimi.runtime.v1.RuntimeAppPackageService/ResumeAppPackageJob',
    '/nimi.runtime.v1.RuntimeAppPackageService/ReorderAppPackageJob',
    '/nimi.runtime.v1.RuntimeAppPackageService/ResolveApprovedAppTarget',
  ]);
  const candidateSelector = new TextEncoder().encode('selected-local-package');
  const sourcePath = '/selected/example.nimiapp';
  await assert.rejects(clients.machineProduct.apps.prepareLocalAppPackage({ sourcePath }), /local-package-owner-failure/);
  await assert.rejects(clients.machineProduct.apps.discardLocalAppPackage({ candidateSelector }), /local-package-owner-failure/);
  await assert.rejects(clients.machineProduct.apps.startLocalAppPackageInstall({ candidateSelector }), /local-package-owner-failure/);
  await assert.rejects(clients.machineProduct.apps.startLocalAppPackageUpdate({ candidateSelector, launchSelector, installedVersion: '1.2.3' }), /local-package-owner-failure/);
  assert.deepEqual(calls.slice(-4).map((call) => call.body), [
    { sourcePath }, { candidateSelector }, { candidateSelector }, { candidateSelector, launchSelector, installedVersion: '1.2.3' },
  ]);
  await assert.rejects(clients.machineProduct.apps.getAppPackageInfo({ launchSelector, installedReleaseRef: 'selected-release', approvedTargetSelector: new Uint8Array() }), /local-package-owner-failure/);
  assert.equal(calls.at(-1)?.methodId, '/nimi.runtime.v1.RuntimeAppPackageService/GetAppPackageInfo');
  assert.deepEqual(calls.at(-1)?.body, { launchSelector, installedReleaseRef: 'selected-release', approvedTargetSelector: new Uint8Array() });
  for (const call of calls) {
    assert.equal(call.metadata?.appId, undefined, 'protected host owns caller identity');
  }
});

test('Desktop account product binds AIConfig to one explicit admitted App owner', async () => {
  const calls: CoreUnaryRequest[] = [];
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      calls.push(request);
      if (request.methodId === '/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig') {
        const body = request.body as { owner?: unknown };
        return { config: { owner: body.owner, capabilities: [] }, revision: '0', effectiveSelections: [] } as Response;
      }
      if (request.methodId === '/nimi.runtime.v1.RuntimeAiService/OverwriteAppAIConfig') {
        const body = request.body as { config?: unknown };
        return { config: body.config, revision: '1', committed: true, reasonCode: 0 } as Response;
      }
      if (request.methodId === '/nimi.runtime.v1.RuntimeAgentService/ListSharedLocalAgentAIConfigOptions') {
        const body = request.body as { query?: { oneofKind?: string } };
        if (body.query?.oneofKind === 'presetVoices') {
          return {
            result: {
              oneofKind: 'presetVoices',
              presetVoices: {
                options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['zh', 'en'] }],
              },
            },
            truncated: false,
          } as Response;
        }
        return {
          result: { oneofKind: 'localLoadouts', localLoadouts: { options: [] } },
          truncated: false,
        } as Response;
      }
      if (request.methodId === '/nimi.runtime.v1.RuntimeAgentService/GetSharedLocalAgentAIConfig') {
        return {
          revision: '0', effectiveSelections: [],
          participation: [
            { role: 1, capabilityContract: 'text.generate' },
            { role: 2, capabilityContract: 'text.embed' },
            { role: 3, capabilityContract: 'audio.transcribe' },
            { role: 4, capabilityContract: 'audio.synthesize' },
            { role: 6, capabilityContract: 'realtime.interact' },
            { role: 5, capabilityContract: 'image.generate' },
          ],
        } as Response;
      }
      if (request.methodId === '/nimi.runtime.v1.RuntimeAgentService/ReadConversationArtifact') {
        return {
          artifactId: 'artifact-1', data: Uint8Array.from([1, 2, 3]), mimeType: 'image/png', byteLength: '3',
        } as Response;
      }
      throw new Error(`unexpected Runtime method: ${request.methodId}`);
    },
    async *serverStream<Response>(_request: CoreStreamRequest): AsyncIterable<Response> {
      throw new Error('unexpected Runtime stream');
    },
  };
  const clients = createNimiDesktopFirstPartyRuntimeClients({
    appId: 'nimi.desktop',
    transport,
  });

  const managed = clients.accountProduct.appAIConfig('acme.widget');
  const existing = await managed.get();
  assert.equal(existing.config?.owner?.owner.oneofKind, 'app');
  if (existing.config?.owner?.owner.oneofKind === 'app') {
    assert.equal(existing.config.owner.owner.app.appId, 'acme.widget');
  }

  const localIntent: AIConfigCapabilityIntent = {
    capabilityContract: 'text.generate',
    requiredFeatures: [],
    route: { oneofKind: 'local', local: {} },
  };
  const overwritten = await managed.overwrite({ expectedRevision: '0', capabilities: [localIntent] });
  assert.equal(overwritten.config?.capabilities[0]?.capabilityContract, 'text.generate');
  assert.equal(overwritten.config?.owner?.owner.oneofKind, 'app');
  if (overwritten.config?.owner?.owner.oneofKind === 'app') {
    assert.equal(overwritten.config.owner.owner.app.appId, 'acme.widget');
  }

  const sharedAI = createNimiSharedLocalAgentAISurface({
    runtime: {
      appId: 'nimi.desktop',
      auth: {} as never,
      agent: clients.accountProduct.agents,
    },
    getSubjectUserId: () => 'account-a',
    withScopes: (_scopes, operation) => operation({}),
  });
  const sharedSnapshot = await sharedAI.sharedAIConfig.get();
  assert.deepEqual(sharedSnapshot.participation.map(({ role, capabilityContract }) => [role, capabilityContract]), [
    ['conversation.primary', 'text.generate'],
    ['memory.embedding', 'text.embed'],
    ['conversation.input.voice', 'audio.transcribe'],
    ['conversation.output.voice', 'audio.synthesize'],
    ['conversation.realtime', 'realtime.interact'],
    ['conversation.action.image', 'image.generate'],
  ]);
  assert.deepEqual(await sharedAI.sharedAIConfig.listOptions({
    kind: 'local-loadouts',
    capabilityContract: 'text.generate',
  }), { kind: 'local-loadouts', options: [], truncated: false });
  const presetAbort = new AbortController();
  assert.deepEqual(await sharedAI.sharedAIConfig.listOptions({ kind: 'preset-voices' }, { signal: presetAbort.signal }), {
    kind: 'preset-voices',
    options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['zh', 'en'] }],
    truncated: false,
  });
  await assert.rejects(
    () => sharedAI.sharedAIConfig.listOptions({
      kind: 'preset-voices',
      capabilityContract: 'audio.synthesize',
    } as never),
    /unknown fields/u,
  );
  const presetCall = calls.find((call) => (
    call.methodId === '/nimi.runtime.v1.RuntimeAgentService/ListSharedLocalAgentAIConfigOptions'
    && (call.body as { query?: { oneofKind?: string } }).query?.oneofKind === 'presetVoices'
  ));
  assert.equal(presetCall?.signal, presetAbort.signal);
  const conversationArtifact = await clients.accountProduct.agents.readConversationArtifact({
    context: {
      ownerUserId: 'account-a',
      runtimeSourceRef: 'runtime-source-1',
      localAgentRef: 'local-agent-1',
    },
    agentId: 'local-agent-1',
    conversationAnchorId: 'anchor-1',
    artifactId: 'artifact-1',
  });
  assert.deepEqual([...conversationArtifact.data], [1, 2, 3]);

  assert.deepEqual(calls.map((call) => call.methodId), [
    '/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig',
    '/nimi.runtime.v1.RuntimeAiService/OverwriteAppAIConfig',
    '/nimi.runtime.v1.RuntimeAgentService/GetSharedLocalAgentAIConfig',
    '/nimi.runtime.v1.RuntimeAgentService/ListSharedLocalAgentAIConfigOptions',
    '/nimi.runtime.v1.RuntimeAgentService/ListSharedLocalAgentAIConfigOptions',
    '/nimi.runtime.v1.RuntimeAgentService/ReadConversationArtifact',
  ]);
  const artifactCall = calls.at(-1)?.body as { context?: { appId?: string; localAgentRef?: string } };
  assert.equal(artifactCall.context?.appId, 'nimi.desktop');
  assert.equal(artifactCall.context?.localAgentRef, 'local-agent-1');
  for (const call of calls) {
    assert.equal(call.metadata?.appId, undefined, 'protected host owns caller identity');
  }
});

test('shared LocalAgent AIConfig rejects retired Local loadout references before transport', async () => {
  let overwriteCalls = 0;
  const sharedAI = createNimiSharedLocalAgentAISurface({
    runtime: {
      appId: 'nimi.desktop',
      auth: {} as never,
      agent: {
        async overwriteSharedLocalAgentAIConfig() {
          overwriteCalls += 1;
          throw new Error('transport must not be called');
        },
      },
    },
    getSubjectUserId: () => 'account-a',
    withScopes: (_scopes, operation) => operation({}),
  });

  await assert.rejects(
    () => sharedAI.sharedAIConfig.overwrite({
      expectedRevision: '0',
      capabilities: [{
        capabilityContract: 'text.generate',
        requiredFeatures: [],
        route: { oneofKind: 'local', local: { loadoutRef: 'loadout.legacy' } },
      } as never],
    }),
    /must not contain a Loadout reference/u,
  );
  assert.equal(overwriteCalls, 0);
});

test('shared LocalAgent preset options reject over-bounded Runtime rows', async () => {
  const shared = createNimiSharedLocalAgentAISurface({
    runtime: {
      appId: 'nimi.desktop', auth: {} as never,
      agent: {
        async listSharedLocalAgentAIConfigOptions() {
          return {
            result: {
              oneofKind: 'presetVoices' as const,
              presetVoices: {
                options: Array.from({ length: 101 }, (_, index) => ({
                  voiceId: `voice-${index}`, name: `Voice ${index}`, supportedLangs: ['en'],
                })),
              },
            },
            truncated: true,
          };
        },
      },
    },
    getSubjectUserId: () => 'account-a',
    withScopes: (_scopes, operation) => operation({}),
  });
  await assert.rejects(
    () => shared.sharedAIConfig.listOptions({ kind: 'preset-voices' }),
    /row bound/u,
  );
});

test('Desktop account-product raw shared overwrite rejects retired Local loadout references', async () => {
  const calls: CoreUnaryRequest[] = [];
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      calls.push(request);
      throw new Error('transport must not be called');
    },
    async *serverStream<Response>(_request: CoreStreamRequest): AsyncIterable<Response> {
      throw new Error('unexpected Runtime stream');
    },
  };
  const clients = createNimiDesktopFirstPartyRuntimeClients({
    appId: 'nimi.desktop',
    transport,
  });

  await assert.rejects(
    () => clients.accountProduct.agents.overwriteSharedLocalAgentAIConfig({
      expectedRevision: '0',
      capabilities: [{
        capabilityContract: 'text.generate',
        requiredFeatures: [],
        route: { oneofKind: 'local', local: { loadoutRef: 'loadout.legacy' } },
      } as never],
    } as never),
    /must not contain a Loadout reference/u,
  );
  assert.equal(calls.length, 0);
});

test('Desktop account product imports only a portable Profile document and lists the catalog', async () => {
  const calls: CoreUnaryRequest[] = [];
  const artifactJson = JSON.stringify({
    profileId: 'profile.portable',
    title: 'Portable',
    capabilities: { 'text.generate': { route: 'local' } },
  });
  const invalidArtifactJson = JSON.stringify({
    profileId: 'profile.invalid',
    title: 'Invalid',
    capabilities: { 'text.generate': { route: 'local', defaults: { token: 'private' } } },
  });
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      calls.push(request);
      const body = request.body as { profileJson?: Uint8Array };
      const profileJson = body.profileJson ?? new TextEncoder().encode(artifactJson);
      if (request.methodId.endsWith('/ImportPortableAIProfile')) {
        return { profile: { profileId: 'profile.portable', title: 'Portable', profileJson } } as Response;
      }
      if (request.methodId.endsWith('/ListPortableAIProfiles')) {
        return { profiles: [
          { profileId: 'profile.invalid', title: 'Invalid', profileJson: new TextEncoder().encode(invalidArtifactJson) },
          { profileId: 'profile.portable', title: 'Portable', profileJson },
        ] } as Response;
      }
      throw new Error(`unexpected Runtime method: ${request.methodId}`);
    },
    async *serverStream<Response>(_request: CoreStreamRequest): AsyncIterable<Response> {
      throw new Error('unexpected Runtime stream');
    },
  };
  const clients = createNimiDesktopFirstPartyRuntimeClients({
    appId: 'nimi.desktop',
    transport,
    getSubjectUserId: () => 'account-a',
  });

  const imported = await clients.accountProduct.profiles.import(artifactJson);
  const listed = await clients.accountProduct.profiles.list();
  assert.equal(imported.source.profileId, 'profile.portable');
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.artifactJson, artifactJson);
  assert.deepEqual(calls.map((call) => call.methodId), [
    '/nimi.runtime.v1.RuntimeAgentService/ImportPortableAIProfile',
    '/nimi.runtime.v1.RuntimeAgentService/ListPortableAIProfiles',
  ]);
  for (const call of calls) {
    const context = (call.body as { context?: { appId?: string; subjectUserId?: string; ownerUserId?: string } }).context;
    assert.deepEqual(context, {
      appId: 'nimi.desktop',
      subjectUserId: 'account-a',
      ownerUserId: 'account-a',
      runtimeSourceRef: '',
      localAgentRef: '',
    });
  }
});

test('Desktop protected Host runtime exposes only the typed external-AI-host model facade', async () => {
  const calls: CoreUnaryRequest[] = [];
  const streams: CoreStreamRequest[] = [];
  const transport: CoreTransport = {
    async unary<Response>(request: CoreUnaryRequest): Promise<Response> {
      calls.push(request);
      return {} as Response;
    },
    async *serverStream<Response>(request: CoreStreamRequest): AsyncIterable<Response> {
      streams.push(request);
      yield {} as Response;
    },
  };
  const clients = createNimiDesktopFirstPartyRuntimeClients({
    appId: 'nimi.desktop',
    transport,
    getSubjectUserId: () => 'account-a',
  });

  assert.equal('aiExecution' in clients, false);
  assert.deepEqual(Object.keys(clients.externalAIHost), ['createTextModel']);
  const model = clients.externalAIHost.createTextModel();
  assert.equal(model.model.modelId, 'text.generate');
  assert.deepEqual(Object.keys(model).sort(), ['generateText', 'model', 'streamText']);
  assert.equal(calls.length, 0);
  assert.equal(streams.length, 0);

  await assert.rejects(() => model.generateText({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
  }));
  const executeCall = calls.find((call) => call.methodId === '/nimi.runtime.v1.RuntimeAiService/ExecuteScenario');
  assert.equal((executeCall?.body as { head?: { subjectUserId?: string } })?.head?.subjectUserId, 'account-a');
});

test('the Home machine product uses its admitted methods for model inventory and health', async () => {
  const calls: string[] = [];
  const ownerFailure = new Error('owner unavailable');
  const clients = createNimiDesktopFirstPartyRuntimeClients({ appId: 'nimi.desktop', transport: {
    async unary(req) { calls.push(req.methodId); throw ownerFailure; },
    async *serverStream() { throw ownerFailure; },
  } });
  await assert.rejects(clients.machineProduct.local.listModelAssets({}), ownerFailure);
  await assert.rejects(clients.machineProduct.audit.getRuntimeHealth({}), ownerFailure);
  assert.deepEqual(calls, ['/nimi.runtime.v1.RuntimeLocalService/ListModelAssets', '/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth']);
});

test('the Home account product exposes all 9 ExternalExecutor management RPCs', async () => {
  const calls: string[] = [];
  const clients = createNimiDesktopFirstPartyRuntimeClients({
    appId: 'nimi.desktop',
    transport: {
      async unary<Response>(req: CoreUnaryRequest): Promise<Response> {
        calls.push(req.methodId);
        return { executors: [], nextPageToken: '' } as Response;
      },
      async *serverStream<Response>(): AsyncIterable<Response> {
        throw new Error('unexpected stream');
      },
    },
  });
  assert.deepEqual(Object.keys(clients.accountProduct.externalExecutors).sort(), [
    'createExternalExecutor',
    'deleteExternalExecutor',
    'deleteExternalTarget',
    'discoverExternalTargets',
    'listExternalExecutors',
    'listExternalTargets',
    'saveExternalTarget',
    'testExternalExecutor',
    'updateExternalExecutor',
  ]);
  await clients.accountProduct.externalExecutors.listExternalExecutors({
    pageSize: 20,
    pageToken: '',
    adapterKindFilter: 0,
    localityFilter: 0,
    statusFilter: 0,
  });
  assert.deepEqual(calls, ['/nimi.runtime.v1.RuntimeExternalExecutorService/ListExternalExecutors']);
});

test('the Home account product exposes remote wake policy, wake subscription, and wake result RPCs', async () => {
  const unaryCalls: CoreUnaryRequest[] = [];
  const streamCalls: CoreStreamRequest[] = [];
  const launchSelector = new TextEncoder().encode('installed-handle-1');
  const clients = createNimiDesktopFirstPartyRuntimeClients({
    appId: 'nimi.desktop',
    transport: {
      async unary<Response>(req: CoreUnaryRequest): Promise<Response> {
        unaryCalls.push(req);
        if (req.methodId === '/nimi.runtime.v1.RuntimeRemoteAccessService/SetInstalledAppRemoteWakePolicy') {
          return {
            state: {
              enabled: true,
              bindingId: 'binding-1',
              connectionState: 3,
              sources: [],
              connectedPeers: 0,
              reasonCode: '',
              connections: [],
              wakePolicies: [{ launchSelector, appId: 'acme.remote-app', allowRemoteWake: true }],
            },
          } as Response;
        }
        if (req.methodId === '/nimi.runtime.v1.RuntimeRemoteAccessService/ReportRemoteAppWakeResult') {
          return { accepted: true } as Response;
        }
        throw new Error(`unexpected Runtime method: ${req.methodId}`);
      },
      async *serverStream<Response>(req: CoreStreamRequest): AsyncIterable<Response> {
        streamCalls.push(req);
        if (req.methodId === '/nimi.runtime.v1.RuntimeRemoteAccessService/SubscribeRemoteAppWakeRequests') {
          yield {
            wakeId: 'wake_1234',
            launchSelector,
            deadlineUnixMs: '1800000000000',
          } as Response;
          return;
        }
        throw new Error(`unexpected Runtime stream: ${req.methodId}`);
      },
    },
  });

  assert.deepEqual(Object.keys(clients.accountProduct.remoteAccess).sort(), [
    'confirmRemoteSource',
    'disconnectRemoteConnection',
    'getRemoteAccessState',
    'rejectRemoteSource',
    'reportRemoteAppWakeResult',
    'setInstalledAppRemoteWakePolicy',
    'setRemoteAccessEnabled',
    'setRemoteSourcePaused',
    'subscribeRemoteAppWakeRequests',
  ]);

  const policyResp = await clients.accountProduct.remoteAccess.setInstalledAppRemoteWakePolicy({
    launchSelector,
    allowRemoteWake: true,
    expectedBindingId: 'binding-1',
  });
  assert.equal(policyResp.state?.wakePolicies[0]?.allowRemoteWake, true);

  const received: Array<{ wakeId: string; launchSelector: Uint8Array; deadlineUnixMs: string }> = [];
  for await (const wakeReq of clients.accountProduct.remoteAccess.subscribeRemoteAppWakeRequests({})) {
    received.push(wakeReq);
  }
  assert.equal(received.length, 1);
  assert.equal(received[0]?.wakeId, 'wake_1234');
  assert.deepEqual(received[0]?.launchSelector, launchSelector);
  assert.equal(received[0]?.deadlineUnixMs, '1800000000000');

  const reportResp = await clients.accountProduct.remoteAccess.reportRemoteAppWakeResult({
    wakeId: 'wake_1234',
    outcome: RemoteAppWakeOutcome.LAUNCHED,
    errorMessage: '',
  });
  assert.equal(reportResp.accepted, true);

  assert.deepEqual(unaryCalls.map((call) => call.methodId), [
    '/nimi.runtime.v1.RuntimeRemoteAccessService/SetInstalledAppRemoteWakePolicy',
    '/nimi.runtime.v1.RuntimeRemoteAccessService/ReportRemoteAppWakeResult',
  ]);
  assert.deepEqual(streamCalls.map((call) => call.methodId), [
    '/nimi.runtime.v1.RuntimeRemoteAccessService/SubscribeRemoteAppWakeRequests',
  ]);
  for (const call of [...unaryCalls, ...streamCalls]) {
    assert.equal(call.metadata?.appId, undefined, 'protected host owns caller identity');
  }
});
