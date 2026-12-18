import {
  waitForNimiShell,
  type NimiAppScope,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import {
  appendSavedNote,
  deleteSavedNote,
  isSlotConfigured,
  loadSavedNotes,
  streamNoteSummary,
  type SavedNote,
} from './notes-store';

function formatError(error: unknown): string {
  const fields = extractNimiErrorFields(error);
  const parts = [fields.message || (error instanceof Error ? error.message : String(error))];
  if (fields.reasonCode) parts.push(`(${fields.reasonCode})`);
  if (fields.actionHint) parts.push(`Next: ${fields.actionHint}`);
  return parts.join(' ');
}

export async function mountHelloNimiApp(
  doc: Pick<Document, 'getElementById' | 'createElement'>,
  shell: NimiShellElement,
): Promise<void> {
  const formEl = doc.getElementById('note-form') as HTMLFormElement | null;
  const inputEl = doc.getElementById('note-input') as HTMLTextAreaElement | null;
  const summarizeButton = doc.getElementById('summarize-button') as HTMLButtonElement | null;
  const cancelButton = doc.getElementById('cancel-button') as HTMLButtonElement | null;
  const saveButton = doc.getElementById('save-button') as HTMLButtonElement | null;
  const summaryOutputEl = doc.getElementById('summary-output');
  const statusBannerEl = doc.getElementById('status-banner');
  const savedListEl = doc.getElementById('saved-list');
  const savedEmptyEl = doc.getElementById('saved-empty');

  if (!formEl || !inputEl || !summarizeButton || !cancelButton || !saveButton || !summaryOutputEl) {
    return;
  }

  type StorageQueueState = {
    tail: Promise<void>;
    pending: number;
  };

  let activeAbortController: AbortController | null = null;
  let confirmedDraft: { readonly scopeViewKey: string; readonly note: string; readonly summary: string } | null = null;
  let savedNotes: readonly SavedNote[] = [];
  let deleteButtons: HTMLButtonElement[] = [];
  let notesRequestToken = 0;
  let streamRequestToken = 0;
  let lastViewKey: string | null = shell.scope?.viewKey ?? null;
  let storageState: StorageQueueState = { tail: Promise.resolve(), pending: 0 };

  const isCurrentScope = (scope: NimiAppScope): boolean => (
    !scope.signal.aborted
    && shell.scope === scope
    && shell.scope.viewKey === scope.viewKey
  );

  const showStatus = (message: string, kind: 'info' | 'error' = 'info'): void => {
    if (!statusBannerEl) return;
    if (!message) {
      statusBannerEl.hidden = true;
      statusBannerEl.textContent = '';
      delete statusBannerEl.dataset.kind;
      return;
    }
    statusBannerEl.hidden = false;
    statusBannerEl.dataset.kind = kind;
    statusBannerEl.textContent = message;
  };

  const updateControls = (): void => {
    const scope = shell.scope;
    const slot = shell.getSlotState('main');
    // Configured means a Local, Cloud, or Local-Service route is selected in Nimi Center
    // (not that inference has already succeeded).
    const slotConfigured = isSlotConfigured(slot);
    const streaming = activeAbortController !== null;
    const mutatingStorage = storageState.pending > 0;
    const draftMatchesScope = Boolean(
      scope && confirmedDraft && confirmedDraft.scopeViewKey === scope.viewKey,
    );

    summarizeButton.disabled = streaming || (scope !== null && !scope.features.modelSettings && !slotConfigured);
    summarizeButton.textContent = 'Summarize';
    cancelButton.disabled = !streaming;
    saveButton.disabled = streaming || mutatingStorage || !draftMatchesScope;
    for (const button of deleteButtons) {
      button.disabled = mutatingStorage;
    }
  };

  const runSerializedStorageMutation = (
    scope: NimiAppScope,
    mutate: () => Promise<readonly SavedNote[] | null>,
    onSuccess: (updated: readonly SavedNote[]) => void,
    formatFailure: (error: unknown) => string,
  ): void => {
    const queueState = storageState;
    queueState.pending += 1;
    updateControls();

    const execute = async (): Promise<void> => {
      try {
        if (queueState !== storageState || !isCurrentScope(scope)) return;
        const requestToken = ++notesRequestToken;
        const updated = await mutate();
        if (updated === null) return;
        if (queueState !== storageState || requestToken !== notesRequestToken || !isCurrentScope(scope)) {
          return;
        }
        savedNotes = updated;
        onSuccess(updated);
        renderSavedNotes();
      } catch (error) {
        if (queueState !== storageState || !isCurrentScope(scope)) return;
        showStatus(formatFailure(error), 'error');
      } finally {
        queueState.pending = Math.max(0, queueState.pending - 1);
        if (queueState === storageState) {
          updateControls();
        }
      }
    };

    queueState.tail = queueState.tail.then(execute, execute);
  };

  const renderSavedNotes = (): void => {
    if (!savedListEl || !savedEmptyEl) return;
    deleteButtons = [];
    savedListEl.replaceChildren();
    savedEmptyEl.hidden = savedNotes.length > 0;

    for (const item of savedNotes) {
      const li = doc.createElement('li');

      const meta = doc.createElement('div');
      meta.className = 'note-meta';
      const time = doc.createElement('span');
      time.textContent = new Date(item.savedAt).toLocaleString();
      const removeBtn = doc.createElement('button');
      removeBtn.type = 'button';
      removeBtn.textContent = 'Delete';
      removeBtn.disabled = storageState.pending > 0;
      deleteButtons.push(removeBtn);
      removeBtn.addEventListener('click', () => {
        const scope = shell.scope;
        if (!scope || !isCurrentScope(scope)) return;
        runSerializedStorageMutation(
          scope,
          async () => {
            if (!isCurrentScope(scope)) return null;
            return deleteSavedNote(scope.client, item.id, scope.signal);
          },
          () => {},
          (error) => formatError(error),
        );
      });
      meta.append(time, removeBtn);

      const summaryEl = doc.createElement('div');
      summaryEl.textContent = item.summary;

      const originalEl = doc.createElement('div');
      originalEl.className = 'note-original';
      originalEl.textContent = `Original: ${item.note}`;

      li.append(meta, summaryEl, originalEl);
      savedListEl.append(li);
    }
  };

  const refreshSavedNotes = async (): Promise<void> => {
    const requestToken = ++notesRequestToken;
    const scope = shell.scope;
    if (!scope || scope.signal.aborted) {
      savedNotes = [];
      renderSavedNotes();
      return;
    }
    try {
      const loaded = await loadSavedNotes(scope.client);
      if (requestToken !== notesRequestToken || !isCurrentScope(scope)) return;
      savedNotes = loaded;
      renderSavedNotes();
    } catch (error) {
      if (requestToken !== notesRequestToken || !isCurrentScope(scope)) return;
      showStatus(`Could not load saved notes: ${formatError(error)}`, 'error');
    }
  };

  shell.addEventListener('nimi:scope-change', (event) => {
    const nextViewKey = event.detail?.viewKey ?? shell.scope?.viewKey ?? null;
    const retained = Boolean(event.detail?.retained);
    const reason = event.detail?.reason;
    const signedOut = reason === 'signed-out' || shell.snapshot?.identity.status === 'signed-out';
    const revoked = reason === 'revoked';
    const accountChanged = Boolean(lastViewKey && nextViewKey && nextViewKey !== lastViewKey);

    streamRequestToken += 1;
    activeAbortController?.abort(new Error('Account or session scope changed.'));
    activeAbortController = null;

    if (retained && !signedOut && !revoked && !accountChanged && !shell.scope) {
      // Transient disconnect: keep mounted workspace, input, and saved list intact.
      updateControls();
      return;
    }

    notesRequestToken += 1;
    storageState = { tail: Promise.resolve(), pending: 0 };
    confirmedDraft = null;
    savedNotes = [];
    summaryOutputEl.textContent = '';
    if (signedOut || revoked || accountChanged) {
      inputEl.value = '';
    }
    if (signedOut || revoked) {
      lastViewKey = null;
    } else if (nextViewKey) {
      lastViewKey = nextViewKey;
    }
    showStatus('');
    renderSavedNotes();
    updateControls();
    void refreshSavedNotes();
  });

  shell.addEventListener('nimi:slot-change', (event) => {
    if (event.detail.slotId === 'main') updateControls();
  });

  shell.addEventListener('nimi:revoked', () => {
    streamRequestToken += 1;
    notesRequestToken += 1;
    storageState = { tail: Promise.resolve(), pending: 0 };
    lastViewKey = null;
    activeAbortController?.abort(new Error('App access was revoked.'));
    activeAbortController = null;
    confirmedDraft = null;
    savedNotes = [];
    inputEl.value = '';
    summaryOutputEl.textContent = '';
    renderSavedNotes();
    showStatus('Session access was revoked. Reconnect in Nimi Center to continue.', 'error');
    updateControls();
  });

  cancelButton.addEventListener('click', () => {
    activeAbortController?.abort(new Error('Summary cancelled by user.'));
  });

  inputEl.addEventListener('input', () => {
    if (!activeAbortController && !confirmedDraft && !summaryOutputEl.textContent) return;
    streamRequestToken += 1;
    activeAbortController?.abort(new Error('Note changed.'));
    activeAbortController = null;
    confirmedDraft = null;
    summaryOutputEl.textContent = '';
    showStatus('Note changed. Summarize again before saving.');
    updateControls();
  });

  saveButton.addEventListener('click', () => {
    const scope = shell.scope;
    const draft = confirmedDraft;
    if (!scope || !draft || draft.scopeViewKey !== scope.viewKey || !isCurrentScope(scope)) {
      return;
    }
    runSerializedStorageMutation(
      scope,
      async () => {
        if (confirmedDraft !== draft || !isCurrentScope(scope)) return null;
        showStatus('');
        return appendSavedNote(scope.client, draft.note, draft.summary, scope.signal);
      },
      () => {
        if (confirmedDraft === draft) {
          confirmedDraft = null;
        }
        showStatus('Saved note to App private storage.');
      },
      (error) => `Could not save note: ${formatError(error)}`,
    );
  });

  formEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const note = inputEl.value.trim();
    if (!note) {
      showStatus('Enter a short note before summarizing.', 'error');
      return;
    }

    let scope = shell.scope;
    const slot = shell.getSlotState('main');
    if (typeof shell.requireRuntime === 'function') {
      if (scope?.features.modelSettings && !isSlotConfigured(slot) && typeof shell.refreshSlot === 'function') {
        await shell.refreshSlot('main');
      }
      const gate = shell.requireRuntime({
        feature: 'Summarize note',
        action: 'ai',
        slotId: 'main',
      });
      if (!gate.ok) return;
      scope = gate.scope;
    } else if (!scope || !isSlotConfigured(slot)) {
      shell.openCenter({ section: 'models', slotId: 'main' });
      return;
    }
    if (!scope || !isSlotConfigured(shell.getSlotState('main'))) {
      shell.openCenter({ section: 'models', slotId: 'main' });
      return;
    }

    const requestToken = ++streamRequestToken;
    const controller = new AbortController();
    const combinedSignal = AbortSignal.any([scope.signal, controller.signal]);
    activeAbortController = controller;
    confirmedDraft = null;
    summaryOutputEl.textContent = '';
    showStatus('');
    updateControls();

    try {
      const result = await streamNoteSummary(
        scope.client,
        note,
        (delta) => {
          if (requestToken !== streamRequestToken || !isCurrentScope(scope) || controller.signal.aborted) {
            return;
          }
          summaryOutputEl.textContent += delta;
        },
        combinedSignal,
      );
      if (requestToken !== streamRequestToken || !isCurrentScope(scope) || controller.signal.aborted) {
        return;
      }
      const trimmedSummary = result.summary.trim();
      if (result.finishReason === 'length') {
        confirmedDraft = null;
        showStatus(
          trimmedSummary
            ? 'Summary was truncated by model length limit. Shorten the note or adjust the model before saving.'
            : 'Summary stopped at the model length limit without usable text.',
          'error',
        );
        return;
      }
      if (result.finishReason !== 'stop') {
        confirmedDraft = null;
        showStatus(
          `Summary did not finish normally (${result.finishReason}) and cannot be saved.`,
          'error',
        );
        return;
      }
      if (!trimmedSummary) {
        confirmedDraft = null;
        showStatus('Model returned an empty summary. Nothing to save.', 'error');
        return;
      }
      // Only enable explicit Save after a natural 'stop' completion with non-empty text.
      confirmedDraft = { scopeViewKey: scope.viewKey, note, summary: result.summary };
      showStatus('Summary completed. Click Save Note to keep it in App storage.');
    } catch (error) {
      if (requestToken !== streamRequestToken || !isCurrentScope(scope)) {
        return;
      }
      confirmedDraft = null;
      if (controller.signal.aborted) {
        showStatus('Summarization cancelled. Partial output was not saved.');
      } else {
        showStatus(formatError(error), 'error');
      }
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      updateControls();
    }
  });

  updateControls();
  await refreshSavedNotes();
}

async function main(): Promise<void> {
  if (typeof document === 'undefined') return;
  const shell = await waitForNimiShell();
  await mountHelloNimiApp(document, shell);
}

if (typeof document !== 'undefined') {
  void main();
}
