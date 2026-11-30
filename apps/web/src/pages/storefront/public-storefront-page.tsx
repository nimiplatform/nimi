import { useState } from 'react';
import { useNavigate, useInRouterContext, useLocation } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import {
  StorefrontCatalog,
  StorefrontDetailPage,
  StorefrontDetailView,
} from '@nimiplatform/kit/features/storefront';
import {
  storefrontFiltersSchema,
  storefrontText,
  type StorefrontCard,
  type StorefrontDetail,
  type StorefrontFilters,
  type StorefrontHome,
} from '@nimiplatform/kit/core/storefront';
import '@nimiplatform/kit/features/storefront/styles.css';
import { withLocaleQuery } from '../../landing/config/landing-links.js';
import type { LandingLocale } from '../../landing/i18n/locale.js';
import { PublicSiteLink, PublicSiteShell, usePublicDocumentMetadata } from '../public-site-shell.js';
import { InertMarkdownBlocks } from '../hosted-directory.js';
import { publicStorefrontDirectory as api } from './web-storefront-api.js';
import './storefront.css';

type Props = {
  slug?: string;
  locale: LandingLocale;
  onLocaleChange: (l: LandingLocale) => void;
  initialHome?: StorefrontHome;
};
const href = (slug: string, locale: LandingLocale) =>
  withLocaleQuery('/apps/' + encodeURIComponent(slug), locale);
function WebProduct({
  p,
  locale,
  onBack,
}: {
  p: StorefrontDetail;
  locale: LandingLocale;
  onBack: () => void;
}) {
  const zh = locale === 'zh',
    name = storefrontText(p.names, locale, p.default_locale) || p.display_name;
  const [installation, setInstallation] = useState(false);
  usePublicDocumentMetadata(
    name + ' | Nimi',
    storefrontText(p.summaries, locale, p.default_locale),
    '/apps/' + p.slug,
    locale,
  );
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
              <ArrowUpRight size={16} />
            </a>
          )}
          {p.distribution_modes.includes('bundled') && (
            <PublicSiteLink className="sf-action sf-primary" to={withLocaleQuery('/download', locale)}>
              {zh ? '下载 Nimi Home（含织羽）' : 'Download Nimi Home with Zhiyu'}
            </PublicSiteLink>
          )}
          {p.pc_targets.length > 0 && (
            <button
              className={'sf-action ' + (p.web ? 'sf-secondary' : 'sf-primary')}
              type="button"
              aria-expanded={installation}
              onClick={() => setInstallation(!installation)}
            >
              {zh ? '查看桌面安装方式' : 'Desktop installation'}
            </button>
          )}
        </>
      }
      requirements={
        <>
          {p.web && (
            <p>
              {zh ? '网页版' : 'Web'} v{p.web.version} ·{' '}
              {zh
                ? '使用 AI 能力需主电脑在线并可直连，首次接入需在 Nimi Home 确认。'
                : 'AI features require your main PC to be online and reachable. Confirm first access in Nimi Home.'}
            </p>
          )}
          {installation && (
            <p>
              {zh
                ? '打开 Nimi Home，在应用商店搜索此名称，然后选择安装。'
                : 'In Nimi Home, search the App Store for this name and select Install.'}{' '}
              <PublicSiteLink to={withLocaleQuery('/download', locale)}>
                {zh ? '下载 Nimi Home' : 'Get Nimi Home'}
              </PublicSiteLink>
            </p>
          )}
        </>
      }
      renderIntroduction={(content) => <InertMarkdownBlocks content={content} />}
    />
  );
}
function Page({
  slug,
  locale,
  onLocaleChange,
  go,
  back,
  initialHome,
}: Props & { go: (path: string) => void; back: () => void }) {
  const zh = locale === 'zh';
  const [filters, setFilters] = useState<StorefrontFilters>(() => {
    const p = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
    const input = Object.fromEntries([...p].filter(([key]) => Object.hasOwn(storefrontFiltersSchema.shape, key))),
      res = storefrontFiltersSchema.safeParse(input);
    return res.success ? res.data : {};
  });
  usePublicDocumentMetadata(
    zh ? '应用商店 | Nimi' : 'App Store | Nimi',
    zh
      ? '发现 Nimi 的游戏、伙伴、创作与生活应用。'
      : 'Discover games, companions, creative tools and everyday apps for Nimi.',
    slug ? '/apps/' + slug : '/apps',
    locale,
  );
  const update = (next: StorefrontFilters) => {
    setFilters(next);
    const u = new URL(window.location.href);
    for (const k of ['q', 'genre', 'tag', 'carrier', 'os', 'origin', 'sort', 'after', 'limit'])
      u.searchParams.delete(k);
    for (const [key, v] of Object.entries(next)) if (v !== undefined) u.searchParams.set(key, String(v));
    window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
  };
  const open = (p: StorefrontCard) => go(href(p.slug, locale));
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
          onBack={back}
          render={(p) => <WebProduct p={p} locale={locale} onBack={back} />}
        />
      ) : (
        <StorefrontCatalog
          api={api}
          language={locale}
          filters={filters}
          initialHome={initialHome}
          onFilters={update}
          nav={{ onOpen: open, hrefFor: (p) => href(p.slug, locale) }}
        />
      )}
    </PublicSiteShell>
  );
}
function RouterPage(props: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <Page
      {...props}
      go={(path) => void navigate(path, { state: { fromStore: true } })}
      back={() =>
        location.state?.fromStore ? void navigate(-1) : void navigate(withLocaleQuery('/apps', props.locale))
      }
    />
  );
}
export function PublicStorefrontPage(props: Props) {
  return useInRouterContext() ? (
    <RouterPage {...props} />
  ) : (
    <Page
      {...props}
      go={(path) => window.location.assign(path)}
      back={() => {
        const from = document.referrer ? new URL(document.referrer) : null;
        if (from?.origin === window.location.origin && from.pathname === '/apps') window.history.back();
        else window.location.assign(withLocaleQuery('/apps', props.locale));
      }}
    />
  );
}
