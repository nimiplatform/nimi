import type { NimiLocalAppAIConsumptionClient } from '../app/local-app-runtime-platform-ai.js';
import { validateLocalAppTextInput, modelTextOutputToLocalApp, localAppTextOutputToModel, isLocalAppTextImageMime, isLocalAppTextMediaMime, type NimiLocalAppTextPart, type NimiLocalAppTextTurnInput, type NimiLocalAppTextTurnItem } from '../app/local-app-text.js';
import { assertExactKeys, localAppError, localAppProjectionError } from '../app/local-app-runtime-platform-validation.js';
import type { NimiRunEvent } from '../contracts/index.js';
import { createNimiError } from '../../types/index.js';
import {
  createPostTerminalPresentationCanceledError,
  ensureOutcomeUncertainMessage,
  isOutcomeUncertainError,
  NIMI_OUTCOME_UNCERTAIN_ACTION_HINT,
  projectImmediateExecutionFailure,
} from '../../runtime/immediate-execution-outcome.js';
import { withTextStreamCleanupFailure } from '../text-stream-cleanup.js';
import {
  mergeSlotSelection,
  validateRoutePolicyConstraint,
  type NimiAppAIConfigSelection,
  type NimiRoutePolicyConstraint,
} from './capability-configuration.js';
import { collectNimiTextStream, type NimiAiModel, type NimiGenerateTextRequest } from './index.js';

export type NimiLocalAppTextModelOptions = {
  /** Explicit Runtime mode. SYNC exposes events only after the complete result. */
  readonly executionMode?: 'stream' | 'sync';
  /** Per Runtime call. Up to 120 s, or 300 s for turns declaring function tools. */
  readonly timeoutMs?: number;
  readonly slotId?: string;
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
};

type TextCarrier = Pick<NimiLocalAppAIConsumptionClient, 'text'>;
type SynchronousTextCarrier = Pick<NimiLocalAppAIConsumptionClient, 'text' | 'scenario'>;

function invalid(detail: string): never {
  return localAppError(`Local App text model cannot represent ${detail}.`, 'SDK_LOCAL_APP_INPUT_INVALID', 'use_admitted_local_app_text_fields');
}

function localInput(
  request: NimiGenerateTextRequest,
  timeoutMs?: number,
  selection?: NimiAppAIConfigSelection,
  routePolicy?: NimiRoutePolicyConstraint,
): NimiLocalAppTextTurnInput {
  assertExactKeys(request, ['messages', 'tools', 'toolChoice', 'responseFormat', 'parameters', 'signal'], 'text model request');
  const parameters = request.parameters ?? {};
  assertExactKeys(parameters, ['reasoning', 'temperature', 'topP', 'topK', 'maxTokens', 'presencePenalty', 'frequencyPenalty', 'stop', 'seed'], 'Local App text parameters');
  if (!Array.isArray(request.messages)) invalid('messages');
  const messages = request.messages.map((message) => {
    assertExactKeys(message, ['role', 'content', 'turnItems'], 'Local App model message');
    if (!Array.isArray(message.content)) invalid('message content');
    const items = message.turnItems;
    if (items !== undefined && !Array.isArray(items)) invalid('ordered transcript');
    if (Array.isArray(items) && items.length > 0) {
      if (message.content.length !== 0 || (message.role !== 'assistant' && message.role !== 'tool')) invalid('ordered transcript');
      if (message.role === 'tool' && items.some((item) => item?.type !== 'tool-result')) invalid('tool transcript');
      const turnItems = items.map((item) => item.type === 'output'
        ? { ...item, output: modelTextOutputToLocalApp(item.output) } : item);
      return { role: 'assistant' as const, text: '', turnItems: turnItems as readonly NimiLocalAppTextTurnItem[] };
    }
    if (message.role !== 'system' && message.role !== 'user') invalid('non-canonical assistant transcript');
    if (message.content.some((part) => part?.type !== 'text')) {
      if (message.role !== 'user') invalid('media outside a user message');
      const parts = message.content.map((part): NimiLocalAppTextPart => {
        if (part?.type === 'text') {
          assertExactKeys(part, ['type', 'text'], 'Local App message part');
          if (typeof part.text !== 'string') return invalid('text content');
          return { type: 'text', text: part.text };
        }
        if (part?.type === 'file') {
          assertExactKeys(part, ['type', 'mediaType', 'data', 'filename'], 'Local App image file');
          if (typeof part.data !== 'string' || !isLocalAppTextImageMime(part.mediaType) || (part.filename !== undefined && typeof part.filename !== 'string')) return invalid('image file metadata');
          return { type: 'image-url', url: part.data };
        }
        if (part?.type === 'artifact-ref') {
          assertExactKeys(part, ['type', 'artifactId', 'mediaType', 'displayName'], 'Local App media artifact');
          if (typeof part.artifactId !== 'string' || !part.artifactId || !isLocalAppTextMediaMime(part.mediaType)
            || (part.displayName !== undefined && typeof part.displayName !== 'string')) return invalid('media artifact reference; use the App artifact upload result');
          return { type: 'artifact-ref', artifactId: part.artifactId, mediaType: part.mediaType, ...(part.displayName === undefined ? {} : { displayName: part.displayName }) };
        }
        return invalid('non-image content');
      });
      return { role: 'user' as const, text: '', parts };
    }
    const text = message.content.map((part) => {
      assertExactKeys(part, ['type', 'text'], 'Local App message part');
      if (part.type !== 'text' || typeof part.text !== 'string') invalid('non-text content');
      return part.text;
    }).join('');
    return { role: message.role, text };
  });
  if (request.tools !== undefined && !Array.isArray(request.tools)) invalid('tools');
  const tools = request.tools?.map((tool) => {
    if (tool.type === 'provider') invalid('provider tools');
    assertExactKeys(tool, ['type', 'name', 'description', 'inputSchema', 'execute', 'policy', 'visibility'], 'Local App function tool');
    if ((tool.execute !== undefined && typeof tool.execute !== 'function') || tool.visibility === 'internal') invalid('function tool metadata');
    // Execution/approval policy stays with the caller. A model only receives
    // the declaration; this binding never invokes the callback.
    return { type: 'function' as const, name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
  });
  return validateLocalAppTextInput({
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(selection ? { selection } : {}),
    ...(routePolicy && routePolicy !== 'unspecified' ? { routePolicy } : {}),
    messages, tools, toolChoice: request.toolChoice, responseFormat: request.responseFormat,
    ...parameters, stop: typeof parameters.stop === 'string' ? [parameters.stop] : parameters.stop,
  });
}

/** Bind one model step to an explicitly selected protected Runtime mode.
 * The default collects the text-turn stream. SYNC executes one Scenario and
 * projects its complete ordered output as events; it never retries in another
 * mode. Neither mode executes business tools or owns a multi-step workflow.
 */
// @nimi-authority: rule.nimi.sdks.feature-clients.local-app-text-behaviors
export function createNimiLocalAppTextModel(ai: TextCarrier, options?: NimiLocalAppTextModelOptions & { readonly executionMode?: 'stream' }): NimiAiModel;
export function createNimiLocalAppTextModel(ai: SynchronousTextCarrier, options: NimiLocalAppTextModelOptions): NimiAiModel;
export function createNimiLocalAppTextModel(
  ai: TextCarrier & Partial<Pick<NimiLocalAppAIConsumptionClient, 'scenario'>>,
  options: NimiLocalAppTextModelOptions = {},
): NimiAiModel {
  assertExactKeys(options, ['executionMode', 'slotId', 'selection', 'routePolicy', 'timeoutMs'], 'Local App text model options');
  const deadline = options.timeoutMs;
  if (options.executionMode !== undefined && options.executionMode !== 'sync' && options.executionMode !== 'stream') invalid('execution mode');
  if (options.executionMode === 'sync' && typeof ai.scenario?.execute !== 'function') invalid('synchronous Scenario carrier');
  const resolvedSelection = mergeSlotSelection(options.slotId, options.selection);
  const resolvedRoutePolicy = options.routePolicy !== undefined ? validateRoutePolicyConstraint(options.routePolicy) : undefined;

  async function* executeText(request: NimiGenerateTextRequest): AsyncGenerator<NimiRunEvent> {
    if (request.signal?.aborted) {
      throw projectImmediateExecutionFailure(request.signal.reason, {
        methodId: '/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario',
        submitted: false,
        canceled: true,
        cancelReason: request.signal.reason,
      });
    }
    const { selection: _sel, routePolicy: _rp, timeoutMs, ...textSpec } = localInput(request, deadline, resolvedSelection, resolvedRoutePolicy);
    let result: Awaited<ReturnType<NonNullable<typeof ai.scenario>['execute']>>;
    try {
      const executeOptions = {
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(resolvedSelection ? { selection: resolvedSelection } : {}),
        ...(resolvedRoutePolicy && resolvedRoutePolicy !== 'unspecified' ? { routePolicy: resolvedRoutePolicy } : {}),
      };
      result = await ai.scenario!.execute(
        { type: 'text-generate', ...textSpec },
        Object.keys(executeOptions).length > 0 ? executeOptions : undefined,
      );
    } catch (error) {
      throw projectImmediateExecutionFailure(error, {
        methodId: '/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario',
        submitted: true,
        canceled: Boolean(request.signal?.aborted),
        cancelReason: request.signal?.aborted ? request.signal.reason : undefined,
      });
    }
    if (result.output.type !== 'text-generate') localAppProjectionError('synchronous text output');
    const knownTerminal = {
      finishReason: result.output.finishReason,
      usage: result.output.usage,
      traceId: result.traceId,
    };
    if (request.signal?.aborted) {
      throw createPostTerminalPresentationCanceledError({
        cancelReason: request.signal.reason,
        ...knownTerminal,
      });
    }
    for (const [itemIndex, localItem] of result.output.items.entries()) {
      if (request.signal?.aborted) {
        throw createPostTerminalPresentationCanceledError({
          cancelReason: request.signal.reason,
          ...knownTerminal,
        });
      }
      const item = localAppTextOutputToModel(localItem);
      if (item.type === 'text') yield { type: 'text-delta', text: item.text, itemIndex };
      else if (item.type === 'reasoning-summary') yield { type: 'reasoning-summary-delta', text: item.text, itemIndex, itemCompleted: true };
      else if (item.type === 'tool-call') yield { type: 'tool-call', toolCall: item.toolCall, itemIndex };
      else if (item.type === 'reasoning-continuity') yield { type: 'reasoning-continuity', carrier: item.carrier, itemIndex, itemCompleted: true };
      else localAppProjectionError('synchronous text output item');
    }
    if (request.signal?.aborted) {
      throw createPostTerminalPresentationCanceledError({
        cancelReason: request.signal.reason,
        ...knownTerminal,
      });
    }
    yield { type: 'done', finishReason: result.output.finishReason, ...(result.output.usage ? { usage: result.output.usage } : {}) };
  }

  async function* streamText(request: NimiGenerateTextRequest): AsyncGenerator<NimiRunEvent> {
    if (request.signal?.aborted) {
      throw projectImmediateExecutionFailure(request.signal.reason, {
        methodId: '/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn',
        submitted: false,
        canceled: true,
        cancelReason: request.signal.reason,
      });
    }
    const input = localInput(request, deadline, resolvedSelection, resolvedRoutePolicy);
    let stream: Awaited<ReturnType<typeof ai.text.streamTurn>> | undefined;
    let close: Promise<void> | undefined;
    let dispatched = false;
    let observedTerminal = false;
    let observedCompletion: { readonly finishReason: string; readonly usage?: { readonly promptTokens?: number; readonly completionTokens?: number; readonly totalTokens?: number; readonly cachedInputTokens?: number; readonly reasoningOutputTokens?: number }; readonly traceId?: string } | undefined;
    let failed = false;
    let primaryFailure: unknown;
    const abort = () => {
      if (stream) {
        close ??= stream.cancel();
        void close.catch(() => {}); // observed by finally, not an unhandled rejection
      }
    };
    request.signal?.addEventListener('abort', abort, { once: true });
    try {
      dispatched = true;
      stream = await ai.text.streamTurn(input);
      if (request.signal?.aborted) { abort(); request.signal.throwIfAborted(); }
      for await (const event of stream) {
        request.signal?.throwIfAborted();
        if (event.type === 'delta') yield { type: 'text-delta', text: event.text, itemIndex: event.itemIndex };
        else if (event.type === 'reasoning-summary') yield { type: 'reasoning-summary-delta', text: event.text, itemIndex: event.itemIndex, itemCompleted: event.itemCompleted };
        else if (event.type === 'tool-call') yield { type: 'tool-call', toolCall: event.toolCall, itemIndex: event.itemIndex };
        else if (event.type === 'reasoning-continuity') yield { type: 'reasoning-continuity', carrier: { ...event.carrier, payload: new Uint8Array(event.carrier.payload) }, itemIndex: event.itemIndex, itemCompleted: true };
        else if (event.type === 'completed') {
          observedTerminal = true;
          observedCompletion = { finishReason: event.finishReason, usage: event.usage, traceId: event.traceId };
          yield { type: 'done', finishReason: event.finishReason, ...(event.configuration ? { configuration: event.configuration } : {}), ...(event.usage ? { usage: event.usage } : {}) };
        } else {
          observedTerminal = true;
          const outcomeUncertain = event.interruption?.resubmitDisposition === 'outcome-uncertain';
          throw createNimiError({
            message: outcomeUncertain
              ? ensureOutcomeUncertainMessage(`Nimi text generation failed: ${event.reasonCode}`)
              : `Nimi text generation failed: ${event.reasonCode}.`,
            code: event.reasonCode,
            reasonCode: event.reasonCode,
            actionHint: outcomeUncertain ? (event.actionHint || NIMI_OUTCOME_UNCERTAIN_ACTION_HINT) : event.actionHint,
            traceId: event.traceId,
            source: 'runtime',
            interruption: event.interruption,
            ...(event.diagnostic ? { diagnostic: event.diagnostic } : {}),
            retryable: !outcomeUncertain && (event.interruption?.resubmitDisposition === 'caller-may-resubmit' || Boolean(event.diagnostic?.retryable)),
          });
        }
      }
      if (request.signal?.aborted) {
        if (observedCompletion) {
          throw createPostTerminalPresentationCanceledError({
            cancelReason: request.signal.reason,
            ...observedCompletion,
          });
        }
        request.signal.throwIfAborted();
      }
    } catch (error) {
      failed = true;
      if (isOutcomeUncertainError(error)) {
        primaryFailure = projectImmediateExecutionFailure(error, {
          methodId: '/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn',
          submitted: dispatched,
          canceled: Boolean(request.signal?.aborted),
          cancelReason: request.signal?.aborted ? request.signal.reason : undefined,
        });
      } else if (observedTerminal) {
        primaryFailure = error;
      } else if (request.signal?.aborted) {
        primaryFailure = projectImmediateExecutionFailure(request.signal.reason ?? error, {
          methodId: '/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn',
          submitted: dispatched,
          canceled: true,
          cancelReason: request.signal.reason,
        });
      } else {
        primaryFailure = projectImmediateExecutionFailure(error, {
          methodId: '/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn',
          submitted: dispatched,
        });
      }
      throw primaryFailure;
    } finally {
      request.signal?.removeEventListener('abort', abort);
      if (stream) {
        try { await (close ??= stream.cancel()); }
        catch (cleanupError) {
          if (failed) throw withTextStreamCleanupFailure(primaryFailure, cleanupError);
          throw cleanupError;
        }
      }
    }
  }
  const selectedText = options.executionMode === 'sync' ? executeText : streamText;
  return Object.freeze({
    model: Object.freeze({ modelId: 'text.generate' as const }),
    generateText: (request: NimiGenerateTextRequest) => collectNimiTextStream(selectedText(request)),
    streamText: selectedText,
  });
}
