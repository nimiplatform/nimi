/**
 * Stream one text turn through `@nimiplatform/sdk/ai` and stop it on request.
 *
 * `createNimiLocalAppTextModel` handles `AbortSignal`, stream cancellation,
 * cleanup error merging, and typed runtime errors automatically. Deltas are
 * partial text; only a `done` event confirms completion. For direct low-level
 * `client.ai.text.streamTurn` handling, see `advanced/raw-stream-turn.ts`.
 */

import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { textPart } from '@nimiplatform/sdk/contracts';

export type StreamAnswerOptions = {
  readonly slotId?: string;
  readonly signal?: AbortSignal;
  readonly onReasoningSummary?: (delta: string) => void;
};

// #region stream-answer
export async function streamAnswer(
  client: NimiAppRuntimeClient,
  question: string,
  onText: (delta: string) => void,
  optionsOrSignal?: AbortSignal | StreamAnswerOptions,
): Promise<string> {
  const options: StreamAnswerOptions = optionsOrSignal instanceof AbortSignal
    ? { signal: optionsOrSignal }
    : (optionsOrSignal ?? {});

  const model = createNimiLocalAppTextModel(
    client.ai,
    options.slotId ? { slotId: options.slotId } : undefined,
  );
  const events = await model.streamText!({
    messages: [{ role: 'user', content: [textPart(question)] }],
    ...(options.signal ? { signal: options.signal } : {}),
  });

  let text = '';
  let completed = false;
  for await (const event of events) {
    if (event.type === 'text-delta') {
      text += event.text;
      onText(event.text);
    } else if (event.type === 'reasoning-summary-delta') {
      options.onReasoningSummary?.(event.text);
    } else if (event.type === 'done') {
      completed = true;
      return text;
    }
  }
  if (!completed) {
    throw new Error('Text turn ended without a completed event.');
  }
  return text;
}
// #endregion stream-answer

// #region stream-with-abort
export function startCancellableStream(
  client: NimiAppRuntimeClient,
  question: string,
  onText: (delta: string) => void,
  slotId?: string,
): { readonly promise: Promise<string>; readonly cancel: (reason?: unknown) => void } {
  const controller = new AbortController();
  const promise = streamAnswer(client, question, onText, {
    ...(slotId ? { slotId } : {}),
    signal: controller.signal,
  });
  return {
    promise,
    cancel: (reason?: unknown) => controller.abort(reason ?? new Error('User cancelled streaming.')),
  };
}
// #endregion stream-with-abort
