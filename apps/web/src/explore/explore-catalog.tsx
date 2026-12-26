import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Globe2, Search, UserRound } from 'lucide-react';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { Button, EmptyState, InlineAlert, SearchField } from '@nimiplatform/kit/ui';
import { asNimiError } from '@nimiplatform/sdk/types';
import type { Realm } from '@nimiplatform/sdk/realm';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';
import { accountLoginUrl } from '../auth/account-center-model.js';
import { AccountHeading } from '../auth/account-center-layout.js';
import {
  characterPath,
  loadCatalog,
  resolveExploreTab,
  worldPath,
  type CatalogEntry,
  type CatalogPage,
  type ExploreLocale,
  type ExploreTab,
} from './explore-data.js';

export function catalogCard(entry: CatalogEntry) {
  if (entry.type === 'world') {
    const { world } = entry;
    const { assets, external } = world.media;
    const cover = assets.hero ?? assets.banner ?? assets.icon;
    return {
      to: worldPath(world.id),
      title: world.name,
      summary: world.summary,
      eyebrow: [world.genre, world.era].filter(Boolean).join(' · '),
      delivery: cover?.delivery,
      url: cover?.externalUrl ?? external.heroUrl ?? external.bannerUrl ?? external.iconUrl,
    };
  }
  const { character } = entry;
  const hasPortrait = Boolean(character.portraitMedia || character.portraitUrl);
  return {
    to: characterPath(character.sourceRef),
    title: character.displayName,
    summary: character.summary,
    eyebrow: character.worldName,
    delivery: hasPortrait ? character.portraitMedia : character.avatarMedia,
    url: hasPortrait ? character.portraitUrl : character.avatarUrl,
  };
}

export function ExploreImage({
  delivery,
  url,
  world = false,
  sizes = 'auto, (max-width: 640px) 50vw, 24vw',
  className = '',
}: {
  delivery?: RealmModel<'MediaDeliveryDto'> | null;
  url?: string | null;
  world?: boolean;
  sizes?: string;
  className?: string;
}) {
  const purposes = world
    ? (['card', 'hero', 'detail'] as const)
    : (['detail', 'hero', 'avatar', 'card'] as const);
  const purpose = purposes.find((p) => delivery?.images.some((set) => set.purpose === p)) ?? purposes[0];
  return (
    <MediaImage
      className={`block h-full w-full object-cover bg-[var(--nimi-surface-sunken)] text-[var(--nimi-text-muted)] ${className}`.trim()}
      alt=""
      delivery={delivery}
      externalUrl={url}
      purpose={purpose}
      sizes={sizes}
      maxPixelWidth={960}
      fallback={
        <span className="flex h-full w-full items-center justify-center bg-[var(--nimi-surface-sunken)] text-[var(--nimi-text-muted)]">
          {world ? <Globe2 size={28} aria-hidden="true" /> : <UserRound size={28} aria-hidden="true" />}
        </span>
      }
    />
  );
}

export function ExploreProblem({
  error,
  locale,
  retry,
}: {
  error: unknown;
  locale: ExploreLocale;
  retry: () => void;
}) {
  const zh = locale === 'zh';
  const status = asNimiError(error).details?.status;
  const text =
    status === 401
      ? zh
        ? '登录已过期，请重新登录查看。'
        : 'Your session expired. Sign in again to continue.'
      : status === 403 || status === 404
        ? zh
          ? '当前账号无法查看此内容，或内容已下架。'
          : 'This content is unavailable or your account cannot view it.'
        : status === 429
          ? zh
            ? '请求较多，请稍后重试。'
            : 'Too many requests. Please try again shortly.'
          : zh
            ? '暂时无法读取探索内容。'
            : 'Explore could not load this content.';

  return (
    <InlineAlert
      tone="danger"
      action={
        status === 401 ? (
          <Link
            className="text-sm font-semibold text-[var(--nimi-action-primary-bg)] underline underline-offset-2"
            to={accountLoginUrl(window.location.pathname, window.location.search)}
          >
            {zh ? '重新登录' : 'Sign in again'}
          </Link>
        ) : (
          <Button type="button" tone="secondary" size="sm" onClick={retry}>
            {zh ? '重试' : 'Try again'}
          </Button>
        )
      }
    >
      {text}
    </InlineAlert>
  );
}

export function exploreCatalogPath(tab: ExploreTab, term: string, locale: ExploreLocale): string {
  const next = new URLSearchParams({ lang: locale, tab });
  if (term.trim()) next.set('q', term.trim());
  return `/account/explore?${next.toString()}`;
}

export function ExploreCatalog({
  realm,
  search,
  locale,
  captureScroll,
}: {
  realm: Realm;
  search: string;
  locale: ExploreLocale;
  captureScroll: () => void;
}) {
  const params = new URLSearchParams(search);
  const q = params.get('q')?.trim() || '';
  const tab = resolveExploreTab(search);
  const zh = locale === 'zh';
  const navigate = useNavigate();
  const [draft, setDraft] = useState(q);
  const [page, setPage] = useState<CatalogPage | null>(null);
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const continuation = useRef<AbortController | null>(null);

  useEffect(() => {
    setDraft(q);
  }, [q, tab]);

  useEffect(() => {
    const controller = new AbortController();
    setPage(null);
    setError(undefined);
    setLoading(true);
    loadCatalog(realm, tab, q, null, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPage(result);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      continuation.current?.abort();
      continuation.current = null;
    };
  }, [realm, tab, q, retry]);

  async function loadMore() {
    if (!page?.nextCursor || continuation.current) return;
    const stop = new AbortController();
    continuation.current = stop;
    setLoading(true);
    setError(undefined);
    try {
      const next = await loadCatalog(realm, tab, q, page.nextCursor, stop.signal);
      if (!stop.signal.aborted) {
        setPage({ ...next, items: [...page.items, ...next.items] });
      }
    } catch (reason) {
      if (!stop.signal.aborted) setError(reason);
    } finally {
      if (continuation.current === stop) {
        continuation.current = null;
        setLoading(false);
      }
    }
  }

  const detailQuery = `?lang=${locale}`;

  return (
    <section className="space-y-5" aria-label={zh ? '探索目录' : 'Explore catalog'}>
      <AccountHeading
        title={zh ? '探索' : 'Explore'}
        description={
          zh
            ? '浏览 Nimi 公开故事世界与角色档案，在网页端发现想要认识的伙伴。'
            : 'Browse public Nimi worlds and character profiles to discover companions.'
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav
          className="inline-flex items-center gap-1 rounded-[var(--nimi-radius-full)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-sunken)] p-1"
          aria-label={zh ? '探索分类' : 'Explore categories'}
        >
          <Link
            aria-current={tab === 'worlds' ? 'page' : undefined}
            to={exploreCatalogPath('worlds', '', locale)}
            className={`inline-flex items-center gap-1.5 rounded-[var(--nimi-radius-full)] px-3.5 py-1.5 text-sm font-semibold transition-colors ${
              tab === 'worlds'
                ? 'bg-[var(--nimi-surface-card)] text-[var(--nimi-text-primary)] shadow-[var(--nimi-elevation-floating)]'
                : 'text-[var(--nimi-text-secondary)] hover:text-[var(--nimi-text-primary)]'
            }`}
          >
            <Globe2 size={15} aria-hidden="true" />
            <span>{zh ? '世界' : 'Worlds'}</span>
          </Link>
          <Link
            aria-current={tab === 'characters' ? 'page' : undefined}
            to={exploreCatalogPath('characters', '', locale)}
            className={`inline-flex items-center gap-1.5 rounded-[var(--nimi-radius-full)] px-3.5 py-1.5 text-sm font-semibold transition-colors ${
              tab === 'characters'
                ? 'bg-[var(--nimi-surface-card)] text-[var(--nimi-text-primary)] shadow-[var(--nimi-elevation-floating)]'
                : 'text-[var(--nimi-text-secondary)] hover:text-[var(--nimi-text-primary)]'
            }`}
          >
            <UserRound size={15} aria-hidden="true" />
            <span>{zh ? '角色' : 'Characters'}</span>
          </Link>
        </nav>

        <form
          role="search"
          className="w-full sm:w-72"
          onSubmit={(event) => {
            event.preventDefault();
            navigate(exploreCatalogPath(tab, draft, locale), { replace: true });
          }}
        >
          <SearchField
            value={draft}
            maxLength={100}
            aria-label={zh ? '搜索探索目录' : 'Search the catalog'}
            placeholder={tab === 'worlds' ? (zh ? '搜索世界…' : 'Search worlds…') : zh ? '搜索角色…' : 'Search characters…'}
            clearLabel={zh ? '清空搜索' : 'Clear search'}
            onChange={(event) => {
              const nextValue = event.target.value;
              setDraft(nextValue);
              if (!nextValue && q) {
                navigate(exploreCatalogPath(tab, '', locale), { replace: true });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && (draft || q)) {
                event.preventDefault();
                setDraft('');
                if (q) navigate(exploreCatalogPath(tab, '', locale), { replace: true });
              }
            }}
            onClear={() => {
              setDraft('');
              if (q) navigate(exploreCatalogPath(tab, '', locale), { replace: true });
            }}
          />
        </form>
      </div>

      {page ? (
        <p className="text-xs text-[var(--nimi-text-muted)]" role="status">
          {zh
            ? tab === 'worlds'
              ? `${page.totalCount} 个公开世界`
              : `${page.totalCount} 位公开角色`
            : `${page.totalCount} public ${tab === 'worlds' ? 'worlds' : 'characters'}`}
        </p>
      ) : null}

      {page && page.items.length === 0 ? (
        <EmptyState
          icon={<Search size={20} aria-hidden="true" />}
          title={zh ? '没有找到匹配的内容' : 'No matching results'}
          description={
            q
              ? zh
                ? '换个关键词试试，或清空当前搜索条件。'
                : 'Try another keyword or clear your search filter.'
              : zh
                ? '当前分类暂未发布公开内容。'
                : 'Nothing is publicly listed in this category yet.'
          }
          action={
            q ? (
              <Button
                type="button"
                tone="secondary"
                size="sm"
                onClick={() => {
                  setDraft('');
                  navigate(exploreCatalogPath(tab, '', locale), { replace: true });
                }}
              >
                {zh ? '清空搜索' : 'Clear search'}
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {loading && !page ? (
        <div
          className={
            tab === 'worlds'
              ? 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'
              : 'grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4'
          }
          role="status"
          aria-busy="true"
        >
          {Array.from({ length: 6 }, (_, index) => (
            <div
              key={index}
              className="overflow-hidden rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)]"
            >
              <div className={tab === 'worlds' ? 'aspect-[16/10] bg-[var(--nimi-surface-sunken)] animate-pulse' : 'aspect-[4/5] bg-[var(--nimi-surface-sunken)] animate-pulse'} />
              <div className="space-y-2 p-3.5">
                <div className="h-3 w-1/3 rounded bg-[var(--nimi-surface-sunken)] animate-pulse" />
                <div className="h-4 w-2/3 rounded bg-[var(--nimi-surface-sunken)] animate-pulse" />
                <div className="h-3 w-full rounded bg-[var(--nimi-surface-sunken)] animate-pulse" />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {page && page.items.length > 0 ? (
        <div
          className={
            tab === 'worlds'
              ? 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'
              : 'grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4'
          }
        >
          {page.items.map((entry) => {
            const card = catalogCard(entry);
            const isWorld = entry.type === 'world';
            return (
              <Link
                key={card.to}
                state={{ fromExplore: true }}
                onClick={captureScroll}
                to={card.to + detailQuery}
                className="group flex flex-col overflow-hidden rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] text-left transition-[border-color,box-shadow,transform] duration-[var(--nimi-motion-fast)] hover:-translate-y-0.5 hover:border-[var(--nimi-border-strong)] hover:shadow-[var(--nimi-elevation-card-hover)] focus-visible:outline-none focus-visible:ring-[length:var(--nimi-focus-ring-width)] focus-visible:ring-[color:var(--nimi-focus-ring-color)]"
              >
                <div
                  className={
                    isWorld
                      ? 'aspect-[16/10] w-full overflow-hidden bg-[var(--nimi-surface-sunken)]'
                      : 'aspect-[4/5] w-full overflow-hidden bg-[var(--nimi-surface-sunken)]'
                  }
                >
                  <ExploreImage
                    world={isWorld}
                    delivery={card.delivery}
                    url={card.url}
                    className="transition-transform duration-300 group-hover:scale-[1.02]"
                  />
                </div>
                <div className="flex flex-1 flex-col gap-1 p-3.5">
                  {card.eyebrow ? (
                    <span className="truncate text-xs font-medium text-[var(--nimi-text-muted)]">
                      {card.eyebrow}
                    </span>
                  ) : null}
                  <h2 className="truncate text-[15px] font-semibold text-[var(--nimi-text-primary)]">
                    {card.title}
                  </h2>
                  {card.summary ? (
                    <p className="line-clamp-2 text-xs leading-relaxed text-[var(--nimi-text-secondary)]">
                      {card.summary}
                    </p>
                  ) : null}
                </div>
              </Link>
            );
          })}
        </div>
      ) : null}

      {error != null ? (
        <ExploreProblem
          error={error}
          locale={locale}
          retry={() => (page ? void loadMore() : setRetry((x) => x + 1))}
        />
      ) : null}

      {!error && loading && page ? (
        <p className="text-xs text-[var(--nimi-text-muted)]" role="status">
          {zh ? '正在加载更多…' : 'Loading more…'}
        </p>
      ) : null}

      {!error && !loading && page?.nextCursor ? (
        <div className="flex justify-center pt-2">
          <Button type="button" tone="secondary" onClick={() => void loadMore()}>
            <span>{zh ? '加载更多' : 'Load more'}</span>
            <ArrowRight size={15} aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </section>
  );
}
