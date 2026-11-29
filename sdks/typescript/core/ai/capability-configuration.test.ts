import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createNimiAppAIConfigClient,
  createNimiAppAIConfigOwner,
  createNimiLocalAppAIConfigRuntimeClient,
} from './capability-configuration';
import {
  AIConfigEffectiveState,
  GetAppAIConfigResponse,
  ListAppAIConfigOptionsResponse,
} from '../../core-generated/runtime-protobuf/runtime/v1/capability_configuration';
import {
  ExternalExecutorAdapterKind,
  ExternalExecutorLocality,
} from '../../core-generated/runtime-protobuf/runtime/v1/external_executor';
import { createNimiExternalAIConfigCapabilityIntent } from './config-profile';

test('formal Local App AIConfig derives owner without a caller selector', async () => {
	const requests: unknown[] = [];
	const owner = createNimiAppAIConfigOwner('app.formal');
	const client = createNimiLocalAppAIConfigRuntimeClient({
		appId: 'app.formal',
		runtime: {
			async getAppAIConfig(request) {
				requests.push(request);
				return { config: { owner, capabilities: [] }, revision: '0', effectiveSelections: [] };
			},
			async overwriteAppAIConfig(request) {
				requests.push(request);
				return { config: { ...request.config, owner }, revision: '1', committed: true, reasonCode: 0 };
			},
			async listAppAIConfigOptions(request) {
				requests.push(request);
				return { result: { oneofKind: 'presetVoices', presetVoices: { options: [] } }, truncated: false };
			},
		},
	});

	await client.get();
	await client.overwrite({ expectedRevision: '0', capabilities: [] });
	await client.listOptions({ kind: 'preset-voices' });

	assert.deepEqual(requests[0], {});
	assert.deepEqual(requests[1], {
		config: { capabilities: [] },
		expectedRevision: '0',
	});
	assert.deepEqual(requests[2], {
		query: { oneofKind: 'presetVoices', presetVoices: {} },
	});
});

test('App AIConfig client uses exact whole-object owner intent', async () => {
  const requests: unknown[] = [];
  const client = createNimiAppAIConfigClient({
    appId: 'app.example',
    runtime: {
      async getAppAIConfig(request) {
        requests.push(request);
        return { config: { owner: request.owner, capabilities: [] }, revision: '0', effectiveSelections: [] };
      },
      async overwriteAppAIConfig(request, options) {
        requests.push({ request, options });
        return { config: request.config, revision: '1', committed: true, reasonCode: 0 };
      },
      async listAppAIConfigOptions() { return { result: { oneofKind: undefined }, truncated: false }; },
    },
  });

  await client.get();
  const stored = await client.overwrite({ expectedRevision: '0', capabilities: [{
    capabilityContract: 'text.generate', requiredFeatures: [],
    route: { oneofKind: 'local', local: {} },
  }] });

  assert.deepEqual(client.owner, createNimiAppAIConfigOwner('app.example'));
  assert.equal(stored.outcome, 'committed');
  if (stored.outcome !== 'committed') assert.fail('expected commit');
  assert.equal(stored.config.owner?.owner.oneofKind, 'app');
  assert.equal(stored.config.capabilities.length, 1);
  assert.equal(requests.length, 2);
  const overwrite = requests[1] as {
    request: { config?: { capabilities: unknown[] } };
    options: { metadata?: Record<string, string> };
  };
  assert.equal(overwrite.request.config?.capabilities.length, 1);
  assert.ok(overwrite.options.metadata?.['x-nimi-idempotency-key']);
});

test('App AIConfig client projects bounded preset voices through the existing options operation', async () => {
  const requests: unknown[] = [];
  const runtime = {
    async getAppAIConfig() {
      return { config: undefined, revision: '0', effectiveSelections: [] };
    },
    async overwriteAppAIConfig() {
      return { config: undefined, revision: '0', committed: false, reasonCode: 0 } as never;
    },
    async listAppAIConfigOptions(request: unknown) {
      requests.push(request);
      return {
        result: {
          oneofKind: 'presetVoices' as const,
          presetVoices: {
            options: [{
              voiceId: 'serena', name: 'Serena', supportedLangs: ['en', 'zh'],
              provider: 'must-not-project', modelId: 'must-not-project',
            } as never],
          },
        },
        truncated: false,
      };
    },
  };
  const client = createNimiAppAIConfigClient({ appId: 'app.voice', runtime });

  const result = await client.listOptions({ kind: 'preset-voices' });

  assert.deepEqual(result, {
    kind: 'preset-voices',
    options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['en', 'zh'] }],
    truncated: false,
  });
  assert.equal(Object.isFrozen(result.options[0]), true);
  assert.deepEqual(requests, [{
    query: { oneofKind: 'presetVoices', presetVoices: {} },
    owner: createNimiAppAIConfigOwner('app.voice'),
  }]);

  const oversized = createNimiAppAIConfigClient({
    appId: 'app.voice',
    runtime: {
      ...runtime,
      async listAppAIConfigOptions() {
        return {
          result: {
            oneofKind: 'presetVoices' as const,
            presetVoices: {
              options: Array.from({ length: 101 }, (_, index) => ({
                voiceId: `voice-${index}`, name: `Voice ${index}`, supportedLangs: [],
              })),
            },
          },
          truncated: true,
        };
      },
    },
  });
  await assert.rejects(() => oversized.listOptions({ kind: 'preset-voices' }), /exceed the row bound/u);
});

test('App AIConfig client rejects mismatched Runtime owner projection', async () => {
  const client = createNimiAppAIConfigClient({
    appId: 'app.example',
    runtime: {
      async getAppAIConfig() {
        return {
          config: {
            owner: createNimiAppAIConfigOwner('app.other'),
            capabilities: [],
          }, revision: '1', effectiveSelections: [],
        };
      },
      async overwriteAppAIConfig(request) {
        return { config: request.config, revision: '1', committed: true, reasonCode: 0 };
      },
      async listAppAIConfigOptions() { return { result: { oneofKind: undefined }, truncated: false }; },
    },
  });

  await assert.rejects(() => client.get(), /mismatched App AIConfig owner/u);
});

test('App AIConfig client rejects retired Local loadout references before transport', async () => {
  let overwriteCalls = 0;
  const client = createNimiAppAIConfigClient({
    appId: 'app.example',
    runtime: {
      async getAppAIConfig(request) {
        return { config: { owner: request.owner, capabilities: [] }, revision: '0', effectiveSelections: [] };
      },
      async overwriteAppAIConfig(request) {
        overwriteCalls += 1;
        return { config: request.config, revision: '1', committed: true, reasonCode: 0 };
      },
      async listAppAIConfigOptions() { return { result: { oneofKind: undefined }, truncated: false }; },
    },
  });

  await assert.rejects(
    () => client.overwrite({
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

test('App AIConfig client projects music input decoded from the Runtime wire', async () => {
  const owner = createNimiAppAIConfigOwner('app.music');
  const local = {
    loadoutRef: 'loadout.music', label: 'Music', capabilityContract: 'music.generate',
    implementation: { implementationId: 'local.music.generate', driverId: 'driver.music', driverDialect: 'music/v1' },
    state: AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY,
    musicInput: { generation: [{
      lyricsMode: 'required', scoreMode: 'unsupported', supportsSeed: true, videoReferenceMode:'unsupported',
      maxDurationSeconds: 180, defaultDurationSeconds: 20, maxPromptBytes: 32768, maxLyricsBytes: 32768,
    }] },
  };
  // Round-trip through the wire so every nested row carries the protobuf
  // runtime's own prototype, exactly as the transport delivers it.
  const decodedGet = GetAppAIConfigResponse.fromBinary(GetAppAIConfigResponse.toBinary(GetAppAIConfigResponse.create({
    config: { owner, capabilities: [] }, revision: '1',
    effectiveSelections: [{
      capabilityContract: 'music.generate', state: AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY,
      resource: { oneofKind: 'local', local },
    }],
  })));
  const decodedOptions = ListAppAIConfigOptionsResponse.fromBinary(ListAppAIConfigOptionsResponse.toBinary(
    ListAppAIConfigOptionsResponse.create({ result: { oneofKind: 'localLoadouts', localLoadouts: { options: [local] } } }),
  ));
  const client = createNimiAppAIConfigClient({
    appId: 'app.music',
    runtime: {
      async getAppAIConfig() { return decodedGet; },
      async overwriteAppAIConfig() { return { config: undefined, revision: '1', committed: false, reasonCode: 0 } as never; },
      async listAppAIConfigOptions() { return decodedOptions; },
    },
  });

  const snapshot = await client.get();
  const selected = snapshot.effectiveSelections[0]?.resource;
  assert.equal(selected?.oneofKind, 'local');
  if (selected?.oneofKind !== 'local') assert.fail('expected a Local selection');
  assert.equal(selected.local.musicInput?.generation[0]?.maxDurationSeconds, 180);
  const options = await client.listOptions({ kind: 'local-loadouts', capabilityContract: 'music.generate' });
  if (options.kind !== 'local-loadouts') assert.fail('expected Local options');
  assert.equal(options.options[0]?.musicInput?.generation[0]?.lyricsMode, 'required');
});


test('text replay format crosses real protobuf serialization and remains fail-closed', async () => {
  const owner = createNimiAppAIConfigOwner('app.text');
  let version = 1;
  let mode = 2;
  const client = createNimiAppAIConfigClient({ appId: 'app.text', runtime: {
    async getAppAIConfig() { return GetAppAIConfigResponse.fromBinary(GetAppAIConfigResponse.toBinary(GetAppAIConfigResponse.create({ config: { owner, capabilities: [] }, revision: '1', effectiveSelections: [{ capabilityContract: 'text.generate', state: AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY, textReplay: { acceptedCarriers: [{ kind: 'example.encrypted', version, executionModes: [mode] }] } }] }))); },
    async overwriteAppAIConfig() { throw new Error('unused'); },
    async listAppAIConfigOptions() { throw new Error('unused'); },
  } });
  assert.deepEqual((await client.get()).effectiveSelections[0].textReplay, { acceptedCarriers: [{ kind: 'example.encrypted', version: 1, executionModes: ['stream'] }] });
  version = 0;
  await assert.rejects(() => client.get(), /format is invalid/u);
  version = 1; mode = 3;
  await assert.rejects(() => client.get(), /format is invalid/u);
});


test('effective text context capacity preserves unknown and rejects invalid wire values', async () => {
  let window: string | undefined;
  let state = AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY;
  const client = createNimiAppAIConfigClient({ appId: 'app.capacity', runtime: {
    async getAppAIConfig() {
      const reply = GetAppAIConfigResponse.create({ revision: '1', effectiveSelections: [{
        capabilityContract: 'text.generate', state, ...(window === undefined ? {} : { contextWindowTokens: window }),
        resource: { oneofKind: 'local', local: { loadoutRef: 'test-loadout', label: 'Test', capabilityContract: 'text.generate', state,
          implementation: { implementationId: 'test', driverId: 'test', driverDialect: 'test' } } },
      }] });
      return GetAppAIConfigResponse.fromBinary(GetAppAIConfigResponse.toBinary(reply));
    },
    async overwriteAppAIConfig() { throw new Error('unused'); },
    async listAppAIConfigOptions() { throw new Error('unused'); },
  } });
  assert.equal((await client.get()).effectiveSelections[0].contextWindowTokens, undefined);
  window = '32768';
  assert.equal((await client.get()).effectiveSelections[0].contextWindowTokens, 32768);
  state = AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_BLOCKED;
  await assert.rejects(() => client.get(), /capacity is invalid/u);
  state = AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY;
  for (window of ['0', '9007199254740992']) await assert.rejects(() => client.get(), /capacity is invalid/u);
});

test('App AIConfig client supports External route round-trip, options, effective selection, and fail-closed validation', async () => {
  const owner = createNimiAppAIConfigOwner('app.external');
  const requests: unknown[] = [];
  const externalIntent = createNimiExternalAIConfigCapabilityIntent({
    capabilityContract: 'image.generate',
    executorRef: 'exec-comfy-local',
    targetRef: 'target-sdxl',
    requiredFeatures: ['input.image'],
  });
  const executorProto = {
    executorRef: 'exec-comfy-local',
    displayName: 'Local ComfyUI',
    adapterKind: ExternalExecutorAdapterKind.COMFYUI_SERVER,
    locality: ExternalExecutorLocality.SAME_HOST,
    state: AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY,
    reasons: [],
  };
  const targetProto = {
    executorRef: 'exec-comfy-local',
    targetRef: 'target-sdxl',
    displayName: 'SDXL Base Workflow',
    capabilityContract: 'image.generate',
    adapterKind: ExternalExecutorAdapterKind.COMFYUI_SERVER,
    locality: ExternalExecutorLocality.SAME_HOST,
    supportedFeatures: ['input.image'],
    state: AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY,
    reasons: [],
    contentSha256: 'a'.repeat(64),
    modelName: '',
    textBehaviors: [],
  };
  const decodedGet = GetAppAIConfigResponse.fromBinary(GetAppAIConfigResponse.toBinary(GetAppAIConfigResponse.create({
    config: { owner, capabilities: [externalIntent] },
    revision: '2',
    effectiveSelections: [{
      capabilityContract: 'image.generate',
      state: AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY,
      resource: {
        oneofKind: 'external',
        external: {
          executor: executorProto,
          target: targetProto,
        },
      },
      reasons: [],
    }],
  })));
  const decodedExecutors = ListAppAIConfigOptionsResponse.fromBinary(ListAppAIConfigOptionsResponse.toBinary(
    ListAppAIConfigOptionsResponse.create({
      result: { oneofKind: 'externalExecutors', externalExecutors: { options: [executorProto] } },
      truncated: false,
    }),
  ));
  const decodedTargets = ListAppAIConfigOptionsResponse.fromBinary(ListAppAIConfigOptionsResponse.toBinary(
    ListAppAIConfigOptionsResponse.create({
      result: { oneofKind: 'externalTargets', externalTargets: { options: [targetProto] } },
      truncated: false,
    }),
  ));

  const client = createNimiAppAIConfigClient({
    appId: 'app.external',
    runtime: {
      async getAppAIConfig() { return decodedGet; },
      async overwriteAppAIConfig(request) {
        requests.push(request);
        return { config: request.config, revision: '3', committed: true, reasonCode: 0 };
      },
      async listAppAIConfigOptions(request) {
        requests.push(request);
        if (request.query.oneofKind === 'externalExecutors') return decodedExecutors;
        if (request.query.oneofKind === 'externalTargets') return decodedTargets;
        return { result: { oneofKind: undefined }, truncated: false };
      },
    },
  });

  const snapshot = await client.get();
  assert.equal(snapshot.config?.capabilities[0]?.route.oneofKind, 'external');
  if (snapshot.config?.capabilities[0]?.route.oneofKind !== 'external') assert.fail('expected external route');
  assert.deepEqual(snapshot.config.capabilities[0].route.external, {
    executorRef: 'exec-comfy-local',
    targetRef: 'target-sdxl',
  });
  const selection = snapshot.effectiveSelections[0];
  assert.equal(selection?.resource?.oneofKind, 'external');
  if (selection?.resource?.oneofKind !== 'external') assert.fail('expected external resource');
  assert.deepEqual(selection.resource.external.executor, {
    executorRef: 'exec-comfy-local',
    displayName: 'Local ComfyUI',
    adapterKind: 'comfyui_server',
    locality: 'same_host',
    state: 'ready',
    reasons: [],
  });
  assert.deepEqual(selection.resource.external.target, {
    executorRef: 'exec-comfy-local',
    targetRef: 'target-sdxl',
    displayName: 'SDXL Base Workflow',
    capabilityContract: 'image.generate',
    adapterKind: 'comfyui_server',
    locality: 'same_host',
    supportedFeatures: ['input.image'],
    state: 'ready',
    reasons: [],
    contentSha256: 'a'.repeat(64),
  });
  assert.equal('baseUrl' in selection.resource.external.executor, false);
  assert.equal('apiPromptJson' in selection.resource.external.target, false);

  const executors = await client.listOptions({ kind: 'external-executors', capabilityContract: 'image.generate' });
  assert.equal(executors.kind, 'external-executors');
  if (executors.kind !== 'external-executors') assert.fail('expected external-executors');
  assert.equal(executors.options[0]?.adapterKind, 'comfyui_server');
  assert.equal(executors.options[0]?.locality, 'same_host');

  const targets = await client.listOptions({
    kind: 'external-targets',
    capabilityContract: 'image.generate',
    executorRef: 'exec-comfy-local',
  });
  assert.equal(targets.kind, 'external-targets');
  if (targets.kind !== 'external-targets') assert.fail('expected external-targets');
  assert.equal(targets.options[0]?.targetRef, 'target-sdxl');

  const saved = await client.overwrite({ expectedRevision: '2', capabilities: [externalIntent] });
  assert.equal(saved.outcome, 'committed');

  await assert.rejects(
    () => client.overwrite({
      expectedRevision: '2',
      capabilities: [{
        capabilityContract: 'image.generate',
        requiredFeatures: [],
        route: {
          oneofKind: 'external',
          external: { executorRef: 'exec-comfy-local', targetRef: 'target-sdxl', targetRevision: '1' },
        },
      } as never],
    }),
    /must contain only executorRef and targetRef/u,
  );
});
