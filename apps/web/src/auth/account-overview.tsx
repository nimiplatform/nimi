import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Surface } from '@nimiplatform/kit/ui';
import { storefrontImage, storefrontText, type StorefrontHome } from '@nimiplatform/storefront-ui/core';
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
  Info,
  Monitor,
  Square,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  UsersRound,
  Volume2,
  X,
} from 'lucide-react';
import { fetchDirectoryPage, isRecord, readProductSummary } from '../pages/hosted-directory-data.js';
import { editorialSlugs } from '../pages/catalog-slugs.js';
import { publicStorefrontDirectory } from '../pages/storefront/web-storefront-api.js';
import { useAccountManager, type PrimaryPresence } from './account-manager-session.js';
import { AccountAvatar, AccountFeedback } from './account-center-layout.js';
import { accountCenterCopy, type AccountCopyKey } from './account-center-copy.js';
import { accountHandle, buildAppLaunchUrl } from './account-center-model.js';
import {
  ONBOARDING_FEATURED_APPS,
  ONBOARDING_VOICE_COMPANIONS,
} from './account-onboarding-showcase.js';
import { withLocaleQuery } from '../landing/config/landing-links.js';
import { useCopyFeedback } from '../landing/components/use-copy-command.js';
import { useVoiceSample } from '../landing/components/story/use-voice-sample.js';
import {
  detectVisitorPlatform,
  NIMI_MACOS_DOWNLOAD_URL,
  NIMI_WINDOWS_DOWNLOAD_URL,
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

export const HOSTED_WEB_APP_CATEGORIES = [
  'companions-worlds',
  'lifestyle',
  'writing-notes',
  'design-diagrams',
  'audio-music',
  'video-media',
  'research-learning',
  'productivity-automation',
  'developer-tools',
] as const;

export type HostedWebAppCategory = (typeof HOSTED_WEB_APP_CATEGORIES)[number];

const HOSTED_CATEGORY_SET = new Set<string>(HOSTED_WEB_APP_CATEGORIES);

const HOSTED_CATEGORY_LABELS: Readonly<Record<HostedWebAppCategory, readonly [en: string, zh: string]>> = {
  'companions-worlds': ['Companions & Worlds', '伙伴与世界'],
  lifestyle: ['Lifestyle & Personal', '生活与个人'],
  'writing-notes': ['Writing & Notes', '写作与笔记'],
  'design-diagrams': ['Design & Diagrams', '设计与图表'],
  'audio-music': ['Audio & Music', '音频与音乐'],
  'video-media': ['Video & Media', '视频与媒体'],
  'research-learning': ['Research & Learning', '研究与学习'],
  'productivity-automation': ['Productivity & Automation', '效率与自动化'],
  'developer-tools': ['Developer Tools', '开发者工具'],
};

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

function parseLocalizedTags(value: unknown): { zh?: string[]; en?: string[] } | undefined {
  if (!isRecord(value)) return undefined;
  const parseList = (raw: unknown): string[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    const cleaned = raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
    return cleaned.length > 0 ? cleaned : undefined;
  };
  const zh = parseList(value.zh);
  const en = parseList(value.en);
  if (!zh && !en) return undefined;
  return {
    ...(zh ? { zh } : {}),
    ...(en ? { en } : {}),
  };
}

export function hostedWebAppsFromProducts(products: readonly unknown[], taxonomy?: StorefrontHome['taxonomy']): HostedWebAppEntry[] {
  const entries: HostedWebAppEntry[] = [];
  for (const item of products) {
    if (!isRecord(item)) continue;
    const summary = readProductSummary(item);
    if (!summary || summary.blocked || !summary.web) continue;
    if (summary.storefront) {
      const card = summary.storefront;
      const genre = taxonomy?.genres.find((entry) => entry.id === card.primary_genre);
      const tagLabels = taxonomy?.tags.filter((tag) => card.tag_ids.includes(tag.id)).map((tag) => tag.label) ?? [];
      const icon = card.media?.icon;
      entries.push({
        slug: card.slug,
        displayName: card.display_name,
        names: card.names,
        defaultLocale: card.default_locale,
        summary: summary.summary,
        iconUrl: summary.icon_url,
        web: summary.web,
        ...(icon && { icons: { en: storefrontImage(icon, 'en').url, zh: storefrontImage(icon, 'zh').url } }),
        ...(genre && { category: genre.id, genre }),
        ...(tagLabels.length > 0 && {
          tags: {
            en: tagLabels.map((t) => storefrontText(t, 'en')),
            zh: tagLabels.map((t) => storefrontText(t, 'zh')),
          },
        }),
      });
      continue;
    }
    const category = typeof item.category === 'string' && HOSTED_CATEGORY_SET.has(item.category)
      ? (item.category as HostedWebAppCategory)
      : undefined;
    const tags = parseLocalizedTags(item.tags);
    entries.push({
      slug: summary.slug,
      displayName: summary.display_name,
      summary: summary.summary,
      iconUrl: summary.icon_url,
      web: summary.web,
      ...(category ? { category } : {}),
      ...(tags ? { tags } : {}),
    });
  }
  return entries;
}

export async function loadHostedWebApps(signal: AbortSignal): Promise<HostedWebAppEntry[]> {
  const apps: HostedWebAppEntry[] = [];
  const cursors = new Set<string>();
  let after: string | null = null;
  let taxonomy: StorefrontHome['taxonomy'] | undefined;
  do {
    const page = await fetchDirectoryPage(after, signal);
    if (!after && page.version === 2) {
      // Category labels are optional here. A temporary home-page failure must leave valid launch URLs usable.
      taxonomy = await publicStorefrontDirectory.home(signal).then((home) => home.taxonomy, () => undefined);
    }
    apps.push(...hostedWebAppsFromProducts(page.products, taxonomy));
    after = page.next;
    if (after && cursors.has(after)) throw Error('Repeated directory cursor');
    if (after) cursors.add(after);
  } while (after);
  return apps;
}

function copyForLocale(locale: 'zh' | 'en') {
  const index = locale === 'zh' ? 1 : 0;
  return (key: AccountCopyKey) => accountCenterCopy[key][index];
}

function categoryLabel(app: HostedWebAppEntry, locale: 'zh' | 'en'): string {
  if (app.genre) return storefrontText(app.genre.label, locale);
  return HOSTED_CATEGORY_LABELS[app.category as HostedWebAppCategory]?.[locale === 'zh' ? 1 : 0] ?? '';
}

function resolveAppSceneBadge(app: HostedWebAppEntry, locale: 'zh' | 'en'): string | null {
  const localizedTag = app.tags?.[locale]?.[0];
  if (localizedTag) return localizedTag;
  if (app.category) return categoryLabel(app, locale);
  return null;
}

function OnboardingVoicePreview({ locale }: { locale: 'zh' | 'en' }) {
  const c = copyForLocale(locale);
  const homeHref = withLocaleQuery('/account/explore', locale);
  const [companionIndex, setCompanionIndex] = useState(0);
  const voice = useVoiceSample();
  const voiceCompanions = ONBOARDING_VOICE_COMPANIONS[locale];
  const currentCompanion = voiceCompanions[companionIndex] ?? voiceCompanions[0]!;
  const isPlayingVoice = voice.playingUrl === currentCompanion.voiceUrl;

  return (
    <aside className="ac-welcome-stage-visual" aria-label={c('overviewStageBadge')}>
      <img
        src={currentCompanion.backdropSrc}
        alt=""
        className="ac-stage-backdrop"
        decoding="async"
      />
      <div className="ac-stage-scrim" aria-hidden="true" />

      <div className="ac-stage-top">
        <Surface as="span" material="glass-thin" padding="none" className="ac-stage-badge">
          <Sparkles size={13} aria-hidden="true" />
          <span>{c('overviewStageBadge')}</span>
        </Surface>

        <Surface
          material="glass-thin"
          padding="none"
          className="ac-stage-switcher"
          role="group"
          aria-label={c('overviewStageSwitchAria')}
        >
          {voiceCompanions.map((item, idx) => {
            const active = idx === companionIndex;
            return (
              <button
                key={item.id}
                type="button"
                className={`ac-stage-avatar-btn${active ? ' is-active' : ''}`}
                aria-pressed={active}
                aria-label={`${item.name} · ${item.world}`}
                onClick={() => {
                  if (!active) {
                    voice.stop();
                    setCompanionIndex(idx);
                  }
                }}
              >
                <img src={item.avatarSrc} alt="" width={30} height={30} decoding="async" />
                {active ? <span className="ac-stage-avatar-name">{item.name}</span> : null}
              </button>
            );
          })}
        </Surface>
      </div>

      <div className="ac-stage-portrait-wrap">
        {currentCompanion.isCutout ? (
          <img
            src={currentCompanion.portraitSrc}
            alt={currentCompanion.name}
            className="ac-stage-cutout"
            decoding="async"
          />
        ) : (
          <div className="ac-stage-portrait-frame">
            <img
              src={currentCompanion.portraitSrc}
              alt={currentCompanion.name}
              decoding="async"
            />
          </div>
        )}
      </div>

      <Surface material="glass-regular" padding="none" className="ac-stage-voice-card">
        <div className="ac-stage-voice-head">
          <div className="ac-stage-voice-meta">
            <div className="ac-stage-voice-title-row">
              <strong>{currentCompanion.name}</strong>
              <span className="ac-stage-world-pill">{currentCompanion.world}</span>
            </div>
            <small>{currentCompanion.role}</small>
          </div>

          <button
            type="button"
            className={`ac-stage-play-btn${isPlayingVoice ? ' is-playing' : ''}`}
            onClick={() => voice.toggle(currentCompanion.voiceUrl)}
          >
            {isPlayingVoice ? (
              <>
                <Square size={14} aria-hidden="true" />
                <span className="ac-stage-eq" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span>{c('overviewStageStop')}</span>
              </>
            ) : (
              <>
                <Volume2 size={14} aria-hidden="true" />
                <span>{c('overviewStageListen')}</span>
                <small>{currentCompanion.duration}</small>
              </>
            )}
          </button>
        </div>

        <blockquote className="ac-stage-quote">{currentCompanion.quote}</blockquote>

        {voice.failedUrl === currentCompanion.voiceUrl ? (
          <p className="ac-stage-audio-error" role="alert">
            {c('overviewStageAudioError')}
          </p>
        ) : null}

        <Link className="ac-stage-explore-link" to={homeHref}>
          <Compass size={14} aria-hidden="true" />
          <span>{c('overviewStageExploreWorlds')}</span>
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </Surface>
    </aside>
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

  const scopeText = platform === 'macos'
    ? c('overviewScopeMac')
    : platform === 'windows'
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
      <p id={scopeId} className="ac-install-scope">{scopeText}</p>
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
        {platform === 'macos' ? (
          <>
            <a
              className="ac-button ac-button--pill ac-button--hero-download"
              href={NIMI_MACOS_DOWNLOAD_URL}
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
        ) : platform === 'windows' ? (
          <>
            <a
              className="ac-button ac-button--pill ac-button--hero-download"
              href={NIMI_WINDOWS_DOWNLOAD_URL}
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
            <button type="button" className="ac-button ac-button--pill ac-button--hero-download" onClick={() => void copyDesktopLink()}>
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
        ) : (
          showAllPlatformsLink ? (
            <Link className="ac-button ac-button--pill ac-button--hero-download" to={downloadHref}>
              <ArrowDownToLine size={16} aria-hidden="true" />
              <span>{c('overviewGoDownload')}</span>
            </Link>
          ) : null
        )}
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
  pendingReceivedCount?: number | null;
  presence?: PrimaryPresence;
  connected?: boolean;
  access?: GetRemoteAccessStateResponse | null;
  platform: DetectedPlatform;
  locale?: 'zh' | 'en';
  nowMs?: number;
}) {
  const c = copyForLocale(locale);
  const { copyText: copyHandleText, status: handleCopyStatus } = useCopyFeedback(2000);
  const copiedHandle = handleCopyStatus === 'copied';
  const copyHandleFailed = handleCopyStatus === 'error';
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});
  const displayName = String(user.displayName || user.handle || c('profile'));
  const handle = accountHandle(user.handle);
  const twoFactor = user.isTwoFactorEnabled === true;
  const homeHref = withLocaleQuery('/account/explore', locale);
  const appsHref = withLocaleQuery('/account/apps', locale);
  const featuredApps = ONBOARDING_FEATURED_APPS[locale];

  const availableCategories = useMemo(() => {
    const present = new Map<string, HostedWebAppEntry>();
    for (const app of hostedWebApps) {
      if (app.category && !present.has(app.category)) present.set(app.category, app);
    }
    const order = ([id, app]: [string, HostedWebAppEntry]) =>
      app.genre?.display_order ?? HOSTED_WEB_APP_CATEGORIES.indexOf(id as HostedWebAppCategory);
    return [...present].sort((a, b) => order(a) - order(b));
  }, [hostedWebApps]);

  const activeCategory =
    selectedCategory === 'all' || availableCategories.some(([id]) => id === selectedCategory)
      ? selectedCategory
      : 'all';

  const filteredApps = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return hostedWebApps.filter((app) => {
      if (activeCategory !== 'all' && app.category !== activeCategory) return false;
      if (!query) return true;
      const inName = [app.displayName, ...Object.values(app.names ?? {})].some((name) => name.toLowerCase().includes(query));
      const inSummary =
        app.summary.zh.toLowerCase().includes(query)
        || app.summary.en.toLowerCase().includes(query);
      const inCategory = app.category
        ? categoryLabel(app, 'zh').toLowerCase().includes(query)
          || categoryLabel(app, 'en').toLowerCase().includes(query)
        : false;
      const inTags = [
        ...(app.tags?.zh ?? []),
        ...(app.tags?.en ?? []),
      ].some((tag) => tag.toLowerCase().includes(query));
      return inName || inSummary || inCategory || inTags;
    });
  }, [activeCategory, hostedWebApps, searchQuery]);

  async function copyUsername() {
    if (!handle) return;
    await copyHandleText(`@${handle}`);
  }

  if (runtimeStatus.kind === 'loading') {
    return (
      <div className="ac-overview" data-overview-mode="loading">
        <div className="ac-overview-loading" role="status" aria-busy="true">
          <div className="ac-skeleton-block ac-skeleton-portal-hero" />
          <div className="ac-skeleton-toolbar">
            <div className="ac-skeleton-block ac-skeleton-pills" />
            <div className="ac-skeleton-block ac-skeleton-search" />
          </div>
          <div className="ac-launchpad-grid">
            <div className="ac-skeleton-block ac-skeleton-tile" />
            <div className="ac-skeleton-block ac-skeleton-tile" />
            <div className="ac-skeleton-block ac-skeleton-tile" />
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
      ? new Date(validAfterMs).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US')
      : null;
    const showCategoryBar = availableCategories.length >= 2;
    const showSearchBar = hostedWebApps.length >= 4;
    const showToolbar = showCategoryBar || showSearchBar;
    const isFiltering = activeCategory !== 'all' || searchQuery.trim().length > 0;

    const hostStateLabel = connected
      ? (locale === 'zh' ? '已直连' : 'Connected')
      : presence === 'recently_online'
        ? (locale === 'zh' ? '在线' : 'Online')
        : presence === 'offline'
          ? (locale === 'zh' ? '主电脑离线' : 'PC offline')
          : c('overviewBoundBadge');

    return (
      <div className="ac-overview ac-overview--bound" data-overview-mode="bound">
        <header className="ac-space-header">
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

          <div className="ac-space-status-bar">
            <div className="ac-space-host-card" aria-label={hostStateLabel}>
              <span className="ac-space-host-icon" aria-hidden="true">
                <Monitor size={18} />
              </span>
              <div className="ac-space-host-copy">
                <div className="ac-space-host-inline">
                  <span className="ac-space-host-name">{binding.displayName || c('runtime')}</span>
                  <span className="ac-space-host-state">{hostStateLabel}</span>
                </div>
                {validAfterText ? (
                  <span className="ac-space-activation">
                    {c('runtimeActivationTime')}{' '}
                    <time dateTime={binding.validAfter}>{validAfterText}</time>
                  </span>
                ) : (
                  <span className="ac-space-host-note">{c('overviewHostShortNote')}</span>
                )}
              </div>
              <Link to="/account/runtime" className="ac-space-inline-link">
                <span>{c('overviewManageHost')}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>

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

        <section className="ac-launchpad" aria-labelledby="ac-webapps-title">
          <div className="ac-launchpad-bar">
            <div className="ac-launchpad-title-group">
              <div className="ac-launchpad-title-row">
                <h2 id="ac-webapps-title">
                  {hostedWebApps.length > 0 ? c('overviewWebAppsTitle') : c('overviewNoWebAppsTitle')}
                </h2>
                {hostedWebApps.length > 0 ? (
                  <span className="ac-launchpad-count">
                    {isFiltering ? `${filteredApps.length} / ${hostedWebApps.length}` : hostedWebApps.length}
                  </span>
                ) : null}
              </div>
              {hostedWebApps.length > 0 ? (
                <div className="ac-launchpad-notice">
                  <Info size={14} aria-hidden="true" />
                  <p className="ac-launchpad-note">{c('overviewWebAppsNote')}</p>
                </div>
              ) : null}
            </div>

            <div className="ac-launchpad-controls">
              <Link className="ac-launchpad-explore" to={homeHref}>
                <Compass size={14} aria-hidden="true" />
                <span>{c('overviewExploreHome')}</span>
              </Link>
              <Link className="ac-launchpad-explore" to={appsHref}>
                <span>{c('overviewExploreApps')}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          </div>

          {hostedWebApps.length > 0 ? (
            <>
              {showToolbar ? (
                <div className="ac-launchpad-toolbar">
                  {showCategoryBar ? (
                    <div
                      className="ac-category-pills"
                      role="group"
                      aria-label={c('overviewWebAppsTitle')}
                    >
                      <button
                        type="button"
                        className={`ac-category-pill${activeCategory === 'all' ? ' is-active' : ''}`}
                        aria-pressed={activeCategory === 'all'}
                        onClick={() => setSelectedCategory('all')}
                      >
                        <span>{c('overviewCategoryAll')}</span>
                        <span className="ac-category-count">{hostedWebApps.length}</span>
                      </button>
                      {availableCategories.map(([cat, representative]) => {
                        const count = hostedWebApps.filter((item) => item.category === cat).length;
                        const active = activeCategory === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            className={`ac-category-pill${active ? ' is-active' : ''}`}
                            aria-pressed={active}
                            onClick={() => setSelectedCategory(cat)}
                          >
                            <span>{categoryLabel(representative, locale)}</span>
                            <span className="ac-category-count">{count}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {showSearchBar ? (
                    <div className="ac-launchpad-search">
                      <Search size={15} aria-hidden="true" className="ac-launchpad-search-icon" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' && searchQuery) {
                            event.preventDefault();
                            setSearchQuery('');
                          }
                        }}
                        placeholder={c('overviewSearchAppsPlaceholder')}
                        aria-label={c('overviewSearchAppsPlaceholder')}
                      />
                      {searchQuery ? (
                        <button
                          type="button"
                          className="ac-launchpad-search-clear"
                          aria-label={locale === 'zh' ? '清空搜索' : 'Clear search'}
                          onClick={() => setSearchQuery('')}
                        >
                          <X size={14} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {filteredApps.length > 0 ? (
                <div className="ac-launchpad-grid">
                  {filteredApps.map((app) => {
                    const badge = resolveAppSceneBadge(app, locale);
                    const icon = app.icons?.[locale] ?? app.iconUrl;
                    const name = storefrontText(app.names, locale, app.defaultLocale) || app.displayName;
                    const matchedSource = app.web.client_id
                      ? access?.sources.find((item) => item.clientId === app.web.client_id)
                      : undefined;
                    const isPaused = matchedSource?.state === RemoteSourceAccessState.PAUSED;
                    const detailHref = withLocaleQuery(`/account/apps/${app.slug}`, locale);
                    return (
                      <article className="ac-app-tile" key={app.slug}>
                        <div className="ac-app-tile-head">
                          <span className="ac-app-tile-icon-frame">
                            {icon && !failedIcons[icon] ? (
                              <img
                                src={icon}
                                crossOrigin={icon.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
                                alt=""
                                width={48}
                                height={48}
                                className="ac-app-tile-icon"
                                loading="lazy"
                                decoding="async"
                                onError={() => setFailedIcons((prev) => ({ ...prev, [icon]: true }))}
                              />
                            ) : (
                              <span className="ac-app-tile-icon ac-app-tile-icon--fallback" aria-hidden="true">
                                <Blocks size={20} />
                              </span>
                            )}
                          </span>
                          <div className="ac-app-tile-meta">
                            <strong>{name}</strong>
                            {badge ? <span className="ac-app-tile-category">{badge}</span> : null}
                          </div>
                        </div>

                        <p className="ac-app-tile-summary">{app.summary[locale]}</p>

                        <div className="ac-app-tile-actions">
                          {isPaused ? (
                            <Link className="ac-launch-link" to={detailHref}>
                              <span>{locale === 'zh' ? '已暂停接入' : 'Access paused'}</span>
                              <ChevronRight size={14} aria-hidden="true" />
                            </Link>
                          ) : (
                            <a
                              className="ac-launch-link"
                              href={buildAppLaunchUrl(app.web.url, locale)}
                              rel="noreferrer"
                              aria-label={`${c('overviewOpenAppAria')} ${name}`}
                            >
                              <span>{c('overviewOpenInBrowser')}</span>
                              <ArrowUpRight size={14} aria-hidden="true" />
                            </a>
                          )}
                          <Link
                            className="ac-tile-detail-link"
                            to={detailHref}
                          >
                            <span>{c('overviewAppDetails')}</span>
                            <ChevronRight size={13} aria-hidden="true" />
                          </Link>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="ac-launchpad-empty">
                  <span className="ac-launchpad-empty-icon" aria-hidden="true">
                    <Search size={20} />
                  </span>
                  <strong>{c('overviewSearchNoMatches')}</strong>
                  <p>{c('overviewSearchNoMatchesBody')}</p>
                  <button
                    type="button"
                    className="ac-button ac-button--secondary ac-button--pill ac-button--small"
                    onClick={() => {
                      setSelectedCategory('all');
                      setSearchQuery('');
                    }}
                  >
                    {c('overviewResetFilters')}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="ac-section ac-launchpad-fallback">
              <p>{c('overviewNoWebAppsBody')}</p>
              <div className="ac-actions ac-webapps-fallback-actions">
                <Link className="ac-button ac-button--secondary ac-button--pill ac-button--small" to={appsHref}>
                  <Blocks size={15} aria-hidden="true" />
                  <span>{c('overviewExploreApps')}</span>
                </Link>
                <Link className="ac-button ac-button--secondary ac-button--pill ac-button--small" to={homeHref}>
                  <Compass size={15} aria-hidden="true" />
                  <span>{c('overviewExploreHome')}</span>
                </Link>
              </div>
            </div>
          )}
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

      <section className="ac-welcome-stage" aria-labelledby="ac-onboarding-title">
        <div className="ac-welcome-copy">
          <div className="ac-welcome-identity-bar">
            <div className="ac-welcome-identity-person">
              <AccountAvatar user={user} size="normal" />
              <div className="ac-welcome-identity-meta">
                <span className="ac-welcome-ready-tag">
                  <span className="ac-welcome-ready-dot" aria-hidden="true" />
                  <span>{c('overviewReadyBadge')}</span>
                </span>
                <div className="ac-welcome-handle-row">
                  {handle ? (
                    <>
                      <button
                        type="button"
                        className="ac-welcome-handle-chip"
                        onClick={() => void copyUsername()}
                        aria-label={`${c('copy')} @${handle}`}
                      >
                        <span>@{handle}</span>
                        {copiedHandle ? (
                          <Check size={13} aria-hidden="true" />
                        ) : (
                          <Copy size={13} aria-hidden="true" />
                        )}
                      </button>
                      <span className="sr-only" role="status" aria-live="polite">
                        {copiedHandle ? c('copied') : copyHandleFailed ? c('copyFailed') : ''}
                      </span>
                    </>
                  ) : (
                    <span className="ac-welcome-handle-plain">{displayName}</span>
                  )}
                </div>
              </div>
            </div>

            <Link className="ac-welcome-profile-link" to="/account/profile">
              <Pencil size={13} aria-hidden="true" />
              <span>{c('overviewProfileQuickAction')}</span>
            </Link>
          </div>
          {copyHandleFailed ? (
            <p className="ac-feedback ac-feedback--error" role="alert">
              {c('copyFailed')}
            </p>
          ) : null}

          <div className="ac-hero-header">
            <h1 id="ac-onboarding-title" tabIndex={-1}>
              {c('overviewHeroTitle')}
              {locale === 'en' ? ' ' : ''}
              {displayName}
            </h1>
            <p className="ac-hero-lead">{c('overviewHeroLead')}</p>
          </div>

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

          <div className="ac-welcome-footnote">
            <span>{c('overviewAlreadyInstalled')}</span>
            <Link className="ac-text-link" to="/account/runtime">
              <span>{c('overviewBindLink')}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </div>

        <OnboardingVoicePreview locale={locale} />
      </section>

      <section className="ac-preview-shelf" aria-labelledby="ac-apps-shelf-title">
        <header className="ac-shelf-header">
          <div className="ac-shelf-title-group">
            <h2 id="ac-apps-shelf-title">{c('overviewAppsShelfTitle')}</h2>
            <p>{c('overviewAppsShelfSubtitle')}</p>
          </div>
          <Link className="ac-shelf-more-link" to={appsHref}>
            <Blocks size={15} aria-hidden="true" />
            <span>{c('overviewAppsShelfMore')}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </header>

        <div className="ac-preview-grid">
          {featuredApps.map((app) => (
            <Link
              key={app.id}
              to={withLocaleQuery(`/account/apps/${editorialSlugs[app.id]}`, locale)}
              className="ac-preview-card"
            >
              <div className="ac-preview-thumb">
                <img
                  src={app.previewImageSrc}
                  alt=""
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <div className="ac-preview-body">
                <div className="ac-preview-app-head">
                  <img
                    src={app.iconSrc}
                    alt=""
                    width={34}
                    height={34}
                    className="ac-preview-app-icon"
                    loading="lazy"
                    decoding="async"
                  />
                  <div className="ac-preview-app-title">
                    <strong>{app.name}</strong>
                    <span>{app.categoryTag}</span>
                  </div>
                </div>
                <p className="ac-preview-summary">{app.summary}</p>
                <div className="ac-preview-foot">
                  <span>{c('overviewAppDetails')}</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </div>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <section className="ac-journey-strip" aria-labelledby="ac-journey-title">
        <h2 id="ac-journey-title" className="ac-journey-heading">
          {c('overviewJourneyTitle')}
        </h2>
        <ol className="ac-journey-cards">
          <li className="ac-journey-item">
            <span className="ac-journey-num" aria-hidden="true">01</span>
            <div>
              <strong>{c('overviewJourneyStep1Title')}</strong>
              <p>{c('overviewJourneyStep1Body')}</p>
            </div>
          </li>
          <li className="ac-journey-item">
            <span className="ac-journey-num" aria-hidden="true">02</span>
            <div>
              <strong>{c('overviewJourneyStep2Title')}</strong>
              <p>{c('overviewJourneyStep2Body')}</p>
            </div>
          </li>
          <li className="ac-journey-item">
            <span className="ac-journey-num" aria-hidden="true">03</span>
            <div>
              <strong>{c('overviewJourneyStep3Title')}</strong>
              <p>{c('overviewJourneyStep3Body')}</p>
            </div>
          </li>
        </ol>
      </section>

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
          <Link to={homeHref} className="ac-quiet-footer-link">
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
  const [platform, setPlatform] = useState<DetectedPlatform>(null);
  const [hostedWebApps, setHostedWebApps] = useState<HostedWebAppEntry[]>([]);

  useEffect(() => {
    setPlatform(detectVisitorPlatform());
  }, []);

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
    if (runtimeStatus.kind !== 'bound') {
      setHostedWebApps([]);
      return;
    }
    const abort = new AbortController();
    void loadHostedWebApps(abort.signal).then((apps) => {
      if (!abort.signal.aborted) setHostedWebApps(apps);
    }).catch(() => {
      if (!abort.signal.aborted) setHostedWebApps([]);
    });
    return () => abort.abort();
  }, [runtimeStatus.kind]);

  return (
    <AccountOverviewView
      user={user}
      runtimeStatus={runtimeStatus}
      onRetryRuntime={() => void manager.refreshPrimary().catch(() => undefined)}
      hostedWebApps={hostedWebApps}
      pendingReceivedCount={pendingReceivedCount}
      presence={manager.presence}
      connected={manager.connected}
      access={manager.access}
      platform={platform}
      locale={locale}
    />
  );
}
