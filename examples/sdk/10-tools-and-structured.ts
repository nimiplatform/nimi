/**
 * Structured JSON Schema output and a caller-owned multi-step tool loop using
 * `createNimiLocalAppTextModel` on the portable App Runtime client.
 *
 * Runtime never executes App business tools: it returns structured `tool-call`
 * items, and your App runs the handler locally before replaying the ordered
 * assistant `outputItems` (including any `reasoning-continuity` carrier) plus
 * matching `tool-result` items on the next step.
 */

import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import {
  textPart,
  type NimiFunctionTool,
  type NimiJsonValue,
  type NimiMessage,
  type NimiTextTurnItem,
} from '@nimiplatform/sdk/contracts';

// #region structured-output
export type StructuredNoteSummary = {
  readonly title: string;
  readonly keyPoints: readonly string[];
  readonly actionRequired: boolean;
};

const NOTE_SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    keyPoints: { type: 'array', items: { type: 'string' } },
    actionRequired: { type: 'boolean' },
  },
  required: ['title', 'keyPoints', 'actionRequired'],
  additionalProperties: false,
} as const;

export async function extractStructuredSummary(
  client: NimiAppRuntimeClient,
  note: string,
  options: { readonly slotId?: string; readonly signal?: AbortSignal } = {},
): Promise<StructuredNoteSummary> {
  const model = createNimiLocalAppTextModel(
    client.ai,
    options.slotId ? { slotId: options.slotId } : undefined,
  );
  const result = await model.generateText({
    messages: [
      { role: 'system', content: [textPart('Return only JSON matching the requested schema.')] },
      { role: 'user', content: [textPart(note)] },
    ],
    responseFormat: {
      type: 'json-schema',
      name: 'note_summary',
      strict: true,
      schema: NOTE_SUMMARY_SCHEMA,
    },
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (result.finishReason !== 'stop') {
    throw new Error(`Structured output ended with ${result.finishReason}.`);
  }
  const parsed: unknown = JSON.parse(result.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Model returned JSON that did not match StructuredNoteSummary.');
  }
  const record = parsed as Record<string, unknown>;
  const { title, keyPoints, actionRequired } = record;
  if (
    Object.keys(record).length !== 3
    || typeof title !== 'string'
    || !Array.isArray(keyPoints)
    || !keyPoints.every((point: unknown) => typeof point === 'string')
    || typeof actionRequired !== 'boolean'
  ) {
    throw new Error('Model returned JSON that did not match StructuredNoteSummary.');
  }
  return { title, keyPoints, actionRequired };
}
// #endregion structured-output

// #region tool-loop
export type CallerToolHandlers = Readonly<
  Record<string, (args: NimiJsonValue) => Promise<NimiJsonValue> | NimiJsonValue>
>;

export async function runCallerToolLoop(
  client: NimiAppRuntimeClient,
  prompt: string,
  tools: readonly NimiFunctionTool[],
  handlers: CallerToolHandlers,
  options: { readonly slotId?: string; readonly maxSteps?: number; readonly signal?: AbortSignal } = {},
): Promise<string> {
  const model = createNimiLocalAppTextModel(
    client.ai,
    options.slotId ? { slotId: options.slotId } : undefined,
  );
  const maxSteps = options.maxSteps ?? 4;
  const declared = new Set(tools.map(tool => tool.name));
  const messages: NimiMessage[] = [
    { role: 'user', content: [textPart(prompt)] },
  ];

  for (let step = 0; step < maxSteps; step += 1) {
    options.signal?.throwIfAborted();
    const result = await model.generateText({
      messages,
      tools,
      toolChoice: 'auto',
      ...(options.signal ? { signal: options.signal } : {}),
    });

    options.signal?.throwIfAborted();
    if (result.finishReason === 'stop') return result.text;
    if (result.finishReason !== 'tool-calls' || !result.toolCalls?.length) {
      throw new Error(`Tool loop ended without a final answer (${result.finishReason}).`);
    }

    // Preserve the exact ordered assistant outputItems (including any
    // reasoning-continuity carrier) before appending caller tool results.
    const assistantTurnItems: NimiTextTurnItem[] = (result.outputItems ?? result.toolCalls.map((toolCall) => ({
      type: 'tool-call' as const,
      toolCall,
    }))).map((output) => ({ type: 'output', output }));
    messages.push({ role: 'assistant', content: [], turnItems: assistantTurnItems });

    const toolTurnItems: NimiTextTurnItem[] = [];
    for (const call of result.toolCalls) {
      options.signal?.throwIfAborted();
      const handler = declared.has(call.name) && Object.hasOwn(handlers, call.name)
        ? handlers[call.name]
        : undefined;
      if (typeof handler !== 'function') {
        toolTurnItems.push({
          type: 'tool-result',
          toolResult: {
            toolCallId: call.id,
            toolName: call.name,
            result: { error: `Unknown tool: ${call.name}` },
            isError: true,
          },
        });
        continue;
      }
      try {
        const value = await handler(call.arguments);
        toolTurnItems.push({
          type: 'tool-result',
          toolResult: { toolCallId: call.id, toolName: call.name, result: value },
        });
      } catch (error) {
        options.signal?.throwIfAborted();
        toolTurnItems.push({
          type: 'tool-result',
          toolResult: {
            toolCallId: call.id,
            toolName: call.name,
            result: { error: 'Tool execution failed.' },
            isError: true,
          },
        });
      }
    }
    options.signal?.throwIfAborted();
    messages.push({ role: 'tool', content: [], turnItems: toolTurnItems });
  }

  throw new Error(`Tool loop reached maxSteps (${maxSteps}) without a final text answer.`);
}
// #endregion tool-loop
