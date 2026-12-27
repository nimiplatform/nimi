import type {
  NimiAiSlotAllowedRoute,
  NimiAppIdentity,
  NimiAppScope,
  NimiAppSession,
  NimiAppSessionIssue,
  NimiAppSessionSnapshot,
  NimiAppView,
  NimiAppWebView,
  NimiCenterPrompt,
  NimiCenterTarget,
  NimiConnectionRequiredReasonCode,
  NimiDeclaredAiSlot,
  NimiModelPillElement,
  NimiRemoteAppConfig,
  NimiRequireRuntimeAction,
  NimiRequireRuntimeBlockedResult,
  NimiRequireRuntimeOptions,
  NimiRequireRuntimeReadyResult,
  NimiRequireRuntimeReason,
  NimiRequireRuntimeResult,
  NimiScopeChangeReason,
  NimiShellAccessMode,
  NimiShellBootstrap,
  NimiShellBootstrapHighlight,
  NimiShellCarrier,
  NimiShellConnectStage,
  NimiShellElement,
  NimiShellEventMap,
  NimiShellEvents,
  NimiShellLocale,
  NimiShellRemoteAccessConfig,
  NimiShellRequireRuntimeOptions,
  NimiShellResolvedTone,
  NimiShellSlotSource,
  NimiShellSlotState,
  NimiShellSurfaceTone,
  NimiShellTunnelState,
  NimiShellTunnelStatus,
  NimiShellTunnelTransport,
  NimiShellTunnelWebSocketChannel,
  NimiShellTunnelWebSocketConnectOptions,
  NimiTunnelRouteRule,
} from './core/types.js';

// Session consumers own their UI. Only the runtime and mobile entries register elements.
export { createNimiAppSession } from './core/app-session.js';
export type { NimiDesktopAppPlatform, NimiRemoteAppPlatform } from './core/app-session.js';
export { createWebNimiAppSession } from './core/web.js';

export type {
  NimiAiSlotAllowedRoute,
  NimiAppIdentity,
  NimiAppScope,
  NimiAppSession,
  NimiAppSessionIssue,
  NimiAppSessionSnapshot,
  NimiAppView,
  NimiAppWebView,
  NimiCenterPrompt,
  NimiCenterTarget,
  NimiConnectionRequiredReasonCode,
  NimiDeclaredAiSlot,
  NimiModelPillElement,
  NimiRemoteAppConfig,
  NimiRequireRuntimeAction,
  NimiRequireRuntimeBlockedResult,
  NimiRequireRuntimeOptions,
  NimiRequireRuntimeReadyResult,
  NimiRequireRuntimeReason,
  NimiRequireRuntimeResult,
  NimiScopeChangeReason,
  NimiShellAccessMode,
  NimiShellBootstrap,
  NimiShellBootstrapHighlight,
  NimiShellCarrier,
  NimiShellConnectStage,
  NimiShellElement,
  NimiShellEventMap,
  NimiShellEvents,
  NimiShellLocale,
  NimiShellRemoteAccessConfig,
  NimiShellRequireRuntimeOptions,
  NimiShellResolvedTone,
  NimiShellSlotSource,
  NimiShellSlotState,
  NimiShellSurfaceTone,
  NimiShellTunnelState,
  NimiShellTunnelStatus,
  NimiShellTunnelTransport,
  NimiShellTunnelWebSocketChannel,
  NimiShellTunnelWebSocketConnectOptions,
  NimiTunnelRouteRule,
};

export const NIMI_CONNECTION_REQUIRED_REASON_CODE = 'NIMI_CONNECTION_REQUIRED' as const;

export function isNimiConnectionRequiredResult(
  value: unknown,
): value is NimiRequireRuntimeBlockedResult {
  return Boolean(
    value
      && typeof value === 'object'
      && (value as { ok?: unknown }).ok === false
      && (value as { reasonCode?: unknown }).reasonCode === NIMI_CONNECTION_REQUIRED_REASON_CODE,
  );
}

export function isNimiSlotReady(slot: NimiShellSlotState | null | undefined): boolean {
  return slot?.ready === true;
}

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

export async function requireNimiRuntime(
  options: NimiRequireRuntimeOptions = {},
): Promise<NimiRequireRuntimeResult> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
  const slotId = options.slotId?.trim() || undefined;
  const unavailable = (reason: 'shell-unavailable' | 'disconnected' = 'shell-unavailable'): NimiRequireRuntimeBlockedResult => ({
    ok: false,
    reason,
    reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
    prompted: false,
    ...(slotId ? { slotId } : {}),
  });
  let shell = getNimiShell(options.root);
  if (!shell?.ready) {
    try {
      shell = await waitForNimiShell({
        root: options.root,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      return unavailable();
    }
  }
  const initialScope = shell.scope;
  if (slotId && initialScope?.features.modelSettings && !isNimiSlotReady(shell.getSlotState(slotId))) {
    await shell.refreshSlot(slotId, options.signal);
    if (initialScope.signal.aborted || shell.scope !== initialScope) {
      return unavailable('disconnected');
    }
  }
  return shell.requireRuntime(options);
}

export interface NimiShellIntrinsicProps {
  'app-id'?: string;
  'access-mode'?: NimiShellAccessMode;
  'surface-tone'?: NimiShellSurfaceTone;
  'hide-handle'?: boolean;
  'handle-section'?: 'account';
  'hide-models'?: boolean;
  'hide-agents'?: boolean;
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
    'nimi-model-pill': NimiModelPillElement;
  }

  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      'nimi-shell': NimiShellIntrinsicProps;
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}
