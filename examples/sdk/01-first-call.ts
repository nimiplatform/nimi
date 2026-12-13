/**
 * One text answer through the App's portable Runtime client.
 *
 * Obtain `client` from `shell.scope.client` after calling `waitForNimiShell()`
 * from `@nimiplatform/app-shell`. The App declares `runtime.consume` and an AI
 * slot in `nimi.app.yaml`; Runtime resolves the slot and runs on the user's
 * selected Local, Local Service, or Cloud target.
 */

import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import type { NimiUsage } from '@nimiplatform/sdk/contracts';

export type AnswerOptions = {
  readonly slotId?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
};

// #region first-call
export async function answer(
  client: NimiAppRuntimeClient,
  question: string,
  options?: string | AnswerOptions,
): Promise<string> {
  const result = await answerWithMetadata(client, question, options);
  return result.text;
}
// #endregion first-call

// #region call-options
export type AnswerResult = {
  readonly text: string;
  readonly finishReason: 'stop' | 'length' | 'tool-calls' | 'content-filter';
  readonly usage?: NimiUsage;
  readonly traceId: string;
};

export async function answerWithMetadata(
  client: NimiAppRuntimeClient,
  question: string,
  options?: string | AnswerOptions,
): Promise<AnswerResult> {
  const resolved: AnswerOptions = typeof options === 'string' ? { slotId: options } : (options ?? {});
  const executeOptions = {
    ...(resolved.slotId ? { selection: { slotId: resolved.slotId } } : {}),
    ...(resolved.signal ? { signal: resolved.signal } : {}),
    ...(resolved.timeoutMs !== undefined ? { timeoutMs: resolved.timeoutMs } : {}),
  };

  const response = await client.ai.scenario.execute(
    {
      type: 'text-generate',
      messages: [{ role: 'user', text: question }],
    },
    Object.keys(executeOptions).length > 0 ? executeOptions : undefined,
  );

  if (response.output.type !== 'text-generate') {
    throw new Error('Unexpected non-text scenario response.');
  }
  const text = response.output.items
    .filter((item): item is Extract<typeof item, { readonly type: 'text' }> => item.type === 'text')
    .map((item) => item.text)
    .join('');

  return {
    text,
    finishReason: response.output.finishReason,
    ...(response.output.usage ? { usage: response.output.usage } : {}),
    traceId: response.traceId,
  };
}
// #endregion call-options
