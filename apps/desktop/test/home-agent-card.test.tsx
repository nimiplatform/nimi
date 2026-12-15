import assert from 'node:assert/strict';
import { test } from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { initI18n } from '../src/shell/renderer/i18n';
import { PartnerAvatar } from '../src/shell/renderer/features/home/home-agent-card.js';
import type { HomeRecentChatPartner } from '../src/shell/renderer/features/home/home-recent-conversations-model.js';

(globalThis as { React?: typeof React }).React = React;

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

test('partner picker avatars render Realm-managed images when the runtime URL is absent', async () => {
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
      <PartnerAvatar displayName="Lumi" avatarUrl={null} media={media} sizes="20px" />,
      (document) => {
        const image = document.querySelector('img');
        assert.equal(image?.getAttribute('src'), 'https://media.example/character.webp');
        assert.equal(image?.getAttribute('alt'), 'Lumi');
        assert.equal(image?.getAttribute('sizes'), '20px');
        assert.ok(!document.body.innerHTML.includes('original.png'));
      },
    );
  }
});

test('partner avatars show external artwork or the partner initial when no image is available', async () => {
  await initI18n();
  await withMountedView(
    <PartnerAvatar displayName="Bo" avatarUrl="https://example.com/bo.png" />,
    (document) => {
      assert.equal(document.querySelector('img')?.getAttribute('src'), 'https://example.com/bo.png');
    },
  );
  await withMountedView(
    <PartnerAvatar displayName="Lumi" avatarUrl={null} />,
    (document) => {
      assert.equal(document.querySelector('img'), null);
      assert.equal(document.body.textContent, 'L');
    },
  );
});

test('Home partner drafts keep their partner and account through navigation and an outage', async () => {
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { homePartnerDraftKey } = await import('../src/shell/renderer/features/home/home-partner-draft.js');
  const store = createAppStore();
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
