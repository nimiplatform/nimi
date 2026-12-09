import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { RouteAndSubmitOutcome, type WorkSessionRecord, type RouteAndSubmitInputRequest } from '@nimiplatform/sdk/runtime/generated';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';

test('Home consumes accepted and queued App submissions once and keeps an unconfirmed draft', async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const globals = { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    React, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const { createRoot } = await import('react-dom/client');
  const { nimiToast } = await import('@nimiplatform/kit/ui');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { HomeOmniComposer } = await import('../src/shell/renderer/features/home/home-omni-composer.js');
  await initI18n();
  await changeLocale('en');
  const toasts = t.mock.method(nimiToast, 'show', () => 'toast');
  const openHarness = t.mock.fn();
  const session = { workSessionRef: 'ws-review', agentBinding: 'partner',
    title: 'Review', sessionKind: 'app_work', ownerBodyKind: 'app.review.tasks' } as WorkSessionRecord;
  const recentSessions = [session];
  let outcome = RouteAndSubmitOutcome.ACCEPTED;
  let loseReply = false;
  const calls: RouteAndSubmitInputRequest[] = [];
  const sessions = {
    listSessions: async () => ({ items: recentSessions }),
    async routeAndSubmitInput(request: RouteAndSubmitInputRequest) {
      calls.push(request);
      if (loseReply) throw new Error("response unavailable");
      return { outcome, sessionKind: session.sessionKind, ownerBodyKind: session.ownerBodyKind,
        resolvedWorkSessionRef: session.workSessionRef };
    },
  };
  const bindings = { app: { commands: {} }, sdk: { accountProduct: () => ({ sessions }) } } as unknown as DesktopCanonicalRendererBindings;
  const doc = dom.window.document;
  const root = createRoot(doc.getElementById('root')!);
  try {
    await act(async () => root.render(<DesktopRendererBindingProvider bindings={bindings}>
      <HomeOmniComposer accountKey="account" partners={[]} recentSessions={recentSessions}
        onOpenWorkReceiver={openHarness} onOpenModelSwitch={() => {}} onOpenHumanChatDraft={() => {}} onOpenPartnerZhiyu={() => {}} />
    </DesktopRendererBindingProvider>));
    const input = doc.querySelector('textarea')!;
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    };
    await type('#Review');
    const option = doc.querySelector('[role="option"]')!;
    assert.match(option.textContent ?? '', /Review/);
    await act(async () => { option.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
    const submit = doc.querySelector<HTMLButtonElement>('[data-testid="home-quick-start-submit"]')!;
    for (const expected of [RouteAndSubmitOutcome.ACCEPTED, RouteAndSubmitOutcome.DEFERRED_BODY_OFFLINE, RouteAndSubmitOutcome.UNSPECIFIED]) {
      outcome = expected;
      const before = calls.length;
      await type('Review the draft');
      await act(async () => submit.click());
      assert.equal(calls.length, before + 1);
      assert.equal(calls[before]?.explicitWorkSessionRef, session.workSessionRef);
      const confirmed = outcome !== RouteAndSubmitOutcome.UNSPECIFIED;
      assert.equal(input.value, confirmed ? '' : 'Review the draft');
      assert.equal(Boolean(doc.querySelector('[role="alert"]')), !confirmed);
      if (confirmed) {
        assert.equal(submit.disabled, true);
        await act(async () => { input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
        assert.equal(calls.length, before + 1);
      }
    }
    assert.equal(openHarness.mock.callCount(), 0);
    assert.deepEqual(toasts.mock.calls.map(call => call.arguments[0].message), [
      'Task sent to the app handling this session.',
      'Task queued. It will be delivered when the app comes online.',
    ]);
    const unconfirmed = calls.at(-1)!;
    outcome = RouteAndSubmitOutcome.ACCEPTED;
    await act(async () => submit.click());
    assert.equal(calls.at(-1)?.requestId, unconfirmed.requestId);
    assert.equal(input.value, '');
    await type('Try the same operation twice');
    outcome = RouteAndSubmitOutcome.ACCEPTED;
    loseReply = true;
    await act(async () => submit.click());
    assert.equal(input.value, 'Try the same operation twice');
    const first = calls.at(-1)!;
    loseReply = false;
    await act(async () => submit.click());
    assert.equal(calls.at(-1)?.requestId, first.requestId);
    assert.ok(first.requestId);
    assert.equal(input.value, '');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});

test('HomeOmniComposer renders uncertain-outcome retry button reusing requestId and hides retry for deterministic failures', async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key)));
  }
  const { createRoot } = await import('react-dom/client');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { HomeOmniComposer } = await import('../src/shell/renderer/features/home/home-omni-composer.js');
  await initI18n();
  await changeLocale('en');

  const session = {
    workSessionRef: 'ws-retry',
    agentBinding: 'partner',
    title: 'Retry Task',
    sessionKind: 'app_work',
    ownerBodyKind: 'app.review.tasks',
  } as WorkSessionRecord;
  const calls: RouteAndSubmitInputRequest[] = [];
  let nextError: unknown = null;
  const sessions = {
    listSessions: async () => ({ items: [session] }),
    async routeAndSubmitInput(request: RouteAndSubmitInputRequest) {
      calls.push(request);
      if (nextError) {
        const err = nextError;
        nextError = null;
        throw err;
      }
      return {
        outcome: RouteAndSubmitOutcome.ACCEPTED,
        sessionKind: session.sessionKind,
        ownerBodyKind: session.ownerBodyKind,
        resolvedWorkSessionRef: session.workSessionRef,
      };
    },
  };
  const bindings = { app: { commands: {} }, sdk: { accountProduct: () => ({ sessions }) } } as unknown as DesktopCanonicalRendererBindings;
  const doc = dom.window.document;
  const root = createRoot(doc.getElementById('root')!);
  try {
    await act(async () => root.render(
      <DesktopRendererBindingProvider bindings={bindings}>
        <HomeOmniComposer
          accountKey="account"
          partners={[]}
          recentSessions={[session]}
          onOpenWorkReceiver={() => {}}
          onOpenModelSwitch={() => {}}
          onOpenHumanChatDraft={() => {}}
          onOpenPartnerZhiyu={() => {}}
        />
      </DesktopRendererBindingProvider>,
    ));
    const input = doc.querySelector('textarea')!;
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    };
    await type('#Retry');
    const option = doc.querySelector('[role="option"]')!;
    await act(async () => { option.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true })); });
    const submit = doc.querySelector<HTMLButtonElement>('[data-testid="home-quick-start-submit"]')!;

    // 1. Uncertain cloud outcome -> shows uncertain-outcome alert + explicit retry button reusing requestId.
    await type('Send with uncertain timeout');
    nextError = {
      reasonCode: 'AI_PROVIDER_TIMEOUT',
      message: 'request timed out',
      interruption: { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' },
    };
    await act(async () => submit.click());
    const uncertainAlert = doc.querySelector('[data-testid="home-omni-error"]');
    assert.ok(uncertainAlert);
    assert.equal(uncertainAlert.getAttribute('data-outcome-uncertain'), 'true');
    assert.equal(uncertainAlert.getAttribute('data-can-manual-retry'), 'true');
    const retryBtn = doc.querySelector<HTMLButtonElement>('[data-testid="home-omni-retry"]');
    assert.ok(retryBtn, 'uncertain outcome must render an explicit retry button');
    const failedRequestId = calls.at(-1)!.requestId;
    await act(async () => retryBtn.click());
    assert.equal(calls.at(-1)!.requestId, failedRequestId, 'explicit retry reuses exact idempotent requestId');
    assert.equal(doc.querySelector('[data-testid="home-omni-error"]'), null);
    assert.equal(input.value, '');

    // 2. Deterministic non-retryable failure -> hides retry button and clears when user edits draft.
    await type('Bad deterministic payload');
    nextError = {
      reasonCode: 'AI_INPUT_INVALID',
      message: 'invalid input',
      details: { route: 'local' },
    };
    await act(async () => submit.click());
    const detAlert = doc.querySelector('[data-testid="home-omni-error"]');
    assert.ok(detAlert);
    assert.equal(detAlert.getAttribute('data-outcome-uncertain'), 'false');
    assert.equal(detAlert.getAttribute('data-can-manual-retry'), 'false');
    assert.equal(doc.querySelector('[data-testid="home-omni-retry"]'), null);

    await type('Edited payload');
    assert.equal(doc.querySelector('[data-testid="home-omni-error"]'), null);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});
