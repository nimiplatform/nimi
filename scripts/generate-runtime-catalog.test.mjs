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

test('provider capabilities cannot create models or hide model capability declarations', () => {
  const source = YAML.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'runtime', 'catalog', 'source', 'providers', 'together.source.yaml'), 'utf8'));
  const generated = generateProviderCatalog(source);
  assert.equal(generated.models.length, source.models.length);
  assert.ok(!generated.models.some((model) => model.capabilities.includes('text.embed')));
  source.runtime.capabilities = ['text.embed'];
  assert.throws(() => generateProviderCatalog(source), /omits model capability text.generate/u);
  source.runtime.capabilities = [];
  assert.throws(() => generateProviderCatalog(source), /unique canonical capability tokens/u);
});

test('mixed Gemini voice discovery keeps presets separate from stored user voices', () => {
  const source = YAML.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'runtime', 'catalog', 'source', 'providers', 'gemini.source.yaml'), 'utf8'));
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
  const source = readYamlResource(path.join(import.meta.dirname, '..', 'runtime', 'catalog', 'source', 'providers', 'local'), { merge: true });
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
    /video_generation\.modes contains duplicate normalized mode: t2v/u,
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

test('local speech recipes and empty executable custody are propagated', () => {
  const source = readYamlResource(path.join(
    import.meta.dirname,
    '..',
    'runtime',
    'catalog',
    'source',
    'providers',
    'local',
  ), { merge: true });
  const expectedSpeechIDs = source.loadout_recipes
    .filter((recipe) => ['audio.synthesize', 'audio.transcribe'].includes(recipe.capability_contract))
    .map((recipe) => recipe.recipe_id)
    .sort();
  const generated = generateProviderCatalog(source);
  const speech = generated.loadout_recipes.filter((recipe) => (
    recipe.capability_contract === 'audio.synthesize' || recipe.capability_contract === 'audio.transcribe'
  ));
  // Verify every declared recipe survives projection, including additions,
  // without treating a historical catalog size as a product constraint.
  assert.deepEqual(speech.map((recipe) => recipe.recipe_id).sort(), expectedSpeechIDs);
  const byID = new Map(speech.map((recipe) => [recipe.recipe_id, recipe]));
  for (const recipeID of ['voxcpm2', 'qwen3-tts-customvoice', 'qwen3-tts-base', 'qwen3-tts-voicedesign', 'qwen3-asr', 'qwen3-asr-transformers']) {
    assert.deepEqual(byID.get(recipeID).custody, []);
  }
  for (const recipe of speech.filter((item) => item.driver_dialect.startsWith('audio.cpp/'))) {
    assert.deepEqual(recipe.custody ?? [], []);
  }
  assert.deepEqual(byID.get('voxcpm2').slot_metadata[0].recommended_variant_ids, [
    'local.tts.voxcpm2.standard.cuda',
    'local.tts.voxcpm2.standard.cpu',
    'local.tts.voxcpm2.mlx.metal',
  ]);
  assert.deepEqual(byID.get('voxcpm2').slot_metadata[0].model_contract, {
    format: 'safetensors',
    architecture: 'voxcpm2',
    artifact_role: 'tts_model',
    required_files: [
      'config.json',
      'tokenizer.json',
      'tokenizer_config.json',
    ],
    backend_contracts: {
      standard: {
        tensor_contract: 'voxcpm2-main-v1',
        audio_vae_files: ['audiovae.safetensors', 'audiovae.pth'],
      },
      mlx: {
        tensor_contract: 'voxcpm2-mlx-bundle-v1',
        forbidden_files: ['audiovae.safetensors', 'audiovae.pth', 'tokenization_voxcpm2.py'],
      },
    },
  });
  assert.equal(Object.hasOwn(generated.loadout_recipes.find((recipe) => recipe.recipe_id === 'llama.text-embed.gguf.v1'), 'custody'), false);
});

function staticTextProviderWithSource(source, provider = 'source-test') {
  return {
    schema_version: 3,
    provider,
    catalog_version: 'source-test-v1',
    runtime: {
      inventory_mode: 'static_source',
      runtime_plane: 'remote',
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
    sources: [source],
    models: [{
      model_id: 'private-model-route',
      capabilities: ['text.generate'],
      updated_at: '2026-08-09',
      source_ids: [source.source_id],
    }],
  };
}

const explicitSourceFixture = {
  source_id: 'model_documentation',
  url: 'https://provider.example/docs/models/private-model-route',
  retrieved_at: '2026-09-26',
  note: 'Exact model documentation.',
};

test('Realtime context capacity uses only an explicit reviewed row, never the text provider floor', () => {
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
test('catalog generation rejects missing source references instead of crediting the first source', () => {
  for (const sourceIDs of [undefined, [], [' ']]) {
    const doc = staticTextProviderWithSource(explicitSourceFixture);
    doc.models[0].source_ids = sourceIDs;
    assert.throws(() => generateProviderCatalog(doc), /source-test model private-model-route requires explicit source_ids/u);
  }
});

test('every declared source reference must resolve, including secondary references', () => {
  for (const sourceIDs of [['unknown'], ['unknown', 'model_documentation'], ['model_documentation', 'unknown']]) {
    const doc = staticTextProviderWithSource(explicitSourceFixture);
    doc.models[0].source_ids = sourceIDs;
    assert.throws(() => generateProviderCatalog(doc), /private-model-route references unknown source_id: unknown/u);
  }
});

test('catalog generation rejects missing and duplicate source identities', () => {
  const doc = staticTextProviderWithSource(explicitSourceFixture);
  doc.sources = [];
  assert.throws(() => generateProviderCatalog(doc), /sources must include at least one entry/u);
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

  // An independently sourced model cannot silently supply an unsourced voice.
  doc.models[0].source_ids = ['model_documentation'];
  delete doc.voice_sets[0].source_ids;
  assert.throws(() => generateProviderCatalog(doc), /voice example-voice .* requires explicit source_ids/u);
});

test('local companion assets have variant-neutral names and cite their artifact repository', () => {
  const sourceDir = path.join(import.meta.dirname, '..', 'runtime', 'catalog', 'source', 'providers', 'local');
  const source = readYamlResource(sourceDir, { merge: true });
  const generated = generateProviderCatalog(source);
  const sourcesById = new Map(source.sources.map((entry) => [entry.source_id, entry.url]));
  const companions = ['55-model-asset-offers.yaml', '65-models-upscale.yaml']
    .flatMap((file) => readYamlResource(path.join(sourceDir, file)).models)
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
  // Source list order carries no attribution meaning.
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
  doc.models[0].video_generation = {
    modes: ['i2v_first_frame'],
    input_roles: { i2v_first_frame: ['prompt', 'first_frame'] },
    limits: { duration_sec: { min: 1, max: 8 } },
    options: { supports: ['duration_sec'] },
    outputs: { video_url: true },
  };

  assert.throws(
    () => generateProviderCatalog(doc),
    /image-conditioned video modes without feature input\.image/u,
  );
});

test('video.generate models reject features outside input.image', () => {
  const source = {
    source_id: 'provider_documentation',
    source_kind: 'provider_documentation',
    url: 'https://provider.example/docs/models/private-model-route',
    retrieved_at: '2026-08-09',
    note: 'Provider documentation.',
  };
  const doc = staticTextProviderWithSource(source);
  doc.models[0].capabilities = ['video.generate'];
  doc.models[0].features = ['input.video'];

  assert.throws(
    () => generateProviderCatalog(doc),
    /feature input\.video is not allowed by its capability contracts/u,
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
  doc.models[0].capabilities = ['text.decide'];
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

test('Spleeter ordinary checkpoints retain tar integrity and symbolic audio fitness',()=>{
 const source=readYamlResource(path.join(import.meta.dirname,'..','runtime','catalog','source','providers','local'),{merge:true});
 const generated=generateProviderCatalog(source);const models=generated.models.filter(x=>x.model_id.startsWith('spleeter-'));
 assert.equal(models.length,2);for(const model of models){assert.equal(model.fitness,undefined);assert.equal(model.install.repo,'deezer/spleeter');assert.equal(model.install.revision,'v1.4.0');assert.equal(model.variants[0].archive.format,'tar.gz');assert.equal(model.variants[0].archive.root,'.');assert.equal(model.variants[0].files.length,4);assert.equal(Object.keys(model.variants[0].hashes).length,4)}
 const bad=structuredClone(source);bad.models.find(x=>x.model_id==='spleeter-2stems-local').variants[0].archive.root='../';assert.throws(()=>generateProviderCatalog(bad),/root/);
});
