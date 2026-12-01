import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import { Button, InlineAlert, Popover, PopoverContent, PopoverTrigger, Surface } from '@nimiplatform/kit/ui';
import { Monitor, MonitorOff, RefreshCw } from 'lucide-react';
import { FOCUS_RING_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import type { NimiAppSession, NimiAppSessionSnapshot, NimiAppScope, NimiAppWebView } from '@nimiplatform/kit/core/app-session';

const SessionContext = createContext<NimiAppSession | null>(null);
export function NimiAppSessionProvider({ session, children }: { session: NimiAppSession; children: ReactNode }) {
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
export function useNimiAppSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error('NimiAppSessionProvider is required.');
  return { session, snapshot: useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot) };
}
const copy = {
  zh: { login: '使用 Nimi 账号登录', logout: '退出此应用', owner: '在 Nimi Home 管理账号', connect: '连接我的 Runtime',
    connecting: '正在连接主电脑…', waitingForPc: '正在等待主电脑响应。', cancel: '取消连接', retryNow: '立即重试', check: '重新检查连接',
    waitingHelp: '连接帮助', waitingHelpDetail: '如果电脑上的 Nimi Home 显示此应用的接入请求，确认来源后即可继续。',
    signedIn: '已登录 Nimi', disconnect: '断开连接', disconnected: '尚未连接主 Runtime。请保持电脑上的 Nimi Home 运行。',
    signedOut: '使用你的 Nimi 账号继续，无需单独创建应用账号。', unavailable: '暂时无法确认当前账号，请检查 Nimi Home。',
    cancelLogin: '取消登录', checking: '正在检查当前账号…', revocation: '重试结束此应用会话', connectionFailed: '连接未成功。',
    connectionHelp: '请确认电脑上的 Nimi Home 正在运行，并检查远程接入后重试。',
    primaryNotBound: '请先在主电脑的 Nimi Home 发起绑定，再到 Nimi Home Web 确认。', bindingHelp: '查看主电脑绑定步骤', recheckBinding: '我已绑定，重新检查',
    primaryOffline: '主 PC 最近未与 Realm 通信。请检查电脑、Nimi Home 和远程接入设置。',
    primaryWaiting: '主 Runtime 正在等待激活，请稍后重试。',
    coordinationUnavailable: '暂时无法查询主 PC 的在线状态，请稍后重试。',
    sourceNotAllowed: '请在电脑的 Nimi Home 检查此应用的来源许可。',
    sourcePaused: '此应用的来源已暂停。请查看来源的接入状态，恢复后可重新连接。',
    sourceNotAdmitted: '此应用当前未获准接入 Nimi。请联系应用开发者检查接入配置。', details: '技术详情',
    connected: '主电脑已连接', recovering: '正在重新连接', offline: '主电脑未连接', retryOffline: '主电脑未连接，可手动重连', home: '进入 Nimi Home Web', device: '查看主设备状态', about: '查看应用介绍', learn: '了解 Nimi', destination: '将前往 Nimi 官网确认身份。', connection: '账号与主电脑连接' },
  en: { login: 'Sign in with Nimi', logout: 'Sign out of this App', owner: 'Manage account in Nimi Home', connect: 'Connect my Runtime',
    connecting: 'Connecting to your primary PC…', waitingForPc: 'Waiting for your primary PC to respond.', cancel: 'Cancel connection', retryNow: 'Retry now', check: 'Check connection again',
    waitingHelp: 'Need help connecting?', waitingHelpDetail: 'If Nimi Home on your PC shows an access request from this App, review the source and approve it to continue.',
    signedIn: 'Signed in to Nimi', disconnect: 'Disconnect', disconnected: 'Runtime is not connected. Keep Nimi Home running on your PC.',
    signedOut: 'Continue with your Nimi account. No separate App account is needed.', unavailable: 'Your account cannot be confirmed. Check Nimi Home.',
    cancelLogin: 'Cancel sign-in', checking: 'Checking your account…', revocation: 'Retry ending this App session', connectionFailed: 'Connection failed.',
    connectionHelp: 'Check that Nimi Home is running on your PC and review remote access, then try again.',
    primaryNotBound: 'Bind a primary Runtime for this account from Nimi Home on your PC, then confirm in Nimi Home Web.', bindingHelp: 'View primary PC binding steps', recheckBinding: 'I have bound my PC. Check again',
    primaryOffline: 'The primary PC has not contacted Realm recently. Check the PC, Nimi Home, and remote access.',
    primaryWaiting: 'The primary Runtime is waiting to activate. Try again shortly.',
    coordinationUnavailable: 'Unable to check the primary PC’s online status. Try again shortly.',
    sourceNotAllowed: 'Check this App’s source permission in Nimi Home on your PC.',
    sourcePaused: 'This App’s source is paused. Check its access status and reconnect once access has been restored.',
    sourceNotAdmitted: 'This App is not currently approved to connect to Nimi. Contact its developer to check the access configuration.', details: 'Technical details',
    connected: 'Primary PC connected', recovering: 'Reconnecting', offline: 'Primary PC disconnected', retryOffline: 'Primary PC disconnected. Reconnect manually.', home: 'Open Nimi Home Web', device: 'Check primary PC status', about: 'About this App', learn: 'About Nimi', destination: 'Continue on the official Nimi website to confirm your identity.', connection: 'Account and primary PC connection' },
};
type Language = keyof typeof copy;
function officialUrl(session: NimiAppSession, path: string) {
  if (!session.officialWebBaseUrl) return undefined;
  if (!URL.canParse(session.officialWebBaseUrl) || !URL.canParse(path, session.officialWebBaseUrl)) return undefined;
  const base = new URL(session.officialWebBaseUrl);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname))) return undefined;
  const url = new URL(path, base);
  return url.origin === base.origin && !url.username && !url.password ? url.href : undefined;
}
function connectionLabel(snapshot: NimiAppSessionSnapshot, language: Language) {
  const text = copy[language];
  switch (snapshot.runtime.status) {
    case 'connected': return text.connected;
    case 'connecting': return text.connecting;
    case 'recovering': return text.recovering;
    case 'disconnected': return snapshot.webView ? text.retryOffline : text.offline;
    default: return text.offline;
  }
}
export function NimiConnectionPopover({ language = 'zh' }: { language?: Language }) {
  const { session, snapshot } = useNimiAppSession();
  const text = copy[language], home = officialUrl(session, '/account'), device = officialUrl(session, '/account/runtime');
  const recovering = snapshot.runtime.status === 'recovering';
  const stop = ['connected', 'connecting', 'recovering'].includes(snapshot.runtime.status);
  return <PopoverContent align="end" className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 text-sm">
    <strong>{snapshot.identity.status === 'signed-in' && (snapshot.identity.user?.displayName || text.signedIn)}</strong>
    {home && <a className={FOCUS_RING_CLASS_NAME} href={home} target="_blank" rel="noreferrer">{text.home} ↗</a>}
    <p role="status">{connectionLabel(snapshot, language)}{snapshot.runtime.status === 'connected' && snapshot.runtime.displayName && ` · ${snapshot.runtime.displayName}`}</p>
    {recovering && <Button size="sm" disabled={snapshot.busy !== 'none'} onClick={() => void session.connectRuntime()}>{text.retryNow}</Button>}
    <Button size="sm" tone="secondary" onClick={() => stop ? session.disconnectRuntime() : void session.connectRuntime()}>{stop ? text.disconnect : text.connect}</Button>
    {device && <a className={FOCUS_RING_CLASS_NAME} href={device} target="_blank" rel="noreferrer">{text.device} ↗</a>}
    {snapshot.issue && <details><summary>{text.details}</summary><p>{snapshot.issue.message}</p><code>{snapshot.issue.reasonCode}</code>
      {snapshot.issue.actionHint && <code className="block break-words">{snapshot.issue.actionHint}</code>}</details>}
    <Button size="sm" tone="secondary" disabled={snapshot.busy !== 'none'} onClick={() => { if (session.account.kind === 'app-session') void session.account.signOut(); }}>{text.logout}</Button>
  </PopoverContent>;
}
export function NimiConnectionTrigger({ language = 'zh', variant = 'pill' }: { language?: Language; variant?: 'pill' | 'sidebar' | 'icon' }) {
  const { session, snapshot } = useNimiAppSession();
  if (session.account.kind !== 'app-session' || snapshot.identity.status !== 'signed-in') return null;
  const status = snapshot.runtime.status;
  const connected = status === 'connected';
  const transient = status === 'connecting' || status === 'recovering';
  const label = connectionLabel(snapshot, language);
  return <Popover><PopoverTrigger asChild>
    <button type="button" data-connection-status={status} aria-label={`${copy[language].connection} · ${label}`} title={label}
      className={`${FOCUS_RING_CLASS_NAME} inline-flex min-h-8 items-center gap-2 border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-2 text-xs text-[var(--nimi-text-primary)] ${variant === 'sidebar' ? 'w-full rounded-md' : 'rounded-full'}`}>
      {connected ? <Monitor size={16} aria-hidden="true" />
        : transient ? <RefreshCw size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          : <MonitorOff size={16} aria-hidden="true" />}
      {(variant === 'sidebar' || (variant !== 'icon' && !connected)) && label}
    </button>
  </PopoverTrigger><NimiConnectionPopover language={language} /></Popover>;
}
export function NimiConnectionDock({ language }: { language?: Language }) {
  return <div className="fixed bottom-4 right-4 z-[calc(var(--nimi-z-popover)-1)]"><NimiConnectionTrigger language={language} /></div>;
}
export function NimiAccountControl({ language = 'zh', hideSignedOut = false }: { language?: 'zh' | 'en'; hideSignedOut?: boolean }) {
  const { session, snapshot } = useNimiAppSession(); const text = copy[language];
  if (hideSignedOut && snapshot.identity.status !== 'signed-in') return null;
  return <div className="flex items-center gap-3 text-sm">
    {snapshot.busy === 'sign-in' && <Button size="sm" tone="secondary" onClick={session.cancelSignIn}>{text.cancelLogin}</Button>}
    {snapshot.identity.status === 'signed-in' && <span>{snapshot.identity.user?.displayName || text.signedIn}</span>}
    {snapshot.runtime.status === 'connected' && session.account.kind === 'app-session' && <>
      {snapshot.runtime.displayName && <span>{snapshot.runtime.displayName}</span>}
      <Button size="sm" tone="secondary" onClick={session.disconnectRuntime}>{text.disconnect}</Button>
    </>}
    {snapshot.identity.status === 'signed-in' && snapshot.runtime.status === 'connected' && snapshot.issue?.area === 'identity'
      && <span role="alert">{snapshot.issue.message}</span>}
    {session.account.kind === 'home-managed'
      ? <Button size="sm" tone="secondary" onClick={() => { if (session.account.kind === 'home-managed') void session.account.openAccountOwner(); }}>{text.owner}</Button>
      : <Button size="sm" disabled={snapshot.busy !== 'none'} onClick={() => { if (session.account.kind !== 'app-session') return;
        void (snapshot.identity.status === 'signed-in' || snapshot.pendingRevocation ? session.account.signOut() : session.account.signIn()); }}>
        {snapshot.pendingRevocation ? text.revocation : snapshot.identity.status === 'signed-in' ? text.logout : text.login}
      </Button>}
  </div>;
}
type GateProps = { language?: Language; title?: string; webApp?: { iconUrl?: string; description?: string; introductionUrl?: string }; externalAccountControl?: boolean; fallback?: (snapshot: NimiAppSessionSnapshot) => ReactNode } & (
  { retainWebView?: false; requireRuntime?: true; children: (scope: NimiAppScope) => ReactNode } |
  { retainWebView: true; requireRuntime?: true; children: (view: NimiAppWebView) => ReactNode } |
  { retainWebView?: false; requireRuntime: false; children: ReactNode }
);
// @nimi-authority: rule.nimi.platform.ui-design-system.remote-app-session
// @nimi-authority: rule.nimi.platform.ui-design-system.web-app-connection-view
export function NimiAppAccessGate(props: GateProps) {
  const { session, snapshot } = useNimiAppSession(), text = copy[props.language ?? 'zh'];
  if (snapshot.identity.status === 'signed-in') {
    if (props.requireRuntime === false) return <div key={snapshot.identity.viewKey} className="contents">{props.children}</div>;
    if (props.retainWebView && snapshot.webView) return <div key={snapshot.webView.viewKey} className="contents">
      {props.children(snapshot.webView)}{!props.externalAccountControl && <NimiConnectionDock language={props.language} />}
    </div>;
    if (!props.retainWebView && snapshot.runtime.status === 'connected') return <div key={`${snapshot.identity.viewKey}/${snapshot.runtime.scope.viewKey}`} className="contents">{props.children(snapshot.runtime.scope)}</div>;
  }
  if (props.fallback) return <>{props.fallback(snapshot)}</>;
  const sourceHelp: Record<string, string> = {
    RUNTIME_CLIENT_NOT_ADMITTED: text.sourceNotAdmitted,
    RUNTIME_CLIENT_SOURCE_PAUSED: text.sourcePaused,
    PRIMARY_RUNTIME_NOT_BOUND: text.primaryNotBound,
    PRIMARY_RUNTIME_OFFLINE: text.primaryOffline,
    PRIMARY_RUNTIME_ACTIVATION_PENDING: text.primaryWaiting,
    RUNTIME_COORDINATION_UNAVAILABLE: text.coordinationUnavailable,
    SOURCE_NOT_ALLOWED: text.sourceNotAllowed,
  };
  const issueHelp = snapshot.issue && (Object.hasOwn(sourceHelp, snapshot.issue.reasonCode)
    ? sourceHelp[snapshot.issue.reasonCode]
    : snapshot.issue.area === 'runtime' && session.account.kind === 'app-session' ? text.connectionHelp : null);
  const home = props.webApp && officialUrl(session, '/');
  const device = props.webApp && officialUrl(session, '/account/runtime');
  const introduction = props.webApp?.introductionUrl && officialUrl(session, props.webApp.introductionUrl);
  const needsBinding = device && snapshot.issue?.reasonCode === 'PRIMARY_RUNTIME_NOT_BOUND';
  const recovering = snapshot.runtime.status === 'recovering';
  const waitingForPc = snapshot.runtime.status === 'connecting' && snapshot.runtime.stage === 'waiting-for-pc';
  return <main className={props.webApp ? 'm-auto flex w-full max-w-[420px] flex-col gap-4 p-4' : 'm-auto flex max-w-xl flex-col gap-4 p-6'}><Surface tone="panel" className="flex flex-col gap-4 p-6">
    {props.webApp?.iconUrl && <img width="56" height="56" src={props.webApp.iconUrl} alt="" />}
    {props.title && <h1 className="text-2xl font-semibold tracking-[var(--nimi-type-page-title-letter-spacing)]">{props.title}</h1>}
    {props.webApp?.description && <p>{props.webApp.description}</p>}
    <p role="status">{snapshot.identity.status === 'checking' ? text.checking : snapshot.identity.status === 'unavailable' ? text.unavailable
      : snapshot.identity.status === 'signed-out' ? text.signedOut : snapshot.runtime.status === 'connecting'
        ? (waitingForPc ? text.waitingForPc : text.connecting)
        : recovering ? text.recovering
          : snapshot.issue?.area === 'runtime' ? text.connectionFailed : text.disconnected}</p>
    {waitingForPc && <details>
      <summary className={`cursor-pointer rounded-sm ${FOCUS_RING_CLASS_NAME}`}>{text.waitingHelp}</summary>
      <p className="mt-2">{text.waitingHelpDetail}</p>
    </details>}
    {snapshot.issue && <InlineAlert tone="warning">
      <p>{issueHelp ?? snapshot.issue.message}</p>
      <details className="mt-2"><summary className={`cursor-pointer rounded-sm ${FOCUS_RING_CLASS_NAME}`}>{text.details}</summary>
        {issueHelp && <p className="mt-2 break-words">{snapshot.issue.message}</p>}
        <code className="block break-words">{snapshot.issue.reasonCode}</code>
        {snapshot.issue.actionHint && <code className="block break-words">{snapshot.issue.actionHint}</code>}
      </details>
    </InlineAlert>}
    {snapshot.identity.status === 'signed-in' ? (
      recovering ? <div className="flex flex-wrap gap-2">
        <Button disabled={snapshot.busy !== 'none'} onClick={() => void session.connectRuntime()}>{text.retryNow}</Button>
        <Button tone="secondary" disabled={snapshot.busy !== 'none'} onClick={session.disconnectRuntime}>{text.cancel}</Button>
      </div> : <Button disabled={snapshot.busy !== 'none'} onClick={() => {
        if (snapshot.runtime.status === 'connecting') session.disconnectRuntime(); else void session.connectRuntime();
      }}>{snapshot.runtime.status === 'connecting' ? text.cancel : needsBinding ? text.recheckBinding : text.connect}</Button>
    ) : snapshot.identity.status === 'unavailable'
      ? <Button onClick={() => void session.recheck()}>{text.check}</Button> : null}
    {snapshot.identity.status === 'signed-in' && device && <a className={FOCUS_RING_CLASS_NAME} href={device} target="_blank" rel="noreferrer">{needsBinding ? text.bindingHelp : text.device} ↗</a>}
    {(snapshot.identity.status !== 'signed-in' || !props.externalAccountControl) && <NimiAccountControl language={props.language} />}
    {home && snapshot.identity.status === 'signed-out' && <small>{text.destination}</small>}
    {(introduction || home) && <div className="flex flex-wrap gap-3 text-sm">
      {introduction && <a className={FOCUS_RING_CLASS_NAME} href={introduction} target="_blank" rel="noreferrer">{text.about} ↗</a>}
      {home && <a className={FOCUS_RING_CLASS_NAME} href={home} target="_blank" rel="noreferrer">{text.learn} ↗</a>}
    </div>}
  </Surface></main>;
}
export type { NimiAppSession, NimiAppSessionSnapshot, NimiAppScope, NimiAppWebView } from '@nimiplatform/kit/core/app-session';
