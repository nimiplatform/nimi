import { EventEmitter } from 'node:events';
import { NimiElectronLocalAppHostError } from '@nimiplatform/kit/shell/electron/main';

export function createLinkedWorkerPorts() {
  const hostBus = new EventEmitter();
  const workerBus = new EventEmitter();
  let closed = false;

  const workerPort = {
    on(event, listener) {
      workerBus.on(event, listener);
    },
    postMessage(msg) {
      if (closed) return;
      const cloned = structuredClone(msg);
      queueMicrotask(() => hostBus.emit('message', cloned));
    },
  };

  const hostProc = {
    on(event, listener) {
      hostBus.on(event, listener);
    },
    postMessage(msg) {
      if (closed) return;
      const cloned = structuredClone(msg);
      queueMicrotask(() => workerBus.emit('message', { data: cloned }));
    },
    kill() {
      if (closed) return false;
      closed = true;
      queueMicrotask(() => hostBus.emit('exit', 0));
      return true;
    },
    simulateCrash(code = 137) {
      if (closed) return;
      closed = true;
      queueMicrotask(() => hostBus.emit('exit', code));
    },
  };

  return { workerPort, hostProc };
}

export function createInMemoryStorage() {
  const kv = new Map();
  return {
    async readJson(relativePath) {
      if (!kv.has(relativePath)) {
        throw new NimiElectronLocalAppHostError('not-found', false);
      }
      return { value: structuredClone(kv.get(relativePath)) };
    },
    async writeJson(relativePath, value) {
      kv.set(relativePath, structuredClone(value));
      return { value: structuredClone(value) };
    },
    async removeJson(relativePath) {
      kv.delete(relativePath);
    },
    assets: {
      async stat() { throw new NimiElectronLocalAppHostError('not-found', false); },
      async list() { return { assets: [], nextCursor: '' }; },
      async remove() {},
      async move() {},
      async reveal() {},
      async adoptArtifact() { throw new Error('unused'); },
      async write() { throw new Error('unused'); },
      async read() { throw new Error('unused'); },
    },
  };
}

export async function waitFor(predicate, timeoutMs = 8000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const val = await predicate();
    if (val) return val;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise(r => setTimeout(r, 25));
  }
}
