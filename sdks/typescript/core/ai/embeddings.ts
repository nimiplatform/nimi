import {
  ExecutionMode,
  RoutePolicy,
  ScenarioType,
  TextEmbedPurpose,
  type ExecuteScenarioRequest,
  type ExecuteScenarioResponse,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai';
import type { UsageStats } from '../../core-generated/runtime-protobuf/runtime/v1/common';
import type { RuntimeTypedCallOptions } from '../../core-generated/runtime-typed-client';
import { withNimiRuntimeIdempotencyMetadata } from '../../runtime/scenario-jobs';
import type { CoreMetadata } from '../../types';
import { ReasonCode, createNimiClientId, createNimiError } from '../../types';
import {
  mergeSlotSelection,
  toRuntimeAppAIConfigSelection,
  toRuntimeRoutePolicyConstraint,
  type NimiAppAIConfigSelection,
  type NimiRoutePolicyConstraint,
} from './capability-configuration.js';
import type { NimiJsonObject, NimiUsage } from '../contracts';

export interface NimiRuntimeEmbeddingScenarioClient {
  executeScenario(request: ExecuteScenarioRequest, options?: RuntimeTypedCallOptions): Promise<ExecuteScenarioResponse>;
}

export interface NimiRuntimeEmbeddingClientOptions {
  readonly runtime: { readonly ai: NimiRuntimeEmbeddingScenarioClient } | NimiRuntimeEmbeddingScenarioClient;
  readonly appId: string;
  readonly subjectUserId?: string;
  readonly slotId?: string;
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
  readonly timeoutMs?: number;
  readonly metadata?: NimiJsonObject;
}

export interface NimiEmbedTextRequest {
  readonly signal?: AbortSignal;
  readonly purpose?: 'retrieval-document' | 'retrieval-query';
  readonly values: readonly string[];
  readonly dimensions?: number;
  readonly metadata?: NimiJsonObject;
}

export interface NimiEmbedTextResult {
  readonly embeddings: readonly (readonly number[])[];
  readonly spaceId: string;
  readonly usage?: NimiUsage;
  readonly raw: {
    readonly traceId: string;
    readonly modelResolved: string;
    readonly routeDecision: string;
    readonly ignoredExtensions: readonly { readonly namespace: string; readonly reason: string }[];
  };
}

export interface NimiRuntimeEmbeddingSurface {
  embedText(request: NimiEmbedTextRequest): Promise<NimiEmbedTextResult>;
}

export function createNimiRuntimeEmbeddingClient(
  options: NimiRuntimeEmbeddingClientOptions,
): NimiRuntimeEmbeddingSurface {
  const scenarioClient = getScenarioClient(options.runtime);
  const appId = requireText(options.appId, 'Runtime embedding client requires appId', 'provide_embedding_app_id');
  return {
    async embedText(request) {
      request.signal?.throwIfAborted();
      const values = normalizeEmbeddingInputs(request.values);
      const dimensions = request.dimensions;
      const purpose = request.purpose;
      const response = await scenarioClient.executeScenario(
        buildRuntimeTextEmbeddingRequest({ values, dimensions, purpose, options, appId }),
        withNimiRuntimeIdempotencyMetadata({
          signal: request.signal,
          metadata: mergeMetadata(options.metadata, request.metadata),
          timeoutMs: Number(options.timeoutMs ?? 0) || undefined,
        }, createNimiClientId('runtime-embed')),
      );
      request.signal?.throwIfAborted();
      return toEmbedTextResult(response, values.length, dimensions);
    },
  };
}

export function buildRuntimeTextEmbeddingRequest(input: {
  readonly purpose?: 'retrieval-document' | 'retrieval-query';
  readonly values: readonly string[];
  readonly dimensions?: number;
  readonly options: NimiRuntimeEmbeddingClientOptions;
  readonly appId: string;
}): ExecuteScenarioRequest {
  if (input.purpose !== undefined && input.purpose !== 'retrieval-document' && input.purpose !== 'retrieval-query') throw createNimiError({ reasonCode: ReasonCode.SDK_AI_INPUT_INVALID, message: 'Unknown embedding purpose', source: 'sdk', actionHint: 'provide_embedding_purpose' });
  if (input.dimensions !== undefined && (!Number.isSafeInteger(input.dimensions) || input.dimensions < 1 || input.dimensions > 0xffff_ffff)) {
    throw createNimiError({ reasonCode: ReasonCode.SDK_AI_INPUT_INVALID, message: 'Embedding dimensions must be a positive integer.', actionHint: 'provide_supported_embedding_dimensions', source: 'sdk' });
  }
  const selection = toRuntimeAppAIConfigSelection(
    mergeSlotSelection(input.options.slotId, input.options.selection),
  );
  const routePolicy = toRuntimeRoutePolicyConstraint(input.options.routePolicy);
  return {
    head: {
      appId: input.appId,
      subjectUserId: normalizeText(input.options.subjectUserId),
      timeoutMs: Number(input.options.timeoutMs ?? 0),
      ...(selection ? { selection } : {}),
      routePolicy,
    },
    scenarioType: ScenarioType.TEXT_EMBED,
    executionMode: ExecutionMode.SYNC,
    spec: {
      spec: {
        oneofKind: 'textEmbed',
        textEmbed: {
          inputs: [...input.values],
          imageArtifactIds: [],
          purpose: input.purpose === 'retrieval-document' ? TextEmbedPurpose.RETRIEVAL_DOCUMENT : input.purpose === 'retrieval-query' ? TextEmbedPurpose.RETRIEVAL_QUERY : TextEmbedPurpose.UNSPECIFIED,
          ...(input.dimensions !== undefined ? { dimensions: input.dimensions } : {}),
        },
      },
    },
    extensions: [],
  };
}

function toEmbedTextResult(response: ExecuteScenarioResponse, expectedCount: number, requestedDimensions?: number): NimiEmbedTextResult {
  const output = response.output?.output;
  if (output?.oneofKind !== 'textEmbed') {
    throw createNimiError({
      message: 'Runtime Scenario response did not contain textEmbed output',
      code: ReasonCode.SDK_AI_RUNTIME_OUTPUT_INVALID,
      reasonCode: ReasonCode.SDK_AI_RUNTIME_OUTPUT_INVALID,
      actionHint: 'check_runtime_embedding_scenario_output',
      source: 'sdk',
    });
  }
  const width = requestedDimensions ?? output.textEmbed.vectors[0]?.values.length;
  if (!width || output.textEmbed.vectors.length !== expectedCount || output.textEmbed.vectors.some(
    (row) => row.values.length !== width || row.values.some((value) => !Number.isFinite(value)),
  )) {
    throw createNimiError({ reasonCode: ReasonCode.SDK_AI_RUNTIME_OUTPUT_INVALID, message: 'Runtime embedding vectors do not match the requested output contract.', actionHint: 'check_runtime_embedding_scenario_output', source: 'sdk' });
  }
  // @nimi-authority: rule.nimi.runtime.ai-provider.embedding-space-identity
  const spaceId = output.textEmbed.spaceId;
  if (typeof spaceId !== 'string' || !spaceId || spaceId.trim() !== spaceId ||
    new TextEncoder().encode(spaceId).byteLength > 128 || /[\u0000-\u001f\u007f]/u.test(spaceId)) {
    throw createNimiError({
      message: 'Runtime textEmbed output did not contain a valid embedding spaceId',
      code: ReasonCode.SDK_AI_RUNTIME_OUTPUT_INVALID,
      reasonCode: ReasonCode.SDK_AI_RUNTIME_OUTPUT_INVALID,
      actionHint: 'check_runtime_embedding_scenario_output',
      source: 'sdk',
    });
  }
  return {
    embeddings: output.textEmbed.vectors.map((row) => row.values.map((value) => Number(value))),
    spaceId,
    usage: toNimiUsage(response.usage),
    raw: {
      traceId: response.traceId,
      modelResolved: response.modelResolved,
      routeDecision: routePolicyName(response.routeDecision),
      ignoredExtensions: response.ignoredExtensions.map((extension) => ({
        namespace: extension.namespace,
        reason: extension.reason,
      })),
    },
  };
}

function getScenarioClient(
  runtime: NimiRuntimeEmbeddingClientOptions['runtime'],
): NimiRuntimeEmbeddingScenarioClient {
  if ('ai' in runtime) {
    return runtime.ai;
  }
  return runtime;
}

function normalizeEmbeddingInputs(values: readonly string[]): readonly string[] {
  if (!Array.isArray(values) || values.length === 0) {
    throw createNimiError({
      message: 'Runtime embedding requires at least one input value',
      code: ReasonCode.SDK_AI_INPUT_INVALID,
      reasonCode: ReasonCode.SDK_AI_INPUT_INVALID,
      actionHint: 'provide_embedding_values',
      source: 'sdk',
    });
  }
  const normalized = values.map(normalizeText);
  if (normalized.some((value) => !value)) {
    throw createNimiError({
      message: 'Runtime embedding input values must be non-empty strings',
      code: ReasonCode.SDK_AI_INPUT_INVALID,
      reasonCode: ReasonCode.SDK_AI_INPUT_INVALID,
      actionHint: 'remove_empty_embedding_values',
      source: 'sdk',
    });
  }
  return normalized;
}

function routePolicyName(policy: RoutePolicy): string {
  if (policy === RoutePolicy.LOCAL) return 'local';
  if (policy === RoutePolicy.CLOUD) return 'cloud';
  if (policy === RoutePolicy.EXTERNAL) return 'external';
  return 'unspecified';
}

function toNimiUsage(usage: UsageStats | undefined): NimiUsage | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    promptTokens: Number(usage.inputTokens || 0),
    completionTokens: Number(usage.outputTokens || 0),
    totalTokens: Number(usage.inputTokens || 0) + Number(usage.outputTokens || 0),
  };
}

function mergeMetadata(...items: readonly (NimiJsonObject | undefined)[]): CoreMetadata | undefined {
  const merged: Record<string, string> = {};
  for (const item of items) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      for (const [key, value] of Object.entries(item)) {
        const normalizedKey = normalizeText(key);
        if (normalizedKey && value !== undefined && value !== null) {
          merged[normalizedKey] = typeof value === 'string' ? value : JSON.stringify(value);
        }
      }
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function requireText(value: unknown, message: string, actionHint: string): string {
  const text = normalizeText(value);
  if (!text) {
    throw createNimiError({
      message,
      code: ReasonCode.SDK_AI_INPUT_INVALID,
      reasonCode: ReasonCode.SDK_AI_INPUT_INVALID,
      actionHint,
      source: 'sdk',
    });
  }
  return text;
}

function normalizeText(value: unknown): string {
  return String(value ?? '').trim();
}
