import { startTransition, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Cloud, Cpu } from 'lucide-react';
import { SegmentedControl } from '@nimiplatform/kit/ui';
import { Link, useLocation } from 'react-router-dom';
import type { StoryText } from '../../content/story-copy.js';
import { scrollHashIntoView } from '../../hooks/use-hash-scroll.js';
import { useNearViewport } from '../../hooks/use-near-viewport.js';
import { AppPreviewLocaleProvider } from '../../i18n/app-preview-locale.js';
import { DemoAppPreview } from '../demo-app-preview.js';
import { DemoErrorBoundary } from '../demo-error-boundary.js';
import {
  DemoAppsWorkspace,
  DemoRuntimeSurface as LocalModels,
  DemoCloudSurface as CloudModels,
  DemoZhiyuPreview as Zhiyu,
} from '../lazy-demo-surfaces.js';
import type { AppSelection } from '../demo-apps.js';
import type { HeroDemoSession } from '../hero-demo-session.js';
import { DemoWindowHeader } from '../demo-window-header.js';
import { useHeroDemoSession } from '../hero-demo-context.js';
import { StoryHeading, StoryLoadError } from './story-shared.js';

const chapters = ['models', 'memory', 'continuity'] as const;
type Chapter = typeof chapters[number];
type ContinuityEcosystemView = 'permissions' | 'vane' | 'parentos';
const localCapability = 'text.generate';
const cloudCatalog = 'catalog';
const panelId = (chapter: Chapter) => `ownership-${chapter}`;
const stepId = (chapter: Chapter) => `${panelId(chapter)}-step`;

function ChapterWindow({ active, title, t, children }: { active: boolean; title: string; t: StoryText; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  // Desktop panels overlap in the sticky stage. Only the active one is visible.
  const mounted = useNearViewport(body, { enabled: active });
  const fallback = <div className="story-ownership-loading">{t('common.loading')}</div>;
  return (
    <div ref={body} className="story-ownership-window-body" data-demo-owns-scroll="true" data-demo-interactive="true">
      {mounted ? (
        <DemoErrorBoundary key={title} fallback={<StoryLoadError t={t} />}>
          <Suspense fallback={fallback}>{children}</Suspense>
        </DemoErrorBoundary>
      ) : fallback}
    </div>
  );
}

function ChapterSummary({ chapter, showCloud, t }: { chapter: Chapter; showCloud?: boolean; t: StoryText }) {
  const showCloudNote = chapter === 'models' && Boolean(showCloud);

  return <div className="story-ownership-summary">
    <p>{t(`experience.${chapter}Body`)}</p>
    {showCloudNote && <p className="story-ownership-summary-note">{t('experience.modelsDataNote')}</p>}
  </div>;
}

export function findActiveOwnershipChapter(starts: readonly number[], readingLine: number) {
  let current = 0;
  for (const [index, start] of starts.entries()) {
    if (start > readingLine) break;
    current = index;
  }
  return current;
}

export function getOwnershipChapterProgress(start: number, end: number) {
  // Start and end are distances from the current scroll position.
  return Math.max(0, Math.min(1, -start / Math.max(1, end - start)));
}

export function StoryExperience({ t, partnerId, onHome }: {
  t: StoryText;
  partnerId: string;
  onHome: HeroDemoSession['navigate'];
}) {
  const { search, hash } = useLocation();
  const linkedChapter = chapters.find(chapter => hash === `#${panelId(chapter)}`);
  const { demo, openPreview } = useHeroDemoSession();
  const preview = demo.appPreview;
  const copies = useRef<HTMLOListElement>(null);
  const scrollTrack = useRef<HTMLDivElement>(null);
  const stickyStage = useRef<HTMLDivElement>(null);
  const [activeChapter, setActiveChapter] = useState<Chapter>(linkedChapter ?? 'models');
  const [stacked, setStacked] = useState(false);
  const [showCloud, setShowCloud] = useState(false);
  const [modelsOverride, setModelsOverride] = useState<'local' | 'cloud' | null>(null);
  const [continuityApp, setContinuityApp] = useState<ContinuityEcosystemView>('permissions');
  const [appSelection, setAppSelection] = useState<AppSelection>({ appId: 'nimi.parentos', tab: 'access' });

  // The router scrolls to the overlapping panel. Align its track step before
  // measuring visibility so a deep link never starts another chapter's imports.
  useLayoutEffect(() => {
    if (linkedChapter) scrollHashIntoView(hash);
  }, [hash, linkedChapter]);

  useEffect(() => {
    const index = copies.current;
    const track = scrollTrack.current;
    const stage = stickyStage.current;
    if (!index || !track || !stage) return;
    const items = [...index.children] as HTMLElement[];
    const steps = [...track.children];
    const desktop = window.matchMedia('(min-width: 861px) and (min-height: 600px)');
    let frame = 0;
    const update = () => {
      frame = 0;
      setStacked(!desktop.matches);
      if (!desktop.matches) {
        setShowCloud(false);
        return;
      }
      if (document.querySelector('[role="dialog"]')) {
        return;
      }
      const stickyTop = Number.parseFloat(window.getComputedStyle(stage).top);
      const starts = steps.map(step => step.getBoundingClientRect().top);
      // Allow for fractional layout pixels when a hash jump aligns a step with the stage.
      const readingLine = stickyTop + 1;
      const activeIndex = findActiveOwnershipChapter(starts, readingLine);
      setActiveChapter(chapters[activeIndex]!);

      const end = starts[activeIndex + 1] ?? track.getBoundingClientRect().bottom - stage.offsetHeight;
      const activeProgress = getOwnershipChapterProgress(starts[activeIndex]! - readingLine, end - readingLine);
      items.forEach((item, index) => {
        const progress = index === activeIndex ? activeProgress : Number(index < activeIndex);
        item.style.setProperty('--ownership-progress', String(progress));
      });
      if (activeIndex === 0) startTransition(() => setShowCloud(activeProgress >= 0.4));
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    desktop.addEventListener('change', schedule);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      desktop.removeEventListener('change', schedule);
    };
  }, []);

  return <section className="story-section story-experience" id="apps" aria-labelledby="experience-heading">
    <div className="story-container story-experience-container">
      <div className="story-experience-composition">
        <div className="story-ownership-track" ref={scrollTrack} aria-hidden="true">
          {chapters.map(chapter => <div id={stepId(chapter)} key={chapter} />)}
        </div>
        <div className="story-ownership-stage" ref={stickyStage}>
          <div className="story-experience-intro">
            <StoryHeading t={t} section="experience" />
          </div>
          <div className="story-ownership-layout">
            <ol className="story-ownership-index" aria-label={t('experience.title')} ref={copies}>
            {chapters.map((chapter) => {
              const active = activeChapter === chapter;
              const cloudModels = chapter === 'models' && (modelsOverride ? modelsOverride === 'cloud' : showCloud);
              const hash = `#${panelId(chapter)}`;
              return <li key={chapter} data-active={active}>
                <Link
                  to={{ search, hash }}
                  aria-current={active ? 'location' : undefined}
                  onClick={() => {
                    window.requestAnimationFrame(() => {
                      scrollHashIntoView(hash);
                    });
                  }}
                >
                  {t(`experience.${chapter}Title`)}
                </Link>
                <div className="story-ownership-details" aria-hidden={!active}>
                  <div className="story-ownership-details-clip">
                    <ChapterSummary chapter={chapter} showCloud={cloudModels} t={t} />
                  </div>
                </div>
              </li>;
            })}
          </ol>
          <div className="story-ownership-panels">
            {chapters.map((chapter) => {
              const cloudModels = chapter === 'models' && (modelsOverride ? modelsOverride === 'cloud' : showCloud);
              const homeWindow = chapter === 'models' || (chapter === 'continuity' && continuityApp === 'permissions');
              const title = chapter === 'models'
                ? t(cloudModels ? 'experience.cloudModelsWindow' : 'experience.modelsWindow')
                : chapter === 'memory'
                  ? t('experience.memoryWindow')
                  : continuityApp === 'vane'
                    ? t('experience.vaneWindow')
                    : continuityApp === 'parentos'
                      ? t('experience.parentosWindow')
                      : t('experience.continuityWindow');
              const iconSrc = chapter === 'memory'
                ? '/demo/zhiyu-icon.png'
                : chapter === 'continuity' && continuityApp === 'vane'
                  ? '/demo/vane-icon.png'
                  : chapter === 'continuity' && continuityApp === 'parentos'
                    ? '/demo/parentos-icon.png'
                    : '/logo.svg';
              const open = () => {
                if (chapter === 'models') {
                  if (cloudModels) onHome('cloud', cloudCatalog);
                  else onHome('runtime', localCapability);
                } else if (chapter === 'memory') {
                  openPreview('nimi.zhiyu', 'memory', partnerId);
                } else if (continuityApp === 'vane') {
                  openPreview('nimiplatform.vane');
                } else if (continuityApp === 'parentos') {
                  openPreview('nimi.parentos');
                } else {
                  onHome('apps', appSelection.appId, appSelection.tab);
                }
              };
              return <article key={chapter} className="story-ownership-panel" id={panelId(chapter)}
                data-ownership-chapter={chapter} data-active={activeChapter === chapter} data-hash-target={stepId(chapter)}
                aria-labelledby={`${panelId(chapter)}-heading`}>
                <div className="story-ownership-panel-heading">
                  <h3 id={`${panelId(chapter)}-heading`}>{t(`experience.${chapter}Title`)}</h3>
                  <ChapterSummary chapter={chapter} showCloud={cloudModels} t={t} />
                </div>
                <div className="story-ownership-stage-surface">
                  {chapter === 'models' && <SegmentedControl
                    className="story-ownership-switch"
                    ariaLabel={t('experience.switchModels')}
                    size="sm"
                    items={[
                      { value: 'local', label: t('experience.localModelsTab'), icon: <Cpu size={14} aria-hidden="true" /> },
                      { value: 'cloud', label: t('experience.cloudModelsTab'), icon: <Cloud size={14} aria-hidden="true" /> },
                    ]}
                    value={cloudModels ? 'cloud' : 'local'}
                    onValueChange={(value) => setModelsOverride(value as 'local' | 'cloud')}
                  />}
                  {chapter === 'continuity' && <SegmentedControl
                    className="story-ownership-switch"
                    ariaLabel={t('experience.switchApp')}
                    size="sm"
                    items={[
                      { value: 'permissions', label: t('experience.continuityTabPermissions'), icon: <img src="/logo.svg" alt="" /> },
                      { value: 'vane', label: t('experience.continuityTabVane'), icon: <img src="/demo/vane-icon.png" alt="" /> },
                      { value: 'parentos', label: t('experience.continuityTabParentos'), icon: <img src="/demo/parentos-icon.png" alt="" /> },
                    ]}
                    value={continuityApp}
                    onValueChange={(value) => setContinuityApp(value as ContinuityEcosystemView)}
                  />}
                  <div className={`hero-demo-frame story-ownership-window${homeWindow ? ' demo-home-frame' : ''}`}>
                    <DemoWindowHeader title={title} iconSrc={iconSrc}>
                      <button type="button" className="story-ownership-open" onClick={open}
                        aria-label={`${t('experience.expand')} · ${title}`}>{t('experience.expand')}<ArrowUpRight size={14} aria-hidden="true" /></button>
                    </DemoWindowHeader>
                    <div className="story-ownership-window-wrap">
                      <ChapterWindow active={stacked || activeChapter === chapter} title={title} t={t}>
                        {chapter === 'models'
                          ? cloudModels
                            ? <CloudModels demo={demo} target={cloudCatalog} />
                            : <LocalModels demo={demo} initialCapability={localCapability} onNavigate={onHome} />
                          : chapter === 'memory'
                            ? (
                              <AppPreviewLocaleProvider locale={preview.locale} messages={preview.messages}>
                                <Zhiyu
                                  key={partnerId}
                                  content={preview.zhiyu}
                                  initialPartnerId={partnerId}
                                  initialPanel="cognition"
                                  hideWindowChrome
                                />
                              </AppPreviewLocaleProvider>
                            )
                            : continuityApp === 'vane'
                              ? (
                                <DemoAppPreview
                                  opened={{ appId: 'nimiplatform.vane', screen: 'home' }}
                                  inline
                                  chromeless
                                  guiding={false}
                                  apps={demo.apps}
                                  preview={demo.appPreview}
                                  onClose={() => {}}
                                />
                              )
                              : continuityApp === 'parentos'
                                ? (
                                  <DemoAppPreview
                                    opened={{ appId: 'nimi.parentos', screen: 'home' }}
                                    inline
                                    chromeless
                                    guiding={false}
                                    apps={demo.apps}
                                    preview={demo.appPreview}
                                    onClose={() => {}}
                                  />
                                )
                                : (
                                  <DemoAppsWorkspace
                                    apps={demo.apps}
                                    preview={demo.appPreview}
                                    selection={appSelection}
                                    onSelect={setAppSelection}
                                    onLaunch={openPreview}
                                  />
                                )}
                      </ChapterWindow>
                    </div>
                  </div>
                </div>
              </article>;
            })}
          </div>
          </div>
        </div>
      </div>
    </div>
  </section>;
}
