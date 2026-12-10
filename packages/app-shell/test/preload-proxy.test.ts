import { describe, expect, it, vi } from 'vitest';
import { matchesTunnelRoute } from '../src/core/tunnel-route-matcher.js';
import {
  NIMI_PRELOAD_BRIDGE_KEY,
  installNimiShellPreload,
  type NimiShellPreloadBridgeHandle,
} from '../src/browser/preload-bridge.js';
import type {
  NimiShellTunnelTransport,
  NimiShellTunnelWebSocketChannel,
  NimiTunnelRouteRule,
} from '../src/core/types.js';

function createFakeWindow(routes: readonly NimiTunnelRouteRule[]) {
  const nativeFetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return new Response(`native:${url}`, { status: 200 });
  });

  const nativeEventSourceUrls: string[] = [];
  class FakeNativeEventSource {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readonly url: string;
    readonly readyState = 1;
    constructor(url: string | URL) {
      this.url = String(url);
      nativeEventSourceUrls.push(this.url);
    }
    close() {}
  }

  const nativeWebSocketUrls: string[] = [];
  class FakeNativeWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly url: string;
    readonly protocols: string | string[] | undefined;
    readonly isNativeSocket = true;
    constructor(url: string | URL, protocols?: string | string[]) {
      this.url = String(url);
      this.protocols = protocols;
      nativeWebSocketUrls.push(this.url);
    }
    close() {}
  }

  const fakeWindow = Object.assign(new EventTarget(), {
    location: { href: 'https://anything.nimi.app/workspace', origin: 'https://anything.nimi.app' },
    fetch: nativeFetch as unknown as typeof fetch,
    EventSource: FakeNativeEventSource as unknown as typeof EventSource,
    WebSocket: FakeNativeWebSocket as unknown as typeof WebSocket,
  });

  const bridge = installNimiShellPreload(fakeWindow as unknown as Parameters<typeof installNimiShellPreload>[0], {
    routes,
  });

  return {
    fakeWindow,
    bridge,
    nativeFetch,
    nativeEventSourceUrls,
    nativeWebSocketUrls,
    FakeNativeWebSocket,
    FakeNativeEventSource,
  };
}

describe('shell-preload.js locked 1A single-track fetch / EventSource / WebSocket factory proxy', () => {
  const routes: readonly NimiTunnelRouteRule[] = [
    { path: '/api/workspaces', methods: ['GET', 'POST'], kind: 'http' },
    { path: '/api/workspace/:slug/stream-chat', methods: ['GET', 'POST'], kind: 'http' },
    { path: '/api/agent-invocation/:id', kind: 'websocket' },
  ];

  it('releases an open socket on transport replacement and a connecting socket on uninstall', async () => {
    const { fakeWindow, bridge } = createFakeWindow(routes);
    const close = vi.fn(() => { throw new Error('channel was already disposed'); });
    const off = vi.fn();
    const channel: NimiShellTunnelWebSocketChannel = {
      readyState: 'open', protocol: '', extensions: '', send: () => {}, close,
      onOpen: () => off, onClose: () => off, onMessage: () => off, onError: () => off,
    };
    const transport = { fetch, openWebSocket: async () => channel };
    bridge.attachTransport(transport);
    const socket = new fakeWindow.WebSocket('/api/agent-invocation/one');
    await vi.waitFor(() => expect(socket.readyState).toBe(1));
    let late!: (value: NimiShellTunnelWebSocketChannel) => void;
    let signal: AbortSignal | undefined;
    bridge.attachTransport({ fetch, openWebSocket: (request) => {
      signal = request.signal;
      return new Promise((resolve) => { late = resolve; });
    } });
    expect(socket.readyState).toBe(3);
    expect(off).toHaveBeenCalledTimes(4);
    expect(close).toHaveBeenCalledTimes(1);
    const pending = new fakeWindow.WebSocket('/api/agent-invocation/two');
    await vi.waitFor(() => expect(signal).toBeDefined());
    bridge.uninstall();
    expect(signal?.aborted).toBe(true);
    expect(pending.readyState).toBe(3);
    late(channel);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  });

  it('queues matched fetch until DC2 attaches, forwards AbortSignal deterministically, and delegates unmatched paths untouched', async () => {
    const { fakeWindow, bridge, nativeFetch } = createFakeWindow(routes);

    // Unmatched paths (static assets, external origins, and /__nimi/*) go straight to native fetch!
    const staticRes = await fakeWindow.fetch('/assets/app.js');
    expect(await staticRes.text()).toBe('native:/assets/app.js');
    const externalRes = await fakeWindow.fetch('https://cdn.example.com/api/workspaces');
    expect(await externalRes.text()).toBe('native:https://cdn.example.com/api/workspaces');
    const shellAssetRes = await fakeWindow.fetch('/__nimi/shell/v1/shell.js');
    expect(await shellAssetRes.text()).toBe('native:/__nimi/shell/v1/shell.js');
    expect(nativeFetch).toHaveBeenCalledTimes(3);

    // Abort while queued BEFORE DC2 transport attaches -> deterministic AbortError, never hits DC2!
    const preAbort = new AbortController();
    const abortedPromise = fakeWindow.fetch('/api/workspaces', { signal: preAbort.signal });
    preAbort.abort(new DOMException('user canceled', 'AbortError'));
    await expect(abortedPromise).rejects.toThrow('user canceled');

    // Matched request queues until DC2 transport attaches
    const dc2Signals: Array<AbortSignal | undefined> = [];
    const dc2Fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      dc2Signals.push(init?.signal ?? undefined);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('stream-chat')) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('DC2 RESET(CANCELLED)', 'AbortError')),
            { once: true },
          );
        });
      }
      return new Response(JSON.stringify({ ok: true, via: 'dc2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const queuedPromise = fakeWindow.fetch('/api/workspaces', { method: 'GET' });
    expect(dc2Fetch).not.toHaveBeenCalled();

    // Attach DC2 transport -> queued request drains immediately
    bridge.attachTransport({ fetch: dc2Fetch });
    const response = await queuedPromise;
    expect(await response.json()).toEqual({ ok: true, via: 'dc2' });
    expect(dc2Fetch).toHaveBeenCalledTimes(1);

    // Mid-flight AbortSignal forwards cancellation cleanly to DC2 transport
    const midAbort = new AbortController();
    const inFlight = fakeWindow.fetch('/api/workspace/demo/stream-chat', {
      method: 'POST',
      signal: midAbort.signal,
    });
    midAbort.abort();
    await expect(inFlight).rejects.toThrow('DC2 RESET(CANCELLED)');
    expect(dc2Signals.at(-1)?.aborted).toBe(true);

    bridge.uninstall();
    expect(Reflect.get(fakeWindow, NIMI_PRELOAD_BRIDGE_KEY)).toBeUndefined();
  });

  it('routes matched EventSource over DC2 SSE stream, aborts on close(), and delegates unmatched EventSource untouched', async () => {
    const { fakeWindow, bridge, nativeEventSourceUrls } = createFakeWindow(routes);

    // Unmatched EventSource delegates to native EventSource
    const nativeEs = new fakeWindow.EventSource('/public/events');
    expect(nativeEventSourceUrls).toEqual(['/public/events']);
    nativeEs.close();

    // Matched EventSource streams through DC2
    let capturedSignal: AbortSignal | undefined;
    const encoder = new TextEncoder();
    const transport: NimiShellTunnelTransport = {
      fetch: vi.fn(async (_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('event: token\nid: 42\ndata: hello\n\n'));
            controller.enqueue(encoder.encode('data: world\n\n'));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }),
    };
    bridge.attachTransport(transport);

    const es = new fakeWindow.EventSource('/api/workspace/alpha/stream-chat');
    const opened = vi.fn();
    const tokens: Array<{ data: string; lastEventId: string }> = [];
    const messages: string[] = [];

    es.addEventListener('open', opened);
    es.addEventListener('token', (ev) => {
      const msg = ev as MessageEvent;
      tokens.push({ data: String(msg.data), lastEventId: msg.lastEventId });
    });
    es.onmessage = (ev) => {
      messages.push(String(ev.data));
    };

    await new Promise((r) => setTimeout(r, 30));

    expect(opened).toHaveBeenCalledTimes(1);
    expect(tokens).toEqual([{ data: 'hello', lastEventId: '42' }]);
    expect(messages).toEqual(['world']);

    es.close();
    expect(es.readyState).toBe(2);
    expect(capturedSignal?.aborted).toBe(true);
    bridge.uninstall();
  });

  it('ends matched SSE on pagehide without document.defaultView and on transport replacement', async () => {
    const {fakeWindow,bridge}=createFakeWindow(routes);
    const open = () => ({fetch: async () => new Response(new ReadableStream(),{headers:{'content-type':'text/event-stream'}})});
    bridge.attachTransport(open());
    const first = new fakeWindow.EventSource('/api/workspace/a/stream-chat');
    fakeWindow.dispatchEvent(new Event('pagehide'));
    expect(first.readyState).toBe(2);
    const second=new fakeWindow.EventSource('/api/workspace/a/stream-chat');
    bridge.attachTransport(open());
    expect(second.readyState).toBe(2);
    bridge.uninstall();
  });

  it('uses a WebSocket FACTORY proxy (NEVER extends WebSocket): routes matched WS to DC2 and returns real native WebSocket for unmatched URLs', async () => {
    const { fakeWindow, bridge, FakeNativeWebSocket, nativeWebSocketUrls } = createFakeWindow(routes);

    // Verify factory proxy does NOT extend NativeWebSocket
    expect(Object.getPrototypeOf(fakeWindow.WebSocket)).not.toBe(FakeNativeWebSocket);

    // Unmatched WS returns an actual FakeNativeWebSocket instance untouched!
    const unmatchedWs = new fakeWindow.WebSocket('wss://other.example.com/socket', 'chat');
    expect(unmatchedWs).toBeInstanceOf(FakeNativeWebSocket);
    expect(nativeWebSocketUrls).toEqual(['wss://other.example.com/socket']);

    // Matched WS routes to DC2 transport
    const sentPayloads: Array<string | Uint8Array> = [];
    let emitOpen: (() => void) | undefined;
    let emitMessage: ((data: string | Uint8Array) => void) | undefined;
    let emitClose: ((code: number, reason: string, wasClean: boolean) => void) | undefined;
    let capturedWsSignal: AbortSignal | undefined;
    const channelClose = vi.fn();

    const transport: NimiShellTunnelTransport = {
      fetch: async () => new Response('ok'),
      openWebSocket: vi.fn(async (wsOpts): Promise<NimiShellTunnelWebSocketChannel> => {
        capturedWsSignal = wsOpts.signal;
        return {
          protocol: 'nimi-agent',
          extensions: '',
          send: (data) => sentPayloads.push(data),
          close: channelClose,
          onOpen: (fn) => {
            emitOpen = fn;
            return () => {};
          },
          onMessage: (fn) => {
            emitMessage = fn;
            return () => {};
          },
          onError: () => () => {},
          onClose: (fn) => {
            emitClose = fn;
            return () => {};
          },
        };
      }),
    };
    bridge.attachTransport(transport);

    const tunnelWs = new fakeWindow.WebSocket('wss://anything.nimi.app/api/agent-invocation/run-1', ['nimi-agent']);
    expect(tunnelWs).not.toBeInstanceOf(FakeNativeWebSocket);
    expect(tunnelWs.readyState).toBe(0); // CONNECTING

    const openSpy = vi.fn();
    const received: unknown[] = [];
    const closeSpy = vi.fn();
    tunnelWs.onopen = openSpy;
    tunnelWs.onmessage = (ev) => received.push(ev.data);
    tunnelWs.onclose = closeSpy;

    await new Promise((r) => setTimeout(r, 20));
    emitOpen?.();
    expect(tunnelWs.readyState).toBe(1); // OPEN
    expect(tunnelWs.protocol).toBe('nimi-agent');
    expect(openSpy).toHaveBeenCalledTimes(1);

    tunnelWs.send('ping');
    expect(sentPayloads).toEqual(['ping']);

    emitMessage?.('pong');
    expect(received).toEqual(['pong']);

    // Closing an attached WS channel must delegate to channel.close() WITHOUT aborting signal or
    // synchronously transitioning to CLOSED; SDK onClose drives the peer close handshake completion.
    tunnelWs.close(1000, 'done');
    expect(channelClose).toHaveBeenCalledWith(1000, 'done');
    expect(capturedWsSignal?.aborted).toBe(false);
    expect(tunnelWs.readyState).toBe(2); // CLOSING
    expect(closeSpy).toHaveBeenCalledTimes(0);

    // Peer CLOSE callback finishes close cleanly with peer code/reason and is idempotent.
    emitClose?.(1000, 'peer-done', true);
    expect(tunnelWs.readyState).toBe(3); // CLOSED
    expect(closeSpy).toHaveBeenCalledTimes(1);
    const closeEv = closeSpy.mock.calls[0]![0] as CloseEvent;
    expect(closeEv.code).toBe(1000);
    expect(closeEv.reason).toBe('peer-done');
    expect(closeEv.wasClean).toBe(true);
    emitClose?.(1000, 'peer-done', true);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // Closing mid-CONNECTING before _channel attaches aborts the connect signal and finishes uncleanly.
    let pendingSignal: AbortSignal | undefined;
    bridge.attachTransport({
      fetch: async () => new Response('ok'),
      openWebSocket: (wsOpts) => {
        pendingSignal = wsOpts.signal;
        return new Promise<NimiShellTunnelWebSocketChannel>(() => {});
      },
    });
    const earlyWs = new fakeWindow.WebSocket('wss://anything.nimi.app/api/agent-invocation/early');
    const earlyCloseSpy = vi.fn();
    earlyWs.onclose = earlyCloseSpy;
    await new Promise((r) => setTimeout(r, 10));
    earlyWs.close(1000, 'canceled-early');
    expect(pendingSignal?.aborted).toBe(true);
    expect(earlyWs.readyState).toBe(3);
    expect(earlyCloseSpy).toHaveBeenCalledTimes(1);
    expect((earlyCloseSpy.mock.calls[0]![0] as CloseEvent).wasClean).toBe(false);

    const handle: NimiShellPreloadBridgeHandle = (fakeWindow as unknown as Record<string, NimiShellPreloadBridgeHandle>)[NIMI_PRELOAD_BRIDGE_KEY]!;
    handle.uninstall();
  });

  it('leaves reserved namespaces with the platform even when a parameterized route matches', () => {
    const baseUrl = new URL('https://demo.nimi.app');
    const routes = [{ path: '/:scope/:item', methods: ['GET'], websocket: true }];
    for (const path of ['/.well-known/source', '/api/runtime-access', '/api/Runtime-Access']) {
      expect(matchesTunnelRoute({ url: new URL(path, baseUrl), baseUrl, method: 'GET', kind: 'http', routes })).toBe(false);
      expect(matchesTunnelRoute({ url: new URL('wss://demo.nimi.app' + path), baseUrl, kind: 'websocket', routes })).toBe(false);
    }
    expect(matchesTunnelRoute({ url: new URL('/User%20Avatars/me.png', baseUrl), baseUrl, method: 'GET', kind: 'http',
      routes: [{ path: '/User%20Avatars/:file', methods: ['GET'] }] })).toBe(true);
    expect(matchesTunnelRoute({ url: new URL('/api/runtime-accessibility', baseUrl), baseUrl, method: 'GET', kind: 'http', routes })).toBe(true);
  });

  it('tunnel-route-matcher aligns with Go/Host: exact + :param only, rejects wildcards and trailing slash, fails closed on empty methods, and evaluates HTTP methods & websocket independently on one rule', () => {
    const baseUrl = new URL('https://anything.nimi.app/');
    const dualRules: readonly NimiTunnelRouteRule[] = [
      { path: '/api/workspaces', methods: ['GET', 'POST'] },
      { path: '/api/session/:id', methods: ['GET'], websocket: true },
      { path: '/api/empty-methods' },
      { path: '/api/wildcard/*', methods: ['GET'] },
      { path: '/api/deep/**', methods: ['GET'] },
      { path: '/*', methods: ['GET'] },
    ];

    // Exact match works; trailing slash does NOT match!
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/api/workspaces'), baseUrl, method: 'GET', kind: 'http', routes: dualRules })).toBe(true);
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/api/workspaces/'), baseUrl, method: 'GET', kind: 'http', routes: dualRules })).toBe(false);
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/api/workspaces'), baseUrl, method: 'DELETE', kind: 'http', routes: dualRules })).toBe(false);

    // Same rule evaluates HTTP methods and websocket independently!
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/api/session/s1'), baseUrl, method: 'GET', kind: 'http', routes: dualRules })).toBe(true);
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/api/session/s1'), baseUrl, method: 'POST', kind: 'http', routes: dualRules })).toBe(false);
    expect(matchesTunnelRoute({ url: new URL('wss://anything.nimi.app/api/session/s1'), baseUrl, kind: 'websocket', routes: dualRules })).toBe(true);
    expect(matchesTunnelRoute({ url: new URL('wss://anything.nimi.app/api/session/s1/'), baseUrl, kind: 'websocket', routes: dualRules })).toBe(false);

    // Empty/omitted methods fails closed for HTTP!
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/api/empty-methods'), baseUrl, method: 'GET', kind: 'http', routes: dualRules })).toBe(false);

    // Wildcards (*, **, /*) fail closed!
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/api/wildcard/foo'), baseUrl, method: 'GET', kind: 'http', routes: dualRules })).toBe(false);
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/api/deep/a/b'), baseUrl, method: 'GET', kind: 'http', routes: dualRules })).toBe(false);
    expect(matchesTunnelRoute({ url: new URL('https://anything.nimi.app/anything'), baseUrl, method: 'GET', kind: 'http', routes: dualRules })).toBe(false);
  });

  it('EventSource & WebSocket proxies dispatch on themselves (ev.target/currentTarget/this === proxy) and stopImmediatePropagation() stops on* handlers', async () => {
    const { fakeWindow, bridge } = createFakeWindow(routes);
    const encoder = new TextEncoder();
    let emitWsOpen: (() => void) | undefined;
    let emitWsMsg: ((data: string | Uint8Array) => void) | undefined;

    bridge.attachTransport({
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: ping\n\n'));
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
        ),
      openWebSocket: async () => ({
        protocol: '',
        extensions: '',
        send: () => {},
        close: () => {},
        onOpen: (fn) => {
          emitWsOpen = fn;
          return () => {};
        },
        onMessage: (fn) => {
          emitWsMsg = fn;
          return () => {};
        },
        onError: () => () => {},
        onClose: () => () => {},
      }),
    });

    // EventSource target / currentTarget / this / stopImmediatePropagation
    const es = new fakeWindow.EventSource('/api/workspace/alpha/stream-chat');
    let esTargetMatch = false;
    let esCurrentTargetMatch = false;
    let esThisMatch = false;
    const esOnMessage = vi.fn();

    es.addEventListener('message', function (ev) {
      esTargetMatch = ev.target === es;
      esCurrentTargetMatch = ev.currentTarget === es;
      esThisMatch = this === es;
      ev.stopImmediatePropagation();
    });
    es.onmessage = esOnMessage;

    await new Promise((r) => setTimeout(r, 25));
    expect(esTargetMatch).toBe(true);
    expect(esCurrentTargetMatch).toBe(true);
    expect(esThisMatch).toBe(true);
    expect(esOnMessage).not.toHaveBeenCalled();
    es.close();

    // WebSocket target / currentTarget / this / stopImmediatePropagation
    const ws = new fakeWindow.WebSocket('wss://anything.nimi.app/api/agent-invocation/r1');
    let wsTargetMatch = false;
    let wsCurrentTargetMatch = false;
    let wsThisMatch = false;
    const wsOnMessage = vi.fn();

    ws.addEventListener('message', function (ev) {
      wsTargetMatch = ev.target === ws;
      wsCurrentTargetMatch = ev.currentTarget === ws;
      wsThisMatch = this === ws;
      ev.stopImmediatePropagation();
    });
    ws.onmessage = wsOnMessage;

    await new Promise((r) => setTimeout(r, 15));
    emitWsOpen?.();
    emitWsMsg?.('hello');
    expect(wsTargetMatch).toBe(true);
    expect(wsCurrentTargetMatch).toBe(true);
    expect(wsThisMatch).toBe(true);
    expect(wsOnMessage).not.toHaveBeenCalled();
    ws.close();
    bridge.uninstall();
  });

  it('WebSocket send(Blob) + send("done") + close() executes in strict FIFO order without dropping or reordering frames', async () => {
    const { fakeWindow, bridge } = createFakeWindow(routes);
    const events: string[] = [];
    let emitOpen: (() => void) | undefined;
    let emitClose: ((code: number, reason: string, wasClean: boolean) => void) | undefined;

    bridge.attachTransport({
      fetch: async () => new Response('ok'),
      openWebSocket: async () => ({
        protocol: '',
        extensions: '',
        send: (data) => {
          if (typeof data === 'string') events.push(`text:${data}`);
          else events.push(`bin:${new TextDecoder().decode(data)}`);
        },
        close: (code, reason) => {
          events.push(`close:${code}:${reason}`);
          emitClose?.(code ?? 1000, reason ?? '', true);
        },
        onOpen: (fn) => {
          emitOpen = fn;
          return () => {};
        },
        onMessage: () => () => {},
        onError: () => () => {},
        onClose: (fn) => {
          emitClose = fn;
          return () => {};
        },
      }),
    });

    const ws = new fakeWindow.WebSocket('wss://anything.nimi.app/api/agent-invocation/fifo');
    const closeFired = vi.fn();
    ws.onclose = closeFired;

    await new Promise((r) => setTimeout(r, 15));
    emitOpen?.();
    expect(ws.readyState).toBe(1);

    // Delayed Blob whose arrayBuffer resolves asynchronously after send('done') and close()!
    const delayedBlob = new Blob(['blob-payload']);
    const origArrayBuffer = delayedBlob.arrayBuffer.bind(delayedBlob);
    delayedBlob.arrayBuffer = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return origArrayBuffer();
    };

    ws.send(delayedBlob);
    ws.send('done');
    ws.close(1000, 'bye');

    // Immediately after close() while blob is still draining: CLOSING (2), not yet closed!
    expect(ws.readyState).toBe(2);
    expect(events).toEqual([]);

    await new Promise((r) => setTimeout(r, 50));
    expect(events).toEqual(['bin:blob-payload', 'text:done', 'close:1000:bye']);
    expect(ws.readyState).toBe(3);
    expect(closeFired).toHaveBeenCalledTimes(1);
    bridge.uninstall();
  });

  it('EventSource handles CR/LF/CRLF, flushes TextDecoder on EOF, drops unterminated trailing buffer, validates Content-Type, and auto-reconnects with Last-Event-ID', async () => {
    const { fakeWindow, bridge } = createFakeWindow(routes);
    const encoder = new TextEncoder();

    // 1. Invalid Content-Type fails terminally (readyState === 2, error fired, NO reconnect)
    const badFetch = vi.fn(async () => new Response('not sse', { status: 200, headers: { 'content-type': 'text/html' } }));
    bridge.attachTransport({ fetch: badFetch });
    const badEs = new fakeWindow.EventSource('/api/workspace/a/stream-chat');
    const badErr = vi.fn();
    badEs.onerror = badErr;
    await new Promise((r) => setTimeout(r, 30));
    expect(badEs.readyState).toBe(2);
    expect(badErr).toHaveBeenCalledTimes(1);
    expect(badFetch).toHaveBeenCalledTimes(1);

    // 2. CR, LF, split CRLF, split multi-byte UTF-8, unterminated trailing buffer dropped at EOF,
    //    and automatic reconnect sending Last-Event-ID!
    const seenLastEventIds: Array<string | null> = [];
    let attempt = 0;
    const sseFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempt += 1;
      const headers = new Headers(init?.headers);
      seenLastEventIds.push(headers.get('Last-Event-ID'));
      if (attempt === 1) {
        // Multi-byte UTF-8 ("你好") split across chunks + \r\n split across chunks + CR-only + unterminated tail
        const helloZh = encoder.encode('你好');
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('retry: 15\r\nid: evt-1\r'));
            controller.enqueue(encoder.encode('\ndata: '));
            controller.enqueue(helloZh.slice(0, 2)); // split UTF-8 byte boundary
            controller.enqueue(helloZh.slice(2));
            controller.enqueue(encoder.encode('\r\n\r\n'));
            controller.enqueue(encoder.encode('id: evt-2\rdata: cr-only\r\r'));
            // Unterminated trailing event (NO blank line before EOF!) -> MUST NOT dispatch!
            controller.enqueue(encoder.encode('data: truncated-no-blank-line'));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        });
      }
      if (attempt === 2) {
        // Transient 503 -> triggers reconnect!
        return new Response('busy', { status: 503 });
      }
      // Attempt 3: succeeds after transient 503 with Last-Event-ID: evt-2
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('id: evt-3\ndata: resumed\n\n'));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    bridge.attachTransport({ fetch: sseFetch });
    const es = new fakeWindow.EventSource('/api/workspace/a/stream-chat');
    const received: Array<{ data: string; lastEventId: string }> = [];
    const errors = vi.fn();
    es.onmessage = (ev) => {
      received.push({ data: String(ev.data), lastEventId: ev.lastEventId });
    };
    es.onerror = errors;

    await new Promise((r) => setTimeout(r, 120));
    expect(received).toEqual([
      { data: '你好', lastEventId: 'evt-1' },
      { data: 'cr-only', lastEventId: 'evt-2' },
      { data: 'resumed', lastEventId: 'evt-3' },
    ]);
    expect(seenLastEventIds).toEqual([null, 'evt-2', 'evt-2']);
    expect(errors.mock.calls.length).toBeGreaterThanOrEqual(2);
    es.close();
    expect(es.readyState).toBe(2);
    bridge.uninstall();
  });

  it('rejects ASCII control chars and %5c in matchesTunnelRoute and exports installNimiShellPreload from mobile entry', async () => {
    const { matchesTunnelRoute } = await import('../src/core/tunnel-route-matcher.js');
    const routes = [{ path: '/api/items/:id', methods: ['GET'] as const, kind: 'http' as const }];
    const baseUrl = new URL('https://demo.nimi.xyz/');
    for (const badPath of [
      '/api/items/a%00b',
      '/api/items/a%0d%0ab',
      '/api/items/a%1fb',
      '/api/items/a%7fb',
      '/api/items/a%5cb',
    ]) {
      expect(
        matchesTunnelRoute({
          url: new URL(badPath, baseUrl),
          baseUrl,
          method: 'GET',
          kind: 'http',
          routes,
        }),
      ).toBe(false);
    }
    const mobileEntry = await import('../src/mobile.js');
    expect(typeof mobileEntry.installNimiShellPreload).toBe('function');
  });

  it('forwards SPA-resolved absolute URLs to tunnel transport for relative fetch, EventSource, and WebSocket after location changes', async () => {
    const { fakeWindow, bridge } = createFakeWindow(routes);
    const seenFetchInputs: Array<RequestInfo | URL> = [];
    const seenWsUrls: string[] = [];

    // Simulate SPA pushState navigation into /api/workspace/demo/
    fakeWindow.location = {
      href: 'https://anything.nimi.app/api/workspace/demo/',
      origin: 'https://anything.nimi.app',
    };

    // 1. Queued relative fetch before transport attaches resolves against current SPA location
    const queuedFetch = fakeWindow.fetch('stream-chat?mode=fast', { method: 'POST' });

    bridge.attachTransport({
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        seenFetchInputs.push(input);
        return new Response('ok', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }),
      openWebSocket: vi.fn(async (wsOpts): Promise<NimiShellTunnelWebSocketChannel> => {
        seenWsUrls.push(wsOpts.url);
        return {
          protocol: '',
          extensions: '',
          send: () => {},
          close: () => {},
          onOpen: () => () => {},
          onMessage: () => () => {},
          onError: () => () => {},
          onClose: () => () => {},
        };
      }),
    });

    await queuedFetch;

    // 2. Immediate relative fetch after transport attaches also passes resolvedUrl.href
    fakeWindow.location = {
      href: 'https://anything.nimi.app/api/workspace/next-room/',
      origin: 'https://anything.nimi.app',
    };
    await fakeWindow.fetch('./stream-chat', { method: 'POST' });

    // 3. Relative EventSource & WebSocket resolve against current SPA location too
    const es = new fakeWindow.EventSource('stream-chat');
    await new Promise((r) => setTimeout(r, 15));
    es.close();

    fakeWindow.location = {
      href: 'https://anything.nimi.app/api/',
      origin: 'https://anything.nimi.app',
    };
    const ws = new fakeWindow.WebSocket('agent-invocation/run-99');
    await new Promise((r) => setTimeout(r, 15));
    ws.close();

    expect(seenFetchInputs).toEqual([
      'https://anything.nimi.app/api/workspace/demo/stream-chat?mode=fast',
      'https://anything.nimi.app/api/workspace/next-room/stream-chat',
      'https://anything.nimi.app/api/workspace/next-room/stream-chat',
    ]);
    expect(seenWsUrls).toEqual(['https://anything.nimi.app/api/agent-invocation/run-99']);
    bridge.uninstall();
  });

  it('tunnel-route-matcher allows literal double-dot inside segments while rejecting # and raw/percent-decoded . and .. segments', () => {
    const kbRoutes: readonly NimiTunnelRouteRule[] = [
      { path: '/api/knowledge-bases/:name/files', methods: ['GET'], kind: 'http' },
      { path: '/api/items/:id', methods: ['GET'], kind: 'http' },
    ];
    const baseUrl = new URL('https://demo.nimi.xyz/');

    // Valid segments containing `..` or `%2e` inside a name MUST match cleanly!
    for (const goodPath of [
      '/api/knowledge-bases/Physics..Notes/files',
      '/api/knowledge-bases/Physics%2e%2eNotes/files',
      '/api/items/v1.0',
      '/api/items/report..v2',
    ]) {
      expect(
        matchesTunnelRoute({
          url: new URL(goodPath, baseUrl),
          baseUrl,
          method: 'GET',
          kind: 'http',
          routes: kbRoutes,
        }),
        `expected valid path to match: ${goodPath}`,
      ).toBe(true);
    }

    // Raw/percent-decoded `.` or `..` segments and `#` anywhere in raw path/query/hash MUST be rejected!
    for (const badPath of [
      '/api/knowledge-bases/%2e/files',
      '/api/knowledge-bases/%2E/files',
      '/api/knowledge-bases/%2e%2e/files',
      '/api/knowledge-bases/.%2e/files',
      '/api/knowledge-bases/%2e./files',
      '/api/items/%2e',
      '/api/items/%2e%2e',
      '/api/items/1#frag',
      '/api/items/1?a=1#frag',
      '/api/items/1#',
    ]) {
      expect(
        matchesTunnelRoute({
          url: new URL(badPath, baseUrl),
          baseUrl,
          method: 'GET',
          kind: 'http',
          routes: kbRoutes,
        }),
        `expected invalid path to be rejected: ${badPath}`,
      ).toBe(false);
    }

    // Synthetic URL-like objects containing literal `.` or `..` segments or `#` in pathname/search also fail closed
    for (const synthetic of [
      { origin: baseUrl.origin, pathname: '/api/items/.', search: '', hash: '', href: 'https://demo.nimi.xyz/api/items/.' },
      { origin: baseUrl.origin, pathname: '/api/items/..', search: '', hash: '', href: 'https://demo.nimi.xyz/api/items/..' },
      { origin: baseUrl.origin, pathname: '/api/items/1#x', search: '', hash: '', href: 'https://demo.nimi.xyz/api/items/1#x' },
      { origin: baseUrl.origin, pathname: '/api/items/1', search: '?q=a#x', hash: '', href: 'https://demo.nimi.xyz/api/items/1?q=a#x' },
    ]) {
      expect(
        matchesTunnelRoute({
          url: synthetic as unknown as URL,
          baseUrl,
          method: 'GET',
          kind: 'http',
          routes: kbRoutes,
        }),
      ).toBe(false);
    }

    // Declared static route with '..' inside a segment matches, while declared '.' / '..' / empty segments fail closed
    const staticDotRoutes: readonly NimiTunnelRouteRule[] = [
      { path: '/api/reports/v1..v2.pdf', methods: ['GET'], kind: 'http' },
      { path: '/api/reports/.', methods: ['GET'], kind: 'http' },
      { path: '/api/reports/..', methods: ['GET'], kind: 'http' },
      { path: '/api/reports/', methods: ['GET'], kind: 'http' },
    ];
    expect(
      matchesTunnelRoute({
        url: new URL('/api/reports/v1..v2.pdf', baseUrl),
        baseUrl,
        method: 'GET',
        kind: 'http',
        routes: staticDotRoutes,
      }),
    ).toBe(true);
    for (const badStatic of [
      { origin: baseUrl.origin, pathname: '/api/reports/.', search: '', hash: '', href: 'https://demo.nimi.xyz/api/reports/.' },
      { origin: baseUrl.origin, pathname: '/api/reports/..', search: '', hash: '', href: 'https://demo.nimi.xyz/api/reports/..' },
      { origin: baseUrl.origin, pathname: '/api/reports/', search: '', hash: '', href: 'https://demo.nimi.xyz/api/reports/' },
    ]) {
      expect(
        matchesTunnelRoute({
          url: badStatic as unknown as URL,
          baseUrl,
          method: 'GET',
          kind: 'http',
          routes: staticDotRoutes,
        }),
      ).toBe(false);
    }
  });
});
