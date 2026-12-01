import assert from 'node:assert/strict';
import test from 'node:test';
import { createNimiLocalAppAIConfigClient } from './local-app-runtime-platform-ai-config.js';
import { assertSafeProjection } from './local-app-runtime-platform-validation.js';

test('protected AIConfig retains exact reference inputs and rejects malformed metadata', async () => {
  const referenceAudioInput = { supportsBytes: false, supportsUri: true, textMode: 'unsupported', mimeTypes: ['audio/wav'] };
  const target = { connectorRef: 'connector', label: 'Voice', capabilityContract: 'voice.create',
    implementation: { implementationId: 'cloud.voice', driverId: 'voice', driverDialect: 'media-v1' },
    providerModelTarget: { providerModelId: 'voice' }, supportedFeatures: ['input.audio'], state: 'ready', reasons: [], referenceAudioInput };
  let result: unknown = { kind: 'cloud-targets', options: [target], truncated: false };
  const client = createNimiLocalAppAIConfigClient({ get: async () => ({}), overwrite: async () => ({}), listOptions: async () => structuredClone(result) });
  const query = { kind: 'cloud-targets' as const, capabilityContract: 'voice.create', connectorRef: 'connector' };
  const projected = await client.listOptions(query);
  assert.equal(projected.kind, 'cloud-targets');
  if (projected.kind === 'cloud-targets') assert.deepEqual(projected.options[0]?.referenceAudioInput, referenceAudioInput);
  for (const malformed of [{ ...referenceAudioInput, textMode: 'guess' }, { ...referenceAudioInput, endpoint: 'private' }, { ...referenceAudioInput, supportsUri: false }, { ...referenceAudioInput, mimeTypes: Array(17).fill('audio/wav') }]) {
    result = { kind: 'cloud-targets', options: [{ ...target, referenceAudioInput: malformed }], truncated: false };
    await assert.rejects(client.listOptions(query));
  }
  const { referenceAudioInput: _input, ...unknownTarget } = target;
  result = { kind: 'cloud-targets', options: [unknownTarget], truncated: false };
  const unknown = await client.listOptions(query);
  if (unknown.kind === 'cloud-targets') assert.equal(unknown.options[0]?.referenceAudioInput, undefined);
});

test('protected AIConfig accepts bounded music generation profiles without admitting authority generations', async () => {
  const profile = { lyricsMode: 'required', scoreMode: 'unsupported', scoreFormats: [], scoreConditioning: [],
    supportsSeed: true, supportsInstrumental: false, supportsGeneratedScore: false, supportsAudioReference: false,
    maxDurationSeconds: 180, defaultDurationSeconds: 20, maxPromptBytes: 32768, maxLyricsBytes: 32768, maxScoreBytes: 0, maxAudioReferenceBytes: 0, videoReferenceMode: 'unsupported', maxVideoReferenceBytes: 0 };
  const resource = { loadoutRef: 'music-resource', label: 'Music', capabilityContract: 'music.generate',
    implementation: { implementationId: 'local.music', driverId: 'driver', driverDialect: 'v1' },
    implementationSupportedFeatures: [], configuredFeatures: [], textBehaviors: [], state: 'ready', reasons: [],
    musicInput: { generation: [profile] } };
  let options: unknown = { kind: 'local-loadouts', options: [resource], truncated: false };
  const client = createNimiLocalAppAIConfigClient({ get: async () => ({}), overwrite: async () => ({}), listOptions: async () => structuredClone(options) });
  const query = { kind: 'local-loadouts' as const, capabilityContract: 'music.generate' };
  const projected = await client.listOptions(query);
  assert.equal(projected.kind, 'local-loadouts');
  if (projected.kind === 'local-loadouts') {
    assert.deepEqual(projected.options[0]?.musicInput, resource.musicInput);
    assert.equal(Object.isFrozen(projected.options[0]?.musicInput), true);
  }
  assert.throws(() => assertSafeProjection({ generation: 1 }));
  assert.throws(() => assertSafeProjection({ musicInput: { generation: 1 } }));
  options = { kind: 'local-loadouts', options: [{ ...resource, musicInput: { generation: [{ ...profile, accountId: 'hidden' }] } }], truncated: false };
  await assert.rejects(client.listOptions(query));
  // Sparse generation array, sparse token list, and explicit undefined optional sections must fail closed.
  const sparseGeneration = new Array(1);
  const directClient = createNimiLocalAppAIConfigClient({
    get: async () => ({}),
    overwrite: async () => ({}),
    listOptions: async () => options,
  });
  options = { kind: 'local-loadouts', options: [{ ...resource, musicInput: { generation: sparseGeneration } }], truncated: false };
  await assert.rejects(directClient.listOptions(query));
  const sparseTokens = new Array(1);
  options = {
    kind: 'local-loadouts',
    options: [{ ...resource, musicInput: { generation: [{ ...profile, scoreMode: 'required', scoreFormats: sparseTokens, scoreConditioning: ['melody-only'], maxScoreBytes: 1024 }] } }],
    truncated: false,
  };
  await assert.rejects(directClient.listOptions(query));
  options = { kind: 'local-loadouts', options: [{ ...resource, musicInput: { generation: [profile], transcription: undefined } }], truncated: false };
  await assert.rejects(directClient.listOptions(query));
});

test('protected AIConfig retains exact Cloud target textBehaviors for text.generate and rejects malformed or non-text entries', async () => {
  const toolUse = {
    supportedToolSpecKinds: ['function'],
    supportedToolChoiceModes: ['auto', 'none', 'required', 'tool'],
    supportsSingleCall: true,
    supportsMultipleCalls: true,
    supportsParallelCalls: true,
    supportsSync: true,
    supportsStream: true,
    supportsToolOnlyResponse: true,
    supportsToolResultRoundTrip: true,
    supportsMixedTextAndToolCalls: true,
  };
  const textBehaviors = [
    { kind: 'tool-use', implementationSupported: true, configurationState: 'configured', reasons: [], implementationToolUse: structuredClone(toolUse), configuredToolUse: structuredClone(toolUse) },
    { kind: 'reasoning', implementationSupported: true, configurationState: 'configured', reasons: [] },
    { kind: 'structured-output', implementationSupported: false, configurationState: 'unavailable', reasons: ['TEXT_BEHAVIOR_UNAVAILABLE'] },
  ];
  const target = {
    connectorRef: 'connector-ds',
    label: 'deepseek-v4-flash',
    capabilityContract: 'text.generate',
    implementation: { implementationId: 'deepseek', driverId: 'nimillm', driverDialect: 'deepseek' },
    providerModelTarget: { provider: 'deepseek', providerModelId: 'deepseek-v4-flash', remoteModelCatalogId: 'cat-1' },
    supportedFeatures: [],
    state: 'ready',
    reasons: [],
    textBehaviors,
  };
  let result: unknown = { kind: 'cloud-targets', options: [target], truncated: false };
  const client = createNimiLocalAppAIConfigClient({ get: async () => ({}), overwrite: async () => ({}), listOptions: async () => structuredClone(result) });
  const query = { kind: 'cloud-targets' as const, capabilityContract: 'text.generate', connectorRef: 'connector-ds' };
  const projected = await client.listOptions(query);
  assert.equal(projected.kind, 'cloud-targets');
  if (projected.kind === 'cloud-targets') assert.deepEqual(projected.options[0]?.textBehaviors, textBehaviors);

  // Reject textBehaviors on non-text.generate capability.
  result = { kind: 'cloud-targets', options: [{ ...target, capabilityContract: 'audio.transcribe' }], truncated: false };
  await assert.rejects(client.listOptions({ kind: 'cloud-targets', capabilityContract: 'audio.transcribe', connectorRef: 'connector-ds' }));

  // Reject malformed textBehaviors entry.
  result = { kind: 'cloud-targets', options: [{ ...target, textBehaviors: [{ kind: 'bogus', implementationSupported: true, configurationState: 'configured', reasons: [] }] }], truncated: false };
  await assert.rejects(client.listOptions(query));
});
