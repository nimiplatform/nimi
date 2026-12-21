import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { createInstance } from 'i18next';
import type { NimiLifeSpaceSnapshot } from '@nimiplatform/sdk/app';
import { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';
import { AppStoreProvider } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { DesktopRendererBindingProvider } from '../src/shell/renderer/renderer/binding-context.js';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import {
  PartnerLifeSpacePresence,
  projectPartnerLifeSpacePresence,
} from '../src/shell/renderer/features/agents/partner-life-space-presence.js';
import { sessionFor, TEST_AGENT_HANDLE } from '../../../kit/features/agent-center/test/session-fixture.js';

const PEER_HANDLE = 'agent_peer_handle_002' as NimiLifeSpaceSnapshot['residents'][number]['agentHandle'];

function makeLifeSpaceSnapshot(overrides: Partial<NimiLifeSpaceSnapshot> = {}): NimiLifeSpaceSnapshot {
  return {
    revision: 'rev-1',
    observedAt: { seconds: String(Math.floor(Date.parse('2026-11-16T02:00:00Z') / 1000)), nanos: 0 },
    habitatActivationId: 'act-sea-1',
    contentDigest: 'digest-sea-1',
    timezone: 'Asia/Shanghai',
    publicParticipation: true,
    parameterValues: { weather: 'clear' },
    openPlaceIds: ['tea-pavilion'],
    activeEvents: [],
    relocation: null,
    occupancy: [{ placeId: 'tea-pavilion', agentHandles: [TEST_AGENT_HANDLE, PEER_HANDLE] }],
    sharedActivities: [
      {
        activityRef: 'shared-1',
        state: 'active',
        habitatActivationId: 'act-sea-1',
        habitatId: 'builtin.seaside-island',
        habitatTitle: '海风渔岛',
        placeId: 'tea-pavilion',
        placeLabel: '潮声茶棚',
        activityId: 'brew-tea',
        activityLabel: '听潮煮茶',
        initiatorHandle: TEST_AGENT_HANDLE,
        recipientHandle: PEER_HANDLE,
        windowStartsAt: { iso: '2026-11-16T01:50:00Z', epochMs: Date.parse('2026-11-16T01:50:00Z') },
        windowEndsAt: { iso: '2026-11-16T02:30:00Z', epochMs: Date.parse('2026-11-16T02:30:00Z') },
        confirmedStartAt: { iso: '2026-11-16T01:52:00Z', epochMs: Date.parse('2026-11-16T01:52:00Z') },
        settledOverlapSec: 480,
      },
    ],
    residents: [
      {
        agentHandle: TEST_AGENT_HANDLE,
        displayName: '阿青',
        solitary: false,
        current: {
          activityId: 'brew-tea',
          title: '听潮煮茶',
          habitatActivationId: 'act-sea-1',
          habitatId: 'builtin.seaside-island',
          habitatTitle: '海风渔岛',
          placeId: 'tea-pavilion',
          placeLabel: '潮声茶棚',
          startsAt: { iso: '2026-11-16T01:52:00Z', epochMs: Date.parse('2026-11-16T01:52:00Z') },
          endsAt: { iso: '2026-11-16T02:30:00Z', epochMs: Date.parse('2026-11-16T02:30:00Z') },
          interaction: false,
        },
        recent: null,
        next: null,
      },
      {
        agentHandle: PEER_HANDLE,
        displayName: '阿禾',
        solitary: false,
        current: null,
        recent: null,
        next: null,
      },
    ],
    habitat: {
      schemaVersion: 1,
      habitatId: 'builtin.seaside-island',
      title: '海风渔岛',
      summary: '海风住地',
      themeTag: 'seaside',
      personalQuarter: { name: '听涛木屋', sensoryTraits: '安静木屋' },
      parameters: [],
      places: [
        {
          id: 'tea-pavilion',
          name: '潮声茶棚',
          archetype: 'waterside',
          indoor: true,
          sensoryTraits: '茶香',
          openWhen: [],
        },
      ],
      activities: [],
      presetEvents: [],
    },
    ...overrides,
  } as NimiLifeSpaceSnapshot;
}

test('projectPartnerLifeSpacePresence projects shared, located, interacting, resting, and absent states accurately', () => {
  const sharedSnap = makeLifeSpaceSnapshot();
  assert.deepEqual(projectPartnerLifeSpacePresence(sharedSnap, TEST_AGENT_HANDLE), {
    kind: 'shared',
    habitatTitle: '海风渔岛',
    placeLabel: '潮声茶棚',
    activityLabel: '听潮煮茶',
    partnerName: '阿禾',
  });

  const locatedSnap = makeLifeSpaceSnapshot({
    sharedActivities: [],
    residents: [
      {
        ...sharedSnap.residents[0]!,
        solitary: true,
        current: {
          ...sharedSnap.residents[0]!.current!,
          placeId: 'personal-quarter',
          placeLabel: '',
          title: 'Activity',
        },
      },
    ],
  });
  assert.deepEqual(projectPartnerLifeSpacePresence(locatedSnap, TEST_AGENT_HANDLE), {
    kind: 'located',
    habitatTitle: '海风渔岛',
    placeLabel: '听涛木屋',
    activityTitle: null,
    solitary: true,
  });

  const unplaced = makeLifeSpaceSnapshot({
    sharedActivities: [],
    residents: [{
      ...sharedSnap.residents[0]!,
      current: { ...sharedSnap.residents[0]!.current!, habitatActivationId: '', placeId: '', placeLabel: '', title: 'Reading' },
    }],
  });
  const active = projectPartnerLifeSpacePresence(unplaced, TEST_AGENT_HANDLE);
  assert.equal(active?.kind, 'located');
  if (active?.kind === 'located') assert.equal(active.activityTitle, 'Reading');

  const staleActivationSnap = makeLifeSpaceSnapshot({
    sharedActivities: [],
    residents: [
      {
        ...sharedSnap.residents[0]!,
        current: {
          ...sharedSnap.residents[0]!.current!,
          habitatActivationId: 'old-activation',
        },
      },
    ],
  });
  assert.deepEqual(projectPartnerLifeSpacePresence(staleActivationSnap, TEST_AGENT_HANDLE), {
    kind: 'resting',
    habitatTitle: '海风渔岛',
    solitary: false,
  });

  assert.equal(projectPartnerLifeSpacePresence(sharedSnap, 'unknown_handle'), null);
});

test('PartnerLifeSpacePresence stays hidden when life is off and renders habitat summary when life is enabled', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const values = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    CustomEvent: dom.window.CustomEvent,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root')!);
  const store = createAppStore();
  store.getState().setAuthSession({ id: 'account-a' });
  await store.navigation.push({ id: 'contacts', contactView: 'partners', partner: { localAgentRef: 'local-agent:a' } });

  const lifeOffSession = await sessionFor({ autonomy: { revision: 'r1', enabled: false } });
  const lifeOnSession = await sessionFor({ autonomy: { revision: 'r2', enabled: true } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const i18n = createInstance();
  await i18n.init({
    lng: 'zh',
    resources: {
      zh: {
        translation: {
          runtimeConfig: {
            partners: {
              lifeSpace: {
                habitat: '当前栖居 · {{habitat}}',
                sharedWith: '在{{place}}与{{partner}}{{activity}}',
                observedAt: '观测于 {{time}}',
                staleNotice: '刷新未成功，当前显示上次记录',
                retryRefresh: '刷新',
              },
            },
          },
        },
      },
    },
    initImmediate: false,
  });

  let snapshotReads = 0;
  let failSubsequentReads = false;
  const bindings = {
    sdk: {
      appProduct: () => ({
        lifeSpace: {
          snapshot: async () => {
            snapshotReads += 1;
            if (failSubsequentReads) {
              throw new Error('runtime-temporarily-unreachable');
            }
            return makeLifeSpaceSnapshot();
          },
        },
      }),
    },
  } as unknown as DesktopCanonicalRendererBindings;

  const render = (session: typeof lifeOnSession) => root.render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <AppStoreProvider store={store}>
          <DesktopRendererBindingProvider bindings={bindings}>
            <PartnerLifeSpacePresence
              session={session}
              agentHandle={TEST_AGENT_HANDLE}
              accountId="account-a"
              scopeKey="scope-1"
            />
          </DesktopRendererBindingProvider>
        </AppStoreProvider>
      </I18nextProvider>
    </QueryClientProvider>,
  );

  try {
    await act(async () => { render(lifeOffSession); });
    assert.equal(snapshotReads, 0, 'life-disabled partner must not poll lifeSpace.snapshot');
    assert.equal(document.querySelector('[data-testid="partner-life-space-presence"]'), null);

    await act(async () => { render(lifeOnSession); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
    assert.equal(snapshotReads, 1);
    const card = document.querySelector('[data-testid="partner-life-space-presence"]');
    assert.ok(card);
    assert.match(card.textContent ?? '', /当前栖居 · 海风渔岛/);
    assert.match(card.textContent ?? '', /观测于/);
    assert.match(card.textContent ?? '', /在潮声茶棚与阿禾听潮煮茶/);

    // Failed background refetch keeps last observed state visible with an explicit stale notice + retry trigger
    failSubsequentReads = true;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['home-life-space-snapshot', 'account-a', 'scope-1'] });
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    assert.equal(snapshotReads, 2);
    assert.match(card.textContent ?? '', /刷新未成功，当前显示上次记录/);

    failSubsequentReads = false;
    const retryBtn = Array.from(card.querySelectorAll('button')).find(btn => btn.textContent === '刷新');
    assert.ok(retryBtn);
    await act(async () => {
      retryBtn.click();
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    assert.equal(snapshotReads, 3);
    assert.doesNotMatch(card.textContent ?? '', /刷新未成功，当前显示上次记录/);
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    lifeOffSession.dispose();
    lifeOnSession.dispose();
    store.navigation.dispose();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
