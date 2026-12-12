import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

function createActivityClient(label, options = {}) {
  const calls = { listReferences: 0, list: 0, subscribe: 0, cancelled: 0, open: 0 };
  const record = {
    activityId: `act-${label}`,
    key: `key-${label}`,
    revision: 1,
    changeSeq: '1',
    kind: 'activity',
    type: 'nimi.app.notice.v1',
    occurredAt: '2026-12-01T00:00:00Z',
    title: `来自 ${label} 的应用消息`,
    summary: `摘要 ${label}`,
    source: { kind: 'app', appId: 'nimi.harness', displayName: 'Harness', available: true },
    agent: { agentRef: 'activity-agent-1', displayName: '伙伴' },
    userView: { unread: false },
  };
  const client = {
    agents: {
      async listReferences() {
        calls.listReferences += 1;
        if (options.failReferences) throw new Error(`references failed (${label})`);
        return [{ agentHandle: 'agent-1', activityAgentRef: 'activity-agent-1' }];
      },
    },
    activity: {
      async list() {
        calls.list += 1;
        return { records: [record], nextPageToken: null, baselineChangeSeq: '1' };
      },
      async subscribe() {
        calls.subscribe += 1;
        let close;
        const closed = new Promise((resolve) => { close = resolve; });
        return {
          cancel: async () => { calls.cancelled += 1; close(); },
          async *[Symbol.asyncIterator]() { await closed; },
        };
      },
      async open() {
        calls.open += 1;
        return { outcome: 'opened' };
      },
    },
  };
  return { client, calls, record };
}

test('ZhiyuAgentActivityReferences stops calling dead clients offline and rebinds to the new live client after reconnect and retry', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://zhiyu.nimi.test/',
    pretendToBeVisual: true,
  });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { ZhiyuRuntimeClientContext, ZhiyuTransportConnectedContext } = await import('../src/production/transport-context.ts');
  const { ZhiyuAgentActivityReferences } = await import('../src/shell/agent-chat/ZhiyuAgentActivityReferences.tsx');

  const container = dom.window.document.getElementById('root');
  const root = createRoot(container);
  const settle = async (predicate) => {
    for (let i = 0; i < 60 && !predicate(); i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.ok(predicate(), 'expected activity references UI did not settle');
  };
  const render = (connected, client = null) => act(async () => {
    root.render(
      React.createElement(
        ZhiyuRuntimeClientContext.Provider,
        { value: client },
        React.createElement(
          ZhiyuTransportConnectedContext.Provider,
          { value: connected },
          React.createElement(ZhiyuAgentActivityReferences, { agentHandle: 'agent-1' }),
        ),
      ),
    );
  });

  const conn1 = createActivityClient('client-1');
  const conn2 = createActivityClient('client-2');
  const conn4Recover = createActivityClient('client-4-recover');

  try {
    // 1. Initial connection binds to scoped client-1 without global runtime state.
    await render(true, conn1.client);
    await settle(() => container.textContent.includes('来自 client-1 的应用消息'));
    assert.equal(conn1.calls.listReferences, 1);
    assert.equal(conn1.calls.list, 1);
    assert.equal(conn1.calls.subscribe, 1);

    // 2. Transient disconnect closes client-1's subscription and fires zero calls while offline.
    await render(false, null);
    await settle(() => conn1.calls.cancelled >= 1 && !container.querySelector('[data-nimi-app-activity-references]'));
    assert.equal(conn1.calls.listReferences, 1);
    assert.equal(conn1.calls.list, 1);
    assert.equal(conn1.calls.subscribe, 1);

    // 3. Reconnect with client-2 rebinds reads and subscriptions to client-2 without touching dead client-1.
    await render(true, conn2.client);
    await settle(() => container.textContent.includes('来自 client-2 的应用消息'));
    assert.equal(conn1.calls.listReferences, 1, 'dead client-1 must never be called after reconnect');
    assert.equal(conn1.calls.list, 1, 'dead client-1 must never be listed after reconnect');
    assert.equal(conn2.calls.listReferences, 1);
    assert.equal(conn2.calls.list, 1);
    assert.equal(conn2.calls.subscribe, 1);

    // 4. Manual Retry recovers on the active client, and replacing the scoped client rebinds automatically.
    const failState = { failReferences: true };
    const conn3Retryable = createActivityClient('client-3-retry', failState);
    await render(true, conn3Retryable.client);
    await settle(() => container.textContent.includes('应用消息暂时不可用'));
    assert.equal(conn3Retryable.calls.listReferences, 1);

    failState.failReferences = false;
    const retryButton = [...container.querySelectorAll('button')].find((button) => button.textContent === '重试');
    assert.ok(retryButton, 'expected retry button when activity read fails');
    await act(async () => retryButton.click());
    await settle(() => container.textContent.includes('来自 client-3-retry 的应用消息'));
    assert.equal(conn3Retryable.calls.listReferences, 2);

    await render(true, conn4Recover.client);
    await settle(() => container.textContent.includes('来自 client-4-recover 的应用消息'));
    assert.equal(conn4Recover.calls.listReferences, 1);
    assert.equal(conn4Recover.calls.list, 1);
    assert.equal(conn4Recover.calls.subscribe, 1);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('useZhiyuConversationReadReceipts stays idle on transient Web disconnect without falling back to native Electron client', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://zhiyu.nimi.test/',
    pretendToBeVisual: true,
  });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { ZhiyuRuntimeClientContext, ZhiyuTransportConnectedContext } = await import('../src/production/transport-context.ts');
  const { useZhiyuConversationReadReceipts } = await import('../src/shell/agent-chat/ZhiyuConversationReadReceipts.tsx');
  const { isZhiyuRemoteCarrier } = await import('../src/shell/auth/runtime-platform.ts');

  assert.equal(isZhiyuRemoteCarrier(), false, 'production Web no longer sets module-global remoteCarrier');

  let observedCount = 0;
  function ReadReceiptsProbe({ agentHandle }) {
    const receipts = useZhiyuConversationReadReceipts('scope-1', agentHandle);
    observedCount = receipts.replies.size;
    return React.createElement('div', { 'data-receipts': String(receipts.replies.size) });
  }

  const container = dom.window.document.getElementById('root');
  const root = createRoot(container);
  const render = (connected, client = null) => act(async () => {
    root.render(
      React.createElement(
        ZhiyuRuntimeClientContext.Provider,
        { value: client },
        React.createElement(
          ZhiyuTransportConnectedContext.Provider,
          { value: connected },
          React.createElement(ReadReceiptsProbe, { agentHandle: 'agent-1' }),
        ),
      ),
    );
  });

  const conn1 = createActivityClient('rr-client-1');
  const conn2 = createActivityClient('rr-client-2');
  const unhandled = [];
  const onRejection = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onRejection);

  try {
    await render(true, conn1.client);
    for (let i = 0; i < 40 && conn1.calls.subscribe < 1; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.equal(conn1.calls.listReferences, 1);
    assert.equal(conn1.calls.subscribe, 1);

    // Transient Web disconnect: client becomes null and transportConnected becomes false.
    // Must cancel conn1 subscription cleanly without invoking getZhiyuNativeAppClient().
    await render(false, null);
    for (let i = 0; i < 40 && conn1.calls.cancelled < 1; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.equal(conn1.calls.cancelled, 1);
    assert.equal(conn1.calls.listReferences, 1);
    assert.equal(observedCount, 0);

    // Even if rendered disconnected-without-Electron when transportConnected is true, stays idle without native fallback.
    await render(true, null);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(unhandled.length, 0);

    // Reconnect rebinds cleanly to conn2.
    await render(true, conn2.client);
    for (let i = 0; i < 40 && conn2.calls.subscribe < 1; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.equal(conn2.calls.listReferences, 1);
    assert.equal(conn2.calls.subscribe, 1);
    assert.equal(unhandled.length, 0);
  } finally {
    process.off('unhandledRejection', onRejection);
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
