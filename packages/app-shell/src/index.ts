import type {
  NimiAiSlotAllowedRoute,
  NimiAppIdentity,
  NimiAppScope,
  NimiAppSession,
  NimiAppSessionIssue,
  NimiAppSessionSnapshot,
  NimiAppWebView,
  NimiDeclaredAiSlot,
  NimiModelPillElement,
  NimiRemoteAppConfig,
  NimiShellAccessMode,
  NimiShellBootstrap,
  NimiShellCarrier,
  NimiShellConnectStage,
  NimiShellElement,
  NimiShellEventMap,
  NimiShellEvents,
  NimiShellLocale,
  NimiShellRemoteAccessConfig,
  NimiShellResolvedTone,
  NimiShellSlotSource,
  NimiShellSlotState,
  NimiShellSurfaceTone,
  NimiShellTunnelState,
  NimiShellTunnelStatus,
  NimiShellTunnelTransport,
  NimiShellTunnelWebSocketChannel,
  NimiShellTunnelWebSocketConnectOptions,
  NimiCenterTarget,
  NimiStatusPillElement,
  NimiStatusPillVariant,
  NimiTunnelRouteRule,
} from './core/types.js';

export type {
  NimiAiSlotAllowedRoute,
  NimiAppIdentity,
  NimiAppScope,
  NimiAppSession,
  NimiAppSessionIssue,
  NimiAppSessionSnapshot,
  NimiAppWebView,
  NimiDeclaredAiSlot,
  NimiModelPillElement,
  NimiRemoteAppConfig,
  NimiShellAccessMode,
  NimiShellBootstrap,
  NimiShellCarrier,
  NimiShellConnectStage,
  NimiShellElement,
  NimiShellEventMap,
  NimiShellEvents,
  NimiShellLocale,
  NimiShellRemoteAccessConfig,
  NimiShellResolvedTone,
  NimiShellSlotSource,
  NimiShellSlotState,
  NimiShellSurfaceTone,
  NimiShellTunnelState,
  NimiShellTunnelStatus,
  NimiShellTunnelTransport,
  NimiShellTunnelWebSocketChannel,
  NimiShellTunnelWebSocketConnectOptions,
  NimiCenterTarget,
  NimiStatusPillElement,
  NimiStatusPillVariant,
  NimiTunnelRouteRule,
};

export interface WaitForNimiShellOptions {
  readonly root?: ParentNode;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export function getNimiShell(root?: ParentNode): NimiShellElement | null {
  const target = root ?? (typeof document !== 'undefined' ? document : null);
  return target ? (target.querySelector('nimi-shell') as NimiShellElement | null) : null;
}

export function waitForNimiShell(options: WaitForNimiShellOptions = {}): Promise<NimiShellElement> {
  const { root, timeoutMs = 15_000, signal } = options;
  const aborted = () => signal?.reason ?? new DOMException('Aborted', 'AbortError');
  if (signal?.aborted) return Promise.reject(aborted());
  const existing = getNimiShell(root);
  if (existing?.ready) return Promise.resolve(existing);
  if (typeof document === 'undefined') return Promise.reject(new Error('DOM unavailable'));

  const scope = root ?? document;
  const host = scope === document ? document.documentElement : (scope as Node);
  return new Promise<NimiShellElement>((resolve, reject) => {
    let settled = false;
    let mo: MutationObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (fn: () => void) => {
      if (settled) return;
      settled = true;
      mo?.disconnect();
      host.removeEventListener('nimi:ready', check);
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => end(() => reject(aborted()));
    const check = () => {
      const el = getNimiShell(scope);
      if (el?.ready) end(() => resolve(el));
    };
    host.addEventListener('nimi:ready', check);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => end(() => reject(new Error('Shell timeout'))), timeoutMs);
    }
    if (typeof MutationObserver === 'function' && host) {
      mo = new MutationObserver(check);
      mo.observe(host, { childList: true, subtree: true });
    }
    check();
  });
}

export interface NimiShellIntrinsicProps {
  'app-id'?: string;
  'access-mode'?: NimiShellAccessMode;
  'surface-tone'?: NimiShellSurfaceTone;
  'hide-handle'?: boolean;
  'hide-models'?: boolean;
  'hide-agents'?: boolean;
  id?: string;
  class?: string;
  className?: string;
}

export interface NimiStatusPillIntrinsicProps {
  variant?: NimiStatusPillVariant;
  id?: string;
  class?: string;
  className?: string;
}

export interface NimiModelPillIntrinsicProps {
  'slot-id': string;
  id?: string;
  class?: string;
  className?: string;
}

declare global {
  // Build-time manifest bootstrap projected by @nimiplatform/app-tools/vite.
  // eslint-disable-next-line no-var
  var __NIMI_APP_SHELL_BOOTSTRAP__: NimiShellBootstrap | undefined;

  interface HTMLElementTagNameMap {
    'nimi-shell': NimiShellElement;
    'nimi-status-pill': NimiStatusPillElement;
    'nimi-model-pill': NimiModelPillElement;
  }

  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      'nimi-shell': NimiShellIntrinsicProps;
      'nimi-status-pill': NimiStatusPillIntrinsicProps;
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}
