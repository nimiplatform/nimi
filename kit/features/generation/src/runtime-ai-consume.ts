import {
  ReasonCode,
  asNimiError,
  collectNimiTextStream,
  createNimiError,
  createNimiRuntimeAIModel,
  createNimiRuntimeEmbeddingClient,
  textPart,
  type NimiError,
  type NimiMessagePart,
  type NimiRunEvent,
  type NimiRuntimeAIScenarioClient,
  type NimiRuntimeEmbeddingScenarioClient,
} from '@nimiplatform/kit/core/sdk-contract';
import { runtimeGenerationNonSuccessReasonFromError } from './runtime-diagnostics.js';

export type RuntimeAIConsumeCapabilityId = 'text.generate' | 'chat.stream' | 'text.embed';

export type RuntimeAIConsumeNonSuccessReason =
  | 'input-invalid'
  | 'operation-aborted'
  | 'runtime-call-failed'
  | 'principal-unauthorized'
  | 'sdk-method-unavailable';

export type RuntimeAIConsumeTrace = {
  readonly traceId?: string;
  readonly modelResolved?: string;
  readonly routeDecision?: string;
};

export type RuntimeAIConsumeOutput =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly finishReason: string;
      readonly inputTokens?: number;
      readonly outputTokens?: number;
      readonly totalTokens?: number;
      readonly streamed: boolean;
    }
  | {
      readonly kind: 'embedding';
      readonly vectorCount: number;
      readonly dimensions: number;
      readonly spaceId: string;
      readonly sample: readonly number[];
      readonly totalTokens?: number;
    };

export type RuntimeAIConsumeSuccess = {
  readonly ok: true;
  readonly capabilityId: RuntimeAIConsumeCapabilityId;
  readonly message: string;
  readonly output: RuntimeAIConsumeOutput;
  readonly trace?: RuntimeAIConsumeTrace;
};

export type RuntimeAIConsumeNonSuccess = {
  readonly ok: false;
  readonly capabilityId: RuntimeAIConsumeCapabilityId;
  readonly reason: RuntimeAIConsumeNonSuccessReason;
  readonly message: string;
  readonly error: NimiError;
};

export type RuntimeAIConsumeResult = RuntimeAIConsumeSuccess | RuntimeAIConsumeNonSuccess;

export type RuntimeAIConsumeRuntime = {
  readonly ai: NimiRuntimeAIScenarioClient & NimiRuntimeEmbeddingScenarioClient;
};

export type RuntimeAIConsumeParameters = {
  readonly temperature?: number;
  readonly topP?: number;
  readonly maxTokens?: number;
  readonly topK?: number;
  readonly presencePenalty?: number;
  readonly frequencyPenalty?: number;
  readonly stop?: string | readonly string[];
  readonly seed?: number;
};

export type RuntimeAIConsumeInput = {
  readonly runtime: RuntimeAIConsumeRuntime;
  readonly appId: string;
  readonly capabilityId: RuntimeAIConsumeCapabilityId;
  readonly prompt: string;
  readonly userParts?: readonly NimiMessagePart[];
  readonly inputs?: readonly string[];
  readonly dimensions?: number;
  readonly purpose?: 'retrieval-document' | 'retrieval-query';
  readonly directive?: string;
  readonly parameters?: RuntimeAIConsumeParameters;
  readonly scenarioId: string;
  readonly subjectUserId?: string;
  readonly surfaceId: string;
  readonly metadata?: Readonly<Record<string, string | undefined>>;
  readonly onDelta?: (textDelta: string, accumulatedText: string) => void | Promise<void>;
  readonly onPartial?: (accumulatedText: string) => void | Promise<void>;
  readonly signal?: AbortSignal;
};

/**
 * Executes owner-driven text.generate through the SDK Runtime AI model. The
 * request carries App/capability input only; AIConfig route, implementation,
 * target, Connector, and machine selection remain Runtime-owned.
 */
// @nimi-authority: rule.nimi.sdks.feature-clients.r002
export async function runRuntimeAIConsumeCapability(
  input: RuntimeAIConsumeInput,
): Promise<RuntimeAIConsumeResult> {
  if (input.capabilityId !== 'text.embed' && !input.prompt.trim()) {
    const error = createNimiError({
      message: 'Text generation input is required.',
      code: ReasonCode.SDK_AI_INPUT_INVALID,
      reasonCode: ReasonCode.SDK_AI_INPUT_INVALID,
      actionHint: 'provide_text_generation_input',
      source: 'sdk',
    });
    return {
      ok: false,
      capabilityId: input.capabilityId,
      reason: 'input-invalid',
      message: error.message,
      error,
    };
  }

  try {
    if (input.capabilityId !== 'text.embed' && (input.dimensions !== undefined || input.purpose !== undefined)) {
      throw createNimiError({ reasonCode: ReasonCode.SDK_AI_INPUT_INVALID, message: 'Embedding dimensions and purpose require text.embed.', actionHint: 'provide_embedding_options_only_for_text_embed', source: 'sdk' });
    }
    if (input.capabilityId === 'text.embed') {
      const embedding = createNimiRuntimeEmbeddingClient({
        runtime: input.runtime,
        appId: input.appId,
        subjectUserId: input.subjectUserId,
        metadata: runtimeConsumeMetadata(input),
      });
      const result = await embedding.embedText({
        signal: input.signal,
        values: input.inputs ?? [input.prompt],
        ...(input.dimensions !== undefined ? { dimensions: input.dimensions } : {}),
        ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
      });
      const first = result.embeddings[0] ?? [];
      const trace = runtimeConsumeTrace(result.raw);
      return {
        ok: true,
        capabilityId: input.capabilityId,
        message: `Runtime completed text.embed with ${result.embeddings.length} vector(s).`,
        output: {
          kind: 'embedding',
          vectorCount: result.embeddings.length,
          dimensions: first.length,
          spaceId: result.spaceId,
          sample: first.slice(0, 8),
          ...(result.usage ? { totalTokens: result.usage.totalTokens } : {}),
        },
        ...(trace ? { trace } : {}),
      };
    }
    const model = createNimiRuntimeAIModel({
      runtime: input.runtime,
      appId: input.appId,
      subjectUserId: input.subjectUserId,
      metadata: runtimeConsumeMetadata(input),
    });
    const userContent = input.userParts && input.userParts.length > 0
      ? [textPart(input.prompt), ...input.userParts]
      : [textPart(input.prompt)];
    const request = {
      messages: [
        ...(input.directive?.trim()
          ? [{ role: 'system' as const, content: [textPart(input.directive.trim())] }]
          : []),
        { role: 'user' as const, content: userContent },
      ],
      ...(input.parameters !== undefined ? { parameters: input.parameters } : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    };
    if (input.capabilityId === 'chat.stream') {
      if (!model.streamText) {
        throw createNimiError({
          message: 'Runtime text capability does not support streaming.',
          code: ReasonCode.SDK_AI_RUNTIME_FEATURE_UNSUPPORTED,
          reasonCode: ReasonCode.SDK_AI_RUNTIME_FEATURE_UNSUPPORTED,
          actionHint: 'use_streaming_capable_model',
          source: 'sdk',
        });
      }
      let accumulatedText = '';
      let traceId: string | undefined;
      let modelResolved: string | undefined;
      let routeDecision: string | undefined;
      const stream = await model.streamText(request);
      async function* observed(): AsyncIterable<NimiRunEvent> {
        for await (const event of stream) {
          if (event.type === 'start') {
            if (event.traceId) traceId = event.traceId;
            if (event.model?.modelId) modelResolved = event.model.modelId;
            if (event.routeDecision) routeDecision = event.routeDecision;
          } else if (event.type === 'text-delta' && event.text) {
            accumulatedText += event.text;
            await input.onDelta?.(event.text, accumulatedText);
            await input.onPartial?.(accumulatedText);
          }
          yield event;
        }
      }
      const result = await collectNimiTextStream(observed());
      const trace = runtimeConsumeTrace({ traceId, modelResolved, routeDecision });
      return {
        ok: true,
        capabilityId: input.capabilityId,
        message: result.text,
        output: {
          kind: 'text',
          text: result.text,
          finishReason: result.finishReason ?? '',
          ...(result.usage ? {
            inputTokens: result.usage.promptTokens,
            outputTokens: result.usage.completionTokens,
            totalTokens: result.usage.totalTokens,
          } : {}),
          streamed: true,
        },
        ...(trace ? { trace } : {}),
      };
    }
    const result = await model.generateText(request);
    const trace = runtimeConsumeTrace(result.raw);
    return {
      ok: true,
      capabilityId: input.capabilityId,
      message: result.text,
      output: {
        kind: 'text',
        text: result.text,
        finishReason: result.finishReason,
        ...(result.usage ? {
          inputTokens: result.usage.promptTokens,
          outputTokens: result.usage.completionTokens,
          totalTokens: result.usage.totalTokens,
        } : {}),
        streamed: false,
      },
      ...(trace ? { trace } : {}),
    };
  } catch (cause) {
    const aborted = input.signal?.aborted || (cause instanceof Error && cause.name === 'AbortError');
    const error = asNimiError(cause, {
      reasonCode: aborted ? ReasonCode.OPERATION_ABORTED : ReasonCode.RUNTIME_CALL_FAILED,
      ...(!aborted ? { actionHint: 'inspect_runtime_ai_execution' } : {}),
      source: aborted ? 'sdk' : 'runtime',
    });
    return {
      ok: false,
      capabilityId: input.capabilityId,
      reason: runtimeAIConsumeNonSuccessReasonFromError(error),
      message: error.message,
      error,
    };
  }
}

function runtimeAIConsumeNonSuccessReasonFromError(error: NimiError): RuntimeAIConsumeNonSuccessReason {
  const reasonCode = text(error.reasonCode) || text(error.code);
  if (reasonCode === ReasonCode.OPERATION_ABORTED) return 'operation-aborted';
  return reasonCode === ReasonCode.SDK_AI_INPUT_INVALID
    ? 'input-invalid'
    : runtimeGenerationNonSuccessReasonFromError(error);
}

function runtimeConsumeMetadata(input: RuntimeAIConsumeInput): Record<string, string> {
  return Object.fromEntries(Object.entries({
    scenarioId: input.scenarioId,
    surfaceId: input.surfaceId,
    ...(input.metadata ?? {}),
  }).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0));
}

function runtimeConsumeTrace(raw: unknown): RuntimeAIConsumeTrace | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const traceId = text(record.traceId);
  const modelResolved = text(record.modelResolved);
  const routeDecision = text(record.routeDecision);
  if (!traceId && !modelResolved && !routeDecision) return undefined;
  return {
    ...(traceId ? { traceId } : {}),
    ...(modelResolved ? { modelResolved } : {}),
    ...(routeDecision ? { routeDecision } : {}),
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
