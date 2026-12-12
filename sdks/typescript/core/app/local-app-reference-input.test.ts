import assert from 'node:assert/strict';
import test from 'node:test';
import { createNimiLocalAppAIConfigClient } from './local-app-runtime-platform-ai-config.js';
import { assertSafeProjection } from './local-app-runtime-platform-validation.js';

test('protected AIConfig retains exact CloudModelTarget and CapabilityProfile inputRoles while rejecting malformed metadata', async () => {
  const capabilityProfile = {
    wireDialect: 'dashscope.voice',
    inputRoles: [{
      role: 'reference' as const,
      mediaKind: 'audio' as const,
      minItems: 1,
      maxItems: 1,
      acceptedMimeTypes: ['audio/wav'],
      carrierMode: 'https_url_only' as const,
    }],
    silentIgnoreFields: [],
  };
  const target = {
    connectorRef: 'connector',
    label: 'Voice',
    capabilityContract: 'voice.create',
    target: { provider: 'dashscope', modelId: 'voice-v1', wireDialect: 'dashscope.voice', targetSource: 'catalog' as const },
    supportedFeatures: ['input.audio'],
    state: 'ready',
    reasons: [],
    capabilityProfile,
  };
  let result: unknown = { kind: 'cloud-targets', options: [target], truncated: false };
  const client = createNimiLocalAppAIConfigClient({ get: async () => ({}), overwrite: async () => ({}), listOptions: async () => structuredClone(result) });
  const query = { kind: 'cloud-targets' as const, capabilityContract: 'voice.create', connectorRef: 'connector' };
  const projected = await client.listOptions(query);
  assert.equal(projected.kind, 'cloud-targets');
  if (projected.kind === 'cloud-targets') {
    assert.deepEqual(projected.options[0]?.capabilityProfile, capabilityProfile);
    assert.equal(Object.hasOwn(projected.options[0]!, 'verificationState'), false);
    assert.equal(projected.options[0]?.capabilityProfile?.contextWindowTokens, undefined);
  }
  result = { kind: 'cloud-targets', options: [{ ...target, verificationState: 'verified' }], truncated: false };
  await assert.rejects(client.listOptions(query));

  for (const malformed of [
    { ...capabilityProfile, inputRoles: [{ role: 'bogus', mediaKind: 'audio', minItems: 0, acceptedMimeTypes: [], carrierMode: 'artifact_only' }] },
    { ...capabilityProfile, hints: { endpoint: 'private' } },
    { ...capabilityProfile, contextWindowTokens: 0 },
  ]) {
    result = { kind: 'cloud-targets', options: [{ ...target, capabilityProfile: malformed }], truncated: false };
    await assert.rejects(client.listOptions(query));
  }
  const { capabilityProfile: _profile, ...unknownTarget } = target;
  result = { kind: 'cloud-targets', options: [unknownTarget], truncated: false };
  const unknown = await client.listOptions(query);
  if (unknown.kind === 'cloud-targets') assert.equal(unknown.options[0]?.capabilityProfile, undefined);
});

test('protected AIConfig projects Local CapabilityProfile without admitting authority fields', async () => {
  const capabilityProfile = {
    wireDialect: 'audiocpp.cli',
    inputRoles: [{
      role: 'reference' as const,
      mediaKind: 'audio' as const,
      minItems: 0,
      maxItems: 1,
      acceptedMimeTypes: ['audio/wav'],
      carrierMode: 'artifact_only' as const,
    }],
    silentIgnoreFields: [],
  };
  const resource = {
    loadoutRef: 'music-resource',
    label: 'Music',
    capabilityContract: 'music.generate',
    implementation: { implementationId: 'local.music', driverId: 'driver', driverDialect: 'audiocpp.cli' },
    implementationSupportedFeatures: [],
    configuredFeatures: [],
    state: 'ready',
    reasons: [],
    verificationState: 'verified' as const,
    capabilityProfile,
  };
  let options: unknown = { kind: 'local-loadouts', options: [resource], truncated: false };
  const client = createNimiLocalAppAIConfigClient({ get: async () => ({}), overwrite: async () => ({}), listOptions: async () => structuredClone(options) });
  const query = { kind: 'local-loadouts' as const, capabilityContract: 'music.generate' };
  const projected = await client.listOptions(query);
  assert.equal(projected.kind, 'local-loadouts');
  if (projected.kind === 'local-loadouts') {
    assert.deepEqual(projected.options[0]?.capabilityProfile, capabilityProfile);
    assert.equal(Object.isFrozen(projected.options[0]?.capabilityProfile), true);
  }
  assert.throws(() => assertSafeProjection({ generation: 1 }));
  assert.throws(() => assertSafeProjection({ musicInput: { generation: 1 } }));
  options = { kind: 'local-loadouts', options: [{ ...resource, capabilityProfile: { ...capabilityProfile, hints: { accountId: 'hidden' } } }], truncated: false };
  await assert.rejects(client.listOptions(query));
});

test('protected AIConfig retains exact Cloud CapabilityProfile text detail and rejects malformed entries', async () => {
  const toolUse = {
    supportedToolSpecKinds: ['function' as const],
    supportedToolChoiceModes: ['auto' as const, 'none' as const, 'required' as const, 'tool' as const],
    supportsSingleCall: true,
    supportsMultipleCalls: true,
    supportsParallelCalls: true,
    supportsSync: true,
    supportsStream: true,
    supportsToolOnlyResponse: true,
    supportsToolResultRoundTrip: true,
    supportsMixedTextAndToolCalls: true,
  };
  const textDetail = {
    oneofKind: 'text' as const,
    text: {
      toolUse,
      supportsStreaming: true,
      acceptedAttachmentMimes: ['image/png', 'application/pdf'],
    },
  };
  const target = {
    connectorRef: 'connector-ds',
    label: 'deepseek-v4-flash',
    capabilityContract: 'text.generate',
    target: { provider: 'deepseek', modelId: 'deepseek-v4-flash', wireDialect: 'openai.chat_completions', targetSource: 'catalog' as const },
    supportedFeatures: [],
    state: 'ready',
    reasons: [],
    capabilityProfile: {
      contextWindowTokens: 131072,
      wireDialect: 'openai.chat_completions',
      inputRoles: [],
      silentIgnoreFields: [],
      detail: textDetail,
    },
  };
  let result: unknown = { kind: 'cloud-targets', options: [target], truncated: false };
  const client = createNimiLocalAppAIConfigClient({ get: async () => ({}), overwrite: async () => ({}), listOptions: async () => structuredClone(result) });
  const query = { kind: 'cloud-targets' as const, capabilityContract: 'text.generate', connectorRef: 'connector-ds' };
  const projected = await client.listOptions(query);
  assert.equal(projected.kind, 'cloud-targets');
  if (projected.kind === 'cloud-targets') {
    assert.deepEqual(projected.options[0]?.capabilityProfile?.detail, textDetail);
    assert.equal(projected.options[0]?.capabilityProfile?.contextWindowTokens, 131072);
  }

  // Reject malformed text detail toolUse entry.
  result = {
    kind: 'cloud-targets',
    options: [{
      ...target,
      capabilityProfile: {
        ...target.capabilityProfile,
        detail: { oneofKind: 'text', text: { ...textDetail.text, toolUse: { ...toolUse, supportedToolSpecKinds: ['bogus'] } } },
      },
    }],
    truncated: false,
  };
  await assert.rejects(client.listOptions(query));
});
