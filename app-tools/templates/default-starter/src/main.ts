import { waitForNimiShell, type NimiAppScope } from '@nimiplatform/app-shell';

const statusEl = document.getElementById('app-status');
const formEl = document.getElementById('prompt-form') as HTMLFormElement | null;
const inputEl = document.getElementById('prompt-input') as HTMLInputElement | null;
const outputEl = document.getElementById('app-output');

let activeScope: NimiAppScope | null = null;

function setStatus(message: string): void {
  if (statusEl) statusEl.textContent = message;
}

async function main(): Promise<void> {
  const shell = await waitForNimiShell();
  activeScope = shell.scope;
  setStatus(activeScope ? 'Ready' : 'Sign in and connect your Nimi Runtime');

  shell.addEventListener('nimi:scope-change', (event) => {
    activeScope = event.detail.scope;
    setStatus(activeScope ? 'Ready' : 'Disconnected');
  });

  shell.addEventListener('nimi:slot-change', (event) => {
    if (event.detail.slotId === 'main') {
      const model = event.detail.slot.modelName || 'Not configured';
      setStatus(`Main model: ${model}`);
    }
  });

  formEl?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const prompt = inputEl?.value.trim() ?? '';
    if (!prompt || !outputEl) return;
    if (!activeScope || activeScope.signal.aborted) {
      outputEl.textContent = 'Connect to Nimi Runtime first.';
      return;
    }
    outputEl.textContent = '';
    try {
      const stream = await activeScope.client.ai.text.streamTurn({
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
