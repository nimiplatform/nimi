import {
  createNimiLocalAppTextModel,
  type ModelConfigCapabilityPosture,
} from '@nimiplatform/sdk/ai';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { textPart, type NimiFinishReason } from '@nimiplatform/sdk/contracts';
import { createNimiClientId, extractNimiErrorFields } from '@nimiplatform/sdk/types';

export const SAVED_NOTES_PATH = 'notes/saved.json';

export type SavedNote = {
  readonly id: string;
  readonly note: string;
  readonly summary: string;
  readonly savedAt: string;
};

export type NoteSummaryResult = {
  readonly summary: string;
  readonly finishReason: NimiFinishReason;
};

const storageMutationChains = new WeakMap<object, Promise<void>>();

function runSerializedStorageMutation<T>(
  storage: object,
  task: () => Promise<T>,
): Promise<T> {
  const previous = storageMutationChains.get(storage) ?? Promise.resolve();
  const next = previous.then(task, task);
  const tail = next.then(() => undefined, () => undefined);
  storageMutationChains.set(storage, tail);
  void tail.finally(() => {
    if (storageMutationChains.get(storage) === tail) {
      storageMutationChains.delete(storage);
    }
  });
  return next;
}

const CONFIGURED_SLOT_POSTURES: ReadonlySet<ModelConfigCapabilityPosture> = new Set([
  'local-configured',
  'cloud-configured',
  'external-configured',
]);

/**
 * Returns true when a declared AI slot has a configured Local, Cloud, or
 * Local-Service route in Nimi Center. A configured posture means a route is
 * selected, not that inference has already succeeded.
 */
export function isSlotConfigured(
  slot: { readonly source: string; readonly posture: string } | null | undefined,
): boolean {
  return Boolean(
    slot
    && slot.source !== 'unset'
    && CONFIGURED_SLOT_POSTURES.has(slot.posture as ModelConfigCapabilityPosture),
  );
}

/**
 * Distinguish a missing JSON document on first run from permission, corruption,
 * or storage-unavailable failures so callers never overwrite real user data.
 */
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

function isSavedNote(value: unknown): value is SavedNote {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string'
    && typeof record.note === 'string'
    && typeof record.summary === 'string'
    && typeof record.savedAt === 'string'
  );
}

/**
 * Stream a summary on the declared `"main"` AI slot.
 * Resolves with the accumulated text and terminal `finishReason` only when
 * Runtime emits a confirmed `done` event.
 */
export async function streamNoteSummary(
  client: Pick<NimiAppRuntimeClient, 'ai'>,
  note: string,
  onDelta: (delta: string) => void,
  signal?: AbortSignal,
): Promise<NoteSummaryResult> {
  signal?.throwIfAborted();
  const model = createNimiLocalAppTextModel(client.ai, { slotId: 'main' });
  const events = await model.streamText!({
    messages: [
      {
        role: 'system',
        content: [textPart('Summarize the user note in 2-3 clear bullet points.')],
      },
      { role: 'user', content: [textPart(note)] },
    ],
    ...(signal ? { signal } : {}),
  });

  let summary = '';
  for await (const event of events) {
    signal?.throwIfAborted();
    if (event.type === 'text-delta') {
      summary += event.text;
      onDelta(event.text);
    } else if (event.type === 'done') {
      return { summary, finishReason: event.finishReason };
    }
  }
  throw new Error('Summary stream ended without a confirmed completion event.');
}

/**
 * Load saved notes from App-private JSON storage, returning `[]` only when
 * `notes/saved.json` does not exist yet. Permission, storage-unavailable, and
 * malformed-content errors always rethrow so existing data is never overwritten.
 */
export async function loadSavedNotes(
  client: Pick<NimiAppRuntimeClient, 'storage'>,
): Promise<readonly SavedNote[]> {
  try {
    const document = await client.storage.readJson(SAVED_NOTES_PATH);
    if (!Array.isArray(document.value) || !document.value.every(isSavedNote)) {
      throw new Error(`Saved notes at "${SAVED_NOTES_PATH}" are malformed and were not overwritten.`);
    }
    return document.value;
  } catch (error) {
    if (isStorageEntryNotFound(error)) {
      return [];
    }
    throw error;
  }
}

/** Append one confirmed summary to App-private JSON storage (serialized per storage handle). */
export async function appendSavedNote(
  client: Pick<NimiAppRuntimeClient, 'storage'>,
  note: string,
  summary: string,
  signal?: AbortSignal,
): Promise<readonly SavedNote[]> {
  return runSerializedStorageMutation(client.storage, async () => {
    signal?.throwIfAborted();
    const existing = await loadSavedNotes(client);
    signal?.throwIfAborted();
    const next: readonly SavedNote[] = [
      {
        id: createNimiClientId('note'),
        note,
        summary,
        savedAt: new Date().toISOString(),
      },
      ...existing,
    ];
    await client.storage.writeJson(SAVED_NOTES_PATH, next);
    return next;
  });
}

/** Remove one saved note by ID from App-private JSON storage (serialized per storage handle). */
export async function deleteSavedNote(
  client: Pick<NimiAppRuntimeClient, 'storage'>,
  noteId: string,
  signal?: AbortSignal,
): Promise<readonly SavedNote[]> {
  return runSerializedStorageMutation(client.storage, async () => {
    signal?.throwIfAborted();
    const existing = await loadSavedNotes(client);
    signal?.throwIfAborted();
    const next = existing.filter((entry) => entry.id !== noteId);
    await client.storage.writeJson(SAVED_NOTES_PATH, next);
    return next;
  });
}
