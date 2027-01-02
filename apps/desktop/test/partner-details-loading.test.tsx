import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import type { CharacterSourceRefV3 } from '../src/shell/renderer/features/realm-source/realm-source-identity.js';
import type { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';

const worldSourceRef: CharacterSourceRefV3 = {
  kind: 'worldCharacter',
  id: 'char-gan',
  worldId: 'world-market',
  worldEntityRef: { kind: 'worldEntity', worldId: 'world-market', entityId: 'entity-gan' },
  sourceHash: 'a'.repeat(64),
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function partnerAgentRecord(withSource = true) {
  return {
    localAgentRef: 'local-agent:gan',
    ownerUserId: 'account-a',
    runtimeSourceRef: 'source-gan',
    displayName: '甘老杓',
    lifecycleStatus: AgentLifecycleStatus.ACTIVE,
    createdAt: { seconds: BigInt(1795168441), nanos: 0 },
    ...(withSource ? {
      sourceContextStatus: {
        schemaVersion: 2,
        ready: false,
        state: 2,
        reasonCode: 3,
        localAgentRef: 'local-agent:gan',
        sourceSchemaVersion: 'realm.world-character-core/v1',
        sourceRef: {
          worldCharacter: {
            kind: 1,
            id: worldSourceRef.id,
            worldId: worldSourceRef.worldId,
            sourceHash: worldSourceRef.sourceHash,
            worldEntityRef: { kind: 1, worldId: worldSourceRef.worldId, entityId: worldSourceRef.worldEntityRef.entityId },
          },
        },
      },
    } : {}),
  };
}

async function withDomHarness(run: (ctx: {
  document: Document;
  store: ReturnType<typeof createAppStore>;
  mount: (
    client: QueryClient,
    bindings: DesktopCanonicalRendererBindings,
    destination?: { id: 'contacts'; contactView: 'partners'; partner: { localAgentRef: string; settingsSection?: 'overview' } },
  ) => Promise<void>;
}) => Promise<void>) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    PointerEvent: dom.window.MouseEvent,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    ResizeObserver: class ResizeObserver { observe() {} unobserve() {} disconnect() {} },
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of Object.getOwnPropertyNames(dom.window)) {
    if (/^(?:HTML|SVG)\w*Element$|Event$/u.test(name) && !(name in globals)) {
      globals[name] = (dom.window as unknown as Record<string, unknown>)[name];
    }
  }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { changeLocale, initI18n, i18n } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n();
  await changeLocale('zh');
  const { createRoot } = await import('react-dom/client');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { PartnerDetails } = await import('../src/shell/renderer/features/agents/partner-details.js');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore();
  store.getState().setAuthSession({ id: 'account-a' });
  const clients: QueryClient[] = [];
  try {
    await run({
      document: dom.window.document,
      store,
      mount: async (client, bindings, destination) => {
        clients.push(client);
        await store.navigation.push(destination ?? {
          id: 'contacts',
          contactView: 'partners',
          partner: { localAgentRef: 'local-agent:gan' },
        });
        await act(async () => {
          root.render(
            <I18nextProvider i18n={i18n}>
              <QueryClientProvider client={client}>
                <AppStoreProvider store={store}>
                  <DesktopRendererBindingProvider bindings={bindings}>
                    <PartnerDetails localAgentRef="local-agent:gan" accountId="account-a" scopeKey="realm:1" />
                  </DesktopRendererBindingProvider>
                </AppStoreProvider>
              </QueryClientProvider>
            </I18nextProvider>,
          );
        });
      },
    });
  } finally {
    await act(async () => root.unmount());
    for (const client of clients) client.clear();
    store.navigation.dispose();
    await new Promise(resolve => setTimeout(resolve, 25));
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

function makeBindings({
  getAgent,
  terminateAgent,
  getWorldCharacter,
  getWorldEntity,
}: {
  getAgent: () => Promise<{ agent: ReturnType<typeof partnerAgentRecord> }>;
  terminateAgent?: (request: { agentId: string }) => Promise<{ ack?: { ok: boolean } }>;
  getWorldCharacter?: () => Promise<unknown>;
  getWorldEntity?: () => Promise<unknown>;
}) {
  return {
    sdk: {
      appId: () => 'nimi.desktop',
      withRuntimeProtectedScopes: async (_scopes: unknown, call: (options: object) => unknown) => call({}),
      accountProduct: () => ({ agents: { getAgent, terminateAgent } }),
      resolveDesktopAgentReference: async () => ({
        reference: { agentHandle: 'agent_gan', displayName: '甘老杓', avatarUrl: 'https://cdn.example.test/gan.png' },
      }),
      appProduct: () => ({
        agentConfigure: {
          presentation: {
            snapshot: async () => ({
              profile: null,
              previousProfile: null,
              defaultVoiceReference: '',
              avatarAutoplay: false,
              presentationRevision: '0',
              resourcePackSelection: null,
            }),
          },
        },
        agent: {
          getAutonomy: async () => ({ enabled: false, freeContactEnabled: false }),
          getMemory: async () => ({ enabled: true, state: 'empty' }),
          getAppearance: async () => ({ status: 'unconfigured' }),
        },
      }),
      realm: () => ({
        worldCore: {
          worldCoreControllerGetWorldCharacter: getWorldCharacter ?? (async () => { throw new Error('world character fetch failed'); }),
          worldCoreControllerGetWorldEntity: getWorldEntity ?? (async () => { throw new Error('entity fetch failed'); }),
          worldCoreControllerListWorldRelationships: async () => [],
          worldCoreControllerGetRelationshipTargets: async () => [],
        },
        worldPublic: {
          worldPublicControllerGetCharacterSource: async () => { throw new Error('source fetch failed'); },
          worldPublicControllerGetWorldCatalogByIds: async () => [],
        },
      }),
    },
    app: {
      commands: {
        runtimeConfigNavigation: { openSetupTask: () => {}, openPage: () => {} },
      },
    },
  } as unknown as DesktopCanonicalRendererBindings;
}

async function waitForDetail(document: Document, selector: string) {
  // Each dependent query can schedule its own notification after React commits the previous one.
  const deadline = performance.now() + 3000;
  while (!document.querySelector(selector) && performance.now() < deadline) {
    await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); });
  }
  assert.ok(document.querySelector(selector), `expected partner detail ${selector}`);
}

test('the owner record is loaded independently of Realm and cannot be replaced by a catalog response', async () => {
  await withDomHarness(async ({ document, mount }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let requests = 0;
    const pending = deferred<{ agent: ReturnType<typeof partnerAgentRecord> }>();
    await mount(client, makeBindings({ getAgent: () => pending.promise, getWorldCharacter: async () => { requests++; } }));
    assert.equal(document.querySelector('[data-testid="partner-fallback-header"]'), null);
    await act(async () => { pending.resolve({ agent: partnerAgentRecord(true) }); });
    await waitForDetail(document, '[data-testid="partner-fallback-header"]');
    assert.equal(requests, 0);
    assert.ok(document.body.textContent?.includes('甘老杓'));
  });
});

test('PartnerDetails shows one creation time without a fetch warning for a partner with no source', async () => {
  await withDomHarness(async ({ document, mount }) => {
    const noSourceClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    await mount(noSourceClient, makeBindings({
      getAgent: async () => ({ agent: partnerAgentRecord(false) }),
    }));
    await waitForDetail(document, '[data-testid="partner-fallback-header"]');
    assert.equal(document.querySelector('[data-testid="partner-character-profile-loading"]'), null);
    assert.ok(document.body.textContent?.includes('来源资料暂不可用'));
    assert.equal([...document.querySelectorAll('button')].some(item => item.textContent?.includes('重试')), false);
    assert.equal((document.body.textContent?.match(/创建于/g) ?? []).length, 1);
  });
});

test('PartnerDetails places manage partner and desktop avatar actions inside the overflow menu', async () => {
  await withDomHarness(async ({ document, store, mount }) => {
    store.getState().applyRuntimeAccountProjection({
      status: 'authenticated',
      user: { id: 'account-a', realmEnvironmentId: 'realm:1' },
      sequence: '1',
      reasonCode: '',
      accountReasonCode: '',
      deletedOwner: null,
      authorizationRevision: 'rev-1',
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const bindings = makeBindings({ getAgent: async () => ({ agent: partnerAgentRecord(true) }) });

    await mount(client, bindings);
    await waitForDetail(document, 'button[aria-label="更多伙伴操作"]');

    // Top bar shows only the primary conversation button and the overflow trigger, not standalone manage/avatar buttons.
    const visibleButtons = [...document.querySelectorAll('button')].map(button => button.textContent?.trim() ?? '');
    assert.ok(visibleButtons.some(text => text.includes('打开会话')));
    assert.equal(visibleButtons.some(text => text.includes('管理伙伴')), false, 'manage button should be inside the overflow menu');
    assert.equal(visibleButtons.some(text => text.includes('设置桌面形象')), false, 'avatar button should be inside the overflow menu');

    const moreTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="更多伙伴操作"]');
    assert.ok(moreTrigger, 'overflow menu trigger should exist');
    await act(async () => { moreTrigger.click(); });

    const menuItems = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const manageItem = menuItems.find(item => item.textContent?.includes('管理伙伴'));
    const avatarItem = menuItems.find(item => item.textContent?.includes('设置桌面形象'));
    assert.ok(manageItem, 'overflow menu should contain 管理伙伴');
    assert.ok(avatarItem, 'overflow menu should contain 设置桌面形象');
    assert.equal(menuItems.at(-1)?.textContent, '移除伙伴');
    assert.equal(manageItem.disabled, false);
    assert.equal(avatarItem.disabled, false);

    await act(async () => { avatarItem.click(); });
    assert.equal(store.navigation.getSnapshot().current.destination.partner?.settingsSection, 'appearance');

    // Re-open menu and verify 管理伙伴 routes to overview.
    await act(async () => {
      await store.navigation.push({ id: 'contacts', contactView: 'partners', partner: { localAgentRef: 'local-agent:gan' } });
    });
    const moreTriggerAgain = document.querySelector<HTMLButtonElement>('button[aria-label="更多伙伴操作"]');
    assert.ok(moreTriggerAgain);
    await act(async () => { moreTriggerAgain.click(); });
    const manageItemAgain = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent?.includes('管理伙伴'));
    assert.ok(manageItemAgain);
    await act(async () => { manageItemAgain.click(); });
    assert.equal(store.navigation.getSnapshot().current.destination.partner?.settingsSection, 'overview');
  });
});

async function openRemoval(document: Document) {
  const more = document.querySelector<HTMLButtonElement>('button[aria-label="更多伙伴操作"]')!;
  await act(async () => { more.click(); });
  const remove = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].at(-1);
  assert.equal(remove?.textContent, '移除伙伴');
  await act(async () => { remove!.click(); });
  await waitForDetail(document, '[role="dialog"][aria-modal="true"]');
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!;
  const button = (text: string) => [...dialog.querySelectorAll('button')].find(item => item.textContent === text)!;
  return { dialog, cancel: button('取消'), confirm: button('确认移除') };
}

test('partner removal is explicit, cancellable and waits for the exact partner acknowledgement', async () => {
  await withDomHarness(async ({ document, store, mount }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const inventory = ['home-partners', 'account-a', 'realm', '1'];
    client.setQueryData(inventory, { pages: [], pageParams: [] });
    const pending = deferred<{ ack: { ok: boolean } }>();
    const calls: string[] = [];
    await mount(client, makeBindings({
      getAgent: async () => ({ agent: partnerAgentRecord(false) }),
      terminateAgent: request => { calls.push(request.agentId); return pending.promise; },
    }));
    await waitForDetail(document, 'button[aria-label="更多伙伴操作"]');
    const { dialog, cancel } = await openRemoval(document);
    for (const text of ['甘老杓', '无法撤销', '这台设备', '聊天记录', '记忆', '专属设置', '定时任务', '原始角色', '其他伙伴']) {
      assert.ok(dialog.textContent?.includes(text), text);
    }
    await act(async () => { cancel.click(); });
    assert.equal(calls.length, 0);
    assert.equal(store.navigation.getSnapshot().current.destination.partner?.localAgentRef, 'local-agent:gan');
    const retry = await openRemoval(document);
    await act(async () => { retry.confirm.click(); retry.confirm.click(); });
    assert.deepEqual(calls, ['local-agent:gan']);
    assert.equal(retry.cancel.disabled, true);
    assert.equal(client.getQueryState(inventory)?.isInvalidated, false);
    await act(async () => { pending.resolve({ ack: { ok: true } }); });
    assert.equal(client.getQueryState(inventory)?.isInvalidated, true);
    const destination = store.navigation.getSnapshot().current.destination;
    assert.equal(destination.contactView, 'partners');
    assert.equal(destination.partner, undefined);
  });
});

test('failed and unacknowledged removals leave the selected partner in place and allow retry', async () => {
  await withDomHarness(async ({ document, store, mount }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const inventory = ['home-partners', 'account-a', 'realm'];
    let calls = 0;
    await mount(client, makeBindings({
      getAgent: async () => ({ agent: partnerAgentRecord(false) }),
      terminateAgent: async () => {
        if (++calls === 1) return {};
        if (calls === 3) throw Object.assign(new Error(), { reasonCode: 'AI_LOCAL_SERVICE_UNAVAILABLE' });
        throw new Error('transport disconnected');
      },
    }));
    await waitForDetail(document, 'button[aria-label="更多伙伴操作"]');
    const { dialog, confirm } = await openRemoval(document);
    for (let attempt = 1; attempt <= 3; attempt++) {
      client.setQueryData(inventory, { pages: [], pageParams: [] });
      await act(async () => { confirm.click(); });
      assert.equal(calls, attempt);
      assert.equal(client.getQueryState(inventory)?.isInvalidated, true);
      assert.match(dialog.textContent!, attempt === 3 ? /记忆服务不可用/ : /无法确认移除结果/);
      assert.equal(confirm.disabled, false);
      assert.equal(store.navigation.getSnapshot().current.destination.partner?.localAgentRef, 'local-agent:gan');
    }
  });
});

test('late removal acknowledgement does not redirect a later selection', async () => {
  await withDomHarness(async ({ document, store, mount }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const pending = deferred<{ ack: { ok: boolean } }>();
    await mount(client, makeBindings({
      getAgent: async () => ({ agent: partnerAgentRecord(false) }),
      terminateAgent: () => pending.promise,
    }));
    await waitForDetail(document, 'button[aria-label="更多伙伴操作"]');
    const { confirm } = await openRemoval(document);
    await act(async () => { confirm.click(); });
    await act(async () => {
      await store.navigation.push({ id: 'contacts', contactView: 'partners', partner: { localAgentRef: 'local-agent:other' } });
      pending.resolve({ ack: { ok: true } });
    });
    assert.equal(store.navigation.getSnapshot().current.destination.partner?.localAgentRef, 'local-agent:other');
  });
});

for (const state of ['worldCharacter', 'personaCharacter'] as const) {
  test(`PartnerDetails uses only local media, world and relationships for ${state}`, async () => {
    await withDomHarness(async ({ document, mount }) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
      const local = {
        localAgentRef: 'local-agent:gan', runtimeSourceRef: 'source-gan', displayName: '甘老杓',
        lifecycle: AgentLifecycleStatus.ACTIVE,
        sourceRef: state === 'worldCharacter' ? worldSourceRef : { kind: state, worldId: 'world-market', ownerAccountId: 'author', id: 'persona-gan', sourceHash: 'b'.repeat(64) },
        sourceReady: true, createdAt: null,
        capturedProfile: {
          worldName: '故乡', summary: '旧桥边的手艺人', narrative: '桥下的糖画摊还开着。',
          greeting: '给你留了条小糖鱼。', traits: [], topics: [], interactionModes: [], exchanges: [],
          meetings: [], milestones: [], drives: [], boundaries: [], avatarResourceId: 'avatar', coverResourceId: 'cover',
          media: [{ resourceId: 'avatar', kind: 'avatar', dataUrl: 'data:image/webp;base64,QUJDRA==', label: '' },
            { resourceId: 'cover', kind: 'profileCover', dataUrl: 'data:image/webp;base64,RUZHSA==', label: '' }],
          relationships: [{ id: 'at-the-bridge', targetEntityId: 'original-friend', targetKind: 'character',
            name: '苏瓷', kind: 'friend', summary: '每天在桥头见面。' }],
        },
      };
      client.setQueryData(['home-partner', 'account-a', 'realm:1', local.localAgentRef], local);
      let requests = 0;
      const pending = deferred<{ agent: ReturnType<typeof partnerAgentRecord> }>();
      await mount(client, makeBindings({
        getAgent: () => pending.promise,
        getWorldCharacter: async () => { requests++; throw new Error('offline'); },
      }));
      await waitForDetail(document, '[data-testid="character-source-detail-page"]');
      assert.ok(document.body.textContent?.includes('桥下的糖画摊还开着'));
      assert.ok(document.querySelector('[data-testid="world-character-relationship-list"]')?.textContent?.includes('苏瓷'));
      assert.ok(document.body.textContent?.includes('甘老杓'));
      assert.equal(requests, 0);
      assert.ok(document.body.textContent?.includes('故乡'));
      assert.ok(document.querySelector('img[src="data:image/webp;base64,RUZHSA=="]'));
      const { capturedPartnerDisplay } = await import('../src/shell/renderer/features/agents/captured-partner.js');
      const original = capturedPartnerDisplay(local as never)!;
      assert.equal(original.detail.avatarUrl, 'data:image/webp;base64,QUJDRA==');
      assert.equal(original.card.avatarUrl, original.detail.avatarUrl);
    });
  });
}
