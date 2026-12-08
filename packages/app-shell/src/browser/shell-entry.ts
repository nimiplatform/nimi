import { ensureNimiShellMounted, registerNimiShellElements } from '../elements/register.js';

function initShellEntry(): void {
  try {
    if (typeof window !== 'undefined' && window.self !== window.top) return;
  } catch {
    return;
  }
  registerNimiShellElements();
  if (typeof document === 'undefined') return;
  if (document.body) {
    ensureNimiShellMounted(document);
    return;
  }
  document.addEventListener(
    'DOMContentLoaded',
    () => {
      ensureNimiShellMounted(document);
    },
    { once: true },
  );
}

initShellEntry();
