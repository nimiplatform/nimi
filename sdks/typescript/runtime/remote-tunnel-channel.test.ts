import { AppFeatureAvailability } from '../core-generated/runtime-protobuf/runtime/v1/auth.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GetRemoteAppTunnelStatusResponse,
  RemoteAppWakeStatus,
  RemoteTransportFrame,
  RemoteTransportFrameKind,
  RemoteTunnelFrame,
  RemoteTunnelFrameKind,
  RemoteTunnelResetCode,
  RemoteTunnelStreamKind,
  RemoteTunnelWebSocketOpcode,
  RequestRemoteAppWakeResponse,
} from '../core-generated/runtime-protobuf/runtime/v1/remote_access.js';
import { ReasonCode } from '../core-generated/runtime-protobuf/runtime/v1/common.js';
import type { RuntimeClientSession } from '../realm/runtime-client.js';
import {
  REMOTE_TUNNEL_BUFFER_LOW_THRESHOLD,
  REMOTE_TUNNEL_CHANNEL_LABEL,
  REMOTE_TUNNEL_CHANNEL_PROTOCOL,
  REMOTE_TUNNEL_CREDIT_LOW_WATERMARK,
  REMOTE_TUNNEL_INITIAL_WINDOW_BYTES,
  RuntimeTunnelChannelTransport,
  connectRemoteRuntime,
  createBrowserRuntimePeer,
  createRemoteTunnelClient,
  type RuntimeDataChannel,
} from './remote.js';

class MockTunnelChannel implements RuntimeDataChannel {
  readyState: string;
  bufferedAmount = 0;
  sent: RemoteTunnelFrame[] = [];
  rawSent: Uint8Array[] = [];
  private readonly messageListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly openListeners = new Set<() => void>();
  private readonly bufferLowListeners = new Set<() => void>();
  onSend?: (frame: RemoteTunnelFrame) => void;

  constructor(initialState = 'open') {
    this.readyState = initialState;
  }

  send(bytes: Uint8Array): void {
    const copy = new Uint8Array(bytes);
    this.rawSent.push(copy);
    const frame = RemoteTunnelFrame.fromBinary(copy, { readUnknownField: 'throw' });
    this.sent.push(frame);
    this.onSend?.(frame);
  }

  open(): void {
    if (this.readyState === 'open') return;
    this.readyState = 'open';
    for (const listener of [...this.openListeners]) listener();
  }

  emitBufferLow(): void {
    for (const listener of [...this.bufferLowListeners]) listener();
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

  receive(frame: Partial<RemoteTunnelFrame>): void {
    const bytes = RemoteTunnelFrame.toBinary(RemoteTunnelFrame.create(frame));
    for (const listener of [...this.messageListeners]) listener(bytes);
  }

  receiveRaw(bytes: Uint8Array): void {
    for (const listener of [...this.messageListeners]) listener(bytes);
  }
}

class MockControlChannel implements RuntimeDataChannel {
  readyState = 'open';
  bufferedAmount = 0;
  sent: RemoteTransportFrame[] = [];
  private readonly messageListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly openListeners = new Set<() => void>();
  onSend?: (frame: RemoteTransportFrame) => void;

  send(bytes: Uint8Array): void {
    const frame = RemoteTransportFrame.fromBinary(bytes, { readUnknownField: 'throw' });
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

  onBufferLow(): () => void {
    return () => undefined;
  }

  sendOpeningFrame(): void {
    const bytes = RemoteTransportFrame.toBinary(RemoteTransportFrame.create({
      kind: RemoteTransportFrameKind.APP_FEATURES, chunkEnd: true,
      payload: AppFeatureAvailability.toBinary(AppFeatureAvailability.create({ modelSettings: true })),
    }));
    for (const listener of this.messageListeners) listener(bytes);
  }

  replyUnary(requestId: number, payload: Uint8Array): void {
    const data = RemoteTransportFrame.toBinary(
      RemoteTransportFrame.create({
        kind: RemoteTransportFrameKind.RESPONSE,
        requestId,
        payload,
        chunkEnd: true,
      }),
    );
    for (const listener of [...this.messageListeners]) listener(data);
  }
}

async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition.');
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function createSessionStub(appAccess: readonly string[]): RuntimeClientSession {
  const controller = new AbortController();
  return {
    active: true,
    signal: controller.signal,
    identity: {
      accountId: 'acc-1',
      appId: 'publisher.anythingllm',
      clientId: 'anythingllm.web',
      contextId: 'ctx-1',
      realmEnvironmentId: 'prod',
      displayName: 'Alice',
      expiresAt: '2099-01-01T00:00:00Z',
    },
    read: async () => ({
      appId: 'publisher.anythingllm',
      primary: { bindingId: 'bind-1', displayName: 'Studio PC', presence: 'recently_online' },
      source: {
        role: 'app',
        kind: 'web',
        appId: 'publisher.anythingllm',
        clientId: 'anythingllm.web',
        origin: 'https://anything.nimi.app',
        redirectUri: 'https://anything.nimi.app/',
        sourceRevision: 1,
        appAccess: [...appAccess],
      },
      stunUrls: [],
    }),
    createConnection: async () => ({
      bindingId: 'bind-1',
      connectionId: 'conn-1',
      status: 'answered',
      answerSdp: 'v=0',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      rejectionReason: null,
    }),
    readConnection: async () => ({
      bindingId: 'bind-1',
      connectionId: 'conn-1',
      status: 'answered',
      answerSdp: 'v=0',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      rejectionReason: null,
    }),
  } as unknown as RuntimeClientSession;
}

test('createBrowserRuntimePeer opens DC2 nimi-app-tunnel-v1 with exact ordered protocol and 64 KiB low threshold', () => {
  const createdChannels: Array<{ label: string; init: RTCDataChannelInit | undefined; channel: Record<string, unknown> }> = [];
  class FakeRTCPeerConnection {
    localDescription = null;
    iceGatheringState = 'complete';
    connectionState = 'connected';
    createDataChannel(label: string, init?: RTCDataChannelInit) {
      const ch = {
        label,
        readyState: 'open',
        bufferedAmount: 0,
        binaryType: '',
        bufferedAmountLowThreshold: 0,
        send() {},
        close() {},
        addEventListener() {},
        removeEventListener() {},
      };
      createdChannels.push({ label, init, channel: ch });
      return ch;
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0' };
    }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    addEventListener() {}
    removeEventListener() {}
    close() {}
  }

  const previous = (globalThis as Record<string, unknown>).RTCPeerConnection;
  (globalThis as Record<string, unknown>).RTCPeerConnection = FakeRTCPeerConnection;
  try {
    const peer = createBrowserRuntimePeer([]);
    peer.createDataChannel();
    assert.equal(typeof peer.createTunnelChannel, 'function');
    peer.createTunnelChannel!();
  } finally {
    if (previous === undefined) {
      delete (globalThis as Record<string, unknown>).RTCPeerConnection;
    } else {
      (globalThis as Record<string, unknown>).RTCPeerConnection = previous;
    }
  }

  assert.equal(createdChannels.length, 2);
  assert.equal(createdChannels[0]!.label, 'nimi-runtime-v1');
  assert.deepEqual(createdChannels[0]!.init, { ordered: true, protocol: 'nimi-runtime-protobuf-v1' });
  assert.equal(createdChannels[0]!.channel.bufferedAmountLowThreshold, 256 * 1024);

  assert.equal(createdChannels[1]!.label, REMOTE_TUNNEL_CHANNEL_LABEL);
  assert.deepEqual(createdChannels[1]!.init, { ordered: true, protocol: REMOTE_TUNNEL_CHANNEL_PROTOCOL });
  assert.equal(createdChannels[1]!.channel.binaryType, 'arraybuffer');
  assert.equal(createdChannels[1]!.channel.bufferedAmountLowThreshold, REMOTE_TUNNEL_BUFFER_LOW_THRESHOLD);
});

test('DC2 HTTP binary upload respects 256 KiB send window CREDIT pacing and strips sensitive outbound headers', async () => {
  const dc2 = new MockTunnelChannel();
  const transport = new RuntimeTunnelChannelTransport(dc2, { baseUrl: 'https://anything.nimi.app/' });

  const uploadSize = 320 * 1024; // 320 KiB > 256 KiB initial window
  const payload = new Uint8Array(uploadSize);
  for (let i = 0; i < uploadSize; i++) payload[i] = i & 0xff;

  const receivedChunks: Uint8Array[] = [];
  let openedStreamId = 0;
  let totalReceived = 0;

  dc2.onSend = (frame) => {
    if (frame.kind === RemoteTunnelFrameKind.OPEN) {
      openedStreamId = frame.streamId;
      assert.equal(frame.streamKind, RemoteTunnelStreamKind.HTTP);
      assert.equal(frame.method, 'POST');
      assert.equal(frame.pathAndQuery, '/api/workspace/demo/upload?mode=raw');
      assert.equal(frame.initialReceiveWindowBytes, REMOTE_TUNNEL_INITIAL_WINDOW_BYTES);
      assert.equal(frame.endOfStream, false);
      const headerNames = frame.headers.map((h) => h.name);
      assert.ok(headerNames.includes('content-type'));
      assert.ok(!headerNames.includes('authorization'));
      assert.ok(!headerNames.includes('cookie'));
      assert.ok(!headerNames.includes('x-nimi-secret'));
    } else if (frame.kind === RemoteTunnelFrameKind.DATA) {
      receivedChunks.push(new Uint8Array(frame.payload));
      totalReceived += frame.payload.byteLength;
      if (frame.endOfStream) {
        dc2.receive({
          kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
          streamId: frame.streamId,
          statusCode: 201,
          headers: [{ name: 'content-type', value: 'application/json' }],
        });
        dc2.receive({
          kind: RemoteTunnelFrameKind.DATA,
          streamId: frame.streamId,
          payload: new TextEncoder().encode(JSON.stringify({ received: totalReceived })),
          endOfStream: true,
        });
      }
    }
  };

  const pending = transport.fetch('/api/workspace/demo/upload?mode=raw', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      Authorization: 'Bearer should-be-stripped',
      Cookie: 'sid=secret',
      'X-Nimi-Secret': 'strip-me',
    },
    body: payload,
  });

  // Wait until browser exhausts its initial 256 KiB send window and pauses for CREDIT.
  await until(() => totalReceived === REMOTE_TUNNEL_INITIAL_WINDOW_BYTES);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(totalReceived, REMOTE_TUNNEL_INITIAL_WINDOW_BYTES);

  // Grant 128 KiB CREDIT -> remaining 64 KiB finishes and resolves 201 response.
  dc2.receive({
    kind: RemoteTunnelFrameKind.CREDIT,
    streamId: openedStreamId,
    windowBytes: 128 * 1024,
  });

  const response = await pending;
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { received: uploadSize });
  const reconstructed = Buffer.concat(receivedChunks);
  assert.deepEqual(reconstructed, Buffer.from(payload));
  assert.equal(transport.activeStreamCount, 0);
  transport.close();
});

test('mid-upload AbortSignal immediately cancels streaming upload and sends RESET(CANCELLED) preempting queued DATA', async () => {
  const dc2 = new MockTunnelChannel();
  const transport = new RuntimeTunnelChannelTransport(dc2, { baseUrl: 'https://anything.nimi.app/' });

  let streamCanceled = false;
  let pulls = 0;
  const uploadStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls === 1) {
        controller.enqueue(new Uint8Array(64 * 1024).fill(7));
      }
      // Keep stream open waiting for more data while simulating backpressure.
    },
    cancel() {
      streamCanceled = true;
    },
  });

  // Simulate SCTP bufferedAmount exceeding 256 KiB cap so queued DATA waits,
  // proving RESET(CANCELLED) preempts DATA without waiting for bufferLow!
  const abortController = new AbortController();
  const pending = transport.fetch('/api/workspace/demo/upload', {
    method: 'POST',
    body: uploadStream,
    signal: abortController.signal,
  });

  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.DATA));
  const openFrame = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.OPEN)!;
  dc2.bufferedAmount = 512 * 1024; // Stall DATA queue behind backpressure cap

  abortController.abort(new DOMException('upload canceled by user', 'AbortError'));
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'AbortError');
    return true;
  });

  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.RESET));
  const reset = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.RESET)!;
  assert.equal(reset.streamId, openFrame.streamId);
  assert.equal(reset.resetCode, RemoteTunnelResetCode.CANCELLED);
  assert.equal(streamCanceled, true);
  assert.equal(transport.activeStreamCount, 0);
  transport.close();
});

test('SSE streaming chunks deliver incrementally and replenish CREDIT once >= 64 KiB is consumed without exceeding 256 KiB cap', async () => {
  const dc2 = new MockTunnelChannel();
  const transport = new RuntimeTunnelChannelTransport(dc2, { baseUrl: 'https://anything.nimi.app/' });

  const pending = transport.fetch('/api/workspace/demo/stream-chat', {
    method: 'POST',
    headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'hello' }),
  });

  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  const streamId = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.OPEN)!.streamId;

  dc2.receive({
    kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
    streamId,
    statusCode: 200,
    headers: [{ name: 'content-type', value: 'text/event-stream' }],
  });

  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const reader = response.body!.getReader();

  // Send 4 SSE chunks of 16 KiB each (64 KiB total, endOfStream=false) and read them incrementally.
  const encoder = new TextEncoder();
  const sendChunk = (index: number, endOfStream: boolean) => {
    const prefix = `data: chunk-${index}:`;
    const pad = 'x'.repeat(16 * 1024 - prefix.length - 2);
    dc2.receive({
      kind: RemoteTunnelFrameKind.DATA,
      streamId,
      payload: encoder.encode(`${prefix}${pad}\n\n`),
      endOfStream,
    });
  };

  let totalRead = 0;
  for (let i = 0; i < 4; i++) {
    sendChunk(i, false);
    const next = await reader.read();
    assert.equal(next.done, false);
    totalRead += next.value!.byteLength;
  }

  // Verify CREDIT frame was emitted as soon as >= 64 KiB was consumed (windowBytes === 64 KiB, never > 256 KiB cap).
  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.CREDIT && f.streamId === streamId));
  const creditFrames = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.CREDIT && f.streamId === streamId);
  assert.equal(creditFrames.length, 1);
  assert.equal(creditFrames[0]!.windowBytes, REMOTE_TUNNEL_CREDIT_LOW_WATERMARK);

  // Send final SSE chunk with endOfStream=true and finish reading cleanly.
  sendChunk(4, true);
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    totalRead += next.value.byteLength;
  }
  assert.equal(totalRead, 5 * 16 * 1024);
  assert.equal(transport.activeStreamCount, 0);

  // Verify receive-window overflow (> 256 KiB without consumer draining/credit) triggers RESET(FLOW_CONTROL_VIOLATION).
  const overflowReq = transport.fetch('/api/workspace/demo/overflow');
  await until(() => dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN).length === 2);
  const overflowId = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN)[1]!.streamId;
  dc2.receive({ kind: RemoteTunnelFrameKind.RESPONSE_HEAD, streamId: overflowId, statusCode: 200 });
  const overflowRes = await overflowReq;
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: overflowId,
    payload: new Uint8Array(REMOTE_TUNNEL_INITIAL_WINDOW_BYTES + 1),
  });
  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === overflowId));
  const violation = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === overflowId)!;
  assert.equal(violation.resetCode, RemoteTunnelResetCode.FLOW_CONTROL_VIOLATION);
  await assert.rejects(overflowRes.arrayBuffer(), { reasonCode: 'REMOTE_TUNNEL_RESET_FLOW_CONTROL_VIOLATION' });

  // Verify 204 No Content resolves cleanly with null body.
  const noContentReq = transport.fetch('/api/workspace/demo/item', { method: 'DELETE' });
  await until(() => dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN).length === 3);
  const noContentId = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN)[2]!.streamId;
  dc2.receive({ kind: RemoteTunnelFrameKind.RESPONSE_HEAD, streamId: noContentId, statusCode: 204, endOfStream: true });
  const noContentRes = await noContentReq;
  assert.equal(noContentRes.status, 204);
  assert.equal(noContentRes.body, null);

  transport.close();
});

test('WebSocket over DC2 supports subprotocols, fragmented text/binary frames, PING/PONG, and clean bidirectional CLOSE', async () => {
  const dc2 = new MockTunnelChannel();
  const transport = new RuntimeTunnelChannelTransport(dc2, { baseUrl: 'https://anything.nimi.app/' });

  const ws = await transport.openWebSocket('wss://anything.nimi.app/api/agent-invocation/run-9', ['nimi-agent-v1']);
  assert.equal(ws.readyState, 'connecting');

  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  const open = dc2.sent[0]!;
  assert.equal(open.streamKind, RemoteTunnelStreamKind.WEBSOCKET);
  assert.equal(open.pathAndQuery, '/api/agent-invocation/run-9');
  assert.deepEqual(open.headers, [{ name: 'sec-websocket-protocol', value: 'nimi-agent-v1' }]);

  let opened = false;
  const received: Array<string | Uint8Array> = [];
  const closedEvents: Array<{ code: number; reason: string; wasClean: boolean }> = [];
  ws.onOpen(() => {
    opened = true;
  });
  ws.onMessage((data) => received.push(data));
  ws.onClose((code, reason, wasClean) => closedEvents.push({ code, reason, wasClean }));

  // Host accepts WS upgrade (101)
  dc2.receive({
    kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
    streamId: open.streamId,
    statusCode: 101,
    headers: [{ name: 'sec-websocket-protocol', value: 'nimi-agent-v1' }],
  });
  assert.equal(opened, true);
  assert.equal(ws.readyState, 'open');
  assert.equal(ws.protocol, 'nimi-agent-v1');

  // Client -> Host text and binary frames
  ws.send('hello-agent');
  ws.send(Uint8Array.of(0xde, 0xad, 0xbe, 0xef));
  await until(() => dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.DATA).length === 2);
  const outData = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.DATA);
  assert.equal(outData[0]!.wsOpcode, RemoteTunnelWebSocketOpcode.TEXT);
  assert.equal(outData[0]!.wsFin, true);
  assert.equal(new TextDecoder().decode(outData[0]!.payload), 'hello-agent');
  assert.equal(outData[1]!.wsOpcode, RemoteTunnelWebSocketOpcode.BINARY);
  assert.deepEqual(outData[1]!.payload, Uint8Array.of(0xde, 0xad, 0xbe, 0xef));
  assert.equal(ws.bufferedAmount, 0);

  // Host -> Client fragmented UTF-8 text message + binary message + PING
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: open.streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.TEXT,
    wsFin: false,
    payload: new TextEncoder().encode('part-1-'),
  });
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: open.streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.TEXT,
    wsFin: true,
    payload: new TextEncoder().encode('part-2'),
  });
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: open.streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.BINARY,
    wsFin: true,
    payload: Uint8Array.of(1, 2, 3),
  });
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: open.streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.PING,
    wsFin: true,
    payload: Uint8Array.of(9, 8),
  });

  assert.equal(received.length, 2);
  assert.equal(received[0], 'part-1-part-2');
  assert.deepEqual(received[1], Uint8Array.of(1, 2, 3));

  // Verify automatic PONG response
  await until(() => dc2.sent.some((f) => f.wsOpcode === RemoteTunnelWebSocketOpcode.PONG));
  const pong = dc2.sent.find((f) => f.wsOpcode === RemoteTunnelWebSocketOpcode.PONG)!;
  assert.deepEqual(pong.payload, Uint8Array.of(9, 8));

  // Client initiates clean WS CLOSE and awaits peer CLOSE handshake
  ws.close(1000, 'normal-shutdown');
  await until(() => dc2.sent.some((f) => f.wsOpcode === RemoteTunnelWebSocketOpcode.CLOSE));
  const closeFrame = dc2.sent.find((f) => f.wsOpcode === RemoteTunnelWebSocketOpcode.CLOSE)!;
  assert.equal(closeFrame.wsCloseCode, 1000);
  assert.equal(closeFrame.wsCloseReason, 'normal-shutdown');
  assert.equal(closeFrame.endOfStream, true);
  assert.equal(ws.readyState, 'closing');
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: open.streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.CLOSE,
    wsFin: true,
    wsCloseCode: 1000,
    wsCloseReason: 'normal-shutdown',
    endOfStream: true,
  });
  assert.equal(ws.readyState, 'closed');
  assert.deepEqual(closedEvents, [{ code: 1000, reason: 'normal-shutdown', wasClean: true }]);
  assert.equal(transport.activeStreamCount, 0);
  transport.close();
});

test('GOAWAY aborts only streams > lastStreamId and allows earlier streams to complete cleanly', async () => {
  const dc2 = new MockTunnelChannel();
  const transport = new RuntimeTunnelChannelTransport(dc2, { baseUrl: 'https://anything.nimi.app/' });

  const first = transport.fetch('/api/first');
  const second = transport.fetch('/api/second');
  await until(() => dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN).length === 2);

  dc2.receive({
    kind: RemoteTunnelFrameKind.GOAWAY,
    lastStreamId: 1,
    detail: 'restarting host',
  });

  await assert.rejects(second, { reasonCode: 'REMOTE_TUNNEL_GOAWAY' });

  // Stream 1 (<= lastStreamId) still completes!
  dc2.receive({
    kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
    streamId: 1,
    statusCode: 200,
    endOfStream: true,
  });
  const firstRes = await first;
  assert.equal(firstRes.status, 200);

  // New stream after GOAWAY is rejected immediately.
  await assert.rejects(transport.fetch('/api/third'), { reasonCode: 'REMOTE_TUNNEL_GOAWAY' });
  transport.close();
});

test('HOST_DISCONNECTED reset and DC2 channel close NEVER close DC1, and GetRemoteAppTunnelStatus / RequestRemoteAppWake work over DC1 (including DESKTOP_HOME_UNAVAILABLE)', async () => {
  const dc1 = new MockControlChannel();
  const tunnelChannels: MockTunnelChannel[] = [];
  let peerClosed = false;

  const session = createSessionStub(['runtime.consume', 'remote.tunnel']);
  const listen = () => () => undefined;

  const connected = await connectRemoteRuntime(session, {
    peerFactory: () => ({
      localDescription: { type: 'offer', sdp: 'v=0' },
      iceGatheringState: 'complete',
      connectionState: 'connected',
      createDataChannel: () => dc1,
      createTunnelChannel: () => {
        const ch = new MockTunnelChannel('open');
        tunnelChannels.push(ch);
        return ch;
      },
      createOffer: async () => ({ type: 'offer', sdp: 'v=0' }),
      setLocalDescription: async () => undefined,
      setRemoteDescription: async () => dc1.sendOpeningFrame(),
      onGatheringChange: listen,
      onConnectionChange: listen,
      close() {
        peerClosed = true;
      },
    }),
  });

  assert.equal(connected.role, 'app');
  if (connected.role !== 'app') throw new Error('expected app role');
  assert.equal(tunnelChannels.length, 1);
  assert.ok(connected.tunnel, 'expected tunnel client when remote.tunnel is declared');

  // 1. RESET(HOST_DISCONNECTED) aborts the affected stream without closing DC2 or DC1!
  const firstDc2 = tunnelChannels[0]!;
  const abortedFetch = connected.tunnel.fetch('/api/workspaces');
  await until(() => firstDc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  firstDc2.receive({
    kind: RemoteTunnelFrameKind.RESET,
    streamId: firstDc2.sent[0]!.streamId,
    resetCode: RemoteTunnelResetCode.HOST_DISCONNECTED,
    detail: 'local host exited',
  });
  await assert.rejects(abortedFetch, { reasonCode: 'REMOTE_TUNNEL_RESET_HOST_DISCONNECTED' });
  assert.equal(connected.closed, false);
  assert.equal(dc1.readyState, 'open');
  assert.equal(peerClosed, false);

  // 2. Even closing DC2 completely MUST NOT close DC1!
  firstDc2.close();
  assert.equal(connected.closed, false);
  assert.equal(dc1.readyState, 'open');
  assert.equal(peerClosed, false);

  // 3. DC1 GetRemoteAppTunnelStatus & RequestRemoteAppWake (including DESKTOP_HOME_UNAVAILABLE) keep working!
  let wakeReplyIndex = 0;
  const wakeReplies = [
    RequestRemoteAppWakeResponse.create({
      status: RemoteAppWakeStatus.DESKTOP_HOME_UNAVAILABLE,
      reasonCode: ReasonCode.LOCAL_APP_OWNER_UNAVAILABLE,
      detail: 'Desktop Home is not currently attached to launch local Apps',
    }),
    RequestRemoteAppWakeResponse.create({
      status: RemoteAppWakeStatus.READY,
      reasonCode: ReasonCode.ACTION_EXECUTED,
    }),
  ];
  dc1.onSend = (frame) => {
    if (frame.method === '/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAppTunnelStatus') {
      dc1.replyUnary(
        frame.requestId,
        GetRemoteAppTunnelStatusResponse.toBinary(
          GetRemoteAppTunnelStatusResponse.create({
            tunnelReady: false,
            appRunning: false,
            wakePolicyEnabled: true,
            desktopHomeAvailable: false,
          }),
        ),
      );
    } else if (frame.method === '/nimi.runtime.v1.RuntimeRemoteAccessService/RequestRemoteAppWake') {
      const reply = wakeReplies[wakeReplyIndex++]!;
      dc1.replyUnary(frame.requestId, RequestRemoteAppWakeResponse.toBinary(reply));
    }
  };

  const status = await connected.getRemoteAppTunnelStatus();
  assert.deepEqual(status, {
    tunnelReady: false,
    appRunning: false,
    wakePolicyEnabled: true,
    desktopHomeAvailable: false,
  });

  const homeUnavailable = await connected.tunnel.requestWake();
  assert.deepEqual(homeUnavailable, {
    status: 'DESKTOP_HOME_UNAVAILABLE',
    reasonCode: 'LOCAL_APP_OWNER_UNAVAILABLE',
    detail: 'Desktop Home is not currently attached to launch local Apps',
  });

  const readyWake = await connected.requestRemoteAppWake();
  assert.deepEqual(readyWake, {
    status: 'READY',
    reasonCode: 'ACTION_EXECUTED',
    detail: '',
  });

  // 4. Subsequent tunnel fetch lazily opens a fresh DC2 channel on the same still-open peer!
  const recoveredFetch = connected.tunnel.fetch('/api/workspaces');
  assert.equal(tunnelChannels.length, 2);
  const secondDc2 = tunnelChannels[1]!;
  await until(() => secondDc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  secondDc2.receive({
    kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
    streamId: secondDc2.sent[0]!.streamId,
    statusCode: 200,
    headers: [{ name: 'content-type', value: 'application/json' }],
  });
  secondDc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: secondDc2.sent[0]!.streamId,
    payload: new TextEncoder().encode('{"recovered":true}'),
    endOfStream: true,
  });
  const recoveredRes = await recoveredFetch;
  assert.deepEqual(await recoveredRes.json(), { recovered: true });

  // Closing the peer closes BOTH DC1 and DC2 cleanly.
  connected.close();
  assert.equal(connected.closed, true);
  assert.equal(dc1.readyState, 'closed');
  assert.equal(secondDc2.readyState, 'closed');
  assert.equal(peerClosed, true);
});

test('a missing or invalid App opening frame is distinct from an unavailable connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const mode of ['missing', 'invalid', 'disconnected', 'cancelled'] as const) {
    const channel = new MockControlChannel();
    const controller = new AbortController();
    const states: string[] = [];
    const listen = () => () => undefined;
    let answered = false;
    const connecting = connectRemoteRuntime(createSessionStub(['runtime.consume']), {
      signal: controller.signal,
      onState: state => states.push(state),
      peerFactory: () => ({
        localDescription: { type: 'offer', sdp: 'v=0' }, iceGatheringState: 'complete', connectionState: 'connected',
        createDataChannel: () => channel, createOffer: async () => ({ type: 'offer', sdp: 'v=0' }),
        setLocalDescription: async () => undefined,
        setRemoteDescription: async () => {
          if (mode === 'invalid') channel.replyUnary(1, new Uint8Array());
          if (mode === 'disconnected') channel.readyState = 'connecting';
          answered = true;
        },
        onGatheringChange: listen, onConnectionChange: listen, close() {},
      }),
    });
    const failed = assert.rejects(connecting, mode === 'missing' || mode === 'invalid'
      ? { reasonCode: 'SDK_RUNTIME_REMOTE_PROTOCOL_INVALID', actionHint: 'upgrade_sdk_or_runtime' }
      : { reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' });
    await until(() => states.includes('waiting-for-pc'));
    t.mock.timers.tick(300);
    await until(() => answered);
    if (mode === 'cancelled') controller.abort();
    else t.mock.timers.tick(15_000);
    await failed;
    assert.equal(channel.readyState, 'closed');
    assert.equal(states.includes('connected'), false);
    assert.equal(channel.sent.length, 0);
  }
});

test('ordinary Tier-1 remote app without remote.tunnel does NOT open DC2', async () => {
  const dc1 = new MockControlChannel();
  let tunnelCreated = 0;
  const session = createSessionStub(['runtime.consume', 'realm.data']);
  const listen = () => () => undefined;

  const connected = await connectRemoteRuntime(session, {
    peerFactory: () => ({
      localDescription: { type: 'offer', sdp: 'v=0' },
      iceGatheringState: 'complete',
      connectionState: 'connected',
      createDataChannel: () => dc1,
      createTunnelChannel: () => {
        tunnelCreated += 1;
        return new MockTunnelChannel('open');
      },
      createOffer: async () => ({ type: 'offer', sdp: 'v=0' }),
      setLocalDescription: async () => undefined,
      setRemoteDescription: async () => dc1.sendOpeningFrame(),
      onGatheringChange: listen,
      onConnectionChange: listen,
      close() {},
    }),
  });

  assert.equal(connected.role, 'app');
  if (connected.role !== 'app') throw new Error('expected app role');
  assert.equal(connected.features.modelSettings, true);
  assert.equal(connected.features.agentManagement, false);
  assert.equal(dc1.sent.length, 0, 'display availability never probes business operations');
  assert.equal(tunnelCreated, 0);
  assert.equal(connected.tunnel, undefined);
  connected.close();
});

test('WS PING/PONG with payload under tight flow-control window causes zero FLOW_CONTROL_VIOLATION and zero window inflation, and >125B control frame triggers PROTOCOL_ERROR', async () => {
  const dc2 = new MockTunnelChannel();
  const transport = new RuntimeTunnelChannelTransport(dc2, {
    baseUrl: 'https://anything.nimi.app/',
    initialWindowBytes: 64,
    creditLowWatermarkBytes: 32,
  });

  const ws = await transport.openWebSocket('wss://anything.nimi.app/api/ws-tight');
  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  const streamId = dc2.sent[0]!.streamId;

  dc2.receive({
    kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
    streamId,
    statusCode: 101,
  });
  assert.equal(ws.readyState, 'open');

  const received: Array<string | Uint8Array> = [];
  ws.onMessage((msg) => received.push(msg));

  // Consume 31 bytes of TEXT (< 32-byte low watermark -> 0 CREDIT emitted yet).
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.TEXT,
    wsFin: true,
    payload: new TextEncoder().encode('a'.repeat(31)),
  });

  // Receive 3 x 60-byte PING + 2 x 60-byte PONG (300 bytes total >> 64-byte receive window!).
  for (let i = 0; i < 3; i += 1) {
    dc2.receive({
      kind: RemoteTunnelFrameKind.DATA,
      streamId,
      wsOpcode: RemoteTunnelWebSocketOpcode.PING,
      wsFin: true,
      payload: new Uint8Array(60).fill(i + 1),
    });
  }
  for (let i = 0; i < 2; i += 1) {
    dc2.receive({
      kind: RemoteTunnelFrameKind.DATA,
      streamId,
      wsOpcode: RemoteTunnelWebSocketOpcode.PONG,
      wsFin: true,
      payload: new Uint8Array(60).fill(0xaa),
    });
  }

  await until(() => dc2.sent.filter((f) => f.wsOpcode === RemoteTunnelWebSocketOpcode.PONG).length === 3);
  assert.equal(dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.RESET), false);
  assert.equal(dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.CREDIT), false);

  // Consume 1 more byte of TEXT (32 bytes total == low watermark) -> CREDIT MUST be exactly 32 (zero inflation!).
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.TEXT,
    wsFin: true,
    payload: new TextEncoder().encode('b'),
  });
  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.CREDIT));
  const credits = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.CREDIT);
  assert.equal(credits.length, 1);
  assert.equal(credits[0]!.windowBytes, 32);
  assert.deepEqual(received, ['a'.repeat(31), 'b']);

  // Oversized 126-byte PING -> RESET(PROTOCOL_ERROR)
  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.PING,
    wsFin: true,
    payload: new Uint8Array(126).fill(0x55),
  });
  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.RESET));
  const reset = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.RESET)!;
  assert.equal(reset.resetCode, RemoteTunnelResetCode.PROTOCOL_ERROR);
  transport.close();
});

test('CREDIT preempts saturated #dataQueue and bypasses SCTP backpressure cap during outbound upload', async () => {
  const dc2 = new MockTunnelChannel();
  const transport = new RuntimeTunnelChannelTransport(dc2, {
    baseUrl: 'https://anything.nimi.app/',
    maxBufferedBytes: 64 * 1024,
  });

  // Stream 1: start a 128 KiB POST upload and saturate bufferedAmount so its remaining DATA chunks stall in #dataQueue.
  const uploadPayload = new Uint8Array(128 * 1024).fill(0x33);
  dc2.onSend = (frame) => {
    if (frame.streamId === 1 && frame.kind === RemoteTunnelFrameKind.DATA) {
      dc2.bufferedAmount = 512 * 1024; // Stall #dataQueue above maxBufferedBytes
    }
  };
  const uploadPromise = transport.fetch('/api/upload', {
    method: 'POST',
    body: uploadPayload,
  });

  // Wait until upload stream stalls with bufferedAmount > maxBufferedBytes and remaining DATA queued.
  await until(() => dc2.bufferedAmount === 512 * 1024);
  const uploadDataCountWhileStalled = dc2.sent.filter(
    (f) => f.streamId === 1 && f.kind === RemoteTunnelFrameKind.DATA,
  ).length;
  assert.ok(uploadDataCountWhileStalled < 8, 'upload DATA must be stalled behind backpressure cap');

  // Stream 2: open an SSE download before stalling? Open stream 2 cleanly by briefly noting OPEN can be sent or already open:
  // Actually open stream 2 BEFORE stalling #dataQueue so both streams are active simultaneously!
  transport.close();
  await assert.rejects(uploadPromise);

  // Clean simultaneous two-stream test:
  const dc2b = new MockTunnelChannel();
  const transport2 = new RuntimeTunnelChannelTransport(dc2b, {
    baseUrl: 'https://anything.nimi.app/',
    maxBufferedBytes: 64 * 1024,
  });

  const downloadPromise = transport2.fetch('/api/download');
  await until(() => dc2b.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  const downloadStreamId = dc2b.sent[0]!.streamId;
  dc2b.receive({
    kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
    streamId: downloadStreamId,
    statusCode: 200,
    headers: [{ name: 'content-type', value: 'application/octet-stream' }],
  });
  const downloadRes = await downloadPromise;
  const reader = downloadRes.body!.getReader();

  // Start upload stream 2 and stall #dataQueue immediately after its first DATA chunk.
  let stalledAtUploadChunks = 0;
  dc2b.onSend = (frame) => {
    if (frame.streamId === 2 && frame.kind === RemoteTunnelFrameKind.DATA && dc2b.bufferedAmount === 0) {
      dc2b.bufferedAmount = 512 * 1024;
      stalledAtUploadChunks = dc2b.sent.filter((f) => f.streamId === 2 && f.kind === RemoteTunnelFrameKind.DATA).length;
    }
  };
  const upload2Promise = transport2.fetch('/api/upload', {
    method: 'POST',
    body: new Uint8Array(128 * 1024).fill(0x44),
  });
  await until(() => dc2b.bufferedAmount === 512 * 1024);
  assert.equal(stalledAtUploadChunks, 1);

  // Deliver 64 KiB on download stream 1 and consume it while upload stream 2 is STILL stalled in #dataQueue!
  dc2b.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: downloadStreamId,
    payload: new Uint8Array(REMOTE_TUNNEL_CREDIT_LOW_WATERMARK).fill(0x55),
    endOfStream: false,
  });
  const chunk = await reader.read();
  assert.equal(chunk.done, false);
  assert.equal(chunk.value!.byteLength, REMOTE_TUNNEL_CREDIT_LOW_WATERMARK);

  // CREDIT for stream 1 MUST bypass stalled #dataQueue immediately even though bufferedAmount is STILL 512 KiB!
  await until(() => dc2b.sent.some((f) => f.kind === RemoteTunnelFrameKind.CREDIT && f.streamId === downloadStreamId));
  const uploadChunksAfterCredit = dc2b.sent.filter(
    (f) => f.streamId === 2 && f.kind === RemoteTunnelFrameKind.DATA,
  ).length;
  assert.equal(uploadChunksAfterCredit, 1, 'stalled upload DATA must remain queued while CREDIT preempts');
  const creditFrame = dc2b.sent.find((f) => f.kind === RemoteTunnelFrameKind.CREDIT && f.streamId === downloadStreamId)!;
  assert.equal(creditFrame.windowBytes, REMOTE_TUNNEL_CREDIT_LOW_WATERMARK);

  transport2.close();
  await assert.rejects(upload2Promise);
});

test('GOAWAY drains active streams and closes old DC2 channel (immediately if 0 active streams), and createRemoteTunnelClient closes stale/closing DC2 before reconnecting', async () => {
  // 1) Immediate close on GOAWAY when 0 active streams
  const idleDc2 = new MockTunnelChannel('open');
  const idleTransport = new RuntimeTunnelChannelTransport(idleDc2, { baseUrl: 'https://anything.nimi.app/' });
  idleDc2.receive({ kind: RemoteTunnelFrameKind.GOAWAY, lastStreamId: 0, detail: 'idle-shutdown' });
  assert.equal(idleDc2.readyState, 'closed');
  assert.equal(idleTransport.closed, true);
  assert.equal(idleTransport.goawayReceived, true);

  // 2) Drains in-flight stream <= lastStreamId, then closes old DC2 as soon as active streams reach 0
  const drainingDc2 = new MockTunnelChannel('open');
  const drainingTransport = new RuntimeTunnelChannelTransport(drainingDc2, { baseUrl: 'https://anything.nimi.app/' });
  const req1 = drainingTransport.fetch('/api/one');
  const req2 = drainingTransport.fetch('/api/two');
  await until(() => drainingDc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.OPEN).length === 2);

  drainingDc2.receive({ kind: RemoteTunnelFrameKind.GOAWAY, lastStreamId: 1, detail: 'restart' });
  await assert.rejects(req2, { reasonCode: 'REMOTE_TUNNEL_GOAWAY' });
  assert.equal(drainingDc2.readyState, 'open', 'old DC2 must stay open while stream 1 drains');

  drainingDc2.receive({
    kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
    streamId: 1,
    statusCode: 200,
    endOfStream: true,
  });
  const res1 = await req1;
  assert.equal(res1.status, 200);
  assert.equal(drainingDc2.readyState, 'closed', 'old DC2 must close once drained after GOAWAY');
  assert.equal(drainingTransport.closed, true);

  // 3) createRemoteTunnelClient closes stale/goaway AND closing DC2 BEFORE calling createChannel()
  const events: string[] = [];
  const created: MockTunnelChannel[] = [];
  const makeTrackedChannel = (label: string) => {
    const ch = new MockTunnelChannel('open');
    const origClose = ch.close.bind(ch);
    ch.close = () => {
      if (ch.readyState !== 'closed') {
        events.push(`close:${label}`);
      }
      origClose();
    };
    created.push(ch);
    return ch;
  };

  const ch1 = makeTrackedChannel('dc2-1');
  const client = createRemoteTunnelClient({
    channel: ch1,
    createChannel: () => {
      const label = `dc2-${created.length + 1}`;
      events.push(`create:${label}`);
      return makeTrackedChannel(label);
    },
    isPeerOpen: () => true,
    runtime: {
      getRemoteAppTunnelStatus: async () => ({
        tunnelReady: true,
        appRunning: true,
        wakePolicyEnabled: false,
        desktopHomeAvailable: true,
      }),
      requestRemoteAppWake: async () => ({
        status: RemoteAppWakeStatus.READY,
        reasonCode: ReasonCode.ACTION_EXECUTED,
        detail: '',
      }),
    },
  });

  // Start stream 1 on ch1, receive GOAWAY(lastStreamId: 1), then open a new request while stream 1 hasn't drained yet ->
  // ensureTransport() MUST close ch1 BEFORE calling createChannel()!
  const staleInflight = client.fetch('/api/draining');
  await until(() => ch1.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  ch1.receive({ kind: RemoteTunnelFrameKind.GOAWAY, lastStreamId: 1, detail: 'rolling' });
  assert.equal(ch1.readyState, 'open');

  const reconnectPromise = client.fetch('/api/reconnected');
  await assert.rejects(staleInflight);
  assert.deepEqual(events.slice(0, 2), ['close:dc2-1', 'create:dc2-2']);
  assert.equal(ch1.readyState, 'closed');

  const ch2 = created[1]!;
  await until(() => ch2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  ch2.receive({ kind: RemoteTunnelFrameKind.RESPONSE_HEAD, streamId: 1, statusCode: 200, endOfStream: true });
  assert.equal((await reconnectPromise).status, 200);

  // If ch2 transitions to readyState === 'closing' without firing onClose, ensureTransport() closes ch2 and opens ch3!
  ch2.readyState = 'closing';
  const afterClosingPromise = client.fetch('/api/after-closing');
  assert.deepEqual(events.slice(2, 4), ['close:dc2-2', 'create:dc2-3']);
  const ch3 = created[2]!;
  await until(() => ch3.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  ch3.receive({ kind: RemoteTunnelFrameKind.RESPONSE_HEAD, streamId: 1, statusCode: 200, endOfStream: true });
  assert.equal((await afterClosingPromise).status, 200);

  client.close();
});

test('RuntimeTunnelChannelTransport: #kickWriter does not spin when channel is connecting or closing with queued frames', async () => {
  // 1) Queue frame while connecting -> must not spin microtask loop; flushes once onOpen fires
  const connectingCh = new MockTunnelChannel('connecting');
  const connectingTransport = new RuntimeTunnelChannelTransport(connectingCh, { baseUrl: 'https://anything.nimi.app/' });
  connectingTransport.sendGoaway(0, 'queued-while-connecting');
  // A macrotask timer would be starved forever if #kickWriter spun in a microtask loop.
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(connectingCh.sent.length, 0);
  connectingCh.open();
  await until(() => connectingCh.sent.some((f) => f.kind === RemoteTunnelFrameKind.GOAWAY));
  connectingTransport.close();

  // 2) Channel transitions to closing before onClose fires -> queued frames must not spin
  const closingCh = new MockTunnelChannel('closing');
  const closingTransport = new RuntimeTunnelChannelTransport(closingCh, { baseUrl: 'https://anything.nimi.app/' });
  closingTransport.sendGoaway(0, 'queued-while-closing');
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(closingCh.sent.length, 0);
  closingTransport.close();
});

test('RuntimeTunnelChannelTransport: normal WebSocket close() drains messages waiting for send credit before CLOSE', async () => {
  const dc2 = new MockTunnelChannel('open');
  const transport = new RuntimeTunnelChannelTransport(dc2, {
    baseUrl: 'https://anything.nimi.app/',
    initialWindowBytes: 64 * 1024,
    creditLowWatermarkBytes: 16 * 1024,
  });

  const wsPromise = transport.openWebSocket('/api/ws');
  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  const open = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.OPEN)!;
  dc2.receive({
    kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
    streamId: open.streamId,
    statusCode: 101,
    initialWindowBytes: 64 * 1024,
  });
  const ws = await wsPromise;

  const closedEvents: Array<{ code: number; reason: string; wasClean: boolean }> = [];
  ws.onClose((code, reason, wasClean) => closedEvents.push({ code, reason, wasClean }));

  // 200 KiB exceeds initial 64 KiB send window, forcing #pumpWsOutbound to pause on #waitForSendCredit
  const largePayload = 'Z'.repeat(200 * 1024);
  ws.send(largePayload);
  ws.close(1000, 'done-sending');

  assert.equal(ws.readyState, 'closing');
  await until(() =>
    dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.DATA && f.wsOpcode === RemoteTunnelWebSocketOpcode.TEXT)
      .reduce((sum, f) => sum + f.payload.byteLength, 0) === 64 * 1024,
  );
  // CLOSE must NOT have been sent before the remaining bytes are granted credit and written
  assert.equal(
    dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.DATA && f.wsOpcode === RemoteTunnelWebSocketOpcode.CLOSE),
    false,
  );
  assert.equal(closedEvents.length, 0);

  // Grant enough credit for the remainder
  dc2.receive({
    kind: RemoteTunnelFrameKind.CREDIT,
    streamId: open.streamId,
    windowBytes: 256 * 1024,
  });

  await until(() =>
    dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.DATA && f.wsOpcode === RemoteTunnelWebSocketOpcode.CLOSE),
  );
  const dataFrames = dc2.sent.filter((f) => f.kind === RemoteTunnelFrameKind.DATA && f.streamId === open.streamId);
  const closeIdx = dataFrames.findIndex((f) => f.wsOpcode === RemoteTunnelWebSocketOpcode.CLOSE);
  assert.equal(closeIdx, dataFrames.length - 1, 'CLOSE frame must trail all drained payload fragments');
  const receivedText = Buffer.concat(
    dataFrames.slice(0, closeIdx).map((f) => Buffer.from(f.payload)),
  ).toString('utf8');
  assert.equal(receivedText, largePayload);
  assert.equal(dataFrames[closeIdx]!.wsCloseCode, 1000);
  assert.equal(dataFrames[closeIdx]!.wsCloseReason, 'done-sending');
  // While peer has not yet echoed CLOSE, WebSocket stays in 'closing' so a simultaneous peer CLOSE
  // with a different code/reason (e.g. 1001/maintenance) is reported accurately!
  assert.equal(ws.readyState, 'closing');
  assert.equal(closedEvents.length, 0);

  dc2.receive({
    kind: RemoteTunnelFrameKind.DATA,
    streamId: open.streamId,
    wsOpcode: RemoteTunnelWebSocketOpcode.CLOSE,
    wsFin: true,
    wsCloseCode: 1001,
    wsCloseReason: 'maintenance',
    endOfStream: true,
  });
  assert.equal(ws.readyState, 'closed');
  assert.equal(closedEvents.length, 1);
  assert.deepEqual(closedEvents[0], { code: 1001, reason: 'maintenance', wasClean: true });

  transport.close();
});

test('RuntimeTunnelChannelTransport: local WebSocket close() emits RESET and reports non-clean 1006 on handshake timeout if peer never echoes CLOSE', async () => {
  const dc2 = new MockTunnelChannel('open');
  const transport = new RuntimeTunnelChannelTransport(dc2, {
    baseUrl: 'https://anything.nimi.app/',
    wsCloseHandshakeTimeoutMs: 25,
  });
  const wsPromise = transport.openWebSocket('/api/ws-timeout');
  await until(() => dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.OPEN));
  const open = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.OPEN)!;
  dc2.receive({ kind: RemoteTunnelFrameKind.RESPONSE_HEAD, streamId: open.streamId, statusCode: 101 });
  const ws = await wsPromise;

  const closedEvents: Array<{ code: number; reason: string; wasClean: boolean }> = [];
  ws.onClose((code, reason, wasClean) => closedEvents.push({ code, reason, wasClean }));
  ws.close(1000, 'local-goodbye');

  await until(() => closedEvents.length === 1 && dc2.sent.some((f) => f.kind === RemoteTunnelFrameKind.RESET));
  const closeFrame = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.DATA && f.wsOpcode === RemoteTunnelWebSocketOpcode.CLOSE);
  assert.ok(closeFrame, 'expected outbound CLOSE frame before handshake timeout');
  assert.equal(closeFrame.wsCloseCode, 1000);
  assert.equal(closeFrame.wsCloseReason, 'local-goodbye');
  const resetFrame = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.RESET && f.streamId === open.streamId);
  assert.ok(resetFrame, 'expected RESET frame on WebSocket close handshake timeout');
  assert.equal(resetFrame.resetCode, RemoteTunnelResetCode.CANCELLED);
  assert.equal(ws.readyState, 'closed');
  assert.deepEqual(closedEvents[0], { code: 1006, reason: '', wasClean: false });
  assert.equal(transport.activeStreamCount, 0);
  transport.close();
});

test('RuntimeTunnelChannelTransport: fetch replaces input Request headers when init.headers is defined and inherits when undefined', async () => {
  const dc2 = new MockTunnelChannel('open');
  const transport = new RuntimeTunnelChannelTransport(dc2, { baseUrl: 'https://anything.nimi.app/' });

  dc2.onSend = (frame) => {
    if (frame.kind === RemoteTunnelFrameKind.OPEN) {
      dc2.receive({
        kind: RemoteTunnelFrameKind.RESPONSE_HEAD,
        streamId: frame.streamId,
        statusCode: 200,
        endOfStream: true,
      });
    }
  };

  // 1) init.headers omitted (undefined) -> inherits input Request headers
  const req1 = new Request('https://anything.nimi.app/api/headers-inherit', {
    headers: { 'X-From-Request': 'keep-me', 'X-Shared': 'req-value' },
  });
  await transport.fetch(req1);
  const open1 = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.OPEN && f.pathAndQuery === '/api/headers-inherit')!;
  assert.deepEqual(
    open1.headers.map((h) => [h.name, h.value]),
    [
      ['x-from-request', 'keep-me'],
      ['x-shared', 'req-value'],
    ],
  );

  // 2) init.headers explicitly provided -> REPLACES input Request headers per WHATWG Fetch Standard
  const req2 = new Request('https://anything.nimi.app/api/headers-replace', {
    headers: { 'X-From-Request': 'must-be-replaced', 'X-Shared': 'old-value' },
  });
  await transport.fetch(req2, {
    headers: { 'X-From-Init': 'only-this' },
  });
  const open2 = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.OPEN && f.pathAndQuery === '/api/headers-replace')!;
  assert.deepEqual(open2.headers.map((h) => [h.name, h.value]), [['x-from-init', 'only-this']]);

  // 3) init.headers explicitly empty object -> clears input Request headers
  const req3 = new Request('https://anything.nimi.app/api/headers-empty', {
    headers: { 'X-From-Request': 'must-be-cleared' },
  });
  await transport.fetch(req3, { headers: {} });
  const open3 = dc2.sent.find((f) => f.kind === RemoteTunnelFrameKind.OPEN && f.pathAndQuery === '/api/headers-empty')!;
  assert.deepEqual(open3.headers, []);

  transport.close();
});
