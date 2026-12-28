import type { NimiAppActivityRecord, NimiAppActivityViewSnapshot, RealmModel } from '@nimiplatform/kit/core/sdk-contract';

type HomeNotification = Pick<RealmModel<'NotificationDto'>, 'id' | 'type' | 'title' | 'body' | 'createdAt' | 'isRead' | 'target'> & {
  readonly actorId: string | null;
  readonly actorName: string;
  readonly actorAvatarUrl: string | null;
  readonly relationshipId?: string | null;
};

type FriendRequest = Readonly<{
  id: string;
  relationshipId: string | null;
  displayName: string | null;
  handle: string | null;
  avatarUrl: string | null;
  requestMessage?: string | null;
  requestedAt?: string;
}>;

type MessageBase = Readonly<{ key: string; groupKey: string; time: string | null }>;

export type HomeRealmMessage = MessageBase & Readonly<{
  sourceKind: 'realm';
  notifications: readonly HomeNotification[];
  request: FriendRequest | null;
}>;

export type HomeActivityMessage = MessageBase & Readonly<{
  sourceKind: 'app' | 'runtime-agent';
  record: NimiAppActivityRecord;
  time: string;
}>;

export type HomeWorkMessageSnapshot = Readonly<{
  retry?: () => void;
  sessions: readonly Readonly<{
    workSessionRef: string;
    title: string;
    status: string;
    updatedAt: string;
    agentBinding: string;
    archivedAt: string;
    handoffReceiver?: { readonly displayName: string };
    receiverOnline?: boolean;
  }>[];
  attentionItems: readonly Readonly<{
    attentionId: string;
    workSessionRef: string;
    attentionKind: string;
    expiresAt: string;
    updatedAt: string;
  }>[];
}>;

export type HomeWorkMessage = MessageBase & Readonly<{
  sourceKind: 'work';
  session: HomeWorkMessageSnapshot['sessions'][number];
  attention: HomeWorkMessageSnapshot['attentionItems'];
}>;

export type HomeSourceMessage = HomeRealmMessage | HomeActivityMessage | HomeWorkMessage;
export type HomeMessageFilter = 'all' | 'unread' | 'pending';

/** The current received listing owns requests. A historical event cannot recreate one. */
export function projectRealmMessages(notifications: readonly HomeNotification[], requests: readonly FriendRequest[]): HomeRealmMessage[] {
  const pending = new Map<string, HomeRealmMessage>();
  for (const request of requests) {
    if (!request.relationshipId) continue;
    pending.set(request.relationshipId, { key: `realm-request:${request.relationshipId}`, groupKey: 'realm',
      sourceKind: 'realm', request, notifications: [], time: request.requestedAt ?? null });
  }
  const history: HomeRealmMessage[] = [];
  // A continuation can overlap an earlier page after the user marked it read.
  const byId = new Map<string, HomeNotification>();
  for (const item of notifications) if (!byId.get(item.id)?.isRead) byId.set(item.id, item);
  for (const notification of byId.values()) {
    const request = notification.type === 'friend_request_received' && notification.relationshipId
      ? pending.get(notification.relationshipId) : undefined;
    if (request) pending.set(notification.relationshipId!, { ...request, notifications: [...request.notifications, notification] });
    else history.push({ key: `realm-notification:${notification.id}`, groupKey: 'realm', sourceKind: 'realm', request: null,
      notifications: [notification], time: notification.createdAt });
  }
  return [...pending.values(), ...history];
}

export function realmMessageAccount(message: HomeRealmMessage) {
  const notification = message.notifications[0];
  return message.request ? { id: message.request.id, name: message.request.displayName || message.request.handle || '', avatarUrl: message.request.avatarUrl }
    : { id: notification?.target?.accountId || notification?.actorId || null,
      name: notification?.actorName || '', avatarUrl: notification?.actorAvatarUrl || null };
}

/** Both carriers supply the SDK merge state. Its decimal change sequence also orders same-revision reads. */
export function mergeHomeActivities(
  state: { mergeRecord(record: NimiAppActivityRecord): boolean; list(): readonly NimiAppActivityRecord[] },
  snapshots: readonly NimiAppActivityViewSnapshot[],
) {
  for (const snapshot of snapshots) {
    for (const record of snapshot.records) state.mergeRecord(record);
  }
  return state.list();
}

/** A viewed reply catches up the earlier replies in that conversation alone. */
export function unreadConversationReplies(replies: readonly NimiAppActivityRecord[]) {
  const readThrough = new Map<string, string>();
  for (const record of replies) {
    if (record.userView.unread || !record.agent) continue;
    const ref = record.agent.agentRef;
    if (record.occurredAt > (readThrough.get(ref) ?? '')) readThrough.set(ref, record.occurredAt);
  }
  const byAgent = new Map<string, NimiAppActivityRecord[]>();
  for (const record of replies) {
    if (!record.userView.unread || !record.agent) continue;
    const ref = record.agent.agentRef;
    if (record.occurredAt < (readThrough.get(ref) ?? '')) continue;
    const group = byAgent.get(ref);
    if (group) group.push(record);
    else byAgent.set(ref, [record]);
  }
  return byAgent;
}

export function activityMessage(record: NimiAppActivityRecord): HomeActivityMessage {
  const key = `activity:${record.activityId}`;
  const groupKey = record.source.kind === 'app'
    ? `app:${record.source.sourceRef}`
    : record.agent ? `runtime-agent:${record.agent.agentRef}` : 'runtime-agent';
  return { key, groupKey, sourceKind: record.source.kind, time: record.occurredAt, record };
}

/** Only an admitted, unarchived work session can own an attention or progress card. */
export function projectWorkMessages(work: HomeWorkMessageSnapshot, now = Date.now()): HomeWorkMessage[] {
  const bySession = new Map<string, HomeWorkMessageSnapshot['attentionItems'][number][]>();
  for (const item of work.attentionItems) {
    if (item.expiresAt && Date.parse(item.expiresAt) <= now) continue;
    const items = bySession.get(item.workSessionRef);
    if (items) items.push(item);
    else bySession.set(item.workSessionRef, [item]);
  }
  return work.sessions.filter(session => !session.archivedAt).map(session => {
    const attention = bySession.get(session.workSessionRef) ?? [];
    const time = attention.reduce((latest, item) => Date.parse(item.updatedAt) > Date.parse(latest) ? item.updatedAt : latest, session.updatedAt);
    return { key: `work:${session.workSessionRef}`, groupKey: 'work', sourceKind: 'work', time, session, attention };
  });
}

export function sourcePending(message: HomeSourceMessage): boolean {
  if (message.sourceKind === 'realm') return Boolean(message.request);
  if (message.sourceKind === 'work') return message.attention.length > 0 || message.session.status === 'paused';
  return message.record.kind === 'todo' && message.record.todoState === 'open';
}

export function sourceUnread(message: HomeSourceMessage): boolean {
  if (message.sourceKind === 'realm') return message.notifications.some(item => !item.isRead);
  if (message.sourceKind === 'work') return false;
  return message.record.userView.unread;
}

export function pendingEvidence(count: number, complete: boolean) {
  return { count, more: !complete, known: complete || count > 0 };
}

export function factTime(message: MessageBase): number | null {
  if (!message.time) return null;
  const value = Date.parse(message.time);
  return Number.isFinite(value) ? value : null;
}

export function compareTimelineMessages(left: MessageBase, right: MessageBase): number {
  const leftTime = factTime(left);
  const rightTime = factTime(right);
  if (leftTime !== null && rightTime !== null && leftTime !== rightTime) return rightTime - leftTime;
  if (leftTime !== null && rightTime === null) return -1;
  if (leftTime === null && rightTime !== null) return 1;
  return left.key.localeCompare(right.key);
}
