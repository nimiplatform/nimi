import { nimiRuntimeJsonToProtoStruct, nimiRuntimeProtoStructToJson } from '../core/ai/struct-json.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  catalogModelSourceToNimiSource,
  createNimiRuntimeModelCatalogClient,
  modelCatalogProviderSourceToNimiSource,
  normalizeNimiRuntimeCatalogModelDetail,
  normalizeNimiRuntimeCatalogModelSummary,
  normalizeNimiRuntimeModelCatalogProvider,
  type NimiRuntimeModelCatalogConnectorClient,
} from './index';
import {
  CatalogModelSource,
  CatalogSourceKind,
  ModelCatalogProviderSource,
} from '../core-generated/runtime-typed-client';

test('Runtime model catalog client projects generated catalog data to SDK DX shapes', async () => {
  const calls: Array<{ readonly method: string; readonly request: unknown; readonly options: unknown }> = [];
  const connectors = {
    async listModelCatalogProviders(request, options) {
      calls.push({ method: 'listModelCatalogProviders', request, options });
      return {
        providers: [
          {
            provider: 'zeta',
            version: 1,
            catalogVersion: '2026-06-01',
            source: ModelCatalogProviderSource.UNSPECIFIED,
            modelCount: 1,
            voiceCount: 0,
            yaml: 'provider: zeta',
            defaultTextModel: 'zeta/chat',
            capabilities: [' text.generate ', ''],
            defaultEndpoint: 'https://zeta.example/v1',
            requiresExplicitEndpoint: true,
            runtimePlane: 'remote',
            executionModule: 'nimillm',
            managedSupported: false,
          },
          {
            provider: 'acme',
            version: 2,
            catalogVersion: '2026-06-02',
            source: ModelCatalogProviderSource.BUILTIN,
            modelCount: 1,
            voiceCount: 1,
            yaml: '',
            defaultTextModel: 'acme/chat',
            capabilities: ['vision.generate'],
            defaultEndpoint: '',
            requiresExplicitEndpoint: false,
            runtimePlane: 'remote',
            executionModule: 'nimillm',
            managedSupported: true,
          },
        ],
      };
    },
    async listCatalogProviderModels(request, options) {
      calls.push({ method: 'listCatalogProviderModels', request, options });
      return {
        provider: {
          provider: 'acme',
          version: 2,
          catalogVersion: '2026-06-02',
          source: ModelCatalogProviderSource.BUILTIN,
          modelCount: 1,
          voiceCount: 0,
          yaml: '',
          defaultTextModel: 'acme/chat',
          capabilities: ['text.generate'],
          defaultEndpoint: '',
          requiresExplicitEndpoint: false,
          runtimePlane: 'remote',
          executionModule: 'nimillm',
          managedSupported: true,
        },
        models: [
          {
            provider: 'acme',
            modelId: ' acme/chat ',
            modelType: ' text ',
            updatedAt: '2026-06-04',
            capabilities: [' text.generate ', ''],
            source: CatalogModelSource.BUILTIN,
            sourceNote: 'builtin',
            hasVoiceCatalog: true,
          },
        ],
        nextPageToken: 'next',
      };
    },
    async getCatalogModelDetail(request, options) {
      calls.push({ method: 'getCatalogModelDetail', request, options });
      return {
        provider: {
          provider: 'acme',
          version: 2,
          catalogVersion: '2026-06-02',
          source: ModelCatalogProviderSource.BUILTIN,
          modelCount: 1,
          voiceCount: 1,
          yaml: '',
          defaultTextModel: 'acme/chat',
          capabilities: ['text.generate'],
          defaultEndpoint: '',
          requiresExplicitEndpoint: false,
          runtimePlane: 'remote',
          executionModule: 'nimillm',
          managedSupported: true,
        },
        model: {
          provider: 'acme',
          modelId: 'acme/image',
          modelType: 'image',
          updatedAt: '2026-06-04',
          capabilities: ['image.generate'],
          source: CatalogModelSource.BUILTIN,
          sourceNote: 'builtin',
          hasVoiceCatalog: false,
          pricing: {
            unit: 'image',
            input: '0',
            output: '0.04',
            currency: 'USD',
            asOf: '2026-06-04',
            notes: 'test',
          },
          voiceSetId: '',
          voiceDiscoveryMode: '',
          voiceRefKinds: [],
          sourceRef: {
            sourceKind: CatalogSourceKind.AUTHENTICATED_PROVIDER_INVENTORY,
            url: 'https://example.com/catalog',
            retrievedAt: '2026-06-04',
            note: 'fixture',
          },
          voices: [],
          voiceWorkflowModels: [],
          capabilityProfile: {
            wireDialect: 'openai.images',
            inputRoles: [],
            silentIgnoreFields: ['negative_prompt'],
            detail: { oneofKind: undefined },
          },
        },
      };
    },
  } satisfies NimiRuntimeModelCatalogConnectorClient;

  const client = createNimiRuntimeModelCatalogClient({
    connectors,
    callOptions: { metadata: { 'x-test': 'catalog' }, timeoutMs: 100 },
  });

  const providers = await client.listProviders();
  assert.deepEqual(providers.map((provider) => provider.provider), ['acme', 'zeta']);
  assert.equal(providers[0]?.source, 'builtin');
  assert.equal(providers[1]?.source, 'unknown');
  assert.deepEqual(providers[1]?.capabilities, ['text.generate']);

  const models = await client.listProviderModels(' acme ', 25, 'cursor-1');
  assert.equal(models.models[0]?.source, 'builtin');
  assert.deepEqual(models.models[0]?.capabilities, ['text.generate']);

  const detail = await client.getModelDetail('acme', 'acme/image');
  assert.equal(detail.model.source, 'builtin');
  assert.equal(detail.model.capabilityProfile?.wireDialect, 'openai.images');
  assert.equal(detail.model.capabilityProfile?.contextWindowTokens, undefined);
  assert.deepEqual(detail.model.capabilityProfile?.silentIgnoreFields, ['negative_prompt']);

  assert.deepEqual(calls[1], {
    method: 'listCatalogProviderModels',
    request: { provider: 'acme', pageSize: 25, pageToken: 'cursor-1' },
    options: { metadata: { 'x-test': 'catalog' }, timeoutMs: 100 },
  });
});

test('Z-Image turbo and base remain exact catalog model identifiers', () => {
  for (const modelId of ['z-image-turbo', 'z-image-base'] as const) {
    const model = normalizeNimiRuntimeCatalogModelSummary({
      provider: 'local',
      modelId,
      modelType: 'image',
      updatedAt: '2026-06-05',
      capabilities: ['image.generate'],
      source: CatalogModelSource.BUILTIN,
      sourceNote: 'fixture',
      hasVoiceCatalog: false,
    });
    assert.equal(model.modelId, modelId);
    assert.equal('modelFamily' in model, false);
  }
});

test('Runtime model catalog projection normalizes sources, voices, workflows, and JSON structs', () => {
  assert.equal(modelCatalogProviderSourceToNimiSource(ModelCatalogProviderSource.BUILTIN), 'builtin');
  assert.equal(modelCatalogProviderSourceToNimiSource(ModelCatalogProviderSource.UNSPECIFIED), 'unknown');
  assert.equal(modelCatalogProviderSourceToNimiSource(undefined), 'unknown');
  assert.equal(catalogModelSourceToNimiSource(CatalogModelSource.BUILTIN), 'builtin');
  assert.equal(catalogModelSourceToNimiSource(CatalogModelSource.UNSPECIFIED), 'unknown');
  assert.equal(catalogModelSourceToNimiSource(undefined), 'unknown');
  assert.equal(normalizeNimiRuntimeModelCatalogProvider(undefined).source, 'unknown');

  const struct = nimiRuntimeJsonToProtoStruct({
    enabled: true,
    durationSec: 8,
    label: 'preview',
    nested: { seed: 42 },
    values: [1, 'two', false, null],
    missing: null,
  });
  assert.deepEqual(nimiRuntimeProtoStructToJson(struct), {
    enabled: true,
    durationSec: 8,
    label: 'preview',
    nested: { seed: 42 },
    values: [1, 'two', false, null],
    missing: null,
  });

  const detail = normalizeNimiRuntimeCatalogModelDetail({
    provider: 'acme',
    modelId: 'acme/voice-video',
    modelType: 'video',
    updatedAt: '2026-06-05',
    capabilities: [' video.generate ', ''],
    source: CatalogModelSource.BUILTIN,
    sourceNote: 'builtin',
    hasVoiceCatalog: true,
    pricing: {
      unit: 'second',
      input: '1',
      output: '2',
      currency: 'USD',
      asOf: '2026-06-05',
      notes: 'fixture',
    },
    voiceSetId: 'voice-set-1',
    voiceDiscoveryMode: 'catalog',
    voiceRefKinds: ['named', ''],
    sourceRef: {
      sourceKind: CatalogSourceKind.AUTHENTICATED_PROVIDER_INVENTORY,
      url: 'https://example.com/catalog',
      retrievedAt: '2026-06-05',
      note: 'fixture',
    },
    voices: [{
      voiceSetId: 'voice-set-1',
      provider: 'acme',
      voiceId: 'voice-1',
      name: 'Voice One',
      langs: [' en ', ''],
      modelIds: ['acme/voice-video'],
      sourceRef: {
        sourceKind: CatalogSourceKind.PROVIDER_DOCUMENTATION,
        url: 'https://example.com/voices',
        retrievedAt: '2026-06-05',
        note: 'voices',
      },
    }],
    voiceWorkflowModels: [{
      workflowModelId: 'workflow-1',
      workflowType: 'speech',
      inputContractRef: 'contract/input',
      outputPersistence: 'artifact',
      targetModelRefs: ['acme/voice-video'],
      langs: ['en'],
      sourceRef: {
        sourceKind: CatalogSourceKind.PROVIDER_DOCUMENTATION,
        url: 'https://example.com/workflows',
        retrievedAt: '2026-06-05',
        note: 'workflows',
      },
    }],
    modelWorkflowBinding: {
      modelId: 'acme/voice-video',
      workflowModelRefs: ['workflow-1'],
      workflowTypes: ['speech'],
    },
  });

  assert.equal(detail.source, 'builtin');
  assert.equal(detail.sourceRef.sourceKind, 'authenticated_provider_inventory');
  assert.deepEqual(detail.voiceRefKinds, ['named']);
  assert.equal(detail.voices[0]?.langs[0], 'en');
  assert.equal(detail.voiceWorkflowModels[0]?.workflowModelId, 'workflow-1');
  assert.deepEqual(detail.modelWorkflowBinding, {
    modelId: 'acme/voice-video',
    workflowModelRefs: ['workflow-1'],
    workflowTypes: ['speech'],
  });
});

test('Runtime model catalog client fails closed on missing provider/model inputs', async () => {
  const connectors = {
    async listModelCatalogProviders() {
      return { providers: [] };
    },
    async listCatalogProviderModels() {
      return { models: [], nextPageToken: '' };
    },
    async getCatalogModelDetail() {
      return {};
    },
  } satisfies NimiRuntimeModelCatalogConnectorClient;
  const client = createNimiRuntimeModelCatalogClient({ connectors });

  await assert.rejects(
    client.listProviderModels(' '),
    (error: unknown) => {
      const shaped = error as { code?: string; actionHint?: string };
      assert.equal(shaped.code, 'SDK_RUNTIME_MODEL_CATALOG_INPUT_INVALID');
      assert.equal(shaped.actionHint, 'provide_catalog_provider');
      return true;
    },
  );

  await assert.rejects(
    client.getModelDetail('acme', ''),
    (error: unknown) => {
      const shaped = error as { code?: string; actionHint?: string };
      assert.equal(shaped.code, 'SDK_RUNTIME_MODEL_CATALOG_INPUT_INVALID');
      assert.equal(shaped.actionHint, 'provide_catalog_model_id');
      return true;
    },
  );
});
