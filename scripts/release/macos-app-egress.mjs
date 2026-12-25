// Guest-side loopback CONNECT bridge over Tart stdio.
// Binary frame: [op:u8, conn:u32be, length:u32be, payload].
import { createServer } from 'node:http';

const [READY, OPEN, DATA, CLOSE, CONNECTED] = [0, 1, 2, 3, 4];
const MAX_STREAMS = 128;
const streams = new Map();
let serial = 0;
let buffer = Buffer.alloc(0);
let pausedStreams = 0;
let stdinEnded = false;

function send(op, key, data = Buffer.alloc(0)) {
  const header = Buffer.alloc(9);
  header.writeUInt8(op);
  header.writeUInt32BE(key, 1);
  header.writeUInt32BE(data.length, 5);
  return process.stdout.write(Buffer.concat([header, data]));
}

function upload(socket, key, chunk) {
  for (let offset = 0; offset < chunk.length; offset += 65536) {
    if (!send(DATA, key, chunk.subarray(offset, offset + 65536))) socket.pause();
  }
}

function releaseBackpressure(stream) {
  if (!stream.waitingDrain) return;
  stream.waitingDrain = false;
  if (--pausedStreams === 0) {
    drainBuffer();
    if (pausedStreams === 0) {
      if (stdinEnded) process.exit(0);
      else process.stdin.resume();
    }
  }
}

function writeDownstream(stream, data) {
  if (!stream.socket.write(data) && !stream.waitingDrain) {
    stream.waitingDrain = true;
    if (++pausedStreams === 1) process.stdin.pause();
    stream.socket.once('drain', () => releaseBackpressure(stream));
  }
}

process.stdout.on('drain', () => {
  for (const { socket, connected } of streams.values()) {
    if (connected) socket.resume();
  }
});

const server = createServer((_req, res) => res.writeHead(405).end());
server.on('connect', (request, socket, head) => {
  const target = request.url || '';
  if (streams.size >= MAX_STREAMS || !/^[a-z0-9.-]{1,253}:443$/i.test(target)) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  const key = ++serial;
  const stream = { socket, head, connected: false, waitingDrain: false };
  streams.set(key, stream);
  socket.setNoDelay(true);
  socket.pause();
  socket.on('error', () => socket.destroy());
  socket.on('close', () => {
    releaseBackpressure(stream);
    if (streams.delete(key)) send(CLOSE, key);
  });
  socket.on('data', (chunk) => upload(socket, key, chunk));
  send(OPEN, key, Buffer.from(target, 'ascii'));
});
server.listen(18888, '127.0.0.1', () => send(READY, 0));

function drainBuffer() {
  while (pausedStreams === 0 && buffer.length >= 9) {
    const op = buffer[0];
    const key = buffer.readUInt32BE(1);
    const length = buffer.readUInt32BE(5);
    if (length > 65536) process.exit(1);
    if (buffer.length < 9 + length) break;
    const data = buffer.subarray(9, 9 + length);
    buffer = buffer.subarray(9 + length);
    const stream = streams.get(key);
    if (!stream) continue;
    const { socket } = stream;
    if (op === CONNECTED && !stream.connected) {
      stream.connected = true;
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.resume();
      if (stream.head?.length) upload(socket, key, stream.head);
      stream.head = null;
    } else if (op === DATA && stream.connected) {
      writeDownstream(stream, data);
    } else if (op === CLOSE) {
      releaseBackpressure(stream);
      streams.delete(key);
      if (!stream.connected) socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.end();
    } else {
      process.exit(1);
    }
  }
}

process.stdin.on('data', (chunk) => {
  buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
  drainBuffer();
});
process.stdin.on('end', () => {
  stdinEnded = true;
  if (pausedStreams === 0) process.exit(0);
});
