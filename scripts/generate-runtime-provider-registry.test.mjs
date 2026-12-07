import assert from 'node:assert/strict';
import test from 'node:test';
import {
  capabilityFlags,
  collectProviderCapabilities,
  composeProviderRecords,
} from './generate-runtime-provider-registry.mjs';

test('composeProviderRecords preserves first-class reviewed providers and rejects duplicates', () => {
  const source = {
    id: 'volcengine_openspeech',
    defaultEndpoint: 'https://openspeech.bytedance.com',
    capabilities: ['audio.synthesize', 'audio.transcribe'],
    supports: { tts: true, stt: true },
  };
  const openProvider = {
    id: 'nimillm',
    defaultEndpoint: '',
    capabilities: ['text.generate', 'text.embed'],
    supports: { text: true, embed: true },
  };
  const { recordsByID } = composeProviderRecords([source, openProvider]);
  assert.deepEqual(recordsByID.get(source.id), source);
  assert.deepEqual(recordsByID.get(openProvider.id), openProvider);
  assert.throws(() => composeProviderRecords([source, source]), /duplicate source provider record/u);
});

test('Cloud provider capabilities derive from runtime.dialects union models without retired fields', () => {
  const source = {
    provider: 'scoped-fixture',
    runtime: {
      runtime_plane: 'remote',
      dialects: {
        'text.generate': { default: 'openai.chat_completions', selectable: ['openai.chat_completions'] },
        'text.embed': { default: 'openai.embeddings', selectable: ['openai.embeddings'] },
      },
    },
    models: [{ model_id: 'chat', capabilities: ['text.generate'] }],
  };
  assert.deepEqual(collectProviderCapabilities(source), ['text.embed', 'text.generate']);
  assert.equal(capabilityFlags(source).text, true);
  assert.equal(capabilityFlags(source).embed, true);

  const badDialect = structuredClone(source);
  badDialect.runtime.dialects.invented = { default: 'x', selectable: ['x'] };
  assert.throws(() => collectProviderCapabilities(badDialect), /non-canonical capability token/u);

  const retiredField = structuredClone(source);
  retiredField.runtime.inventory_mode = 'static_source';
  assert.throws(() => collectProviderCapabilities(retiredField), /retired schema field: inventory_mode/u);
});

test('voice workflow supply follows valid catalog bindings without extension parameters', () => {
  const source = {
    provider: 'voice-fixture',
    runtime: { runtime_plane: 'remote' },
    defaults: { capabilities: ['VOICE.CREATE'] },
    models: [{ model_id: 'design' }],
    voice_workflow_models: [{ workflow_model_id: 'prompted', workflow_type: 'text_description' }],
    model_workflow_bindings: [{ model_id: 'design', workflow_model_refs: ['prompted'], workflow_types: ['text_description'] }],
  };
  assert.equal(capabilityFlags(source).voiceTextDescription, true);
  assert.equal(capabilityFlags(source).voiceReferenceAudio, false);
  source.model_workflow_bindings = [];
  assert.equal(capabilityFlags(source).voiceTextDescription, false);
  source.model_workflow_bindings = [{ model_id: 'design', workflow_model_refs: ['missing'], workflow_types: ['text_description'] }];
  assert.throws(() => capabilityFlags(source), /invalid voice workflow binding/u);
});

test('local provider derives voice creation flags from voice.create model features', () => {
  const source = {
    provider: 'local',
    runtime: { runtime_plane: 'local' },
    models: [
      { model_id: 'clone-local', capabilities: ['audio.synthesize', 'voice.create'], features: ['input.audio'] },
      { model_id: 'design-local', capabilities: ['audio.synthesize', 'voice.create'], features: ['input.text'] },
    ],
  };
  const flags = capabilityFlags(source);
  assert.equal(flags.tts, true);
  assert.equal(flags.voiceReferenceAudio, true);
  assert.equal(flags.voiceTextDescription, true);
});
