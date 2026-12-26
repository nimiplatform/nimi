import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { RouteAndSubmitOutcome } from '@nimiplatform/sdk/runtime/generated';
import { changeLocale, i18n, initI18n } from '../src/shell/renderer/i18n/index.js';
import {
  isTechnicalErrorText,
  toDesktopErrorFeedback,
  toDesktopUserFacingError,
} from '../src/shell/renderer/ui/feedback/user-facing-error.js';
import { parseBrainSessionEvent } from '../src/shell/renderer/features/home/home-omni-composer-model.js';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';

test.before(async () => {
  await initI18n();
  await changeLocale('en');
});

test('isTechnicalErrorText flags raw RPC, reasonCode, stack, and transport strings', () => {
  assert.equal(isTechnicalErrorText('rpc error: code = NotFound desc = AI_CONFIG_NOT_FOUND'), true);
  assert.equal(isTechnicalErrorText('Load failed: down (reasonCode=RUNTIME_UNAVAILABLE, traceId=t-1)'), true);
  assert.equal(isTechnicalErrorText('AI_CONFIG_NOT_FOUND'), true);
  assert.equal(isTechnicalErrorText('Could not load (SQLITE_BUSY)'), true);
  assert.equal(isTechnicalErrorText('Unable to start (AGENT_BUSY)'), true);
  assert.equal(isTechnicalErrorText('connect ECONNREFUSED 127.0.0.1:46371'), true);
  assert.equal(isTechnicalErrorText('TypeError: fetch failed'), true);
  assert.equal(isTechnicalErrorText('runtime_logout_rejected'), true);
  assert.equal(isTechnicalErrorText('请先选择一位伙伴。'), false);
  assert.equal(isTechnicalErrorText('Please choose a model first.'), false);
});

test('toDesktopUserFacingError converts raw gRPC/network failures and keeps technicalDetail separate', async () => {
  try {
    await changeLocale('zh');
    const missingConfig = toDesktopErrorFeedback(
      new Error('rpc error: code = NotFound desc = AI_CONFIG_NOT_FOUND'),
      '暂时无法完成操作。',
      i18n.t,
    );
    assert.equal(missingConfig.kind, 'error');
    assert.match(missingConfig.message, /尚未配置可用模型/u);
    assert.doesNotMatch(missingConfig.message, /rpc error|AI_CONFIG_NOT_FOUND/u);
    assert.match(missingConfig.technicalDetail ?? '', /AI_CONFIG_NOT_FOUND/u);
    const wrapped = toDesktopUserFacingError(
      { reasonCode: 'RUNTIME_CALL_FAILED', message: 'Could not run (AI_CONFIG_NOT_FOUND)' },
      '暂时无法完成操作。',
      i18n.t,
    );
    assert.equal(wrapped.message, missingConfig.message);

    const networkErr = toDesktopUserFacingError(
      new Error('dial tcp 127.0.0.1:46371: connect: ECONNREFUSED'),
      '保存失败。',
      i18n.t,
    );
    assert.match(networkErr.message, /网络连接失败/u);
    assert.doesNotMatch(networkErr.message, /ECONNREFUSED|127\.0\.0\.1/u);
    assert.match(networkErr.technicalDetail ?? '', /ECONNREFUSED/u);

    const localized = toDesktopUserFacingError(
      new Error('请先填写显示名称。'),
      '保存失败。',
      i18n.t,
      { allowLocalizedErrorMessage: true },
    );
    assert.equal(localized.message, '请先填写显示名称。');
  } finally {
    await changeLocale('en');
  }
});

test('parseBrainSessionEvent extracts both raw error text and structured reasonCode without hardcoded English fallback', () => {
  const withCode = parseBrainSessionEvent({
    workSessionRef: 'ws-1',
    seq: '3',
    eventId: 'ev-3',
    eventType: 'turn_error',
    payloadJson: JSON.stringify({
      requestId: 'req-1',
      reasonCode: 'AI_CONFIG_NOT_FOUND',
      error: 'rpc error: code = NotFound desc = AI_CONFIG_NOT_FOUND',
    }),
    createdAt: '2026-12-26T00:00:00Z',
    movedToWorkSessionRef: '',
  });
  assert.deepEqual(withCode, {
    kind: 'error',
    message: 'rpc error: code = NotFound desc = AI_CONFIG_NOT_FOUND',
    reasonCode: 'AI_CONFIG_NOT_FOUND',
    seq: 3,
  });

  const emptyPayload = parseBrainSessionEvent({
    workSessionRef: 'ws-1',
    seq: '4',
    eventId: 'ev-4',
    eventType: 'turn_error',
    payloadJson: '{}',
    createdAt: '2026-12-26T00:00:00Z',
    movedToWorkSessionRef: '',
  });
  assert.deepEqual(emptyPayload, {
    kind: 'error',
    message: '',
    seq: 4,
  });
});

test('HomeOmniComposer renders friendly Chinese prompt and configure button on light Q&A AI_CONFIG_NOT_FOUND turn_error', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    MouseEvent: dom.window.MouseEvent,
    KeyboardEvent: dom.window.KeyboardEvent,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    SVGElement: dom.window.SVGElement,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver: ResizeObserverStub,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key)));
  }
  t.after(() => dom.window.close());

  const { createRoot } = await import('react-dom/client');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { HomeOmniComposer } = await import('../src/shell/renderer/features/home/home-omni-composer.js');

  await changeLocale('zh');
  let openedModelSwitch = 0;
  const bindings = {
    app: { commands: {} },
    sdk: {
      accountProduct: () => ({
        sessions: {
          listSessions: async () => ({ items: [] }),
          routeAndSubmitInput: async () => ({
            outcome: RouteAndSubmitOutcome.ACCEPTED,
            resolvedWorkSessionRef: 'ws_inbox_qa',
            routeReason: 'l2_general_inbox_new',
            sessionKind: 'general_inbox',
            ownerBodyKind: 'brain',
            effectivePermissionMode: 'readonly',
            outboxId: '',
            candidates: [],
            deduplicated: false,
            promotedHandoffTurns: 0,
          }),
          subscribeBrainSessionEvents: async function* () {
            yield {
              workSessionRef: 'ws_inbox_qa',
              seq: '2',
              eventId: 'ev-2',
              eventType: 'turn_error',
              payloadJson: JSON.stringify({
                requestId: 'req-1',
                error: 'rpc error: code = NotFound desc = AI_CONFIG_NOT_FOUND',
              }),
              createdAt: '2026-12-26T00:00:00Z',
              movedToWorkSessionRef: '',
            };
          },
        },
      }),
    },
  } as unknown as DesktopCanonicalRendererBindings;

  const doc = dom.window.document;
  const root = createRoot(doc.getElementById('root')!);
  try {
    await act(async () => {
      root.render(
        <DesktopRendererBindingProvider bindings={bindings}>
          <HomeOmniComposer
            accountKey="acct-error-test"
            partners={[{
              localAgentRef: 'agent_wenxi',
              displayName: '闻溪',
              status: 'active',
              source: 'realm',
              sourceLabel: 'Realm',
              handle: '@wenxi',
              avatarUrl: null,
              hasWorld: false,
              worldName: null,
              capabilities: [],
            } as never]}
            partnersLoaded
            onOpenWorkReceiver={() => {}}
            onOpenModelSwitch={() => { openedModelSwitch += 1; }}
            onOpenHumanChatDraft={() => {}}
            onOpenPartnerChat={() => {}}
          />
        </DesktopRendererBindingProvider>,
      );
    });

    const input = doc.querySelector<HTMLTextAreaElement>('[data-testid="home-quick-start-input"]')!;
    const form = doc.querySelector<HTMLFormElement>('[data-testid="home-quick-start-bar"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '你在干嘛啊');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const errorNode = doc.querySelector('[data-testid="home-omni-light-qa-error"]');
    assert.ok(errorNode, 'light Q&A error banner should render');
    assert.match(errorNode.textContent ?? '', /尚未为这位伙伴配置可用模型/u);
    assert.doesNotMatch(errorNode.textContent ?? '', /rpc error|NotFound|AI_CONFIG_NOT_FOUND/iu);

    const configureBtn = doc.querySelector<HTMLButtonElement>('[data-testid="home-omni-light-qa-configure-model"]');
    assert.ok(configureBtn, 'configure model CTA should appear for AI_CONFIG_NOT_FOUND');
    assert.match(configureBtn.textContent ?? '', /去配置模型/u);
    await act(async () => {
      configureBtn.click();
    });
    assert.equal(openedModelSwitch, 1);
  } finally {
    await act(async () => root.unmount());
    await changeLocale('en');
  }
});
