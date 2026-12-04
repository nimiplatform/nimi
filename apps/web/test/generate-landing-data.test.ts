import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import { ADMITTED_CAPABILITIES, LOCAL_MODEL_CATALOG, PROVIDER_CAPABILITIES } from '../src/landing/generated/index.js';
import { capabilityLabels } from '../src/landing/content/demo-cloud-data.js';

test('landing data generator treats local as an admitted capabilities-only provider', () => {
  const appRoot = new URL('..', import.meta.url);
  const providerCatalog = parseYaml(
    readFileSync(new URL('../../config/runtime-provider-catalog.yaml', appRoot), 'utf8'),
  );
  const providerCapabilitiesSource = parseYaml(
    readFileSync(
      new URL('../../config/runtime-provider-capabilities.yaml', appRoot),
      'utf8',
    ),
  );
  const catalogProviders = providerCatalog.providers.map((row: { provider: string }) => row.provider);
  const capabilityProviders = providerCapabilitiesSource.providers.map(
    (row: { provider: string }) => row.provider,
  );

  assert.equal(catalogProviders.includes('local'), false);
  assert.equal(capabilityProviders.includes('local'), true);

  const result = spawnSync(process.execPath, ['scripts/generate-landing-data.mjs', '--check'], {
    cwd: appRoot,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /provider\(s\) in capabilities but not in catalog: \[local\]/);
  assert.match(result.stdout, /generated artifacts current/);

  const providerCapabilities = readFileSync(
    new URL('src/landing/generated/provider-capabilities.ts', appRoot),
    'utf8',
  );
  assert.match(
    providerCapabilities,
    /\*   config\/runtime-provider-capabilities\.yaml/,
  );
  assert.doesNotMatch(providerCapabilities, /[A-Za-z]:\\/);

  const worldLabsRow = providerCapabilities.match(
    /provider: "worldlabs"[\s\S]*?\n  },/,
  )?.[0];
  assert.ok(worldLabsRow, 'generated provider projection must retain the WorldLabs inventory row');
  assert.doesNotMatch(
    worldLabsRow,
    /world\.generate/,
    'deferred world.generate must not be projected as an active public provider claim',
  );
  assert.match(
    providerCapabilities,
    /\| "world\.generate"/,
    'withdrawing the public claim must not delete the canonical contract vocabulary',
  );

  const localModelCatalog = readFileSync(
    new URL('src/landing/generated/local-model-catalog.ts', appRoot),
    'utf8',
  );
  assert.match(localModelCatalog, /\* Source: runtime\/catalog\/providers\/local\.yaml/);
  assert.doesNotMatch(localModelCatalog, /[A-Za-z]:\\/);
  assert.match(localModelCatalog, /"vision\.locate": \[/);
  assert.match(localModelCatalog, /LocateAnything 3B/);
});

test('published provider projections include document reranking and sound effect generation', () => {
  const capabilitiesFor = (provider: string) => PROVIDER_CAPABILITIES.find(row => row.provider === provider)?.capabilities;
  assert.ok(capabilitiesFor('cohere')?.includes('text.rerank'));
  assert.ok(capabilitiesFor('elevenlabs')?.includes('audio.sound_effect.generate'));
});

test('local provider and local catalog project hand landmarks and material normal map without admitting recipe-only capabilities', () => {
  const localCapabilities = PROVIDER_CAPABILITIES.find(row => row.provider === 'local')?.capabilities ?? [];
  assert.ok(localCapabilities.includes('image.normal_map'));
  assert.ok(localCapabilities.includes('vision.hand_landmarks'));

  assert.ok(LOCAL_MODEL_CATALOG['image.normal_map']?.some(model => model.id === 'deepbump-onnx-local'));
  assert.ok(LOCAL_MODEL_CATALOG['vision.hand_landmarks']?.some(model => model.id === 'mediapipe-palm-onnx-local'));

  const admittedSet = new Set<string>(ADMITTED_CAPABILITIES);
  for (const recipeOnly of [
    'audio.speaker.embed',
    'document.layout',
    'document.ocr',
    'image.face_swap',
    'text.annotate',
    'video.face_swap',
  ]) {
    assert.equal(admittedSet.has(recipeOnly), false, `${recipeOnly} must not be admitted to ADMITTED_CAPABILITIES`);
  }
});

test('every admitted capability has bilingual EN and ZH labels', () => {
  for (const capability of ADMITTED_CAPABILITIES) {
    const enLabel = capabilityLabels.en[capability];
    const zhLabel = capabilityLabels.zh[capability];
    assert.ok(enLabel && enLabel.trim().length > 0, `missing en label for ${capability}`);
    assert.ok(zhLabel && zhLabel.trim().length > 0, `missing zh label for ${capability}`);
    assert.notEqual(enLabel, capability, `en label for ${capability} must not fall back to raw contract id`);
    assert.notEqual(zhLabel, capability, `zh label for ${capability} must not fall back to raw contract id`);
    assert.doesNotMatch(enLabel, /\p{Script=Han}/u, `en label for ${capability} must not contain Han characters`);
  }
});
