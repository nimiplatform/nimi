import { matchesTunnelRoute, resolveRequestUrl } from '../core/tunnel-route-matcher.js';
import type {
  NimiShellBootstrap,
  NimiShellTunnelTransport,
  NimiShellTunnelWebSocketChannel,
  NimiTunnelRouteRule,
} from '../core/types.js';

export const NIMI_PRELOAD_BRIDGE_KEY = '__NIMI_SHELL_PRELOAD_BRIDGE__';

export interface NimiShellPreloadUnavailableState {
  readonly reasonCode?: string;
  readonly message?: string;
}

export interface NimiShellPreloadBridgeHandle {
  readonly routes: readonly NimiTunnelRouteRule[];
  readonly installed: boolean;
  attachTransport(transport: NimiShellTunnelTransport | null): void;
  getTransport(): NimiShellTunnelTransport | null;
  setUnavailable(reason: NimiShellPreloadUnavailableState | null): void;
  getUnavailable(): NimiShellPreloadUnavailableState | null;
  uninstall(): void;
}

interface PreloadTargetWindow {
  location: { readonly href: string; readonly origin: string };
  document?: Document;
  addEventListener?: EventTarget['addEventListener'];
  removeEventListener?: EventTarget['removeEventListener'];
  fetch: typeof fetch;
  EventSource?: typeof EventSource;
  WebSocket?: typeof WebSocket;
  [NIMI_PRELOAD_BRIDGE_KEY]?: NimiShellPreloadBridgeHandle;
}

interface PendingTransportWaiter {
  readonly resolve: (transport: NimiShellTunnelTransport) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup: () => void;
}

const DEFAULT_SSE_RETRY_MS = 1000;

function createAbortError(signal?: AbortSignal | null): unknown {
  if (signal?.reason !== undefined) return signal.reason;
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown, signal?: AbortSignal | null): boolean {
  if (signal?.aborted) return true;
  if (!error || typeof error !== 'object') return false;
  return (error as { name?: unknown }).name === 'AbortError';
}

function createFailClosed503Response(reason?: NimiShellPreloadUnavailableState | null): Response {
  return new Response(
    JSON.stringify({
      error: 'tunnel_unavailable',
      reasonCode: reason?.reasonCode || 'TUNNEL_UNAVAILABLE',
      message: reason?.message || 'App tunnel is currently unavailable.',
    }),
    {
      status: 503,
      statusText: 'Service Unavailable',
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      },
    },
  );
}

const ALLOWED_PREVIEW_SANDBOX_URLS = new Set<string>([
  'https://sandbox.nimi.xyz/frame',
  '/__nimi/sandbox/frame',
]);

export function sanitizePreviewSandboxUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return ALLOWED_PREVIEW_SANDBOX_URLS.has(value) ? value : undefined;
}

export function readBootstrapFromDocument(doc?: Document | null): NimiShellBootstrap | null {
  if (!doc) return null;
  const script = doc.getElementById('nimi-shell-bootstrap');
  if (!script || !script.textContent) return null;
  try {
    const parsed = JSON.parse(script.textContent);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
      if (Object.hasOwn(record, 'previewSandboxUrl')) {
        const validSandboxUrl = sanitizePreviewSandboxUrl(record.previewSandboxUrl);
        if (validSandboxUrl) {
          record.previewSandboxUrl = validSandboxUrl;
        } else {
          delete record.previewSandboxUrl;
        }
      }
      return record as NimiShellBootstrap;
    }
  } catch {
    // Ignore malformed bootstrap JSON and fail closed.
  }
  return null;
}

function bindEventHandlerProperty<TSelf extends EventTarget, TEvent extends Event>(
  self: TSelf,
  type: string,
): {
  get: () => ((this: TSelf, ev: TEvent) => unknown) | null;
  set: (fn: ((this: TSelf, ev: TEvent) => unknown) | null) => void;
} {
  let current: ((this: TSelf, ev: TEvent) => unknown) | null = null;
  let wrapper: EventListener | null = null;
  return {
    get: () => current,
    set: (fn) => {
      const next = typeof fn === 'function' ? fn : null;
      if (!next) {
        if (wrapper) {
          self.removeEventListener(type, wrapper);
          wrapper = null;
        }
        current = null;
        return;
      }
      current = next;
      if (!wrapper) {
        wrapper = function onEventWrapper(this: EventTarget, ev: Event) {
          current?.call(self, ev as TEvent);
        };
        self.addEventListener(type, wrapper);
      }
    },
  };
}

function isEventStreamContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const essence = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return essence === 'text/event-stream';
}

function createSseLineParser(options: {
  readonly origin: string;
  readonly getLastEventId: () => string;
  readonly setLastEventId: (id: string) => void;
  readonly setRetryMs: (ms: number) => void;
  readonly onEvent: (ev: MessageEvent) => void;
}) {
  let firstChunk = true;
  let pendingCr = false;
  let lineBuffer = '';
  let eventType = '';
  const dataLines: string[] = [];
  let lastEventIdBuffer = options.getLastEventId();

  const dispatchBufferedEvent = () => {
    if (dataLines.length === 0) {
      eventType = '';
      return;
    }
    const id = lastEventIdBuffer;
    options.setLastEventId(id);
    const type = eventType || 'message';
    const data = dataLines.join('\n');
    eventType = '';
    dataLines.length = 0;
    options.onEvent(new MessageEvent(type, { data, origin: options.origin, lastEventId: id }));
  };

  const processLine = (line: string) => {
    if (line === '') {
      dispatchBufferedEvent();
      return;
    }
    if (line.startsWith(':')) {
      return;
    }
    const colonIndex = line.indexOf(':');
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    const rawValue = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;
    if (field === 'event') {
      eventType = value;
    } else if (field === 'data') {
      dataLines.push(value);
    } else if (field === 'id') {
      if (!value.includes('\0')) {
        lastEventIdBuffer = value;
      }
    } else if (field === 'retry') {
      if (/^[0-9]+$/u.test(value)) {
        options.setRetryMs(Number.parseInt(value, 10));
      }
    }
  };

  return {
    feed(rawText: string) {
      if (!rawText) return;
      let text = rawText;
      if (firstChunk) {
        firstChunk = false;
        if (text.startsWith('\uFEFF')) {
          text = text.slice(1);
        }
      }
      let i = 0;
      if (pendingCr) {
        pendingCr = false;
        if (text.length > 0 && text[0] === '\n') {
          i = 1;
        }
      }
      let start = i;
      for (; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === '\n' || ch === '\r') {
          lineBuffer += text.slice(start, i);
          processLine(lineBuffer);
          lineBuffer = '';
          if (ch === '\r') {
            if (i + 1 < text.length) {
              if (text[i + 1] === '\n') {
                i += 1;
              }
            } else {
              pendingCr = true;
            }
          }
          start = i + 1;
        }
      }
      if (start < text.length) {
        lineBuffer += text.slice(start);
      }
    },
  };
}

function waitCancellable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    }, ms);
    (timer as unknown as { unref?: () => void }).unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function createEventSourceInstance(
  url: string,
  withCredentials: boolean,
  acquireTransport: (signal?: AbortSignal | null) => Promise<NimiShellTunnelTransport>,
  bridgeUninstallSignal: AbortSignal,
): EventSource {
  class TunnelEventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSED = 2;

    private _readyState = 0; // CONNECTING
    private _controller = new AbortController();
    private _lastEventId = '';
    private _retryMs = DEFAULT_SSE_RETRY_MS;
    private readonly _onopenProp = bindEventHandlerProperty<EventTarget, Event>(this, 'open');
    private readonly _onmessageProp = bindEventHandlerProperty<EventTarget, MessageEvent>(this, 'message');
    private readonly _onerrorProp = bindEventHandlerProperty<EventTarget, Event>(this, 'error');
    private readonly _onBridgeUninstall: () => void;

    constructor() {
      super();
      this._onBridgeUninstall = () => {
        this.close();
      };
      bridgeUninstallSignal.addEventListener('abort', this._onBridgeUninstall, { once: true });
      void this.connectLoop();
    }

    get url(): string {
      return url;
    }

    get withCredentials(): boolean {
      return withCredentials;
    }

    get readyState(): number {
      return this._readyState;
    }

    get onopen(): ((this: EventSource, ev: Event) => unknown) | null {
      return this._onopenProp.get() as ((this: EventSource, ev: Event) => unknown) | null;
    }

    set onopen(fn: ((this: EventSource, ev: Event) => unknown) | null) {
      this._onopenProp.set(fn as ((this: EventTarget, ev: Event) => unknown) | null);
    }

    get onmessage(): ((this: EventSource, ev: MessageEvent) => unknown) | null {
      return this._onmessageProp.get() as ((this: EventSource, ev: MessageEvent) => unknown) | null;
    }

    set onmessage(fn: ((this: EventSource, ev: MessageEvent) => unknown) | null) {
      this._onmessageProp.set(fn as ((this: EventTarget, ev: MessageEvent) => unknown) | null);
    }

    get onerror(): ((this: EventSource, ev: Event) => unknown) | null {
      return this._onerrorProp.get() as ((this: EventSource, ev: Event) => unknown) | null;
    }

    set onerror(fn: ((this: EventSource, ev: Event) => unknown) | null) {
      this._onerrorProp.set(fn as ((this: EventTarget, ev: Event) => unknown) | null);
    }

    close(): void {
      if (this._readyState === 2) return;
      this._readyState = 2;
      bridgeUninstallSignal.removeEventListener('abort', this._onBridgeUninstall);
      this._controller.abort(new DOMException('EventSource closed', 'AbortError'));
    }

    private failConnection(): void {
      if (this._readyState === 2) return;
      this._readyState = 2;
      bridgeUninstallSignal.removeEventListener('abort', this._onBridgeUninstall);
      this.dispatchEvent(new Event('error'));
    }

    private async connectLoop(): Promise<void> {
      const origin = new URL(url).origin;
      while (this._readyState !== 2 && !this._controller.signal.aborted) {
        let shouldReconnect = false;
        try {
          const transport = await acquireTransport(this._controller.signal);
          if (this._readyState === 2 || this._controller.signal.aborted) return;

          const headers: Record<string, string> = {
            Accept: 'text/event-stream',
            'Cache-Control': 'no-cache',
          };
          if (this._lastEventId) {
            headers['Last-Event-ID'] = this._lastEventId;
          }

          const response = await transport.fetch(url, {
            method: 'GET',
            headers,
            signal: this._controller.signal,
          });
          if (this._readyState === 2 || this._controller.signal.aborted) {
            await response.body?.cancel().catch(() => undefined);
            return;
          }

          if (response.status === 204 || (response.status >= 400 && response.status < 500)) {
            await response.body?.cancel().catch(() => undefined);
            this.failConnection();
            return;
          }

          if (response.status >= 500 || response.status !== 200) {
            await response.body?.cancel().catch(() => undefined);
            shouldReconnect = true;
          } else if (!isEventStreamContentType(response.headers.get('content-type'))) {
            await response.body?.cancel().catch(() => undefined);
            this.failConnection();
            return;
          } else {
            this._readyState = 1; // OPEN
            this.dispatchEvent(new Event('open'));
            if (this._readyState === 2 || this._controller.signal.aborted) {
              await response.body?.cancel().catch(() => undefined);
              return;
            }

            const parser = createSseLineParser({
              origin,
              getLastEventId: () => this._lastEventId,
              setLastEventId: (id) => {
                this._lastEventId = id;
              },
              setRetryMs: (ms) => {
                this._retryMs = ms;
              },
              onEvent: (ev) => {
                if (this._readyState !== 2) {
                  this.dispatchEvent(ev);
                }
              },
            });

            const reader = response.body?.getReader();
            if (!reader) {
              const text = await response.text();
              if (this._readyState === 2 || this._controller.signal.aborted) return;
              parser.feed(text);
              // Do NOT dispatch unterminated trailing buffers at EOF; reconnect per SSE spec.
              shouldReconnect = true;
            } else {
              const decoder = new TextDecoder();
              for (;;) {
                const { done, value } = await reader.read();
                if (this._readyState === 2 || this._controller.signal.aborted) {
                  await reader.cancel().catch(() => undefined);
                  return;
                }
                if (value && value.byteLength > 0) {
                  const decoded = decoder.decode(value, { stream: !done });
                  if (decoded) parser.feed(decoded);
                }
                if (done) {
                  // Flush any remaining buffered bytes in TextDecoder on EOF,
                  // without dispatching unterminated SSE events lacking a blank line.
                  const tail = decoder.decode();
                  if (tail) parser.feed(tail);
                  break;
                }
              }
              shouldReconnect = true;
            }
          }
        } catch {
          if (this._readyState === 2 || this._controller.signal.aborted) {
            return;
          }
          shouldReconnect = true;
        }

        if (!shouldReconnect || this._readyState === 2 || this._controller.signal.aborted) {
          return;
        }

        this._readyState = 0; // CONNECTING
        this.dispatchEvent(new Event('error'));
        if (this._readyState === 2 || this._controller.signal.aborted) {
          return;
        }

        const waited = await waitCancellable(this._retryMs, this._controller.signal);
        if (!waited) {
          return;
        }
      }
    }
  }

  return new TunnelEventSource() as unknown as EventSource;
}

type OutboundQueueEntry =
  | { readonly kind: 'sync'; readonly data: string | Uint8Array; readonly byteLength: number }
  | { readonly kind: 'blob'; readonly blob: Blob; readonly byteLength: number }
  | { readonly kind: 'close'; readonly code: number; readonly reason: string };

let cachedUtf8Encoder: TextEncoder | null | undefined;

function utf8ByteLength(text: string): number {
  if (cachedUtf8Encoder === undefined) {
    cachedUtf8Encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  }
  return cachedUtf8Encoder ? cachedUtf8Encoder.encode(text).byteLength : text.length;
}

function createTunnelWebSocketInstance(
  url: string,
  protocols: readonly string[],
  acquireTransport: (signal?: AbortSignal | null) => Promise<NimiShellTunnelTransport>,
  generation: AbortSignal,
): WebSocket {
  class TunnelWebSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;

    private _readyState = 0; // CONNECTING
    private _protocol = '';
    private _extensions = '';
    private _binaryType: BinaryType = 'blob';
    private _channel: NimiShellTunnelWebSocketChannel | null = null;
    private readonly _controller = new AbortController();
    private readonly _unsubscribers: Array<() => void> = [];
    private readonly _outboundQueue: OutboundQueueEntry[] = [];
    private _drainingQueue = false;
    private _queuedBytes = 0;
    private readonly _onopenProp = bindEventHandlerProperty<EventTarget, Event>(this, 'open');
    private readonly _onmessageProp = bindEventHandlerProperty<EventTarget, MessageEvent>(this, 'message');
    private readonly _onerrorProp = bindEventHandlerProperty<EventTarget, Event>(this, 'error');
    private readonly _oncloseProp = bindEventHandlerProperty<EventTarget, CloseEvent>(this, 'close');

    constructor() {
      super();
      generation.addEventListener('abort', this.endGeneration, { once: true });
      void this.connect();
    }

    get url(): string {
      return url;
    }

    get readyState(): number {
      return this._readyState;
    }

    get bufferedAmount(): number {
      return (this._channel?.bufferedAmount ?? 0) + this._queuedBytes;
    }

    get protocol(): string {
      return this._protocol;
    }

    get extensions(): string {
      return this._extensions;
    }

    get binaryType(): BinaryType {
      return this._binaryType;
    }

    set binaryType(value: BinaryType) {
      if (value === 'blob' || value === 'arraybuffer') {
        this._binaryType = value;
      }
    }

    get onopen(): ((this: WebSocket, ev: Event) => unknown) | null {
      return this._onopenProp.get() as ((this: WebSocket, ev: Event) => unknown) | null;
    }

    set onopen(fn: ((this: WebSocket, ev: Event) => unknown) | null) {
      this._onopenProp.set(fn as ((this: EventTarget, ev: Event) => unknown) | null);
    }

    get onmessage(): ((this: WebSocket, ev: MessageEvent) => unknown) | null {
      return this._onmessageProp.get() as ((this: WebSocket, ev: MessageEvent) => unknown) | null;
    }

    set onmessage(fn: ((this: WebSocket, ev: MessageEvent) => unknown) | null) {
      this._onmessageProp.set(fn as ((this: EventTarget, ev: MessageEvent) => unknown) | null);
    }

    get onerror(): ((this: WebSocket, ev: Event) => unknown) | null {
      return this._onerrorProp.get() as ((this: WebSocket, ev: Event) => unknown) | null;
    }

    set onerror(fn: ((this: WebSocket, ev: Event) => unknown) | null) {
      this._onerrorProp.set(fn as ((this: EventTarget, ev: Event) => unknown) | null);
    }

    get onclose(): ((this: WebSocket, ev: CloseEvent) => unknown) | null {
      return this._oncloseProp.get() as ((this: WebSocket, ev: CloseEvent) => unknown) | null;
    }

    set onclose(fn: ((this: WebSocket, ev: CloseEvent) => unknown) | null) {
      this._oncloseProp.set(fn as ((this: EventTarget, ev: CloseEvent) => unknown) | null);
    }

    send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
      if (this._readyState !== 1 || !this._channel) {
        throw new DOMException('WebSocket is not open.', 'InvalidStateError');
      }

      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        const size = data.size;
        this._queuedBytes += size;
        this._outboundQueue.push({ kind: 'blob', blob: data, byteLength: size });
        this.drainOutboundQueue();
        return;
      }

      let normalized: string | Uint8Array;
      let byteLength: number;
      if (typeof data === 'string') {
        normalized = data;
        byteLength = utf8ByteLength(data);
      } else if (data instanceof Uint8Array) {
        normalized = this._drainingQueue || this._outboundQueue.length > 0 ? new Uint8Array(data) : data;
        byteLength = data.byteLength;
      } else if (ArrayBuffer.isView(data)) {
        const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        normalized = this._drainingQueue || this._outboundQueue.length > 0 ? new Uint8Array(view) : view;
        byteLength = view.byteLength;
      } else if (data instanceof ArrayBuffer) {
        const view = new Uint8Array(data);
        normalized = this._drainingQueue || this._outboundQueue.length > 0 ? new Uint8Array(view) : view;
        byteLength = view.byteLength;
      } else {
        normalized = String(data);
        byteLength = utf8ByteLength(normalized);
      }

      if (!this._drainingQueue && this._outboundQueue.length === 0) {
        this._channel.send(normalized);
        return;
      }

      this._queuedBytes += byteLength;
      this._outboundQueue.push({ kind: 'sync', data: normalized, byteLength });
      this.drainOutboundQueue();
    }

    close(code = 1000, reason = ''): void {
      if (this._readyState === 2 || this._readyState === 3) return;
      this._readyState = 2; // CLOSING
      if (this._channel && (this._drainingQueue || this._outboundQueue.length > 0)) {
        this._outboundQueue.push({ kind: 'close', code, reason });
        this.drainOutboundQueue();
        return;
      }
      this.performImmediateClose(code, reason);
    }

    private performImmediateClose(code: number, reason: string): void {
      if (this._channel) {
        try {
          // Send a clean WebSocket CLOSE frame and let the SDK channel's `onClose`
          // callback (peer CLOSE, handshake timeout, or abnormal close) finish closing
          // without aborting the controller or emitting RESET(CANCELLED).
          this._channel.close(code, reason);
        } catch {
          this.finishClose(1006, 'close-failed', false);
        }
      } else {
        this._controller.abort(new DOMException('WebSocket closed', 'AbortError'));
        this.finishClose(code, reason, false);
      }
    }

    private drainOutboundQueue(): void {
      if (this._drainingQueue) return;
      this._drainingQueue = true;
      void (async () => {
        try {
          while (this._outboundQueue.length > 0) {
            const entry = this._outboundQueue.shift()!;
            if (entry.kind === 'blob') {
              try {
                const buf = await entry.blob.arrayBuffer();
                this._queuedBytes = Math.max(0, this._queuedBytes - entry.byteLength);
                if (this._readyState !== 3 && this._channel) {
                  this._channel.send(new Uint8Array(buf));
                }
              } catch {
                this._queuedBytes = Math.max(0, this._queuedBytes - entry.byteLength);
              }
            } else if (entry.kind === 'sync') {
              this._queuedBytes = Math.max(0, this._queuedBytes - entry.byteLength);
              if (this._readyState !== 3 && this._channel) {
                try {
                  this._channel.send(entry.data);
                } catch {
                  // Channel closed concurrently while draining queued outbound frames.
                }
              }
            } else if (entry.kind === 'close') {
              this._outboundQueue.length = 0;
              this._queuedBytes = 0;
              if (this._readyState !== 3) {
                this.performImmediateClose(entry.code, entry.reason);
              }
              break;
            }
          }
        } finally {
          this._drainingQueue = false;
          if (this._outboundQueue.length > 0 && this._readyState !== 3) {
            this.drainOutboundQueue();
          }
        }
      })();
    }

    private readonly endGeneration = () => {
      this._readyState = this.CLOSING;
      try {
        this._channel?.close(1001, 'Going away');
      } catch {
        // The transport may already have disposed this channel.
      } finally {
        this._controller.abort();
        this.finishClose(1001, 'Going away', false);
      }
    };

    private cleanup(): void {
      generation.removeEventListener('abort', this.endGeneration);
      this._channel = null;
      for (const off of this._unsubscribers.splice(0)) off();
      this._outboundQueue.length = 0;
      this._queuedBytes = 0;
    }

    private finishClose(code: number, reason: string, wasClean: boolean): void {
      if (this._readyState === 3) return;
      this._readyState = 3; // CLOSED
      this.cleanup();
      const closeEvent =
        typeof CloseEvent === 'function'
          ? new CloseEvent('close', { code, reason, wasClean })
          : Object.assign(new Event('close'), { code, reason, wasClean });
      this.dispatchEvent(closeEvent);
    }

    private async connect(): Promise<void> {
      try {
        const transport = await acquireTransport(this._controller.signal);
        if (this._readyState >= 2 || this._controller.signal.aborted) return;
        if (typeof transport.openWebSocket !== 'function') {
          throw new Error('Tunnel transport does not support WebSocket channels.');
        }
        const opened = await transport.openWebSocket({ url, protocols, signal: this._controller.signal });
        if (this._readyState >= 2 || this._controller.signal.aborted) {
          opened.close(1000, 'closed');
          return;
        }
        this._channel = opened;
        this._protocol = opened.protocol;
        this._extensions = opened.extensions;
        const handleOpen = () => {
          if (this._readyState !== 0) return;
          this._protocol = opened.protocol;
          this._extensions = opened.extensions;
          this._readyState = 1; // OPEN
          this.dispatchEvent(new Event('open'));
        };
        this._unsubscribers.push(
          opened.onOpen(handleOpen),
          opened.onMessage((payload) => {
            if (this._readyState !== 1) return;
            let messageData: unknown = payload;
            if (payload instanceof Uint8Array) {
              if (this._binaryType === 'arraybuffer') {
                messageData = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
              } else if (typeof Blob !== 'undefined') {
                messageData = new Blob([new Uint8Array(payload)]);
              }
            }
            this.dispatchEvent(new MessageEvent('message', { data: messageData, origin: new URL(url).origin }));
          }),
          opened.onError(() => {
            if (this._readyState === 3) return;
            this.dispatchEvent(new Event('error'));
          }),
          opened.onClose((code, reason, wasClean) => {
            this.finishClose(code, reason, wasClean);
          }),
        );
        if (opened.readyState === 'open') {
          handleOpen();
        }
      } catch {
        if (this._readyState < 2) {
          this.dispatchEvent(new Event('error'));
          this.finishClose(1006, 'connection-failed', false);
        }
      }
    }
  }

  return new TunnelWebSocket() as unknown as WebSocket;
}

/**
 * Installs the locked `1A` single-track blocking preload bridge (`fetch`,
 * `EventSource`, and `WebSocket` factory proxy — NEVER `class extends WebSocket`)
 * onto the target browser window.
 */
export function installNimiShellPreload(
  targetWindow: PreloadTargetWindow,
  options?: {
    readonly routes?: readonly NimiTunnelRouteRule[];
    readonly bootstrap?: NimiShellBootstrap | null;
  },
): NimiShellPreloadBridgeHandle {
  const existing = targetWindow[NIMI_PRELOAD_BRIDGE_KEY];
  if (existing?.installed) {
    return existing;
  }

  const bootstrap = options?.bootstrap ?? readBootstrapFromDocument(targetWindow.document);
  const routes: readonly NimiTunnelRouteRule[] = Object.freeze([
    ...(options?.routes ?? bootstrap?.remoteAccess?.routes ?? []),
  ]);

  const nativeFetch = targetWindow.fetch.bind(targetWindow);
  const NativeEventSource = targetWindow.EventSource;
  const NativeWebSocket = targetWindow.WebSocket;

  let activeTransport: NimiShellTunnelTransport | null = null;
  let unavailableReason: NimiShellPreloadUnavailableState | null = null;
  let installed = true;
  const uninstallController = new AbortController();
  let socketGeneration = new AbortController();
  const endSocketGeneration = () => {
    socketGeneration.abort();
    socketGeneration = new AbortController();
  };
  const page = targetWindow.document?.defaultView ?? targetWindow;
  page.addEventListener?.('pagehide', endSocketGeneration);
  const waiters = new Set<PendingTransportWaiter>();

  function acquireTransport(signal?: AbortSignal | null): Promise<NimiShellTunnelTransport> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }
    if (activeTransport) {
      return Promise.resolve(activeTransport);
    }
    if (unavailableReason) {
      return Promise.reject(new Error(unavailableReason.message || 'App tunnel is currently unavailable.'));
    }
    return new Promise<NimiShellTunnelTransport>((resolve, reject) => {
      const onAbort = () => {
        waiter.cleanup();
        reject(createAbortError(signal));
      };
      const waiter: PendingTransportWaiter = {
        resolve(transport) {
          waiter.cleanup();
          resolve(transport);
        },
        reject(error) {
          waiter.cleanup();
          reject(error);
        },
        cleanup() {
          waiters.delete(waiter);
          signal?.removeEventListener('abort', onAbort);
        },
      };
      waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function currentBaseUrl(): URL {
    return new URL(targetWindow.location.href);
  }

  // 1. Single-track `window.fetch` proxy
  const proxiedFetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const baseUrl = currentBaseUrl();
    const resolvedUrl = resolveRequestUrl(input, baseUrl.href);
    const method =
      init?.method
      ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');

    if (
      !resolvedUrl
      || !matchesTunnelRoute({ url: resolvedUrl, baseUrl, method, kind: 'http', routes })
    ) {
      return nativeFetch(input, init);
    }

    const requestSignal =
      init?.signal
      ?? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);

    if (requestSignal?.aborted) {
      throw createAbortError(requestSignal);
    }
    const forwardedInput: RequestInfo | URL = typeof input === 'string' ? resolvedUrl.href : input;
    if (!activeTransport && unavailableReason) return createFailClosed503Response(unavailableReason);
    try {
      const transport = activeTransport ?? await acquireTransport(requestSignal);
      if (requestSignal?.aborted) throw createAbortError(requestSignal);
      return await transport.fetch(forwardedInput, init);
    } catch (error) {
      if (isAbortError(error, requestSignal)) throw error;
      const detail = error as { reasonCode?: string; message?: string } | null;
      return createFailClosed503Response(unavailableReason ?? {
        reasonCode: detail?.reasonCode,
        message: typeof detail?.message === 'string' ? detail.message : String(error),
      });
    }
  };

  targetWindow.fetch = proxiedFetch;

  // 2. Single-track `window.EventSource` factory proxy
  if (typeof NativeEventSource === 'function') {
    const ProxiedEventSource = function NimiEventSourceProxy(
      this: unknown,
      url: string | URL,
      eventSourceInitDict?: EventSourceInit,
    ): EventSource {
      const baseUrl = currentBaseUrl();
      const resolvedUrl = resolveRequestUrl(url, baseUrl.href);
      if (
        !resolvedUrl
        || !matchesTunnelRoute({ url: resolvedUrl, baseUrl, method: 'GET', kind: 'http', routes })
      ) {
        return new NativeEventSource(url, eventSourceInitDict);
      }
      return createEventSourceInstance(
        resolvedUrl.href,
        Boolean(eventSourceInitDict?.withCredentials),
        acquireTransport,
        socketGeneration.signal,
      );
    } as unknown as typeof EventSource;

    Object.defineProperties(ProxiedEventSource, {
      CONNECTING: { value: 0, enumerable: true },
      OPEN: { value: 1, enumerable: true },
      CLOSED: { value: 2, enumerable: true },
    });
    targetWindow.EventSource = ProxiedEventSource;
  }

  // 3. Single-track `window.WebSocket` FACTORY proxy (NEVER `class extends WebSocket`!)
  if (typeof NativeWebSocket === 'function') {
    const ProxiedWebSocket = function NimiWebSocketProxy(
      this: unknown,
      url: string | URL,
      protocols?: string | string[],
    ): WebSocket {
      const baseUrl = currentBaseUrl();
      const resolvedUrl = resolveRequestUrl(url, baseUrl.href);
      if (
        !resolvedUrl
        || !matchesTunnelRoute({ url: resolvedUrl, baseUrl, kind: 'websocket', routes })
      ) {
        return protocols === undefined
          ? new NativeWebSocket(url)
          : new NativeWebSocket(url, protocols);
      }
      const normalizedProtocols =
        protocols === undefined
          ? []
          : Array.isArray(protocols)
            ? protocols
            : [protocols];
      return createTunnelWebSocketInstance(resolvedUrl.href, normalizedProtocols, acquireTransport, socketGeneration.signal);
    } as unknown as typeof WebSocket;

    Object.defineProperties(ProxiedWebSocket, {
      CONNECTING: { value: 0, enumerable: true },
      OPEN: { value: 1, enumerable: true },
      CLOSING: { value: 2, enumerable: true },
      CLOSED: { value: 3, enumerable: true },
    });
    targetWindow.WebSocket = ProxiedWebSocket;
  }

  const handle: NimiShellPreloadBridgeHandle = Object.freeze({
    routes,
    get installed() {
      return installed;
    },
    attachTransport(transport: NimiShellTunnelTransport | null) {
      if (activeTransport && activeTransport !== transport) endSocketGeneration();
      activeTransport = transport;
      if (transport) {
        unavailableReason = null;
        for (const waiter of [...waiters]) {
          waiter.resolve(transport);
        }
      }
    },
    getTransport() {
      return activeTransport;
    },
    setUnavailable(reason: NimiShellPreloadUnavailableState | null) {
      unavailableReason = reason ? Object.freeze({ ...reason }) : null;
      if (unavailableReason && !activeTransport) {
        const error = new Error(unavailableReason.message || 'App tunnel is currently unavailable.');
        for (const waiter of [...waiters]) {
          waiter.reject(error);
        }
      }
    },
    getUnavailable() {
      return unavailableReason;
    },
    uninstall() {
      if (!installed) return;
      installed = false;
      page.removeEventListener?.('pagehide', endSocketGeneration);
      endSocketGeneration();
      activeTransport = null;
      unavailableReason = null;
      uninstallController.abort(new DOMException('Bridge uninstalled', 'AbortError'));
      for (const waiter of [...waiters]) {
        waiter.reject(new Error('Nimi shell preload bridge was uninstalled.'));
      }
      targetWindow.fetch = nativeFetch;
      if (NativeEventSource) targetWindow.EventSource = NativeEventSource;
      if (NativeWebSocket) targetWindow.WebSocket = NativeWebSocket;
      delete targetWindow[NIMI_PRELOAD_BRIDGE_KEY];
    },
  });

  targetWindow[NIMI_PRELOAD_BRIDGE_KEY] = handle;
  return handle;
}
