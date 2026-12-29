import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Link, useMatch, useNavigate } from 'react-router-dom';
import { createWebNimiAppSession, type NimiAppSession, type NimiAppSessionSnapshot } from '@nimiplatform/app-shell';
import { HomePartnerPanel, useHomeWorkOverview, type HomeWorkRequest } from '@nimiplatform/home-shell-ui/partner';
import type { CharacterChatTarget } from '../explore/account-explore.js';
import { authorizeRuntimeClientAppInline } from '@nimiplatform/sdk/realm/runtime-client';
import { RemoteSourceAccessState } from '@nimiplatform/sdk/runtime/wire-types';
import { createNimiError } from '@nimiplatform/sdk/types';
import { withLocaleQuery } from '../shared/locale.js';
import { useAccountManager } from './account-manager-session.js';
import { hasPartnerIntent, rememberPartnerIntent } from './account-partner-intent.js';
import { webRealmOrigin } from './browser-realm.js';
import { loadWebCurrentAccount } from './web-account-adapter.js';

const appId = 'nimiplatform.runtime-manager';
const loginExpired = 'APP_SHELL_REMOTE_APP_LOGIN_EXPIRED';
const AccountMessages = lazy(() => import('./account-messages.js'));

type HomeEntry = {
  messageHost?: HTMLDivElement | null;
  pendingReceivedCount?: number | null;
  character?: CharacterChatTarget;
  onCharacterHandled?(): void;
};

function connectionMessage(snapshot: NimiAppSessionSnapshot | null, zh: boolean, endedReason: string | null) {
  const runtime = snapshot?.runtime;
  if (runtime?.status === 'connecting' && runtime.stage === 'awaiting-pc-approval') {
    return zh ? '请在主电脑的 Nimi Home 批准访问个人伙伴和工作。连接后不会自动发送草稿。'
      : 'Approve access to personal partners and work in Nimi Home on your primary PC. Your draft won’t be sent automatically.';
  }
  if (runtime?.status === 'recovering') {
    return zh ? '正在重新连接主电脑，草稿已保留。' : 'Reconnecting to your primary PC. Your draft is here.';
  }
  if (runtime?.status === 'connected') {
    if (!runtime.scope.client.personal) return zh ? '主电脑已连接，当前连接无法访问个人伙伴。请在主电脑检查访问权限。'
      : 'Your PC is connected. Check partner access on your primary PC.';
    return zh ? '伙伴已连接' : 'Partners connected';
  }
  switch (endedReason ?? snapshot?.issue?.reasonCode) {
    case loginExpired:
      return zh ? '伙伴连接已过期，请重新连接。草稿已保留。' : 'Your partner connection expired. Reconnect to continue with your draft.';
    case 'AUTH_ACCOUNT_CONTEXT_CHANGED':
      return zh ? '登录账号已变更，请刷新页面后继续。' : 'The signed-in account changed. Reload this page to continue.';
    case 'AUTH_ACCOUNT_RESTRICTED':
      return zh ? '当前账号受限，无法连接伙伴。' : 'This account is restricted and can’t connect to partners.';
    case 'AUTH_RATE_LIMITED':
      return zh ? '操作过于频繁，请稍后重试。' : 'Too many requests. Try again in a moment.';
    case 'RUNTIME_CLIENT_REGISTRY_UNAVAILABLE':
      return zh ? '暂时无法确认伙伴访问权限，请稍后重试。' : 'Partner access can’t be confirmed right now. Try again later.';
    case 'AUTH_REQUIRED':
    case 'AUTH_TOKEN_EXPIRED':
    case 'AUTH_SESSION_REVOKED':
    case 'RUNTIME_CLIENT_CONTEXT_INVALID':
      return zh ? '登录已失效或账号已变更，请重新登录。' : 'Your sign-in expired or changed. Sign in again.';
    case 'RUNTIME_CLIENT_SOURCE_PAUSED':
    case 'SOURCE_NOT_ALLOWED':
      return zh ? '请在主电脑的 Nimi Home 恢复伙伴访问。' : 'Allow partner access in Nimi Home on your primary PC.';
    case 'PRIMARY_RUNTIME_OFFLINE':
    case 'DIRECT_CONNECTION_UNAVAILABLE':
      return zh ? '无法直连主电脑，请检查主电脑和网络后重试。' : 'Check your primary PC and network, then reconnect.';
    case 'PRIMARY_RUNTIME_BINDING_CHANGED':
    case 'PRIMARY_RUNTIME_NOT_BOUND':
      return zh ? '主电脑绑定已变化，请核对后重新连接。' : 'Check your primary PC binding before reconnecting.';
    case 'RUNTIME_CLIENT_NOT_ADMITTED':
    case 'RUNTIME_CLIENT_INPUT_INVALID':
    case 'RUNTIME_CLIENT_SOURCE_CHANGED':
      return zh ? '此网站的伙伴访问尚未获准。' : 'Partner access is unavailable on this site.';
  }
  if (endedReason !== null || snapshot?.identity.status === 'signed-out' && !snapshot.issue) {
    return zh ? '访问已结束，请确认登录后重新连接。' : 'Access ended. Check your sign-in and reconnect.';
  }
  if (snapshot?.issue) return zh ? '伙伴连接失败，请重试。' : 'Could not connect to your partners. Try again.';
  return zh ? '正在连接主电脑…' : 'Connecting to your primary PC…';
}

function PartnerSession({ accountId, bindingId, clientId, locale, activationPending, messageHost, pendingReceivedCount, character, onCharacterHandled }: HomeEntry & {
  accountId: string; bindingId: string | null; clientId: string; locale: 'zh' | 'en'; activationPending: boolean;
}) {
  const navigate = useNavigate();
  const visible = Boolean(useMatch('/account'));
  const environment = String(import.meta.env.VITE_NIMI_REALM_ENVIRONMENT_ID || '');
  const scope = JSON.stringify([environment, clientId, accountId, bindingId]);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const [attempt, setAttempt] = useState(() => bindingId && hasPartnerIntent(scope) ? 1 : 0);
  const [snapshot, setSnapshot] = useState<NimiAppSessionSnapshot | null>(null);
  const [endedReason, setEndedReason] = useState<string | null>(null);
  const [connectionGeneration, setConnectionGeneration] = useState(0);
  const active = useRef<NimiAppSession | null>(null);
  const zh = locale === 'zh';

  useEffect(() => {
    if (!attempt || !bindingId) {
      rememberPartnerIntent(null);
      return;
    }
    if (activationPending) {
      setConnectionGeneration(value => value + 1);
      setSnapshot(null);
      return;
    }
    const currentAccountId = async () => {
      const current = await loadWebCurrentAccount();
      return current ? String(current.id) : null;
    };
    const session: NimiAppSession = createWebNimiAppSession({
      appId, clientId, realmEnvironmentId: environment, realmBaseUrl: webRealmOrigin(),
      officialWebBaseUrl: window.location.origin, redirectUri: new URL('/account', window.location.origin).href,
      inline: {
        expectedAccountId: accountId,
        expectedBindingId: bindingId,
        currentAccountId,
        async authorize(options) {
          // The browser account read also renews an expired login. Authorize
          // only the account whose Home initiated this exact connection.
          const owner = await currentAccountId();
          if (active.current !== session) throw new DOMException('Connection cancelled', 'AbortError');
          if (owner !== accountId) {
            throw createNimiError({
              reasonCode: owner ? 'RUNTIME_CLIENT_CONTEXT_INVALID' : 'AUTH_SESSION_REVOKED',
              message: 'The browser account is no longer current.',
              source: 'realm',
            });
          }
          return authorizeRuntimeClientAppInline(options);
        },
      },
    });
    active.current = session;
    let viewKey: string | undefined;
    const unsubscribe = session.subscribe(() => {
      const next = session.getSnapshot();
      // A recovering peer keeps its admitted view. A new authorization must
      // rebuild the private workspace, even when the same PC keeps its drafts.
      if (viewKey && viewKey !== next.view?.viewKey) setConnectionGeneration(value => value + 1);
      viewKey = next.view?.viewKey;
      const reason = next.issue?.reasonCode;
      if (next.revoked || reason === 'PRIMARY_RUNTIME_NOT_BOUND' || reason === 'AUTH_SESSION_REVOKED') {
        if (next.issue?.area !== 'identity' || reason !== loginExpired) setDraftGeneration(value => value + 1);
        setEndedReason(reason ?? '');
        setSnapshot(null);
        setAttempt(0);
        return;
      }
      if (next.runtime.status === 'connected') rememberPartnerIntent(scope);
      setSnapshot(next);
    });
    queueMicrotask(() => {
      if (active.current === session) void session.start();
    });
    return () => {
      active.current = null;
      unsubscribe();
      session.dispose();
    };
  }, [accountId, activationPending, attempt, bindingId, clientId, environment, scope]);

  const client = activationPending ? null : snapshot?.view?.scope?.client ?? null;
  const work = useHomeWorkOverview(client?.personal ?? null, visible);
  const [workRequest, setWorkRequest] = useState<HomeWorkRequest>();
  const [partnerRequest, setPartnerRequest] = useState<string>();
  function handled() {
    setWorkRequest(undefined);
    setPartnerRequest(undefined);
    onCharacterHandled?.();
  }
  const connecting = Boolean(attempt && !activationPending && (!snapshot || snapshot.busy === 'sign-in'
    || snapshot.runtime.status === 'connecting' || snapshot.runtime.status === 'recovering'));
  function connect() {
    if (connecting || client) return;
    if (!bindingId || activationPending || endedReason === 'PRIMARY_RUNTIME_BINDING_CHANGED' || endedReason === 'PRIMARY_RUNTIME_NOT_BOUND') {
      void navigate(withLocaleQuery('/account/runtime', locale));
      return;
    }
    if (snapshot?.view && snapshot.issue?.area !== 'identity') {
      void active.current?.connectRuntime();
      return;
    }
    if (snapshot?.view) setConnectionGeneration(value => value + 1);
    setEndedReason(null);
    setSnapshot(null);
    setAttempt(value => value + 1);
  }
  function disconnect() {
    handled();
    rememberPartnerIntent(null);
    active.current?.disconnectRuntime();
    setDraftGeneration(value => value + 1);
    setSnapshot(null);
    setAttempt(0);
  }
  return (
    <>
      {messageHost && createPortal(<Suspense fallback={null}>
        <AccountMessages accountId={accountId} client={client} locale={locale} work={work} pendingReceivedCount={pendingReceivedCount}
          onOpenWork={workSessionRef => setWorkRequest({ workSessionRef })} onOpenPartner={setPartnerRequest} />
      </Suspense>, messageHost)}
      <HomePartnerPanel scopeKey={String(draftGeneration)} connectionKey={String(connectionGeneration)}
        work={work} workRequest={workRequest} chatRequest={partnerRequest ?? character} onRequestHandled={handled}
        visible={visible} client={client} locale={locale} onConnect={connect} connecting={connecting} />
      <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-[var(--nimi-text-secondary)]">
        {!bindingId || activationPending ? (
          <Link className="ac-text-link" to={withLocaleQuery('/account/runtime', locale)}>
            {activationPending ? zh ? '查看主电脑接入生效时间' : 'Check when access to your PC starts'
              : zh ? '绑定主电脑以使用伙伴' : 'Bind a primary PC to use your partners'}
          </Link>
        ) : <span role="status">{attempt || endedReason !== null ? connectionMessage(snapshot, zh, endedReason)
          : zh ? '连接主电脑以使用个人伙伴，首次访问需在电脑上批准。'
            : 'Connect to your primary PC to use your partners. Approve first access on your PC.'}</span>}
        {attempt > 0 && (
          <button className="ac-text-button" type="button" onClick={disconnect}>
            {zh ? '断开伙伴连接' : 'Disconnect partners'}
          </button>
        )}
      </div>
    </>
  );
}

export default function AccountPartner(props: HomeEntry) {
  const { i18n } = useTranslation();
  const locale = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const zh = locale === 'zh';
  const { accountId, primary, primaryStatus, activationPending, access } = useAccountManager();
  const clientId = import.meta.env.VITE_NIMI_RUNTIME_HOME_CLIENT_ID?.trim();
  const bindingId = primary?.bindingId ?? null;
  // The first binding can keep a local question. Leaving an existing PC drops all its private state.
  const [host, setHost] = useState({ bindingId, version: 0 });
  if (host.bindingId !== bindingId) {
    setHost({ bindingId, version: host.version + (host.bindingId ? 1 : 0) });
  }
  const paused = bindingId && access?.bindingId === bindingId && access.sources.some(source =>
    source.clientId === clientId
    && source.appId === appId && source.state === RemoteSourceAccessState.PAUSED);
  useEffect(() => {
    if (paused || (host.version > 0 && !bindingId)) rememberPartnerIntent(null);
  }, [bindingId, host.version, paused]);
  const unavailable = !clientId || !import.meta.env.VITE_NIMI_REALM_ENVIRONMENT_ID || window.location.protocol !== 'https:';
  if (unavailable || primaryStatus === 'loading' || primaryStatus === 'error' || paused) {
    return <>
      {props.messageHost && createPortal(<Suspense fallback={null}>
        <AccountMessages accountId={accountId} client={null} locale={locale} work={null}
          pendingReceivedCount={props.pendingReceivedCount} onOpenWork={() => {}} onOpenPartner={() => {}} />
      </Suspense>, props.messageHost)}
      {unavailable ? <p className="ac-muted">{zh ? '当前网站暂不支持连接伙伴。' : 'Partner connections are unavailable on this site.'}</p>
        : primaryStatus === 'loading' ? <p className="ac-muted" role="status">{zh ? '正在检查主电脑…' : 'Checking your primary PC…'}</p>
          : <Link className="ac-text-link" to={withLocaleQuery('/account/runtime', locale)}>
            {paused ? zh ? '伙伴访问已暂停，查看连接' : 'Partner access paused. View connections'
              : zh ? '查看主电脑接入状态' : 'Check primary PC access'}
          </Link>}
    </>;
  }
  return <PartnerSession {...props} key={JSON.stringify([clientId, host.version])} accountId={accountId} bindingId={bindingId}
    clientId={clientId} locale={locale} activationPending={activationPending} />;
}
