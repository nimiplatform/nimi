import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import { StatusBadge } from '@nimiplatform/kit/ui';
import { storefrontImage, storefrontText, type StorefrontCard, type StorefrontHome } from '@nimiplatform/storefront-ui/core';
import { RemoteSourceAccessState, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Check,
  ChevronRight,
  Clipboard,
  Compass,
  Copy,
  Monitor,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  UsersRound,
} from 'lucide-react';
import { isRecord, readProductSummary } from '../pages/hosted-directory-data.js';
import { publicStorefrontDirectory } from '../pages/storefront/web-storefront-api.js';
import { useAccountManager, type PrimaryPresence } from './account-manager-session.js';
import { AccountAvatar, AccountFeedback } from './account-center-layout.js';
import { accountCenterCopy, type AccountCopyKey } from './account-center-copy.js';
import { accountHandle, buildAppLaunchUrl } from './account-center-model.js';
import { withLocaleQuery } from '../landing/config/landing-links.js';
import { useCopyFeedback } from '../landing/components/use-copy-command.js';
import {
  useDownloadPlatform,
  macosInstaller,
  windowsInstaller,
  type DetectedPlatform,
} from '../pages/download-assets.js';

export type PrimaryRuntimeBindingSummary = {
  bindingId: string;
  displayName: string;
  validAfter: string;
};

export type OverviewRuntimeStatus =
  | { kind: 'loading' }
  | { kind: 'unbound' }
  | { kind: 'bound'; binding: PrimaryRuntimeSummary }
  | { kind: 'error'; message: string };

export type PrimaryRuntimeSummary = PrimaryRuntimeBindingSummary;

export type HostedWebAppEntry = {
  slug: string;
  displayName: string;
  names?: Record<string, string>;
  defaultLocale?: string | null;
  icons?: { en: string; zh: string };
  summary: { zh: string; en: string };
  iconUrl: string | null;
  web: { url: string; version: string; client_id?: string };
  category?: string;
  genre?: StorefrontHome['taxonomy']['genres'][number];
  tags?: { zh?: string[]; en?: string[] };
};

const QUICK_LAUNCH_LIMIT = 6;

export function hostedWebAppsFromProducts(
  products: readonly unknown[],
  taxonomy?: StorefrontHome['taxonomy'],
): HostedWebAppEntry[] {
  const entries: HostedWebAppEntry[] = [];
  for (const item of products) {
    if (!isRecord(item)) continue;
    const summary = readProductSummary(item);
    if (!summary || summary.blocked || !summary.web) continue;
    const card = summary.storefront;
    const genre = taxonomy?.genres.find((entry) => entry.id === card.primary_genre);
    const tagLabels = taxonomy?.tags.filter((tag) => card.tag_ids.includes(tag.id)).map((tag) => tag.label) ?? [];
    const icon = card.media.icon;
    entries.push({
      slug: card.slug,
      displayName: card.display_name,
      names: card.names,
      defaultLocale: card.default_locale,
      summary: summary.summary,
      iconUrl: summary.icon_url,
      web: summary.web,
      icons: { en: storefrontImage(icon, 'en').url, zh: storefrontImage(icon, 'zh').url },
      ...(genre && { category: genre.id, genre }),
      ...(tagLabels.length > 0 && {
        tags: {
          en: tagLabels.map((t) => storefrontText(t, 'en')),
          zh: tagLabels.map((t) => storefrontText(t, 'zh')),
        },
      }),
    });
  }
  return entries;
}

export async function loadHostedWebApps(signal: AbortSignal): Promise<HostedWebAppEntry[]> {
  const [page, taxonomy] = await Promise.all([
    publicStorefrontDirectory.list({ carrier: 'hosted-web', limit: QUICK_LAUNCH_LIMIT }, signal),
    publicStorefrontDirectory.home(signal).then((home) => home.taxonomy, () => undefined),
  ]);
  return hostedWebAppsFromProducts(page.products, taxonomy);
}

function copyForLocale(locale: 'zh' | 'en') {
  const index = locale === 'zh' ? 1 : 0;
  return (key: AccountCopyKey) => accountCenterCopy[key][index];
}

function resolveAppBadge(app: HostedWebAppEntry, locale: 'zh' | 'en'): string | null {
  const localizedTag = app.tags?.[locale]?.[0];
  if (localizedTag) return localizedTag;
  if (app.genre) return storefrontText(app.genre.label, locale);
  return null;
}

export function InstallNimiPanel({
  platform,
  locale,
  compact = false,
  variant = 'panel',
  showAllPlatformsLink = true,
}: {
  platform: DetectedPlatform;
  locale: 'zh' | 'en';
  compact?: boolean;
  variant?: 'panel' | 'hero';
  showAllPlatformsLink?: boolean;
}) {
  const c = copyForLocale(locale);
  const { copyText: copyDesktopLinkText, status: desktopCopyStatus } = useCopyFeedback(2000);
  const copiedLink = desktopCopyStatus === 'copied';
  const copyLinkFailed = desktopCopyStatus === 'error';
  const scopeId = useId();
  const warningId = useId();
  const downloadHref = '/account/download';

  async function copyDesktopLink() {
    await copyDesktopLinkText('https://nimi.ai/download');
  }

  const installer = platform === 'windows' ? windowsInstaller : platform === 'macos' ? macosInstaller : undefined;
  const scopeText = platform === 'macos' && macosInstaller
    ? c('overviewScopeMac')
    : platform === 'windows' && windowsInstaller
      ? c('overviewScopeWin')
      : platform === 'mobile'
        ? c('overviewScopeMobile')
        : platform === 'linux'
          ? c('overviewScopeLinux')
          : c('overviewScopeGeneric');

  const panelClassName = [
    'ac-install-panel',
    compact ? 'ac-install-panel--compact' : '',
    variant === 'hero' ? 'ac-install-panel--hero' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={panelClassName}>
      <p id={scopeId} className="ac-install-scope">{installer ? `v${installer.version} · ` : ''}{scopeText}</p>
      {platform === 'windows' ? (
        <div id={warningId} className="ac-install-warning">
          <TriangleAlert size={15} aria-hidden="true" />
          <p>
            <strong>{c('overviewWinWarningTitle')}</strong>
            {locale === 'zh' ? '：' : ': '}
            <span>{c('overviewWinWarning')}</span>
          </p>
        </div>
      ) : null}
      <div className="ac-actions ac-install-actions">
        {platform === 'macos' && macosInstaller ? (
          <>
            <a
              className="ac-button ac-button--pill ac-button--hero-download"
              href={macosInstaller.url}
              aria-describedby={scopeId}
            >
              <ArrowDownToLine size={16} aria-hidden="true" />
              <span>{c('overviewDownloadMac')}</span>
            </a>
            {showAllPlatformsLink ? (
              <Link className="ac-button ac-button--secondary ac-button--pill" to={downloadHref}>
                <span>{c('overviewAllPlatforms')}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            ) : null}
          </>
        ) : platform === 'windows' && windowsInstaller ? (
          <>
            <a
              className="ac-button ac-button--pill ac-button--hero-download"
              href={windowsInstaller.url}
              aria-describedby={`${scopeId} ${warningId}`}
            >
              <ArrowDownToLine size={16} aria-hidden="true" />
              <span>{c('overviewDownloadWin')}</span>
            </a>
            {showAllPlatformsLink ? (
              <Link className="ac-button ac-button--secondary ac-button--pill" to={downloadHref}>
                <span>{c('overviewAllPlatforms')}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            ) : null}
          </>
        ) : platform === 'mobile' ? (
          <>
            <button
              type="button"
              className="ac-button ac-button--pill ac-button--hero-download"
              onClick={() => void copyDesktopLink()}
            >
              {copiedLink ? <Check size={16} aria-hidden="true" /> : <Clipboard size={16} aria-hidden="true" />}
              <span>{c(copiedLink ? 'overviewCopiedDesktopLink' : 'overviewCopyDesktopLink')}</span>
            </button>
            {showAllPlatformsLink ? (
              <Link className="ac-button ac-button--secondary ac-button--pill" to={downloadHref}>
                <span>{c('overviewAllPlatforms')}</span>
              </Link>
            ) : null}
            <span className="sr-only" role="status" aria-live="polite">
              {copiedLink ? c('overviewCopiedDesktopLink') : copyLinkFailed ? c('copyLinkFailed') : ''}
            </span>
            {copyLinkFailed ? <p className="ac-feedback ac-feedback--error" role="alert">{c('copyLinkFailed')}</p> : null}
          </>
        ) : showAllPlatformsLink ? (
          <Link className="ac-button ac-button--pill ac-button--hero-download" to={downloadHref}>
            <ArrowDownToLine size={16} aria-hidden="true" />
            <span>{c('overviewGoDownload')}</span>
          </Link>
        ) : null}
      </div>
    </div>
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005a
// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005e
// @nimi-authority: rule.nimi.platform.product-lifecycle.primary-runtime-confirmation
export function AccountOverviewView({
  user,
  runtimeStatus,
  onRetryRuntime,
  hostedWebApps = [],
  catalogStatus = 'ready',
  onRetryCatalog,
  pendingReceivedCount = null,
  presence = 'unknown',
  connected = false,
  access = null,
  platform,
  locale = 'zh',
  nowMs,
}: {
  user: Record<string, unknown>;
  runtimeStatus: OverviewRuntimeStatus;
  onRetryRuntime?: () => void;
  hostedWebApps?: HostedWebAppEntry[];
  catalogStatus?: 'ready' | 'loading' | 'error';
  onRetryCatalog?: () => void;
  pendingReceivedCount?: number | null;
  presence?: PrimaryPresence;
  connected?: boolean;
  access?: GetRemoteAccessStateResponse | null;
  platform: DetectedPlatform;
  locale?: 'zh' | 'en';
  nowMs?: number;
}) {
  const c = copyForLocale(locale);
  const zh = locale === 'zh';
  const { copyText: copyHandleText, status: handleCopyStatus } = useCopyFeedback(2000);
  const copiedHandle = handleCopyStatus === 'copied';
  const copyHandleFailed = handleCopyStatus === 'error';
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});
  const displayName = String(user.displayName || user.handle || c('profile'));
  const handle = accountHandle(user.handle);
  const twoFactor = user.isTwoFactorEnabled === true;
  const exploreHref = withLocaleQuery('/account/explore', locale);
  const appsHref = withLocaleQuery('/account/apps', locale);
  const quickApps = hostedWebApps.slice(0, QUICK_LAUNCH_LIMIT);

  const catalogFeedback = catalogStatus === 'loading' ? (
    <p role="status">{c('overviewWebAppsLoading')}</p>
  ) : catalogStatus === 'error' ? (
    <div className="ac-actions" role="alert">
      <span>{c('overviewWebAppsUnavailable')}</span>
      {onRetryCatalog && <button className="ac-button ac-button--secondary" onClick={onRetryCatalog}>{c('retry')}</button>}
    </div>
  ) : null;

  async function copyUsername() {
    if (!handle) return;
    await copyHandleText(`@${handle}`);
  }

  if (runtimeStatus.kind === 'loading') {
    return (
      <div className="ac-overview" data-overview-mode="loading">
        <div className="ac-overview-loading" role="status" aria-busy="true">
          <div className="ac-skeleton-block ac-skeleton-portal-hero" />
          <div className="ac-launchpad-grid">
            <div className="ac-skeleton-block ac-skeleton-tile" />
            <div className="ac-skeleton-block ac-skeleton-tile" />
            <div className="ac-skeleton-block ac-skeleton-tile" />
          </div>
          <p className="ac-muted">{c('loading')}</p>
        </div>
      </div>
    );
  }

  if (runtimeStatus.kind === 'bound') {
    const { binding } = runtimeStatus;
    const validAfterMs = binding.validAfter ? Date.parse(binding.validAfter) : Number.NaN;
    const referenceNow = nowMs ?? Date.now();
    const showPendingActivation = Number.isFinite(validAfterMs) && validAfterMs > referenceNow;
    const validAfterText = showPendingActivation
      ? new Date(validAfterMs).toLocaleTimeString(zh ? 'zh-CN' : 'en-US')
      : null;

    const hostTone = connected
      ? 'success'
      : presence === 'recently_online'
        ? 'success'
        : presence === 'offline'
          ? 'warning'
          : 'neutral';
    const hostStateLabel = connected
      ? (zh ? '已直连' : 'Connected')
      : presence === 'recently_online'
        ? (zh ? '在线' : 'Online')
        : presence === 'offline'
          ? (zh ? '主电脑离线' : 'PC offline')
          : c('overviewBoundBadge');

    return (
      <div className="ac-overview ac-overview--bound" data-overview-mode="bound">
        <header className="ac-home-greeting">
          <div className="ac-space-identity">
            <AccountAvatar user={user} size="normal" />
            <div className="ac-portal-greeting">
              <div className="ac-portal-greeting-row">
                <h1 tabIndex={-1}>
                  {c('overviewBoundHeading')}
                  {locale === 'en' ? ' ' : ''}
                  {displayName}
                </h1>
                {handle ? <span className="ac-space-handle">@{handle}</span> : null}
              </div>
              <p className="ac-space-subtitle">{c('welcome')}</p>
            </div>
          </div>

          <div className="ac-home-greeting-actions">
            <Link to="/account/runtime" className="ac-home-host-chip">
              <Monitor size={15} aria-hidden="true" />
              <span className="ac-home-host-chip-name">{binding.displayName || c('runtime')}</span>
              <StatusBadge tone={hostTone}>{hostStateLabel}</StatusBadge>
              <ChevronRight size={14} aria-hidden="true" />
            </Link>

            {pendingReceivedCount && pendingReceivedCount > 0 ? (
              <Link to="/account/friends?view=received" className="ac-space-pending-link">
                <UsersRound size={14} aria-hidden="true" />
                <span>
                  {pendingReceivedCount} {c('overviewPendingRequests')}
                </span>
                <ArrowRight size={13} aria-hidden="true" />
              </Link>
            ) : null}
          </div>
        </header>

        {validAfterText ? (
          <HomeRecessedWell padding="sm" className="flex items-center justify-between gap-3">
            <span className="ac-space-activation">
              {c('runtimeActivationTime')}{' '}
              <time dateTime={binding.validAfter}>{validAfterText}</time>
            </span>
            <Link to="/account/runtime" className="ac-text-link">
              {c('overviewManageHost')}
            </Link>
          </HomeRecessedWell>
        ) : null}

        <section className="ac-home-section" aria-labelledby="ac-webapps-title">
          <div className="ac-home-section-head">
            <div className="ac-home-section-title">
              <h2 id="ac-webapps-title">
                {catalogStatus !== 'ready' || quickApps.length > 0 ? c('overviewWebAppsTitle') : c('overviewNoWebAppsTitle')}
              </h2>
            </div>
            <Link className="ac-launchpad-explore" to={appsHref}>
              <span>{c('overviewExploreApps')}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>

          {catalogFeedback ?? (quickApps.length > 0 ? (
            <div className="ac-quick-apps-grid">
              {quickApps.map((app) => {
                const badge = resolveAppBadge(app, locale);
                const icon = app.icons?.[locale] ?? app.iconUrl;
                const name = storefrontText(app.names, locale, app.defaultLocale) || app.displayName;
                const matchedSource = app.web.client_id
                  ? access?.sources.find((item) => item.clientId === app.web.client_id)
                  : undefined;
                const isPaused = matchedSource?.state === RemoteSourceAccessState.PAUSED;
                const detailHref = withLocaleQuery(`/account/apps/${app.slug}`, locale);
                return (
                  <article className="ac-quick-app-card" key={app.slug}>
                    <Link to={detailHref} className="ac-quick-app-main">
                      <span className="ac-app-tile-icon-frame">
                        {icon && !failedIcons[icon] ? (
                          <img
                            src={icon}
                            crossOrigin={icon.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
                            alt=""
                            width={42}
                            height={42}
                            className="ac-app-tile-icon"
                            loading="lazy"
                            decoding="async"
                            onError={() => setFailedIcons((prev) => ({ ...prev, [icon]: true }))}
                          />
                        ) : (
                          <span className="ac-app-tile-icon ac-app-tile-icon--fallback" aria-hidden="true">
                            <Blocks size={18} />
                          </span>
                        )}
                      </span>
                      <div className="ac-quick-app-copy">
                        <div className="ac-quick-app-title-row">
                          <strong>{name}</strong>
                          {badge ? <span className="ac-app-tile-category">{badge}</span> : null}
                        </div>
                        <p className="ac-quick-app-summary">{app.summary[locale]}</p>
                      </div>
                    </Link>

                    {isPaused ? (
                      <Link className="ac-quick-app-btn ac-quick-app-btn--muted" to={detailHref}>
                        <span>{zh ? '已暂停' : 'Paused'}</span>
                      </Link>
                    ) : (
                      <a
                        className="ac-quick-app-btn"
                        href={buildAppLaunchUrl(app.web.url, locale)}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${c('overviewOpenAppAria')} ${name}`}
                      >
                        <span>{zh ? '打开' : 'Open'}</span>
                        <ArrowUpRight size={13} aria-hidden="true" />
                      </a>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <HomeRecessedWell padding="md" className="flex flex-wrap items-center justify-between gap-4">
              <p className="text-sm text-[var(--nimi-text-secondary)]">{c('overviewNoWebAppsBody')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Link className="ac-button ac-button--secondary ac-button--pill ac-button--small" to={appsHref}>
                  <Blocks size={15} aria-hidden="true" />
                  <span>{c('overviewExploreApps')}</span>
                </Link>
                <Link className="ac-button ac-button--secondary ac-button--pill ac-button--small" to={exploreHref}>
                  <Compass size={15} aria-hidden="true" />
                  <span>{c('overviewExploreHome')}</span>
                </Link>
              </div>
            </HomeRecessedWell>
          ))}
        </section>

        <section className="ac-portal-shortcuts" aria-label={zh ? '快捷入口' : 'Quick navigation'}>
          <Link to={exploreHref} className="ac-portal-shortcut">
            <span className="ac-portal-shortcut-icon" aria-hidden="true">
              <Compass size={18} />
            </span>
            <div className="ac-portal-shortcut-copy">
              <strong>{c('overviewExploreHome')}</strong>
              <p>{zh ? '浏览世界观与角色设定，探索社区创作。' : 'Browse published Worlds and Characters.'}</p>
            </div>
            <ChevronRight size={15} aria-hidden="true" />
          </Link>

          <Link to="/account/runtime" className="ac-portal-shortcut">
            <span className="ac-portal-shortcut-icon" aria-hidden="true">
              <Monitor size={18} />
            </span>
            <div className="ac-portal-shortcut-copy">
              <strong>{c('overviewManageHost')}</strong>
              <p>{zh ? '查看主电脑状态、授权网页应用并管理 AI 模型。' : 'Inspect host status, Web App access, and AI models.'}</p>
            </div>
            <ChevronRight size={15} aria-hidden="true" />
          </Link>

          <Link to="/account/security" className="ac-portal-shortcut">
            <span className="ac-portal-shortcut-icon" aria-hidden="true">
              <ShieldCheck size={18} />
            </span>
            <div className="ac-portal-shortcut-copy">
              <strong>{c('overviewStatusSecurity')}</strong>
              <p>
                {twoFactor
                  ? `${c('twoFactor')} · ${c('enabled')}`
                  : (zh ? '管理密码、两步验证、活跃会话与数据导出。' : 'Manage credentials, 2FA, sessions, and export.')}
              </p>
            </div>
            <ChevronRight size={15} aria-hidden="true" />
          </Link>
        </section>
      </div>
    );
  }

  return (
    <div
      className="ac-overview ac-overview--onboarding"
      data-overview-mode={runtimeStatus.kind === 'error' ? 'degraded' : 'onboarding'}
    >
      {runtimeStatus.kind === 'error' ? (
        <div className="ac-runtime-error-bar">
          <AccountFeedback error={runtimeStatus.message} />
          {onRetryRuntime ? (
            <button type="button" className="ac-text-button" onClick={onRetryRuntime}>
              <RefreshCw size={14} aria-hidden="true" />
              <span>{c('retry')}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <HomeRecessedWell padding="lg" className="ac-onboarding-card">
        <div className="ac-onboarding-head">
          <div className="ac-space-identity">
            <AccountAvatar user={user} size="normal" />
            <div className="ac-portal-greeting">
              <div className="ac-portal-greeting-row">
                <h1 id="ac-onboarding-title" tabIndex={-1}>
                  {c('overviewHeroTitle')}
                  {locale === 'en' ? ' ' : ''}
                  {displayName}
                </h1>
                {handle ? (
                  <button
                    type="button"
                    className="ac-welcome-handle-chip"
                    onClick={() => void copyUsername()}
                    aria-label={`${c('copy')} @${handle}`}
                  >
                    <span>@{handle}</span>
                    {copiedHandle ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  </button>
                ) : null}
                <span className="sr-only" role="status" aria-live="polite">
                  {copiedHandle ? c('copied') : copyHandleFailed ? c('copyFailed') : ''}
                </span>
              </div>
              <p className="ac-space-subtitle">{c('overviewHeroLead')}</p>
            </div>
          </div>

          <Link className="ac-text-link" to="/account/runtime">
            <span>{c('overviewBindLink')}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>

        {copyHandleFailed ? (
          <p className="ac-feedback ac-feedback--error" role="alert">
            {c('copyFailed')}
          </p>
        ) : null}

        <ol className="ac-welcome-journey" aria-label={c('navGroupStart')}>
          <li className="ac-welcome-step is-done">
            <span className="ac-welcome-step-dot" aria-hidden="true">
              <Check size={11} />
            </span>
            <span>{c('overviewStep1')}</span>
          </li>
          <li className="ac-welcome-step is-current" aria-current="step">
            <span className="ac-welcome-step-dot" aria-hidden="true">2</span>
            <span>{c('overviewStep2')}</span>
          </li>
          <li className="ac-welcome-step">
            <span className="ac-welcome-step-dot" aria-hidden="true">3</span>
            <span>{c('overviewStep3')}</span>
          </li>
        </ol>

        <InstallNimiPanel platform={platform} locale={locale} variant="hero" />
      </HomeRecessedWell>

      {catalogFeedback}
      {quickApps.length > 0 ? (
        <section className="ac-home-section" aria-labelledby="ac-apps-shelf-title">
          <div className="ac-home-section-head">
            <h2 id="ac-apps-shelf-title">{c('overviewAppsShelfTitle')}</h2>
            <Link className="ac-launchpad-explore" to={appsHref}>
              <span>{c('overviewAppsShelfMore')}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
          <div className="ac-quick-apps-grid">
            {quickApps.map((app) => {
              const icon = app.icons?.[locale] ?? app.iconUrl;
              const name = storefrontText(app.names, locale, app.defaultLocale) || app.displayName;
              const detailHref = withLocaleQuery(`/account/apps/${app.slug}`, locale);
              return (
                <article className="ac-quick-app-card" key={app.slug}>
                  <Link to={detailHref} className="ac-quick-app-main">
                    <span className="ac-app-tile-icon-frame">
                      {icon && !failedIcons[icon] ? (
                        <img
                          src={icon}
                          crossOrigin={icon.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
                          alt=""
                          width={42}
                          height={42}
                          className="ac-app-tile-icon"
                          loading="lazy"
                          decoding="async"
                          onError={() => setFailedIcons((prev) => ({ ...prev, [icon]: true }))}
                        />
                      ) : (
                        <span className="ac-app-tile-icon ac-app-tile-icon--fallback" aria-hidden="true">
                          <Blocks size={18} />
                        </span>
                      )}
                    </span>
                    <div className="ac-quick-app-copy">
                      <strong>{name}</strong>
                      <p className="ac-quick-app-summary">{app.summary[locale]}</p>
                    </div>
                  </Link>
                  <Link className="ac-quick-app-btn ac-quick-app-btn--muted" to={detailHref}>
                    <span>{c('overviewAppDetails')}</span>
                  </Link>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      <footer className="ac-quiet-footer">
        <div className="ac-quiet-footer-group">
          {pendingReceivedCount && pendingReceivedCount > 0 ? (
            <Link to="/account/friends?view=received" className="ac-quiet-footer-alert">
              <UsersRound size={14} aria-hidden="true" />
              <span>
                {pendingReceivedCount} {c('overviewPendingRequests')}
              </span>
              <ArrowRight size={13} aria-hidden="true" />
            </Link>
          ) : (
            <Link to="/account/friends" className="ac-quiet-footer-link">
              <UsersRound size={15} aria-hidden="true" />
              <span>{c('overviewStatusPeople')}</span>
            </Link>
          )}
          <Link to="/account/security" className="ac-quiet-footer-link">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>{c('overviewStatusSecurity')}</span>
            {twoFactor ? (
              <span className="ac-quiet-footer-pill">{c('twoFactor')} · {c('enabled')}</span>
            ) : null}
          </Link>
        </div>

        <div className="ac-quiet-footer-group">
          <Link to={exploreHref} className="ac-quiet-footer-link">
            <Compass size={15} aria-hidden="true" />
            <span>{c('overviewExploreHome')}</span>
          </Link>
          <Link to={appsHref} className="ac-quiet-footer-link">
            <Blocks size={15} aria-hidden="true" />
            <span>{c('overviewExploreApps')}</span>
          </Link>
        </div>
      </footer>
    </div>
  );
}

export function AccountOverview({
  user,
  pendingReceivedCount = null,
}: {
  user: Record<string, unknown>;
  pendingReceivedCount?: number | null;
}) {
  const { i18n } = useTranslation();
  const locale: 'zh' | 'en' = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const c = useCallback((key: AccountCopyKey) => accountCenterCopy[key][locale === 'zh' ? 1 : 0], [locale]);
  const manager = useAccountManager();
  const platform = useDownloadPlatform();
  const [catalog, setCatalog] = useState<{ status: 'loading' | 'ready' | 'error'; apps: HostedWebAppEntry[] }>({ status: 'loading', apps: [] });
  const [catalogAttempt, setCatalogAttempt] = useState(0);


  const runtimeStatus: OverviewRuntimeStatus = useMemo(() => {
    if (manager.primaryStatus === 'loading' && !manager.primarySnapshot) {
      return { kind: 'loading' };
    }
    if (manager.primaryStatus === 'error') {
      return { kind: 'error', message: manager.primaryError || c('overviewRuntimeLoadError') };
    }
    if (manager.primary) {
      return {
        kind: 'bound',
        binding: {
          bindingId: manager.primary.bindingId,
          displayName: manager.primary.displayName,
          validAfter: manager.primary.validAfter,
        },
      };
    }
    return { kind: 'unbound' };
  }, [c, manager.primary, manager.primaryError, manager.primarySnapshot, manager.primaryStatus]);

  useEffect(() => {
    const abort = new AbortController();
    void loadHostedWebApps(abort.signal)
      .then((apps) => {
        if (!abort.signal.aborted) setCatalog({ status: 'ready', apps });
      })
      .catch(() => {
        if (!abort.signal.aborted) setCatalog({ status: 'error', apps: [] });
      });
    return () => abort.abort();
  }, [catalogAttempt]);

  return (
    <AccountOverviewView
      user={user}
      runtimeStatus={runtimeStatus}
      onRetryRuntime={() => void manager.refreshPrimary().catch(() => undefined)}
      hostedWebApps={catalog.apps}
      catalogStatus={catalog.status}
      onRetryCatalog={() => {
        setCatalog({ status: 'loading', apps: [] });
        setCatalogAttempt((previous) => previous + 1);
      }}
      pendingReceivedCount={pendingReceivedCount}
      presence={manager.presence}
      connected={manager.connected}
      access={manager.access}
      platform={platform}
      locale={locale}
    />
  );
}
