import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createNimiAppActivityView, NimiAppActivityMergeState, NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE,
  type NimiAppActivityView, type NimiAppActivityViewSnapshot, type NimiAppRuntimeClient,
} from '@nimiplatform/sdk/app';
import {
  fetchNimiRealmPendingFriendRequests, loadNimiRealmNotifications,
  markNimiRealmNotificationsRead, toNimiRealmNotificationListView,
} from '@nimiplatform/sdk/realm';
import {
  activityMessage, mergeHomeActivities, projectRealmMessages, unreadConversationReplies, type HomeRealmMessage,
} from '@nimiplatform/home-shell-ui/messages';
import { createWebAccountRealm } from './browser-realm.js';
import { onAccountForeground } from './account-foreground.js';

const initialActivity: NimiAppActivityViewSnapshot = {
  status: 'loading', records: [], complete: false, hasMore: false, error: null,
};

// The same two public views as Desktop. Their SDK subscriptions own relisting,
// cursors, change ordering and removal. No activity data survives a client change.
export function useAccountActivities(client: NimiAppRuntimeClient | null) {
  const views = useRef<{ pending: NimiAppActivityView; recent: NimiAppActivityView } | null>(null);
  const [pending, setPending] = useState(initialActivity);
  const [recent, setRecent] = useState(initialActivity);
  useEffect(() => {
    if (!client) return;
    const activity = client.activity;
    const pending = createNimiAppActivityView({ activity, filter: { kind: 'todo', todoStates: ['open'] }, onUpdate: setPending });
    const recent = createNimiAppActivityView({ activity, maxRecords: 300, onUpdate: setRecent });
    views.current = { pending, recent };
    pending.start();
    recent.start();
    return () => {
      views.current = null;
      void Promise.allSettled([pending.stop(), recent.stop()]);
    };
  }, [client]);
  const { messages, replies } = useMemo(() => {
    const records = mergeHomeActivities(new NimiAppActivityMergeState(), [pending, recent]);
    const reply = (record: typeof records[number]) => record.source.kind === 'runtime-agent'
      && record.type === NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE;
    return {
      messages: records.filter(record => !reply(record)).map(activityMessage),
      replies: unreadConversationReplies(records.filter(reply)),
    };
  }, [pending, recent]);
  return { pending, recent, messages, replies, views };
}

type Page<T> = { items: readonly T[]; nextCursor: string | null };

function useRealmPages<T>(read: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T>>, initialPages: number) {
  const [page, setPage] = useState<Page<T> | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  const pages = useRef(initialPages);
  const load = useCallback(async (continuation?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      let next = await read(continuation, controller.signal);
      let count = 1;
      // Re-entering a paginated list restores its position from fresh owner pages.
      while (!continuation && !controller.signal.aborted && next.nextCursor && count < pages.current) {
        const following = await read(next.nextCursor, controller.signal);
        next = { items: [...next.items, ...following.items], nextCursor: following.nextCursor };
        count++;
      }
      if (controller.signal.aborted) return;
      pages.current = continuation ? pages.current + 1 : count;
      setPage(previous => continuation && previous
        ? { items: [...previous.items, ...next.items], nextCursor: next.nextCursor } : next);
    } catch {
      if (controller.signal.aborted) return;
      if (!continuation) setPage(null);
      setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [read]);
  useEffect(() => {
    void load();
    const stop = onAccountForeground(() => void load());
    return () => { stop(); request.current?.abort(); };
  }, [load]);
  return {
    page, loading, failed, pages: pages.current,
    complete: !loading && !failed && page?.nextCursor === null,
    loadMore: () => { if (page?.nextCursor) void load(page.nextCursor); },
    retry: () => void load(),
  };
}

export function useAccountRealmMessages(accountId: string, requestPages: number, noticePages: number) {
  const realm = useMemo(() => createWebAccountRealm(accountId), [accountId]);
  const requests = useRealmPages(useCallback(async (cursor, signal) => {
    const page = await fetchNimiRealmPendingFriendRequests(realm, () => {}, {
      direction: 'received', cursor, limit: 30,
    }, { signal });
    return { items: page.items.map(person => ({ ...person, id: person.userId })), nextCursor: page.nextCursor };
  }, [realm]), requestPages);
  const notices = useRealmPages(useCallback(async (cursor, signal) =>
    toNimiRealmNotificationListView(await loadNimiRealmNotifications(realm, { limit: 30, cursor }, { signal }), '', ''),
  [realm]), noticePages);
  // A list started before Realm confirmed a read may still return the old flag.
  // These confirmations live only as long as this account's open drawer.
  const [confirmedReads, setConfirmedReads] = useState<ReadonlySet<string>>(() => new Set());
  const items = notices.page?.items.map(item => confirmedReads.has(item.id) ? { ...item, isRead: true } : item);
  const messages = projectRealmMessages(items ?? [], requests.page?.items ?? []);
  async function markRead(message: HomeRealmMessage) {
    const ids = message.notifications.filter(item => !item.isRead).map(item => item.id);
    if (!ids.length) return;
    await markNimiRealmNotificationsRead(realm, { ids });
    setConfirmedReads(previous => new Set([...previous, ...ids]));
  }
  return { messages, requests, notices, markRead };
}
