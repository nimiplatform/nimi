import { useEffect, useRef, useState } from 'react';
import { useLocation, useMatch, useNavigate } from 'react-router-dom';
import { Bell, LayoutGrid, MessageCircle, UsersRound } from 'lucide-react';
import { Avatar, Button, InlineAlert, LoadingSkeleton, OverlayShell, PillTabs, StatusBadge } from '@nimiplatform/kit/ui';
import {
  compareTimelineMessages, HomeMessageRow, HomeWorkMessageCard, pendingEvidence, realmMessageAccount,
  sourcePending, sourceUnread, useWorkMessages,
  type HomeMessageFilter, type HomeSourceMessage, type HomeWorkMessageSnapshot,
} from '@nimiplatform/home-shell-ui/messages';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { withLocaleQuery, type WebLocale } from '../shared/locale.js';
import { useAccountActivities, useAccountRealmMessages } from './account-messages-sources.js';

type Props = {
  accountId: string;
  locale: WebLocale;
  client: NimiAppRuntimeClient | null;
  work: HomeWorkMessageSnapshot | null;
  pendingReceivedCount?: number | null;
  onOpenWork: (ref: string) => void;
  onOpenPartner: (agentBinding: string) => void;
};

type Position = {
  filter: HomeMessageFilter;
  requestPages: number;
  noticePages: number;
  offset: number;
};

const initial: Position = { filter: 'all', requestPages: 1, noticePages: 1, offset: 0 };
type Activities = ReturnType<typeof useAccountActivities>;
type Notice = { text: string; tone: 'info' | 'warning' };

/** The drawer and source readers are discarded together on account or PC changes. */
export default function AccountMessages(props: Props) {
  const [scope, setScope] = useState({ client: props.client, account: props.accountId, version: 0 });
  if (scope.client !== props.client || scope.account !== props.accountId) {
    setScope({ client: props.client, account: props.accountId, version: scope.version + 1 });
  }
  return <MessageEntry key={scope.version} {...props} />;
}

function MessageEntry(props: Props) {
  const { locale, client, work, pendingReceivedCount } = props;
  const zh = locale === 'zh';
  const location = useLocation();
  const navigate = useNavigate();
  const overview = useMatch('/account');
  const position: Position | null = overview && location.state?.homeMessages;
  const activities = useAccountActivities(client);
  const workMessages = useWorkMessages(work);
  const signal = Boolean(pendingReceivedCount || activities.replies.size
    || activities.messages.some(message => sourceUnread(message) || sourcePending(message))
    || workMessages.some(sourcePending));
  const title = zh ? '消息与待办' : 'Messages';
  const change = (homeMessages: Position | null) => navigate(
    { pathname: location.pathname, search: location.search, hash: location.hash },
    { replace: true, state: { ...location.state, homeMessages } },
  );
  return <>
    <button type="button" className="home-attention" aria-expanded={Boolean(position)}
      onClick={() => void change(position ? null : initial)}>
      <span className="relative">
        <Bell size={14} aria-hidden="true" />
        {signal && <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-[var(--nimi-action-primary-bg)]" />}
      </span>
      {title}
      {signal && <span className="sr-only">{zh ? '有新消息或待办' : 'New messages or pending items'}</span>}
    </button>
    {position && <OverlayShell open kind="drawer" side="right" size="sm" onClose={() => void change(null)}
      title={title} closeLabel={zh ? '关闭' : 'Close'} contentClassName="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 py-2">
      <MessageList {...props} activities={activities} workMessages={workMessages} position={position} change={change} />
    </OverlayShell>}
  </>;
}

function MessageList({ accountId, client, locale, work, activities, workMessages, position, change, onOpenWork, onOpenPartner }: Props & {
  activities: Activities;
  workMessages: ReturnType<typeof useWorkMessages>;
  position: Position;
  change: (position: Position | null) => void | Promise<void>;
}) {
  const zh = locale === 'zh';
  const navigate = useNavigate();
  const list = useRef<HTMLDivElement>(null);
  const live = useRef(false);
  const { filter } = position;
  const { requests, notices, messages: social, markRead } = useAccountRealmMessages(accountId, position.requestPages, position.noticePages);
  const { pending, recent, replies, views } = activities;
  const [actions, setActions] = useState<Record<string, 'busy' | Notice | undefined>>({});
  const messages = [...social, ...activities.messages, ...workMessages];
  const workReady = Boolean(work && !work.retry);
  const summary = pendingEvidence(messages.filter(sourcePending).length, requests.complete && pending.complete && workReady);
  const visible = messages.filter(message => filter === 'all' || (filter === 'unread' ? sourceUnread(message) : sourcePending(message)))
    .sort(compareTimelineMessages);
  const showReplies = replies.size > 0 && filter !== 'pending';
  const empty = !visible.length && !showReplies;
  const view = filter === 'pending' ? pending : recent;
  const incomplete = !requests.complete || !view.complete || (filter !== 'pending' && !notices.complete)
    || (filter !== 'unread' && !workReady);
  const loading = requests.loading || notices.loading || client && view.status === 'loading';
  const failedApp = client && (pending.status === 'unavailable' || recent.status === 'unavailable' || pending.error || recent.error);
  const restored = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    if (!list.current || loading || restored.current) return;
    restored.current = true;
    list.current.scrollTop = position.offset;
  }, [loading, position.offset]);

  async function perform(id: string, action: () => Promise<void | Notice>, failure: string) {
    if (actions[id] === 'busy') return;
    setActions(current => ({ ...current, [id]: 'busy' }));
    let result: void | Notice;
    try { result = await action(); }
    catch { result = { text: failure, tone: 'warning' }; }
    if (live.current) setActions(current => ({ ...current, [id]: result || undefined }));
  }
  const readError = zh ? '无法标记已读，请重试。' : 'Could not mark this as read. Try again.';
  const read = (message: HomeSourceMessage) => void perform(message.key, async () => {
    if (message.sourceKind === 'realm') await markRead(message);
    else if (message.sourceKind !== 'work' && client) {
      await client.activity.markRead({ activityId: message.record.activityId, displayedRevision: message.record.revision });
    }
  }, readError);

  async function reviewRequests() {
    await change({ filter, requestPages: requests.pages, noticePages: notices.pages, offset: list.current?.scrollTop ?? 0 });
    if (live.current) void navigate(withLocaleQuery('/account/friends?view=received', locale));
  }
  const retry = (action: () => void) => <Button size="sm" tone="ghost" onClick={action}>{zh ? '重试' : 'Retry'}</Button>;
  const more = (action: () => void, label: string) => <Button size="sm" tone="secondary" onClick={action}>{label}</Button>;
  return <>
    <PillTabs size="sm" ariaLabel={zh ? '消息筛选' : 'Message filter'} value={filter}
      onValueChange={value => {
        if (list.current) list.current.scrollTop = 0;
        void change({ ...initial, filter: value as HomeMessageFilter });
      }}
      items={[
        { value: 'all', label: zh ? '全部' : 'All' }, { value: 'unread', label: zh ? '未读' : 'Unread' },
        { value: 'pending', label: (zh ? '待办' : 'Pending') + (summary.known ? ` ${summary.count}${summary.more ? '+' : ''}` : '') },
      ]} />
    <div ref={list} className="flex min-h-0 flex-col gap-2.5 overflow-y-auto pb-4">
      {!client && <p className="text-xs text-[var(--nimi-text-secondary)]">
        {zh ? '连接主电脑后，可查看伙伴回复、应用消息和个人工作。' : 'Connect your primary PC to see partner replies, app activity and personal work.'}
      </p>}
      {client && work?.retry && filter !== 'unread' && <InlineAlert tone="warning" action={retry(work.retry)}>
        {zh ? '个人工作更新已中断，可能还有待办。' : 'Personal work updates stopped. Pending actions may be missing.'}
      </InlineAlert>}
      {client && !work && filter !== 'unread' && <p role="status" className="text-xs text-[var(--nimi-text-secondary)]">
        {zh ? '暂时无法确认个人工作的进展和待办。' : 'Personal work updates and pending actions are unavailable.'}
      </p>}
      {requests.failed && <InlineAlert tone="warning" action={retry(requests.retry)}>
        {zh ? '无法读取好友请求。' : 'Could not load friend requests.'}
      </InlineAlert>}
      {notices.failed && <InlineAlert tone="warning" action={retry(notices.retry)}>
        {zh ? '无法读取通知。' : 'Could not load notifications.'}
      </InlineAlert>}
      {Boolean(failedApp) && <InlineAlert tone="warning" action={retry(() => {
        views.current?.pending.relist();
        views.current?.recent.relist();
      })}>{zh ? '无法完整读取应用消息和伙伴回复。' : 'Some app activity and partner replies are unavailable.'}</InlineAlert>}
      {client && showReplies && (
        <section aria-label={zh ? '伙伴对话' : 'Partner conversations'} className="flex flex-col gap-1">
          {[...replies].map(([ref, records]) => {
            const latest = records[0]!;
            const action = actions[ref];
            return <div key={ref} className="flex flex-wrap items-center justify-between gap-1">
              <Button size="sm" tone="ghost" disabled={action === 'busy'} leadingIcon={<MessageCircle size={16} />}
                onClick={() => void perform(ref, async () => {
                  const partner = (await client.agents.listReferences()).find(item => item.activityAgentRef === ref);
                  if (!partner) throw new Error('partner-unavailable');
                  if (live.current) { void change(null); onOpenPartner(partner.agentBinding); }
                }, zh ? '无法打开这位伙伴的原对话。' : 'This partner conversation is unavailable.')}>
                {latest.agent!.displayName} · {zh ? '查看未读回复' : 'View unread replies'}
              </Button>
              <Button size="sm" tone="ghost" disabled={action === 'busy'} onClick={() => void perform(ref, async () => {
                await client.activity.markRead({ activityId: latest.activityId, displayedRevision: latest.revision });
              }, readError)}>{zh ? '标记已读' : 'Mark as read'}</Button>
              <p className="w-full line-clamp-2 px-2 text-xs text-[var(--nimi-text-secondary)]">{latest.summary || latest.title}</p>
              {action && action !== 'busy' && <p role="status" className="text-xs text-[var(--nimi-status-warning)]">{action.text}</p>}
            </div>;
          })}
        </section>
      )}
      {visible.map(message => {
        const time = message.time && <time dateTime={message.time} className="text-xs tabular-nums text-[var(--nimi-text-muted)]">
          {new Date(message.time).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
        </time>;
        if (message.sourceKind === 'work') {
          return <HomeWorkMessageCard key={message.key} message={message} time={time} zh={zh}
            onOpen={() => { void change(null); onOpenWork(message.session.workSessionRef); }} />;
        }
        const action = actions[message.key];
        const common = {
          id: message.key, busy: action === 'busy', time, notice: action !== 'busy' ? action : undefined,
          unreadLabel: sourceUnread(message) ? zh ? '未读' : 'Unread' : undefined,
          markRead: sourceUnread(message) ? { label: zh ? '标记已读' : 'Mark as read', onClick: () => read(message) } : undefined,
        };
        if (message.sourceKind === 'realm') {
          const sender = realmMessageAccount(message);
          const notification = message.notifications[0];
          const source = sender.name || (zh ? '好友与账号' : 'People & account');
          const title = message.request ? zh ? '发来好友请求' : 'Sent you a friend request' : notification!.title;
          return <HomeMessageRow key={message.key} {...common}
            source={source} title={title} icon={<Avatar src={sender.avatarUrl} alt="" fallback={<UsersRound size={17} />} size="md" />}
            summary={message.request ? message.request.requestMessage : notification?.body}
            badges={message.request && <StatusBadge tone="info">{zh ? '待处理' : 'Needs action'}</StatusBadge>}
            open={message.request ? { label: zh ? '查看请求' : 'Review request', onClick: () => void reviewRequests() } : undefined} />;
        }
        const record = message.record;
        const app = record.source.kind === 'app';
        const source = app ? record.source.displayName || record.source.appId : record.agent?.displayName;
        const name = source || (zh ? '未知来源' : 'Unknown source');
        const open = app && record.objectRef !== null && client ? {
          label: zh ? '在应用中打开' : 'Open in app', external: true,
          onClick: () => void perform(message.key, async () => {
            const result = await client.activity.open({ activityId: record.activityId });
            if (result.outcome === 'opened') return { tone: 'info',
              text: zh ? '原应用已打开这条内容。' : 'The source app opened this item.' };
            return { tone: 'warning', text: result.reason === 'object-unavailable'
              ? zh ? '原内容已不可用。' : 'This item is unavailable.'
              : zh ? '原应用未能打开这条内容，请检查应用是否在线。' : 'Check that the source app is online and try again.' };
          }, zh ? '无法打开原应用。' : 'Could not open the source app.'),
        } : undefined;
        const status = record.todoState === 'open' ? zh ? '待处理' : 'Open'
          : record.todoState === 'completed' ? zh ? '已完成' : 'Completed' : zh ? '已取消' : 'Cancelled';
        return <HomeMessageRow key={message.key} {...common} title={record.title} summary={record.summary}
          source={app && record.agent ? `${name} · ${record.agent.displayName}` : name}
          icon={<Avatar alt="" size="md" shape="rounded" fallback={<LayoutGrid size={17} />} />}
          open={open}
          details={app && !record.source.available && <p className="text-xs text-[var(--nimi-status-warning)]">
            {zh ? '原应用已不可用。' : 'The source app is unavailable.'}
          </p>}
          badges={record.todoState && <StatusBadge tone={record.todoState === 'open' ? 'info' : 'neutral'}>{status}</StatusBadge>} />;
      })}
      {loading && empty && <LoadingSkeleton lines={2} label={zh ? '加载中' : 'Loading'} />}
      {!loading && (empty || incomplete) && <p className="text-center text-xs text-[var(--nimi-text-secondary)]" role="status">
        {incomplete ? zh ? '当前仅显示已加载的消息。' : 'Showing only the messages loaded so far.'
          : zh ? '没有符合筛选条件的消息。' : 'No matching messages.'}
      </p>}
      {requests.page?.nextCursor && !requests.loading && more(requests.loadMore, zh ? '更多好友请求' : 'More friend requests')}
      {notices.page?.nextCursor && !notices.loading && more(notices.loadMore, zh ? '更多通知' : 'More notifications')}
      {view.hasMore && more(() => views.current?.[filter === 'pending' ? 'pending' : 'recent'].loadMore(), zh ? '更多应用消息' : 'More app activity')}
    </div>
  </>;
}
