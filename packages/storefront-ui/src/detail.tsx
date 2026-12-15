import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ExternalLink, Images } from 'lucide-react';
import { storefrontLanguage, storefrontText, type StorefrontDetail } from './core.js';
import {
  AppIcon,
  ExperienceGallery,
  OriginLabel,
  StorefrontOverview,
  StorefrontTags,
  storefrontGenre,
  StoreImage,
  appName,
  artworkStyle,
  deriveCarrierBadges,
  isChinese,
} from './presentation.js';
import type { StorefrontDirectory } from './catalog.js';
import { StorefrontSafety } from './safety.js';
import { formatAccessLabel, formatCapabilityLabel } from './spec-labels.js';

function ExternalHref({
  url,
  label,
  onOpenExternal,
}: {
  url: string;
  label: string;
  onOpenExternal?: (url: string) => void;
}) {
  if (onOpenExternal) {
    return (
      <a
        href={url}
        rel="noreferrer"
        onClick={(e) => {
          e.preventDefault();
          onOpenExternal(url);
        }}
      >
        {label}
        <ExternalLink size={13} aria-hidden="true" />
      </a>
    );
  }
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {label}
      <ExternalLink size={13} aria-hidden="true" />
    </a>
  );
}

export function StorefrontDetailView({
  product: p,
  language,
  onBack,
  actions,
  requirements,
  renderIntroduction,
  specifications,
  extraControls,
  onOpenExternal,
  collapsibleGallery = false,
  variant = 'desktop',
  section,
  onSection,
}: {
  product: StorefrontDetail;
  language: string;
  onBack: () => void;
  actions?: ReactNode;
  requirements?: ReactNode;
  renderIntroduction?: (markdown: string) => ReactNode;
  specifications?: ReactNode;
  extraControls?: ReactNode;
  onOpenExternal?: (url: string) => void;
  collapsibleGallery?: boolean;
  variant?: 'web' | 'desktop';
  section?: 'overview' | 'specs';
  onSection?: (value: 'overview' | 'specs') => void;
}) {
  const zh = isChinese(language);
  const s = p.storefront;
  const defaultLocale = s?.default_locale ?? p.default_locale ?? 'en';
  const name = appName(p, language);
  const [ownTab, setOwnTab] = useState<'overview' | 'specs'>('overview');
  const [galleryExpanded, setGalleryExpanded] = useState(!collapsibleGallery);
  const [galleryIndex, setGalleryIndex] = useState(0);
  const tab = section ?? ownTab;
  const setTab = onSection ?? setOwnTab;

  useEffect(() => {
    setGalleryExpanded(!collapsibleGallery);
    setGalleryIndex(0);
  }, [collapsibleGallery, p.app_id]);

  const text = s ? storefrontLanguage(s.locales, language, defaultLocale) : undefined;
  const local = p.technical?.localization;
  const intro =
    text?.introduction_markdown ??
    (local
      ? storefrontLanguage(local.locales, language, local.default_locale)?.introduction_markdown
      : undefined) ??
    p.technical?.readme_markdown;
  const readme = (md: string) =>
    renderIntroduction ? renderIntroduction(md) : <p className="sf-plain-text">{md}</p>;

  const heroArt = p.media?.hero_banner ?? p.media?.capsule_wide;
  const tagline = storefrontText(p.taglines, language, defaultLocale);
  const summary = storefrontText(p.summaries, language, defaultLocale);
  const badges = deriveCarrierBadges(p, language);
  const genre = p.primary_genre && storefrontGenre(p.primary_genre, language);
  const updated = p.updated_at && new Date(p.updated_at);
  const artwork = heroArt && (
    <StoreImage
      slot={heroArt}
      language={language}
      defaultLocale={defaultLocale}
      sizes="(max-width: 720px) 100vw, 450px"
      priority
      contain
    />
  );
  const facts = (
    <>
      {tagline && tagline !== summary && <p className="sf-tagline">{tagline}</p>}
      <dl className="sf-facts">
        {genre && <div><dt>{zh ? '应用分类' : 'Category'}</dt><dd>{genre}</dd></div>}
        {!p.blocked && !!badges.length && (
          <div>
            <dt>{zh ? '支持平台' : 'Platforms'}</dt>
            <dd>{badges.map(badge => <span key={badge.id}>{badge.label}</span>)}</dd>
          </div>
        )}
        {updated && Number.isFinite(updated.getTime()) && (
          <div>
            <dt>{zh ? '最近更新' : 'Updated'}</dt>
            <dd>{updated.toLocaleDateString(zh ? 'zh-CN' : 'en', { dateStyle: 'long' })}</dd>
          </div>
        )}
      </dl>
      <StorefrontTags ids={p.tag_ids} language={language} />
    </>
  );
  const safetyVersion = p.technical?.version ?? p.web?.version;
  const safetyProfile = p.technical ? p.technical.safety_profile : p.web?.safety_profile;
  const declared = Boolean(safetyVersion && p.safety_summary?.version === safetyVersion && p.safety_summary.declared);
  const highlights = text?.highlights ?? [];

  return (
    <article
      className={'sf sf-detail sf-detail-' + variant}
      style={artworkStyle(p)}
      data-nimi-density="regular"
    >
      <button type="button" className="sf-back" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" />
        {zh ? '返回应用' : 'Back to apps'}
      </button>
      <header className="sf-detail-head">
        <div className="sf-detail-identity">
          <AppIcon product={p} language={language} />
          <div>
            <h1>{name}</h1>
            <OriginLabel product={p} language={language} />
            {summary && <p>{summary}</p>}
          </div>
        </div>
        {p.blocked ? (
          <p role="status">{zh ? '此应用已暂停分发。' : 'Distribution is suspended.'}</p>
        ) : actions && <div className="sf-actions">{actions}</div>}
      </header>
      {!p.blocked && requirements && <div className="sf-prerequisites">{requirements}</div>}
      <nav className="sf-detail-nav" aria-label={zh ? '应用详情栏目' : 'App sections'}>
        <button
          type="button"
          aria-current={tab === 'overview' ? 'page' : undefined}
          onClick={() => setTab('overview')}
        >
          {zh ? '概览' : 'Overview'}
        </button>
        <button
          type="button"
          aria-current={tab === 'specs' ? 'page' : undefined}
          onClick={() => setTab('specs')}
        >
          {zh ? '规格与安全' : 'Specifications & safety'}
        </button>
        {extraControls}
      </nav>
      {tab === 'overview' && s && collapsibleGallery && (
        <div className={galleryExpanded ? 'sf-gallery-collapse-row' : 'sf-gallery-collapsed'}>
          <button
            type="button"
            className="sf-inline"
            aria-expanded={galleryExpanded}
            onClick={() => setGalleryExpanded(!galleryExpanded)}
          >
            <Images size={16} aria-hidden="true" />
            {galleryExpanded
              ? (zh ? '收起体验展示' : 'Hide experience gallery')
              : (zh ? `查看体验展示 (${s.media.showcase.length})` : `Show experience gallery (${s.media.showcase.length})`)}
          </button>
        </div>
      )}
      {tab === 'overview' ? (
        <>
          {s && galleryExpanded ? (
            <ExperienceGallery
              key={p.app_id}
              selection={[galleryIndex, setGalleryIndex]}
              posters={s.media.showcase}
              language={language}
              defaultLocale={defaultLocale}
              highlights={highlights}
              artwork={artwork}
            >
              {facts}
            </ExperienceGallery>
          ) : (
            <StorefrontOverview artwork={artwork}>{facts}</StorefrontOverview>
          )}
          {!!highlights.some((h) => !h.showcase_id) && (
            <div className="sf-highlights">
              {highlights
                .filter((h) => !h.showcase_id)
                .map((h) => (
                  <section key={h.id}>
                    <h3>{h.title}</h3>
                    <p>{h.description}</p>
                  </section>
                ))}
            </div>
          )}
          {intro && <section className="sf-introduction">{readme(intro)}</section>}
          {p.detail_status === 'pending' && (
            <p role="status" className="sf-status">
              {zh ? '此版本的详细资料正在同步。' : 'Version information is being synchronized.'}
            </p>
          )}
        </>
      ) : (
        <section className="sf-specs">
          <dl>
            {p.publisher && (
              <div>
                <dt>{zh ? '维护者' : 'Publisher'}</dt>
                <dd>{storefrontText(p.publisher.display_name, language, 'en')}</dd>
              </div>
            )}
            <div>
              <dt>{zh ? '来源' : 'Origin'}</dt>
              <dd>
                <OriginLabel product={p} language={language} />
              </dd>
            </div>
            {p.bundled_target && (
              <div>
                <dt>{zh ? '预装' : 'Included with'}</dt>
                <dd>Nimi Home ≥ {p.bundled_target.min_host_version}</dd>
              </div>
            )}
            {Object.entries(p.pc_target_releases).map(([key, release]) => (
              <div key={key}>
                <dt>{targetName(key, zh)}</dt>
                <dd>
                  v{release.version}
                  {release.size ? ' · ' + (release.size / (1024 * 1024)).toFixed(1) + ' MiB' : ''}
                </dd>
              </div>
            ))}
            {p.web && (
              <div>
                <dt>{zh ? '网页版' : 'Web'}</dt>
                <dd>v{p.web.version}</dd>
              </div>
            )}
            <div>
              <dt>{zh ? '许可证' : 'License'}</dt>
              <dd>{p.license}</dd>
            </div>
            {p.upstream && (
              <div>
                <dt>{zh ? '上游项目' : 'Upstream project'}</dt>
                <dd>
                  <ExternalHref
                    url={p.upstream.url}
                    label={p.upstream.name}
                    onOpenExternal={onOpenExternal}
                  />
                </dd>
              </div>
            )}
            <div>
              <dt>{zh ? '源代码' : 'Source'}</dt>
              <dd>
                <ExternalHref
                  url={p.repository}
                  label={p.repository.replace('https://github.com/', '')}
                  onOpenExternal={onOpenExternal}
                />
              </dd>
            </div>
            {p.technical?.storage_policy && (
              <div>
                <dt>{zh ? '存储方式' : 'Storage'}</dt>
                <dd>
                  {p.technical.storage_policy.kind === 'nimi-mediated-default'
                    ? zh
                      ? '由 Nimi 管理'
                      : 'Managed by Nimi'
                    : zh
                      ? '由应用管理本机数据'
                      : 'App-managed local data'}
                </dd>
              </div>
            )}
            {!!p.technical?.app_access?.length && (
              <div>
                <dt>{zh ? '此版本声明的权限' : 'Declared access'}</dt>
                <dd>{p.technical.app_access.map((id) => formatAccessLabel(id, zh)).join(' · ')}</dd>
              </div>
            )}
            {!!p.capabilities.length && (
              <div>
                <dt>{zh ? '所用能力' : 'Capabilities'}</dt>
                <dd>{p.capabilities.map((id) => formatCapabilityLabel(id, zh)).join(' · ')}</dd>
              </div>
            )}
            <div>
              <dt>{zh ? '安全声明' : 'Safety declaration'}</dt>
              <dd>
                {declared
                  ? zh
                    ? `发布者已为${p.technical ? '桌面版' : '网页版'} v${safetyVersion} 提供声明。`
                    : `The publisher supplied a declaration for ${p.technical ? 'Desktop' : 'Web'} v${safetyVersion}.`
                  : zh
                    ? '当前入口未提供版本安全声明。'
                    : 'No version-specific declaration is available for this entry.'}
              </dd>
            </div>
          </dl>
          {specifications}
          {declared && safetyProfile && safetyVersion && (
            <StorefrontSafety
              profile={safetyProfile}
              language={language}
              version={safetyVersion}
            />
          )}
          {p.technical?.release_notes_markdown && (
            <details className="sf-disclosure">
              <summary>{zh ? '查看版本说明' : 'Release notes'}</summary>
              {readme(p.technical.release_notes_markdown)}
            </details>
          )}
        </section>
      )}
    </article>
  );
}

function targetName(id: string, zh: boolean) {
  return (
    (
      {
        'desktop-universal': zh ? 'macOS 与 Windows' : 'macOS & Windows',
        'macos-aarch64': 'macOS arm64',
        'windows-x86_64': 'Windows x64',
      } as Record<string, string>
    )[id] ?? id
  );
}

export function StorefrontDetailPage({
  api,
  slug,
  language,
  onBack,
  render,
}: {
  api: StorefrontDirectory;
  slug: string;
  language: string;
  onBack: () => void;
  render: (p: StorefrontDetail) => ReactNode;
}) {
  const [data, setData] = useState<StorefrontDetail | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const stop = new AbortController();
    setData(null);
    setError('');
    api
      .detail(slug, stop.signal)
      .then((p) => {
        if (!stop.signal.aborted) setData(p);
      })
      .catch((e) => {
        if (!stop.signal.aborted) setError(e instanceof Error ? e.message : 'unavailable');
      });
    return () => stop.abort();
  }, [api, slug, attempt]);

  if (data?.slug === slug) return <>{render(data)}</>;
  const zh = isChinese(language);
  return (
    <section className="sf sf-status" aria-busy={!error}>
      <p role="status">
        {error
          ? error.includes('not-found')
            ? zh
              ? '未找到这款应用。'
              : 'App not found.'
            : zh
              ? '暂时无法读取应用详情。'
              : 'App details are unavailable.'
          : zh
            ? '正在读取应用详情…'
            : 'Loading app details…'}
      </p>
      {error && (
        <button type="button" className="sf-action sf-secondary" onClick={() => setAttempt((n) => n + 1)}>
          {zh ? '重试' : 'Try again'}
        </button>
      )}
      <button type="button" className="sf-back" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" />
        {zh ? '返回应用' : 'Back to apps'}
      </button>
    </section>
  );
}
