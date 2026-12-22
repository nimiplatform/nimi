import { FORBIDDEN_PRIMARY_UI_JARGON } from '../src/core/i18n.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import {
  REMOTE_TUNNEL_CREDIT_LOW_WATERMARK,
  RemoteAppWakeStatus,
  RemoteTunnelFrameKind,
  RemoteTunnelResetCode,
  RemoteTunnelStreamKind,
  RemoteTunnelWebSocketOpcode,
  createRemoteTunnelClient,
  decodeRemoteTunnelFrame,
  encodeRemoteTunnelFrame,
  type RemoteTunnelFrame,
  type RuntimeDataChannel,
} from '@nimiplatform/sdk/runtime/remote';
import {
  NIMI_PRELOAD_BRIDGE_KEY,
  NimiShellCustomElement,
  createNimiAppSession,
  installNimiShellPreload,
  registerNimiShellElements,
  type NimiAppSession,
  type NimiAppSessionSnapshot,
  type NimiShellBootstrap,
  type NimiShellPreloadBridgeHandle,
  type NimiTunnelRouteRule,
} from '../src/runtime.js';

class MockDc2Channel implements RuntimeDataChannel {
  readyState = 'open';
  bufferedAmount = 0;
  sent: RemoteTunnelFrame[] = [];
  private readonly messageListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly openListeners = new Set<() => void>();
  private readonly bufferLowListeners = new Set<() => void>();
  onSend?: (frame: RemoteTunnelFrame) => void;

  send(bytes: Uint8Array): void {
    const frame = decodeRemoteTunnelFrame(new Uint8Array(bytes));
    this.sent.push(frame);
    this.onSend?.(frame);
  }

  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    for (const listener of [...this.closeListeners]) listener();
  }

  onMessage(listener: (bytes: Uint8Array) => void): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  onOpen(listener: () => void): () => void {
    this.openListeners.add(listener);
    return () => {
      this.openListeners.delete(listener);
    };
  }

  onBufferLow(listener: () => void): () => void {
    this.bufferLowListeners.add(listener);
    return () => {
      this.bufferLowListeners.delete(listener);
    };
  }

  emitBufferLow(): void {
    for (const listener of [...this.bufferLowListeners]) listener();
  }

  receive(frame: Partial<RemoteTunnelFrame>): void {
    const bytes = encodeRemoteTunnelFrame(frame);
    for (const listener of [...this.messageListeners]) listener(bytes);
  }
}

async function waitUntil(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for async condition.');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function getPrimaryVisibleText(shadowRoot: ShadowRoot): string {
  const chunks: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      for (const child of Array.from(node.childNodes)) walk(child);
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (el.tagName === 'DETAILS' && el.getAttribute('data-shell-part') === 'technical-details') {
        const summary = el.querySelector('summary');
        if (summary?.textContent) chunks.push(summary.textContent);
        return;
      }
      for (const child of Array.from(el.childNodes)) walk(child);
      return;
    }
    if (node.nodeType === Node.TEXT_NODE && node.textContent) {
      chunks.push(node.textContent);
    }
  };
  walk(shadowRoot);
  return chunks.join(' ');
}

function assertNoForbiddenJargon(shadowRoot: ShadowRoot, context: string): void {
  const text = getPrimaryVisibleText(shadowRoot);
  for (const term of FORBIDDEN_PRIMARY_UI_JARGON) {
    const regex = new RegExp(`\\b${term.replace(/\s+/gu, '\\s+')}\\b`, 'i');
    expect(text, `Forbidden jargon "${term}" leaked (${context}): "${text}"`).not.toMatch(regex);
  }
}

function mountBootstrap(bootstrap: NimiShellBootstrap): void {
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'nimi-shell-bootstrap';
  script.textContent = JSON.stringify(bootstrap);
  document.head.appendChild(script);
}

function createConnectedSession(client: NimiAppRuntimeClient, displayName = 'Studio PC'): {
  readonly session: NimiAppSession;
  setSnapshot(next: NimiAppSessionSnapshot): void;
} {
  const identitySignal = new AbortController().signal;
  const scopeSignal = new AbortController().signal;
  const scope = { client, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: scopeSignal, viewKey: 'conn-1' };
  let snapshot: NimiAppSessionSnapshot = Object.freeze<NimiAppSessionSnapshot>({
    identity: {
      status: 'signed-in',
      user: { displayName: 'Alice', accountId: 'acc-1' },
      viewKey: 'id-1',
      signal: identitySignal,
    },
    runtime: {
      status: 'connected',
      scope,
      displayName,
    },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
    revoked: false,
    view: { viewKey: 'web-1', scope },
    webView: { viewKey: 'web-1', scope },
  });
  const listeners = new Set<() => void>();
  const session: NimiAppSession = Object.freeze({
    officialWebBaseUrl: 'https://nimi.ai',
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: async () => {},
    acceptCallback: async () => false,
    recheck: async () => {},
    connectRuntime: async () => {},
    cancelSignIn: () => {},
    disconnectRuntime: () => {},
    suspendRuntime: () => {},
    account: { kind: 'app-session' as const, signIn: async () => {}, signOut: async () => {} },
    dispose: () => {
      listeners.clear();
    },
  });
  return {
    session,
    setSnapshot(next: NimiAppSessionSnapshot) {
      snapshot = Object.freeze(next);
      for (const listener of listeners) listener();
    },
  };
}

describe('end-to-end preload bridge -> <nimi-shell> -> SDK DC2 RemoteTunnelFrame round-trip', () => {
  const routes: readonly NimiTunnelRouteRule[] = [
    { path: '/api/workspaces', methods: ['GET', 'POST'], kind: 'http' },
    { path: '/api/workspace/:slug/upload', methods: ['POST'], kind: 'http' },
    { path: '/api/workspace/:slug/stream-chat', methods: ['GET', 'POST'], kind: 'http' },
    { path: '/api/agent-invocation/:id', kind: 'websocket' },
  ];

  let originalFetch: typeof window.fetch;
  let originalEventSource: typeof window.EventSource | undefined;
  let originalWebSocket: typeof window.WebSocket | undefined;
  let activeBridge: NimiShellPreloadBridgeHandle | null = null;

  beforeEach(() => {
    registerNimiShellElements();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.setAttribute('lang', 'en');
    originalFetch = window.fetch;
    originalEventSource = window.EventSource;
    originalWebSocket = window.WebSocket;
  });

  afterEach(() => {
    activeBridge?.uninstall();
    activeBridge = null;
    window.fetch = originalFetch;
    if (originalEventSource) window.EventSource = originalEventSource;
    else delete (window as unknown as Record<string, unknown>).EventSource;
    if (originalWebSocket) window.WebSocket = originalWebSocket;
    else delete (window as unknown as Record<string, unknown>).WebSocket;
    delete (window as unknown as Record<string, unknown>)[NIMI_PRELOAD_BRIDGE_KEY];
    document.head.replaceChildren();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  function installWindowPreload() {
    const nativeFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return new Response(`native:${url}`, { status: 200 });
    });
    const nativeEsUrls: string[] = [];
    class FakeNativeEventSource {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readonly url: string;
      readonly readyState = 1;
      constructor(url: string | URL) {
        this.url = String(url);
        nativeEsUrls.push(this.url);
      }
      close() {}
    }
    const nativeWsUrls: string[] = [];
    class FakeNativeWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readonly url: string;
      readonly protocols: string | string[] | undefined;
      constructor(url: string | URL, protocols?: string | string[]) {
        this.url = String(url);
        this.protocols = protocols;
        nativeWsUrls.push(this.url);
      }
      close() {}
    }

    window.fetch = nativeFetch as unknown as typeof fetch;
    window.EventSource = FakeNativeEventSource as unknown as typeof EventSource;
    window.WebSocket = FakeNativeWebSocket as unknown as typeof WebSocket;

    activeBridge = installNimiShellPreload(window as unknown as Parameters<typeof installNimiShellPreload>[0], {
      routes,
    });

    return {
      bridge: activeBridge,
      nativeFetch,
      nativeEsUrls,
      nativeWsUrls,
      FakeNativeWebSocket,
    };
  }

  it('round-trips preload fetch (streaming upload + mid-upload AbortSignal + SSE CREDIT) and EventSource through <nimi-shell> and real SDK DC2 RemoteTunnelFrame', async () => {
    mountBootstrap({
      appId: 'publisher.anythingllm',
      displayName: 'AnythingLLM',
      remoteAccess: { mode: 'pc-app-tunnel', routes },
    });
    const { nativeFetch } = installWindowPreload();

    const dc2 = new MockDc2Channel();
    const sdkTunnel = createRemoteTunnelClient({
      channel: dc2,
      isPeerOpen: () => true,
      runtime: {
        getRemoteAppTunnelStatus: async () => ({
          tunnelReady: true,
          appRunning: true,
          wakePolicyEnabled: true,
          desktopHomeAvailable: true,
        }),
        requestRemoteAppWake: async () => ({
          status: RemoteAppWakeStatus.READY,
          reasonCode: 0,
          detail: '',
        }),
      },
      transportOptions: { baseUrl: window.location.href },
    });

    // Attach real SDK tunnel on connected client -> <nimi-shell> automatically binds it to preload bridge!
    const clientWithTunnel = { tunnel: sdkTunnel } as unknown as NimiAppRuntimeClient;
    const { session } = createConnectedSession(clientWithTunnel, 'Studio PC');
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(session, { autoStart: false });
    document.body.appendChild(shell);

    await waitUntil(() => shell.tunnelStatus?.state === 'ready');
    expect(shell.getTunnelTransport()).not.toBeNull();

    // Unmatched route still bypasses DC2 cleanly
    const unmatched = await window.fetch('/assets/bundle.js');
    expect(await unmatched.text()).toBe('native:/assets/bundle.js');
    expect(nativeFetch).toHaveBeenCalledTimes(1);

    // 1. Streaming binary upload with mid-upload AbortSignal -> DC2 RESET(CANCELLED)
    let uploadCanceled = false;
    let pullCount = 0;
    const hangingUpload = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCount += 1;
        if (pullCount === 1) {
          controller.enqueue(new Uint8Array(8192).fill(42));
        }
      },
      cancel() {
        uploadCanceled = true;
      },
    });
    const abortCtrl = new AbortController();
    const abortedUpload = window.fetch('/api/workspace/demo/upload', {
      method: 'POST',
      body: hangingUpload,
      signal: abortCtrl.signal,
    });
    await waitUntil(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.DATA));
    const uploadOpen = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.OPEN)!;
    expect(uploadOpen.method).toBe('POST');
    expect(uploadOpen.pathAndQuery).toBe('/api/workspace/demo/upload');

    abortCtrl.abort(new DOMException('canceled upload', 'AbortError'));
    await expect(abortedUpload).rejects.toThrow('canceled upload');
    await waitUntil(() =>
      dc2.sent.some(
        (f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === uploadOpen.streamId,
      ),
    );
    const resetFrame = dc2.sent.find(
      (f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === uploadOpen.streamId,
    )!;
    expect(resetFrame.resetCode).toBe(RemoteTunnelResetCode.CANCELLED);
    expect(uploadCanceled).toBe(true);

    // 2. Streaming SSE fetch over DC2 with CREDIT replenishment after >= 64 KiB consumed
    const sseFetch = window.fetch('/api/workspace/demo/stream-chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ message: 'hi' }),
    });
    await waitUntil(() => dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN).length === 2);
    const sseStreamId = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN)[1]!.streamId;

    dc2.receive({
      kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
      streamId: sseStreamId,
      statusCode: 200,
      headers: [{ name: 'content-type', value: 'text/event-stream' }],
    });

    const sseRes = await sseFetch;
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const encoder = new TextEncoder();
    for (let i = 0; i < 4; i++) {
      const prefix = `data: tok-${i}:`;
      const payload = encoder.encode(`${prefix}${'a'.repeat(16 * 1024 - prefix.length - 2)}\n\n`);
      dc2.receive({
        kind: RemoteTunnelFrameKind.DATA,
        streamId: sseStreamId,
        payload,
        endOfStream: false,
      });
      const chunk = await reader.read();
      expect(chunk.done).toBe(false);
    }
    await waitUntil(() =>
      dc2.sent.some(
        (f) => f.kind === RemoteTunnelFrameKind.CREDIT && f.streamId === sseStreamId,
      ),
    );
    const credit = dc2.sent.find(
      (f) => f.kind === RemoteTunnelFrameKind.CREDIT && f.streamId === sseStreamId,
    )!;
    expect(credit.windowBytes).toBe(REMOTE_TUNNEL_CREDIT_LOW_WATERMARK);
    dc2.receive({
      kind: RemoteTunnelFrameKind.DATA,
      streamId: sseStreamId,
      payload: encoder.encode('data: [DONE]\n\n'),
      endOfStream: true,
    });
    const lastChunk = await reader.read();
    expect(new TextDecoder().decode(lastChunk.value)).toContain('[DONE]');
    expect((await reader.read()).done).toBe(true);

    // 3. EventSource -> preload -> <nimi-shell> -> DC2 SSE frames + close -> RESET(CANCELLED)
    const es = new window.EventSource('/api/workspace/alpha/stream-chat');
    const esOpen = vi.fn();
    const events: Array<{ type: string; data: string; id: string }> = [];
    es.onopen = esOpen;
    es.addEventListener('token', (ev) => {
      const m = ev as MessageEvent;
      events.push({ type: 'token', data: String(m.data), id: m.lastEventId });
    });
    es.onmessage = (ev) => {
      events.push({ type: 'message', data: String(ev.data), id: ev.lastEventId });
    };

    await waitUntil(() => dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN).length === 3);
    const esStreamId = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN)[2]!.streamId;
    dc2.receive({
      kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
      streamId: esStreamId,
      statusCode: 200,
      headers: [{ name: 'content-type', value: 'text/event-stream' }],
    });
    dc2.receive({
      kind: RemoteTunnelFrameKind.DATA,
      streamId: esStreamId,
      payload: encoder.encode('event: token\nid: 7\ndata: stream-hello\n\ndata: second-line\n\n'),
      endOfStream: false,
    });

    await waitUntil(() => events.length === 2);
    expect(esOpen).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      { type: 'token', data: 'stream-hello', id: '7' },
      { type: 'message', data: 'second-line', id: '7' },
    ]);

    es.close();
    expect(es.readyState).toBe(2);
    await waitUntil(() =>
      dc2.sent.some(
        (f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === esStreamId,
      ),
    );
    const esReset = dc2.sent.find(
      (f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === esStreamId,
    )!;
    expect(esReset.resetCode).toBe(RemoteTunnelResetCode.CANCELLED);
    sdkTunnel.close();
  });

  it('round-trips WebSocket factory proxy (text, binary, subprotocols, bufferedAmount, close) through <nimi-shell> -> SDK DC2 RemoteTunnelFrame', async () => {
    mountBootstrap({
      appId: 'publisher.anythingllm',
      displayName: 'AnythingLLM',
      remoteAccess: { mode: 'pc-app-tunnel', routes },
    });
    const { FakeNativeWebSocket, nativeWsUrls } = installWindowPreload();

    // Locked 1A: WebSocket proxy MUST be a factory function, NEVER `class extends WebSocket`
    expect(Object.getPrototypeOf(window.WebSocket)).not.toBe(FakeNativeWebSocket);
    const nativeWs = new window.WebSocket('wss://external.example.com/ws', 'chat');
    expect(nativeWs).toBeInstanceOf(FakeNativeWebSocket);
    expect(nativeWsUrls).toEqual(['wss://external.example.com/ws']);

    const dc2 = new MockDc2Channel();
    const sdkTunnel = createRemoteTunnelClient({
      channel: dc2,
      isPeerOpen: () => true,
      runtime: {
        getRemoteAppTunnelStatus: async () => ({
          tunnelReady: true,
          appRunning: true,
          wakePolicyEnabled: false,
          desktopHomeAvailable: true,
        }),
        requestRemoteAppWake: async () => ({
          status: RemoteAppWakeStatus.WAKE_DISABLED,
          reasonCode: 0,
          detail: '',
        }),
      },
      transportOptions: { baseUrl: window.location.href },
    });

    const { session } = createConnectedSession(
      { tunnel: sdkTunnel } as unknown as NimiAppRuntimeClient,
      'Studio PC',
    );
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(session, { autoStart: false });
    document.body.appendChild(shell);

    await waitUntil(() => shell.tunnelStatus?.state === 'ready');

    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new window.WebSocket(`${wsProtocol}//${window.location.host}/api/agent-invocation/run-42`, [
      'nimi-agent',
    ]);
    ws.binaryType = 'arraybuffer';
    expect(ws).not.toBeInstanceOf(FakeNativeWebSocket);
    expect(ws.readyState).toBe(0); // CONNECTING

    const openSpy = vi.fn();
    const messages: unknown[] = [];
    const closeSpy = vi.fn();
    ws.onopen = openSpy;
    ws.onmessage = (ev) => messages.push(ev.data);
    ws.onclose = closeSpy;

    await waitUntil(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
    const open = dc2.sent[0]!;
    expect(open.streamKind).toBe(RemoteTunnelStreamKind.WEBSOCKET);
    expect(open.pathAndQuery).toBe('/api/agent-invocation/run-42');
    expect(open.headers).toEqual([{ name: 'sec-websocket-protocol', value: 'nimi-agent' }]);

    // Host replies 101 Switching Protocols with negotiated subprotocol
    dc2.receive({
      kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
      streamId: open.streamId,
      statusCode: 101,
      headers: [{ name: 'sec-websocket-protocol', value: 'nimi-agent' }],
    });

    await waitUntil(() => ws.readyState === 1);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(ws.protocol).toBe('nimi-agent');

    // Verify bufferedAmount reflects queued DC2 backpressure before flushing
    dc2.bufferedAmount = 512 * 1024;
    ws.send('hello-backpressure');
    expect(ws.bufferedAmount).toBeGreaterThan(0);
    dc2.bufferedAmount = 0;
    dc2.emitBufferLow();
    await waitUntil(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.DATA));
    expect(ws.bufferedAmount).toBe(0);

    // Send binary payload too
    ws.send(Uint8Array.of(0xca, 0xfe, 0xba, 0xbe));
    await waitUntil(() => dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.DATA).length === 2);
    const outFrames = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.DATA);
    expect(outFrames[0]!.wsOpcode).toBe(RemoteTunnelWebSocketOpcode.TEXT);
    expect(new TextDecoder().decode(outFrames[0]!.payload)).toBe('hello-backpressure');
    expect(outFrames[1]!.wsOpcode).toBe(RemoteTunnelWebSocketOpcode.BINARY);
    expect(Array.from(outFrames[1]!.payload)).toEqual([0xca, 0xfe, 0xba, 0xbe]);

    // Receive text + binary frames from Host
    dc2.receive({
      kind: RemoteTunnelFrameKind.DATA,
      streamId: open.streamId,
      wsOpcode: RemoteTunnelWebSocketOpcode.TEXT,
      wsFin: true,
      payload: new TextEncoder().encode('agent-reply'),
    });
    dc2.receive({
      kind: RemoteTunnelFrameKind.DATA,
      streamId: open.streamId,
      wsOpcode: RemoteTunnelWebSocketOpcode.BINARY,
      wsFin: true,
      payload: Uint8Array.of(1, 2, 3, 4),
    });

    expect(messages.length).toBe(2);
    expect(messages[0]).toBe('agent-reply');
    expect(messages[1]).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(messages[1] as ArrayBuffer))).toEqual([1, 2, 3, 4]);

    // Clean close -> sends WS CLOSE frame with endOfStream=true and zero RESET(CANCELLED) frames,
    // staying in CLOSING (2) until peer CLOSE completes the handshake cleanly!
    ws.close(1000, 'bye');
    expect(ws.readyState).toBe(2); // CLOSING
    expect(closeSpy).toHaveBeenCalledTimes(0);
    await waitUntil(() => dc2.sent.some((f) => f.wsOpcode === RemoteTunnelWebSocketOpcode.CLOSE));
    const closeFrame = dc2.sent.find((f) => f.wsOpcode === RemoteTunnelWebSocketOpcode.CLOSE)!;
    expect(closeFrame.wsCloseCode).toBe(1000);
    expect(closeFrame.wsCloseReason).toBe('bye');
    expect(closeFrame.endOfStream).toBe(true);
    expect(
      dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === open.streamId),
    ).toHaveLength(0);

    // Peer replies with WS CLOSE -> transitions to CLOSED (3) with peer close code/reason and wasClean=true
    dc2.receive({
      kind: RemoteTunnelFrameKind.DATA,
      streamId: open.streamId,
      wsOpcode: RemoteTunnelWebSocketOpcode.CLOSE,
      wsFin: true,
      wsCloseCode: 1000,
      wsCloseReason: 'peer-bye',
      endOfStream: true,
    });
    await waitUntil(() => ws.readyState === 3);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    const closeEv = closeSpy.mock.calls[0]![0] as CloseEvent;
    expect(closeEv.code).toBe(1000);
    expect(closeEv.reason).toBe('peer-bye');
    expect(closeEv.wasClean).toBe(true);
    expect(
      dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === open.streamId),
    ).toHaveLength(0);
    sdkTunnel.close();
  });

  it('transitions cleanly from PC-not-running (fail-closed 503 + zero auto-wake) -> explicit wake click -> READY, and handles DESKTOP_HOME_UNAVAILABLE & HOST_DISCONNECTED', async () => {
    mountBootstrap({
      appId: 'publisher.anythingllm',
      displayName: 'AnythingLLM',
      remoteAccess: { mode: 'pc-app-tunnel', routes },
    });
    installWindowPreload();

    const appMain = document.createElement('main');
    appMain.id = 'app-workspace';
    document.body.appendChild(appMain);

    const dc2 = new MockDc2Channel();
    let appRunning = false;
    let desktopHomeAvailable = true;
    const wakeSpy = vi.fn(async () => {
      if (!desktopHomeAvailable) {
        return {
          status: RemoteAppWakeStatus.DESKTOP_HOME_UNAVAILABLE,
          reasonCode: 0,
          detail: 'Desktop Home is not currently attached to launch local Apps',
        };
      }
      appRunning = true;
      return {
        status: RemoteAppWakeStatus.READY,
        reasonCode: 0,
        detail: '',
      };
    });

    dc2.onSend = (frame) => {
      if (frame.kind !== RemoteTunnelFrameKind.OPEN) return;
      if (!appRunning) {
        dc2.receive({
          kind: RemoteTunnelFrameKind.RESET,
          streamId: frame.streamId,
          resetCode: RemoteTunnelResetCode.BACKEND_UNAVAILABLE,
          detail: 'App host is not running',
        });
        return;
      }
      dc2.receive({
        kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
        streamId: frame.streamId,
        statusCode: 200,
        headers: [{ name: 'content-type', value: 'application/json' }],
      });
      dc2.receive({
        kind: RemoteTunnelFrameKind.DATA,
        streamId: frame.streamId,
        payload: new TextEncoder().encode(JSON.stringify({ workspaces: ['main'] })),
        endOfStream: true,
      });
    };

    const sdkTunnel = createRemoteTunnelClient({
      channel: dc2,
      isPeerOpen: () => true,
      runtime: {
        getRemoteAppTunnelStatus: async () => ({
          tunnelReady: appRunning,
          appRunning,
          wakePolicyEnabled: true,
          desktopHomeAvailable,
        }),
        requestRemoteAppWake: wakeSpy,
      },
      transportOptions: { baseUrl: window.location.href },
    });

    const { session } = createConnectedSession(
      { tunnel: sdkTunnel } as unknown as NimiAppRuntimeClient,
      'Studio PC',
    );
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(session, { autoStart: false });
    document.body.appendChild(shell);

    // 1. Initial status is app-not-running -> gate card blocks Light DOM, ZERO auto-wake!
    await waitUntil(() => shell.tunnelStatus?.state === 'app-not-running');
    expect(wakeSpy).toHaveBeenCalledTimes(0);
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(appMain.getAttribute('aria-hidden')).toBe('true');
    assertNoForbiddenJargon(shell.shadowRoot!, 'app-not-running');

    // Matched fetch while stopped fails closed with 503 (never auto-wakes, never hits native fetch)
    const stoppedRes = await window.fetch('/api/workspaces');
    expect(stoppedRes.status).toBe(503);
    expect(await stoppedRes.json()).toMatchObject({
      error: 'tunnel_unavailable',
      reasonCode: 'REMOTE_TUNNEL_RESET_BACKEND_UNAVAILABLE',
    });
    expect(wakeSpy).toHaveBeenCalledTimes(0);

    // 2. First test instant DESKTOP_HOME_UNAVAILABLE when Desktop Home went offline before wake click
    desktopHomeAvailable = false;
    const wakeBtnOffline = shell.shadowRoot!.querySelector('button.btn-primary') as HTMLButtonElement;
    expect(wakeBtnOffline.textContent).toBe('Start AnythingLLM on my PC');
    wakeBtnOffline.click();

    await waitUntil(() => shell.tunnelStatus?.desktopHomeAvailable === false);
    expect(wakeSpy).toHaveBeenCalledTimes(1);
    expect(shell.tunnelStatus?.reasonCode).toBe('DESKTOP_HOME_UNAVAILABLE');
    expect(getPrimaryVisibleText(shell.shadowRoot!)).toContain('Nimi Home is not currently open on Studio PC');
    expect(shell.shadowRoot!.querySelector('button.btn-primary')).toBeNull();
    assertNoForbiddenJargon(shell.shadowRoot!, 'desktop-home-unavailable');

    // 3. Desktop Home comes back -> Check again refreshes status -> explicit user wake click -> READY!
    desktopHomeAvailable = true;
    const checkAgainBtn = shell.shadowRoot!.querySelector('button.btn-secondary') as HTMLButtonElement;
    checkAgainBtn.click();
    await waitUntil(() => shell.tunnelStatus?.desktopHomeAvailable === true);

    const wakeBtnReady = shell.shadowRoot!.querySelector('button.btn-primary') as HTMLButtonElement;
    expect(wakeBtnReady.textContent).toBe('Start AnythingLLM on my PC');
    wakeBtnReady.click();

    await waitUntil(() => shell.tunnelStatus?.state === 'ready');
    expect(wakeSpy).toHaveBeenCalledTimes(2);
    expect(appMain.hasAttribute('inert')).toBe(false);
    expect(appMain.getAttribute('aria-hidden')).toBeNull();

    // Live DC2 fetch now succeeds end-to-end!
    const liveRes = await window.fetch('/api/workspaces');
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toEqual({ workspaces: ['main'] });

    // 4. Mid-session HOST_DISCONNECTED returns fail-closed 503 and transitions shell back to wake card without dropping DC1!
    appRunning = false;
    dc2.onSend = (frame) => {
      if (frame.kind === RemoteTunnelFrameKind.OPEN) {
        dc2.receive({
          kind: RemoteTunnelFrameKind.RESET,
          streamId: frame.streamId,
          resetCode: RemoteTunnelResetCode.HOST_DISCONNECTED,
          detail: 'local host exited',
        });
      }
    };
    const disconnectedRes = await window.fetch('/api/workspaces');
    expect(disconnectedRes.status).toBe(503);
    expect(await disconnectedRes.json()).toMatchObject({
      error: 'tunnel_unavailable',
      reasonCode: 'REMOTE_TUNNEL_RESET_HOST_DISCONNECTED',
    });
    await waitUntil(() => shell.tunnelStatus?.state === 'app-not-running');
    expect(shell.snapshot.runtime.status).toBe('connected');
    expect(appMain.hasAttribute('inert')).toBe(true);
    sdkTunnel.close();
  });

  it('passes enableTunnel: true through createNimiAppSession when remoteAccess.routes is declared', async () => {
    const connectSpy = vi.fn(async (_session: unknown, _options?: unknown) => ({
      role: 'app' as const,
      closed: false,
      sourceRevision: 1,
      primary: { bindingId: 'bind-1', displayName: 'Studio PC' },
      close: vi.fn(),
    }));

    const session = createNimiAppSession({
      kind: 'remote',
      sourceKind: 'web',
      config: {
        appId: 'publisher.anythingllm',
        clientId: 'anythingllm.web',
        realmBaseUrl: 'https://anything.nimi.app',
        officialWebBaseUrl: 'https://nimi.ai',
        realmEnvironmentId: 'prod',
        redirectUri: 'https://anything.nimi.app/',
        credentialMode: 'same-origin-cookie',
        remoteAccess: { mode: 'pc-app-tunnel', routes },
      },
      storage: window.sessionStorage,
      callbackUrl: () => 'https://anything.nimi.app/',
      navigate: () => {},
      clearCallback: () => {},
      web: {
        restore: async () => ({
          identity: {
            realmEnvironmentId: 'prod',
            accountId: 'acc-1',
            displayName: 'Alice',
            appId: 'publisher.anythingllm',
            clientId: 'anythingllm.web',
            contextId: 'ctx-1',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
          initialContext: {
            contextId: 'ctx-1',
            accountId: 'acc-1',
            displayName: 'Alice',
            appId: 'publisher.anythingllm',
            clientId: 'anythingllm.web',
            realmEnvironmentId: 'prod',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            source: {
              kind: 'web',
              role: 'app',
              appId: 'publisher.anythingllm',
              clientId: 'anythingllm.web',
              origin: 'https://anything.nimi.app',
              redirectUri: 'https://anything.nimi.app/',
              sourceRevision: 1,
              appAccess: ['runtime.consume', 'remote.tunnel'],
            },
            primary: {
              bindingId: 'bind-1',
              displayName: 'Studio PC',
              presence: 'online',
            },
            stunUrls: ['stun:stun.l.google.com:19302'],
          } as never,
          closed: false,
          active: true,
          signal: new AbortController().signal,
          read: async () => ({}) as never,
          createConnection: async () => ({}) as never,
          readConnection: async () => ({}) as never,
          detach: () => {},
          end: async () => {},
        }),
        exclusive: async (work) => work(),
        rememberAttempt: () => {},
        isCurrentAttempt: () => true,
        forgetAttempt: () => {},
        isRevocationPending: () => false,
        confirmRevocation: () => {},
        returnPath: () => '/',
        notify: () => {},
        subscribe: () => () => {},
      },
      prepare: vi.fn() as never,
      complete: vi.fn() as never,
      connect: connectSpy as never,
    });

    await session.start();
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(connectSpy.mock.calls[0]?.[1]).toMatchObject({ enableTunnel: true });
    session.dispose();
  });
});
