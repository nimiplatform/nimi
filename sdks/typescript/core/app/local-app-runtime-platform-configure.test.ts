import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  createNimiLocalAppAgentConfigureClient,
  createNimiLocalAppAgentConfigureRuntimeShell,
  type NimiLocalAppAgentConfigureShell,
  type NimiLocalAppAgentConfigureRuntime,
} from './local-app-runtime-platform-configure.js';
import type { NimiLocalAppAgentHandle } from './local-app-runtime-platform-conversation.js';
import {
  AgentPresentationAssetRole,
  AgentPresentationFormat,
  AgentContextProjectionReasonCode,
  AgentConversationSummaryStatus,
  AgentExecutionState,
  AgentLifecycleStatus,
  AgentLocalSourceContextState,
  AgentLocalSourceCoverageSection,
  AgentLocalSourceCoverageState,
  AgentSourceCognitionStatus,
  AgentTurnContextLaneId,
  AgentTurnContextLaneState,
  AgentTurnContextState,
  AgentTurnContextTruncationReason,
  LocalAppAgentManagerActionAvailabilityState,
  LocalAppAgentManagerActionUnavailableReason,
  LocalAppAgentManagerProductAction,
} from '../../core-generated/runtime-typed-client.js';

const HANDLE = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as NimiLocalAppAgentHandle;

const SHARED_AI_CONFIG = {
  owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } },
  capabilities: [{
    capabilityContract: 'text.generate',
    requiredFeatures: [],
    route: { oneofKind: 'local', local: {} },
  }],
} as const;

const PARTICIPATION = [
  { role: 'conversation.primary', capabilityContract: 'text.generate' },
  { role: 'memory.embedding', capabilityContract: 'text.embed' },
  { role: 'conversation.input.voice', capabilityContract: 'audio.transcribe' },
  { role: 'conversation.output.voice', capabilityContract: 'audio.synthesize' },
  { role: 'conversation.realtime', capabilityContract: 'realtime.interact' },
  { role: 'conversation.action.image', capabilityContract: 'image.generate' },
] as const;

const AUTONOMY_PROJECTION = {
  enabled: true,
  config: { freeContactEnabled:false,quietHours:null,maxFreeContactsPerDay:3,
    dailyTokenBudget: 1000,
    maxBackgroundOutputTokens: 100,
    minPlanningInterval: null,
    suspendUntil: null,
    mode: 'low',
  },
  usedTokensInWindow: 12,
  windowStartedAt: { seconds: '1750000000', nanos: 0 },
  budgetExhausted: false,
  suspendedUntil: null,
  autonomyRevision: '7',
} as const;

const PRESENTATION_PROJECTION = {
  profile: {
    contentFormat: 'vrm',
    motionAssetRef: '', workRevision: '3',
    avatarAssetRef: 'asset://avatar/current',
    expressionProfileRef: '',
    idlePreset: 'idle-soft',
    interactionPolicyRef: '',
    defaultVoiceReference: '',
    avatarAutoplay: true,
    backgroundAssetRef: '',
    revision: '3',
  },
  previousProfile: null,
  defaultVoiceReference: '',
  avatarAutoplay: true,
  presentationRevision: '3',
  resourcePackSelection: null,
} as const;

const MEMORY_PROJECTION = {
  outcome: 'ready',
  enabled: true,
  adoptionRequired: false,
  items: [],
  currentCount: 0,
  supersededCount: 0,
  forgottenCount: 0,
  nextPageToken: null,
} as const;

const MANAGER_PROJECTION = { life: { activities: [], revision:'1',current:null,recent:[],future:[],nextCheckAt:null,waitReason:''},
  conversationContext: null,
  lifecycleStatus: 'active',
  executionState: 'idle',
  statusText: 'Ready',
  currentEmotion: 'calm',
  source: {
    ready: true,
    state: 'ready',
    reasonCode: 'none',
    capturedAt: { seconds: '1750000000', nanos: 0 },
    coverageSections: [{
      section: 'identity',
      state: 'complete',
      requiredCount: 1,
      resolvedCount: 1,
      omittedCount: 0,
    }],
    lorebookReady: true,
    lorebookItemCount: 2,
    lorebookEstimatedTokens: '120',
  },
  context: {
    ready: true,
    state: 'ready',
    reasonCode: 'none',
    lanes: [{
      laneId: 'source_identity',
      state: 'included',
      includedItemCount: 1,
      omittedItemCount: 0,
      truncatedItemCount: 0,
      allocatedTokens: '64',
      usedTokens: '32',
    }],
    inputBudgetTokens: '1024',
    usedTokens: '32',
    requiredInputTokens: '32',
    requiredContextWindowTokens: '256',
    truncation: [{ reason: 'none', omittedItemCount: 0, truncatedItemCount: 0 }],
    transcriptTurnCount: 1,
    memoryItemCount: 0,
    mediaCount: 0,
    toolCount: 0,
    sourceAdapterStatus: 'ready',
    sourceSelectionStatus: 'ready',
    conversationSummaryStatus: 'absent',
    privateRecallCount: 0,
  },
  actionAvailability: {
    getSharedAIConfig: { state: 'available', reason: null },
    overwriteSharedAIConfig: { state: 'available', reason: null },
    readAutonomy: { state: 'available', reason: null },
    updateAutonomy: { state: 'available', reason: null },
    inspectMemory: { state: 'available', reason: null },
    correctMemory: { state: 'available', reason: null },
    forgetMemory: { state: 'available', reason: null },
    switchMemory: { state: 'available', reason: null },
    deleteAllMemory: { state: 'available', reason: null },
    replaceAppearance: { state: 'available', reason: null },
    restorePreviousAppearance: { state: 'unavailable', reason: 'previous-presentation-unavailable' },
  },
} as const;

const RUNTIME_MANAGER_ACTION_AVAILABILITY = [
  LocalAppAgentManagerProductAction.SHARED_AI_CONFIG_READ,
  LocalAppAgentManagerProductAction.SHARED_AI_CONFIG_WRITE,
  LocalAppAgentManagerProductAction.AUTONOMY_READ,
  LocalAppAgentManagerProductAction.AUTONOMY_WRITE,
  LocalAppAgentManagerProductAction.MEMORY_INSPECT,
  LocalAppAgentManagerProductAction.MEMORY_CORRECT,
  LocalAppAgentManagerProductAction.MEMORY_FORGET,
  LocalAppAgentManagerProductAction.MEMORY_SWITCH,
  LocalAppAgentManagerProductAction.MEMORY_DELETE,
  LocalAppAgentManagerProductAction.APPEARANCE_COMMIT,
  LocalAppAgentManagerProductAction.APPEARANCE_RESTORE,
].map((action) => ({
  action,
  state: action === LocalAppAgentManagerProductAction.APPEARANCE_RESTORE
    ? LocalAppAgentManagerActionAvailabilityState.UNAVAILABLE
    : LocalAppAgentManagerActionAvailabilityState.AVAILABLE,
  reason: action === LocalAppAgentManagerProductAction.APPEARANCE_RESTORE
    ? LocalAppAgentManagerActionUnavailableReason.PREVIOUS_PRESENTATION_UNAVAILABLE
    : LocalAppAgentManagerActionUnavailableReason.NONE,
}));

function shell(calls: unknown[]): NimiLocalAppAgentConfigureShell {
  return {
    conversationContext: {
      update: async (input) => {
        calls.push(['conversationContext.update', input]);
        return { conversationAnchorId: input.conversationAnchorId, contextRevision: (BigInt(input.expectedContextRevision) + 1n).toString(),
          firstTurnSequence: input.firstTurnSequence, omitSupplementalContext: input.omitSupplementalContext,
          committedTurnCount: '8', suggestedFirstTurnSequence: null, busy: false, canUpdate: true };
      },
    },
    sharedAIConfig: {
      get: async () => {
        calls.push(['sharedAIConfig.get']);
        return { config: SHARED_AI_CONFIG, revision: '1', effectiveSelections: [], participation: PARTICIPATION };
      },
      overwrite: async (input) => {
        calls.push(['sharedAIConfig.overwrite', input]);
        return {
          outcome: 'committed', config: { ...SHARED_AI_CONFIG, capabilities: input.capabilities },
          revision: '2', participation: PARTICIPATION,
        };
      },
      listOptions: async (query) => {
        calls.push(['sharedAIConfig.listOptions', query]);
        if (query.kind === 'preset-voices') {
          return {
            kind: 'preset-voices',
            options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['zh', 'en'] }],
            truncated: false,
          };
        }
        if (query.kind === 'voice-assets') {
          return {
            kind: 'voice-assets',
            options: [{ voiceAssetId: 'voice-asset-1' }],
            truncated: false,
          };
        }
        return { kind: 'local-loadouts', options: [], truncated: false };
      },
    },
    autonomy: {
      snapshot: async (input) => {
        calls.push(['autonomy.snapshot', input]);
        return AUTONOMY_PROJECTION;
      },
      update: async (input) => {
        calls.push(['autonomy.update', input]);
        return AUTONOMY_PROJECTION;
      },
    },
    presentation: {
      snapshot: async (input) => {
        calls.push(['presentation.snapshot', input]);
        return PRESENTATION_PROJECTION;
      },
      readAsset: async (input) => {
        calls.push(['presentation.readAsset', input]);
        return {
          assetRef: 'vrm_0123456789ab',
          role: 'avatar',
          contentFormat: 'vrm',
          fileName: 'avatar.vrm',
          mediaType: 'model/gltf-binary',
          content: new Uint8Array([1, 2, 3]),
          sha256: 'a'.repeat(64),
        };
      },
      commit: async (input) => {
        calls.push(['presentation.commit', input]);
        return PRESENTATION_PROJECTION;
      },
    },
    memory: {
      inspect: async (input) => {
        calls.push(['memory.inspect', input]);
        return MEMORY_PROJECTION;
      },
      correct: async () => ({ outcome: 'committed', affectedMemoryIds: [], projection: MEMORY_PROJECTION }),
      forget: async () => ({ outcome: 'forgotten', affectedMemoryIds: [], projection: MEMORY_PROJECTION }),
      setEnabled: async () => ({ outcome: 'committed', affectedMemoryIds: [], projection: MEMORY_PROJECTION }),
      deleteAll: async () => ({ outcome: 'deleted', affectedMemoryIds: [], projection: MEMORY_PROJECTION }),
    },
    manager: {
      snapshot: async (input) => {
        calls.push(['manager.snapshot', input]);
        return MANAGER_PROJECTION;
      },
    },
  };
}

function reasonCode(error: unknown): string | undefined {
  return (error as { reasonCode?: string }).reasonCode;
}

test('Memory owner rejection is a typed no-effect result even when existing Memory remains ready', async () => {
  const base = shell([]);
  const client = createNimiLocalAppAgentConfigureClient({ ...base, memory: { ...base.memory,
    correct: async () => ({ outcome: 'rejected', affectedMemoryIds: [], projection: MEMORY_PROJECTION }),
  } });
  const result = await client.memory.correct({ agentHandle: HANDLE, memoryId: 'memory-1', correctedContent: 'proposed correction' });
  assert.equal(result.outcome, 'rejected'); assert.deepEqual(result.affectedMemoryIds, []);
  assert.equal(result.projection.outcome, 'ready');
  const inconsistent = createNimiLocalAppAgentConfigureClient({ ...base, memory: { ...base.memory,
    correct: async () => ({ outcome: 'rejected', affectedMemoryIds: ['memory-1'], projection: MEMORY_PROJECTION }),
  } });
  await assert.rejects(() => inconsistent.memory.correct({ agentHandle: HANDLE, memoryId: 'memory-1', correctedContent: 'proposal' }));
});

test('conversation context binds its result to the same anchor and preserves a single explicit mutation', async () => {
  const calls: unknown[] = [];
  const input = { agentHandle: HANDLE, conversationAnchorId: 'agent_anchor_context', expectedContextRevision: '1', firstTurnSequence: '2', omitSupplementalContext: true };
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  assert.equal((await client.conversationContext.update(input)).contextRevision, '2');
  assert.deepEqual(calls, [['conversationContext.update', input]]);
  for (const patch of [{ approved: true }, { expectedContextRevision: '01' }, { firstTurnSequence: '-1' }, { expectedContextRevision: '18446744073709551616' }]) {
    await assert.rejects(() => client.conversationContext.update({ ...input, ...patch } as never), error => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID');
  }
  assert.equal(calls.length, 1);
  const base = shell([]);
  const valid = await base.conversationContext.update(input) as Record<string, unknown>;
  for (const patch of [{ conversationAnchorId: 'another-anchor' }, { contextRevision: '1' }, { firstTurnSequence: '0' }, { omitSupplementalContext: false }, { busy: true }, { secret: 'untrusted' }]) {
    const malformed = createNimiLocalAppAgentConfigureClient({ ...base, conversationContext: { update: async () => ({ ...valid, ...patch }) } });
    await assert.rejects(() => malformed.conversationContext.update(input));
  }
  let attempts = 0;
  const stale = Object.assign(new Error('revision changed'), { reasonCode: 'AGENT_CONVERSATION_CONTEXT_REVISION_CONFLICT' });
  const conflicting = createNimiLocalAppAgentConfigureClient({ ...base, conversationContext: { update: async () => { attempts++; throw stale; } } });
  await assert.rejects(() => conflicting.conversationContext.update(input), error => error === stale);
  assert.equal(attempts, 1);
});

test('context selection admits zero as the history start for full restore and supplemental-only changes', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  for (const omitSupplementalContext of [false, true]) {
    const input = { agentHandle: HANDLE, conversationAnchorId: 'agent_anchor_restore', expectedContextRevision: '3', firstTurnSequence: '0', omitSupplementalContext };
    assert.equal((await client.conversationContext.update(input)).firstTurnSequence, '0');
  }
  await assert.rejects(() => client.conversationContext.update({ agentHandle: HANDLE, conversationAnchorId: 'agent_anchor_restore', expectedContextRevision: '0', firstTurnSequence: '0', omitSupplementalContext: false }), error => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID');
  assert.equal(calls.length, 2);
});

test('sharedAIConfig get/overwrite round-trips the subsystem-owned projection', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  assert.deepEqual(await client.sharedAIConfig.get(), { config: SHARED_AI_CONFIG, revision: '1', effectiveSelections: [], participation: PARTICIPATION });
  const capabilities = [...SHARED_AI_CONFIG.capabilities] as never;
  const input = { expectedRevision: '1', capabilities };
  const overwrite = await client.sharedAIConfig.overwrite(input);
  assert.equal(overwrite.outcome, 'committed');
  assert.deepEqual(overwrite.config?.capabilities, SHARED_AI_CONFIG.capabilities);
  assert.deepEqual(await client.sharedAIConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'text.generate' }), {
    kind: 'local-loadouts', options: [], truncated: false,
  });
  assert.deepEqual(await client.sharedAIConfig.listOptions({ kind: 'preset-voices' }), {
    kind: 'preset-voices',
    options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['zh', 'en'] }],
    truncated: false,
  });
  assert.deepEqual(await client.sharedAIConfig.listOptions({ kind: 'voice-assets' }), {
    kind: 'voice-assets',
    options: [{ voiceAssetId: 'voice-asset-1' }],
    truncated: false,
  });
  assert.deepEqual(calls, [
    ['sharedAIConfig.get'],
    ['sharedAIConfig.overwrite', input],
    ['sharedAIConfig.listOptions', { kind: 'local-loadouts', capabilityContract: 'text.generate' }],
    ['sharedAIConfig.listOptions', { kind: 'preset-voices' }],
    ['sharedAIConfig.listOptions', { kind: 'voice-assets' }],
  ]);
});

test('sharedAIConfig rejects a non-subsystem owner projection', async () => {
  const base = shell([]);
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    sharedAIConfig: {
      ...base.sharedAIConfig,
      get: async () => ({
        config: { owner: { owner: { oneofKind: 'app', app: { appId: 'app.example' } } }, capabilities: [] },
        revision: '0', effectiveSelections: [],
        participation: PARTICIPATION,
      }),
    },
  });
  await assert.rejects(
    () => client.sharedAIConfig.get(),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
});

test('sharedAIConfig rejects over-bounded preset voice projections', async () => {
  const base = shell([]);
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    sharedAIConfig: {
      ...base.sharedAIConfig,
      listOptions: async () => ({
        kind: 'preset-voices', truncated: true,
        options: Array.from({ length: 101 }, (_, index) => ({
          voiceId: `voice-${index}`, name: `Voice ${index}`, supportedLangs: ['en'],
        })),
      }),
    },
  });
  await assert.rejects(
    () => client.sharedAIConfig.listOptions({ kind: 'preset-voices' }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
});

test('sharedAIConfig rejects malformed custom VoiceAsset projections', async () => {
  const base = shell([]);
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    sharedAIConfig: {
      ...base.sharedAIConfig,
      listOptions: async () => ({
        kind: 'voice-assets', truncated: false,
        options: [{ voiceAssetId: ' voice-asset-1' }],
      }),
    },
  });
  await assert.rejects(
    () => client.sharedAIConfig.listOptions({ kind: 'voice-assets' }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
});

test('autonomy snapshot projects the exact CAS carrier', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  const snapshot = await client.autonomy.snapshot({ agentHandle: HANDLE });
  assert.deepEqual(snapshot, {
    enabled: true,
    config: { freeContactEnabled:false,quietHours:null,maxFreeContactsPerDay:3,
      dailyTokenBudget: 1000,
      maxBackgroundOutputTokens: 100,
      mode: 'low',
    },
    usedTokensInWindow: 12,
    windowStartedAt: { seconds: '1750000000', nanos: 0 },
    budgetExhausted: false,
    autonomyRevision: '7',
  });
  assert.deepEqual(calls, [['autonomy.snapshot', { agentHandle: HANDLE }]]);
});

test('manager snapshot carries only the handle and optional conversation anchor and projects safe bounded state', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  const snapshot = await client.manager.snapshot({
    agentHandle: HANDLE,
    conversationAnchorId: 'conversation-anchor-1',
  });
  assert.deepEqual(snapshot, MANAGER_PROJECTION);
  assert.deepEqual(calls, [['manager.snapshot', {
    agentHandle: HANDLE,
    conversationAnchorId: 'conversation-anchor-1',
  }]]);
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /promptHash|reservedReasoningTokens|generation|localAgentRef|ownerUserId|sourceHash|provider|storage/u,
  );
});

test('manager snapshot preserves optional omissions independently from required coverage', async () => {
  const base = shell([]);
  const projection = {
    ...MANAGER_PROJECTION,
    source: {
      ...MANAGER_PROJECTION.source,
      coverageSections: [{
        section: 'dependency_closure',
        state: 'complete',
        requiredCount: 1,
        resolvedCount: 1,
        omittedCount: 1,
      }],
    },
  } as const;
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    manager: { snapshot: async () => projection },
  });
  assert.deepEqual(
    (await client.manager.snapshot({ agentHandle: HANDLE })).source?.coverageSections,
    projection.source.coverageSections,
  );

  const invalid = createNimiLocalAppAgentConfigureClient({
    ...base,
    manager: { snapshot: async () => ({
      ...projection,
      source: {
        ...projection.source,
        coverageSections: [{
          ...projection.source.coverageSections[0],
          requiredCount: 2,
          resolvedCount: 1,
        }],
      },
    }) },
  });
  await assert.rejects(
    () => invalid.manager.snapshot({ agentHandle: HANDLE }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
});

test('manager snapshot rejects expanded input and over-bounded or private projections fail closed', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  await assert.rejects(
    () => client.manager.snapshot({ agentHandle: HANDLE, ownerUserId: 'forged' } as never),
    (error: unknown) => reasonCode(error)?.startsWith('SDK_LOCAL_APP_') === true,
  );

  const base = shell([]);
  for (const projection of [
    { ...MANAGER_PROJECTION, promptHash: 'forbidden' },
    {
      ...MANAGER_PROJECTION,
      context: { ...MANAGER_PROJECTION.context!, reservedReasoningTokens: '64' },
    },
    {
      ...MANAGER_PROJECTION,
      context: { ...MANAGER_PROJECTION.context!, lanes: [{ ...MANAGER_PROJECTION.context!.lanes[0]!, generation: '1' }] },
    },
    {
      ...MANAGER_PROJECTION,
      actionAvailability: {
        ...MANAGER_PROJECTION.actionAvailability,
        correctMemory: { state: 'available', reason: 'memory-disabled' },
      },
    },
    {
      ...MANAGER_PROJECTION,
      actionAvailability: Object.fromEntries(
        Object.entries(MANAGER_PROJECTION.actionAvailability).filter(([action]) => action !== 'forgetMemory'),
      ),
    },
  ]) {
    const malformed = createNimiLocalAppAgentConfigureClient({
      ...base,
      manager: { snapshot: async () => projection },
    });
    await assert.rejects(
      () => malformed.manager.snapshot({ agentHandle: HANDLE }),
      (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
    );
  }
  assert.deepEqual(calls, []);
});

test('Memory projection rejects forgotten record content while preserving forgotten outcome and count', async () => {
  const base = shell([]);
  const forgottenProjection = {
    ...MEMORY_PROJECTION,
    outcome: 'forgotten',
    items: [{
      memoryId: 'memory-forgotten',
      content: 'This content must not cross the SDK boundary.',
      epistemicStatus: 'explicit',
      lifecycle: 'forgotten',
      occurredAt: '2026-08-28T00:00:00.000Z',
      updatedAt: '2026-08-28T00:01:00.000Z',
      sourceExplanation: 'Forgotten owner record.',
    }],
    forgottenCount: 1,
  } as const;
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    memory: {
      ...base.memory,
      inspect: async () => forgottenProjection,
      forget: async () => ({
        outcome: 'forgotten' as const,
        affectedMemoryIds: ['memory-forgotten'],
        projection: { ...forgottenProjection, items: [] },
      }),
    },
  });

  await assert.rejects(
    () => client.memory.inspect({ agentHandle: HANDLE }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
  const result = await client.memory.forget({
    agentHandle: HANDLE,
    memoryIds: ['memory-forgotten'],
    confirmed: true,
  });
  assert.equal(result.outcome, 'forgotten');
  assert.equal(result.projection.forgottenCount, 1);
  assert.deepEqual(result.projection.items, []);
});

test('Memory inspect carries one bounded opaque page request and preserves the next-page seam', async () => {
  const calls: unknown[] = [];
  const base = shell(calls);
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    memory: {
      ...base.memory,
      inspect: async (input) => {
        calls.push(['paged-memory.inspect', input]);
        return { ...MEMORY_PROJECTION, nextPageToken: 'opaque-page-2' };
      },
    },
  });
  const page = await client.memory.inspect({
    agentHandle: HANDLE,
    limit: 25,
    pageToken: 'opaque-page-1',
  });
  assert.equal(page.nextPageToken, 'opaque-page-2');
  assert.deepEqual(calls, [['paged-memory.inspect', {
    agentHandle: HANDLE,
    limit: 25,
    pageToken: 'opaque-page-1',
  }]]);

  for (const input of [
    { agentHandle: HANDLE, limit: 0 },
    { agentHandle: HANDLE, limit: 101 },
    { agentHandle: HANDLE, pageToken: ' opaque-page' },
  ]) {
    await assert.rejects(
      () => client.memory.inspect(input),
      (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
    );
  }
  assert.equal(calls.length, 1);
});

test('manager preserves over-budget diagnostics without blocking model repair or accepting false readiness', async () => {
  const context = {
    ...MANAGER_PROJECTION.context,
    ready: false,
    state: 'context_capacity_exceeded',
    reasonCode: 'context_capacity_exceeded',
    inputBudgetTokens: '6400',
    usedTokens: '7833',
    requiredInputTokens: '7833',
    requiredContextWindowTokens: '9625',
  } as const;
  const clientFor = (value: typeof MANAGER_PROJECTION.context | typeof context | Record<string, unknown>) =>
    createNimiLocalAppAgentConfigureClient({
      ...shell([]),
      manager: { snapshot: async () => ({ ...MANAGER_PROJECTION, context: value }) },
    });
  const result = await clientFor(context).manager.snapshot({ agentHandle: HANDLE });
  assert.equal(result.context?.ready, false);
  assert.equal(result.context?.usedTokens, '7833');
  assert.equal(result.context?.inputBudgetTokens, '6400');
  assert.equal(result.actionAvailability.overwriteSharedAIConfig.state, 'available');
  for (const invalid of [
    { ...context, ready: true, state: 'ready', reasonCode: 'none' },
    { ...context, state: 'invalid', reasonCode: 'context_manifest_invalid' },
    { ...context, reasonCode: 'none' },
  ]) {
    await assert.rejects(
      () => clientFor(invalid).manager.snapshot({ agentHandle: HANDLE }),
      (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
    );
  }
});

test('Desktop Runtime transport uses the same canonical configure shell and strips generated enum/wrapper shape', async () => {
  const calls: unknown[] = [];
  const runtime = {
    async getLocalAppAgentManagerSnapshot(input: unknown) {
      calls.push(input);
      return {
        snapshot: { life: { activities: [], revision:'1',recent:[],future:[],waitReason:''},
          lifecycleStatus: AgentLifecycleStatus.ACTIVE,
          executionState: AgentExecutionState.CHAT_ACTIVE,
          statusText: 'Chatting',
          currentEmotion: 'focused',
          source: {
            ready: true,
            state: AgentLocalSourceContextState.READY,
            reasonCode: AgentContextProjectionReasonCode.NONE,
            capturedAt: { seconds: '1750000000', nanos: 0 },
            coverageSections: [{
              section: AgentLocalSourceCoverageSection.IDENTITY,
              state: AgentLocalSourceCoverageState.COMPLETE,
              requiredCount: 1,
              resolvedCount: 1,
              omittedCount: 0,
            }],
            lorebookReady: true,
            lorebookItemCount: 1,
            lorebookEstimatedTokens: '64',
          },
          context: {
            ready: true,
            state: AgentTurnContextState.READY,
            reasonCode: AgentContextProjectionReasonCode.NONE,
            lanes: [{
              laneId: AgentTurnContextLaneId.SOURCE_IDENTITY,
              state: AgentTurnContextLaneState.INCLUDED,
              includedItemCount: 1,
              omittedItemCount: 0,
              truncatedItemCount: 0,
              allocatedTokens: '64',
              usedTokens: '32',
            }],
            inputBudgetTokens: '1024',
            usedTokens: '32',
            requiredInputTokens: '32',
            requiredContextWindowTokens: '256',
            truncation: [{
              reason: AgentTurnContextTruncationReason.NONE,
              omittedItemCount: 0,
              truncatedItemCount: 0,
            }],
            transcriptTurnCount: 1,
            memoryItemCount: 0,
            mediaCount: 0,
            toolCount: 0,
            sourceAdapterStatus: AgentSourceCognitionStatus.READY,
            sourceSelectionStatus: AgentSourceCognitionStatus.READY,
            conversationSummaryStatus: AgentConversationSummaryStatus.ABSENT,
            privateRecallCount: 0,
          },
          actionAvailability: RUNTIME_MANAGER_ACTION_AVAILABILITY,
        },
      };
    },
  } as unknown as NimiLocalAppAgentConfigureRuntime;
  const client = createNimiLocalAppAgentConfigureClient(
    createNimiLocalAppAgentConfigureRuntimeShell(runtime),
  );
  const snapshot = await client.manager.snapshot({
    agentHandle: HANDLE,
    conversationAnchorId: 'anchor-1',
  });
  assert.deepEqual(calls, [{ agentHandle: HANDLE, conversationAnchorId: 'anchor-1' }]);
  assert.equal(snapshot.lifecycleStatus, 'active');
  assert.equal(snapshot.executionState, 'chat-active');
  assert.equal(snapshot.context?.lanes[0]?.laneId, 'source_identity');
  assert.doesNotMatch(JSON.stringify(snapshot), /promptHash|reservedReasoningTokens|generation|sourceHash/u);
});

test('Runtime presentation adapter projects selected Resource Pack and carries exact Apply/Clear bytes', async () => {
  const calls: Array<readonly [string, unknown]> = [];
  const runtime = {
    async getLocalAppAgentPresentationSnapshot(request: unknown) {
      calls.push(['snapshot', request]);
      return {
        projection: {
          defaultVoiceReference: '',
          presentationRevision: '4',
          avatarAutoplay: false,
          resourcePackSelection: {
            assetRef: 'pack_0123456789ab',
            targetId: 'zhiyu-experience-surface',
            targetVersion: 1,
          },
        },
      };
    },
    async *getAgentPresentationAsset(request: unknown) {
      calls.push(['read', request]);
      const bytes = Uint8Array.of(80, 75, 3, 4);
      yield { payload: { oneofKind: 'metadata', metadata: {
        assetRef: 'pack_0123456789ab', role: AgentPresentationAssetRole.RESOURCE_PACK,
        contentFormat: AgentPresentationFormat.UNSPECIFIED, fileName: 'technical-a.nimipack',
        mediaType: 'application/vnd.nimi.resource-pack+zip', byteLength: String(bytes.byteLength),
        sha256: createHash('sha256').update(bytes).digest('hex'),
      } } };
      yield { payload: { oneofKind: 'chunk', chunk: bytes } };
    },
    async commitLocalAppAgentPresentation(request: AsyncIterable<unknown>) {
      const frames = [];
      for await (const frame of request) frames.push(frame);
      calls.push(['commit', frames]);
      return {
        projection: {
          defaultVoiceReference: '',
          presentationRevision: '5',
          avatarAutoplay: false,
          resourcePackSelection: null,
        },
      };
    },
  } as unknown as NimiLocalAppAgentConfigureRuntime;
  const client = createNimiLocalAppAgentConfigureClient(createNimiLocalAppAgentConfigureRuntimeShell(runtime));

  const snapshot = await client.presentation.snapshot({ agentHandle: HANDLE });
  assert.deepEqual(snapshot.resourcePackSelection, {
    assetRef: 'pack_0123456789ab',
    targetId: 'zhiyu-experience-surface',
    targetVersion: 1,
  });
  const read = await client.presentation.readAsset({ agentHandle: HANDLE, assetRef: 'pack_0123456789ab' });
  assert.equal(read.role, 'resource-pack');
  assert.equal('contentFormat' in read, false);
  assert.deepEqual([...read.content], [80, 75, 3, 4]);

  const reviewedBytes = new Uint8Array([80, 75, 3, 4, 1]);
  await client.presentation.commit({
    agentHandle: HANDLE,
    expectedPresentationRevision: '4',
    intent: { selectImportedResourcePack: true },
    importedAssets: [{
      role: 'resource-pack',
      fileName: 'technical-a.nimipack',
      mediaType: 'application/vnd.nimi.resource-pack+zip',
      content: reviewedBytes,
      sha256: 'b'.repeat(64),
    }],
  });
  await client.presentation.commit({
    agentHandle: HANDLE,
    expectedPresentationRevision: '5',
    intent: { clearResourcePackSelection: true },
    importedAssets: [],
  });

  assert.deepEqual(calls[2]?.[1], [
    { payload: { oneofKind: 'metadata', metadata: { agentHandle: HANDLE, expectedPresentationRevision: '4',
      intent: { selectImportedResourcePack: true, clearResourcePackSelection: false },
      importedAssets: [{ role: AgentPresentationAssetRole.RESOURCE_PACK, fileName: 'technical-a.nimipack',
        mediaType: 'application/vnd.nimi.resource-pack+zip', sha256: 'b'.repeat(64), byteLength: '5' }],
    } } },
    { payload: { oneofKind: 'chunk', chunk: { assetIndex: 0, data: reviewedBytes } } },
  ]);
  assert.deepEqual(calls[3]?.[1], [{ payload: { oneofKind: 'metadata', metadata: {
    agentHandle: HANDLE, expectedPresentationRevision: '5', importedAssets: [],
    intent: { selectImportedResourcePack: false, clearResourcePackSelection: true },
  } } }]);
});

test('autonomy update enforces handle, revision, and intent shape before the carrier', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  const updated = await client.autonomy.update({
    agentHandle: HANDLE,
    expectedAutonomyRevision: '7',
    intent: {
      enabled: true,
      config: { freeContactEnabled:false,quietHours:null,maxFreeContactsPerDay:3, dailyTokenBudget: 1000, maxBackgroundOutputTokens: 100, mode: 'medium' },
    },
  });
  assert.equal(updated.autonomyRevision, '7');
  assert.deepEqual(calls, [['autonomy.update', {
    agentHandle: HANDLE,
    expectedAutonomyRevision: '7',
    intent: {
      enabled: true,
      config: { freeContactEnabled:false,quietHours:null,maxFreeContactsPerDay:3, dailyTokenBudget: 1000, maxBackgroundOutputTokens: 100, mode: 'medium' },
    },
  }]]);

  for (const [label, input] of [
    ['stale zero revision', {
      agentHandle: HANDLE, expectedAutonomyRevision: '0', intent: { enabled: true },
    }],
    ['leading zero revision', {
      agentHandle: HANDLE, expectedAutonomyRevision: '07', intent: { enabled: true },
    }],
    ['empty intent', {
      agentHandle: HANDLE, expectedAutonomyRevision: '1', intent: {},
    }],
    ['raw agent id', {
      agentHandle: 'raw-agent-id', expectedAutonomyRevision: '1', intent: { enabled: true },
    }],
    ['authority material', {
      agentHandle: HANDLE, expectedAutonomyRevision: '1', intent: { enabled: true }, sessionId: 'forged',
    }],
  ] as const) {
    await assert.rejects(
      () => client.autonomy.update(input as never),
      (error: unknown) => reasonCode(error)?.startsWith('SDK_LOCAL_APP_') === true,
      label,
    );
  }
  assert.deepEqual(calls.length, 1);
});

test('autonomy update rejects malformed projections fail-closed', async () => {
  const base = shell([]);
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    autonomy: {
      ...base.autonomy,
      snapshot: async () => ({ ...AUTONOMY_PROJECTION, autonomyRevision: 'not-a-revision' }),
    },
  });
  await assert.rejects(
    () => client.autonomy.snapshot({ agentHandle: HANDLE }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
});

test('presentation commit carries exact intent, imported assets, and the restore projection', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  const committed = await client.presentation.commit({
    agentHandle: HANDLE,
    expectedPresentationRevision: '0',
    intent: {
      contentFormat: 'vrm',
      avatarAssetRef: 'asset://avatar/current',
      expressionProfileRef: '',
      idlePreset: 'idle-soft',
      interactionPolicyRef: '',
      defaultVoiceReference: '',
      avatarAutoplay: true,
      backgroundAssetRef: '',
    },
    importedAssets: [{
      role: 'avatar',
      fileName: 'avatar.vrm',
      mediaType: 'model/gltf-binary',
      content: new Uint8Array([1, 2, 255]),
      sha256: 'abc123',
    }],
  });
  assert.equal(committed.presentationRevision, '3');
  assert.equal(committed.previousProfile, null);
  const commitCall = calls[0] as [string, { importedAssets: Array<{ content: Uint8Array }> }];
  assert.equal(commitCall[0], 'presentation.commit');
  assert.deepEqual([...commitCall[1].importedAssets[0]!.content], [1, 2, 255]);
});

test('presentation commit admits an asset-only background replacement without inventing an intent ref', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  await client.presentation.commit({
    agentHandle: HANDLE,
    expectedPresentationRevision: '2',
    intent: {},
    importedAssets: [{
      role: 'background',
      fileName: 'background.png',
      mediaType: 'image/png',
      content: new Uint8Array([1, 2, 3]),
      sha256: 'abc123',
    }],
  });
  assert.deepEqual(calls, [['presentation.commit', {
    agentHandle: HANDLE,
    expectedPresentationRevision: '2',
    intent: {},
    importedAssets: [{
      role: 'background',
      fileName: 'background.png',
      mediaType: 'image/png',
      content: new Uint8Array([1, 2, 3]),
      sha256: 'abc123',
    }],
  }]]);
});

test('presentation snapshot projects the previous profile restore carrier', async () => {
  const base = shell([]);
  const previous = {
    contentFormat: 'image',
    motionAssetRef: '', workRevision: '2',
    avatarAssetRef: 'asset://avatar/previous',
    expressionProfileRef: '',
    idlePreset: '',
    interactionPolicyRef: '',
    defaultVoiceReference: '',
    avatarAutoplay: false,
    backgroundAssetRef: '',
    revision: '2',
  };
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    presentation: {
      ...base.presentation,
      snapshot: async () => ({ ...PRESENTATION_PROJECTION, previousProfile: previous }),
    },
  });
  const snapshot = await client.presentation.snapshot({ agentHandle: HANDLE });
  assert.equal(snapshot.previousProfile?.contentFormat, 'image');
  assert.equal(snapshot.previousProfile?.revision, '2');
});

test('a restore point cannot offer a newer selection or include independent preferences', async () => {
  const base = shell([]);
  const previous = { ...PRESENTATION_PROJECTION.profile, revision: '2', workRevision: '1', avatarAutoplay: false };
  for (const patch of [{ revision: '3' }, { workRevision: '3' }, { avatarAutoplay: true },
    { backgroundAssetRef: 'image_other' }, { defaultVoiceReference: 'preset_voice_id:other' }]) {
    const client = createNimiLocalAppAgentConfigureClient({
      ...base,
      presentation: {
        ...base.presentation,
        snapshot: async () => ({ ...PRESENTATION_PROJECTION, previousProfile: { ...previous, ...patch } }),
      },
    });
    await assert.rejects(
      client.presentation.snapshot({ agentHandle: HANDLE }),
      (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
    );
  }
});

test('presentation snapshot rejects a malformed Resource Pack target projection', async () => {
  const base = shell([]);
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    presentation: {
      ...base.presentation,
      snapshot: async () => ({
        ...PRESENTATION_PROJECTION,
        resourcePackSelection: {
          assetRef: 'pack_0123456789ab',
          targetId: 'other-surface',
          targetVersion: 1,
        },
      }),
    },
  });
  await assert.rejects(
    () => client.presentation.snapshot({ agentHandle: HANDLE }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
});

test('presentation asset read carries only current handle and committed asset ref', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  const asset = await client.presentation.readAsset({
    agentHandle: HANDLE,
    assetRef: 'vrm_0123456789ab',
  });
  assert.deepEqual(calls, [['presentation.readAsset', {
    agentHandle: HANDLE,
    assetRef: 'vrm_0123456789ab',
  }]]);
  assert.equal(asset.role, 'avatar');
  assert.equal(asset.contentFormat, 'vrm');
  assert.deepEqual([...asset.content], [1, 2, 3]);
  assert.equal(Object.isFrozen(asset), true);
});

test('presentation asset read rejects the retired JSON byte array and non-byte views', async () => {
  for (const content of [[1, 2, 3], new Float64Array([1, 2, 3]), new DataView(new ArrayBuffer(3))]) {
    const base = shell([]);
    const client = createNimiLocalAppAgentConfigureClient({
      ...base,
      presentation: {
        ...base.presentation,
        readAsset: async () => ({
          assetRef: 'vrm_0123456789ab', role: 'avatar', contentFormat: 'vrm', fileName: 'avatar.vrm',
          mediaType: 'model/gltf-binary', content, sha256: 'a'.repeat(64),
        }),
      },
    });
    await assert.rejects(client.presentation.readAsset({ agentHandle: HANDLE, assetRef: 'vrm_0123456789ab' }));
  }
});

test('presentation voice-only patch preserves top-level voice and autoplay without an Avatar backend', async () => {
  const calls: unknown[] = [];
  const base = shell(calls);
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    presentation: {
      ...base.presentation,
      snapshot: async () => ({
        profile: null,
        previousProfile: null,
        defaultVoiceReference: '',
        avatarAutoplay: false,
        presentationRevision: '0',
        resourcePackSelection: null,
      }),
      commit: async (input) => {
        calls.push(['presentation.commit', input]);
        const voice = String(input.intent.defaultVoiceReference || '');
        const autoplay = Boolean(input.intent.avatarAutoplay);
        return {
          profile: {
            contentFormat: null,
            motionAssetRef: '', workRevision: '0',
            avatarAssetRef: '',
            expressionProfileRef: '',
            idlePreset: '',
            interactionPolicyRef: '',
            defaultVoiceReference: voice,
            avatarAutoplay: autoplay,
            backgroundAssetRef: '',
            revision: '1',
          },
          previousProfile: null,
          defaultVoiceReference: voice,
          avatarAutoplay: autoplay,
          presentationRevision: '1',
          resourcePackSelection: null,
        };
      },
    },
  });

  const committed = await client.presentation.commit({
    agentHandle: HANDLE,
    expectedPresentationRevision: '0',
    intent: { defaultVoiceReference: 'preset_voice_id:serena', avatarAutoplay: true },
    importedAssets: [],
  });
  assert.deepEqual(committed, {
    profile: {
      contentFormat: null,
      motionAssetRef: '', workRevision: '0',
      avatarAssetRef: '',
      expressionProfileRef: '',
      idlePreset: '',
      interactionPolicyRef: '',
      defaultVoiceReference: 'preset_voice_id:serena',
      avatarAutoplay: true,
      backgroundAssetRef: '',
      revision: '1',
    },
    previousProfile: null,
    defaultVoiceReference: 'preset_voice_id:serena',
    avatarAutoplay: true,
    presentationRevision: '1',
    resourcePackSelection: null,
  });
  assert.deepEqual(calls, [['presentation.commit', {
    agentHandle: HANDLE,
    expectedPresentationRevision: '0',
    intent: { defaultVoiceReference: 'preset_voice_id:serena', avatarAutoplay: true },
    importedAssets: [],
  }]]);
});

test('presentation commit rejects expanded intent and malformed assets before the carrier', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppAgentConfigureClient(shell(calls));
  const intent = {
    contentFormat: 'vrm',
    avatarAssetRef: '',
    expressionProfileRef: '',
    idlePreset: '',
    interactionPolicyRef: '',
    defaultVoiceReference: '',
    avatarAutoplay: false,
    backgroundAssetRef: '',
  };
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '1',
      intent: {},
      importedAssets: [],
    }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '1',
      intent: { ...intent, revision: '9' } as never,
      importedAssets: [],
    }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '1',
      intent,
      importedAssets: [{
        role: 'avatar',
        fileName: 'avatar.vrm',
        mediaType: 'model/gltf-binary',
        content: new Uint8Array(0),
        sha256: 'abc123',
      }],
    }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  const packMaterial = {
    role: 'resource-pack' as const,
    fileName: 'technical-a.nimipack',
    mediaType: 'application/vnd.nimi.resource-pack+zip' as const,
    content: new Uint8Array([80, 75, 3, 4]),
    sha256: 'a'.repeat(64),
  };
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '1',
      intent: { selectImportedResourcePack: true, avatarAutoplay: true } as never,
      importedAssets: [packMaterial],
    }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '1',
      intent: { clearResourcePackSelection: true },
      importedAssets: [packMaterial],
    }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '1',
      intent: { selectImportedResourcePack: true },
      importedAssets: [{ ...packMaterial, role: 'script' } as never],
    }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '1',
      intent: { selectImportedResourcePack: true },
      importedAssets: [{ ...packMaterial, mediaType: 'application/zip' } as never],
    }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '01',
      intent: { selectImportedResourcePack: true },
      importedAssets: [packMaterial],
    }),
    (error: unknown) => reasonCode(error) === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  assert.deepEqual(calls, []);
});

test('presentation stale CAS failure is preserved without blind replay', async () => {
  const calls: unknown[] = [];
  const base = shell([]);
  const stale = Object.assign(new Error('stale presentation revision'), {
    reasonCode: 'AGENT_PRESENTATION_REVISION_CONFLICT',
  });
  const client = createNimiLocalAppAgentConfigureClient({
    ...base,
    presentation: {
      ...base.presentation,
      commit: async (input) => {
        calls.push(input);
        throw stale;
      },
    },
  });
  await assert.rejects(
    () => client.presentation.commit({
      agentHandle: HANDLE,
      expectedPresentationRevision: '4',
      intent: { clearResourcePackSelection: true },
      importedAssets: [],
    }),
    (error: unknown) => error === stale,
  );
  assert.equal(calls.length, 1);
});

test('cloud preset selection requires a precise reviewed revision and a matching closed response', async () => {
  const base = shell([]);
  const reference = 'preset_voice_id:station';
  const target = { provider: 'vendor', wireDialect: 'vendor.tts', modelId: 'speech-a' };
  const pinned = { ...PRESENTATION_PROJECTION, defaultVoiceReference: reference,
    profile: { ...PRESENTATION_PROJECTION.profile, defaultVoiceReference: reference, presetVoiceTarget: target } };
  const received: unknown[] = [];
  let response: unknown = pinned;
  const { presentation } = createNimiLocalAppAgentConfigureClient({ ...base, presentation: {
    ...base.presentation, commit: async payload => { received.push(payload.intent); return response; },
    snapshot: async () => response,
  } });
  const intent = { defaultVoiceReference: reference, expectedPresetConfigRevision: '4' };
  const request = { agentHandle: HANDLE, expectedPresentationRevision: '2', importedAssets: [], intent };
  for (const bad of [
    { expectedPresetConfigRevision: '4' }, { ...intent, expectedPresetConfigRevision: '0' },
    { ...intent, expectedPresetConfigRevision: '04' }, { ...intent, expectedPresetConfigRevision: '18446744073709551616' },
    { ...intent, defaultVoiceReference: 'voice_asset_id:vendor' }, { ...intent, defaultVoiceReference: 'preset_voice_id:' },
    { ...intent, presetVoiceTarget: target },
  ]) await assert.rejects(presentation.commit({ ...request, intent: bad }));
  assert.deepEqual(received, []);
  const result = await presentation.commit(request);
  assert.deepEqual(received, [intent]);
  assert.deepEqual(result.profile?.presetVoiceTarget, target);
  for (const invalid of [null, { ...target, modelId: '' }, { ...target, connectorRef: 'never' }, { ...target, provider: ' vendor' }]) {
    response = { ...pinned, profile: { ...pinned.profile, presetVoiceTarget: invalid } };
    await assert.rejects(presentation.snapshot({ agentHandle: HANDLE }));
  }
  response = { ...pinned, profile: { ...PRESENTATION_PROJECTION.profile, defaultVoiceReference: reference } };
  await assert.rejects(presentation.commit(request), /preset target/);
  response = { ...pinned, defaultVoiceReference: 'preset_voice_id:different' };
  await assert.rejects(presentation.snapshot({ agentHandle: HANDLE }));
});

test('Runtime carrier sends the reviewed preset revision and reads only the server-bound model', async () => {
  const frames: unknown[] = [];
  const presetVoiceTarget = { provider: 'vendor', wireDialect: 'vendor.tts', modelId: 'speech' };
  const defaultVoiceReference = 'preset_voice_id:station';
  const projection = { ...PRESENTATION_PROJECTION, defaultVoiceReference, avatarAutoplay: false,
    profile: { ...PRESENTATION_PROJECTION.profile, contentFormat: AgentPresentationFormat.VRM,
      defaultVoiceReference, avatarAutoplay: false, presetVoiceTarget } };
  const runtime = {
    async getLocalAppAgentPresentationSnapshot() { return { projection }; },
    async commitLocalAppAgentPresentation(request: AsyncIterable<unknown>) {
      for await (const frame of request) frames.push(frame);
      return { projection };
    },
  } as unknown as NimiLocalAppAgentConfigureRuntime;
  const { presentation } = createNimiLocalAppAgentConfigureClient(createNimiLocalAppAgentConfigureRuntimeShell(runtime));
  const intent = { defaultVoiceReference, expectedPresetConfigRevision: '91' };
  const result = await presentation.commit({
    agentHandle: HANDLE, expectedPresentationRevision: '2', intent, importedAssets: [],
  });
  assert.deepEqual(frames, [{ payload: { oneofKind: 'metadata', metadata: {
    agentHandle: HANDLE, expectedPresentationRevision: '2', importedAssets: [],
    intent: { patch: intent, selectImportedResourcePack: false, clearResourcePackSelection: false },
  } } }]);
  assert.deepEqual(result.profile?.presetVoiceTarget, presetVoiceTarget);
  assert.deepEqual(await presentation.snapshot({ agentHandle: HANDLE }), result);
  assert.equal(result.avatarAutoplay, false);
});
