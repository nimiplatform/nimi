// @vitest-environment-options {"url":"https://nimi.ai/account"}
import { act, useState, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE, type NimiAppActivityRecord } from '@nimiplatform/sdk/app';
import AccountMessages from '../src/auth/account-messages.js';

const realm = vi.hoisted(() => ({
  generated: { getMyPendingFriendRequests: vi.fn() },
  notifications: { listNotifications: vi.fn(), markNotificationsRead: vi.fn() },
}));
vi.mock('../src/auth/browser-realm.js', () => ({ createWebAccountRealm: vi.fn(() => realm) }));

const now = '2026-12-27T09:00:00Z';
const request = { relationshipId: 'current', userId: 'friend', displayName: 'Erin', avatarUrl: null,
  requestedAt: now, handle: 'erin', isDeleted: false, requestMessage: 'Hello again' };
const notification = (id: string, relationshipId: string) => ({ id, type: 'friend_request_received', title: 'Previous request',
  body: null, createdAt: now, target: { accountId: 'friend' }, actor: null, data: { relationshipId }, isRead: false });
const emptyNotices = { items: [], page: { hasNext: false, nextCursor: null } };
const job = { workSessionRef: 'original', agentBinding: 'partner', title: 'Plan trip', archivedAt: '', updatedAt: now, status: 'active' };
const todo: NimiAppActivityRecord = {
  activityId: 'act_task', key: 'plan', revision: 2, changeSeq: '9007199254740993', title: 'Review plan', summary: 'New version',
  source: { kind: 'app', sourceRef: 'src_a', appId: 'calendar', displayName: 'Calendar', available: true },
  kind: 'todo', todoState: 'open', attention: true, agent: null, objectRef: 'plan', type: 'calendar.plan.v1',
  userView: { unread: true, readThroughRevision: 0, needsAttention: true }, data: null, updatedAt: now, publishedAt: now, occurredAt: now,
};

type Props = ComponentProps<typeof AccountMessages>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function connect() {
  const reply: NimiAppActivityRecord = {
    ...todo, source: { ...todo.source, kind: 'runtime-agent' }, agent: { agentRef: 'agr_exact', displayName: 'Sam' },
    activityId: 'act_reply', kind: 'activity', todoState: null, title: 'Reply', summary: 'From partner', objectRef: null,
    type: NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE,
  };
  const ended = deferred<void>();
  const updated = deferred<NimiAppActivityRecord>();
  const activity = {
    list: vi.fn(async ({ filter }) => ({
      records: filter.kind === 'todo' ? [{ ...todo, title: 'Old version', revision: 1, changeSeq: '9007199254740992' }] : [reply, todo],
      nextPageToken: null, baselineChangeSeq: todo.changeSeq,
    })),
    subscribe: vi.fn(async () => ({
      async *[Symbol.asyncIterator]() {
        const record = await Promise.race([updated.promise, ended.promise]);
        if (record) yield { kind: 'upsert', changeSeq: record.changeSeq, activityId: record.activityId, record };
        await ended.promise;
      },
      cancel: async () => ended.resolve(),
    })),
    markRead: vi.fn(async () => todo),
    open: vi.fn(async () => ({ outcome: 'unavailable', reason: 'source-not-ready' })),
  };
  const agents = { listReferences: vi.fn(async () => [
    { displayName: 'Sam', activityAgentRef: 'agr_other', agentBinding: 'other' },
    { displayName: 'Sam', activityAgentRef: 'agr_exact', agentBinding: 'original-binding' },
  ]) };
  return { activity, agents, updated, reply, client: { activity, agents } as unknown as Props['client'] };
}

let root: ReturnType<typeof createRoot>;
let router: ReturnType<typeof createMemoryRouter>;
let host: HTMLDivElement;
let update: (next: Props) => void;
const props: Props = { accountId: 'alice', locale: 'en', client: null, work: null, onOpenPartner: vi.fn(), onOpenWork: vi.fn() };
const card = (id: string) => document.querySelector<HTMLElement>(`[data-testid="home-message:${id}"]`)!;
async function click(text: string, parent: ParentNode = document) {
  const button = [...parent.querySelectorAll('button')].find(item => item.textContent?.includes(text));
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
}
async function mount(next: Props = props) {
  function Home() {
    const [current, setCurrent] = useState(next);
    update = setCurrent;
    return <AccountMessages {...current} />;
  }
  router = createMemoryRouter([
    { path: '/account', element: <Home /> }, { path: '/account/friends', element: <p>Friend requests</p> },
  ], { initialEntries: ['/account?lang=en'] });
  await act(async () => root.render(<RouterProvider router={router} />));
  await click('Messages');
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  realm.notifications.listNotifications.mockResolvedValue(emptyNotices);
  realm.generated.getMyPendingFriendRequests.mockResolvedValue({ items: [], nextCursor: null, total: 0 });
});
afterEach(() => {
  act(() => root.unmount());
  router.dispose();
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('keeps Realm usable without PC, joins by relationship and restores paged request position after Back', async () => {
  realm.generated.getMyPendingFriendRequests.mockImplementation(async ({ query }) => query.cursor
    ? { items: [request], total: 2, nextCursor: null }
    : { items: [{ ...request, relationshipId: 'first' }], total: 2, nextCursor: 'older' });
  realm.notifications.listNotifications.mockResolvedValue({ ...emptyNotices, items: [notification('new', 'current'), notification('old', 'retired')] });
  await mount();
  await click('More friend requests');
  expect(card('realm-notification:old')).toBeTruthy();
  expect(card('realm-notification:new')).toBeNull();
  expect(card('realm-request:current').dataset.unread).toBe('true');
  await click('Mark as read', card('realm-request:current'));
  expect(realm.notifications.markNotificationsRead.mock.calls[0]![0].body).toEqual({ ids: ['new'] });
  expect(card('realm-request:current').dataset.unread).toBe('false');
  expect(card('realm-notification:old').dataset.unread).toBe('true');
  await click('Pending 2+');
  await click('Review request', card('realm-request:current'));
  expect(router.state.location.pathname).toBe('/account/friends');
  expect(router.state.location.search).toBe('?view=received&lang=en');
  expect(realm.notifications.markNotificationsRead).toHaveBeenCalledTimes(1);
  await act(async () => { await router.navigate(-1); });
  expect(card('realm-request:current')).toBeTruthy();
  expect(card('realm-notification:old')).toBeNull();
});

it('keeps task interruption visible and retries the task feed', async () => {
  const retry = vi.fn();
  const { client } = connect();
  await mount({ ...props, client, work: { sessions: [], attentionItems: [], retry } });
  expect(document.body.textContent).toContain('Personal work updates stopped');
  expect(document.body.textContent).not.toContain('Pending 0');
  await click('Retry');
  expect(retry).toHaveBeenCalledOnce();
});

it('shows only the latest revision, keeps open and read separate, and opens original work without approval', async () => {
  const { client, activity } = connect();
  await mount({ ...props, client, work: { sessions: [job],
    attentionItems: [{ workSessionRef: 'original', attentionId: 'a', attentionKind: 'tool_approval', updatedAt: now, expiresAt: '' }] } });
  expect(document.body.textContent).not.toContain('Old version');
  expect(card('activity:act_reply')).toBeNull();
  expect(document.querySelectorAll('[data-testid="home-message:activity:act_task"]')).toHaveLength(1);
  await click('Open in app');
  expect(activity.open).toHaveBeenCalledExactlyOnceWith({ activityId: 'act_task' });
  expect(card('activity:act_task').textContent).toContain('online');
  expect(activity.markRead).not.toHaveBeenCalled();
  await click('Mark as read', card('activity:act_task'));
  expect(activity.markRead).toHaveBeenCalledExactlyOnceWith({ activityId: 'act_task', displayedRevision: 2 });
  await click('Pending 2');
  await click('Open work');
  expect(props.onOpenWork).toHaveBeenCalledExactlyOnceWith('original');
  expect(activity.markRead).toHaveBeenCalledTimes(1);
  expect(activity.subscribe).toHaveBeenCalledTimes(2);
});

it('routes replies by the active reference, never by display name or a stale client', async () => {
  const { client, agents, activity } = connect();
  await mount({ ...props, client });
  await click('View unread replies');
  expect(props.onOpenPartner).toHaveBeenCalledExactlyOnceWith('original-binding');
  expect(activity.markRead).not.toHaveBeenCalled();
  await click('Messages');
  await click('Mark as read', document.querySelector('[aria-label="Partner conversations"]')!);
  expect(activity.markRead).toHaveBeenCalledExactlyOnceWith({ activityId: 'act_reply', displayedRevision: 2 });
  const old = deferred<Awaited<ReturnType<typeof agents.listReferences>>>();
  agents.listReferences.mockReturnValueOnce(old.promise);
  await click('View unread replies');
  await act(async () => update({ ...props, accountId: 'new' }));
  await act(async () => old.resolve([{ displayName: 'Sam', activityAgentRef: 'agr_exact', agentBinding: 'obsolete' }]));
  expect(props.onOpenPartner).toHaveBeenCalledTimes(1);
  expect(card('activity:act_task')).toBeNull();
});

it('keeps a new app revision unread when an older read is pending and other sources remain actionable', async () => {
  const { client, activity, updated } = connect();
  const previous = deferred<NimiAppActivityRecord>();
  activity.markRead.mockReturnValueOnce(previous.promise);
  realm.notifications.listNotifications.mockResolvedValue({ ...emptyNotices, items: [notification('social', 'past')] });
  await mount({ ...props, client });
  await click('Mark as read', card('activity:act_task'));
  await click('Mark as read', card('realm-notification:social'));
  expect(realm.notifications.markNotificationsRead).toHaveBeenCalledTimes(1);
  await act(async () => updated.resolve({ ...todo, revision: 3, changeSeq: '9007199254740994', title: 'Revised plan' }));
  await act(async () => previous.resolve({ ...todo, userView: { unread: false, readThroughRevision: 2, needsAttention: false } }));
  expect(card('activity:act_task').textContent).toContain('Revised plan');
  expect(card('activity:act_task').dataset.unread).toBe('true');
  await click('Mark as read', card('activity:act_task'));
  expect(activity.markRead).toHaveBeenLastCalledWith({ activityId: 'act_task', displayedRevision: 3 });
});

it('keeps a confirmed notification read when an earlier foreground refresh finishes late', async () => {
  const page = { ...emptyNotices, items: [notification('seen', 'past')] };
  const stale = deferred<typeof page>();
  realm.notifications.listNotifications.mockResolvedValueOnce(page).mockReturnValueOnce(stale.promise);
  await mount();
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
  });
  expect(realm.notifications.listNotifications).toHaveBeenCalledTimes(2);
  await click('Mark as read', card('realm-notification:seen'));
  expect(card('realm-notification:seen').dataset.unread).toBe('false');
  await act(async () => stale.resolve({ ...page, items: [...page.items, notification('new', 'past')] }));
  expect(card('realm-notification:seen').dataset.unread).toBe('false');
  expect(card('realm-notification:new').dataset.unread).toBe('true');
});

it('does not show an empty state when only unread partner replies match', async () => {
  const { client, activity, reply } = connect();
  activity.list.mockImplementation(async ({ filter }) => ({
    records: filter.kind === 'todo' ? [] : [reply],
    nextPageToken: null, baselineChangeSeq: todo.changeSeq,
  }));
  await mount({ ...props, client, work: { sessions: [], attentionItems: [] } });
  await click('Unread');
  expect(document.body.textContent).toContain('View unread replies');
  expect(document.body.textContent).not.toContain('No matching messages.');
  await click('Pending');
  expect(document.body.textContent).toContain('No matching messages.');
});

it('does not turn a failed source into zero and keeps independent notifications readable', async () => {
  realm.generated.getMyPendingFriendRequests.mockRejectedValueOnce(new Error('offline'));
  realm.notifications.listNotifications.mockResolvedValue({ ...emptyNotices, items: [notification('old', 'expired')] });
  await mount();
  expect(document.body.textContent).toContain('Could not load friend requests');
  expect(document.body.textContent).not.toContain('Pending 0');
  expect(card('realm-notification:old')).toBeTruthy();
  await click('Retry');
  expect(document.body.textContent).not.toContain('Could not load friend requests');
});
