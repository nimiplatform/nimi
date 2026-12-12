import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import YAML from 'yaml';

import { generateProviderCatalog, localVariantContentId } from './generate-runtime-catalog.mjs';
import { listProviderSourceDocs } from './lib/provider-source.mjs';
import { readYamlResource } from './lib/yaml-resource.mjs';

const duplicateVideoFixture = path.join(
  import.meta.dirname,
  'fixtures',
  'runtime-catalog-duplicate-video-mode.source.yaml',
);

const cloudSourceDir = path.join(import.meta.dirname, '..', 'runtime', 'catalog', 'source', 'cloud');
const localSourceDir = path.join(import.meta.dirname, '..', 'runtime', 'catalog', 'source', 'local');

test('open Cloud providers permit empty static model lists and reject retired fields', () => {
  for (const provider of ['openai_compatible', 'nimillm']) {
    const source = YAML.parse(fs.readFileSync(path.join(cloudSourceDir, `${provider}.yaml`), 'utf8'));
    const generated = generateProviderCatalog(source);
    assert.equal(generated.schema_version, 4);
    assert.equal(generated.provider, provider);
    assert.deepEqual(generated.models, []);
    assert.ok(generated.runtime.dialects['text.generate']);
  }

  const together = YAML.parse(fs.readFileSync(path.join(cloudSourceDir, 'together.yaml'), 'utf8'));
  const generated = generateProviderCatalog(together);
  assert.equal(generated.models.length, together.models.length);
  assert.ok(!generated.models.some((model) => model.capabilities.includes('text.embed')));

  const withRetired = structuredClone(together);
  withRetired.runtime.inventory_mode = 'static_source';
  assert.throws(() => generateProviderCatalog(withRetired), /retired schema field: inventory_mode/u);

  const withLegacyCap = structuredClone(together);
  withLegacyCap.runtime.capabilities = ['text.generate'];
  assert.throws(() => generateProviderCatalog(withLegacyCap), /retired schema field: capabilities/u);
});

test('mixed Gemini voice discovery keeps presets separate from stored user voices', () => {
  const source = YAML.parse(fs.readFileSync(path.join(cloudSourceDir, 'gemini.yaml'), 'utf8'));
  const generated = generateProviderCatalog(source);
  const model = generated.models.find((entry) => entry.model_id === 'gemini-3.8-flash-tts');
  assert.equal(model.voice_discovery_mode, 'mixed');
  assert.ok(model.voice_set_id);
  assert.deepEqual(model.voice_ref_kinds, ['preset_voice_id', 'voice_asset_id']);
  assert.equal(generated.voice_workflow_models[0].output_persistence, 'provider_persistent');
  const sourceModel = source.models.find((entry) => entry.model_id === model.model_id);
  delete sourceModel.voice.voice_set_ref;
  assert.throws(() => generateProviderCatalog(source), /requires voice.voice_set_ref/u);
});

test('image offers preserve unknown memory without weakening acquisition integrity', () => {
  const source = readYamlResource(localSourceDir, { merge: true });
  const image = source.models.find((row) => row.model_id === 'flux.1-schnell-local');
  const generated = generateProviderCatalog(source).models.find((row) => row.model_id === image.model_id);
  assert.deepEqual(generated.variants[0].host_requirement, { accelerator: 'cuda' });
  assert.equal(generated.fitness.param_count, 11891178560);
  delete image.variants[0].hashes[image.variants[0].entry];
  assert.throws(() => generateProviderCatalog(source), /missing a hash/u);
});

test('real catalog generator rejects duplicate canonical video modes from source YAML', () => {
  const source = YAML.parse(fs.readFileSync(duplicateVideoFixture, 'utf8'));
  assert.throws(
    () => generateProviderCatalog(source),
    /profile\.video_modes contains duplicate normalized mode: t2v/u,
  );
});

test('local multi-file identity sorts Qwen speech files by relative path', () => {
  const variant = {
    files: [
      'model.safetensors',
      'config.json',
      'speech_tokenizer/model.safetensors',
    ],
    hashes: {
      'model.safetensors': `sha256:${'a'.repeat(64)}`,
      'config.json': `sha256:${'b'.repeat(64)}`,
      'speech_tokenizer/model.safetensors': `sha256:${'c'.repeat(64)}`,
    },
  };
  assert.equal(
    localVariantContentId(variant, 'Qwen speech fixture'),
    'sha256:4a9ad32c68b9ff1e0abfe12ebda22c69e5695a2e7b4e5264c901cbc0b5887803',
  );
});

test('provider source YAML merge is opt-in only for the local provider', (t) => {
  const sourceDir = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-yaml-merge-'));
  t.after(() => fs.rmSync(sourceDir, { recursive: true, force: true }));

  for (const provider of ['local', 'remote-fixture']) {
    const providerDir = path.join(sourceDir, provider);
    fs.mkdirSync(providerDir, { recursive: true });
    fs.writeFileSync(path.join(providerDir, '00-source.yaml'), [
      `provider: ${provider}`,
      'defaults: &defaults',
      '  inherited: true',
      'items:',
      '  - <<: *defaults',
      `    id: ${provider}`,
      '',
    ].join('\n'));
  }

  const docs = new Map(listProviderSourceDocs(sourceDir).map((entry) => [entry.provider, entry.doc]));
  assert.equal(docs.get('local').items[0].inherited, true);
  assert.equal(Object.hasOwn(docs.get('local').items[0], '<<'), false);
  assert.equal(docs.get('remote-fixture').items[0].inherited, undefined);
  assert.equal(Object.hasOwn(docs.get('remote-fixture').items[0], '<<'), true);
});

test('local offers carry pure slot_recommendations with content IDs and zero loadout_recipes', () => {
  const source = readYamlResource(localSourceDir, { merge: true });
  const generated = generateProviderCatalog(source);
  assert.equal(Object.hasOwn(generated, 'loadout_recipes'), false);
  assert.ok(Array.isArray(generated.slot_recommendations));
  assert.ok(generated.slot_recommendations.length >= 130);

  const voxcpm = generated.slot_recommendations.find((rec) => rec.recipe_id === 'voxcpm2');
  assert.ok(voxcpm);
  assert.equal(voxcpm.capability_contract, 'audio.synthesize');
  assert.deepEqual(voxcpm.slots[0].recommended_variant_ids, [
    'local.tts.voxcpm2.standard.cuda',
    'local.tts.voxcpm2.standard.cpu',
    'local.tts.voxcpm2.mlx.metal',
  ]);
  assert.equal(voxcpm.slots[0].recommended_content_ids.length, 2);
  assert.equal(Object.hasOwn(voxcpm.slots[0], 'model_contract'), false);
  assert.equal(Object.hasOwn(voxcpm, 'driver_id'), false);
  assert.equal(Object.hasOwn(voxcpm, 'custody'), false);

  const withRetiredRecipe = structuredClone(source);
  withRetiredRecipe.loadout_recipes = [];
  assert.throws(() => generateProviderCatalog(withRetiredRecipe), /retired schema field: loadout_recipes/u);
});

function staticTextProviderWithSource(source, provider = 'source-test') {
  return {
    schema_version: 4,
    provider,
    catalog_version: 'source-test-v1',
    runtime: {
      runtime_plane: 'remote',
      managed_connector_supported: true,
      inline_supported: true,
      default_endpoint: 'https://provider.example/v1',
      requires_explicit_endpoint: false,
      dialects: {
        'text.generate': {
          default: 'openai.chat_completions',
          selectable: ['openai.chat_completions'],
        },
      },
    },
    defaults: {
      model_type: 'chat',
      context_window_tokens: 8192,
      pricing: {
        unit: 'request',
        input: 'unknown',
        output: 'unknown',
        currency: 'USD',
        as_of: '2026-08-09',
        notes: 'Test pricing.',
      },
    },
    sources: source ? [source] : undefined,
    models: [{
      model_id: 'private-model-route',
      capabilities: ['text.generate'],
      updated_at: '2026-08-09',
      ...(source ? { source_ids: [source.source_id] } : {}),
    }],
  };
}

const explicitSourceFixture = {
  source_id: 'model_documentation',
  url: 'https://provider.example/docs/models/private-model-route',
  retrieved_at: '2026-09-26',
  note: 'Exact model documentation.',
};

test('each text model declares its own window independently of provider defaults', () => {
  const doc = staticTextProviderWithSource(explicitSourceFixture);
  doc.defaults.context_window_tokens = 1000000;
  doc.models.push({ ...doc.models[0], model_id: 'second', context_window_tokens: 8192 });
  assert.deepEqual(generateProviderCatalog(doc).models.map((model) => model.context_window_tokens), [undefined, 8192]);
});

test('Realtime context capacity uses only an explicit reviewed row', () => {
  const doc = staticTextProviderWithSource(explicitSourceFixture);
  doc.models[0].capabilities = ['realtime.interact'];
  assert.equal(generateProviderCatalog(doc).models[0].context_window_tokens, undefined);
  doc.models[0].context_window_tokens = 96000;
  assert.equal(generateProviderCatalog(doc).models[0].context_window_tokens, 96000);
  doc.models[0].capabilities = ['text.generate', 'realtime.interact'];
  delete doc.models[0].context_window_tokens;
  assert.throws(() => generateProviderCatalog(doc), /must declare its own context_window_tokens/u);
  doc.models[0].context_window_tokens = 96000;
  assert.equal(generateProviderCatalog(doc).models[0].context_window_tokens, 96000);
});

test('optional pricing and source_ref may be omitted without fabricating defaults', () => {
  const doc = staticTextProviderWithSource(null);
  delete doc.defaults.pricing;
  delete doc.defaults.context_window_tokens;
  const generated = generateProviderCatalog(doc);
  assert.equal(generated.models[0].pricing, undefined);
  assert.equal(generated.models[0].source_ref, undefined);
  assert.equal(generated.models[0].context_window_tokens, undefined);
});

test('every declared source reference must resolve, including secondary references', () => {
  for (const sourceIDs of [['unknown'], ['unknown', 'model_documentation'], ['model_documentation', 'unknown']]) {
    const doc = staticTextProviderWithSource(explicitSourceFixture);
    doc.models[0].source_ids = sourceIDs;
    assert.throws(() => generateProviderCatalog(doc), /private-model-route references unknown source_id: unknown/u);
  }
});

test('catalog generation rejects malformed and duplicate source identities', () => {
  const doc = staticTextProviderWithSource(explicitSourceFixture);
  doc.sources = [{ ...explicitSourceFixture, source_id: '' }];
  assert.throws(() => generateProviderCatalog(doc), /sources entry missing source_id/u);
  doc.sources = [explicitSourceFixture, { ...explicitSourceFixture, url: 'https://wrong.example/model' }];
  assert.throws(() => generateProviderCatalog(doc), /duplicate source_id: model_documentation/u);
});

test('models and voices can inherit the explicitly referenced voice set source', () => {
  const doc = staticTextProviderWithSource(explicitSourceFixture);
  delete doc.models[0].source_ids;
  doc.models[0].capabilities = ['audio.synthesize'];
  doc.models[0].voice = { discovery_mode: 'static_catalog', voice_set_ref: 'example' };
  doc.voice_sets = [{
    voice_set_id: 'example',
    source_ids: ['model_documentation'],
    langs: ['en'],
    voices: [{ voice_id: 'example-voice', name: 'Example' }],
  }];
  const generated = generateProviderCatalog(doc);
  assert.equal(generated.models[0].source_ref.url, explicitSourceFixture.url);
  assert.equal(generated.voices[0].source_ref.url, explicitSourceFixture.url);

  // Unknown voice source_id still fails closed.
  doc.voice_sets[0].source_ids = ['missing_source'];
  assert.throws(() => generateProviderCatalog(doc), /references unknown source_id: missing_source/u);
});

test('local companion assets have variant-neutral names and cite their artifact repository', () => {
  const source = readYamlResource(localSourceDir, { merge: true });
  const generated = generateProviderCatalog(source);
  const sourcesById = new Map(source.sources.map((entry) => [entry.source_id, entry.url]));
  const companions = ['55-model-asset-offers.yaml', '65-models-upscale.yaml']
    .flatMap((file) => readYamlResource(path.join(localSourceDir, file)).models)
    .filter((model) => model.install.artifact_roles.some((role) => ['vae', 'video_vae', 'audio_vae', 'text_encoder', 'mmproj'].includes(role)));
  assert.ok(companions.length > 0);
  for (const companion of companions) {
    const row = generated.models.find((model) => model.model_id === companion.model_id);
    const citedURLs = companion.source_ids.map((id) => sourcesById.get(id));
    assert.ok(citedURLs.includes(row.source_ref.url), `${companion.model_id}: undeclared projected source`);
    const repoPath = `/${companion.install.repo}`;
    assert.ok(citedURLs.some((url) => {
      const sourcePath = new URL(url).pathname;
      return sourcePath === repoPath || sourcePath.startsWith(`${repoPath}/`);
    }), `${companion.model_id}: missing citation for ${companion.install.repo}`);
    assert.doesNotMatch(companion.model_id, /(?:^|-)(?:q\d+|bf16|f16|f32|fp16|fp32|cuda|metal|cpu)(?:-|$)/iu);
  }
  assert.deepEqual(generateProviderCatalog({ ...source, sources: [...source.sources].reverse() }), generated);
});

test('model features are normalized, validated, and propagated', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/private-model-route',
    retrieved_at: '2026-08-09',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].features = [' Input.Image ', 'INPUT.IMAGE', 'input.audio'];

  const generated = generateProviderCatalog(doc);
  assert.deepEqual(generated.models[0].features, ['input.image', 'input.audio']);
});

test('model features reject names outside the capability contract', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/private-model-route',
    retrieved_at: '2026-08-09',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].features = ['input.mask'];

  assert.throws(
    () => generateProviderCatalog(doc),
    /feature input\.mask is not allowed by its capability contracts/u,
  );
});

test('voice.create is canonical and propagates its source feature', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/voice-creation',
    retrieved_at: '2026-08-11',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].capabilities = ['voice.create'];
  doc.models[0].features = ['input.audio'];
  delete doc.models[0].context_window_tokens;

  const generated = generateProviderCatalog(doc);
  assert.deepEqual(generated.models[0].capabilities, ['voice.create']);
  assert.deepEqual(generated.models[0].features, ['input.audio']);
});

test('retired voice workflow capability tokens are rejected', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/voice-creation',
    retrieved_at: '2026-08-11',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].capabilities = ['voice_workflow.voice_clone'];
  delete doc.models[0].context_window_tokens;

  assert.throws(
    () => generateProviderCatalog(doc),
    /canonical capability tokens only/u,
  );
});

test('video generation and retrieval models admit input.image', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/private-model-route',
    retrieved_at: '2026-08-09',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].features = ['input.image'];
  for (const capability of ['video.generate', 'text.embed', 'text.rerank']) {
    doc.models[0].capabilities = [capability];
    const generated = generateProviderCatalog(doc);
    assert.deepEqual(generated.models[0].features, ['input.image']);
  }
});

test('image-conditioned video modes require input.image', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/video-generation',
    retrieved_at: '2026-08-11',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].capabilities = ['video.generate'];
  doc.models[0].profile = {
    video_modes: ['i2v_first_frame'],
    video_duration_secs: [5, 8],
  };

  assert.throws(
    () => generateProviderCatalog(doc),
    /image-conditioned video modes without feature input\.image/u,
  );
});

test('video.generate admits audio and video inputs and rejects PDF input', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/private-model-route',
    retrieved_at: '2026-08-09',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].capabilities = ['video.generate'];
  doc.models[0].features = ['input.audio', 'input.video'];
  assert.deepEqual(generateProviderCatalog(doc).models[0].features, ['input.audio', 'input.video']);

  doc.models[0].features = ['input.pdf'];
  assert.throws(
    () => generateProviderCatalog(doc),
    /feature input\.pdf is not allowed by its capability contracts/u,
  );
});

test('model features reject capabilities without a feature contract', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/private-model-route',
    retrieved_at: '2026-08-09',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].capabilities = ['audio.transcribe'];
  doc.models[0].features = ['input.image'];
  delete doc.models[0].context_window_tokens;

  assert.throws(
    () => generateProviderCatalog(doc),
    /declares features without a feature-bearing capability contract/u,
  );
});

test('authenticated provider inventory is not admitted for the retired Codex route or its successor', () => {
  const source = {
    source_id: 'authenticated_inventory',
    source_kind: 'authenticated_provider_inventory',
    url: 'https://chatgpt.com/backend-api/codex/models?client_version=1.0.0',
    retrieved_at: '2026-08-09',
    note: 'Authenticated non-public provider inventory observation.',
  };

  for (const provider of ['openai_codex', 'openai_chatgpt_plan']) {
    assert.throws(
      () => generateProviderCatalog(staticTextProviderWithSource(source, provider)),
      /authenticated_provider_inventory source authenticated_inventory is not admitted for provider openai_(codex|chatgpt_plan)/u,
    );
  }
});

test('authenticated provider inventory source fails closed without an exact secure endpoint', () => {
  const source = {
    source_id: 'authenticated_inventory',
    source_kind: 'authenticated_provider_inventory',
    url: 'https://provider.example',
    retrieved_at: '2026-08-09',
    note: 'Authenticated non-public provider inventory observation.',
  };

  assert.throws(
    () => generateProviderCatalog(staticTextProviderWithSource(source, 'openai')),
    /authenticated_provider_inventory source authenticated_inventory must use an exact HTTPS endpoint/u,
  );
});

test('authenticated provider inventory endpoint is bound to its owning provider', () => {
  const source = {
    source_id: 'authenticated_inventory',
    source_kind: 'authenticated_provider_inventory',
    url: 'https://chatgpt.com/backend-api/codex/models?client_version=1.0.0',
    retrieved_at: '2026-08-09',
    note: 'Authenticated non-public provider inventory observation.',
  };

  assert.throws(
    () => generateProviderCatalog(staticTextProviderWithSource(source, 'dashscope')),
    /authenticated_provider_inventory source authenticated_inventory is not admitted for provider dashscope/u,
  );
});

test('catalog source retrieved_at must be an exact calendar date', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/private-model-route',
    retrieved_at: 'not-a-date',
    note: 'Provider documentation.',
  };

  assert.throws(
    () => generateProviderCatalog(staticTextProviderWithSource(source)),
    /source provider_documentation must include retrieved_at as YYYY-MM-DD/u,
  );
});

test('catalog source kind vocabulary is closed', () => {
  const source = {
    source_id: 'unsupported_source',
    source_kind: 'internal_note',
    url: 'https://provider.example/models',
    retrieved_at: '2026-08-09',
    note: 'Unsupported source kind.',
  };

  assert.throws(
    () => generateProviderCatalog(staticTextProviderWithSource(source)),
    /source unsupported_source has unsupported source_kind/u,
  );
});

test('Spleeter ordinary checkpoints retain tar integrity and symbolic audio fitness', () => {
  const source = readYamlResource(localSourceDir, { merge: true });
  const generated = generateProviderCatalog(source);
  const models = generated.models.filter((x) => x.model_id.startsWith('spleeter-'));
  assert.equal(models.length, 2);
  for (const model of models) {
    assert.equal(model.fitness, undefined);
    assert.equal(model.install.repo, 'deezer/spleeter');
    assert.equal(model.install.revision, 'v1.4.0');
    assert.equal(model.variants[0].archive.format, 'tar.gz');
    assert.equal(model.variants[0].archive.root, '.');
    assert.equal(model.variants[0].files.length, 4);
    assert.equal(Object.keys(model.variants[0].hashes).length, 4);
  }
  const bad = structuredClone(source);
  bad.models.find((x) => x.model_id === 'spleeter-2stems-local').variants[0].archive.root = '../';
  assert.throws(() => generateProviderCatalog(bad), /root/);
});

test('cloud image profiles retain reviewed options and reject malformed declarations', () => {
  const source = YAML.parse(fs.readFileSync(path.join(cloudSourceDir, 'openai.yaml'), 'utf8'));
  const model = source.models.find((row) => row.model_id === 'gpt-image-2.6-flare');
  const output = () => generateProviderCatalog(source).models.find((row) => row.model_id === model.model_id);
  assert.deepEqual(output().profile.image_sizes, model.profile.image_sizes);
  assert.deepEqual(output().profile.image_backgrounds, ['auto', 'transparent', 'opaque']);
  assert.equal(output().profile.image_aspect_ratios, undefined);
  for (const [field, values, error] of [
    ['image_backgrounds', ['green'], /unsupported background/u],
    ['image_sizes', '1K', /must be an array/u],
    ['image_sizes', [' '], /trimmed strings/u],
    ['image_aspect_ratios', ['3:4', '3:4'], /duplicate/u],
  ]) {
    model.profile = { [field]: values };
    assert.throws(output, error);
  }
  model.profile = { image_sizes: ['1K'] };
  model.features = [];
  model.capabilities = ['text.generate'];
  assert.throws(output, /requires image.generate/u);
});

test('text reasoning declarations are optional, scoped and use canonical effort levels', () => {
  const input = staticTextProviderWithSource(explicitSourceFixture);
  const model = input.models[0];
  const generated = () => generateProviderCatalog(input).models[0];
  assert.equal(generated().profile?.reasoning, undefined);
  const reasoning = { supports_adaptive: true, efforts: ['model_default', 'low', 'xhigh', 'maximum'] };
  model.profile = { reasoning };
  assert.deepEqual(generated().profile.reasoning, reasoning);
  for (const invalid of [
    { supports_required: true, efforts: ['max'] },
    { supports_adaptive: true, efforts: ['high', 'high'] },
    { supports_disabled: 'yes' },
    { supports_required: false, efforts: ['low'] },
    { unknown: true },
  ]) {
    model.profile = { reasoning: invalid };
    assert.throws(generated, /reasoning/u);
  }
});
