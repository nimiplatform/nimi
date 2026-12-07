import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState } from 'react';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';

import type {
  NimiLoadoutRecipe,
  NimiMachineLoadout,
  NimiMachineLoadouts,
} from '@nimiplatform/sdk/runtime';
import {
  parseNimiPortableAIProfile,
  type NimiCapabilityAIConfig,
} from '@nimiplatform/sdk/ai';
import type { ProviderCatalogEntry } from '@nimiplatform/sdk/runtime/wire-types';
import type { AIProfileAuthoringViewProps } from '../src/shell/renderer/features/runtime-config/runtime-config-page-profile-authoring.js';
import {
  changeRuntimeConfigAIProfileCapabilityContract,
  createRuntimeConfigAIProfileAuthoringState,
  exportRuntimeConfigAIProfileAuthoring,
  importRuntimeConfigAIProfileAuthoring,
  inspectRuntimeConfigAIProfileAuthoring,
  loadRuntimeConfigAIProfileAuthoringCurrentProjection,
  projectRuntimeConfigAIProfileAuthoringMachine,
  reconcileRuntimeConfigAIProfileRecipes,
  reduceRuntimeConfigAIProfileAuthoringState,
  runtimeConfigAIProfileRecipeCandidates,
  type RuntimeConfigAIProfileAuthoringCurrentProjection,
  type RuntimeConfigAIProfileAuthoringDraft,
  type RuntimeConfigAIProfileAuthoringState,
} from '../src/shell/renderer/features/runtime-config/runtime-config-profile-authoring-state.js';
import {
  changeLocale,
  initI18n,
} from '../src/shell/renderer/i18n/index.js';

(globalThis as { React?: typeof React }).React = React;

// Radix selects DOM effects when its module is loaded. Set up the browser
// environment before importing the view, not only before mounting it.
const browserDom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: browserDom.window });
Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: browserDom.window.document });
const { AIProfileAuthoringView, selectableDialectsFromProviderCatalog } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-profile-authoring.js');

const noop = () => undefined;

const TEXT_RECIPE: NimiLoadoutRecipe = Object.freeze({
  recipeId: 'recipe.desktop.text',
  revision: 'r7',
  title: 'Desktop text recipe',
  capabilityContract: 'text.generate',
  implementation: Object.freeze({
    implementationId: 'local.desktop.text',
    driverId: 'nimi.runtime.driver.desktop-text',
    driverDialect: 'desktop/text/v7',
  }),
  defaultOptions: Object.freeze({ contextSize: 4096, execution: { mode: 'balanced' } }),
  implementationSupportedFeatures: Object.freeze(['input.image']),
  applicability: 'supported',
  reasons: Object.freeze([]),
  slots: Object.freeze([
    Object.freeze({
      slotId: 'main.weights',
      displayLabel: 'Main weights',
      recommendedContentIds: Object.freeze(['sha256:desktop-main']),
      recommendedVariantIds: Object.freeze(['desktop-main-q4']),
      offers: Object.freeze([{
        candidate: Object.freeze({
          offerRef: 'offer:desktop-main-q4',
          sourceLabel: 'model-index',
          title: 'Desktop main',
          description: '',
          categories: Object.freeze(['chat']),
          variantLabel: 'Q4',
          tags: Object.freeze([]),
          verified: true,
          installed: false,
          installable: true,
        }),
        applicability: 'supported',
        reasons: Object.freeze([]),
      }]),
      applicability: 'supported',
      reasons: Object.freeze([]),
      modelContract: Object.freeze({ format: 'desktop-bundle', architecture: 'text-v7' }),
      presence: 'required',
      conditionalFeatures: Object.freeze([]),
    }),
    Object.freeze({
      slotId: 'vision.adapter',
      displayLabel: 'Vision adapter',
      recommendedContentIds: Object.freeze([]),
      recommendedVariantIds: Object.freeze([]),
      offers: Object.freeze([]),
      applicability: 'unknown',
      reasons: Object.freeze([]),
      modelContract: Object.freeze({ format: 'desktop-projector' }),
      presence: 'optional-conditional',
      conditionalFeatures: Object.freeze(['input.image']),
    }),
  ]),
});

const ALT_TEXT_RECIPE: NimiLoadoutRecipe = Object.freeze({
  ...TEXT_RECIPE,
  recipeId: 'recipe.desktop.text-alt',
  revision: 'r2',
  title: 'Alternative text recipe',
  implementation: Object.freeze({
    implementationId: 'local.desktop.text-alt',
    driverId: 'nimi.runtime.driver.desktop-text-alt',
    driverDialect: 'desktop/text-alt/v2',
  }),
  defaultOptions: Object.freeze({ contextSize: 16384, futureOption: true }),
  implementationSupportedFeatures: Object.freeze([]),
  slots: Object.freeze([
    Object.freeze({
      slotId: 'bundle.primary',
      displayLabel: 'Primary bundle',
      recommendedContentIds: Object.freeze([]),
      recommendedVariantIds: Object.freeze([]),
      offers: Object.freeze([]),
      applicability: 'unknown',
      reasons: Object.freeze([]),
      modelContract: Object.freeze({ format: 'alt-bundle' }),
      presence: 'required',
      conditionalFeatures: Object.freeze([]),
    }),
  ]),
});

const MULTI_AXIS_RECIPE: NimiLoadoutRecipe = Object.freeze({
  ...TEXT_RECIPE,
  recipeId: 'recipe.desktop.media',
  revision: 'r1',
  title: 'Multi-axis media recipe',
  capabilityContract: 'media.compose',
  implementation: Object.freeze({
    implementationId: 'local.desktop.media-compose',
    driverId: 'nimi.runtime.driver.media-compose',
    driverDialect: 'desktop/media-compose/v1',
  }),
  defaultOptions: Object.freeze({ quality: 'preview' }),
  implementationSupportedFeatures: Object.freeze(['input.audio', 'input.image']),
  slots: Object.freeze([
    ...TEXT_RECIPE.slots,
    Object.freeze({
      slotId: 'audio.vocoder',
      displayLabel: 'Audio vocoder',
      recommendedContentIds: Object.freeze([]),
      recommendedVariantIds: Object.freeze([]),
      offers: Object.freeze([]),
      applicability: 'unknown',
      reasons: Object.freeze([]),
      modelContract: Object.freeze({ format: 'vocoder-bundle' }),
      presence: 'required',
      conditionalFeatures: Object.freeze([]),
    }),
  ]),
});

const RECIPES = Object.freeze([TEXT_RECIPE, ALT_TEXT_RECIPE, MULTI_AXIS_RECIPE]);
const SAME_IMPLEMENTATION_RECIPE: NimiLoadoutRecipe = {
  ...TEXT_RECIPE, recipeId: 'recipe.desktop.text.same-implementation', title: 'Same implementation, different Recipe',
  defaultOptions: { contextSize: 32768 },
};

function validTextDraft(): RuntimeConfigAIProfileAuthoringDraft {
  let state = createRuntimeConfigAIProfileAuthoringState();
  state = reduceRuntimeConfigAIProfileAuthoringState(state, {
    type: 'recipes-loaded',
    recipes: RECIPES,
  });
  return {
    ...state.draft,
    profileId: 'profile.desktop-authoring-test',
    title: 'Desktop authoring test',
    descriptionIncluded: true,
    description: 'Portable authoring round trip',
    provenanceJson: '{"publisher":"example.test","source":"desktop-authoring"}',
    licenseJson: '"Apache-2.0"',
    displayMetadataJson: '{"category":"test"}',
    capabilities: state.draft.capabilities.map((capability) => ({
      ...capability,
      requiredFeaturesText: 'input.image',
      defaultsJson: '{"temperature":0.4}',
      local: {
        ...capability.local,
        portableConfigJson: '{"contextSize":8192,"execution":{"mode":"balanced"}}',
      },
    })),
  };
}

function currentProjection(): RuntimeConfigAIProfileAuthoringCurrentProjection {
  return {
    appId: 'nimi.desktop',
    appAIConfig: {
      owner: { owner: { oneofKind: 'app', app: { appId: 'nimi.desktop' } } },
      capabilities: [],
    },
    sharedAIConfig: {
      owner: {
        owner: {
          oneofKind: 'runtimeLocalAgentSubsystem',
          runtimeLocalAgentSubsystem: {},
        },
      },
      capabilities: [],
    },
    machine: {
      loadouts: [{
        loadoutId: 'loadout-current-text-only',
        capabilityContract: 'text.generate',
        implementation: { ...TEXT_RECIPE.implementation },
        portableConfig: {},
        implementationSupportedFeatures: ['input.image'],
        configuredFeatures: [],
        requirementResolution: 'configured',
      }],
      selections: [{
        capabilityContract: 'text.generate',
        loadoutId: 'loadout-current-text-only',
      }],
    },
    recipes: RECIPES,
  };
}

function stateWithDraft(draft: RuntimeConfigAIProfileAuthoringDraft): RuntimeConfigAIProfileAuthoringState {
  return {
    ...createRuntimeConfigAIProfileAuthoringState(),
    draft,
  };
}

function renderAuthoring(
  state: RuntimeConfigAIProfileAuthoringState,
  projection: RuntimeConfigAIProfileAuthoringCurrentProjection | null = currentProjection(),
  overrides: Partial<AIProfileAuthoringViewProps> = {},
): string {
  return renderToStaticMarkup(
    <AIProfileAuthoringView
      state={state}
      inspection={inspectRuntimeConfigAIProfileAuthoring(state.draft, projection)}
      projectionStatus={projection ? 'ready' : 'loading'}
      projectionTechnicalError=""
      recipes={projection?.recipes ?? []}
      onDraftChange={noop}
      onImportFile={noop}
      onExport={noop}
      onReloadProjection={noop}
      {...overrides}
    />,
  );
}

test.before(async () => {
  await initI18n();
  await changeLocale('en');
});

test('Recipe-loaded authoring imports, edits, and exports one SDK-validated portable round trip', () => {
  const draft = validTextDraft();
  const exported = exportRuntimeConfigAIProfileAuthoring(draft, RECIPES);
  const importedDraft = importRuntimeConfigAIProfileAuthoring(exported.artifactJson, RECIPES);
  const reexported = exportRuntimeConfigAIProfileAuthoring(importedDraft, RECIPES);

  assert.deepEqual(
    parseNimiPortableAIProfile(reexported.artifactJson),
    parseNimiPortableAIProfile(exported.artifactJson),
  );
  assert.equal(exported.fileName, 'profile.desktop-authoring-test.ai-profile.json');
  assert.equal(importedDraft.capabilities[0]?.local.recipeId, TEXT_RECIPE.recipeId);

  let state = createRuntimeConfigAIProfileAuthoringState();
  state = reduceRuntimeConfigAIProfileAuthoringState(state, {
    type: 'recipes-loaded',
    recipes: RECIPES,
  });
  assert.equal(state.draft.capabilities[0]?.capabilityContract, 'text.generate');
  assert.equal(
    state.draft.capabilities[0]?.local.portableConfigJson,
    JSON.stringify(TEXT_RECIPE.defaultOptions, null, 2),
  );
});

test('authored Recipe identity round-trips even when several Recipes share one implementation', () => {
  const recipes = [SAME_IMPLEMENTATION_RECIPE, ...RECIPES];
  const artifact = exportRuntimeConfigAIProfileAuthoring(validTextDraft(), recipes);
  const imported = importRuntimeConfigAIProfileAuthoring(artifact.artifactJson, recipes);
  assert.equal(imported.capabilities[0]!.local.recipeId, TEXT_RECIPE.recipeId);
  assert.deepEqual(exportRuntimeConfigAIProfileAuthoring(imported, recipes).profile, artifact.profile);
  const capability = artifact.profile.capabilities['text.generate'];
  assert.ok(capability?.route === 'local');
  assert.deepEqual(capability.loadout, { recipeId: TEXT_RECIPE.recipeId, axes: [], options: JSON.parse(validTextDraft().capabilities[0]!.local.portableConfigJson) });
  assert.throws(() => importRuntimeConfigAIProfileAuthoring(artifact.artifactJson, [SAME_IMPLEMENTATION_RECIPE]), /no unambiguous current Runtime Recipe/u);
});

test('implementation-only ambiguous import keeps all intent and requires an explicit matching Recipe', () => {
  const recipes = [SAME_IMPLEMENTATION_RECIPE, ...RECIPES];
  const profile = JSON.parse(exportRuntimeConfigAIProfileAuthoring(validTextDraft(), RECIPES).artifactJson);
  delete profile.capabilities['text.generate'].loadout;
  profile.capabilities['text.generate'].resourceOccurrences = [{ occurrenceId: 'primary', role: 'weights' }];
  const draft = importRuntimeConfigAIProfileAuthoring(JSON.stringify(profile), recipes);
  const capability = draft.capabilities[0]!;
  assert.equal(capability.local.recipeId, '');
  assert.deepEqual(JSON.parse(capability.local.portableConfigJson), profile.capabilities['text.generate'].driverPortableConfig);
  assert.deepEqual(runtimeConfigAIProfileRecipeCandidates(capability, recipes).map((recipe) => recipe.recipeId), [SAME_IMPLEMENTATION_RECIPE.recipeId, TEXT_RECIPE.recipeId]);
  assert.throws(() => exportRuntimeConfigAIProfileAuthoring(draft, recipes), /requires a current Runtime Recipe selection/u);
  const refreshed = reconcileRuntimeConfigAIProfileRecipes(draft, recipes);
  assert.equal(refreshed.capabilities[0]!.local.recipeId, '');
  assert.throws(() => exportRuntimeConfigAIProfileAuthoring(refreshed, recipes), /requires a current Runtime Recipe selection/u);
  const selected = { ...draft, capabilities: [{ ...capability, local: { ...capability.local, recipeId: TEXT_RECIPE.recipeId } }] };
  const exported = exportRuntimeConfigAIProfileAuthoring(selected, recipes).profile;
  const expected = { ...profile, capabilities: { ...profile.capabilities, 'text.generate': {
    ...profile.capabilities['text.generate'], loadout: { recipeId: TEXT_RECIPE.recipeId, axes: [], options: profile.capabilities['text.generate'].driverPortableConfig },
  } } };
  assert.deepEqual(exported, expected);
  assert.deepEqual(exportRuntimeConfigAIProfileAuthoring(importRuntimeConfigAIProfileAuthoring(JSON.stringify(exported), recipes), recipes).profile, exported);
  // A uniquely resolvable implementation-only import does not gain invented Loadout intent.
  assert.deepEqual(exportRuntimeConfigAIProfileAuthoring(importRuntimeConfigAIProfileAuthoring(JSON.stringify(profile), RECIPES), RECIPES).profile, profile);
});

test('Author Profile import and export preserve the complete portable Local intent', () => {
  const imported = parseNimiPortableAIProfile({
    profileId: 'profile.desktop-authoring-portable-intent',
    title: 'Portable intent round trip',
    capabilities: {
      'text.generate': {
        route: 'local',
        requiredFeatures: ['input.image'],
        implementation: {
          implementationId: TEXT_RECIPE.implementation.implementationId,
          driverId: TEXT_RECIPE.implementation.driverId,
          driverDialect: TEXT_RECIPE.implementation.driverDialect,
          supportedFeatures: TEXT_RECIPE.implementationSupportedFeatures,
        },
        driverPortableConfig: { contextSize: 8192 },
        resourceOccurrences: [
          { occurrenceId: 'weights.primary', role: 'weights', ordinal: 0 },
          { occurrenceId: 'vision.adapter', role: 'projector', ordinal: 1 },
        ],
        loadout: {
          recipeId: TEXT_RECIPE.recipeId,
          axes: [
            {
              slotId: 'main.weights',
              contentId: `sha256:${'a'.repeat(64)}`,
              expectedHash: `sha256:${'b'.repeat(64)}`,
              source: {
                repo: 'example/portable-text',
                revision: 'revision-1',
                file: 'model.gguf',
                sizeBytes: 1234,
              },
            },
            {
              slotId: 'vision.adapter',
              contentId: `sha256:${'c'.repeat(64)}`,
              expectedHash: `sha256:${'d'.repeat(64)}`,
            },
          ],
          options: { contextSize: 8192, vision: { enabled: true } },
        },
      },
    },
    provenance: { source: 'portable-round-trip-test' },
    license: { id: 'test-license' },
  });

  const draft = importRuntimeConfigAIProfileAuthoring(
    JSON.stringify(imported),
    RECIPES,
  );
  const reexported = parseNimiPortableAIProfile(
    exportRuntimeConfigAIProfileAuthoring(draft, RECIPES).artifactJson,
  );

  assert.deepEqual(reexported, imported);

  const refreshed = reconcileRuntimeConfigAIProfileRecipes(draft, [ALT_TEXT_RECIPE]);
  assert.deepEqual(refreshed.capabilities[0]?.local.loadout, imported.capabilities['text.generate']?.route === 'local'
    ? imported.capabilities['text.generate'].loadout
    : undefined);
  assert.throws(
    () => exportRuntimeConfigAIProfileAuthoring(refreshed, [ALT_TEXT_RECIPE]),
    /requires a current Runtime Recipe selection/u,
  );
});

test('same-ID Recipe drift fails closed until an explicit Recipe selection', () => {
  const imported = parseNimiPortableAIProfile({
    profileId: 'profile.desktop-authoring-recipe-drift',
    title: 'Recipe drift',
    capabilities: {
      'text.generate': {
        route: 'local',
        requiredFeatures: ['input.image'],
        implementation: {
          ...TEXT_RECIPE.implementation,
          supportedFeatures: TEXT_RECIPE.implementationSupportedFeatures,
        },
        driverPortableConfig: { contextSize: 8192 },
        resourceOccurrences: [{ occurrenceId: 'weights.primary', role: 'weights' }],
        loadout: {
          recipeId: TEXT_RECIPE.recipeId,
          axes: [{
            slotId: 'main.weights',
            contentId: `sha256:${'a'.repeat(64)}`,
            expectedHash: `sha256:${'b'.repeat(64)}`,
          }],
          options: { contextSize: 8192 },
        },
      },
    },
    provenance: { source: 'recipe-drift-test' },
    license: { id: 'test-license' },
  });
  const draft = importRuntimeConfigAIProfileAuthoring(JSON.stringify(imported), [TEXT_RECIPE]);
  const driftedRecipe: NimiLoadoutRecipe = Object.freeze({
    ...TEXT_RECIPE,
    revision: 'r8',
    implementation: Object.freeze({
      implementationId: 'local.desktop.text-next',
      driverId: 'nimi.runtime.driver.desktop-text-next',
      driverDialect: 'desktop/text/v8',
    }),
    implementationSupportedFeatures: Object.freeze(['input.image', 'output.json']),
  });

  const refreshed = reconcileRuntimeConfigAIProfileRecipes(draft, [driftedRecipe]);
  assert.deepEqual(
    refreshed.capabilities[0]?.local.resourceOccurrences,
    imported.capabilities['text.generate']?.route === 'local'
      ? imported.capabilities['text.generate'].resourceOccurrences
      : undefined,
  );
  assert.deepEqual(
    refreshed.capabilities[0]?.local.loadout,
    imported.capabilities['text.generate']?.route === 'local'
      ? imported.capabilities['text.generate'].loadout
      : undefined,
  );
  assert.throws(
    () => exportRuntimeConfigAIProfileAuthoring(refreshed, [driftedRecipe]),
    /explicit Runtime Recipe selection/u,
  );

  const explicitlySelected: RuntimeConfigAIProfileAuthoringDraft = {
    ...refreshed,
    capabilities: refreshed.capabilities.map((capability) => ({
      ...capability,
      local: {
        ...capability.local,
        recipeId: driftedRecipe.recipeId,
        portableConfigJson: JSON.stringify(driftedRecipe.defaultOptions, null, 2),
        resourceOccurrences: undefined,
        loadout: undefined,
      },
    })),
  };
  const exported = exportRuntimeConfigAIProfileAuthoring(
    explicitlySelected,
    [driftedRecipe],
  ).profile;
  const accepted = reconcileRuntimeConfigAIProfileRecipes(explicitlySelected, [driftedRecipe]);
  assert.deepEqual(
    exportRuntimeConfigAIProfileAuthoring(accepted, [driftedRecipe]).profile,
    exported,
  );
  const capability = exported.capabilities['text.generate'];
  assert.equal(capability?.route, 'local');
  if (capability?.route !== 'local') assert.fail('expected Local capability');
  assert.deepEqual(capability.implementation, {
    ...driftedRecipe.implementation,
    supportedFeatures: ['input.image', 'output.json'],
  });
  assert.equal(capability.resourceOccurrences, undefined);
  assert.deepEqual(capability.loadout, { recipeId: driftedRecipe.recipeId, axes: [], options: driftedRecipe.defaultOptions });
});

test('Desktop renders identity, defaults, features, and every axis from Runtime Recipe descriptors', () => {
  const html = renderAuthoring(stateWithDraft(validTextDraft()));
  assert.match(html, /Desktop text recipe \(r7\)/u);
  assert.match(html, /local\.desktop\.text/u);
  assert.match(html, /desktop\/text\/v7/u);
  assert.match(html, /main\.weights/u);
  assert.match(html, /vision\.adapter/u);
  assert.match(html, /desktop-bundle/u);
  assert.doesNotMatch(html, /llama-context-size|sd-execution-options|local-asr-driver/u);
  assert.doesNotMatch(html, /data-requirement-role|data-requirement-ordinal/u);
});

test('a new multi-axis Recipe reaches Desktop authoring without capability or Driver branches', () => {
  const base = validTextDraft();
  const changed = changeRuntimeConfigAIProfileCapabilityContract(
    base,
    base.capabilities[0]!.draftId,
    MULTI_AXIS_RECIPE.capabilityContract,
    RECIPES,
  );
  const capability = changed.capabilities[0]!;
  assert.equal(capability.local.recipeId, MULTI_AXIS_RECIPE.recipeId);
  assert.equal(
    capability.local.portableConfigJson,
    JSON.stringify(MULTI_AXIS_RECIPE.defaultOptions, null, 2),
  );
  const draft = {
    ...changed,
    capabilities: [{
      ...capability,
      requiredFeaturesText: 'input.image',
    }],
  };
  const html = renderAuthoring(stateWithDraft(draft));
  assert.match(html, /media\.compose/u);
  assert.match(html, /audio\.vocoder/u);
  assert.match(html, /vocoder-bundle/u);
  assert.equal(
    parseNimiPortableAIProfile(
      exportRuntimeConfigAIProfileAuthoring(draft, RECIPES).artifactJson,
    ).capabilities['media.compose']?.route,
    'local',
  );
});

test('AIProfile authoring derives all read-only journey actions and feature mismatch', () => {
  const inspection = inspectRuntimeConfigAIProfileAuthoring(
    validTextDraft(),
    currentProjection(),
  );
  assert.equal(inspection.status, 'valid');
  if (inspection.status !== 'valid') assert.fail('expected valid authoring inspection');
  assert.equal(inspection.model.journey?.importPreview.previewOnly, true);
  assert.equal(inspection.model.journey?.appApplyPreview.previewOnly, true);
  assert.equal(inspection.model.journey?.sharedApplyPreview.previewOnly, true);
  assert.equal(
    inspection.model.journey?.localConfigurationPreviews[0]?.decision.kind,
    'add-new',
  );
  assert.equal(
    inspection.model.journey?.selectionPreviews[0]?.branches[0].featureSubset.status,
    'feature-mismatch',
  );
  assert.equal(
    inspection.model.requirements[0]?.projection.source,
    'runtime-recipe',
  );
  assert.deepEqual(
    inspection.model.requirements[0]?.projection.requirements.map((slot) => slot.slotId),
    ['main.weights', 'vision.adapter'],
  );
});

test('unselected optional slots and unresolved sibling Loadouts preserve valid authoring', () => {
  const machine: NimiMachineLoadouts = {
    loadouts: [{
      loadoutId: 'loadout-text',
      capabilityContract: 'text.generate',
      implementation: TEXT_RECIPE.implementation,
      recipeId: TEXT_RECIPE.recipeId,
      recipeRevision: TEXT_RECIPE.revision,
      options: {},
      modelAxes: [
        { slotId: 'main.weights', displayLabel: 'Main', modelAssetId: 'main', expectedContentId: `sha256:${'a'.repeat(64)}`, recipeCompatible: true, reasons: [], presence: 'required', conditionalFeatures: [], resolution: 'configured' },
        { slotId: 'vision.adapter', displayLabel: 'Vision', modelAssetId: '', expectedContentId: '', recipeCompatible: true, reasons: [], presence: 'optional-conditional', conditionalFeatures: ['input.image'], resolution: 'not-configured' },
      ],
      recipeCustody: [],
      implementationSupportedFeatures: ['input.image'],
      configuredFeatures: [],
      textBehaviors: [],
      validationState: 'configured',
      reasons: [],
      displayName: 'Text',
      provenance: {},
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }, {
      loadoutId: 'loadout-unresolved',
      capabilityContract: 'media.compose',
      implementation: MULTI_AXIS_RECIPE.implementation,
      recipeId: MULTI_AXIS_RECIPE.recipeId,
      recipeRevision: MULTI_AXIS_RECIPE.revision,
      options: {},
      modelAxes: [],
      recipeCustody: [],
      implementationSupportedFeatures: [],
      configuredFeatures: [],
      textBehaviors: [],
      validationState: 'unresolved',
      reasons: ['MODEL_AXIS_UNRESOLVED'],
      displayName: 'Unresolved',
      provenance: {},
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }],
    selections: [],
  };
  const projection = projectRuntimeConfigAIProfileAuthoringMachine(machine);
  assert.equal(projection.loadouts.length, 2);
  assert.equal(projection.loadouts[1]?.requirementResolution, 'unresolved');
  assert.deepEqual(projection.loadouts[0]?.loadout?.axes, [
    { slotId: 'main.weights', contentId: `sha256:${'a'.repeat(64)}` },
  ]);
  const inspection = inspectRuntimeConfigAIProfileAuthoring(validTextDraft(), {
    ...currentProjection(),
    machine: projection,
  });
  assert.equal(inspection.status, 'valid');
  const invalidMachine: NimiMachineLoadouts = {
    ...machine,
    loadouts: [{
      ...machine.loadouts[0]!,
      modelAxes: [{ ...machine.loadouts[0]!.modelAxes[0]!, expectedContentId: '' }],
    }],
  };
  assert.equal(inspectRuntimeConfigAIProfileAuthoring(validTextDraft(), {
    ...currentProjection(),
    machine: projectRuntimeConfigAIProfileAuthoringMachine(invalidMachine),
  }).status, 'invalid');
});

test('Cloud recommendation form has target fields but no account or credential inputs', () => {
  const draft = validTextDraft();
  const cloudDraft: RuntimeConfigAIProfileAuthoringDraft = {
    ...draft,
    capabilities: draft.capabilities.map((capability) => ({
      ...capability,
      route: 'cloud' as const,
      requiredFeaturesText: '',
      cloud: {
        provider: 'openai',
        modelId: 'gpt-5.4',
        wireDialect: 'openai.responses',
        targetSource: 'catalog',
        supportedFeaturesText: '',
      },
    })),
  };
  const html = renderAuthoring(stateWithDraft(cloudDraft));
  assert.match(html, /cloud-provider/u);
  assert.match(html, /cloud-model-id/u);
  assert.match(html, /cloud-wire-dialect/u);
  assert.doesNotMatch(
    html,
    /data-authoring-field="(?:account|connector|grant|credential|api-key)/iu,
  );
});

test('Profile import fails closed when no current Runtime Recipe owns its Local identity', () => {
  const artifact = exportRuntimeConfigAIProfileAuthoring(validTextDraft(), RECIPES);
  assert.throws(
    () => importRuntimeConfigAIProfileAuthoring(artifact.artifactJson, [ALT_TEXT_RECIPE]),
    /no unambiguous current Runtime Recipe/u,
  );

  const parsed = JSON.parse(artifact.artifactJson) as Record<string, unknown>;
  parsed.displayMetadata = { machineId: 'machine-private' };
  assert.throws(
    () => importRuntimeConfigAIProfileAuthoring(JSON.stringify(parsed), RECIPES),
    /machineId/u,
  );
});

test('current projection loader reads AIConfig, Loadouts, and Runtime Recipes once each', async () => {
  const calls: string[] = [];
  const machine: NimiMachineLoadouts = { loadouts: [], selections: [] };
  const appAIConfig: NimiCapabilityAIConfig = {
    owner: { owner: { oneofKind: 'app', app: { appId: 'nimi.desktop' } } },
    capabilities: [],
  };
  const projection = await loadRuntimeConfigAIProfileAuthoringCurrentProjection({
    appId: 'nimi.desktop',
    getAppAIConfig: async () => {
      calls.push('app');
      return appAIConfig;
    },
    getSharedAIConfig: async () => {
      calls.push('shared');
      return null;
    },
    getLoadouts: async () => {
      calls.push('loadouts');
      return machine;
    },
    getRecipes: async () => {
      calls.push('recipes');
      return RECIPES;
    },
  });
  assert.deepEqual(calls.sort(), ['app', 'loadouts', 'recipes', 'shared']);
  assert.deepEqual(projection.recipes, RECIPES);
});

test('Chinese authoring copy remains present after descriptor-driven UI cut', async () => {
  await changeLocale('zh');
  try {
    const html = renderAuthoring(stateWithDraft(validTextDraft()));
    assert.match(html, /运行时|本地|配置/u);
    assert.match(html, /Desktop text recipe \(r7\)/u);
  } finally {
    await changeLocale('en');
  }
});

test('capability navigation edits one item, preserves drafts, and recovers selection after removal and import', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const values = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement, HTMLFormElement: dom.window.HTMLFormElement, HTMLInputElement: dom.window.HTMLInputElement,
    Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter,
    MutationObserver: dom.window.MutationObserver, DocumentFragment: dom.window.DocumentFragment,
    CustomEvent: dom.window.CustomEvent, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  // jsdom has no layout; real scrolling and native file dialogs are checked in Desktop.
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  // Kit SelectField (Radix) calls pointer-capture APIs jsdom lacks.
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false;
  dom.window.HTMLElement.prototype.setPointerCapture = () => {};
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {};
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  let current = stateWithDraft(validTextDraft());
  let availableRecipes: readonly NimiLoadoutRecipe[] = RECIPES;
  let replaceState!: (state: RuntimeConfigAIProfileAuthoringState) => void;
  function Harness() {
    const [state, setState] = useState(current);
    current = state;
    replaceState = setState;
    return <AIProfileAuthoringView state={state}
      inspection={inspectRuntimeConfigAIProfileAuthoring(state.draft, { ...currentProjection(), recipes: availableRecipes })}
      projectionStatus="ready" projectionTechnicalError="" recipes={availableRecipes}
      onDraftChange={(draft) => setState(reduceRuntimeConfigAIProfileAuthoringState(state, { type: 'draft-changed', draft }))}
      onImportFile={noop} onExport={noop} onReloadProjection={noop} />;
  }
  const byTestId = (id: string) => {
    const element = dom.window.document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    assert.ok(element, id);
    return element;
  };
  const click = async (id: string) => { await act(async () => byTestId(id).click()); };
  const openSelect = async (id: string) => {
    await act(async () => byTestId(id).dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  };
  const formCount = () => dom.window.document.querySelectorAll('[data-testid^="ai-profile-authoring-capability:"]').length;
  try {
    await act(async () => root.render(<Harness />));
    assert.equal(formCount(), 1);
    await click('ai-profile-authoring-add');
    assert.equal((byTestId('ai-profile-authoring-add:text.generate') as HTMLButtonElement).disabled, true);
    await click('ai-profile-authoring-add:media.compose');
    assert.equal(formCount(), 1);
    byTestId('ai-profile-authoring-capability:media.compose');
    // Kit SelectField is a Radix combobox: open the trigger, then click the option in the portal.
    await openSelect('authoring-field-recommendation-route');
    const cloudOption = Array.from(dom.window.document.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((option) => option.textContent === 'Cloud');
    assert.ok(cloudOption);
    await act(async () => { cloudOption.click(); });
    await click('ai-profile-authoring-nav:text.generate');
    assert.equal(dom.window.document.querySelector<HTMLTextAreaElement>('[data-authoring-field="defaults"]')!.value, '{"temperature":0.4}');
    await click('ai-profile-authoring-nav:metadata');
    assert.equal(formCount(), 0);
    assert.equal(dom.window.document.querySelector<HTMLInputElement>('[data-authoring-field="title"]')!.value, 'Desktop authoring test');
    await click('ai-profile-authoring-nav:media.compose');
    assert.equal(byTestId('authoring-field-recommendation-route').textContent, 'Cloud');
    const remove = Array.from(byTestId('ai-profile-authoring-capability:media.compose').querySelectorAll('button'))
      .find((button) => button.textContent === 'Remove capability');
    assert.ok(remove);
    await act(async () => remove.click());
    assert.equal(current.draft.capabilities.length, 2, 'removing capability requires dialog confirmation');
    const cancelRemove = Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find((button) => button.textContent === 'Cancel');
    assert.ok(cancelRemove);
    await act(async () => cancelRemove.click());
    assert.equal(current.draft.capabilities.length, 2, 'cancelling confirmation keeps the capability');
    await act(async () => remove.click());
    const confirmRemove = Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find((button) => button.textContent === 'Remove capability');
    assert.ok(confirmRemove);
    await act(async () => confirmRemove.click());
    byTestId('ai-profile-authoring-capability:text.generate');
    assert.equal(current.draft.capabilities.length, 1);
    await click('ai-profile-authoring-nav:metadata');
    const imported = changeRuntimeConfigAIProfileCapabilityContract(validTextDraft(), validTextDraft().capabilities[0]!.draftId, 'media.compose', RECIPES);
    await act(async () => replaceState(reduceRuntimeConfigAIProfileAuthoringState(current, { type: 'import-succeeded', draft: imported })));
    byTestId('ai-profile-authoring-capability:media.compose');
    assert.equal(formCount(), 1);
    assert.equal(dom.window.document.querySelector('[data-testid="ai-profile-authoring-metadata"]'), null);
    availableRecipes = [SAME_IMPLEMENTATION_RECIPE, ...RECIPES];
    const ambiguousProfile = JSON.parse(exportRuntimeConfigAIProfileAuthoring(validTextDraft(), RECIPES).artifactJson);
    delete ambiguousProfile.capabilities['text.generate'].loadout;
    ambiguousProfile.capabilities['text.generate'].resourceOccurrences = [{ occurrenceId: 'kept', role: 'weights' }];
    const ambiguousDraft = importRuntimeConfigAIProfileAuthoring(JSON.stringify(ambiguousProfile), availableRecipes);
    await act(async () => replaceState(stateWithDraft(ambiguousDraft)));
    assert.equal(byTestId('authoring-field-local-recipe').textContent, 'Select a Recipe…');
    assert.equal(inspectRuntimeConfigAIProfileAuthoring(current.draft, { ...currentProjection(), recipes: availableRecipes }).status, 'invalid');
    await openSelect('authoring-field-local-recipe');
    const recipeOptions = Array.from(dom.window.document.querySelectorAll<HTMLElement>('[role="option"]'));
    assert.equal(recipeOptions.length, 2);
    const choice = recipeOptions.find((option) => option.textContent?.includes(SAME_IMPLEMENTATION_RECIPE.title));
    assert.ok(choice);
    await act(async () => choice.click());
    assert.equal(current.draft.capabilities[0]!.local.recipeId, SAME_IMPLEMENTATION_RECIPE.recipeId);
    assert.equal(current.draft.capabilities[0]!.local.portableConfigJson, ambiguousDraft.capabilities[0]!.local.portableConfigJson);
    assert.deepEqual(current.draft.capabilities[0]!.local.resourceOccurrences, ambiguousDraft.capabilities[0]!.local.resourceOccurrences);
    assert.ok(exportRuntimeConfigAIProfileAuthoring(current.draft, availableRecipes).profile);
  } finally {
    await act(async () => root.unmount());
    // Radix restores focus on the next task after unmounting its portal.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('share-file import without provenance or license loads cleanly, rejects secrets, and preserves omitted driverPortableConfig', async () => {
  const { fillRuntimeConfigAIProfileCapabilityFromLoadout } = await import(
    '../src/shell/renderer/features/runtime-config/runtime-config-profile-authoring-state.js'
  );
  const shareJson = JSON.stringify({
    profileId: 'profile.shared.no-meta',
    title: 'Shared profile',
    capabilities: {
      'text.generate': {
        route: 'local',
        requiredFeatures: ['input.image'],
        implementation: {
          ...TEXT_RECIPE.implementation,
          supportedFeatures: ['input.image'],
        },
        loadout: {
          recipeId: TEXT_RECIPE.recipeId,
          axes: [],
          options: { contextSize: 8192 },
        },
      },
    },
  });
  const draft = importRuntimeConfigAIProfileAuthoring(shareJson, RECIPES);
  assert.equal(draft.profileId, 'profile.shared.no-meta');
  assert.equal(draft.provenanceJson, '');
  assert.equal(draft.licenseJson, '');
  assert.equal(draft.capabilities[0]?.local.importedPortableConfigOmitted, true);
  assert.equal(draft.capabilities[0]?.requiredFeaturesText, 'input.image');

  // Adding authored metadata and exporting must preserve omitted driverPortableConfig without synthesizing {}.
  const readyForExport: RuntimeConfigAIProfileAuthoringDraft = {
    ...draft,
    provenanceJson: '{"publisher":"example.test"}',
    licenseJson: '"Apache-2.0"',
  };
  const exported = exportRuntimeConfigAIProfileAuthoring(readyForExport, RECIPES).profile;
  const textCap = exported.capabilities['text.generate'];
  assert.equal(textCap?.route, 'local');
  if (textCap?.route !== 'local') assert.fail('expected local');
  assert.equal('driverPortableConfig' in textCap, false);
  assert.deepEqual(textCap.loadout?.options, { contextSize: 8192 });

  // Machine-private/secret fields are still rejected during share import.
  assert.throws(() => importRuntimeConfigAIProfileAuthoring(JSON.stringify({
    profileId: 'profile.secret',
    title: 'Bad',
    capabilities: {
      'text.generate': {
        route: 'cloud',
        requiredFeatures: [],
        apiKey: 'sk-secret',
      },
    },
  }), RECIPES));

  // Filling from a saved Loadout preserves author-set requiredFeaturesText and fills sorted axes.
  const mainHash = 'a'.repeat(64);
  const filled = fillRuntimeConfigAIProfileCapabilityFromLoadout({
    draft: readyForExport,
    draftId: readyForExport.capabilities[0]!.draftId,
    loadout: {
      loadoutId: 'loadout-saved',
      capabilityContract: 'text.generate',
      implementation: TEXT_RECIPE.implementation,
      recipeId: TEXT_RECIPE.recipeId,
      recipeRevision: TEXT_RECIPE.revision,
      options: { contextSize: 16384 },
      modelAxes: [
        { slotId: 'vision.adapter', displayLabel: 'Vision', modelAssetId: 'a-vision', expectedContentId: `sha256:${'b'.repeat(64)}`, recipeCompatible: true, reasons: [], presence: 'optional-conditional', conditionalFeatures: ['input.image'], resolution: 'configured' },
        { slotId: 'main.weights', displayLabel: 'Main', modelAssetId: 'a-main', expectedContentId: `sha256:${mainHash}`, recipeCompatible: true, reasons: [], presence: 'required', conditionalFeatures: [], resolution: 'configured' },
      ],
      recipeCustody: [],
      implementationSupportedFeatures: ['input.image'],
      configuredFeatures: ['input.image'],
      textBehaviors: [],
      validationState: 'configured',
      reasons: [],
      displayName: 'Saved',
      provenance: {},
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      revision: 'r1',
    },
    assets: [
      { modelAssetId: 'a-main', contentId: `sha256:${mainHash}`, displayName: 'Main', entry: 'main.gguf', totalSizeBytes: 100, contentVerified: true, files: [{ relativePath: 'main.gguf', sha256: mainHash.toUpperCase(), sizeBytes: 100, nonExecutableContent: false }] } as never,
      { modelAssetId: 'a-vision', contentId: `sha256:${'b'.repeat(64)}`, displayName: 'Vision', entry: 'mmproj.gguf', totalSizeBytes: 50, contentVerified: true, files: [{ relativePath: 'mmproj.gguf', sha256: 'b'.repeat(64), sizeBytes: 50, nonExecutableContent: false }] } as never,
    ],
  });
  const original = JSON.stringify(readyForExport);
  assert.throws(() => fillRuntimeConfigAIProfileCapabilityFromLoadout({
    draft: readyForExport, draftId: readyForExport.capabilities[0]!.draftId, assets: [],
    loadout: { ...TEXT_RECIPE, displayName: 'Missing weight', modelAxes: [{
      slotId: 'main.gguf', modelAssetId: 'gone', expectedContentId: `sha256:${'a'.repeat(64)}`,
      resolution: 'configured', presence: 'required',
    }] } as unknown as NimiMachineLoadout,
  }), /main\.gguf/);
  assert.equal(JSON.stringify(readyForExport), original);
  assert.equal(filled.capabilities[0]?.requiredFeaturesText, 'input.image');
  assert.deepEqual(
    filled.capabilities[0]?.local.loadout?.axes.map((axis) => [axis.slotId, axis.expectedHash]),
    [
      ['main.weights', `sha256:${mainHash}`],
      ['vision.adapter', `sha256:${'b'.repeat(64)}`],
    ],
  );
});

test('Profile authoring CloudModelTarget form supports CATALOG, DISCOVERED, and DIRECT round-trips and posture', () => {
  for (const targetSource of ['catalog', 'discovered', 'direct'] as const) {
    const base = validTextDraft();
    const cloudDraft: RuntimeConfigAIProfileAuthoringDraft = {
      ...base,
      capabilities: [{
        ...base.capabilities[0]!,
        route: 'cloud',
        cloud: {
          provider: targetSource === 'direct' ? 'openai_compatible' : 'openai',
          modelId: targetSource === 'direct' ? 'day0-unlisted-model' : 'gpt-5.4',
          wireDialect: targetSource === 'catalog' ? 'openai.responses' : 'openai.chat_completions',
          targetSource,
          supportedFeaturesText: 'input.image',
        },
      }],
    };
    const exported = exportRuntimeConfigAIProfileAuthoring(cloudDraft, RECIPES);
    const capability = exported.profile.capabilities['text.generate'];
    assert.ok(capability?.route === 'cloud');
    assert.equal(capability.target.targetSource, targetSource);
    assert.equal(capability.target.modelId, cloudDraft.capabilities[0]!.cloud.modelId);
    assert.equal(capability.target.wireDialect, cloudDraft.capabilities[0]!.cloud.wireDialect);

    const reimported = importRuntimeConfigAIProfileAuthoring(exported.artifactJson, RECIPES);
    assert.equal(reimported.capabilities[0]?.route, 'cloud');
    assert.equal(reimported.capabilities[0]?.cloud.targetSource, targetSource);
    assert.equal(reimported.capabilities[0]?.cloud.wireDialect, cloudDraft.capabilities[0]!.cloud.wireDialect);

    const markup = renderAuthoring(stateWithDraft(cloudDraft));
    assert.match(markup, new RegExp(`data-cloud-target-source="${targetSource}"`));
    assert.match(markup, /data-testid="ai-profile-authoring-cloud-target-summary"/);
    assert.match(markup, new RegExp(targetSource.toUpperCase()));
    assert.doesNotMatch(
      markup,
      /runtimeConfig\.cloudWorkspace\.verificationVerified/,
      'authored cloud draft must never draw catalog source as a fake Verified badge',
    );
  }
});

test('Profile authoring derives cloud wire dialect presets dynamically from Runtime providerCatalog selectableDialects', () => {
  const providerCatalog = [
    {
      provider: 'elevenlabs',
      defaultEndpoint: 'https://api.elevenlabs.io',
      requiresExplicitEndpoint: false,
      managedSupported: true,
      supportsLiveDiscovery: true,
      authProfiles: [],
      defaultWireDialectByCapability: { 'voice.create': 'elevenlabs.voice', 'audio.sound_effect.generate': 'elevenlabs.sound_effects' },
      selectableDialects: [
        { capabilityContract: 'voice.create', wireDialects: ['elevenlabs.voice'] },
        { capabilityContract: 'audio.sound_effect.generate', wireDialects: ['elevenlabs.sound_effects'] },
      ],
    },
    {
      provider: 'minimax',
      defaultEndpoint: 'https://api.minimax.chat',
      requiresExplicitEndpoint: false,
      managedSupported: true,
      supportsLiveDiscovery: false,
      authProfiles: [],
      defaultWireDialectByCapability: { 'music.generate': 'minimax.music' },
      selectableDialects: [
        { capabilityContract: 'music.generate', wireDialects: ['minimax.music'] },
      ],
    },
    {
      provider: 'worldlabs',
      defaultEndpoint: 'https://api.worldlabs.ai',
      requiresExplicitEndpoint: false,
      managedSupported: true,
      supportsLiveDiscovery: false,
      authProfiles: [],
      defaultWireDialectByCapability: { 'world.generate': 'worldlabs.worlds' },
      selectableDialects: [
        { capabilityContract: 'world.generate', wireDialects: ['worldlabs.worlds'] },
      ],
    },
  ] as unknown as readonly ProviderCatalogEntry[];

  assert.deepEqual(
    selectableDialectsFromProviderCatalog(providerCatalog, 'voice.create', 'elevenlabs'),
    ['elevenlabs.voice'],
  );
  assert.deepEqual(
    selectableDialectsFromProviderCatalog(providerCatalog, 'music.generate'),
    ['minimax.music'],
  );
  assert.deepEqual(
    selectableDialectsFromProviderCatalog(providerCatalog, 'world.generate', 'worldlabs'),
    ['worldlabs.worlds'],
  );
  assert.deepEqual(
    selectableDialectsFromProviderCatalog(providerCatalog, 'audio.sound_effect.generate', 'minimax'),
    [],
    'matching provider scopes dialects to that provider rather than leaking unrelated providers',
  );

  const base = validTextDraft();
  const draft: RuntimeConfigAIProfileAuthoringDraft = {
    ...base,
    capabilities: [{
      ...base.capabilities[0]!,
      capabilityContract: 'music.generate',
      route: 'cloud',
      cloud: {
        provider: 'minimax',
        modelId: 'music-2.5',
        wireDialect: 'minimax.music',
        targetSource: 'catalog',
        supportedFeaturesText: '',
      },
    }],
  };
  const markup = renderAuthoring(stateWithDraft(draft), { providerCatalog });
  assert.match(markup, /minimax\.music/);
  assert.doesNotMatch(markup, /runtimeConfig\.cloudWorkspace\.verificationVerified/);
});
