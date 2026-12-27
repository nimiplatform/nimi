import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ListChecks, Settings2 } from 'lucide-react';
import { canUseForWork } from '@nimiplatform/home-shell-ui/partner';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import type { NimiLocalAppAgentReference } from '@nimiplatform/sdk/app';
import { Button, IconButton, InlineAlert, LoadingSkeleton, Tooltip } from '@nimiplatform/kit/ui';
import { agentSubmissionRejection, createConversationRowProjector, createBrowserAppConversationHostPort, createCanonicalConversationMediaReader, reconcileAgentSubmission,
  observeLocalAppConversation, useAgentComposerPersistence, type AgentPendingSubmission, type AppConversationHostUnavailable, type CanonicalConversationProjection,
  type LocalAppConversationObservation } from '@nimiplatform/kit/features/chat/headless';
import { useAgentIntroduction, useLocalAppConversationHistory, useLocalAppConversationPlayback, useLocalAppConversationQuote, type ConversationReadPosition } from '@nimiplatform/kit/features/chat/runtime';
import { AgentIntroduction, CanonicalComposer, CanonicalConversationPane, CanonicalTranscriptView, getMessageInteractionCopy,
  LocalAppConversationMediaStopButton, LocalAppConversationPlayer, LocalAppConversationQuotePreview, } from '@nimiplatform/kit/features/chat/ui';
import type { ConversationCanonicalMessage } from '@nimiplatform/kit/features/chat';
import { useAppStoreApi, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import type { HomeDestination } from '../../app-shell/providers/home-navigation.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { RelationshipActionsMenu } from '../relationship/relationship-actions-menu.js';
import { readHomePartner } from '../agents/partner-navigation.js';
import { useHomeAppActivity } from '../system-entry/system-entry-context.js';
import { homePartnerDraftKey } from '../home/home-partner-draft.js';
import { useOpenHomeWorkRequest } from '../home/home-omni-memory.js';
import { useContactsScope } from './contacts-scope.js';
import { toAgentReferenceTargetSummary } from './chat-sidebar-targets.js';
import { ChatComposerLeadingAvatar } from './chat-shared-composer-leading-avatar.js';
import { ChatAgentSceneBackground } from './chat-agent-scene-background.js';
import { CHAT_COMPOSER_RAIL_RESERVE_CLASS, CHAT_CONTENT_WIDTH_CLASS, CHAT_CONTENT_POSITION_CLASS,
  CHAT_TRANSCRIPT_BOTTOM_RESERVE_CLASS, CHAT_TRANSCRIPT_SCROLL_VIEWPORT_CLASS } from './chat-shared-content-layout.js';
import { ChatCompanionReadReceipt } from './chat-companion-read-receipt.js';
import { localAgentConfigurationFailure, toChatUserFacingRuntimeError } from './chat-runtime-error-message.js';
import { useChatReadPosition } from './use-chat-read-position.js';
import { launchAgentConversationFromDisplay } from './agent-conversation-launcher.js';
import { AgentFollowUpControl } from './chat-agent-follow-up-control.js';
import { AgentSubmissionRecovery } from './chat-agent-submission-recovery.js';
import { DisplayShortcut } from '../agents/partner-display.js';
import { isPrimaryReply, materializeCanonicalConversationBundle } from './chat-agent-canonical-conversation-projection.js';

type Target = NonNullable<HomeDestination['partnerChat']>;
type Reference = NimiLocalAppAgentReference;
type FailedPartnerSendPayload = Readonly<{
  value: string;
  retryOfTurnId?: string;
  artifactIds: readonly string[];
  quotation: NonNullable<AgentPendingSubmission['quote']> | null;
  quoteRevision: number;
}>;

function createDraft() {
  let text = '';
  let revision = 0;
  const listeners = new Set<() => void>();
  return {
    get current() { return text; },
    set current(value) { if (value !== text) { text = value; revision++; listeners.forEach(listener => listener()); } },
    get revision() { return revision; },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

// @nimi-authority: rule.nimi.desktop.agent-projection.r002
export function HomePartnerConversation({ target, railReserved = false }: { target: Target; railReserved?: boolean }) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const navigation = useHomeNavigation();
  const { auth, accountId, scope } = useContactsScope();
  const selected = useQuery({
    queryKey: ['home-contact-conversation', scope, target.localAgentRef],
    enabled: auth.status === 'authenticated',
    retry: false, gcTime: 0, networkMode: 'always',
    queryFn: async ({ signal }) => {
      const partner = await readHomePartner({ sdk, accountId, localAgentRef: target.localAgentRef, isCurrent: () => !signal.aborted });
      if (!partner || partner.lifecycle !== AgentLifecycleStatus.ACTIVE) return { partner };
      signal.throwIfAborted();
      const { reference } = await sdk.resolveDesktopAgentReference({ localAgentRef: target.localAgentRef });
      if (!reference) throw new Error('Partner unavailable');
      signal.throwIfAborted();
      const selectedReference = reference as Reference; // The Desktop resolver validates the same public handle format.
      const { conversationAnchorId } = await sdk.conversation().open({ agentHandle: selectedReference.agentHandle });
      return { partner, reference: selectedReference, conversationAnchorId };
    },
  });
  if (auth.status !== 'authenticated' && auth.status !== 'refresh-pending') return <p className="py-6 text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.partners.signIn')}</p>;
  if (selected.isPending) return <div className="py-6"><LoadingSkeleton lines={4} /></div>;
  if (selected.isError) return <div className="py-6"><InlineAlert tone="warning" action={<Button onClick={() => { void selected.refetch(); }}>{t('Common.retry')}</Button>}>{t('runtimeConfig.partners.unavailable')}</InlineAlert></div>;
  const { partner, reference, conversationAnchorId } = selected.data!;
  if (!reference || !conversationAnchorId) return <div className="space-y-3 py-6">
    <p className="text-sm text-[var(--nimi-text-primary)]">{partner?.displayName} · {t(`runtimeConfig.partners.lifecycle.${partner?.lifecycle ?? 0}`, { defaultValue: t('runtimeConfig.partners.unavailable') })}</p>
    {partner ? <Button onClick={() => { void navigation.push({ id: 'contacts', contactView: 'partners', partner: { localAgentRef: target.localAgentRef } }); }}>{t('Chat.contactsProfile')}</Button> : null}
  </div>;
  return <PartnerTranscript key={scope + ':' + reference.agentHandle + ':' + conversationAnchorId}
    target={target} reference={reference} anchor={conversationAnchorId} scope={scope}
    accountId={accountId} railReserved={railReserved} refreshReference={() => { void selected.refetch(); }} />;
}

function PartnerTranscript({ target, reference, anchor, scope, accountId, railReserved, refreshReference }: {
  target: Target; reference: Reference; anchor: string; scope: string; accountId: string; railReserved: boolean; refreshReference: () => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = getMessageInteractionCopy(i18n.language);
  const sdk = useDesktopRendererSdk();
  const navigation = useHomeNavigation();
  const store = useAppStoreApi();
  const openHomeWorkRequest = useOpenHomeWorkRequest();
  const [selection, setSelection] = useState<string[]>();
  const activity = useHomeAppActivity();
  const client = useCallback(() => sdk.appProduct(), [sdk]);
  const conversation = useCallback(() => sdk.conversation(), [sdk]);
  const getIntroduction = useCallback<ReturnType<typeof client>['agents']['getIntroduction']>(
    request => client().agents.getIntroduction(request), [client],
  );
  const { introduction, unavailable: introductionUnavailable, retry: retryIntroduction } = useAgentIntroduction({
    agentHandle: reference.agentHandle, getIntroduction,
  });
  const composer = useRef<HTMLDivElement>(null);
  const identity = useMemo(() => ({ agentHandle: reference.agentHandle, conversationAnchorId: anchor }), [reference.agentHandle, anchor]);
  const current = useRef(false);
  const [projection, setProjection] = useState<CanonicalConversationProjection | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<{
    message: string;
    configuration: boolean;
    canManualRetry: boolean;
    isOutcomeUncertain: boolean;
  } | null>(null);
  const [lastFailedSend, setLastFailedSend] = useState<FailedPartnerSendPayload | null>(null);
  const [mediaRevision, setMediaRevision] = useState(0);
  const observer = useRef<LocalAppConversationObservation | null>(null);
  const media = useRef<ReturnType<typeof createCanonicalConversationMediaReader> | null>(null);
  const position = useRef<ConversationReadPosition | null>(null);
  const [draft] = useState(createDraft);
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<{ artifactId: string; name: string } | null>(null);
  const voiceAction = useRef<AbortController | null>(null);
  const [voice, setVoice] = useState<{ status: 'starting' | 'recording' | 'transcribing'; action: AbortController } | null>(null);
  const [working, setWorking] = useState(false);
  const locked = useRef(false);
  const port = useMemo(() => createBrowserAppConversationHostPort(), []);
  const cancelVoice = useCallback(() => {
    const action = voiceAction.current;
    if (!action) return;
    voiceAction.current = null;
    action.abort();
    if (current.current) setVoice(null);
    void port.voiceInput.cancel();
  }, [port]);
  const report = (reason: unknown) => {
    if (!current.current) return;
    const described = toChatUserFacingRuntimeError(reason, t('Chat.contactsActionFailed'), t, { localAgent: true });
    setError({
      message: described.message,
      configuration: localAgentConfigurationFailure(described.code),
      canManualRetry: described.canManualRetry !== false,
      isOutcomeUncertain: Boolean(described.isOutcomeUncertain),
    });
  };
  const updateDraft = useCallback((value: string) => {
    draft.current = value;
    setText(value);
    setLastFailedSend(null);
  }, [draft]);
  const isCurrent = useCallback(() => current.current, []);
  useEffect(() => {
    current.current = true;
    setLastFailedSend(null);
    const access = store.getState().auth;
    const unsubscribe = store.subscribe(state => { if (state.auth.user?.id !== access.user?.id ||
      state.auth.authorizationRevision !== access.authorizationRevision || state.auth.user?.realmEnvironmentId !== access.user?.realmEnvironmentId) {
      cancelVoice();
      current.current = false;
      observer.current?.close();
      media.current?.close();
    } });
    const call = conversation();
    observer.current = observeLocalAppConversation({ conversation: call, scope: identity, onProjection: setProjection,
      onStatus: (status, reason) => {
        if (status === 'error') { cancelVoice(); setUnavailable(true); setProjection(null); report(reason); }
        if (status === 'ready') setUnavailable(false);
      } });
    media.current = createCanonicalConversationMediaReader({ conversation: call, scope: identity, onChange: () => setMediaRevision(n => n + 1),
      onAccessDenied: reason => observer.current?.invalidateAccess(reason) });
    return () => {
      current.current = false;
      unsubscribe();
      observer.current?.close();
      media.current?.close();
      cancelVoice();
    };
  }, [identity, conversation, cancelVoice, store]);

  const scopeKey = scope + ':' + reference.agentHandle + ':' + anchor;
  const accessDenied = unavailable;
  const quote = useLocalAppConversationQuote({ ...identity, scopeKey, conversation, accessDenied,
    onAccessDenied: reason => observer.current?.invalidateAccess(reason) });
  useEffect(() => {
    setLastFailedSend((currentFailed) => (
      currentFailed && currentFailed.quoteRevision !== quote.revision ? null : currentFailed
    ));
  }, [quote.revision]);
  const history = useLocalAppConversationHistory({ ...identity, scopeKey, conversation, accessDenied,
    liveProjection: projection, capturePosition: () => position.current, onAccessDenied: reason => observer.current?.invalidateAccess(reason) });
  const readPosition = useChatReadPosition('partner:' + anchor, {
    positionRequest: history.positionRequest, onPositionChange: value => { position.current = value; }, onUserNavigate: history.cancelNavigation,
  });
  const playback = useLocalAppConversationPlayback({ agentHandle: unavailable ? null : identity.agentHandle, conversationAnchorId: anchor, conversation, accessKey: scopeKey });
  const persistence = useAgentComposerPersistence({ scopeKey, ...identity, agentBinding: reference.agentBinding, client, draft, isCurrent,
    subscribe: draft.subscribe, onRestored: () => setText(draft.current), quoteDraft: quote.draftRef, subscribeQuote: quote.subscribe });
  const pending = persistence.submission;
  const prefill = target.draft;
  const [consumedPrefill, setConsumedPrefill] = useState<string>();
  const draftConflict = Boolean(prefill && prefill.text !== consumedPrefill && (text || quote.state.status !== 'empty' || pending || attachment));
  const finishPrefill = useCallback(() => {
    void navigation.replace({ id: 'contacts', partnerChat: { localAgentRef: target.localAgentRef } });
  }, [navigation, target.localAgentRef]);
  const takePrefill = useCallback((append: boolean) => {
    if (!prefill || !current.current) return;
    if (!append) { finishPrefill(); return; }
    updateDraft(draft.current ? draft.current + '\n' + prefill.text : prefill.text);
    setConsumedPrefill(prefill.text);
  }, [prefill, updateDraft, draft, finishPrefill]);
  useEffect(() => {
    if (!prefill || persistence.status !== 'saved') return;
    if (prefill.text !== consumedPrefill) {
      if (!draftConflict) takePrefill(true);
      return;
    }
    const sourceKey = prefill.source ? homePartnerDraftKey(accountId, prefill.source) : null;
    if (prefill.source && sourceKey && store.getState().homePartnerDrafts[sourceKey] === prefill.text) {
      store.getState().setHomePartnerDraft(accountId, prefill.source, '');
    }
    finishPrefill();
  }, [prefill, consumedPrefill, persistence.status, draftConflict, takePrefill, accountId, store, finishPrefill]);

  const targetMessageId = target.messageId ?? (target.turnId
    ? projection?.messages.find(message => message.turnId === target.turnId && isPrimaryReply(message))?.messageId
    : undefined);
  const positioned = useRef<string | null>(null);
  useEffect(() => {
    const id = targetMessageId;
    if (id && projection && positioned.current !== id) {
      positioned.current = id;
      void history.locate(id);
    }
  }, [targetMessageId, projection, history.locate]);

  const recordRow = useMemo(() => createConversationRowProjector<ReturnType<typeof materializeCanonicalConversationBundle>['messages'][number]>(), [identity]);
  const displayRow = useMemo(() => createConversationRowProjector<ConversationCanonicalMessage>(), [identity]);
  const visible = history.projection;
  const messages = useMemo(() => {
    if (!visible) return [];
    const { messages: records } = materializeCanonicalConversationBundle({
      row: recordRow, projection: visible, media: media.current ?? undefined, nowMs: 0,
      thread: { id: anchor, title: reference.displayName, updatedAtMs: 0, lastMessageAtMs: null,
        targetSnapshot: { ...identity, displayName: reference.displayName, avatarUrl: reference.avatarUrl,
          handle: '', worldId: null, worldName: null, bio: null, ownershipType: null, greeting: null, builtinDocsContext: null } },
    });
    return records.map(message => displayRow(message, [t], () => {
      const fallbackError = message.kind === 'image'
        ? t('Chat.imageGenerationFailed', { defaultValue: 'Could not generate image. Please try again.' })
        : t('Chat.agentReplyIncomplete');
      const userFacingError = message.error
        ? toChatUserFacingRuntimeError(
            { reasonCode: message.error.code, message: message.error.message },
            fallbackError,
            t,
            { localAgent: true },
          ).message
        : undefined;
      const contentText = message.kind === 'image' && message.status === 'error'
        ? (userFacingError || fallbackError)
        : message.contentText;
      return {
        id: message.id, sessionId: anchor, targetId: reference.agentHandle, source: 'agent',
        role: message.role, kind: message.kind === 'image' && message.status === 'pending' ? 'image-pending' : message.kind,
        createdAt: '', text: contentText,
        error: userFacingError,
        status: message.status === 'pending' && message.kind === 'text' ? 'streaming' : message.status,
        metadata: { ...message.metadataJson, artifactId: message.artifactId, mediaUrl: message.mediaUrl,
          mediaMimeType: message.mediaMimeType, ...(message.kind === 'image' ? { caption: contentText } : {}) },
      };
    }));
  }, [visible, anchor, reference, identity, mediaRevision, recordRow, displayRow, t]);
  const renderReplyStatus = (row: ConversationCanonicalMessage) => {
    if (row.role !== 'assistant' || row.kind !== 'text' || !row.metadata?.canonicalPartial) return undefined;
    if (row.status !== 'canceled' && row.status !== 'error') return undefined;
    return <p role="status" data-chat-copy-ignore className="mt-1 px-1 text-xs text-[var(--nimi-text-secondary)]">
      {row.status === 'canceled' ? t('Chat.agentReplyStopped') : t('Chat.agentReplyIncomplete')}
    </p>;
  };
  const eligible = messages.filter(canUseForWork);
  const selected = eligible.filter(row => selection?.includes(row.id));
  const canLeave = !working && !voice && !unavailable && !attachment && persistence.status === 'saved';
  const openExcerptDraft = async () => {
    if (!current.current || !selected.length || !canLeave) return;
    const excerpt = {
      agentBinding: reference.agentBinding,
      text: selected.map(row => t('Chat.contactsWorkLine', {
        name: row.role === 'user' ? t('Chat.contactsWorkSelf') : reference.displayName,
        text: row.text,
      })).join('\n\n'),
    };
    const result = await openHomeWorkRequest(excerpt);
    if (result.status === 'invalid' || result.status === 'failed') report(result.error);
  };
  const replies = new Map(activity.recent.records.filter(record => record.source.kind === 'runtime-agent' &&
    record.agent?.agentRef === reference.activityAgentRef && record.userView.unread).map(record => [record.key, record]));

  const run = async (action: () => Promise<void>, rethrow = false) => {
    if (locked.current || !current.current) return;
    locked.current = true;
    setWorking(true); setError(null); setLastFailedSend(null);
    try { await action(); } catch (reason) { report(reason); if (rethrow) throw reason; }
    finally { locked.current = false; if (current.current) setWorking(false); }
  };
  const onAdmitted = (submission: AgentPendingSubmission) => {
    // The first snapshot can already contain the reply, with no separate user row update.
    history.returnToLatest();
    if (submission.artifactIds.length) {
      setAttachment(slot => slot && submission.artifactIds.includes(slot.artifactId) ? null : slot);
    }
  };
  const send = async (
    value: string,
    retryOfTurnId?: string,
    explicitPayload?: Readonly<{
      artifactIds: readonly string[];
      quotation: NonNullable<AgentPendingSubmission['quote']> | null;
    }>,
  ) => {
    if (pending || unavailable) return;
    if (voiceAction.current) {
      if (voice?.status === 'recording' || voice?.status === 'transcribing') return;
      cancelVoice();
    }
    const requestId = crypto.randomUUID();
    const draftRevision = draft.revision;
    const quoteRevision = quote.revision;
    const artifactIds = explicitPayload
      ? [...explicitPayload.artifactIds]
      : !retryOfTurnId && attachment
        ? [attachment.artifactId]
        : [];
    const quotation = explicitPayload
      ? explicitPayload.quotation
      : !retryOfTurnId
        ? quote.state.input
        : null;
    const submission: AgentPendingSubmission = { requestId, conversationAnchorId: anchor, text: value.trim(), artifactIds,
      ...(retryOfTurnId ? { retryOfTurnId } : {}), ...(quotation ? { quote: quotation } : {}) };
    await persistence.prepare(submission, { textRevision: draftRevision, quoteRevision });
    if (!current.current) return;
    try {
      const admitted = await reconcileAgentSubmission({
        conversation: conversation(), agentHandle: identity.agentHandle, submission,
        sendIfMissing: true, isCurrent,
      });
      if (!admitted) return;
    } catch (reason) {
      if (!current.current) throw reason;
      if (!agentSubmissionRejection(reason)) {
        // The saved request owns this text until the user resolves it.
        if (!retryOfTurnId && draft.revision === draftRevision) updateDraft('');
        throw reason;
      }
      await persistence.acknowledge(requestId, { keepQuote: true });
      if (current.current && draft.revision === draftRevision && quote.draftRef.revision === quoteRevision) {
        setLastFailedSend({ value, ...(retryOfTurnId ? { retryOfTurnId } : {}), artifactIds, quotation, quoteRevision });
      }
      throw reason;
    }
    if (!current.current) return;
    setLastFailedSend(null);
    if (!retryOfTurnId && draft.revision === draftRevision) updateDraft('');
    if (!retryOfTurnId && quote.draftRef.revision === quoteRevision) quote.cancel();
    onAdmitted(submission);
    await persistence.acknowledge(requestId);
  };
  const openProfile = (settings: 'overview' | 'appearance') => {
    setLastFailedSend(null);
    void navigation.push({ id: 'contacts', contactView: 'partners',
      partner: { localAgentRef: target.localAgentRef, settingsSection: settings } });
  };
  const refresh = () => {
    setError(null);
    setLastFailedSend(null);
    void observer.current?.refresh();
  };
  const openPartnerChat = (initialComposerText?: string) => run(async () => {
    try {
      await launchAgentConversationFromDisplay({
        initialComposerText,
        messageId: targetMessageId,
        target: { ...identity, displayName: reference.displayName, avatarUrl: reference.avatarUrl, handle: '',
          worldId: null, worldName: null, bio: null, ownershipType: null, greeting: null, builtinDocsContext: null },
      });
    } catch {
      if (current.current) setError({ message: t('Chat.receiverUnavailable'), configuration: false, canManualRetry: false, isOutcomeUncertain: false });
    }
  });
  const regenerate = [...(projection?.turns ?? [])].reverse().find(turn => turn.canRegenerate);
  const located = target.turnId ? projection?.messages.some(message => message.turnId === target.turnId && isPrimaryReply(message)) : true;
  const failedTarget = history.status === 'error' || Boolean(projection && target.turnId && !target.messageId && !located);
  const selectedTarget = toAgentReferenceTargetSummary(reference);
  const pickImage = async () => {
    setLastFailedSend(null);
    if (!current.current || !projection) return [];
    const picked = await port.attachments.pickImage();
    if (!current.current) return [];
    if (picked.status !== 'selected') {
      if (picked.reasonCode === 'IMAGE_PICKER_CANCELLED') return [];
      throw new Error(picked.message || t('Chat.contactsActionFailed'));
    }
    const uploaded = await conversation().uploadAttachment({ ...identity, mimeType: picked.mimeType, bytes: picked.bytes, ...(picked.displayName ? { displayName: picked.displayName } : {}) });
    return current.current ? [{ artifactId: uploaded.artifactId, name: picked.displayName ?? '' }] : [];
  };
  const toggleRecording = async () => {
    // Bind each click to the action shown. A late finish click cannot open a new microphone.
    if (!current.current || !projection || voice?.status === 'starting' || voice?.status === 'transcribing'
      || voiceAction.current !== (voice?.action ?? null) || (!voice && locked.current)) return;
    const action = new AbortController();
    voiceAction.current = action;
    const ownsAction = () => current.current && voiceAction.current === action;
    setLastFailedSend(null);
    setError(null);
    const revision = draft.revision;
    const unavailableVoice = (reason: AppConversationHostUnavailable, interrupted: boolean) => {
      if (!ownsAction()) return;
      voiceAction.current = null;
      setVoice(null);
      if (reason.reasonCode === 'RECORDING_CANCELLED') return;
      const message = reason.reasonCode === 'MICROPHONE_PERMISSION_DENIED'
        ? t('Chat.contactsMicPermission')
        : reason.reasonCode === 'RECORDED_AUDIO_UNAVAILABLE'
          ? t('Chat.contactsRecordingUnreadable')
          : interrupted ? t('Chat.contactsRecordingInterrupted') : t('Chat.contactsMicUnavailable');
      setError({ message, configuration: false, canManualRetry: false, isOutcomeUncertain: false });
    };
    try {
      if (!voice) {
        setVoice({ status: 'starting', action });
        const started = await port.voiceInput.start(reason => unavailableVoice(reason, true));
        if (!ownsAction()) {
          if (started.status === 'recording') void port.voiceInput.cancel();
          return;
        }
        if (started.status === 'unavailable') return unavailableVoice(started, false);
        setVoice({ status: 'recording', action });
        return;
      }
      setVoice({ status: 'transcribing', action });
      const result = await port.voiceInput.finish();
      if (!ownsAction()) return;
      if (result.status === 'unavailable') return unavailableVoice(result, true);
      const { text: spoken } = await conversation().transcribeVoice({
        ...identity, requestId: crypto.randomUUID(), mimeType: result.mimeType, audioBytes: result.bytes,
      }, { signal: action.signal });
      if (ownsAction() && draft.revision === revision && spoken) updateDraft(draft.current ? draft.current + '\n' + spoken : spoken);
    } catch (reason) {
      if (ownsAction()) {
        cancelVoice();
        report(reason);
      }
    } finally {
      if (voice && ownsAction()) {
        voiceAction.current = null;
        setVoice(null);
      }
    }
  };
  return <div className="relative flex min-h-0 min-w-0 flex-1" data-testid="home-partner-conversation">
    <ChatAgentSceneBackground />
    <CanonicalConversationPane selectedTarget={selectedTarget} chrome="transparent" viewMode="chat"
      onBackToTargets={() => {}} onViewModeChange={() => {}} stagePanel={null}
      topContent={error || failedTarget || history.returnPosition || history.status === 'history' || eligible.length || selection ? <div className={railReserved ? 'space-y-2 pr-[76px]' : 'space-y-2'}>
    {selection ? <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" tone="ghost" onClick={() => setSelection(undefined)}>{t('Common.cancel')}</Button>
      <Button size="sm" disabled={!selected.length || !canLeave} onClick={() => void openExcerptDraft()}>
        {t('Chat.contactsUseInWorkDraft', { count: selected.length })}
      </Button>
    </div> : eligible.length > 0 && <Button size="sm" tone="ghost" disabled={!canLeave} onClick={() => setSelection([])}>
      <ListChecks size={16} aria-hidden="true" />{t('Chat.contactsSelectForWork')}
    </Button>}
    {error ? <InlineAlert
      tone="warning"
      data-outcome-uncertain={error.isOutcomeUncertain ? 'true' : 'false'}
      data-can-manual-retry={error.canManualRetry ? 'true' : 'false'}
      action={error.configuration
        ? <Button size="sm" onClick={() => openProfile('overview')}>{t('Chat.contactsManage')}</Button>
        : unavailable && error.canManualRetry
          ? <Button size="sm" onClick={() => { refreshReference(); refresh(); }}>{t('Common.retry')}</Button>
          : !pending && error.canManualRetry && lastFailedSend
            ? <Button size="sm" data-testid="home-partner-retry" disabled={working} onClick={() => {
                const failed = lastFailedSend;
                if (!failed) return;
                void run(() => send(failed.value, failed.retryOfTurnId, {
                  artifactIds: failed.artifactIds,
                  quotation: failed.quotation,
                }));
              }}>{t('Common.retry')}</Button>
            : undefined}
    >{error.message}</InlineAlert> : null}
    {failedTarget ? <InlineAlert tone="warning" action={<div className="flex flex-wrap gap-2">
      <Button size="sm" tone="ghost" onClick={() => { if (history.status === 'error') void history.retry(); else refresh(); }}>{t('Common.retry')}</Button>
      <Button size="sm" onClick={() => { history.returnToLatest(); void navigation.replace({ id: 'contacts', partnerChat: { localAgentRef: target.localAgentRef } }); }}>{t('Chat.contactsOpenConversation')}</Button></div>}>{t('Chat.contactsReplyUnavailable')}</InlineAlert> : null}
    {history.returnPosition || history.status === 'history' ? <Button className="self-start" size="sm" tone="ghost" onClick={() => { void history.returnToPrevious(); }}>{t('Chat.contactsReturnHistory')}</Button> : null}
      </div> : undefined}
      transcript={<CanonicalTranscriptView messages={messages} copy={copy} activeConversationId={anchor} agentName={reference.displayName} agentAvatarUrl={reference.avatarUrl}
      loading={!projection && !unavailable || history.status === 'loading'} emptyTitle="" emptyEyebrow="" emptyDescription=""
      widthClassName={CHAT_CONTENT_WIDTH_CLASS} widthPositionClassName={CHAT_CONTENT_POSITION_CLASS}
      scrollViewportWidthClassName={railReserved ? CHAT_TRANSCRIPT_SCROLL_VIEWPORT_CLASS : 'w-full [scrollbar-gutter:stable]'} contentPaddingBottomClassName={CHAT_TRANSCRIPT_BOTTOM_RESERVE_CLASS}
      emptyStateContent={<AgentIntroduction introduction={introduction} unavailable={introductionUnavailable} onRetry={retryIntroduction}
        displayName={reference.displayName} avatarUrl={reference.avatarUrl} locale={i18n.resolvedLanguage || i18n.language}
        imageMaxSize="clamp(160px, calc(100dvh - 560px), 320px)" questionsEnabled={Boolean(projection && !unavailable)}
        onPrefill={value => {
          updateDraft(draft.current.trim() && draft.current.trim() !== value ? draft.current + '\n' + value : value);
          composer.current?.querySelector('textarea')?.focus();
        }} />}
      pendingFirstBeat={Boolean(projection?.state.textTurnId) && history.status !== 'history'}
      pendingAgentRoleLabel={t('Chat.assistantPending')}
      pendingThinkingLabel={t('Chat.thinking')}
      pendingStopLabel={t('Chat.stopGenerating')}
      onStopGenerating={() => { const expectedTurnId = projection?.state.textTurnId; if (expectedTurnId) void run(async () => { await conversation().interruptTurn({ ...identity, expectedTurnId }); }); }}
      positionRequest={readPosition.positionRequest} onPositionChange={readPosition.onPositionChange}
      onNearBottomChange={readPosition.onNearBottomChange} onUserNavigate={readPosition.onUserNavigate}
      messageActions={{ scopeKey, playback, onLocateMessage: history.locate,
        onQuote: (messageId) => { setLastFailedSend(null); quote.prepare(messageId); },
        canQuote: row => Boolean(row.metadata?.canonicalMessageCommitted && !row.metadata?.canonicalPartial && row.kind === 'text' && (row.role === 'user' || row.role === 'assistant')),
        onOpenVoiceSettings: () => openProfile('appearance') }}
      renderMessageContent={row => row.text.trim() ? undefined : renderReplyStatus(row)}
      renderMessageAccessory={row => {
        if (row.status !== 'complete') return row.text.trim() ? renderReplyStatus(row) : null;
        const pick = selection && canUseForWork(row) && <label data-chat-copy-ignore className="inline-flex cursor-pointer items-center gap-2 py-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--nimi-action-primary-bg)]"
            checked={selection.includes(row.id)} onChange={event => setSelection(event.target.checked
              ? [...selection, row.id] : selection.filter(id => id !== row.id))} />
          {t('Chat.contactsSelectMessage')}
        </label>;
        if (row.role !== 'assistant' || row.kind !== 'text') return pick;
        const turnId = row.metadata?.canonicalTurnId;
        const reply = replies.get('turn:' + turnId);
        return <>{pick}{reply ? <ChatCompanionReadReceipt reply={reply} /> : null}
          {row.metadata?.canonicalMediaRunning && typeof turnId === 'string' ? <LocalAppConversationMediaStopButton {...identity} turnId={turnId} conversation={conversation} label={t('Chat.contactsStopMedia')} errorLabel={t('Chat.contactsActionFailed')} /> : null}</>;
      }} />}
    composer={<div ref={composer} className={railReserved ? CHAT_COMPOSER_RAIL_RESERVE_CLASS : undefined}>
      <LocalAppConversationPlayer playback={playback} copy={copy} onOpenSettings={() => openProfile('appearance')}
        onLocateMessage={id => { void history.locate(id); }} />
      {projection ? <AgentFollowUpControl {...identity} state={projection.state} conversation={conversation} refresh={refresh} onOpenAgentCenter={() => openProfile('overview')} /> : null}
      {prefill && (draftConflict || persistence.status === 'unsaved') ? <InlineAlert tone="warning" action={<div className="flex gap-2">
        <Button size="sm" onClick={() => takePrefill(false)}>{t('Chat.contactsKeepDraft')}</Button>
        {persistence.status !== 'unsaved' ? <Button size="sm" onClick={() => takePrefill(true)}>{t('Chat.contactsAppendDraft')}</Button> :
          <Button size="sm" onClick={persistence.retry}>{t('Common.retry')}</Button>}
      </div>}>{t('Chat.contactsIncomingDraft')}</InlineAlert> : null}
      {persistence.status === 'unsaved' && !prefill ? <InlineAlert tone="warning" action={<Button size="sm" onClick={persistence.retry}>{t('Common.retry')}</Button>}>{t('Chat.contactsDraftUnsaved')}</InlineAlert> : null}
      {pending && !working && pending.conversationAnchorId === anchor && !unavailable ? <AgentSubmissionRecovery
        submission={pending} agentHandle={identity.agentHandle} conversation={conversation} acknowledge={persistence.acknowledge}
        onResolved={refresh} onRestore={value => {
          if (value && draft.current !== value) updateDraft(draft.current ? draft.current + '\n\n' + value : value);
        }}
        onAdmitted={onAdmitted} /> : null}
      <CanonicalComposer adapter={{ submit: ({ text: value }) => run(() => send(value), true) }} text={text} onTextChange={updateDraft}
        attachments={attachment ? [attachment] : []} onAttachmentsChange={next => { setLastFailedSend(null); setAttachment(next[0] ?? null); }}
        attachmentAdapter={{ openPicker: pickImage, mergeAttachments: (_previous, incoming) => incoming,
          getKey: value => value.artifactId, getKind: () => 'image', getLabel: value => value.name }}
        attachLabel={t('Chat.contactsAttach')} onSubmitError={report}
        copy={{ ...copy, composerSendRecordingLabel: t('Chat.contactsTranscribeRecording') }}
        widthClassName={CHAT_CONTENT_WIDTH_CLASS} widthPositionClassName={CHAT_CONTENT_POSITION_CLASS}
        placeholder={t('Chat.agentComposerPlaceholder')} sendLabel={t('Chat.contactsSend')} layout="stacked"
        submitDisabled={!projection || working || Boolean(voice || pending || projection.state.textTurnId) || persistence.status === 'loading' || persistence.status === 'unsaved' || quote.state.status === 'preparing' || quote.state.status === 'error'}
        quoteSlot={<LocalAppConversationQuotePreview quote={quote} copy={copy} />}
        leadingSlot={<ChatComposerLeadingAvatar kind="agent" agentHandle={reference.agentHandle}
          name={reference.displayName} imageUrl={reference.avatarUrl} />}
        voiceState={projection ? { status: voice?.status ?? 'idle', onToggle: toggleRecording, onCancel: cancelVoice } : undefined}
        trailingSlot={<div className="flex items-center gap-1">
          {regenerate ? <Button size="sm" tone="ghost" disabled={working || Boolean(pending || projection?.state.textTurnId)}
            onClick={() => void run(() => send('', regenerate.turnId))}>{t('Chat.contactsRegenerate')}</Button> : null}
          <DisplayShortcut key={JSON.stringify([reference.agentHandle, anchor])} handle={reference.agentHandle} name={reference.displayName} anchor={anchor} />
          <Tooltip content={t('Chat.contactsManage')} placement="top">
            <IconButton size="sm" tone="ghost" icon={<Settings2 size={17} />} aria-label={t('Chat.contactsManage')}
              onClick={() => openProfile('overview')} />
          </Tooltip>
          <RelationshipActionsMenu label={t('Chat.partnerCard.more')} items={[
            { id: 'open-partner-chat', label: t('Chat.contactsOpenPartnerChat'), onSelect: () => { void openPartnerChat(); } },
            ...(text.trim() ? [{ id: 'draft-partner-chat', label: t('Chat.contactsOpenDraftPartnerChat'), onSelect: () => { void openPartnerChat(text); } }] : []),
          ]} />
        </div>} />
    </div>} />
  </div>;
}
