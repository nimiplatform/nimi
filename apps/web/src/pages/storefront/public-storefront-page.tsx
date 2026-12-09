import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import {
  StorefrontCatalog,
  StorefrontDetailPage,
  StorefrontDetailView,
} from '@nimiplatform/storefront-ui';
import {
  storefrontFiltersSchema,
  storefrontImage,
  storefrontText,
  type StorefrontCard,
  type StorefrontDetail,
  type StorefrontFilters,
  type StorefrontHome,
} from '@nimiplatform/storefront-ui/core';
import { withLocaleQuery } from '../../landing/config/landing-links.js';
import type { LandingLocale } from '../../landing/i18n/locale.js';
import {
  PublicSiteLink,
  PublicSiteShell,
  usePublicDocumentMetadata,
  useResolvedPublicLinks,
} from '../public-site-shell.js';
import { bundledInstallers } from '../download-assets.js';
import { InertMarkdownBlocks } from '../inert-markdown-blocks.js';
import { publicStorefrontDirectory as api } from './web-storefront-api.js';

type Props = {
  slug?: string;
  locale: LandingLocale;
  onLocaleChange: (locale: LandingLocale) => void;
  initialHome?: StorefrontHome;
};

const appHref = (slug: string, locale: LandingLocale) =>
  withLocaleQuery('/apps/' + encodeURIComponent(slug), locale);

export function isAiRuntimeAccessDomain(domain: string): boolean {
  const normalized = domain.trim().toLowerCase();
  return (
    normalized === 'runtime.consume' ||
    normalized.startsWith('runtime.') ||
    normalized.startsWith('ai.') ||
    normalized.startsWith('local.') ||
    normalized.startsWith('model.')
  );
}

export function formatDesktopAvailability(product: StorefrontDetail, locale: LandingLocale): string | null {
  if (product.pc_targets.length === 0) return null;
  const zh = locale === 'zh';
  const hasUniversal = product.pc_targets.includes('desktop-universal');
  const hasMac = hasUniversal || product.pc_targets.includes('macos-aarch64');
  const hasWin = hasUniversal || product.pc_targets.includes('windows-x86_64');
  let osLabel: string;
  if (hasMac && hasWin) {
    osLabel = 'macOS · Windows';
  } else if (hasWin) {
    osLabel = zh ? '仅支持 Windows x64' : 'Windows x64 only';
  } else if (hasMac) {
    osLabel = zh ? '仅支持 macOS arm64' : 'macOS arm64 only';
  } else {
    osLabel = product.pc_targets.join(' · ');
  }
  const version = product.displayed_version ? ` v${product.displayed_version}` : '';
  return `${zh ? '桌面版' : 'Desktop'}${version} · ${osLabel}`;
}

export function resolveStorefrontDetailMetadata(product: StorefrontDetail, locale: LandingLocale) {
  const defaultLocale = product.storefront?.default_locale ?? product.default_locale ?? 'en';
  const name = storefrontText(product.names, locale, defaultLocale) || product.display_name;
  const description = storefrontText(product.summaries, locale, defaultLocale);
  const ogSlot = product.media?.capsule_wide ?? product.media?.hero_banner;
  const ogImage = ogSlot ? storefrontImage(ogSlot, locale).url : undefined;
  return {
    title: `${name} | Nimi`,
    description,
    path: `/apps/${product.slug}`,
    ogImage,
  };
}

export function BundledInstallActions({ product, locale, downloadPage }: {
  product: StorefrontDetail;
  locale: LandingLocale;
  downloadPage: '/download' | '/account/download';
}) {
  if (!product.bundled_target || !product.distribution_modes.includes('bundled')) return null;
  if (!product.storefront || product.blocked || !['published', 'storefront_only'].includes(product.detail_status)) {
    return <p>{locale === 'zh' ? '此应用尚未发布商店介绍。' : 'This App has no published storefront yet.'}</p>;
  }
  const name = storefrontText(product.names, locale, product.default_locale) || product.display_name;
  const minimum = product.bundled_target.min_host_version;
  const assets = bundledInstallers(product.app_id, minimum);
  if (!assets.length) {
    return (
      <p>{locale === 'zh'
        ? `暂时没有包含${name}的安装包。所需 Nimi Home 版本为 ${minimum} 或更高。`
        : `No published installer includes ${name} for Nimi Home ${minimum} or later.`}</p>
    );
  }
  return assets.map((asset) => {
    const mac = asset.target === 'macos-arm64';
    const target = mac ? 'macOS · Apple Silicon' : 'Windows · x64';
    return (
      <PublicSiteLink
        key={asset.target}
        className={'sf-action ' + (product.web ? 'sf-secondary' : 'sf-primary')}
        to={withLocaleQuery(downloadPage, locale) + '#installer-' + (mac ? 'macos' : 'windows')}
      >
        {locale === 'zh'
          ? `下载 Nimi（${target}，含${name}）`
          : `Download Nimi for ${target} (includes ${name})`}
      </PublicSiteLink>
    );
  });
}

export function WebStorefrontDetail({
  product: p,
  locale,
  onBack,
  fromSlug,
}: {
  product: StorefrontDetail;
  locale: LandingLocale;
  onBack: () => void;
  fromSlug?: string | null;
}) {
  const zh = locale === 'zh';
  const [installation, setInstallation] = useState(false);
  const metadata = resolveStorefrontDetailMetadata(p, locale);

  usePublicDocumentMetadata(metadata.title, metadata.description, metadata.path, locale, {
    ogImage: metadata.ogImage,
  });

  const desktopAvailability = formatDesktopAvailability(p, locale);
  const webUsesRuntime =
    p.capabilities.length > 0 ||
    Boolean(p.technical?.capability_contract_refs?.length) ||
    Boolean(p.technical?.app_access?.some(isAiRuntimeAccessDomain));
  const isBundled = p.distribution_modes.includes('bundled');
  const showHomeStatusBridge = Boolean(p.web && fromSlug && fromSlug === p.slug);

  return (
    <StorefrontDetailView
      key={p.app_id}
      product={p}
      language={locale}
      variant="web"
      onBack={onBack}
      actions={
        <>
          {p.web && (
            <a className="sf-action sf-primary" href={p.web.url}>
              {zh ? '在浏览器打开' : 'Open in browser'}
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          )}
          {showHomeStatusBridge && (
            <PublicSiteLink
              className="sf-action sf-secondary"
              to={withLocaleQuery(`/account/apps/${encodeURIComponent(p.slug)}`, locale)}
            >
              {zh ? '在 Nimi Home 查看接入状态' : 'Check access in Nimi Home'}
              <ArrowRight size={15} aria-hidden="true" />
            </PublicSiteLink>
          )}
          <BundledInstallActions product={p} locale={locale} downloadPage="/download" />
          {p.pc_targets.length > 0 && (
            <button
              className={'sf-action ' + (p.web || isBundled ? 'sf-secondary' : 'sf-primary')}
              type="button"
              aria-expanded={installation}
              onClick={() => setInstallation((open) => !open)}
            >
              {zh ? '查看桌面安装方式' : 'Desktop installation'}
            </button>
          )}
        </>
      }
      requirements={
        <>
          {desktopAvailability && <p>{desktopAvailability}</p>}
          {p.web && (
            <p>
              {zh ? '网页版' : 'Web'} v{p.web.version} ·{' '}
              {webUsesRuntime
                ? zh
                  ? '使用 AI 与 Runtime 能力需主电脑在线并可直连，首次接入需在 Nimi Home 确认。'
                  : 'AI and Runtime features require your primary PC to be online and reachable. Confirm first access in Nimi Home.'
                : zh
                  ? '可直接在浏览器打开；如需接入本机 Nimi Runtime，首次接入需在 Nimi Home 确认。'
                  : 'Opens directly in your browser; if connecting to your local Nimi Runtime, confirm first access in Nimi Home.'}
            </p>
          )}
          {installation && (
            <p>
              {zh
                ? '打开 Nimi Home，在「应用」中搜索此名称，然后选择安装。'
                : 'Open Nimi Home, search Apps for this name, and select Install.'}{' '}
              <PublicSiteLink to={withLocaleQuery('/download', locale)}>
                {zh ? '下载 Nimi' : 'Download Nimi'}
              </PublicSiteLink>
            </p>
          )}
        </>
      }
      renderIntroduction={(content) => <InertMarkdownBlocks content={content} />}
    />
  );
}

export function PublicStorefrontPage({ slug, locale, onLocaleChange, initialHome }: Props) {
  const zh = locale === 'zh';
  const navigate = useNavigate();
  const location = useLocation();
  const links = useResolvedPublicLinks(locale);
  const [filters, setFilters] = useState<StorefrontFilters>(() => {
    const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
    const input = Object.fromEntries(
      [...params].filter(([key]) => Object.hasOwn(storefrontFiltersSchema.shape, key)),
    );
    const parsed = storefrontFiltersSchema.safeParse(input);
    return parsed.success ? parsed.data : {};
  });

  // Catalog metadata runs ONLY on /apps (never on /apps/:slug) so child
  // WebStorefrontDetail is the sole metadata writer for detail pages.
  usePublicDocumentMetadata(
    zh ? '探索应用 | Nimi' : 'Explore Apps | Nimi',
    zh
      ? '探索 Nimi 上的 AI 游戏、伙伴、创作工坊与日常应用。'
      : 'Explore AI games, companions, creative studios, and everyday apps on Nimi.',
    '/apps',
    locale,
    { enabled: !slug },
  );

  const updateFilters = (next: StorefrontFilters) => {
    setFilters(next);
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    for (const key of ['q', 'genre', 'tag', 'carrier', 'os', 'origin', 'sort', 'after', 'limit']) {
      url.searchParams.delete(key);
    }
    for (const [key, value] of Object.entries(next)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  };

  const openProduct = (product: StorefrontCard) => {
    void navigate(appHref(product.slug, locale), { state: { fromApps: true } });
  };

  const goBack = () => {
    if ((location.state as { fromApps?: boolean } | null)?.fromApps) {
      void navigate(-1);
    } else {
      void navigate(withLocaleQuery('/apps', locale));
    }
  };

  return (
    <PublicSiteShell
      activePath="/apps"
      locale={locale}
      onLocaleChange={onLocaleChange}
      shellClassName="public-storefront-shell"
      mainClassName="public-storefront-page"
    >
      {slug ? (
        <StorefrontDetailPage
          key={slug}
          api={api}
          slug={slug}
          language={locale}
          onBack={goBack}
          render={(product) => (
            <WebStorefrontDetail
              product={product}
              locale={locale}
              onBack={goBack}
              fromSlug={new URLSearchParams(location.search).get('from')}
            />
          )}
        />
      ) : (
        <>
          <section id="apps-catalog" aria-label={zh ? '探索应用' : 'Explore Apps'}>
            <StorefrontCatalog
              api={api}
              language={locale}
              filters={filters}
              initialHome={initialHome}
              onFilters={updateFilters}
              nav={{ onOpen: openProduct, hrefFor: (p) => appHref(p.slug, locale) }}
            />
          </section>

          <section id="create-your-own" className="sf sf-web-create-band">
            <div>
              <h2>{zh ? '开发 Nimi 应用，或接入开源项目' : 'Build a Nimi app or adapt an open-source project'}</h2>
              <p>
                {zh
                  ? '配好一次 AI 能力与权限，即可把自研应用或开源工具接入 Nimi 目录，同时面向桌面与浏览器用户发布。'
                  : 'Connect your own AI app or adapt an open-source favorite once to share Nimi local and cloud compute across desktop and web.'}
              </p>
            </div>
            <div className="sf-web-create-actions">
              <a
                href={links.createGuideUrl}
                target="_blank"
                rel="noreferrer"
                className="sf-action sf-primary"
              >
                <span>{zh ? '阅读创建指南' : 'Read creation guide'}</span>
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
              <PublicSiteLink
                to={withLocaleQuery('/developers', locale)}
                className="sf-action sf-secondary"
              >
                <span>{zh ? '开发者文档与 SDK' : 'Developer docs & SDK'}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </PublicSiteLink>
            </div>
          </section>
        </>
      )}
    </PublicSiteShell>
  );
}
