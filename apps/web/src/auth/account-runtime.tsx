import { HomeDeviceControl, HomeDeviceSummary, HomeSettingsHeading } from '@nimiplatform/home-shell-ui';
import { Button, IconButton } from '@nimiplatform/kit/ui';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  ArrowRight,
  CalendarCheck2,
  Clock,
  Monitor,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { createWebAccountRealm, createWebBrowserRealm } from './browser-realm.js';
import { AccountFeedback } from './account-center-layout.js';
import { accountCenterCopy, type AccountCopyKey } from './account-center-copy.js';
import { deriveLivePhase, primaryPcStatus, type RuntimeLiveSummary } from './primary-pc-status.js';
import { InstallNimiPanel } from './install-nimi-panel.js';
import { useAccountManager, type PrimaryPresence } from './account-manager-session.js';
import { useDownloadPlatform, type DetectedPlatform } from '../shared/download-assets.js';

const AccountRuntimeManager = lazy(() =>
  import('./account-runtime-manager.js').then((module) => ({
    default: module.AccountRuntimeManager,
  })),
);

type Api = ReturnType<typeof createWebBrowserRealm>['generated'];
type Snapshot = Awaited<ReturnType<Api['getMyPrimaryRuntime']>>;
type Intent = Awaited<ReturnType<Api['getMyPrimaryRuntimeIntent']>>;

const IDLE_LIVE_SUMMARY: RuntimeLiveSummary = {
  phase: 'idle',
  connectedPeers: null,
};

function copyForLocale(locale: 'zh' | 'en') {
  const index = locale === 'zh' ? 1 : 0;
  return (key: AccountCopyKey) => accountCenterCopy[key][index];
}

function formatDateTime(iso: string, locale: 'zh' | 'en', futureOnlyTime: boolean): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  const date = new Date(parsed);
  const tag = locale === 'zh' ? 'zh-CN' : 'en-US';
  if (futureOnlyTime) {
    return date.toLocaleTimeString(tag);
  }
  return date.toLocaleString(tag, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export type AccountRuntimeViewProps = {
  locale?: 'zh' | 'en';
  platform: DetectedPlatform;
  userHandle?: string;
  snapshot: Snapshot | null;
  intent: Intent | null;
  loading: boolean;
  working: boolean;
  error: string | null;
  completed: boolean;
  verifyAgain: boolean;
  liveSummary?: RuntimeLiveSummary;
  presence?: PrimaryPresence;
  nowMs?: number;
  onRefresh: () => void;
  onConfirm: () => void;
  onCancelIntent: () => void;
  onVerifyAgain: () => void;
  managerSlot?: ReactNode;
};

// @nimi-authority: rule.nimi.platform.product-lifecycle.primary-runtime-confirmation
export function AccountRuntimeView({
  locale = 'zh',
  platform,
  userHandle = '',
  snapshot,
  intent,
  loading,
  working,
  error,
  completed,
  verifyAgain,
  liveSummary = IDLE_LIVE_SUMMARY,
  presence = 'unknown',
  nowMs,
  onRefresh,
  onConfirm,
  onCancelIntent,
  onVerifyAgain,
  managerSlot,
}: AccountRuntimeViewProps) {
  const c = copyForLocale(locale);
  const binding = snapshot?.binding ?? null;
  const referenceNow = nowMs ?? Date.now();
  const validAfterMs = binding?.validAfter ? Date.parse(binding.validAfter) : Number.NaN;
  const isActivationPending = Number.isFinite(validAfterMs) && validAfterMs > referenceNow;
  const status = primaryPcStatus(liveSummary.phase, presence, locale);
  const refreshLabel = locale === 'zh' ? '刷新状态' : 'Refresh status';
  const primaryLabel = locale === 'zh' ? '主电脑' : 'Primary PC';

  return (
    <div className="ac-host-page" data-host-view={intent ? 'intent' : binding ? 'bound' : loading ? 'loading' : 'unbound'}>
      <HomeSettingsHeading
        title={c('runtimeNav')}
        action={(
          <IconButton
            tone="secondary"
            size="sm"
            title={refreshLabel}
            aria-label={refreshLabel}
            disabled={loading || working}
            onClick={onRefresh}
            icon={<RefreshCw size={15} aria-hidden="true" className={loading ? 'animate-spin motion-reduce:animate-none text-[var(--nimi-action-primary-bg)]' : ''} />}
          />
        )}
      />

      <AccountFeedback error={verifyAgain ? null : error} message={completed ? c('runtimeConfirmed') : null} />

      {verifyAgain ? (
        <div className="ac-host-verify-banner" role="alert">
          <div className="ac-host-verify-copy">
            <ShieldAlert size={18} aria-hidden="true" />
            <span>{c('runtimeVerify')}</span>
          </div>
          <Button size="sm" tone="primary" disabled={working} onClick={onVerifyAgain}>
            {c('runtimeSignInAgain')}
          </Button>
        </div>
      ) : null}

      {loading && !snapshot && !intent ? (
        <div className="ac-host-loading" role="status" aria-busy="true">
          <div className="ac-skeleton-block ac-skeleton-host-hero" />
          <div className="ac-skeleton-block ac-skeleton-host-deck" />
          <p className="ac-muted">{c('loading')}</p>
        </div>
      ) : (
        <>
          {intent ? (
            <section
              className={`ac-host-intent-card${intent.operation === 'reinitialize' ? ' ac-host-intent-card--reinit' : ''}`}
              aria-labelledby="ac-host-intent-title"
            >
              <div className="ac-host-intent-head">
                <span
                  className={`ac-pill ${intent.operation === 'reinitialize' ? 'ac-pill--warn' : 'ac-pill--brand'}`}
                >
                  {c(intent.operation === 'reinitialize' ? 'runtimeReplaceBadge' : 'runtimeBindBadge')}
                </span>
                <h2 id="ac-host-intent-title">
                  {intent.operation === 'reinitialize' ? c('runtimeReplace') : c('runtimeBind')}
                </h2>
              </div>

              {intent.operation === 'reinitialize' && binding ? (
                <div className="ac-host-diff">
                  <div className="ac-host-diff-node ac-host-diff-node--old">
                    <span>{c('runtimeCurrentHost')}</span>
                    <strong>{binding.displayName || c('runtime')}</strong>
                  </div>
                  <ArrowRight size={18} aria-hidden="true" className="ac-host-diff-arrow" />
                  <div className="ac-host-diff-node ac-host-diff-node--new">
                    <span>{c('runtimeNewHost')}</span>
                    <strong>{intent.displayName}</strong>
                  </div>
                </div>
              ) : (
                <div className="ac-host-target-chip">
                  <span className="ac-host-emblem" aria-hidden="true">
                    <Monitor size={20} />
                  </span>
                  <div>
                    <span className="ac-host-eyebrow">{c('runtimeNewHost')}</span>
                    <strong>{intent.displayName}</strong>
                  </div>
                </div>
              )}

              {intent.operation === 'reinitialize' ? (
                <div className="ac-host-reinit-warning">
                  <div className="ac-host-reinit-warning-title">
                    <TriangleAlert size={16} aria-hidden="true" />
                    <strong>{c('runtimeReinitWarningTitle')}</strong>
                  </div>
                  <ul>
                    <li>{c('runtimeNoMigration')}</li>
                    <li>{c('runtimeActivationWait')}</li>
                  </ul>
                </div>
              ) : (
                <p className="ac-host-intent-desc">{c('runtimeBindDescription')}</p>
              )}

              <div className="ac-actions ac-host-intent-actions">
                <Button tone="primary" size="sm" disabled={working || verifyAgain} onClick={onConfirm}>
                  {working
                    ? c('saving')
                    : intent.operation === 'reinitialize'
                      ? c('runtimeReplace')
                      : c('runtimeBind')}
                </Button>
                <Button tone="secondary" size="sm" disabled={working} onClick={onCancelIntent}>
                  {c('cancel')}
                </Button>
              </div>
            </section>
          ) : binding ? (
            <div className="min-w-0 space-y-6">
              <HomeDeviceSummary
                label={binding.displayName || primaryLabel}
                title={binding.displayName || primaryLabel}
                subject={binding.displayName ? primaryLabel : undefined}
                description={locale === 'zh'
                  ? '通过浏览器直连主电脑，查看服务状态、管理外部应用接入和各应用的 AI 模型。'
                  : 'Connect directly from your browser to check service status, manage access and configure AI models for each app.'}
                phase={liveSummary.phase}
                ready={liveSummary.phase === 'running'}
                control={(
                  <HomeDeviceControl
                    label={locale === 'zh' ? '远程直连' : 'Remote access'}
                    status={status}
                    tone={liveSummary.phase === 'running' ? 'success'
                      : liveSummary.phase === 'idle' ? 'muted' : 'warning'}
                  />
                )}
              >
                <div className="home-device-note ac-host-hero-footer">
                  <div className="ac-host-hero-facts">
                    {binding.validAfter ? (
                      <span
                        className={`ac-host-fact${isActivationPending ? ' ac-host-fact--pending' : ''}`}
                      >
                        {isActivationPending ? (
                          <Clock size={14} aria-hidden="true" />
                        ) : (
                          <CalendarCheck2 size={14} aria-hidden="true" />
                        )}
                        <span>
                          {c(isActivationPending ? 'runtimeActivationTime' : 'runtimeEligibleSince')}{' '}
                          <time dateTime={binding.validAfter}>
                            {formatDateTime(binding.validAfter, locale, isActivationPending)}
                          </time>
                        </span>
                      </span>
                    ) : null}

                    {liveSummary.connectedPeers !== null ? (
                      <span className="ac-host-fact ac-host-fact--live">
                        <Activity size={14} aria-hidden="true" />
                        <span>
                          {liveSummary.connectedPeers} {c('runtimeActivePeers')}
                        </span>
                      </span>
                    ) : null}
                  </div>

                  <Link to={`/account/apps?lang=${locale}&carrier=hosted-web`} className="ac-host-space-link">
                    <span>{c('runtimeOpenSpace')}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                </div>
              </HomeDeviceSummary>

              {managerSlot}
            </div>
          ) : snapshot ? (
            <HomeDeviceSummary
              label={c('runtimeNotBound')}
              title={locale === 'zh' ? '绑定主电脑' : 'Bind your primary PC'}
              subject={c('runtimeNotBound')}
              description={c('runtimeStartHome')}
            >
              <ol className="ac-host-steps-grid">
                <li>
                  <span className="ac-runtime-step-num" aria-hidden="true">01</span>
                  <div>
                    <strong>{c('runtimeStep1Title')}</strong>
                    <p>{c('runtimeStep1Body')}</p>
                  </div>
                </li>
                <li>
                  <span className="ac-runtime-step-num" aria-hidden="true">02</span>
                  <div>
                    <strong>
                      {c('runtimeStep2Title')}
                      {userHandle ? ` (@${userHandle})` : ''}
                    </strong>
                    <p>{c('runtimeStep2Body')}</p>
                  </div>
                </li>
                <li>
                  <span className="ac-runtime-step-num" aria-hidden="true">03</span>
                  <div>
                    <strong>{c('runtimeStep3Title')}</strong>
                    <p>{c('runtimeStep3Body')}</p>
                  </div>
                </li>
              </ol>

              <InstallNimiPanel platform={platform} locale={locale} />
            </HomeDeviceSummary>
          ) : null}
        </>
      )}
    </div>
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.primary-runtime-confirmation
export function AccountRuntime({
  accountId,
  userHandle = '',
  onVerifyAgain,
}: {
  accountId: string;
  userHandle?: string;
  onVerifyAgain: () => void;
}) {
  const { i18n } = useTranslation();
  const locale: 'zh' | 'en' = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const c = useCallback(
    (key: AccountCopyKey) => accountCenterCopy[key][locale === 'zh' ? 1 : 0],
    [locale],
  );
  const location = useLocation();
  const navigate = useNavigate();
  const manager = useAccountManager();
  const intentId = new URLSearchParams(location.search).get('intent');
  const platform = useDownloadPlatform();
  const [intent, setIntent] = useState<Intent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [intentLoading, setIntentLoading] = useState(Boolean(intentId));
  const [working, setWorking] = useState(false);
  const [verifyAgain, setVerifyAgain] = useState(false);
  const [completed, setCompleted] = useState(false);
  const generation = useRef(0);
  const activeIntent = useRef(intentId);
  useEffect(() => {
    activeIntent.current = intentId;
    return () => { activeIntent.current = null; };
  }, [intentId]);


  const report = useCallback(
    (reason: unknown) => {
      const code = extractNimiErrorFields(reason).reasonCode;
      setVerifyAgain(code === 'AUTH_RECENT_LOGIN_REQUIRED');
      setError(
        c(
          code === 'AUTH_RECENT_LOGIN_REQUIRED'
            ? 'runtimeVerify'
            : code === 'PRIMARY_RUNTIME_BINDING_CHANGED'
              ? 'runtimeChanged'
              : code === 'PRIMARY_RUNTIME_INTENT_UNAVAILABLE' || code === 'AUTH_SESSION_REVOKED'
                ? 'runtimeExpired'
                : 'runtimeFailed',
        ),
      );
    },
    [c],
  );

  const loadIntent = useCallback(async (forcePrimaryRefresh = false) => {
    const current = ++generation.current;
    setError(null);
    setVerifyAgain(false);
    if (!intentId) {
      setIntent(null);
      setIntentLoading(false);
      if (forcePrimaryRefresh) {
        setIntentLoading(true);
        try {
          await manager.refreshPrimary();
        } catch (reason) {
          if (current === generation.current) report(reason);
        } finally {
          if (current === generation.current) setIntentLoading(false);
        }
      }
      return;
    }

    setIntentLoading(true);
    setIntent(null);
    try {
      const api = createWebBrowserRealm().generated;
      const [pending] = await Promise.all([
        api.getMyPrimaryRuntimeIntent({ path: { intentId } }),
        forcePrimaryRefresh ? manager.refreshPrimary() : undefined,
      ]);
      if (current !== generation.current) return;
      if (pending.expectedAccountId !== accountId) {
        setError(c('runtimeWrongAccount'));
        return;
      }
      setIntent(pending);
    } catch (reason) {
      if (current === generation.current) report(reason);
    } finally {
      if (current === generation.current) setIntentLoading(false);
    }
  }, [accountId, c, intentId, manager.refreshPrimary, report]);

  useEffect(() => {
    if (intentId) {
      const entry = generation.current;
      queueMicrotask(() => {
        if (entry === generation.current) void loadIntent(false);
      });
    } else {
      setIntent(null);
      setIntentLoading(false);
    }
    return () => {
      generation.current += 1;
    };
  }, [intentId, loadIntent]);

  const snapshot = manager.primarySnapshot;
  const loading = intentLoading || (manager.primaryStatus === 'loading' && !snapshot);
  const displayError = error ?? (manager.primaryStatus === 'error' ? (manager.primaryError || c('runtimeFailed')) : null);

  const liveSummary: RuntimeLiveSummary = {
    phase: deriveLivePhase(manager.connected, manager.state),
    connectedPeers: manager.connected && manager.access?.bindingId === snapshot?.binding?.bindingId
      ? manager.access?.connectedPeers ?? null : null,
  };

  async function confirm() {
    if (!intent || working) return;
    const submittedIntentId = intent.intentId;
    setWorking(true);
    setError(null);
    setVerifyAgain(false);
    try {
      const result = await createWebAccountRealm(accountId).generated.confirmMyPrimaryRuntime({
        path: {},
        body: { intentId: intent.intentId, expectedAccountId: accountId },
      });
      if (activeIntent.current !== submittedIntentId) return;
      if (result.accountId !== accountId) {
        setError(c('runtimeWrongAccount'));
        return;
      }
      generation.current += 1;
      manager.applyPrimarySnapshot(result);
      setIntentLoading(false);
      setIntent(null);
      setCompleted(true);
      navigate('/account/runtime', { replace: true });
    } catch (reason) {
      if (activeIntent.current === submittedIntentId) report(reason);
    } finally {
      setWorking(false);
    }
  }

  const managerSlot =
    snapshot?.binding && !intent ? (
      <Suspense
        fallback={
          <div className="ac-host-loading-inline" role="status" aria-busy="true">
            <div className="ac-skeleton-block ac-skeleton-host-deck" />
          </div>
        }
      >
        <AccountRuntimeManager
          key={snapshot.binding.bindingId}
          accountId={accountId}
        />
      </Suspense>
    ) : null;

  return (
    <AccountRuntimeView
      locale={locale}
      platform={platform}
      userHandle={userHandle}
      snapshot={snapshot}
      intent={manager.primaryStatus === 'ready' ? intent : null}
      loading={loading}
      working={working}
      error={displayError}
      completed={completed}
      verifyAgain={verifyAgain}
      liveSummary={liveSummary}
      presence={manager.presence}
      onRefresh={() => void loadIntent(true)}
      onConfirm={() => void confirm()}
      onCancelIntent={() => navigate('/account/runtime', { replace: true })}
      onVerifyAgain={onVerifyAgain}
      managerSlot={managerSlot}
    />
  );
}
