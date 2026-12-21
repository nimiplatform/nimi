import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import { useI18n } from '../i18n.js';
import {
  receiptChoices,
  receiptField,
  loadDeliveries,
  loadReceipts,
  loadPendingDeliveries,
  runOperation,
  UnconfirmedSubmission,
  saveDelivery,
  settlePendingDelivery,
  type Call,
  type Delivery,
  type SavedDelivery,
  type SessionReceipt,
  type Material,
  type Target,
} from '../../src-electron/shared/transfer.ts';
import { freezeMaterial } from './file-exchange.js';
import { ReceivedAttachment } from './received-attachment.js';

type Context = { scope: NimiAppScope; session: string };

type Observation = Pick<Call, 'status' | 'receivedInputs' | 'errorCode'>;

function receiptNotice(zh: boolean, entry: Delivery, call: Observation | null) {
  let message: string;
  switch (call?.status) {
    case 'accepted':
      message = zh ? '已受理，稍后查原回执。' : 'Accepted. Check this receipt later.';
      break;
    case 'failed':
      message = zh ? '操作失败' : 'Operation failed';
      break;
    case 'canceled':
      message = zh ? '操作已取消' : 'Operation canceled';
      break;
    case 'unconfirmed':
      message = zh
        ? '结果未确认，请先向接收方核实，不要重复发送。'
        : 'Outcome unconfirmed. Check with the recipient before sending again.';
      break;
    default:
      message = zh ? '暂时无法核对回执，请稍后再查，不要重复发送。' : 'Receipt unavailable. Check again later. Do not resend.';
  }
  const parts = [message];
  if (entry.files.length) {
    const count = entry.receivedInputs === undefined ? call?.receivedInputs
      : Math.max(entry.receivedInputs, call?.receivedInputs ?? 0);
    parts.push(
      count === undefined
        ? (zh ? '接收数量未知' : 'Files received unknown') + ` (?/${entry.files.length})`
        : (zh ? '已确认收到 ' : 'Received ') + `${count}/${entry.files.length}`
    );
    if (count) parts.push(entry.files.slice(0, count).join(' → '));
  }
  if (call?.errorCode) parts.push(call.errorCode);
  return parts.join(' · ');
}

function ResultText({ body }: { body: SavedDelivery['body'] }) {
  const zh = useI18n().locale === 'zh';
  if (body.status !== 'available') {
    return (
      <p>
        {body.status === 'expired'
          ? zh ? '操作已完成，临时结果正文已过期。' : 'Operation completed. The temporary result has expired.'
          : zh ? '这条收据的结果正文已损坏，无法用于后续操作。' : 'This saved result is damaged and cannot be used for follow-up actions.'}
      </p>
    );
  }
  const value = body.value;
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
  const [items, setItems] = useState<SessionReceipt[]>([]);
  const [pendingItems, setPendingItems] = useState<Delivery[]>([]);
  const [checkingId, setCheckingId] = useState('');
  const [observations, setObservations] = useState<Record<string, Observation | null>>({});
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

  async function loadHistory(signal: AbortSignal) {
    const [rows, pending] = await Promise.all([
      loadReceipts(scope.client.storage.assets, session, signal),
      loadPendingDeliveries(scope.client.storage.assets, session, signal),
    ]);
    if (!signal.aborted) {
      setItems(rows);
      setPendingItems(pending);
      setProblem(false);
    }
    return pending;
  }

  async function reconcile(entry: Delivery, signal: AbortSignal) {
    try {
      const outcome = await settlePendingDelivery(
        scope.client.integration,
        scope.client.storage.assets,
        session,
        entry,
        signal
      );
      if (!outcome.pending) return true;
      if (!signal.aborted) setObservations((prev) => ({ ...prev, [entry.id]: outcome.call }));
    } catch {
      if (!signal.aborted) setObservations((prev) => ({ ...prev, [entry.id]: null }));
    }
    return false;
  }

  async function checkPending(entry: Delivery) {
    const mountSignal = mounted.current?.signal;
    const signal = mountSignal ? AbortSignal.any([scope.signal, mountSignal]) : scope.signal;
    setCheckingId(entry.id);
    try {
      if (!(await reconcile(entry, signal)) || signal.aborted) return;
      await loadHistory(signal);
      if (!signal.aborted) onSettled?.();
    } catch {
      if (!signal.aborted) setProblem(true);
    } finally {
      if (!signal.aborted) setCheckingId('');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    const refresh = async (checkReceipts: boolean) => {
      try {
        const pending = await loadHistory(signal);
        if (!checkReceipts) return;
        let settledAny = false;
        for (const entry of pending) {
          if (signal.aborted) return;
          if (await reconcile(entry, signal)) settledAny = true;
        }
        if (settledAny && !signal.aborted) {
          await loadHistory(signal);
          if (!signal.aborted) onSettled?.();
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

  if (!problem && !items.length && !pendingItems.length) return null;
  const incomplete = items.filter((item) => 'outcome' in item).length;
  return (
    <details className="harness-exchange harness-exchange-result" open={!!revision || pendingItems.length > 0 || incomplete > 0}>
      <summary>
        {zh ? '本会话的交付' : 'Session deliveries'} · {items.length - incomplete}
        {incomplete > 0 && ` · ${zh ? '未完成或未确认' : 'Incomplete or unconfirmed'} ${incomplete}`}
        {pendingItems.length > 0 && ` · ${zh ? '处理中' : 'Pending'} ${pendingItems.length}`}
      </summary>
      {problem && <p role="alert">{zh ? '无法读取交付记录。' : 'Could not load deliveries.'}</p>}
      {pendingItems.map((item) => (
        <div key={item.id} className="harness-exchange-pending">
          <p role="status">
            <bdi>{item.source}</bdi> · {item.title} · {observations[item.id] === undefined
              ? zh ? '已受理' : 'Accepted'
              : receiptNotice(zh, item, observations[item.id])}
          </p>
          <small>{zh ? '回执' : 'Receipt'} · {item.callId}</small>
          {item.files.length > 0 && <div><small>{item.files.join(' → ')}</small></div>}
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
      {items.map((item) => 'outcome' in item ? (
        <div key={item.id}>
          <p role="status">
            <bdi>{item.source}</bdi> · {item.title} · {receiptNotice(zh, item, item.outcome)}
          </p>
          <small>{item.callId
            ? (zh ? '回执' : 'Receipt') + ' · ' + item.callId
            : (zh ? '未收到回执编号，再次发送可能创建新任务' : 'No receipt ID. Sending again may create another task.')
          } · {new Date(item.receivedAt).toLocaleString()}</small>
          {item.files.length > 0 && <div><small>{zh ? '提交顺序' : 'Submitted in order'} · {item.files.join(' → ')}</small></div>}
        </div>
      ) : (
        <details key={item.id}>
          <summary>
            <bdi>{item.source}</bdi> · {item.title} · {new Date(item.receivedAt).toLocaleString()}
          </summary>
          <small>{item.files.join(' → ')}</small>
          <ResultText body={item.body} />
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
  const [result, setResult] = useState<SavedDelivery>();
  const [pending, setPending] = useState<Delivery>();
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const writePermission = useRef(0);
  const [unconfirmed, setUnconfirmed] = useState(false);
  useLayoutEffect(() => {
    if (readOnly) writePermission.current++;
  }, [readOnly]);
  useLayoutEffect(() => {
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
        if (pending?.callId !== match?.callId) setStatus('');
        setPending(match);
        if (match) {
          choose((current) => current || match.operation);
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
  const [sources, setSources] = useState<SavedDelivery[]>([]);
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
  }, [scope, session, choice, bound?.from, revision, zh]);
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
    if (active.current || (!pending && (!op || !ready || unconfirmed))) return;
    const permission = writePermission.current;
    const control = new AbortController();
    active.current = control;
    const signal = AbortSignal.any([scope.signal, control.signal]);
    setBusy(true);
    setResult(undefined);
    setStatus(zh ? '正在等待应用回执…' : 'Waiting for a receipt…');
    let entry = pending;
    try {
      let checked: Awaited<ReturnType<typeof saveDelivery>>;
      let pendingSaved = true;
      if (entry) {
        checked = await settlePendingDelivery(
          scope.client.integration, scope.client.storage.assets, session, entry, signal
        );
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
          },
          () => {
            if (op!.effect === 'write' && writePermission.current !== permission)
              throw Error('Plan Only blocks writes.');
          }
        );
        entry = submitted.entry;
        pendingSaved = submitted.pendingSaved;
        checked = await saveDelivery(scope.client.storage.assets, session, entry, submitted.call, signal);
      }
      signal.throwIfAborted();
      const { call, delivery: saved } = checked;
      if (checked.pending) {
        const unsavedNotice = !pendingSaved
          ? zh
            ? '（待处理记录未能本地保存，请勿关闭页面，可直接查原回执。）'
            : ' (Pending receipt could not be saved locally; keep this view open to check it.)'
          : '';
        setStatus(receiptNotice(zh, entry, call) + unsavedNotice);
        return;
      }
      if (saved) {
        setResult(saved);
        onSaved();
        setFiles([]);
      } else {
        onPendingChange?.();
      }
      setPending(undefined);
      if (saved) setStatus(zh ? '已收到结果' : 'Result received');
      else setStatus(receiptNotice(zh, entry, call));
    } catch (error) {
      if (signal.aborted) return;
      if (entry) setStatus(receiptNotice(zh, entry, null));
      else if (error instanceof UnconfirmedSubmission) {
        setUnconfirmed(true);
        onPendingChange?.();
        setStatus(zh
          ? '结果未确认，未收到回执编号。请先向接收方核实，再次发送可能创建新任务。'
          : 'Outcome unconfirmed. No receipt ID. Check with the recipient. Sending again may create another task.');
      } else {
        setStatus(zh
          ? '尚未发送。请检查当前权限、接收方和所选文件。'
          : 'Not sent. Check permissions, the recipient and the selected files.');
      }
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
          setUnconfirmed(false);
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
      {unconfirmed && !pending ? (
        <button type="button" onClick={() => {
          setUnconfirmed(false);
          setStatus('');
          setText('{}');
          setSourceId('');
          setFiles([]);
        }}>
          {zh ? '准备新请求' : 'Prepare a new request'}
        </button>
      ) : (op || pending) && (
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
      {pending && !status && <p role="status">{zh ? '已受理，稍后查原回执。' : 'Accepted. Check this receipt later.'}</p>}
      {result && (
        <div className="harness-exchange-result">
          {result.files.length > 0 && (
            <small>
              {result.files.map((name, i) => String.fromCharCode(65 + i) + ' · ' + name).join('\n')}
            </small>
          )}
          <ResultText body={result.body} />
          {result.media && (
            <ReceivedAttachment scope={scope} session={session} id={result.id} source={result.source} />
          )}
        </div>
      )}
    </div>
  );
}
