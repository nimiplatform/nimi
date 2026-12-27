import { IconButton, InlineAlert } from '@nimiplatform/kit/ui';
import { lazy, Suspense, useMemo } from 'react';
import { ExploreSourceSkeleton, ExploreWorldSkeleton } from '@nimiplatform/home-shell-ui/explore';
import type { HomePartner } from '@nimiplatform/home-shell-ui/partner';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import { createWebAccountRealm } from '../auth/browser-realm.js';
import { ExploreCatalog } from './explore-catalog.js';
import type { CharacterLocation, ExploreLocale } from './explore-data.js';

const ExploreCharacter = lazy(() => import('./explore-detail.js').then(module => ({ default: module.ExploreCharacter })));
const ExploreWorld = lazy(() => import('./explore-detail.js').then(module => ({ default: module.ExploreWorld })));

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

export type CharacterChatTarget = Extract<HomePartner, { agentBinding: null }>;

export function AccountExplore({ accountId, onOpenCharacterChat }: {
  accountId: string;
  onOpenCharacterChat(target: CharacterChatTarget): void;
}) {
  const { i18n } = useTranslation();
  const locale: ExploreLocale = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const zh = locale === 'zh';
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams();
  const realm = useMemo(() => createWebAccountRealm(accountId), [accountId]);
  const route = useMemo(() => parseExploreRoute(params['*'] ?? ''), [params]);

  const origin = (location.state as { exploreOrigin?: 'catalog' | 'world' | 'character' } | null)?.exploreOrigin;
  const reading = route.kind === 'world' && new URLSearchParams(location.search).get('view') === 'reader';
  const backLabel = reading || origin === 'world' ? (zh ? '返回世界' : 'Back to world')
    : origin === 'character' ? (zh ? '返回人物' : 'Back to character')
      : (zh ? '返回探索' : 'Back to Explore');
  const back = origin ? (
    <IconButton tone="ghost" size="sm" aria-label={backLabel} title={backLabel}
      icon={<ArrowLeft size={17} aria-hidden />} onClick={() => navigate(-1)} />
  ) : (
    <Link
      to={reading ? location.pathname + '?lang=' + locale : `/account/explore?lang=${locale}`}
      aria-label={backLabel} title={backLabel}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--nimi-radius-sm)] text-[var(--nimi-text-secondary)] hover:bg-[var(--nimi-action-ghost-hover)] hover:text-[var(--nimi-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
    >
      <ArrowLeft size={17} aria-hidden />
    </Link>
  );

  return (
    <div className={reading ? 'flex min-h-0 flex-1 flex-col' : 'relative min-w-0'} key={accountId}>
      {route.kind !== 'catalog' && !reading && (
        <div data-explore-back className="mb-3 min-[1180px]:absolute min-[1180px]:-left-12 min-[1180px]:top-0">{back}</div>
      )}
      {route.kind === 'catalog' && <ExploreCatalog accountId={accountId} realm={realm} search={location.search} locale={locale} />}

      {route.kind === 'world' && (
        <Suspense fallback={<ExploreWorldSkeleton />}>
          <ExploreWorld accountId={accountId} key={route.worldId} realm={realm} worldId={route.worldId} locale={locale}
            readerNavigation={back} />
        </Suspense>
      )}

      {route.kind === 'character' && (
        <Suspense fallback={<ExploreSourceSkeleton />}>
          <ExploreCharacter key={location.pathname} realm={realm} location={route.location} locale={locale}
            onOpenCharacterChat={onOpenCharacterChat} />
        </Suspense>
      )}

      {route.kind === 'invalid' ? (
        <div className="space-y-4">
          <InlineAlert tone="danger">
            {zh ? '未找到对应的世界或角色页面。' : 'This world or character page does not exist.'}
          </InlineAlert>
        </div>
      ) : null}
    </div>
  );
}
