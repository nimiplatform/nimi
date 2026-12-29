import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { loadHumanContactPage } from '../relationship/human-contact-data.js';
import { useMemo } from 'react';
import { readMediaDelivery } from '@nimiplatform/kit/features/media/headless';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ConversationTargetSummary } from '@nimiplatform/kit/features/chat/headless';
import type {
  NimiLocalAppAgentHandle,
  NimiLocalAppAgentReference,
  NimiLocalAppConversationClient,
  NimiAppActivityRecord,
} from '@nimiplatform/sdk/app';
import type { AgentLocalTargetSnapshot } from '../../bridge/runtime-bridge/types';
import { useAppStore, useHomeDestination, type AuthStatus } from '../../app-shell/providers/app-store';
import {
  collapseRealmHumanChatsToTargets,
  compareRealmHumanChatsByRecency,
  toRealmHumanTargetSummary,
} from '@nimiplatform/kit/features/chat/realm';
import { useRealmHumanChatData } from './data/realm-human-chat-data-context.js';
import { useHumanChatList } from './use-human-chat-list.js';
import { isConversationReply, unreadCompanionReplies } from '../home/home-app-activity-model.js';

// @nimi-authority: rule.nimi.desktop.shell-ui.chat-sides
export function visibleChatRailTargets(
  targets: readonly ConversationTargetSummary[], humanSide: boolean,
): ConversationTargetSummary[] {
  // Scrolling bounds the rail, not unread-dependent membership or a selected
  // item inserted into another conversation's chronological position.
  return targets.filter(target => target.source === (humanSide ? 'human' : 'agent'));
}

// @nimi-authority: rule.nimi.desktop.shell-ui.chat-sides
export function toRecentAgentTargets(references: readonly NimiLocalAppAgentReference[], records: readonly NimiAppActivityRecord[]): ConversationTargetSummary[] {
  const unread = unreadCompanionReplies(records);
  const latest = new Map<string, string>();
  for (const record of records) {
    if (!isConversationReply(record) || !record.agent) continue;
    const previous = latest.get(record.agent.agentRef);
    if (!previous || Date.parse(record.occurredAt) > Date.parse(previous)) latest.set(record.agent.agentRef, record.occurredAt);
  }
  return references.map(reference => ({
    ...toAgentReferenceTargetSummary(reference, unread.get(reference.activityAgentRef)?.length ?? 0),
    updatedAt: latest.get(reference.activityAgentRef) ?? null,
  })).sort((left, right) => (right.updatedAt ? Date.parse(right.updatedAt) : 0) - (left.updatedAt ? Date.parse(left.updatedAt) : 0)
    || left.title.localeCompare(right.title)
    || String(left.metadata?.agentBinding).localeCompare(String(right.metadata?.agentBinding)));
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function toAtHandle(value: unknown): string | null {
  const handle = normalizeText(value).replace(/^@+/, '');
  return handle ? `@${handle}` : null;
}

function nullableText(value: unknown): string | null {
  return normalizeText(value) || null;
}

export function toHumanFriendTargetSummary(
  friend: unknown,
  options: { unknownTitle?: string } = {},
): ConversationTargetSummary | null {
  if (!friend || typeof friend !== 'object') {
    return null;
  }
  const record = friend as Record<string, unknown>;
  if (record.isDeleted === true || Object.prototype.hasOwnProperty.call(record, 'isSource')
    || record.sourceRef != null
    || record.runtimeSourceRef != null
    || record.localAgentRef != null
    || record.sourceKind != null
    || record.sourceId != null
    || record.source != null) {
    return null;
  }
  const targetId = normalizeText(record.id);
  if (!targetId
    || targetId.startsWith('local-agent:')
    || targetId.startsWith('runtime-source:')) {
    return null;
  }
  const title = normalizeText(record.displayName)
    || normalizeText(record.name)
    || normalizeText(record.handle)
    || options.unknownTitle
    || 'Unknown';
  return {
    id: targetId,
    source: 'human',
    canonicalSessionId: '',
    title,
    handle: toAtHandle(record.handle),
    bio: normalizeText(record.bio) || null,
    avatarUrl: normalizeText(record.avatarUrl) || null,
    avatarResourceId: normalizeText(record.avatarResourceId) || null,
    avatarMedia: readMediaDelivery(record.avatarMedia),
    avatarFallback: title.charAt(0).toUpperCase() || 'H',
    previewText: null,
    updatedAt: null,
    unreadCount: 0,
    status: 'active',
    isOnline: null,
    metadata: {
      otherUserId: targetId,
      friendshipOnly: true,
      isFriend: true,
    },
  };
}

export function toHumanFriendTargets(
  friends: readonly unknown[],
  options: { unknownTitle?: string } = {},
): ConversationTargetSummary[] {
  const targets = new Map<string, ConversationTargetSummary>();
  for (const friend of friends) {
    const target = toHumanFriendTargetSummary(friend, options);
    if (target) targets.set(target.id, target);
  }
  return [...targets.values()].sort((left, right) => left.title.localeCompare(right.title));
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r031
export function mergeHumanChatTargetsWithFriendTargets(
  chatTargets: readonly ConversationTargetSummary[],
  friendTargets: readonly ConversationTargetSummary[],
): ConversationTargetSummary[] {
  const existingTargetIds = new Set(chatTargets.map((target) => target.id).filter(Boolean));
  const friendIds = new Set(friendTargets.map(target => target.id));
  return [
    ...chatTargets.map(target => {
      const isFriend = friendIds.has(target.id);
      return { ...target, metadata: { ...target.metadata, isFriend },
        previewText: isFriend ? target.previewText : null,
        bio: isFriend ? target.bio : null };
    }),
    ...friendTargets.filter((target) => !existingTargetIds.has(target.id)),
  ];
}

export function toAgentTargetSnapshotFromSummary(
  target: ConversationTargetSummary | null | undefined,
): AgentLocalTargetSnapshot | null {
  if (!target || target.source !== 'agent') {
    return null;
  }
  const metadata = target.metadata || {};
  const agentHandle = normalizeText(metadata.agentHandle);
  const conversationAnchorId = normalizeText(metadata.conversationAnchorId);
  const displayName = normalizeText(metadata.displayName) || normalizeText(target.title);
  if (!agentHandle || !conversationAnchorId || !displayName) return null;
  return {
    agentHandle,
    agentBinding: normalizeText(metadata.agentBinding) || undefined,
    conversationAnchorId,
    displayName,
    handle: normalizeText(target.handle),
    avatarUrl: nullableText(target.avatarUrl),
    worldId: null,
    worldName: null,
    bio: nullableText(target.bio),
    ownershipType: null,
    greeting: null,
    builtinDocsContext: null,
  };
}

export async function openAgentTargetSnapshotFromSummary(
  target: ConversationTargetSummary | null | undefined,
  conversation: Pick<NimiLocalAppConversationClient, 'open'>,
): Promise<AgentLocalTargetSnapshot | null> {
  if (!target || target.source !== 'agent') return null;
  const agentHandle = normalizeText(target.metadata?.agentHandle) as NimiLocalAppAgentHandle;
  if (!agentHandle) return null;
  const opened = await conversation.open({ agentHandle });
  return toAgentTargetSnapshotFromSummary({
    ...target,
    canonicalSessionId: opened.conversationAnchorId,
    metadata: {
      ...(target.metadata || {}),
      agentHandle,
      conversationAnchorId: opened.conversationAnchorId,
    },
  });
}

// @nimi-authority: rule.nimi.desktop.agent-projection.r025
export function toAgentReferenceTargetSummary(
  reference: NimiLocalAppAgentReference,
  unreadCount = 0,
): ConversationTargetSummary {
  return {
    id: reference.agentHandle,
    source: 'agent',
    canonicalSessionId: reference.agentHandle,
    title: reference.displayName,
    handle: null,
    bio: null,
    avatarUrl: reference.avatarUrl,
    avatarFallback: reference.displayName.charAt(0).toUpperCase() || 'A',
    previewText: null,
    updatedAt: null,
    unreadCount,
    status: 'active',
    isOnline: null,
    metadata: {
      agentHandle: reference.agentHandle,
      activityAgentRef: reference.activityAgentRef,
      agentBinding: reference.agentBinding,
      displayName: reference.displayName,
      avatarUrl: reference.avatarUrl,
    },
  };
}

// A refresh keeps the same account's last authenticated display projection.
// This selects cached data only; new reads still require authenticated status.
export function chatSidebarQueryAuthStatus(authStatus: AuthStatus, ownerUserId: string): AuthStatus {
  return authStatus === 'refresh-pending' && Boolean(ownerUserId.trim()) ? 'authenticated' : authStatus;
}

export function useChatSidebarData(
  authStatus: AuthStatus,
  options?: { friendsEnabled?: boolean },
) {
  const realmHumanChatData = useRealmHumanChatData();
  const sdk = useDesktopRendererSdk();
  const { t } = useTranslation();
  const ownerUserId = useAppStore((state) => normalizeText(state.auth.user?.id));
  const realmEnvironmentId = useAppStore((state) => state.auth.user?.realmEnvironmentId);
  const realmBaseUrl = useAppStore((state) => state.runtimeDefaults?.realm.realmBaseUrl);
  const authorizationRevision = useAppStore((state) => state.auth.authorizationRevision);
  const canRead = authStatus === 'authenticated' && Boolean(ownerUserId);
  const friendsEnabled = options?.friendsEnabled ?? true;

  const humanChatsQuery = useHumanChatList(authStatus);
  const position = useHomeDestination().chat;
  const selectedChatId = position?.mode === 'human' ? position.threadId : undefined;
  const selectedChat = useQuery({
    queryKey: ['human-chat-detail', selectedChatId, String(realmEnvironmentId ?? ''), ownerUserId],
    queryFn: ({ signal }) => realmHumanChatData.loadChatById(selectedChatId!, signal),
    enabled: canRead && Boolean(selectedChatId) && !humanChatsQuery.data?.items.some(chat => chat.id === selectedChatId),
  });

  const friends = useInfiniteQuery({
    queryKey: ['contacts', 'rail-friends', realmEnvironmentId, realmBaseUrl, ownerUserId, authorizationRevision],
    initialPageParam: '',
    queryFn: ({ pageParam }) => loadHumanContactPage(sdk.realm(), 'friends', pageParam, ''),
    getNextPageParam: page => page.nextCursor || undefined,
    enabled: canRead && friendsEnabled,
    staleTime: 30_000,
  });

  const humanTargets = useMemo(() => {
    const listed = humanChatsQuery.data?.items ?? [];
    const allChats = selectedChat.data && !listed.some(chat => chat.id === selectedChat.data.id) ? [...listed, selectedChat.data] : listed;
    const sorted = [...allChats].sort(compareRealmHumanChatsByRecency);
    const collapsed = collapseRealmHumanChatsToTargets(sorted);
    const chatTargets = collapsed.map((chat) => toRealmHumanTargetSummary(chat, {
      recalledMessageLabel: t('ChatTimeline.recalled'),
      attachmentUnavailableLabel: t('ChatTimeline.attachmentUnavailable'),
      noMessagesFallback: t('Chat.noMessages', { defaultValue: 'No messages yet' }),
      unknownTitle: t('Common.unknown', { defaultValue: 'Unknown' }),
    }));
    const friendTargets = toHumanFriendTargets(friends.data?.pages.flatMap(page => page.items) ?? [], {
      unknownTitle: t('Common.unknown', { defaultValue: 'Unknown' }),
    });
    return mergeHumanChatTargetsWithFriendTargets(chatTargets, friendTargets);
  }, [humanChatsQuery.data, selectedChat.data, friends.data, t]);

  return { humanTargets, humans: humanChatsQuery, friends };
}
