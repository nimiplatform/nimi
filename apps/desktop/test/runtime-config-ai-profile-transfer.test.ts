import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type {
  NimiLoadoutRecipe,
  NimiMachineLoadout,
  NimiRuntimeLocalVerifiedAssetDescriptor,
  NimiRuntimeModelAssetRecord,
} from '@nimiplatform/sdk/runtime';
import { parseNimiPortableAIProfile } from '@nimiplatform/sdk/ai';
import {
  classifyRuntimeConfigLoadoutExportPortability,
  exportRuntimeConfigAIProfileFromLoadouts,
  planRuntimeConfigAIProfileTransfer,
} from '../src/shell/renderer/features/runtime-config/runtime-config-ai-profile-transfer.js';
import { prepareRuntimeConfigAIProfilePreview } from '../src/shell/renderer/features/runtime-config/runtime-config-ai-profile-preview.js';
import { verifiedAssetForOfferInstallPlan } from '../src/shell/renderer/features/runtime-config/runtime-config-profile-authoring-state.js';
import { recommendedPortableProfile } from '../src/shell/renderer/features/runtime-config/runtime-profile-quick-start.js';
import { recipeRecommendedContextFit } from '../src/shell/renderer/features/runtime-config/runtime-capability-presentation.js';
import { runtimeSetupContextApplication } from '../src/shell/renderer/features/runtime-config/runtime-setup-task-runner.js';

const A = `sha256:${'a'.repeat(64)}`;
const B = `sha256:${'b'.repeat(64)}`;
const C = `sha256:${'c'.repeat(64)}`;
const D = `sha256:${'d'.repeat(64)}`;
const E = `sha256:${'e'.repeat(64)}`;

test('official quick start remains acquirable on a device without installed assets', async () => {
  const selected = recipe({ id: 'image-recipe', capability: 'image.generate', slots: [{ id: 'main', contentId: B, variantId: 'image-v1' }] });
  const profile = recommendedPortableProfile(selected, VERIFIED);
  const plan = await planRuntimeConfigAIProfileTransfer({ profile, assets: [], recipes: [selected], verifiedAssets: VERIFIED });
  assert.equal(plan.capabilities[0]?.axes[0]?.state, 'download-required');
  assert.equal(plan.downloads[0]?.templateId, 'image-v1');
  const capability = profile.capabilities['image.generate'];
  assert.equal(capability?.route, 'local');
  assert.deepEqual(capability?.route === 'local' ? capability.loadout?.axes[0]?.source : undefined, { repo: 'example/image', revision: 'main', file: 'model.gguf', sizeBytes: 200 });
});

test('the official quick start writes the Runtime context it states for this device', () => {
  const base = recipe({ id: 'text-recipe', capability: 'text.generate', slots: [{ id: 'main.gguf', contentId: B, variantId: 'image-v1' }] });
  const fit = { authoredContextSize: 262144, recommendedContextSize: 98304, recommendedOptions: { contextSize: 98304 } };
  const selected = { ...base, recommendedOptions: fit.recommendedOptions, slots: [{ ...base.slots[0]!, recommendedContextFit: fit }] } satisfies NimiLoadoutRecipe;
  assert.deepEqual(recipeRecommendedContextFit(selected), fit);
  const capability = recommendedPortableProfile(selected, VERIFIED).capabilities['text.generate'];
  const options = capability?.route === 'local' ? capability.loadout?.options : undefined;
  assert.deepEqual(options, { contextSize: 98304 });
  // Its setup review states exactly this context and the run writes these options unchanged.
  assert.deepEqual(runtimeSetupContextApplication(options, fit), { preview: fit });
  // When the automatic capacity fits, the context option stays omitted.
  const automatic = recommendedPortableProfile(base, VERIFIED).capabilities['text.generate'];
  assert.deepEqual(automatic?.route === 'local' ? automatic.loadout?.options : undefined, {});
});

function asset(input: {
  readonly id: string;
  readonly contentId: string;
  readonly hash: string;
  readonly provenance?: Record<string, unknown>;
}): NimiRuntimeModelAssetRecord {
  return {
    modelAssetId: input.id,
    contentId: input.contentId,
    displayName: input.id,
    entry: 'model.gguf',
    files: [{ relativePath: 'model.gguf', sha256: input.hash.replace('sha256:', ''), sizeBytes: 100, nonExecutableContent: false }],
    totalSizeBytes: 100,
    contentVerified: true,
    catalogVerification: input.provenance ? 'matched' : 'not_matched',
    catalogVerified: Boolean(input.provenance),
    unclassified: false,
    provenance: input.provenance as never,
    createdAt: '2026-08-16T00:00:00Z',
    updatedAt: '2026-08-16T00:00:00Z',
    latestIntegrityCheckedAt: '2026-08-16T00:00:00Z',
    duplicateContent: false,
    containsNonExecutableCode: false,
  };
}

function recipe(input: {
  readonly id: string;
  readonly capability: string;
  readonly slots: readonly { readonly id: string; readonly contentId: string; readonly variantId: string }[];
}): NimiLoadoutRecipe {
  return {
    recipeId: input.id,
    revision: '1',
    title: input.id,
    capabilityContract: input.capability,
    implementation: { implementationId: 'local.test', driverId: 'driver.test', driverDialect: `${input.id}/v1` },
    defaultOptions: {},
    recommendedOptions: {},
    implementationSupportedFeatures: [],
    applicability: 'supported',
    reasons: [],
    slots: input.slots.map((slot) => ({
      slotId: slot.id,
      displayLabel: slot.id,
      recommendedContentIds: [slot.contentId],
      recommendedVariantIds: [slot.variantId],
      offers: [{
        candidate: {
          offerRef: `offer:${slot.variantId}`,
          sourceLabel: 'verified',
          title: slot.variantId,
          description: '',
          categories: ['chat'],
          variantLabel: slot.variantId,
          tags: [],
          verified: true,
          installed: false,
          installable: true,
        },
        applicability: 'supported',
        reasons: [],
      }],
      applicability: 'supported',
      reasons: [],
      modelContract: {},
      presence: 'required',
      conditionalFeatures: [],
    })),
  };
}

function loadoutProfile(expectedImageHash = C) {
  return {
    profileId: 'profile.transfer.test',
    title: 'Transfer test',
    capabilities: {
      'text.generate': {
        route: 'local',
        requiredFeatures: [],
        implementation: { implementationId: 'local.test', driverId: 'driver.test', driverDialect: 'text-recipe/v1', supportedFeatures: [] },
        loadout: {
          recipeId: 'text-recipe',
          axes: [{ slotId: 'model', contentId: A, expectedHash: A }],
          options: { contextSize: 4096 },
        },
      },
      'image.generate': {
        route: 'local',
        requiredFeatures: [],
        implementation: { implementationId: 'local.test', driverId: 'driver.test', driverDialect: 'image-recipe/v1', supportedFeatures: [] },
        loadout: {
          recipeId: 'image-recipe',
          axes: [{
            slotId: 'main',
            contentId: B,
            expectedHash: expectedImageHash,
            source: { repo: 'example/image', revision: 'main', file: 'model.gguf', sizeBytes: 200 },
          }],
          options: { steps: 4 },
        },
      },
    },
  } as const;
}

const RECIPES = [
  recipe({ id: 'text-recipe', capability: 'text.generate', slots: [{ id: 'model', contentId: A, variantId: 'text-v1' }] }),
  recipe({ id: 'image-recipe', capability: 'image.generate', slots: [{ id: 'main', contentId: B, variantId: 'image-v1' }] }),
];

const VERIFIED = [{
  templateId: 'image-v1',
  title: 'Image v1',
  contentId: B,
  repo: 'example/image',
  revision: 'main',
  entry: 'model.gguf',
  files: ['config.json', 'model.gguf'],
  hashes: { 'config.json': C, 'model.gguf': B },
  totalSizeBytes: 200,
}] as unknown as NimiRuntimeLocalVerifiedAssetDescriptor[];

test('authoring resolves the chosen opaque offer to exactly one complete catalog manifest', () => {
  const exact = VERIFIED[0]!;
  const sibling = { ...exact, templateId: 'sibling', hashes: { ...exact.hashes, 'model.gguf': D } };
  const plan = { ...exact, offerRef: 'opaque:chosen', files: [...exact.files].reverse(),
    hashes: { 'config.json': C.toUpperCase(), 'model.gguf': B.slice(7) } };
  const catalog = [sibling, exact];
  assert.equal(verifiedAssetForOfferInstallPlan('opaque:chosen', plan, catalog), exact);
  assert.equal(verifiedAssetForOfferInstallPlan('opaque:other', plan, catalog), undefined);
  assert.equal(verifiedAssetForOfferInstallPlan('opaque:chosen', { ...plan, files: ['sibling.json', 'model.gguf'] }, catalog), undefined);
  assert.equal(verifiedAssetForOfferInstallPlan('opaque:chosen', { ...plan, templateId: 'sibling' }, catalog), undefined);
  assert.equal(verifiedAssetForOfferInstallPlan('opaque:chosen', plan, [exact, exact]), undefined);
});

function committedLoadout(capability: string, id: string, configured = true): NimiMachineLoadout {
  return {
    loadoutId: id,
    capabilityContract: capability,
    implementation: { implementationId: 'local.test', driverId: 'driver.test', driverDialect: `${capability}/v1` },
    recipeId: capability === 'text.generate' ? 'text-recipe' : 'image-recipe',
    recipeRevision: '1',
    options: {},
    modelAxes: [],
    recipeCustody: [],
    implementationSupportedFeatures: [],
    configuredFeatures: [],
    textBehaviors: [],
    validationState: configured ? 'configured' : 'unresolved',
    reasons: [],
    displayName: id,
    provenance: {},
    createdAt: '2026-08-16T00:00:00Z',
    updatedAt: '2026-08-16T00:00:00Z',
    revision: '1',
  };
}

test('AIProfile plan matches existing content and aggregates only missing downloads with zero actions', async () => {
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: loadoutProfile(B) as never,
    assets: [asset({ id: 'text-model', contentId: A, hash: A })],
    recipes: RECIPES,
    verifiedAssets: VERIFIED,
  });
  assert.equal(plan.networkStarted, false);
  assert.equal(plan.downloads.length, 1);
  assert.equal(plan.downloads[0]?.templateId, 'image-v1');
  assert.equal(plan.totalDownloadBytes, 200);
  assert.equal(
    plan.capabilities.find((item) => item.capabilityContract === 'text.generate')?.axes[0]?.state,
    'matched',
  );
});

test('AIProfile preview is read-only before the user confirms the import', async () => {
  let mutations = 0;
  const textAsset = asset({ id: 'text-model', contentId: A, hash: A });
  const imageAsset = asset({ id: 'image-model', contentId: B, hash: B });
  const preview = await prepareRuntimeConfigAIProfilePreview({
    profile: loadoutProfile(B),
    modelAssets: {
      async listModelAssets() { return [textAsset, imageAsset]; },
      async listVerifiedAssets() { return VERIFIED; },
      async install() { mutations += 1; throw new Error('preview must not install'); },
    } as never,
    loadouts: {
      async listRecipes() { return RECIPES; },
      async commit() { mutations += 1; throw new Error('preview must not commit'); },
      async select() { mutations += 1; throw new Error('preview must not select'); },
    } as never,
  });

  assert.equal(preview.summary.capabilities.length, 2);
  assert.equal(preview.plan.downloads.length, 0);
  assert.equal(mutations, 0);
});

test('AIProfile plan distinguishes zero downloads from an unknown aggregate size', async () => {
  const textAsset = asset({ id: 'text-model', contentId: A, hash: A });
  const imageAsset = asset({ id: 'image-model', contentId: B, hash: B });
  const allMatched = await planRuntimeConfigAIProfileTransfer({
    profile: loadoutProfile(B),
    assets: [textAsset, imageAsset],
    recipes: RECIPES,
    verifiedAssets: VERIFIED,
  });
  assert.equal(allMatched.downloads.length, 0);
  assert.equal(allMatched.totalDownloadBytes, 0);

  const unknownSize = await planRuntimeConfigAIProfileTransfer({
    profile: loadoutProfile(B),
    assets: [textAsset],
    recipes: RECIPES,
    verifiedAssets: [{ ...VERIFIED[0]!, totalSizeBytes: 0 }],
  });
  assert.equal(unknownSize.downloads.length, 1);
  assert.equal(unknownSize.downloads[0]?.sizeBytes, 0);
  assert.equal(unknownSize.totalDownloadBytes, null);
});

test('AIProfile preview counts a shared download only once', async () => {
  const profile = loadoutProfile(B) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  const textCapability = profile.capabilities['text.generate']!;
  const textLoadout = textCapability.loadout as { axes: readonly Record<string, unknown>[] };
  textCapability.loadout = {
    ...textLoadout,
    axes: [{
      slotId: 'model',
      contentId: B,
      expectedHash: B,
    }],
  };
  const imageCapability = profile.capabilities['image.generate']!;
  const imageLoadout = imageCapability.loadout as { axes: readonly Record<string, unknown>[] };
  imageCapability.loadout = {
    ...imageLoadout,
    axes: [{
      slotId: 'main',
      contentId: B,
      expectedHash: B,
      source: { repo: 'example/shared', revision: 'main', file: 'model.gguf', sizeBytes: 200 },
    }],
  };
  const recipes = [
    recipe({ id: 'text-recipe', capability: 'text.generate', slots: [{ id: 'model', contentId: B, variantId: 'shared-text-unavailable' }] }),
    recipe({ id: 'image-recipe', capability: 'image.generate', slots: [{ id: 'main', contentId: B, variantId: 'shared-image-unavailable' }] }),
  ];
  const verified: NimiRuntimeLocalVerifiedAssetDescriptor[] = [];
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: profile as never,
    assets: [],
    recipes,
    verifiedAssets: verified,
  });
  assert.equal(plan.downloads.length, 1);
  assert.equal(plan.totalDownloadBytes, 200);
});

test('content-only occurrences do not create conflicting acquisition intent for shared content', async () => {
  const profile = loadoutProfile(B) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  const textCapability = profile.capabilities['text.generate']!;
  const textLoadout = textCapability.loadout as { axes: readonly Record<string, unknown>[] };
  textCapability.loadout = {
    ...textLoadout,
    axes: [{ slotId: 'model', contentId: B, expectedHash: C }],
  };
  const recipes = [
    recipe({ id: 'text-recipe', capability: 'text.generate', slots: [{ id: 'model', contentId: B, variantId: 'unavailable-text' }] }),
    recipe({ id: 'image-recipe', capability: 'image.generate', slots: [{ id: 'main', contentId: B, variantId: 'unavailable-image' }] }),
  ];
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: profile as never,
    assets: [],
    recipes,
    verifiedAssets: [],
  });
  assert.equal(plan.downloads.length, 1);
  assert.equal(plan.downloads[0]?.capabilityContract, 'image.generate');
});

test('AIProfile plan fails closed when one content identity has conflicting acquisition intent', async () => {
  const profile = loadoutProfile(B) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  const textCapability = profile.capabilities['text.generate']!;
  const textLoadout = textCapability.loadout as { axes: readonly Record<string, unknown>[] };
  textCapability.loadout = {
    ...textLoadout,
    axes: [{
      slotId: 'model',
      contentId: B,
      expectedHash: B,
      source: { repo: 'example/shared-text', revision: 'main', file: 'model.gguf', sizeBytes: 200 },
    }],
  };
  const recipes = [
    recipe({ id: 'text-recipe', capability: 'text.generate', slots: [{ id: 'model', contentId: B, variantId: 'shared-text-v1' }] }),
    recipe({ id: 'image-recipe', capability: 'image.generate', slots: [{ id: 'main', contentId: B, variantId: 'shared-image-v1' }] }),
  ];
  const verified = [
    {
      templateId: 'shared-text-v1', title: 'Shared text', contentId: B,
      repo: 'example/shared-text', revision: 'main', entry: 'model.gguf', files: ['model.gguf'],
      hashes: { 'model.gguf': B }, totalSizeBytes: 200,
    },
    {
      templateId: 'shared-image-v1', title: 'Shared image', contentId: B,
      repo: 'example/image', revision: 'main', entry: 'model.gguf', files: ['model.gguf'],
      hashes: { 'model.gguf': B }, totalSizeBytes: 200,
    },
  ] as unknown as NimiRuntimeLocalVerifiedAssetDescriptor[];
  await assert.rejects(
    planRuntimeConfigAIProfileTransfer({ profile: profile as never, assets: [], recipes, verifiedAssets: verified }),
    /conflicting acquisition intent/u,
  );
  const installed = await planRuntimeConfigAIProfileTransfer({
    profile: profile as never,
    assets: [asset({ id: 'shared-model', contentId: B, hash: B })],
    recipes,
    verifiedAssets: verified,
  });
  assert.deepEqual(installed.capabilities.map(cap => cap.axes[0]?.state), ['matched', 'matched']);
  assert.deepEqual(installed.downloads, []);
});

test('AIProfile plan keeps a rejected portable source and rejects a conflicting shared acquisition before network', async () => {
  const profile = loadoutProfile(C) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  const textCapability = profile.capabilities['text.generate']!;
  const textLoadout = textCapability.loadout as { axes: readonly Record<string, unknown>[] };
  textCapability.loadout = {
    ...textLoadout,
    axes: [{
      slotId: 'model',
      contentId: B,
      expectedHash: C,
      source: { repo: 'example/other', revision: 'main', file: 'config.json', sizeBytes: 200 },
    }],
  };
  const recipes = [
    recipe({ id: 'text-recipe', capability: 'text.generate', slots: [{ id: 'model', contentId: B, variantId: 'missing-text' }] }),
    recipe({ id: 'image-recipe', capability: 'image.generate', slots: [{ id: 'main', contentId: B, variantId: 'image-v1' }] }),
  ];

  await assert.rejects(
    planRuntimeConfigAIProfileTransfer({
      profile: profile as never,
      assets: [],
      recipes,
      verifiedAssets: VERIFIED,
    }),
    /conflicting acquisition intent/u,
  );
});

test('preview includes each required source-backed download', async () => {
  const profile = loadoutProfile(B) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  const textCapability = profile.capabilities['text.generate']!;
  const textLoadout = textCapability.loadout as { axes: readonly Record<string, unknown>[] };
  textCapability.loadout = {
    ...textLoadout,
    axes: textLoadout.axes.map((axis) => ({
      ...axis,
      source: { repo: 'example/text', revision: 'main', file: 'model.gguf', sizeBytes: 100 },
    })),
  };
  const recipes = RECIPES.map((item) => ({
    ...item,
    slots: item.slots.map((slot) => ({ ...slot, recommendedContentIds: [], recommendedVariantIds: [] })),
  }));
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: profile as never,
    assets: [],
    recipes,
    verifiedAssets: [],
  });
  assert.equal(plan.downloads.length, 2);
});

test('a multi-file sibling hash cannot satisfy the declared source-file integrity', async () => {
  const textAsset = asset({ id: 'text-model', contentId: A, hash: A });
  const imageAsset: NimiRuntimeModelAssetRecord = {
    ...asset({ id: 'image-model', contentId: B, hash: B }),
    files: [
      { relativePath: 'model.gguf', sha256: normalizeTestHash(B), sizeBytes: 100, nonExecutableContent: false },
      { relativePath: 'config.json', sha256: normalizeTestHash(C), sizeBytes: 20, nonExecutableContent: false },
    ],
    totalSizeBytes: 120,
  };
  const existingPlan = await planRuntimeConfigAIProfileTransfer({
    profile: loadoutProfile(C),
    assets: [textAsset, imageAsset],
    recipes: RECIPES,
    verifiedAssets: VERIFIED,
  });
  assert.equal(
    existingPlan.capabilities.find((item) => item.capabilityContract === 'image.generate')?.axes[0]?.state,
    'hash-mismatch',
  );
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: loadoutProfile(C),
    assets: [textAsset],
    recipes: RECIPES,
    verifiedAssets: VERIFIED,
  });
  const plannedAxis = plan.capabilities.find((item) => item.capabilityContract === 'image.generate')?.axes[0];
  assert.equal(plannedAxis?.state, 'content-only');
  assert.equal(plannedAxis?.reasonCode, 'AI_PROFILE_MODEL_SOURCE_REQUIRED');
  assert.equal(plan.downloads.length, 0);
});

test('declared integrity follows source.file even when it is not the ModelAsset entry', async () => {
  const profile = loadoutProfile(C) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  const imageCapability = profile.capabilities['image.generate']!;
  const imageLoadout = imageCapability.loadout as { axes: readonly Record<string, unknown>[] };
  imageCapability.loadout = {
    ...imageLoadout,
    axes: [{
      slotId: 'main',
      contentId: B,
      expectedHash: C,
      source: { repo: 'example/image', revision: 'main', file: 'config.json', sizeBytes: 120 },
    }],
  };
  const imageAsset: NimiRuntimeModelAssetRecord = {
    ...asset({ id: 'image-model', contentId: B, hash: B }),
    files: [
      { relativePath: 'model.gguf', sha256: normalizeTestHash(B), sizeBytes: 100, nonExecutableContent: false },
      { relativePath: 'config.json', sha256: normalizeTestHash(C), sizeBytes: 20, nonExecutableContent: false },
    ],
    totalSizeBytes: 120,
  };
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: profile as never,
    assets: [asset({ id: 'text-model', contentId: A, hash: A }), imageAsset],
    recipes: RECIPES,
    verifiedAssets: VERIFIED,
  });
  assert.equal(
    plan.capabilities.find((item) => item.capabilityContract === 'image.generate')?.axes[0]?.state,
    'matched',
  );
});

test('an unknown recipe requires an upgrade before preparation', async () => {
  const profile = loadoutProfile(B) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  profile.capabilities['image.generate']!.loadout = {
    ...(profile.capabilities['image.generate']!.loadout as object),
    recipeId: 'future-image-recipe',
  };
  const plan = await planRuntimeConfigAIProfileTransfer({ profile: profile as never, assets: [], recipes: RECIPES, verifiedAssets: VERIFIED });
  assert.equal(plan.capabilities.find((item) => item.capabilityContract === 'image.generate')?.reasonCode, 'AI_PROFILE_RECIPE_UPGRADE_REQUIRED');
});

test('Profile supportedFeatures drift from the current Recipe fails closed', async () => {
  const profile = loadoutProfile(B) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  const image = profile.capabilities['image.generate']!;
  image.implementation = {
    ...(image.implementation as object),
    supportedFeatures: ['output.image'],
  };
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: profile as never,
    assets: [],
    recipes: RECIPES,
    verifiedAssets: VERIFIED,
  });
  const capability = plan.capabilities.find((item) => item.capabilityContract === 'image.generate');
  assert.equal(capability?.state, 'upgrade-required');
  assert.equal(capability?.reasonCode, 'AI_PROFILE_RECIPE_IMPLEMENTATION_MISMATCH');
});

test('content-only axis becomes matched on a later inventory replan', async () => {
  const profile = loadoutProfile(B) as unknown as { capabilities: Record<string, Record<string, unknown>> };
  const image = profile.capabilities['image.generate']!;
  const loadout = image.loadout as { axes: readonly Record<string, unknown>[] };
  image.loadout = {
    ...loadout,
    axes: loadout.axes.map((axis) =>
      Object.fromEntries(Object.entries(axis).filter(([key]) => key !== 'source')),
    ),
  };
  const textAsset = asset({ id: 'text-model', contentId: A, hash: A });
  const initial = await planRuntimeConfigAIProfileTransfer({
    profile: profile as never,
    assets: [textAsset],
    recipes: RECIPES,
    verifiedAssets: VERIFIED,
  });
  const axis = initial.capabilities.find((item) => item.capabilityContract === 'image.generate')?.axes[0];
  assert.equal(axis?.state, 'content-only');
  assert.equal(axis?.reasonCode, 'AI_PROFILE_MODEL_SOURCE_REQUIRED');
  assert.equal(initial.downloads.length, 0);
  const importedLater = asset({ id: 'image-imported-later', contentId: B, hash: B });
  const resumed = await planRuntimeConfigAIProfileTransfer({
    profile: initial.profile,
    assets: [textAsset, importedLater],
    recipes: RECIPES,
    verifiedAssets: VERIFIED,
  });
  assert.equal(
    resumed.capabilities.find((item) => item.capabilityContract === 'image.generate')?.axes[0]?.state,
    'matched',
  );
  assert.equal(resumed.downloads.length, 0);
});

test('multi-file export preserves verified acquisition while manual content stays unresolved', async () => {
  const multiFileAsset = (
    id: string,
    contentId: string,
    entryHash: string,
    siblingHash: string,
    provenance?: Record<string, unknown>,
  ): NimiRuntimeModelAssetRecord => ({
    ...asset({ id, contentId, hash: entryHash, provenance }),
    entry: 'model.safetensors',
    files: [
      { relativePath: 'model.safetensors', sha256: normalizeTestHash(entryHash), sizeBytes: 100, nonExecutableContent: false },
      { relativePath: 'config.json', sha256: normalizeTestHash(siblingHash), sizeBytes: 20, nonExecutableContent: false },
    ],
    totalSizeBytes: 120,
  });
  const catalog = multiFileAsset('catalog-multi', C, A, B, {
    source_repo: 'example/catalog-multi', source_revision: 'catalog-revision', catalog_template_id: 'catalog-multi-template',
  });
  const provenance = {
    ...multiFileAsset('provenance-multi', D, B, C, {
      source_repo: 'example/provenance-multi', source_revision: 'provenance-revision',
    }),
    catalogVerification: 'not_matched' as const,
    catalogVerified: false,
  };
  const manual = multiFileAsset('manual-multi', E, C, A);
  const recipes = [
    recipe({ id: 'catalog-multi-recipe', capability: 'text.generate', slots: [{ id: 'model', contentId: C, variantId: 'catalog-multi-template' }] }),
    recipe({ id: 'provenance-multi-recipe', capability: 'image.generate', slots: [{ id: 'main', contentId: D, variantId: 'unavailable-recommendation' }] }),
    recipe({ id: 'manual-multi-recipe', capability: 'audio.synthesize', slots: [{ id: 'voice', contentId: E, variantId: 'manual-unavailable' }] }),
  ];
  const loadoutFor = (recipeValue: NimiLoadoutRecipe, assetValue: NimiRuntimeModelAssetRecord): NimiMachineLoadout => ({
    ...committedLoadout(recipeValue.capabilityContract, `loadout:${recipeValue.recipeId}`),
    recipeId: recipeValue.recipeId,
    implementation: recipeValue.implementation,
    modelAxes: [{
      slotId: recipeValue.slots[0]!.slotId,
      displayLabel: recipeValue.slots[0]!.displayLabel,
      modelAssetId: assetValue.modelAssetId,
      expectedContentId: assetValue.contentId,
      recipeCompatible: true,
      reasons: [],
      presence: recipeValue.slots[0]!.presence,
      conditionalFeatures: recipeValue.slots[0]!.conditionalFeatures,
      resolution: 'configured',
    }],
  });
  const exported = exportRuntimeConfigAIProfileFromLoadouts({
    profileId: 'profile.multi-file',
    title: 'Multi-file portability',
    loadouts: [loadoutFor(recipes[0]!, catalog), loadoutFor(recipes[1]!, provenance), loadoutFor(recipes[2]!, manual)],
    assets: [catalog, provenance, manual],
  });
  const catalogAxis = exported.profile.capabilities['text.generate'];
  const provenanceAxis = exported.profile.capabilities['image.generate'];
  const manualAxis = exported.profile.capabilities['audio.synthesize'];
  assert.ok(catalogAxis?.route === 'local' && catalogAxis.loadout?.axes[0]?.source);
  assert.ok(provenanceAxis?.route === 'local' && provenanceAxis.loadout?.axes[0]?.source);
  assert.ok(manualAxis?.route === 'local' && !manualAxis.loadout?.axes[0]?.source);

  const verified = [
    {
      templateId: 'catalog-multi-template', contentId: C, repo: 'example/catalog-multi', revision: 'catalog-revision', entry: 'model.safetensors',
      files: ['config.json', 'model.safetensors'], hashes: { 'model.safetensors': A, 'config.json': B }, totalSizeBytes: 120,
    },
    {
      templateId: 'provenance-source-template', contentId: D, repo: 'example/provenance-multi', revision: 'provenance-revision', entry: 'model.safetensors',
      files: ['config.json', 'model.safetensors'], hashes: { 'model.safetensors': B, 'config.json': C }, totalSizeBytes: 120,
    },
  ] as unknown as NimiRuntimeLocalVerifiedAssetDescriptor[];
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: exported.profile,
    assets: [],
    recipes,
    verifiedAssets: verified,
  });
  assert.equal(plan.networkStarted, false);
  assert.deepEqual([...plan.downloads.map((axis) => axis.templateId)].sort(), ['catalog-multi-template', 'provenance-source-template']);
  const manualPlanAxis = plan.capabilities.find((item) => item.capabilityContract === 'audio.synthesize')?.axes[0];
  assert.equal(manualPlanAxis?.state, 'content-only');
  assert.equal(manualPlanAxis?.reasonCode, 'AI_PROFILE_MODEL_SOURCE_REQUIRED');
});

test('canonical multi-file acquisition accepts a declared source file that is not the bundle entry', async () => {
  const hashes = { 'config.json': B, 'model.safetensors': A };
  const contentId = canonicalBundleContentId(hashes);
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: portableMultiFileProfile(contentId, B, 'config.json'),
    assets: [],
    recipes: RECIPES,
    verifiedAssets: [verifiedMultiFileDescriptor('matching-multi-file', contentId, hashes)],
  });

  const axis = plan.capabilities[0]?.axes[0];
  assert.equal(axis?.state, 'download-required');
  assert.equal(axis?.templateId, 'matching-multi-file');
  assert.equal(plan.downloads.length, 1);
});

test('canonical multi-file acquisition selects the descriptor with the complete content identity', async () => {
  const expectedHashes = { 'config.json': B, 'model.safetensors': A };
  const conflictingHashes = { 'config.json': C, 'model.safetensors': A };
  const contentId = canonicalBundleContentId(expectedHashes);
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: portableMultiFileProfile(contentId, A, 'model.safetensors'),
    assets: [],
    recipes: RECIPES,
    verifiedAssets: [
      verifiedMultiFileDescriptor('wrong-aggregate', canonicalBundleContentId(conflictingHashes), conflictingHashes),
      verifiedMultiFileDescriptor('matching-aggregate', contentId, expectedHashes),
    ],
  });

  const axis = plan.capabilities[0]?.axes[0];
  assert.equal(axis?.state, 'download-required');
  assert.equal(axis?.templateId, 'matching-aggregate');
  assert.equal(plan.downloads.length, 1);
});

test('canonical multi-file acquisition stays content-only when no complete content identity matches', async () => {
  const expectedHashes = { 'config.json': B, 'model.safetensors': A };
  const conflictingHashes = { 'config.json': B, 'model.safetensors': C };
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: portableMultiFileProfile(canonicalBundleContentId(expectedHashes), B, 'config.json'),
    assets: [],
    recipes: RECIPES,
    verifiedAssets: [
      verifiedMultiFileDescriptor('wrong-aggregate', canonicalBundleContentId(conflictingHashes), conflictingHashes),
    ],
  });

  const axis = plan.capabilities[0]?.axes[0];
  assert.equal(axis?.state, 'content-only');
  assert.equal(axis?.reasonCode, 'AI_PROFILE_MODEL_SOURCE_REQUIRED');
  assert.equal(plan.downloads.length, 0);
});

function portableMultiFileProfile(contentId: string, expectedHash: string, file: string) {
  return {
    profileId: 'profile.portable-multi-file',
    title: 'Portable multi-file profile',
    capabilities: {
      'image.generate': {
        route: 'local',
        requiredFeatures: [],
        implementation: {
          implementationId: 'local.test',
          driverId: 'driver.test',
          driverDialect: 'image-recipe/v1',
          supportedFeatures: [],
        },
        loadout: {
          recipeId: 'image-recipe',
          axes: [{
            slotId: 'main',
            contentId,
            expectedHash,
            source: { repo: 'example/portable-multi', revision: 'revision-1', file, sizeBytes: 120 },
          }],
          options: { steps: 4 },
        },
      },
    },
  } as const;
}

function verifiedMultiFileDescriptor(
  templateId: string,
  contentId: string,
  hashes: Readonly<Record<string, string>>,
): NimiRuntimeLocalVerifiedAssetDescriptor {
  return {
    templateId,
    contentId,
    repo: 'example/portable-multi',
    revision: 'revision-1',
    entry: 'model.safetensors',
    files: ['config.json', 'model.safetensors'],
    hashes: { ...hashes },
    totalSizeBytes: 120,
  } as unknown as NimiRuntimeLocalVerifiedAssetDescriptor;
}

function canonicalBundleContentId(hashes: Readonly<Record<string, string>>): `sha256:${string}` {
  const digest = createHash('sha256');
  for (const relativePath of Object.keys(hashes).sort()) {
    digest.update(Buffer.from(normalizeTestHash(hashes[relativePath]!), 'hex'));
  }
  return `sha256:${digest.digest('hex')}`;
}

function normalizeTestHash(value: string): string {
  return value.replace('sha256:', '');
}

test('Loadout export strips machine ids and emits provenance-backed or content-only axes', () => {
  const catalog = asset({
    id: 'machine-private-catalog',
    contentId: A,
    hash: A,
    provenance: { source_repo: 'example/text', source_revision: 'main' },
  });
  const manual = asset({ id: 'machine-private-manual', contentId: B, hash: B });
  const text = { ...committedLoadout('text.generate', 'private-loadout-text'), modelAxes: [{ slotId: 'model', displayLabel: 'model', modelAssetId: catalog.modelAssetId, expectedContentId: A, recipeCompatible: true, reasons: [], presence: 'required' as const, conditionalFeatures: [], resolution: 'configured' as const }] };
  const image = { ...committedLoadout('image.generate', 'private-loadout-image'), modelAxes: [{ slotId: 'main', displayLabel: 'main', modelAssetId: manual.modelAssetId, expectedContentId: B, recipeCompatible: true, reasons: [], presence: 'required' as const, conditionalFeatures: [], resolution: 'configured' as const }] };
  const exported = exportRuntimeConfigAIProfileFromLoadouts({ profileId: 'profile.exported', title: 'Exported', loadouts: [text, image], assets: [catalog, manual] });
  assert.doesNotMatch(exported.artifactJson, /machine-private|modelAssetId|loadoutId/u);
  assert.equal(exported.profile.capabilities['text.generate']?.route, 'local');
  const textCapability = exported.profile.capabilities['text.generate'];
  const imageCapability = exported.profile.capabilities['image.generate'];
  assert.ok(textCapability?.route === 'local' && textCapability.loadout?.axes[0]?.source);
  assert.ok(imageCapability?.route === 'local' && !imageCapability.loadout?.axes[0]?.source);
});

test('Loadout export omits not-configured optional axes but still fails on a configured axis without a verified asset', () => {
  const main = asset({
    id: 'machine-private-main',
    contentId: A,
    hash: A,
    provenance: { source_repo: 'example/text', source_revision: 'main' },
  });
  const withEmptyOptional = {
    ...committedLoadout('text.generate', 'private-loadout-text-only'),
    modelAxes: [
      { slotId: 'main.gguf', displayLabel: 'Main model', modelAssetId: main.modelAssetId, expectedContentId: A, recipeCompatible: true, reasons: [], presence: 'required' as const, conditionalFeatures: [], resolution: 'configured' as const },
      { slotId: 'companion.mmproj', displayLabel: 'Vision projector', modelAssetId: '', expectedContentId: '', recipeCompatible: true, reasons: [], presence: 'optional-conditional' as const, conditionalFeatures: ['input.image'], resolution: 'not-configured' as const },
    ],
  };
  const exported = exportRuntimeConfigAIProfileFromLoadouts({ profileId: 'profile.text-only', title: 'Text only', loadouts: [withEmptyOptional], assets: [main] });
  const capability = exported.profile.capabilities['text.generate'];
  assert.ok(capability?.route === 'local');
  assert.deepEqual(capability.loadout?.axes.map((axis) => axis.slotId), ['main.gguf']);

  const missingAsset = {
    ...committedLoadout('text.generate', 'private-loadout-missing-asset'),
    modelAxes: [{ slotId: 'main.gguf', displayLabel: 'Main model', modelAssetId: 'asset_gone', expectedContentId: A, recipeCompatible: true, reasons: [], presence: 'required' as const, conditionalFeatures: [], resolution: 'configured' as const }],
  };
  assert.throws(
    () => exportRuntimeConfigAIProfileFromLoadouts({ profileId: 'profile.broken', title: 'Broken', loadouts: [missingAsset], assets: [main] }),
    /no matching verified ModelAsset/u,
  );
});

test('Loadout export skips an unbound optional slot and fails clearly on an unbound required slot', () => {
  const main = asset({
    id: 'machine-private-main',
    contentId: A,
    hash: A,
    provenance: { source_repo: 'example/text', source_revision: 'main' },
  });
  // An optional slot can stay unbound with a resolution other than
  // 'not-configured' (e.g. 'unresolved'); it is legally absent from the
  // export instead of failing it.
  const withUnboundOptional = {
    ...committedLoadout('text.generate', 'private-loadout-optional-unbound'),
    modelAxes: [
      { slotId: 'main.gguf', displayLabel: 'Main model', modelAssetId: main.modelAssetId, expectedContentId: A, recipeCompatible: true, reasons: [], presence: 'required' as const, conditionalFeatures: [], resolution: 'configured' as const },
      { slotId: 'companion.mmproj', displayLabel: 'Vision projector', modelAssetId: '', expectedContentId: '', recipeCompatible: true, reasons: [], presence: 'optional-conditional' as const, conditionalFeatures: ['input.image'], resolution: 'unresolved' as const },
    ],
  };
  const exported = exportRuntimeConfigAIProfileFromLoadouts({
    profileId: 'profile.optional-unbound',
    title: 'Optional unbound',
    loadouts: [withUnboundOptional],
    assets: [main],
  });
  const capability = exported.profile.capabilities['text.generate'];
  assert.ok(capability?.route === 'local');
  assert.deepEqual(capability.loadout?.axes.map((axis) => axis.slotId), ['main.gguf']);

  // The exported profile parses and round-trips cleanly.
  const reparsed = parseNimiPortableAIProfile(JSON.parse(exported.artifactJson));
  assert.deepEqual(
    reparsed.capabilities['text.generate']?.route === 'local'
      ? reparseAxes(reparsed.capabilities['text.generate'])
      : [],
    ['main.gguf'],
  );

  // A required slot without a binding fails explicitly.
  const withUnboundRequired = {
    ...committedLoadout('text.generate', 'private-loadout-required-unbound'),
    modelAxes: [
      { slotId: 'main.gguf', displayLabel: 'Main model', modelAssetId: '', expectedContentId: '', recipeCompatible: true, reasons: [], presence: 'required' as const, conditionalFeatures: [], resolution: 'unresolved' as const },
    ],
  };
  assert.throws(
    () => exportRuntimeConfigAIProfileFromLoadouts({
      profileId: 'profile.required-unbound',
      title: 'Required unbound',
      loadouts: [withUnboundRequired],
      assets: [main],
    }),
    /requires a bound model but has none/u,
  );
});

function reparseAxes(capability: { loadout?: { axes: readonly { slotId: string }[] } }): string[] {
  return capability.loadout?.axes.map((axis) => axis.slotId) ?? [];
}

test('AIProfile reuses verified single-file content with a different installed filename', async () => {
  const text = asset({ id: 'text-model', contentId: A, hash: A });
  const original = asset({ id: 'image-model', contentId: B, hash: B });
  const renamed = { ...original, entry: 'renamed.gguf', files: [
    { ...original.files[0]!, relativePath: 'renamed.gguf' },
  ] };
  for (const inventory of [[renamed], [renamed, { ...original, modelAssetId: 'z-original' }]]) {
    const plan = await planRuntimeConfigAIProfileTransfer({
      profile: loadoutProfile(B), assets: [text, ...inventory], recipes: RECIPES, verifiedAssets: [],
    });
    const axis = plan.capabilities.find(cap => cap.capabilityContract === 'image.generate')?.axes[0];
    assert.equal(axis?.state, 'matched');
    assert.equal(axis?.modelAssetId, inventory.length === 1 ? 'image-model' : 'z-original');
    assert.deepEqual(plan.downloads, []);
  }
});

test('a profile with an obsolete model slot blocks only its capability before acquisition', async () => {
  const [textRecipe, imageRecipe] = RECIPES;
  const currentImage = { ...imageRecipe!, slots: [
    { ...imageRecipe!.slots[0]!, slotId: 'current-slot' },
  ] };
  const plan = await planRuntimeConfigAIProfileTransfer({
    profile: loadoutProfile(B),
    assets: [asset({ id: 'text-model', contentId: A, hash: A })],
    recipes: [textRecipe!, currentImage],
    verifiedAssets: VERIFIED,
  });
  const imagePlan = plan.capabilities.find(cap => cap.capabilityContract === 'image.generate');
  assert.equal(imagePlan?.state, 'upgrade-required');
  assert.equal(imagePlan?.reasonCode, 'AI_PROFILE_LOADOUT_SLOT_UNKNOWN');
  assert.equal(plan.capabilities.find(cap => cap.capabilityContract === 'text.generate')?.axes[0]?.state, 'matched');
  assert.deepEqual(plan.downloads, []);
});

test('two distributions containing both files bind the declared entry in either inventory order', async () => {
  const files = ['model.gguf', 'other.gguf'].map((relativePath, index) => ({
    relativePath, sha256: (index ? C : B).slice(7), sizeBytes: 100, nonExecutableContent: false,
  }));
  const exact = { ...asset({ id: 'exact', contentId: B, hash: B }), files };
  const other = { ...exact, entry: 'other.gguf', modelAssetId: 'other' };
  for (const inventory of [[exact, other], [other, exact]]) {
    const plan = await planRuntimeConfigAIProfileTransfer({ profile: loadoutProfile(B), assets: inventory, recipes: RECIPES, verifiedAssets: [] });
    assert.equal(plan.capabilities.find(cap => cap.capabilityContract === 'image.generate')?.axes[0]?.modelAssetId, 'exact');
  }
  const needsEntry = await planRuntimeConfigAIProfileTransfer({ profile: loadoutProfile(B), assets: [other], recipes: RECIPES, verifiedAssets: VERIFIED });
  assert.equal(needsEntry.capabilities.find(cap => cap.capabilityContract === 'image.generate')?.axes[0]?.state, 'download-required');
});

test('AIProfile plan matches duplicate contentId assets by declared entry and file hash regardless of inventory order', async () => {
  const otherHash = `sha256:${'9'.repeat(64)}`;
  const wrongEntry = asset({ id: 'asset-wrong-entry', contentId: B, hash: otherHash });
  const rightEntry = {
    ...asset({ id: 'asset-right-entry', contentId: B, hash: B }),
    entry: 'model.gguf',
    files: [{ relativePath: 'model.gguf', sha256: B.replace(/^sha256:/u, ''), sizeBytes: 200, nonExecutableContent: false }],
  };
  const textAsset = asset({ id: 'text-model', contentId: A, hash: A });
  for (const orderedAssets of [[textAsset, wrongEntry, rightEntry], [textAsset, rightEntry, wrongEntry]]) {
    const plan = await planRuntimeConfigAIProfileTransfer({
      profile: loadoutProfile(B),
      assets: orderedAssets,
      recipes: RECIPES,
      verifiedAssets: VERIFIED,
    });
    const imageCap = plan.capabilities.find((item) => item.capabilityContract === 'image.generate');
    assert.equal(imageCap?.axes[0]?.state, 'matched');
    assert.equal(imageCap?.axes[0]?.modelAssetId, 'asset-right-entry');
  }
});

test('export portability distinguishes auto-downloadable, local-only, uncataloged multi-file, and cataloged multi-file loadouts', () => {
  const singleHf = {
    ...asset({ id: 'asset-single-hf', contentId: A, hash: A }),
    provenance: { source_repo: 'org/single', source_revision: 'a'.repeat(40) },
  };
  const localOnly = {
    ...asset({ id: 'asset-local-only', contentId: B, hash: B }),
    provenance: { source_kind: 'local_import' },
  };
  const multiBundleId = `sha256:${'d'.repeat(64)}`;
  const entryHash = `sha256:${'e'.repeat(64)}`;
  const uncatalogedMulti = {
    ...asset({ id: 'asset-multi-uncataloged', contentId: multiBundleId, hash: entryHash }),
    entry: 'part-00001-of-00002.gguf',
    files: [
      { relativePath: 'part-00001-of-00002.gguf', sha256: 'e'.repeat(64), sizeBytes: 100, nonExecutableContent: false },
      { relativePath: 'part-00002-of-00002.gguf', sha256: 'f'.repeat(64), sizeBytes: 100, nonExecutableContent: false },
    ],
    totalSizeBytes: 200,
    provenance: { source_repo: 'org/multi', source_revision: 'b'.repeat(40) },
  };
  const loadoutWith = (modelAssetId: string, expectedContentId: string): NimiMachineLoadout => ({
    ...committedLoadout('text.generate', `loadout-${modelAssetId}`),
    modelAxes: [{
      slotId: 'main.gguf',
      displayLabel: 'Main',
      modelAssetId,
      expectedContentId,
      recipeCompatible: true,
      reasons: [],
      presence: 'required',
      conditionalFeatures: [],
      resolution: 'configured',
    }],
  });

  assert.deepEqual(
    classifyRuntimeConfigLoadoutExportPortability({ loadout: loadoutWith(singleHf.modelAssetId, A), assets: [singleHf], verifiedAssets: [] }),
    { status: 'auto-downloadable', manualSlotIds: [], reason: 'all-downloadable' },
  );
  assert.deepEqual(
    classifyRuntimeConfigLoadoutExportPortability({ loadout: loadoutWith(localOnly.modelAssetId, B), assets: [localOnly], verifiedAssets: [] }),
    { status: 'manual-import-required', manualSlotIds: ['main.gguf'], reason: 'missing-source' },
  );
  assert.deepEqual(
    classifyRuntimeConfigLoadoutExportPortability({ loadout: loadoutWith(uncatalogedMulti.modelAssetId, multiBundleId), assets: [uncatalogedMulti], verifiedAssets: [] }),
    { status: 'manual-import-required', manualSlotIds: ['main.gguf'], reason: 'uncataloged-multifile' },
  );
  const catalogedVerified = [{
    templateId: 'catalog.multi.v1',
    assetId: 'catalog.multi.v1',
    title: 'Multi bundle',
    repo: 'org/multi',
    revision: 'b'.repeat(40),
    entry: 'part-00001-of-00002.gguf',
    contentId: multiBundleId,
    files: ['part-00001-of-00002.gguf', 'part-00002-of-00002.gguf'],
    hashes: { 'part-00001-of-00002.gguf': 'e'.repeat(64), 'part-00002-of-00002.gguf': 'f'.repeat(64) },
    totalSizeBytes: 200,
  }] as unknown as NimiRuntimeLocalVerifiedAssetDescriptor[];
  assert.deepEqual(
    classifyRuntimeConfigLoadoutExportPortability({ loadout: loadoutWith(uncatalogedMulti.modelAssetId, multiBundleId), assets: [uncatalogedMulti], verifiedAssets: catalogedVerified }),
    { status: 'auto-downloadable', manualSlotIds: [], reason: 'all-downloadable' },
  );
});
