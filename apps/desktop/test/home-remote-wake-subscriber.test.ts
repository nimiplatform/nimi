import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RemoteAppWakeOutcome,
  type ReportRemoteAppWakeResultRequest,
  type SubscribeRemoteAppWakeRequestsResponse,
} from '@nimiplatform/sdk/runtime/wire-types';
import type { InstalledAppRun } from '../src/shell/shared/installed-app-types.js';
import {
  createHomeRemoteWakeSubscriber,
  selectorsEqual,
  type DesktopRemoteWakeRpcPort,
} from '../src/shell/renderer/features/settings/home-remote-wake-subscriber.js';

type StreamController = {
  push(item: SubscribeRemoteAppWakeRequestsResponse): void;
  close(): void;
  fail(error: Error): void;
  readonly aborted: () => boolean;
};

function createControllableStream(): {
  readonly open: (signal?: AbortSignal) => AsyncIterable<SubscribeRemoteAppWakeRequestsResponse>;
  readonly controller: StreamController;
} {
  const queue: Array<
    | { kind: 'item'; value: SubscribeRemoteAppWakeRequestsResponse }
    | { kind: 'end' }
    | { kind: 'error'; error: Error }
  > = [];
  let notify: (() => void) | null = null;
  let signalAborted = false;

  const wake = () => {
    const fn = notify;
    notify = null;
    fn?.();
  };

  const controller: StreamController = {
    push(value) {
      queue.push({ kind: 'item', value });
      wake();
    },
    close() {
      queue.push({ kind: 'end' });
      wake();
    },
    fail(error) {
      queue.push({ kind: 'error', error });
      wake();
    },
    aborted: () => signalAborted,
  };

  const open = (signal?: AbortSignal): AsyncIterable<SubscribeRemoteAppWakeRequestsResponse> => ({
    async *[Symbol.asyncIterator]() {
      const onAbort = () => {
        signalAborted = true;
        wake();
      };
      if (signal?.aborted) {
        signalAborted = true;
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        while (!signal?.aborted) {
          if (queue.length === 0) {
            await new Promise<void>((resolve) => {
              notify = resolve;
            });
            continue;
          }
          const next = queue.shift()!;
          if (next.kind === 'end') return;
          if (next.kind === 'error') throw next.error;
          yield next.value;
        }
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    },
  });

  return { open, controller };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('selectorsEqual matches exact non-empty byte sequences only', () => {
  const a = new TextEncoder().encode('handle-alpha');
  const b = [...a];
  const c = new TextEncoder().encode('handle-beta!');
  assert.equal(selectorsEqual(a, b), true);
  assert.equal(selectorsEqual(a, c), false);
  assert.equal(selectorsEqual(new Uint8Array(), new Uint8Array()), false);
  assert.equal(selectorsEqual(null, a), false);
});

test('remote wake subscriber launches exact selector and reports LAUNCHED on success', async () => {
  const stream = createControllableStream();
  const launchedSelectors: Uint8Array[] = [];
  const reported: ReportRemoteAppWakeResultRequest[] = [];
  const targetSelector = new TextEncoder().encode('installed-app-selector-1');
  const otherSelector = new TextEncoder().encode('installed-app-selector-2');

  const remoteAccess: DesktopRemoteWakeRpcPort = {
    subscribeRemoteAppWakeRequests: (_req, options) => stream.open(options?.signal),
    async reportRemoteAppWakeResult(request) {
      reported.push(request);
      return { accepted: true };
    },
  };

  const subscriber = createHomeRemoteWakeSubscriber({
    remoteAccess,
    now: () => 1_700_000_000_000,
    listInstalledAppRuns: async () => [
      {
        launchSelector: [...otherSelector],
        state: 'running',
        accessAvailable: true,
        accessReasonCode: 'ready',
        message: '',
      },
    ],
    launchInstalledApp: async (selector) => {
      launchedSelectors.push(selector);
      return {
        launchSelector: [...selector],
        state: 'running',
        accessAvailable: true,
        accessReasonCode: 'ready',
        message: '',
      };
    },
  });

  subscriber.start();
  try {
    stream.controller.push({
      wakeId: 'wake_launch_ok',
      launchSelector: targetSelector,
      deadlineUnixMs: String(1_700_000_015_000),
    });

    await waitFor(() => reported.length === 1);
    assert.equal(launchedSelectors.length, 1);
    assert.deepEqual(launchedSelectors[0], targetSelector);
    assert.deepEqual(reported[0], {
      wakeId: 'wake_launch_ok',
      outcome: RemoteAppWakeOutcome.LAUNCHED,
      errorMessage: '',
    });
  } finally {
    subscriber.stop();
  }
  assert.equal(stream.controller.aborted(), true);
});

test('remote wake subscriber reports ALREADY_RUNNING without relaunching when exact selector is already running', async () => {
  const stream = createControllableStream();
  const launchedSelectors: Uint8Array[] = [];
  const reported: ReportRemoteAppWakeResultRequest[] = [];
  const selector = new TextEncoder().encode('installed-running-handle');

  const subscriber = createHomeRemoteWakeSubscriber({
    remoteAccess: {
      subscribeRemoteAppWakeRequests: (_req, options) => stream.open(options?.signal),
      async reportRemoteAppWakeResult(request) {
        reported.push(request);
        return { accepted: true };
      },
    },
    now: () => 1_700_000_000_000,
    listInstalledAppRuns: async () => [
      {
        launchSelector: [...selector],
        state: 'running',
        accessAvailable: true,
        accessReasonCode: 'ready',
        message: '',
      },
    ],
    launchInstalledApp: async (sel) => {
      launchedSelectors.push(sel);
      return {
        launchSelector: [...sel],
        state: 'running',
        accessAvailable: true,
        accessReasonCode: 'ready',
        message: '',
      };
    },
  });

  subscriber.start();
  try {
    stream.controller.push({
      wakeId: 'wake_already_running',
      launchSelector: selector,
      deadlineUnixMs: String(1_700_000_015_000),
    });

    await waitFor(() => reported.length === 1);
    assert.equal(launchedSelectors.length, 0);
    assert.deepEqual(reported[0], {
      wakeId: 'wake_already_running',
      outcome: RemoteAppWakeOutcome.ALREADY_RUNNING,
      errorMessage: '',
    });
  } finally {
    subscriber.stop();
  }
});

test('remote wake subscriber reports LAUNCH_FAILED on crashed run projection and on thrown launcher error', async () => {
  const stream = createControllableStream();
  const reported: ReportRemoteAppWakeResultRequest[] = [];
  const selectorA = new TextEncoder().encode('installed-crash-handle');
  const selectorB = new TextEncoder().encode('installed-throw-handle');

  const subscriber = createHomeRemoteWakeSubscriber({
    remoteAccess: {
      subscribeRemoteAppWakeRequests: (_req, options) => stream.open(options?.signal),
      async reportRemoteAppWakeResult(request) {
        reported.push(request);
        return { accepted: true };
      },
    },
    now: () => 1_700_000_000_000,
    listInstalledAppRuns: async () => [],
    launchInstalledApp: async (selector) => {
      if (selectorsEqual(selector, selectorA)) {
        return {
          launchSelector: [...selector],
          state: 'crashed',
          accessAvailable: false,
          accessReasonCode: 'LOCAL_APP_SESSION_REVOKED',
          reasonCode: 'installed-app-launch-failed',
          message: 'executable missing',
        };
      }
      throw new Error('desktop-home-profile-repair-required');
    },
  });

  subscriber.start();
  try {
    stream.controller.push({
      wakeId: 'wake_crashed',
      launchSelector: selectorA,
      deadlineUnixMs: String(1_700_000_015_000),
    });
    stream.controller.push({
      wakeId: 'wake_threw',
      launchSelector: selectorB,
      deadlineUnixMs: String(1_700_000_015_000),
    });

    await waitFor(() => reported.length === 2);
    const byWakeId = new Map(reported.map((item) => [item.wakeId, item]));
    assert.deepEqual(byWakeId.get('wake_crashed'), {
      wakeId: 'wake_crashed',
      outcome: RemoteAppWakeOutcome.LAUNCH_FAILED,
      errorMessage: 'executable missing',
    });
    assert.deepEqual(byWakeId.get('wake_threw'), {
      wakeId: 'wake_threw',
      outcome: RemoteAppWakeOutcome.LAUNCH_FAILED,
      errorMessage: 'desktop-home-profile-repair-required',
    });
  } finally {
    subscriber.stop();
  }
});

test('remote wake subscriber rejects expired or empty selector requests without launching and cancels cleanly on stop', async () => {
  const stream = createControllableStream();
  const reported: ReportRemoteAppWakeResultRequest[] = [];
  let launchCount = 0;
  let resolveSlowLaunch: ((run: InstalledAppRun) => void) | null = null;
  const slowSelector = new TextEncoder().encode('installed-slow-handle');

  const subscriber = createHomeRemoteWakeSubscriber({
    remoteAccess: {
      subscribeRemoteAppWakeRequests: (_req, options) => stream.open(options?.signal),
      async reportRemoteAppWakeResult(request) {
        reported.push(request);
        return { accepted: true };
      },
    },
    now: () => 1_700_000_020_000,
    listInstalledAppRuns: async () => [],
    launchInstalledApp: async () => {
      launchCount += 1;
      return await new Promise<InstalledAppRun>((resolve) => {
        resolveSlowLaunch = resolve;
      });
    },
  });

  subscriber.start();
  try {
    stream.controller.push({
      wakeId: 'wake_expired',
      launchSelector: slowSelector,
      deadlineUnixMs: String(1_700_000_019_999),
    });
    stream.controller.push({
      wakeId: 'wake_empty_selector',
      launchSelector: new Uint8Array(),
      deadlineUnixMs: String(1_700_000_030_000),
    });

    await waitFor(() => reported.length === 2);
    assert.equal(launchCount, 0);
    assert.equal(reported[0]?.outcome, RemoteAppWakeOutcome.REJECTED);
    assert.equal(reported[1]?.outcome, RemoteAppWakeOutcome.REJECTED);

    // Start an in-flight launch, then stop (sign-out) before it finishes;
    // the stale launch must NOT report after stop().
    stream.controller.push({
      wakeId: 'wake_canceled_on_signout',
      launchSelector: slowSelector,
      deadlineUnixMs: String(1_700_000_035_000),
    });
    await waitFor(() => launchCount === 1 && resolveSlowLaunch !== null);
    subscriber.stop();
    assert.equal(stream.controller.aborted(), true);

    resolveSlowLaunch!({
      launchSelector: [...slowSelector],
      state: 'running',
      accessAvailable: true,
      accessReasonCode: 'ready',
      message: '',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(reported.length, 2);
  } finally {
    subscriber.stop();
  }
});

test('remote wake subscriber reconnects after transient stream error', async () => {
  let opens = 0;
  const first = createControllableStream();
  const second = createControllableStream();
  const reported: ReportRemoteAppWakeResultRequest[] = [];
  const selector = new TextEncoder().encode('installed-retry-handle');

  const subscriber = createHomeRemoteWakeSubscriber({
    remoteAccess: {
      subscribeRemoteAppWakeRequests: (_req, options) => {
        opens += 1;
        return opens === 1 ? first.open(options?.signal) : second.open(options?.signal);
      },
      async reportRemoteAppWakeResult(request) {
        reported.push(request);
        return { accepted: true };
      },
    },
    retryBaseMs: 15,
    retryMaxMs: 30,
    now: () => 1_700_000_000_000,
    listInstalledAppRuns: async () => [],
    launchInstalledApp: async (sel) => ({
      launchSelector: [...sel],
      state: 'launching',
      accessAvailable: false,
      accessReasonCode: 'LOCAL_APP_SESSION_REVOKED',
      message: '',
    }),
  });

  subscriber.start();
  try {
    await waitFor(() => opens === 1);
    first.controller.fail(new Error('runtime restarting'));
    await waitFor(() => opens === 2);

    second.controller.push({
      wakeId: 'wake_after_reconnect',
      launchSelector: selector,
      deadlineUnixMs: String(1_700_000_015_000),
    });
    await waitFor(() => reported.length === 1);
    assert.deepEqual(reported[0], {
      wakeId: 'wake_after_reconnect',
      outcome: RemoteAppWakeOutcome.LAUNCHED,
      errorMessage: '',
    });
  } finally {
    subscriber.stop();
  }
});
