import '@nimiplatform/app-shell/runtime';
import {
  getNimiShell,
  type NimiAppSession,
  type NimiAppSessionSnapshot,
  type NimiAppWebView,
  type NimiShellConnectStage,
} from '@nimiplatform/app-shell';
import { connectRemoteRuntime, type RemoteRuntimeAppConnection } from '@nimiplatform/sdk/runtime/remote';
import type { RuntimeClientSession, RuntimeClientIdentity } from '@nimiplatform/sdk/realm/runtime-client';
import { createNimiClientId, extractNimiErrorFields } from '@nimiplatform/sdk/types';
import type { NimiLocalAppScenarioJob } from '@nimiplatform/sdk/app';
import { workspaceReadiness } from './slot-readiness.ts';
import { apiResponseError, isRevocationReasonCode } from './api-errors.ts';

type SignOutPath = '/api/runtime/end' | '/api/logout' | '/api/unlink';
type SiteState = {
  user: { id: string; username: string; nimiAccountId: string | null } | null;
  context: string | null;
  nimi: RuntimeClientIdentity | null;
};

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (id: string, visible: boolean) => { element(id).hidden = !visible; };
const text = (id: string, value: string) => { element(id).textContent = value; };

let state: SiteState = { user: null, context: null, nimi: null };
let activeView: NimiAppWebView<RemoteRuntimeAppConnection> | null = null;
let sessionAbort: AbortController | undefined;
let connecting: AbortController | undefined;
let cancelGeneration: (() => Promise<void>) | undefined;
let lastJob: NimiLocalAppScenarioJob | undefined;
let connectStage: NimiShellConnectStage | undefined;
let lastIssue: NimiAppSessionSnapshot['issue'] = null;
let hadAdmittedNimi = false;
let revokedLatch = false;
let pendingSignOut: SignOutPath | undefined;
let signingOut = false;
let disconnectReason: 'manual-disconnect' | 'signed-out' | undefined;
let viewCounter = 0;
let activeIdentityAbort: AbortController | undefined;
let activeIdentityViewKey = 'signed-out';

const changes = new BroadcastChannel('website-account');
const performing = new Map<HTMLButtonElement, () => boolean>();
const sessionListeners = new Set<() => void>();
let refreshSequence = 0;

function isRevoked(): boolean {
  return revokedLatch || !!pendingSignOut || isRevocationReasonCode(lastIssue?.reasonCode);
}

function markUnexpectedSessionLoss(): void {
  if (!hadAdmittedNimi) return;
  revokedLatch = true;
  hadAdmittedNimi = false;
}

function issueFor(error: unknown, area: 'identity' | 'runtime'): NonNullable<NimiAppSessionSnapshot['issue']> {
  const fields = extractNimiErrorFields(error);
  return {
    area,
    reasonCode: fields.reasonCode || (area === 'runtime' ? 'REMOTE_CONNECTION_FAILED' : 'IDENTITY_REQUEST_FAILED'),
    message: error instanceof Error ? error.message : String(error),
  };
}

function buildSnapshot(): NimiAppSessionSnapshot {
  const revoked = isRevoked();
  const identity: NimiAppSessionSnapshot['identity'] = state.nimi
    ? {
        status: 'signed-in',
        user: {
          displayName: state.nimi.displayName || state.nimi.accountId,
          accountId: state.nimi.accountId,
        },
        viewKey: activeIdentityViewKey,
        signal: (activeIdentityAbort ??= new AbortController()).signal,
      }
    : { status: 'signed-out' };

  const webView = !revoked && identity.status === 'signed-in' ? activeView : null;
  let runtime: NimiAppSessionSnapshot['runtime'];
  if (webView?.scope) {
    runtime = { status: 'connected', scope: webView.scope };
  } else if (connecting) {
    runtime = { status: 'connecting', ...(connectStage ? { stage: connectStage } : {}) };
  } else if (revoked && isRevocationReasonCode(lastIssue?.reasonCode)) {
    runtime = { status: 'unavailable' };
  } else {
    runtime = {
      status: 'disconnected',
      ...(disconnectReason ? { reason: disconnectReason } : {}),
    };
  }

  return Object.freeze({
    identity,
    runtime,
    busy: signingOut ? 'sign-out' : 'none',
    issue: lastIssue,
    pendingRevocation: !!pendingSignOut,
    revoked,
    view: webView,
    webView,
  });
}

function notifyShell(): void {
  for (const listener of [...sessionListeners]) listener();
}

function notice(error: unknown): void {
  text('notice-text', error instanceof Error ? error.message : String(error));
  show('notice', true);
}

function clearNotice(): void {
  show('notice', false);
}

element('notice-dismiss').addEventListener('click', clearNotice);

function isCurrentConnection(active: RemoteRuntimeAppConnection | undefined): active is RemoteRuntimeAppConnection {
  return !isRevoked() && !!active && !active.closed && activeView?.scope?.client === active && !activeView.scope.signal.aborted;
}

function appConnection() {
  const connection = activeView?.scope?.client;
  if (!isCurrentConnection(connection)) {
    throw new Error('请先连接自己的主 Runtime。');
  }
  return connection;
}

function updateWorkspaceControls(): void {
  const available = isCurrentConnection(activeView?.scope?.client);
  const shell = getNimiShell();
  const writeSlot = shell?.getSlotState('write') ?? null;
  const annotateSlot = shell?.getSlotState('annotate') ?? null;
  const ready = workspaceReadiness(writeSlot, annotateSlot);
  const writeReady = available && ready.write;
  const annotateReady = available && ready.annotate;

  const disable = (id: string, unavailable: boolean) => {
    const button = element<HTMLButtonElement>(id);
    button.disabled = unavailable || !!performing.get(button)?.();
  };

  element<HTMLButtonElement>('generate').disabled = !writeReady || Boolean(cancelGeneration);
  text(
    'generation-state',
    !available
      ? '先连接主 Runtime'
      : writeReady
        ? `使用写作槽位（${writeSlot?.modelName || 'Local'}）`
        : '请点击右侧模型胶囊为写作槽位选择模型',
  );

  disable('submit-job', !annotateReady);
  disable('read-job', !available || !element<HTMLInputElement>('job-reference').value.trim());
  disable('cancel-job', !available || !lastJob || ['completed', 'failed', 'canceled', 'timeout'].includes(lastJob.status));
  text(
    'job-config',
    !available
      ? '先连接主 Runtime'
      : annotateReady
        ? `本地文本标注已就绪（${annotateSlot?.modelName || 'Local'}）。请使用与该配置匹配的语言。`
        : '请点击右侧模型胶囊为本地文本标注槽位配置可用的 Local 模型。',
  );
}

function closeConnection(reason?: 'manual-disconnect' | 'signed-out' | 'transient-disconnect'): void {
  const cancel = cancelGeneration;
  const activeConnection = activeView?.scope?.client;
  const activeConnecting = connecting;
  const activeAbort = sessionAbort;
  // Detach before close() or abort() can synchronously notify the old peer.
  activeView = reason === 'transient-disconnect' && activeView && !isRevoked()
    ? { viewKey: activeView.viewKey, scope: null } : null;
  disconnectReason = reason === 'transient-disconnect' ? undefined : reason;
  sessionAbort = undefined;
  connecting = undefined;
  cancelGeneration = undefined;
  connectStage = undefined;
  show('disconnect', false);
  show('cancel', false);
  show('connect', !!state.nimi);
  text('connection-state', activeView ? '连接已关闭，需要时可重新连接。' : '未连接主 Runtime');
  activeAbort?.abort();
  activeConnecting?.abort();
  activeConnection?.close();
  if (cancel) void cancel().catch(() => undefined);
  notifyShell();
  updateWorkspaceControls();
}

async function api<T>(
  path: string,
  body: Record<string, string> = {},
  expected = state.context,
  allowContextRotation = false,
): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(expected ? { 'x-site-context': expected } : {}),
    },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!allowContextRotation && expected !== state.context) {
    throw new Error('网站账号已改变，旧请求的结果已丢弃。');
  }
  if (!response.ok) throw apiResponseError(response.status, result);
  return result as T;
}

async function performManualSignOut(path: SignOutPath): Promise<void> {
  if (signingOut) return;
  clearNotice();
  signingOut = true;
  ++refreshSequence;
  hadAdmittedNimi = false;
  closeConnection('signed-out');
  try {
    if (pendingSignOut) {
      // The server rotates the site context before attempting Realm revocation.
      // An explicit retry must never sign out a replacement login.
      const previous = state;
      const next = await readSiteState();
      applySiteState(next);
      if (!next.user || next.user.id !== previous.user?.id || next.user.nimiAccountId !== previous.user.nimiAccountId
        || (next.nimi && next.nimi.contextId !== previous.nimi?.contextId)) return;
    }
    changes.postMessage('account-changed');
    await api(path, {}, state.context, true);
    revokedLatch = false;
    pendingSignOut = undefined;
    lastIssue = null;
  } catch (error) {
    pendingSignOut = path;
    lastIssue = issueFor(error, 'identity');
    throw error;
  } finally {
    signingOut = false;
    notifyShell();
  }
}

async function readSiteState(): Promise<SiteState> {
  const response = await fetch('/api/session', { cache: 'no-store' });
  if (!response.ok) throw new Error('无法读取网站登录状态。');
  return response.json();
}

async function refresh(): Promise<void> {
  if (signingOut) return;
  const sequence = ++refreshSequence;
  const peer = sessionAbort;
  let next: SiteState;
  try {
    next = await readSiteState();
  } catch (error) {
    if (sequence !== refreshSequence || peer !== sessionAbort) return;
    throw error;
  }
  if (sequence === refreshSequence) applySiteState(next);
}

function applySiteState(next: SiteState): void {
  const previousUserId = state.user?.id;
  if (next.context !== state.context || next.nimi?.contextId !== state.nimi?.contextId) {
    if (next.user?.id !== previousUserId || next.user?.nimiAccountId !== state.user?.nimiAccountId) {
      pendingSignOut = undefined;
    }
    if (next.nimi) {
      revokedLatch = false;
      pendingSignOut = undefined;
      hadAdmittedNimi = true;
    } else {
      markUnexpectedSessionLoss();
    }
    state = next;
    activeIdentityAbort?.abort();
    activeIdentityAbort = next.nimi ? new AbortController() : undefined;
    if (next.nimi && activeIdentityAbort) {
      // The identity can expire even while the page retains a disconnected draft.
      const expiry = setTimeout(() => {
        activeIdentityAbort?.abort();
        markUnexpectedSessionLoss();
        closeConnection();
      }, Math.max(0, Date.parse(next.nimi.expiresAt) - Date.now()));
      activeIdentityAbort.signal.addEventListener('abort', () => clearTimeout(expiry), { once: true });
    }
    activeIdentityViewKey = next.nimi ? `nimi-${++viewCounter}` : 'signed-out';
    if (!pendingSignOut) lastIssue = null;
    closeConnection(disconnectReason === 'signed-out' && !next.nimi ? 'signed-out' : undefined);
    if (!pendingSignOut) clearNotice();
    text('output', '生成的内容会出现在这里。当前草稿仅保留在此页面。');
    element<HTMLTextAreaElement>('prompt').value = '';
    lastJob = undefined;
    element<HTMLInputElement>('job-reference').value = '';
    element<HTMLTextAreaElement>('job-text').value = '';
    text('job-state', '尚未查询任务。');
    text('job-result', '');
  } else {
    state = next;
  }
  show('sign-in', !state.user);
  show('account', !!state.user);
  text('site-user', state.user?.username ?? '');
  text(
    'nimi-user',
    state.nimi
      ? `${state.nimi.displayName || state.nimi.accountId} · 已验证`
      : state.user?.nimiAccountId
        ? '已关联 Nimi 账号，请重新验证身份以连接。'
        : '尚未关联 Nimi',
  );
  show('link', !state.nimi);
  show('unlink', !!state.user?.nimiAccountId);
  const connection = activeView?.scope?.client;
  show('connect', !!state.nimi && !connection && !connecting);
  show('pc-help', !!state.nimi && !connection);
  notifyShell();
  updateWorkspaceControls();
}

async function connectRuntimeNow(): Promise<void> {
  if (signingOut || pendingSignOut) return;
  clearNotice();
  closeConnection('transient-disconnect');
  lastIssue = null;
  const identity = state.nimi;
  const owner = state.context;
  if (!identity || !owner) throw new Error('请先通过 Nimi 登录。');
  const abort = new AbortController();
  sessionAbort = abort;
  const current = () =>
    !abort.signal.aborted
    && state.context === owner
    && state.nimi?.contextId === identity.contextId
    && Date.parse(identity.expiresAt) > Date.now();
  abort.signal.addEventListener('abort', () => {
    if (sessionAbort === abort) {
      markUnexpectedSessionLoss();
      closeConnection();
    }
  }, { once: true });

  const nextSession: RuntimeClientSession = {
    identity,
    get closed() { return !current(); },
    get active() { return current(); },
    signal: abort.signal,
    read: () => api('/api/runtime/context', {}, owner),
    createConnection: (offerSdp, bindingId) => api('/api/runtime/offer', { offerSdp, bindingId }, owner),
    readConnection: (connectionId, bindingId) => api('/api/runtime/answer', { connectionId, bindingId }, owner),
    detach: () => { abort.abort(); },
    end: async () => { abort.abort(); await api('/api/runtime/end', {}, owner); },
  };
  const attempt = new AbortController();
  connecting = attempt;
  connectStage = 'gathering';
  show('connect', false);
  notifyShell();
  try {
    const connected = await connectRemoteRuntime(nextSession, {
      signal: attempt.signal,
      onState(value) {
        if (sessionAbort !== abort) return;
        connectStage = value;
        const labels: Record<NimiShellConnectStage, string> = {
          gathering: '正在准备直连…',
          'waiting-for-pc': '正在等待 PC；首次接入请在 Home 确认。',
          'awaiting-pc-approval': '等待 PC 端在 Nimi Home 确认此次接入…',
          connecting: '正在建立直连…',
          connected: '',
          closed: '连接已关闭，需要时可重新连接。',
        };
        if (value === 'closed') {
          // During negotiation the SDK also reports closed before rejecting.
          // Let the catch block classify that rejection (including revocation).
          if (activeView?.scope) closeConnection('transient-disconnect');
        } else {
          text('connection-state', labels[value]);
          notifyShell();
        }
      },
    });
    if (!current() || connected.closed) {
      connected.close();
      throw new Error('网站账号上下文已改变。');
    }
    if (connected.role !== 'app') {
      connected.close();
      throw new Error('此网站需要普通生态应用身份，不能使用管理客户端登记。');
    }
    revokedLatch = false;
    hadAdmittedNimi = true;
    lastIssue = null;
    disconnectReason = undefined;
    activeView = {
      viewKey: activeIdentityViewKey,
      scope: {
        client: connected, features: connected.features, signal: abort.signal,
        viewKey: `${activeIdentityViewKey}:rt${++viewCounter}`,
      },
    };
    connecting = undefined;
    connectStage = 'connected';
    show('disconnect', true);
    show('pc-help', false);
    notifyShell();
    await getNimiShell()?.refreshSlots();
    updateWorkspaceControls();
  } catch (error) {
    // A late denial belongs to the connection that requested it.
    if (sessionAbort !== abort) return;
    if (connecting === attempt) connecting = undefined;
    const issue = issueFor(error, 'runtime');
    lastIssue = issue;
    if (isRevocationReasonCode(issue.reasonCode)) {
      revokedLatch = true;
      hadAdmittedNimi = false;
      closeConnection();
    } else closeConnection('transient-disconnect');
    throw error;
  } finally {
    if (connecting === attempt) connecting = undefined;
  }
}

async function startNimiSignIn(): Promise<void> {
  if (!state.user) {
    throw new Error('请先登录或创建写作台网站账号，再关联 Nimi。');
  }
  hadAdmittedNimi = false;
  closeConnection();
  changes.postMessage('account-changed');
  const result = await api<{ authorizationUrl: string }>('/api/connect');
  location.assign(result.authorizationUrl);
}

async function signOutNimi(): Promise<void> {
  await performManualSignOut(pendingSignOut ?? '/api/runtime/end');
  await refresh();
}

const websiteShellSession: NimiAppSession = Object.freeze({
  getSnapshot: buildSnapshot,
  subscribe(listener: () => void) {
    sessionListeners.add(listener);
    return () => { sessionListeners.delete(listener); };
  },
  start: async () => { await refresh(); },
  acceptCallback: async () => false,
  recheck: async () => { await refresh(); },
  connectRuntime: async () => { await connectRuntimeNow().catch(notice); },
  cancelSignIn: () => { connecting?.abort(); },
  disconnectRuntime: () => { closeConnection('manual-disconnect'); },
  suspendRuntime: () => { closeConnection('transient-disconnect'); },
  account: {
    kind: 'app-session' as const,
    signIn: async () => { await startNimiSignIn().catch(notice); },
    signOut: async () => { await signOutNimi().catch(notice); },
  },
  dispose: () => { activeIdentityAbort?.abort(); closeConnection(); },
});

const shellElement = getNimiShell();
if (shellElement) {
  shellElement.attachSession(websiteShellSession, { autoStart: false });
  shellElement.addEventListener('nimi:scope-change', () => updateWorkspaceControls());
  shellElement.addEventListener('nimi:slot-change', () => updateWorkspaceControls());
  shellElement.addEventListener('nimi:state-change', () => updateWorkspaceControls());
}

function action(id: string, run: () => Promise<void>, scope: 'site' | 'runtime' = 'site'): void {
  const button = element<HTMLButtonElement>(id);
  button.addEventListener('click', () => {
    const active = activeView?.scope?.client;
    void perform(button, run, () => scope === 'site' || isCurrentConnection(active));
  });
}

async function perform(button: HTMLButtonElement, run: () => Promise<void>, current = () => true): Promise<void> {
  if (performing.get(button)?.()) return;
  const owner = state.context;
  performing.set(button, current);
  button.disabled = true;
  clearNotice();
  const report = (error: unknown) => { if (state.context === owner && current()) notice(error); };
  try {
    await run();
  } catch (error) {
    report(error);
  } finally {
    if (performing.get(button) === current) {
      performing.delete(button);
      if (current()) {
        button.disabled = false;
        updateWorkspaceControls();
        await refresh().catch(report);
      }
    }
  }
}

element<HTMLFormElement>('credentials').addEventListener('submit', (event) => {
  event.preventDefault();
  const button = (event as SubmitEvent).submitter as HTMLButtonElement;
  if (!button) return;
  const form = event.currentTarget as HTMLFormElement;
  const fields = new FormData(form);
  void perform(button, async () => {
    await api(`/api/${button.value}`, {
      username: String(fields.get('username')),
      password: String(fields.get('password')),
    });
    form.reset();
    changes.postMessage('account-changed');
  });
});

action('logout', () => performManualSignOut('/api/logout'));
action('unlink', () => performManualSignOut('/api/unlink'));
action('link', startNimiSignIn);
action('disconnect', async () => { closeConnection('manual-disconnect'); });
action('connect', connectRuntimeNow);

async function generate(): Promise<void> {
  const active = appConnection();
  const prompt = element<HTMLTextAreaElement>('prompt').value.trim();
  if (!prompt) return;
  element<HTMLButtonElement>('generate').disabled = true;
  text('output', '');
  text('generation-state', '正在生成…');
  let canceled = false;
  try {
    const stream = await active.ai.text.streamTurn({
      messages: [{ role: 'user', text: prompt }],
      selection: { slotId: 'write' },
    });
    if (!isCurrentConnection(active)) {
      await stream.cancel();
      return;
    }
    cancelGeneration = async () => {
      canceled = true;
      await stream.cancel();
    };
    show('cancel', true);
    for await (const event of stream) {
      if (!isCurrentConnection(active)) break;
      if (event.type === 'delta') element('output').append(document.createTextNode(event.text));
      if (event.type === 'failed') throw new Error(`生成失败：${event.reasonCode}。${event.actionHint}`);
      if (event.type === 'completed') text('generation-state', '生成完成');
    }
  } catch (error) {
    if (isCurrentConnection(active) && !canceled) {
      notice(error);
      text('generation-state', '生成未完成；不会自动重试');
    }
  } finally {
    if (isCurrentConnection(active)) {
      if (canceled) text('generation-state', '已停止本次生成');
      cancelGeneration = undefined;
      show('cancel', false);
      updateWorkspaceControls();
    }
  }
}

element<HTMLFormElement>('compose').addEventListener('submit', (event) => {
  event.preventDefault();
  clearNotice();
  void generate().catch(notice);
});

element<HTMLButtonElement>('cancel').addEventListener('click', () => {
  const active = activeView?.scope?.client;
  const cancel = cancelGeneration;
  void cancel?.().catch((error) => {
    if (isCurrentConnection(active) && cancelGeneration === cancel) notice(error);
  });
});

function displayJob(job: NimiLocalAppScenarioJob): void {
  lastJob = job;
  const status = {
    submitted: '已提交',
    queued: '排队中',
    running: '执行中',
    completed: '已完成',
    failed: '失败',
    canceled: '已取消',
    timeout: '超时',
  };
  text(
    'job-state',
    `${status[job.status]} · ${job.jobId}${job.reasonCode ? ' · ' + job.reasonCode : ''}${job.stopOutcome === 'unconfirmed' ? ' · 取消尚未确认' : ''}`,
  );
  text('job-result', job.textAnnotation ? JSON.stringify(job.textAnnotation, null, 2) : job.reasonDetail || '');
  updateWorkspaceControls();
}

element('job-reference').addEventListener('input', () => {
  lastJob = undefined;
  updateWorkspaceControls();
});

action('submit-job', async () => {
  const active = appConnection();
  const content = element<HTMLTextAreaElement>('job-text').value.trim();
  const language = element<HTMLInputElement>('job-language').value.trim();
  if (!content || !language) throw new Error('请填写待标注文本和语言。');
  const clientSubmissionId = createNimiClientId('web-annotation');
  element<HTMLInputElement>('job-reference').value = clientSubmissionId;
  lastJob = undefined;
  text('job-result', '');
  text('job-state', '正在提交；若响应中断，请用此编号查询。');
  updateWorkspaceControls();
  try {
    const result = await active.ai.scenarioJobs.submit(
      { type: 'text-annotate', language, texts: [content] },
      { clientSubmissionId, selection: { slotId: 'annotate' }, routePolicy: 'local-only' },
    );
    if (isCurrentConnection(active)) displayJob(result.job);
  } catch (error) {
    if (isCurrentConnection(active)) text('job-state', '未取得任务结果。可按此提交编号查询；不会自动重新提交。');
    throw error;
  }
}, 'runtime');

action('read-job', async () => {
  const active = appConnection();
  const reference = element<HTMLInputElement>('job-reference').value.trim();
  if (!reference) throw new Error('请填写提交编号。');
  const result = await active.ai.scenarioJobs.lookupSubmission(reference);
  if (isCurrentConnection(active) && reference === element<HTMLInputElement>('job-reference').value.trim()) {
    displayJob(result.job);
  }
}, 'runtime');

action('cancel-job', async () => {
  const active = appConnection();
  const job = lastJob;
  if (!job) return;
  const result = await active.ai.scenarioJobs.cancel(job.jobId, 'User requested cancellation in the reference website.');
  if (isCurrentConnection(active) && lastJob === job) displayJob(result.job);
}, 'runtime');

changes.onmessage = () => {
  markUnexpectedSessionLoss();
  closeConnection();
  void refresh().catch(notice);
};
window.addEventListener('pagehide', () => closeConnection('transient-disconnect'));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh().catch(notice);
});
setInterval(() => {
  if (document.hidden) return;
  void refresh().catch((error) => {
    closeConnection('transient-disconnect');
    notice(error);
  });
}, 5000);
void refresh().catch(notice);
