import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Grid2X2,
  Globe,
  UsersRound,
} from 'lucide-react';
import { Button, SearchField } from '@nimiplatform/kit/ui';
import type { HeroDemo } from '../content/landing-content.js';
import { getExploreWorlds, getExploreCharacters, getWorldCatalog, type ExploreCharacter, type ExploreWorld } from '../content/explore-demo-data.js';
import { exploreTopics } from '../content/explore-topics.js';
import { DemoExploreDiscovery, emptyDiscoveryFilters } from './demo-explore-discovery.js';
import type { DemoNavigate } from './demo-home.js';
import { demoText } from './demo-home-ui.js';
import { DemoCharacterHeading } from './demo-character-heading.js';
import { DemoExplorePartners } from './demo-explore-partners.js';

export function filterExploreWorlds(worlds: readonly ExploreWorld[], query: string, topic: string, favorites: readonly string[]) {
  const text = query.trim().toLocaleLowerCase();
  return worlds.filter(
    (world) =>
      (!text || `${world.name} ${world.description ?? ''} ${world.summary}`.toLocaleLowerCase().includes(text)) &&
      (!topic || (topic === 'favorites' ? favorites.includes(world.id) : world.topics.includes(topic))),
  );
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r002
// @nimi-authority: rule.nimi.desktop.product-surfaces.r003
export function DemoExploreSurface({
  demo,
  target,
  onBackToDiscovery,
  onNavigate,
  onAddPartner,
  onChat,
}: {
  demo: HeroDemo;
  target?: string;
  onBackToDiscovery?: () => void;
  onNavigate: DemoNavigate;
  onAddPartner: (character: ExploreCharacter) => void;
  onChat: (character: ExploreCharacter) => void;
}) {
  const t = demoText(demo);
  const exploreWorlds: readonly ExploreWorld[] = getWorldCatalog(demo.appPreview.locale);
  const allWorlds = getExploreWorlds(demo.appPreview.locale);
  const exploreCharacters = getExploreCharacters(demo.appPreview.locale);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState(emptyDiscoveryFilters);
  const [topic, setTopic] = useState('');
  const [selected, setSelected] = useState(0);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [peopleQuery, setPeopleQuery] = useState('');
  const featured = exploreWorlds.filter((world) => world.featured);
  const spotlight = featured[selected]!;
  const world = target?.startsWith('world:')
    ? allWorlds.find((world) => world.id === target.slice(6))
    : undefined;
  useEffect(() => {
    setReading(false);
    setPeopleQuery('');
  }, [world?.id]);
  const character = target?.startsWith('character:')
    ? exploreCharacters.find((character) => character.id === target.slice(10))
    : undefined;
  const partners = target === 'partners' || target?.startsWith('partner:');
  const discovering = target === 'characters';
  const browse = !query.trim() && !topic;
  const results = filterExploreWorlds(topic === 'favorites' ? allWorlds : exploreWorlds, query, topic, favorites)
    .filter((world) => !browse || !world.featured);
  const openWorld = (id: string) => {
    onNavigate('explore', `world:${id}`);
  };
  const openCharacter = (id: string) => onNavigate('explore', `character:${id}`);
  const owned = exploreCharacters.filter(
    (character) => demo.chat.agents.some((agent) => agent.id === character.id),
  );
  const focusTab = useRef(false);
  const tabs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!focusTab.current) return;
    tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    focusTab.current = false;
  }, [discovering]);
  const nav = (
    <nav className="demo-explore-tabs" aria-label={t('探索分区', 'Explore sections')}>
      <div role="tablist" aria-label={t('探索分区', 'Explore sections')} className="contents"
        ref={tabs}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'End' || (event.key !== 'Home' && !discovering);
          if (next === discovering) return;
          focusTab.current = true;
          onNavigate('explore', next ? 'characters' : undefined);
        }}>
        <button type="button" role="tab" tabIndex={discovering ? -1 : 0} aria-selected={!discovering} onClick={() => onNavigate('explore')}>
          <Globe size={16} />
          {t('世界', 'Worlds')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={discovering}
          tabIndex={discovering ? 0 : -1}
          onClick={() => onNavigate('explore', 'characters')}
        >
          <UsersRound size={16} />
          {t('发现伙伴', 'Discover companions')}
        </button>
      </div>
    </nav>
  );
  const back = (action: () => void) => (
    <Button tone="ghost" size="sm" onClick={action}>
      <ArrowLeft size={15} />
      {demo.home.back}
    </Button>
  );

  if (character)
    return (
      <div className="demo-explore-detail-scroll">
        {back(onBackToDiscovery ?? (() => openWorld(character.worldId)))}
        <div className="demo-explore-character-detail" data-tour-anchor="character">
          <img className="demo-explore-portrait" src={character.image} alt={character.name} />
          <section>
            <button
              type="button"
              className="demo-explore-world-link"
              onClick={() => openWorld(character.worldId)}
            >
              {t('所在世界', 'World')} · {character.worldName}
              <ArrowRight size={15} />
            </button>
            <DemoCharacterHeading key={character.id} demo={demo} person={character} />
            <p className="demo-muted">{character.meta}</p>
            <Button
              tone="primary"
              onClick={() => {
                onAddPartner(character);
                onNavigate('explore', `partner:${character.id}`);
              }}
            >
              {owned.some((item) => item.id === character.id)
                ? t('查看伙伴', 'View companion')
                : t('添加为伙伴', 'Add as companion')}
            </Button>
            <h2>{t(`关于${character.name}`, `About ${character.name}`)}</h2>
            <p className="demo-explore-original-copy">{character.bio}</p>
          </section>
        </div>
      </div>
    );

  if (world) {
    const paragraphs = world.story.split('\n\n');
    return (
      <div key={world.id} className="demo-explore-detail-scroll">
        {back(() => onNavigate('explore'))}
        <section className="demo-explore-world-overview">
          <div>
            <p className="demo-explore-overline">
              {world.topics
                .map((id) => {
                  const item = exploreTopics.find((item) => item.id === id)!;
                  return t(item.zh, item.en);
                })
                .join(' · ')}
            </p>
            <h1>{world.name}</h1>
            <p className="demo-explore-original-copy">{world.summary}</p>
          </div>
          <div className="demo-explore-detail-art" data-tour-anchor="world">
            <img src={world.image} alt={world.name} />
            <button
              type="button"
              className="demo-explore-bookmark"
              aria-label={t('收藏世界', 'Save world')}
              aria-pressed={favorites.includes(world.id)}
              onClick={() =>
                setFavorites((previous) =>
                  previous.includes(world.id)
                    ? previous.filter((id) => id !== world.id)
                    : [...previous, world.id],
                )
              }
            >
              <Bookmark size={19} fill={favorites.includes(world.id) ? 'currentColor' : 'none'} />
            </button>
          </div>
        </section>
        <section className="demo-explore-world-story">
          {world.illustration && (
            <img src={world.illustration} alt={t(`${world.name}的插画`, `${world.name} illustration`)} />
          )}
          <div>
            <p className="demo-explore-overline">{t('世界设定', 'World setting')}</p>
            <div className={`demo-explore-original-copy ${paragraphs.length > 1 && !reading ? 'demo-explore-excerpt' : ''}`}>
              {paragraphs.map((paragraph, index) => (
                <p key={index}>{paragraph}</p>
              ))}
            </div>
            {paragraphs.length > 1 && (
              <button type="button" className="demo-explore-world-link" onClick={() => setReading(!reading)}>
                {reading ? t('收起', 'Show less') : t('阅读设定节选', 'Read setting excerpt')}
                <ArrowRight size={16} />
              </button>
            )}
          </div>
        </section>
        <section>
          <header className="demo-explore-people-heading">
            <h2>
              {t('这个世界的人物', 'People of this world')}{' '}
              <small>
                {t(`精选 ${world.people.length} 位人物`, `${world.people.length} selected characters`)}
              </small>
            </h2>
            <SearchField
              aria-label={t('搜索人物', 'Search people')}
              placeholder={t('搜索人物…', 'Search people…')}
              value={peopleQuery}
              onChange={(event) => setPeopleQuery(event.target.value)}
            />
          </header>
          <div className="demo-explore-people-grid">
            {world.people
              .filter((person) => `${person.name} ${person.bio}`.toLocaleLowerCase().includes(peopleQuery.trim().toLocaleLowerCase()))
              .map((person) => (
                <button key={person.id} type="button" onClick={() => openCharacter(person.id)}>
                  <img src={person.image} alt={person.name} />
                  <div>
                    <h3>
                      {person.name}
                      <ArrowRight size={17} />
                    </h3>
                    <small>{person.meta}</small>
                    <p>{person.bio}</p>
                  </div>
                </button>
              ))}
          </div>
        </section>
      </div>
    );

  }

  if (partners)
    return (
      <div className="demo-explore-root">
        <DemoExplorePartners
          demo={demo}
          characters={owned}
          selectedId={target?.startsWith('partner:') ? target.slice(8) : undefined}
          onSelect={(id) => onNavigate('explore', `partner:${id}`)}
          onBack={() => onNavigate('explore', 'partners')}
          onChat={onChat}
          onWorld={openWorld}
        />
      </div>
    );

  if (discovering) {
    return (
      <DemoExploreDiscovery demo={demo} navigation={nav} filters={filters}
        onFiltersChange={setFilters} onOpen={openCharacter} />
    );
  }

  return (
    <div className="demo-world-atlas demo-explore-root">
      <header className="demo-world-atlas-header demo-world-atlas-header-combined">
        <div className="demo-world-atlas-title">
          {nav}
          <span className="demo-world-atlas-count">
            {t(`${exploreWorlds.length} 个世界`, `${exploreWorlds.length} worlds`)}
          </span>
        </div>
        <div className="demo-world-atlas-tools">
          <SearchField
            className="demo-world-atlas-search"
            aria-label={t('搜索世界', 'Search worlds')}
            placeholder={t('搜索世界…', 'Search worlds…')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery('')}
            clearLabel={t('清除', 'Clear')}
          />
        </div>
      </header>
      <div className="demo-explore-scroll">
        <div className="demo-world-atlas-body">
          {browse && (
            <section
              className="demo-world-atlas-hero"
              aria-label={t('世界一瞥', 'World spotlight')}
              aria-roledescription={t('轮播', 'Carousel')}
            >
              <div className="demo-world-atlas-hero-art">
                <button
                  type="button"
                  className="demo-world-atlas-hero-open"
                  aria-label={t(`查看${spotlight.name}`, `View ${spotlight.name}`)}
                  onClick={() => openWorld(spotlight.id)}
                >
                  <span className="demo-world-atlas-image">
                    <img src={spotlight.image} alt={spotlight.name} />
                  </span>
                </button>
                <div className="demo-world-atlas-hero-progress">
                  <span>
                    {String(selected + 1).padStart(2, '0')} / {String(featured.length).padStart(2, '0')}
                  </span>
                  <div className="demo-world-atlas-hero-dots">
                    {featured.map((item, index) => (
                      <button
                        type="button"
                        key={item.id}
                        aria-label={t(`展示${item.name}`, `Show ${item.name}`)}
                        aria-current={selected === index ? 'true' : undefined}
                        onClick={() => setSelected(index)}
                      >
                        <span />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="demo-world-atlas-hero-copy" aria-live="polite">
                <button
                  type="button"
                  className="demo-world-atlas-hero-copy-open"
                  onClick={() => openWorld(spotlight.id)}
                >
                  <h2>{spotlight.name}</h2>
                  <p className="demo-world-atlas-description">{spotlight.description ?? spotlight.summary}</p>
                </button>
                <div className="demo-world-atlas-hero-actions">
                  <div className="demo-world-atlas-arrows">
                    <button
                      type="button"
                      aria-label={t('上一个世界', 'Previous world')}
                      onClick={() => setSelected((selected + featured.length - 1) % featured.length)}
                    >
                      <ChevronLeft size={20} />
                    </button>
                    <button
                      type="button"
                      aria-label={t('下一个世界', 'Next world')}
                      onClick={() => setSelected((selected + 1) % featured.length)}
                    >
                      <ChevronRight size={20} />
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}
          <nav className="demo-world-atlas-filters" aria-label={t('世界分类', 'World categories')}>
            <button type="button" aria-pressed={topic === ''} onClick={() => setTopic('')}>
              <Grid2X2 size={17} />
              {t('全部世界', 'All worlds')}
            </button>
            <button type="button" aria-pressed={topic === 'favorites'} onClick={() => setTopic('favorites')}>
              <Bookmark size={17} />
              {t('我的收藏', 'Saved worlds')}
            </button>
            {exploreTopics.map((item) => (
              <button
                type="button"
                key={item.id}
                aria-pressed={topic === item.id}
                onClick={() => setTopic(item.id)}
              >
                <item.icon size={17} />
                {t(item.zh, item.en)}
              </button>
            ))}
          </nav>
          <section className={`demo-world-atlas-section ${browse ? 'demo-world-discovery-section' : ''}`} data-tour-anchor="world-gallery">
            <div className="demo-world-atlas-section-heading">
              <div>
                <h2>
                  {topic === 'favorites'
                    ? t('我的收藏', 'Saved worlds')
                    : query.trim()
                      ? t('搜索结果', 'Search results')
                      : topic
                        ? t(
                            exploreTopics.find((item) => item.id === topic)!.zh,
                            exploreTopics.find((item) => item.id === topic)!.en,
                          )
                        : t('探索更多世界', 'Explore more worlds')}
                </h2>
                {browse && (
                  <p>{t('更多精彩的世界，等待你去发现', 'More remarkable worlds await discovery')}</p>
                )}
              </div>
            </div>
            <div className={browse ? 'demo-world-discovery-grid' : 'demo-world-atlas-grid'}>
              {results.map((item) => (
                <article key={item.id}>
                  <button
                    type="button"
                    className={browse ? 'demo-world-discovery-link' : 'demo-world-album-link'}
                    aria-label={t(`探索${item.name}`, `Explore ${item.name}`)}
                    onClick={() => openWorld(item.id)}
                  >
                    <span className="demo-world-atlas-image">
                      <img src={item.image} alt="" loading="lazy" />
                    </span>
                    <div className={browse ? 'demo-world-discovery-caption' : 'demo-world-album-caption'}>
                      <div className="demo-world-discovery-copy">
                        <h3>{item.name}</h3>
                        {!browse && <p>{item.description ?? item.summary}</p>}
                      </div>
                      {browse && (
                        <span className="demo-world-discovery-arrow">
                          <ArrowRight size={18} />
                        </span>
                      )}
                    </div>
                  </button>
                </article>
              ))}
            </div>
            {results.length === 0 && (
              <p className="demo-empty">{t('没有符合条件的世界', 'No matching worlds')}</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
