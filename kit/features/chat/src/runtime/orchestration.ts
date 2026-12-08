import type {
  NimiAiModel,
  NimiGenerateTextRequest,
  NimiJsonObject,
  NimiMessage,
  NimiMessagePart,
  NimiRunEvent,
  NimiRuntimeAIModelOptions,
  NimiRuntimeAIReasoningOptions,
  NimiUsage,
} from '@nimiplatform/kit/core/sdk-contract';
import type {
  ConversationOrchestrationProvider,
  ConversationRuntimeAdapter,
  ConversationRuntimeTextMessage,
  ConversationRuntimeTextRequest,
  ConversationRuntimeTrace,
  ConversationRuntimeUsage,
  ConversationTurnError,
  ConversationTurnEvent,
  ConversationTurnHistoryMessage,
  ConversationTurnInput,
} from '../orchestration/contracts.js';
import {
  buildConversationHistoryWindow,
  type ConversationHistoryBudget,
  type ConversationTokenCounter,
} from '../orchestration/history-window.js';
import {
  createAssistantOutputCollector,
  toAssistantTurnItems,
} from './assistant-output.js';

const SIMPLE_AI_PROVIDER_CAPABILITIES = {
  reasoning: true,
  continuity: false,
  firstBeat: false,
  voiceInput: false,
  voiceOutput: false,
  imageGeneration: false,
  videoGeneration: false,
} as const;

type SdkContractModule = typeof import('@nimiplatform/kit/core/sdk-contract');

let sdkContractModulePromise: Promise<SdkContractModule> | null = null;

function loadSdkContract(): Promise<SdkContractModule> {
  sdkContractModulePromise ??= import('@nimiplatform/kit/core/sdk-contract');
  return sdkContractModulePromise;
}

export type SimpleAiConversationProviderOptions = {
  runtimeAdapter: ConversationRuntimeAdapter;
  historyBudget?: Partial<ConversationHistoryBudget>;
  countTokens?: ConversationTokenCounter;
  /** Refuse a too-large request instead of silently dropping older messages. */
  preserveHistory?: boolean;
  resolveSystemPrompt?: (input: ConversationTurnInput) => string | null | undefined;
  resolveRuntimeUserMessage?: (
    input: ConversationTurnInput,
    context: {
      normalizedUserText: string;
    },
  ) => ConversationRuntimeTextMessage;
  resolveRuntimeRequest?: (
    input: ConversationTurnInput,
    context: {
      historyWindow: readonly ConversationTurnHistoryMessage[];
      messages: readonly ConversationRuntimeTextMessage[];
      systemPrompt: string | null;
    },
  ) => Omit<
    ConversationRuntimeTextRequest,
    'modeId' | 'threadId' | 'turnId' | 'messages' | 'systemPrompt' | 'signal'
  >;
};

export type SdkConversationRuntimeAdapterOptions = {
  runtime: NimiRuntimeAIModelOptions['runtime'];
  appId: string;
};

export function createSimpleAiConversationProvider(
  options: SimpleAiConversationProviderOptions,
): ConversationOrchestrationProvider {
  return {
    modeId: 'simple-ai',
    capabilities: SIMPLE_AI_PROVIDER_CAPABILITIES,
    async *runTurn(input: ConversationTurnInput): AsyncIterable<ConversationTurnEvent> {
      const normalizedUserText = normalizeText(input.userMessage.text);
      if (!normalizedUserText) {
        throw new Error('simple-ai conversation turn requires a non-empty user message');
      }

      const visibleHistory = input.history.filter((message) => (
        message.role !== 'system' && normalizeText(message.text).length > 0
      ));
      const windowResult = buildConversationHistoryWindow({
        history: visibleHistory,
        budget: options.historyBudget,
        countTokens: options.countTokens,
      });
      if (options.preserveHistory && windowResult.trimmedCount > 0) {
        throw new Error('The conversation exceeds the history budget. Start a new conversation or explicitly shorten the history.');
      }
      const historyWindow = windowResult.messages;
      const systemPrompt = normalizeNullableText(
        options.resolveSystemPrompt ? options.resolveSystemPrompt(input) : input.systemPrompt,
      );
      const userRuntimeMessage = options.resolveRuntimeUserMessage
        ? normalizeRuntimeUserMessage(
          options.resolveRuntimeUserMessage(input, { normalizedUserText }),
          normalizedUserText,
        )
        : {
          role: 'user' as const,
          text: normalizedUserText,
          name: null,
        };
      const messages: ConversationRuntimeTextMessage[] = [
        ...historyWindow.map(toRuntimeTextMessage),
        userRuntimeMessage,
      ];
      const runtimeRequest = options.resolveRuntimeRequest
        ? options.resolveRuntimeRequest(input, {
          historyWindow,
          messages,
          systemPrompt,
        })
        : {};

      const request = toConversationRuntimeTextRequest({
        modeId: 'simple-ai',
        threadId: input.threadId,
        turnId: input.turnId,
        messages,
        systemPrompt,
        signal: input.signal,
        ...runtimeRequest,
      });
      // Validate stored assistant outputItems and continuity carriers before dispatch.
      toNimiGenerateTextRequest(request);
      const output = createAssistantOutputCollector();
      let outputText = '';
      let reasoningText = '';
      let traceInfo: { traceId?: string; modelResolved?: string; routeDecision?: string } | undefined;
      let usage: NimiUsage | undefined;
      let finishReason: string | undefined;

      yield {
        type: 'turn-started',
        modeId: 'simple-ai',
        threadId: input.threadId,
        turnId: input.turnId,
      };

      if (input.signal?.aborted) {
        yield {
          type: 'turn-canceled',
          turnId: input.turnId,
          scope: 'turn',
        };
        return;
      }

      try {
        const events = await options.runtimeAdapter.streamText(request);
        let terminated = false;
        for await (const event of events) {
          if (input.signal?.aborted) {
            yield toTurnCanceled(input.turnId, outputText, reasoningText, finishReason, usage, traceInfo);
            return;
          }
          if (event.type === 'start') {
            traceInfo = {
              ...(event.traceId ? { traceId: event.traceId } : traceInfo?.traceId ? { traceId: traceInfo.traceId } : {}),
              ...(event.model?.modelId ? { modelResolved: event.model.modelId } : traceInfo?.modelResolved ? { modelResolved: traceInfo.modelResolved } : {}),
              ...(event.routeDecision ? { routeDecision: event.routeDecision } : traceInfo?.routeDecision ? { routeDecision: traceInfo.routeDecision } : {}),
            };
          } else if (event.type === 'reasoning-delta' || event.type === 'reasoning-summary-delta') {
            reasoningText += event.text;
            if (event.type === 'reasoning-summary-delta') {
              try {
                output.summary(event.text, event.itemIndex);
              } catch (error) {
                yield invalidSimpleAIOutput(input.turnId, error, outputText);
                return;
              }
            }
            yield {
              type: 'reasoning-delta',
              turnId: input.turnId,
              textDelta: event.text,
            };
          } else if (event.type === 'text-delta') {
            outputText += event.text;
            try {
              output.text(event.text, event.itemIndex);
            } catch (error) {
              yield invalidSimpleAIOutput(input.turnId, error, outputText);
              return;
            }
            yield {
              type: 'text-delta',
              turnId: input.turnId,
              textDelta: event.text,
            };
          } else if (event.type === 'reasoning-continuity') {
            try {
              output.continuity(event.carrier, event.itemIndex);
            } catch (error) {
              yield invalidSimpleAIOutput(input.turnId, error, outputText);
              return;
            }
          } else if (event.type === 'tool-call') {
            yield unsupportedSimpleAITextBehavior(input.turnId, 'tool-call');
            return;
          } else if (event.type === 'error') {
            terminated = true;
            const trace = toConversationRuntimeTrace(traceInfo, event.cause);
            yield {
              type: 'turn-failed',
              turnId: input.turnId,
              error: toConversationTurnError(event),
              ...(outputText ? { outputText } : {}),
              ...(reasoningText ? { reasoningText } : {}),
              ...(finishReason ? { finishReason } : {}),
              ...(usage ? { usage: toConversationRuntimeUsage(usage) } : {}),
              ...(trace ? { trace } : {}),
            };
            return;
          } else if (event.type === 'done') {
            terminated = true;
            finishReason = event.finishReason;
            usage = event.usage;
            let outputItems: ReturnType<typeof output.complete>;
            try {
              outputItems = output.complete();
            } catch (error) {
              yield invalidSimpleAIOutput(input.turnId, error, outputText);
              return;
            }
            yield {
              type: 'turn-completed',
              turnId: input.turnId,
              outputText,
              reasoningText: reasoningText || undefined,
              finishReason,
              usage: toConversationRuntimeUsage(usage),
              trace: toConversationRuntimeTrace(traceInfo),
              ...(outputItems ? { outputItems } : {}),
            };
            return;
          }
        }
        if (!terminated) {
          if (input.signal?.aborted) {
            yield toTurnCanceled(input.turnId, outputText, reasoningText, finishReason, usage, traceInfo);
          } else {
            const trace = toConversationRuntimeTrace(traceInfo);
            yield {
              type: 'turn-failed',
              turnId: input.turnId,
              error: {
                code: 'SDK_AI_STREAM_TERMINAL_EVIDENCE_MISSING',
                message: 'conversation runtime stream ended without terminal evidence',
              },
              ...(outputText ? { outputText } : {}),
              ...(reasoningText ? { reasoningText } : {}),
              ...(usage ? { usage: toConversationRuntimeUsage(usage) } : {}),
              ...(trace ? { trace } : {}),
            };
          }
        }
      } catch (error) {
        if (input.signal?.aborted || isAbortLikeError(error)) {
          yield toTurnCanceled(input.turnId, outputText, reasoningText, finishReason, usage, traceInfo);
          return;
        }
        const trace = toConversationRuntimeTrace(traceInfo, error);
        yield {
          type: 'turn-failed',
          turnId: input.turnId,
          error: toConversationTurnError(error),
          ...(outputText ? { outputText } : {}),
          ...(reasoningText ? { reasoningText } : {}),
          ...(finishReason ? { finishReason } : {}),
          ...(usage ? { usage: toConversationRuntimeUsage(usage) } : {}),
          ...(trace ? { trace } : {}),
        };
      }
    },
  };
}

export function createSdkConversationRuntimeAdapter(
  options: SdkConversationRuntimeAdapterOptions,
): ConversationRuntimeAdapter {
  return {
    async streamText(request) {
      const { createNimiRuntimeAIModel } = await loadSdkContract();
      const model = createNimiRuntimeAIModel({
        runtime: options.runtime,
        appId: normalizeRequiredText(options.appId, 'conversation runtime adapter requires an explicit appId'),
        subjectUserId: normalizeNullableText(request.subjectUserId) || undefined,
        timeoutMs: request.timeoutMs,
        metadata: toNimiJsonObject(request.metadata),
        reasoning: toNimiRuntimeReasoning(request.reasoning),
      });
      if (!model.streamText) {
        throw new Error('Runtime text capability does not support streaming');
      }
      return model.streamText(toNimiGenerateTextRequest(request));
    },
  };
}

export type ModelConversationRuntimeAdapterOptions = {
  /**
   * A text model already bound to its caller, such as the protected App model
   * from `createNimiLocalAppTextModel`. It carries the App identity and the
   * App's configured route itself.
   */
  model: NimiAiModel;
};

/**
 * Drives simple-ai turns through a caller-bound model. The bound model cannot
 * take per-request Runtime options, so a request that sets them fails closed
 * instead of silently losing them.
 */
export function createModelConversationRuntimeAdapter(
  options: ModelConversationRuntimeAdapterOptions,
): ConversationRuntimeAdapter {
  return {
    async streamText(request) {
      const unsupported = [
        normalizeNullableText(request.subjectUserId) ? 'subjectUserId' : '',
        request.timeoutMs !== undefined ? 'timeoutMs' : '',
        request.metadata && Object.keys(request.metadata).length > 0 ? 'metadata' : '',
      ].filter(Boolean);
      if (unsupported.length > 0) {
        throw new Error(`a caller-bound conversation model cannot carry ${unsupported.join(', ')}`);
      }
      if (!options.model.streamText) {
        throw new Error('the conversation model does not support streaming');
      }
      return options.model.streamText(toNimiGenerateTextRequest(request, { metadata: false }));
    },
  };
}

function toTurnCanceled(
  turnId: string,
  outputText: string,
  reasoningText: string,
  finishReason: string | undefined,
  usage: NimiUsage | undefined,
  traceInfo: { traceId?: string; modelResolved?: string; routeDecision?: string } | undefined,
): ConversationTurnEvent {
  const trace = toConversationRuntimeTrace(traceInfo);
  return {
    type: 'turn-canceled',
    turnId,
    scope: 'turn',
    ...(outputText ? { outputText } : {}),
    ...(reasoningText ? { reasoningText } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(usage ? { usage: toConversationRuntimeUsage(usage) } : {}),
    ...(trace ? { trace } : {}),
  };
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const record = error as { readonly name?: unknown; readonly code?: unknown; readonly reasonCode?: unknown };
  return record.name === 'AbortError'
    || record.code === 'OPERATION_ABORTED'
    || record.reasonCode === 'OPERATION_ABORTED';
}

function unsupportedSimpleAITextBehavior(
  turnId: string,
  behavior: 'tool-call',
): ConversationTurnEvent {
  return {
    type: 'turn-failed',
    turnId,
    error: {
      code: 'AI_TEXT_BEHAVIOR_UNSUPPORTED',
      message: `simple-ai conversation does not own ${behavior} workflow state`,
      retriable: false,
    },
  };
}

function invalidSimpleAIOutput(turnId: string, error: unknown, outputText: string): ConversationTurnEvent {
  return {
    type: 'turn-failed',
    turnId,
    error: {
      code: 'AI_OUTPUT_INVALID',
      message: error instanceof Error ? error.message : 'simple-ai conversation received invalid ordered model output',
      retriable: false,
    },
    outputText: outputText || undefined,
  };
}

function toConversationRuntimeUsage(
  usage: {
    readonly promptTokens?: number;
    readonly completionTokens?: number;
    readonly totalTokens?: number;
  } | undefined,
): ConversationRuntimeUsage | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    inputTokens: usage.promptTokens,
    outputTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
  };
}

function toConversationRuntimeTrace(
  trace: unknown,
  errorCause?: unknown,
): ConversationRuntimeTrace | undefined {
  const traceRecord = toRecord(trace);
  const errorRecord = toRecord(errorCause);
  const traceId = normalizeNullableText(trace)
    || normalizeNullableText(traceRecord?.traceId)
    || normalizeNullableText(errorRecord?.traceId);
  const promptTraceId = normalizeNullableText(traceRecord?.promptTraceId)
    || normalizeNullableText(errorRecord?.promptTraceId);
  const modelResolved = normalizeNullableText(traceRecord?.modelResolved);
  const routeDecision = normalizeNullableText(traceRecord?.routeDecision);
  return traceId || promptTraceId || modelResolved || routeDecision
    ? {
      ...(traceId ? { traceId } : {}),
      ...(promptTraceId ? { promptTraceId } : {}),
      ...(modelResolved ? { modelResolved } : {}),
      ...(routeDecision ? { routeDecision } : {}),
    }
    : undefined;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object'
    ? value as Record<string, unknown>
    : null;
}

function toConversationRuntimeTextRequest(request: ConversationRuntimeTextRequest): ConversationRuntimeTextRequest {
  return {
    ...request,
    subjectUserId: normalizeNullableText(request.subjectUserId) || undefined,
    systemPrompt: normalizeNullableText(request.systemPrompt),
  };
}

function toRuntimeTextMessage(
  message: ConversationTurnHistoryMessage,
): ConversationRuntimeTextMessage {
  if (message.outputItems && message.role !== 'assistant') {
    throw new Error('simple-ai history outputItems belong only to assistant messages');
  }
  return {
    role: message.role,
    text: normalizeText(message.text),
    name: normalizeNullableText(message.name),
    ...(message.outputItems?.length ? { outputItems: message.outputItems } : {}),
  };
}

function normalizeRuntimeUserMessage(
  message: ConversationRuntimeTextMessage,
  fallbackText: string,
): ConversationRuntimeTextMessage {
  if (message.role !== 'user') {
    throw new Error('simple-ai runtime user message resolver must return a user message');
  }
  const text = normalizeText(message.text) || fallbackText;
  if (!text) {
    throw new Error('simple-ai runtime user message resolver returned an empty message');
  }
  return {
    ...message,
    role: 'user',
    text,
    name: normalizeNullableText(message.name),
  };
}

function toConversationTurnError(error: unknown): ConversationTurnError {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    // A shell error pairs a generic standard code with the typed Runtime
    // reason, which is the one a conversation owner can act on.
    const cause = toRecord(record.cause);
    const code = normalizeNullableText(record.reasonCode)
      || normalizeNullableText(cause?.reasonCode)
      || normalizeNullableText(record.code);
    const message = normalizeNullableText(record.message);
    if (code || message) {
      return {
        code: code || 'RUNTIME_CALL_FAILED',
        message: message || 'conversation runtime stream failed',
      };
    }
  }
  if (error instanceof Error) {
    return {
      code: error.name || 'RUNTIME_CALL_FAILED',
      message: error.message || 'conversation runtime stream failed',
    };
  }
  return {
    code: 'RUNTIME_CALL_FAILED',
    message: String(error || 'conversation runtime stream failed'),
  };
}

// Only set fields become keys, so a strict model binding (such as the
// protected App text model) sees no field it cannot carry.
function toNimiGenerateTextRequest(
  request: ConversationRuntimeTextRequest,
  options: { readonly metadata: boolean } = { metadata: true },
): NimiGenerateTextRequest {
  const messages: NimiMessage[] = [];
  const systemPrompt = normalizeNullableText(request.systemPrompt);
  if (systemPrompt) {
    messages.push({
      role: 'system',
      content: [toTextPart(systemPrompt)],
    });
  }
  messages.push(...request.messages.map(toNimiMessage));
  const metadata = options.metadata ? toNimiJsonObject(request.metadata) : undefined;
  const parameters = {
    ...(request.reasoning === undefined ? {} : { reasoning: request.reasoning }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.topP === undefined ? {} : { topP: request.topP }),
    ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
    ...(metadata ? { metadata } : {}),
  };
  return {
    messages,
    ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
    ...(request.signal ? { signal: request.signal } : {}),
  };
}

function toNimiMessage(message: ConversationRuntimeTextMessage): NimiMessage {
  const name = normalizeNullableText(message.name);
  if (message.role === 'assistant') {
    // An earlier assistant turn is replayed as its canonical ordered output.
    return {
      role: 'assistant',
      content: [],
      ...(name ? { name } : {}),
      turnItems: toAssistantTurnItems(normalizeText(message.text), message.outputItems),
    };
  }
  const content = Array.isArray(message.content)
    ? message.content
    : [toTextPart(normalizeText(message.content ?? message.text))];
  return {
    role: message.role,
    content,
    ...(name ? { name } : {}),
  };
}

function toTextPart(text: string): NimiMessagePart {
  return { type: 'text', text };
}

function toNimiRuntimeReasoning(
  reasoning: ConversationRuntimeTextRequest['reasoning'],
): NimiRuntimeAIReasoningOptions | undefined {
	if (!reasoning) {
		return undefined;
	}
	return reasoning;
}

function toNimiJsonObject(value: Record<string, string> | undefined): NimiJsonObject | undefined {
  if (!value || Object.keys(value).length === 0) {
    return undefined;
  }
  return { ...value };
}

function normalizeRequiredText(value: unknown, message: string): string {
  const normalized = normalizeText(value);
  if (!normalized) {
    throw new Error(message);
  }
  return normalized;
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeNullableText(value: unknown): string | null {
  const normalized = normalizeText(value);
  return normalized || null;
}
