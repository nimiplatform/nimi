import type { PreviewTranslate } from '../i18n/preview-messages.js';
import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useState } from 'react';
import { ArrowUp, BookOpen, FileText, Mic, Plus, Search, Settings, Shuffle, StickyNote } from 'lucide-react';
import type { RemainingPreviewMeta } from '../content/landing-content.remaining-apps.js';
import { PreviewButton } from './demo-third-party-shared.js';
import {
  PreviewHeading,
  PreviewNav,
  PreviewTabs,
  RemainingPreview,
} from './demo-remaining-shared.js';

const createSampleSources = (t: PreviewTranslate) => [
  {
    name: t('openNotebook.workspace.urbanGardensFieldNotesPdf'),
    type: t('openNotebook.workspace.pdfSampleSource'),
    text: t('openNotebook.workspace.communityGardensCanProvidePlacesToMeet'),
  },
  {
    name: t('openNotebook.workspace.aConversationAboutPublicSpace'),
    type: t('openNotebook.workspace.textSampleSource'),
    text: t('openNotebook.workspace.smallPublicSpacesBecomeUsefulWhenThey'),
  },
  {
    name: t('openNotebook.workspace.questionsForANeighborhoodWalk'),
    type: t('openNotebook.workspace.webSampleSource'),
    text: t('openNotebook.workspace.whoUsesThisPlaceWhatMakesPeople'),
  },
];
const sampleAnswer = (t: PreviewTranslate) =>
  t('openNotebook.workspace.theSampleSourcesConnectGardensWithThree');

/** Open Notebook's fern palette and Sources / Notes / Chat tri-column notebook. */
export function DemoOpenNotebookPreview({ content }: { content: RemainingPreviewMeta }) {
  const { t } = useAppPreviewLocale();
  const [view, setView] = useState('notebook');
  const [pane, setPane] = useState('Chat');
  const [selected, setSelected] = useState<number | null>(null);
  const sources = createSampleSources(t);
  const [included, setIncluded] = useState(() => sources.map(() => 'full'));
  const [keyword, setKeyword] = useState('');
  const [instructions, setInstructions] = useState(() => t('openNotebook.page.summary'));
  const modes = (
    <>
      <option value="full">{t('openNotebook.sources.full')}</option>
      <option value="insights">{t('openNotebook.sources.insights')}</option>
      <option value="exclude">{t('openNotebook.sources.exclude')}</option>
    </>
  );
  const matches = sources.map((source, i) => view === 'search'
    ? (source.name + source.text).toLowerCase().includes(keyword.toLowerCase())
    : included[i] !== 'exclude');
  const openSource = (index: number) => {
    setSelected(index);
    setView('notebook');
    setPane('Sources');
  };
  const [query, setQuery] = useState(() =>
    t('openNotebook.workspace.whatThemesConnectTheseSources'),
  );
  const [asked, setAsked] = useState(false);
  const [notes, setNotes] = useState(() => [
    {
      title: t('openNotebook.workspace.questionsToTakeOnAWalk'),
      body: t('openNotebook.workspace.whoIsThisPlaceForWhatInvites'),
    },
  ]);
  const [activeNote, setActiveNote] = useState(0);
  const [saved, setSaved] = useState(false);
  const nav = [
    { id: 'sources', label: t('openNotebook.navigation.sources'), Icon: FileText },
    { id: 'notebook', label: t('openNotebook.workspace.notebooks'), Icon: BookOpen },
    { id: 'search', label: t('openNotebook.workspace.askAndSearch'), Icon: Search },
    { id: 'podcasts', label: t('openNotebook.workspace.podcasts'), Icon: Mic },
    { id: 'transformations', label: t('openNotebook.navigation.transformations'), Icon: Shuffle },
    { id: 'settings', label: t('openNotebook.workspace.settings'), Icon: Settings },
  ];
  const saveAnswer = () => {
    setNotes((v) => [
      ...v,
      { title: t('openNotebook.workspace.themesAcrossTheSources'), body: sampleAnswer(t) },
    ]);
    setSaved(false);
    setActiveNote(notes.length);
    setPane('Notes');
  };
  return (
    <RemainingPreview content={content} kind="notebook">
      <div className="rp-shell">
        <PreviewNav
          content={content}
          items={nav}
          active={view}
          onSelect={(id) => {
            setView(id);
            if (id === 'sources') setPane('Sources');
            if (id === 'search') setPane('Chat');
          }}
        />
        <div role="region" aria-label={content.name} className="rp-main nb-main">
          <PreviewHeading
            title={
              view === 'transformations'
                ? t('openNotebook.navigation.transformations')
                : view === 'search'
                  ? t('openNotebook.workspace.askAndSearch')
                  : view === 'podcasts'
                ? t('openNotebook.main.podcasts2')
                : view === 'settings'
                  ? t('openNotebook.main.settings2')
                  : t('openNotebook.main.aMoreWelcomingCity')
            }
            description={t('openNotebook.main.sampleNotebook3Sources')}
          />
          {view === 'search' || view === 'transformations' ? (
            <section className="rp-page">
              {view === 'search' ? (
                <label>
                  {t('openNotebook.sources.keyword')}
                  <input type="search" value={keyword} onChange={(event) => setKeyword(event.target.value)} />
                </label>
              ) : (
                <label>
                  {t('openNotebook.page.instructions')}
                  <textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} />
                </label>
              )}
              {view === 'transformations' && <p>{t('openNotebook.page.transformationsHint')}</p>}
              <div className="nb-matches">
                {!matches.some(Boolean) && <p>{t('openNotebook.sources.noResults')}</p>}
                {sources.map((source, i) => matches[i] && (
                  <PreviewButton key={source.name} onClick={() => openSource(i)}>
                    <FileText size={16} /> {source.name}
                  </PreviewButton>
                ))}
              </div>
              <PreviewButton primary onClick={() => { setView('notebook'); setPane('Chat'); }}>
                {t('openNotebook.chat.chat')}
              </PreviewButton>
            </section>
          ) : view === 'podcasts' ? (
            <section className="rp-page">
              <div className="nb-podcast">
                <Mic size={35} />
                <h2>{t('openNotebook.page.turnYourResearchIntoAConversation')}</h2>
                <p>{t('openNotebook.page.inTheFullAppPlanAndProduce')}</p>
                <label>
                  {t('openNotebook.page.episodeLanguage')}
                  <select><option>{t('openNotebook.page.english')}</option><option>{t('openNotebook.page.chinese')}</option></select>
                </label>
                {[1, 2].map((number) => (
                  <label key={number}>
                    {t('openNotebook.page.speaker', { number })}
                    <select defaultValue={number}>
                      <option value="1">{t('openNotebook.page.voices.host')}</option>
                      <option value="2">{t('openNotebook.page.voices.guest')}</option>
                    </select>
                  </label>
                ))}
                <label>
                  {t('openNotebook.page.episodeBrief')}
                  <textarea
                    defaultValue={t('openNotebook.page.aShortDiscussionAboutCommunityGardensAnd')}
                    rows={4}
                  />
                </label>
                <PreviewButton
                  onClick={() => {
                    setView('notebook');
                    setPane('Notes');
                  }}
                >
                  {t('openNotebook.page.returnToSampleNotes')}
                </PreviewButton>
              </div>
            </section>
          ) : view === 'settings' ? (
            <section className="rp-page">
              <h2>{t('openNotebook.page.notebookPreferences')}</h2>
              <label>
                {t('openNotebook.page.exampleSourceLanguage')}
                <select defaultValue="English">
                  <option value="English">{t('openNotebook.page.english')}</option>
                  <option value="中文">{t('openNotebook.page.chinese')}</option>
                </select>
              </label>
              <p>{t('openNotebook.page.modelsAreSelectedThroughNimiAiConfiguration')}</p>
            </section>
          ) : (
            <>
              <div className="nb-mobile-tabs">
                <PreviewTabs
                  items={[
                    { value: 'Sources', label: t('openNotebook.tabs.sources') },
                    { value: 'Notes', label: t('openNotebook.tabs.notes') },
                    { value: 'Chat', label: t('openNotebook.tabs.chat') },
                  ]}
                  value={pane}
                  onChange={setPane}
                  label={t('openNotebook.main.notebookPanels')}
                />
              </div>
              <div className="nb-columns">
                <section data-active={pane === 'Sources'} className="nb-sources">
                  <div className="nb-column-heading">
                    <h2>
                      <FileText size={17} />
                      {t('openNotebook.sources.sources')}
                    </h2>
                    <span>{createSampleSources(t).length}</span>
                  </div>
                  <p className="tp-muted">
                    {t('openNotebook.sources.chooseWhichExampleSourcesToInclude')}
                  </p>
                  <select
                    aria-label={t('openNotebook.sources.bulk')}
                    value=""
                    onChange={(event) => setIncluded(sources.map(() => event.target.value))}
                  >
                    <option disabled value="">{t('openNotebook.sources.bulk')}</option>
                    {modes}
                  </select>
                  {sources.map((source, i) => (
                    <div className="nb-source" key={source.name}>
                      <select
                        aria-label={t('openNotebook.sources.include', { sourceName: source.name })}
                        value={included[i]}
                        onChange={(event) => setIncluded(included.map((mode, index) => i === index ? event.target.value : mode))}
                      >
                        {modes}
                      </select>
                      <button
                        type="button"
                        aria-expanded={selected === i}
                        onClick={() => setSelected(selected === i ? null : i)}
                      >
                        <strong>{source.name}</strong>
                        <small>{source.type}</small>
                      </button>
                      {selected === i && <p>{source.text}</p>}
                    </div>
                  ))}
                </section>
                <section data-active={pane === 'Notes'} className="nb-notes">
                  <div className="nb-column-heading">
                    <h2>
                      <StickyNote size={17} />
                      {t('openNotebook.notes.notes')}
                    </h2>
                    <button
                      type="button"
                      aria-label={t('openNotebook.notes.addSampleNote')}
                      onClick={() => {
                        setNotes((v) => [
                          ...v,
                          { title: t('openNotebook.notes.untitledNote'), body: '' },
                        ]);
                        setActiveNote(notes.length);
                        setSaved(false);
                      }}
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                  <div className="nb-note-list">
                    {notes.map((n, i) => (
                      <button
                        type="button"
                        key={i}
                        aria-pressed={activeNote === i}
                        onClick={() => {
                          setActiveNote(i);
                          setSaved(false);
                        }}
                      >
                        {n.title || t('openNotebook.notes.untitledNote')}
                      </button>
                    ))}
                  </div>
                  <label>
                    {t('openNotebook.notes.noteTitle')}
                    <input
                      value={notes[activeNote]!.title}
                      onChange={(e) => {
                        setNotes((v) =>
                          v.map((n, i) => (i === activeNote ? { ...n, title: e.target.value } : n)),
                        );
                        setSaved(false);
                      }}
                    />
                  </label>
                  <label>
                    {t('openNotebook.notes.noteContent')}
                    <textarea
                      rows={7}
                      value={notes[activeNote]!.body}
                      onChange={(e) => {
                        setNotes((v) =>
                          v.map((n, i) => (i === activeNote ? { ...n, body: e.target.value } : n)),
                        );
                        setSaved(false);
                      }}
                    />
                  </label>
                  <PreviewButton onClick={() => setSaved(true)}>
                    {saved
                      ? t('openNotebook.notes.keptInThisPreview')
                      : t('openNotebook.notes.saveSampleNote')}
                  </PreviewButton>
                </section>
                <section data-active={pane === 'Chat'} className="nb-chat">
                  <div className="nb-column-heading">
                    <h2>
                      <BookOpen size={17} />
                      {t('openNotebook.chat.chat')}
                    </h2>
                    <span>{t('openNotebook.chat.sampleSession')}</span>
                  </div>
                  <div className="nb-conversation">
                    {asked ? (
                      <article>
                        <h3>{t('openNotebook.chat.themesAcrossTheSources')}</h3>
                        <p>{sampleAnswer(t)}</p>
                        <small>
                          {t('openNotebook.chat.prewrittenExampleAnswerSampleSources13')}
                        </small>
                        <div className="nb-citations">
                          {sources.map((source, i) => (
                            <button type="button" key={source.name} aria-label={t('openNotebook.sources.cite', { number: i + 1 })} onClick={() => openSource(i)}>
                              [{i + 1}] {source.name}
                            </button>
                          ))}
                        </div>
                        <PreviewButton onClick={saveAnswer}>
                          <StickyNote size={14} />
                          {t('openNotebook.chat.saveAsNote')}
                        </PreviewButton>
                      </article>
                    ) : (
                      <div className="nb-empty">
                        <BookOpen size={33} />
                        <h2>{t('openNotebook.chat.letYourSourcesStartAConversation')}</h2>
                        <p>{t('openNotebook.chat.askAQuestionConnectIdeasAndKeep')}</p>
                      </div>
                    )}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      setAsked(true);
                    }}
                  >
                    <textarea
                      aria-label={t('openNotebook.chat.notebookQuestion')}
                      value={query}
                      rows={3}
                      onChange={(e) => {
                        setQuery(e.target.value);
                      }}
                    />
                    <div>
                      <span>
                        {included.filter((mode) => mode !== 'exclude').length}{' '}
                        {t('openNotebook.chat.sampleSourcesSelected')}
                      </span>
                      <button
                        type="submit"
                        aria-label={t('openNotebook.chat.showSampleNotebookAnswer')}
                        disabled={!query.trim() || !included.some((mode) => mode !== 'exclude')}
                      >
                        <ArrowUp size={18} />
                      </button>
                    </div>
                    <small>{t('openNotebook.chat.thePreviewShowsASavedExampleSource')}</small>
                  </form>
                </section>
              </div>
            </>
          )}
        </div>
      </div>
    </RemainingPreview>
  );
}
