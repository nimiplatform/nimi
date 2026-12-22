import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNimiError } from '@nimiplatform/sdk/types';
import { restoreRuntimeClientSession } from '@nimiplatform/sdk/realm/runtime-client';
import { connectRemoteRuntime } from '@nimiplatform/sdk/runtime/remote';
import type {
  NimiAppScope,
  NimiRequireRuntimeResult,
  NimiShellConnectStage,
  NimiShellEvents,
  NimiShellRequireRuntimeOptions,
} from '../src/index.js';

vi.mock('@nimiplatform/sdk/realm/runtime-client', async (load) => ({
  ...(await load<typeof import('@nimiplatform/sdk/realm/runtime-client')>()),
  restoreRuntimeClientSession: vi.fn(),
}));
vi.mock('@nimiplatform/sdk/runtime/remote', () => ({ connectRemoteRuntime: vi.fn() }));

// Strict 0.27.0 consumer surface: intentionally omits `revoked` and `view`.
interface OldApp027Snapshot {
  readonly identity: { readonly status: string };
  readonly runtime: { readonly status: string };
  readonly pendingRevocation: boolean;
  readonly webView: Readonly<{ viewKey: string; scope: NimiAppScope | null }> | null;
}

interface OldApp027Shell extends HTMLElement {
  readonly ready: boolean;
  readonly scope: NimiAppScope | null;
  readonly snapshot: OldApp027Snapshot;
  requireRuntime(options?: NimiShellRequireRuntimeOptions): NimiRequireRuntimeResult;
  addEventListener<K extends keyof NimiShellEvents>(
    type: K,
    listener: (ev: NimiShellEvents[K]) => void,
  ): void;
}

const BASE_BOOTSTRAP = {
  appId: 'app.legacy-027.compat',
  displayName: 'Legacy 0.27 App',
  clientId: 'legacy-027-client',
  realmEnvironmentId: 'prod',
  realmBaseUrl: 'https://app.nimi.app',
  officialWebBaseUrl: 'https://nimi.ai',
  redirectUri: 'https://app.nimi.app/',
  credentialMode: 'same-origin-cookie',
  accessMode: 'guest-preview',
} as const;

const restoreMock = vi.mocked(restoreRuntimeClientSession);
const connectMock = vi.mocked(connectRemoteRuntime);

async function waitForAutoStart(shell: OldApp027Shell): Promise<void> {
  await (shell as unknown as { session: { start(): Promise<void> } }).session.start();
}

describe('0.27.0 consumer compatibility against compiled 0.28.0 app-shell bundle', () => {
  beforeEach(() => {
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.lang = 'en';
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    delete (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__;
    sessionStorage.clear();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('serves a 0.27.0-only consumer seamlessly on both Hosted Web and Desktop Managed Web using compiled dist runtime', async () => {
    const distRuntimePath = path.resolve(import.meta.dirname, '../dist/runtime.js');
    const distIndexPath = path.resolve(import.meta.dirname, '../dist/index.js');
    expect(fs.existsSync(distRuntimePath), 'dist/runtime.js must be built before test').toBe(true);
    expect(fs.existsSync(distIndexPath), 'dist/index.js must be built before test').toBe(true);

    const distRuntime = (await import(distRuntimePath)) as typeof import('../src/runtime.js');
    const distIndex = (await import(distIndexPath)) as typeof import('../src/index.js');

    // --- 1. Hosted Web path: host injects bootstrap + compiled shell, which creates its own NimiAppSession ---
    const controller = new AbortController();
    const context = {
      appId: BASE_BOOTSTRAP.appId,
      clientId: BASE_BOOTSTRAP.clientId,
      realmEnvironmentId: BASE_BOOTSTRAP.realmEnvironmentId,
      realmBaseUrl: BASE_BOOTSTRAP.realmBaseUrl,
      officialWebBaseUrl: BASE_BOOTSTRAP.officialWebBaseUrl,
      redirectUri: BASE_BOOTSTRAP.redirectUri,
      displayName: 'Alice',
      accountId: 'alice',
      contextId: 'ctx-alice',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      source: { kind: 'web' as const, role: 'app' as const, sourceRevision: 1 },
      primary: { bindingId: 'pc-1', displayName: 'Studio PC' },
    };
    const read = vi.fn(async () => context);
    const verified = {
      identity: context,
      initialContext: context,
      read,
      signal: controller.signal,
      get active() {
        return !controller.signal.aborted;
      },
      detach: vi.fn(() => controller.abort()),
      end: vi.fn(async () => controller.abort()),
    };
    let onState: ((stage: NimiShellConnectStage) => void) | undefined;
    restoreMock.mockResolvedValueOnce(verified as never);
    connectMock.mockImplementationOnce(async (_session, opts) => {
      onState = opts?.onState as ((stage: NimiShellConnectStage) => void) | undefined;
      return {
        role: 'app',
        sourceRevision: 1,
        closed: false,
        close: vi.fn(),
        primary: { ...context.primary },
        features: { modelSettings: false, localAgents: false, agentManagement: false },
      } as never;
    });

    const bootstrapScript = document.createElement('script');
    bootstrapScript.id = 'nimi-shell-bootstrap';
    bootstrapScript.type = 'application/json';
    bootstrapScript.textContent = JSON.stringify(BASE_BOOTSTRAP);
    document.head.appendChild(bootstrapScript);

    distRuntime.ensureNimiShellMounted(document);
    const hostedShell = (await distIndex.waitForNimiShell({ root: document })) as unknown as OldApp027Shell;

    const hostedEvents: Array<{ type: string; detail: unknown }> = [];
    hostedShell.addEventListener('nimi:scope-change', (e) => hostedEvents.push({ type: 'scope-change', detail: e.detail }));
    hostedShell.addEventListener('nimi:disconnected', (e) => hostedEvents.push({ type: 'disconnected', detail: e.detail }));
    hostedShell.addEventListener('nimi:revoked', (e) => hostedEvents.push({ type: 'revoked', detail: e.detail }));
    hostedShell.addEventListener('nimi:state-change', (e) => {
      const snap = e.detail.snapshot as OldApp027Snapshot;
      hostedEvents.push({
        type: 'state-change',
        detail: {
          runtimeStatus: snap.runtime.status,
          pendingRevocation: snap.pendingRevocation,
          hasWebView: snap.webView !== null,
        },
      });
    });

    await waitForAutoStart(hostedShell);

    // 0.27.0 consumer reads ONLY shell.scope, snapshot.webView, snapshot.pendingRevocation, requireRuntime()
    expect(hostedShell.scope).not.toBeNull();
    expect(hostedShell.snapshot.webView?.scope).toBe(hostedShell.scope);
    expect(hostedShell.snapshot.pendingRevocation).toBe(false);
    const hostedReady = hostedShell.requireRuntime({ silent: true });
    expect(hostedReady).toEqual({ ok: true, scope: hostedShell.scope });
    const retainedViewKey = hostedShell.snapshot.webView!.viewKey;

    // Transient close -> 0.27.0 consumer sees retained webView + nimi:scope-change + nimi:disconnected
    onState?.('closed');
    expect(hostedShell.scope).toBeNull();
    expect(hostedShell.snapshot.webView).toEqual({ viewKey: retainedViewKey, scope: null });
    expect(hostedEvents.some((e) => e.type === 'disconnected')).toBe(true);
    expect(
      hostedEvents.some(
        (e) =>
          e.type === 'scope-change'
          && (e.detail as { reason: string; retained: boolean }).reason === 'transient-disconnect'
          && (e.detail as { retained: boolean }).retained === true,
      ),
    ).toBe(true);

    // Revocation -> 0.27.0 consumer observes nimi:revoked, webView cleared, requireRuntime blocked with 'revoked'
    read.mockRejectedValueOnce(
      createNimiError({ message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm' }),
    );
    await (hostedShell as unknown as { session: { recheck(): Promise<void> } }).session.recheck();
    expect(hostedShell.scope).toBeNull();
    expect(hostedShell.snapshot.webView).toBeNull();
    expect(hostedShell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'revoked' });
    expect(hostedEvents.some((e) => e.type === 'revoked')).toBe(true);

    // Failed sign-out -> 0.27.0 consumer observes snapshot.pendingRevocation === true
    verified.end.mockRejectedValueOnce(
      createNimiError({ message: 'Network unavailable', reasonCode: 'SDK_REALM_HTTP_REQUEST_FAILED', source: 'sdk' }),
    );
    await (
      hostedShell as unknown as { session: { account: { kind: string; signOut(): Promise<void> } } }
    ).session.account.signOut();
    expect(hostedShell.snapshot.pendingRevocation).toBe(true);
    expect(hostedShell.scope).toBeNull();
    expect(hostedShell.snapshot.webView).toBeNull();

    hostedShell.remove();
    document.head.replaceChildren();
    document.body.replaceChildren();

    // --- 2. Desktop Managed Web path: Electron runtime present, shell auto-creates Desktop session ---
    let desktopBound = true;
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__ = {
      invoke: async (command: string) => {
        if (command === 'nimi.shell.localApp.sessionStatus') {
          return desktopBound
            ? {
                state: 'ready',
                reasonCode: 'action-executed',
                retryable: false,
                features: { modelSettings: false, localAgents: false, agentManagement: false },
                currentUser: {
                  state: 'ready',
                  value: { handle: 'alice', displayName: 'Alice Desktop', avatarUrl: null },
                  reasonCode: 'action-executed',
                  retryable: false,
                },
              }
            : {
                state: 'revoked',
                reasonCode: 'local-app-session-revoked',
                retryable: false,
                features: { modelSettings: false, localAgents: false, agentManagement: false },
                currentUser: {
                  state: 'unavailable',
                  value: null,
                  reasonCode: 'current-user-display-unavailable',
                  retryable: true,
                },
              };
        }
        throw new Error(`Unexpected IPC ${command}`);
      },
    };

    const desktopBootstrap = document.createElement('script');
    desktopBootstrap.id = 'nimi-shell-bootstrap';
    desktopBootstrap.type = 'application/json';
    desktopBootstrap.textContent = JSON.stringify({
      appId: BASE_BOOTSTRAP.appId,
      displayName: BASE_BOOTSTRAP.displayName,
      accessMode: 'guest-preview',
    });
    document.head.appendChild(desktopBootstrap);

    distRuntime.ensureNimiShellMounted(document);
    const desktopShell = (await distIndex.waitForNimiShell({ root: document })) as unknown as OldApp027Shell;

    const desktopEvents: Array<{ type: string; detail: unknown }> = [];
    desktopShell.addEventListener('nimi:scope-change', (e) => desktopEvents.push({ type: 'scope-change', detail: e.detail }));
    desktopShell.addEventListener('nimi:revoked', (e) => desktopEvents.push({ type: 'revoked', detail: e.detail }));
    desktopShell.addEventListener('nimi:state-change', (e) => desktopEvents.push({ type: 'state-change', detail: e.detail }));

    await waitForAutoStart(desktopShell);

    expect(desktopShell.scope).not.toBeNull();
    expect(desktopShell.snapshot.webView).toBeNull();
    expect(desktopShell.snapshot.pendingRevocation).toBe(false);
    expect(desktopShell.requireRuntime({ silent: true })).toEqual({ ok: true, scope: desktopShell.scope });
    expect(
      desktopEvents.some(
        (e) => e.type === 'scope-change' && (e.detail as { reason: string }).reason === 'connected',
      ),
    ).toBe(true);

    // Desktop session revoked -> 0.27.0 consumer gets nimi:revoked + null scope + requireRuntime reason 'revoked'
    desktopBound = false;
    await (desktopShell as unknown as { session: { recheck(): Promise<void> } }).session.recheck();
    expect(desktopShell.scope).toBeNull();
    expect(desktopShell.snapshot.webView).toBeNull();
    expect(desktopShell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'revoked' });
    expect(desktopEvents.some((e) => e.type === 'revoked')).toBe(true);
    expect(
      desktopEvents.some(
        (e) => e.type === 'scope-change' && (e.detail as { reason: string }).reason === 'revoked',
      ),
    ).toBe(true);

    desktopShell.remove();
  });
});
