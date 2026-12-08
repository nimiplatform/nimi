// @vitest-environment node
import { createHash } from 'node:crypto';
import http, { type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RemoteTunnelFrame as GeneratedRemoteTunnelFrame,
  RemoteTunnelFrameKind as GeneratedRemoteTunnelFrameKind,
  RemoteTunnelStreamKind as GeneratedRemoteTunnelStreamKind,
  RemoteTunnelWebSocketOpcode as GeneratedRemoteTunnelWebSocketOpcode,
} from '@nimiplatform/sdk/runtime/generated';
import {
  REMOTE_TUNNEL_FRAME_KIND,
  REMOTE_TUNNEL_RESET_CODE,
  REMOTE_TUNNEL_STREAM_KIND,
  REMOTE_TUNNEL_WS_OPCODE,
  createBinaryLocalAppTunnelTransport,
  createNimiElectronLocalAppTunnelProxy,
  createProtectedLocalNapiTunnelTransport,
  decodeRemoteTunnelFrame,
  encodeRemoteTunnelFrame,
  intersectTunnelRoutes,
  matchTunnelRoute,
  sanitizeTunnelRequestHeaders,
  sanitizeTunnelResponseHeaders,
  sanitizeTunnelRouteRules,
  type NimiElectronLocalAppTunnelProxy,
  type NimiLocalAppTunnelTransport,
  type RemoteTunnelFrame,
  type RemoteTunnelRouteRule,
} from '../src/main/local-app-tunnel-proxy.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

class InMemoryTunnelTransport {
  readonly sentByHost: RemoteTunnelFrame[] = [];
  private readonly hostInbox: Array<{ completed: false; frame: RemoteTunnelFrame } | { completed: true }> = [];
  private readonly hostWaiters: Array<(item: { completed: false; frame: RemoteTunnelFrame } | { completed: true }) => void> = [];
  private readonly sentWaiters: Array<() => void> = [];
  closed = false;

  constructor(private readonly serverAllowedRoutes?: readonly RemoteTunnelRouteRule[]) {}

  asTransport(): NimiLocalAppTunnelTransport {
    return {
      open: async ({ routes }) => ({
        activeRoutes: this.serverAllowedRoutes ?? routes,
        send: async (frame) => {
          this.sentByHost.push(frame);
          const waiters = this.sentWaiters.splice(0);
          for (const notify of waiters) {
            notify();
          }
        },
        next: async () => {
          if (this.hostInbox.length > 0) {
            return this.hostInbox.shift()!;
          }
          return new Promise((resolve) => {
            this.hostWaiters.push(resolve);
          });
        },
        close: async () => {
          this.closed = true;
          this.pushEof();
        },
      }),
    };
  }

  pushToHost(frame: RemoteTunnelFrame): void {
    const item = { completed: false as const, frame };
    if (this.hostWaiters.length > 0) {
      this.hostWaiters.shift()!(item);
    } else {
      this.hostInbox.push(item);
    }
  }

  pushEof(): void {
    const item = { completed: true as const };
    while (this.hostWaiters.length > 0) {
      this.hostWaiters.shift()!(item);
    }
    this.hostInbox.push(item);
  }

  async waitForSent(predicate: (frames: readonly RemoteTunnelFrame[]) => boolean, timeoutMs = 3_000): Promise<void> {
    if (predicate(this.sentByHost)) return;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const check = () => {
        if (settled) return;
        if (predicate(this.sentByHost)) {
          settled = true;
          clearTimeout(timer);
          resolve();
        } else {
          this.sentWaiters.push(check);
        }
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = this.sentWaiters.indexOf(check);
        if (idx >= 0) this.sentWaiters.splice(idx, 1);
        reject(new Error('Timed out waiting for host tunnel frame'));
      }, timeoutMs);
      this.sentWaiters.push(check);
    });
  }
}

function listenServer(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

function encodeUnmaskedServerWsFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const len = payload.byteLength;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;
  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  if (len < 126) {
    out[1] = len;
  } else if (len <= 0xffff) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(out, headerLen);
  return out;
}

function decodeMaskedClientWsFrames(buffer: Buffer): Array<{ opcode: number; fin: boolean; payload: Buffer }> {
  const frames: Array<{ opcode: number; fin: boolean; payload: Buffer }> = [];
  let offset = 0;
  while (offset + 2 <= buffer.byteLength) {
    const b0 = buffer[offset]!;
    const b1 = buffer[offset + 1]!;
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.byteLength) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (pos + 8 > buffer.byteLength) break;
      len = Number(buffer.readBigUInt64BE(pos));
      pos += 8;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buffer.byteLength) break;
    const mask = masked ? buffer.subarray(pos, pos + 4) : null;
    pos += maskLen;
    const payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i += 1) {
      payload[i] = mask ? (buffer[pos + i]! ^ mask[i & 3]!) : buffer[pos + i]!;
    }
    frames.push({ opcode, fin, payload });
    offset = pos + len;
  }
  return frames;
}

describe('Electron Host local-app-tunnel-proxy', () => {
  const serversToClose: Server[] = [];
  const socketsToDestroy: Duplex[] = [];
  const proxiesToClose: NimiElectronLocalAppTunnelProxy[] = [];

  afterEach(async () => {
    while (proxiesToClose.length > 0) {
      await proxiesToClose.pop()!.close();
    }
    while (socketsToDestroy.length > 0) {
      socketsToDestroy.pop()!.destroy();
    }
    while (serversToClose.length > 0) {
      await closeServer(serversToClose.pop()!);
    }
  });

  it('roundtrips all RemoteTunnelFrame fields cleanly via generated protobuf binary codec and ignores unknown proto3 fields', () => {
    const original: RemoteTunnelFrame = {
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 42,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'POST',
      pathAndQuery: '/api/workspace/demo/chat?v=1',
      headers: [
        { name: 'content-type', value: 'application/json' },
        { name: 'x-test', value: 'yes' },
      ],
      initialReceiveWindowBytes: 65536,
      statusCode: 200,
      payload: Uint8Array.from([1, 2, 3, 254, 255]),
      endOfStream: true,
      windowBytes: 32768,
      wsOpcode: REMOTE_TUNNEL_WS_OPCODE.TEXT,
      wsFin: true,
      wsCloseCode: 1000,
      wsCloseReason: 'bye',
      resetCode: REMOTE_TUNNEL_RESET_CODE.ROUTE_FORBIDDEN,
      detail: 'forbidden',
      lastStreamId: 41,
    };
    const encoded = encodeRemoteTunnelFrame(original);
    const decoded = decodeRemoteTunnelFrame(encoded);
    expect({ ...decoded }).toEqual(original);

    // Unknown proto3 field (field #99, wire type 0, varint value 7 -> tag = (99 << 3) | 0 = 792 = [0x98, 0x06], val = [0x07])
    const withUnknownField = new Uint8Array(encoded.byteLength + 3);
    withUnknownField.set(encoded, 0);
    withUnknownField.set([0x98, 0x06, 0x07], encoded.byteLength);
    const decodedWithUnknown = decodeRemoteTunnelFrame(withUnknownField);
    expect(decodedWithUnknown.streamId).toBe(42);
    expect(decodedWithUnknown.pathAndQuery).toBe('/api/workspace/demo/chat?v=1');

    // Proto3 omitted wsFin (false) MUST decode to false, never undefined/true.
    const nonFinalChunkBytes = GeneratedRemoteTunnelFrame.toBinary(
      GeneratedRemoteTunnelFrame.create({
        kind: GeneratedRemoteTunnelFrameKind.DATA,
        streamId: 7,
        wsOpcode: GeneratedRemoteTunnelWebSocketOpcode.TEXT,
        wsFin: false,
        payload: new TextEncoder().encode('chunk-1'),
      }),
    );
    expect(decodeRemoteTunnelFrame(nonFinalChunkBytes).wsFin).toBe(false);
  });

  it('enforces strict route allowlist, header sanitization (3A zero Authorization), and 3xx Location stripping', async () => {
    const observedHeaders: Array<IncomingMessage['headers']> = [];
    const server = http.createServer((req, res) => {
      observedHeaders.push({ ...req.headers });
      if (req.url === '/api/workspace/alpha/redirect-loopback') {
        res.writeHead(302, {
          location: `http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/secret`,
          'set-cookie': 'sid=secret; HttpOnly',
          'x-safe': 'kept',
        });
        res.end();
        return;
      }
      if (req.url === '/api/workspace/alpha/redirect-evil') {
        res.writeHead(301, {
          location: 'https://evil.example/phish',
          'set-cookie': 'a=b',
        });
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'session=strip-me',
        'x-backend-ok': '1',
      });
      res.end(JSON.stringify({ url: req.url, ok: true }));
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const routes: RemoteTunnelRouteRule[] = [
      { path: '/api/workspace/:slug/chat', methods: ['GET', 'POST'], websocket: false },
      { path: '/api/workspace/:slug/redirect-loopback', methods: ['GET'], websocket: false },
      { path: '/api/workspace/:slug/redirect-evil', methods: ['GET'], websocket: false },
    ];
    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes,
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    // 1) Disallowed route, disallowed method, and traversal -> RESET(ROUTE_FORBIDDEN) without hitting backend
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/system/secrets',
      endOfStream: true,
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 2,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'DELETE',
      pathAndQuery: '/api/workspace/alpha/chat',
      endOfStream: true,
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 3,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/workspace/alpha/..%2f..%2fsystem/chat',
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.filter((f) => f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET).length === 3);
    for (const id of [1, 2, 3]) {
      const reset = transport.sentByHost.find((f) => f.streamId === id && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET);
      expect(reset?.resetCode).toBe(REMOTE_TUNNEL_RESET_CODE.ROUTE_FORBIDDEN);
    }
    expect(observedHeaders).toHaveLength(0);

    // 2) Allowed GET with sensitive headers -> stripped before hitting backend; Set-Cookie stripped on response
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 4,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/workspace/alpha/chat?q=1',
      headers: [
        { name: 'Authorization', value: 'Bearer secret-token' },
        { name: 'Cookie', value: 'auth=leak' },
        { name: 'Origin', value: 'https://remote.example' },
        { name: 'Host', value: 'spoofed.example' },
        { name: 'X-Nimi-Internal', value: 'forged' },
        { name: 'Sec-Fetch-Mode', value: 'cors' },
        { name: 'X-App-Client', value: 'kept-value' },
      ],
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 4 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream));

    const backendHdrs = observedHeaders[0]!;
    expect(backendHdrs.authorization).toBeUndefined();
    expect(backendHdrs.cookie).toBeUndefined();
    expect(backendHdrs.origin).toBeUndefined();
    expect(backendHdrs['x-nimi-internal']).toBeUndefined();
    expect(backendHdrs['sec-fetch-mode']).toBeUndefined();
    expect(backendHdrs['x-app-client']).toBe('kept-value');

    const head4 = transport.sentByHost.find((f) => f.streamId === 4 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head4.statusCode).toBe(200);
    expect(head4.headers?.some((h) => h.name === 'set-cookie')).toBe(false);
    expect(head4.headers?.find((h) => h.name === 'x-backend-ok')?.value).toBe('1');

    // 3) 3xx Location headers (both loopback port leak AND cross-origin redirect) stripped fail-closed
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 5,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/workspace/alpha/redirect-loopback',
      endOfStream: true,
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 6,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/workspace/alpha/redirect-evil',
      endOfStream: true,
    });
    await transport.waitForSent((frames) => (
      frames.some((f) => f.streamId === 5 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)
      && frames.some((f) => f.streamId === 6 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)
    ));
    const head5 = transport.sentByHost.find((f) => f.streamId === 5 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    const head6 = transport.sentByHost.find((f) => f.streamId === 6 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head5.headers?.some((h) => h.name === 'location' || h.name === 'set-cookie')).toBe(false);
    expect(head6.headers?.some((h) => h.name === 'location' || h.name === 'set-cookie')).toBe(false);

    // Also verify optional rewrite-loopback-only policy strips cross-origin while rewriting same-port loopback to path-only.
    const rewrittenLoopback = sanitizeTunnelResponseHeaders(
      [{ name: 'Location', value: 'http://127.0.0.1:4321/next?ok=1' }],
      302,
      'rewrite-loopback-only',
      4321,
    );
    expect(rewrittenLoopback).toEqual([{ name: 'location', value: '/next?ok=1' }]);
    const strippedCrossOrigin = sanitizeTunnelResponseHeaders(
      [{ name: 'Location', value: 'https://evil.example/steal' }],
      302,
      'rewrite-loopback-only',
      4321,
    );
    expect(strippedCrossOrigin).toEqual([]);
  });

  it('streams SSE incrementally and enforces bidirectional CREDIT flow control (backpressure + low-watermark + violation reset)', async () => {
    let sendSecondSseChunk!: () => void;
    let sseRequestAborted = false;
    let receivedPostBytes = 0;

    const server = http.createServer((req, res) => {
      if (req.url === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        res.write('data: first\n\n');
        req.on('close', () => {
          if (!res.writableEnded) sseRequestAborted = true;
        });
        sendSecondSseChunk = () => {
          if (!res.destroyed) {
            res.write('data: second\n\n');
            res.end();
          }
        };
        return;
      }
      if (req.url === '/api/big-download') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        // 160 KiB response to exercise 32 KiB initial window + CREDIT resume.
        res.end(Buffer.alloc(160 * 1024, 0x41));
        return;
      }
      if (req.url === '/api/big-upload') {
        req.on('data', (chunk: Buffer) => { receivedPostBytes += chunk.byteLength; });
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ receivedPostBytes }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [
        { path: '/api/stream', methods: ['GET'], websocket: false },
        { path: '/api/big-download', methods: ['GET'], websocket: false },
        { path: '/api/big-upload', methods: ['POST'], websocket: false },
      ],
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    // 1) Incremental SSE delivery before stream finishes, then RESET aborts backend request
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 10,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/stream',
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 10 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && !f.endOfStream));
    const firstChunk = transport.sentByHost.find((f) => f.streamId === 10 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA)!;
    expect(Buffer.from(firstChunk.payload!).toString('utf8')).toBe('data: first\n\n');
    expect(sendSecondSseChunk).toBeTypeOf('function');

    // Peer sends RESET -> local SSE request must abort cleanly.
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.RESET,
      streamId: 10,
      resetCode: REMOTE_TUNNEL_RESET_CODE.CANCELLED,
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sseRequestAborted).toBe(true);
    expect(proxy.activeStreamCount).toBe(0);

    // 2) Host -> Peer backpressure: initial window 32 KiB on 160 KiB download
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 11,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/big-download',
      initialReceiveWindowBytes: 32 * 1024,
      endOfStream: true,
    });
    await transport.waitForSent((frames) => {
      const total = frames
        .filter((f) => f.streamId === 11 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA)
        .reduce((sum, f) => sum + (f.payload?.byteLength ?? 0), 0);
      return total >= 32 * 1024;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const sentBeforeCredit = transport.sentByHost
      .filter((f) => f.streamId === 11 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA)
      .reduce((sum, f) => sum + (f.payload?.byteLength ?? 0), 0);
    // Proxy MUST NOT exceed the 32 KiB receive window before CREDIT arrives!
    expect(sentBeforeCredit).toBe(32 * 1024);
    expect(transport.sentByHost.some((f) => f.streamId === 11 && f.endOfStream)).toBe(false);

    // Grant 128 KiB CREDIT -> remaining 128 KiB drains and completes with endOfStream=true!
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.CREDIT,
      streamId: 11,
      windowBytes: 128 * 1024,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 11 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream));
    const sentTotal = transport.sentByHost
      .filter((f) => f.streamId === 11 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA)
      .reduce((sum, f) => sum + (f.payload?.byteLength ?? 0), 0);
    expect(sentTotal).toBe(160 * 1024);

    // 3) Peer -> Host upload (> 64 KiB low-watermark) triggers Host CREDIT back to peer
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 12,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'POST',
      pathAndQuery: '/api/big-upload',
      endOfStream: false,
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 12,
      payload: new Uint8Array(70 * 1024).fill(0x42),
      endOfStream: false,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 12 && f.kind === REMOTE_TUNNEL_FRAME_KIND.CREDIT));
    const credit = transport.sentByHost.find((f) => f.streamId === 12 && f.kind === REMOTE_TUNNEL_FRAME_KIND.CREDIT)!;
    expect(credit.windowBytes).toBe(70 * 1024);

    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 12,
      payload: new Uint8Array(10 * 1024).fill(0x43),
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 12 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream));
    expect(receivedPostBytes).toBe(80 * 1024);

    // 4) Peer exceeding receive window (>256 KiB) -> RESET(FLOW_CONTROL_VIOLATION)
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 13,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'POST',
      pathAndQuery: '/api/big-upload',
      endOfStream: false,
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 13,
      payload: new Uint8Array(300 * 1024),
      endOfStream: false,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 13 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    const violationReset = transport.sentByHost.find((f) => f.streamId === 13 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)!;
    expect(violationReset.resetCode).toBe(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION);
  });

  it('proxies WebSocket over RFC 6455 with stripped Origin/Cookie/Authorization, bidirectional TEXT/BINARY/CLOSE, and works through binary protobuf transport', async () => {
    let observedWsHeaders: IncomingMessage['headers'] | undefined;
    const receivedClientMessages: Array<{ opcode: number; text: string }> = [];

    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    server.on('upgrade', (req, socket: Duplex) => {
      observedWsHeaders = { ...req.headers };
      const key = String(req.headers['sec-websocket-key'] || '');
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n`
        + 'Set-Cookie: ws=strip-me\r\n'
        + 'X-Ws-Ready: yes\r\n'
        + '\r\n',
      );
      socket.on('data', (chunk: Buffer) => {
        for (const frame of decodeMaskedClientWsFrames(chunk)) {
          if (frame.opcode === 0x1) {
            const text = frame.payload.toString('utf8');
            receivedClientMessages.push({ opcode: frame.opcode, text });
            socket.write(encodeUnmaskedServerWsFrame(0x1, Buffer.from(`echo:${text}`, 'utf8')));
          } else if (frame.opcode === 0x2) {
            receivedClientMessages.push({ opcode: frame.opcode, text: frame.payload.toString('hex') });
            socket.write(encodeUnmaskedServerWsFrame(0x2, Buffer.from([0xde, 0xad])));
          } else if (frame.opcode === 0x8) {
            socket.write(encodeUnmaskedServerWsFrame(0x8, frame.payload));
            socket.end();
          }
        }
      });
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const innerTransport = new InMemoryTunnelTransport();
    const inner = innerTransport.asTransport();
    const binaryWrapped = createBinaryLocalAppTunnelTransport({
      open: async (openInput) => {
        const sess = await inner.open(openInput);
        return {
          activeRoutes: sess.activeRoutes,
          sendBytes: async (bytes) => sess.send(decodeRemoteTunnelFrame(bytes)),
          nextBytes: async () => {
            const item = await sess.next();
            if (item.completed) return { completed: true as const };
            return { completed: false as const, frameBytes: encodeRemoteTunnelFrame(item.frame) };
          },
          close: () => sess.close(),
        };
      },
    });

    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: binaryWrapped,
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [{ path: '/api/agent-invocation/:id', methods: [], websocket: true }],
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    innerTransport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/agent-invocation/inv-42',
      headers: [
        { name: 'Origin', value: 'null' },
        { name: 'Cookie', value: 'secret=1' },
        { name: 'Authorization', value: 'Bearer nope' },
        { name: 'X-Agent-Client', value: 'web' },
      ],
    });

    await innerTransport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD));
    const head = innerTransport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head.statusCode).toBe(101);
    expect(head.headers?.some((h) => h.name === 'set-cookie')).toBe(false);
    expect(head.headers?.find((h) => h.name === 'x-ws-ready')?.value).toBe('yes');

    // Origin, Cookie, Authorization must be stripped from the local WS dial!
    expect(observedWsHeaders?.origin).toBeUndefined();
    expect(observedWsHeaders?.cookie).toBeUndefined();
    expect(observedWsHeaders?.authorization).toBeUndefined();
    expect(observedWsHeaders?.['x-agent-client']).toBe('web');

    // Send TEXT + BINARY frames from peer -> local WS -> echoed back!
    innerTransport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 1,
      wsOpcode: REMOTE_TUNNEL_WS_OPCODE.TEXT,
      wsFin: true,
      payload: Buffer.from('hello-ws', 'utf8'),
    });
    innerTransport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 1,
      wsOpcode: REMOTE_TUNNEL_WS_OPCODE.BINARY,
      wsFin: true,
      payload: Uint8Array.from([0xca, 0xfe]),
    });

    await innerTransport.waitForSent((frames) => frames.filter((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA).length >= 2);
    const wsReplies = innerTransport.sentByHost.filter((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA);
    expect(wsReplies[0]!.wsOpcode).toBe(REMOTE_TUNNEL_WS_OPCODE.TEXT);
    expect(Buffer.from(wsReplies[0]!.payload!).toString('utf8')).toBe('echo:hello-ws');
    expect(wsReplies[1]!.wsOpcode).toBe(REMOTE_TUNNEL_WS_OPCODE.BINARY);
    expect(Array.from(wsReplies[1]!.payload!)).toEqual([0xde, 0xad]);

    // Close WebSocket cleanly with code 1000 & reason.
    innerTransport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 1,
      wsOpcode: REMOTE_TUNNEL_WS_OPCODE.CLOSE,
      wsFin: true,
      wsCloseCode: 1000,
      wsCloseReason: 'done',
      endOfStream: true,
    });
    await innerTransport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE && f.endOfStream));
    const closeReply = innerTransport.sentByHost.find((f) => f.streamId === 1 && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE)!;
    expect(closeReply.wsCloseCode).toBe(1000);
    expect(closeReply.wsCloseReason).toBe('done');
    expect(receivedClientMessages).toEqual([
      { opcode: 1, text: 'hello-ws' },
      { opcode: 2, text: 'cafe' },
    ]);

    // Proxy close sends GOAWAY cleanly.
    await proxy.close('shutdown');
    expect(innerTransport.sentByHost.some((f) => f.kind === REMOTE_TUNNEL_FRAME_KIND.GOAWAY && f.detail === 'shutdown')).toBe(true);
    expect(proxy.closed).toBe(true);
  });

  it('rejects non-loopback baseUrl and validates helper invariants', () => {
    const transport = new InMemoryTunnelTransport().asTransport();
    expect(() => createNimiElectronLocalAppTunnelProxy({
      transport,
      baseUrl: 'http://192.168.1.50:3001',
      routes: [],
    })).toThrow(/numeric loopback/u);

    expect(matchTunnelRoute(
      [{ path: '/api/items/:id', methods: ['GET'], websocket: false }],
      REMOTE_TUNNEL_STREAM_KIND.HTTP,
      'GET',
      '/api/items/123?expand=1',
    )).toBe(true);
    expect(sanitizeTunnelRequestHeaders([
      { name: 'Authorization', value: 'Bearer x' },
      { name: 'Cookie', value: 'a=b' },
      { name: 'Accept', value: 'application/json' },
    ])).toEqual({ accept: 'application/json' });
  });

  it('adapts protected-local-node NAPI tunnel methods via createProtectedLocalNapiTunnelTransport', async () => {
    const sentBuffers: Array<{ tunnelId: string; frameBytes: Buffer }> = [];
    const closedIds: string[] = [];
    let nextCount = 0;
    const inboundOpenBytes = Buffer.from(encodeRemoteTunnelFrame({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 9,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/ping',
    }));

    const transport = createProtectedLocalNapiTunnelTransport({
      localAppTunnelOpen: async ({ routes }) => ({
        status: 'ok',
        value: {
          tunnelId: 'tun-napi-1',
          activeRoutes: routes.map((r) => ({
            path: r.path,
            methods: [...(r.methods ?? [])],
            websocket: r.websocket === true,
          })),
        },
      }),
      localAppTunnelSend: async (input) => {
        sentBuffers.push(input);
        return { status: 'ok', value: { sent: true } };
      },
      localAppTunnelNext: async () => {
        nextCount += 1;
        if (nextCount === 1) {
          return { status: 'ok', value: inboundOpenBytes, completed: false };
        }
        return { status: 'ok', completed: true };
      },
      localAppTunnelClose: async ({ tunnelId }) => {
        closedIds.push(tunnelId);
        return { status: 'ok', value: { closed: true } };
      },
    });

    const session = await transport.open({
      routes: [{ path: '/api/ping', methods: ['GET'], websocket: false }],
    });
    expect(session.activeRoutes).toEqual([{ path: '/api/ping', methods: ['GET'], websocket: false }]);

    const first = await session.next();
    expect(first.completed).toBe(false);
    if (!first.completed) {
      expect(first.frame.kind).toBe(REMOTE_TUNNEL_FRAME_KIND.OPEN);
      expect(first.frame.streamId).toBe(9);
      expect(first.frame.pathAndQuery).toBe('/api/ping');
    }

    await session.send({
      kind: REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD,
      streamId: 9,
      statusCode: 200,
    });
    expect(sentBuffers).toHaveLength(1);
    expect(sentBuffers[0]!.tunnelId).toBe('tun-napi-1');
    expect(Buffer.isBuffer(sentBuffers[0]!.frameBytes)).toBe(true);
    expect(decodeRemoteTunnelFrame(sentBuffers[0]!.frameBytes).statusCode).toBe(200);

    const eof = await session.next();
    expect(eof).toEqual({ completed: true });

    await session.close();
    expect(closedIds).toEqual(['tun-napi-1']);
  });

  it('reconstructs a 20,000-byte fragmented WebSocket text message as ONE intact backend message over real binary protobuf transport', async () => {
    const receivedFrames: Array<{ opcode: number; fin: boolean; len: number }> = [];
    const completedMessages: string[] = [];

    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    server.on('upgrade', (req, socket: Duplex) => {
      socketsToDestroy.push(socket);
      socket.on('error', () => undefined);
      const key = String(req.headers['sec-websocket-key'] || '');
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n`
        + '\r\n',
      );
      let rawBuf: Buffer = Buffer.alloc(0);
      let fragments: Buffer[] = [];
      let inFragmentedText = false;
      socket.on('data', (chunk: Buffer) => {
        rawBuf = rawBuf.byteLength === 0 ? chunk : Buffer.concat([rawBuf, chunk]);
        while (rawBuf.byteLength >= 2) {
          const b0 = rawBuf[0]!;
          const b1 = rawBuf[1]!;
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let pos = 2;
          if (len === 126) {
            if (rawBuf.byteLength < 4) return;
            len = rawBuf.readUInt16BE(2);
            pos = 4;
          } else if (len === 127) {
            if (rawBuf.byteLength < 10) return;
            len = Number(rawBuf.readBigUInt64BE(2));
            pos = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (rawBuf.byteLength < pos + maskLen + len) return;
          const mask = masked ? rawBuf.subarray(pos, pos + 4) : null;
          pos += maskLen;
          const payload = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i += 1) {
            payload[i] = mask ? (rawBuf[pos + i]! ^ mask[i & 3]!) : rawBuf[pos + i]!;
          }
          rawBuf = rawBuf.subarray(pos + len);
          receivedFrames.push({ opcode, fin, len });

          if (opcode === 0x1) {
            fragments = [payload];
            inFragmentedText = !fin;
            if (fin) {
              const msg = payload.toString('utf8');
              completedMessages.push(msg);
              socket.write(encodeUnmaskedServerWsFrame(0x1, Buffer.from(`len:${msg.length}`, 'utf8')));
            }
          } else if (opcode === 0x0 && inFragmentedText) {
            fragments.push(payload);
            if (fin) {
              inFragmentedText = false;
              const msg = Buffer.concat(fragments).toString('utf8');
              fragments = [];
              completedMessages.push(msg);
              socket.write(encodeUnmaskedServerWsFrame(0x1, Buffer.from(`len:${msg.length}`, 'utf8')));
            }
          }
        }
      });
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const rawInbox: Array<{ completed: false; frameBytes: Uint8Array } | { completed: true }> = [];
    const rawWaiters: Array<(item: { completed: false; frameBytes: Uint8Array } | { completed: true }) => void> = [];
    const hostSentBytes: Uint8Array[] = [];
    const sentWaiters: Array<() => void> = [];
    const pushBinaryToHost = (frameBytes: Uint8Array) => {
      const item = { completed: false as const, frameBytes };
      if (rawWaiters.length > 0) {
        rawWaiters.shift()!(item);
      } else {
        rawInbox.push(item);
      }
    };
    const pushBinaryEof = () => {
      const item = { completed: true as const };
      while (rawWaiters.length > 0) rawWaiters.shift()!(item);
      rawInbox.push(item);
    };
    const waitForSentBytes = async (
      predicate: (frames: readonly RemoteTunnelFrame[]) => boolean,
    ) => {
      const decodeAll = () => hostSentBytes.map((b) => GeneratedRemoteTunnelFrame.fromBinary(b));
      if (predicate(decodeAll())) return;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for binary host frame')), 3_000);
        const check = () => {
          if (predicate(decodeAll())) {
            clearTimeout(timer);
            resolve();
          } else {
            sentWaiters.push(check);
          }
        };
        sentWaiters.push(check);
      });
    };

    const binaryTransport = createBinaryLocalAppTunnelTransport({
      open: async ({ routes }) => ({
        activeRoutes: routes,
        sendBytes: async (bytes) => {
          hostSentBytes.push(new Uint8Array(bytes));
          for (const notify of sentWaiters.splice(0)) notify();
        },
        nextBytes: async () => {
          if (rawInbox.length > 0) return rawInbox.shift()!;
          return new Promise((resolve) => rawWaiters.push(resolve));
        },
        close: async () => {
          pushBinaryEof();
        },
      }),
    });

    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: binaryTransport,
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [{ path: '/api/ws-large', methods: [], websocket: true }],
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    // Real protobuf binary OPEN frame (method omitted -> proto3 defaults to "").
    pushBinaryToHost(
      GeneratedRemoteTunnelFrame.toBinary(
        GeneratedRemoteTunnelFrame.create({
          kind: GeneratedRemoteTunnelFrameKind.OPEN,
          streamId: 1,
          streamKind: GeneratedRemoteTunnelStreamKind.WEBSOCKET,
          pathAndQuery: '/api/ws-large',
        }),
      ),
    );
    await waitForSentBytes((frames) => frames.some((f) => f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD && f.statusCode === 101));

    // Real protobuf binary 20,000-byte WS text message split into 16,384 (wsFin=false) + 3,616 (wsFin=true).
    const fullText = 'A'.repeat(16_384) + 'B'.repeat(3_616);
    const fullBytes = new TextEncoder().encode(fullText);
    expect(fullBytes.byteLength).toBe(20_000);

    pushBinaryToHost(
      GeneratedRemoteTunnelFrame.toBinary(
        GeneratedRemoteTunnelFrame.create({
          kind: GeneratedRemoteTunnelFrameKind.DATA,
          streamId: 1,
          wsOpcode: GeneratedRemoteTunnelWebSocketOpcode.TEXT,
          wsFin: false,
          payload: fullBytes.subarray(0, 16_384),
        }),
      ),
    );
    pushBinaryToHost(
      GeneratedRemoteTunnelFrame.toBinary(
        GeneratedRemoteTunnelFrame.create({
          kind: GeneratedRemoteTunnelFrameKind.DATA,
          streamId: 1,
          wsOpcode: GeneratedRemoteTunnelWebSocketOpcode.TEXT,
          wsFin: true,
          payload: fullBytes.subarray(16_384),
        }),
      ),
    );

    await waitForSentBytes((frames) => frames.some((f) => f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.TEXT));
    const reply = hostSentBytes
      .map((b) => GeneratedRemoteTunnelFrame.fromBinary(b))
      .find((f) => f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.TEXT)!;

    expect(receivedFrames).toEqual([
      { opcode: 0x1, fin: false, len: 16_384 },
      { opcode: 0x0, fin: true, len: 3_616 },
    ]);
    expect(completedMessages).toHaveLength(1);
    expect(completedMessages[0]).toBe(fullText);
    expect(Buffer.from(reply.payload).toString('utf8')).toBe('len:20000');
  });

  it('isolates malformed path/query (space/Unicode) and invalid headers to single-stream RESET while adjacent streams succeed', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, url: req.url }));
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    // Direct helper assertions
    expect(matchTunnelRoute(
      [{ path: '/api/items/:id', methods: ['GET'], websocket: false }],
      REMOTE_TUNNEL_STREAM_KIND.HTTP,
      'GET',
      '/api/items/hello world',
    )).toBe(false);
    expect(matchTunnelRoute(
      [{ path: '/api/items/:id', methods: ['GET'], websocket: false }],
      REMOTE_TUNNEL_STREAM_KIND.HTTP,
      'GET',
      '/api/items/中文',
    )).toBe(false);
    expect(() => sanitizeTunnelRequestHeaders([{ name: 'x-bad', value: 'bad\x01val' }])).toThrow();
    expect(() => sanitizeTunnelRequestHeaders([{ name: 'x-bad', value: 'bad\x7fval' }])).toThrow();
    expect(() => sanitizeTunnelRequestHeaders([{ name: 'x-bad', value: 'bad\u2603val' }])).toThrow();
    expect(sanitizeTunnelRequestHeaders([{ name: 'x-tab', value: 'ok\tvalue' }])).toEqual({ 'x-tab': 'ok\tvalue' });

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [
        { path: '/api/items/:id', methods: ['GET'], websocket: true },
      ],
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    // 1) Malformed path with space -> RESET(ROUTE_FORBIDDEN) on stream 1 only
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/items/has space?a=1',
      endOfStream: true,
    });
    // 2) Malformed path with Unicode -> RESET(ROUTE_FORBIDDEN) on stream 2 only
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 2,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/items/你好',
      endOfStream: true,
    });
    // 3) Bad HTTP header value (> 0xff Unicode) -> RESET(PROTOCOL_ERROR) on stream 3 only
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 3,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/items/good',
      headers: [{ name: 'x-custom', value: 'invalid\u2603header' }],
      endOfStream: true,
    });
    // 4) Bad WS header value (control char \x01) -> RESET(PROTOCOL_ERROR) on stream 4 only
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 4,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/items/good',
      headers: [{ name: 'x-custom', value: 'bad\x01ctrl' }],
    });
    // 5) Valid adjacent HTTP stream on the SAME Host tunnel -> MUST succeed with 200!
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 5,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/items/ok-42?x=1',
      endOfStream: true,
    });

    await transport.waitForSent((frames) => (
      frames.filter((f) => f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET).length === 4
      && frames.some((f) => f.streamId === 5 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream)
    ));

    expect(proxy.closed).toBe(false);
    expect(transport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)?.resetCode)
      .toBe(REMOTE_TUNNEL_RESET_CODE.ROUTE_FORBIDDEN);
    expect(transport.sentByHost.find((f) => f.streamId === 2 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)?.resetCode)
      .toBe(REMOTE_TUNNEL_RESET_CODE.ROUTE_FORBIDDEN);
    expect(transport.sentByHost.find((f) => f.streamId === 3 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)?.resetCode)
      .toBe(REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR);
    expect(transport.sentByHost.find((f) => f.streamId === 4 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)?.resetCode)
      .toBe(REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR);
    const okHead = transport.sentByHost.find((f) => f.streamId === 5 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(okHead.statusCode).toBe(200);
  });

  it('exempts WS PING/PONG/CLOSE control frames from flow-control windows and CREDIT, and rejects >125-byte control frames with PROTOCOL_ERROR', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    server.on('upgrade', (req, socket: Duplex) => {
      socketsToDestroy.push(socket);
      socket.on('error', () => undefined);
      const key = String(req.headers['sec-websocket-key'] || '');
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n`
        + '\r\n',
      );
      socket.on('data', (chunk: Buffer) => {
        for (const frame of decodeMaskedClientWsFrames(chunk)) {
          if (frame.opcode === 0x9) {
            socket.write(encodeUnmaskedServerWsFrame(0xa, frame.payload));
          }
        }
      });
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [{ path: '/api/ws-ping', methods: [], websocket: true }],
      creditWindowCapBytes: 128,
      creditLowWatermarkBytes: 64,
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/ws-ping',
      initialReceiveWindowBytes: 128,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD));

    // Send 3 x 100-byte PING frames (300 bytes total >> 128-byte cap!) -> zero FLOW_CONTROL_VIOLATION, zero CREDIT!
    for (let i = 0; i < 3; i += 1) {
      transport.pushToHost({
        kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
        streamId: 1,
        wsOpcode: REMOTE_TUNNEL_WS_OPCODE.PING,
        wsFin: true,
        payload: new Uint8Array(100).fill(0x50 + i),
      });
    }
    await transport.waitForSent((frames) => frames.filter((f) => f.streamId === 1 && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PONG).length === 3);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(transport.sentByHost.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)).toBe(false);
    expect(transport.sentByHost.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.CREDIT)).toBe(false);

    // Oversized 126-byte PING -> RESET(PROTOCOL_ERROR)
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 1,
      wsOpcode: REMOTE_TUNNEL_WS_OPCODE.PING,
      wsFin: true,
      payload: new Uint8Array(126).fill(0x7f),
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    const reset = transport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)!;
    expect(reset.resetCode).toBe(REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR);
  });

  it('merges same-path HTTP and WebSocket rules during sanitization and intersection while rejecting wildcards', () => {
    const declared: RemoteTunnelRouteRule[] = [
      { path: '/api/events', methods: ['GET'], websocket: false },
      { path: '/api/events', methods: [], websocket: true },
      { path: '/api/*', methods: ['GET'], websocket: false },
    ];

    const sanitized = sanitizeTunnelRouteRules(declared);
    expect(sanitized).toEqual([
      { path: '/api/events', methods: ['GET'], websocket: true },
    ]);

    const intersected = intersectTunnelRoutes(declared, declared);
    expect(intersected).toEqual([
      { path: '/api/events', methods: ['GET'], websocket: true },
    ]);

    expect(matchTunnelRoute(intersected, REMOTE_TUNNEL_STREAM_KIND.HTTP, 'GET', '/api/events')).toBe(true);
    expect(matchTunnelRoute(intersected, REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET, 'GET', '/api/events')).toBe(true);
    expect(matchTunnelRoute(intersected, REMOTE_TUNNEL_STREAM_KIND.HTTP, 'POST', '/api/events')).toBe(false);
  });

  it('allows legitimate double-dot segment names while rejecting fragment smuggling, dot segments, slashes, and malformed percent escapes', () => {
    const routes: RemoteTunnelRouteRule[] = [
      { path: '/api/knowledge-bases/:slug/files', methods: ['GET'], websocket: false },
      { path: '/api/workspaces/:slug', methods: ['GET'], websocket: false },
      { path: '/api/notes', methods: ['GET'], websocket: false },
    ];

    // Legitimate non-traversal segments containing '..' MUST pass
    expect(matchTunnelRoute(routes, REMOTE_TUNNEL_STREAM_KIND.HTTP, 'GET', '/api/knowledge-bases/Physics..Notes/files')).toBe(true);
    expect(matchTunnelRoute(routes, REMOTE_TUNNEL_STREAM_KIND.HTTP, 'GET', '/api/knowledge-bases/Physics%2e%2eNotes/files?page=1')).toBe(true);

    // Fragment smuggling, dot segments, encoded traversal/separators, empty segments, control chars, and bad percent escapes MUST fail
    for (const rejected of [
      '/api/workspaces/.',
      '/api/workspaces/..',
      '/api/workspaces/%2e',
      '/api/workspaces/%2E%2e',
      '/api/workspaces/.%2e',
      '/api/workspaces/a%2fb',
      '/api/workspaces/a%5cb',
      '/api/workspaces/a%00b',
      '/api/workspaces/bad%zz',
      '/api/workspaces//alpha',
      '/api/workspaces/',
      '/api/notes#../admin',
      '/api/notes?ok=1#frag',
      '/api/notes\t',
    ]) {
      expect(
        matchTunnelRoute(routes, REMOTE_TUNNEL_STREAM_KIND.HTTP, 'GET', rejected),
        `expected route matcher to reject ${JSON.stringify(rejected)}`,
      ).toBe(false);
    }
  });

  it('forwards valid sec-websocket-protocol only on WEBSOCKET streams, preserves it on 101, and rejects invalid subprotocols', async () => {
    // Unit-level header sanitizer assertions
    expect(sanitizeTunnelRequestHeaders(
      [
        { name: 'Sec-WebSocket-Protocol', value: 'nimi-agent-v1, json.v2' },
        { name: 'Sec-Fetch-Mode', value: 'cors' },
      ],
      REMOTE_TUNNEL_STREAM_KIND.HTTP,
    )).toEqual({});

    expect(sanitizeTunnelRequestHeaders(
      [
        { name: 'Sec-WebSocket-Protocol', value: 'nimi-agent-v1, json.v2' },
        { name: 'Sec-WebSocket-Extensions', value: 'permessage-deflate' },
        { name: 'Sec-Fetch-Mode', value: 'websocket' },
      ],
      REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
    )).toEqual({
      'sec-websocket-protocol': 'nimi-agent-v1, json.v2',
    });

    for (const badProtocol of ['', '   ', 'nimi-agent-v1, ', ', nimi-agent-v1', 'bad space', 'bad/slash']) {
      expect(() => sanitizeTunnelRequestHeaders(
        [{ name: 'Sec-WebSocket-Protocol', value: badProtocol }],
        REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      )).toThrow();
    }

    // End-to-end WS upgrade forwarding + 101 response preservation + invalid subprotocol RESET
    let observedUpgradeHeaders: IncomingMessage['headers'] | undefined;
    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    server.on('upgrade', (req, socket: Duplex) => {
      socketsToDestroy.push(socket);
      socket.on('error', () => undefined);
      observedUpgradeHeaders = { ...req.headers };
      const key = String(req.headers['sec-websocket-key'] || '');
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      const requested = String(req.headers['sec-websocket-protocol'] || '').split(',')[0]?.trim() || '';
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n`
        + (requested ? `Sec-WebSocket-Protocol: ${requested}\r\n` : '')
        + '\r\n',
      );
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [{ path: '/api/ws-proto', methods: [], websocket: true }],
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    // Invalid subprotocol -> single-stream RESET(PROTOCOL_ERROR)
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/ws-proto',
      headers: [{ name: 'sec-websocket-protocol', value: 'bad/proto' }],
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    expect(transport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)?.resetCode)
      .toBe(REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR);

    // Valid subprotocol list -> forwarded to backend and preserved on 101 RESPONSE_HEAD
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 2,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/ws-proto',
      headers: [
        { name: 'sec-websocket-protocol', value: 'nimi-agent-v1, json.v2' },
        { name: 'sec-fetch-mode', value: 'websocket' },
      ],
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 2 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD));
    expect(observedUpgradeHeaders?.['sec-websocket-protocol']).toBe('nimi-agent-v1, json.v2');
    expect(observedUpgradeHeaders?.['sec-fetch-mode']).toBeUndefined();
    const head2 = transport.sentByHost.find((f) => f.streamId === 2 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head2.statusCode).toBe(101);
    expect(head2.headers?.find((h) => h.name === 'sec-websocket-protocol')?.value).toBe('nimi-agent-v1');
  });

  it('resets WebSocket stream with BACKEND_UNAVAILABLE when upstream closes TCP without sending a WS CLOSE frame', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    server.on('upgrade', (req, socket: Duplex) => {
      socketsToDestroy.push(socket);
      socket.on('error', () => undefined);
      const key = String(req.headers['sec-websocket-key'] || '');
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n`
        + '\r\n',
      );
      if (req.url === '/api/ws-abrupt-eof') {
        // Send one TEXT frame then drop TCP cleanly without any WS CLOSE frame.
        socket.write(encodeUnmaskedServerWsFrame(0x1, Buffer.from('before-drop', 'utf8')));
        socket.end();
      } else if (req.url === '/api/ws-clean-close') {
        // Send a proper WS CLOSE frame (1001 going-away) then end TCP.
        const closePayload = Buffer.alloc(2 + 'going-away'.length);
        closePayload.writeUInt16BE(1001, 0);
        closePayload.write('going-away', 2, 'utf8');
        socket.write(encodeUnmaskedServerWsFrame(0x8, closePayload));
        socket.end();
      }
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [
        { path: '/api/ws-abrupt-eof', methods: [], websocket: true },
        { path: '/api/ws-clean-close', methods: [], websocket: true },
      ],
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    // 1) Upstream TCP EOF without WS CLOSE -> MUST emit RESET(BACKEND_UNAVAILABLE), NOT fabricated CLOSE(1000)!
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/ws-abrupt-eof',
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    const reset1 = transport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)!;
    expect(reset1.resetCode).toBe(REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE);
    expect(transport.sentByHost.some((f) => f.streamId === 1 && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE)).toBe(false);

    // 2) Upstream real WS CLOSE followed by TCP end -> MUST forward CLOSE(1001, 'going-away') and emit NO RESET!
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 2,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/ws-clean-close',
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 2 && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const close2 = transport.sentByHost.find((f) => f.streamId === 2 && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE)!;
    expect(close2.wsCloseCode).toBe(1001);
    expect(close2.wsCloseReason).toBe('going-away');
    expect(close2.endOfStream).toBe(true);
    expect(transport.sentByHost.some((f) => f.streamId === 2 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)).toBe(false);
    expect(proxy.activeStreamCount).toBe(0);
  });

  it('admits declared static routes containing double-dot filename segments while rejecting dot traversal segments', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf' });
      res.end(`report:${req.url}`);
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const declared: RemoteTunnelRouteRule[] = [
      { path: '/api/reports/v1..v2.pdf', methods: ['GET'], websocket: false },
      { path: '/api/reports/..', methods: ['GET'], websocket: false },
      { path: '/api/reports/.', methods: ['GET'], websocket: false },
      { path: '/api/reports/', methods: ['GET'], websocket: false },
    ];
    const sanitized = sanitizeTunnelRouteRules(declared);
    expect(sanitized).toEqual([
      { path: '/api/reports/v1..v2.pdf', methods: ['GET'], websocket: false },
    ]);
    expect(matchTunnelRoute(sanitized, REMOTE_TUNNEL_STREAM_KIND.HTTP, 'GET', '/api/reports/v1..v2.pdf')).toBe(true);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: declared,
    });
    proxiesToClose.push(proxy);
    const { activeRoutes } = await proxy.start();
    expect(activeRoutes).toEqual([
      { path: '/api/reports/v1..v2.pdf', methods: ['GET'], websocket: false },
    ]);

    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/reports/v1..v2.pdf',
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream));

    const head = transport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head.statusCode).toBe(200);
    const body = Buffer.concat(
      transport.sentByHost
        .filter((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.payload)
        .map((f) => Buffer.from(f.payload!)),
    ).toString('utf8');
    expect(body).toBe('report:/api/reports/v1..v2.pdf');
  });

  it('echoes a masked RFC 6455 client CLOSE frame before TCP EOF when the local WS server initiates CLOSE(1000, "bye")', async () => {
    const serverEvents: string[] = [];
    const serverReceivedChunks: Buffer[] = [];
    let resolveServerEof!: () => void;
    const serverEofPromise = new Promise<void>((resolve) => {
      resolveServerEof = resolve;
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    server.on('upgrade', (req, socket: Duplex) => {
      socketsToDestroy.push(socket);
      socket.on('error', () => undefined);
      const key = String(req.headers['sec-websocket-key'] || '');
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n`
        + '\r\n',
      );
      socket.on('data', (chunk: Buffer) => {
        serverReceivedChunks.push(Buffer.from(chunk));
        serverEvents.push('data');
      });
      socket.on('end', () => {
        serverEvents.push('end');
        resolveServerEof();
        socket.end();
      });

      // Server initiates RFC 6455 CLOSE(1000, 'bye') and keeps socket open for client's CLOSE echo + EOF.
      const reasonBytes = Buffer.from('bye', 'utf8');
      const closePayload = Buffer.alloc(2 + reasonBytes.byteLength);
      closePayload.writeUInt16BE(1000, 0);
      reasonBytes.copy(closePayload, 2);
      socket.write(encodeUnmaskedServerWsFrame(0x8, closePayload));
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [{ path: '/api/ws-server-close', methods: [], websocket: true }],
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/ws-server-close',
    });

    await Promise.all([
      serverEofPromise,
      transport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE)),
    ]);

    // Server received a valid masked RFC 6455 client CLOSE(1000, 'bye') BEFORE TCP EOF!
    expect(serverEvents.indexOf('data')).toBeGreaterThanOrEqual(0);
    expect(serverEvents.indexOf('end')).toBeGreaterThan(serverEvents.indexOf('data'));
    const rawEcho = Buffer.concat(serverReceivedChunks);
    expect(rawEcho.byteLength).toBeGreaterThanOrEqual(2);
    expect((rawEcho[1]! & 0x80) !== 0).toBe(true); // RFC 6455 client mask bit MUST be set
    const parsedFrames = decodeMaskedClientWsFrames(rawEcho);
    expect(parsedFrames).toHaveLength(1);
    expect(parsedFrames[0]!.opcode).toBe(0x8);
    expect(parsedFrames[0]!.fin).toBe(true);
    expect(parsedFrames[0]!.payload.readUInt16BE(0)).toBe(1000);
    expect(parsedFrames[0]!.payload.subarray(2).toString('utf8')).toBe('bye');

    // DC2 client also received DATA(CLOSE, 1000, 'bye', endOfStream: true) with zero RESETs!
    const closeFrame = transport.sentByHost.find((f) => f.streamId === 1 && f.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE)!;
    expect(closeFrame.wsCloseCode).toBe(1000);
    expect(closeFrame.wsCloseReason).toBe('bye');
    expect(closeFrame.endOfStream).toBe(true);
    expect(transport.sentByHost.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)).toBe(false);
    expect(proxy.activeStreamCount).toBe(0);
  });

  it('strips Content-Length, Accept-Encoding, and Connection-nominated hop-by-hop headers, and rejects CR/LF/NUL header names and values', () => {
    const sanitized = sanitizeTunnelRequestHeaders([
      { name: 'X-Custom-Hop', value: 'should-strip-before-connection' },
      { name: 'Connection', value: 'keep-alive, X-Custom-Hop, x-other-hop' },
      { name: 'X-Other-Hop', value: 'should-strip-after-connection' },
      { name: 'Content-Length', value: '9999' },
      { name: 'Accept-Encoding', value: 'gzip, br' },
      { name: 'X-Keep', value: 'preserved' },
    ]);
    expect(sanitized).toEqual({ 'x-keep': 'preserved' });

    // CR/LF/NUL in header names (including trailing \r\n that .trim() would hide) and values MUST fail closed.
    for (const badHeader of [
      { name: 'x-bad\r\n', value: '1' },
      { name: '\nx-bad', value: '1' },
      { name: 'x-bad\x00', value: '1' },
      { name: ' x-bad ', value: '1' },
      { name: 'x-ok', value: 'foo\r\nbar' },
      { name: 'x-ok', value: 'foo\nbar' },
      { name: 'x-ok', value: 'foo\x00bar' },
    ]) {
      expect(() => sanitizeTunnelRequestHeaders([badHeader])).toThrow();
    }
  });

  it('uses fresh non-keep-alive sockets (agent: false), rejects oversized OPEN payload before dialing backend, and destroys unfinished upload sockets on early 413', async () => {
    const observedRemotePorts: number[] = [];
    const observedConnectionHeaders: Array<string | undefined> = [];
    let backendRequestCount = 0;
    let earlyRejectSocketClosed = false;
    let resolveEarlyRejectClosed!: () => void;
    const earlyRejectClosedPromise = new Promise<void>((resolve) => {
      resolveEarlyRejectClosed = resolve;
    });

    const server = http.createServer((req, res) => {
      backendRequestCount += 1;
      observedRemotePorts.push(req.socket.remotePort ?? 0);
      observedConnectionHeaders.push(req.headers.connection);

      if (req.url === '/api/early-413') {
        req.socket.once('close', () => {
          if (!req.complete) {
            earlyRejectSocketClosed = true;
            resolveEarlyRejectClosed();
          }
        });
        res.writeHead(413, { 'content-type': 'text/plain' });
        res.end('too large');
        return;
      }

      if (req.url === '/api/created') {
        res.writeHead(201, {
          location: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/items/1`,
          'content-type': 'application/json',
        });
        res.end('{"id":1}');
        return;
      }

      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [
        { path: '/api/ping', methods: ['GET'], websocket: false },
        { path: '/api/early-413', methods: ['POST'], websocket: false },
        { path: '/api/created', methods: ['POST'], websocket: false },
      ],
      creditWindowCapBytes: 1024,
      creditLowWatermarkBytes: 512,
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    // 1) Oversized OPEN payload (> windowCapBytes) -> immediate RESET(FLOW_CONTROL_VIOLATION), ZERO backend dial, ZERO activeStreams leak!
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'POST',
      pathAndQuery: '/api/early-413',
      payload: new Uint8Array(2048),
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    expect(transport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)?.resetCode)
      .toBe(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION);
    expect(proxy.activeStreamCount).toBe(0);
    expect(backendRequestCount).toBe(0);

    // 2) Two sequential HTTP requests MUST NOT reuse a pooled keep-alive socket (agent: false)
    for (const id of [2, 3]) {
      transport.pushToHost({
        kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
        streamId: id,
        streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
        method: 'GET',
        pathAndQuery: '/api/ping',
        endOfStream: true,
      });
      await transport.waitForSent((frames) => frames.some((f) => f.streamId === id && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream));
    }
    expect(observedConnectionHeaders.slice(0, 2)).toEqual(['close', 'close']);
    expect(observedRemotePorts[0]).not.toBe(observedRemotePorts[1]);

    // 3) 201 Created Location is stripped when locationPolicy === 'strip' (applies to ALL status codes, not just 3xx)
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 4,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'POST',
      pathAndQuery: '/api/created',
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 4 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream));
    const head4 = transport.sentByHost.find((f) => f.streamId === 4 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head4.statusCode).toBe(201);
    expect(head4.headers?.some((h) => h.name === 'location')).toBe(false);

    // 4) Early 413 response while upload body is unfinished (endOfStream: false) immediately destroys localReq socket!
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 5,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'POST',
      pathAndQuery: '/api/early-413',
      payload: Buffer.from('partial-body'),
      endOfStream: false,
    });
    await Promise.all([
      transport.waitForSent((frames) => frames.some((f) => f.streamId === 5 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream)),
      earlyRejectClosedPromise,
    ]);
    expect(earlyRejectSocketClosed).toBe(true);
    expect(proxy.activeStreamCount).toBe(0);
  });

  it('enforces WebSocket peerRecvBudget and control frame bounds BEFORE queuing pre-upgrade pendingInboundFrames', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    // Hold upgrade sockets open WITHOUT sending 101 so frames hit the pre-upgrade queue!
    server.on('upgrade', (_req, socket: Duplex) => {
      socketsToDestroy.push(socket);
      socket.on('error', () => undefined);
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [{ path: '/api/ws-slow', methods: [], websocket: true }],
      creditWindowCapBytes: 1024,
      creditLowWatermarkBytes: 512,
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    // 1) Pre-upgrade DATA exceeding peerRecvBudget -> immediate RESET(FLOW_CONTROL_VIOLATION) before 101!
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 1,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/ws-slow',
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 1,
      wsOpcode: REMOTE_TUNNEL_WS_OPCODE.BINARY,
      wsFin: true,
      payload: new Uint8Array(600),
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 1,
      wsOpcode: REMOTE_TUNNEL_WS_OPCODE.BINARY,
      wsFin: true,
      payload: new Uint8Array(600), // 1200 > 1024 window cap!
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    expect(transport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)?.resetCode)
      .toBe(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION);
    expect(proxy.activeStreamCount).toBe(0);

    // 2) Pre-upgrade oversized control frame (>125 bytes) -> immediate RESET(PROTOCOL_ERROR) before 101!
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 2,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
      pathAndQuery: '/api/ws-slow',
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
      streamId: 2,
      wsOpcode: REMOTE_TUNNEL_WS_OPCODE.PING,
      wsFin: true,
      payload: new Uint8Array(126),
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 2 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    expect(transport.sentByHost.find((f) => f.streamId === 2 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)?.resetCode)
      .toBe(REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR);
    expect(proxy.activeStreamCount).toBe(0);
  });

  it('hardens Location sanitization across all status codes, backslash tricks, and exact backend port matching', () => {
    // 1) strip policy strips Location on 201 Created and 200 OK as well as 3xx
    expect(sanitizeTunnelResponseHeaders(
      [{ name: 'Location', value: '/items/42' }],
      201,
      'strip',
      4321,
    )).toEqual([]);
    expect(sanitizeTunnelResponseHeaders(
      [{ name: 'Location', value: 'http://127.0.0.1:4321/items/42' }],
      200,
      'strip',
      4321,
    )).toEqual([]);

    // 2) rewrite-loopback-only rejects backslash tricks, scheme-relative URLs, tab-bypass URLs, and mismatched/missing ports
    for (const malicious of [
      '/\\evil.example/path',
      '\\\\evil.example/path',
      '/foo\\bar',
      '/\t/evil.example',
      '//evil.example/path',
      'http://127.0.0.1:9999/other-port',
      'http://localhost:9999/other-port',
      'http://[::1]:9999/other-port',
      'http://127.0.0.1/default-port-80',
      'https://127.0.0.1:4321/wrong-scheme',
      'http://user@127.0.0.1:4321/userinfo',
      'http://127.0.0.2:4321/not-exact-loopback',
    ]) {
      expect(
        sanitizeTunnelResponseHeaders([{ name: 'Location', value: malicious }], 302, 'rewrite-loopback-only', 4321),
        `expected Location ${JSON.stringify(malicious)} to be stripped`,
      ).toEqual([]);
    }
    // Omitted expectedBackendPort fails closed for absolute loopback URLs
    expect(sanitizeTunnelResponseHeaders(
      [{ name: 'Location', value: 'http://127.0.0.1:4321/next' }],
      302,
      'rewrite-loopback-only',
    )).toEqual([]);

    // 3) rewrite-loopback-only allows safe relative paths and exact matching loopback host + port
    expect(sanitizeTunnelResponseHeaders(
      [{ name: 'Location', value: '/safe/path?a=1#h' }],
      201,
      'rewrite-loopback-only',
      4321,
    )).toEqual([{ name: 'location', value: '/safe/path?a=1#h' }]);
    expect(sanitizeTunnelResponseHeaders(
      [{ name: 'Location', value: 'http://localhost:4321/next?ok=1' }],
      302,
      'rewrite-loopback-only',
      4321,
    )).toEqual([{ name: 'location', value: '/next?ok=1' }]);
    expect(sanitizeTunnelResponseHeaders(
      [{ name: 'Location', value: 'http://[::1]:4321/ipv6' }],
      302,
      'rewrite-loopback-only',
      4321,
    )).toEqual([{ name: 'location', value: '/ipv6' }]);
  });

  it('streams decompressed JSON for proactive gzip/x-gzip/deflate/br/stacked responses, handles backpressure, fails closed on corrupt/unsupported encodings, and skips HEAD/204/304', async () => {
    const observedAcceptEncodings: Array<string | undefined> = [];
    const bigPayloadJson = JSON.stringify({
      items: Array.from({ length: 1_500 }, (_, i) => ({ index: i, text: 'compressible-tunnel-row-payload' })),
    });
    const bigGzip = gzipSync(Buffer.from(bigPayloadJson, 'utf8'));

    const server = http.createServer((req, res) => {
      observedAcceptEncodings.push(req.headers['accept-encoding']);
      if (req.url === '/api/gzip') {
        const body = gzipSync(Buffer.from(JSON.stringify({ encoding: 'gzip', ok: true }), 'utf8'));
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-encoding': 'GZIP',
          'content-length': String(body.byteLength),
          'x-preserved': 'yes-gzip',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      if (req.url === '/api/x-gzip') {
        const body = gzipSync(Buffer.from(JSON.stringify({ encoding: 'x-gzip', ok: true }), 'utf8'));
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'x-gzip, identity',
          'content-length': String(body.byteLength),
        });
        res.end(body);
        return;
      }
      if (req.url === '/api/deflate') {
        const body = deflateSync(Buffer.from(JSON.stringify({ encoding: 'deflate', ok: true }), 'utf8'));
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'deflate',
          'content-length': String(body.byteLength),
        });
        res.end(body);
        return;
      }
      if (req.url === '/api/br') {
        const body = brotliCompressSync(Buffer.from(JSON.stringify({ encoding: 'br', ok: true }), 'utf8'));
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'br',
          'content-length': String(body.byteLength),
        });
        res.end(body);
        return;
      }
      if (req.url === '/api/stacked') {
        // Applied order: deflate first, then gzip -> Content-Encoding: deflate, gzip
        const inner = deflateSync(Buffer.from(JSON.stringify({ encoding: 'deflate+gzip', ok: true }), 'utf8'));
        const outer = gzipSync(inner);
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'deflate, gzip',
          'content-length': String(outer.byteLength),
        });
        res.end(outer);
        return;
      }
      if (req.url === '/api/big-gzip') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': String(bigGzip.byteLength),
        });
        res.end(bigGzip);
        return;
      }
      if (req.url === '/api/corrupt-gzip') {
        const bogus = Buffer.from('not-actually-gzip-bytes', 'utf8');
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': String(bogus.byteLength),
        });
        res.end(bogus);
        return;
      }
      if (req.url === '/api/unsupported-encoding') {
        const raw = Buffer.from('raw-zstd-placeholder', 'utf8');
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'zstd',
          'content-length': String(raw.byteLength),
        });
        res.end(raw);
        return;
      }
      if (req.url === '/api/no-content') {
        res.writeHead(204, {
          'content-encoding': 'gzip',
          'x-empty': '204',
        });
        res.end();
        return;
      }
      if (req.url === '/api/not-modified') {
        res.writeHead(304, {
          'content-encoding': 'gzip',
          etag: '"v1"',
        });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    serversToClose.push(server);
    const port = await listenServer(server);

    const transport = new InMemoryTunnelTransport();
    const proxy = createNimiElectronLocalAppTunnelProxy({
      transport: transport.asTransport(),
      baseUrl: `http://127.0.0.1:${port}`,
      routes: [
        { path: '/api/gzip', methods: ['GET', 'HEAD'], websocket: false },
        { path: '/api/x-gzip', methods: ['GET'], websocket: false },
        { path: '/api/deflate', methods: ['GET'], websocket: false },
        { path: '/api/br', methods: ['GET'], websocket: false },
        { path: '/api/stacked', methods: ['GET'], websocket: false },
        { path: '/api/big-gzip', methods: ['GET'], websocket: false },
        { path: '/api/corrupt-gzip', methods: ['GET'], websocket: false },
        { path: '/api/unsupported-encoding', methods: ['GET'], websocket: false },
        { path: '/api/no-content', methods: ['GET'], websocket: false },
        { path: '/api/not-modified', methods: ['GET'], websocket: false },
      ],
    });
    proxiesToClose.push(proxy);
    await proxy.start();

    const collectBody = (streamId: number): Buffer => Buffer.concat(
      transport.sentByHost
        .filter((f) => f.streamId === streamId && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.payload)
        .map((f) => Buffer.from(f.payload!)),
    );

    // 1) Proactive gzip, x-gzip, deflate, br, and stacked deflate+gzip -> clean decoded JSON, headers stripped
    const cases: Array<{ streamId: number; path: string; expectedEncoding: string }> = [
      { streamId: 1, path: '/api/gzip', expectedEncoding: 'gzip' },
      { streamId: 2, path: '/api/x-gzip', expectedEncoding: 'x-gzip' },
      { streamId: 3, path: '/api/deflate', expectedEncoding: 'deflate' },
      { streamId: 4, path: '/api/br', expectedEncoding: 'br' },
      { streamId: 5, path: '/api/stacked', expectedEncoding: 'deflate+gzip' },
    ];
    for (const tc of cases) {
      transport.pushToHost({
        kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
        streamId: tc.streamId,
        streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
        method: 'GET',
        pathAndQuery: tc.path,
        headers: [{ name: 'Accept-Encoding', value: 'gzip, deflate, br' }],
        endOfStream: true,
      });
      await transport.waitForSent((frames) => frames.some((f) => f.streamId === tc.streamId && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream));

      const head = transport.sentByHost.find((f) => f.streamId === tc.streamId && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
      expect(head.statusCode).toBe(200);
      expect(head.headers?.some((h) => h.name === 'content-encoding')).toBe(false);
      expect(head.headers?.some((h) => h.name === 'content-length')).toBe(false);
      expect(head.headers?.find((h) => h.name === 'content-type')?.value).toContain('application/json');

      // Verify remote-client ReadableStream -> new Response(stream).json() parses cleanly!
      const decodedBytes = collectBody(tc.streamId);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(decodedBytes));
          controller.close();
        },
      });
      const parsed = await new Response(stream, {
        status: head.statusCode,
        headers: head.headers?.map((h) => [h.name, h.value]),
      }).json();
      expect(parsed).toEqual({ encoding: tc.expectedEncoding, ok: true });
    }
    const gzipHead = transport.sentByHost.find((f) => f.streamId === 1 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(gzipHead.headers?.find((h) => h.name === 'x-preserved')?.value).toBe('yes-gzip');
    // Outbound Accept-Encoding was stripped on every request to backend.
    expect(observedAcceptEncodings.every((v) => v === undefined)).toBe(true);

    // 2) Backpressure on decompressed response (compressed payload < 4 KiB, decompressed > 80 KiB, initial window 8 KiB)
    expect(bigGzip.byteLength).toBeLessThan(8 * 1024);
    expect(Buffer.byteLength(bigPayloadJson, 'utf8')).toBeGreaterThan(64 * 1024);
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 6,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/big-gzip',
      initialReceiveWindowBytes: 8 * 1024,
      endOfStream: true,
    });
    await transport.waitForSent((frames) => {
      const sent = frames
        .filter((f) => f.streamId === 6 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA)
        .reduce((sum, f) => sum + (f.payload?.byteLength ?? 0), 0);
      return sent >= 8 * 1024;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const pausedBytes = collectBody(6).byteLength;
    expect(pausedBytes).toBe(8 * 1024);
    expect(transport.sentByHost.some((f) => f.streamId === 6 && f.endOfStream)).toBe(false);

    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.CREDIT,
      streamId: 6,
      windowBytes: 256 * 1024,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 6 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream));
    expect(collectBody(6).toString('utf8')).toBe(bigPayloadJson);

    // 3) Corrupted gzip payload -> RESET(BACKEND_UNAVAILABLE), zero active stream leak
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 7,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/corrupt-gzip',
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 7 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    const corruptReset = transport.sentByHost.find((f) => f.streamId === 7 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)!;
    expect(corruptReset.resetCode).toBe(REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE);
    expect(corruptReset.detail).toContain('gzip decompression failed');
    expect(transport.sentByHost.some((f) => f.streamId === 7 && f.endOfStream)).toBe(false);

    // 4) Unsupported Content-Encoding (zstd) -> fail closed with RESET(BACKEND_UNAVAILABLE) BEFORE sending RESPONSE_HEAD
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 8,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/unsupported-encoding',
      endOfStream: true,
    });
    await transport.waitForSent((frames) => frames.some((f) => f.streamId === 8 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET));
    const unsupportedReset = transport.sentByHost.find((f) => f.streamId === 8 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESET)!;
    expect(unsupportedReset.resetCode).toBe(REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE);
    expect(unsupportedReset.detail).toContain('zstd');
    expect(transport.sentByHost.some((f) => f.streamId === 8 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)).toBe(false);

    // 5) HEAD, 204, and 304 skip decoding, keep headers intact, and end cleanly with empty body
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 9,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'HEAD',
      pathAndQuery: '/api/gzip',
      endOfStream: true,
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 10,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/no-content',
      endOfStream: true,
    });
    transport.pushToHost({
      kind: REMOTE_TUNNEL_FRAME_KIND.OPEN,
      streamId: 11,
      streamKind: REMOTE_TUNNEL_STREAM_KIND.HTTP,
      method: 'GET',
      pathAndQuery: '/api/not-modified',
      endOfStream: true,
    });
    await transport.waitForSent((frames) => (
      frames.some((f) => f.streamId === 9 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream)
      && frames.some((f) => f.streamId === 10 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream)
      && frames.some((f) => f.streamId === 11 && f.kind === REMOTE_TUNNEL_FRAME_KIND.DATA && f.endOfStream)
    ));
    const head9 = transport.sentByHost.find((f) => f.streamId === 9 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head9.statusCode).toBe(200);
    expect(head9.headers?.find((h) => h.name === 'content-encoding')?.value).toBe('GZIP');
    expect(Number(head9.headers?.find((h) => h.name === 'content-length')?.value)).toBeGreaterThan(0);
    expect(collectBody(9).byteLength).toBe(0);

    const head10 = transport.sentByHost.find((f) => f.streamId === 10 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head10.statusCode).toBe(204);
    expect(head10.headers?.find((h) => h.name === 'content-encoding')?.value).toBe('gzip');
    expect(collectBody(10).byteLength).toBe(0);

    const head11 = transport.sentByHost.find((f) => f.streamId === 11 && f.kind === REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD)!;
    expect(head11.statusCode).toBe(304);
    expect(head11.headers?.find((h) => h.name === 'content-encoding')?.value).toBe('gzip');
    expect(collectBody(11).byteLength).toBe(0);

    expect(proxy.activeStreamCount).toBe(0);
  });
});
