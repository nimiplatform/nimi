import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import { HomeExplore } from './account-home-explore.js';
import { storefrontImage, storefrontText, type StorefrontHome } from '@nimiplatform/storefront-ui/core';
import { RemoteSourceAccessState, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Check,
  Clipboard,
  Compass,
  Copy,
  Info,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  UsersRound,
} from 'lucide-react';
import { isRecord, publicStorefrontDirectory, readProductSummary } from '../shared/storefront.js';
import { useAccountManager, type PrimaryPresence } from './account-manager-session.js';
import { AccountAvatar, AccountFeedback } from './account-center-layout.js';
import { accountCopyForLocale } from './account-center-copy.js';
import { accountHandle, buildAppLaunchUrl } from './account-center-model.js';
import { withLocaleQuery } from '../shared/locale.js';
import { useCopyFeedback } from '../shared/use-copy-feedback.js';
import {
  useDownloadPlatform,
  macosInstaller,
  windowsInstaller,
  type DetectedPlatform,
} from '../shared/download-assets.js';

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
  appId: string;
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
      appId: card.app_id,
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

function resolveAppBadge(app: HostedWebAppEntry, locale: 'zh' | 'en'): string | null {
  const localizedTag = app.tags?.[locale]?.[0];
  if (localizedTag) return localizedTag;
  if (app.genre) return storefrontText(app.genre.label, locale);
  return null;
}

// Editorial artwork is associated with catalog identities only. The directory owns eligibility and URLs.
const HOME_IDEAS = [
  { appId: 'io.github.nimiplatform.asbplayer', title: 'homeListening', image: new URL('./home-art/listening.webp', import.meta.url).href },
  { appId: 'io.github.nimiplatform.chatbox', title: 'homeReading', image: new URL('./home-art/reading.webp', import.meta.url).href },
  { appId: 'io.github.nimiplatform.bolt-diy', title: 'homeCoding', image: new URL('./home-art/coding.webp', import.meta.url).href },
] as const;

function AppIcon({ app, locale }: { app: HostedWebAppEntry; locale: 'zh' | 'en' }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const icon = app.icons?.[locale] ?? app.iconUrl;
  return icon && icon !== failedUrl ? (
    <img
      className="ac-home-app-icon"
      src={icon}
      crossOrigin={icon.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
      alt=""
      width={80}
      height={80}
      decoding="async"
      onError={() => setFailedUrl(icon)}
    />
  ) : (
    <span className="ac-home-app-icon ac-app-tile-icon--fallback"><Blocks aria-hidden="true" /></span>
  );
}

function LaunchLink({ shortcut, className, locale, children, task }: {
  shortcut: { name: string; detail: string; launch: string; paused: boolean };
  className: string;
  locale: 'zh' | 'en';
  children: ReactNode;
  task?: string;
}) {
  const c = accountCopyForLocale(locale);
  const label = task ? `${task} · ${shortcut.name}` : shortcut.name;
  return shortcut.paused ? (
    <Link className={className} to={shortcut.detail} aria-label={`${label} · ${c('appsPaused')} · ${c('overviewAppDetails')}`}>
      {children}
    </Link>
  ) : (
    <a className={className} href={shortcut.launch} target="_blank" rel="noreferrer" aria-label={`${c('overviewOpenAppAria')} ${label}`}>
      {children}
    </a>
  );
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
  const c = accountCopyForLocale(locale);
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
  const c = accountCopyForLocale(locale);
  const zh = locale === 'zh';
  const { copyText: copyHandleText, status: handleCopyStatus } = useCopyFeedback(2000);
  const copiedHandle = handleCopyStatus === 'copied';
  const copyHandleFailed = handleCopyStatus === 'error';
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

    const showOffline = !connected && presence === 'offline';
    const shortcuts = quickApps.map((app) => {
      const name = storefrontText(app.names, locale, app.defaultLocale) || app.displayName;
      const source = app.web.client_id && access?.bindingId === binding.bindingId
        ? access.sources.find((item) => item.clientId === app.web.client_id)
        : undefined;
      const paused = source?.state === RemoteSourceAccessState.PAUSED;
      return {
        app, name, paused,
        detail: withLocaleQuery(`/account/apps/${app.slug}`, locale),
        launch: buildAppLaunchUrl(app.web.url, locale),
      };
    });

    const ideas = HOME_IDEAS.flatMap((idea) => {
      const shortcut = shortcuts.find(({ app }) => app.appId === idea.appId);
      return shortcut ? [{ ...idea, shortcut }] : [];
    });

    return (
      <div className="ac-overview ac-overview--bound" data-overview-mode="bound">
        {(validAfterText || showOffline) && (
          <HomeRecessedWell padding="sm" className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {validAfterText
                ? <>{c('runtimeActivationTime')} <time dateTime={binding.validAfter}>{validAfterText}</time></>
                : c('homeOfflineNote')}
            </span>
            <Link to={withLocaleQuery('/account/runtime', locale)} className="ac-text-link">
              {c('overviewManageHost')}
            </Link>
          </HomeRecessedWell>
        )}
        <section className="ac-home-section" aria-labelledby="ac-webapps-title">
          <div className="ac-home-section-head">
            <h1 id="ac-webapps-title" tabIndex={-1}>{c('homeQuickLaunch')}</h1>
            <Link className="ac-home-more" to={appsHref}>
              {c('homeAllApps')} <ArrowRight size={19} aria-hidden="true" />
            </Link>
          </div>
          {catalogFeedback ?? (shortcuts.length ? (
            <div className="ac-launchers">
              {shortcuts.map((shortcut) => {
                const { app, name, detail, paused } = shortcut;
                const description = [resolveAppBadge(app, locale), app.summary[locale]].filter(Boolean).join(' · ');
                return (
                  <div className="ac-launcher" key={app.slug}>
                    <LaunchLink shortcut={shortcut} className="ac-launcher-main" locale={locale}>
                      <AppIcon app={app} locale={locale} />
                      <strong>{name}</strong>
                      {paused && <span className="ac-launcher-status">{c('appsPaused')}</span>}
                    </LaunchLink>
                    {!paused && (
                      <Link
                        className="ac-launcher-info"
                        to={detail}
                        title={description || name}
                        aria-label={`${c('overviewAppDetails')} · ${name}`}
                      >
                        <Info size={16} aria-hidden="true" />
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="ac-muted">{c('overviewNoWebAppsBody')}</p>
          ))}
        </section>

        <HomeExplore accountId={String(user.id)} locale={locale}>
          {ideas.length > 0 && (
            <section className="ac-home-section" aria-labelledby="ac-ideas-title">
              <h2 id="ac-ideas-title">{c('homeIdeas')}</h2>
              <div className="ac-app-ideas">
                {ideas.map(({ shortcut, title, image }) => (
                  <LaunchLink key={shortcut.app.slug} shortcut={shortcut} className="ac-app-idea" locale={locale} task={c(title)}>
                    <img className="ac-idea-art" src={image} alt="" width={960} height={564} loading="lazy" />
                    <div className="ac-idea-caption">
                      <AppIcon app={shortcut.app} locale={locale} />
                      <div>
                        <strong>{c(title)}</strong>
                        <span>{shortcut.name}{shortcut.paused && ` · ${c('appsPaused')}`}</span>
                      </div>
                      {shortcut.paused ? <Info size={18} aria-hidden="true" /> : <ArrowUpRight size={21} aria-hidden="true" />}
                    </div>
                  </LaunchLink>
                ))}
              </div>
            </section>
          )}
        </HomeExplore>

        <footer className="ac-home-footer">
          <span>Nimi Home</span>
          <Link to={withLocaleQuery('/account/download', locale)}>{c('homeDownload')}</Link>
          <Link to={withLocaleQuery('/account/profile', locale)}>{c('homeAccountSettings')}</Link>
        </footer>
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
              const name = storefrontText(app.names, locale, app.defaultLocale) || app.displayName;
              const detailHref = withLocaleQuery(`/account/apps/${app.slug}`, locale);
              return (
                <article className="ac-quick-app-card" key={app.slug}>
                  <Link to={detailHref} className="ac-quick-app-main">
                    <span className="ac-app-tile-icon-frame">
                      <AppIcon app={app} locale={locale} />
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
  const c = useMemo(() => accountCopyForLocale(locale), [locale]);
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
