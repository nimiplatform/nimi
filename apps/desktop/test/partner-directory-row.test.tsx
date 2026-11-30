import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React, { type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import { initI18n, changeLocale } from '../src/shell/renderer/i18n/index.js';
import { DesktopRendererBindingProvider } from '../src/shell/renderer/renderer/binding-context.js';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import { PartnerArtwork } from '../src/shell/renderer/features/agents/partner-media.js';
import type { PartnerDirectoryItem } from '../src/shell/renderer/features/agents/partner-directory-model.js';

(globalThis as { React?: typeof React }).React = React;
registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith('.css')
      ? { format: 'module', shortCircuit: true, source: '' }
      : nextLoad(url, context);
  },
});
const { PartnerDirectoryRow } = await import('../src/shell/renderer/features/agents/partner-directory-row.js');
type Source = NonNullable<ComponentProps<typeof PartnerArtwork>['source']>;
const sourceRef = { kind: 'personaCharacter' as const, id: 'character', ownerAccountId: 'owner', worldId: 'world', sourceHash: 'a'.repeat(64) };
const partner: PartnerDirectoryItem = { localAgentRef: 'local-agent:a', runtimeSourceRef: 'source-a', displayName: '桑禾',
  lifecycle: AgentLifecycleStatus.SUSPENDED, sourceReady: true, sourceRef, createdAt: '2026-10-01T00:00:00Z' };
const source: Source = { sourceRef, displayName: '桑禾', worldName: '河津', summary: '桑家染布铺的掌柜', updated: false, preview: { role: null, species: null, topics: [], voice: null },
  media: { assets: { avatar: null, portrait: null, profileCover: null, referenceImage: null, voiceSample: null },
    external: { avatarUrl: 'https://media.example/avatar.webp', portraitUrl: 'https://media.example/portrait.webp', profileCoverUrl: null, referenceImageUrl: null, voiceSampleUrl: null }, unavailableResourceRefs: [] } };
const bindings = { sdk: {} } as DesktopCanonicalRendererBindings;
test.before(async () => { await initI18n(); await changeLocale('zh'); });

function renderRow(record = partner, profile: Source | null = source, accountId = 'owner') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  if (profile) client.setQueryData(['partner-current-source', 'owner', 'realm', record.localAgentRef, record.sourceRef], profile);
  const document = new JSDOM(renderToStaticMarkup(<QueryClientProvider client={client}><DesktopRendererBindingProvider bindings={bindings}>
    <PartnerDirectoryRow partner={record} accountId={accountId} scopeKey="realm" enabled={false} selected onSelect={() => {}} />
  </DesktopRendererBindingProvider></QueryClientProvider>)).window.document;
  client.clear();
  return document;
}

test('the inventory row displays the character avatar, selected partner and current lifecycle', () => {
  const document = renderRow();
  assert.equal(document.querySelector('img')?.src, 'https://media.example/avatar.webp');
  assert.equal(document.querySelector('img')?.alt, '桑禾');
  assert.ok(document.body.textContent?.includes('桑禾'));
  assert.ok(document.body.textContent?.includes('已暂停'));
  assert.equal(document.querySelector('button')?.getAttribute('aria-current'), 'page');
  assert.ok(!document.body.textContent?.includes('创建于'));
});

test('missing optional artwork preserves the partner and paused state; account changes cannot reuse another account image', () => {
  const paused = renderRow({ ...partner, lifecycle: AgentLifecycleStatus.SUSPENDED }, null);
  assert.ok(paused.body.textContent?.includes('桑禾'));
  assert.ok(paused.body.textContent?.includes('已暂停，当前可查看资料'));
  assert.equal(paused.querySelector('img'), null);
  assert.equal(renderRow(partner, source, 'another-account').querySelector('img'), null);
});

test('a portrait-only delivery supplies the sidebar avatar without requesting original media', () => {
  const profile: Source = { ...source, media: { ...source.media, assets: { ...source.media.assets,
    portrait: { id: 'portrait', kind: 'image', externalUrl: null, delivery: {
      resourceId: 'portrait', contentVersion: 'a'.repeat(64), publicationGeneration: 1, policyVersion: 'v1', expiresAt: null,
      previewUrl: null, originalUrl: 'https://media.example/original.png', video: null,
      images: [{ purpose: 'card', families: [{ mimeType: 'image/webp', sources: [{ url: 'https://media.example/card.webp', width: 320, height: 320, mimeType: 'image/webp' }] }] }],
    } },
  } } };
  const document = renderRow(partner, profile);
  assert.equal(document.querySelector('img')?.src, 'https://media.example/card.webp');
  assert.ok(!document.body.innerHTML.includes('original.png'));
});

test('partner cards use uncropped high-resolution artwork while the sidebar keeps avatar renditions', () => {
  const profile: Source = { ...source, media: { ...source.media, assets: { ...source.media.assets,
    avatar: { id: 'artwork', kind: 'image', externalUrl: null, delivery: {
      resourceId: 'artwork', contentVersion: 'a'.repeat(64), publicationGeneration: 1, policyVersion: 'v2', expiresAt: null,
      previewUrl: null, originalUrl: 'https://media.example/original.png', video: null,
      images: [
        { purpose: 'avatar', families: [{ mimeType: 'image/webp', sources: [{ url: 'https://media.example/avatar.webp', width: 256, height: 256, mimeType: 'image/webp' }] }] },
        { purpose: 'card', families: [{ mimeType: 'image/webp', sources: [{ url: 'https://media.example/banner.webp', width: 640, height: 264, mimeType: 'image/webp' }] }] },
        { purpose: 'detail', families: [{ mimeType: 'image/webp', sources: [
          { url: 'https://media.example/detail-640.webp', width: 640, height: 640, mimeType: 'image/webp' },
          { url: 'https://media.example/detail-960.webp', width: 960, height: 960, mimeType: 'image/webp' },
        ] }] },
      ],
    } },
  } } };
  const card = new JSDOM(renderToStaticMarkup(<PartnerArtwork source={profile} name="桑禾" />)).window.document;
  assert.equal(card.querySelector('img')?.src, 'https://media.example/detail-640.webp');
  assert.ok(card.querySelector('img')?.srcset.includes('detail-960.webp 960w'));
  assert.ok(!card.body.innerHTML.includes('banner.webp'));
  assert.ok(!card.body.innerHTML.includes('original.png'));
  assert.equal(renderRow(partner, profile).querySelector('img')?.src, 'https://media.example/avatar.webp');
});
