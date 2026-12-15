import type { PreviewTranslate } from '../i18n/preview-messages.js';
import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  FilePenLine,
  Globe2,
  PlusCircle,
  Search,
  Users,
} from 'lucide-react';
import type { RemainingPreviewMeta } from '../content/landing-content.remaining-apps.js';
import { PreviewButton } from './demo-third-party-shared.js';
import {
  PreviewHeading,
  PreviewNav,
  PreviewTabs,
  RemainingPreview,
} from './demo-remaining-shared.js';

type WorldDraft = {
  title: string;
  genre: string;
  description: string;
  image: string;
  character: string;
  setting: string;
  rule: string;
  suggestion: string;
  isDraft: boolean;
  place: string;
  geography: string;
};
const createSampleWorlds = (t: PreviewTranslate): WorldDraft[] => [
  {
    title: t('realmWorld.workspace.betweenTheTides'),
    genre: t('realmWorld.workspace.harborEverydayLifeGentleFantasy'),
    description: t('realmWorld.workspace.aSmallTownBreathingWithTheTides'),
    image: '/demo/storybook/harbor.jpg',
    character: t('realmWorld.workspace.lighthouseKeeper'),
    setting: t('realmWorld.workspace.lightsTheLighthouseEveryEveningAndListens'),
    rule: '',
    suggestion: t('realmWorld.main.theTownSBellsChangeWithTheTides'),
    isDraft: false,
    place: t('realmWorld.locations.dock'),
    geography: t('realmWorld.locations.ferriesBringNewStoriesResidentsMeetAgain'),
  },
  {
    title: t('realmWorld.workspace.glassGarden'),
    genre: t('realmWorld.workspace.natureGrowthComfort'),
    description: t('realmWorld.workspace.allFourSeasonsStayInOneGarden'),
    image: '/demo/storybook/garden.jpg',
    character: t('realmWorld.workspace.fourSeasonGardener'),
    setting: t('realmWorld.workspace.tendsEveryPathAndHelpsVisitorsDiscover'),
    rule: '',
    suggestion: t('realmWorld.notebook.gardenRule'),
    isDraft: false,
    place: t('realmWorld.notebook.garden'),
    geography: t('realmWorld.notebook.gardenSummary'),
  },
];

/** Realm World Studio's blue world library, idea entry and world/character setting editor. */
export function DemoRealmWorldPreview({ content }: { content: RemainingPreviewMeta }) {
  const { t } = useAppPreviewLocale();
  const [view, setView] = useState('library');
  const [worlds, setWorlds] = useState(() => createSampleWorlds(t));
  const [selected, setSelected] = useState<number | null>(null);
  const [tab, setTab] = useState('世界设定');
  const [idea, setIdea] = useState(() =>
    t('realmWorld.workspace.aSeasideTownWhereEveryResidentKeeps'),
  );
  const [query, setQuery] = useState(() => '');
  const [saved, setSaved] = useState(false);
  const nav = [
    { id: 'library', label: t('realmWorld.workspace.worldLibrary'), Icon: BookOpen },
    { id: 'drafts', label: t('realmWorld.navigation.drafts'), Icon: FilePenLine },
    { id: 'new', label: t('realmWorld.workspace.newWorld'), Icon: PlusCircle },
  ];
  const create = (premise: string) => {
    setWorlds((v) => [
      ...v,
      {
        title: t('realmWorld.workspace.newWorldDraft'),
        genre: t('realmWorld.workspace.waitingForDetails'),
        description: premise,
        image: '/demo/storybook/train.jpg',
        character: '',
        setting: '',
        rule: '',
        suggestion: t('realmWorld.main.theTownSBellsChangeWithTheTides'),
        isDraft: true,
        place: '',
        geography: '',
      },
    ]);
    setSelected(worlds.length);
    setQuery('');
    setTab('世界设定');
    setView('drafts');
    setSaved(false);
  };
  const update = (field: keyof Omit<WorldDraft, 'suggestion' | 'isDraft'>, value: string) => {
    setWorlds((v) => v.map((w, i) => (i === selected ? { ...w, [field]: value, isDraft: true } : w)));
    setSaved(false);
  };
  const suggestion = selected === null ? '' : worlds[selected]!.suggestion;
  const matches = (world: WorldDraft) =>
    (view !== 'drafts' || world.isDraft) &&
    [world.title, world.description].some(text => text.toLowerCase().includes(query.toLowerCase()));
  return (
    <RemainingPreview content={content} kind="world">
      <div className="rp-shell">
        <PreviewNav
          content={content}
          items={nav}
          active={view}
          onSelect={(id) => {
            setView(id);
            setSelected(null);
          }}
          footer={
            <>
              <Globe2 size={21} />
              <span>{t('realmWorld.workspace.sampleCreatorSpace')}</span>
            </>
          }
        />
        <div role="region" aria-label={content.name} className="rp-main rp-page">
          {selected !== null ? (
            <>
              <PreviewButton onClick={() => setSelected(null)}>
                <ArrowLeft size={15} />
                {t('realmWorld.main.backToWorldLibrary')}
              </PreviewButton>
              <div className="ws-world-heading">
                <img src={worlds[selected]!.image} alt={t('realmWorld.main.sampleWorldCover')} />
                <div>
                  <span className="rp-badge">{worlds[selected]!.isDraft
                    ? t('realmWorld.main.sampleDraft') : t('realmWorld.notebook.sampleWorld')}</span>
                  <h1>{worlds[selected]!.title}</h1>
                  <p>{worlds[selected]!.genre}</p>
                </div>
                <PreviewButton primary onClick={() => setTab('review')}>
                  {t('realmWorld.notebook.review')}
                </PreviewButton>
              </div>
              <PreviewTabs
                items={[
                  { value: '世界设定', label: t('realmWorld.tabs.worldSetting') },
                  { value: 'rules', label: t('realmWorld.notebook.rules') },
                  { value: '地点', label: t('realmWorld.main.placesAndRelationships') },
                  { value: '角色', label: t('realmWorld.tabs.character') },
                ]}
                value={tab}
                onChange={setTab}
                label={t('realmWorld.main.worldEditingArea')}
              />
              {tab === '世界设定' ? (
                <div className="ws-form">
                  <label>
                    {t('realmWorld.main.worldName')}
                    <input
                      value={worlds[selected]!.title}
                      onChange={(e) => {
                        update('title', e.target.value);
                      }}
                    />
                  </label>
                  <label>
                    {t('realmWorld.main.genreAndThemes')}
                    <input
                      value={worlds[selected]!.genre}
                      onChange={(e) => {
                        update('genre', e.target.value);
                      }}
                    />
                  </label>
                  <label>
                    {t('realmWorld.main.worldOverview')}
                    <textarea
                      rows={6}
                      value={worlds[selected]!.description}
                      onChange={(e) => {
                        update('description', e.target.value);
                      }}
                    />
                  </label>
                </div>
              ) : tab === 'rules' ? (
                <section className="ws-form">
                  <label>
                    {t('realmWorld.notebook.rule')}
                    <textarea rows={5} value={worlds[selected]!.rule} onChange={e => update('rule', e.target.value)} />
                  </label>
                  <div className="rp-soft-panel">
                    <h2>{t('realmWorld.notebook.candidate')}</h2>
                    <p>{suggestion}</p>
                    <PreviewButton disabled={worlds[selected]!.rule.includes(suggestion)}
                      onClick={() => update('rule', [worlds[selected]!.rule, suggestion].filter(Boolean).join('\n'))}>
                      {t('realmWorld.notebook.use')}
                    </PreviewButton>
                  </div>
                </section>
              ) : tab === '地点' ? (
                <section className="ws-form">
                  <label>
                    {t('realmWorld.notebook.place')}
                    <input value={worlds[selected]!.place} onChange={e => update('place', e.target.value)} />
                  </label>
                  <label>
                    {t('realmWorld.notebook.geography')}
                    <textarea rows={5} value={worlds[selected]!.geography} onChange={e => update('geography', e.target.value)} />
                  </label>
                </section>
              ) : tab === '角色' ? (
                <section className="ws-character">
                  <div className="ws-character-avatar">
                    <Users size={37} />
                  </div>
                  <div>
                    <h2>{t('realmWorld.character.maintainCharacterSettings')}</h2>
                    <label>
                      {t('realmWorld.character.characterName')}
                      <input
                        value={worlds[selected]!.character}
                        onChange={(e) => {
                          update('character', e.target.value);
                        }}
                      />
                    </label>
                    <label>
                      {t('realmWorld.character.characterRoleAndStory')}
                      <textarea
                        value={worlds[selected]!.setting}
                        onChange={(e) => {
                          update('setting', e.target.value);
                        }}
                        rows={5}
                      />
                    </label>
                    <p>{t('realmWorld.character.theseAreCharacterSettingsWithinASample')}</p>
                  </div>
                </section>
              ) : (
                <section className="ws-form">
                  <p>{t('realmWorld.notebook.hint')}</p>
                  {[
                    [t('realmWorld.main.worldOverview'), worlds[selected]!.description],
                    [t('realmWorld.notebook.rules'), worlds[selected]!.rule],
                    [t('realmWorld.notebook.place'), worlds[selected]!.place, worlds[selected]!.geography],
                    [t('realmWorld.tabs.character'), worlds[selected]!.character, worlds[selected]!.setting],
                  ].map(([label, ...details]) => (
                    <article key={label}>
                      <h2>{label}</h2>
                      <p>{details.filter(Boolean).join(' · ') || t('realmWorld.notebook.empty')}</p>
                    </article>
                  ))}
                  <PreviewButton primary disabled={saved || !worlds[selected]!.title.trim()} onClick={() => {
                    setWorlds(items => items.map((world, i) => i === selected ? { ...world, isDraft: true } : world));
                    setSaved(true);
                  }}>
                    {saved ? t('realmWorld.main.sampleDraftKept') : t('realmWorld.main.saveSampleDraft')}
                  </PreviewButton>
                </section>
              )}
            </>
          ) : (
            <>
              <PreviewHeading
                title={
                  view === 'new'
                    ? t('realmWorld.main.startWithAnIdea')
                    : view === 'drafts'
                      ? t('realmWorld.main.creativeDrafts')
                      : t('realmWorld.main.yourWorldUnfoldingYourWay')
                }
                description={t('realmWorld.main.buildSettingsAndCharactersAndOrganizeImagination')}
              />
              <section className="ws-idea">
                <h2>{t('realmWorld.idea.whatKindOfWorldWouldYouLike')}</h2>
                <textarea
                  aria-label={t('realmWorld.idea.worldIdea')}
                  value={idea}
                  rows={3}
                  onChange={(e) => {
                    setIdea(e.target.value);
                  }}
                />
                <div>
                  <PreviewButton onClick={() => create('')}>{t('realmWorld.notebook.blank')}</PreviewButton>
                  <PreviewButton primary disabled={!idea.trim()} onClick={() => create(idea)}>
                    {t('realmWorld.idea.exploreThisIdea')}
                    <ArrowRight size={15} />
                  </PreviewButton>
                </div>
              </section>
              <div className="rp-collection-tools">
                <PreviewTabs
                  items={[
                    { value: '世界库', label: t('realmWorld.main.worldLibrary') },
                    { value: '草稿', label: t('realmWorld.tabs.drafts') },
                  ]}
                  value={view === 'drafts' ? '草稿' : '世界库'}
                  onChange={(x) => setView(x === '草稿' ? 'drafts' : 'library')}
                  label={t('realmWorld.main.worldCollection')}
                />
                <label className="rp-search">
                  <Search size={15} />
                  <input
                    aria-label={t('realmWorld.main.searchWorlds')}
                    placeholder={t('realmWorld.main.searchWorlds2')}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                    }}
                  />
                </label>
              </div>
              <div className="ws-worlds">
                {worlds.map(
                  (w, i) =>
                    matches(w) && (
                      <button
                        type="button"
                        key={i}
                        onClick={() => {
                          setSelected(i);
                          setSaved(false);
                          setTab('世界设定');
                        }}
                      >
                        <img src={w.image} alt={''} />
                        <div>
                          <span className="rp-badge">{w.isDraft
                            ? t('realmWorld.main.sampleDraft') : t('realmWorld.notebook.sampleWorld')}</span>
                          <h2>{w.title}</h2>
                          <p>{w.genre}</p>
                        </div>
                      </button>
                    ),
                )}
              </div>
              {!worlds.some(matches) && (
                <p className="rp-empty">{t('realmWorld.main.noMatchingSampleWorlds')}</p>
              )}
            </>
          )}
        </div>
      </div>
    </RemainingPreview>
  );
}
