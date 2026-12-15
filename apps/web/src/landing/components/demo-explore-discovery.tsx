import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, Globe2, Grid2X2, Pause, Play, Shuffle, X } from 'lucide-react';
import { Button, NimiOverlayContainer, Popover, PopoverContent, PopoverTrigger, SearchField } from '@nimiplatform/kit/ui';
import { getDiscoveryWorlds, type ExploreCharacter, type ExploreWorld } from '../content/explore-demo-data.js';
import { exploreTopics } from '../content/explore-topics.js';
import type { HeroDemo } from '../content/landing-content.js';
import { demoText } from './demo-home-ui.js';
import { useVoiceSample } from './story/use-voice-sample.js';

export const emptyDiscoveryFilters = { query: '', topic: '', world: '' };
type DiscoveryFilters = typeof emptyDiscoveryFilters;
type Translate = ReturnType<typeof demoText>;

function WorldPicker({ t, worlds, selected, onChange }: {
  t: Translate;
  worlds: readonly ExploreWorld[];
  selected?: ExploreWorld;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const label = selected?.name ?? t('全部世界', 'All worlds');
  const query = search.trim().toLowerCase();
  const matches = worlds.filter(world => world.name.toLowerCase().includes(query));
  const choose = (id: string) => {
    onChange(id);
    setOpen(false);
    setSearch('');
  };
  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setSearch(''); }}>
      <PopoverTrigger asChild>
        <button type="button" className="demo-discovery-world" aria-label={t('世界', 'World') + ' · ' + label}
          data-filtered={Boolean(selected)}>
          <Globe2 size={14} /><span className="truncate">{label}</span><ChevronDown size={13} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={t('世界', 'Worlds')} data-demo-nested-dialog className="demo-discovery-worlds">
        <SearchField value={search} maxLength={100} placeholder={t('搜索世界名称…', 'Search worlds…')}
          aria-label={t('搜索世界名称', 'Search worlds')} onChange={event => setSearch(event.target.value)}
          onClear={() => setSearch('')} clearLabel={t('清除', 'Clear')} />
        <div className="mt-2 max-h-60 overflow-auto">
          {!query && <button type="button" aria-pressed={!selected} onClick={() => choose('')}>
            {t('全部世界', 'All worlds')}{!selected && <Check size={14} />}
          </button>}
          {matches.map(world => (
            <button type="button" key={world.id} aria-pressed={world.id === selected?.id} onClick={() => choose(world.id)}>
              <span className="truncate">{world.name}</span>
              <span className="ml-auto">{world.people.length}</span>
              {world.id === selected?.id && <Check size={14} />}
            </button>
          ))}
          {!matches.length && <p className="p-3 text-center text-xs">{t('没有找到匹配的世界', 'No matching worlds')}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TopicRail({ t, topic, onChange }: { t: Translate; topic: string; onChange: (topic: string) => void }) {
  const rail = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const node = rail.current!;
    const measure = () => setEdges({
      left: node.scrollLeft > 1,
      right: node.scrollWidth - node.clientWidth - node.scrollLeft > 1,
    });
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener('scroll', measure);
    return () => {
      observer.disconnect();
      node.removeEventListener('scroll', measure);
    };
  }, []);
  return (
    <nav className="demo-discovery-topics" aria-label={t('专题', 'Topics')}>
      <div ref={rail}>
        <button type="button" aria-pressed={!topic} onClick={() => onChange('')}>
          <Grid2X2 size={14} />{t('全部专题', 'All topics')}
        </button>
        {exploreTopics.map(item => (
          <button type="button" key={item.id} aria-pressed={topic === item.id} onClick={() => onChange(item.id)}>
            <item.icon size={14} />{t(item.zh, item.en)}
          </button>
        ))}
      </div>
      {(edges.left || edges.right) && <>
        <button type="button" disabled={!edges.left} aria-label={t('向左浏览专题', 'Scroll topics left')}
          onClick={() => rail.current!.scrollBy({ left: -rail.current!.clientWidth * 0.8 })}><ChevronLeft size={14} /></button>
        <button type="button" disabled={!edges.right} aria-label={t('向右浏览专题', 'Scroll topics right')}
          onClick={() => rail.current!.scrollBy({ left: rail.current!.clientWidth * 0.8 })}><ChevronRight size={14} /></button>
      </>}
    </nav>
  );
}

// Lay out the posters in reading order so keyboard navigation follows the catalog.
const posterAspects = [3 / 4, 4 / 5, 5 / 7, 5 / 6, 4 / 5, 2 / 3, 3 / 4, 5 / 6];
function PosterGrid({ people, children }: {
  people: ExploreCharacter[];
  children: (person: ExploreCharacter, index: number) => ReactNode;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(4);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const width = entry!.contentRect.width;
      if (width) setColumns(width >= 920 ? 4 : width >= 700 ? 3 : width >= 240 ? 2 : 1);
    });
    observer.observe(grid.current!);
    return () => observer.disconnect();
  }, []);
  const offsets = Array<number>(columns).fill(0);
  return (
    <div ref={grid} className="demo-explore-character-results" data-tour-anchor="character-gallery"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {people.map((person, index) => {
        const column = index % columns;
        const aspectRatio = posterAspects[index % posterAspects.length]!;
        const offset = offsets[column]!;
        offsets[column] = offset + 100 / aspectRatio;
        return (
          <article key={person.id} className="demo-discovery-poster" style={{
            gridColumn: column + 1, gridRow: 1, aspectRatio,
            marginBlockStart: `calc(${offset}% + ${Math.floor(index / columns)} * var(--poster-gap))`,
          }}>
            {children(person, index)}
          </article>
        );
      })}
    </div>
  );
}

export function DemoExploreDiscovery({ demo, navigation, filters, onFiltersChange, onOpen }: {
  demo: HeroDemo;
  navigation: ReactNode;
  filters: DiscoveryFilters;
  onFiltersChange: (next: DiscoveryFilters) => void;
  onOpen: (id: string) => void;
}) {
  const t = demoText(demo);
  const voice = useVoiceSample();
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<ExploreCharacter>();
  const { query, topic, world } = filters;
  const worlds = getDiscoveryWorlds(demo.appPreview.locale).filter(item => !topic || item.topics.includes(topic));
  const selected = worlds.find(item => item.id === world);
  const text = query.trim().toLowerCase();
  const filtered = Boolean(text || world || topic);
  const residents = (selected ? [selected] : worlds).map(item => item.people);
  const people = [...residents.flatMap(group => group.slice(0, 1)), ...residents.flatMap(group => group.slice(1))]
    .filter(person => [person.name, person.worldName, person.cardRole, person.bio, person.meta]
      .some(value => value.toLowerCase().includes(text)));
  const count = t(people.length + ' 位人物', people.length + (people.length === 1 ? ' character' : ' characters'));
  const update = (next: DiscoveryFilters) => {
    voice.stop();
    scroll.current!.scrollTop = 0;
    setPicked(undefined);
    onFiltersChange(next);
  };
  const shuffle = () => {
    voice.stop();
    const candidates = people.filter(person => person.id !== picked?.id);
    setPicked(candidates[Math.floor(Math.random() * candidates.length)]);
  };
  const play = (person: ExploreCharacter) => {
    const url = person.voiceUrl;
    if (!url) return null;
    const playing = voice.playingUrl === url;
    const label = (playing ? t('暂停试听', 'Pause voice') : t('试听声音', 'Play voice')) + ' · ' + person.name;
    const Icon = playing ? Pause : Play;
    return (
      <button type="button" className="demo-discovery-voice" aria-label={label} title={label}
        aria-pressed={playing} onClick={() => voice.toggle(url)}>
        <Icon fill="currentColor" size={11} />
      </button>
    );
  };
  const meet = t('认识 TA', 'Meet');
  return (
    <div className="demo-explore-root demo-explore-character-discovery">
      <header className="demo-world-atlas-header demo-world-atlas-header-combined">
        <div className="demo-world-atlas-title">
          {navigation}
          <span className="demo-world-atlas-count">{count}</span>
        </div>
        <div className="demo-world-atlas-tools" ref={setTools}>
          <NimiOverlayContainer value={tools}>
            <WorldPicker t={t} worlds={worlds} selected={selected} onChange={world => update({ ...filters, world })} />
          </NimiOverlayContainer>
          <SearchField className="demo-world-atlas-search" value={query} maxLength={100}
            placeholder={t('搜索角色', 'Search characters')} aria-label={t('搜索角色', 'Search characters')}
            onChange={event => update({ ...filters, query: event.target.value })}
            onClear={() => update({ ...filters, query: '' })} clearLabel={t('清除', 'Clear')}
            onKeyDown={event => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                update({ ...filters, query: '' });
              }
            }} />
        </div>
      </header>
      <div className="demo-explore-scroll" ref={scroll}>
        <div className="demo-discovery-body">
          <TopicRail t={t} topic={topic} onChange={next => update({
            ...filters, topic: next, world: !next || selected?.topics.includes(next) ? world : '',
          })} />
          {filtered ? (
            <div className="demo-discovery-strip is-filtered">
              <span role="status">{count}</span>
              <Button size="sm" tone="secondary" onClick={() => update(emptyDiscoveryFilters)}>
                {t('重置筛选', 'Reset filters')}
              </Button>
            </div>
          ) : picked ? (
            <section className="demo-discovery-strip is-picked" aria-label={t('为你挑中', 'Picked for you')}>
              <button type="button" onClick={() => onOpen(picked.id)}><img src={picked.image} alt={picked.name} /></button>
              <div className="min-w-0 flex-1" aria-live="polite">
                <span>{t('为你挑中', 'Picked for you')} · {picked.worldName}</span>
                <strong>{picked.name}</strong>
                <p className="line-clamp-2">{picked.bio}</p>
              </div>
              <div className="demo-discovery-actions">
                {play(picked)}
                <button type="button" onClick={shuffle}><Shuffle size={13} />{t('换一位', 'Another')}</button>
                <button type="button" className="is-primary" onClick={() => onOpen(picked.id)}>{meet}<ArrowRight size={13} /></button>
                <button type="button" aria-label={t('关闭推荐', 'Dismiss suggestion')}
                  onClick={() => { voice.stop(); setPicked(undefined); }}><X size={14} /></button>
              </div>
            </section>
          ) : (
            <div className="demo-discovery-strip">
              <span className="demo-discovery-faces" aria-hidden="true">
                {people.slice(8, 11).map(person => <img key={person.id} src={person.avatarUrl} alt="" />)}
              </span>
              <span className="demo-discovery-hint">{t('不确定先加哪位伙伴？按第一眼氛围慢慢逛，或点声音听听谁最合拍。',
                'Not sure where to start? Browse by vibe, listen to a voice, or meet someone at random.')}</span>
              <button type="button" onClick={shuffle}><Shuffle size={13} />{t('随机邂逅一位', 'Meet at random')}</button>
            </div>
          )}
          {voice.failedUrl && <p role="alert">{t('声音暂时无法播放。', 'Voice preview unavailable.')}</p>}
          {people.length ? (
            <PosterGrid people={people}>
              {(person, index) => <>
                <button type="button" className="demo-discovery-open" onClick={() => onOpen(person.id)}
                  aria-label={t('认识' + person.name, 'Meet ' + person.name)}>
                  <img src={person.image} alt="" loading={index < 8 ? 'eager' : 'lazy'} />
                  {!world && <span className="demo-discovery-source" title={person.worldName}>{person.worldName.split(/[：:]/, 1)[0]}</span>}
                  <span className="demo-discovery-caption">
                    <strong>{person.name}</strong>
                    <span>{meet}<ArrowRight size={11} /></span>
                    <small>{person.cardRole}</small>
                  </span>
                </button>
                {play(person)}
              </>}
            </PosterGrid>
          ) : <p className="demo-empty">{t('没有找到匹配的角色', 'No matching characters')}</p>}
        </div>
      </div>
    </div>
  );
}
