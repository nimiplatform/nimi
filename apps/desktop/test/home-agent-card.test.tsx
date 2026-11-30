import assert from 'node:assert/strict';
import { test } from 'node:test';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { initI18n, changeLocale } from '../src/shell/renderer/i18n';
import { RecentPartnerAvatar } from '../src/shell/renderer/features/home/home-agent-card.js';
import type { HomeRecentChatPartner } from '../src/shell/renderer/features/home/home-recent-conversations-model.js';
import { HomePartnersHeroCardView } from '../src/shell/renderer/features/home/home-partners-hero-card.js';

(globalThis as { React?: typeof React }).React = React;
const noop = () => undefined;
const PARTNERS: readonly HomeRecentChatPartner[] = [
  { localAgentRef: 'lumi', displayName: 'Lumi', avatarUrl: null, lastMessageText: '我们上次聊到的事情，还想继续吗？', conversationTitle: null, updatedAtMs: 1760614440000, hasUnread: false },
  { localAgentRef: 'aria', displayName: 'Aria', avatarUrl: null, lastMessageText: 'See you tomorrow', conversationTitle: null, updatedAtMs: 1760500000000, hasUnread: true },
  { localAgentRef: 'bo', displayName: 'Bo', avatarUrl: 'https://example.com/bo.png', lastMessageText: null, conversationTitle: null, updatedAtMs: null, hasUnread: false },
];

async function withMountedView(element: React.ReactElement, check: (document: Document) => void) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(element);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    check(dom.window.document);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('recent chat avatars render Realm-managed images when the runtime URL is absent', async () => {
  await initI18n();
  for (const kind of ['avatar', 'portrait'] as const) {
    const purpose = kind === 'avatar' ? 'avatar' : 'card';
    const media: NonNullable<HomeRecentChatPartner['media']> = {
      assets: {
        avatar: null,
        portrait: null,
        referenceImage: null,
        profileCover: null,
        voiceSample: null,
        [kind]: {
          id: 'character-image',
          kind: 'image',
          externalUrl: null,
          delivery: {
            resourceId: 'character-image',
            contentVersion: 'a'.repeat(64),
            publicationGeneration: 1,
            policyVersion: 'v1',
            expiresAt: null,
            previewUrl: null,
            video: null,
            originalUrl: 'https://media.example/original.png',
            images: [
              {
                purpose,
                families: [
                  {
                    mimeType: 'image/webp',
                    sources: [{ url: 'https://media.example/character.webp', width: 96, height: 96, mimeType: 'image/webp' }],
                  },
                ],
              },
            ],
          },
        },
      },
      external: { avatarUrl: null, portraitUrl: null, referenceImageUrl: null, profileCoverUrl: null, voiceSampleUrl: null },
      unavailableResourceRefs: [],
    };
    await withMountedView(
      <RecentPartnerAvatar partner={{ ...PARTNERS[0]!, media }} />,
      (document) => {
        const image = document.querySelector('img');
        assert.equal(image?.getAttribute('src'), 'https://media.example/character.webp');
        assert.equal(image?.getAttribute('alt'), 'Lumi');
        assert.equal(image?.getAttribute('sizes'), '40px');
        assert.ok(!document.body.innerHTML.includes('original.png'));
      },
    );
  }
});

test('external artwork, missing-image initials, and unread dot render cleanly in RecentPartnerAvatar', async () => {
  await initI18n();
  await changeLocale('zh');
  const html = renderToStaticMarkup(
    <HomePartnersHeroCardView
      state="ready"
      partners={PARTNERS}
      partnersPending={false}
      formatTime={() => ''}
      onOpenPartner={noop}
      onOpenChatWithDraft={noop}
      onOpenAll={noop}
      onExplore={noop}
    />,
  );
  assert.match(html, /data-testid="home-recent-chat-unread:aria"/);
  assert.doesNotMatch(html, /data-testid="home-recent-chat-unread:lumi"/);
  assert.doesNotMatch(html, /data-testid="home-recent-chat-unread:bo"/);

  await withMountedView(
    <HomePartnersHeroCardView
      state="ready"
      partners={PARTNERS}
      partnersPending={false}
      formatTime={() => ''}
      onOpenPartner={noop}
      onOpenChatWithDraft={noop}
      onOpenAll={noop}
      onExplore={noop}
    />,
    (document) => {
      assert.equal(document.querySelector('[data-testid="home-recent-chat:bo"] img')?.getAttribute('src'), 'https://example.com/bo.png');
      const lumi = document.querySelector('[data-testid="home-recent-chat:lumi"]');
      assert.equal(lumi?.querySelector('img'), null);
      assert.equal(lumi?.querySelector('[aria-hidden="true"]')?.textContent, 'L');
    },
  );
});

test('Home overview partner shortcuts resume the selected chat and carry only its own saved draft', async () => {
  await initI18n();
  const draft = '  Finish the outline  ';
  const opened: { id: string; text?: string }[] = [];
  await withMountedView(
    <HomePartnersHeroCardView state="ready" partners={PARTNERS} partnersPending={false} formatTime={() => ''}
      draftByPartner={{ aria: draft }}
      onOpenPartner={id => opened.push({ id })}
      onOpenChatWithDraft={(id, text) => opened.push({ id, text })}
      onOpenAll={noop} onExplore={noop} />,
    document => {
      const lumi = document.querySelector<HTMLButtonElement>('[data-testid="home-partner-card:lumi"]');
      const aria = document.querySelector<HTMLButtonElement>('[data-testid="home-partner-card:aria"]');
      assert.ok(lumi && aria);
      act(() => lumi.click());
      act(() => aria.click());
      assert.deepEqual(opened, [{ id: 'lumi' }, { id: 'aria', text: draft }]);
    },
  );
});

test('Home shortcut drafts keep their partner and account through navigation and an outage', async () => {
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { homePartnerDraftKey } = await import('../src/shell/renderer/features/home/home-partner-draft.js');
  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  const first = JSON.stringify(['home', 'realm-a', 'local-agent:a']);
  const second = JSON.stringify(['home', 'realm-a', 'local-agent:b']);
  const read = (account: string, partner: string) => store.getState().homePartnerDrafts[homePartnerDraftKey(account, partner)!];
  const project = (account: string | null) =>
    store.getState().applyRuntimeAccountProjection({
      status: account ? 'authenticated' : 'unavailable',
      user: account ? { id: account, realmEnvironmentId: 'realm-a' } : null,
      sequence: '1',
      authorizationRevision: account ? 'authorized' : '',
      reasonCode: 0,
      accountReasonCode: 0,
    });
  try {
    project('account-a');
    store.getState().setHomePartnerDraft('account-a', first, '  Original draft  ');
    store.getState().setHomePartnerDraft('account-a', second, 'Another partner');
    await store.navigation.push({ id: 'contacts', contactView: 'partners', partner: { localAgentRef: 'local-agent:a' } });
    await store.navigation.back();
    assert.equal(read('account-a', first), '  Original draft  ');
    assert.equal(read('account-a', second), 'Another partner');
    project(null);
    project('account-a');
    assert.equal(read('account-a', first), '  Original draft  ');
    project('account-b');
    assert.equal(read('account-b', first), undefined);
    assert.deepEqual(store.getState().homePartnerDrafts, {});
    store.getState().setHomePartnerDraft('account-b', first, 'Account B draft');
    store.getState().clearAuthSession();
    assert.deepEqual(store.getState().homePartnerDrafts, {});
  } finally {
    store.navigation.dispose();
  }
});
