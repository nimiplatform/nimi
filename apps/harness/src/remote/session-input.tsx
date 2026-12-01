import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NimiAppScope } from '@nimiplatform/kit/auth/app';
import { ChatMarkdownRenderer } from '@nimiplatform/kit/features/chat';
import { Button } from '@nimiplatform/kit/ui';
import { extractNimiErrorFields, isJsonObject } from '@nimiplatform/sdk/types';
import { ArrowDown, ChevronUp, Loader2, Paperclip, RotateCw, Send, Square, Wrench, X } from 'lucide-react';
import { useI18n } from '../i18n.js';
import { invokeSessionOperation, raceAbort, readSessionCall } from './integration-call.js';
import { sessionFileLimit, uploadFile } from './received-file.js';
import { RemoteDecision } from './session-decision.js';
import { SessionProgressBadge, useSessionProgress } from './session-progress.js';

type HistoryEntry = {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  toolName?: string;
  toolFailure?: string;
  truncated?: boolean;
  timestamp?: number;
};

type SavedReceipt = { requestId: string; digest: string };
type UploadedAttachment = { fileId: string; name: string };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function sha256(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

export function RemoteSessionInput({
  scope,
  target,
  session,
  mayHistory,
  mayObserve,
  maySend,
  mayStop,
  mayReview,
  mayResolve,
  mayUpload,
}: {
  scope: NimiAppScope | null;
  target: string;
  session: { id: string; title: string };
  mayHistory: boolean;
  mayObserve: boolean;
  maySend: boolean;
  mayStop: boolean;
  mayReview: boolean;
  mayResolve: boolean;
  mayUpload: boolean;
}) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [receiptPath, setReceiptPath] = useState('');
  const [savedReceipt, setSavedReceipt] = useState<SavedReceipt>();
  const [failedText, setFailedText] = useState<string>();
  const [unconfirmed, setUnconfirmed] = useState<string>();
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [uploading, setUploading] = useState<{ name: string; loaded: number; total: number }>();
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const pendingPrependRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const [away, setAway] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const sessionKey = useRef(JSON.stringify([target, session.id]));
  const prevStageRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const progress = useSessionProgress(scope, target, session.id, mayObserve);
  const stage = progress.view?.stage;
  const isRunning = stage === 'generating' || stage === 'tools' || stage === 'waiting' || stage === 'queued' || stage === 'placed';
  const hasPendingDecision = Boolean(progress.view?.hasPendingDecision || stage === 'waiting');

  const fetchHistory = useCallback(async (cursor = 0, prepend = false) => {
    if (!scope || !mayHistory || !lifetime.current) return;
    const key = sessionKey.current;
    const isCurrent = () => mounted.current && sessionKey.current === key;
    const signal = AbortSignal.any([scope.signal, lifetime.current.signal]);
    setLoadingHistory(true);
    try {
      const json = await invokeSessionOperation(scope, target, 'session.getHistory', { sessionId: session.id, cursor, limit: 30 }, signal);
      if (!isCurrent() || signal.aborted) return;
      const parsed = JSON.parse(json) as { entries: HistoryEntry[]; nextCursor: number | null };
      if (!Array.isArray(parsed.entries)) throw new Error('Invalid history response.');
      if (prepend && viewportRef.current) {
        pendingPrependRef.current = {
          scrollHeight: viewportRef.current.scrollHeight,
          scrollTop: viewportRef.current.scrollTop,
        };
      }
      setEntries(prev => prepend ? [...parsed.entries, ...prev] : parsed.entries);
      setNextCursor(parsed.nextCursor ?? null);
    } catch (cause) {
      if (isCurrent() && !signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (isCurrent()) setLoadingHistory(false);
    }
  }, [scope, target, session.id, mayHistory]);

  // Reset per-session state only when switching target or session, never on transient scope drop/reconnect.
  useEffect(() => {
    sessionKey.current = JSON.stringify([target, session.id]);
    setEntries([]);
    setNextCursor(null);
    setReceiptPath('');
    setSavedReceipt(undefined);
    setDraft('');
    setAttachments([]);
    setUploading(undefined);
    setSending(false);
    setStopping(false);
    setLoadingHistory(false);
    setError('');
    setFailedText(undefined);
    setUnconfirmed(undefined);
    follow.current = true;
    pendingPrependRef.current = null;
    setAway(false);
    prevStageRef.current = undefined;
  }, [target, session.id]);

  // Rebind live transport on connect/reconnect without discarding draft, transcript, or unknown-outcome notices.
  useEffect(() => {
    if (!scope) {
      lifetime.current = null;
      setLoadingHistory(false);
      return;
    }
    const key = sessionKey.current;
    const isCurrent = () => mounted.current && sessionKey.current === key;
    const controller = new AbortController();
    lifetime.current = controller;
    const signal = AbortSignal.any([controller.signal, scope.signal]);

    async function init() {
      const storageKey = `remote-input-${await sha256(JSON.stringify([target, session.id]))}.json`;
      signal.throwIfAborted();
      try {
        const { value } = await raceAbort(scope!.client.storage.readJson(storageKey), signal);
        signal.throwIfAborted();
        if (isCurrent() && isJsonObject(value) && typeof value.requestId === 'string' && uuid.test(value.requestId)
          && typeof value.digest === 'string' && /^[0-9a-f]{64}$/.test(value.digest)) {
          setSavedReceipt({ requestId: value.requestId, digest: value.digest });
        }
      } catch (cause) {
        if (signal.aborted) return;
        if (extractNimiErrorFields(cause).reasonCode !== 'APP_STORAGE_ENTRY_NOT_FOUND') throw cause;
      }
      if (isCurrent() && !signal.aborted) setReceiptPath(storageKey);
    }
    void init().catch(cause => { if (isCurrent() && !signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); });
    if (mayHistory) void fetchHistory(0, false);
    return () => {
      controller.abort();
      if (lifetime.current === controller) lifetime.current = null;
    };
  }, [scope, target, session.id, mayHistory, fetchHistory]);

  // Refresh history whenever a turn finishes on the PC.
  useEffect(() => {
    const prev = prevStageRef.current;
    prevStageRef.current = stage;
    if (scope && mayHistory && prev && prev !== stage && (stage === 'done' || stage === 'unanswered' || stage === 'idle')) {
      void fetchHistory(0, false);
    }
  }, [scope, stage, mayHistory, fetchHistory]);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    if (pendingPrependRef.current) {
      const prev = pendingPrependRef.current;
      pendingPrependRef.current = null;
      el.scrollTop = prev.scrollTop + (el.scrollHeight - prev.scrollHeight);
      return;
    }
    if (follow.current && el.clientHeight) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries.length, progress.view?.text]);

  async function handleFileSelect(file: File) {
    const sendScope = scope;
    if (!sendScope || !mayUpload || !lifetime.current || uploading) return;
    const key = sessionKey.current;
    const isCurrent = () => mounted.current && sessionKey.current === key;
    const signal = AbortSignal.any([sendScope.signal, lifetime.current.signal]);
    setError('');
    if (file.size < 1 || file.size > sessionFileLimit) {
      setError('Choose a nonempty file up to 32 MiB.');
      return;
    }
    setUploading({ name: file.name, loaded: 0, total: file.size });
    try {
      const storage = sendScope.client.storage;
      const transferPath = 'transfers/' + crypto.randomUUID();
      const record = await raceAbort(storage.assets.write({
        relativePath: transferPath,
        body: uploadFile(file, signal, (loaded, total) => {
          if (isCurrent()) setUploading({ name: file.name, loaded, total });
        }),
        mediaType: file.type || 'application/octet-stream',
      }), signal);
      const call = await raceAbort(sendScope.client.integration.invoke({
        targetRef: target,
        operation: 'session.importAttachment',
        inputJson: JSON.stringify({ sessionId: session.id }),
        asset: {
          relativePath: transferPath,
          source: { sha256: record.sha256, mediaType: record.mediaType ?? 'application/octet-stream', sizeBytes: record.sizeBytes },
        },
      }), signal);
      const response = await readSessionCall(sendScope, call, signal);
      const item = JSON.parse(response) as { fileId?: string };
      if (typeof item.fileId !== 'string' || !uuid.test(item.fileId)) throw new Error('Invalid attachment ID.');
      await raceAbort(storage.assets.remove(transferPath), signal).catch(() => {});
      signal.throwIfAborted();
      if (isCurrent()) setAttachments(prev => [...prev, { fileId: item.fileId!, name: file.name }]);
    } catch (cause) {
      if (isCurrent() && !signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (isCurrent()) setUploading(undefined);
    }
  }

  async function handleSend(isRetry = false) {
    const sendScope = scope;
    if (!sendScope || !maySend || !receiptPath || !lifetime.current || sending || uploading) return;
    const key = sessionKey.current;
    const isCurrent = () => mounted.current && sessionKey.current === key;
    const signal = AbortSignal.any([sendScope.signal, lifetime.current.signal]);
    const attachmentLines = attachments.map(a => `Attachment ID: ${a.fileId} (${a.name})`);
    const retrySource = failedText ?? unconfirmed;
    const text = isRetry && retrySource
      ? retrySource
      : [draft.trim(), ...attachmentLines].filter(Boolean).join('\n\n');
    if (!text) return;
    if (new TextEncoder().encode(text).length > 65536) {
      setError('Enter a task of up to 64 KiB.');
      return;
    }
    let dispatched = false;
    setSending(true);
    setError('');
    try {
      const hash = await sha256(text);
      signal.throwIfAborted();
      let receipt = savedReceipt;
      if (!isRetry || receipt?.digest !== hash) {
        receipt = { requestId: crypto.randomUUID(), digest: hash };
        await raceAbort(sendScope.client.storage.writeJson(receiptPath, receipt), signal);
        signal.throwIfAborted();
        if (isCurrent()) setSavedReceipt(receipt);
      }
      dispatched = true;
      const res = JSON.parse(await invokeSessionOperation(
        sendScope,
        target,
        'session.submit',
        { sessionId: session.id, requestId: receipt.requestId, text },
        signal,
      ));
      if (res?.requestId !== receipt.requestId) throw new Error('The PC returned a different input receipt.');
      if (!isCurrent()) return;
      setDraft('');
      setAttachments([]);
      setFailedText(undefined);
      setUnconfirmed(undefined);
      if (mayHistory) void fetchHistory(0, false);
    } catch (cause) {
      if (!isCurrent()) return;
      if (sendScope.signal.aborted) {
        // Fence in-flight send: zero auto-replay; surface unknown outcome immediately while disconnected.
        if (dispatched) {
          setUnconfirmed(text);
          setFailedText(undefined);
          setError('');
        }
      } else if (!signal.aborted) {
        // Definite non-transport rejection: clear any stale unknown-outcome notice.
        setUnconfirmed(undefined);
        setFailedText(text);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (isCurrent()) setSending(false);
    }
  }

  async function handleStop() {
    const sendScope = scope;
    if (!sendScope || !mayStop || !savedReceipt || !lifetime.current || stopping) return;
    const key = sessionKey.current;
    const isCurrent = () => mounted.current && sessionKey.current === key;
    const signal = AbortSignal.any([sendScope.signal, lifetime.current.signal]);
    setStopping(true);
    setError('');
    try {
      await invokeSessionOperation(
        sendScope,
        target,
        'session.stopInput',
        { sessionId: session.id, requestId: savedReceipt.requestId },
        signal,
      );
    } catch (cause) {
      if (isCurrent() && !signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (isCurrent()) setStopping(false);
    }
  }

  const showLiveBubble = Boolean(progress.view?.text && (stage === 'generating' || stage === 'tools' || stage === 'waiting'));

  return (
    <div className="harness-remote-chat">
      <div className="harness-remote-chat__status-bar">
        {mayObserve && (
          <SessionProgressBadge
            view={progress.view}
            error={progress.error}
            onReconnect={progress.reconnect}
            connected={Boolean(scope)}
          />
        )}
      </div>

      <div className="harness-remote-chat__thread-wrap">
        <div
          ref={viewportRef}
          className="harness-remote-chat__thread"
          onScroll={event => {
            const panel = event.currentTarget;
            if (!panel.clientHeight) return;
            follow.current = panel.scrollHeight - panel.clientHeight - panel.scrollTop < 40;
            setAway(!follow.current);
          }}
        >
          {nextCursor !== null && (
            <div className="harness-remote-chat__load-older">
              <Button
                size="sm"
                tone="ghost"
                disabled={!scope || loadingHistory}
                leadingIcon={<ChevronUp size={14} />}
                onClick={() => void fetchHistory(nextCursor, true)}
              >
                {t('remote.loadOlder')}
              </Button>
            </div>
          )}

          {!loadingHistory && entries.length === 0 && !showLiveBubble && (
            <p className="harness-muted harness-remote-chat__empty">{t('remote.emptyChat')}</p>
          )}

          {entries.map(entry => (
            entry.role === 'user' ? (
              <article key={entry.id} className="harness-msg harness-msg--user">
                <div className="harness-msg__bubble">
                  <p className="harness-msg__plain">{entry.text}</p>
                </div>
              </article>
            ) : entry.role === 'assistant' ? (
              <article key={entry.id} className="harness-msg harness-msg--assistant">
                <div className="harness-msg__markdown">
                  <ChatMarkdownRenderer content={entry.text} />
                </div>
              </article>
            ) : (
              <details key={entry.id} className="harness-remote-tool-pill">
                <summary>
                  <Wrench size={12} aria-hidden="true" />
                  <code>{entry.toolName || 'tool'}</code>
                  {entry.toolFailure && <span className="harness-pill harness-pill--danger harness-pill--xs">{entry.toolFailure}</span>}
                </summary>
                <pre className="harness-code-block">{entry.text}</pre>
              </details>
            )
          ))}

          {showLiveBubble && (
            <article className="harness-msg harness-msg--assistant harness-msg--streaming">
              <div className="harness-msg__markdown">
                <ChatMarkdownRenderer content={progress.view!.text} />
              </div>
              {progress.view?.truncated && (
                <p className="harness-muted harness-muted--xs">{t('remote.truncatedStream')}</p>
              )}
            </article>
          )}
        </div>

        {away && (
          <div className="harness-jump">
            <Button
              size="sm"
              tone="secondary"
              leadingIcon={<ArrowDown size={14} />}
              onClick={() => {
                follow.current = true;
                setAway(false);
                if (viewportRef.current) viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
              }}
            >
              {t('transcript.jumpLatest')}
            </Button>
          </div>
        )}
      </div>

      {mayReview && (
        <RemoteDecision
          scope={scope}
          target={target}
          sessionId={session.id}
          mayResolve={mayResolve}
          autoTrigger={hasPendingDecision}
          onResolved={() => { if (mayHistory) void fetchHistory(0, false); }}
        />
      )}

      {unconfirmed && (
        <div className="harness-error-banner" role="alert" data-send-unconfirmed="true">
          <span>{t('remote.sendUnknownOutcome')}</span>
          <div className="harness-decision-card__actions">
            <Button
              size="sm"
              tone="secondary"
              disabled={!scope || sending || Boolean(uploading)}
              leadingIcon={<RotateCw size={13} />}
              onClick={() => void handleSend(true)}
            >
              {t('remote.retrySend')}
            </Button>
            <Button
              size="sm"
              tone="ghost"
              onClick={() => setUnconfirmed(undefined)}
            >
              {t('remote.dismissNotice')}
            </Button>
          </div>
        </div>
      )}

      {error && (
        <div className="harness-error-banner" role="alert">
          <span>{error}</span>
          {failedText && (
            <Button
              size="sm"
              tone="secondary"
              disabled={!scope || sending || Boolean(uploading)}
              leadingIcon={<RotateCw size={13} />}
              onClick={() => void handleSend(true)}
            >
              {t('remote.retrySend')}
            </Button>
          )}
        </div>
      )}

      {maySend && (
        <form
          className="harness-remote-composer"
          onSubmit={event => {
            event.preventDefault();
            void handleSend(false);
          }}
        >
          {attachments.length > 0 && (
            <div className="harness-draft-files">
              {attachments.map((file, idx) => (
                <div key={file.fileId} className="harness-draft-file">
                  <span className="harness-draft-file__open">
                    <Paperclip size={12} aria-hidden="true" />
                    <span className="filename">{file.name}</span>
                  </span>
                  <button
                    type="button"
                    className="harness-draft-file__remove"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => setAttachments(prev => prev.filter((_, i) => i !== idx))}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {uploading && (
            <div className="harness-remote-progress" role="status">
              <span>{t('remote.uploading', { name: uploading.name })}</span>
              <progress value={uploading.loaded} max={uploading.total} />
            </div>
          )}

          <div className="harness-remote-composer__row">
            {mayUpload && (
              <>
                <input
                  hidden
                  ref={fileInputRef}
                  type="file"
                  disabled={!scope || Boolean(uploading) || sending}
                  onChange={e => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = '';
                    if (file) void handleFileSelect(file);
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  tone="ghost"
                  disabled={!scope || Boolean(uploading) || sending}
                  leadingIcon={<Paperclip size={16} />}
                  aria-label={t('remote.attachFile')}
                  title={t('remote.attachFile')}
                  onClick={() => fileInputRef.current?.click()}
                />
              </>
            )}

            <textarea
              className="harness-remote-composer__input"
              rows={2}
              value={draft}
              placeholder={t('remote.sendPlaceholder')}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSend(false);
                }
              }}
            />

            {isRunning && mayStop && savedReceipt ? (
              <Button
                type="button"
                size="sm"
                tone="secondary"
                disabled={!scope || stopping}
                leadingIcon={<Square size={14} />}
                onClick={() => void handleStop()}
              >
                {t('remote.stop')}
              </Button>
            ) : (
              <Button
                type="submit"
                size="sm"
                disabled={!scope || !receiptPath || sending || Boolean(uploading) || (!draft.trim() && attachments.length === 0)}
                leadingIcon={sending ? <Loader2 size={14} className="harness-spin" /> : <Send size={14} />}
              >
                {t('remote.send')}
              </Button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
