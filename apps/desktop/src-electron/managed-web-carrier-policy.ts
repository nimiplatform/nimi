import { isIP } from 'node:net';
import type { Session, WebContents } from 'electron';

export function installManagedWebPermissionPolicy(
  session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>,
  trustedOrigin: string,
  authorizeCapture: (contents: WebContents, types: readonly ('audio' | 'video')[]) => Promise<boolean>,
  hasCaptureConsent: (contents: WebContents, type: 'audio' | 'video') => boolean,
): void {
  const trusted = (url: string): boolean => {
    if (!URL.canParse(url)) return false;
    const parsed = new URL(url);
    return (parsed.origin === 'null' ? `${parsed.protocol}//${parsed.host}` : parsed.origin) === trustedOrigin;
  };
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (!trusted(details.requestingUrl)) return callback(false);
    if (permission !== 'media') return callback(permission === 'clipboard-sanitized-write');
    const types = 'mediaTypes' in details && details.mediaTypes;
    if (!contents || !details.isMainFrame || !types || !types.length ||
      !types.every(type => type === 'audio' || type === 'video')) return callback(false);
    void authorizeCapture(contents, types).then(
      granted => callback(granted && !contents.isDestroyed() && trusted(contents.getURL())),
      () => callback(false),
    );
  });
  session.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (!trusted(origin)) return false;
    if (permission !== 'media') return permission === 'clipboard-sanitized-write';
    return Boolean(contents && details.isMainFrame && (details.mediaType === 'audio' || details.mediaType === 'video')
      && trusted(contents.getURL()) && hasCaptureConsent(contents, details.mediaType));
  });
}

export type ManagedCaptureDevice = 'microphone' | 'camera';

export function createManagedCaptureConsent<Window extends object>(input: {
  osAllows(device: ManagedCaptureDevice): Promise<boolean>;
  confirm(window: Window, device: ManagedCaptureDevice): Promise<boolean>;
}) {
  const decisions = new WeakMap<Window, Map<ManagedCaptureDevice, boolean>>();
  const pending = new WeakMap<Window, Promise<boolean>>();
  const request = (window: Window, devices: readonly ManagedCaptureDevice[], isCurrent: () => boolean): Promise<boolean> => {
    const result = (pending.get(window) ?? Promise.resolve(true)).catch(() => false).then(async () => {
      let grants = decisions.get(window);
      if (!grants) {
        grants = new Map();
        decisions.set(window, grants);
      }
      for (const device of devices) {
        if (!isCurrent() || !await input.osAllows(device) || !isCurrent()) return false;
        let granted = grants.get(device);
        if (granted === undefined) {
          granted = await input.confirm(window, device);
          if (!isCurrent()) return false;
          grants.set(device, granted);
        }
        if (!granted || !await input.osAllows(device) || !isCurrent()) return false;
      }
      return true;
    });
    pending.set(window, result);
    return result;
  };
  return {
    request,
    granted: (window: Window, device: ManagedCaptureDevice) => decisions.get(window)?.get(device) === true,
  };
}

// @nimi-authority: definition.nimi.platform.app-ecosystem.managed-web-desktop-carrier
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-034a

const MAX_EXTERNAL_URL_BYTES = 2048;
const RESERVED_EXTERNAL_HOST_SUFFIXES = Object.freeze([
  'localhost',
  'local',
  'internal',
  'home.arpa',
  'invalid',
  'test',
]);

export const ALLOWED_EXTERNAL_OPEN_DISPOSITIONS = Object.freeze([
  'foreground-tab',
  'new-window',
  'background-tab',
] as const);

export type AllowedExternalOpenDisposition = typeof ALLOWED_EXTERNAL_OPEN_DISPOSITIONS[number];

/**
 * Validates an HTTPS initial URL for OS browser handoff from the managed-web
 * carrier. Rejects non-HTTPS schemes, credentials, control characters,
 * oversized URLs, all raw IPv4/IPv6 literals, single-label hosts, and reserved
 * local/test domain suffixes.
 */
export function parseManagedWebExternalUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.trim() !== raw) {
    return undefined;
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_EXTERNAL_URL_BYTES) {
    return undefined;
  }
  for (const character of raw) {
    const unit = character.charCodeAt(0);
    if (unit <= 0x1f || unit === 0x7f) {
      return undefined;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return undefined;
  }
  if (Buffer.byteLength(parsed.href, 'utf8') > MAX_EXTERNAL_URL_BYTES) {
    return undefined;
  }
  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) {
    return undefined;
  }
  const unbracketed = rawHost.startsWith('[') && rawHost.endsWith(']')
    ? rawHost.slice(1, -1)
    : rawHost;
  if (isIP(unbracketed) !== 0) {
    return undefined;
  }
  const host = rawHost.endsWith('.') ? rawHost.slice(0, -1) : rawHost;
  if (
    !host
    || isIP(host) !== 0
    || host.startsWith('.')
    || host.endsWith('.')
    || host.includes('..')
    || !host.includes('.')
  ) {
    return undefined;
  }
  if (RESERVED_EXTERNAL_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
    return undefined;
  }
  return parsed.href;
}

export type RollingWindowRateLimiter = {
  tryAcquire(): boolean;
};

export function createRollingWindowRateLimiter(options?: {
  readonly maxEvents?: number;
  readonly windowMs?: number;
  readonly minIntervalMs?: number;
  readonly now?: () => number;
}): RollingWindowRateLimiter {
  const maxEvents = options?.maxEvents ?? 3;
  const windowMs = options?.windowMs ?? 10_000;
  const minIntervalMs = options?.minIntervalMs ?? 500;
  const now = options?.now ?? Date.now;
  let timestamps: number[] = [];

  return {
    tryAcquire(): boolean {
      const ts = now();
      timestamps = timestamps.filter((entry) => ts - entry < windowMs && entry <= ts);
      if (timestamps.length >= maxEvents) {
        return false;
      }
      const last = timestamps[timestamps.length - 1];
      if (last !== undefined && ts - last < minIntervalMs) {
        return false;
      }
      timestamps.push(ts);
      return true;
    },
  };
}

export function evaluateManagedWebExternalOpenRequest(input: {
  readonly url: unknown;
  readonly disposition: unknown;
  readonly hasPostBody: boolean;
  readonly windowDestroyed: boolean;
  readonly windowVisible: boolean;
  readonly windowFocused: boolean;
  readonly rateLimiter: RollingWindowRateLimiter;
}): string | undefined {
  if (input.windowDestroyed || !input.windowVisible || !input.windowFocused || input.hasPostBody) {
    return undefined;
  }
  if (
    typeof input.disposition !== 'string'
    || !(ALLOWED_EXTERNAL_OPEN_DISPOSITIONS as readonly string[]).includes(input.disposition)
  ) {
    return undefined;
  }
  const safeUrl = parseManagedWebExternalUrl(input.url);
  if (!safeUrl) {
    return undefined;
  }
  if (!input.rateLimiter.tryAcquire()) {
    return undefined;
  }
  return safeUrl;
}

/** At most one native confirmation per window. Its answer belongs to that window's lifetime. */
export function createManagedWebExternalOpener(input: {
  readonly signal: AbortSignal;
  readonly confirm: (url: string) => Promise<boolean>;
  readonly open: (url: string) => Promise<void>;
}) {
  let pending = false;
  return async (request: Parameters<typeof evaluateManagedWebExternalOpenRequest>[0]): Promise<void> => {
    if (pending || input.signal.aborted) return;
    const url = evaluateManagedWebExternalOpenRequest(request);
    if (!url) return;
    pending = true;
    try {
      if (await input.confirm(url) && !input.signal.aborted) {
        await input.open(url);
      }
    } finally {
      pending = false;
    }
  };
}

export type ManagedWebUnloadDialogCopy = {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly buttons: readonly [string, string];
  readonly defaultId: 0;
  readonly cancelId: 0;
  readonly noLink: true;
};

export function buildManagedWebUnloadDialogCopy(
  displayName: string,
  locale: string,
): ManagedWebUnloadDialogCopy {
  const chinese = locale.toLowerCase().startsWith('zh');
  return {
    title: displayName,
    message: chinese ? '要放弃未保存的修改并离开吗？' : 'Discard unsaved changes and leave?',
    detail: chinese
      ? '当前窗口有未保存的修改或正在进行的操作。选择“取消”可返回保存，选择“放弃并离开”将关闭窗口并丢弃未保存的改动。'
      : 'This window has unsaved changes or work in progress. Cancel to return and save, or discard unsaved edits and leave.',
    buttons: chinese ? ['取消', '放弃并离开'] : ['Cancel', 'Discard and leave'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

export type ManagedWebLifecycleControllerDeps<Win extends object> = {
  readonly platform: NodeJS.Platform;
  readonly now?: () => number;
  readonly cancelCooldownMs?: number;
  readonly getWindows: () => readonly Win[];
  readonly isWindowDestroyed: (win: Win) => boolean;
  readonly closeWindow: (win: Win) => void;
  readonly destroyWindow: (win: Win) => void;
  readonly createWindow: (onConstructed: () => void) => Promise<void>;
  readonly confirmUnload: (win: Win, signal: AbortSignal) => Promise<boolean>;
  readonly quitApp: () => void;
  readonly unregisterBridge: () => void;
  readonly disposeChromeHost: () => void;
  readonly onResetError?: (error: unknown) => void;
};

export type ManagedWebLifecycleController<Win extends object> = {
  markWindowCreated(): void;
  markWindowClose(win: Win): void;
  markWindowClosed(win: Win): void;
  handleRendererGone(win: Win): void;
  markBeforeQuit(): void;
  markWillQuit(): void;
  handleSigterm(): void;
  handleWillPreventUnload(win: Win, preventDefault: () => void): void;
  handleSessionInvalidated(): void;
  shouldQuitOnWindowAllClosed(): boolean;
  shouldCreateOnActivate(): boolean;
  isQuitting(): boolean;
};

type ActiveDialogEntry = {
  readonly abort: AbortController;
  readonly token: symbol;
  quitIntent: boolean;
};

export function createManagedWebLifecycleController<Win extends object>(
  deps: ManagedWebLifecycleControllerDeps<Win>,
): ManagedWebLifecycleController<Win> {
  const now = deps.now ?? Date.now;
  const cancelCooldownMs = deps.cancelCooldownMs ?? 300;
  const closingWindows = new WeakSet<Win>();
  const bypassUnloadWindows = new WeakSet<Win>();
  const activeDialogs = new Map<Win, ActiveDialogEntry>();

  let quitting = false;
  let forceQuitting = false;
  let pendingQuitIntent = false;
  let resettingRenderer = false;
  let scopeResetInFlight = false;
  let pendingSessionReset = false;
  let lastCancelAt = Number.NEGATIVE_INFINITY;

  const abortDialogFor = (win: Win): void => {
    const entry = activeDialogs.get(win);
    if (!entry) return;
    activeDialogs.delete(win);
    entry.abort.abort();
  };

  const abortAllDialogs = (): void => {
    for (const [win, entry] of [...activeDialogs.entries()]) {
      activeDialogs.delete(win);
      entry.abort.abort();
    }
  };

  const destroyAllLiveWindows = (): void => {
    for (const win of [...deps.getWindows()]) {
      closingWindows.delete(win);
      abortDialogFor(win);
      if (!deps.isWindowDestroyed(win)) {
        deps.destroyWindow(win);
      }
    }
  };

  const runResetCycle = (): void => {
    if (quitting || forceQuitting) {
      return;
    }
    scopeResetInFlight = true;
    resettingRenderer = true;
    let clearedResetting = false;
    const clearResetting = (): void => {
      if (!clearedResetting) {
        clearedResetting = true;
        resettingRenderer = false;
      }
    };
    try {
      destroyAllLiveWindows();
    } catch (error) {
      clearResetting();
      scopeResetInFlight = false;
      deps.onResetError?.(error);
      return;
    }
    void deps.createWindow(clearResetting)
      .catch((error) => {
        deps.onResetError?.(error);
      })
      .finally(() => {
        clearResetting();
        scopeResetInFlight = false;
        if (pendingSessionReset && !quitting && !forceQuitting) {
          pendingSessionReset = false;
          runResetCycle();
        }
      });
  };

  return {
    markWindowCreated(): void {
      pendingQuitIntent = false;
    },

    markWindowClose(win: Win): void {
      if (quitting || forceQuitting) return;
      closingWindows.add(win);
    },

    markWindowClosed(win: Win): void {
      closingWindows.delete(win);
      bypassUnloadWindows.delete(win);
      abortDialogFor(win);
    },

    handleRendererGone(win: Win): void {
      if (quitting || forceQuitting || resettingRenderer || deps.isWindowDestroyed(win)) return;
      // Cooperative focus on macOS can succeed without reopening a dead
      // renderer. Release an empty crashed carrier so Home can launch it again.
      const last = deps.getWindows().every(other => other === win || deps.isWindowDestroyed(other));
      deps.destroyWindow(win);
      if (deps.platform === 'darwin' && last && !quitting && !forceQuitting) deps.quitApp();
    },

    markBeforeQuit(): void {
      if (quitting || forceQuitting) return;
      if (activeDialogs.size > 0) {
        for (const entry of activeDialogs.values()) {
          entry.quitIntent = true;
        }
        pendingQuitIntent = false;
        return;
      }
      pendingQuitIntent = true;
    },

    markWillQuit(): void {
      if (quitting) return;
      quitting = true;
      pendingQuitIntent = false;
      pendingSessionReset = false;
      abortAllDialogs();
      deps.unregisterBridge();
      deps.disposeChromeHost();
    },

    handleSigterm(): void {
      if (forceQuitting) return;
      forceQuitting = true;
      pendingQuitIntent = false;
      pendingSessionReset = false;
      abortAllDialogs();
      destroyAllLiveWindows();
      deps.quitApp();
    },

    handleWillPreventUnload(win: Win, preventDefault: () => void): void {
      const hadClose = closingWindows.delete(win);
      if (forceQuitting || quitting || (hadClose && bypassUnloadWindows.delete(win))) {
        pendingQuitIntent = false;
        preventDefault();
        return;
      }
      // Consume intent immediately on every entry so cooldown/duplicate early
      // returns never leak stale close/quit flags onto later reloads.
      const hadQuit = pendingQuitIntent;
      pendingQuitIntent = false;

      const existing = activeDialogs.get(win);
      if (existing) {
        if (hadQuit) {
          existing.quitIntent = true;
        }
        return;
      }
      if (!hadClose && !hadQuit) {
        return;
      }
      if (now() - lastCancelAt < cancelCooldownMs) {
        return;
      }

      const abort = new AbortController();
      const token = Symbol('managed-web-unload');
      const entry: ActiveDialogEntry = { abort, token, quitIntent: hadQuit };
      activeDialogs.set(win, entry);

      void deps.confirmUnload(win, abort.signal)
        .then((discard) => {
          const current = activeDialogs.get(win);
          if (!current || current.token !== token) {
            return;
          }
          const shouldQuit = current.quitIntent || pendingQuitIntent;
          pendingQuitIntent = false;
          activeDialogs.delete(win);
          closingWindows.delete(win);
          if (quitting || forceQuitting || deps.isWindowDestroyed(win)) {
            return;
          }
          if (discard) {
            if (shouldQuit) {
              forceQuitting = true;
              deps.quitApp();
            } else {
              bypassUnloadWindows.add(win);
              deps.closeWindow(win);
            }
          } else {
            lastCancelAt = now();
          }
        })
        .catch(() => {
          const current = activeDialogs.get(win);
          if (current && current.token === token) {
            activeDialogs.delete(win);
            closingWindows.delete(win);
            pendingQuitIntent = false;
          }
        });
    },

    handleSessionInvalidated(): void {
      if (quitting || forceQuitting) {
        return;
      }
      pendingQuitIntent = false;
      if (scopeResetInFlight) {
        // Immediately revoke any in-flight replacement window and coalesce only
        // the next window creation.
        resettingRenderer = true;
        try {
          destroyAllLiveWindows();
        } finally {
          resettingRenderer = false;
        }
        pendingSessionReset = true;
        return;
      }
      if (deps.getWindows().length === 0) {
        return;
      }
      runResetCycle();
    },

    shouldQuitOnWindowAllClosed(): boolean {
      return deps.platform !== 'darwin' && !resettingRenderer;
    },

    shouldCreateOnActivate(): boolean {
      return !quitting && !forceQuitting && !resettingRenderer && !scopeResetInFlight;
    },

    isQuitting(): boolean {
      return quitting || forceQuitting;
    },
  };
}
