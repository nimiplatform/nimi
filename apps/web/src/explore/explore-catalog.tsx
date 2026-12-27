import { exploreCatalogQuery, resolveExploreTab } from '../shared/catalog-query.js';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Globe2, UserRound } from 'lucide-react';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import {
  CharacterTopicsRail, CharacterWorldFilterPopover, ExploreCatalogHeader,
  ExploreCharacterResults, ExploreRefreshNotice, ExplorePagination, ExploreProvider, ExploreSectionNav, ExploreWorldGallery,
  characterDiscoveryQuery, selectExploreCharacters, selectWorldCatalogWorlds, selectWorldFavorites, useExploreSearch, type ExploreTarget, type ExploreWorldItem,
} from '@nimiplatform/home-shell-ui/explore';
import { asNimiError } from '@nimiplatform/sdk/types';
import type { Realm } from '@nimiplatform/sdk/realm';
import type { RealmModel } from '@nimiplatform/sdk/realm/generated';
import { accountLoginUrl } from '../auth/account-center-model.js';
import { useWebWorldFavorites } from './world-favorites.js';
import type { useAccountCatalogCache } from '../shared/catalog-cache.js';
import { isExploreUnavailable, rejectExploreAccess, useExploreSession } from './explore-session.js';
import {
  catalogLimit, characterPath, loadCatalog, openingWorldIds, worldPath,
  type CatalogPage, type ExploreLocale, type ExploreRequest, type ExploreTab,
} from './explore-data.js';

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
  stale,
}: {
  error: unknown;
  locale: ExploreLocale;
  retry: () => void;
  stale?: boolean;
}) {
  const zh = locale === 'zh';
  const status = asNimiError(error).details?.status;
  if (stale) return <ExploreRefreshNotice locale={locale} retry={retry} />;
  const text =
    status === 401
      ? zh
        ? '登录已过期，请重新登录查看。'
        : 'Your session expired. Sign in again to continue.'
      : status === 403 || status === 404 || status === 410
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
            className="text-sm font-semibold text-[var(--nimi-status-info-soft-text)] underline underline-offset-2"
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

type CatalogRequest = 'refresh' | 'append';
type CatalogState = {
  cache: ReturnType<typeof useAccountCatalogCache>;
  key: string;
  page?: CatalogPage;
  request?: CatalogRequest;
  problem?: { error: unknown; request: CatalogRequest };
};

function appendPage(page: CatalogPage, next: CatalogPage) {
  return { ...next, items: [...page.items, ...next.items] };
}

// Keep controls mounted as the URL changes. Only a snapshot for this owner and
// exact filter is eligible, including when the user navigates with Back.
function useExploreCatalog(realm: Realm, { kind, q = '', topicId = '', worldId = '', favoriteIds }: ExploreRequest, enabled = true) {
  const { cache, session, expired } = useExploreSession();
  const tab = kind === 'characters' ? kind : 'worlds';
  const key = enabled && !expired ? JSON.stringify([kind, q, topicId, worldId, favoriteIds]) : '';
  const query = useMemo(() => ({ kind, q, topicId, worldId, favoriteIds }), [kind, q, topicId, worldId, favoriteIds]);
  const limit = catalogLimit(query);

  function initialState(): CatalogState {
    const cached = enabled && !expired ? cache.readExplore(tab, key, limit) : undefined;
    return { cache, key, page: cached?.value, request: enabled && !expired && !cached?.fresh ? 'refresh' : undefined };
  }
  const [state, setState] = useState(initialState);
  if (state.cache !== cache || state.key !== key) setState(initialState());
  const { page, request, problem } = state;

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session]);
    async function load() {
      if (request === 'append' && page?.nextCursor) {
        return appendPage(page, await loadCatalog(realm, query, page.nextCursor, signal));
      }
      // Rebuild the visible range atomically, even if the service returned a short page.
      let result = await loadCatalog(realm, query, null, signal);
      for (let index = 1; index < (page?.items.length ?? 1) && result.nextCursor && !signal.aborted; index++) {
        result = appendPage(result, await loadCatalog(realm, query, result.nextCursor, signal));
      }
      return result;
    }
    void load().then(result => {
      if (signal.aborted) return;
      cache.writeExplore(tab, key, limit, result);
      setState({ cache, key, page: result });
    }).catch(error => {
      if (signal.aborted) return;
      if (isExploreUnavailable(error)) {
        rejectExploreAccess(cache, error);
        setState({ cache, key, problem: { error, request: 'refresh' } });
      } else {
        setState({ cache, key, page, problem: { error, request } });
      }
    });
    return () => controller.abort();
  }, [cache, session, realm, query, key, tab, limit, request, page]);

  return {
    page, request, problem: expired ? { error: session.reason, request: 'refresh' } : problem,
    retry: () => setState({ cache, key, page, request: problem?.request }),
    loadMore: () => setState({ cache, key, page, request: 'append' }),
  };
}

export function useExploreTopics(realm: Realm, enabled = true) {
  const taxonomy = useExploreCatalog(realm, { kind: 'topics' }, enabled);
  const topics = taxonomy.page?.items.flatMap(entry => entry.type === 'topic' ? entry.items : []) ?? [];
  return { taxonomy, topics };
}

function worldsIn(page?: CatalogPage) {
  return page?.items.flatMap(entry => entry.type === 'world' ? entry.items : []) ?? [];
}

export function ExploreCatalog({ accountId, realm, search, locale }: { accountId: string; realm: Realm; search: string; locale: ExploreLocale }) {
  const navigate = useNavigate();
  const { cache } = useExploreSession();
  const { key: entry } = useLocation();
  const tab = resolveExploreTab(search);
  const characters = tab === 'characters';
  const params = exploreCatalogQuery(search);
  const term = new URLSearchParams(search).get('q') ?? '';
  const saved = useWebWorldFavorites(accountId);
  const favorites = params.get('collection') === 'favorites';
  const topicId = favorites ? '' : params.get('topicId') ?? '';
  const worldId = params.get('worldId') ?? '';
  const [typing, setTyping] = useState<string>();
  const query = useExploreSearch(term);
  const pending = typing === term && term.trim() !== '' && query !== term.trim();
  const [worldTerm, setWorldTerm] = useState('');
  const [pickedWorld, setPickedWorld] = useState<ExploreWorldItem>();
  const worldQuery = useExploreSearch(worldTerm);
  const browsing = !characters && !favorites && !term.trim() && !topicId;
  const { page, request, problem, retry, loadMore } = useExploreCatalog(realm, favorites
    ? { kind: 'favorites', favoriteIds: saved.ids }
    : { kind: tab, q: term.trim(), topicId, worldId },
    favorites ? !saved.error : !pending);
  // A refused primary read invalidates other copies of the same catalog.
  // Disable their observers as well so late responses cannot repopulate the cache.
  const denied = Boolean(problem && isExploreUnavailable(problem.error));
  const { taxonomy, topics } = useExploreTopics(realm, !denied);
  const opening = useExploreCatalog(realm, { kind: 'opening' }, browsing && !denied);
  const filter = useExploreCatalog(realm, { kind: 'worlds', q: worldQuery, topicId }, characters && !denied);
  const worldOptions = worldsIn(filter.page);
  const selectedWorld = worldOptions.find(item => item.id === worldId)
    ?? (pickedWorld?.id === worldId ? pickedWorld : undefined);
  const people = selectExploreCharacters(
    page?.items.filter(batch => batch.type === 'character') ?? [],
    characterDiscoveryQuery(term, worldId).diversify,
  );
  const worlds = favorites ? selectWorldFavorites(worldsIn(page), term)
    : selectWorldCatalogWorlds(page?.items.filter(batch => batch.type === 'world') ?? [], term, topicId);
  const zh = locale === 'zh';

  function change(fields: Record<string, string>, replace = true) {
    const next = new URLSearchParams({ lang: locale, tab });
    params.forEach((value, key) => next.set(key, value));
    for (const [key, value] of Object.entries(fields)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    navigate('/account/explore?' + next.toString(), { replace });
  }

  function selectTab(next: ExploreTab) {
    if (next === tab) return;
    setTyping(undefined);
    setWorldTerm('');
    change({
      tab: next, q: params.get(characters ? 'worldQ' : 'characterQ') ?? '',
      worldQ: characters ? '' : term.trim(), characterQ: characters ? term.trim() : '',
      worldId: '', topicId: '', collection: '',
    }, false);
  }

  function detail(path: string): ExploreTarget {
    const href = path + '?lang=' + locale;
    return { href, open: () => { navigate(href, { state: { exploreOrigin: 'catalog' } }); } };
  }

  const worldPicker = (
    <CharacterWorldFilterPopover worldOptions={worldOptions} searchText={worldTerm} onSearchChange={setWorldTerm}
      selectedWorldId={worldId} selectedWorldName={selectedWorld?.name} fallbackWorldName={people[0]?.worldName}
      loading={(!filter.page && Boolean(filter.request)) || worldTerm.trim() !== worldQuery}
      hasNextPage={Boolean(filter.page?.nextCursor)} loadingMore={filter.request === 'append'} offline={false}
      loadError={filter.problem?.request === 'refresh'} loadMoreError={filter.problem?.request === 'append'}
      onSelectWorld={id => {
        setPickedWorld(worldOptions.find(world => world.id === id));
        change({ worldId: id });
      }}
      onLoadMore={filter.loadMore} onRetry={filter.retry} />
  );
  const error = problem && (
    <ExploreProblem error={problem.error} locale={locale} stale={Boolean(page) && problem.request === 'refresh'} retry={retry} />
  );
  const loading = (!favorites && pending) || Boolean(request && !page);
  const footer = !problem && page?.nextCursor ? (
    <ExplorePagination key={JSON.stringify([tab, term, topicId, worldId, page.nextCursor])} view={tab}
      loading={request === 'append'} disabled={request === 'refresh'} onLoadMore={loadMore} />
  ) : null;

  return (
    <ExploreProvider spotlightPosition={{ owner: cache, entry }} locale={locale} worldTarget={id => detail(worldPath(id))}>
      <section className={characters ? 'character-discovery-surface @container space-y-4' : 'world-atlas space-y-4'}
        aria-label={zh ? '探索目录' : 'Explore catalog'} data-nimi-density="regular">
        <div className="sticky top-0 z-20 bg-[var(--nimi-surface-card)] pt-5">
          <ExploreCatalogHeader view={tab} count={favorites && page ? worlds.length : page?.totalCount} value={term}
            navigation={<ExploreSectionNav active={tab} onSelect={selectTab} />}
            onChange={q => { setTyping(q); change({ q }); }}
            tools={denied ? null : characters ? worldPicker : taxonomy.problem ? (
              <Button tone="secondary" size="sm" onClick={taxonomy.retry}>{zh ? '重试专题' : 'Retry topics'}</Button>
            ) : null} />
        </div>
        {characters ? (
          <div className="space-y-5">
            <CharacterTopicsRail topics={topics} selectedTopicId={topicId} topicsFailed={Boolean(taxonomy.problem)}
              offline={false} onRetryTopics={taxonomy.retry} onTopicChange={id => {
                change({ topicId: id, worldId: !id || id === topicId || selectedWorld?.topicIds?.includes(id) ? worldId : '' });
              }} />
            <ExploreCharacterResults items={people} totalCount={page?.totalCount ?? 0}
              filtered={Boolean(term.trim() || worldId || topicId)} selectedWorldId={worldId}
              onReset={() => change({ q: '', topicId: '', worldId: '' })}
              characterTarget={item => detail(characterPath(item.sourceRef))}
              loading={loading} problem={!page && error} footer={footer} />
          </div>
        ) : (
          <ExploreWorldGallery worlds={worlds} searchQuery={term} topics={topics} topicId={topicId}
            onTopicChange={id => change({ topicId: id, collection: '' })}
            favorites={favorites} onFavoritesSelect={() => change({ collection: 'favorites', topicId: '' })}
            favoritesUnavailable={favorites && saved.error
              ? (zh ? '无法读取此浏览器中的收藏。' : 'Could not read favorites in this browser.') : undefined}
            favoritesNote={zh ? '仅保存在此浏览器' : 'Saved in this browser only'}
            leadWorlds={worldsIn(opening.page)}
            pendingLeadIds={opening.request && !opening.page ? new Set(openingWorldIds) : undefined}
            spotlightLoading={Boolean(opening.request && !opening.page)}
            spotlightError={Boolean(opening.problem)} onRetrySpotlight={opening.retry}
            loading={loading} error={Boolean(!page && problem)} problem={error} footer={footer} />
        )}
        {page && error}
      </section>
    </ExploreProvider>
  );
}
