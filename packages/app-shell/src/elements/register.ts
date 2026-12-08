import { NimiModelPillCustomElement } from './nimi-model-pill.js';
import { NimiShellCustomElement } from './nimi-shell.js';
import { NimiStatusPillCustomElement } from './nimi-status-pill.js';

const DOUBLE_LOAD_GUARD_SYMBOL = Symbol.for('@nimiplatform/app-shell/runtime-loaded');

interface RegistrationResult {
  readonly registered: boolean;
  readonly duplicateLoad: boolean;
}

export function registerNimiShellElements(): RegistrationResult {
  if (typeof customElements === 'undefined') {
    return { registered: false, duplicateLoad: false };
  }

  const g = globalThis as Record<symbol, unknown>;
  const existingShellCtor = customElements.get('nimi-shell');
  if (existingShellCtor && existingShellCtor !== NimiShellCustomElement) {
    console.error(
      '[nimi-app-shell] Illegal duplicate shell runtime load detected: <nimi-shell> is already registered by another bundle instance.',
    );
    return { registered: false, duplicateLoad: true };
  }

  if (g[DOUBLE_LOAD_GUARD_SYMBOL] && g[DOUBLE_LOAD_GUARD_SYMBOL] !== NimiShellCustomElement) {
    console.error(
      '[nimi-app-shell] Illegal duplicate shell runtime load detected across module instances.',
    );
    return { registered: false, duplicateLoad: true };
  }

  g[DOUBLE_LOAD_GUARD_SYMBOL] = NimiShellCustomElement;

  let registered = false;
  if (!customElements.get('nimi-shell')) {
    customElements.define('nimi-shell', NimiShellCustomElement);
    registered = true;
  }
  if (!customElements.get('nimi-status-pill')) {
    customElements.define('nimi-status-pill', NimiStatusPillCustomElement);
    registered = true;
  }
  if (!customElements.get('nimi-model-pill')) {
    customElements.define('nimi-model-pill', NimiModelPillCustomElement);
    registered = true;
  }
  return { registered, duplicateLoad: false };
}

export function ensureNimiShellMounted(doc: Document = document): NimiShellCustomElement | null {
  registerNimiShellElements();
  if (!doc || !doc.body) return null;
  const existing = doc.querySelector('nimi-shell') as NimiShellCustomElement | null;
  if (existing) return existing;
  const element = doc.createElement('nimi-shell') as NimiShellCustomElement;
  doc.body.appendChild(element);
  return element;
}
