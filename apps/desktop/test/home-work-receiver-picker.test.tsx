import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouteAndSubmitOutcome } from '@nimiplatform/sdk/runtime/generated';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import type { LocalAgentListItem } from '../src/shell/renderer/features/agents/local-agent-list-model.js';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';

test('Home keeps receiver errors and pending task shortcuts separate from receiver selection', async (t) => {
  const { dom, cleanup } = installDomGlobals();
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const { createRoot } = await import('react-dom/client');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { HomeOmniComposer } = await import('../src/shell/renderer/features/home/home-omni-composer.js');
  const { HomeWorkReceiverPicker } = await import('../src/shell/renderer/features/home/home-work-receiver-picker.js');
  await initI18n();
  await changeLocale('en');

  const receiver = { appId: 'example.pc', activitySourceRef: 'src-pc', displayName: 'Writer', launchSelector: Uint8Array.of(7) };
  let failRefresh = false;
  const sessions = {
    getPcWorkHandoffReceiver: async () => {
      if (failRefresh) throw new Error('Unable to read receivers');
      return { candidates: [receiver], selected: receiver };
    },
    setPcWorkHandoffReceiver: t.mock.fn(async ({ launchSelector }: { launchSelector: Uint8Array }) =>
      ({ selected: launchSelector.length ? receiver : undefined })),
    routeAndSubmitInput: t.mock.fn(async () => ({
      outcome: RouteAndSubmitOutcome.AMBIGUOUS_CANDIDATES,
      candidates: [{ workSessionRef: 'session-1', title: 'Review' }],
    })),
  };
  const bindings = { app: { commands: {} }, sdk: { accountProduct: () => ({ sessions }) } } as unknown as DesktopCanonicalRendererBindings;
  const client = new QueryClient();
  const root = createRoot(document.getElementById('root')!);
  const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <DesktopRendererBindingProvider bindings={bindings}>
          <HomeOmniComposer accountKey="account" recentSessions={[]}
            partners={[{ localAgentRef: 'partner', displayName: 'Partner' } as LocalAgentListItem]}
            onOpenWorkReceiver={() => {}} onOpenModelSwitch={() => {}} onOpenHumanChatDraft={() => {}} onOpenPartnerZhiyu={() => {}} />
          <HomeWorkReceiverPicker accountKey="account" entries={[]} />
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
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Continue');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="home-quick-start-submit"]')!.click());
    const strip = '[data-testid="home-omni-disambiguation-strip"]';
    assert.ok(document.querySelector(strip));
    await act(async () => trigger.click());
    const list = () => document.getElementById(trigger.getAttribute('aria-controls')!)!;
    const selected = list().querySelector<HTMLElement>('[role="option"][data-state="checked"]')!;
    assert.equal(selected.textContent, 'Writer');
    await act(async () => { selected.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '1', bubbles: true })); });
    assert.equal(sessions.routeAndSubmitInput.mock.callCount(), 1);
    assert.ok(document.querySelector(strip));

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
  } finally {
    await act(async () => root.unmount());
    client.clear();
    cleanup();
  }
});
