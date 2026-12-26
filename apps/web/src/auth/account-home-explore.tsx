import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Globe2 } from 'lucide-react';
import { catalogCard, ExploreImage, ExploreProblem, exploreCatalogPath } from '../explore/explore-catalog.js';
import { loadCatalog, type ExploreLocale, type ExploreTab } from '../explore/explore-data.js';
import { withLocaleQuery } from '../shared/locale.js';
import { accountCopyForLocale } from './account-center-copy.js';
import { createWebAccountRealm } from './browser-realm.js';

type PreviewCard = ReturnType<typeof catalogCard>;

type Preview =
  | { status: 'loading' }
  | { status: 'ready'; items: PreviewCard[] }
  | { status: 'error'; error: unknown };

function usePreview(accountId: string, tab: ExploreTab) {
  const [preview, setPreview] = useState<Preview>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    const realm = createWebAccountRealm(accountId);
    loadCatalog(realm, tab, '', null, abort.signal, tab === 'worlds' ? 5 : 2)
      .then(({ items }) => {
        if (!abort.signal.aborted) setPreview({ status: 'ready', items: items.map(catalogCard) });
      })
      .catch((error) => {
        if (!abort.signal.aborted) setPreview({ status: 'error', error });
      });
    return () => abort.abort();
  }, [accountId, tab, attempt]);

  return {
    ...preview,
    retry() {
      setPreview({ status: 'loading' });
      setAttempt((value) => value + 1);
    },
  };
}

function FeaturedStory({ card, locale, world = false }: { card: PreviewCard; locale: ExploreLocale; world?: boolean }) {
  return (
    <Link
      className={`ac-story${world ? ' ac-story--world' : ''}`}
      to={withLocaleQuery(card.to, locale)}
    >
      <ExploreImage
        world={world}
        delivery={card.delivery}
        url={card.url}
        sizes={world ? 'auto, (max-width: 660px) 94vw, 50vw' : undefined}
      />
      <span className="ac-story-caption">
        <strong>
          {world && <Globe2 size={21} aria-hidden="true" />}
          <span>{card.title}</span>
        </strong>
        <span>{card.summary || card.eyebrow}</span>
      </span>
    </Link>
  );
}

export function HomeExplore({
  accountId, locale, children,
}: {
  accountId: string;
  locale: ExploreLocale;
  children: ReactNode;
}) {
  const worlds = usePreview(accountId, 'worlds');
  const characters = usePreview(accountId, 'characters');
  const error = worlds.status === 'error' ? worlds : characters.status === 'error' ? characters : null;
  return (
    <HomeExploreView
      locale={locale}
      worlds={worlds.status === 'ready' ? worlds.items : []}
      characters={characters.status === 'ready' ? characters.items : []}
      loading={worlds.status === 'loading' || characters.status === 'loading'}
      problem={error && (
        <ExploreProblem
          error={error.error}
          locale={locale}
          retry={() => {
            if (worlds.status === 'error') worlds.retry();
            if (characters.status === 'error') characters.retry();
          }}
        />
      )}
      ideas={children}
    />
  );
}

export function HomeExploreView({
  worlds, characters, locale, loading, problem, ideas,
}: {
  worlds: PreviewCard[];
  characters: PreviewCard[];
  locale: ExploreLocale;
  loading: boolean;
  problem: ReactNode;
  ideas: ReactNode;
}) {
  const c = accountCopyForLocale(locale);
  const [featuredWorld, ...others] = worlds;
  return (
    <>
      <section className="ac-home-section" aria-labelledby="ac-stories-title">
        <div className="ac-home-section-head">
          <h2 id="ac-stories-title">{c('homeExplore')}</h2>
          <Link to={withLocaleQuery('/account/explore', locale)} className="ac-home-more">
            {c('homeExploreMore')} <ArrowRight size={19} aria-hidden="true" />
          </Link>
        </div>
        {problem}
        {featuredWorld || characters.length ? (
          <div className="ac-stories">
            {featuredWorld && <FeaturedStory world card={featuredWorld} locale={locale} />}
            {characters.map((card) => <FeaturedStory key={card.to} card={card} locale={locale} />)}
          </div>
        ) : loading ? (
          <div className="ac-skeleton-block ac-stories" role="status"><span className="sr-only">{c('loading')}</span></div>
        ) : !problem && <p className="ac-muted">{c('homeExploreEmpty')}</p>}
      </section>
      {ideas}
      {others.length > 0 && (
        <section className="ac-home-section" aria-labelledby="ac-worlds-title">
          <div className="ac-home-section-head">
            <h2 id="ac-worlds-title">{c('homeWorlds')}</h2>
            <Link to={exploreCatalogPath('worlds', '', locale)} className="ac-home-more">
              {c('homeAllWorlds')} <ArrowRight size={19} aria-hidden="true" />
            </Link>
          </div>
          <div className="ac-worlds">
            {others.map((card) => (
              <Link key={card.to} to={withLocaleQuery(card.to, locale)}>
                <div className="ac-world-art">
                  <ExploreImage world delivery={card.delivery} url={card.url} />
                </div>
                <strong>{card.title}</strong>
                {card.eyebrow && <span>{card.eyebrow}</span>}
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
