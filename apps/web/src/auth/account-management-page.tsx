import { AuthParticleBackground } from '@nimiplatform/home-shell-ui/particle-background';
import { lazy, startTransition, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, Navigate, Route, Routes, useBeforeUnload, useBlocker, useLocation, useOutletContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, InlineAlert, NimiText } from '@nimiplatform/kit/ui';
import { HomeRecessedWell, HomeSettingsSection, HomeSettingsHeading as AccountHeading } from '@nimiplatform/home-shell-ui';
import { LoaderCircle } from 'lucide-react';
import { WebAccountAuthPage } from '@nimiplatform/kit/auth';
import { fetchNimiRealmPendingFriendRequests } from '@nimiplatform/sdk/realm';
import { asNimiError } from '@nimiplatform/sdk/types';
import {
  captureWebAccount, createWebAccountRealm, createWebBrowserRealm, isWebSessionAnonymous, logoutWebBrowserSession,
  onBrowserSessionChange, onWebAccountError, webBrowserSessionRevision, webRealmOrigin,
} from './browser-realm.js';
import { createWebAccountAuthAdapter, loadWebCurrentAccount } from './web-account-adapter.js';
import { isTransientSessionStatus } from './browser-session-reader.js';
import { AccountSecurityControls } from './account-security-controls.js';
import { AccountExport } from './account-export.js';
import {
  recoverAccountTerminationReceipt,
  type AccountTerminationReceipt,
} from './account-terminal-state.js';
import { webHomeAuthPalette } from './web-auth-appearance.js';
import { resolveWebAuthAlternatives } from './web-provider-link.js';
import {
  AccountFeedback,
  AccountFrame,
  AccountSignedOut,
} from './account-center-layout.js';
import { AccountManagerProvider, useAccountManager } from './account-manager-session.js';
import { rememberPartnerIntent } from './account-partner-intent.js';
import { AccountOverview } from './account-overview.js';
import { AccountApps } from './account-apps.js';
import { AccountProfile } from './account-profile.js';
import { AccountPrivacy } from './account-privacy.js';
import { AccountFriends } from './account-friends.js';
import { AccountCredentials } from './account-credentials.js';
import { AccountRuntimeDisclosures } from './account-runtime-disclosures.js';
import { AccountRuntime } from './account-runtime.js';
import { AccountDownload } from './account-download.js';
import { AccountConnect } from './account-connect.js';
import {
  readRuntimeConnectRequest,
  resolveUnauthenticatedSilentConnectRedirect,
  type RuntimeConnectRequest,
} from './runtime-connect-request.js';
import { accountHandle, accountLoginUrl } from './account-center-model.js';
import { accountReadProblem, useAccountCopy, type AccountCopyKey } from './account-center-copy.js';
import { onAccountForeground } from './account-foreground.js';
import { AccountCatalogProvider, clearPublicCatalog } from '../shared/catalog-cache.js';
import { ExploreCatalogSkeleton } from '@nimiplatform/home-shell-ui';
import { resolveExploreTab } from '../shared/catalog-query.js';
import type { CharacterChatTarget } from '../explore/account-explore.js';
import type { AccountRouteContext } from '../account-router.js';
import './account-center.css';

const AccountExplore = lazy(() =>
  import('../explore/account-explore.js').then((module) => ({
    default: module.AccountExplore,
  })),
);

const AccountPartner = lazy(() => import('./account-partner.js').catch(() => ({
  default: function PartnerLoadError() {
    const { i18n } = useTranslation();
    return <InlineAlert tone="danger">{i18n.language.startsWith('zh')
      ? '伙伴暂时无法加载，请刷新页面重试。'
      : 'Partners could not load. Refresh this page to try again.'}</InlineAlert>;
  },
})));

function UnauthenticatedSilentConnectReturn({
  request,
}: {
  request: RuntimeConnectRequest & { prompt: 'none' };
}) {
  const c = useAccountCopy();
  const [failure, setFailure] = useState<'invalid' | 'unavailable' | null>(null);

  useEffect(() => {
    let active = true;
    setFailure(null);
    void resolveUnauthenticatedSilentConnectRedirect({
      request,
      fetchSource: (clientId) =>
        createWebBrowserRealm().generated.getRuntimeClientSource({ path: { clientId } }),
    }).then((result) => {
      if (!active) return;
      if (result.ok) {
        window.location.replace(result.redirectUrl);
        return;
      }
      setFailure(result.reason);
    });
    return () => {
      active = false;
    };
  }, [request]);

  return (
    <main className="ac-root ac-connect-sheet-page" data-connect-chrome="none">
      <div className="ac-connect-sheet-shell">
        <header className="ac-connect-sheet-brand">
          <img src="/logo.svg" alt="Nimi" draggable={false} />
          <span>Nimi</span>
        </header>
        {failure ? (
          <HomeRecessedWell className="space-y-4 p-5" data-connect-mode="silent-error">
            <InlineAlert tone="danger">
              {c(failure === 'invalid' ? 'connectInvalid' : 'connectUnavailable')}
            </InlineAlert>
            <Link reloadDocument className="ac-text-link" to="/">
              {c('connectReturnHome')}
            </Link>
          </HomeRecessedWell>
        ) : (
          <HomeRecessedWell
            className="mx-auto flex w-full max-w-md flex-col items-center gap-3 p-6 text-center"
            data-connect-mode="silent"
          >
            <div className="flex items-center gap-2.5 text-[var(--nimi-text-secondary)]" role="status">
              <LoaderCircle size={18} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <NimiText role="body">{c('connectCheckingDisclosure')}</NimiText>
            </div>
          </HomeRecessedWell>
        )}
      </div>
    </main>
  );
}

function ManagedAccountFrame({
  user,
  working,
  pendingReceivedCount,
  onSignOut,
  children,
}: {
  user: Record<string, unknown>;
  working: boolean;
  pendingReceivedCount: number | null;
  onSignOut: () => void;
  children: React.ReactNode;
}) {
  const manager = useAccountManager();

  return (
    <AccountCatalogProvider owner={String(user.id)}>
      <AccountFrame
        user={user}
        working={working}
        pendingReceivedCount={pendingReceivedCount}
        hostActive={manager.connected}
        onSignOut={onSignOut}
      >
        {children}
      </AccountFrame>
    </AccountCatalogProvider>
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005a
export function AccountManagementPage() {
  const { t, i18n } = useTranslation();
  const c = useAccountCopy();
  const location = useLocation();
  const confirmation = useOutletContext<AccountRouteContext>();
  const loginLocationKey = useRef<unknown>(location.state);
  const confirmedOnEntry = useRef(false);
  const verifyingDeletion = location.pathname === '/account/delete';
  const [user, setUser] = useState<Record<string, unknown> | null>(null);
  const currentOwnerId = user ? String(user.id) : null;
  const [loginRevision, setLoginRevision] = useState(webBrowserSessionRevision);
  const [checking, setChecking] = useState(true);
  const [signingOut, setSigningOut] = useState<ReturnType<typeof captureWebAccount> | null>(null);
  const working = Boolean(signingOut);
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<AccountTerminationReceipt | null>(null);
  const [verifyingOwner, setVerifyingOwner] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const reportDraft = useCallback((pending: boolean, saving: boolean) => {
    setDirty(pending);
    setSavingDraft(saving);
  }, []);
  const [pendingSignOut, setPendingSignOut] = useState<{ owner: string; verify: boolean } | null>(null);
  const [receivedRequests, setReceivedRequests] = useState<{ owner: string; total: number } | null>(null);
  const [friendsRevision, setFriendsRevision] = useState(0);
  // Keep one tab-local composer and its scroll position while the route outlet changes.
  const [partnerHost, setPartnerHost] = useState<HTMLDivElement | null>(null);
  const [messageHost, setMessageHost] = useState<HTMLDivElement | null>(null);
  const [characterChat, setCharacterChat] = useState<{ owner: string; target: CharacterChatTarget }>();
  const mountPartner = useCallback((slot: HTMLDivElement | null) => {
    if (!slot) return;
    const host = partnerHost ?? document.createElement('div');
    slot.append(host);
    if (!partnerHost) setPartnerHost(host);
    return () => host.remove();
  }, [partnerHost]);
  const request = useRef(0);
  const mounted = useRef(true);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  const pendingDeparture = useRef<{ owner: string; reset: () => void } | null>(null);
  useEffect(() => {
    pendingDeparture.current = currentOwnerId && blocker.state === 'blocked'
      ? { owner: currentOwnerId, reset: blocker.reset } : null;
    if (!currentOwnerId && blocker.state === 'blocked') blocker.reset();
  }, [blocker, currentOwnerId]);
  useBeforeUnload(
    useCallback(
      (event) => {
        if (dirty) {
          event.preventDefault();
          event.returnValue = '';
        }
      },
      [dirty],
    ),
  );
  const observeTerminalError = useCallback((reason: unknown, owner?: string): boolean => {
    const { reasonCode, details } = asNimiError(reason);
    if (isTransientSessionStatus(details?.status)) return false;
    let message: AccountCopyKey;
    switch (reasonCode) {
      case 'AUTH_SESSION_REVOKED': message = 'sessionExpired'; break;
      case 'AUTH_ACCOUNT_CONTEXT_CHANGED': message = 'changed'; break;
      case 'AUTH_ACCOUNT_RESTRICTED': message = 'accountRestricted'; break;
      case 'ACCOUNT_DELETED':
      case 'AUTH_ACCOUNT_NOT_FOUND': message = 'accountNoLongerAvailable'; break;
      default: return false;
    }
    confirmedOnEntry.current = false;
    request.current += 1;
    setChecking(false);
    setUser(null);
    setPendingSignOut(null);
    setCharacterChat(undefined);
    clearPublicCatalog();
    rememberPartnerIntent(null);
    if (reasonCode === 'ACCOUNT_DELETED') {
      try {
        const receipt = recoverAccountTerminationReceipt(window.sessionStorage, webRealmOrigin(), reason, owner);
        if (receipt) {
          setDeleted(receipt);
          return true;
        }
      } catch {
        // The old account must still leave the page if storage is unavailable.
      }
    }
    setError(c(message));
    return true;
  }, [c]);
  const adapter = useMemo(
    () => createWebAccountAuthAdapter(observeTerminalError),
    [observeTerminalError],
  );
  const refresh = useCallback(async (owner?: string) => {
    confirmedOnEntry.current = false;
    const current = ++request.current;
    try {
      const next = await loadWebCurrentAccount();
      if (mounted.current && current === request.current) {
        const showAccount = () => {
          if (next) {
            setDeleted(null);
            setLoginRevision(webBrowserSessionRevision());
          }
          setUser(next);
        };
        const pending = pendingDeparture.current;
        if (pending && next && pending.owner !== next.id) {
          // React Router resets the blocker in a transition. Mount the new
          // account in that same transition so it never resumes the old draft.
          startTransition(() => {
            pending.reset();
            showAccount();
          });
        } else showAccount();
        setError(null);
      }
    } catch (reason) {
      if (mounted.current && current === request.current && !observeTerminalError(reason, owner))
        setError(accountReadProblem(reason, c));
    } finally {
      if (mounted.current && current === request.current) setChecking(false);
    }
  }, [observeTerminalError, c]);
  const refreshSession = useEffectEvent(() => {
    if (!verifyingOwner) void refresh(currentOwnerId ?? undefined);
  });
  useEffect(() => {
    mounted.current = true;
    if (!verifyingOwner && !confirmedOnEntry.current) {
      const entry = confirmation.current;
      confirmation.current = null;
      if (entry && entry.loginLocationKey === loginLocationKey.current) {
        confirmedOnEntry.current = true;
        setUser(entry.account);
        setChecking(false);
      } else {
        refreshSession();
      }
    }
    const stopForeground = onAccountForeground(refreshSession);
    const stopSession = onBrowserSessionChange(refreshSession);
    return () => {
      mounted.current = false;
      request.current += 1;
      stopForeground();
      stopSession();
    };
  }, [confirmation, refresh, verifyingOwner]);
  // Register before child effects issue requests. A new login gets a new listener
  // even if it returns to the same account after another owner.
  const handleAccountError = useEffectEvent((reason: unknown) => observeTerminalError(reason, currentOwnerId ?? undefined));
  useLayoutEffect(() => {
    setPendingSignOut(null);
    setSigningOut(null);
    return currentOwnerId ? onWebAccountError(currentOwnerId, handleAccountError) : undefined;
  }, [currentOwnerId, loginRevision]);
  useEffect(() => {
    if (!checking && !currentOwnerId && !error) {
      clearPublicCatalog();
      rememberPartnerIntent(null);
    }
  }, [checking, currentOwnerId, error]);
  const pendingReceivedCount = receivedRequests && receivedRequests.owner === currentOwnerId ? receivedRequests.total : null;
  useEffect(() => {
    if (!currentOwnerId) {
      setReceivedRequests(null);
      return;
    }
    let active = true;
    void fetchNimiRealmPendingFriendRequests(createWebAccountRealm(currentOwnerId), () => {}, {
      direction: 'received',
      limit: 1,
    })
      .then((page) => {
        if (active) setReceivedRequests({ owner: currentOwnerId, total: page.total });
      })
      .catch(() => {
        if (active) setReceivedRequests(null);
      });
    return () => {
      active = false;
    };
  }, [currentOwnerId, location.pathname, friendsRevision]);

  useEffect(() => {
    const route = location.pathname.split('/')[2] || '';
    const key = (
      route === 'runtime'
        ? 'overviewManageHost'
        : route === 'download'
          ? 'navDownloadDesktop'
          : route === 'apps'
            ? 'navApps'
            : route === 'explore'
              ? 'navExplore'
              : ['profile', 'friends', 'privacy', 'security', 'sessions', 'connect', 'data', 'delete'].includes(route)
                ? route
                : 'overview'
    ) as AccountCopyKey;
    document.title = `${c(key)} · Nimi`;
    const main = document.getElementById('account-content');
    if (main && !main.contains(document.activeElement)) {
      main.querySelector<HTMLElement>('h1[tabindex], [data-explore-back] button, [data-explore-back] a')?.focus({ preventScroll: true });
    }
  }, [location.pathname, i18n.language]);
  function finishSignOut() {
    confirmedOnEntry.current = false;
    request.current += 1;
    setDirty(false);
    setUser(null);
  }
  async function performSignOut(owner: string, verify: boolean) {
    if (working || owner !== currentOwnerId || loginRevision !== webBrowserSessionRevision()) return;
    const login = captureWebAccount(owner);
    setSigningOut(login);
    setError(null);
    const signedOut = () => {
      if (!login.isCurrent()) return;
      finishSignOut();
      if (verify) setVerifyingOwner(owner);
    };
    try {
      await logoutWebBrowserSession(owner, signedOut);
    } catch (reason) {
      if (!login.isCurrent()) return;
      if (isWebSessionAnonymous(reason)) {
        signedOut();
      } else if (!observeTerminalError(reason, owner)) {
        setPendingSignOut(null);
        setError(reason instanceof Error ? reason.message : t('Account.logoutFailed'));
      }
    } finally {
      if (mounted.current) setSigningOut(active => active === login ? null : active);
    }
  }
  function signOut(verify = false) {
    if (working || savingDraft || !user) return;
    if (dirty) {
      setPendingSignOut({ owner: String(user.id), verify });
      return;
    }
    void performSignOut(String(user.id), verify);
  }
  if (deleted)
    return (
      <main className="ac-entry">
        <div className="ac-entry-content" role="status">
          <h1>{t('AccountSecurity.deleted')}</h1>
          <p>{t('AccountSecurity.deletedBody')}</p>
          <Link reloadDocument className="ac-button" to="/">{c('home')}</Link>
        </div>
      </main>
    );
  if (verifyingOwner)
    return (
      <WebAccountAuthPage
        background={({ isLogoHovered }) => <AuthParticleBackground isLogoHovered={isLogoHovered} profile="web" />}
        initialStage="email"
        passwordRecoveryLink={<Link to="/account/recovery">{t('Auth.forgotPassword')}</Link>}
        adapter={adapter}
        alternatives={resolveWebAuthAlternatives(adapter, t('Auth.comingSoon'))}
        session={{
          mode: 'embedded',
          setAuthSession: (next) => {
            if (!next) return;
            setLoginRevision(webBrowserSessionRevision());
            setUser(next);
            setVerifyingOwner(null);
            setError(
              String(next.id) === verifyingOwner ? null : t(verifyingDeletion ? 'AccountSecurity.accountChanged' : 'AccountSecurity.ownerChanged'),
            );
          },
        }}
        branding={{ networkLabel: 'Nimi', logo: '/logo.svg', logoAltText: 'Nimi' }}
        copy={{
          title: t('AccountSecurity.reverifyTitle'),
          subtitle: t(verifyingDeletion ? 'AccountSecurity.reverifyBody' : 'AccountSecurity.verifyOwnershipBody'),
        }}
        appearance={{
          theme: 'custom',
          contentClassName: 'text-balance',
          footerPlacement: 'inside-content',
          rootStyle: webHomeAuthPalette,
        }}
        footer={(
          <footer className="web-auth-footer">
            <button
              type="button"
              className="web-auth-footer-link"
              onClick={() => {
                setVerifyingOwner(null);
                setUser(null);
              }}
            >
              {c('cancel')}
            </button>
          </footer>
        )}
      />
    );
  if (checking)
    return (
      <main
        className="nimi-shell-auth-root nimi-shell-auth-brand-surface web-account-session-page"
        data-shell-auth-theme="custom"
        style={webHomeAuthPalette}
      >
        <div className="nimi-shell-auth-shell">
          <div className="nimi-shell-auth-content" role="status">
            <img className="ac-loading-logo" src="/logo.svg" alt="Nimi" draggable={false} />
            <p className="web-account-session-message">{c('loading')}</p>
          </div>
        </div>
      </main>
    );
  const isConnectRoute = location.pathname.replace(/\/+$/, '') === '/account/connect';
  if (!user) {
    if (!error && isConnectRoute) {
      const connectRequest = readRuntimeConnectRequest(location.search);
      if (connectRequest?.prompt === 'none') {
        return <UnauthenticatedSilentConnectReturn request={connectRequest} />;
      }
    }
    const loginUrl = accountLoginUrl(location.pathname, location.search);
    if (!error) {
      return <Navigate to={loginUrl} replace />;
    }
    return (
      <AccountSignedOut
        loginUrl={loginUrl}
        error={error}
        onRetry={() => void refresh()}
      />
    );
  }
  const owner = String(user.id);
  const handle = accountHandle(user.handle);
  const sessionControls = (section: 'sessions' | 'delete') => (
    <AccountSecurityControls
      key={`${owner}:${loginRevision}:${section}`}
      section={section}
      accountId={owner}
      onSignedOut={finishSignOut}
      onVerifyAgain={() => void signOut(true)}
      onDeleted={(receipt) => {
        setDeleted(receipt);
        finishSignOut();
      }}
    />
  );

  const sharedOverlays = (
    <>
      <ConfirmDialog
        open={Boolean(pendingSignOut)}
        title={c('discard')}
        message={c('discardHint')}
        cancelLabel={c('keepEditing')}
        confirmLabel={c('discardAndSignOut')}
        confirmTone="danger"
        loading={working}
        onClose={() => setPendingSignOut(null)}
        onConfirm={() => {
          const target = pendingSignOut;
          if (!target) return;
          void performSignOut(target.owner, target.verify);
        }}
      />
    </>
  );

  if (isConnectRoute) {
    return (
      <main className="ac-root ac-connect-sheet-page" data-connect-chrome="none">
        <div className="ac-connect-sheet-shell">
          <header className="ac-connect-sheet-brand">
            <img src="/logo.svg" alt="Nimi" draggable={false} />
            <span>Nimi</span>
          </header>
          <AccountFeedback error={error} />
          {error ? (
            <button type="button" className="ac-text-button" onClick={() => void refresh(owner)}>
              {c('refresh')}
            </button>
          ) : null}
          <AccountConnect key={owner} accountId={owner} displayName={String(user.displayName || user.handle || owner)} />
        </div>
        {sharedOverlays}
      </main>
    );
  }

  return (
    <AccountManagerProvider key={owner} accountId={owner}>
      {partnerHost && createPortal(
        <Suspense fallback={<p className="ac-muted" role="status">{c('loading')}</p>}>
          <AccountPartner messageHost={messageHost} pendingReceivedCount={pendingReceivedCount}
            character={characterChat?.owner === owner ? characterChat.target : undefined}
            onCharacterHandled={() => setCharacterChat(undefined)} />
        </Suspense>, partnerHost,
      )}
      <ManagedAccountFrame
        user={user}
        working={working || savingDraft}
        pendingReceivedCount={pendingReceivedCount}
        onSignOut={() => void signOut()}
      >
        <AccountFeedback error={error} />
        {error ? (
          <button type="button" className="ac-text-button" onClick={() => void refresh(owner)}>
            {c('refresh')}
          </button>
        ) : null}
        <Routes>
          <Route index element={<AccountOverview user={user} mountMessages={setMessageHost} mountPartner={mountPartner} />} />
          <Route
            path="explore/*"
            element={
              <Suspense fallback={(
                <ExploreCatalogSkeleton
                  tab={resolveExploreTab(location.search)}
                  locale={i18n.language.startsWith('zh') ? 'zh' : 'en'}
                />
              )}>
                <AccountExplore accountId={owner} onOpenCharacterChat={target => setCharacterChat({ owner, target })} />
              </Suspense>
            }
          />
          <Route path="apps" element={<AccountApps />} />
          <Route path="apps/:slug" element={<AccountApps />} />
          <Route path="runtime" element={<AccountRuntime key={owner} accountId={owner} userHandle={handle} onVerifyAgain={() => void signOut(true)} />} />
          <Route path="download" element={<AccountDownload />} />
          <Route
            path="profile"
            element={<AccountProfile key={owner} user={user} onSaved={setUser} onDirty={reportDraft} blocker={blocker} />}
          />
          <Route path="friends" element={
            <AccountFriends key={owner} accountId={owner} myHandle={handle} pendingReceivedCount={pendingReceivedCount}
              onRequestsChanged={() => setFriendsRevision(value => value + 1)} />
          } />
          <Route
            path="privacy"
            element={<AccountPrivacy key={owner} accountId={owner} onDirty={reportDraft} blocker={blocker} />}
          />
          <Route
            path="security"
            element={
              <>
                <AccountCredentials key={`${owner}:${loginRevision}`} user={user} onSaved={setUser} />
                <AccountRuntimeDisclosures key={`${owner}-disclosures`} accountId={owner} />
              </>
            }
          />
          <Route
            path="sessions"
            element={
              <>
                <AccountHeading title={c('sessions')} description={c('sessionsIntro')} />
                {sessionControls('sessions')}
              </>
            }
          />
          <Route
            path="data"
            element={
              <>
                <AccountHeading title={c('data')} description={c('dataIntro')} />
                <AccountExport key={`${owner}:${loginRevision}`} expectedAccountId={owner} />
                <HomeSettingsSection title={c('delete')} description={c('deleteHint')}>
                  <HomeRecessedWell>
                    <Link className="text-sm font-medium text-[var(--nimi-status-danger)] hover:underline" to="/account/delete">
                      {t('AccountSecurity.deleteStart')}
                    </Link>
                  </HomeRecessedWell>
                </HomeSettingsSection>
              </>
            }
          />
          <Route
            path="delete"
            element={
              <>
                <AccountHeading title={c('delete')} />
                <Link to="/account/data" className="ac-text-link">
                  {c('data')}
                </Link>
                {sessionControls('delete')}
              </>
            }
          />
          <Route
            path="*"
            element={
              <>
                <AccountHeading title={c('notFound')} />
                <Link className="ac-text-link" to="/account">{c('backAccount')}</Link>
              </>
            }
          />
        </Routes>
        {sharedOverlays}
      </ManagedAccountFrame>
    </AccountManagerProvider>
  );
}
