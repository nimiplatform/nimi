/**
 * Vercel AI SDK 7 (`ai@^7`, `LanguageModelV4`) in a Nimi App.
 *
 * The adapter is the separate `@nimiplatform/sdk-adapter-vercel-ai` package;
 * install a release whose `@nimiplatform/sdk` peer range covers the App's SDK.
 * Pass `shell.scope.client` (portable `NimiAppRuntimeClient`) and an optional
 * `slotId`: Runtime owns routing and execution while the App keeps its own
 * caller-owned tool callbacks.
 */

import { generateText, isStepCount, jsonSchema, streamText, tool } from 'ai';
import { createNimiLocalAppVercelLanguageModel } from '@nimiplatform/sdk-adapter-vercel-ai';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

// #region generate
export async function summarize(
  client: NimiAppRuntimeClient,
  note: string,
  slotId?: string,
): Promise<string> {
  const { text } = await generateText({
    model: createNimiLocalAppVercelLanguageModel({
      ai: client.ai,
      ...(slotId ? { slotId } : {}),
    }),
    prompt: `Summarize this note in three concise bullet points:\n\n${note}`,
  });
  return text;
}
// #endregion generate

// #region stream
export async function streamSummary(
  client: NimiAppRuntimeClient,
  note: string,
  onText: (delta: string) => void,
  options?: { readonly slotId?: string; readonly abortSignal?: AbortSignal },
): Promise<string> {
  const result = streamText({
    model: createNimiLocalAppVercelLanguageModel({
      ai: client.ai,
      executionMode: 'stream',
      ...(options?.slotId ? { slotId: options.slotId } : {}),
    }),
    prompt: `Summarize this note in three concise bullet points:\n\n${note}`,
    ...(options?.abortSignal ? { abortSignal: options.abortSignal } : {}),
  });

  let fullText = '';
  for await (const delta of result.textStream) {
    fullText += delta;
    onText(delta);
  }
  return fullText;
}
// #endregion stream

// #region tools
export async function answerWithCallerTools(
  client: NimiAppRuntimeClient,
  question: string,
  lookupNote: (topic: string) => Promise<string>,
  options?: { readonly slotId?: string; readonly abortSignal?: AbortSignal; readonly maxSteps?: number },
): Promise<string> {
  const { text } = await generateText({
    model: createNimiLocalAppVercelLanguageModel({
      ai: client.ai,
      executionMode: 'stream',
      ...(options?.slotId ? { slotId: options.slotId } : {}),
    }),
    prompt: question,
    tools: {
      lookupNote: tool({
        description: 'Look up a saved note by topic in the user workspace.',
        inputSchema: jsonSchema<{ readonly topic: string }>({
          type: 'object',
          properties: {
            topic: { type: 'string', description: 'Short topic keyword to search.' },
          },
          required: ['topic'],
          additionalProperties: false,
        }),
        execute: async ({ topic }) => lookupNote(topic),
      }),
    },
    stopWhen: isStepCount(options?.maxSteps ?? 5),
    ...(options?.abortSignal ? { abortSignal: options.abortSignal } : {}),
  });
  return text;
}
// #endregion tools
