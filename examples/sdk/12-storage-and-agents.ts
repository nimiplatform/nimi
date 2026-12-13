/**
 * App-private JSON storage, App asset storage, authorized LocalAgent
 * conversations, and AI Realtime sessions on the portable `NimiAppRuntimeClient`.
 */

import type {
  NimiAppRuntimeClient,
  NimiLocalAppAgentHandle,
  NimiLocalAppAgentReference,
  NimiLocalAppAssetRecord,
  NimiLocalAppConversationEvent,
  NimiLocalAppConversationMessage,
  NimiLocalAppConversationQuoteInput,
} from '@nimiplatform/sdk/app';
import { createNimiClientId, extractNimiErrorFields, type JsonValue } from '@nimiplatform/sdk/types';

// #region storage-json
export function isStorageEntryNotFound(error: unknown): boolean {
  const fields = extractNimiErrorFields(error);
  if (
    fields.reasonCode === 'APP_STORAGE_ENTRY_NOT_FOUND'
    || fields.reasonCode === 'not-found'
    || fields.reasonCode === 'electron-standard-storage-json-not-found'
  ) {
    return true;
  }
  return fields.code === 'not-found' && (!fields.reasonCode || fields.reasonCode === 'NOT_FOUND');
}

export async function saveJsonDocument(
  client: NimiAppRuntimeClient,
  relativePath: string,
  value: JsonValue,
): Promise<number> {
  const saved = await client.storage.writeJson(relativePath, value);
  return saved.sizeBytes;
}

export async function readJsonDocumentOrDefault<T extends JsonValue>(
  client: NimiAppRuntimeClient,
  relativePath: string,
  fallback: T,
): Promise<T> {
  try {
    const document = await client.storage.readJson(relativePath);
    return document.value as T;
  } catch (error) {
    if (isStorageEntryNotFound(error)) {
      return fallback;
    }
    throw error;
  }
}

export async function removeJsonDocument(
  client: NimiAppRuntimeClient,
  relativePath: string,
): Promise<boolean> {
  const { removed } = await client.storage.removeJson(relativePath);
  return removed;
}
// #endregion storage-json

// #region storage-assets
export async function writeAppAsset(
  client: NimiAppRuntimeClient,
  relativePath: string,
  bytes: Uint8Array,
  mediaType: string,
  overwrite = false,
): Promise<NimiLocalAppAssetRecord> {
  return client.storage.assets.write({ relativePath, body: bytes, mediaType, overwrite });
}

export async function readAppAssetBytes(
  client: NimiAppRuntimeClient,
  relativePath: string,
): Promise<Uint8Array> {
  const result = await client.storage.assets.read({ relativePath });
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of result.body) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
// #endregion storage-assets

// #region agents-conversation
function extractConversationMessageText(message: NimiLocalAppConversationMessage): string {
  return message.parts
    .filter((part): part is Extract<typeof part, { readonly kind: 'text' }> => part.kind === 'text')
    .map((part) => part.text)
    .join('');
}

export async function listAuthorizedAgents(
  client: NimiAppRuntimeClient,
): Promise<readonly NimiLocalAppAgentReference[]> {
  return client.agents.listReferences();
}

export async function sendAgentMessage(
  client: NimiAppRuntimeClient,
  agentHandle: NimiLocalAppAgentHandle,
  text: string,
  onDelta: (delta: string) => void,
  options: { readonly quote?: NimiLocalAppConversationQuoteInput; readonly signal?: AbortSignal } = {},
): Promise<{ readonly conversationAnchorId: string; readonly turnId: string; readonly reply: string }> {
  options.signal?.throwIfAborted();
  const { conversationAnchorId } = await client.conversation.open({ agentHandle });
  options.signal?.throwIfAborted();

  const subscription = await client.conversation.subscribe({ agentHandle, conversationAnchorId });
  let canceled = false;
  const cancelSubscription = (): Promise<void> => {
    if (canceled) return Promise.resolve();
    canceled = true;
    return subscription.cancel().catch(() => {});
  };

  const bufferedEvents: NimiLocalAppConversationEvent[] = [];
  let streamError: unknown = null;
  let streamEnded = false;
  let notifyWaiter: (() => void) | null = null;
  const wake = (): void => {
    const resolve = notifyWaiter;
    notifyWaiter = null;
    resolve?.();
  };

  const abort = (): void => {
    void cancelSubscription();
    wake();
  };
  options.signal?.addEventListener('abort', abort, { once: true });

  let iterator: AsyncIterator<NimiLocalAppConversationEvent> | null = null;
  try {
    options.signal?.throwIfAborted();

    // Start pulling before send() so lazy server-stream transports (such as
    // forwardCoreServerStream on remote transports) open on the wire first.
    iterator = subscription[Symbol.asyncIterator]();
    const activeIterator = iterator;
    void (async () => {
      try {
        while (true) {
          const step = await activeIterator.next();
          if (step.done) break;
          bufferedEvents.push(step.value);
          wake();
        }
      } catch (error) {
        streamError = error;
      } finally {
        streamEnded = true;
        wake();
      }
    })();

    // The first pull starts lazy transports. Only the snapshot below can
    // reconcile a turn that finished before the subscription opened.
    await Promise.resolve();
    options.signal?.throwIfAborted();

    const { turnId } = await client.conversation.send({
      agentHandle,
      conversationAnchorId,
      requestId: createNimiClientId('conv'),
      parts: [{ kind: 'text', text }],
      ...(options.quote ? { quote: options.quote } : {}),
    });

    let reply = '';
    const committedMessages = new Map<string, string>();
    let cursor = 0;

    const emitCommitted = (finalText: string): string => {
      if (finalText.startsWith(reply)) {
        const tail = finalText.slice(reply.length);
        if (tail) onDelta(tail);
      } else if (!reply && finalText) {
        onDelta(finalText);
      }
      reply = finalText;
      return finalText;
    };

    const committedReplyFromEvents = (): string | null => (
      committedMessages.size > 0 ? [...committedMessages.values()].join('') : null
    );

    type SnapshotOutcome =
      | { readonly kind: 'completed'; readonly reply: string }
      | { readonly kind: 'terminal-error'; readonly error: Error }
      | { readonly kind: 'pending' };

    const reconcileFromSnapshot = async (): Promise<SnapshotOutcome> => {
      if (typeof client.conversation.snapshot !== 'function') {
        return { kind: 'pending' };
      }
      const snapshot = await client.conversation.snapshot({ agentHandle, conversationAnchorId });
      options.signal?.throwIfAborted();
      const turn = snapshot.turns.find((entry) => entry.turnId === turnId);
      const assistantMessages = snapshot.messages.filter(
        (message) => message.turnId === turnId && message.role === 'assistant',
      );
      if (turn?.status === 'failed') {
        return {
          kind: 'terminal-error',
          error: Object.assign(
            new Error(turn.message || `Agent turn failed: ${turn.reasonCode || 'unknown'}`),
            { reasonCode: turn.reasonCode, turnId },
          ),
        };
      }
      if (turn?.status === 'interrupted') {
        return {
          kind: 'terminal-error',
          error: new Error(`Agent turn interrupted: ${turn.reasonCode || turn.message || 'interrupted'}`),
        };
      }
      if (turn?.status === 'completed') {
        const snapshotText = assistantMessages.length > 0
          ? assistantMessages.map(extractConversationMessageText).join('')
          : null;
        return {
          kind: 'completed',
          reply: emitCommitted(snapshotText ?? committedReplyFromEvents() ?? reply),
        };
      }
      if (!turn && assistantMessages.some((message) => !message.partial)) {
        return {
          kind: 'completed',
          reply: emitCommitted(assistantMessages.map(extractConversationMessageText).join('')),
        };
      }
      return { kind: 'pending' };
    };

    const drainBuffered = async (): Promise<string | null> => {
      while (cursor < bufferedEvents.length) {
        options.signal?.throwIfAborted();
        const event = bufferedEvents[cursor]!;
        cursor += 1;
        if (!('turnId' in event) || event.turnId !== turnId) continue;

        if (event.type === 'text-delta') {
          reply += event.delta;
          onDelta(event.delta);
        } else if (event.type === 'message-committed' && event.message.role === 'assistant') {
          committedMessages.set(event.message.messageId, extractConversationMessageText(event.message));
        } else if (event.type === 'turn-completed') {
          const committed = committedReplyFromEvents();
          if (committed !== null) {
            return emitCommitted(committed);
          }
          if (!reply) {
            const outcome = await reconcileFromSnapshot();
            if (outcome.kind === 'completed') return outcome.reply;
            if (outcome.kind === 'terminal-error') throw outcome.error;
          }
          return reply;
        } else if (event.type === 'turn-failed') {
          throw Object.assign(new Error(event.message || `Agent turn failed: ${event.reasonCode}`), {
            reasonCode: event.reasonCode,
            turnId,
          });
        } else if (event.type === 'turn-interrupted') {
          throw new Error(`Agent turn interrupted: ${event.reason}`);
        }
      }
      return null;
    };

    // Process any events already buffered while send() was in flight.
    const earlyResult = await drainBuffered();
    options.signal?.throwIfAborted();
    if (earlyResult !== null) {
      return { conversationAnchorId, turnId, reply: earlyResult };
    }

    // If a fast reply completed before the server attached the subscriber,
    // reconcile once from committed snapshot state without ever re-sending.
    if (!streamEnded) {
      options.signal?.throwIfAborted();
      let probe: SnapshotOutcome = { kind: 'pending' };
      try {
        probe = await reconcileFromSnapshot();
      } catch {
        options.signal?.throwIfAborted();
        // Ignore transient snapshot probe failures while the live stream is still open.
      }
      options.signal?.throwIfAborted();
      if (probe.kind === 'completed') {
        return { conversationAnchorId, turnId, reply: probe.reply };
      }
      if (probe.kind === 'terminal-error') {
        throw probe.error;
      }
    }

    while (true) {
      const completed = await drainBuffered();
      options.signal?.throwIfAborted();
      if (completed !== null) {
        return { conversationAnchorId, turnId, reply: completed };
      }
      // A producer can enqueue a terminal event while drainBuffered resolves.
      if (cursor < bufferedEvents.length) continue;
      if (streamEnded) break;
      await new Promise<void>((resolve) => {
        notifyWaiter = resolve;
      });
    }

    // Stream ended before delivering turn-completed: reconcile against committed
    // snapshot state instead of re-sending the user turn.
    options.signal?.throwIfAborted();
    try {
      const reconciled = await reconcileFromSnapshot();
      options.signal?.throwIfAborted();
      if (reconciled.kind === 'completed') {
        return { conversationAnchorId, turnId, reply: reconciled.reply };
      }
      if (reconciled.kind === 'terminal-error') {
        throw reconciled.error;
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      if (streamError === null) throw error;
    }

    if (streamError !== null) {
      throw streamError;
    }
    throw new Error('Conversation stream ended before turn completion.');
  } finally {
    options.signal?.removeEventListener('abort', abort);
    await cancelSubscription();
    void iterator?.return?.().catch(() => {});
  }
}
// #endregion agents-conversation

// #region ai-realtime
function assertRealtimeAck(
  operation: string,
  result: { readonly ack: { readonly ok: boolean; readonly reasonCode: string; readonly actionHint: string } },
): void {
  if (!result.ack.ok) {
    throw Object.assign(
      new Error(`Realtime ${operation} rejected: ${result.ack.reasonCode || 'unknown'}`),
      {
        reasonCode: result.ack.reasonCode,
        actionHint: result.ack.actionHint,
      },
    );
  }
}

export async function runRealtimeTextTurn(
  client: NimiAppRuntimeClient,
  prompt: string,
  onDelta: (delta: string) => void,
  options: {
    readonly initialInstruction?: string;
    readonly slotId?: string;
    readonly signal?: AbortSignal;
    /**
     * Called when a `final: true` text-output commits the full authoritative text
     * across tracks — including when final text rewrites an earlier prefix.
     * Replace displayed text in this callback so UI stays consistent with the return value.
     */
    readonly onFinalText?: (fullText: string) => void;
  } = {},
): Promise<string> {
  options.signal?.throwIfAborted();
  const opened = await client.ai.realtime.open({
    interactionMode: 'owner-controlled',
    turnDetection: 'manual',
    inputAudio: {
      codec: 'pcm-s16le',
      sampleRateHz: 16_000,
      channelCount: 1,
      frameDurationMs: 20,
      maximumFrameBytes: 640,
    },
    audioOutputEnabled: false,
    initialInstruction: options.initialInstruction ?? 'Respond concisely.',
    ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
  });

  const scope = { realtimeSessionId: opened.realtimeSessionId, generation: opened.generation };
  const requestId = createNimiClientId('rt');
  const trackText = new Map<string, string>();
  let subscription: Awaited<ReturnType<typeof client.ai.realtime.subscribe>> | null = null;
  let failed = false;
  const abort = () => {
    void subscription?.cancel().catch(() => {});
  };
  options.signal?.addEventListener('abort', abort, { once: true });

  try {
    options.signal?.throwIfAborted();
    subscription = await client.ai.realtime.subscribe(scope);
    options.signal?.throwIfAborted();

    const appendResult = await client.ai.realtime.appendInput({
      ...scope,
      input: { type: 'text', requestId, text: prompt },
    });
    assertRealtimeAck('appendInput', appendResult);
    options.signal?.throwIfAborted();

    const startResult = await client.ai.realtime.submitOwnerControl({
      ...scope,
      requestId,
      control: 'start-response',
    });
    assertRealtimeAck('submitOwnerControl', startResult);

    for await (const { event } of subscription) {
      options.signal?.throwIfAborted();
      if (event.type === 'text-output' && event.requestId === requestId) {
        const current = trackText.get(event.outputTrackId) ?? '';
        if (event.final) {
          // Final text-output carries the authoritative full text for this outputTrackId.
          // Emit onDelta only for a pure suffix; always pass the combined full text to
          // onFinalText so callers can replace any rewritten prefix consistently.
          trackText.set(event.outputTrackId, event.text);
          if (event.text.startsWith(current)) {
            const tail = event.text.slice(current.length);
            if (tail) onDelta(tail);
          }
          options.onFinalText?.([...trackText.values()].join(''));
        } else {
          trackText.set(event.outputTrackId, current + event.text);
          if (event.text) onDelta(event.text);
        }
      } else if (event.type === 'request-terminal' && event.requestId === requestId) {
        if (
          event.finishReason === 'error'
          || event.finishReason === 'content-filter'
          || event.finishReason === 'unspecified'
        ) {
          throw Object.assign(
            new Error(
              `Realtime request ended with finishReason=${event.finishReason}${event.reasonCode ? ` (${event.reasonCode})` : ''}`,
            ),
            {
              finishReason: event.finishReason,
              reasonCode: event.reasonCode,
            },
          );
        }
        return [...trackText.values()].join('');
      } else if (event.type === 'failure' && event.requestId === requestId) {
        throw Object.assign(new Error(`Realtime request failed: ${event.reasonCode}`), {
          reasonCode: event.reasonCode,
        });
      } else if (event.type === 'session-terminal') {
        throw Object.assign(
          new Error(`Realtime session terminated before request-terminal: ${event.reasonCode || 'closed'}`),
          { reasonCode: event.reasonCode },
        );
      }
    }
    throw new Error('Realtime subscription ended before request-terminal.');
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', abort);
    await subscription?.cancel().catch(() => {});
    try {
      await client.ai.realtime.close(scope);
    } catch (closeError) {
      if (!failed) {
        throw closeError;
      }
    }
  }
}
// #endregion ai-realtime
