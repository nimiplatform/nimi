import { waitForNimiShell } from '@nimiplatform/app-shell';

const formEl = document.getElementById('prompt-form') as HTMLFormElement | null;
const inputEl = document.getElementById('prompt-input') as HTMLInputElement | null;
const outputEl = document.getElementById('app-output');

async function main(): Promise<void> {
  const sendButton = formEl?.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!formEl || !inputEl || !outputEl || !sendButton) return;
  const shell = await waitForNimiShell();
  const updateComposer = () => {
    const slot = shell.getSlotState('main');
    const configured = slot && slot.source !== 'unset';
    sendButton.disabled = !!shell.scope && !shell.scope.features.modelSettings;
    sendButton.textContent = configured && shell.scope ? 'Send' : 'Set up';
  };
  shell.addEventListener('nimi:scope-change', updateComposer);
  shell.addEventListener('nimi:slot-change', (event) => {
    if (event.detail.slotId === 'main') updateComposer();
  });
  shell.addEventListener('nimi:revoked', () => {
    inputEl.value = '';
    outputEl.textContent = '';
  });
  updateComposer();

  formEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const prompt = inputEl.value.trim();
    const scope = shell.scope;
    if (sendButton.disabled) return;
    if (!scope || shell.getSlotState('main')?.source === 'unset') {
      shell.openCenter({ section: 'models', slotId: 'main' });
      return;
    }
    if (!prompt) return;
    outputEl.textContent = '';
    try {
      const stream = await scope.client.ai.text.streamTurn({
        messages: [{ role: 'user', text: prompt }],
      });
      for await (const item of stream) {
        if (scope.signal.aborted) return;
        if (item.type === 'delta') {
          outputEl.textContent += item.text;
        } else if (item.type === 'failed') {
          throw new Error(item.actionHint || item.reasonCode || 'Generation failed.');
        }
      }
    } catch (error) {
      if (scope.signal.aborted) return;
      outputEl.textContent = error instanceof Error ? error.message : String(error);
    }
  });
}

void main();
