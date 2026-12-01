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
  const { setZhiyuRemoteRuntime } = await import('../src/shell/auth/runtime-platform.ts');
  const { ZhiyuTransportConnectedContext } = await import('../src/production/transport-context.ts');
  const { ZhiyuAgentActivityReferences } = await import('../src/shell/agent-chat/ZhiyuAgentActivityReferences.tsx');

  const container = dom.window.document.getElementById('root');
  const root = createRoot(container);
  const settle = async (predicate) => {
    for (let i = 0; i < 60 && !predicate(); i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.ok(predicate(), 'expected activity references UI did not settle');
  };
  const render = (connected) => act(async () => {
    root.render(
      React.createElement(
        ZhiyuTransportConnectedContext.Provider,
        { value: connected },
        React.createElement(ZhiyuAgentActivityReferences, { agentHandle: 'agent-1' }),
      ),
    );
  });

  const conn1 = createActivityClient('client-1');
  const abort1 = new AbortController();
  const conn2 = createActivityClient('client-2');
  const abort2 = new AbortController();
  const conn3Fail = createActivityClient('client-3-fail', { failReferences: true });
  const abort3Fail = new AbortController();
  const conn4Recover = createActivityClient('client-4-recover');
  const abort4Recover = new AbortController();

  try {
    // 1. Initial connection binds to client-1 and renders its activity record.
    setZhiyuRemoteRuntime({ client: conn1.client, signal: abort1.signal, viewKey: 'v1', user: null });
    await render(true);
    await settle(() => container.textContent.includes('来自 client-1 的应用消息'));
    assert.equal(conn1.calls.listReferences, 1);
    assert.equal(conn1.calls.list, 1);
    assert.equal(conn1.calls.subscribe, 1);

    // 2. Transient disconnect closes client-1's subscription and fires zero calls while offline.
    abort1.abort();
    setZhiyuRemoteRuntime(null);
    await render(false);
    await settle(() => conn1.calls.cancelled >= 1 && !container.querySelector('[data-nimi-app-activity-references]'));
    assert.equal(conn1.calls.listReferences, 1);
    assert.equal(conn1.calls.list, 1);
    assert.equal(conn1.calls.subscribe, 1);

    // 3. Reconnect with client-2 rebinds reads and subscriptions to client-2 without touching dead client-1.
    setZhiyuRemoteRuntime({ client: conn2.client, signal: abort2.signal, viewKey: 'v2', user: null });
    await render(true);
    await settle(() => container.textContent.includes('来自 client-2 的应用消息'));
    assert.equal(conn1.calls.listReferences, 1, 'dead client-1 must never be called after reconnect');
    assert.equal(conn1.calls.list, 1, 'dead client-1 must never be listed after reconnect');
    assert.equal(conn2.calls.listReferences, 1);
    assert.equal(conn2.calls.list, 1);
    assert.equal(conn2.calls.subscribe, 1);

    // 4. Manual Retry dynamically resolves the latest live client even without toggling connected.
    abort2.abort();
    setZhiyuRemoteRuntime({ client: conn3Fail.client, signal: abort3Fail.signal, viewKey: 'v3', user: null });
    await render(true);
    await settle(() => container.textContent.includes('应用消息暂时不可用'));
    assert.equal(conn3Fail.calls.listReferences, 1);

    abort3Fail.abort();
    setZhiyuRemoteRuntime({ client: conn4Recover.client, signal: abort4Recover.signal, viewKey: 'v4', user: null });
    const retryButton = [...container.querySelectorAll('button')].find((button) => button.textContent === '重试');
    assert.ok(retryButton, 'expected retry button when activity read fails');
    await act(async () => retryButton.click());
    await settle(() => container.textContent.includes('来自 client-4-recover 的应用消息'));
    assert.equal(conn4Recover.calls.listReferences, 1);
    assert.equal(conn4Recover.calls.list, 1);
    assert.equal(conn4Recover.calls.subscribe, 1);
  } finally {
    setZhiyuRemoteRuntime(null);
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
