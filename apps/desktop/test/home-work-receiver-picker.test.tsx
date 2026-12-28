import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';

test('Home keeps receiver errors and pending task shortcuts separate from receiver selection', async (t) => {
  const { dom, cleanup } = installDomGlobals();
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const { createRoot } = await import('react-dom/client');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { HomeOmniComposer } = await import('../src/shell/renderer/features/home/home-omni-composer.js');
  const { HomeWorkReceiverPicker } = await import('../src/shell/renderer/features/home/home-work-receiver-picker.js');
  await initI18n();
  await changeLocale('en');

  const receiver = { appId: 'example.pc', activitySourceRef: 'src-pc', displayName: 'Writer', launchSelector: Uint8Array.of(7) };
  const workbench = { appId: 'nimi.harness', activitySourceRef: 'home', displayName: 'Nimi Harness', launchSelector: Uint8Array.of(2), includedWithHome: true };
  const open = t.mock.fn();
  let failRefresh = false;
  const sessions = {
    getPcWorkHandoffReceiver: async () => {
      if (failRefresh) throw new Error('Unable to read receivers');
      return { candidates: [receiver], selected: receiver };
    },
    setPcWorkHandoffReceiver: t.mock.fn(async ({ launchSelector }: { launchSelector: Uint8Array }) =>
      ({ selected: launchSelector.length ? receiver : undefined })),
  };
  const submitWork = t.mock.fn(async () => ({
    kind: 'candidates', candidates: [{ workSessionRef: 'session-1', title: 'Review', updatedAt: '2026-12-01' }],
  }));
  const store = createAppStore();
  const bindings = { app: { commands: {} }, sdk: { accountProduct: () => ({ sessions }) } } as unknown as DesktopCanonicalRendererBindings;
  const client = new QueryClient();
  const root = createRoot(document.getElementById('root')!);
  const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <DesktopRendererBindingProvider bindings={bindings}>
          <AppStoreProvider store={store}>
            <HomeOmniComposer accountKey="account" work={null} cloudRouteStatus="local"
              ownerUserId="owner"
              onPartnerEstablished={() => {}}
              partnerClient={{ personal: { submitWork, selectedReceiver: async () => receiver, inbox: async () => null, inventory: async () => ({
                pinnedAgentBinding: 'binding',
                partners: [{ agentBinding: 'binding', agentHandle: 'partner', displayName: 'Partner', lifecycleStatus: 'active', avatarUrl: null }],
              }) }, agents: {} } as never}
              onOpenWorkReceiver={() => {}} onOpenModelSwitch={() => {}} onOpenHumanChatDraft={() => {}} onOpenPartnerChat={() => {}} />
          </AppStoreProvider>
          <HomeWorkReceiverPicker accountKey="account" entries={[]} onOpen={open} />
        </DesktopRendererBindingProvider>
      </QueryClientProvider>,
    ));
    await flush();
    const picker = () => document.querySelector<HTMLButtonElement>('button[role="combobox"]');
    assert.equal(picker()?.textContent, 'Writer');
    failRefresh = true;
    await act(async () => { await client.invalidateQueries({ queryKey: ['home-pc-work-receiver'] }); });
    await flush();
    const alert = document.querySelector('[role="alert"]');
    assert.ok(alert?.textContent?.includes('task receiver'));
    assert.ok(!picker() || picker()?.disabled, 'a failed refresh must not offer an error message as a selectable action');
    failRefresh = false;
    const retry = alert.querySelector('button');
    assert.ok(retry);
    await act(async () => retry.click());
    await flush();
    assert.equal(sessions.setPcWorkHandoffReceiver.mock.callCount(), 0);
    const trigger = picker()!;
    assert.equal(trigger.labels?.[0]?.textContent, 'Receive new PC tasks in');
    assert.equal(trigger.textContent, 'Writer');

    const input = document.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '~Partner');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="home-omni-partner-mode-toggle"]')!.click());
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Continue');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="home-quick-start-submit"]')!.click());
    assert.equal(submitWork.mock.callCount(), 0);
    const review = () => document.querySelector('section[aria-label="Review task"]');
    for (let i = 0; !review() && i < 40; i++) await flush();
    const approve = [...review()!.querySelectorAll('button')].find(node => node.textContent === 'Confirm task')!;
    await act(async () => approve.click());
    assert.match(review()!.textContent!, /Review/);
    await act(async () => trigger.click());
    const list = () => document.getElementById(trigger.getAttribute('aria-controls')!)!;
    const selected = list().querySelector<HTMLElement>('[role="option"][data-state="checked"]')!;
    assert.equal(selected.textContent, 'Writer');
    await act(async () => { selected.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '1', bubbles: true })); });
    assert.equal(submitWork.mock.callCount(), 1);
    assert.match(review()!.textContent!, /Review/);

    const choose = async (label: string, expected = label) => {
      const option = [...list().querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent === label);
      assert.ok(option);
      await act(async () => option.click());
      await flush();
      assert.equal(trigger.textContent, expected);
    };
    await choose('Clear selection', 'Choose an app');
    await act(async () => trigger.click());
    await choose('Writer');
    assert.deepEqual(sessions.setPcWorkHandoffReceiver.mock.calls.map(call => call.arguments[0].launchSelector),
      [new Uint8Array(), receiver.launchSelector]);
    await act(async () => {
      client.setQueriesData({ queryKey: ['home-pc-work-receiver'] }, { candidates: [workbench], selected: workbench });
    });
    await flush();
    assert.equal(picker(), null);
    const launch = [...document.querySelectorAll('button')].find(button => button.textContent === 'Open workbench')!;
    await act(async () => launch.click());
    assert.deepEqual(open.mock.calls[0].arguments, [workbench]);
    assert.equal(sessions.setPcWorkHandoffReceiver.mock.callCount(), 2);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    cleanup();
  }
});
