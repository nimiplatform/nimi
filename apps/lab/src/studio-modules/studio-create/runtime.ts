import type { RuntimeAIConsumeRuntime } from '@nimiplatform/kit/features/generation/runtime';
import type { NimiRuntimeAIScenarioClient } from '@nimiplatform/sdk/ai';
import type { NimiLocalAppTextMessage, NimiLocalAppTextPart, NimiLocalAppTextTurnEvent } from '@nimiplatform/sdk/app';
import { ExecutionMode, FinishReason, ScenarioType } from '@nimiplatform/sdk/runtime/wire-types';
import { StreamEventType } from '@nimiplatform/sdk/runtime/wire-types';
import type { BrowserDataUrlAttachment } from '@nimiplatform/kit/features/chat/headless';
import type { StudioCapabilityRuntimeHandlers } from '../../ai-studio-core/runtime-dispatcher.js';
import {
  isSupportedStudioTextMediaMime,
  studioTextMediaExtension,
  type StudioTextMediaMime,
} from '../../ai-studio-core/section-ai-testing-input.js';
import type { StudioEmbeddingRetrieval, StudioManagedArtifact, StudioNonSuccess } from '../../ai-studio-core/runtime-types.js';
import {
  projectStudioRunnerNonSuccess,
  studioAbortError,
  type StudioCapabilityRuntimeContext,
} from '../../ai-studio-core/runtime.js';
import {
  nonEmptyEmbeddingInputs,
  type StudioEmbeddingParameters,
  type StudioTextCandidateParameters,
  type StudioTextTurnParameters,
} from './parameters.js';

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-019c

type RuntimeStreamEvent = ReturnType<NimiRuntimeAIScenarioClient['streamScenario']> extends AsyncIterable<infer TEvent>
  ? TEvent
  : never;

export const studioCreateRuntimeHandlers: StudioCapabilityRuntimeHandlers = Object.freeze({
  'text.generate': runTextGenerate,
  'chat.stream': runChatStream,
  'text.embed': runTextEmbed,
});

type UploadedStudioTextAttachment = {
  readonly artifactId: string;
  readonly mediaType: StudioTextMediaMime;
  readonly displayName: string;
  readonly bytes: Uint8Array;
};

async function uploadStudioTextAttachments(
  context: StudioCapabilityRuntimeContext,
  attachments: readonly BrowserDataUrlAttachment[],
): Promise<
  | { readonly ok: true; readonly items: readonly UploadedStudioTextAttachment[] }
  | { readonly ok: false; readonly result: StudioNonSuccess }
> {
  const signal = studioRequestSignal(context);
  const decoded: Array<{ readonly mediaType: StudioTextMediaMime; readonly displayName: string; readonly bytes: Uint8Array }> = [];
  for (const attachment of attachments) {
    if (!attachment || !isSupportedStudioTextMediaMime(attachment.mimeType)) {
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'input-invalid', context.host.translate('Studio.profiles.textGenerate.imageInvalid')),
      };
    }
    const mediaType = attachment.mimeType;
    const prefix = `data:${mediaType};base64,`;
    if (!attachment.dataUrl.startsWith(prefix) || attachment.dataUrl.length > prefix.length + 4 * Math.ceil(32 * 1024 * 1024 / 3)) {
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'input-invalid', context.host.translate('Studio.profiles.textGenerate.imageTooLarge')),
      };
    }
    if (signal?.aborted) {
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('Studio.profiles.textGenerate.imageStopped')),
      };
    }
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(attachment.dataUrl.slice(prefix.length)), (char) => char.charCodeAt(0));
    } catch {
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'input-invalid', context.host.translate('Studio.profiles.textGenerate.imageInvalid')),
      };
    }
    if (bytes.byteLength === 0 || bytes.byteLength > 32 * 1024 * 1024) {
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'input-invalid', context.host.translate('Studio.profiles.textGenerate.imageTooLarge')),
      };
    }
    decoded.push({ mediaType, displayName: attachment.name, bytes });
  }
  const uploaded: UploadedStudioTextAttachment[] = [];
  for (const item of decoded) {
    if (signal?.aborted) {
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('Studio.profiles.textGenerate.imageStopped')),
      };
    }
    const asset = await context.host.client.ai.artifacts.uploadStream({
      body: item.bytes,
      mimeType: item.mediaType,
    });
    if (signal?.aborted) {
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('Studio.profiles.textGenerate.imageStopped')),
      };
    }
    uploaded.push({
      artifactId: asset.artifactId,
      mediaType: item.mediaType,
      displayName: item.displayName,
      bytes: item.bytes,
    });
  }
  return { ok: true, items: uploaded };
}

async function savePrimaryStudioTextSource(
  context: StudioCapabilityRuntimeContext,
  primary: UploadedStudioTextAttachment,
): Promise<
  | { readonly ok: true; readonly sourceImage?: StudioManagedArtifact; readonly saved: boolean }
  | { readonly ok: false; readonly result: StudioNonSuccess }
> {
  const signal = studioRequestSignal(context);
  const extension = studioTextMediaExtension(primary.mediaType);
  const relativePath = `studio/text-generate-inputs/${crypto.randomUUID()}.${extension}`;
  try {
    const saved = await context.host.client.storage.assets.write({
      relativePath,
      body: primary.bytes,
      mediaType: primary.mediaType,
      overwrite: false,
    });
    if (signal?.aborted) {
      await context.host.client.storage.assets.remove(relativePath).catch(() => undefined);
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('Studio.profiles.textGenerate.imageStopped')),
      };
    }
    if (saved.relativePath !== relativePath || saved.sizeBytes !== primary.bytes.byteLength ||
      !/^sha256:[0-9a-f]{64}$/u.test(saved.sha256)) {
      await context.host.client.storage.assets.remove(relativePath).catch(() => undefined);
      throw new Error('saved image identity mismatch');
    }
    return {
      ok: true,
      saved: true,
      sourceImage: {
        relativePath: saved.relativePath,
        mediaType: primary.mediaType,
        sizeBytes: saved.sizeBytes,
        sha256: saved.sha256,
        displayName: primary.displayName,
        previewSource: 'managed-asset' as const,
      },
    };
  } catch {
    if (signal?.aborted) {
      return {
        ok: false,
        result: context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('Studio.profiles.textGenerate.imageStopped')),
      };
    }
    return { ok: true, saved: false };
  }
}

async function runTextGenerate(context: StudioCapabilityRuntimeContext) {
  if (!context.prompt) return inputRequired(context);
  const parameters = context.input.parameters as StudioTextCandidateParameters | undefined;
  const attachments = context.input.attachments ?? [];
  if (attachments.length > 0) {
    const uploaded = await uploadStudioTextAttachments(context, attachments);
    if (!uploaded.ok) return uploaded.result;
    const artifactParts: NimiLocalAppTextPart[] = uploaded.items.map((item) => ({
      type: 'artifact-ref',
      artifactId: item.artifactId,
      mediaType: item.mediaType,
      displayName: item.displayName,
    }));
    const response = await context.host.client.ai.scenario.execute({
      type: 'text-generate',
      messages: [{
        role: 'user',
        text: '',
        parts: [
          { type: 'text', text: context.prompt },
          ...artifactParts,
        ],
      }],
      ...textCandidateParameters(parameters),
    }, { signal: studioRequestSignal(context) });
    if (studioRequestSignal(context)?.aborted) {
      return context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('Studio.profiles.textGenerate.imageStopped'));
    }
    // This one-turn media request has no follow-up turn to carry opaque state into.
    const items = response.output.type === 'text-generate'
      ? response.output.items.filter((item) => item.type !== 'reasoning-continuity') : [];
    const answer = items.length === 1 && items[0]?.type === 'text' ? items[0].text : '';
    if (response.output.type !== 'text-generate' || response.output.finishReason !== 'stop' || !answer.trim()) {
      return context.host.nonSuccess(context.capability, 'runtime-call-failed', context.host.translate('Studio.profiles.textGenerate.imageOutputInvalid'));
    }
    const primarySave = uploaded.items[0]
      ? await savePrimaryStudioTextSource(context, uploaded.items[0])
      : { ok: true as const, saved: false, sourceImage: undefined };
    if (!primarySave.ok) return primarySave.result;
    const message = primarySave.saved
      ? context.host.translate('Studio.profiles.textGenerate.imageCompleted')
      : context.host.translate('Studio.profiles.textGenerate.imageCompletedWithoutSource');
    return {
      ok: true as const,
      capabilityId: context.capability.id,
      capabilityLabel: context.capability.label,
      message,
      output: {
        kind: 'text' as const,
        text: answer,
        finishReason: response.output.finishReason,
        streamed: false,
        ...(primarySave.sourceImage ? { sourceImage: primarySave.sourceImage } : {}),
      },
      trace: response.traceId ? { traceId: response.traceId } : undefined,
    };
  }
  const response = await context.host.client.ai.scenario.execute({
    type: 'text-generate',
    messages: [{ role: 'user', text: context.prompt }],
    ...textCandidateParameters(parameters),
  }, { signal: studioRequestSignal(context) });
  if (studioRequestSignal(context)?.aborted) {
    return context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('Studio.profiles.textGenerate.imageStopped'));
  }
  if (response.output.type !== 'text-generate') {
    return context.host.nonSuccess(context.capability, 'runtime-call-failed', context.host.translate('Studio.profiles.textGenerate.imageOutputInvalid'));
  }
  const answer = response.output.items
    .filter((item): item is Extract<typeof item, { readonly type: 'text' }> => item.type === 'text')
    .map((item) => item.text)
    .join('');
  return {
    ok: true as const,
    capabilityId: context.capability.id,
    capabilityLabel: context.capability.label,
    message: 'Runtime completed the protected foreground text generation request.',
    output: {
      kind: 'text' as const,
      text: answer,
      finishReason: response.output.finishReason,
      streamed: false,
    },
    trace: response.traceId ? { traceId: response.traceId } : undefined,
  };
}

async function runChatStream(context: StudioCapabilityRuntimeContext) {
  if (!context.prompt) return inputRequired(context);
  const attachments = context.input.attachments ?? [];
  let uploadedItems: readonly UploadedStudioTextAttachment[] = [];
  let uploadedParts: readonly NimiLocalAppTextPart[] = [];
  if (attachments.length > 0) {
    const uploaded = await uploadStudioTextAttachments(context, attachments);
    if (!uploaded.ok) return uploaded.result;
    uploadedItems = uploaded.items;
    uploadedParts = uploaded.items.map((item) => ({
      type: 'artifact-ref',
      artifactId: item.artifactId,
      mediaType: item.mediaType,
      displayName: item.displayName,
    }));
  }
  const result = await context.host.runners.aiConsume({
    runtime: createLocalAppTextScenarioRuntime(context, uploadedParts),
    appId: context.host.appId,
    capabilityId: 'chat.stream',
    prompt: context.prompt,
    ...(context.input.directive?.trim() ? { directive: context.input.directive.trim() } : {}),
    ...(context.input.parameters ? {
      parameters: textTurnParameters(
        context.input.parameters as StudioTextTurnParameters,
      ),
    } : {}),
    scenarioId: context.scenarioId,
    surfaceId: context.host.surfaceId,
    ...(context.input.onPartial ? { onPartial: context.input.onPartial } : {}),
    ...(studioRequestSignal(context) ? { signal: studioRequestSignal(context) } : {}),
  });
  if (result.ok === false) return projectStudioRunnerNonSuccess(context, result);
  if (result.output.kind !== 'text') {
    return context.host.nonSuccess(
      context.capability,
      'runtime-call-failed',
      'Runtime stream returned a non-text output.',
    );
  }
  let sourceImage: StudioManagedArtifact | undefined;
  if (uploadedItems.length === 1 && uploadedItems[0]) {
    const primarySave = await savePrimaryStudioTextSource(context, uploadedItems[0]);
    if (!primarySave.ok) return primarySave.result;
    sourceImage = primarySave.sourceImage;
  }
  return {
    ok: true as const,
    capabilityId: context.capability.id,
    capabilityLabel: context.capability.label,
    message: result.message,
    output: { ...result.output, ...(sourceImage ? { sourceImage } : {}) },
    ...(result.trace?.traceId ? { trace: { traceId: result.trace.traceId } } : {}),
  };
}

async function runTextEmbed(context: StudioCapabilityRuntimeContext) {
  const parameters = context.input.parameters as StudioEmbeddingParameters | undefined;
  const embeddingInputs = nonEmptyEmbeddingInputs(
    parameters,
  );
  if (!context.prompt && embeddingInputs.length === 0) return inputRequired(context);
  const documents = context.prompt ? [context.prompt, ...embeddingInputs] : embeddingInputs;
  const query = parameters?.retrievalQuery?.trim();
  const signal = studioRequestSignal(context);
  if (signal?.aborted) throw studioAbortError();
  const result = await context.host.client.ai.scenario.execute({
    type: 'text-embed',
    inputs: documents,
    ...(parameters?.dimensions !== undefined ? { dimensions: parameters.dimensions } : {}),
    ...(query ? { purpose: 'retrieval-document' } : parameters?.purpose !== undefined ? { purpose: parameters.purpose } : {}),
  }, { signal });
  if (signal?.aborted) throw studioAbortError();
  if (result.output.type !== 'text-embed') {
    return context.host.nonSuccess(
      context.capability,
      'runtime-call-failed',
      'Runtime embedding returned an unexpected output type.',
    );
  }
  // Equal dimensions do not make vectors comparable; only the owner-reported
  // space identifies them, so a result without it is not a reusable result.
  const spaceId = typeof result.output.spaceId === 'string' ? result.output.spaceId.trim() : '';
  if (!spaceId) {
    return context.host.nonSuccess(
      context.capability,
      'runtime-call-failed',
      'Runtime embedding omitted its embedding space.',
    );
  }
  const first = result.output.vectors[0] ?? [];
  let retrieval: StudioEmbeddingRetrieval | undefined;
  let totalTokens = result.output.usage?.totalTokens;
  let traceId = result.traceId;
  if (query) {
    const queried = await context.host.client.ai.scenario.execute({
      type: 'text-embed', inputs: [query], purpose: 'retrieval-query',
      ...(parameters?.dimensions !== undefined ? { dimensions: parameters.dimensions } : {}),
    }, { signal });
    if (signal?.aborted) throw studioAbortError();
    if (queried.output.type !== 'text-embed' || queried.output.spaceId !== spaceId) {
      return context.host.nonSuccess(context.capability, 'runtime-call-failed', context.host.translate('Studio.embeddingRetrieval.spaceChanged'));
    }
    const q = queried.output.vectors[0];
    const qNorm = q ? Math.hypot(...q) : 0;
    if (queried.output.vectors.length !== 1 || !qNorm || result.output.vectors.length !== documents.length) {
      return context.host.nonSuccess(context.capability, 'runtime-call-failed', context.host.translate('Studio.embeddingRetrieval.invalidVectors'));
    }
    const matches: { inputIndex: number; excerpt: string; score: number }[] = [];
    for (const [inputIndex, vector] of result.output.vectors.entries()) {
      const norm = Math.hypot(...vector);
      if (vector.length !== q.length || !norm) {
        return context.host.nonSuccess(context.capability, 'runtime-call-failed', context.host.translate('Studio.embeddingRetrieval.invalidVectors'));
      }
      const score = vector.reduce((sum, value, index) => sum + (value / norm) * (q[index]! / qNorm), 0);
      if (!Number.isFinite(score)) {
        return context.host.nonSuccess(context.capability, 'runtime-call-failed', context.host.translate('Studio.embeddingRetrieval.invalidVectors'));
      }
      matches.push({ inputIndex, excerpt: Array.from(documents[inputIndex]!).slice(0, 300).join(''), score: Math.max(-1, Math.min(1, score)) });
    }
    matches.sort((a, b) => b.score - a.score || a.inputIndex - b.inputIndex);
    retrieval = { query, matches };
    totalTokens = totalTokens !== undefined && queried.output.usage?.totalTokens !== undefined
      ? totalTokens + queried.output.usage.totalTokens : undefined;
    traceId = queried.traceId;
  }
  return {
    ok: true as const,
    capabilityId: context.capability.id,
    capabilityLabel: context.capability.label,
    message: `Runtime completed text.embed with ${result.output.vectors.length} vector(s) in space ${spaceId}.`,
    output: {
      kind: 'embedding' as const,
      vectorCount: result.output.vectors.length,
      dimensions: first.length,
      spaceId,
      sample: [...first.slice(0, 8)],
      ...(totalTokens !== undefined ? { totalTokens } : {}),
      ...(retrieval ? { retrieval } : {}),
    },
    ...(traceId ? { trace: { traceId } } : {}),
  };
}

function inputRequired(context: StudioCapabilityRuntimeContext) {
  return context.host.nonSuccess(
    context.capability,
    'input-invalid',
    `${context.capability.label} requires non-empty input.`,
  );
}

function createLocalAppTextScenarioRuntime(
  context: StudioCapabilityRuntimeContext,
  uploadedParts: readonly NimiLocalAppTextPart[] = [],
): RuntimeAIConsumeRuntime {
  const ai: NimiRuntimeAIScenarioClient = {
    async executeScenario() {
      throw Object.assign(new Error('Local App text execution is stream-only on this adapter.'), {
        reasonCode: 'SDK_RUNTIME_METHOD_UNAVAILABLE',
      });
    },
    streamScenario(request, options) {
      return streamLocalAppTextEvents(context, request, options?.signal, uploadedParts);
    },
  };
  return { ai };
}

async function* streamLocalAppTextEvents(
  context: StudioCapabilityRuntimeContext,
  request: Parameters<NimiRuntimeAIScenarioClient['streamScenario']>[0],
  signal?: AbortSignal,
  uploadedParts: readonly NimiLocalAppTextPart[] = [],
): AsyncIterable<RuntimeStreamEvent> {
  const spec = request.spec?.spec;
  if (
    request.scenarioType !== ScenarioType.TEXT_GENERATE
    || request.executionMode !== ExecutionMode.STREAM
    || request.extensions.length > 0
    || spec?.oneofKind !== 'textGenerate'
  ) {
    throw Object.assign(new Error('Local App text stream requires the closed textGenerate Scenario shape.'), {
      reasonCode: 'SDK_AI_INPUT_INVALID',
    });
  }
  const textSpec = spec.textGenerate;
  if (
    textSpec.tools.length > 0
    || textSpec.toolChoiceName
    || textSpec.input.some((message) => message.role !== 'user')
  ) {
    throw Object.assign(new Error('Local App text stream does not admit tools or advanced generation controls.'), {
      reasonCode: 'SDK_AI_INPUT_INVALID',
    });
  }
  const lastUserIndex = textSpec.input.length - 1;
  const messages: NimiLocalAppTextMessage[] = [
    ...(textSpec.systemPrompt ? [{ role: 'system' as const, text: textSpec.systemPrompt }] : []),
    ...textSpec.input.map((message, index): NimiLocalAppTextMessage => (
      uploadedParts.length > 0 && index === lastUserIndex
        ? {
            role: 'user',
            text: '',
            parts: [
              { type: 'text', text: message.content },
              ...uploadedParts,
            ],
          }
        : { role: 'user', text: message.content }
    )),
  ];
  const seed = localTextSeed(textSpec.seed);
  if (signal?.aborted) throw studioAbortError();
  const subscription = await context.host.client.ai.text.streamTurn({
    messages,
    ...(textSpec.temperature !== undefined ? { temperature: textSpec.temperature } : {}),
    ...(textSpec.topP !== undefined ? { topP: textSpec.topP } : {}),
    ...(textSpec.maxTokens !== undefined ? { maxTokens: textSpec.maxTokens } : {}),
    ...(textSpec.topK !== undefined ? { topK: textSpec.topK } : {}),
    ...(textSpec.presencePenalty !== undefined ? { presencePenalty: textSpec.presencePenalty } : {}),
    ...(textSpec.frequencyPenalty !== undefined ? { frequencyPenalty: textSpec.frequencyPenalty } : {}),
    ...(textSpec.stop.length > 0 ? { stop: [...textSpec.stop] } : {}),
    ...(seed !== undefined ? { seed } : {}),
  });
  let canceled = false;
  const cancel = () => {
    if (canceled) return;
    canceled = true;
    void subscription.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (signal?.aborted) throw studioAbortError();
    let textItemOpened = false;
    for await (const event of subscription) {
      if (signal?.aborted) throw studioAbortError();
      // This one-turn text surface has no follow-up turn to carry opaque state into.
      if (event.type === 'reasoning-continuity') continue;
      if (event.type === 'reasoning-summary') {
        throw Object.assign(new Error('The text-only Studio request received an unrequested reasoning summary.'), { reasonCode: 'SDK_AI_RUNTIME_OUTPUT_INVALID' });
      }
      if (event.type === 'delta') {
        textItemOpened = true;
        yield localTextDeltaEvent(event);
        continue;
      }
      if (event.type === 'failed') {
        throw Object.assign(new Error(event.actionHint || event.reasonCode || 'Runtime Scenario stream failed.'), {
          reasonCode: event.reasonCode,
          actionHint: event.actionHint,
          ...(event.traceId ? { traceId: event.traceId } : {}),
          ...(event.diagnostic ? { diagnostic: event.diagnostic } : {}),
          ...(event.interruption ? { interruption: event.interruption } : {}),
          ...(event.diagnostic?.retryable !== undefined && event.interruption?.resubmitDisposition !== 'outcome-uncertain'
            ? { retryable: event.diagnostic.retryable }
            : {}),
        });
      }
      if (event.type === 'tool-call' || event.finishReason === 'tool-calls') {
        throw Object.assign(new Error('The text-only Studio request received undeclared tool output.'), {
          reasonCode: 'SDK_AI_RUNTIME_OUTPUT_INVALID',
        });
      }
      if (textItemOpened) {
        yield localTextCompletionDeltaEvent(event);
      }
      yield {
        eventType: StreamEventType.STREAM_EVENT_COMPLETED,
        sequence: event.sequence,
        traceId: event.traceId,
        payload: {
          oneofKind: 'completed',
          completed: {
            finishReason: localFinishReason(event.finishReason),
            streamSimulated: false,
          },
        },
      };
      return;
    }
    if (signal?.aborted) throw studioAbortError();
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
  }
}

function localTextSeed(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const seed = Number(value);
  if (!Number.isSafeInteger(seed)) {
    throw Object.assign(new Error('Local App text seed must be a safe integer.'), {
      reasonCode: 'SDK_AI_INPUT_INVALID',
    });
  }
  return seed;
}

function localTextDeltaEvent(
  event: Extract<NimiLocalAppTextTurnEvent, { type: 'delta' }>,
): RuntimeStreamEvent {
  return {
    eventType: StreamEventType.STREAM_EVENT_DELTA,
    sequence: event.sequence,
    traceId: event.traceId,
    payload: {
      oneofKind: 'delta',
      delta: {
        delta: {
          oneofKind: 'textOutputItem',
          textOutputItem: {
            itemIndex: 0,
            delta: { oneofKind: 'text', text: { text: event.text } },
            itemCompleted: false,
          },
        },
      },
    },
  };
}

function localTextCompletionDeltaEvent(
  event: Extract<NimiLocalAppTextTurnEvent, { type: 'completed' }>,
): RuntimeStreamEvent {
  return {
    eventType: StreamEventType.STREAM_EVENT_DELTA,
    sequence: event.sequence,
    traceId: event.traceId,
    payload: {
      oneofKind: 'delta',
      delta: {
        delta: {
          oneofKind: 'textOutputItem',
          textOutputItem: {
            itemIndex: 0,
            delta: { oneofKind: undefined },
            itemCompleted: true,
          },
        },
      },
    },
  };
}

function localFinishReason(
  reason: Extract<NimiLocalAppTextTurnEvent, { type: 'completed' }>['finishReason'],
): FinishReason {
  if (reason === 'length') return FinishReason.LENGTH;
  if (reason === 'content-filter') return FinishReason.CONTENT_FILTER;
  return FinishReason.STOP;
}

function textCandidateParameters(
  parameters: StudioTextCandidateParameters | undefined,
): StudioTextCandidateParameters {
  if (!parameters) return {};
  return {
    ...(parameters.temperature !== undefined ? { temperature: parameters.temperature } : {}),
    ...(parameters.topP !== undefined ? { topP: parameters.topP } : {}),
    ...(parameters.maxTokens !== undefined ? { maxTokens: parameters.maxTokens } : {}),
  };
}

function textTurnParameters(
  parameters: StudioTextTurnParameters | undefined,
): StudioTextTurnParameters {
  if (!parameters) return {};
  return {
    ...textCandidateParameters(parameters),
    ...(parameters.topK !== undefined ? { topK: parameters.topK } : {}),
    ...(parameters.presencePenalty !== undefined ? { presencePenalty: parameters.presencePenalty } : {}),
    ...(parameters.frequencyPenalty !== undefined ? { frequencyPenalty: parameters.frequencyPenalty } : {}),
    ...(parameters.stop !== undefined ? { stop: [...parameters.stop] } : {}),
    ...(parameters.seed !== undefined ? { seed: parameters.seed } : {}),
  };
}

function studioRequestSignal(context: StudioCapabilityRuntimeContext): AbortSignal | undefined {
  if (!context.input.observationSignal) return context.input.signal;
  if (!context.input.signal) return context.input.observationSignal;
  return AbortSignal.any([context.input.signal, context.input.observationSignal].filter((signal): signal is AbortSignal => Boolean(signal)));
}
