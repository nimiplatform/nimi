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

test('onAccountForeground enforces optional cooldownMs between foreground callbacks', (t) => {
  const listeners = new Map<string, Set<() => void>>();
  const rafQueue: Array<() => void> = [];
  let visibilityState: DocumentVisibilityState = 'visible';
  let fakeNow = 1_000_000;
  t.mock.method(Date, 'now', () => fakeNow);

  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  Object.defineProperty(globalThis, 'window', {
    value: {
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
      cancelAnimationFrame() {},
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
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
    },
    configurable: true,
  });

  try {
    let calls = 0;
    const stop = onAccountForeground(() => {
      calls += 1;
    }, { cooldownMs: 30_000 });

    const triggerFocus = () => {
      for (const fn of listeners.get('w:focus') ?? []) fn();
      while (rafQueue.length > 0) rafQueue.shift()?.();
    };

    // First foreground fires immediately.
    triggerFocus();
    assert.equal(calls, 1);

    // Within 30s cooldown: skipped.
    fakeNow += 15_000;
    triggerFocus();
    assert.equal(calls, 1);

    // At 29_999ms: still skipped.
    fakeNow += 14_999;
    triggerFocus();
    assert.equal(calls, 1);

    // At >= 30_000ms: fires again and starts a new cooldown window.
    fakeNow += 1;
    triggerFocus();
    assert.equal(calls, 2);

    fakeNow += 10_000;
    triggerFocus();
    assert.equal(calls, 2);

    stop();
  } finally {
    Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true });
  }
});
