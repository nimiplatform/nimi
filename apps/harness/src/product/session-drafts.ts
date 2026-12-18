import type { NimiAppScope } from '@nimiplatform/app-shell';
import { extractNimiErrorFields, isJsonObject } from '@nimiplatform/sdk/types';

export type Material = { name: string; ref: string; attachmentId?: string; number?: number; transferOnly?: boolean };
export type TaskDraft = { text: string; files: Material[]; requestId: string };
export const emptyDraft = (): TaskDraft => ({ text: '', files: [], requestId: crypto.randomUUID() });

export function createSessionDrafts(scope: Pick<NimiAppScope, 'client' | 'signal'>) {
  const drafts = new Map<string, TaskDraft>();
  const writes = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();
  const key = (id: string) => 'desktop-draft-' + id + '.json';
  function put(id: string, draft: TaskDraft) {
    drafts.set(id, draft);
    for (const notify of listeners) notify();
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    async forget(id: string) {
      drafts.delete(id);
      await writes.get(id);
    },
    async load(id: string): Promise<TaskDraft> {
      const cached = drafts.get(id);
      if (cached) return cached;
      let draft = emptyDraft();
      try {
        const { value } = await scope.client.storage.readJson(key(id));
        if (!isJsonObject(value) || typeof value.text !== 'string' || typeof value.requestId !== 'string'
          || !/^[0-9a-f-]{36}$/.test(value.requestId) || !Array.isArray(value.files)) throw new Error('This saved draft is unreadable.');
        const files = value.files.filter(file => !isJsonObject(file) || !file.transferOnly).map(file => {
          if (!isJsonObject(file) || typeof file.name !== 'string' || typeof file.ref !== 'string') throw new Error('Invalid attachment in saved draft.');
          return { name: file.name, ref: file.ref, ...(typeof file.attachmentId==='string' && {attachmentId:file.attachmentId}), ...(typeof file.number==='number' && {number:file.number}) };
        });
        draft = { text: value.text, requestId: value.requestId, files };
      } catch (err) {
        if (!['APP_STORAGE_ENTRY_NOT_FOUND', 'not-found'].includes(extractNimiErrorFields(err).reasonCode ?? '')) throw err;
      }
      scope.signal.throwIfAborted();
      const current = drafts.get(id);
      if (current) return current;
      put(id, draft);
      return draft;
    },
    put,
    async detachForWorkspaceChange(id: string) {
      await this.load(id);
      const draft = drafts.get(id)!;
      if (!draft.files.length) return;
      put(id, { ...draft, files: [], requestId: crypto.randomUUID() });
      await this.flush(id);
    },
    async attach(id: string, file: Material) {
      await this.load(id);
      scope.signal.throwIfAborted();
      const current = drafts.get(id)!;
      if (!current.files.some(item => item.ref === file.ref)) {
        put(id, { ...current, requestId: crypto.randomUUID(), files: [...current.files, file] });
      }
      await this.flush(id);
    },
    current(id: string) { return drafts.get(id); },
    async flush(id: string) {
      const draft = drafts.get(id);
      if (!draft) return;
      const previous = writes.get(id);
      const next = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
        scope.signal.throwIfAborted();
        if (drafts.get(id) === draft) await scope.client.storage.writeJson(key(id), { ...draft, files: draft.files.map(f => ({ ...f })) });
      });
      writes.set(id, next);
      try { await next; } finally { if (writes.get(id) === next) writes.delete(id); }
    },
  };
}
export type SessionDrafts = ReturnType<typeof createSessionDrafts>;

const attachmentHeader = 'Selected files (transferOnly allows handoff through invoke_nimi_integration attachmentIds only, never open_attachment):\n';

export function materialLabel(file: Material) {
  return file.number ? '#' + file.number + ' · ' + file.name : file.name;
}

export function composeRequest(draft: TaskDraft) {
  const files = draft.files.map(f => f.attachmentId
    ? JSON.stringify({name:materialLabel(f), attachmentId:f.attachmentId, ...(f.transferOnly ? {transferOnly:true} : {workspaceFile:f.ref})})
    : JSON.stringify(f.ref));
  return [draft.text.trim(), ...(files.length ? [attachmentHeader + files.join('\n')] : [])].filter(Boolean).join('\n\n');
}

// Presentation only. Fold the composer's exact picked-file metadata, retain the original text,
// and never turn a transcript entry into an attachment or a grant.
export function attachmentSummary(text: string) {
  const start = text.lastIndexOf(attachmentHeader);
  if (start < 0 || (start && !text.slice(0, start).endsWith('\n\n'))) return;
  const names: string[] = [];
  for (const line of text.slice(start + attachmentHeader.length).split('\n')) {
    let file: unknown;
    try {
      file = JSON.parse(line);
    } catch {
      return;
    }
    if (!isJsonObject(file)) return;
    const { name, attachmentId, workspaceFile } = file;
    if (typeof name !== 'string' || !name || typeof attachmentId !== 'string' ||
      !/^picked-[0-9a-f-]{36}$/.test(attachmentId)) return;
    if (file.transferOnly === true) {
      if (JSON.stringify({name, attachmentId, transferOnly:true}) !== line) return;
    } else if (typeof workspaceFile !== 'string' || JSON.stringify({ name, attachmentId, workspaceFile }) !== line) return;
    names.push(name);
  }
  return { message: text.slice(0, start).trimEnd(), names, details: text.slice(start) };
}

const stores = new WeakMap<NimiAppScope, SessionDrafts>();
export function draftsForScope(scope: NimiAppScope): SessionDrafts {
  let store = stores.get(scope);
  if (!store) { store = createSessionDrafts(scope); stores.set(scope, store); }
  return store;
}
