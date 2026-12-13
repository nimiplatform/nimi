import { waitForNimiShell, type NimiShellElement } from '@nimiplatform/app-shell';

type TunnelNote = { readonly id: string; readonly text: string };

function checkResponse(response: Response, method: string): void {
  if (response.ok) return;
  const hint = response.status === 503
    ? ' Check the PC notes service and tunnel approval in Nimi Home, then refresh.'
    : '';
  throw new Error(`${method} failed (${response.status}).${hint}`);
}

function parseNotes(payload: unknown): TunnelNote[] {
  if (!payload || typeof payload !== 'object' || !('notes' in payload) || !Array.isArray(payload.notes)) {
    throw new Error('Invalid notes response.');
  }
  return payload.notes.map((note: unknown) => {
    if (!note || typeof note !== 'object'
      || !('id' in note) || typeof note.id !== 'string' || !note.id
      || !('text' in note) || typeof note.text !== 'string') {
      throw new Error('Invalid note in response.');
    }
    return { id: note.id, text: note.text };
  });
}

export async function mountTunnelNotes(
  doc: Pick<Document, 'getElementById' | 'createElement'>,
  shell: NimiShellElement,
): Promise<void> {
  const badge = doc.getElementById('tunnel-status')!;
  const status = doc.getElementById('status-message')!;
  const form = doc.getElementById('note-form') as HTMLFormElement;
  const input = doc.getElementById('note-title') as HTMLInputElement;
  const add = doc.getElementById('add-button') as HTMLButtonElement;
  const refresh = doc.getElementById('refresh-button') as HTMLButtonElement;
  const list = doc.getElementById('notes-list')!;
  let scope = shell.scope;
  let active: AbortController | null = null;
  let deletes: HTMLButtonElement[] = [];

  function updateControls(): void {
    const tunnel = shell.tunnelStatus;
    badge.textContent = tunnel
      ? `Tunnel: ${tunnel.state}${tunnel.pcDisplayName ? ' (' + tunnel.pcDisplayName + ')' : ''}`
      : 'No active tunnel';
    const disabled = !scope || scope.signal.aborted || !!active;
    input.disabled = add.disabled = refresh.disabled = disabled;
    for (const button of deletes) button.disabled = disabled;
  }

  function render(notes: readonly TunnelNote[]): void {
    list.replaceChildren();
    deletes = [];
    for (const note of notes) {
      const li = doc.createElement('li');
      const text = doc.createElement('span');
      text.textContent = note.text;
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Delete';
      remove.addEventListener('click', () => void sync({ method: 'DELETE', id: note.id }));
      deletes.push(remove);
      li.append(text, remove);
      list.append(li);
    }
  }

  // Relative requests use the local proxy or the App Shell tunnel. A write
  // can succeed even if the subsequent refresh fails, so don't replay it.
  async function sync(change?: { method: 'POST'; text: string } | { method: 'DELETE'; id: string }) {
    if (!scope || scope.signal.aborted || active) return;
    const request = new AbortController();
    active = request;
    const signal = AbortSignal.any([scope.signal, request.signal]);
    updateControls();
    let committed = '';
    try {
      if (change) {
        const response = change.method === 'POST'
          ? await fetch('/api/notes', {
            method: 'POST', signal, headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: change.text }),
          })
          : await fetch(`/api/notes/${encodeURIComponent(change.id)}`, { method: 'DELETE', signal });
        signal.throwIfAborted();
        checkResponse(response, change.method);
        if (change.method === 'POST') input.value = '';
        committed = change.method === 'POST' ? 'Note saved. ' : 'Note deleted. ';
      }
      const response = await fetch('/api/notes', { method: 'GET', signal });
      checkResponse(response, 'GET /api/notes');
      const payload: unknown = await response.json();
      signal.throwIfAborted();
      render(parseNotes(payload));
      status.textContent = committed || 'Notes refreshed.';
    } catch (error) {
      if (!signal.aborted) status.textContent = committed + (error instanceof Error ? error.message : String(error));
    } finally {
      if (active === request) {
        active = null;
        updateControls();
      }
    }
  }

  function reset(message: string): void {
    active?.abort();
    active = null;
    scope = null;
    input.value = '';
    render([]);
    status.textContent = message;
    updateControls();
  }

  shell.addEventListener('nimi:state-change', updateControls);
  shell.addEventListener('nimi:revoked', () => reset('Access revoked. Reconnect through Nimi Center.'));
  shell.addEventListener('nimi:scope-change', ({ detail }) => {
    reset('Connect through Nimi Center to access PC notes.');
    scope = detail.scope;
    if (scope) void sync();
  });
  refresh.addEventListener('click', () => void sync());
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text) void sync({ method: 'POST', text });
  });
  updateControls();
  await sync();
}

if (typeof document !== 'undefined') {
  void waitForNimiShell().then(shell => mountTunnelNotes(document, shell));
}
