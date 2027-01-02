import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import { initI18n, changeLocale } from '../src/shell/renderer/i18n/index.js';
import { DesktopRendererBindingProvider } from '../src/shell/renderer/renderer/binding-context.js';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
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
const sourceRef = { kind: 'personaCharacter' as const, id: 'character', ownerAccountId: 'owner', worldId: 'world', sourceHash: 'a'.repeat(64) };
const partner: PartnerDirectoryItem = { localAgentRef: 'local-agent:a', runtimeSourceRef: 'source-a', displayName: '桑禾',
  lifecycle: AgentLifecycleStatus.SUSPENDED, sourceReady: true, sourceRef, createdAt: '2026-10-01T00:00:00Z' };
const source = {
  worldName: '河津', summary: '糖画摊主', narrative: '白天开店', meetings: [], exchanges: [], relationships: [], milestones: [],
  traits: [], topics: [], interactionModes: [], drives: [], boundaries: [], avatarResourceId: 'original',
  media: [{ resourceId: 'original', kind: 'avatar', label: '', dataUrl: 'data:image/webp;base64,QUJDRA==' }],
};
const bindings = { sdk: {} } as DesktopCanonicalRendererBindings;
test.before(async () => { await initI18n(); await changeLocale('zh'); });

function renderRow(record = partner, profile: typeof source | null = source, accountId = 'owner') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  if (profile) client.setQueryData(['home-partner', 'owner', 'realm', record.localAgentRef], { ...record, capturedProfile: profile });
  const document = new JSDOM(renderToStaticMarkup(<QueryClientProvider client={client}><DesktopRendererBindingProvider bindings={bindings}>
    <PartnerDirectoryRow partner={record} accountId={accountId} scopeKey="realm" enabled={false} selected onSelect={() => {}} />
  </DesktopRendererBindingProvider></QueryClientProvider>)).window.document;
  client.clear();
  return document;
}

test('the inventory row displays the character avatar, selected partner and current lifecycle', () => {
  const document = renderRow();
  assert.equal(document.querySelector('img')?.src, 'data:image/webp;base64,QUJDRA==');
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

test('a local portrait supplies a missing avatar without fetching the source', () => {
  const profile = { ...source, avatarResourceId: '', portraitResourceId: 'original' };
  assert.equal(renderRow(partner, profile).querySelector('img')?.src, source.media[0]!.dataUrl);
});
