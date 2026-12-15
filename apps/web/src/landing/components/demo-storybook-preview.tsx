import type { PreviewTranslate } from '../i18n/preview-messages.js';
import type { PreviewScreen } from '../content/demo-navigation.js';
import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Compass,
  Feather,
  FileText,
  Footprints,
  GitBranch,
  MessageCircle,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { AmbientBackground, Button } from '@nimiplatform/kit/ui';
import {
  ModelConfigAIConfigSurface,
  type ModelConfigAIConfigSurfaceProps,
  type ModelConfigCopy,
} from '@nimiplatform/kit/features/model-config';
import type {
  HeroDemoStorybookChoice,
  HeroDemoStorybookNode,
  HeroDemoStorybookPreview,
  HeroDemoStorybookStory,
} from '../content/landing-content.js';

/**
 * Interactive replica of the Storybook shell (nimiapp-storybook
 * src/storybook/ui): the 218px sidebar, the Play library (发现故事 / 我的足迹),
 * the reader with authored branching, checkpoints, the 我的故事线 journal and
 * the improv talk form, the Studio home + intake, and the settings page. The
 * markup mounts the app's own `sb-*` class names on the stylesheet ported in
 * demo-storybook.css. The authored library and runs are mock data from the
 * landing content; the Runtime-generated in-character replies are scripted.
 */

type Surface = 'play' | 'studio';
type LibraryFilter = 'all' | 'continue';
type PlayView = { screen: 'library'; filter: LibraryFilter } | { screen: 'run'; runId: string };
type StudioView = 'projects' | 'intake' | { work: number };
type ExperienceDraft = { title: string; summary: string; context: string; role: string };
type IntakeDraft = { name: string; text: string; direction: string | null };

type TranscriptEntry = {
  seq: number;
  kind: 'enter-node' | 'choice' | 'free-text' | 'source-turn';
  detail: string;
  text?: string;
  nodeId: string;
};

type RunSnapshot = {
  currentNodeId: string;
  status: 'active' | 'ended';
  endingId?: string;
  connection: number;
  transcript: TranscriptEntry[];
};

type Checkpoint = { id: string; label: string; snapshot: RunSnapshot };

type DemoRun = RunSnapshot & {
  id: string;
  storyId: string;
  updatedAt: number;
  checkpoints: Checkpoint[];
  forkedFrom?: { runId: string; nodeId: string };
};

const IMPROV_REPLY_MS = 1400;
const NOTICE_MS = 6_000;
let seed = 0;
const mintId = (prefix: string) => `${prefix}-${(seed += 1).toString(36)}`;

/* ------------------------------------------------------------------------ */
/* Run helpers (mirror engine/run.ts + play-session.ts semantics)            */
/* ------------------------------------------------------------------------ */

function nodeOf(story: HeroDemoStorybookStory, nodeId: string): HeroDemoStorybookNode {
  return story.nodes.find((node) => node.id === nodeId) ?? story.nodes[0]!;
}

function appendEntry(
  transcript: TranscriptEntry[],
  entry: Omit<TranscriptEntry, 'seq'>,
): TranscriptEntry[] {
  return [...transcript, { ...entry, seq: (transcript.at(-1)?.seq ?? 0) + 1 }];
}

function startSnapshot(story: HeroDemoStorybookStory): RunSnapshot {
  const first = story.nodes[0]!;
  return {
    currentNodeId: first.id,
    status: 'active',
    connection: 0,
    transcript: appendEntry([], { kind: 'enter-node', detail: first.title, nodeId: first.id }),
  };
}

function applyChoice(
  story: HeroDemoStorybookStory,
  snapshot: RunSnapshot,
  choice: HeroDemoStorybookChoice,
): RunSnapshot {
  const from = nodeOf(story, snapshot.currentNodeId);
  const target = nodeOf(story, choice.targetNodeId);
  let transcript = appendEntry(snapshot.transcript, {
    kind: 'choice',
    detail: choice.label,
    nodeId: from.id,
  });
  transcript = appendEntry(transcript, {
    kind: 'enter-node',
    detail: target.title,
    nodeId: target.id,
  });
  return {
    currentNodeId: target.id,
    status: target.ending ? 'ended' : 'active',
    endingId: target.ending ? target.id : undefined,
    connection: snapshot.connection + (choice.trust ?? 0),
    transcript,
  };
}

function advance(
  run: DemoRun,
  story: HeroDemoStorybookStory,
  choice: HeroDemoStorybookChoice,
  now: number,
): DemoRun {
  const checkpoint: Checkpoint = {
    id: mintId('checkpoint'),
    label: choice.label,
    snapshot: {
      currentNodeId: run.currentNodeId,
      status: run.status,
      endingId: run.endingId,
      connection: run.connection,
      transcript: run.transcript,
    },
  };
  return {
    ...run,
    ...applyChoice(story, run, choice),
    updatedAt: now,
    checkpoints: [...run.checkpoints, checkpoint],
  };
}

function fork(run: DemoRun, checkpointId: string, now: number): DemoRun | null {
  const index = run.checkpoints.findIndex((point) => point.id === checkpointId);
  const point = run.checkpoints[index];
  if (!point) return null;
  return {
    id: mintId('run'),
    storyId: run.storyId,
    ...point.snapshot,
    updatedAt: now,
    checkpoints: run.checkpoints.slice(0, index),
    forkedFrom: { runId: run.id, nodeId: point.snapshot.currentNodeId },
  };
}

function beginStory(story: HeroDemoStorybookStory, now: number): DemoRun {
  return {
    id: mintId('run'),
    storyId: story.id,
    ...startSnapshot(story),
    updatedAt: now,
    checkpoints: [],
  };
}

function seedRuns(content: HeroDemoStorybookPreview, now: number): DemoRun[] {
  return content.runs.flatMap((seedRun) => {
    const story = content.stories.find((candidate) => candidate.id === seedRun.storyId);
    if (!story) return [];
    let run: DemoRun = { ...beginStory(story, now), id: seedRun.id };
    for (const choiceId of seedRun.path) {
      const choice = nodeOf(story, run.currentNodeId).choices.find(
        (candidate) => candidate.id === choiceId,
      );
      if (choice) run = advance(run, story, choice, now);
    }
    return [{ ...run, updatedAt: now - seedRun.minutesAgo * 60_000 }];
  });
}

function relativeDate(timestamp: number, now: number, locale: string): string {
  const elapsed = now - timestamp;
  if (!Number.isFinite(elapsed)) return '';
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (elapsed < 60_000) return relative.format(0, 'second');
  if (elapsed < 3_600_000) return relative.format(-Math.floor(elapsed / 60_000), 'minute');
  if (elapsed < 86_400_000) return relative.format(-Math.floor(elapsed / 3_600_000), 'hour');
  return new Date(timestamp).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

/* ------------------------------------------------------------------------ */
/* Root                                                                       */
/* ------------------------------------------------------------------------ */

export function DemoStorybookPreview({ content, screen }: { content: HeroDemoStorybookPreview; screen?: PreviewScreen }) {
  const { t } = useAppPreviewLocale();
  const [now] = useState(() => Date.now());
  const [surface, setSurface] = useState<Surface>('play');
  const [runs, setRuns] = useState<DemoRun[]>(() => {
    const seeded = seedRuns(content, now);
    if (screen !== 'discovery') return seeded;
    const train = content.stories.find(story => story.id === 'last-train')!;
    return [beginStory(train, now), ...seeded];
  });
  const [playView, setPlayView] = useState<PlayView>(() => screen === 'discovery'
    ? { screen: 'run', runId: runs[0]!.id }
    : { screen: 'library', filter: 'all' });
  const [studioView, setStudioView] = useState<StudioView>('projects');
  const [works, setWorks] = useState<ExperienceDraft[]>([]);
  const [intake, setIntake] = useState<IntakeDraft>({ name: '', text: '', direction: content.intakeDirections[0] ?? null });
  const [settings, setSettings] = useState(false);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notice = useCallback((text: string) => {
    setNoticeText(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNoticeText(null), NOTICE_MS);
  }, []);
  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  const reading = !settings && surface === 'play' && playView.screen === 'run';
  const library = (filter: LibraryFilter) => {
    setSettings(false);
    setSurface('play');
    setPlayView({ screen: 'library', filter });
  };
  const openSettings = () => setSettings(true);
  const openRun = (runId: string) => {
    setSettings(false);
    setSurface('play');
    setPlayView({ screen: 'run', runId });
  };
  const startStory = (story: HeroDemoStorybookStory) => {
    const run = beginStory(story, Date.now());
    setRuns((current) => [run, ...current]);
    openRun(run.id);
  };
  const updateRun = (next: DemoRun) =>
    setRuns((current) => current.map((run) => (run.id === next.id ? next : run)));
  const forkRun = (run: DemoRun, checkpointId: string) => {
    const next = fork(run, checkpointId, Date.now());
    if (!next) return;
    setRuns((current) => [next, ...current]);
    openRun(next.id);
  };

  const navActive = (target: 'all' | 'continue' | 'studio') => {
    if (settings) return false;
    if (target === 'studio') return surface === 'studio';
    return surface === 'play' && playView.screen === 'library' && playView.filter === target;
  };

  return (
    <div
      className="demo-storybook-root"
      data-demo-storybook-root="true"
      data-demo-owns-scroll="true"
      data-demo-interactive="true"
      data-storybook-surface={settings ? 'settings' : surface}
      data-storybook-screen={
        settings ? 'settings' : surface === 'play' ? playView.screen : typeof studioView === 'object' ? 'work' : studioView
      }
    >
      <AmbientBackground variant="mesh" className="app-shell">
        <div className="app-shell__body">
          <div className={`sb-app${reading ? ' sb-app--reading' : ''}`} data-testid="storybook-app">
            {!reading && (
              <aside className="sb-sidebar">
                <button
                  type="button"
                  className="sb-brand"
                  onClick={() => library('all')}
                  aria-label={t('storybook.sidebar.storybookLibrary')}
                >
                  <BookOpen size={27} strokeWidth={1.6} />
                  <span>
                    {t('storybook.sidebar.storybook')}
                    <span className="sb-brand-dot">{'.'}</span>
                  </span>
                </button>
                <div className="sb-sidebar-label">{t('storybook.sidebar.yourStoryUniverse')}</div>
                <nav className="sb-nav" aria-label={t('storybook.nav.primaryNavigation')}>
                  <button
                    type="button"
                    aria-current={navActive('all') ? 'page' : undefined}
                    className={navActive('all') ? 'is-active' : ''}
                    data-testid="surface-play"
                    onClick={() => library('all')}
                  >
                    <Compass size={19} />
                    {t('storybook.nav.discoverStories')}
                  </button>
                  <button
                    type="button"
                    aria-current={navActive('continue') ? 'page' : undefined}
                    className={navActive('continue') ? 'is-active' : ''}
                    onClick={() => library('continue')}
                  >
                    <Footprints size={19} />
                    {t('storybook.nav.myJourneys')}
                  </button>
                  <div className="sb-nav-divider" />
                  <button
                    type="button"
                    aria-current={navActive('studio') ? 'page' : undefined}
                    className={navActive('studio') ? 'is-active' : ''}
                    data-testid="surface-studio"
                    onClick={() => {
                      setSettings(false);
                      setSurface('studio');
                    }}
                  >
                    <Feather size={19} />
                    {t('storybook.nav.studio')}
                  </button>
                </nav>
                <div className="sb-sidebar-note">
                  <span>{t('storybook.sidebar.thereIsNoSingleWayToRead')}</span>
                  <p>
                    {t('storybook.sidebar.thePathYouTake')}
                    <br />
                    {t('storybook.sidebar.becomesYourStory')}
                  </p>
                  <BookOpen size={22} strokeWidth={1} />
                </div>
                <div className="sb-sidebar-bottom">
                  <button type="button" className="sb-settings-link" onClick={openSettings}>
                    <Settings2 size={18} />
                    {t('storybook.sidebar.settingsAndAi')}
                    <ArrowUpRight size={14} />
                  </button>
                  <span className="sb-connection">
                    <i className="is-connected" />
                    {content.settings.accountName}
                    <span>{t('storybook.sidebar.preAlpha')}</span>
                  </span>
                </div>
              </aside>
            )}
            <div className="sb-main" role="region" aria-label={t('storybook.sidebar.storybook')}>
              {settings ? (
                <SettingsPage content={content} onClose={() => setSettings(false)} />
              ) : surface === 'play' ? (
                playView.screen === 'library' ? (
                  <PlayHome
                    content={content}
                    filter={playView.filter}
                    runs={runs}
                    now={now}
                    onStart={startStory}
                    onResume={openRun}
                    onHostOnly={() => notice(content.demo.hostOnly)}
                  />
                ) : (
                  <PlayRun
                    key={playView.runId}
                    content={content}
                    run={runs.find((run) => run.id === playView.runId) ?? null}
                    runs={runs}
                    onUpdate={updateRun}
                    onFork={forkRun}
                    onRestart={startStory}
                    onExit={() => library('all')}
                    onOpenSettings={openSettings}
                  />
                )
              ) : studioView === 'projects' ? (
                <StudioHome
                  content={content}
                  now={now}
                  works={works}
                  onEditWork={work => setStudioView({ work })}
                  onNewWork={() => {
                    setStudioView({ work: works.length });
                    setWorks([...works, {
                      title: t('storybook.work.seed'),
                      summary: '',
                      context: '',
                      role: t('storybook.work.companion'),
                    }]);
                  }}
                  onNewProject={() => setStudioView('intake')}
                  onHostOnly={() => notice(content.demo.hostOnly)}
                />
              ) : typeof studioView === 'object' ? (
                <WorkEditor
                  draft={works[studioView.work]!}
                  onChange={draft => setWorks(works.map((work, i) => i === studioView.work ? draft : work))}
                  onBack={() => setStudioView('projects')}
                />
              ) : (
                <StudioIntake
                  content={content}
                  draft={intake}
                  onChange={setIntake}
                  onCancel={() => setStudioView('projects')}
                  onHostOnly={() => notice(content.demo.hostOnly)}
                />
              )}
            </div>
          </div>
          {noticeText && (
            <div className="demo-storybook-notice" role="status" data-demo-storybook-notice="true">
              <span>{noticeText}</span>
              <button type="button" onClick={() => setNoticeText(null)}>
                {content.demo.dismiss}
              </button>
            </div>
          )}
        </div>
      </AmbientBackground>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Play: library                                                              */
/* ------------------------------------------------------------------------ */

function PlayHome({
  content,
  filter,
  runs,
  now,
  onStart,
  onResume,
  onHostOnly,
}: {
  content: HeroDemoStorybookPreview;
  filter: LibraryFilter;
  runs: DemoRun[];
  now: number;
  onStart: (story: HeroDemoStorybookStory) => void;
  onResume: (runId: string) => void;
  onHostOnly: () => void;
}) {
  const { previewLang, t } = useAppPreviewLocale();
  const [query, setQuery] = useState(() => '');
  const [genre, setGenre] = useState('全部');
  const stories = content.stories;
  const featured = stories[0];
  const storyOf = (run: DemoRun) => stories.find((story) => story.id === run.storyId);
  const activeRuns = runs.filter((run) => run.status === 'active');
  const q = query.trim().toLocaleLowerCase();
  const matchingRuns = (filter === 'continue' ? runs : activeRuns).filter((run) => {
    const story = storyOf(run);
    return (
      story &&
      [story.title, story.subtitle, ...story.cast.map((member) => member.name)]
        .join(' ')
        .toLocaleLowerCase()
        .includes(q)
    );
  });
  const genres = ['全部', ...new Set(stories.flatMap((story) => story.themes.slice(0, 1)))];
  const visible = stories.filter(
    (story) =>
      (genre === '全部' || story.themes.includes(genre)) &&
      `${story.title} ${story.subtitle}`.toLowerCase().includes(query.toLowerCase()),
  );
  const shownRuns = filter === 'continue' ? matchingRuns : matchingRuns.slice(0, 2);

  return (
    <div className="sb-library sb-page">
      <header className="sb-page-top">
        <span className="sb-eyebrow">
          {filter === 'continue'
            ? t('storybook.playHome.thePathsYouHaveTaken')
            : t('storybook.playHome.aLittleEscapeADifferentYou')}
        </span>
        <div className="sb-library-header-actions">
          <label className="sb-search">
            <Search size={15} />
            <input
              aria-label={t('storybook.playHome.searchCharactersWorldsOrWorks')}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder={t('storybook.playHome.searchCharactersWorldsOrWorks2')}
            />
          </label>
          <button type="button" className="sb-quiet-button" onClick={onHostOnly}>
            <Upload size={15} />
            {t('storybook.playHome.importCharactersOrWorks')}
          </button>
        </div>
      </header>
      <div className="sb-page-heading">
        <div>
          <h1>
            {filter === 'continue'
              ? t('storybook.playHome.theStoriesYouVeWalkedThrough')
              : t('storybook.playHome.theNextPageIsYours')}
          </h1>
          <p>
            {filter === 'continue'
              ? t('storybook.playHome.everyChoiceLeavesAPathThatIs')
              : t('storybook.playHome.enterAnotherWorldAndLeaveAStory')}
          </p>
        </div>
        {filter === 'all' && (
          <span className="sb-library-count">
            {stories.length.toString().padStart(2, '0')}{' '}
            <span>{t('storybook.playHome.worldsWaitingToUnfold')}</span>
          </span>
        )}
      </div>
      {filter === 'all' && (
        <section className="sb-import-invitation">
          <div>
            <span className="sb-eyebrow">{t('storybook.playHome.yourCharactersYourWorlds')}</span>
            <h2>{t('storybook.playHome.oneCharacterCardCanOpenNewPossibilities')}</h2>
            <p>{t('storybook.playHome.bringAFavoriteCharacterWorldMaterialOr')}</p>
          </div>
          <button type="button" className="sb-primary" onClick={onHostOnly}>
            <Upload size={17} />
            {t('storybook.playHome.bringInAWorld')}
          </button>
        </section>
      )}
      {filter === 'all' && featured && (
        <section className="sb-featured" style={{ backgroundImage: `url(${featured.cover})` }}>
          <div className="sb-featured-shade" />
          <div className="sb-featured-copy">
            <span className="sb-featured-kicker">
              <span />
              {t('storybook.playHome.startHereStoryNo01')}
            </span>
            <div className="sb-featured-genre">{featured.themes.join(' / ')}</div>
            <h2>{featured.title}</h2>
            <p>{featured.subtitle}</p>
            <div className="sb-featured-meta">
              <span>
                <BookOpen size={14} />
                {featured.nodes.length} {t('storybook.playHome.scenes')}
              </span>
              <span>
                <GitBranch size={14} />
                {featured.endings.length} {t('storybook.playHome.endings')}
              </span>
            </div>
            <button
              type="button"
              className="sb-primary sb-primary--cream"
              onClick={() => onStart(featured)}
            >
              {t('storybook.playHome.openTheStory')}
              <ArrowRight size={17} />
            </button>
          </div>
          <span className="sb-featured-caption">{featured.role}</span>
        </section>
      )}
      {(filter === 'continue' || activeRuns.length > 0) && (
        <section className="sb-footprints">
          <div className="sb-section-title">
            <h2>
              {filter === 'continue'
                ? t('storybook.playHome.yourStoryJourneys')
                : t('storybook.playHome.theStoryIsWaiting')}
            </h2>
            <span>
              {filter === 'continue'
                ? t('storybook.library.experienceCount', { count: matchingRuns.length })
                : t('storybook.playHome.continueFromYourLastChoice')}
            </span>
          </div>
          {shownRuns.map((run) => {
            const story = storyOf(run);
            if (!story) return null;
            const node = nodeOf(story, run.currentNodeId);
            return (
              <button
                type="button"
                className="sb-resume"
                key={run.id}
                onClick={() => onResume(run.id)}
              >
                <img src={story.cover} alt={''} />
                <span>
                  <strong>{story.title}</strong>
                  <small>
                    {node.title}
                    {run.forkedFrom ? t('storybook.playHome.anotherPath') : ''}
                  </small>
                </span>
                <span className="sb-resume-time">
                  {relativeDate(run.updatedAt, now, previewLang)}
                </span>
                <span className="sb-resume-action">
                  {run.status === 'ended'
                    ? t('storybook.playHome.revisitTheEnding')
                    : t('storybook.playHome.continueStory')}
                  <ArrowRight size={16} />
                </span>
              </button>
            );
          })}
          {filter === 'continue' && q && runs.length > 0 && matchingRuns.length === 0 && (
            <p className="sb-muted" role="status">
              {t('storybook.playHome.noMatchingJourneysTryADifferentName')}
            </p>
          )}
        </section>
      )}
      {filter === 'all' && (
        <section>
          <div className="sb-section-title">
            <h2>{t('storybook.playHome.chooseAWorldAndStayAWhile')}</h2>
            <span>{t('storybook.playHome.selectedOriginals')}</span>
          </div>
          <div className="sb-library-tools">
            <div className="sb-filter-row" aria-label={t('storybook.playHome.storyGenres')}>
              {genres.map((item) => (
                <button
                  type="button"
                  key={item}
                  onClick={() => setGenre(item)}
                  className={genre === item ? 'is-active' : ''}
                  aria-pressed={genre === item}
                >
                  {item === '全部' ? t('storybook.playHome.allStories') : item}
                </button>
              ))}
            </div>
          </div>
          <div className="sb-book-grid">
            {visible.map((story, index) => (
              <button
                type="button"
                className="sb-book"
                key={story.id}
                onClick={() => onStart(story)}
              >
                <div className={`sb-book-art sb-book-art--${index % 3}`}>
                  <img src={story.cover} alt={''} />
                  <span className="sb-book-origin">
                    {t('storybook.playHome.storybookOriginal')}
                  </span>
                  <span className="sb-book-open">
                    <ArrowRight size={18} />
                  </span>
                </div>
                <div className="sb-book-body">
                  <div className="sb-book-themes">{story.themes.join(' · ')}</div>
                  <h3>{story.title}</h3>
                  <p>{story.subtitle}</p>
                  <div className="sb-book-footer">
                    <span>
                      <GitBranch size={13} />
                      {story.endings.length} {t('storybook.playHome.endings')}
                    </span>
                    <span>{story.role}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
          {visible.length === 0 && (
            <div className="sb-empty">
              <Search size={24} />
              <p>{t('storybook.playHome.noStoryFoundTryAnotherWord')}</p>
            </div>
          )}
        </section>
      )}
      <footer className="sb-page-footer">
        <BookOpen size={14} />
        <span>{t('storybook.playHome.theWorldYouBringWillChangeThrough')}</span>
        <span>{t('storybook.playHome.poweredByNimi')}</span>
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Play: reader                                                               */
/* ------------------------------------------------------------------------ */

function PlayRun({
  content,
  run,
  runs,
  onUpdate,
  onFork,
  onRestart,
  onExit,
  onOpenSettings,
}: {
  content: HeroDemoStorybookPreview;
  run: DemoRun | null;
  runs: DemoRun[];
  onUpdate: (run: DemoRun) => void;
  onFork: (run: DemoRun, checkpointId: string) => void;
  onRestart: (story: HeroDemoStorybookStory) => void;
  onExit: () => void;
  onOpenSettings: () => void;
}) {
  const { t } = useAppPreviewLocale();
  const [freeText, setFreeText] = useState(() => '');
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [talk, setTalk] = useState(false);
  const [fontSize, setFontSize] = useState(19);
  const [night, setNight] = useState(false);
  const [showReading, setShowReading] = useState(false);
  const journal = useRef<HTMLDialogElement>(null);
  const storyRef = useRef<HTMLElement>(null);
  const replyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replyIndex = useRef(0);
  const story = run
    ? (content.stories.find((candidate) => candidate.id === run.storyId) ?? null)
    : null;
  const node = run && story ? nodeOf(story, run.currentNodeId) : null;

  useEffect(() => {
    storyRef.current?.scrollIntoView({ behavior: 'instant', block: 'start' });
  }, [run?.currentNodeId]);
  useEffect(
    () => () => {
      if (replyTimer.current) clearTimeout(replyTimer.current);
    },
    [],
  );

  if (!run || !story || !node) {
    return (
      <div className="sb-page sb-empty">
        <BookOpen size={30} />
        <h2>{t('storybook.playRun.thisStoryCannotBeOpenedRightNow')}</h2>
        <p>{t('storybook.playRun.yourProgressRemainsOnThisDeviceImport')}</p>
        <button type="button" className="sb-primary" onClick={onExit}>
          {t('storybook.playRun.backToTheLibrary')}
        </button>
      </div>
    );
  }

  const choices = node.choices;
  const checkpoints = run.checkpoints;
  const currentTurnStart =
    run.transcript
      .slice()
      .reverse()
      .find((entry) => entry.kind === 'enter-node')?.seq ?? 0;
  const conversation = run.transcript.filter(
    (entry) =>
      entry.seq > currentTurnStart && (entry.kind === 'source-turn' || entry.kind === 'free-text'),
  );
  const ended = run.status === 'ended';
  const discovered = new Set(
    runs
      .filter((other) => other.storyId === run.storyId && other.status === 'ended')
      .map((other) => other.endingId),
  );
  const endingCount = story.endings.length;
  const progress = ended
    ? 100
    : Math.min(
        100,
        Math.round(
          (new Set(
            run.transcript
              .filter((entry) => entry.kind === 'enter-node')
              .map((entry) => entry.nodeId),
          ).size /
            story.nodes.length) *
            100,
        ),
      );

  function choose(choice: HeroDemoStorybookChoice) {
    if (busy) return;
    onUpdate(advance(run!, story!, choice, Date.now()));
    setNoticeText(null);
    setFreeText('');
    setTalk(false);
  }

  function sendFreeText() {
    const text = freeText.trim();
    if (!text || busy || ended) return;
    const speaker = node!.speaker || t('storybook.sendFreeText.theStoryResponds');
    const nodeId = node!.id;
    const withQuestion: DemoRun = {
      ...run!,
      updatedAt: Date.now(),
      transcript: appendEntry(run!.transcript, {
        kind: 'free-text',
        detail: t('storybook.sendFreeText.you'),
        text,
        nodeId,
      }),
    };
    onUpdate(withQuestion);
    setFreeText('');
    setNoticeText(null);
    setBusy(true);
    const reply = content.improvReplies[replyIndex.current % content.improvReplies.length] ?? '';
    replyIndex.current += 1;
    replyTimer.current = setTimeout(() => {
      onUpdate({
        ...withQuestion,
        updatedAt: Date.now(),
        transcript: appendEntry(withQuestion.transcript, {
          kind: 'source-turn',
          detail: speaker,
          text: reply,
          nodeId,
        }),
      });
      setBusy(false);
    }, IMPROV_REPLY_MS);
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (journal.current?.open) {
        event.preventDefault();
        event.stopPropagation();
        journal.current.close();
      }
    };
    document.addEventListener('keydown', onKeyDown, { capture: true });
    return () => document.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  const handleExit = () => {
    if (replyTimer.current) {
      clearTimeout(replyTimer.current);
      replyTimer.current = null;
    }
    setBusy(false);
    onExit();
  };

  return (
    <div className={`sb-reader${night ? ' sb-reader--night' : ''}`}>
      <header className="sb-reader-bar">
        <button type="button" className="sb-quiet-button" onClick={handleExit}>
          <ArrowLeft size={17} />
          {t('storybook.playRun.backToTheLibrary')}
        </button>
        <span className="sb-reader-book">
          <BookOpen size={16} />
          {story.title}
        </span>
        <div className="sb-reader-tools">
          <button
            type="button"
            className="sb-quiet-button"
            aria-expanded={showReading}
            onClick={() => setShowReading(!showReading)}
            aria-label={t('storybook.playRun.readingSettings')}
          >
            {t('storybook.playRun.aa')}
          </button>
          <button
            type="button"
            className="sb-quiet-button"
            onClick={() => journal.current?.showModal()}
          >
            <GitBranch size={17} />
            <span>{t('storybook.playRun.myStoryline')}</span>
            <span className="sb-count">{checkpoints.length}</span>
          </button>
        </div>
      </header>
      {showReading && (
        <div className="sb-reading-options">
          <span>{t('storybook.playRun.textSize')}</span>
          <button
            type="button"
            onClick={() => setFontSize(Math.max(16, fontSize - 1))}
            disabled={fontSize <= 16}
            aria-label={t('storybook.playRun.decreaseTextSize')}
          >
            {t('storybook.playRun.a')}
          </button>
          <span>{fontSize}</span>
          <button
            type="button"
            onClick={() => setFontSize(Math.min(25, fontSize + 1))}
            disabled={fontSize >= 25}
            aria-label={t('storybook.playRun.increaseTextSize')}
          >
            {t('storybook.playRun.a2')}
          </button>
          <button type="button" aria-pressed={night} onClick={() => setNight(!night)}>
            {night
              ? t('storybook.playRun.switchToDayMode')
              : t('storybook.playRun.switchToNightReading')}
          </button>
        </div>
      )}
      <div className="sb-reader-progress">
        <span style={{ transform: `scaleX(${progress / 100})` }} />
      </div>
      <div className="sb-reader-layout">
        <aside className="sb-story-aside">
          <img src={story.cover} alt={''} />
          <span className="sb-eyebrow">
            {ended ? t('storybook.playRun.theEndForNow') : t('storybook.playRun.youAreInTheStory')}
          </span>
          <h2>{story.title}</h2>
          <p>{story.role}</p>
          <div className="sb-story-tags">
            {story.themes.map((theme) => (
              <span key={theme}>{theme}</span>
            ))}
          </div>
          <div className="sb-state-card">
            <small>{t('storybook.playRun.theImpactYouLeave')}</small>
            <div>
              <span>{t('storybook.playRun.connectionsWithOthers')}</span>
              <strong>
                {run.connection > 0 ? '+' : ''}
                {run.connection}
              </strong>
            </div>
            <p>
              <Check size={13} />
              {t('storybook.playRun.progressSavedAutomatically')}
            </p>
          </div>
        </aside>
        <article className="sb-story-paper" ref={storyRef} key={node.id}>
          <div className="sb-scene-meta">
            <span>
              {ended
                ? t('storybook.playRun.yourEnding')
                : t('storybook.reader.actNumber', {
                    number: String(checkpoints.length + 1).padStart(2, '0'),
                  })}
            </span>
            <span>
              {ended
                ? t('storybook.playRun.thisPageHoldsYourChoices')
                : node.speaker
                  ? t('storybook.reader.speakerPresent', { name: node.speaker })
                  : t('storybook.playRun.theStoryUnfolds')}
            </span>
          </div>
          <h1>{node.title}</h1>
          <div className="sb-story-prose" style={{ fontSize }}>
            {node.text
              .split(/\n+/)
              .filter(Boolean)
              .map((paragraph, index) => (
                <p key={index}>{paragraph}</p>
              ))}
          </div>
          {conversation.length > 0 && (
            <div className="sb-conversation">
              {conversation.map((entry) => (
                <div
                  key={entry.seq}
                  className={
                    entry.kind === 'free-text' ? 'sb-conversation-you' : 'sb-conversation-reply'
                  }
                >
                  <small>
                    {entry.kind === 'free-text'
                      ? t('storybook.playRun.youSaySoftly')
                      : entry.detail}
                  </small>
                  <p>{entry.text}</p>
                </div>
              ))}
            </div>
          )}
          {ended ? (
            <div className="sb-ending">
              <span className="sb-ending-ornament">
                <GitBranch size={24} strokeWidth={1} />
              </span>
              <h2>{t('storybook.playRun.thisIsTheStoryYouChose')}</h2>
              <p>
                {t('storybook.playRun.youHaveReached')}
                {discovered.size} {' / '}
                {endingCount} {t('storybook.playRun.endingsWhereMightAnotherPathLead')}
              </p>
              <div className="sb-ending-path">
                {run.transcript
                  .filter((entry) => entry.kind === 'choice')
                  .map((entry) => (
                    <span key={entry.seq}>{entry.detail}</span>
                  ))}
              </div>
              <div className="sb-actions">
                <button
                  type="button"
                  className="sb-primary"
                  onClick={() => journal.current?.showModal()}
                  disabled={!checkpoints.length}
                >
                  <GitBranch size={16} />
                  {t('storybook.playRun.returnToABranchingPoint')}
                </button>
                <button type="button" className="sb-quiet-button" onClick={() => onRestart(story)}>
                  <RotateCcw size={15} />
                  {t('storybook.playRun.startAgain')}
                </button>
              </div>
            </div>
          ) : (
            <div className="sb-next">
              <div className="sb-choice-heading">
                <span>{t('storybook.playRun.whatWillYouDoNext')}</span>
                <small>{t('storybook.playRun.letYourChoiceShapeTheStory')}</small>
              </div>
              <div className="sb-choices" data-testid="play-choices">
                {choices.map((choice, index) => (
                  <button
                    type="button"
                    key={choice.id}
                    className="sb-choice-btn"
                    disabled={busy}
                    onClick={() => choose(choice)}
                  >
                    <span className="sb-choice-number">{String(index + 1).padStart(2, '0')}</span>
                    <span>{choice.label}</span>
                    <ArrowRight size={16} />
                  </button>
                ))}
              </div>
              <div className="sb-improv">
                <button
                  type="button"
                  className="sb-improv-toggle"
                  aria-expanded={talk}
                  onClick={() => setTalk(!talk)}
                >
                  <MessageCircle size={16} />
                  {t('storybook.playRun.iDLikeToSaySomethingElse')}
                  <span>{t('storybook.playRun.improvisedAiConversation')}</span>
                  <ChevronDown size={15} />
                </button>
                {talk && (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      sendFreeText();
                    }}
                  >
                    <label className="sb-sr-only" htmlFor="sb-freetext-input">
                      {t('storybook.playRun.whatYouWantToSay')}
                    </label>
                    <textarea
                      id="sb-freetext-input"
                      maxLength={600}
                      value={freeText}
                      disabled={busy}
                      onChange={(event) => {
                        setFreeText(event.target.value);
                      }}
                      placeholder={t('storybook.playRun.askSomethingBeyondTheChoicesOrSay')}
                    />
                    <div>
                      <small>
                        {t('storybook.playRun.theCharacterRespondsTheChoicesAboveStill')}
                      </small>
                      <button
                        type="submit"
                        aria-label={t('storybook.playRun.sendDialogue')}
                        disabled={busy || !freeText.trim()}
                      >
                        {busy ? <Sparkles className="sb-pulse" size={18} /> : <Send size={18} />}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          )}
          {busy && (
            <p role="status" className="sb-ai-wait">
              <Sparkles size={15} />
              {t('storybook.playRun.someoneInTheStoryIsResponding')}
            </p>
          )}
          {noticeText && (
            <div role="alert" className="sb-notice">
              <p>{noticeText}</p>
              <button type="button" className="sb-quiet-button" onClick={onOpenSettings}>
                <Settings2 size={14} />
                {t('storybook.playRun.checkAiConnection')}
              </button>
            </div>
          )}
          <footer className="sb-reader-note">
            {ended
              ? t('storybook.playRun.someStoriesEndButStayWithYou')
              : t('storybook.playRun.takeYourTimeThisWorldWillWait')}
          </footer>
        </article>
      </div>
      <dialog
        ref={journal}
        className="sb-dialog sb-journal"
        onClick={(event) => {
          if (event.target === journal.current) journal.current.close();
        }}
      >
        <div className="sb-dialog-heading">
          <div>
            <span className="sb-eyebrow">{t('storybook.playRun.everyChoiceLeavesATrace')}</span>
            <h2>{t('storybook.playRun.myStoryline')}</h2>
          </div>
          <button
            type="button"
            className="sb-icon-button"
            aria-label={t('storybook.playRun.closeStoryline')}
            onClick={() => journal.current?.close()}
          >
            <X size={20} />
          </button>
        </div>
        <p className="sb-muted">{t('storybook.playRun.returnToAChoiceAndTakeA')}</p>
        <div className="sb-timeline">
          {checkpoints.map((point, index) => (
            <div className="sb-timeline-step" key={point.id}>
              <span className="sb-timeline-dot">{index + 1}</span>
              <div>
                <small>{nodeOf(story, point.snapshot.currentNodeId).title}</small>
                <p>{point.label}</p>
                <button
                  type="button"
                  className="sb-quiet-button"
                  disabled={busy}
                  onClick={() => {
                    journal.current?.close();
                    onFork(run, point.id);
                  }}
                >
                  {t('storybook.playRun.takeAnotherPathFromHere')}
                  <ArrowRight size={14} />
                </button>
              </div>
            </div>
          ))}
          <div className="sb-timeline-step">
            <span className="sb-timeline-dot is-current">
              <BookOpen size={14} />
            </span>
            <div>
              <small>{t('storybook.playRun.youAreHere')}</small>
              <p>{node.title}</p>
            </div>
          </div>
        </div>
      </dialog>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Studio                                                                     */
/* ------------------------------------------------------------------------ */

function StudioHome({
  content,
  now,
  works,
  onNewWork,
  onEditWork,
  onNewProject,
  onHostOnly,
}: {
  content: HeroDemoStorybookPreview;
  now: number;
  works: ExperienceDraft[];
  onNewWork: () => void;
  onEditWork: (index: number) => void;
  onNewProject: () => void;
  onHostOnly: () => void;
}) {
  const { previewLang, t } = useAppPreviewLocale();
  const project = content.studioProject;
  return (
    <div className="sb-page sb-studio-home">
      <header className="sb-page-top">
        <span className="sb-eyebrow">{t('storybook.studioHome.theAuthorInYou')}</span>
        <span className="sb-muted">{t('storybook.studioHome.studio')}</span>
      </header>
      <div className="sb-page-heading">
        <div>
          <h1>{t('storybook.studioHome.letImaginationGrowAWorld')}</h1>
          <p>{t('storybook.studioHome.thisIsYourStudioOneThoughtCan')}</p>
        </div>
      </div>
      <section className="sb-studio-invite">
        <div>
          <span className="sb-eyebrow">{t('storybook.studioHome.yourWordsTheirWorld')}</span>
          <h2>
            {t('storybook.studioHome.youBeginTheStory')}
            <br />
            {t('storybook.studioHome.weImagineTheRestTogether')}
          </h2>
          <p>
            {t('storybook.studioHome.bringCharactersWorldsAndIdeasArrangeAn')}
            <br />
            {t('storybook.studioHome.andGiveEveryEncounterDifferentPossibilities')}
          </p>
          <button type="button" className="sb-primary" onClick={onNewWork}>
            <Plus size={18} />
            {t('storybook.studioHome.newExperience')}
            <ArrowRight size={16} />
          </button>
          <button
            type="button"
            className="sb-quiet-button sb-studio-secondary"
            onClick={onNewProject}
          >
            <FileText size={16} />
            {t('storybook.studioHome.adaptNarrativeText')}
          </button>
        </div>
        <div className="sb-studio-art">
          <img
            src="/demo/storybook/garden.jpg"
            alt={t('storybook.studioHome.aStoryShopGlowingWarmlyOnA')}
          />
          <span>
            <Feather size={16} />
            {t('storybook.studioHome.someWorldsAreStillWaitingForYour')}
          </span>
        </div>
      </section>
      {works.length > 0 && (
        <section>
          <div className="sb-section-title"><h2>{t('storybook.work.continue')}</h2></div>
          <div className="sb-project-list">
            {works.map((work, i) => (
              <button type="button" key={i} onClick={() => onEditWork(i)}>
                <FileText size={24} />
                <div>
                  <h3>{work.title.trim() || t('storybook.work.untitled')}</h3>
                  <p>{work.summary || t('storybook.work.previewOnly')}</p>
                </div>
                <ArrowRight size={17} />
              </button>
            ))}
          </div>
        </section>
      )}
      <div className="sb-section-title">
        <h2>{t('storybook.studioHome.myCreations')}</h2>
        <span>{t('storybook.studioHome.1Story')}</span>
      </div>
      <div className="sb-project-list">
        <button type="button" onClick={onHostOnly}>
          <span className="sb-project-icon">
            <BookOpen size={23} strokeWidth={1.3} />
          </span>
          <div>
            <h3>{project.name}</h3>
            <p>{project.premise}</p>
          </div>
          <span className="sb-status">{project.status}</span>
          <small>{relativeDate(now - project.minutesAgo * 60_000, now, previewLang)}</small>
          <ArrowRight size={17} />
        </button>
      </div>
      <footer className="sb-page-footer">
        <Feather size={14} />
        <span>{t('storybook.studioHome.noCodingNeededJustAStoryYou')}</span>
      </footer>
    </div>
  );
}

function WorkEditor({ draft, onChange, onBack }: {
  draft: ExperienceDraft;
  onChange: (draft: ExperienceDraft) => void;
  onBack: () => void;
}) {
  const { t } = useAppPreviewLocale();
  const definition = {
    format: 'nimi.storybook',
    version: '0.1.0',
    title: draft.title.trim() || t('storybook.work.untitled'),
    summary: draft.summary,
    roles: { companion: { label: draft.role } },
    modules: { 'nimi.storybook.conversation': { version: '1', config: { context: draft.context } } },
  };
  return (
    <div className="sb-page sb-work-editor">
      <header className="sb-page-top">
        <button type="button" className="sb-quiet-button" onClick={onBack}>
          <ArrowLeft size={16} />{t('storybook.studioIntake.backToTheStudio')}
        </button>
        <span className="sb-eyebrow">A WORLD THAT CAN TRAVEL</span>
      </header>
      <div className="sb-page-heading">
        <div><h1>{t('storybook.work.heading')}</h1><p>{t('storybook.work.previewOnly')}</p></div>
      </div>
      <div className="sb-work-editor-grid">
        <section>
          <label className="sb-field">{t('storybook.work.title')}
            <input className="sb-input" value={draft.title} onChange={e => onChange({ ...draft, title: e.target.value })} />
          </label>
          <label className="sb-field">{t('storybook.work.summary')}
            <textarea className="sb-textarea" rows={2} value={draft.summary} onChange={e => onChange({ ...draft, summary: e.target.value })} />
          </label>
          <label className="sb-field">{t('storybook.work.intent')}
            <textarea className="sb-textarea" rows={5} value={draft.context} onChange={e => onChange({ ...draft, context: e.target.value })} />
          </label>
          <label className="sb-field">{t('storybook.work.role')}
            <input className="sb-input" value={draft.role} onChange={e => onChange({ ...draft, role: e.target.value })} />
          </label>
        </section>
        <section>
          <h2>{t('storybook.work.definition')}</h2>
          <pre>{JSON.stringify(definition, null, 2)}</pre>
        </section>
      </div>
    </div>
  );
}

function StudioIntake({
  content,
  draft,
  onChange,
  onCancel,
  onHostOnly,
}: {
  content: HeroDemoStorybookPreview;
  draft: IntakeDraft;
  onChange: (draft: IntakeDraft) => void;
  onCancel: () => void;
  onHostOnly: () => void;
}) {
  const { t } = useAppPreviewLocale();
  const { name, text, direction } = draft;
  return (
    <div className="sb-page sb-intake">
      <header className="sb-page-top">
        <button type="button" className="sb-quiet-button" onClick={onCancel}>
          <ArrowLeft size={16} />
          {t('storybook.studioIntake.backToTheStudio')}
        </button>
        <span className="sb-eyebrow">{t('storybook.studioIntake.fromWordsToWorlds')}</span>
      </header>
      <div className="sb-intake-heading">
        <span className="sb-intake-icon">
          <Feather size={26} strokeWidth={1.4} />
        </span>
        <h1>{t('storybook.studioIntake.everyStoryHasAnotherPossibility')}</h1>
        <p>{t('storybook.studioIntake.giveMeSomeTextTogetherWeLlTurn')}</p>
      </div>
      <div className="sb-intake-workspace">
        <section className="sb-writing-paper">
          <div className="sb-writing-top">
            <label htmlFor="sb-name" className="sb-sr-only">
              {t('storybook.studioIntake.storyNameOptional')}
            </label>
            <input
              id="sb-name"
              value={name}
              maxLength={60}
              onChange={(event) => {
                onChange({ ...draft, name: event.target.value });
              }}
              placeholder={t('storybook.studioIntake.nameTheStoryOrLeaveItFor')}
            />
            <button type="button" className="sb-quiet-button" onClick={onHostOnly}>
              <Upload size={14} />
              {t('storybook.studioIntake.importText')}
            </button>
          </div>
          <label htmlFor="sb-text" className="sb-sr-only">
            {t('storybook.studioIntake.originalStory')}
          </label>
          <textarea
            id="sb-text"
            value={text}
            maxLength={8000}
            onChange={(event) => {
              onChange({ ...draft, text: event.target.value });
            }}
            placeholder={t('storybook.studioIntake.pasteAShortStoryAPassageYou')}
          />
          <div className="sb-writing-footer">
            <span>
              <FileText size={13} />
              {t('storybook.work.previewOnly')}
            </span>
            <span>
              {text.length.toLocaleString()} {t('storybook.studioIntake.8000Characters')}
            </span>
          </div>
        </section>
        <aside className="sb-intake-aside">
          <span className="sb-eyebrow">{t('storybook.studioIntake.aLittleDirection')}</span>
          <h3>{t('storybook.studioIntake.whereShouldTheStoryGo')}</h3>
          <p>{t('storybook.studioIntake.keepTheStorySSoulAndGiveThe')}</p>
          <div className="sb-directions">
            {content.intakeDirections.map((item) => (
              <button
                type="button"
                key={item}
                aria-pressed={direction === item}
                className={direction === item ? 'is-active' : ''}
                onClick={() => onChange({ ...draft, direction: item })}
              >
                {item === '全部' ? t('storybook.library.allStories') : item}
              </button>
            ))}
          </div>
          <div className="sb-creation-steps">
            <div>
              <span>{'01'}</span>
              <p>
                <strong>{t('storybook.studioIntake.understandTheStory')}</strong>
                <small>
                  {t('storybook.studioIntake.extractTheWorldCharactersAndHiddenConflicts')}
                </small>
              </p>
            </div>
            <div>
              <span>{'02'}</span>
              <p>
                <strong>{t('storybook.studioIntake.chooseADirectionTogether')}</strong>
                <small>{t('storybook.studioIntake.reviewTheAiProposalAndMakeThe')}</small>
              </p>
            </div>
            <div>
              <span>{'03'}</span>
              <p>
                <strong>{t('storybook.studioIntake.letChoicesUnfold')}</strong>
                <small>{t('storybook.studioIntake.arrangeBranchesAndEndingsThenStepInside')}</small>
              </p>
            </div>
          </div>
        </aside>
      </div>
      <div className="sb-intake-submit">
        <span>{t('storybook.studioIntake.notSureYetStartWithAnIdea')}</span>
        <button
          type="button"
          className="sb-primary"
          disabled={!text.trim()}
          onClick={onHostOnly}
          data-testid="studio-intake-submit"
        >
          <Sparkles size={17} />
          {t('storybook.studioIntake.letTheStoryGrow')}
          <ArrowRight size={17} />
        </button>
      </div>
      <div className="sb-seed-grid">
        {content.intakeSeeds.map((item) => (
          <button
            type="button"
            key={item.label}
            onClick={() => {
              onChange({ ...draft, text: item.text, name: item.label });
            }}
          >
            <span>{item.label}</span>
            <p>{item.text}</p>
            <ArrowRight size={15} />
          </button>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------ */
/* Settings (SessionSettings + StorybookAiModelConfigSection)                */
/* ------------------------------------------------------------------------ */

type SurfaceProps = ModelConfigAIConfigSurfaceProps;
type AIConfigIntent = NonNullable<SurfaceProps['capabilities']>[number];
type EffectiveSelection = NonNullable<SurfaceProps['effectiveSelections']>[number];
type ListOptions = NonNullable<SurfaceProps['listOptions']>;
type OptionsResult = Awaited<ReturnType<ListOptions>>;
type LocalLoadoutOption = Extract<OptionsResult, { kind: 'local-loadouts' }>['options'][number];
type CloudConnectorOption = Extract<OptionsResult, { kind: 'cloud-connectors' }>['options'][number];
type CloudTargetOption = Extract<OptionsResult, { kind: 'cloud-targets' }>['options'][number];
type Overwrite = NonNullable<SurfaceProps['onOverwrite']>;

const TEXT_GENERATE = 'text.generate';
const DEMO_CLOUD_CONNECTOR_REF = 'demo-connector:storybook';
const DEMO_IMPLEMENTATION = {
  implementationId: 'demo-implementation',
  driverId: 'demo-driver',
  driverDialect: 'demo',
} as const;

// Mirrors nimiapp-storybook src/shell/ai/model-config-copy.ts.
const createStorybookModelConfigCopy = (t: PreviewTranslate): ModelConfigCopy => ({
  title: t('storybook.workspace.aiModels'),
  description: t('storybook.workspace.chooseAiForStoryAdaptationAndCharacter'),
  backLabel: t('storybook.workspace.back'),
  activeModelLabel: t('storybook.workspace.currentConfiguration'),
  activeModelHint: t('storybook.workspace.chooseTheModelForStoryCreation'),
  activeModelConfiguredLabel: t('storybook.workspace.configured'),
  activeModelSetupPendingLabel: t('storybook.workspace.needsConfiguration'),
  modelPickerTitle: t('storybook.workspace.chooseRuntimeRoute'),
  modelPickerSearchPlaceholder: t('storybook.workspace.search'),
  modelPickerLoadingLabel: t('storybook.workspace.loading'),
  modelPickerEmptyLabel: t('storybook.workspace.noOptionsAvailable'),
  configuredSummary: t('storybook.workspace.runtimeRouteIntentSaved'),
  emptySummary: t('storybook.workspace.textGenerationIsNotConfigured'),
  routeLabel: t('storybook.workspace.route'),
  localLabel: t('storybook.workspace.local'),
  cloudLabel: t('storybook.workspace.cloud'),
  saveLocalLabel: t('storybook.workspace.useLocalRuntime'),
  saveCloudLabel: t('storybook.workspace.saveCloudIntent'),
  savingLabel: t('storybook.workspace.saving'),
  advancedLabel: t('storybook.workspace.advancedIntent'),
  advancedHint: t('storybook.workspace.theseValuesDescribePortableRequestIntentWithout'),
  requiredFeaturesLabel: t('storybook.workspace.requiredFeatures'),
  requiredFeaturesPlaceholder: t('storybook.workspace.onePerLine'),
  defaultsLabel: t('storybook.workspace.generationDefaults'),
  defaultsPlaceholder: '{"temperature":0.7,"topP":1,"maxTokens":1024}',
  localChoiceDescription: t('storybook.workspace.runtimeValidatesTheLocalSelectionAtExecution'),
  localSelectedLabel: t('storybook.workspace.localRuntimeIntentSelected'),
  localMissingLabel: t('storybook.workspace.configureALocalModelInNimi'),
  localBrokenLabel: t('storybook.workspace.localModelConfigurationUnavailable'),
  localUnavailableLabel: t('storybook.workspace.cannotReadLocalModelConfigurationRightNow'),
  openMachineLabel: t('storybook.workspace.configureInNimi'),
  loadFailed: t('storybook.workspace.couldNotReadAiConfiguration'),
  saveFailed: t('storybook.workspace.couldNotSaveAiConfiguration'),
  retryLabel: t('storybook.workspace.retry'),
  technicalDetailsLabel: t('storybook.workspace.technicalDetails'),
  unsupportedCapabilityLabel: t('storybook.workspace.unsupportedCapability'),
  notConfiguredLabel: t('storybook.workspace.notConfigured'),
  configuredLabel: t('storybook.workspace.configured'),
  selectionRequiredLabel: t('storybook.workspace.configurationNeeded'),
  blockedLabel: t('storybook.workspace.blocked'),
  mismatchLabel: t('storybook.workspace.featureMismatch'),
  cancelLabel: t('storybook.workspace.cancel'),
  confirmSelectionLabel: t('storybook.workspace.confirmSelection'),
  capabilityLabel: (capabilityContract, fallback) =>
    capabilityContract === TEXT_GENERATE
      ? t('storybook.workspace.narrativeTextGeneration')
      : fallback,
  capabilityDescription: (capabilityContract, fallback) =>
    capabilityContract === TEXT_GENERATE
      ? t('storybook.workspace.forStoryAdaptationBranchArrangementAndImprovised')
      : fallback,
});

function localLoadout(content: HeroDemoStorybookPreview, t: PreviewTranslate): LocalLoadoutOption {
  return {
    loadoutRef: `demo-loadout:${TEXT_GENERATE}`,
    label: t('storybook.settings.localModel', { model: content.settings.modelLabel }),
    capabilityContract: TEXT_GENERATE,
    implementation: DEMO_IMPLEMENTATION,
    implementationSupportedFeatures: [],
    configuredFeatures: [],
    state: 'ready',
    reasons: [],
  };
}

function cloudConnector(t: PreviewTranslate): CloudConnectorOption {
  return {
    connectorRef: DEMO_CLOUD_CONNECTOR_REF,
    label: t('storybook.cloudConnector.nimiCloud'),
    provider: 'demo',
    state: 'ready',
    reasons: [],
  };
}

function cloudTarget(content: HeroDemoStorybookPreview, t: PreviewTranslate): CloudTargetOption {
  return {
    connectorRef: DEMO_CLOUD_CONNECTOR_REF,
    label: t('storybook.settings.cloudModel', { model: content.settings.modelLabel }),
    capabilityContract: TEXT_GENERATE,
    target: {
      provider: 'demo',
      modelId: 'demo-text-generate',
      wireDialect: 'openai.chat_completions',
      targetSource: 'catalog',
    },
    supportedFeatures: [],
    state: 'ready',
    reasons: [],
  };
}

function effectiveSelectionsFor(
  intents: readonly AIConfigIntent[],
  content: HeroDemoStorybookPreview,
  t: PreviewTranslate,
): EffectiveSelection[] {
  return intents.map((intent) => ({
    capabilityContract: intent.capabilityContract,
    state: 'ready',
    resource:
      intent.route.oneofKind === 'cloud'
        ? {
            oneofKind: 'cloud',
            cloud: { connector: cloudConnector(t), target: cloudTarget(content, t) },
          }
        : { oneofKind: 'local', local: localLoadout(content, t) },
    reasons: [],
  }));
}

function SettingsPage({
  content,
  onClose,
}: {
  content: HeroDemoStorybookPreview;
  onClose: () => void;
}) {
  const { previewLocale, t } = useAppPreviewLocale();
  const [intents, setIntents] = useState<AIConfigIntent[]>(() => [
    {
      capabilityContract: TEXT_GENERATE,
      requiredFeatures: [],
      route: { oneofKind: 'local', local: {} },
    },
  ]);
  const [revision, setRevision] = useState('1');
  const [checking, setChecking] = useState(false);
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (checkTimer.current) clearTimeout(checkTimer.current);
    },
    [],
  );

  const listOptions = useCallback<ListOptions>(
    async (query): Promise<OptionsResult> => {
      switch (query.kind) {
        case 'external-executors':
        case 'external-targets':
          return { kind: query.kind, options: [], truncated: false };
        case 'cloud-connectors':
          return { kind: 'cloud-connectors', options: [cloudConnector(t)], truncated: false };
        case 'cloud-targets':
          return {
            kind: 'cloud-targets',
            options:
              query.connectorRef === DEMO_CLOUD_CONNECTOR_REF ? [cloudTarget(content, t)] : [],
            truncated: false,
          };
        case 'local-loadouts':
          return { kind: 'local-loadouts', options: [localLoadout(content, t)], truncated: false };
        case 'preset-voices':
          return { kind: 'preset-voices', options: [], truncated: false };
      }
    },
    [content],
  );

  const overwrite = useCallback<Overwrite>(
    async (input) => {
      const next = input.capabilities.map((intent) => ({
        ...intent,
        requiredFeatures: [...intent.requiredFeatures],
      }));
      const nextRevision = String(Number(revision) + 1);
      setIntents(next);
      setRevision(nextRevision);
      return { outcome: 'committed', config: { capabilities: next }, revision: nextRevision };
    },
    [revision],
  );

  const recheck = () => {
    setChecking(true);
    checkTimer.current = setTimeout(() => setChecking(false), 900);
  };

  return (
    <div className="sb-page sb-settings-page">
      <div className="sb-dialog-heading">
        <div>
          <span className="sb-eyebrow">{t('storybook.settingsPage.makeRoomForImagination')}</span>
          <h2>{t('storybook.settingsPage.settingsAndAi')}</h2>
        </div>
        <button
          type="button"
          className="sb-icon-button"
          aria-label={t('storybook.settingsPage.closeSettings')}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      <section className="sb-session-card">
        <div>
          <span className="sb-connection-dot is-connected" />
          {t('storybook.settingsPage.connectedToNimi')}
        </div>
        <p>{content.settings.accountNote}</p>
        <Button tone="secondary" size="sm" loading={checking} onClick={recheck}>
          {t('storybook.settingsPage.checkConnectionAgain')}
        </Button>
      </section>
      <section id="storybook-ai-model-config" className="sb-ai-model-config" tabIndex={-1}>
        <ModelConfigAIConfigSurface
          context={{ owner: 'app-ai-config', appId: 'nimi.storybook' }}
          language={previewLocale}
          capabilityContracts={[TEXT_GENERATE]}
          capabilities={intents}
          revision={revision}
          effectiveSelections={effectiveSelectionsFor(intents, content, t)}
          listOptions={listOptions}
          onOverwrite={overwrite}
          copy={createStorybookModelConfigCopy(t)}
          className="sb-ai-model-config__hub"
          headerSlot={
            <p className="sb-ai-model-config__posture">
              {t('storybook.settingsPage.runtimeStoresConfigurationStorybookDoesNotHold')}
            </p>
          }
        />
      </section>
    </div>
  );
}
