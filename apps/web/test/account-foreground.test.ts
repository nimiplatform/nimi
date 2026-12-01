import assert from 'node:assert/strict';
import test from 'node:test';
import { onAccountForeground } from '../src/auth/account-foreground.js';

test('onAccountForeground coalesces simultaneous focus and visibility events in one animation frame and cleans up listeners', () => {
  const listeners = new Map<string, Set<() => void>>();
  const rafQueue: Array<() => void> = [];
  let visibilityState: DocumentVisibilityState = 'visible';

  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  const mockWindow = {
    addEventListener(type: string, fn: () => void) {
      const set = listeners.get(`w:${type}`) ?? new Set();
      set.add(fn);
      listeners.set(`w:${type}`, set);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(`w:${type}`)?.delete(fn);
    },
    requestAnimationFrame(fn: () => void) {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame(id: number) {
      if (id > 0 && id <= rafQueue.length) {
        rafQueue[id - 1] = () => {};
      }
    },
  };

  const mockDocument = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(type: string, fn: () => void) {
      const set = listeners.get(`d:${type}`) ?? new Set();
      set.add(fn);
      listeners.set(`d:${type}`, set);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(`d:${type}`)?.delete(fn);
    },
  };

  Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: mockDocument, configurable: true });

  try {
    let calls = 0;
    const stop = onAccountForeground(() => {
      calls += 1;
    });

    // Hidden visibilitychange must not schedule refresh
    visibilityState = 'hidden';
    for (const fn of listeners.get('d:visibilitychange') ?? []) fn();
    assert.equal(rafQueue.length, 0);

    // Visible visibilitychange + focus in the same frame coalesce to 1 call
    visibilityState = 'visible';
    for (const fn of listeners.get('d:visibilitychange') ?? []) fn();
    for (const fn of listeners.get('w:focus') ?? []) fn();
    assert.equal(rafQueue.length, 1);

    rafQueue.shift()?.();
    assert.equal(calls, 1);

    // Cleanup unsubscribes all listeners
    stop();
    assert.equal(listeners.get('d:visibilitychange')?.size ?? 0, 0);
    assert.equal(listeners.get('w:focus')?.size ?? 0, 0);
  } finally {
    Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true });
  }
});
