import { useZhiyuConversationReadReceipts, ZhiyuConversationReadReceipt } from './ZhiyuConversationReadReceipts';
import { useZhiyuRuntimeClient, useZhiyuTransportConnected } from '../../production/transport-context.js';
import { agentConfigurationErrorMessage } from './agent-configuration-error';
import { useNimiNavigationSnapshot } from '@nimiplatform/kit/ui/app-chrome';
import { useZhiyuNavigationOwner, type ZhiyuDestination } from '../app/navigation.js';
import { AgentIntroduction } from '@nimiplatform/kit/features/chat/ui';
import { useAgentIntroduction, useLocalAppConversationPlayback, useLocalAppConversationHistory, type LocalAppConversationQuote } from '@nimiplatform/kit/features/chat/runtime';
import type { NimiLocalAppAgentIntroductionClient } from '@nimiplatform/sdk/app';
import { getZhiyuLocalAppClient, hasZhiyuRuntimeCarrier } from '../auth/runtime-platform';
import {
  nimiToast,
  StatusBadge,
} from '@nimiplatform/kit/ui';
import {
  AnimatePresence,
  motion,
  nimiOverlayBackdropMotion,
  useIsPresent,
  useNimiReducedMotion,
  type NimiOverlayMotionProps,
} from '@nimiplatform/kit/ui/motion';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  createBrowserAppConversationHostPort,
  createBrowserDataUrlAttachmentAdapter,
  createCanonicalConversationMediaReader,
  type AppConversationHostUnavailable,
  type BrowserDataUrlAttachment,
  type ChatComposerAdapter,
  type AgentDraftSaveStatus,
} from '@nimiplatform/kit/features/chat/headless';
import {
  LocalAppConversationPlayer,
  LocalAppConversationQuotePreview,
  getMessageInteractionCopy,
  LocalAppConversationSubmissionRecovery,
  LocalAppConversationFollowUpControl,
  LocalAppConversationMediaStopButton,
  CanonicalComposer,
  CanonicalTranscriptView,
  ChatStreamStatus,
} from '@nimiplatform/kit/features/chat/ui';
import {
	AlertTriangle,
  ChevronRight,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { ZhiyuEvidence } from '../app/evidence';
import type { ZhiyuAvatarLaunchAction } from '../avatar/avatar-launch';
import type { ZhiyuAvatarLaunchFeedback } from '../avatar/avatar-launch-feedback';
import type { ZhiyuDesktopOpenActionResult } from '../desktop-open/desktop-open-action';
import type { AgentCenterNavigation, AgentCenterSession } from '@nimiplatform/kit/features/agent-center';
import type { NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import type { ZhiyuRuntimeAgentChatAttachment, ZhiyuConversationSubmitIntent } from './agent-conversation-state';
import type {
  ZhiyuHomeProductState,
} from '../app/home-product-state';
import {
  DesktopPresenceRail,
} from './ZhiyuAgentPanel';
import {
  chatBlockedHint,
  chatReplyChipLabel,
  conversationMessagesForDisplay,
  currentPartnerAvatarUrl,
  currentPartnerDisplayName,
  currentTurnAssistantText,
  formatZhiyuTranscriptDateLabel,
} from './ZhiyuAgentChatLabels';
import {
  ComposerAgentCenterButton,
  ComposerAvatarButton,
  ComposerModeTools,
  AvatarLaunchNotice,
  RuntimeChatFailureNotice,
} from './ZhiyuAgentChatPieces';
import {
  RightAgentPanel,
  type AgentPanelTab,
  type RightPanelMode,
} from './ZhiyuAgentRightPanel';
import {
  CompanionEmotionStatus,
  formatReasonLabel,
} from '../app/home-surface-sections';
import { runZhiyuVoiceTranscriptionAttempt } from './voice-transcription-guard';
import { isZhiyuAgentBusyReason, isZhiyuRecoverableTerminalTurn } from '../app/direct-local-app-submit-gate';
import { zhiyuConversationActionKey, projectZhiyuConversation } from './agent-conversation-state';
import { ZhiyuResourcePackSurface } from '../../resource-pack/ZhiyuResourcePackSurface';
import { ZhiyuResourcePackStatusNotice } from '../../resource-pack/ZhiyuResourcePackStatusNotice';
import type { ZhiyuResourcePackPresentationState } from '../../resource-pack/presentation-controller';
import { ZhiyuAgentActivityReferences } from './ZhiyuAgentActivityReferences';
import { ZhiyuWorkHandoffDialog } from './ZhiyuWorkHandoffDialog';
import { hasZhiyuWorkHandoffBridge } from './zhiyu-work-handoff';

export type ZhiyuAgentChatSurfaceProps = {
  readonly discovery?: import('react').ReactNode;
  readonly onDiscover?: () => void;
  readonly onOpenHomePartner?: () => void;
  readonly openRequest?: { readonly requestId: string; readonly messageId?: string } | null;
  readonly onOpenRequestReady?: () => void;
  readonly evidence: ZhiyuEvidence;
  readonly product: ZhiyuHomeProductState;
  readonly draft: string;
  readonly submitEnabled: boolean;
  readonly submitting: boolean;
  readonly composerState: string;
  readonly draftSaveStatus: AgentDraftSaveStatus;
  readonly onRetryDraftSave: () => void;
  readonly interactionNotice: string | null;
  readonly connectionStatus: 'loading' | 'ready' | 'error';
  readonly pendingSubmission: import('@nimiplatform/kit/features/chat/headless').AgentPendingSubmission | null;
  readonly onAcknowledgeSubmission: (requestId: string) => Promise<void>;
  readonly onRestoreSubmission: (text: string) => void;
  readonly onRefreshConversation: () => void;
  readonly onReloadImages: () => void;
  readonly onRegenerate: () => void;
  readonly conversation: () => import('@nimiplatform/sdk/app').NimiLocalAppConversationClient;
  readonly quote: LocalAppConversationQuote;
  readonly accessDenied: boolean;
  readonly onInteractionError: (error: unknown) => void;
  readonly avatarLaunchAction: ZhiyuAvatarLaunchAction;
  readonly avatarLaunchFeedback?: ZhiyuAvatarLaunchFeedback | null;
  readonly onDismissAvatarLaunchFeedback?: () => void;
  readonly agentCenterSession: AgentCenterSession | null;
  readonly agentCenterNavigationRef?: { current: AgentCenterNavigation | null };
  readonly resourcePackPresentation: ZhiyuResourcePackPresentationState;
  readonly resourcePackPlacementKey: string | null;
  readonly onDraftChange: (value: string) => void;
  readonly captureSubmitIntent: (text: string) => ZhiyuConversationSubmitIntent;
  readonly onSubmit: (
    text: string,
    attachment?: ZhiyuRuntimeAgentChatAttachment,
    intent?: ZhiyuConversationSubmitIntent,
    options?: { readonly signal?: AbortSignal; readonly preserveDraft?: boolean },
  ) => Promise<void> | void;
  readonly onTranscribeVoice?: (audioBytes: Uint8Array, mimeType: string, signal: AbortSignal) => Promise<string>;
  readonly onStopChat: () => void;
  readonly onSelectLocalAgent: (agentHandle: NimiLocalAppAgentHandle, panel?: AgentPanelTab) => void;
  readonly onDesktopOpenRuntimeSettings?: () => Promise<void> | void;
  readonly onRetryAgentCenter: () => void;
  readonly onResourcePackPlacementReady: (requestId: string) => void;
  readonly onDesktopOpenSelectPartner: () => Promise<ZhiyuDesktopOpenActionResult> | ZhiyuDesktopOpenActionResult;
  readonly onAvatarLaunch?: () => void;
  readonly onAvatarManage?: () => void;
};

export function ZhiyuAgentChatSurface({
  discovery, onDiscover,
  evidence,
  onOpenHomePartner,
  openRequest,
  onOpenRequestReady,
  product,
  draft,
  submitEnabled,
  submitting,
  draftSaveStatus,
  onRetryDraftSave,
  composerState, interactionNotice, connectionStatus, pendingSubmission, onAcknowledgeSubmission, onRestoreSubmission, onRefreshConversation, onReloadImages, onRegenerate, conversation, quote, accessDenied, onInteractionError,
  avatarLaunchAction,
  avatarLaunchFeedback,
  onDismissAvatarLaunchFeedback,
  agentCenterSession,
  agentCenterNavigationRef,
  resourcePackPresentation,
  resourcePackPlacementKey,
  onDraftChange,
  onSubmit,
  captureSubmitIntent,
  onTranscribeVoice,
  onStopChat,
  onSelectLocalAgent,
  onDesktopOpenRuntimeSettings,
  onRetryAgentCenter,
  onResourcePackPlacementReady,
  onDesktopOpenSelectPartner,
  onAvatarLaunch,
}: ZhiyuAgentChatSurfaceProps) {
  const transportConnected = useZhiyuTransportConnected();
  const contextClient = useZhiyuRuntimeClient();
  const boundClient = useMemo(
    () => (transportConnected
      ? (contextClient ?? (hasZhiyuRuntimeCarrier() ? getZhiyuLocalAppClient() : null))
      : null),
    [transportConnected, contextClient],
  );
  const reducedMotion = useNimiReducedMotion();
  const drawerBackdropMotion = useMemo(
    () => nimiOverlayBackdropMotion({ reducedMotion }),
    [reducedMotion],
  );
  const { navigation, sidebarVisible, viewKey, runtimeSignal, handoffDrafts } = useZhiyuNavigationOwner();
  const destination = useNimiNavigationSnapshot<ZhiyuDestination>().current.destination;
  const commitPanel = (panel?: AgentPanelTab) => {
    const current = navigation.getSnapshot().current.destination;
    void navigation.push({ ...current, panel });
  };
  const openPanel = (panel?: AgentPanelTab) => {
    if (!panel && agentCenterNavigationRef?.current) {
      agentCenterNavigationRef.current.requestLeave(() => commitPanel(undefined));
    } else {
      commitPanel(panel);
    }
  };
  const currentPartnerName = currentPartnerDisplayName(evidence);
  const currentPartnerAvatar = currentPartnerAvatarUrl(evidence);
  const hasCurrentPartner = evidence.localAgent.ready;
  const hasLocalPartners = evidence.inventory.localAgents.length > 0;
  const primaryPartnerName = currentPartnerName;
  const readIntroduction = useCallback<NimiLocalAppAgentIntroductionClient['getIntroduction']>(
    async request => {
      if (!boundClient) throw new Error('织羽与主 Runtime 的连接已断开，请重新连接。');
      return boundClient.agents.getIntroduction(request);
    },
    [boundClient],
  );
  const { introduction, unavailable: introductionUnavailable, retry: retryIntroduction } = useAgentIntroduction({ agentHandle: hasCurrentPartner && boundClient ? evidence.localAgent.agentHandle : null, getIntroduction: readIntroduction });
  const emptyTitle = hasCurrentPartner
    ? '开始一段对话'
    : hasLocalPartners
      ? '选择一位本地伙伴，开始对话'
      : '还没有本地伙伴';
  const emptyDescription = hasCurrentPartner
    ? '提个问题、分享想法，或者告诉这个伙伴你想探索什么。'
    : hasLocalPartners
      ? '从左侧选择伙伴，或发现一位新角色。'
      : '发现来自不同世界的角色，成为伙伴后就可以开始对话。';
  const noLocalPartnerEmptyState = !hasCurrentPartner && !hasLocalPartners ? (
    <section
      className="zhiyu-no-local-partner-empty"
      data-zhiyu-no-local-partner-empty="true"
      aria-label="还没有本地伙伴"
    >
      <div className="zhiyu-no-local-partner-empty__inner">
        <p className="zhiyu-no-local-partner-empty__eyebrow">ZHIYU</p>
        <h2>还没有本地伙伴</h2>
        <p className="zhiyu-no-local-partner-empty__copy">
          {evidence.inventory.ready ? emptyDescription : evidence.inventory.message}
        </p>
        <button
          type="button"
          className="zhiyu-no-local-partner-empty__action"
          data-zhiyu-no-local-partner-action="discover-characters"
          onClick={onDiscover}
          disabled={!evidence.inventory.ready}
        >
          <span>发现角色</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
        <p className="zhiyu-no-local-partner-empty__assurance">
          <ShieldCheck size={14} aria-hidden="true" />
          <span>本地伙伴会保留角色来源与身份设定。</span>
        </p>

      </div>
    </section>
  ) : null;
  const recoverableTerminalTurn = isZhiyuRecoverableTerminalTurn(evidence);
  const chatDisabled = accessDenied || !evidence.conversation.ready
    || (!evidence.turn.ready && !recoverableTerminalTurn)
    || Boolean(evidence.chat.textTurnId) || connectionStatus !== 'ready' || submitting || Boolean(pendingSubmission);
  const composerKey = `${evidence.conversation.agentHandle ?? ''}|${evidence.conversation.conversationAnchorId ?? ''}`;
  const interactionScope = `${viewKey}:${evidence.auth.ready}:${composerKey}`;
  const readReceipts = useZhiyuConversationReadReceipts(interactionScope, transportConnected && evidence.auth.ready && !accessDenied ? evidence.conversation.agentHandle : null);
  const messageCopy = useMemo(() => getMessageInteractionCopy('zh-CN'), []);
  const playback = useLocalAppConversationPlayback({
    agentHandle: evidence.auth.ready && !accessDenied ? evidence.conversation.agentHandle : null,
    conversationAnchorId: evidence.conversation.conversationAnchorId,
    conversation,
    accessKey: interactionScope,
    onError: onInteractionError,
  });
  const readPosition = useRef<{ messageId: string; offset: number } | null>(null);
  const historyView = useLocalAppConversationHistory({
    scopeKey: interactionScope,
    agentHandle: evidence.auth.ready ? evidence.conversation.agentHandle : null,
    conversationAnchorId: evidence.conversation.conversationAnchorId,
    conversation,
    accessDenied,
    onAccessDenied: onInteractionError,
    liveProjection: evidence.chat.canonicalProjection ?? null,
    capturePosition: () => readPosition.current,
  });
  const locatedOpen = useRef('');
  useEffect(() => {
    if (!openRequest || !evidence.conversation.ready || connectionStatus !== 'ready') return;
    if (openRequest.messageId && locatedOpen.current !== openRequest.requestId) {
      locatedOpen.current = openRequest.requestId;
      void historyView.locate(openRequest.messageId);
      return;
    }
    if (!openRequest.messageId || historyView.positionRequest?.messageId === openRequest.messageId) onOpenRequestReady?.();
  }, [openRequest, evidence.conversation.ready, connectionStatus, historyView.positionRequest, historyView.locate, onOpenRequestReady]);

  const [historyMediaRevision, setHistoryMediaRevision] = useState(0);
  const [harnessHandoffOpen, setWorkHandoffOpen] = useState(false);
  const historyMedia = useMemo(() => {
    const agentHandle = evidence.conversation.agentHandle;
    const conversationAnchorId = evidence.conversation.conversationAnchorId;
    if (accessDenied || !evidence.auth.ready || !agentHandle || !conversationAnchorId) return null;
    return createCanonicalConversationMediaReader({ conversation: conversation(), scope: { agentHandle, conversationAnchorId },
      onChange: () => setHistoryMediaRevision(value => value + 1), onAccessDenied: onInteractionError });
  }, [interactionScope, conversation, accessDenied, onInteractionError]);
  useEffect(() => () => historyMedia?.close(), [historyMedia]);
  const displayMessages = useMemo(() => {
    if (accessDenied || historyView.accessDenied) return [];
    if (!historyView.projection || historyView.projection === evidence.chat.canonicalProjection || !evidence.conversation.agentHandle || !evidence.conversation.conversationAnchorId) return evidence.chat.messages;
    return projectZhiyuConversation({ agentHandle: evidence.conversation.agentHandle, conversationAnchorId: evidence.conversation.conversationAnchorId, projection: historyView.projection, media: historyMedia ?? undefined }).messages;
  }, [historyView.projection, evidence.chat, evidence.conversation, historyMedia, historyMediaRevision, accessDenied, historyView.accessDenied]);
  const [attachmentDrafts, setAttachmentDrafts] = useState(() => new Map<string, readonly BrowserDataUrlAttachment[]>());
  const attachments = attachmentDrafts.get(composerKey) ?? [];
  const setAttachments = (next: readonly BrowserDataUrlAttachment[]) => setAttachmentDrafts(current => {
    const drafts = new Map(current);
    if (next.length) drafts.set(composerKey, next);
    else drafts.delete(composerKey);
    return drafts;
  });
  const attachmentAdapter = useMemo(() => createBrowserDataUrlAttachmentAdapter({
    accept: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    maxAttachments: 1,
    idPrefix: 'zhiyu-conversation-image',
  }), []);
  const chatComposerAdapter: ChatComposerAdapter<BrowserDataUrlAttachment> = {
    submit: async (input) => {
      const intent = captureSubmitIntent(input.text);
      const attachment = input.attachments[0]
        ? await browserAttachmentPayload(input.attachments[0])
        : undefined;
      await onSubmit(input.text, attachment, intent);
    },
  };
  const [voiceStatus, setVoiceStatus] = useState<'idle' | 'starting' | 'recording' | 'transcribing' | 'failed'>('idle');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const voicePort = useMemo(() => createBrowserAppConversationHostPort(), []);
  const voiceActionRef = useRef<AbortController | null>(null);
  const voiceGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const cancelVoiceCapture = useCallback(() => {
    voiceGenerationRef.current += 1;
    voiceActionRef.current?.abort('zhiyu_voice_capture_canceled');
    voiceActionRef.current = null;
    void voicePort.voiceInput.cancel();
    if (mountedRef.current) {
      setVoiceError(null);
      setVoiceStatus('idle');
    }
  }, [voicePort]);
  const finishVoiceCapture = useCallback((expectedGeneration?: number) => {
    if (!onTranscribeVoice) return;
    if (expectedGeneration !== undefined && voiceGenerationRef.current !== expectedGeneration) return;
    const generation = voiceGenerationRef.current + 1;
    voiceGenerationRef.current = generation;
    const action = new AbortController();
    voiceActionRef.current = action;
    const ownsAction = () => mountedRef.current && voiceGenerationRef.current === generation && voiceActionRef.current === action && !action.signal.aborted;
    setVoiceStatus('transcribing');
    void voicePort.voiceInput.finish()
      .then((recorded) => {
        if (!ownsAction()) return;
        if (recorded.status === 'unavailable') {
          voiceActionRef.current = null;
          if (recorded.reasonCode === 'RECORDING_CANCELLED') {
            setVoiceError(null);
            setVoiceStatus('idle');
            return;
          }
          setVoiceError(describeZhiyuVoiceUnavailable(recorded, true));
          setVoiceStatus('failed');
          return;
        }
        return runZhiyuVoiceTranscriptionAttempt({
          audioBytes: recorded.bytes,
          mimeType: recorded.mimeType,
          signal: action.signal,
          isCurrent: ownsAction,
          transcribe: onTranscribeVoice,
          submit: (text) => onSubmit(text, undefined, undefined, { signal: action.signal, preserveDraft: true }),
        }).then(() => {
          if (ownsAction()) {
            setVoiceError(null);
            setVoiceStatus('idle');
          }
        });
      })
      .catch((error: unknown) => {
        if (ownsAction()) {
          setVoiceError(describeZhiyuVoiceError(error, 'transcribe'));
          setVoiceStatus('failed');
        }
      })
      .finally(() => {
        if (voiceActionRef.current === action) voiceActionRef.current = null;
      });
  }, [onSubmit, onTranscribeVoice, voicePort]);
  const toggleVoiceCapture = useCallback(() => {
    if (voiceStatus === 'starting' || voiceStatus === 'transcribing') return;
    if (voiceStatus === 'recording') {
      finishVoiceCapture();
      return;
    }
    if (!onTranscribeVoice || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return;
    const generation = voiceGenerationRef.current + 1;
    voiceGenerationRef.current = generation;
    const action = new AbortController();
    voiceActionRef.current = action;
    const ownsAction = () => mountedRef.current && voiceGenerationRef.current === generation && voiceActionRef.current === action && !action.signal.aborted;
    setVoiceError(null);
    setVoiceStatus('starting');
    void voicePort.voiceInput.start((reason) => {
      if (!ownsAction()) return;
      voiceActionRef.current = null;
      setVoiceError(describeZhiyuVoiceUnavailable(reason, true));
      setVoiceStatus('failed');
    }).then((started) => {
      if (!ownsAction()) {
        if (started.status === 'recording') void voicePort.voiceInput.cancel();
        return;
      }
      if (started.status === 'unavailable') {
        voiceActionRef.current = null;
        if (started.reasonCode === 'RECORDING_CANCELLED') {
          setVoiceError(null);
          setVoiceStatus('idle');
          return;
        }
        setVoiceError(describeZhiyuVoiceUnavailable(started, false));
        setVoiceStatus('failed');
        return;
      }
      setVoiceStatus('recording');
    }).catch((error: unknown) => {
      if (ownsAction()) {
        voiceActionRef.current = null;
        setVoiceError(describeZhiyuVoiceError(error, 'capture'));
        setVoiceStatus('failed');
      }
    });
  }, [finishVoiceCapture, onTranscribeVoice, voicePort, voiceStatus]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      voiceGenerationRef.current += 1;
      voiceActionRef.current?.abort('zhiyu_voice_surface_unmounted');
      voiceActionRef.current = null;
      void voicePort.voiceInput.cancel();
    };
  }, [voicePort]);
  useEffect(() => {
    cancelVoiceCapture();
  }, [cancelVoiceCapture, evidence.conversation.agentHandle, evidence.conversation.conversationAnchorId]);
  const discoveryActive = Boolean(discovery);
  useEffect(() => {
    if (!transportConnected || discoveryActive || accessDenied) cancelVoiceCapture();
  }, [accessDenied, cancelVoiceCapture, discoveryActive, transportConnected]);
  const voiceState = transportConnected
    && !discoveryActive
    && !accessDenied
    && onTranscribeVoice
    && typeof navigator !== 'undefined'
    && Boolean(navigator.mediaDevices?.getUserMedia)
    && typeof MediaRecorder !== 'undefined'
    ? { status: voiceStatus, onToggle: toggleVoiceCapture, onCancel: cancelVoiceCapture }
    : undefined;
  const chatRuntimeHint = !transportConnected
    ? '主电脑暂时断开，草稿已保留，恢复连接后可继续发送。'
    : submitting
    ? '正在提交消息，请稍候。'
    : pendingSubmission ? null
    : isZhiyuAgentBusyReason(evidence.chat.reasonCode)
    ? '伙伴正在处理另一项请求。输入已保留，请稍后重试。'
    : chatDisabled && (hasCurrentPartner || evidence.chat.state === 'streaming')
    ? (
      evidence.chat.state === 'streaming'
        ? '当前伙伴正在回复。'
        : chatBlockedHint(evidence)
    )
    : null;
  const chatFooter = evidence.chat.state === 'streaming' ? (
    <div
      className="zhiyu-chat-canvas__stream-footer"
      data-zhiyu-agent-chat-stop-state="available"
    >
      <ChatStreamStatus
        mode="streaming"
        partialText="正在回复…"
        reasoningText={evidence.chat.reasoningText}
        reasoningLabel="思考片段"
      />
      <button
        type="button"
        className="zhiyu-chat-canvas__stop-button"
        data-zhiyu-chat-stop-action="true"
        data-zhiyu-agent-chat-stop-state="available"
        aria-label="停止当前回复"
        disabled={!transportConnected}
        onClick={onStopChat}
      >
        <X size={16} aria-hidden="true" />
        <span>停止回复</span>
      </button>
    </div>
  ) : null;
  // Turn outcome notices end the transcript like the streaming footer. The
  // composer floats over the canvas bottom, so anything placed below the
  // transcript would sit hidden under it.
  const chatTurnNotices = (
    <>
      {interactionNotice ? (
        <p role="status" className="rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3.5 py-2.5 text-sm text-[var(--nimi-text-primary)]">
          {interactionNotice}
        </p>
      ) : null}
      {voiceError ? (
        <div
          role="alert"
          data-zhiyu-voice-error="true"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--nimi-status-danger-soft-border)] bg-[var(--nimi-status-danger-soft-bg)] px-3.5 py-2.5 text-sm text-[var(--nimi-status-danger-soft-text)]"
        >
          <span>{voiceError}</span>
          <button
            type="button"
            aria-label="关闭语音提示"
            className="shrink-0 px-2.5 py-1"
            onClick={() => {
              setVoiceError(null);
              if (voiceStatus === 'failed') setVoiceStatus('idle');
            }}
          >
            关闭
          </button>
        </div>
      ) : null}
      {draftSaveStatus === 'unsaved' ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3.5 py-2.5 text-sm text-[var(--nimi-text-primary)]">
          <span>草稿尚未保存，输入仍在。离开前请重试保存或复制文字。</span>
          <button type="button" className="shrink-0 px-2.5 py-1" onClick={onRetryDraftSave}>重试保存</button>
        </div>
      ) : null}
      {connectionStatus === 'error' ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3.5 py-2.5 text-sm text-[var(--nimi-text-primary)]">
          <span>连接暂时中断，已有内容已保留。</span>
          <button type="button" className="shrink-0 px-2.5 py-1" onClick={onRefreshConversation}>重新连接</button>
        </div>
      ) : null}
      {pendingSubmission && !submitting && evidence.conversation.agentHandle ? <LocalAppConversationSubmissionRecovery
        submission={pendingSubmission} agentHandle={evidence.conversation.agentHandle} conversation={conversation}
        acknowledge={onAcknowledgeSubmission} onRestore={onRestoreSubmission} onResolved={onRefreshConversation} translate={submissionCopy}
        describeError={agentConfigurationErrorMessage} isConfigurationError={reason => Boolean(agentConfigurationErrorMessage(reason))}
        onOpenAgentCenter={() => openPanel('ai-config')} /> : null}
      {evidence.chat.regenerateTurnId && !pendingSubmission ? (
        <div className="flex justify-center pt-1">
          <button type="button" className="px-3.5 py-1.5" disabled={!transportConnected || submitting} onClick={onRegenerate}>重新回答原问题</button>
        </div>
      ) : null}
      {evidence.chat.state === 'failed' ? (
        <RuntimeChatFailureNotice chat={evidence.chat} onOpenSettings={() => openPanel('ai-config')}
          onReopen={evidence.localAgent.agentHandle ? () => onSelectLocalAgent(evidence.localAgent.agentHandle!) : undefined} />
      ) : null}
      {evidence.chat.actionHint === 'reselect_local_partner' ? (
        <section
          className="zhiyu-home__chat-failure-notice"
          data-zhiyu-agent-chat-recovery="reselect-local-partner"
          data-zhiyu-agent-chat-turn-admission={
            evidence.chat.diagnostics?.turnAdmission === 'observed' ? 'observed' : 'not-observed'
          }
          aria-live="polite"
          aria-label="伙伴会话需要刷新"
        >
          <div className="zhiyu-home__chat-failure-mark" aria-hidden="true">
            <AlertTriangle size={17} />
          </div>
          <div className="zhiyu-home__chat-failure-copy">
            <span>
              {evidence.chat.diagnostics?.turnAdmission === 'observed'
                ? '伙伴会话已更新'
                : '伙伴会话已失效'}
            </span>
            <strong>请重新选择当前伙伴</strong>
            <p>
              {evidence.chat.diagnostics?.turnAdmission === 'observed'
                ? '服务已收到这条消息，重新选择伙伴后会同步最新结果。'
                : '这条消息尚未确认发出，重新选择伙伴后草稿会保留，可再次发送。'}
            </p>
          </div>
        </section>
      ) : null}

    </>
  );
  const rightPanelMode: RightPanelMode = destination.panel ? 'agent' : 'closed';
  const activeAgentTab: AgentPanelTab = destination.panel ?? 'overview';
  const isAgentDrawerOpen = !discovery && rightPanelMode !== 'closed';
  const layoutRef = useRef<HTMLDivElement>(null);
  const wasAgentDrawerOpenRef = useRef(isAgentDrawerOpen);
  const drawerReturnFocusRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return undefined;
    const siblings: HTMLElement[] = [];
    for (const child of Array.from(layout.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (
        child.dataset.zhiyuRegion === 'agent-panel'
        || child.dataset.zhiyuAgentPanelBackdrop === 'true'
      ) {
        continue;
      }
      siblings.push(child);
    }
    const wasOpen = wasAgentDrawerOpenRef.current;
    wasAgentDrawerOpenRef.current = isAgentDrawerOpen;

    if (isAgentDrawerOpen) {
      // Capture the triggering control BEFORE marking siblings inert — setting
      // `inert` synchronously blurs any active element inside the inert subtree.
      if (!wasOpen && typeof document !== 'undefined') {
        const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const panel = layout.querySelector<HTMLElement>('[data-zhiyu-region="agent-panel"]');
        if (
          activeEl
          && activeEl !== document.body
          && activeEl !== document.documentElement
          && !panel?.contains(activeEl)
        ) {
          drawerReturnFocusRef.current = activeEl;
        }
      }
      for (const sibling of siblings) {
        sibling.setAttribute('inert', '');
        sibling.setAttribute('aria-hidden', 'true');
      }
    } else {
      for (const sibling of siblings) {
        sibling.removeAttribute('inert');
        sibling.removeAttribute('aria-hidden');
      }
      // Restore focus synchronously right after removing `inert` so Escape /
      // close returns immediately to the exact trigger rather than `<body>`.
      if (wasOpen && typeof document !== 'undefined') {
        const returnTarget = drawerReturnFocusRef.current;
        drawerReturnFocusRef.current = null;
        const panel = layout.querySelector<HTMLElement>('[data-zhiyu-region="agent-panel"]');
        const currentActive = document.activeElement;
        if (
          returnTarget?.isConnected
          && !returnTarget.matches(':disabled')
          && !returnTarget.closest('[inert]')
          && (
            !currentActive
            || currentActive === document.body
            || currentActive === document.documentElement
            || Boolean(panel?.contains(currentActive))
          )
        ) {
          returnTarget.focus({ preventScroll: true });
        }
      }
    }
    return () => {
      for (const sibling of siblings) {
        sibling.removeAttribute('inert');
        sibling.removeAttribute('aria-hidden');
      }
    };
  }, [isAgentDrawerOpen, sidebarVisible, evidence.auth.ready, discovery]);
  const acknowledgedPlacementKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!resourcePackPlacementKey) return;
    acknowledgedPlacementKeyRef.current = null;
    openPanel('appearance');
  }, [resourcePackPlacementKey]);
  useLayoutEffect(() => {
    if (!resourcePackPlacementKey
      || rightPanelMode !== 'agent'
      || activeAgentTab !== 'appearance'
      || acknowledgedPlacementKeyRef.current === resourcePackPlacementKey) {
      return;
    }
    acknowledgedPlacementKeyRef.current = resourcePackPlacementKey;
    onResourcePackPlacementReady(resourcePackPlacementKey);
  }, [
    activeAgentTab,
    onResourcePackPlacementReady,
    resourcePackPlacementKey,
    rightPanelMode,
  ]);
  const composerRootRef = useRef<HTMLDivElement>(null);
  const [composerInset, setComposerInset] = useState<number>();
  useLayoutEffect(() => {
    const element = composerRootRef.current;
    if (!element) return;
    const measure = () => setComposerInset(Math.ceil(element.getBoundingClientRect().height) + 24);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [composerKey]);
  const openAppearanceConfig = () => {
    openPanel('appearance');
  };
  const openBehaviorConfig = () => {
    openPanel('behavior');
  };
  return (
    <main
      className="zhiyu-agent-chat"
      aria-label="织羽伙伴对话"
      data-zhiyu-screen="home"
      data-zhiyu-product-stage={product.stage}
      data-zhiyu-readiness-score={product.readinessScore}
      data-zhiyu-agent-chat-shell="primary"
    >
      <div
        className="zhiyu-agent-chat__workspace"
        data-zhiyu-product-shell="workspace"
        data-zhiyu-primary-ui="true"
      >
      <div
        ref={layoutRef}
        className={`zhiyu-agent-chat__layout${discovery || rightPanelMode === 'closed' ? ' is-side-closed' : ''}`}
        data-zhiyu-side-panel-state={rightPanelMode}
        data-zhiyu-rail-visible={sidebarVisible && evidence.auth.ready}
        data-zhiyu-relationship-rail-state={hasLocalPartners ? 'available' : 'empty'}
      >
        {sidebarVisible && evidence.auth.ready ? <DesktopPresenceRail
          onDiscover={onDiscover} discovering={Boolean(discovery)}
          agents={evidence.inventory.localAgents.map((agent) => ({
            itemKey: agent.agentHandle,
            agentHandle: agent.agentHandle,
            displayName: agent.displayName,
            avatarUrl: agent.avatarUrl,
          }))}
          readIntroduction={readIntroduction}
          onOpenPartner={(handle, section) => { if (handle === evidence.localAgent.agentHandle) openPanel(section); else onSelectLocalAgent(handle, section); }}
          currentAgentHandle={evidence.localAgent.agentHandle}
          currentPartnerName={currentPartnerName}
          hasCurrentPartner={hasCurrentPartner}
          onOpenCurrentAgent={() => {
            openPanel('overview');
          }}
          onSelectAgent={(agentHandle) => {
            onSelectLocalAgent(agentHandle);
          }}
        /> : null}

        {discovery ?? <ZhiyuResourcePackSurface
          className="zhiyu-chat-canvas"
          effectiveSource={resourcePackPresentation.effectiveSource}
          phase={resourcePackPresentation.phase}
          scopedCssText={resourcePackPresentation.scopedCssText}
          data-zhiyu-region="conversation"
        >
          <ZhiyuResourcePackStatusNotice state={resourcePackPresentation} />
          <div
            className="zhiyu-chat-canvas__shell"
            data-zhiyu-agent-chat-state={evidence.chat.state}
            data-zhiyu-agent-chat-ready={String(evidence.chat.ready)}
            data-zhiyu-agent-chat-reason={evidence.chat.reasonCode}
            data-zhiyu-agent-chat-message-count={String(evidence.chat.messageCount)}
            data-zhiyu-agent-chat-event-types={evidence.chat.eventTypes.join(',')}
            data-zhiyu-agent-chat-request-id={evidence.chat.requestId ?? 'not_projected'}
            data-zhiyu-agent-chat-anchor-id={evidence.chat.conversationAnchorId ?? 'not_projected'}
          >
            <div className="zhiyu-chat-canvas__transcript">
              <CanonicalTranscriptView
                copy={{ ...messageCopy, bubbleVoiceMessageLabel: '语音消息', bubbleVoicePlayingLabel: '正在播放' }}
                messages={conversationMessagesForDisplay(displayMessages, primaryPartnerName)}
                messageActions={{
                  scopeKey: interactionScope, playback, onQuote: quote.prepare,
                  onLocateMessage: historyView.locate,
                  onReturnToComposer: () => composerRootRef.current?.querySelector('textarea')?.focus(),
                  onOpenVoiceSettings: openAppearanceConfig,
                }}
                positionRequest={historyView.positionRequest}
                onPositionChange={position => { readPosition.current = position; }}
                onUserNavigate={historyView.cancelNavigation}
                activeConversationId={evidence.conversation.conversationAnchorId}
                error={accessDenied ? '当前无法访问这段对话，未发送的文字仍已保留。' : undefined}
                errorAction={accessDenied ? <button type="button" className="underline" onClick={onRefreshConversation}>重新检查访问</button> : null}
                agentName={primaryPartnerName}
                bannerContent={avatarLaunchFeedback || evidence.chat.mediaReadError || historyView.status !== 'live' || historyView.returnPosition || historyMedia?.getReadError() ? <div className="grid gap-2">
                  {(historyView.status !== 'live' || historyView.returnPosition) ? <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    {historyView.status === 'loading' ? '正在定位原文…' : historyView.status === 'error' ? '暂时无法读取原文。' : null}
                    {historyView.status === 'error' ? <button type="button" className="rounded px-2 py-1 underline" onClick={historyView.retry}>{messageCopy.historyRetryLabel}</button> : null}
                    <button type="button" className="rounded px-2 py-1 underline" onClick={historyView.returnToPrevious}>返回刚才位置</button>
                    <button type="button" className="rounded px-2 py-1 underline" onClick={historyView.returnToLatest}>回到最新消息</button>
                  </div> : null}
                  {historyMedia?.getReadError() ? <div role="status" className="px-3 py-2 text-sm">图片暂时无法读取，文字已保留。 <button type="button" className="underline" onClick={() => historyMedia.retryFailed()}>重试读取图片</button></div> : null}
                  {avatarLaunchFeedback ? <AvatarLaunchNotice
                    feedback={avatarLaunchFeedback}
                    onRetry={avatarLaunchAction.state === 'ready' ? onAvatarLaunch : undefined}
                    onOpenAppearance={openAppearanceConfig}
                    onOpenNimi={onDesktopOpenRuntimeSettings}
                    onDismiss={onDismissAvatarLaunchFeedback}
                  /> : null}
                  {evidence.chat.mediaReadError ? <div role="status" className="rounded-lg bg-[var(--nimi-surface-card)] px-3 py-2 text-sm">
                  图片暂时无法加载，文字仍可使用。{' '}
                  <button type="button" className="underline" disabled={evidence.chat.mediaReadError === 'retrying'} onClick={onReloadImages}>
                    {evidence.chat.mediaReadError === 'retrying' ? '正在重新加载图片…' : '重新加载图片'}
                  </button>
                  </div> : null}
                </div> : undefined}
                formatDateLabel={formatZhiyuTranscriptDateLabel}
                emptyEyebrow={hasCurrentPartner ? '' : 'ZHIYU'}
                emptyTitle={hasCurrentPartner ? '' : emptyTitle}
                emptyDescription={hasCurrentPartner ? '' : emptyDescription}
                emptyStateContent={hasCurrentPartner ? <AgentIntroduction key={evidence.localAgent.agentHandle} introduction={introduction} imageMaxSize="clamp(180px, calc(100dvh - 630px), 420px)" unavailable={introductionUnavailable} onRetry={retryIntroduction} displayName={currentPartnerName} avatarUrl={currentPartnerAvatar} locale="zh-CN" questionsEnabled={!chatDisabled} onPrefill={onDraftChange} /> : undefined}
                content={noLocalPartnerEmptyState}
                footerContent={(
                  <>
                    {chatTurnNotices}
                    {evidence.chat.controlState && evidence.conversation.agentHandle && evidence.conversation.conversationAnchorId ? <LocalAppConversationFollowUpControl
                      agentHandle={evidence.conversation.agentHandle} conversationAnchorId={evidence.conversation.conversationAnchorId}
                      state={evidence.chat.controlState} conversation={conversation} refresh={onRefreshConversation} translate={followUpCopy} onOpenAgentCenter={openBehaviorConfig} /> : null}
                    {chatFooter}
                    <ZhiyuAgentActivityReferences agentHandle={evidence.conversation.agentHandle} navigationKey={historyView.positionRequest?.requestKey} />
                    <span
                      data-zhiyu-transcript-end="true"
                      aria-hidden="true"
                      className="block h-px w-full"
                    />
                  </>
                )}
                widthClassName="w-full max-w-none"
                widthPositionClassName="mx-0"
                scrollViewportWidthClassName="w-full"
                contentPaddingBottomClassName={hasCurrentPartner && evidence.chat.messageCount === 0 ? 'pb-[120px]' : 'pb-[clamp(160px,18vh,220px)]'}
                contentBottomInsetPx={hasCurrentPartner ? composerInset : undefined}
                disableRpContent
                renderMessageContent={message => message.kind === 'text' && message.metadata?.canonicalPartial && !message.text.trim() && message.status !== 'streaming' && message.status !== 'pending'
                  ? <p role="status" data-chat-copy-ignore="true" className="inline-flex items-center rounded-xl border border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-surface-card)_82%,transparent)] px-3 py-1.5 text-xs text-[var(--nimi-text-secondary)]">{message.status === 'canceled' ? '已停止。' : '这次未收到完整回复。'}</p>
                  : undefined}
                renderMessageAccessory={(message) => {
                  const reply = !destination.panel && message.sessionId === evidence.conversation.conversationAnchorId
                    && (message.role === 'agent' || message.role === 'assistant') && message.metadata?.canonicalMessageCommitted === true
                    && !message.metadata.canonicalPartial && typeof message.metadata.canonicalTurnId === 'string'
                    ? readReceipts.replies.get(`turn:${message.metadata.canonicalTurnId}`) : undefined;
                  return <>
                  {reply ? <ZhiyuConversationReadReceipt reply={reply} state={readReceipts} /> : null}
                  {message.metadata?.canonicalPartial && message.text.trim() && message.status !== 'streaming'
                    ? <p className="text-xs text-[var(--nimi-text-muted)]">{message.status === 'canceled' ? '已停止，保留已收到的内容。' : '回复未完成，已收到的内容已保留。'}</p>
                    : message.metadata?.canonicalMediaRunning ? <p className="text-xs text-[var(--nimi-text-muted)]">文字已完成，媒体仍在处理。可以继续聊天。</p> : null}
                  {message.metadata?.canonicalMediaRunning && (message.role === 'agent' || message.role === 'assistant') && evidence.conversation.agentHandle && evidence.conversation.conversationAnchorId ? <LocalAppConversationMediaStopButton
                    agentHandle={evidence.conversation.agentHandle} conversationAnchorId={evidence.conversation.conversationAnchorId}
                    turnId={String(message.metadata.canonicalTurnId)} conversation={conversation}
                    label="停止生成媒体" errorLabel="尚未确认停止结果。文字回复已保留，可以继续聊天。" /> : null}
                  {Array.isArray(message.metadata?.canonicalImageFailures) && message.kind === 'text' && (message.role === 'agent' || message.role === 'assistant') ? message.metadata.canonicalImageFailures.map((failure: { actionId: string; reasonCode: string | null; message: string | null }) =>
                    <div key={failure.actionId} className="my-2 text-sm" role="status"><p>图片暂未生成，文字回复已保留，可以继续聊天。</p><details className="text-xs"><summary>技术详情</summary>{failure.reasonCode}{failure.message ? ` · ${failure.message}` : ''}</details></div>) : null}
                </>; }}

              />
            </div>
          </div>
            <div className="zhiyu-chat-canvas__overlay">
              <div className="zhiyu-chat-canvas__overlay-inner">
                <div
                  ref={composerRootRef}
                  className="zhiyu-chat-canvas__composer"
                  data-zhiyu-composer-state={composerState}
                  data-zhiyu-submit-enabled={String(submitEnabled)}
                >
              <div className="px-5">
                <LocalAppConversationPlayer className="zhiyu-chat-canvas__message-player mb-2" playback={playback} copy={messageCopy} onLocateMessage={historyView.locate} onOpenSettings={openAppearanceConfig} />
              </div>
              <CanonicalComposer
                key={composerKey}
                adapter={chatComposerAdapter}
                attachmentAdapter={attachmentAdapter}
                attachments={attachments}
                onAttachmentsChange={setAttachments}
                attachLabel="添加图片"
                sendLabel="发送"
                copy={messageCopy}
                voiceState={voiceState}
                text={draft}
                onTextChange={onDraftChange}
                disabled={chatDisabled}
                submitDisabled={!transportConnected || voiceStatus === 'starting' || voiceStatus === 'recording' || voiceStatus === 'transcribing' || (quote.state.status !== 'empty' && quote.state.status !== 'ready')}
                quoteSlot={<LocalAppConversationQuotePreview quote={quote} copy={messageCopy} onReturnToComposer={() => composerRootRef.current?.querySelector('textarea')?.focus()} />}
                placeholder={hasCurrentPartner ? `和 ${currentPartnerName} 聊点什么...` : hasLocalPartners ? '先选择本地伙伴...' : '添加本地伙伴后开始聊天...'}
                runtimeHint={chatRuntimeHint}
                sendHint={evidence.chat.state === 'streaming' ? '回复中' : isZhiyuAgentBusyReason(evidence.chat.reasonCode) ? '重试' : undefined}
                layout="stacked"
                leadingSlot={(
                  <ComposerAvatarButton
                    currentPartnerName={currentPartnerName}
                    currentPartnerAvatarUrl={currentPartnerAvatar}
                    hasCurrentPartner={hasCurrentPartner}
                    hasLocalPartners={hasLocalPartners}
                    canDiscover={evidence.inventory.ready}
                    onDiscover={onDiscover}
                    agentHandle={evidence.localAgent.agentHandle}
                    readIntroduction={readIntroduction}
                    onOpenPartner={openPanel}
                  />
                )}
                toolbarSlot={(
                  <ComposerModeTools
                    avatarLaunchAction={avatarLaunchAction}
                    avatarLaunchPending={avatarLaunchFeedback?.state === 'pending'}
                    hasCurrentPartner={hasCurrentPartner}
                    hasLocalPartners={hasLocalPartners}
                    onAvatarLaunch={onAvatarLaunch}
                    onOpenAppearance={openAppearanceConfig}
                    onOpenBehavior={openBehaviorConfig}
                    onOpenWorkHandoff={hasCurrentPartner && hasZhiyuWorkHandoffBridge() ? () => setWorkHandoffOpen(true) : undefined}
                  />
                )}
                trailingSlot={(
                  <ComposerAgentCenterButton
                    open={rightPanelMode === 'agent'}
                    disabled={!hasCurrentPartner && rightPanelMode !== 'agent'}
                    disabledReason={hasLocalPartners ? '请先选择本地伙伴后打开伙伴中心' : '添加本地伙伴后可打开伙伴中心'}
                    onToggleAgentPanel={() => {
                      if (rightPanelMode === 'agent') {
                        openPanel();
                        return;
                      }
                      if (!hasCurrentPartner) {
                        return;
                      }
                      openPanel('overview');
                    }}
                  />
                )}
                className="zhiyu-chat-canvas__canonical-composer"
              />
                </div>
                <div className="zhiyu-chat-canvas__status">
            <span className="zhiyu-chat-canvas__labeled-chip" data-zhiyu-labeled-chip="conversation">
              <span className="zhiyu-chat-canvas__chip-label">会话</span>
              <StatusBadge tone={evidence.conversation.ready ? 'success' : 'warning'} shape="dot">
                {formatReasonLabel(evidence.conversation.ready, evidence.conversation.reasonCode)}
              </StatusBadge>
            </span>
            <span className="zhiyu-chat-canvas__labeled-chip" data-zhiyu-labeled-chip="chat">
              <span className="zhiyu-chat-canvas__chip-label">回复</span>
              <StatusBadge tone={evidence.chat.ready ? 'success' : evidence.chat.state === 'failed' ? 'danger' : evidence.chat.state === 'idle' ? 'neutral' : 'warning'} shape="dot">
                {chatReplyChipLabel(evidence)}
              </StatusBadge>
            </span>
            <CompanionEmotionStatus companion={evidence.companion} />
                </div>
              </div>
            </div>
        </ZhiyuResourcePackSurface>}

        <AnimatePresence>
          {!discovery && rightPanelMode !== 'closed' ? (
            <ZhiyuDrawerBackdrop
              key="zhiyu-agent-panel-backdrop"
              motionProps={drawerBackdropMotion}
              onClose={() => openPanel()}
            />
          ) : null}
          {!discovery && rightPanelMode !== 'closed' ? (
            <RightAgentPanel
              key="zhiyu-agent-panel"
              managedReturnFocus
              onDiscover={onDiscover}
              onOpenHomePartner={onOpenHomePartner}
              mode={rightPanelMode}
              evidence={evidence}
              currentPartnerName={currentPartnerName}
              activeTab={activeAgentTab}
              onActiveTabChange={commitPanel}
              onClose={() => commitPanel(undefined)}
              onOpenDesktopRuntimeSettings={onDesktopOpenRuntimeSettings ? () => { void onDesktopOpenRuntimeSettings(); } : undefined}
              onRetryAgentCenter={onRetryAgentCenter}
              onAvatarLaunch={onAvatarLaunch}
              session={agentCenterSession}
              navigationRef={agentCenterNavigationRef}
            />
          ) : null}
        </AnimatePresence>
      </div>
      </div>
      <ZhiyuWorkHandoffDialog
        key={`${viewKey}:${evidence.localAgent.agentHandle ?? ''}`}
        open={harnessHandoffOpen}
        viewKey={viewKey}
        drafts={handoffDrafts}
        signal={runtimeSignal}
        partnerName={currentPartnerName}
        agentHandle={evidence.localAgent.agentHandle ?? null}
        currentDraft={draft}
        recentTopicHints={displayMessages
          .filter((message) => message.role === 'user' && typeof message.text === 'string' && message.text.trim().length > 0)
          .slice(-5)
          .map((message) => message.text.trim())}
        onClose={() => setWorkHandoffOpen(false)}
      />
    </main>
  );
}

function ZhiyuDrawerBackdrop({
  motionProps,
  onClose,
}: {
  motionProps: NimiOverlayMotionProps;
  onClose: () => void;
}) {
  const isPresent = useIsPresent();
  return (
    <motion.div
      className="zhiyu-agent-center-backdrop"
      data-zhiyu-agent-panel-backdrop="true"
      aria-hidden="true"
      onClick={isPresent ? onClose : undefined}
      {...motionProps}
      style={{ ...motionProps.style, pointerEvents: isPresent ? 'auto' : 'none' }}
    />
  );
}

function describeZhiyuVoiceUnavailable(reason: AppConversationHostUnavailable, interrupted: boolean): string {
  if (reason.reasonCode === 'MICROPHONE_PERMISSION_DENIED') {
    return '未能获取麦克风权限，请在系统或浏览器设置中允许访问麦克风后重试。';
  }
  if (reason.reasonCode === 'MICROPHONE_DEVICE_UNAVAILABLE') {
    return '未检测到可用的麦克风设备，请检查输入设备连接后重试。';
  }
  if (reason.reasonCode === 'MICROPHONE_RECORDING_LIMIT_EXCEEDED') {
    return '单次录音已达 5 分钟上限，已停止录音且未发送，请重新录制。';
  }
  if (reason.reasonCode === 'RECORDED_AUDIO_UNAVAILABLE') {
    return '无法读取录音内容，请重试或改为文字输入。';
  }
  if (interrupted) {
    return '录音已中断，未完成的语音已丢弃，请重试。';
  }
  return '无法开始录音，请检查麦克风状态后重试。';
}

function describeZhiyuVoiceError(error: unknown, stage: 'capture' | 'transcribe'): string {
  if (stage === 'capture') {
    const name = error instanceof Error ? error.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
      return '未能获取麦克风权限，请在系统或浏览器设置中允许访问麦克风后重试。';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return '未检测到可用的麦克风设备，请检查输入设备连接后重试。';
    }
    return '无法开始录音，请检查麦克风状态后重试。';
  }
  return '语音转写未能完成，请重试或改为文字输入。';
}

async function browserAttachmentPayload(
  attachment: BrowserDataUrlAttachment,
): Promise<ZhiyuRuntimeAgentChatAttachment> {
  const response = await fetch(attachment.dataUrl);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(attachment.mimeType)) {
    throw new Error('Unsupported conversation image MIME.');
  }
  return {
    bytes,
    mimeType: attachment.mimeType as ZhiyuRuntimeAgentChatAttachment['mimeType'],
    displayName: attachment.name,
  };
}

function followUpCopy(key: string, values?: Record<string, string | number>): string {
  const copy: Record<string, string> = {
    'Chat.followUpTitle': '主动联系与续聊', 'Chat.followUpDescription': '允许伙伴在确有想法时额外补一句，然后等待你的回应。生活模拟和主动联系可分别设置。',
    'Chat.freeContactOn': '自发联系已开启', 'Chat.freeContactOff': '自发联系已关闭', 'Chat.followUpManage': '管理生活与联系', 'Chat.followUpLimit': '最多额外补一句，仍受勿扰和后台额度限制',
    'Chat.followUpPending': `已安排在 ${values?.time ?? ''} 回复`, 'Chat.followUpCancel': '取消这次续聊',
    'Chat.followUpNone': '没有等待中的续聊。',
    'Chat.followUpStartedNotice': '已经开始的回复请使用停止回复。', 'Chat.followUpUnavailable': '续聊状态暂不可用。',
    'Chat.followUpChanged': '未能更新，请刷新后再试。', 'Chat.followUpRefresh': '刷新状态',
  };
  return copy[key] ?? key;
}

function submissionCopy(key: string, values?: Record<string, string | number>): string {
  const copy: Record<string, string> = {
    'Chat.agentSubmissionRetryPending': "上次重新回答的请求尚未确认", 'Chat.agentSubmissionPending': '上条消息尚未确认送达',
    'Chat.agentSubmissionRecoverNotice': "若伙伴已收到，会直接同步原有进度；若尚未收到，则会继续发送，可能产生模型费用。",
    'Chat.agentSubmissionAttachments': `已保留 ${values?.count ?? ''} 个附件。`, 'Chat.agentSubmissionUnknown': "暂未查到结果，可在「详情」中继续处理",
    'Chat.agentSubmissionCheckFailed': '暂时无法确认，请稍后重试。', 'Feedback.technicalDetails': '技术详情',
    'Chat.agentOpenConfiguration': '检查伙伴模型',
    'Chat.agentSubmissionWorking': '正在确认状态…', 'Chat.agentSubmissionRetryRecover': '继续上次重新回答', 'Chat.agentSubmissionRecover': '继续这条消息',
    'Chat.agentSubmissionQuoteRetained': '原请求包含一条引用。',
    'Chat.agentSubmissionOtherOptions': '详情', 'Chat.agentSubmissionCheck': "检查状态", 'Chat.agentSubmissionKeepAsDraft': '取回文字作为草稿',
    'Chat.agentSubmissionDismiss': '关闭提示', 'Chat.agentSubmissionDraftNotice': "若伙伴已开始回复，回复仍会继续；放回输入框时仅保留文字。",
  };
  return copy[key] ?? key;
}
