import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import { createWebBrowserRealm } from '../auth/browser-realm.js';
import { ExploreCatalog } from './explore-catalog.js';
import { ExploreCharacter, ExploreWorld } from './explore-detail.js';
import type { CharacterLocation, ExploreLocale } from './explore-data.js';

type ExploreRoute =
  | { kind: 'catalog' }
  | { kind: 'world'; worldId: string }
  | { kind: 'character'; location: CharacterLocation }
  | { kind: 'invalid' };

function safeDecode(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment);
    if (!decoded || decoded === '.' || decoded === '..' || /[\\/%?#\u0000-\u001f\u007f]/u.test(decoded)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function parseExploreRoute(splat: string): ExploreRoute {
  const trimmed = splat.replace(/^\/+|\/+$/g, '');
  if (!trimmed) return { kind: 'catalog' };
  const parts = trimmed.split('/');
  if (parts[0] === 'worlds' && parts.length === 2) {
    const worldId = safeDecode(parts[1]!);
    return worldId ? { kind: 'world', worldId } : { kind: 'invalid' };
  }
  if (
    parts[0] === 'characters'
    && parts.length === 4
    && (parts[1] === 'personaCharacter' || parts[1] === 'worldCharacter')
  ) {
    const worldId = safeDecode(parts[2]!);
    const id = safeDecode(parts[3]!);
    return worldId && id
      ? { kind: 'character', location: { kind: parts[1], worldId, id } }
      : { kind: 'invalid' };
  }
  return { kind: 'invalid' };
}

export function resolveExploreScrollViewport(
  rootDocument: Pick<Document, 'getElementById'> = document,
): HTMLElement | null {
  const host = rootDocument.getElementById('account-content');
  if (!host) return null;
  return (
    host.querySelector<HTMLElement>('.home-stage-scroll-viewport')
    ?? host.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')
    ?? host
  );
}

export function AccountExplore() {
  const { i18n } = useTranslation();
  const locale: ExploreLocale = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const zh = locale === 'zh';
  const location = useLocation();
  const navigate = useNavigate();
  const navType = useNavigationType();
  const params = useParams();
  const realm = useMemo(() => createWebBrowserRealm(), []);
  const route = useMemo(() => parseExploreRoute(params['*'] ?? ''), [params]);

  const [catalogSearch, setCatalogSearch] = useState(() =>
    route.kind === 'catalog' ? location.search : `?lang=${locale}`,
  );
  const [hasLoadedCatalog, setHasLoadedCatalog] = useState(() => route.kind === 'catalog');
  const savedScroll = useRef(0);

  useEffect(() => {
    if (route.kind === 'catalog') {
      setCatalogSearch(location.search);
      setHasLoadedCatalog(true);
    }
  }, [location.search, route.kind]);

  useEffect(() => {
    const scroller = resolveExploreScrollViewport();
    if (route.kind === 'catalog' && navType === 'POP') {
      window.requestAnimationFrame(() => {
        const target = resolveExploreScrollViewport() ?? scroller;
        if (target) target.scrollTop = savedScroll.current;
        else window.scrollTo(0, savedScroll.current);
      });
    } else if (route.kind !== 'catalog') {
      if (scroller) scroller.scrollTop = 0;
      else window.scrollTo(0, 0);
    }
  }, [navType, route]);

  function captureScroll() {
    const scroller = resolveExploreScrollViewport();
    savedScroll.current = scroller ? scroller.scrollTop : window.scrollY;
  }

  const fromExplore = Boolean((location.state as { fromExplore?: boolean } | null)?.fromExplore);
  const backBar = (
    <div className="mb-4">
      {fromExplore ? (
        <Button type="button" tone="ghost" size="sm" onClick={() => navigate(-1)}>
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{zh ? '返回探索' : 'Back to Explore'}</span>
        </Button>
      ) : (
        <Link
          to={`/account/explore?lang=${locale}`}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--nimi-text-secondary)] hover:text-[var(--nimi-text-primary)]"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{zh ? '返回探索' : 'Back to Explore'}</span>
        </Link>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {hasLoadedCatalog ? (
        <div className={route.kind === 'catalog' ? undefined : 'hidden'}>
          <ExploreCatalog
            realm={realm}
            search={catalogSearch}
            locale={locale}
            captureScroll={captureScroll}
          />
        </div>
      ) : null}

      {route.kind === 'world' ? (
        <div>
          {backBar}
          <ExploreWorld realm={realm} worldId={route.worldId} locale={locale} />
        </div>
      ) : null}

      {route.kind === 'character' ? (
        <div>
          {backBar}
          <ExploreCharacter realm={realm} location={route.location} locale={locale} />
        </div>
      ) : null}

      {route.kind === 'invalid' ? (
        <div className="space-y-4">
          {backBar}
          <InlineAlert tone="danger">
            {zh ? '未找到对应的世界或角色页面。' : 'This world or character page does not exist.'}
          </InlineAlert>
        </div>
      ) : null}
    </div>
  );
}
