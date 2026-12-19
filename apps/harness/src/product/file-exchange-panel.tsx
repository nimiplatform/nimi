import { useEffect, useRef, useState } from 'react';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import { useI18n } from '../i18n.js';
import {
  receiptChoices,
  receiptField,
  loadDeliveries,
  loadPendingDeliveries,
  runOperation,
  saveDelivery,
  settlePendingDelivery,
  type Delivery,
  type Material,
  type Target,
} from '../../src-electron/shared/transfer.ts';
import { freezeMaterial } from './file-exchange.js';
import { ReceivedAttachment } from './received-attachment.js';

type Context = { scope: NimiAppScope; session: string };

function ResultText({ result, expired }: { result: string; expired?: boolean }) {
  const zh = useI18n().locale === 'zh';
  if (expired || !result) {
    return (
      <p>
        {zh
          ? '操作已完成，临时结果正文已过期；已交付文件仍可查看。'
          : 'Operation completed; the temporary result body expired. Delivered files remain available.'}
      </p>
    );
  }
  const value: unknown = JSON.parse(result);
  if (typeof value === 'string') return <p>{value}</p>;
  const summary =
    value && typeof value === 'object' && 'summary' in value && typeof value.summary === 'string'
      ? value.summary
      : '';
  return (
    <>
      {summary && <p dir="auto">{summary}</p>}
      <details open={!summary}>
        <summary>{zh ? '完整结果' : 'Full result'}</summary>
        <pre>{JSON.stringify(value, null, 2)}</pre>
      </details>
    </>
  );
}

export function DeliveryHistory({
  scope,
  session,
  revision,
  onSettled,
}: Context & { revision: number; onSettled?: () => void }) {
  const zh = useI18n().locale === 'zh';
  const [items, setItems] = useState<Delivery[]>([]);
  const [pendingItems, setPendingItems] = useState<Delivery[]>([]);
  const [checkingId, setCheckingId] = useState('');
  const [pendingNotice, setPendingNotice] = useState('');
  const [problem, setProblem] = useState(false);
  const reconciledScope = useRef<{ scope: NimiAppScope; session: string } | null>(null);
  const mounted = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    mounted.current = controller;
    return () => {
      controller.abort();
      if (mounted.current === controller) mounted.current = null;
    };
  }, [scope, session]);

  async function checkPending(entry: Delivery) {
    const mountSignal = mounted.current?.signal;
    const signal = mountSignal ? AbortSignal.any([scope.signal, mountSignal]) : scope.signal;
    setCheckingId(entry.id);
    setPendingNotice('');
    try {
      const outcome = await settlePendingDelivery(
        scope.client.integration,
        scope.client.storage.assets,
        session,
        entry,
        signal
      );
      if (signal.aborted) return;
      if (outcome.pending) {
        const count = entry.files.length
          ? (zh ? ' · 已送达 ' : ' · Received ') + (outcome.call.receivedInputs ?? '?') + '/' + entry.files.length
          : '';
        setPendingNotice((zh ? '已受理，稍后查原回执。' : 'Accepted. Check this receipt later.') + count);
        return;
      }
      if (!outcome.delivery) {
        setPendingNotice(`${entry.source} · ${entry.title}: ${outcome.call.errorCode || outcome.call.status}`);
      }
      const [savedRows, remainingPending] = await Promise.all([
        loadDeliveries(scope.client.storage.assets, session, signal),
        loadPendingDeliveries(scope.client.storage.assets, session, signal),
      ]);
      if (signal.aborted) return;
      setItems(savedRows);
      setPendingItems(remainingPending);
      setProblem(false);
      onSettled?.();
    } catch (error) {
      if (!signal.aborted) {
        setPendingNotice(
          (zh ? '未能确认交付，请先核对原请求。' : 'Delivery unconfirmed. Check the original request first. ') +
            (error instanceof Error ? error.message : '')
        );
      }
    } finally {
      if (!signal.aborted) setCheckingId('');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    const refresh = async (reconcile: boolean) => {
      try {
        const [rows, pending] = await Promise.all([
          loadDeliveries(scope.client.storage.assets, session, signal),
          loadPendingDeliveries(scope.client.storage.assets, session, signal),
        ]);
        if (signal.aborted) return;
        setItems(rows);
        setPendingItems(pending);
        setProblem(false);
        if (reconcile && pending.length) {
          let settledAny = false;
          const notices: string[] = [];
          for (const entry of pending) {
            if (signal.aborted) return;
            try {
              const outcome = await settlePendingDelivery(
                scope.client.integration,
                scope.client.storage.assets,
                session,
                entry,
                signal
              );
              if (!outcome.pending) {
                settledAny = true;
                if (!outcome.delivery) {
                  notices.push(`${entry.source} · ${entry.title}: ${outcome.call.errorCode || outcome.call.status}`);
                }
              }
            } catch {
              // Keep pending record intact across transient observation failures.
            }
          }
          if (settledAny && !signal.aborted) {
            const [nextRows, nextPending] = await Promise.all([
              loadDeliveries(scope.client.storage.assets, session, signal),
              loadPendingDeliveries(scope.client.storage.assets, session, signal),
            ]);
            if (!signal.aborted) {
              setItems(nextRows);
              setPendingItems(nextPending);
              if (notices.length) setPendingNotice(notices.join(' · '));
              onSettled?.();
            }
          }
        }
      } catch {
        if (!signal.aborted) setProblem(true);
      }
    };
    const shouldAutoReconcile =
      reconciledScope.current?.scope !== scope || reconciledScope.current?.session !== session;
    reconciledScope.current = { scope, session };
    void refresh(shouldAutoReconcile);
    const onFocus = () => void refresh(true);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      controller.abort();
    };
  }, [scope, session, revision]);

  if (!problem && !items.length && !pendingItems.length && !pendingNotice) return null;
  return (
    <details className="harness-exchange harness-exchange-result" open={!!revision || pendingItems.length > 0}>
      <summary>
        {zh ? '本会话的交付' : 'Session deliveries'} · {items.length}
        {pendingItems.length > 0 && ` · ${zh ? '处理中' : 'Pending'} ${pendingItems.length}`}
      </summary>
      {problem && <p role="alert">{zh ? '无法读取交付记录。' : 'Could not load deliveries.'}</p>}
      {pendingNotice && <p role="status">{pendingNotice}</p>}
      {pendingItems.map((item) => (
        <div key={item.id} className="harness-exchange-pending">
          <p>
            <bdi>{item.source}</bdi> · {item.title} · {zh ? '已受理' : 'Accepted'}
          </p>
          {item.files.length > 0 && <small>{item.files.join(' → ')}</small>}
          <button
            type="button"
            disabled={checkingId === item.id}
            onClick={() => void checkPending(item)}
          >
            {checkingId === item.id
              ? zh
                ? '处理中…'
                : 'Working…'
              : zh
                ? '查原回执'
                : 'Check receipt'}
          </button>
        </div>
      ))}
      {items.map((item) => (
        <details key={item.id}>
          <summary>
            <bdi>{item.source}</bdi> · {item.title} · {new Date(item.receivedAt).toLocaleString()}
          </summary>
          <small>{item.files.join(' → ')}</small>
          <ResultText result={item.result} expired={item.resultExpired} />
          <DeliveryFile {...{ scope, session, item }} />
        </details>
      ))}
    </details>
  );
}

function DeliveryFile({ scope, session, item }: Context & { item: Delivery }) {
  const [show, setShow] = useState(false);
  const zh = useI18n().locale === 'zh';
  if (!item.media) return null;
  return show ? (
    <ReceivedAttachment {...{ scope, session, id: item.id, source: item.source }} />
  ) : (
    <button type="button" onClick={() => setShow(true)}>
      {zh ? '查看交付文件' : 'View delivered file'}
    </button>
  );
}

export function OperationPanel({
  scope,
  session,
  target,
  readOnly,
  revision = 0,
  onPendingChange,
  onSaved,
}: Context & {
  target: Target;
  readOnly: boolean;
  revision?: number;
  onPendingChange?: () => void;
  onSaved: () => void;
}) {
  const zh = useI18n().locale === 'zh';
  const [choice, choose] = useState('');
  const [text, setText] = useState('{}');
  const [files, setFiles] = useState<Material[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Delivery>();
  const [pending, setPending] = useState<Delivery>();
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (active.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    void loadPendingDeliveries(scope.client.storage.assets, session, signal)
      .then((rows) => {
        if (signal.aborted || active.current) return;
        const match = rows.find((item) => item.targetRef === target.targetRef);
        setPending(match);
        if (match) {
          choose((current) => current || match.operation);
          setStatus((current) => current || (zh ? '已受理，稍后查原回执。' : 'Accepted. Check this receipt later.'));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [scope, session, target.targetRef, revision, zh]);
  const eligible = target.operations.filter(
    (op) => target.permittedOperations.includes(op.name) && !op.snapshotRead
  );
  const op = eligible.find((item) => item.name === choice);
  const spec = op?.files;
  const bound = op && receiptField(op);
  const [sources, setSources] = useState<Delivery[]>([]);
  const [sourceId, setSourceId] = useState('');
  useEffect(() => {
    if (!bound) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    void loadDeliveries(scope.client.storage.assets, session, signal)
      .then((rows) => {
        if (!signal.aborted) setSources(rows);
      })
      .catch(() => {
        if (!signal.aborted) setStatus(zh ? '无法读取交付记录。' : 'Could not load deliveries.');
      });
    return () => controller.abort();
  }, [scope, session, choice, bound?.from, zh]);
  const choices = bound ? receiptChoices(sources, target.targetRef, bound) : [];
  const prior = choices.find((item) => item.id === sourceId);
  if (!eligible.length && !pending) return null;
  const ready =
    !!op &&
    (!bound || !!prior) &&
    (op.effect === 'read' || !readOnly) &&
    files.length >= (spec?.minInputs ?? 0) &&
    files.length <= (spec?.maxInputs ?? 0) &&
    files.every((f) => spec?.inputMediaType === '*/*' || spec?.inputMediaType === f.mediaType);
  async function pick(list: File[]) {
    if (!list.length || busy || !spec) return;
    setResult(undefined);
    setBusy(true);
    setStatus('');
    try {
      if (
        list.length + files.length > spec.maxInputs ||
        files.reduce((n, f) => n + f.bytes.length, 0) + list.reduce((n, f) => n + f.size, 0) > 64 * 1024 * 1024
      )
        throw Error();
      const fresh = await Promise.all(list.map(freezeMaterial));
      if (spec.inputMediaType !== '*/*' && fresh.some((item) => item.mediaType !== spec.inputMediaType)) {
        setStatus(
          zh
            ? `此操作仅接受 ${spec.inputMediaType} 格式的文件。`
            : `This operation requires ${spec.inputMediaType} files.`
        );
        return;
      }
      setFiles([...files, ...fresh]);
    } catch {
      setStatus(
        zh
          ? '请核对文件数量与大小。每份最多 32 MiB，合计 64 MiB。'
          : 'Check the file count and size. Up to 32 MiB each and 64 MiB total.'
      );
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    if (active.current || (!pending && (!op || !ready))) return;
    const control = new AbortController();
    active.current = control;
    const signal = AbortSignal.any([scope.signal, control.signal]);
    setBusy(true);
    setResult(undefined);
    setStatus(zh ? '正在等待应用回执…' : 'Waiting for a receipt…');
    let entry = pending;
    try {
      let call;
      let pendingSaved = true;
      if (entry) {
        call = await scope.client.integration.getCall({ callId: entry.callId });
      } else {
        let input: unknown;
        try {
          input = JSON.parse(text);
        } catch {
          setStatus(zh ? '参数需要有效的 JSON。' : 'Enter valid JSON parameters.');
          return;
        }
        if (bound && prior) input = { ...(input as object), [bound.field]: prior.value };
        const submitted = await runOperation(
          scope.client.integration,
          scope.client.storage.assets,
          session,
          target,
          op!,
          input,
          files,
          signal,
          (value) => {
            entry = value;
            setPending(value);
            onPendingChange?.();
          }
        );
        entry = submitted.entry;
        call = submitted.call;
        pendingSaved = submitted.pendingSaved;
      }
      signal.throwIfAborted();
      const count = entry.files.length
        ? (zh ? ' · 已送达 ' : ' · Received ') + (call.receivedInputs ?? '?') + '/' + entry.files.length
        : '';
      if (call.status === 'accepted') {
        const unsavedNotice = !pendingSaved
          ? zh
            ? '（待处理记录未能本地保存，请勿关闭页面，可直接查原回执。）'
            : ' (Pending receipt could not be saved locally; keep this view open to check it.)'
          : '';
        setStatus((zh ? '已受理，稍后查原回执。' : 'Accepted. Check this receipt later.') + count + unsavedNotice);
        return;
      }
      const saved = await saveDelivery(scope.client.storage.assets, session, entry, call);
      if (saved) {
        setResult(saved);
        onSaved();
        setFiles([]);
      } else {
        onPendingChange?.();
      }
      setPending(undefined);
      if (saved) setStatus(zh ? '已收到结果' : 'Result received');
      else setStatus((call.errorCode || call.status) + count);
    } catch (error) {
      if (!signal.aborted)
        setStatus(
          (zh ? '未能确认交付，请先核对原请求。' : 'Delivery unconfirmed. Check the original request first. ') +
            (error instanceof Error ? error.message : '')
        );
    } finally {
      if (active.current === control) active.current = null;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <div className="harness-exchange">
      <select
        value={choice}
        disabled={busy || !!pending}
        aria-label={zh ? '选择操作' : 'Choose action'}
        onChange={(e) => {
          choose(e.target.value);
          setSourceId('');
          setSources([]);
          setText('{}');
          setFiles([]);
          setStatus('');
          setResult(undefined);
        }}
      >
        <option value="">{zh ? '选择已授权操作' : 'Choose an allowed action'}</option>
        {eligible.map((item) => (
          <option key={item.name} value={item.name}>
            {item.displayName || item.name}
          </option>
        ))}
      </select>
      {op && (
        <>
          <p>{op.description}</p>
          {bound && (
            <select
              aria-label={zh ? '本会话的来源' : 'Source delivery'}
              value={sourceId}
              disabled={busy || !!pending}
              onChange={(e) => {
                setSourceId(e.target.value);
                setResult(undefined);
                setStatus('');
              }}
            >
              <option value="">
                {choices.length
                  ? zh
                    ? '选择本会话的原请求'
                    : 'Choose a request from this session'
                  : zh
                    ? '本会话没有匹配的交付'
                    : 'No matching delivery in this session'}
              </option>
              {choices.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
          <details>
            <summary>{zh ? '操作参数' : 'Parameters'} · JSON</summary>
            <pre>{op.inputSchemaJson}</pre>
            <textarea
              aria-label={zh ? '操作参数' : 'Parameters'}
              disabled={busy || !!pending}
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </details>
          {!!spec?.maxInputs && (
            <div className="harness-exchange-slot">
              <label>
                {zh ? '按顺序选择文件' : 'Select files in order'} · {files.length}/{spec.maxInputs}
                <input
                  type="file"
                  multiple={spec.maxInputs > 1}
                  disabled={busy || !!pending}
                  accept={spec.inputMediaType === '*/*' ? undefined : spec.inputMediaType}
                  onChange={(e) => {
                    void pick(Array.from(e.target.files ?? []));
                    e.target.value = '';
                  }}
                />
              </label>
              {files.map((file, index) => (
                <button
                  type="button"
                  key={index}
                  disabled={busy || !!pending}
                  onClick={() => setFiles(files.filter((_, i) => i !== index))}
                >
                  #{index + 1} · {file.label} ×
                </button>
              ))}
              <small>
                {spec.inputMediaType} ·{' '}
                {zh ? '失败时对方也可能已收到文件。' : 'Files may reach the provider even if processing fails.'}
              </small>
            </div>
          )}
          {spec?.outputMediaType && (
            <small>
              {zh ? '返回文件' : 'Returns'} · {spec.outputMediaType}
            </small>
          )}
          {readOnly && op.effect === 'write' && (
            <p>{zh ? '仅规划模式禁止写入。' : 'Plan Only blocks writes.'}</p>
          )}
        </>
      )}
      {(op || pending) && (
        <button
          type="button"
          className="harness-exchange-primary"
          disabled={busy || (!pending && !ready)}
          onClick={() => void run()}
        >
          {busy
            ? zh
              ? '处理中…'
              : 'Working…'
            : pending
              ? zh
                ? '查原回执'
                : 'Check receipt'
              : (zh ? '交给 ' : 'Run with ') + target.displayName}
        </button>
      )}
      {pending && busy && (
        <button
          type="button"
          onClick={() => {
            active.current?.abort();
            setStatus(
              zh
                ? '已停止等待。对方可能仍在处理，可查原回执。'
                : 'Stopped waiting. The other app may still be working. Check this receipt later.'
            );
          }}
        >
          {zh ? '停止等待' : 'Stop waiting'}
        </button>
      )}
      {status && <p role="status">{status}</p>}
      {result && (
        <div className="harness-exchange-result">
          {result.files.length > 0 && (
            <small>
              {result.files.map((name, i) => String.fromCharCode(65 + i) + ' · ' + name).join('\n')}
            </small>
          )}
          <ResultText result={result.result} expired={result.resultExpired} />
          {result.media && (
            <ReceivedAttachment scope={scope} session={session} id={result.id} source={result.source} />
          )}
        </div>
      )}
    </div>
  );
}
