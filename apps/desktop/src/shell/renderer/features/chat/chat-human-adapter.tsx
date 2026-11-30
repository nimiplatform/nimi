import { isDeletedChatPeer, useHumanChatList } from './use-human-chat-list.js';
import { useHumanContactAdmission } from './chat-human-contact-admission.js';
import { Suspense, lazy, useMemo } from 'react';
import { createReadyConversationSetupState } from '@nimiplatform/kit/features/chat/headless';
import {
  collapseRealmHumanChatsToTargets,
  compareRealmHumanChatsByRecency,
  getRealmHumanChatTitle,
  getRealmHumanTargetId,
  resolveCanonicalRealmHumanChatId,
  toRealmHumanConversationThreadSummary,
  toRealmHumanTargetSummary,
  type RealmChatViewDto,
} from '@nimiplatform/kit/features/chat/realm';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { InlineAlert } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import type { DesktopI18nResource } from '../../i18n/desktop-i18n.js';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';
import { logRendererEvent } from '@nimiplatform/kit/telemetry';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import { useRealmHumanChatData } from './data/realm-human-chat-data-context.js';
import {
  HumanCanonicalComposer,
  useHumanCanonicalConversationSurface,
} from './chat-human-canonical-components';
import type { DesktopConversationModeHost } from './chat-shared-mode-host-types';
import { useAppStore, type AuthStatus } from '../../app-shell/providers/app-store';
import setupLogoImage from '../../assets/logo.png';

const ChatSettingsPanel = lazy(async () => {
  const mod = await import('./chat-shared-settings-panel');
  return { default: mod.ChatSettingsPanel };
});

type UseHumanConversationModeHostInput = {
  authStatus: AuthStatus;
  selectedChatId: string | null;
  setSelectedChatId: (chatId: string | null) => void;
  onOpenThread?: (threadId: string) => void;
  initialDraftText?: string | null;
  onConsumeInitialDraft?: () => void;
};

function formatHumanChatTime(
  isoString: string | null | undefined,
  i18n: DesktopI18nResource,
): string {
  if (!isoString) {
    return '';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const diffMs = i18n.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 60) {
    return i18n.formatRelativeTime(date);
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return i18n.formatRelativeTime(date);
  }
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) {
    return i18n.formatDate(date, { weekday: 'short' });
  }
  return i18n.formatDate(date, { month: 'short', day: 'numeric' });
}

export function useHumanConversationModeHost(
  input: UseHumanConversationModeHostInput,
): DesktopConversationModeHost {
  const realmHumanChatData = useRealmHumanChatData();
  const i18n = useDesktopI18nResource();
  const {
    authStatus,
    selectedChatId,
    setSelectedChatId,
  } = input;
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const accountId = useAppStore(state => String(state.auth.user?.id || ''));
  const realmEnvironmentId = useAppStore(state => String(state.auth.user?.realmEnvironmentId || ''));
  const chatsQuery = useHumanChatList(authStatus);

  const noMessagesFallback = t('Chat.noMessages', { defaultValue: 'No messages yet' });
  const unknownTitle = t('Common.unknown', { defaultValue: 'Unknown' });
  const listedChats = ((chatsQuery.data as { items?: RealmChatViewDto[] } | undefined)?.items || []) as RealmChatViewDto[];
  const chatDetailQuery = useQuery({
    queryKey: ['human-chat-detail', selectedChatId, realmEnvironmentId, accountId],
    queryFn: () => realmHumanChatData.loadChatById(selectedChatId!),
    enabled: authStatus === 'authenticated' && Boolean(selectedChatId) && !listedChats.some(chat => chat.id === selectedChatId),
  });
  const allChats = useMemo(() => chatDetailQuery.data && !listedChats.some(chat => chat.id === chatDetailQuery.data.id)
    ? [...listedChats, chatDetailQuery.data] : listedChats, [listedChats, chatDetailQuery.data]);
  const allChatsSorted = useMemo(
    () => [...allChats].sort(compareRealmHumanChatsByRecency),
    [allChats],
  );
  const collapsedChats = useMemo(
    () => collapseRealmHumanChatsToTargets(allChatsSorted),
    [allChatsSorted],
  );
  const projectionOptions = useMemo(() => ({
    noMessagesFallback,
    unknownTitle,
    formatUpdatedAt: ({ timestamp }: { timestamp: string }) => formatHumanChatTime(timestamp, i18n),
  }), [i18n, noMessagesFallback, unknownTitle]);
  const threads = useMemo(
    () => collapsedChats.map((chat) => toRealmHumanConversationThreadSummary(chat, projectionOptions)),
    [collapsedChats, projectionOptions],
  );
  const chatById = useMemo(
    () => new Map(allChats.map((chat) => [String(chat.id || ''), chat])),
    [allChats],
  );
  const selectedChat = selectedChatId ? chatById.get(String(selectedChatId)) || null : null;
  const contactAdmission = useHumanContactAdmission(selectedChat?.otherUser?.id || null, isDeletedChatPeer(selectedChat?.otherUser));
  const selectedChatTitle = selectedChat ? getRealmHumanChatTitle(selectedChat, unknownTitle) : t('Chat.humanTitle', { defaultValue: 'Human Chat' });
  const targets = useMemo(
    () => collapsedChats.map((chat) => toRealmHumanTargetSummary(chat, projectionOptions)),
    [collapsedChats, projectionOptions],
  );
  const canonicalSurface = useHumanCanonicalConversationSurface({
    selectedChatId,
    selectedChat,
    characterData: {
      avatarUrl: String(selectedChat?.otherUser?.avatarUrl || '').trim() || undefined,
      avatarFallback: selectedChatTitle.charAt(0).toUpperCase() || 'H',
      name: selectedChatTitle,
      bio: null,
    },
  });
  const { messages: canonicalMessages, ...transcriptProps } = canonicalSurface.transcriptProps;
  const {
    messages: _humanStageMessages,
    characterData: _humanStageCharacterData,
    anchorViewportRef: _humanStageAnchorViewportRef,
    cardAnchorOffsetPx: _humanStageCardAnchorOffsetPx,
    onIntentOpenHistory: _humanStageOnIntentOpenHistory,
    ...stagePanelProps
  } = canonicalSurface.stagePanelProps;
  const rightSidebarContent = canonicalSurface.rightSidebarContent;
  const rightSidebarOverlayMenu = canonicalSurface.rightSidebarOverlayMenu;
  const rightSidebarAutoOpenKey = canonicalSurface.rightSidebarAutoOpenKey;

  const setupState = useMemo(() => {
    if (authStatus === 'authenticated') {
      return createReadyConversationSetupState('human');
    }
    return {
      mode: 'human' as const,
      status: 'setup-required' as const,
      issues: [{ code: 'human-auth-required' as const }],
      primaryAction: {
        kind: 'sign-in' as const,
        returnToMode: 'human' as const,
      },
    };
  }, [authStatus]);

  const adapter = useMemo(() => ({
    mode: 'human' as const,
    setupState,
    threadAdapter: {
      listThreads: () => threads,
      listMessages: () => [],
    },
    composerAdapter: null,
  }), [setupState, threads]);

  return useMemo(() => ({
    mode: 'human',
    availability: {
      mode: 'human',
      label: t('Chat.mode.human', { defaultValue: 'Human' }),
      enabled: true,
      badge: threads.length > 0 ? threads.length : null,
      disabledReason: null,
    },
    adapter,
    activeThreadId: selectedChatId,
    targets,
    selectedTargetId: selectedChat ? getRealmHumanTargetId(selectedChat) : null,
    topContent: selectedChat ? null : selectedChatId ? <InlineAlert tone={chatDetailQuery.isError ? 'warning' : 'info'}>
      {chatDetailQuery.isPending ? t('Common.loading') : t('Chat.positionUnavailable')}
      {chatDetailQuery.isError ? <button type="button" onClick={() => void chatDetailQuery.refetch()}>{t('Common.retry')}</button> : null}
    </InlineAlert> : null,
    messages: canonicalMessages,
    onSelectTarget: (targetId) => {
      const normalizedTargetId = String(targetId || '').trim();
      const existingChatId = resolveCanonicalRealmHumanChatId(allChats, normalizedTargetId);
      if (existingChatId) {
        setSelectedChatId(existingChatId);
        return;
      }
      if (!normalizedTargetId) {
        setSelectedChatId(null);
        return;
      }
      void realmHumanChatData.startChatWithTarget(normalizedTargetId, null)
        .then((result) => {
          const chatId = String(result.chat?.id || result.chatId || '').trim();
          if (!chatId) {
            return;
          }
          setSelectedChatId(chatId);
          void queryClient.invalidateQueries({ queryKey: ['chats'] });
        })
        .catch((error) => {
          logRendererEvent({
            level: 'error',
            area: 'chat',
            message: 'action:human-target-start-chat:failed',
            details: {
              targetId: normalizedTargetId,
              error: error instanceof Error ? error.message : String(error || 'unknown'),
            },
          });
        });
    },
    characterData: {
      avatarUrl: String(selectedChat?.otherUser?.avatarUrl || '').trim() || undefined,
      name: selectedChat ? getRealmHumanChatTitle(selectedChat, unknownTitle) : t('Chat.humanTitle', { defaultValue: 'Human Chat' }),
      avatarFallback: selectedChat ? getRealmHumanChatTitle(selectedChat, unknownTitle).charAt(0).toUpperCase() || 'H' : 'H',
      handle: String(selectedChat?.otherUser?.handle || '').trim()
        ? `@${String(selectedChat?.otherUser?.handle || '').trim()}`
        : null,
      bio: selectedChat
        ? null
        : t('Chat.humanBio', { defaultValue: 'Chat with your friends on Nimi.' }),
      interactionState: {
        phase: canonicalSurface.rightSidebarAutoOpenKey ? 'speaking' as const : 'idle' as const,
        busy: Boolean(canonicalSurface.rightSidebarAutoOpenKey),
      },
      theme: {
        roomSurface: 'var(--nimi-surface-canvas)',
        roomAura: 'var(--nimi-surface-card)',
        accentSoft: 'color-mix(in srgb, var(--nimi-action-primary-bg) 14%, transparent)',
        accentStrong: 'var(--nimi-action-primary-bg)',
        border: 'var(--nimi-border-subtle)',
        text: 'var(--nimi-text-primary)',
      },
    },
    onSelectThread: (threadId: string) => {
      input.onOpenThread?.(threadId);
    },
    // Always pass transcript/stage props: the shell can render the transcript
    // while a selected target's chat is still resolving (selectedChatId null),
    // and undefined props would surface the kit English default empty state.
    transcriptProps,
    stagePanelProps,
    profileContent: null,
    rightSidebarContent: rightSidebarContent,
    rightSidebarOverlayMenu: rightSidebarOverlayMenu,
    rightSidebarAutoOpenKey: rightSidebarAutoOpenKey,
    settingsContent: (
      <Suspense fallback={null}>
        {selectedChat ? (
          <ChatSettingsPanel
            mode="human"
            diagnosticsContent={(
              <DesktopRecessedWell padding="sm" className="px-3 py-3">
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--nimi-text-muted)]">
                  {t('Chat.diagnosticsSessionLabel', { defaultValue: 'Session' })}
                </div>
                <div className="mt-2 text-sm font-semibold text-[var(--nimi-text-primary)]">
                  {`${canonicalSurface.diagnosticsSummary.messageCount}`}
                </div>
                <div className="mt-1 whitespace-pre-wrap text-xs leading-5 text-[var(--nimi-text-secondary)]">
                  {t('Chat.voiceInspectReady', { defaultValue: 'Ready to play' })}
                </div>
              </DesktopRecessedWell>
            )}
          />
        ) : (
          <ChatSettingsPanel
            unavailableReason={t('Chat.humanSetupRequired', {
              defaultValue: 'Human conversations with friends require a Nimi account.',
            })}
          />
        )}
      </Suspense>
    ),
    composerContent: selectedChatId && selectedChat ? (
      <HumanCanonicalComposer
        selectedChatId={selectedChatId}
        contactAdmission={contactAdmission}
        initialDraftText={input.initialDraftText}
        onConsumeInitialDraft={input.onConsumeInitialDraft}
        leadingAvatar={selectedChat ? {
          name: getRealmHumanChatTitle(selectedChat, unknownTitle),
          imageUrl: String(selectedChat.otherUser?.avatarUrl || '').trim() || null,
          avatarResourceId: selectedChat.otherUser?.avatarResourceId,
          avatarMedia: selectedChat.otherUser?.avatarMedia,
          fallbackLabel: getRealmHumanChatTitle(selectedChat, unknownTitle).charAt(0).toUpperCase() || 'H',
          targetId: String(selectedChat.otherUser?.id || '').trim() || null,
          handle: String(selectedChat.otherUser?.handle || '').trim() || null,
          worldName: null,
        } : null}
      />
    ) : null,
    setupDescription: t('Chat.humanSetupRequired', {
      defaultValue: 'Human conversations with friends require a Nimi account.',
    }),
    setupIcon: <img src={setupLogoImage} alt="" aria-hidden="true" className="h-16 w-16 object-contain" />,
    setupTitle: t('Chat.humanSetupTitle', { defaultValue: 'Sign in to keep chatting' }),
    setupActionLabel: t('Chat.humanSetupAction', { defaultValue: 'Sign in' }),
  }), [
    adapter,
    authStatus,
    canonicalMessages,
    canonicalSurface.diagnosticsSummary,
    rightSidebarAutoOpenKey,
    rightSidebarContent,
    rightSidebarOverlayMenu,
    selectedChat,
    selectedChatTitle,
    selectedChatId,
    chatDetailQuery.isError,
    chatDetailQuery.isPending,
    chatDetailQuery.refetch,
    setSelectedChatId,
    stagePanelProps,
    t,
    allChats,
    allChatsSorted,
    transcriptProps,
    targets,
    contactAdmission.relationship,
    contactAdmission.state,
    contactAdmission.blockedByMe,
    contactAdmission.refresh,
    input.initialDraftText,
    input.onConsumeInitialDraft,
  ]);
}
