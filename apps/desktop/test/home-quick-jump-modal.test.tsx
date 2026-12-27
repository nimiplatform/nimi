import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { filterHomeQuickJumpItems } from '@nimiplatform/home-shell-ui';
import { initI18n, changeLocale, i18n } from '../src/shell/renderer/i18n/index.js';
import { createHomeNavigation } from '../src/shell/renderer/app-shell/providers/home-navigation.js';
import {
  buildHomeQuickJumpItems,
  homeCatalogSearch,
  type HomeQuickJumpActions,
} from '../src/shell/renderer/features/home/home-quick-jump-modal.js';
import type { DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection.js';

(globalThis as { React?: typeof React }).React = React;

const NOOP_ACTIONS: HomeQuickJumpActions = {
  onOpenApp: () => {},
  onOpenPartner: () => {},
  onOpenCapability: () => {},
  onOpenExplore: () => {},
  onOpenApps: () => {},
  onOpenModelLibrary: () => {},
  onOpenAIProfiles: () => {},
  onOpenCloud: () => {},
  onOpenConnections: () => {},
  onOpenIntegrations: () => {},
  onOpenDownloads: () => {},
  onOpenAIActivity: () => {},
  onOpenTroubleshooting: () => {},
  onOpenDataStorage: () => {},
};

test('quick jump opens the requested catalog with its own keyword and preserves navigation history', async () => {
  await initI18n();
  await changeLocale('zh');
  const navigation = createHomeNavigation();
  const search = homeCatalogSearch(i18n.t.bind(i18n), navigation);
  const term = '星河 & C++';
  assert.equal(search.labels.characters, '角色');
  for (const [catalog, expected] of [
    ['apps', { id: 'apps', appsSearch: term }],
    ['worlds', { id: 'explore', exploreSection: 'worlds', exploreSearchKind: 'worlds', search: '', worldSearch: term }],
    ['characters', { id: 'explore', exploreSection: 'worlds', exploreSearchKind: 'characters', search: term }],
  ] as const) {
    search.onSearch(catalog, term);
    assert.deepEqual(navigation.getSnapshot().current.destination, expected);
    await navigation.back();
    assert.equal(navigation.getSnapshot().current.destination.id, 'home');
  }
});

test('quick jump builds read-only navigation items across apps, partners, capabilities, and settings and filters by keyword', async () => {
  await initI18n();
  await changeLocale('zh');
  const appEntry = {
    identity: { entryKey: 'verified:storybook', appId: 'storybook', sourceClass: 'verified', displayName: 'Storybook', updatedAtUnixMs: 1 },
    catalogTarget: null,
    localDevelopment: null,
    committedRelease: { version: '1.0.0' },
    packageJob: null,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: '互动故事创作',
  } as unknown as DesktopAppsEntry;

  const items = buildHomeQuickJumpItems({
    t: i18n.t.bind(i18n),
    apps: [appEntry],
    partners: Array.from({ length: 13 }, (_, index) => ({
      localAgentRef: index === 12 ? 'agent:wenhe' : `agent:${index}`,
      runtimeSourceRef: `src:${index}`,
      ownerUserId: 'u1',
      displayName: index === 12 ? '温荷' : `Partner ${index}`,
      sourceKey: `source-${index}`,
      sourceRef: {
        kind: 'personaCharacter', id: `partner-${index}`, worldId: 'world', ownerAccountId: 'u1', sourceHash: 'a'.repeat(64),
      },
    })),
    actions: NOOP_ACTIONS,
  });

  assert.equal(items.filter((item) => item.group === 'apps').length, 1);
  assert.ok(items.some((item) => item.id === 'app:storybook'));
  assert.ok(items.some((item) => item.id === 'partner:agent:wenhe'));
  assert.ok(items.some((item) => item.id === 'page:ai-activity'));
  assert.equal(filterHomeQuickJumpItems(items, '').filter((item) => item.group === 'partners').length, 12);
  assert.deepEqual(filterHomeQuickJumpItems(items, '温荷').map((item) => item.id), ['partner:agent:wenhe']);

  const bySpend = filterHomeQuickJumpItems(items, '花销');
  assert.equal(bySpend.length, 1);
  assert.equal(bySpend[0]?.id, 'page:ai-activity');

  const byStory = filterHomeQuickJumpItems(items, '互动故事');
  assert.equal(byStory.length, 1);
  assert.equal(byStory[0]?.id, 'app:storybook');
});

test('quick jump opens the registered local source even when the App used to ship with Home', async () => {
  await initI18n();
  const t = i18n.t.bind(i18n);
  const selected: string[] = [];
  const localEntry = {
    identity: { entryKey: 'local:zhiyu', appId: 'nimi.zhiyu', displayName: 'Zhiyu' },
    localDevelopment: { selector: 'local-zhiyu' },
  } as unknown as DesktopAppsEntry;
  const items = buildHomeQuickJumpItems({
    t,
    apps: [localEntry],
    partners: [],
    actions: {
      ...NOOP_ACTIONS,
      onOpenApp: (id, key) => selected.push(`${id}/${key}`),
    },
  });

  const [local] = filterHomeQuickJumpItems(items, 'nimi.zhiyu');
  assert.equal(items.filter((item) => item.group === 'apps').length, 1);
  assert.equal(local?.badge, t('Apps.sourceBadge.devTag'));
  local.onSelect();
  assert.deepEqual(selected, ['nimi.zhiyu/local:zhiyu']);
});

test('Quick jump keeps each installed, imported and development destination independent of input order', async () => {
  await initI18n();
  const entries = ['verified', 'user_imported', 'local_development'].map(sourceClass => ({
    identity: { appId: 'studio.paper', displayName: 'Paper', entryKey: sourceClass + ':paper', sourceClass, updatedAtUnixMs: 1 },
    committedRelease: sourceClass === 'local_development' ? null : { version: '1' },
    localDevelopment: sourceClass === 'local_development' ? { selector: 'paper' } : null,
  })) as unknown as DesktopAppsEntry[];
  for (const apps of [entries, [...entries].reverse()]) {
    const selected: string[] = [];
    const items = buildHomeQuickJumpItems({
      t: i18n.t.bind(i18n), apps, partners: [],
      actions: { ...NOOP_ACTIONS, onOpenApp: (_, key) => selected.push(key) },
    }).filter(item => item.group === 'apps');
    assert.equal(new Set(items.map(item => item.badge)).size, 3);
    items.forEach(item => item.onSelect());
    assert.deepEqual(selected, entries.map(entry => entry.identity.entryKey));
  }
});
