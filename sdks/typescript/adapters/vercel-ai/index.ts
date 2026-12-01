import type { LanguageModelV4 } from '@ai-sdk/provider';
import type {
  NimiClient,
  NimiClientRuntimeModelOptions,
} from '@nimiplatform/sdk';
import type {
  NimiAiModel,
  NimiLocalAppTextModelOptions,
} from '@nimiplatform/sdk/ai';
import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import type { NimiLocalAppAIConsumptionClient } from '@nimiplatform/sdk/app';
import { prepareLocalAppAttachments } from './local-app-attachments';
import {
  type NimiCapabilityManifest,
} from '@nimiplatform/sdk/contracts';
import { NIMI_VERCEL_AI_ADAPTER_MANIFEST } from './manifest';
import {
  toNimiGenerateTextRequest,
  toVercelFinishReason,
  toVercelGenerateContent,
  toVercelReadableStream,
  toVercelUsage,
  toVercelWarnings,
} from './mappers';
import {
  toVercelRequestMetadata,
  toVercelResponseMetadata,
  toVercelTopLevelProviderMetadata,
} from './raw-metadata';

export const NIMI_VERCEL_AI_UNSUPPORTED_FEATURE_CODE = 'SDK_ADAPTER_FEATURE_UNSUPPORTED' as const;

export type NimiVercelLanguageModel = LanguageModelV4;

export interface NimiVercelLanguageModelOptions {
  readonly model: NimiAiModel;
}

export type NimiVercelRuntimeModelOptions =
  NimiClientRuntimeModelOptions & {
    readonly subjectMode?: 'external-principal';
  };

export type NimiVercelProviderOptions =
  | (NimiVercelRuntimeModelOptions & {
    readonly client: NimiClient;
    readonly model?: never;
  })
  | {
    readonly model: NimiAiModel;
    readonly client?: never;
  };

export interface NimiVercelLanguageModelProvider {
  readonly manifest: NimiCapabilityManifest;
  languageModel(modelId: string): NimiVercelLanguageModel;
}

export class NimiVercelAiUnsupportedFeatureError extends Error {
  readonly code = NIMI_VERCEL_AI_UNSUPPORTED_FEATURE_CODE;
  readonly feature: string;

  constructor(feature: string, detail?: string) {
    super(detail ? `${feature}: ${detail}` : feature);
    this.name = 'NimiVercelAiUnsupportedFeatureError';
    this.feature = feature;
  }
}

export function throwUnsupportedVercelAiFeature(feature: string, detail?: string): never {
  throw new NimiVercelAiUnsupportedFeatureError(feature, detail);
}

// Declare http(s) URL passthrough for the media types Nimi routes onto Runtime
// content channels. Without this the Vercel framework downloads file URLs in the
// app/SDK process before calling the model, which would bypass the Runtime's
// endpoint security and inline-media limits. Keeping fetch + decode Runtime-owned
// is required by S-AIP-001; the Runtime validates and fetches the URL itself.
const NIMI_VERCEL_SUPPORTED_URLS: Record<string, RegExp[]> = {
  'image/*': [/^https?:\/\//i],
  'audio/*': [/^https?:\/\//i],
  'video/*': [/^https?:\/\//i],
};

// @nimi-authority: rule.nimi.sdks.feature-clients.r005
export function createNimiVercelLanguageModel(options: NimiVercelLanguageModelOptions): NimiVercelLanguageModel {
  return {
    specificationVersion: 'v4',
    provider: 'nimi',
    modelId: options.model.model.modelId,
    supportedUrls: NIMI_VERCEL_SUPPORTED_URLS,
    async doGenerate(callOptions) {
      const result = await options.model.generateText(
        toNimiGenerateTextRequest(callOptions, throwUnsupportedVercelAiFeature),
      );
      const providerMetadata = toVercelTopLevelProviderMetadata(result.raw);
      const request = toVercelRequestMetadata(result.raw);
      const response = toVercelResponseMetadata(result.raw);
      return {
        content: toVercelGenerateContent(result),
        finishReason: toVercelFinishReason(result.finishReason),
        usage: toVercelUsage(result.usage),
        warnings: toVercelWarnings(result.warnings),
        ...(providerMetadata ? { providerMetadata } : {}),
        ...(request ? { request } : {}),
        ...(response ? { response } : {}),
      };
    },
    async doStream(callOptions) {
      if (!options.model.streamText) {
        throwUnsupportedVercelAiFeature('languageModel.doStream', 'model does not expose Nimi streaming');
      }
      const cancellation = new AbortController();
      const abortSignal = callOptions.abortSignal ? AbortSignal.any([callOptions.abortSignal, cancellation.signal]) : cancellation.signal;
      const streamEvents = await options.model.streamText(
        toNimiGenerateTextRequest({ ...callOptions, abortSignal }, throwUnsupportedVercelAiFeature),
      );
      return {
        stream: toVercelReadableStream(streamEvents, () => cancellation.abort()),
      };
    },
  };
}

export function createNimiVercelProvider(options: NimiVercelProviderOptions): NimiVercelLanguageModelProvider {
  if (options.model && options.client) {
    throwUnsupportedVercelAiFeature('provider.configuration', 'pass either model or client, not both');
  }
  if (!options.model && !options.client) {
    throwUnsupportedVercelAiFeature('provider.configuration', 'pass a NimiAiModel or NimiClient');
  }
  return {
    manifest: NIMI_VERCEL_AI_ADAPTER_MANIFEST,
    languageModel(modelId) {
      const model = resolveProviderModel(options);
      if (modelId !== model.model.modelId) {
        throwUnsupportedVercelAiFeature('provider.languageModel', `unknown model ${modelId}`);
      }
      return createNimiVercelLanguageModel({ model });
    },
  };
}

export type NimiLocalAppVercelLanguageModelOptions = NimiLocalAppTextModelOptions & {
  readonly ai: NimiLocalAppAIConsumptionClient;
};

export function createNimiLocalAppVercelLanguageModel(options: NimiLocalAppVercelLanguageModelOptions): NimiVercelLanguageModel {
  const { ai, ...modelOptions } = options;
  const protectedModel = createNimiLocalAppTextModel(ai, modelOptions);
  const adapter = createNimiVercelLanguageModel({ model: {
    model: protectedModel.model,
    async generateText(request) { return protectedModel.generateText(await prepareLocalAppAttachments(request, ai)); },
    async *streamText(request) { yield* await protectedModel.streamText!(await prepareLocalAppAttachments(request, ai)); },
  } });
  // Let the protected adapter see the original URL even when the declared
  // MIME is generic. Otherwise AI SDK can download it and infer a PDF.
  return { ...adapter, supportedUrls: { '*': [/.*/] } };
}

function resolveProviderModel(options: NimiVercelProviderOptions): NimiAiModel {
  if (!isRuntimeBackedProviderOptions(options)) {
    return options.model;
  }
  const client = options.client;
  assertRuntimeBackedProviderOptions(options);
  return client.ai.createRuntimeModel({
    appId: options.appId,
    runtime: options.runtime,
    subjectUserId: options.subjectUserId,
    timeoutMs: options.timeoutMs,
    metadata: options.metadata,
    reasoning: options.reasoning,
  });
}

function isRuntimeBackedProviderOptions(
  options: NimiVercelProviderOptions,
): options is NimiVercelRuntimeModelOptions & { readonly client: NimiClient; readonly model?: never } {
  return 'client' in options && options.client !== undefined;
}

function assertRuntimeBackedProviderOptions(
  options: NimiVercelRuntimeModelOptions & { readonly client: NimiClient },
): void {
  if (options.subjectUserId && options.subjectMode !== 'external-principal') {
    throwUnsupportedVercelAiFeature('provider.subjectUserId', 'subjectUserId requires subjectMode external-principal');
  }
}
