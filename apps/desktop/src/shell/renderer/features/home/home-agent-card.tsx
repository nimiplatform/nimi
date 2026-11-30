import { unreadCompanionReplies } from './home-app-activity-model.js';
import { homePartnerDraftKey } from './home-partner-draft.js';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { useAppStore, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { Avatar } from '@nimiplatform/kit/ui';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { fetchLocalAgentList, localAgentListQueryKey, type LocalAgentListItem } from '../agents/local-agent-list-model.js';
import { resolveCurrentPartnerSource } from '../source-detail/data/realm-source-detail-data.js';
import {
  fetchHomeRecentChatPartners,
  normalizeHomeConversationTitle,
  withRecentChatUnread,
  type HomeRecentChatPartner,
} from './home-recent-conversations-model.js';
import { useHomeAppActivity } from '../system-entry/system-entry-context.js';

export type HomeAgentCardState = 'loading' | 'none' | 'unavailable' | 'ready';

export const HOME_RECENT_CONVERSATIONS_LIMIT = 5;

// @nimi-authority: rule.nimi.platform.ui-design-system.media-delivery
export function PartnerAvatar({
  displayName,
  avatarUrl,
  media,
  className = 'size-10 text-sm',
  sizes = '40px',
}: Pick<HomeRecentChatPartner, 'displayName' | 'avatarUrl' | 'media'> & { className?: string; sizes?: string }) {
  const asset = media?.assets.avatar ?? media?.assets.portrait ?? media?.assets.referenceImage ?? media?.assets.profileCover;
  const externalUrl = asset?.externalUrl ?? media?.external.avatarUrl ?? media?.external.portraitUrl
    ?? media?.external.referenceImageUrl ?? media?.external.profileCoverUrl ?? avatarUrl;
  const purposes = asset?.delivery?.images.map((set) => set.purpose) ?? [];
  const purpose = (['avatar', 'card', 'detail', 'hero'] as const).find((value) => purposes.includes(value)) ?? 'avatar';
  return (
    <Avatar
      alt={displayName}
      size="md"
      tone="accent"
      className={`${className} shrink-0 shadow-[var(--nimi-elevation-base)]`}
      fallback={(
        <MediaImage
          delivery={asset?.delivery}
          externalUrl={externalUrl}
          purpose={purpose}
          sizes={sizes}
          alt={displayName}
          className="flex h-full w-full items-center justify-center object-cover"
          fallback={<span aria-hidden="true">{[...displayName.trim()][0] || '?'}</span>}
        />
      )}
    />
  );
}

export function RecentPartnerAvatar({ partner, size = 'md' }: { partner: HomeRecentChatPartner; size?: 'xs' | 'md' | 'lg' }) {
  const sizeClass = size === 'xs'
    ? 'size-5 text-[10.5px]'
    : size === 'lg'
      ? 'size-12 text-base'
      : 'size-10 text-sm';
  const sizesAttr = size === 'xs' ? '20px' : size === 'lg' ? '48px' : '40px';
  const dotClass = size === 'xs'
    ? 'absolute -right-0.5 -top-0.5 size-2 rounded-full bg-[var(--nimi-action-primary-bg)] ring-[1.5px] ring-[var(--nimi-surface-card)]'
    : 'absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-[var(--nimi-action-primary-bg)] ring-2 ring-[var(--nimi-surface-card)]';
  return (
    <span className="relative inline-flex shrink-0">
      <PartnerAvatar
        displayName={partner.displayName}
        avatarUrl={partner.avatarUrl}
        media={partner.media}
        className={sizeClass}
        sizes={sizesAttr}
      />
      {partner.hasUnread ? (
        <span
          className={dotClass}
          data-testid={`home-recent-chat-unread:${partner.localAgentRef}`}
          aria-hidden="true"
        />
      ) : null}
    </span>
  );
}

export function hasConversationHistory(partner: HomeRecentChatPartner): boolean {
  return Boolean(partner.lastMessageText || normalizeHomeConversationTitle(partner.conversationTitle) || partner.updatedAtMs !== null);
}

function sameDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

/** Shared live controller for Home partner conversations (Runtime truth + Realm artwork + saved drafts). */
export function useHomeRecentPartners(active = true, maxPartners = HOME_RECENT_CONVERSATIONS_LIMIT) {
  const activity = useHomeAppActivity();
  const navigation = useHomeNavigation();
  const bindings = useDesktopRendererBindings();
  const i18n = useDesktopI18nResource();
  const { t } = useTranslation();
  const authStatus = useAppStore((state) => state.auth.status);
  const ownerUserId = useAppStore((state) => String(state.auth.user?.id || '').trim());
  const realmBaseUrl = useAppStore((state) => state.runtimeDefaults?.realm.realmBaseUrl ?? '');
  const authorizationRevision = useAppStore((state) => state.auth.authorizationRevision);
  const homePartnerDrafts = useAppStore((state) => state.homePartnerDrafts);
  const enabled = active && authStatus === 'authenticated' && Boolean(ownerUserId);

  const agents = useQuery({
    queryKey: localAgentListQueryKey(ownerUserId),
    queryFn: () => fetchLocalAgentList(ownerUserId, bindings.sdk),
    enabled,
    staleTime: 30_000,
  });
  const agentList = agents.data ?? [];
  const agentItemsByRef = useMemo(
    () => new Map(agentList.map((item) => [item.localAgentRef, item])),
    [agentList],
  );
  const recent = useQuery({
    queryKey: ['home-recent-chat-partners', ownerUserId, agentList.map((item) => item.localAgentRef).join(',')],
    queryFn: () => fetchHomeRecentChatPartners({ ownerUserId, sdk: bindings.sdk, agents: agentList }),
    enabled: enabled && agentList.length > 0,
    staleTime: 30_000,
  });
  const partners: readonly HomeRecentChatPartner[] = recent.data
    ? withRecentChatUnread(recent.data, activity.recent.records)
    : recent.isError
      ? agentList.map((item) => ({
          localAgentRef: item.localAgentRef,
          displayName: item.displayName,
          avatarUrl: null,
          lastMessageText: null,
          previewUnavailable: true,
          conversationTitle: null,
          updatedAtMs: null,
          hasUnread: false,
        }))
      : [];
  const partnersPending = enabled && agentList.length > 0 && recent.isPending;

  const artwork = useQueries({
    queries: partners.slice(0, maxPartners).map((partner) => {
      const sourceRef = agentItemsByRef.get(partner.localAgentRef)?.sourceRef;
      return {
        queryKey: ['partner-current-source', ownerUserId, `${realmBaseUrl}:${authorizationRevision}`, partner.localAgentRef, sourceRef],
        queryFn: () => resolveCurrentPartnerSource(bindings.sdk.realm(), sourceRef!),
        enabled: enabled && Boolean(sourceRef),
        staleTime: 60_000,
        retry: false,
      };
    }),
  });
  const partnersWithArtwork = partners.map((partner, index) => ({
    ...partner,
    media: artwork[index]?.data?.media,
  }));

  const draftByPartner = useMemo(() => {
    const map: Record<string, string> = {};
    for (const partner of partners.slice(0, maxPartners)) {
      const scope = JSON.stringify(['home', realmBaseUrl, partner.localAgentRef]);
      const key = homePartnerDraftKey(ownerUserId, scope);
      const saved = key ? homePartnerDrafts[key] : undefined;
      if (saved) map[partner.localAgentRef] = saved;
    }
    return map;
  }, [partners, maxPartners, realmBaseUrl, ownerUserId, homePartnerDrafts]);

  const formatTime = useCallback((updatedAtMs: number): string => {
    const date = new Date(updatedAtMs);
    const now = new Date(i18n.now());
    const time = i18n.formatDate(updatedAtMs, { hour: '2-digit', minute: '2-digit' });
    if (sameDay(date, now)) {
      return time;
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay(date, yesterday)) {
      return t('runtimeConfig.overview.recentChats.yesterdayAt', { time });
    }
    if (date.getFullYear() === now.getFullYear()) {
      return i18n.formatDate(updatedAtMs, { month: 'short', day: 'numeric' });
    }
    return i18n.formatDate(updatedAtMs, { year: 'numeric', month: 'short', day: 'numeric' });
  }, [i18n, t]);

  const openConversation = useCallback(async (selectedItem: LocalAgentListItem | null | undefined, initialComposerText?: string) => {
    if (!selectedItem) return;
    const activityRef = partners.find((partner) => partner.localAgentRef === selectedItem.localAgentRef)?.activityAgentRef;
    const reply = !initialComposerText && activityRef
      ? unreadCompanionReplies(activity.recent.records).get(activityRef)?.find((record) => record.key.startsWith('turn:'))
      : undefined;
    await navigation.push({
      id: 'contacts',
      partnerChat: {
        localAgentRef: selectedItem.localAgentRef,
        ...(reply ? { turnId: reply.key.slice('turn:'.length) } : {}),
        ...(initialComposerText?.trim()
          ? { draft: { text: initialComposerText, source: JSON.stringify(['home', realmBaseUrl, selectedItem.localAgentRef]) } }
          : {}),
      },
    });
  }, [navigation, realmBaseUrl, partners, activity.recent.records]);

  const state: HomeAgentCardState = !enabled || agents.isPending
    ? 'loading'
    : agents.isError
      ? 'unavailable'
      : agentList.length > 0
        ? 'ready'
        : 'none';

  return {
    ownerUserId,
    state,
    partners: partnersWithArtwork,
    partnersPending,
    formatTime,
    draftByPartner,
    onOpenChatWithDraft: (partnerId: string, text: string) =>
      void openConversation(agentItemsByRef.get(partnerId), text).catch((error) =>
        emitFeedbackToast({ kind: 'error', message: String(error) }),
      ),
    onOpenPartner: (id: string) =>
      void openConversation(agentItemsByRef.get(id)).catch((error) =>
        emitFeedbackToast({ kind: 'error', message: String(error) }),
      ),
    onManagePartner: (id: string) => {
      void navigation.push({ id: 'contacts', contactView: 'partners', partner: { localAgentRef: id } });
    },
    onOpenAll: () => {
      void navigation.push({ id: 'contacts', contactView: 'partners' });
    },
    onExplore: () => {
      void navigation.push({ id: 'explore', exploreSearchKind: 'characters' });
    },
  };
}
