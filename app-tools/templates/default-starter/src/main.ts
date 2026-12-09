import { waitForNimiShell } from '@nimiplatform/app-shell';

const statusEl = document.getElementById('app-status');
const formEl = document.getElementById('prompt-form') as HTMLFormElement | null;
const inputEl = document.getElementById('prompt-input') as HTMLInputElement | null;
const outputEl = document.getElementById('app-output');

async function main(): Promise<void> {
  const sendButton = formEl?.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!statusEl || !formEl || !inputEl || !outputEl || !sendButton) return;
  const shell = await waitForNimiShell();
  const updateComposer = () => {
    const slot = shell.getSlotState('main');
    const configured = slot && slot.source !== 'unset';
    sendButton.disabled = !shell.scope || !configured;
    if (!shell.scope) {
      statusEl.textContent = 'Sign in and connect your Nimi Runtime.';
    } else if (!configured) {
      statusEl.textContent = 'Open the Nimi menu to apply your account defaults or choose a model.';
    } else {
      statusEl.textContent = `Main model: ${slot.modelName}`;
    }
  };
  shell.addEventListener('nimi:scope-change', updateComposer);
  shell.addEventListener('nimi:slot-change', (event) => {
    if (event.detail.slotId === 'main') updateComposer();
  });
  updateComposer();

  formEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const prompt = inputEl.value.trim();
    const scope = shell.scope;
    if (!prompt || !scope || sendButton.disabled) return;
    outputEl.textContent = '';
    try {
      const stream = await scope.client.ai.text.streamTurn({
        messages: [{ role: 'user', text: prompt }],
      });
      for await (const item of stream) {
        if (item.type === 'delta') {
          outputEl.textContent += item.text;
        } else if (item.type === 'failed') {
          throw new Error(item.actionHint || item.reasonCode || 'Generation failed.');
        }
      }
    } catch (error) {
      outputEl.textContent = error instanceof Error ? error.message : String(error);
    }
  });
}

void main();
