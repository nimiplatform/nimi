import assert from 'node:assert/strict';
import { test } from 'node:test';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NimiAppActivityRecord, NimiAppActivityViewSnapshot } from '@nimiplatform/sdk/app';
import { projectWorkMessages } from '@nimiplatform/home-shell-ui/messages';
import { changeLocale, i18n, initI18n, productionDesktopI18n } from '../src/shell/renderer/i18n';
import { DesktopI18nResourceProvider } from '../src/shell/renderer/i18n/i18n-context.js';
import type { HomeMessageCardContext } from '../src/shell/renderer/features/home/home-message-card.js';
import { messageCenterActivities } from '../src/shell/renderer/features/home/home-app-activity-model.js';
import { HomeMessageCenter } from '../src/shell/renderer/features/home/home-message-center.js';
import { messageSourceOptions, searchMessageSources } from '../src/shell/renderer/features/home/home-message-source-filter.js';
import { HomeMessagesColumn } from '../src/shell/renderer/features/home/home-messages-column.js';
import { HomeExecutionNotices } from '../src/shell/renderer/features/home/execution-notices.js';
import type { HomeMessagePlacement, HomeMessages } from '../src/shell/renderer/features/home/home-messages-controller.js';
import {
  activityMessage,
  systemMessage,
  type HomeMessage,
  type HomeMessageFilter,
} from '../src/shell/renderer/features/home/home-messages-model.js';
import { DEFAULT_HOME_MESSAGE_PREFERENCES } from '../src/shell/renderer/features/home/home-messages-preferences.js';
import { HomeMessagesSettingsView } from '../src/shell/renderer/features/settings/settings-home-messages-section.js';
import { DesktopMotionProvider } from '../src/shell/renderer/ui/motion/desktop-motion-context.js';
import { AppStoreProvider, useHomeDestination } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';

(globalThis as { React?: typeof React }).React = React;

const NOW = new Date(2026, 8, 23, 15, 0, 0);
const PARENTOS = { kind: 'app', sourceRef: 'src_parentos', appId: 'app.nimi.parentos', displayName: 'ParentOS', available: true } as const;
const SHIJING = { kind: 'app', sourceRef: 'src_shijing', appId: 'app.nimi.shijing', displayName: 'ShiJing', available: true } as const;
const RUNTIME = { kind: 'runtime-agent', sourceRef: 'src_runtime', appId: null, displayName: null, available: true } as const;

function record(n: number, overrides: Partial<NimiAppActivityRecord> = {}): NimiAppActivityRecord {
  const at = new Date(2026, 8, 23, 10, n).toISOString();
  return {
    activityId: `act_${String(n).padStart(26, '0')}`,
    source: PARENTOS,
    key: `growth-${n}`,
    revision: 1,
    kind: 'todo',
    todoState: 'open',
    attention: true,
    title: `Growth record ${n}`,
    summary: `Round ${n}`,
    objectRef: `reminder:${n}`,
    type: 'app.nimi.parentos.growth-reminder.v1',
    data: { secret: 'publisher-owned' },
    agent: null,
    occurredAt: at,
    publishedAt: at,
    updatedAt: at,
    changeSeq: String(n),
    userView: { readThroughRevision: 0, unread: true, needsAttention: true },
    ...overrides,
  };
}

function view(records: NimiAppActivityRecord[], overrides: Partial<NimiAppActivityViewSnapshot> = {}): NimiAppActivityViewSnapshot {
  return { status: 'ready', records, complete: true, hasMore: false, error: null, ...overrides };
}

const noop = () => undefined;

function controller(input: {
  messages: HomeMessage[];
  homeMessages?: HomeMessage[] | null;
  offHomeCount?: number;
  pending?: NimiAppActivityViewSnapshot;
  recent?: NimiAppActivityViewSnapshot;
  preferencesStatus?: 'loading' | 'ready' | 'unavailable';
  placement?: (message: HomeMessage) => HomeMessagePlacement;
  onLoadMore?: (key: 'pending' | 'recent') => void;
}): HomeMessages {
  const records = input.messages.flatMap((message) => (message.sourceKind === 'app' || message.sourceKind === 'runtime-agent' ? [message.record] : []));
  const status = input.preferencesStatus ?? 'ready';
  return {
    messages: input.messages,
    systemSources: [],
    homeMessages: input.homeMessages === undefined ? input.messages : input.homeMessages,
    offHomeCount: input.offHomeCount ?? 0,
    app: {
      pending: input.pending ?? view(records.filter((item) => item.todoState === 'open')),
      recent: input.recent ?? view(records),
      busy: {},
      notices: {},
      open: noop,
      markRead: noop,
      retry: noop,
      loadMore: input.onLoadMore ?? noop,
    },
    realm: { messages: [], busy: {}, errors: {}, open: noop, markRead: noop,
      notifications: { complete: true, hasMore: false, loading: false, failed: false, loadingMore: false, loadMore: noop, retry: noop },
      requests: { complete: true, hasMore: false, loading: false, failed: false, loadingMore: false, loadMore: noop, retry: noop } },
    preferences: {
      state: status === 'ready' ? { status, preferences: DEFAULT_HOME_MESSAGE_PREFERENCES } : { status },
      saving: false,
      saveFailed: false,
      apply: async () => true,
      retrySave: noop,
      reload: noop,
    },
    placement: input.placement ?? (() => 'shown'),
    open: noop,
    markRead: noop,
    hide: noop,
    showOnHome: noop,
  };
}

function context(overrides: Partial<HomeMessageCardContext> = {}): HomeMessageCardContext {
  return {
    now: NOW,
    busy: {},
    notices: {},
    appIconUrl: () => null,
    canHide: true,
    onOpen: noop,
    onMarkRead: noop,
    onHide: noop,
    ...overrides,
  };
}

const viewStore = createAppStore();
function wrap(node: React.ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false } } }), store = viewStore) {
  return <AppStoreProvider store={store}><QueryClientProvider client={client}><DesktopI18nResourceProvider resource={productionDesktopI18n}>{node}</DesktopI18nResourceProvider></QueryClientProvider></AppStoreProvider>;
}

test('Home and message center show a compact interruption entry without exposing records inline', async () => {
  await initI18n(); await changeLocale('en');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['desktop-execution-notices'], {
    systemSupported: true,
    notices: Array.from({ length: 16 }, (_, index) => ({
      id: `notice-${index}`, displayName: `App ${index}`, kind: 'stopped',
      occurredAt: NOW.toISOString(), availableNow: true, notification: 'disabled',
    })),
  });
  const summary = renderToStaticMarkup(wrap(<HomeExecutionNotices />, client));
  assert.match(summary, /App interruption records · 16 records/);
  assert.match(summary, /View records/);
  assert.match(summary, /aria-haspopup="dialog"/);
  assert.doesNotMatch(summary, /App 15|>Remove record<|role="alert"/);
  const center = renderToStaticMarkup(wrap(<HomeMessageCenter messages={controller({ messages: [] })} context={context()}
    filter="all" sourceKey={null} onFilterChange={noop} onSourceChange={noop} onBack={noop} onOpenSettings={noop} />, client));
  assert.match(center, /App interruption records · 16 records/);
  assert.doesNotMatch(center, /App 15|>Remove record</);
  client.clear();
});

/** The markup of one card, from its test id to the end of its article. */
function cardHtml(html: string, key: string): string {
  const start = html.indexOf(`data-testid="home-message:${key}"`);
  assert.ok(start >= 0, `expected card ${key}`);
  return html.slice(start, html.indexOf('</article>', start));
}

function renderColumn(messages: HomeMessages, cardContext = context()) {
  return renderToStaticMarkup(wrap(
    <HomeMessagesColumn
      messages={messages}
      context={cardContext}
      onViewAll={noop}
    />,
  ));
}

function renderCenter(messages: HomeMessages, filter: HomeMessageFilter = 'all', sourceKey: string | null = null) {
  return renderToStaticMarkup(wrap(
    <HomeMessageCenter
      messages={messages}
      context={context()}
      filter={filter}
      sourceKey={sourceKey}
      onFilterChange={noop}
      onSourceChange={noop}
      onBack={noop}
      onOpenSettings={noop}
    />,
  ));
}

const growthOpen = activityMessage(record(1));
const growthRead = activityMessage(record(2, { userView: { readThroughRevision: 1, unread: false, needsAttention: false } }));
const rijing = activityMessage(record(3, {
  source: SHIJING, kind: 'activity', todoState: null, objectRef: null, title: 'Daily mirror for Sep 23',
  summary: 'Geng-Zi day · Bazi', type: 'app.nimi.shijing.rijing.v1',
}));
const turn = activityMessage(record(4, {
  source: RUNTIME, kind: 'activity', todoState: null, objectRef: null, summary: null,
  type: 'nimi.runtime.agent-conversation.turn-completed.v1', agent: { agentRef: 'agr_qilan', displayName: 'Qilan' },
}));
const download = systemMessage({
  kind: 'download', id: 'install-1', title: 'Qwen3 8B', detail: '2.1 GB / 4.9 GB',
  progress: { value: 43, max: 100 }, time: new Date(2026, 8, 20).toISOString(), app: null, open: noop,
});

test('Home mixes sources chronologically with compact navigation above the preview', async () => {
  await initI18n(); await changeLocale('en');
  const html = renderColumn(controller({
    messages: [...messageCenterActivities(view([growthOpen.record, growthRead.record, rijing.record, turn.record])).map(activityMessage), download],
    pending: view([growthOpen.record, growthRead.record], { complete: false, hasMore: true }),
  }));
  assert.match(html, /data-testid="home-messages"/);
  assert.ok(html.indexOf('home-message:system:download:install-1') > html.indexOf('home-message-stack:app:src_parentos'), 'old downloads do not override chronology');
  assert.ok(html.indexOf('home-messages-view-all') < html.indexOf('home-messages-list'));
  assert.ok(html.indexOf('home-messages-pending') < html.indexOf('home-messages-list'));
  assert.doesNotMatch(html, /home-messages-section-activity|home-messages-section-items/);
  assert.match(html, /data-testid="home-message-stack:app:src_parentos:/);
  assert.match(html, /1 more · Expand/);
  assert.match(html, />43%</, 'download progress comes from real totals');
  assert.match(html, /Pending 2\+/, 'an incomplete open-todo listing never claims a total');
  // The mirror remains visible while ordinary companion replies belong in Chat.
  assert.doesNotMatch(cardHtml(html, rijing.key), />Open</);
  assert.match(cardHtml(html, rijing.key), /Mark as read/);
  assert.ok(!html.includes(turn.key));
  assert.doesNotMatch(html, /View post/, 'deferred Realm Posts have no Home action');
  assert.doesNotMatch(html, /Qilan|Replied in a conversation|Find companion/);
  assert.doesNotMatch(html, /publisher-owned/, 'publisher data is never parsed or shown');
  assert.equal((html.match(/aria-label="Hide from drawer"/g) ?? []).length, 1, 'the mirror can be hidden');
  assert.match(html, /aria-label="Hide these 2 messages from the drawer"/, 'a stack hides its counted members');
  assert.match(html, /View all messages/);
  assert.match(html, /aria-label="Filter"/);
  assert.doesNotMatch(html, /runtimeConfig\.overview\./);
});

test('one unavailable source keeps the others and never claims an empty list', async () => {
  await initI18n(); await changeLocale('zh');
  const html = renderColumn(controller({
    messages: [download],
    pending: view([], { status: 'unavailable', complete: false }),
    recent: view([], { status: 'unavailable', complete: false }),
  }));
  assert.match(html, /data-testid="home-messages-app-unavailable"/);
  assert.match(html, /暂时无法读取应用消息/);
  assert.match(html, /其他来源照常显示。/);
  assert.match(html, /Qwen3 8B/);
  assert.doesNotMatch(html, /没有消息/);
});

test('Home applies one chronological preview limit across every source', async () => {
  await initI18n(); await changeLocale('en');
  const items = Array.from({ length: 6 }, (_, index) => activityMessage(record(index + 10, {
    source: { ...PARENTOS, sourceRef: `src_${index}`, appId: `app.example.${index}` },
  })));
  const html = renderColumn(controller({ messages: [...items] }));
  assert.equal(items.filter((item) => html.includes(`data-testid="home-message:${item.key}"`)).length, 6);
  assert.doesNotMatch(html, /No activity yet/);
});

test('Home empty states distinguish hidden, complete and not yet loaded', async () => {
  await initI18n(); await changeLocale('zh');
  const hidden = renderColumn(controller({ messages: [growthOpen], homeMessages: [], offHomeCount: 1 }));
  assert.match(hidden, /侧栏中的消息已隐藏，仍可在消息中心查看。/);
  const empty = renderColumn(controller({ messages: [] }));
  assert.match(empty, /没有消息/);
  assert.doesNotMatch(empty, /data-testid="home-messages-pending"/, 'a confirmed empty timeline has no zero-count badge');
  assert.match(empty, /data-testid="home-messages-filter"/);
  assert.match(empty, /data-testid="home-messages-view-all"/);
  assert.doesNotMatch(empty, /暂无动态/);
  const partial = renderColumn(controller({ messages: [], recent: view([], { complete: false, hasMore: true }) }));
  assert.match(partial, /尚未加载到匹配事项/);
  assert.doesNotMatch(partial, /没有消息/);
  const pendingPartial = renderColumn(controller({ messages: [], pending: view([], { complete: false, hasMore: true }) }));
  assert.match(pendingPartial, /尚未加载到匹配事项/);
  assert.doesNotMatch(pendingPartial, /没有消息/);
  const loading = renderColumn(controller({ messages: [growthOpen], homeMessages: null, preferencesStatus: 'loading' }));
  assert.doesNotMatch(loading, /data-testid="home-message-stack/, 'no card flashes before display preferences are known');
  assert.match(loading, /data-testid="home-messages-filter"/, 'navigation stays reachable while display preferences load');
  assert.doesNotMatch(loading, /暂无消息与事项|暂无动态/);
  const unreadable = renderColumn(controller({ messages: [growthOpen], preferencesStatus: 'unavailable' }), context({ canHide: false }));
  assert.match(unreadable, /data-testid="home-messages-preferences-unavailable"/);
  assert.match(unreadable, /身高|Growth record 1/, 'messages stay visible when preferences cannot be read');
  assert.doesNotMatch(unreadable, /从侧栏隐藏/);
});

test('the center reads summaries in full, keeps read and hidden open todos pending, and states completeness', async () => {
  await initI18n(); await changeLocale('en');
  const longSummary = 'Two articles about walking cities were finished. '.repeat(12).trim();
  const reading = activityMessage(record(5, {
    source: SHIJING, kind: 'activity', todoState: null, objectRef: null, title: 'Weekly reading review', summary: longSummary,
  }));
  const hiddenOpen = activityMessage(record(6));
  const all = renderCenter(controller({ messages: [reading, growthRead, hiddenOpen] }));
  assert.ok(all.includes(longSummary), 'the whole summary is rendered');
  assert.doesNotMatch(all, /line-clamp-3/);
  const pending = renderCenter(controller({
    messages: [reading, growthRead, hiddenOpen],
    placement: (message) => (message.key === hiddenOpen.key ? 'hidden' : message.key === growthRead.key ? 'source-off' : 'shown'),
    pending: view([growthRead.record, hiddenOpen.record], { complete: false, hasMore: true }),
  }), 'pending');
  assert.match(pending, /Pending 2\+/);
  assert.match(pending, /Growth record 2/);
  assert.match(pending, /Growth record 6/);
  assert.doesNotMatch(pending, /Weekly reading review|Practised calligraphy/, 'summaries are never pending');
  assert.match(pending, /Hidden from drawer/);
  assert.match(pending, /Show in drawer/);
  assert.match(pending, /This source is hidden from the drawer/);
  assert.match(pending, /Message &amp; notification settings/);
  assert.match(pending, /Load more/);
  assert.doesNotMatch(pending, /Load more posts/, 'Pending never loads Realm posts');
});

test('center empty results are definite only after the relevant listing is complete', async () => {
  await initI18n(); await changeLocale('en');
  const incomplete = renderCenter(controller({
    messages: [rijing],
    pending: view([], { complete: false, hasMore: true }),
  }), 'pending');
  assert.match(incomplete, /No matching items loaded yet/);
  assert.doesNotMatch(incomplete, /Nothing pending/);
  const complete = renderCenter(controller({ messages: [rijing] }), 'pending');
  assert.match(complete, /Nothing pending/);

});

test('a selected download source survives the last download leaving the list', async () => {
  await initI18n(); await changeLocale('en');
  const current = renderCenter(controller({ messages: [growthOpen, download] }), 'all', download.groupKey);
  assert.match(current, new RegExp('data-testid="home-message:' + download.key + '"'));
  const after = renderCenter(controller({ messages: [growthOpen] }), 'all', download.groupKey);
  assert.match(after, />Nimi · Downloads</);
  assert.doesNotMatch(after, /title="Nimi · Downloads"/);
  assert.match(after, /Clear source filter/);
  assert.match(after, /No messages/);
  assert.doesNotMatch(after, /Growth record 1/);
  assert.match(renderCenter(controller({ messages: [growthOpen] })), /Growth record 1/);
});

test('only matching incomplete system listings suppress empty states and leave other records visible', async () => {
  await initI18n(); await changeLocale('en');
  for (const kind of ['download', 'update'] as const) {
    const empty = controller({ messages: [] });
    const source = { kind, status: 'unavailable' as const, retry: noop };
    const unavailable = { ...empty, systemSources: [source] };
    const loading = { ...empty, systemSources: [{ ...source, status: 'loading' as const }] };
    for (const html of [renderCenter(unavailable), renderColumn(unavailable)]) {
      assert.match(html, kind === 'download' ? /load downloads/ : /check for app updates/);
      assert.match(html, /Retry/);
      assert.doesNotMatch(html, />No messages</);
    }
    assert.doesNotMatch(renderCenter(loading), />No messages</);
    assert.match(renderCenter(unavailable, 'all', kind === 'download' ? 'system:update' : 'system:download'), />No messages</);
    assert.match(renderCenter(unavailable, 'pending'), /Nothing pending/);
    assert.match(renderCenter(unavailable, 'unread'), /No unread messages/);
    assert.match(renderCenter({ ...controller({ messages: [growthOpen] }), systemSources: [source] }), /Growth record 1/);
  }
});

test('unloaded Realm messages and filtered Agent unread pages remain discoverable', async () => {
  await initI18n(); await changeLocale('en');
  const empty = controller({ messages: [] });
  const partialRealm = { ...empty, realm: { ...empty.realm,
    notifications: { ...empty.realm.notifications, complete: false, hasMore: true } } };
  assert.match(renderColumn(partialRealm), /No matching items loaded yet/);
  assert.match(renderCenter(partialRealm), /Load more/);
  const readTurn = activityMessage(record(40, { source: RUNTIME, kind: 'activity', todoState: null, objectRef: null,
    agent: { agentRef: 'agr_qilan', displayName: 'Qilan' }, userView: { readThroughRevision: 1, unread: false, needsAttention: false } }));
  const unread = renderCenter(controller({ messages: [readTurn], recent: view([readTurn.record], { complete: false, hasMore: true }) }), 'unread', 'runtime-agent:agr_qilan');
  assert.match(unread, /No matching items loaded yet/);
  assert.match(unread, /Load more/);
  assert.match(renderCenter(controller({ messages: [growthOpen, readTurn] }), 'all', readTurn.groupKey), /Pending 0/,
    'the selected Agent source does not inherit another App pending count');
});

test('work attention shares the pending list without unread, approval or hide actions', async () => {
  await initI18n(); await changeLocale('en');
  const work = projectWorkMessages({
    sessions: [{ workSessionRef: 'work-1', title: 'Trip plan', agentBinding: 'partner',
      status: 'active', updatedAt: NOW.toISOString(), archivedAt: '' }],
    attentionItems: [{ attentionId: 'review', attentionKind: 'tool_approval', workSessionRef: 'work-1',
      expiresAt: '', updatedAt: NOW.toISOString() }],
  });
  const sources = controller({ messages: [growthOpen, ...work] });
  assert.match(renderColumn(sources), /Pending 2/);
  const selected = renderCenter(sources, 'pending', 'work');
  assert.match(selected, /Pending 1/);
  assert.doesNotMatch(selected, /Growth record/);
  const card = cardHtml(selected, 'work:work-1');
  assert.match(card, /Review on your primary PC/);
  assert.match(card, /Open work/);
  assert.doesNotMatch(card, /Mark as read|Hide from Home|>Approve</);
  assert.doesNotMatch(renderCenter(sources, 'unread'), /Trip plan/);
  assert.doesNotMatch(renderCenter({ ...controller({ messages: [] }), workUnavailable: true }), /Pending 0/);
  const interrupted = renderCenter({ ...controller({ messages: [] }), workUnavailable: true, retryWork: () => {} });
  assert.match(interrupted, /Personal work updates stopped/);
  assert.doesNotMatch(interrupted, /Pending 0/);
});

test('center sources collect registrations by app identity and search every source name', async () => {
  await initI18n(); await changeLocale('en');
  const t = i18n.t.bind(i18n) as never;
  const current = activityMessage(record(7, { source: { ...PARENTOS, sourceRef: 'src_rws_now', appId: 'app.rws', displayName: 'Realm World Studio' } }));
  const previous = activityMessage(record(8, { source: { ...PARENTOS, sourceRef: 'src_rws_old', appId: 'app.rws', displayName: 'Realm World Studio', available: false } }));
  const options = messageSourceOptions([current, previous], t);
  assert.deepEqual(options.map((option) => option.value), ['app-id:app.rws']);
  assert.equal(options[0]!.label, 'Realm World Studio');
  const differentApp = activityMessage(record(9, { source: { ...PARENTOS, appId: 'another.app', displayName: 'Realm World Studio' } }));
  const renamed = activityMessage(record(10, { source: { ...PARENTOS, appId: 'app.rws', displayName: 'World Studio' } }));
  const grouped = messageSourceOptions([current, previous, differentApp, renamed, turn, download], t);
  assert.deepEqual(grouped.map((option) => option.domain), ['app', 'app', 'runtime-agent', 'system']);
  assert.deepEqual(searchMessageSources(grouped, '  REALM world  ').map((option) => option.value).sort(), ['app-id:another.app', 'app-id:app.rws']);
  assert.equal(searchMessageSources(grouped, 'no-such-source').length, 0);
  const duplicates = messageSourceOptions([current, differentApp], t);
  assert.deepEqual(duplicates.map((option) => option.detail).sort(), ['another.app', 'app.rws']);
  assert.equal(messageSourceOptions([turn], t)[0]!.label, 'Qilan');
});

test('Back restores the expanded message page and scroll offset for the same filter', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, getComputedStyle: dom.window.getComputedStyle,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const inbox = controller({ messages: Array.from({ length: 115 }, (_, index) => activityMessage(record(index + 1))) });
  function Screen() {
    const dest = useHomeDestination();
    return dest.id === 'notification' ? <HomeMessageCenter messages={inbox} context={context()} filter={dest.messageFilter ?? 'all'}
      sourceKey={dest.messageSource ?? null} onFilterChange={noop} onSourceChange={noop} onBack={noop}
      onOpenSettings={() => { void store.navigation.push({ id: 'settings', settingsSection: 'notifications' }); }} /> : null;
  }
  const { document } = dom.window;
  const rows = () => document.querySelectorAll('[data-testid^="home-message:"]');
  const viewport = () => document.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;
  try {
    await initI18n(); await changeLocale('en');
    await store.navigation.push({ id: 'notification' });
    await act(async () => root.render(wrap(<Screen />, client, store)));
    assert.equal(rows().length, 100);
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="home-message-center-more"]')!.click());
    assert.equal(rows().length, 115);
    viewport().scrollTop = 10400;
    viewport().dispatchEvent(new dom.window.Event('scroll'));
    await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Message & notification settings')!.click());
    assert.equal(rows().length, 0);
    await act(async () => { await store.navigation.back(); });
    assert.equal(rows().length, 115);
    assert.equal(viewport().scrollTop, 10400);
    await act(async () => { await store.navigation.replace({ id: 'notification', messageFilter: 'unread' }); });
    assert.equal(rows().length, 100, 'another filter has its own window');
    await act(async () => { await store.navigation.replace({ id: 'notification' }); });
    assert.equal(rows().length, 115);
    await act(async () => { store.navigation.reset({ id: 'notification' }); });
    assert.equal(rows().length, 100, 'a new account scope starts at the first page');
    assert.equal(viewport().scrollTop, 0);
  } finally {
    await act(async () => root.unmount()); client.clear(); store.navigation.dispose(); dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('Settings can reach an off-Home source beyond the first activity page without claiming no sources', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' });
  const values = { window: dom.window, document: dom.window.document, React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  await initI18n(); await changeLocale('en');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const changes: unknown[] = [];
  const preferences: HomeMessages['preferences'] = {
    ...controller({ messages: [] }).preferences,
    state: { status: 'ready', preferences: { ...DEFAULT_HOME_MESSAGE_PREFERENCES, appSourcesOffHome: [PARENTOS.sourceRef] } },
    apply: async (change) => { changes.push(change); return true; },
  };
  let loadMoreCalls = 0;
  const render = (complete: boolean, hasSource = false) => wrap(
    <DesktopMotionProvider>
      <HomeMessagesSettingsView
        preferences={preferences}
        sources={hasSource ? [{ sourceRef: PARENTOS.sourceRef, label: PARENTOS.displayName, available: true }] : []}
        sourcesStatus="ready"
        sourcesComplete={complete}
        hasMoreSources={!complete}
        onLoadMoreSources={() => { loadMoreCalls += 1; }}
        onRetrySources={noop}
      />
    </DesktopMotionProvider>,
  );
  try {
    // A first page of Runtime activity has no App sources, but the listing is incomplete.
    await act(async () => { root.render(render(false)); });
    assert.doesNotMatch(dom.window.document.body.textContent ?? '', /No app has published/);
    const loadMore = [...dom.window.document.querySelectorAll('button')].find((button) => button.textContent === 'Load more app sources');
    assert.ok(loadMore);
    await act(async () => { loadMore.click(); });
    assert.equal(loadMoreCalls, 1);
    await act(async () => { root.render(render(true, true)); });
    const sourceToggle = dom.window.document.querySelector('[role="switch"][aria-checked="false"]');
    assert.ok(sourceToggle, 'the previously hidden App source can be enabled after loading more');
    await act(async () => { sourceToggle.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    assert.deepEqual(changes, [{ kind: 'app-source', sourceRef: PARENTOS.sourceRef, onHome: true }]);
    await act(async () => { root.render(render(true)); });
    assert.match(dom.window.document.body.textContent ?? '', /No app has published messages yet/);
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('a collapsed stack only expands, and a group hide covers exactly its shown members', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  // Kit ScrollArea (Radix) measures with ResizeObserver; jsdom has none.
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  const values = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver,
    Event: dom.window.Event, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver ?? ResizeObserverStub,
    React, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  await initI18n(); await changeLocale('en');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const opened: HomeMessage[] = [];
  const hidden: (readonly HomeMessage[])[] = [];
  try {
    await act(async () => {
      root.render(wrap(
        <HomeMessagesColumn
          messages={controller({ messages: [growthOpen, growthRead, rijing] })}
          context={context({
            onOpen: (message) => opened.push(message),
            onHide: async (messages) => {
              hidden.push(messages);
              return true;
            },
          })}
          onViewAll={noop}
        />,
      ));
    });
    const { document } = dom.window;
    const stack = document.querySelector('[data-testid^="home-message-stack:app:src_parentos:"] button[aria-expanded="false"]');
    assert.ok(stack, 'expected the collapsed ParentOS stack');
    await act(async () => { stack.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    assert.equal(opened.length, 0, 'expanding never opens the source object');
    const group = document.querySelector('[data-testid^="home-message-group:app:src_parentos:"]');
    assert.ok(group, 'the group is expanded');
    assert.equal(document.activeElement?.textContent, 'Collapse', 'focus follows the replaced control');
    assert.equal(group.querySelectorAll('article').length, 2);
    const hideGroup = [...group.querySelectorAll('button')].find((button) => button.textContent === 'Hide these 2 messages from the drawer');
    assert.ok(hideGroup);
    await act(async () => { hideGroup.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    // Newest first: the group snapshot as shown, nothing that arrives later.
    assert.deepEqual(hidden.map((members) => members.map((message) => message.key)), [[growthRead.key, growthOpen.key]]);
    assert.equal(document.activeElement?.getAttribute('data-testid'), 'home-messages-list', 'a saved hide keeps focus in the list');
    const collapse = [...group.querySelectorAll('button')].find((button) => button.textContent === 'Collapse');
    await act(async () => { collapse!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    assert.ok(document.querySelector('[data-testid^="home-message-stack:app:src_parentos:"]'), 'collapsing restores the stack');
    assert.equal(document.activeElement?.getAttribute('aria-expanded'), 'false', 'focus returns to the stack');
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('pending access read failure remains visible without affecting unrelated source filters', async () => {
  await initI18n(); await changeLocale('en');
  const unavailable = { ...controller({ messages: [] }), systemSources: [{ kind: 'access' as const, status: 'unavailable' as const, retry: noop }] };
  const pending = renderCenter(unavailable, 'pending');
  assert.match(pending, /Access requests unavailable/);
  assert.doesNotMatch(pending, /Nothing pending/);
  assert.match(renderCenter(unavailable, 'all', 'system:download'), />No messages</);
  assert.match(renderCenter(unavailable, 'unread'), /No unread messages/);
});
