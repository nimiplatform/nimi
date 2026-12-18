import {
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  waitForNimiShell,
} from '@nimiplatform/app-shell';

const formEl = document.getElementById('prompt-form') as HTMLFormElement | null;
const inputEl = document.getElementById('prompt-input') as HTMLInputElement | null;
const outputEl = document.getElementById('app-output');

async function main(): Promise<void> {
  const sendButton = formEl?.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!formEl || !inputEl || !outputEl || !sendButton) return;
  const shell = await waitForNimiShell();

  shell.addEventListener('nimi:scope-change', ({ detail }) => {
    if (detail.reason === 'signed-out' || detail.reason === 'revoked') {
      inputEl.value = '';
      outputEl.textContent = '';
    }
  });

  formEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sendButton.disabled) return;
    const prompt = inputEl.value.trim();
    if (!prompt) return;

    const gate = await requireNimiRuntime({
      feature: 'Send prompt',
      action: 'ai',
      slotId: 'main',
    });
    if (!gate.ok) {
      if (isNimiConnectionRequiredResult(gate)) return;
      return;
    }

    const { scope } = gate;
    sendButton.disabled = true;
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
    } finally {
      sendButton.disabled = false;
    }
  });
}

void main();
