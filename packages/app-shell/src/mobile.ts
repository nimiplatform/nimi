import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  completeRuntimeClientLogin,
  prepareRuntimeClientLogin,
  readRuntimeClientSource,
} from '@nimiplatform/sdk/realm/runtime-client';
import { createNimiError } from '@nimiplatform/sdk/types';
import { installNimiShellPreload } from './browser/preload-bridge.js';
import { createNimiAppSession } from './core/app-session.js';
import type { NimiAppSession, NimiRemoteAppConfig } from './core/types.js';
import { ensureNimiShellMounted, registerNimiShellElements } from './elements/register.js';
import {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  requireNimiRuntime,
  waitForNimiShell,
} from './index.js';

// Side-effect registration for `@nimiplatform/app-shell/mobile` consumers
// (Android / `['web', 'mobile']` apps without a `native` carrier).
registerNimiShellElements();

type Source = Awaited<ReturnType<typeof readRuntimeClientSource>>;

interface AndroidAccess {
  verifySource(source: {
    kind: string;
    origin: string;
    redirectUri: string;
    packageName: string;
    certificateSha256: string;
  }): Promise<void>;
  request(input: {
    id: string;
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
  }): Promise<{
    status: number;
    headers: Record<string, string>;
    body: string;
  }>;
  cancelRequest(input: { id: string }): Promise<void>;
}

const access = registerPlugin<AndroidAccess>('NimiAppAccess');

async function lazyConnectRemoteRuntime(
  ...args: Parameters<typeof import('@nimiplatform/sdk/runtime/remote').connectRemoteRuntime>
): ReturnType<typeof import('@nimiplatform/sdk/runtime/remote').connectRemoteRuntime> {
  const { connectRemoteRuntime } = await import('@nimiplatform/sdk/runtime/remote');
  return connectRemoteRuntime(...args);
}

function platformError(error: unknown) {
  const details = error as { code?: string; message?: string };
  return createNimiError({
    message: details?.message || 'Android App access is unavailable.',
    reasonCode: details?.code || 'APP_SHELL_MOBILE_ACCESS_UNAVAILABLE',
    source: 'sdk',
  });
}

// Capacitor's general HTTP implementation installs a global cookie handler.
// This narrow native transport preserves the SDK's no-cookie/no-redirect policy.
const nativeFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, { ...init, credentials: 'omit', redirect: 'error' });
  if (request.signal.aborted) throw request.signal.reason;
  const id = crypto.randomUUID();
  const body = request.method === 'GET' ? undefined : await request.text();
  if (request.signal.aborted) throw request.signal.reason;
  return new Promise<Response>((resolve, reject) => {
    const abort = () => {
      void access.cancelRequest({ id }).catch(() => {});
      reject(request.signal.reason);
    };
    request.signal.addEventListener('abort', abort, { once: true });
    void access
      .request({
        id,
        url: request.url,
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body,
      })
      .then((result) => {
        if (request.signal.aborted) return;
        if (result.status >= 300 && result.status < 400) {
          throw new TypeError('Realm redirects are not permitted.');
        }
        resolve(
          new Response(result.status === 204 ? null : result.body, {
            status: result.status,
            headers: result.headers,
          }),
        );
      })
      .catch((error) => reject(platformError(error)))
      .finally(() => request.signal.removeEventListener('abort', abort));
  });
};

// @nimi-authority: rule.nimi.platform.remote-clients.android-registration
// @nimi-authority: rule.nimi.platform.remote-clients.android-development
// @nimi-authority: rule.nimi.platform.ui-design-system.android-app-session
// @nimi-authority: rule.nimi.platform.ui-design-system.remote-app-session
/** Android 12+ container adapter. Uses the registered App Link or explicitly
 * admitted local-development callback; Web and unsupported native hosts fail. */
export function createMobileNimiAppSession(
  config: Omit<NimiRemoteAppConfig, 'fetch' | 'credentialMode'>,
): NimiAppSession {
  if (
    Capacitor.getPlatform() !== 'android'
    || !['NimiAppAccess', 'App', 'Browser'].every((name) => Capacitor.isPluginAvailable(name))
  ) {
    throw createNimiError({
      message: 'This entry requires the NimiAppAccess, App and Browser Android plugins.',
      reasonCode: 'APP_SHELL_MOBILE_HOST_REQUIRED',
      source: 'sdk',
    });
  }
  const sourceKind = new URL(config.redirectUri).protocol === 'https:' ? 'android-app-link' : 'android-dev-scheme';

  async function verifySource(source: Source) {
    if (
      source.kind !== sourceKind
      || source.role !== 'app'
      || !source.androidPackageName
      || !source.androidCertificateSha256
    ) {
      throw createNimiError({
        message: 'An admitted Android source matching this callback is required.',
        reasonCode: 'APP_SHELL_MOBILE_SOURCE_REQUIRED',
        source: 'sdk',
      });
    }
    try {
      await access.verifySource({
        kind: source.kind,
        origin: source.origin,
        redirectUri: source.redirectUri,
        packageName: source.androidPackageName,
        certificateSha256: source.androidCertificateSha256,
      });
    } catch (error) {
      throw platformError(error);
    }
  }

  const hasTunnel = config.remoteAccess?.mode === 'pc-app-tunnel'
    || Boolean(config.remoteAccess?.routes?.length);
  if (hasTunnel && typeof window !== 'undefined') {
    installNimiShellPreload(window, {
      routes: config.remoteAccess?.routes,
    });
  }

  const session = createNimiAppSession({
    kind: 'remote',
    sourceKind,
    config: {
      ...config,
      credentialMode: undefined,
      fetch: nativeFetch,
      ...(hasTunnel ? { enableTunnel: true } : {}),
    },
    storage: window.sessionStorage,
    callbackUrl: () => '',
    clearCallback() {},
    verifySource,
    async prepare(options, expectedAccountId) {
      await verifySource(await readRuntimeClientSource(options));
      return prepareRuntimeClientLogin(options, expectedAccountId);
    },
    complete: completeRuntimeClientLogin,
    connect: lazyConnectRemoteRuntime,
    async navigate(url) {
      try {
        await Browser.open({ url });
      } catch (error) {
        throw platformError(error);
      }
    },
  });

  let disposed = false;
  let reconnectOnResume = false;
  const callback = async (url: string) => {
    if (!disposed && (await session.acceptCallback(url))) await Browser.close();
  };
  const links = App.addListener('appUrlOpen', (event) => {
    void callback(event.url);
  });
  const lifecycle = App.addListener('appStateChange', (event) => {
    if (disposed) return;
    if (!event.isActive) {
      const state = session.getSnapshot();
      reconnectOnResume = state.runtime.status === 'connected' || state.runtime.status === 'connecting';
      if (reconnectOnResume) session.disconnectRuntime();
    } else {
      const reconnect = reconnectOnResume;
      reconnectOnResume = false;
      void session.recheck().then(async () => {
        if (!disposed && reconnect) await session.connectRuntime();
      });
    }
  });
  let started: Promise<void> | undefined;
  return Object.freeze({
    ...session,
    start: () =>
      (started ??= (async () => {
        await Promise.all([links, lifecycle]);
        if (disposed) return;
        await session.start();
        const launch = await App.getLaunchUrl();
        if (launch?.url) await callback(launch.url);
      })()),
    dispose() {
      disposed = true;
      session.dispose();
      void links.then((handle) => handle.remove());
      void lifecycle.then((handle) => handle.remove());
    },
  });
}

export {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  ensureNimiShellMounted,
  getNimiShell,
  installNimiShellPreload,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  registerNimiShellElements,
  requireNimiRuntime,
  waitForNimiShell,
};
export type * from './index.js';
