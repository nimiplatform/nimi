/**
 * Deterministic unit testing without a live Runtime using `@nimiplatform/sdk/testing`.
 *
 * Use `createNimiMockModel` for fast prompt/stream/tool unit tests and
 * `createNimiTestingHarness` + `createNimiTestingAiModel` to test host failure
 * projections and abort handling deterministically.
 */

import type { NimiAiModel } from '@nimiplatform/sdk/ai';
import type { NimiRunEvent } from '@nimiplatform/sdk/contracts';
import {
  assertNimiEventOrder,
  collectMockModelStream,
  createNimiMockModel,
  createNimiTestingAiModel,
  createNimiTestingHarness,
  createNimiToolCall,
  NIMI_TESTING_AI_GENERATE_TEXT_METHOD,
  NIMI_TESTING_AI_METHODS,
  userTextMessage,
  type NimiTestingAiMethodMap,
  type NimiTestingHostResult,
  type NimiTestingMethodResult,
  type NimiTestingUnaryMethodId,
} from '@nimiplatform/sdk/testing';

// #region mock-model
export async function verifyMockStreamAndToolCall(): Promise<{
  readonly streamedText: string;
  readonly toolCallName: string;
}> {
  const streamEvents: readonly NimiRunEvent[] = [
    { type: 'start', model: { modelId: 'text.generate' } },
    { type: 'text-delta', text: 'First ' },
    { type: 'text-delta', text: 'lesson.' },
    { type: 'done', finishReason: 'stop', usage: { promptTokens: 8, completionTokens: 2, totalTokens: 10 } },
  ];
  assertNimiEventOrder(streamEvents, ['start', 'text-delta', 'text-delta', 'done']);

  const streamingModel = createNimiMockModel({ streamEvents });
  const collected = await collectMockModelStream(streamingModel, {
    messages: [userTextMessage('Summarize this note.')],
  });

  const toolModel = createNimiMockModel({
    toolCalls: [createNimiToolCall('lookupNote', { topic: 'release' }, 'call_1')],
  });
  const toolTurn = await toolModel.generateText({
    messages: [userTextMessage('Find my release note.')],
  });

  return {
    streamedText: collected.text,
    toolCallName: toolTurn.toolCalls?.[0]?.name ?? '',
  };
}
// #endregion mock-model

// #region testing-harness
export function createHarnessBackedTextModel(options: {
  readonly failUnavailable?: boolean;
  readonly responseText?: string;
} = {}): NimiAiModel {
  const harness = createNimiTestingHarness<NimiTestingAiMethodMap>({
    opaqueTraceSeed: '0123456789abcdef'.repeat(4),
    methods: NIMI_TESTING_AI_METHODS,
    port: {
      async invoke<TKey extends NimiTestingUnaryMethodId<NimiTestingAiMethodMap>>(
        methodId: TKey,
      ): Promise<NimiTestingHostResult<NimiTestingMethodResult<NimiTestingAiMethodMap[TKey]>>> {
        if (options.failUnavailable) {
          return { ok: false, error: { disposition: 'host-unavailable' } };
        }
        if (methodId === NIMI_TESTING_AI_GENERATE_TEXT_METHOD) {
          const result = {
            text: options.responseText ?? 'Deterministic harness answer.',
            finishReason: 'stop' as const,
          };
          return { ok: true, value: result as NimiTestingMethodResult<NimiTestingAiMethodMap[TKey]> };
        }
        return { ok: false, error: { disposition: 'unsupported' } };
      },
      async openStream() {
        return { ok: false, error: { disposition: 'unsupported' } };
      },
    },
  });

  return createNimiTestingAiModel({ harness });
}
// #endregion testing-harness
