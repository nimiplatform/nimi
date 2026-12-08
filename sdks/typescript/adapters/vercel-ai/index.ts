import type { LanguageModelV4 } from '@ai-sdk/provider';
import type {
  NimiAiModel,
  NimiLocalAppTextModelOptions,
} from '@nimiplatform/sdk/ai';
import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import type { NimiLocalAppAIConsumptionClient } from '@nimiplatform/sdk/app';
import { prepareLocalAppAttachments } from './local-app-attachments';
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
// content channels. CRITICAL: Keep `https?://` here (never narrow to `https://`
// alone) so the Vercel AI SDK does NOT fall back to downloading plaintext
// `http://` URLs client-side; Nimi's own input boundary explicitly rejects
// plaintext `http://` before execution.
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

export type NimiLocalAppVercelLanguageModelOptions = NimiLocalAppTextModelOptions & {
  readonly ai: NimiLocalAppAIConsumptionClient;
  readonly slotId?: string;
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
  // MIME is generic (including plaintext `http://` so Nimi rejects it cleanly
  // instead of letting AI SDK download it client-side).
  return { ...adapter, supportedUrls: { '*': [/.*/] } };
}
