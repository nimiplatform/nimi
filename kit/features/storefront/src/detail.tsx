import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { storefrontLanguage, storefrontText, type StorefrontDetail } from '@nimiplatform/kit/core/storefront';
import {
  AppIcon,
  ExperienceGallery,
  OriginLabel,
  StoreImage,
  appName,
  artworkStyle,
  isChinese,
} from './presentation.js';
import type { StorefrontDirectory } from './catalog.js';
import { StorefrontSafety } from './safety.js';

export function StorefrontDetailView({
  product: p,
  language,
  onBack,
  actions,
  requirements,
  renderIntroduction,
  specifications,
  extraControls,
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
  variant?: 'web' | 'desktop';
  section?: 'overview' | 'specs';
  onSection?: (value: 'overview' | 'specs') => void;
}) {
  const zh = isChinese(language),
    s = p.storefront,
    defaultLocale = s?.default_locale ?? p.default_locale ?? 'en',
    name = appName(p, language);
  const [ownTab, setOwnTab] = useState<'overview' | 'specs'>('overview');
  const tab = section ?? ownTab,
    setTab = onSection ?? setOwnTab;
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
  return (
    <article
      className={'sf sf-detail sf-detail-' + variant}
      style={artworkStyle(p)}
      data-nimi-density="regular"
    >
      <button type="button" className="sf-back" onClick={onBack}>
        <ArrowLeft size={16} />
        {zh ? '返回应用商店' : 'Back to apps'}
      </button>
      <header
        className={'sf-detail-hero' + (p.media?.hero_banner ? ' has-art' : '')}
        data-nimi-density="expressive"
      >
        {p.media?.hero_banner && (
          <div className="sf-hero-art">
            <StoreImage
              slot={p.media.hero_banner}
              language={language}
              defaultLocale={defaultLocale}
              sizes="(max-width: 680px) 100vw, 1360px"
              priority
            />
          </div>
        )}
        <div className="sf-detail-heading">
          <div className="sf-detail-identity">
            <AppIcon product={p} language={language} />
            <div>
              <OriginLabel product={p} language={language} />
              <h1 className={p.media?.logo_mark ? 'sf-sr' : undefined}>{name}</h1>
              {p.media?.logo_mark && (
                <div className="sf-wordmark">
                  <StoreImage
                    slot={p.media.logo_mark}
                    language={language}
                    defaultLocale={defaultLocale}
                    sizes="220px"
                    contain
                    priority
                  />
                </div>
              )}
            </div>
          </div>
          <p className="sf-tagline">
            {storefrontText(p.taglines, language, defaultLocale) ||
              storefrontText(p.summaries, language, defaultLocale)}
          </p>
          {p.blocked ? (
            <p role="status">{zh ? '此应用已暂停分发。' : 'Distribution is suspended.'}</p>
          ) : (
            <div className="sf-actions">{actions}</div>
          )}
        </div>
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
      {tab === 'overview' ? (
        <>
          {s && (
            <ExperienceGallery
              key={p.app_id}
              posters={s.media.showcase}
              language={language}
              defaultLocale={defaultLocale}
              highlights={text?.highlights}
            />
          )}
          {!!text?.highlights.some((h) => !h.showcase_id) && (
            <div className="sf-highlights">
              {text.highlights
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
            <div>
              <dt>{zh ? '维护者' : 'Publisher'}</dt>
              <dd>
                {p.publisher ? storefrontText(p.publisher.display_name, language, 'en') : p.display_name}
              </dd>
            </div>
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
                  <a href={p.upstream.url} target="_blank" rel="noreferrer">
                    {p.upstream.name}
                    <ExternalLink size={13} />
                  </a>
                </dd>
              </div>
            )}
            <div>
              <dt>{zh ? '源代码' : 'Source'}</dt>
              <dd>
                <a href={p.repository} target="_blank" rel="noreferrer">
                  {p.repository.replace('https://github.com/', '')}
                  <ExternalLink size={13} />
                </a>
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
                <dd>{p.technical.app_access.join(' · ')}</dd>
              </div>
            )}
            {!!p.capabilities.length && (
              <div>
                <dt>{zh ? '所用能力' : 'Capabilities'}</dt>
                <dd>{p.capabilities.join(' · ')}</dd>
              </div>
            )}
            <div>
              <dt>{zh ? '安全声明' : 'Safety declaration'}</dt>
              <dd>
                {p.safety_summary?.declared
                  ? zh
                    ? '发布者已为此桌面版本提供声明。'
                    : 'The publisher supplied a declaration for this desktop version.'
                  : zh
                    ? '当前入口未提供版本安全声明。'
                    : 'No version-specific declaration is available for this entry.'}
              </dd>
            </div>
          </dl>
          {specifications}
          {p.technical?.safety_profile && (
            <StorefrontSafety
              profile={p.technical.safety_profile}
              language={language}
              version={p.technical.version}
            />
          )}
          {p.technical?.release_notes_markdown && (
            <details>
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
  const [data, setData] = useState<StorefrontDetail | null>(null),
    [error, setError] = useState(''),
    [attempt, setAttempt] = useState(0);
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
        <ArrowLeft size={16} />
        {zh ? '返回商店' : 'Back to apps'}
      </button>
    </section>
  );
}
