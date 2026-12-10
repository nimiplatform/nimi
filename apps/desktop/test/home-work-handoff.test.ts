import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { installNimiElectronRuntimeBridge, type NimiElectronRuntimeHook } from '@nimiplatform/kit/shell/electron/preload-cjs';
import { LOCAL_DEVELOPMENT_REGISTRATIONS_CHANGED_EVENT } from '../src/shell/shared/local-development-events.js';
import test from 'node:test';
import type {
  NimiAppActivityChange,
  NimiAppActivityListInput,
  NimiAppActivityRecord,
  NimiAppActivitySubscription,
} from '@nimiplatform/sdk/app';
import type { DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection.js';
import {
  openWorkSession,
} from '../src/shell/renderer/features/home/home-work-handoff.js';

import { receiverInventoryKey, receiverLabels } from '../src/shell/renderer/features/home/home-work-receiver-picker.js';
import { resolvePcWorkReceiverEntry } from '../src/shell/renderer/features/home/use-home-session-overview.js';

test('the Desktop preload delivers registration changes to the Home receiver picker', () => {
  const ipc = Object.assign(new EventEmitter(), { invoke: async () => undefined });
  let hook!: NimiElectronRuntimeHook;
  const bridge = installNimiElectronRuntimeBridge({
    contextBridge: { exposeInMainWorld: (_name, api) => { hook = api as NimiElectronRuntimeHook; } },
    ipcRenderer: ipc,
  });
  const received: unknown[] = [];
  const stop = hook.listen(LOCAL_DEVELOPMENT_REGISTRATIONS_CHANGED_EVENT, event => received.push(event.payload));
  const channel = bridge.listenChannelPrefix + LOCAL_DEVELOPMENT_REGISTRATIONS_CHANGED_EVENT;
  ipc.emit(channel, {}, null);
  stop();
  ipc.emit(channel, {}, null);
  assert.deepEqual(received, [null]);
});

test('Home matches a development receiver by its committed selector even when two projects share an App ID', () => {
  const bytes = new Uint8Array(32).fill(15);
  const entry = (digest: string) => ({ identity: { appId: 'example.pc' },
    localDevelopment: { receiverSelectorDigest: digest } } as unknown as DesktopAppsEntry);
  const wrong = entry('01'.repeat(32)), right = entry('0f'.repeat(32));
  assert.notEqual(receiverInventoryKey([wrong]), receiverInventoryKey([right]));
  assert.notEqual(receiverInventoryKey([right]), receiverInventoryKey([]));
  assert.equal(resolvePcWorkReceiverEntry([wrong, right], { appId: 'example.pc', displayName: 'PC',
    launchSelector: bytes, activitySourceRef: 'work' }), right);
});

test('receiver names distinguish development projects and retain short names for unique candidates', () => {
  const candidates = [1, 2, 3].map(n => ({
    appId: 'example.pc', displayName: n === 3 ? 'Writer' : 'PC',
    launchSelector: Uint8Array.of(n), activitySourceRef: 'registered-' + n,
  }));
  const entries = ['alpha', 'beta'].map((project, i) => ({
    identity: { appId: 'example.pc' },
    localDevelopment: { canonicalProjectRoot: '/projects/' + project, receiverSelectorDigest: '0' + (i + 1) },
  } as DesktopAppsEntry));
  assert.deepEqual(receiverLabels(candidates, entries, 'Store', 'Imported'), ['PC · /projects/alpha', 'PC · /projects/beta', 'Writer']);
});

const receiver = { appId: 'nimi.harness', activitySourceRef: 'src-harness' };

function makeRecord(overrides: Partial<NimiAppActivityRecord> = {}): NimiAppActivityRecord {
  return {
    activityId: 'act-1',
    source: {
      kind: 'app',
      sourceRef: 'src-harness',
      appId: 'nimi.harness',
      displayName: 'Nimi Harness',
      available: true,
    },
    key: 'session:s1',
    revision: 1,
    kind: 'activity',
    todoState: null,
    attention: false,
    title: 'Fix tests',
    summary: 'Running tests',
    objectRef: 'work-session:ws-123',
    type: 'nimi.harness.session.v1',
    data: null,
    agent: null,
    occurredAt: '2026-12-04T00:00:00.000Z',
    publishedAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
    changeSeq: '10',
    userView: { readThroughRevision: 0, unread: true, needsAttention: false },
    ...overrides,
  };
}

function makeCarrier(running: boolean): DesktopAppsEntry {
  return {
    identity: {
      appId: 'nimi.harness',
      entryKey: 'installed:nimi.harness',
      displayName: 'Nimi Harness',
      source: 'installed',
    },
    run: running ? { state: 'running', pid: 4242 } : null,
  } as unknown as DesktopAppsEntry;
}

function createControllableSubscription(): {
  subscription: NimiAppActivitySubscription;
  push: (change: NimiAppActivityChange) => void;
  finish: () => void;
  cancelled: () => boolean;
} {
  const queue: NimiAppActivityChange[] = [];
  let closed = false;
  let wasCancelled = false;
  let wake: (() => void) | null = null;
  const notify = () => {
    const fn = wake;
    wake = null;
    fn?.();
  };
  const subscription: NimiAppActivitySubscription = {
    async cancel() {
      wasCancelled = true;
      closed = true;
      notify();
    },
    async *[Symbol.asyncIterator]() {
      while (!closed || queue.length > 0) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
  return {
    subscription,
    push(change) {
      if (closed) return;
      queue.push(change);
      notify();
    },
    finish() {
      closed = true;
      notify();
    },
    cancelled: () => wasCancelled,
  };
}

test('AG1-07: opens matching cached workSessionRef directly with zero activity.list or subscribe calls', async () => {
  let listCalls = 0;
  let subscribeCalls = 0;
  let launchCalls = 0;
  let openedMarked = 0;
  const openedIds: string[] = [];

  const result = await openWorkSession({
    workSessionRef: 'ws-123',
    receiver,
    carrierEntry: makeCarrier(true),
    cachedRecords: [makeRecord({ activityId: 'act-cached', objectRef: 'work-session:ws-123' })],
    activity: {
      async list() {
        listCalls += 1;
        throw new Error('must not call list on cache hit');
      },
      async subscribe() {
        subscribeCalls += 1;
        throw new Error('must not call subscribe on cache hit');
      },
      async open({ activityId }) {
        openedIds.push(activityId);
        return { outcome: 'opened', reason: 'opened' };
      },
    },
    launchOrFocusCarrier: async () => { launchCalls += 1; },
    onOpened: () => { openedMarked += 1; },
    signal: new AbortController().signal,
  });

  assert.deepEqual(result, { status: 'opened' });
  assert.deepEqual(openedIds, ['act-cached']);
  assert.equal(openedMarked, 1);
  assert.equal(listCalls, 0);
  assert.equal(subscribeCalls, 0);
  assert.equal(launchCalls, 0);
});

test('AG1-07: launches stopped carrier and wakes immediately via activity.subscribe without retry polling', async () => {
  const listInputs: NimiAppActivityListInput[] = [];
  const subscribeCursors: string[] = [];
  const events: string[] = [];
  const stream = createControllableSubscription();

  const result = await openWorkSession({
    workSessionRef: 'ws-brand-new',
    receiver,
    carrierEntry: makeCarrier(false),
    cachedRecords: [makeRecord({ activityId: 'act-old', objectRef: 'work-session:ws-older' })],
    activity: {
      async list(input) {
        listInputs.push(input ?? {});
        return {
          records: [],
          nextPageToken: null,
          baselineChangeSeq: '42',
        };
      },
      async subscribe({ afterChangeSeq }) {
        subscribeCursors.push(afterChangeSeq);
        events.push('subscribe');
        return stream.subscription;
      },
      async open({ activityId }) {
        events.push(`open:${activityId}`);
        return { outcome: 'opened', reason: 'opened' };
      },
    },
    launchOrFocusCarrier: async () => {
      events.push('launch');
      // Simulate Harness publishing the activity 15ms after launch.
      setTimeout(() => {
        stream.push({
          changeSeq: '43',
          kind: 'upsert',
          activityId: 'act-new',
          record: makeRecord({
            activityId: 'act-new',
            objectRef: 'work-session:ws-brand-new',
            changeSeq: '43',
          }),
        });
      }, 15);
    },
    onOpened: () => { events.push('recorded-recent'); },
    signal: new AbortController().signal,
    waitTimeoutMs: 1_000,
  });

  assert.deepEqual(result, { status: 'opened' });
  assert.equal(listInputs.length, 1);
  assert.deepEqual(listInputs[0]?.filter, { kind: 'activity', sourceRef: 'src-harness' });
  assert.deepEqual(subscribeCursors, ['42']);
  // Subscribed BEFORE launching carrier so no live event is missed.
  assert.deepEqual(events, ['subscribe', 'launch', 'open:act-new', 'recorded-recent']);
  assert.equal(stream.cancelled(), true);
});

test('AG1-07: bounded event timeout cancels subscription, focuses running carrier as fallback, and returns not-located cleanly', async () => {
  const stream = createControllableSubscription();
  let focusCalls = 0;

  const result = await openWorkSession({
    workSessionRef: 'ws-never-published',
    receiver,
    carrierEntry: makeCarrier(true),
    cachedRecords: [],
    activity: {
      async list() {
        return { records: [], nextPageToken: null, baselineChangeSeq: '7' };
      },
      async subscribe() {
        return stream.subscription;
      },
      async open() {
        throw new Error('open should not be called');
      },
    },
    launchOrFocusCarrier: async () => { focusCalls += 1; },
    onOpened: () => {},
    signal: new AbortController().signal,
    waitTimeoutMs: 40,
  });

  assert.deepEqual(result, { status: 'not-located' });
  assert.equal(stream.cancelled(), true);
  assert.equal(focusCalls, 1);
});

test('AG1-07: aborting handoff cancels live subscription immediately without throwing non-abort errors', async () => {
  const stream = createControllableSubscription();
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 15);

  await assert.rejects(
    () => openWorkSession({
      workSessionRef: 'ws-aborted',
      receiver,
    carrierEntry: makeCarrier(true),
      cachedRecords: [],
      activity: {
        async list() {
          return { records: [], nextPageToken: null, baselineChangeSeq: '9' };
        },
        async subscribe() {
          return stream.subscription;
        },
        async open() {
          return { outcome: 'opened', reason: 'opened' };
        },
      },
      launchOrFocusCarrier: async () => {},
      onOpened: () => {},
      signal: controller.signal,
      waitTimeoutMs: 5_000,
    }),
    () => controller.signal.aborted === true,
  );
  assert.equal(stream.cancelled(), true);
});

test('AG1-07: selects only the committed installation even when another registration has the same app and work session', async () => {
  const listInputs: NimiAppActivityListInput[] = [];
  const openedIds: string[] = [];

  const staleUnavailable = makeRecord({
    activityId: 'act-retired',
    objectRef: 'work-session:ws-target',
    source: {
      kind: 'app',
      sourceRef: 'src-retired',
      appId: 'nimi.harness',
      displayName: 'Nimi Harness',
      available: false,
    },
  });
  const activeDev = makeRecord({
    activityId: 'act-dev-other',
    objectRef: 'work-session:ws-target',
    source: {
      kind: 'app',
      sourceRef: 'src-dev',
      appId: 'nimi.harness',
      displayName: 'Nimi Harness',
      available: true,
    },
  });
  const activeInstalled = makeRecord({
    activityId: 'act-installed-other',
    objectRef: 'work-session:ws-other-2',
    source: {
      kind: 'app',
      sourceRef: 'src-installed',
      appId: 'nimi.harness',
      displayName: 'Nimi Harness',
      available: true,
    },
  });

  const result = await openWorkSession({
    workSessionRef: 'ws-target',
    receiver: { ...receiver, activitySourceRef: 'src-installed' },
    carrierEntry: makeCarrier(true),
    cachedRecords: [staleUnavailable, activeDev, activeInstalled],
    activity: {
      async list(input) {
        listInputs.push(input ?? {});
        return {
          records: [
            makeRecord({
              activityId: 'act-active-target',
              objectRef: 'work-session:ws-target',
              source: {
                kind: 'app',
                sourceRef: 'src-installed',
                appId: 'nimi.harness',
                displayName: 'Nimi Harness',
                available: true,
              },
            }),
          ],
          nextPageToken: null,
          baselineChangeSeq: '55',
        };
      },
      async subscribe() {
        throw new Error('subscribe not needed when page 1 locates active record');
      },
      async open({ activityId }) {
        openedIds.push(activityId);
        return { outcome: 'opened', reason: 'opened' };
      },
    },
    launchOrFocusCarrier: async () => {},
    onOpened: () => {},
    signal: new AbortController().signal,
  });

  assert.deepEqual(result, { status: 'opened' });
  assert.deepEqual(openedIds, ['act-active-target']);
  assert.equal(listInputs.length, 1);
  assert.deepEqual(listInputs[0]?.filter, { kind: 'activity', sourceRef: 'src-installed' });
});

test('follows nextPageToken to open quiescent existing session at record #51 with zero new events', async () => {
  const listInputs: NimiAppActivityListInput[] = [];
  const openedIds: string[] = [];
  let subscribeCalls = 0;
  let launchCalls = 0;
  let openedMarked = 0;

  const page1Records = Array.from({ length: 50 }, (_, index) => makeRecord({
    activityId: `act-${index + 1}`,
    key: `session:s-${index + 1}`,
    objectRef: `work-session:ws-other-${index + 1}`,
  }));
  const targetRecord51 = makeRecord({
    activityId: 'act-51',
    key: 'session:s-51',
    objectRef: 'work-session:ws-quiescent-51',
  });

  const result = await openWorkSession({
    workSessionRef: 'ws-quiescent-51',
    receiver,
    carrierEntry: makeCarrier(true),
    cachedRecords: [page1Records[0]!],
    activity: {
      async list(input) {
        listInputs.push(input ?? {});
        if (!input?.pageToken) {
          return {
            records: page1Records,
            nextPageToken: 'cursor-page-2',
            baselineChangeSeq: '100',
          };
        }
        assert.equal(input.pageToken, 'cursor-page-2');
        return {
          records: [targetRecord51],
          nextPageToken: null,
          baselineChangeSeq: '100',
        };
      },
      async subscribe() {
        subscribeCalls += 1;
        throw new Error('subscribe must not be called when cursor lookup finds existing session');
      },
      async open({ activityId }) {
        openedIds.push(activityId);
        return { outcome: 'opened', reason: 'opened' };
      },
    },
    launchOrFocusCarrier: async () => { launchCalls += 1; },
    onOpened: () => { openedMarked += 1; },
    signal: new AbortController().signal,
  });

  assert.deepEqual(result, { status: 'opened' });
  assert.deepEqual(openedIds, ['act-51']);
  assert.equal(openedMarked, 1);
  assert.equal(subscribeCalls, 0);
  assert.equal(launchCalls, 0);
  assert.equal(listInputs.length, 2);
  assert.equal(listInputs[0]?.pageToken, undefined);
  assert.equal(listInputs[1]?.pageToken, 'cursor-page-2');
  assert.deepEqual(listInputs[1]?.filter, { kind: 'activity', sourceRef: 'src-harness' });
});

test('scans past 20 pages to locate deep quiescent sessions, guards against cursor cycles, preserves page-1 baselineChangeSeq, and honors abort', async () => {
  // (a) Session beyond 20 pages (record #1,001 on page 21) is still located and opened cleanly.
  const deepListInputs: NimiAppActivityListInput[] = [];
  const deepOpenedIds: string[] = [];
  let deepSubscribeCalls = 0;
  let deepLaunchCalls = 0;

  const deepResult = await openWorkSession({
    workSessionRef: 'ws-record-1001',
    receiver,
    carrierEntry: makeCarrier(true),
    cachedRecords: [],
    activity: {
      async list(input) {
        deepListInputs.push(input ?? {});
        const pageNum = deepListInputs.length;
        if (pageNum < 21) {
          return {
            records: [makeRecord({ activityId: `act-p${pageNum}`, objectRef: `work-session:ws-p${pageNum}` })],
            nextPageToken: `cursor-${pageNum + 1}`,
            baselineChangeSeq: '150',
          };
        }
        return {
          records: [makeRecord({ activityId: 'act-1001', objectRef: 'work-session:ws-record-1001' })],
          nextPageToken: null,
          baselineChangeSeq: '150',
        };
      },
      async subscribe() {
        deepSubscribeCalls += 1;
        throw new Error('subscribe must not be called when deep cursor lookup finds existing session');
      },
      async open({ activityId }) {
        deepOpenedIds.push(activityId);
        return { outcome: 'opened', reason: 'opened' };
      },
    },
    launchOrFocusCarrier: async () => { deepLaunchCalls += 1; },
    onOpened: () => {},
    signal: new AbortController().signal,
  });

  assert.deepEqual(deepResult, { status: 'opened' });
  assert.deepEqual(deepOpenedIds, ['act-1001']);
  assert.equal(deepListInputs.length, 21);
  assert.equal(deepSubscribeCalls, 0);
  assert.equal(deepLaunchCalls, 0);

  // (b) Cyclic nextPageToken terminates cleanly and subscribes using page-1 baselineChangeSeq.
  const listInputs: NimiAppActivityListInput[] = [];
  const subscribeCursors: string[] = [];
  const stream = createControllableSubscription();

  const result = await openWorkSession({
    workSessionRef: 'ws-missing-cyclic',
    receiver,
    carrierEntry: makeCarrier(true),
    cachedRecords: [],
    activity: {
      async list(input) {
        listInputs.push(input ?? {});
        const pageNum = listInputs.length;
        return {
          records: [makeRecord({ activityId: `act-c${pageNum}`, objectRef: `work-session:ws-c${pageNum}` })],
          nextPageToken: pageNum < 3 ? `cursor-${pageNum + 1}` : 'cursor-2',
          // Simulate baseline advancing during pagination; subscribe must use page 1's baseline.
          baselineChangeSeq: String(200 + pageNum),
        };
      },
      async subscribe({ afterChangeSeq }) {
        subscribeCursors.push(afterChangeSeq);
        return stream.subscription;
      },
      async open() {
        throw new Error('open should not be called');
      },
    },
    launchOrFocusCarrier: async () => {},
    onOpened: () => {},
    signal: new AbortController().signal,
    waitTimeoutMs: 25,
  });

  assert.deepEqual(result, { status: 'not-located' });
  assert.equal(listInputs.length, 3);
  assert.deepEqual(subscribeCursors, ['201']);

  // (c) Aborting during pagination stops immediately before requesting page 2.
  const controller = new AbortController();
  let abortedListCalls = 0;
  await assert.rejects(
    () => openWorkSession({
      workSessionRef: 'ws-abort-during-scan',
      receiver,
    carrierEntry: makeCarrier(true),
      cachedRecords: [],
      activity: {
        async list() {
          abortedListCalls += 1;
          controller.abort();
          return {
            records: [],
            nextPageToken: 'cursor-should-not-fetch',
            baselineChangeSeq: '300',
          };
        },
        async subscribe() {
          throw new Error('subscribe must not run after abort');
        },
        async open() {
          throw new Error('open must not run after abort');
        },
      },
      launchOrFocusCarrier: async () => {},
      onOpened: () => {},
      signal: controller.signal,
    }),
    () => controller.signal.aborted === true,
  );
  assert.equal(abortedListCalls, 1);
});
