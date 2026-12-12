import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  getNimiShell,
  type NimiAppSession,
  type NimiAppSessionSnapshot,
  type NimiShellBootstrap,
  type NimiShellElement,
  type NimiShellLocale,
} from '@nimiplatform/app-shell';

export function useNimiAppSessionSnapshot(session: NimiAppSession): NimiAppSessionSnapshot {
  return useSyncExternalStore(
    (onStoreChange) => session.subscribe(onStoreChange),
    () => session.getSnapshot(),
    () => session.getSnapshot(),
  );
}

function readCurrentShellLocale(fallback: NimiShellLocale): NimiShellLocale {
  const shellLocale = getNimiShell()?.locale;
  if (shellLocale === 'zh' || shellLocale === 'en') return shellLocale;
  if (typeof document !== 'undefined') {
    const htmlLang = document.documentElement?.getAttribute('lang')?.trim().toLowerCase();
    if (htmlLang?.startsWith('en')) return 'en';
    if (htmlLang?.startsWith('zh')) return 'zh';
  }
  return fallback;
}

export function useNimiShellLocale(fallback: NimiShellLocale = 'zh'): NimiShellLocale {
  const [locale, setLocale] = useState<NimiShellLocale>(() => readCurrentShellLocale(fallback));

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const sync = () => setLocale(readCurrentShellLocale(fallback));
    sync();
    document.addEventListener('nimi:ready', sync);
    document.addEventListener('nimi:state-change', sync);
    const html = document.documentElement;
    const observer = typeof MutationObserver === 'function' && html
      ? new MutationObserver(sync)
      : null;
    observer?.observe(html, { attributes: true, attributeFilter: ['lang'] });
    return () => {
      document.removeEventListener('nimi:ready', sync);
      document.removeEventListener('nimi:state-change', sync);
      observer?.disconnect();
    };
  }, [fallback]);

  return locale;
}

/**
 * Mounts `<nimi-shell>` as a direct child of `document.body` (matching Hosted
 * Web's `shell.js` topology) so sibling Light DOM inert/aria-hidden isolation
 * covers both `#root` and `#zhiyu-production-overlays`.
 */
export function mountBodyNimiShell(
  session: NimiAppSession,
  bootstrap?: NimiShellBootstrap,
  options?: { readonly doc?: Document },
): () => void {
  const doc = options?.doc ?? document;
  if (!doc.body) {
    throw new Error('Cannot mount <nimi-shell> before document.body exists.');
  }

  let createdBootstrapScript: HTMLScriptElement | null = null;
  if (!doc.getElementById('nimi-shell-bootstrap')) {
    const merged: NimiShellBootstrap = {
      appId: 'nimi.zhiyu',
      surfaceTone: 'auto',
      accessMode: 'auth-required',
      aiSlots: [],
      remoteAccess: { mode: 'direct' },
      ...bootstrap,
      ...(session.officialWebBaseUrl && !bootstrap?.officialWebBaseUrl
        ? { officialWebBaseUrl: session.officialWebBaseUrl }
        : {}),
    };
    const script = doc.createElement('script');
    script.id = 'nimi-shell-bootstrap';
    script.type = 'application/json';
    script.textContent = JSON.stringify(merged);
    (doc.head ?? doc.documentElement).appendChild(script);
    createdBootstrapScript = script;
  }

  const existing = doc.querySelector('nimi-shell') as NimiShellElement | null;
  const shell = existing ?? (doc.createElement('nimi-shell') as NimiShellElement);
  // Attach before connecting to document.body so connectedCallback adopts this
  // session directly instead of creating a throwaway auto-session.
  shell.attachSession(session, { autoStart: false });
  if (!existing) {
    doc.body.appendChild(shell);
  }

  return () => {
    if (!existing) {
      shell.remove();
    }
    createdBootstrapScript?.remove();
  };
}
