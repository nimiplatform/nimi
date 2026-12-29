import { ChatHumanAvatarCard } from './chat-human-avatar-card.js';
import { RealmHumanAvatar } from './realm-human-avatar.js';
import { ConversationReadMarker } from '@nimiplatform/kit/features/chat/ui';
import {
  useCallback,
  useEffect,
  useState,
  type RefObject,
} from 'react';
import {
  type CanonicalStagePanelProps,
} from '@nimiplatform/kit/features/chat/components/canonical-stage-panel';
import {
  CanonicalStagePanel,
} from '@nimiplatform/kit/features/chat/components/canonical-stage-panel';
import {
  CanonicalTranscriptView,
  type CanonicalTranscriptViewProps,
} from '@nimiplatform/kit/features/chat/components/canonical-transcript-view';
import { resolveRealmMessageText, type RealmChatTimelineMessage, type RealmChatViewDto } from '@nimiplatform/kit/features/chat/realm';
import {
  type CanonicalMessageAccessorySlot,
  type CanonicalMessageAvatarSlot,
  type ConversationCharacterData,
} from '@nimiplatform/kit/features/chat/headless';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../app-shell/providers/app-store';
import { E2E_IDS } from '../../testability/e2e-ids';
import { CHAT_CONTENT_WIDTH_CLASS, CHAT_CONTENT_POSITION_CLASS, CHAT_TRANSCRIPT_BOTTOM_RESERVE_CLASS, CHAT_TRANSCRIPT_SCROLL_POSITION_CLASS, CHAT_TRANSCRIPT_SCROLL_VIEWPORT_CLASS } from './chat-shared-content-layout';
import { OwnMessageActions } from './human-message-actions.js';
import { RelationshipActionsMenu } from '../relationship/relationship-actions-menu.js';
import { ReportUserDialog } from '../relationship/report-user-dialog.js';
import {
  useHumanTimelineModel,
  type HumanRealmChatTimelineDisplay,
  type HumanTimelineModel,
} from './chat-human-timeline-model';
import {
  HumanVoiceInspectSidebar,
  useHumanVoiceUiState,
  type HumanVoiceUiState,
} from './chat-human-voice-ui';
export { HumanCanonicalComposer } from './chat-human-canonical-composer-profile';

function useHumanMessageRenderers(input: {
  selectedChatId: string | null;
  model: HumanTimelineModel;
}) {
  const { t } = useTranslation();
  const viewer = useAppStore(state => state.auth.user);
  const [report, setReport] = useState<{ chatId: string; messageId: string; senderId: string } | null>(null);
  useEffect(() => { setReport(null); }, [input.selectedChatId, input.model.currentUserId, viewer?.realmEnvironmentId]);
  const preview = report && input.model.canonicalMessages.find(item =>
    item.sessionId === report.chatId && item.id === report.messageId);
  const recalled = (preview?.metadata?.realmMessage as RealmChatTimelineMessage | undefined)?.type === 'RECALL';

  const renderMessageAvatar = useCallback<CanonicalMessageAvatarSlot>((message) => {
    const isMe = message.role === 'human' || message.role === 'user';
    const id = isMe ? input.model.currentUserId : input.model.contactId;
    const name = isMe ? String(viewer?.displayName || viewer?.handle || t('ChatTimeline.you')) : input.model.contactName;
    const avatarUrl = isMe ? input.model.currentUserAvatarUrl : input.model.contactAvatarUrl;
    const avatarMedia = isMe ? input.model.currentUserAvatarMedia : input.model.contactAvatarMedia;
    const avatarResourceId = isMe ? input.model.currentUserAvatarResourceId : input.model.contactAvatarResourceId;
    const display = (message.metadata as Record<string, unknown> | undefined)?.display as HumanRealmChatTimelineDisplay | undefined;
    const visual = <RealmHumanAvatar accountId={id ?? ''} imageUrl={avatarUrl} media={avatarMedia} resourceId={avatarResourceId} name={name} className="h-8 w-8 text-xs font-medium" />;
    if (!id || !isMe && input.model.deletedPeer) return visual;
    return <ChatHumanAvatarCard person={{ id, name, avatarUrl, avatarMedia, avatarResourceId, handle: isMe ? String(viewer?.handle || '') : message.senderHandle }} placement="message">
      <button type="button" className={`${display?.isMediaMessage ? 'mt-0' : 'mt-1'} shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]`}
        aria-label={isMe ? t('ChatTimeline.viewMyProfile') : t('Chat.humanCard.open', { name })}>{visual}</button>
    </ChatHumanAvatarCard>;
  }, [input.model.contactAvatarUrl, input.model.contactAvatarMedia, input.model.contactAvatarResourceId, input.model.contactId, input.model.contactName, input.model.currentUserAvatarUrl, input.model.currentUserAvatarMedia, input.model.currentUserAvatarResourceId, input.model.currentUserId, input.model.deletedPeer, viewer, t]);

  const renderMessageAccessory = useCallback<CanonicalMessageAccessorySlot>((message) => {
    const realmMessage = message.metadata?.realmMessage as RealmChatTimelineMessage | undefined;
    if (!message.error && message.status !== 'pending') {
      return <>
        {realmMessage?.replyTo && realmMessage.type !== 'RECALL' ? (
          <blockquote className="my-1 line-clamp-2 max-w-prose break-words border-l-2 border-current pl-2 text-xs text-[var(--nimi-text-muted)]">
            {realmMessage.replyTo.type === 'RECALL'
              ? t('ChatTimeline.recalled')
              : resolveRealmMessageText(realmMessage.replyTo, t('ChatTimeline.attachmentUnavailable')) || t('ChatTimeline.emptyMessage')}
          </blockquote>
        ) : null}
        {realmMessage?.editedAt && realmMessage.type !== 'RECALL' ? <span className="text-xs text-[var(--nimi-text-muted)]">{t('ChatTimeline.edited')}</span> : null}
        {message.id === input.model.newestMessageId ? <ConversationReadMarker value={message.id} onVisible={input.model.acknowledgeRead} /> : null}
        {realmMessage?.deliveryState === 'sent' && realmMessage.type !== 'RECALL' && realmMessage.senderId === input.model.currentUserId
          ? <OwnMessageActions key={JSON.stringify([realmMessage.chatId, realmMessage.id, realmMessage.senderId])} message={realmMessage} />
          : message.role !== 'human' && message.role !== 'user' && realmMessage && realmMessage.type !== 'RECALL' ? <RelationshipActionsMenu label={t('Chat.rail.messageActions')}
          items={[{ id: 'report', label: t('Relationship.report.action'), onSelect: () =>
            setReport({ chatId: realmMessage.chatId, messageId: realmMessage.id, senderId: realmMessage.senderId }) }]} /> : null}
      </>;
    }
    return (
      <div className={`mt-1 text-[10px] ${message.error ? 'text-[var(--nimi-status-danger)]' : 'text-[var(--nimi-text-muted)]'} ${message.role === 'human' || message.role === 'user' ? 'text-right' : 'text-left'}`}>
        {message.error || t('ChatTimeline.awaitingConfirmation', { defaultValue: 'Send not confirmed. Retry in the input box below.' })}
      </div>
    );
  }, [t, input.model.currentUserId, input.model.newestMessageId, input.model.acknowledgeRead]);

  const footerContent = (
    <ReportUserDialog
      open={report !== null}
      target={report ? { id: report.senderId, displayName: input.model.contactName } : null}
      message={report ? {
        chatId: report.chatId, messageId: report.messageId,
        previewText: preview?.text, unavailable: !preview || recalled,
      } : null}
      onClose={() => setReport(null)}
    />
  );

  return {
    renderMessageAvatar,
    renderMessageAccessory,
    footerContent,
  };
}

export function HumanCanonicalTranscriptSurface(props: {
  selectedChatId: string;
  selectedChat: RealmChatViewDto | null;
}) {
  const transcriptProps = useHumanCanonicalTranscriptProps(props);
  return (
    <CanonicalTranscriptView {...transcriptProps} />
  );
}

export function HumanCanonicalStageSurface(props: {
  selectedChatId: string;
  selectedChat: RealmChatViewDto | null;
  characterData: ConversationCharacterData;
  stageAnchorViewportRef?: RefObject<HTMLDivElement | null>;
  stageCardAnchorOffsetPx?: number | null;
  onIntentOpenHistory?: () => void;
}) {
  const stagePanelProps = useHumanCanonicalStagePanelProps(props);
  return <CanonicalStagePanel {...stagePanelProps} />;
}

export function useHumanCanonicalTranscriptProps(props: {
  selectedChatId: string | null;
  selectedChat: RealmChatViewDto | null;
  voiceUi?: HumanVoiceUiState;
}): CanonicalTranscriptViewProps {
  const { t, i18n } = useTranslation();
  const model = useHumanTimelineModel(props.selectedChatId, props.selectedChat);
  const renderers = useHumanMessageRenderers({
    selectedChatId: props.selectedChatId,
    model,
  });
  return createHumanCanonicalTranscriptProps({
    model,
    t,
    locale: i18n.language,
    voiceUi: props.voiceUi,
    renderers,
  });
}

function createHumanCanonicalTranscriptProps(input: {
  locale: string;
  model: HumanTimelineModel;
  t: ReturnType<typeof useTranslation>['t'];
  voiceUi?: HumanVoiceUiState;
  renderers: ReturnType<typeof useHumanMessageRenderers>;
}): CanonicalTranscriptViewProps {
  return {
    messages: input.model.canonicalMessages,
    dataTestId: E2E_IDS.messageTimeline,
    activeConversationId: input.model.selectedChatId,
    loading: input.model.messagesQuery.isPending,
    loadingLabel: input.t('MessagePane.loadingConversation', { defaultValue: 'Loading conversation…' }),
    error: input.model.messagesQuery.isError && !input.model.canonicalMessages.length ? input.t('ChatTimeline.messageLoadError') : null,
    errorAction: (
      <button
        type="button"
        onClick={() => void input.model.messagesQuery.refetch()}
        className="rounded-md px-2.5 py-1 text-sm font-medium text-[var(--nimi-action-primary-bg)] transition-[background-color,transform] hover:bg-[var(--nimi-action-ghost-hover)] active:scale-[0.97] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
      >
        {input.t('Common.retry')}
      </button>
    ),
    bannerContent: <div className="flex items-center justify-center gap-3 p-2 text-sm">
      {input.model.hasOlderMessages || input.model.olderMessagesError ? (
        <button
          type="button"
          disabled={input.model.loadingOlderMessages}
          onClick={() => void input.model.loadOlderMessages()}
          className="rounded-md px-2.5 py-1 text-sm font-medium text-[var(--nimi-action-primary-bg)] transition-[background-color,transform] hover:bg-[var(--nimi-action-ghost-hover)] active:scale-[0.97] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] disabled:opacity-50"
        >
          {input.model.olderMessagesError ? input.t('Common.retry') : input.t('Chat.loadEarlierMessages', { defaultValue: 'Load earlier messages' })}
        </button>
      ) : null}
      {input.model.readError ? (
        <button
          type="button"
          onClick={() => void input.model.acknowledgeRead(input.model.readError!)}
          className="rounded-md px-2.5 py-1 text-sm font-medium text-[var(--nimi-action-primary-bg)] transition-[background-color,transform] hover:bg-[var(--nimi-action-ghost-hover)] active:scale-[0.97] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
        >
          {input.t('Chat.retryReadReceipt', { defaultValue: 'Retry marking as read' })}
        </button>
      ) : null}
    </div>,
    emptyEyebrow: input.model.deletedPeer ? '' : input.t('MessagePane.welcomeEyebrow', { defaultValue: 'Welcome' }),
    emptyTitle: input.model.deletedPeer ? input.t('Relationship.contacts.deletedUser') : input.t('MessagePane.welcomeTitle', {
      name: input.model.contactName,
      defaultValue: `Say hi to ${input.model.contactName}`,
    }),
    emptyDescription: input.model.deletedPeer ? input.t('Relationship.contacts.deletedChatHistory') : input.t('MessagePane.welcomeDescription', {
      name: input.model.contactName,
      defaultValue: `Start chatting with ${input.model.contactName}.`,
    }),
    formatDateLabel: ({ date, diffDays }) => {
      if (diffDays === 0) return input.t('Chat.today');
      if (diffDays === 1) return input.t('Chat.yesterday');
      return date.toLocaleDateString(input.locale);
    },
    historyIntro: input.model.hasOlderMessages ? input.t('MessagePane.historyIntro', { defaultValue: 'Earlier messages' }) : null,
    agentAvatarUrl: input.model.contactAvatarUrl,
    agentName: input.model.contactName,
    renderMessageAvatar: input.renderers.renderMessageAvatar,
    renderMessageAccessory: input.renderers.renderMessageAccessory,
    voicePlayingMessageId: input.voiceUi?.playingVoiceMessageId || null,
    isVoiceTranscriptVisible: input.voiceUi?.isVoiceTranscriptVisible,
    onPlayVoiceMessage: input.voiceUi?.onPlayVoiceMessage,
    onVoiceContextMenu: input.voiceUi?.onVoiceContextMenu,
    footerContent: input.renderers.footerContent,
    widthClassName: CHAT_CONTENT_WIDTH_CLASS,
    widthPositionClassName: CHAT_CONTENT_POSITION_CLASS,
    scrollViewportWidthClassName: CHAT_TRANSCRIPT_SCROLL_VIEWPORT_CLASS,
    scrollViewportPositionClassName: CHAT_TRANSCRIPT_SCROLL_POSITION_CLASS,
    contentPaddingBottomClassName: CHAT_TRANSCRIPT_BOTTOM_RESERVE_CLASS,
  };
}

export function useHumanCanonicalStagePanelProps(props: {
  selectedChatId: string | null;
  selectedChat: RealmChatViewDto | null;
  characterData: ConversationCharacterData;
  stageAnchorViewportRef?: RefObject<HTMLDivElement | null>;
  stageCardAnchorOffsetPx?: number | null;
  onIntentOpenHistory?: () => void;
  voiceUi?: HumanVoiceUiState;
}): CanonicalStagePanelProps {
  const model = useHumanTimelineModel(props.selectedChatId, props.selectedChat);
  const renderers = useHumanMessageRenderers({
    selectedChatId: props.selectedChatId,
    model,
  });
  return createHumanCanonicalStagePanelProps({
    model,
    characterData: props.characterData,
    stageAnchorViewportRef: props.stageAnchorViewportRef,
    stageCardAnchorOffsetPx: props.stageCardAnchorOffsetPx,
    onIntentOpenHistory: props.onIntentOpenHistory,
    voiceUi: props.voiceUi,
    renderers,
  });
}

function createHumanCanonicalStagePanelProps(input: {
  model: HumanTimelineModel;
  characterData: ConversationCharacterData;
  stageAnchorViewportRef?: RefObject<HTMLDivElement | null>;
  stageCardAnchorOffsetPx?: number | null;
  onIntentOpenHistory?: () => void;
  voiceUi?: HumanVoiceUiState;
  renderers: ReturnType<typeof useHumanMessageRenderers>;
}): CanonicalStagePanelProps {
  return {
    characterData: input.characterData,
    messages: input.model.canonicalMessages,
    anchorViewportRef: input.stageAnchorViewportRef,
    cardAnchorOffsetPx: input.stageCardAnchorOffsetPx,
    onIntentOpenHistory: input.onIntentOpenHistory,
    agentAvatarUrl: input.model.contactAvatarUrl,
    agentName: input.model.contactName,
    voicePlayingMessageId: input.voiceUi?.playingVoiceMessageId || null,
    isVoiceTranscriptVisible: input.voiceUi?.isVoiceTranscriptVisible,
    onPlayVoiceMessage: input.voiceUi?.onPlayVoiceMessage,
    onVoiceContextMenu: input.voiceUi?.onVoiceContextMenu,
    renderMessageAvatar: input.renderers.renderMessageAvatar,
    renderMessageAccessory: input.renderers.renderMessageAccessory,
    footerContent: input.renderers.footerContent,
  };
}

export function useHumanCanonicalConversationSurface(props: {
  selectedChatId: string | null;
  selectedChat: RealmChatViewDto | null;
  characterData: ConversationCharacterData;
}) {
  const model = useHumanTimelineModel(props.selectedChatId, props.selectedChat);
  const { t, i18n } = useTranslation();
  const voiceUi = useHumanVoiceUiState();
  const renderers = useHumanMessageRenderers({
    selectedChatId: props.selectedChatId,
    model,
  });
  const transcriptProps = createHumanCanonicalTranscriptProps({
    model,
    t,
    locale: i18n.language,
    voiceUi,
    renderers,
  });
  const stagePanelProps = createHumanCanonicalStagePanelProps({
    model,
    characterData: props.characterData,
    voiceUi,
    renderers,
  });
  const selectedVoiceMessage = voiceUi.selectedVoiceMessageId
    ? model.canonicalMessages.find((message) => message.id === voiceUi.selectedVoiceMessageId) || null
    : null;
  const rightSidebarContent = selectedVoiceMessage ? (
    <HumanVoiceInspectSidebar
      message={selectedVoiceMessage}
      playing={voiceUi.playingVoiceMessageId === selectedVoiceMessage.id}
      transcriptVisible={voiceUi.isVoiceTranscriptVisible(selectedVoiceMessage)}
      onPlay={voiceUi.onPlayVoiceMessage}
      onToggleTranscript={voiceUi.toggleVoiceTranscript}
    />
  ) : null;

  return {
    messages: model.canonicalMessages,
    transcriptProps,
    stagePanelProps,
    rightSidebarContent,
    diagnosticsSummary: {
      messageCount: model.canonicalMessages.length,
    },
    rightSidebarAutoOpenKey: selectedVoiceMessage?.id || null,
    rightSidebarOverlayMenu: voiceUi.rightSidebarOverlayMenu,
  };
}
