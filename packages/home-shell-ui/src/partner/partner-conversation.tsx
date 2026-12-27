import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, ImagePlus, ListChecks, Mic, Square, X } from 'lucide-react';
import { Button, IconButton } from '@nimiplatform/kit/ui';
import type { NimiAppRuntimeClient } from '@nimiplatform/kit/core/sdk-contract';
import {
  agentSubmissionRejection, createBrowserAppConversationHostPort, reconcileAgentSubmission,
  type AgentPendingSubmission, type AppConversationHostImagePickResult, type AppConversationHostPort,
  type CanonicalConversationProjection,
} from '@nimiplatform/kit/features/chat/headless';
import {
  useLocalAppConversationHistory, useLocalAppConversationPlayback, useLocalAppConversationQuote,
  type AgentQuoteDraft, type ConversationReadPosition,
} from '@nimiplatform/kit/features/chat/runtime';
import {
  APP_CONVERSATION_ENTRY_COPY, CanonicalTranscriptView, getMessageInteractionCopy,
  LocalAppConversationMediaStopButton, LocalAppConversationPlayer, LocalAppConversationQuotePreview, resolveChatCopy,
} from '@nimiplatform/kit/features/chat/ui';
import { HOME_TASK_FIELD_CLASS_NAME, HomeTaskPanel } from '../overview.js';
import type { ActiveHomePartner, HomePartner, HomePartnerState } from './use-home-partners.js';
import { createPartnerRows } from './partner-conversation-rows.js';
import { canUseForWork, homePartnerDraftKey } from './omni-draft.js';
import { usePartnerConversation } from './use-partner-conversation.js';
import { usePartnerVoice } from './use-partner-voice.js';

type PickedImage = Extract<AppConversationHostImagePickResult, { status: 'selected' }>;
export type PendingSend = {
  binding: string;
  submission: AgentPendingSubmission;
  original?: { text: string; image?: PickedImage; quote: AgentQuoteDraft | null };
};

function hasReceipt(projection: CanonicalConversationProjection, submission: AgentPendingSubmission) {
  return projection.turns.some(turn => turn.requestId === submission.requestId);
}

function ImagePreview({ image, port }: { image: PickedImage; port: AppConversationHostPort }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const preview = port.preview.materialize(image);
    let current = true;
    void preview.then(result => { if (current && result.status === 'ready') setSrc(result.mediaUrl); });
    return () => {
      current = false;
      void preview.then(result => {
        if (result.status === 'ready') void port.preview.release({ previewHandle: result.previewHandle });
      });
    };
  }, [image, port]);
  return src ? <img src={src} alt="" className="size-12 rounded-lg object-cover" /> : null;
}

export default function PartnerConversation({ client, partner, partners, locale, draft, onDraft, onEstablished, back, onCreateWork, submissions, visible = true }: {
  client: NimiAppRuntimeClient | null;
  partner: HomePartner;
  partners: HomePartnerState;
  locale: 'zh' | 'en';
  draft: string;
  onDraft(value: string): void;
  onEstablished(partner: ActiveHomePartner): void;
  submissions?: Map<string, PendingSend>;
  back(binding?: string): void;
  visible?: boolean;
  onCreateWork?: (partner: ActiveHomePartner, text: string) => void;
}) {
  const zh = locale === 'zh';
  const copy = APP_CONVERSATION_ENTRY_COPY[locale];
  const labels = useMemo(() => resolveChatCopy({ ...copy.chatCopy, ...getMessageInteractionCopy(locale) }), [copy, locale]);
  const [port] = useState(createBrowserAppConversationHostPort);
  const [projectRows] = useState(createPartnerRows);
  const targetKey = homePartnerDraftKey(partner);
  const [pending, setPending] = useState(() => submissions?.get(targetKey));
  const [image, setImage] = useState(pending?.original?.image);
  const restoreQuote = useRef(pending?.original?.quote);
  const [busy, setBusy] = useState<'picking' | 'uploading' | 'sending'>();
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<string[]>();
  const input = useRef<HTMLTextAreaElement>(null);
  const reading = useRef<{ key: string; anchor: string; position: ConversationReadPosition | null } | null>(null);
  const first = partner.agentBinding === null;
  const owner = partners.partners.find(item => item.agentBinding === (partner.agentBinding ?? pending?.binding));
  const handle = first ? null : owner?.agentHandle ?? null;
  const { thread, open, failure, live } = usePartnerConversation(client, handle, targetKey);
  const failed = Boolean(failure);
  const denied = Boolean(failure?.denied);
  const scope = thread?.scope;
  const epoch = useRef(0);
  const draftOwner = useRef(targetKey);
  const sameOwner = draftOwner.current === targetKey && !denied;
  useLayoutEffect(() => {
    if (!sameOwner) return;
    if (pending) submissions?.set(pending.binding, pending);
    else submissions?.delete(targetKey);
  }, [pending, sameOwner, submissions, targetKey]);
  useLayoutEffect(() => {
    setBusy(undefined);
    if (!sameOwner) {
      if (denied) submissions?.delete(pending?.binding ?? targetKey);
      const retained = denied ? undefined : submissions?.get(targetKey);
      draftOwner.current = targetKey;
      setError('');
      setImage(retained?.original?.image);
      setPending(retained);
      restoreQuote.current = retained?.original?.quote;
      reading.current = null;
    }
    return () => { epoch.current++; };
  }, [client, scope, targetKey, denied]);

  const report = (message: string, reason?: unknown) => {
    if (reason) live.current?.observer.invalidateAccess(reason);
    setError(message);
  };
  const conversation = () => client!.conversation;
  // The admitted view survives a peer replacement. Kit clears quote text while
  // access is down and re-reads the message with the newly admitted handle.
  const previous = reading.current?.key === targetKey && !denied ? reading.current : null;
  const anchor = scope?.conversationAnchorId ?? previous?.anchor ?? null;
  const scopeKey = JSON.stringify([targetKey, anchor]);
  useLayoutEffect(() => setSelection(undefined), [scopeKey]);
  const options = {
    agentHandle: scope?.agentHandle ?? null, conversationAnchorId: scope?.conversationAnchorId ?? null,
    scopeKey, conversation, accessDenied: !scope, onAccessDenied: thread?.observer.invalidateAccess,
  };
  const quote = useLocalAppConversationQuote({ ...options, conversationAnchorId: anchor });
  const saved = pending?.submission.quote;
  const quoted = quote.state.input;
  // Re-reading a quote changes its revision but preserves the source and range.
  // Picking even the same file again is a new edit.
  const sameQuote = saved
    ? saved.sourceMessageId === quoted?.sourceMessageId && saved.format === quoted.format
      && saved.startByte === quoted.startByte && saved.endByte === quoted.endByte
    : quote.state.status === 'empty';
  const retry = pending?.original?.text === draft && pending.original.image === image && sameQuote
    ? pending.submission : undefined;
  useLayoutEffect(() => {
    if (!pending || busy || !sameOwner) return;
    if (restoreQuote.current) {
      if (!scope) return;
      const original = restoreQuote.current;
      restoreQuote.current = null;
      if (scope.conversationAnchorId === original.conversationAnchorId) {
        quote.draftRef.current = original;
        return;
      }
    }
    if (!retry && pending.original) {
      setPending({ ...pending, original: undefined });
      return;
    }
    // A peer can disappear while the first send is still awaiting a reply.
    if (first) {
      if (partners.status === 'ready' && owner?.agentHandle) {
        draftOwner.current = pending.binding;
        onEstablished({ ...owner, agentHandle: owner.agentHandle });
      }
      return;
    }
    if (scope && scope.conversationAnchorId !== pending.submission.conversationAnchorId) {
      setPending(undefined);
    } else if (thread && hasReceipt(thread.projection, pending.submission)) {
      setPending(undefined);
      if (retry) {
        onDraft('');
        setImage(undefined);
        quote.cancel();
      }
    }
  }, [pending, busy, sameOwner, first, partners.status, owner, onEstablished, scope, thread, retry, onDraft, quote.cancel]);
  const history = useLocalAppConversationHistory({
    ...options, liveProjection: thread?.projection ?? null, capturePosition: () => reading.current?.position ?? null,
  });
  useLayoutEffect(() => {
    if (!scope) return;
    const last = reading.current;
    if (last?.key === targetKey && last.anchor === scope.conversationAnchorId) {
      if (last.position) void history.restorePosition(last.position);
    } else {
      reading.current = { key: targetKey, anchor: scope.conversationAnchorId, position: null };
    }
  }, [scope, targetKey, history.restorePosition]);
  const playback = useLocalAppConversationPlayback({
    ...options, realtimeBlocked: !visible, onError: thread?.observer.invalidateAccess,
  });
  const voice = usePartnerVoice({
    voiceInput: port.voiceInput, scope: visible ? scope : undefined, conversation: client?.conversation,
    draft, onDraft, onError: report, zh,
  });
  const messages = thread && history.projection
    ? projectRows(partner, thread.scope.agentHandle, history.projection, thread.media) : [];
  const available = Boolean(client && (first ? partners.status === 'ready' && !pending : scope));
  const unavailable = !client || ((!first || pending && !busy) && !owner?.agentHandle && partners.status !== 'loading');
  const turn = thread?.projection.state.textTurnId;
  const locked = !available || !visible || busy || voice.phase;
  const canSend = !locked && !turn && (draft.trim() || image)
    && (quote.state.status === 'empty' || quote.state.status === 'ready');

  async function pickImage() {
    if (locked) return;
    const started = epoch.current;
    setBusy('picking');
    setError('');
    try {
      const picked = await port.attachments.pickImage();
      if (started !== epoch.current) return;
      if (picked.status === 'selected') setImage(picked);
      else if (picked.reasonCode !== 'IMAGE_PICKER_CANCELLED') {
        setError(zh ? '请选择不超过 4 MB 的 PNG、JPEG、WebP 或 GIF 图片。' : 'Choose a PNG, JPEG, WebP or GIF up to 4 MB.');
      }
    } catch {
      if (started === epoch.current) setError(zh ? '未能打开图片选择器。' : 'Could not open the image picker.');
    } finally {
      if (started === epoch.current) setBusy(undefined);
    }
  }

  async function send() {
    if (!canSend || !client) return;
    const started = epoch.current;
    let established: ActiveHomePartner | undefined;
    let submission: AgentPendingSubmission | undefined;
    setBusy('sending');
    setError('');
    let uploading = false;
    try {
      let current = thread;
      if (first) {
        established = await partners.resolve(partner);
        if (started !== epoch.current) return;
        current = await open(established.agentHandle);
      }
      if (!current) return;
      const { scope } = current;
      const isCurrent = () => epoch.current === started && live.current?.scope === scope;
      if (!isCurrent() || live.current?.projection.state.textTurnId) return;
      const artifactIds: string[] = [];
      if (image && !retry) {
        uploading = true;
        setBusy('uploading');
        const { artifactId } = await client.conversation.uploadAttachment({
          ...scope, mimeType: image.mimeType, bytes: image.bytes, displayName: image.displayName,
        });
        if (!isCurrent() || live.current?.projection.state.textTurnId) return;
        artifactIds.push(artifactId);
        uploading = false;
        setBusy('sending');
      }
      submission = retry ?? {
        requestId: crypto.randomUUID(), conversationAnchorId: scope.conversationAnchorId, text: draft.trim(),
        artifactIds, ...(quoted && { quote: quoted }),
      };
      setPending({ binding: established?.agentBinding ?? targetKey, submission, original: { text: draft, image, quote: quote.draftRef.current } });
      const admitted = await reconcileAgentSubmission({
        conversation: client.conversation, agentHandle: scope.agentHandle, isCurrent, sendIfMissing: true, submission,
      });
      if (!admitted) return;
      setPending(undefined);
      onDraft('');
      setImage(undefined);
      if (quote.draftRef.revision === quote.revision) quote.cancel();
      if (history.status !== 'live') history.returnToLatest();
    } catch (cause) {
      if (started !== epoch.current) return;
      if (first && !established) {
        setError(zh ? '暂时无法建立伙伴。请返回选择其他伙伴或重试。' : 'Could not connect this partner. Go back to choose another partner or try again.');
        return;
      }
      if (submission) {
        const refusal = agentSubmissionRejection(cause);
        if (retry || !refusal) {
          live.current?.observer.invalidateAccess(cause);
          const current = live.current;
          if (current && !hasReceipt(current.projection, submission)) {
            void current.observer.refresh();
          }
          return;
        }
        // The refusal applies only to this send, not to the previous request.
        setPending(pending);
        setError(refusal === 'AGENT_BUSY'
          ? zh ? '伙伴正忙，请稍后再发。' : 'Your partner is busy. Try sending again in a moment.'
          : zh ? '请先在主电脑上配置伙伴的模型。' : 'Set up your partner’s model on your primary PC before sending.');
        return;
      }
      report(uploading
        ? zh ? '图片上传失败，消息未发送。请重试或移除图片。' : 'Image upload failed. Retry or remove the image before sending.'
        : zh ? '未能确认发送。请先查看对话，再决定是否重发。' : 'Sending was not confirmed. Check the conversation before sending again.', cause);
    } finally {
      if (started === epoch.current) {
        setBusy(undefined);
        if (established) {
          // The first send may establish this partner even if uploading fails.
          draftOwner.current = homePartnerDraftKey(established);
          onEstablished(established);
        }
      }
    }
  }

  const stop = () => {
    if (!scope || !turn) return;
    void conversation().interruptTurn({ ...scope, expectedTurnId: turn }).catch(reason => {
      if (live.current?.scope === scope) report(zh ? '未能停止这一轮。' : 'Could not stop this reply.', reason);
    });
  };
  const focus = () => input.current?.focus();
  const workRows = messages.filter(canUseForWork);
  const selected = workRows.filter(row => selection?.includes(row.id));
  const mediaError = thread?.media.getReadError();
  return <div className="flex min-w-0 flex-col gap-2">
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" tone="ghost" size="sm" disabled={busy === 'uploading' || (busy === 'sending' && !pending)}
        onClick={() => back(pending?.binding)}><ArrowLeft size={16} />{zh ? '返回提问' : 'Back to questions'}</Button>
      <strong className="min-w-0 flex-[1_0_5rem] truncate">{partner.displayName}</strong>
      {onCreateWork && owner && handle && thread && (selection ? <>
        <Button type="button" tone="ghost" size="sm" onClick={() => setSelection(undefined)}>{zh ? '取消' : 'Cancel'}</Button>
        <Button type="button" size="sm" disabled={!selected.length || Boolean(locked)} onClick={() => {
          const text = selected.map(row => (row.role === 'user' ? (zh ? '我' : 'Me') : owner.displayName)
            + (zh ? '：' : ': ') + row.text).join('\n\n');
          setSelection(undefined);
          onCreateWork({ ...owner, agentHandle: handle }, text);
        }}>{zh ? '带入办事草稿' : 'Use in work draft'} ({selected.length})</Button>
      </> : workRows.length > 0 && <Button type="button" size="sm" tone="ghost"
        disabled={Boolean(busy || voice.phase)} onClick={() => setSelection([])}>
        <ListChecks size={16} />{zh ? '选消息办事' : 'Select for work'}
      </Button>)}
    </div>
    {(history.status === 'error' || history.status === 'history' || history.returnPosition) && thread &&
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {history.status === 'error' && <>
          <span role="status">{labels.historyFailedLabel}</span>
          <Button size="sm" tone="ghost" onClick={() => void history.retry()}>{labels.historyRetryLabel}</Button>
        </>}
        {history.returnPosition
          ? <Button size="sm" tone="ghost" onClick={() => void history.returnToPrevious()}>{labels.quoteReturnLabel}</Button>
          : <Button size="sm" tone="ghost" onClick={history.returnToLatest}>{labels.historyLatestLabel}</Button>}
      </div>}
    <div className="relative flex h-[min(45dvh,26rem)] min-h-44 flex-col">
      <CanonicalTranscriptView messages={messages} activeConversationId={scope?.conversationAnchorId}
        copy={labels} agentName={partner.displayName} agentAvatarUrl={partner.avatarUrl}
        loading={!available && !failed && !unavailable || history.status === 'loading'}
        loadingLabel={history.status === 'loading' ? labels.historyLoadingLabel : copy.transcriptLoading}
        error={unavailable ? (zh ? '原伙伴暂不可用。' : 'This partner is unavailable.')
          : failed ? (zh ? '未能打开这段对话。' : 'Could not open this conversation.') : null}
        errorAction={failed && handle && <Button type="button" tone="ghost" onClick={() => {
          if (failure?.retry) void failure.retry();
          else void open(handle);
        }}>{copy.retry}</Button>}
        pendingFirstBeat={Boolean(turn && history.status === 'live' && !messages.some(row =>
          row.role === 'assistant' && row.metadata?.canonicalTurnId === turn && row.text))}
        pendingStopLabel={copy.stopTurn} onStopGenerating={stop}
        emptyEyebrow={copy.transcriptEmptyEyebrow} emptyTitle={copy.transcriptEmptyTitle} emptyStateVariant="compact"
        emptyDescription={copy.transcriptEmptyDescription} contentPaddingBottomClassName="pb-3" widthClassName="w-full"
        positionRequest={history.positionRequest} onPositionChange={value => {
          if (reading.current) reading.current.position = value;
        }}
        onUserNavigate={history.cancelNavigation}
        messageActions={thread ? {
          scopeKey, playback, onQuote: quote.prepare, onLocateMessage: history.locate, onReturnToComposer: focus,
          canQuote: () => !busy,
        } : undefined}
        renderMessageContent={row => row.kind === 'image' && row.status === 'error'
          ? <p className="text-sm" role="status">{zh ? '图片生成失败。' : 'Image generation failed.'}</p>
          : undefined}
        renderMessageAccessory={row => <>
          {selection && canUseForWork(row) && <label className="inline-flex cursor-pointer items-center gap-2 py-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--nimi-action-primary-bg)]"
              checked={selection.includes(row.id)} onChange={event => setSelection(event.target.checked
                ? [...selection, row.id] : selection.filter(id => id !== row.id))} />
            {row.kind === 'image' ? zh ? '只选图片说明' : 'Select caption only' : zh ? '选这条消息' : 'Select message'}
          </label>}
          {row.kind === 'text' && (row.status === 'canceled' || row.status === 'error')
            ? <p className="mt-1 text-xs" role="status">{row.status === 'canceled' ? copy.stoppedReply : copy.incompleteReply}</p> : null}
          {scope && row.metadata?.canonicalMediaRunning && typeof row.metadata.canonicalTurnId === 'string'
            ? <LocalAppConversationMediaStopButton {...scope} turnId={row.metadata.canonicalTurnId} conversation={conversation}
              onError={thread?.observer.invalidateAccess} label={zh ? '停止生成图片' : 'Stop image generation'}
              errorLabel={zh ? '未能停止生成图片。' : 'Could not stop image generation.'} /> : null}
        </>} />
    </div>
    {mediaError && <div className="flex flex-wrap items-center gap-2 text-sm">
      <span role="status">{zh ? '部分图片暂时无法显示。' : 'Some images could not load.'}</span>
      <Button size="sm" tone="ghost" disabled={mediaError === 'retrying'} onClick={thread?.media.retryFailed}>
        {zh ? '重新加载图片' : 'Reload images'}
      </Button>
    </div>}
    <LocalAppConversationPlayer playback={playback} copy={labels} onLocateMessage={id => void history.locate(id)} />
    <HomeTaskPanel className="gap-2 px-4 pb-3 pt-4" onSubmit={e => { e.preventDefault(); void send(); }}>
      {quote.state.status !== 'empty' && <fieldset disabled={Boolean(busy)} className="min-w-0">
        <LocalAppConversationQuotePreview quote={quote} copy={labels} onReturnToComposer={focus} />
      </fieldset>}
      {image && <div className="flex min-w-0 items-center gap-2 text-sm">
        <ImagePreview image={image} port={port} />
        <span className="min-w-0 flex-1 truncate">{image.displayName || labels.bubbleImageLabel}</span>
        <IconButton type="button" tone="ghost" size="sm" aria-label={copy.removeAttachment} disabled={Boolean(busy)}
          icon={<X size={16} />} onClick={() => setImage(undefined)} />
      </div>}
      <textarea ref={input} className={HOME_TASK_FIELD_CLASS_NAME + ' flex-1 resize-none'} aria-label={copy.composerPlaceholder}
        placeholder={copy.composerPlaceholder} rows={2} value={draft} readOnly={Boolean(busy)} onChange={e => onDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!retry) void send(); }
        }} />
      <div className="flex flex-wrap items-center gap-2">
        {voice.phase ? <>
          {voice.phase === 'recording'
            ? <Button type="button" size="sm" onClick={() => void voice.transcribe()}><Square size={14} />{copy.stopRecording}</Button>
            : <span role="status" className="text-sm">{voice.phase === 'starting' ? copy.startingRecording : copy.transcribing}</span>}
          <Button type="button" tone="ghost" size="sm" onClick={voice.cancel}>
            {voice.phase === 'transcribing' ? labels.composerCancelTranscriptionLabel : copy.cancelRecording}
          </Button>
        </> : <>
          <IconButton type="button" tone="ghost" aria-label={copy.attachImage} title={copy.attachImage}
            disabled={Boolean(locked || image)} icon={<ImagePlus size={18} />} onClick={() => void pickImage()} />
          {!first && <IconButton type="button" tone="ghost" aria-label={copy.recordVoice} title={copy.recordVoice}
            disabled={Boolean(locked)} icon={<Mic size={18} />} onClick={() => { playback.stop(); void voice.start(); }} />}
        </>}
        <span className="flex-1" />
        {turn ? <Button type="button" size="sm" onClick={stop}><Square size={14} />{copy.stopTurn}</Button>
          : !voice.phase && <Button type="submit" size="sm" disabled={!canSend}>
            <ArrowUp size={15} />{busy === 'uploading' ? zh ? '正在上传…' : 'Uploading…'
              : retry && !busy ? zh ? '重试原消息' : 'Retry same request' : copy.send}
          </Button>}
      </div>
    </HomeTaskPanel>
    {pending && !busy && <p role="status" className="text-sm">
      {zh ? '上条消息未确认送达。作为新消息发送可能重复。' : 'Last message unconfirmed. Sending a new message could duplicate it.'}
    </p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    <p className="text-xs text-[var(--nimi-text-secondary)]">
      {first && (zh ? '发送第一条消息后可录音转写。' : 'Voice input is available after your first message. ')}
      {zh ? '处理图片、转写或朗读可能使用主电脑配置的外部服务并产生费用。'
        : 'Image processing, transcription and read-aloud may use paid external services configured on your PC.'}
    </p>
  </div>;
}
