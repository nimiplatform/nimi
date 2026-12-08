import {
  RemoteAppWakeStatus,
  RemoteTunnelFrame,
  RemoteTunnelFrameKind,
  type RemoteTunnelHeader,
  RemoteTunnelResetCode,
  RemoteTunnelStreamKind,
  RemoteTunnelWebSocketOpcode,
} from '../core-generated/runtime-protobuf/runtime/v1/remote_access.js';
import { ReasonCode } from '../core-generated/runtime-protobuf/runtime/v1/common.js';
import type { RuntimeTypedCallOptions, RuntimeTypedClient } from '../core-generated/runtime-typed-client.js';
import { createNimiError } from '../types/index.js';
import type { RuntimeDataChannel } from './remote-data-channel.js';

export {
  RemoteAppWakeStatus,
  RemoteTunnelFrame,
  RemoteTunnelFrameKind,
  RemoteTunnelResetCode,
  RemoteTunnelStreamKind,
  RemoteTunnelWebSocketOpcode,
  type RemoteTunnelHeader,
};

export function encodeRemoteTunnelFrame(frame: Partial<RemoteTunnelFrame>): Uint8Array {
  return RemoteTunnelFrame.toBinary(RemoteTunnelFrame.create(frame));
}

export function decodeRemoteTunnelFrame(bytes: Uint8Array): RemoteTunnelFrame {
  return RemoteTunnelFrame.fromBinary(bytes, { readUnknownField: 'throw' });
}

export const REMOTE_TUNNEL_CHANNEL_LABEL = 'nimi-app-tunnel-v1';
export const REMOTE_TUNNEL_CHANNEL_PROTOCOL = 'nimi-app-tunnel-protobuf-v1';
export const REMOTE_TUNNEL_BUFFER_LOW_THRESHOLD = 64 * 1024;
export const REMOTE_TUNNEL_MAX_BUFFERED_BYTES = 256 * 1024;
export const REMOTE_TUNNEL_INITIAL_WINDOW_BYTES = 256 * 1024;
export const REMOTE_TUNNEL_CREDIT_LOW_WATERMARK = 64 * 1024;
export const REMOTE_TUNNEL_CHUNK_BYTES = 16 * 1024;
export const REMOTE_TUNNEL_MAX_FRAME_BYTES = 1024 * 1024;
export const REMOTE_TUNNEL_MAX_ACTIVE_STREAMS = 128;

const DEFAULT_CHANNEL_OPEN_TIMEOUT_MS = 15_000;
const DEFAULT_WAKE_TIMEOUT_MS = 20_000;
const WS_CONTROL_FRAME_MAX_PAYLOAD_BYTES = 125;
const NULL_BODY_HTTP_STATUSES = new Set([204, 205, 304]);

const STRIPPED_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'cookie',
  'authorization',
  'origin',
  'referer',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
]);

export interface RemoteAppTunnelStatus {
  readonly tunnelReady: boolean;
  readonly appRunning: boolean;
  readonly wakePolicyEnabled: boolean;
  readonly desktopHomeAvailable: boolean;
}

export type RemoteAppWakeStatusName =
  | 'READY'
  | 'WAKE_DISABLED'
  | 'DESKTOP_HOME_UNAVAILABLE'
  | 'LAUNCH_FAILED'
  | 'TIMED_OUT'
  | 'UNSPECIFIED';

export interface RemoteAppWakeResult {
  readonly status: RemoteAppWakeStatusName;
  readonly reasonCode: string;
  readonly detail: string;
}

export interface RemoteTunnelWebSocketOpenOptions {
  readonly signal?: AbortSignal;
}

export interface RemoteTunnelWebSocketChannel {
  readonly streamId: number;
  readonly url: string;
  readonly readyState: 'connecting' | 'open' | 'closing' | 'closed';
  readonly protocol: string;
  readonly extensions: string;
  readonly bufferedAmount: number;
  send(data: string | Uint8Array | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onOpen(listener: () => void): () => void;
  onMessage(listener: (data: string | Uint8Array) => void): () => void;
  onError(listener: (error: unknown) => void): () => void;
  onClose(listener: (code: number, reason: string, wasClean: boolean) => void): () => void;
}

export interface RuntimeTunnelChannelTransportOptions {
  readonly isSessionActive?: () => boolean;
  readonly baseUrl?: string;
  readonly initialWindowBytes?: number;
  readonly creditLowWatermarkBytes?: number;
  readonly maxBufferedBytes?: number;
  readonly openTimeoutMs?: number;
  readonly wsCloseHandshakeTimeoutMs?: number;
}

export interface RemoteTunnelClient {
  readonly active: boolean;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  openWebSocket(
    url: string | URL,
    protocols?: string | readonly string[],
    options?: RemoteTunnelWebSocketOpenOptions,
  ): Promise<RemoteTunnelWebSocketChannel>;
  getStatus(options?: RuntimeTypedCallOptions): Promise<RemoteAppTunnelStatus>;
  requestWake(options?: RuntimeTypedCallOptions): Promise<RemoteAppWakeResult>;
  close(reason?: unknown): void;
}

interface OutboundDataEntry {
  readonly streamId: number;
  readonly frame: RemoteTunnelFrame;
  readonly onSent?: () => void;
}

interface WsOutboundMessage {
  readonly opcode: RemoteTunnelWebSocketOpcode.TEXT | RemoteTunnelWebSocketOpcode.BINARY;
  readonly bytes: Uint8Array;
}

interface ActiveTunnelStream {
  readonly id: number;
  readonly kind: RemoteTunnelStreamKind;
  readonly method: string;
  readonly url: string;
  readonly abortController: AbortController;
  readonly cleanup: Array<() => void>;
  closed: boolean;
  localEnded: boolean;
  remoteEnded: boolean;
  headReceived: boolean;
  sendWindow: number;
  sendCreditWake?: () => void;
  receiveWindowRemaining: number;
  consumedUncreditedBytes: number;
  // HTTP state
  resolveHead?: (response: Response) => void;
  rejectHead?: (error: unknown) => void;
  rxQueue: Uint8Array[];
  rxQueuedBytes: number;
  rxError?: unknown;
  rxWake?: () => void;
  uploadReader?: ReadableStreamDefaultReader<Uint8Array>;
  // WebSocket state
  wsState: 'connecting' | 'open' | 'closing' | 'closed';
  wsProtocol: string;
  wsExtensions: string;
  wsPendingBytes: number;
  wsOutboundQueue: WsOutboundMessage[];
  wsPumping: boolean;
  wsPendingClose?: { readonly code: number; readonly reason: string };
  wsCloseSent: boolean;
  wsCloseTimer?: ReturnType<typeof setTimeout>;
  wsFragmentOpcode: RemoteTunnelWebSocketOpcode | null;
  wsFragments: Uint8Array[];
  wsEarlyMessages: Array<string | Uint8Array>;
  wsClosedInfo?: { readonly code: number; readonly reason: string; readonly wasClean: boolean };
  wsOpenListeners: Set<() => void>;
  wsMessageListeners: Set<(data: string | Uint8Array) => void>;
  wsErrorListeners: Set<(error: unknown) => void>;
  wsCloseListeners: Set<(code: number, reason: string, wasClean: boolean) => void>;
}

/** Reads the bound local App tunnel status over DC1 without exposing local paths or selectors. */
export async function getRemoteAppTunnelStatus(
  runtime: Pick<RuntimeTypedClient, 'getRemoteAppTunnelStatus'>,
  options?: RuntimeTypedCallOptions,
): Promise<RemoteAppTunnelStatus> {
  const response = await runtime.getRemoteAppTunnelStatus({}, options);
  return Object.freeze({
    tunnelReady: Boolean(response.tunnelReady),
    appRunning: Boolean(response.appRunning),
    wakePolicyEnabled: Boolean(response.wakePolicyEnabled),
    desktopHomeAvailable: Boolean(response.desktopHomeAvailable),
  });
}

/** Triggers an explicit user-initiated remote App wake over DC1. */
export async function requestRemoteAppWake(
  runtime: Pick<RuntimeTypedClient, 'requestRemoteAppWake'>,
  options?: RuntimeTypedCallOptions,
): Promise<RemoteAppWakeResult> {
  const response = await runtime.requestRemoteAppWake(
    {},
    {
      ...options,
      timeoutMs: options?.timeoutMs ?? DEFAULT_WAKE_TIMEOUT_MS,
    },
  );
  return Object.freeze({
    status: projectWakeStatus(response.status),
    reasonCode: ReasonCode[response.reasonCode] || 'REASON_CODE_UNSPECIFIED',
    detail: response.detail || '',
  });
}

// @nimi-authority: rule.nimi.runtime.remote-access.direct-transport
/**
 * WebRTC DataChannel DC2 (`nimi-app-tunnel-v1`) multiplexed HTTP/SSE/WebSocket
 * transport using canonical 6-kind `nimi.runtime.v1.RemoteTunnelFrame` framing
 * and bidirectional byte-based `CREDIT` flow control.
 *
 * Closing or resetting DC2 NEVER closes DC1 (`nimi-runtime-v1`).
 */
export class RuntimeTunnelChannelTransport {
  readonly #channel: RuntimeDataChannel;
  readonly #isSessionActive: () => boolean;
  readonly #baseUrl: string;
  readonly #initialWindowBytes: number;
  readonly #creditLowWatermarkBytes: number;
  readonly #maxBufferedBytes: number;
  readonly #openTimeoutMs: number;
  readonly #wsCloseHandshakeTimeoutMs: number;
  readonly #streams = new Map<number, ActiveTunnelStream>();
  readonly #controlQueue: RemoteTunnelFrame[] = [];
  readonly #dataQueue: OutboundDataEntry[] = [];
  readonly #dispose: Array<() => void>;
  readonly #closedController = new AbortController();
  #nextStreamId = 1;
  #closed = false;
  #goawayReceived = false;
  #goawaySent = false;
  #writing = false;
  #writeWake?: () => void;

  constructor(channel: RuntimeDataChannel, options: RuntimeTunnelChannelTransportOptions = {}) {
    this.#channel = channel;
    this.#isSessionActive = options.isSessionActive ?? (() => true);
    this.#baseUrl = options.baseUrl ?? defaultBaseUrl();
    const initialWindow = options.initialWindowBytes ?? REMOTE_TUNNEL_INITIAL_WINDOW_BYTES;
    if (!Number.isInteger(initialWindow) || initialWindow <= 0 || initialWindow > REMOTE_TUNNEL_INITIAL_WINDOW_BYTES) {
      throw tunnelProtocolError('Tunnel initial receive window must be between 1 and 262144 bytes.');
    }
    const lowWatermark = options.creditLowWatermarkBytes ?? REMOTE_TUNNEL_CREDIT_LOW_WATERMARK;
    if (!Number.isInteger(lowWatermark) || lowWatermark <= 0 || lowWatermark > initialWindow) {
      throw tunnelProtocolError('Tunnel credit low-watermark must be within the initial receive window.');
    }
    this.#initialWindowBytes = initialWindow;
    this.#creditLowWatermarkBytes = lowWatermark;
    this.#maxBufferedBytes = options.maxBufferedBytes ?? REMOTE_TUNNEL_MAX_BUFFERED_BYTES;
    this.#openTimeoutMs = options.openTimeoutMs ?? DEFAULT_CHANNEL_OPEN_TIMEOUT_MS;
    this.#wsCloseHandshakeTimeoutMs = options.wsCloseHandshakeTimeoutMs ?? 2_000;

    this.#dispose = [
      channel.onMessage((bytes) => this.#receive(bytes)),
      channel.onClose(() => this.close()),
      channel.onOpen(() => this.#kickWriter()),
      channel.onBufferLow(() => this.#wakeWriter()),
    ];
  }

  get closed(): boolean {
    return this.#closed;
  }

  get readyState(): string {
    return this.#closed ? 'closed' : this.#channel.readyState;
  }

  get goawayReceived(): boolean {
    return this.#goawayReceived;
  }

  get activeStreamCount(): number {
    return this.#streams.size;
  }

  get signal(): AbortSignal {
    return this.#closedController.signal;
  }

  /** Closes DC2 and aborts all in-flight tunnel streams without affecting DC1. */
  close(reason: unknown = tunnelUnavailable()): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#closedController.abort();
    for (const off of this.#dispose.splice(0)) off();
    this.#controlQueue.length = 0;
    this.#dataQueue.length = 0;
    this.#wakeWriter();
    for (const stream of [...this.#streams.values()]) {
      this.#failStream(stream, reason, RemoteTunnelResetCode.HOST_DISCONNECTED, false);
    }
    this.#streams.clear();
    try {
      this.#channel.close();
    } catch {
      // Closing an already closed DataChannel is a no-op.
    }
  }

  /** Sends a graceful GOAWAY frame preempting queued DATA frames. */
  sendGoaway(lastStreamId = Math.max(0, this.#nextStreamId - 1), detail = ''): void {
    if (this.#closed || this.#goawaySent) return;
    this.#goawaySent = true;
    this.#enqueueControl(
      RemoteTunnelFrame.create({
        kind: RemoteTunnelFrameKind.GOAWAY,
        lastStreamId,
        detail,
      }),
    );
  }

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const requestSignal = init?.signal ?? (isRequestLike(input) ? input.signal : undefined);
    if (requestSignal?.aborted) {
      throw createAbortError(requestSignal);
    }
    await this.#ensureChannelOpen(requestSignal);
    if (requestSignal?.aborted) {
      throw createAbortError(requestSignal);
    }

    const resolvedUrl = resolveTunnelUrl(input, this.#baseUrl);
    const method = (init?.method ?? (isRequestLike(input) ? input.method : 'GET')).toUpperCase();
    const { headers, bodySource } = await extractHttpRequestParts(input, init, method);

    const stream = this.#allocateStream(RemoteTunnelStreamKind.HTTP, method, resolvedUrl.href);
    const hasBody = bodySource !== null;

    const headPromise = new Promise<Response>((resolve, reject) => {
      stream.resolveHead = resolve;
      stream.rejectHead = reject;
    });

    if (requestSignal) {
      const onAbort = () => {
        const abortError = createAbortError(requestSignal);
        this.#abortStreamByCaller(stream, abortError);
      };
      if (requestSignal.aborted) {
        onAbort();
        return headPromise;
      }
      requestSignal.addEventListener('abort', onAbort, { once: true });
      stream.cleanup.push(() => requestSignal.removeEventListener('abort', onAbort));
    }

    if (!hasBody) {
      stream.localEnded = true;
    }

    this.#enqueueData(
      stream.id,
      RemoteTunnelFrame.create({
        kind: RemoteTunnelFrameKind.OPEN,
        streamId: stream.id,
        streamKind: RemoteTunnelStreamKind.HTTP,
        method,
        pathAndQuery: `${resolvedUrl.pathname}${resolvedUrl.search}`,
        headers,
        initialReceiveWindowBytes: this.#initialWindowBytes,
        endOfStream: !hasBody,
      }),
    );

    if (bodySource) {
      void this.#pumpHttpUpload(stream, bodySource);
    }

    return headPromise;
  }

  async openWebSocket(
    url: string | URL,
    protocols?: string | readonly string[],
    options?: RemoteTunnelWebSocketOpenOptions,
  ): Promise<RemoteTunnelWebSocketChannel> {
    const signal = options?.signal;
    if (signal?.aborted) {
      throw createAbortError(signal);
    }
    await this.#ensureChannelOpen(signal);
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    const resolvedUrl = resolveTunnelUrl(url, this.#baseUrl);
    const protocolList =
      protocols === undefined
        ? []
        : typeof protocols === 'string'
          ? [protocols]
          : [...protocols].filter((entry) => typeof entry === 'string' && entry.trim().length > 0);

    const headers: RemoteTunnelHeader[] = [];
    if (protocolList.length > 0) {
      headers.push({ name: 'sec-websocket-protocol', value: protocolList.join(', ') });
    }

    const stream = this.#allocateStream(RemoteTunnelStreamKind.WEBSOCKET, 'GET', resolvedUrl.href);

    if (signal) {
      const onAbort = () => {
        const abortError = createAbortError(signal);
        this.#abortStreamByCaller(stream, abortError);
      };
      if (signal.aborted) {
        this.#abortStreamByCaller(stream, createAbortError(signal));
        throw createAbortError(signal);
      }
      signal.addEventListener('abort', onAbort, { once: true });
      stream.cleanup.push(() => signal.removeEventListener('abort', onAbort));
    }

    const channelHandle: RemoteTunnelWebSocketChannel = {
      get streamId() {
        return stream.id;
      },
      get url() {
        return stream.url;
      },
      get readyState() {
        return stream.wsState;
      },
      get protocol() {
        return stream.wsProtocol;
      },
      get extensions() {
        return stream.wsExtensions;
      },
      get bufferedAmount() {
        return stream.wsPendingBytes;
      },
      send: (data) => {
        if (stream.wsState !== 'open' || stream.closed || stream.localEnded) {
          throw createNimiError({
            message: 'Tunnel WebSocket is not open.',
            reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE',
            source: 'sdk',
          });
        }
        let opcode: RemoteTunnelWebSocketOpcode.TEXT | RemoteTunnelWebSocketOpcode.BINARY;
        let bytes: Uint8Array;
        if (typeof data === 'string') {
          opcode = RemoteTunnelWebSocketOpcode.TEXT;
          bytes = new TextEncoder().encode(data);
        } else if (data instanceof Uint8Array) {
          opcode = RemoteTunnelWebSocketOpcode.BINARY;
          bytes = new Uint8Array(data);
        } else if (data instanceof ArrayBuffer) {
          opcode = RemoteTunnelWebSocketOpcode.BINARY;
          bytes = new Uint8Array(data.slice(0));
        } else if (ArrayBuffer.isView(data)) {
          opcode = RemoteTunnelWebSocketOpcode.BINARY;
          bytes = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        } else {
          throw tunnelProtocolError('Unsupported WebSocket send payload type.');
        }
        stream.wsPendingBytes += bytes.byteLength;
        stream.wsOutboundQueue.push({ opcode, bytes });
        if (!stream.wsPumping) {
          void this.#pumpWsOutbound(stream);
        }
      },
      close: (code = 1000, reason = '') => {
        this.#closeWebSocketLocally(stream, code, reason);
      },
      onOpen: (listener) => {
        stream.wsOpenListeners.add(listener);
        if (stream.wsState === 'open') {
          queueMicrotask(() => {
            if (stream.wsOpenListeners.has(listener) && stream.wsState === 'open') {
              listener();
            }
          });
        }
        return () => {
          stream.wsOpenListeners.delete(listener);
        };
      },
      onMessage: (listener) => {
        stream.wsMessageListeners.add(listener);
        if (stream.wsEarlyMessages.length > 0) {
          const pending = stream.wsEarlyMessages.splice(0);
          queueMicrotask(() => {
            if (!stream.wsMessageListeners.has(listener)) return;
            for (const msg of pending) {
              if (!stream.wsMessageListeners.has(listener)) break;
              listener(msg);
            }
          });
        }
        return () => {
          stream.wsMessageListeners.delete(listener);
        };
      },
      onError: (listener) => {
        stream.wsErrorListeners.add(listener);
        return () => {
          stream.wsErrorListeners.delete(listener);
        };
      },
      onClose: (listener) => {
        stream.wsCloseListeners.add(listener);
        if (stream.wsState === 'closed' && stream.wsClosedInfo) {
          const info = stream.wsClosedInfo;
          queueMicrotask(() => {
            if (stream.wsCloseListeners.has(listener)) {
              listener(info.code, info.reason, info.wasClean);
            }
          });
        }
        return () => {
          stream.wsCloseListeners.delete(listener);
        };
      },
    };

    this.#enqueueData(
      stream.id,
      RemoteTunnelFrame.create({
        kind: RemoteTunnelFrameKind.OPEN,
        streamId: stream.id,
        streamKind: RemoteTunnelStreamKind.WEBSOCKET,
        method: 'GET',
        pathAndQuery: `${resolvedUrl.pathname}${resolvedUrl.search}`,
        headers,
        initialReceiveWindowBytes: this.#initialWindowBytes,
        endOfStream: false,
      }),
    );

    return channelHandle;
  }

  #allocateStream(kind: RemoteTunnelStreamKind, method: string, url: string): ActiveTunnelStream {
    if (!this.#isSessionActive()) {
      throw tunnelUnavailable();
    }
    if (this.#goawayReceived || this.#goawaySent) {
      throw tunnelGoawayError('Tunnel is draining after GOAWAY.');
    }
    if (this.#closed || this.#channel.readyState !== 'open') {
      throw tunnelUnavailable();
    }
    if (this.#streams.size >= REMOTE_TUNNEL_MAX_ACTIVE_STREAMS || this.#nextStreamId > 0xffffffff) {
      throw createNimiError({
        message: 'Tunnel active stream limit reached.',
        reasonCode: 'REMOTE_TUNNEL_RESET_FLOW_CONTROL_VIOLATION',
        source: 'sdk',
      });
    }
    const id = this.#nextStreamId++;
    const stream: ActiveTunnelStream = {
      id,
      kind,
      method,
      url,
      abortController: new AbortController(),
      cleanup: [],
      closed: false,
      localEnded: false,
      remoteEnded: false,
      headReceived: false,
      sendWindow: this.#initialWindowBytes,
      receiveWindowRemaining: this.#initialWindowBytes,
      consumedUncreditedBytes: 0,
      rxQueue: [],
      rxQueuedBytes: 0,
      wsState: 'connecting',
      wsProtocol: '',
      wsExtensions: '',
      wsPendingBytes: 0,
      wsOutboundQueue: [],
      wsPumping: false,
      wsCloseSent: false,
      wsFragmentOpcode: null,
      wsFragments: [],
      wsEarlyMessages: [],
      wsOpenListeners: new Set(),
      wsMessageListeners: new Set(),
      wsErrorListeners: new Set(),
      wsCloseListeners: new Set(),
    };
    this.#streams.set(id, stream);
    return stream;
  }

  async #ensureChannelOpen(signal?: AbortSignal | null): Promise<void> {
    if (!this.#isSessionActive()) {
      throw tunnelUnavailable();
    }
    if (this.#goawayReceived || this.#goawaySent) {
      throw tunnelGoawayError('Tunnel is draining after GOAWAY.');
    }
    if (this.#closed) {
      throw tunnelUnavailable();
    }
    if (this.#channel.readyState === 'open') {
      return;
    }
    if (this.#channel.readyState === 'closed' || this.#channel.readyState === 'closing') {
      throw tunnelUnavailable();
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        offOpen();
        offClose();
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.#closedController.signal.removeEventListener('abort', onClosed);
        fn();
      };
      const checkOpen = () => {
        if (this.#channel.readyState === 'open') {
          done(resolve);
        }
      };
      const onClosed = () => done(() => reject(tunnelUnavailable()));
      const onAbort = () => done(() => reject(createAbortError(signal)));
      const offOpen = this.#channel.onOpen(checkOpen);
      const offClose = this.#channel.onClose(onClosed);
      const timer = setTimeout(onClosed, this.#openTimeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#closedController.signal.addEventListener('abort', onClosed, { once: true });
      checkOpen();
    });
  }

  #enqueueControl(frame: RemoteTunnelFrame): void {
    if (this.#closed) return;
    this.#controlQueue.push(frame);
    this.#kickWriter();
  }

  #enqueueData(streamId: number, frame: RemoteTunnelFrame, onSent?: () => void): void {
    if (this.#closed) return;
    this.#dataQueue.push({ streamId, frame, onSent });
    this.#kickWriter();
  }

  #dropQueuedStreamData(streamId: number): void {
    if (this.#dataQueue.length === 0) return;
    for (let i = this.#dataQueue.length - 1; i >= 0; i--) {
      if (this.#dataQueue[i]!.streamId === streamId) {
        this.#dataQueue.splice(i, 1);
      }
    }
  }

  #kickWriter(): void {
    this.#wakeWriter();
    if (this.#writing || this.#closed || this.#channel.readyState !== 'open') return;
    this.#writing = true;
    void this.#writeLoop().finally(() => {
      this.#writing = false;
      if (
        !this.#closed
        && this.#channel.readyState === 'open'
        && (this.#controlQueue.length > 0 || this.#dataQueue.length > 0)
      ) {
        this.#kickWriter();
        return;
      }
      this.#maybeCloseAfterGoaway();
    });
  }

  #wakeWriter(): void {
    const wake = this.#writeWake;
    this.#writeWake = undefined;
    wake?.();
  }

  async #writeLoop(): Promise<void> {
    while (!this.#closed) {
      if (this.#channel.readyState !== 'open') {
        return;
      }
      if (!this.#isSessionActive()) {
        this.close();
        return;
      }

      // CREDIT, RESET, and GOAWAY strictly preempt queued DATA frames and bypass backpressure cap.
      if (this.#controlQueue.length > 0) {
        const frame = this.#controlQueue.shift()!;
        if (frame.kind === RemoteTunnelFrameKind.CREDIT && !this.#streams.has(frame.streamId)) {
          continue;
        }
        const encoded = RemoteTunnelFrame.toBinary(frame);
        if (encoded.byteLength <= REMOTE_TUNNEL_MAX_FRAME_BYTES) {
          try {
            this.#channel.send(encoded);
          } catch {
            this.close();
            return;
          }
        }
        continue;
      }

      if (this.#dataQueue.length === 0) {
        return;
      }

      if (this.#channel.bufferedAmount > this.#maxBufferedBytes) {
        await new Promise<void>((resolve) => {
          this.#writeWake = resolve;
        });
        continue;
      }

      // Re-check controlQueue after backpressure wakeup so RESET/GOAWAY still preempts.
      if (this.#controlQueue.length > 0) {
        continue;
      }

      const entry = this.#dataQueue.shift()!;
      if (
        entry.frame.kind !== RemoteTunnelFrameKind.OPEN
        && entry.frame.kind !== RemoteTunnelFrameKind.RESET
        && entry.frame.kind !== RemoteTunnelFrameKind.GOAWAY
        && !this.#streams.has(entry.streamId)
        && entry.frame.wsOpcode !== RemoteTunnelWebSocketOpcode.CLOSE
      ) {
        continue;
      }

      const encoded = RemoteTunnelFrame.toBinary(entry.frame);
      if (encoded.byteLength > REMOTE_TUNNEL_MAX_FRAME_BYTES) {
        const stream = this.#streams.get(entry.streamId);
        if (stream) {
          this.#resetStreamAndFail(
            stream,
            RemoteTunnelResetCode.PAYLOAD_TOO_LARGE,
            createNimiError({
              message: 'Tunnel frame exceeded maximum size.',
              reasonCode: 'REMOTE_TUNNEL_RESET_PAYLOAD_TOO_LARGE',
              source: 'sdk',
            }),
          );
        }
        continue;
      }

      try {
        this.#channel.send(encoded);
        entry.onSent?.();
      } catch {
        this.close();
        return;
      }
    }
  }

  async #pumpHttpUpload(stream: ActiveTunnelStream, source: HttpUploadSource): Promise<void> {
    if (source.kind === 'bytes') {
      const bytes = source.bytes;
      let offset = 0;
      try {
        while (offset < bytes.byteLength) {
          if (stream.closed || stream.localEnded || stream.remoteEnded || this.#closed) return;
          if (stream.sendWindow <= 0) {
            await this.#waitForSendCredit(stream);
            if (stream.closed || stream.localEnded || stream.remoteEnded || this.#closed) return;
          }
          const sliceLen = Math.min(REMOTE_TUNNEL_CHUNK_BYTES, stream.sendWindow, bytes.byteLength - offset);
          const end = offset + sliceLen;
          const isLast = end >= bytes.byteLength;
          stream.sendWindow -= sliceLen;
          if (isLast) {
            stream.localEnded = true;
          }
          this.#enqueueData(
            stream.id,
            RemoteTunnelFrame.create({
              kind: RemoteTunnelFrameKind.DATA,
              streamId: stream.id,
              payload: bytes.subarray(offset, end),
              endOfStream: isLast,
            }),
          );
          offset = end;
        }
        if (!stream.localEnded && !stream.closed && !stream.remoteEnded) {
          stream.localEnded = true;
          this.#enqueueData(
            stream.id,
            RemoteTunnelFrame.create({
              kind: RemoteTunnelFrameKind.DATA,
              streamId: stream.id,
              payload: new Uint8Array(0),
              endOfStream: true,
            }),
          );
        }
        this.#maybeCleanupCompletedStream(stream);
      } catch (error) {
        if (!stream.closed && !stream.remoteEnded) {
          this.#abortStreamByCaller(stream, error);
        }
      }
      return;
    }

    const reader = source.stream.getReader();
    stream.uploadReader = reader;
    try {
      for (;;) {
        if (stream.closed || stream.localEnded || stream.remoteEnded || this.#closed) {
          await reader.cancel().catch(() => undefined);
          return;
        }
        const next = await readWithAbort(reader, stream.abortController.signal);
        if (stream.closed || stream.localEnded || stream.remoteEnded || this.#closed) {
          await reader.cancel().catch(() => undefined);
          return;
        }
        if (next.done) {
          stream.localEnded = true;
          this.#enqueueData(
            stream.id,
            RemoteTunnelFrame.create({
              kind: RemoteTunnelFrameKind.DATA,
              streamId: stream.id,
              payload: new Uint8Array(0),
              endOfStream: true,
            }),
          );
          this.#maybeCleanupCompletedStream(stream);
          return;
        }
        const chunk = next.value;
        if (!chunk || chunk.byteLength === 0) continue;
        let offset = 0;
        while (offset < chunk.byteLength) {
          if (stream.closed || stream.localEnded || stream.remoteEnded || this.#closed) {
            await reader.cancel().catch(() => undefined);
            return;
          }
          if (stream.sendWindow <= 0) {
            await this.#waitForSendCredit(stream);
            if (stream.closed || stream.localEnded || stream.remoteEnded || this.#closed) {
              await reader.cancel().catch(() => undefined);
              return;
            }
          }
          const sliceLen = Math.min(REMOTE_TUNNEL_CHUNK_BYTES, stream.sendWindow, chunk.byteLength - offset);
          const piece = new Uint8Array(chunk.subarray(offset, offset + sliceLen));
          stream.sendWindow -= sliceLen;
          this.#enqueueData(
            stream.id,
            RemoteTunnelFrame.create({
              kind: RemoteTunnelFrameKind.DATA,
              streamId: stream.id,
              payload: piece,
              endOfStream: false,
            }),
          );
          offset += sliceLen;
        }
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      if (!stream.closed && !stream.remoteEnded) {
        this.#abortStreamByCaller(stream, error);
      }
    } finally {
      if (stream.uploadReader === reader) {
        stream.uploadReader = undefined;
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore already released lock.
      }
    }
  }

  async #pumpWsOutbound(stream: ActiveTunnelStream): Promise<void> {
    if (stream.wsPumping) return;
    stream.wsPumping = true;
    try {
      while (!stream.closed && !stream.localEnded && stream.wsOutboundQueue.length > 0 && !this.#closed) {
        const message = stream.wsOutboundQueue.shift()!;
        const bytes = message.bytes;
        if (bytes.byteLength === 0) {
          this.#enqueueData(
            stream.id,
            RemoteTunnelFrame.create({
              kind: RemoteTunnelFrameKind.DATA,
              streamId: stream.id,
              wsOpcode: message.opcode,
              wsFin: true,
              payload: new Uint8Array(0),
              endOfStream: false,
            }),
          );
          continue;
        }
        let offset = 0;
        while (offset < bytes.byteLength) {
          if (stream.closed || stream.localEnded || this.#closed) return;
          if (stream.sendWindow <= 0) {
            await this.#waitForSendCredit(stream);
            if (stream.closed || stream.localEnded || this.#closed) return;
          }
          const sliceLen = Math.min(REMOTE_TUNNEL_CHUNK_BYTES, stream.sendWindow, bytes.byteLength - offset);
          const end = offset + sliceLen;
          const isFinal = end >= bytes.byteLength;
          stream.sendWindow -= sliceLen;
          this.#enqueueData(
            stream.id,
            RemoteTunnelFrame.create({
              kind: RemoteTunnelFrameKind.DATA,
              streamId: stream.id,
              wsOpcode: message.opcode,
              wsFin: isFinal,
              payload: bytes.subarray(offset, end),
              endOfStream: false,
            }),
            () => {
              stream.wsPendingBytes = Math.max(0, stream.wsPendingBytes - sliceLen);
            },
          );
          offset = end;
        }
      }
      if (!stream.closed && !this.#closed && stream.wsPendingClose) {
        const pendingClose = stream.wsPendingClose;
        stream.wsPendingClose = undefined;
        stream.localEnded = true;
        this.#sendWsCloseAndAwaitPeer(stream, pendingClose.code, pendingClose.reason);
      }
    } catch {
      // Stream aborted or closed while waiting for send credit.
    } finally {
      stream.wsPumping = false;
    }
  }

  async #waitForSendCredit(stream: ActiveTunnelStream): Promise<void> {
    while (stream.sendWindow <= 0) {
      if (stream.closed || stream.localEnded || stream.remoteEnded || this.#closed) {
        throw stream.abortController.signal.reason ?? tunnelUnavailable();
      }
      await new Promise<void>((resolve) => {
        stream.sendCreditWake = resolve;
      });
      stream.sendCreditWake = undefined;
    }
  }

  #recordConsumedBytes(stream: ActiveTunnelStream, bytes: number): void {
    if (bytes <= 0 || stream.remoteEnded || stream.closed || this.#closed) return;
    stream.consumedUncreditedBytes += bytes;
    if (stream.consumedUncreditedBytes >= this.#creditLowWatermarkBytes) {
      const maxGrant = Math.max(0, this.#initialWindowBytes - stream.receiveWindowRemaining);
      const grant = Math.min(stream.consumedUncreditedBytes, maxGrant);
      if (grant > 0) {
        stream.consumedUncreditedBytes -= grant;
        stream.receiveWindowRemaining += grant;
        this.#enqueueControl(
          RemoteTunnelFrame.create({
            kind: RemoteTunnelFrameKind.CREDIT,
            streamId: stream.id,
            windowBytes: grant,
          }),
        );
      }
    }
  }

  #abortStreamByCaller(stream: ActiveTunnelStream, abortError: unknown): void {
    if (stream.closed) return;
    this.#dropQueuedStreamData(stream.id);
    if (!this.#closed && this.#channel.readyState === 'open') {
      this.#enqueueControl(
        RemoteTunnelFrame.create({
          kind: RemoteTunnelFrameKind.RESET,
          streamId: stream.id,
          resetCode: RemoteTunnelResetCode.CANCELLED,
          detail: abortError instanceof Error ? abortError.message : 'aborted',
        }),
      );
    }
    this.#failStream(stream, abortError, RemoteTunnelResetCode.CANCELLED, false);
  }

  #resetStreamAndFail(stream: ActiveTunnelStream, resetCode: RemoteTunnelResetCode, error: unknown): void {
    if (stream.closed) return;
    this.#dropQueuedStreamData(stream.id);
    if (!this.#closed && this.#channel.readyState === 'open') {
      this.#enqueueControl(
        RemoteTunnelFrame.create({
          kind: RemoteTunnelFrameKind.RESET,
          streamId: stream.id,
          resetCode,
          detail: error instanceof Error ? error.message : '',
        }),
      );
    }
    this.#failStream(stream, error, resetCode, false);
  }

  #closeWebSocketLocally(stream: ActiveTunnelStream, code: number, reason: string): void {
    if (stream.wsState === 'closed' || stream.wsState === 'closing') return;
    const normalizedCode = Number.isInteger(code) && code >= 1000 && code <= 4999 ? code : 1000;
    const wasConnecting = stream.wsState === 'connecting';
    stream.wsState = 'closing';

    if (wasConnecting) {
      stream.localEnded = true;
      stream.wsOutboundQueue.length = 0;
      stream.wsPendingBytes = 0;
      stream.wsPendingClose = undefined;
      this.#dropQueuedStreamData(stream.id);
      if (!this.#closed && this.#channel.readyState === 'open') {
        this.#enqueueControl(
          RemoteTunnelFrame.create({
            kind: RemoteTunnelFrameKind.RESET,
            streamId: stream.id,
            resetCode: RemoteTunnelResetCode.CANCELLED,
            detail: reason || 'closed before open',
          }),
        );
      }
      this.#finishWebSocketClose(stream, normalizedCode, reason, true);
      return;
    }

    if (stream.wsPumping || stream.wsOutboundQueue.length > 0) {
      stream.wsPendingClose = { code: normalizedCode, reason };
      if (!stream.wsPumping) {
        void this.#pumpWsOutbound(stream);
      }
      return;
    }

    stream.localEnded = true;
    stream.wsPendingBytes = 0;
    this.#sendWsCloseAndAwaitPeer(stream, normalizedCode, reason);
  }

  #sendWsCloseAndAwaitPeer(stream: ActiveTunnelStream, normalizedCode: number, reason: string): void {
    if (!stream.wsCloseSent && !this.#closed && this.#channel.readyState === 'open') {
      stream.wsCloseSent = true;
      stream.wsState = 'closing';
      this.#enqueueData(
        stream.id,
        RemoteTunnelFrame.create({
          kind: RemoteTunnelFrameKind.DATA,
          streamId: stream.id,
          wsOpcode: RemoteTunnelWebSocketOpcode.CLOSE,
          wsFin: true,
          wsCloseCode: normalizedCode,
          wsCloseReason: reason,
          endOfStream: true,
        }),
        () => {
          if (stream.closed) return;
          if (this.#closed || this.#channel.readyState !== 'open') {
            this.#finishWebSocketClose(stream, 1006, '', false);
            return;
          }
          // Wait for peer CLOSE (RFC 6455 simultaneous close preserves peer's close code/reason)
          // with a bounded handshake timeout so unresponsive peers cannot leak the stream.
          stream.wsCloseTimer = setTimeout(() => {
            stream.wsCloseTimer = undefined;
            if (stream.closed) return;
            if (!this.#closed && this.#channel.readyState === 'open') {
              this.#enqueueControl(
                RemoteTunnelFrame.create({
                  kind: RemoteTunnelFrameKind.RESET,
                  streamId: stream.id,
                  resetCode: RemoteTunnelResetCode.CANCELLED,
                  detail: 'WebSocket close handshake timed out.',
                }),
              );
            }
            this.#finishWebSocketClose(stream, 1006, '', false);
          }, this.#wsCloseHandshakeTimeoutMs);
        },
      );
      return;
    }
    this.#finishWebSocketClose(stream, 1006, '', false);
  }

  #finishWebSocketClose(stream: ActiveTunnelStream, code: number, reason: string, wasClean: boolean): void {
    if (stream.closed) return;
    stream.closed = true;
    stream.localEnded = true;
    stream.remoteEnded = true;
    stream.wsState = 'closed';
    stream.wsPendingBytes = 0;
    stream.wsPendingClose = undefined;
    stream.wsOutboundQueue.length = 0;
    stream.wsClosedInfo = { code, reason, wasClean };
    this.#cleanupStream(stream);
    for (const listener of [...stream.wsCloseListeners]) {
      listener(code, reason, wasClean);
    }
    this.#maybeCloseAfterGoaway();
  }

  #failStream(
    stream: ActiveTunnelStream,
    error: unknown,
    resetCode: RemoteTunnelResetCode,
    emitErrorEvent: boolean,
  ): void {
    if (stream.closed) return;
    stream.closed = true;
    stream.localEnded = true;
    stream.remoteEnded = true;
    this.#dropQueuedStreamData(stream.id);
    if (!stream.abortController.signal.aborted) {
      stream.abortController.abort(error);
    }
    if (stream.uploadReader) {
      void stream.uploadReader.cancel(error).catch(() => undefined);
      stream.uploadReader = undefined;
    }
    this.#cleanupStream(stream);

    if (stream.kind === RemoteTunnelStreamKind.HTTP) {
      if (stream.rejectHead) {
        const rejectHead = stream.rejectHead;
        stream.resolveHead = undefined;
        stream.rejectHead = undefined;
        rejectHead(error);
      } else {
        stream.rxError = error;
        stream.rxWake?.();
      }
      this.#maybeCloseAfterGoaway();
      return;
    }

    stream.wsState = 'closed';
    stream.wsPendingBytes = 0;
    stream.wsPendingClose = undefined;
    stream.wsOutboundQueue.length = 0;
    const closeCode = resetCodeToWsCloseCode(resetCode);
    const closeReason = error instanceof Error ? error.message : 'tunnel-reset';
    stream.wsClosedInfo = { code: closeCode, reason: closeReason, wasClean: false };
    if (emitErrorEvent) {
      for (const listener of [...stream.wsErrorListeners]) {
        listener(error);
      }
    }
    for (const listener of [...stream.wsCloseListeners]) {
      listener(closeCode, closeReason, false);
    }
    this.#maybeCloseAfterGoaway();
  }

  #cleanupStream(stream: ActiveTunnelStream): void {
    if (stream.wsCloseTimer !== undefined) {
      clearTimeout(stream.wsCloseTimer);
      stream.wsCloseTimer = undefined;
    }
    this.#streams.delete(stream.id);
    for (const off of stream.cleanup.splice(0)) off();
    stream.sendCreditWake?.();
    stream.sendCreditWake = undefined;
  }

  #maybeCleanupCompletedStream(stream: ActiveTunnelStream): void {
    if (stream.closed) return;
    if (stream.localEnded && stream.remoteEnded) {
      stream.closed = true;
      this.#cleanupStream(stream);
      this.#maybeCloseAfterGoaway();
    }
  }

  #maybeCloseAfterGoaway(): void {
    if (!this.#goawayReceived || this.#closed || this.#streams.size > 0) {
      return;
    }
    if (
      this.#channel.readyState === 'open'
      && (this.#controlQueue.length > 0 || this.#dataQueue.length > 0)
    ) {
      this.#kickWriter();
      return;
    }
    this.close(tunnelGoawayError('Remote tunnel drained after GOAWAY.'));
  }

  #receive(bytes: Uint8Array): void {
    if (this.#closed) return;
    if (!this.#isSessionActive()) {
      this.close();
      return;
    }
    let frame: RemoteTunnelFrame;
    try {
      if (bytes.byteLength === 0 || bytes.byteLength > REMOTE_TUNNEL_MAX_FRAME_BYTES) {
        throw tunnelProtocolError('Tunnel frame size out of bounds.');
      }
      frame = RemoteTunnelFrame.fromBinary(bytes, { readUnknownField: 'throw' });
      if (
        frame.kind === RemoteTunnelFrameKind.UNSPECIFIED
        || !(frame.kind in RemoteTunnelFrameKind)
        || !(frame.streamKind in RemoteTunnelStreamKind)
        || !(frame.wsOpcode in RemoteTunnelWebSocketOpcode)
        || !(frame.resetCode in RemoteTunnelResetCode)
      ) {
        throw tunnelProtocolError('Invalid tunnel frame enum value.');
      }
    } catch (error) {
      // Malformed DC2 wire frame closes DC2 ONLY — DC1 remains untouched.
      this.close(error);
      return;
    }

    switch (frame.kind) {
      case RemoteTunnelFrameKind.GOAWAY: {
        this.#goawayReceived = true;
        const goawayError = tunnelGoawayError(frame.detail || 'Remote tunnel host is going away.');
        for (const stream of [...this.#streams.values()]) {
          if (stream.id > frame.lastStreamId) {
            this.#failStream(stream, goawayError, RemoteTunnelResetCode.HOST_DISCONNECTED, true);
          }
        }
        this.#maybeCloseAfterGoaway();
        return;
      }

      case RemoteTunnelFrameKind.RESET: {
        const stream = this.#streams.get(frame.streamId);
        if (!stream) return;
        const resetError = tunnelResetError(frame.resetCode, frame.detail, frame.streamId);
        this.#failStream(stream, resetError, frame.resetCode, true);
        return;
      }

      case RemoteTunnelFrameKind.CREDIT: {
        const stream = this.#streams.get(frame.streamId);
        if (!stream || stream.closed) return;
        if (!Number.isInteger(frame.windowBytes) || frame.windowBytes <= 0) {
          this.#resetStreamAndFail(
            stream,
            RemoteTunnelResetCode.FLOW_CONTROL_VIOLATION,
            tunnelResetError(RemoteTunnelResetCode.FLOW_CONTROL_VIOLATION, 'Invalid CREDIT window.', stream.id),
          );
          return;
        }
        const nextWindow = stream.sendWindow + frame.windowBytes;
        if (nextWindow > 0x7fffffff) {
          this.#resetStreamAndFail(
            stream,
            RemoteTunnelResetCode.FLOW_CONTROL_VIOLATION,
            tunnelResetError(RemoteTunnelResetCode.FLOW_CONTROL_VIOLATION, 'CREDIT window overflow.', stream.id),
          );
          return;
        }
        stream.sendWindow = nextWindow;
        stream.sendCreditWake?.();
        return;
      }

      case RemoteTunnelFrameKind.RESPONSE_HEAD: {
        const stream = this.#streams.get(frame.streamId);
        if (!stream || stream.closed) return;
        if (stream.headReceived) {
          this.#resetStreamAndFail(
            stream,
            RemoteTunnelResetCode.PROTOCOL_ERROR,
            tunnelResetError(RemoteTunnelResetCode.PROTOCOL_ERROR, 'Duplicate RESPONSE_HEAD frame.', stream.id),
          );
          return;
        }
        stream.headReceived = true;
        if (stream.kind === RemoteTunnelStreamKind.WEBSOCKET) {
          this.#handleWsResponseHead(stream, frame);
        } else {
          this.#handleHttpResponseHead(stream, frame);
        }
        return;
      }

      case RemoteTunnelFrameKind.DATA: {
        const stream = this.#streams.get(frame.streamId);
        if (!stream || stream.closed) return;
        if (!stream.headReceived) {
          this.#resetStreamAndFail(
            stream,
            RemoteTunnelResetCode.PROTOCOL_ERROR,
            tunnelResetError(RemoteTunnelResetCode.PROTOCOL_ERROR, 'DATA received before RESPONSE_HEAD.', stream.id),
          );
          return;
        }
        const isWsControl = stream.kind === RemoteTunnelStreamKind.WEBSOCKET && isWsControlOpcode(frame.wsOpcode);
        const payloadBytes = frame.payload.byteLength;
        if (isWsControl) {
          if (payloadBytes > WS_CONTROL_FRAME_MAX_PAYLOAD_BYTES) {
            this.#resetStreamAndFail(
              stream,
              RemoteTunnelResetCode.PROTOCOL_ERROR,
              tunnelResetError(
                RemoteTunnelResetCode.PROTOCOL_ERROR,
                'WebSocket control frame payload exceeds 125 bytes.',
                stream.id,
              ),
            );
            return;
          }
        } else {
          if (payloadBytes > stream.receiveWindowRemaining) {
            this.#resetStreamAndFail(
              stream,
              RemoteTunnelResetCode.FLOW_CONTROL_VIOLATION,
              tunnelResetError(
                RemoteTunnelResetCode.FLOW_CONTROL_VIOLATION,
                'Remote peer exceeded receive window.',
                stream.id,
              ),
            );
            return;
          }
          stream.receiveWindowRemaining -= payloadBytes;
        }

        if (stream.kind === RemoteTunnelStreamKind.WEBSOCKET) {
          this.#handleWsData(stream, frame);
        } else {
          this.#handleHttpData(stream, frame);
        }
        return;
      }

      case RemoteTunnelFrameKind.OPEN: {
        // Browser peer never accepts server-initiated OPEN streams; reset closed.
        if (frame.streamId > 0) {
          this.#enqueueControl(
            RemoteTunnelFrame.create({
              kind: RemoteTunnelFrameKind.RESET,
              streamId: frame.streamId,
              resetCode: RemoteTunnelResetCode.PROTOCOL_ERROR,
              detail: 'Inbound OPEN is not supported on client peer.',
            }),
          );
        }
        return;
      }

      default:
        return;
    }
  }

  #handleHttpResponseHead(stream: ActiveTunnelStream, frame: RemoteTunnelFrame): void {
    const status = frame.statusCode;
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      this.#resetStreamAndFail(
        stream,
        RemoteTunnelResetCode.PROTOCOL_ERROR,
        tunnelResetError(RemoteTunnelResetCode.PROTOCOL_ERROR, `Invalid HTTP response status ${status}.`, stream.id),
      );
      return;
    }
    const headers = buildFetchHeaders(frame.headers);
    const resolveHead = stream.resolveHead;
    stream.resolveHead = undefined;
    stream.rejectHead = undefined;

    if (frame.endOfStream || NULL_BODY_HTTP_STATUSES.has(status) || stream.method === 'HEAD') {
      stream.remoteEnded = true;
      if (!stream.localEnded) {
        stream.localEnded = true;
        if (stream.uploadReader) {
          void stream.uploadReader.cancel().catch(() => undefined);
          stream.uploadReader = undefined;
        }
      }
      this.#maybeCleanupCompletedStream(stream);
      resolveHead?.(new Response(null, { status, headers }));
      return;
    }

    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        for (;;) {
          const next = stream.rxQueue.shift();
          if (next) {
            stream.rxQueuedBytes -= next.byteLength;
            controller.enqueue(next);
            this.#recordConsumedBytes(stream, next.byteLength);
            return;
          }
          if (stream.rxError !== undefined) {
            controller.error(stream.rxError);
            return;
          }
          if (stream.remoteEnded) {
            controller.close();
            return;
          }
          await new Promise<void>((resolve) => {
            stream.rxWake = resolve;
          });
          stream.rxWake = undefined;
        }
      },
      cancel: (reason) => {
        if (!stream.remoteEnded && !stream.closed) {
          this.#abortStreamByCaller(stream, reason ?? createAbortError());
        }
      },
    });

    resolveHead?.(new Response(body, { status, headers }));
  }

  #handleHttpData(stream: ActiveTunnelStream, frame: RemoteTunnelFrame): void {
    if (frame.payload.byteLength > 0) {
      const chunk = new Uint8Array(frame.payload);
      stream.rxQueue.push(chunk);
      stream.rxQueuedBytes += chunk.byteLength;
    }
    if (frame.endOfStream) {
      stream.remoteEnded = true;
      if (!stream.localEnded) {
        stream.localEnded = true;
        if (stream.uploadReader) {
          void stream.uploadReader.cancel().catch(() => undefined);
          stream.uploadReader = undefined;
        }
      }
      this.#maybeCleanupCompletedStream(stream);
    }
    stream.rxWake?.();
  }

  #handleWsResponseHead(stream: ActiveTunnelStream, frame: RemoteTunnelFrame): void {
    const status = frame.statusCode;
    if (status !== 101 && (status < 200 || status >= 300)) {
      const err = createNimiError({
        message: `Tunnel WebSocket handshake failed with status ${status}.`,
        reasonCode:
          status === 403
            ? 'REMOTE_TUNNEL_RESET_ROUTE_FORBIDDEN'
            : status === 503
              ? 'REMOTE_TUNNEL_RESET_BACKEND_UNAVAILABLE'
              : 'REMOTE_TUNNEL_WS_HANDSHAKE_FAILED',
        source: 'runtime',
        details: { statusCode: status, streamId: stream.id },
      });
      this.#failStream(stream, err, RemoteTunnelResetCode.BACKEND_UNAVAILABLE, true);
      return;
    }

    for (const hdr of frame.headers) {
      const lower = hdr.name.trim().toLowerCase();
      if (lower === 'sec-websocket-protocol') {
        stream.wsProtocol = hdr.value.trim();
      } else if (lower === 'sec-websocket-extensions') {
        stream.wsExtensions = hdr.value.trim();
      }
    }

    stream.wsState = 'open';
    for (const listener of [...stream.wsOpenListeners]) {
      listener();
    }

    if (frame.endOfStream) {
      this.#finishWebSocketClose(stream, 1000, '', true);
    }
  }

  #handleWsData(stream: ActiveTunnelStream, frame: RemoteTunnelFrame): void {
    const opcode = frame.wsOpcode;
    const payload = frame.payload;

    if (opcode === RemoteTunnelWebSocketOpcode.PING) {
      if (!stream.closed && !stream.localEnded) {
        this.#enqueueData(
          stream.id,
          RemoteTunnelFrame.create({
            kind: RemoteTunnelFrameKind.DATA,
            streamId: stream.id,
            wsOpcode: RemoteTunnelWebSocketOpcode.PONG,
            wsFin: true,
            payload: new Uint8Array(payload),
            endOfStream: false,
          }),
        );
      }
      if (frame.endOfStream) {
        this.#finishWebSocketClose(stream, 1000, '', true);
      }
      return;
    }

    if (opcode === RemoteTunnelWebSocketOpcode.PONG) {
      if (frame.endOfStream) {
        this.#finishWebSocketClose(stream, 1000, '', true);
      }
      return;
    }

    if (opcode === RemoteTunnelWebSocketOpcode.CLOSE) {
      const code = frame.wsCloseCode || 1000;
      const reason = frame.wsCloseReason || '';
      if (!stream.wsCloseSent && !this.#closed && this.#channel.readyState === 'open') {
        stream.wsCloseSent = true;
        this.#enqueueData(
          stream.id,
          RemoteTunnelFrame.create({
            kind: RemoteTunnelFrameKind.DATA,
            streamId: stream.id,
            wsOpcode: RemoteTunnelWebSocketOpcode.CLOSE,
            wsFin: true,
            wsCloseCode: code,
            wsCloseReason: reason,
            endOfStream: true,
          }),
        );
      }
      this.#finishWebSocketClose(stream, code, reason, true);
      return;
    }

    const effectiveOpcode =
      opcode === RemoteTunnelWebSocketOpcode.TEXT || opcode === RemoteTunnelWebSocketOpcode.BINARY
        ? opcode
        : (stream.wsFragmentOpcode ?? RemoteTunnelWebSocketOpcode.BINARY);

    const hasFragments = stream.wsFragments.length > 0;
    const isFinal = frame.wsFin || frame.endOfStream;

    if (!isFinal) {
      if (stream.wsFragmentOpcode === null) {
        stream.wsFragmentOpcode = effectiveOpcode;
      }
      stream.wsFragments.push(new Uint8Array(payload));
      this.#recordConsumedBytes(stream, payload.byteLength);
      return;
    }

    let messageBytes: Uint8Array;
    if (hasFragments) {
      stream.wsFragments.push(new Uint8Array(payload));
      messageBytes = concatChunks(stream.wsFragments);
      stream.wsFragments = [];
      stream.wsFragmentOpcode = null;
    } else {
      messageBytes = new Uint8Array(payload);
    }

    const decoded: string | Uint8Array =
      effectiveOpcode === RemoteTunnelWebSocketOpcode.TEXT
        ? new TextDecoder('utf-8').decode(messageBytes)
        : messageBytes;

    if (stream.wsMessageListeners.size > 0) {
      for (const listener of [...stream.wsMessageListeners]) {
        listener(decoded);
      }
    } else {
      stream.wsEarlyMessages.push(decoded);
    }

    this.#recordConsumedBytes(stream, payload.byteLength);

    if (frame.endOfStream) {
      this.#finishWebSocketClose(stream, 1000, '', true);
    }
  }
}

export interface CreateRemoteTunnelClientOptions {
  readonly channel?: RuntimeDataChannel | null;
  readonly createChannel?: () => RuntimeDataChannel;
  readonly isPeerOpen: () => boolean;
  readonly runtime: Pick<RuntimeTypedClient, 'getRemoteAppTunnelStatus' | 'requestRemoteAppWake'>;
  readonly transportOptions?: Omit<RuntimeTunnelChannelTransportOptions, 'isSessionActive'>;
}

/**
 * High-level remote tunnel client combining DC2 (`nimi-app-tunnel-v1`) data
 * framing with DC1 `GetRemoteAppTunnelStatus` / `RequestRemoteAppWake` RPCs.
 *
 * If DC2 closes or receives GOAWAY while DC1 remains open, in-flight tunnel
 * streams abort cleanly without closing DC1, and subsequent tunnel requests can
 * attach a fresh DC2 channel on the same peer connection.
 */
export function createRemoteTunnelClient(options: CreateRemoteTunnelClientOptions): RemoteTunnelClient {
  let transport: RuntimeTunnelChannelTransport | null = options.channel
    ? new RuntimeTunnelChannelTransport(options.channel, {
        ...options.transportOptions,
        isSessionActive: options.isPeerOpen,
      })
    : null;

  function ensureTransport(): RuntimeTunnelChannelTransport {
    if (!options.isPeerOpen()) {
      throw tunnelUnavailable();
    }
    if (
      transport
      && !transport.closed
      && !transport.goawayReceived
      && transport.readyState !== 'closed'
      && transport.readyState !== 'closing'
    ) {
      return transport;
    }
    if (typeof options.createChannel !== 'function') {
      throw tunnelUnavailable();
    }
    if (transport) {
      const staleTransport = transport;
      transport = null;
      staleTransport.close(
        staleTransport.goawayReceived
          ? tunnelGoawayError('Closing stale tunnel transport after GOAWAY before reconnect.')
          : tunnelUnavailable(),
      );
    }
    const nextChannel = options.createChannel();
    transport = new RuntimeTunnelChannelTransport(nextChannel, {
      ...options.transportOptions,
      isSessionActive: options.isPeerOpen,
    });
    return transport;
  }

  return Object.freeze({
    get active(): boolean {
      return Boolean(
        options.isPeerOpen()
        && transport
        && !transport.closed
        && !transport.goawayReceived
        && transport.readyState === 'open',
      );
    },
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      return ensureTransport().fetch(input, init);
    },
    openWebSocket(
      url: string | URL,
      protocols?: string | readonly string[],
      wsOptions?: RemoteTunnelWebSocketOpenOptions,
    ): Promise<RemoteTunnelWebSocketChannel> {
      return ensureTransport().openWebSocket(url, protocols, wsOptions);
    },
    getStatus(callOptions?: RuntimeTypedCallOptions): Promise<RemoteAppTunnelStatus> {
      return getRemoteAppTunnelStatus(options.runtime, callOptions);
    },
    requestWake(callOptions?: RuntimeTypedCallOptions): Promise<RemoteAppWakeResult> {
      return requestRemoteAppWake(options.runtime, callOptions);
    },
    close(reason?: unknown): void {
      transport?.close(reason);
      transport = null;
    },
  });
}

type HttpUploadSource =
  | { readonly kind: 'bytes'; readonly bytes: Uint8Array }
  | { readonly kind: 'stream'; readonly stream: ReadableStream<Uint8Array> };

async function extractHttpRequestParts(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  method: string,
): Promise<{ readonly headers: RemoteTunnelHeader[]; readonly bodySource: HttpUploadSource | null }> {
  const mergedHeaders = new Headers(isRequestLike(input) ? input.headers : undefined);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, name) => {
      mergedHeaders.set(name, value);
    });
  }

  let bodySource: HttpUploadSource | null = null;
  const hasExplicitBody = init !== undefined && 'body' in init;
  const rawBody = hasExplicitBody ? init.body : isRequestLike(input) ? input.body : null;

  if (rawBody !== null && rawBody !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (typeof rawBody === 'string') {
      if (!mergedHeaders.has('content-type')) {
        mergedHeaders.set('content-type', 'text/plain;charset=UTF-8');
      }
      const encoded = new TextEncoder().encode(rawBody);
      if (encoded.byteLength > 0) {
        bodySource = { kind: 'bytes', bytes: encoded };
      }
    } else if (rawBody instanceof Uint8Array) {
      if (rawBody.byteLength > 0) {
        bodySource = { kind: 'bytes', bytes: new Uint8Array(rawBody) };
      }
    } else if (rawBody instanceof ArrayBuffer) {
      if (rawBody.byteLength > 0) {
        bodySource = { kind: 'bytes', bytes: new Uint8Array(rawBody.slice(0)) };
      }
    } else if (ArrayBuffer.isView(rawBody)) {
      if (rawBody.byteLength > 0) {
        bodySource = {
          kind: 'bytes',
          bytes: new Uint8Array(rawBody.buffer.slice(rawBody.byteOffset, rawBody.byteOffset + rawBody.byteLength)),
        };
      }
    } else if (typeof URLSearchParams !== 'undefined' && rawBody instanceof URLSearchParams) {
      if (!mergedHeaders.has('content-type')) {
        mergedHeaders.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
      }
      const encoded = new TextEncoder().encode(rawBody.toString());
      if (encoded.byteLength > 0) {
        bodySource = { kind: 'bytes', bytes: encoded };
      }
    } else if (typeof Blob !== 'undefined' && rawBody instanceof Blob) {
      if (rawBody.type && !mergedHeaders.has('content-type')) {
        mergedHeaders.set('content-type', rawBody.type);
      }
      if (rawBody.size > 0) {
        bodySource = { kind: 'stream', stream: rawBody.stream() as ReadableStream<Uint8Array> };
      }
    } else if (typeof FormData !== 'undefined' && rawBody instanceof FormData) {
      const serialized = new Response(rawBody);
      const contentType = serialized.headers.get('content-type');
      if (contentType && !mergedHeaders.has('content-type')) {
        mergedHeaders.set('content-type', contentType);
      }
      if (serialized.body) {
        bodySource = { kind: 'stream', stream: serialized.body };
      }
    } else if (typeof ReadableStream !== 'undefined' && rawBody instanceof ReadableStream) {
      bodySource = { kind: 'stream', stream: rawBody as ReadableStream<Uint8Array> };
    } else {
      throw tunnelProtocolError('Unsupported tunnel fetch request body type.');
    }
  }

  const headers: RemoteTunnelHeader[] = [];
  mergedHeaders.forEach((value, name) => {
    const lower = name.trim().toLowerCase();
    if (!lower || isStrippedOutboundHeader(lower)) return;
    headers.push({ name: lower, value });
  });

  return { headers, bodySource };
}

function isWsControlOpcode(opcode: RemoteTunnelWebSocketOpcode): boolean {
  return (
    opcode === RemoteTunnelWebSocketOpcode.PING
    || opcode === RemoteTunnelWebSocketOpcode.PONG
    || opcode === RemoteTunnelWebSocketOpcode.CLOSE
  );
}

function isStrippedOutboundHeader(lowerName: string): boolean {
  if (STRIPPED_REQUEST_HEADERS.has(lowerName)) return true;
  return lowerName.startsWith('sec-') || lowerName.startsWith('x-nimi-');
}

function buildFetchHeaders(headers: readonly RemoteTunnelHeader[]): Headers {
  const result = new Headers();
  for (const hdr of headers) {
    const name = hdr.name.trim();
    if (!name) continue;
    try {
      result.append(name, hdr.value);
    } catch {
      // Skip malformed response header names defensively.
    }
  }
  return result;
}

function resolveTunnelUrl(input: RequestInfo | URL, baseUrl: string): URL {
  let raw: string;
  if (input instanceof URL) {
    raw = input.href;
  } else if (typeof input === 'string') {
    raw = input;
  } else if (isRequestLike(input)) {
    raw = input.url;
  } else {
    throw tunnelProtocolError('Invalid tunnel request URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw, baseUrl);
  } catch {
    throw tunnelProtocolError('Malformed tunnel request URL.');
  }
  if (!parsed.pathname.startsWith('/')) {
    throw tunnelProtocolError('Tunnel request path must start with /.');
  }
  return parsed;
}

function isRequestLike(input: unknown): input is Request {
  return typeof Request !== 'undefined' && input instanceof Request;
}

function defaultBaseUrl(): string {
  if (typeof globalThis.location?.href === 'string' && globalThis.location.href) {
    return globalThis.location.href;
  }
  return 'http://localhost/';
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function readWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function projectWakeStatus(status: RemoteAppWakeStatus): RemoteAppWakeStatusName {
  switch (status) {
    case RemoteAppWakeStatus.READY:
      return 'READY';
    case RemoteAppWakeStatus.WAKE_DISABLED:
      return 'WAKE_DISABLED';
    case RemoteAppWakeStatus.DESKTOP_HOME_UNAVAILABLE:
      return 'DESKTOP_HOME_UNAVAILABLE';
    case RemoteAppWakeStatus.LAUNCH_FAILED:
      return 'LAUNCH_FAILED';
    case RemoteAppWakeStatus.TIMED_OUT:
      return 'TIMED_OUT';
    default:
      return 'UNSPECIFIED';
  }
}

export function tunnelResetReasonCode(resetCode: RemoteTunnelResetCode): string {
  const name = RemoteTunnelResetCode[resetCode];
  return typeof name === 'string' && name && name !== 'UNSPECIFIED'
    ? `REMOTE_TUNNEL_RESET_${name}`
    : 'REMOTE_TUNNEL_RESET_UNSPECIFIED';
}

function resetCodeToWsCloseCode(resetCode: RemoteTunnelResetCode): number {
  switch (resetCode) {
    case RemoteTunnelResetCode.CANCELLED:
      return 1000;
    case RemoteTunnelResetCode.ROUTE_FORBIDDEN:
    case RemoteTunnelResetCode.SOURCE_PAUSED:
      return 1008;
    case RemoteTunnelResetCode.PAYLOAD_TOO_LARGE:
      return 1009;
    case RemoteTunnelResetCode.PROTOCOL_ERROR:
    case RemoteTunnelResetCode.FLOW_CONTROL_VIOLATION:
      return 1002;
    case RemoteTunnelResetCode.HOST_DISCONNECTED:
    case RemoteTunnelResetCode.BACKEND_UNAVAILABLE:
    default:
      return 1006;
  }
}

function createAbortError(signal?: AbortSignal | null): unknown {
  if (signal?.reason !== undefined) {
    return signal.reason;
  }
  if (typeof DOMException === 'function') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function tunnelResetError(resetCode: RemoteTunnelResetCode, detail: string, streamId: number) {
  const reasonCode = tunnelResetReasonCode(resetCode);
  return createNimiError({
    message: detail || `Remote App tunnel stream ${streamId} was reset (${RemoteTunnelResetCode[resetCode] || 'UNSPECIFIED'}).`,
    reasonCode,
    source: 'runtime',
    details: {
      streamId,
      resetCode: RemoteTunnelResetCode[resetCode] || 'UNSPECIFIED',
      resetCodeValue: resetCode,
      ...(detail ? { detail } : {}),
    },
  });
}

function tunnelGoawayError(detail: string) {
  return createNimiError({
    message: detail || 'Remote App tunnel is closing.',
    reasonCode: 'REMOTE_TUNNEL_GOAWAY',
    source: 'runtime',
    details: detail ? { detail } : undefined,
  });
}

function tunnelUnavailable() {
  return createNimiError({
    message: 'The remote App tunnel channel is unavailable.',
    reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE',
    source: 'sdk',
  });
}

function tunnelProtocolError(message: string) {
  return createNimiError({
    message,
    reasonCode: 'SDK_RUNTIME_REMOTE_PROTOCOL_INVALID',
    source: 'sdk',
  });
}
