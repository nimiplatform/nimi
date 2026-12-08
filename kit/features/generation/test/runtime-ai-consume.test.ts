import { describe, expect, it, vi } from 'vitest';
import { ScenarioType, isNimiError } from '@nimiplatform/kit/core/sdk-contract';
import { TextEmbedPurpose } from '@nimiplatform/sdk/runtime/wire-types';
import {
  runRuntimeAIConsumeCapability,
  type RuntimeAIConsumeCapabilityId,
  type RuntimeAIConsumeInput,
  type RuntimeAIConsumeRuntime,
} from '../src/runtime-ai-consume.js';

function input(
  runtime: RuntimeAIConsumeRuntime,
  capabilityId: RuntimeAIConsumeCapabilityId = 'text.generate',
  overrides: Partial<RuntimeAIConsumeInput> = {},
): RuntimeAIConsumeInput {
  return {
    runtime, appId: 'app.test', capabilityId, prompt: 'hello', scenarioId: `scenario:${capabilityId}`,
    subjectUserId: 'user.test', surfaceId: 'test', ...overrides,
  };
}

function runtimeStreamEvents() {
  const events = [
    { traceId: 'trace-stream-1', payload: { oneofKind: 'started', started: {} } },
    { traceId: '', payload: { oneofKind: 'delta', delta: { delta: {
      oneofKind: 'textOutputItem',
      textOutputItem: {
        itemIndex: 0,
        delta: { oneofKind: 'text', text: { text: 'hello ' } },
        itemCompleted: true,
      },
    } } } },
    { traceId: '', payload: { oneofKind: 'delta', delta: { delta: {
      oneofKind: 'textOutputItem',
      textOutputItem: {
        itemIndex: 1,
        delta: { oneofKind: 'text', text: { text: 'runtime' } },
        itemCompleted: true,
      },
    } } } },
    { traceId: '', payload: { oneofKind: 'completed', completed: {
      finishReason: 1, usage: { inputTokens: '2', outputTokens: '3', computeMs: '4' },
    } } },
  ];
  return {
    async *[Symbol.asyncIterator]() {
      for (const event of events) yield event;
    },
  };
}

describe('runtime AI consume contract', () => {
  it('dispatches text.generate without caller execution truth', async () => {
    const executeScenario = vi.fn<RuntimeAIConsumeRuntime['ai']['executeScenario']>(async (_request) => ({
      output: { output: { oneofKind: 'textGenerate', textGenerate: {
        text: 'hello runtime',
        toolCalls: [],
        sources: [],
        rawChunks: [],
        items: [{ item: { oneofKind: 'text', text: { text: 'hello runtime' } } }],
        reasoningSummary: '',
      } } },
      finishReason: 1, usage: {
        inputTokens: '2', outputTokens: '3', cachedInputTokens: '0', reasoningOutputTokens: '0', computeMs: '4',
      },
      routeDecision: 2, modelResolved: 'runtime-selected', traceId: 'trace-1', ignoredExtensions: [],
    }));
    const streamScenario = vi.fn();
    const runtime = { ai: { executeScenario, streamScenario } } as unknown as RuntimeAIConsumeRuntime;
    const request = input(runtime, 'text.generate', {
      parameters: {
        temperature: 0.25,
        topP: 0.75,
        maxTokens: 321,
        topK: 17,
        presencePenalty: 0.5,
        frequencyPenalty: -0.25,
        stop: ['DONE'],
        seed: 42,
      },
    });

    const result = await runRuntimeAIConsumeCapability(request);

    expect(result).toMatchObject({
      ok: true, capabilityId: 'text.generate',
      output: { kind: 'text', text: 'hello runtime', inputTokens: 2, outputTokens: 3, totalTokens: 5, streamed: false },
      trace: { traceId: 'trace-1', modelResolved: 'runtime-selected' },
    });
    expect(executeScenario).toHaveBeenCalledTimes(1);
    const runtimeRequest = executeScenario.mock.calls[0]?.[0];
    if (!runtimeRequest) throw new Error('expected execute request');
    expect(runtimeRequest.head).toEqual({ appId: 'app.test', subjectUserId: 'user.test', timeoutMs: 0, routePolicy: 0 });
    const spec = runtimeRequest.spec?.spec;
    if (spec?.oneofKind !== 'textGenerate') throw new Error('expected textGenerate spec');
    expect(spec.textGenerate).toMatchObject({
      temperature: 0.25,
      topP: 0.75,
      maxTokens: 321,
      topK: 17,
      presencePenalty: 0.5,
      frequencyPenalty: -0.25,
      stop: ['DONE'],
      seed: '42',
    });
    expect(JSON.stringify(runtimeRequest)).not.toMatch(/connectorId|implementation|providerModelTarget|targetRef/u);
    expect(Object.keys(request)).not.toEqual(expect.arrayContaining(['config', 'binding', 'model', 'route', 'targetRef']));
  });

  it('streams deltas, accumulated partials, and the terminal result', async () => {
    const executeScenario = vi.fn();
    const streamScenario = vi.fn<RuntimeAIConsumeRuntime['ai']['streamScenario']>((_request) => (
      runtimeStreamEvents() as ReturnType<RuntimeAIConsumeRuntime['ai']['streamScenario']>
    ));
    const runtime = { ai: { executeScenario, streamScenario } } as unknown as RuntimeAIConsumeRuntime;
    const onDelta = vi.fn();
    const onPartial = vi.fn();

    const result = await runRuntimeAIConsumeCapability(input(runtime, 'chat.stream', {
      onDelta,
      onPartial,
      parameters: {
        temperature: 0,
        topP: 0,
        maxTokens: 0,
        topK: 0,
        presencePenalty: 0,
        frequencyPenalty: 0,
        stop: 'STOP',
        seed: 0,
      },
    }));

    expect(streamScenario).toHaveBeenCalledTimes(1);
    expect(executeScenario).not.toHaveBeenCalled();
    expect(onDelta.mock.calls).toEqual([
      ['hello ', 'hello '],
      ['runtime', 'hello runtime'],
    ]);
    expect(onPartial.mock.calls).toEqual([['hello '], ['hello runtime']]);
    expect(result).toMatchObject({
      ok: true, capabilityId: 'chat.stream', message: 'hello runtime',
      output: {
        kind: 'text', text: 'hello runtime', finishReason: 'stop', inputTokens: 2,
        outputTokens: 3, totalTokens: 5, streamed: true,
      },
      trace: { traceId: 'trace-stream-1' },
    });
    const runtimeRequest = streamScenario.mock.calls[0]?.[0];
    if (!runtimeRequest) throw new Error('expected stream request');
    expect(runtimeRequest.executionMode).toBe(2);
    expect(runtimeRequest.head?.appId).toBe('app.test');
    const spec = runtimeRequest.spec?.spec;
    if (spec?.oneofKind !== 'textGenerate') throw new Error('expected textGenerate spec');
    expect(spec.textGenerate).toMatchObject({
      temperature: 0,
      topP: 0,
      maxTokens: 0,
      topK: 0,
      presencePenalty: 0,
      frequencyPenalty: 0,
      stop: ['STOP'],
      seed: '0',
    });
  });

  it('aborts a stream and returns a typed fail-closed result', async () => {
    const streamScenario = vi.fn<RuntimeAIConsumeRuntime['ai']['streamScenario']>((_request, options) => ({
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise((_, reject) => {
            options?.signal?.addEventListener('abort', () => {
              const error = new Error('Aborted');
              error.name = 'AbortError';
              reject(error);
            }, { once: true });
          }),
        };
      },
    }));
    const runtime = { ai: { executeScenario: vi.fn(), streamScenario } } as unknown as RuntimeAIConsumeRuntime;
    const controller = new AbortController();
    const pending = runRuntimeAIConsumeCapability(input(runtime, 'chat.stream', { signal: controller.signal }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();

    const result = await pending;

    expect(result).toMatchObject({
      ok: false, capabilityId: 'chat.stream', reason: 'operation-aborted',
      error: {
        reasonCode: 'OPERATION_ABORTED',
        source: 'sdk',
        retryable: false,
        actionHint: 'confirm_outcome_and_charges_before_new_request',
        interruption: { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' },
      },
    });
    if (result.ok) throw new Error('expected non-success result');
    expect(isNimiError(result.error)).toBe(true);
    expect(result.message).toMatch(/abort/i);
    expect(result.message).toMatch(/charges/i);
    expect(streamScenario).toHaveBeenCalledTimes(1);
  });

  it('omits cloud billing notice when confirmed LOCAL stream terminates prematurely', async () => {
    const streamScenario = vi.fn<RuntimeAIConsumeRuntime['ai']['streamScenario']>(async function* () {
      yield {
        eventType: 1,
        sequence: '1',
        traceId: 'trace-kit-local-premature',
        payload: {
          oneofKind: 'started',
          started: { modelResolved: 'qwen-local', routeDecision: 1, voiceOutputMode: 0 },
        },
      };
      yield {
        eventType: 2,
        sequence: '2',
        traceId: 'trace-kit-local-premature',
        payload: {
          oneofKind: 'delta',
          delta: {
            delta: {
              oneofKind: 'textOutputItem',
              textOutputItem: {
                itemIndex: 0,
                delta: { oneofKind: 'text', text: { text: 'local partial' } },
                itemCompleted: false,
              },
            },
          },
        },
      };
    });
    const runtime = { ai: { executeScenario: vi.fn(), streamScenario } } as unknown as RuntimeAIConsumeRuntime;
    const result = await runRuntimeAIConsumeCapability(input(runtime, 'chat.stream'));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.error.reasonCode).toBe('SDK_AI_STREAM_TERMINAL_EVIDENCE_MISSING');
    expect(result.error.retryable).toBe(false);
    expect(result.error.actionHint).toBe('confirm_local_execution_before_new_request');
    expect(result.error.interruption).toBeUndefined();
    expect(result.message).not.toMatch(/cloud|charges|bill/i);
    expect(result.message).toMatch(/do not assume local execution has already stopped/i);
    expect(streamScenario).toHaveBeenCalledTimes(1);
  });

  it('does not execute embedding after caller cancellation', async () => {
    const executeScenario = vi.fn();
    const controller = new AbortController();
    controller.abort('user-stopped-embedding');
    const result = await runRuntimeAIConsumeCapability(input(
      { ai: { executeScenario } } as unknown as RuntimeAIConsumeRuntime,
      'text.embed', { signal: controller.signal },
    ));
    expect(executeScenario).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, reason: 'operation-aborted' });
  });

  it.each([
    [undefined, TextEmbedPurpose.UNSPECIFIED],
    ['retrieval-document', TextEmbedPurpose.RETRIEVAL_DOCUMENT],
    ['retrieval-query', TextEmbedPurpose.RETRIEVAL_QUERY],
  ] as const)('preserves embedding purpose %s through the SDK and projects the summary', async (purpose, wirePurpose) => {
    const executeScenario = vi.fn<RuntimeAIConsumeRuntime['ai']['executeScenario']>(async () => ({
      output: { output: { oneofKind: 'textEmbed', textEmbed: {
        vectors: [{ values: [0.1, 0.2, 0.3] }, { values: [0.4, 0.5, 0.6] }],
        spaceId: 'embedding-space-fixture',
      } } },
      finishReason: 1,
      usage: {
        inputTokens: '4', outputTokens: '0', cachedInputTokens: '0', reasoningOutputTokens: '0', computeMs: '2',
      },
      routeDecision: 1,
      modelResolved: 'runtime-embedder',
      traceId: 'trace-embed-1',
      ignoredExtensions: [],
    }));
    const streamScenario = vi.fn();
    const runtime = { ai: { executeScenario, streamScenario } } as unknown as RuntimeAIConsumeRuntime;

    const result = await runRuntimeAIConsumeCapability(input(runtime, 'text.embed', {
      prompt: '',
      inputs: [' first ', 'second'],
      dimensions: 3,
      purpose,
    }));

    expect(executeScenario).toHaveBeenCalledTimes(1);
    const runtimeRequest = executeScenario.mock.calls[0]?.[0];
    if (!runtimeRequest) throw new Error('expected embed request');
    expect(runtimeRequest.scenarioType).toBe(ScenarioType.TEXT_EMBED);
    const spec = runtimeRequest.spec?.spec;
    if (spec?.oneofKind !== 'textEmbed') throw new Error('expected textEmbed spec');
    expect(spec.textEmbed.inputs).toEqual(['first', 'second']);
    expect(spec.textEmbed.dimensions).toBe(3);
    expect(spec.textEmbed.purpose).toBe(wirePurpose);
    expect(result).toMatchObject({
      ok: true,
      capabilityId: 'text.embed',
      output: {
        kind: 'embedding', vectorCount: 2, dimensions: 3, spaceId: 'embedding-space-fixture', sample: [0.1, 0.2, 0.3], totalTokens: 4,
      },
      trace: { traceId: 'trace-embed-1', modelResolved: 'runtime-embedder', routeDecision: 'local' },
    });
    expect(streamScenario).not.toHaveBeenCalled();
  });
});
