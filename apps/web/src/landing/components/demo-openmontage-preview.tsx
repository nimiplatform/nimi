import type { PreviewTranslate } from '../i18n/preview-messages.js';
import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useState } from 'react';
import {
  ArrowLeft,
  Check,
  Clapperboard,
  FileText,
  Film,
  Layers3,
  Plus,
  Settings2,
} from 'lucide-react';
import type { RemainingPreviewMeta } from '../content/landing-content.remaining-apps.js';
import { PreviewButton, PreviewSteps } from './demo-third-party-shared.js';
import { RemainingPreview } from './demo-remaining-shared.js';

const createSampleScenes = (t: PreviewTranslate) => [
  {
    name: t('openmontage.workspace.departure'),
    image: '/demo/storybook/train.jpg',
    text: t('openmontage.workspace.beginWithATicketAndListenFor'),
    duration: 6,
  },
  {
    name: t('openmontage.workspace.arrivingAtTheHarbor'),
    image: '/demo/storybook/harbor.jpg',
    text: t('openmontage.workspace.seaBreezeTurnsAPageOverThe'),
    duration: 8,
  },
  {
    name: t('openmontage.workspace.keepAMoment'),
    image: '/demo/storybook/garden.jpg',
    text: t('openmontage.workspace.noNeedToHurryKeepThisMoment'),
    duration: 6,
  },
];

/** OpenMontage's Backlot dark-room storyboard, cream screenplay and stage approval controls. */
export function DemoOpenMontagePreview({ content }: { content: RemainingPreviewMeta }) {
  const { t } = useAppPreviewLocale();
  const [page, setPage] = useState('library');
  const [stage, setStage] = useState(3);
  const [selected, setSelected] = useState(0);
  const [script, setScript] = useState(() => createSampleScenes(t).map((s) => s.text));
  const [brief, setBrief] = useState(() =>
    t('openmontage.workspace.makeAShortFilmAboutSlowTravel'),
  );
  const [approved, setApproved] = useState(false);
  const [workflow, setWorkflow] = useState('explainer');
  const [trim, setTrim] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [format, setFormat] = useState('SRT');
  const [captions, setCaptions] = useState(() => {
    let end = 0;
    return createSampleScenes(t).map(({ duration, text }) => {
      const start = end;
      end += duration;
      return { start, end, text };
    });
  });
  const updateCue = (index: number, patch: Partial<(typeof captions)[number]>) => {
    setCaptions(captions.map((cue, i) => i === index ? { ...cue, ...patch } : cue));
  };
  const validTimes = captions.every(({ start, end }) => start >= 0 && end <= 20 && end > start);
  const talking = workflow === 'talking';
  const clipStart = talking && trim ? 6 : 0;
  const clipEnd = talking && trim ? 14 : 20;
  const cues = captions.filter(({ start, end }) => end > clipStart && start < clipEnd);
  const timestamp = (seconds: number) => {
    const time = (Math.min(clipEnd, Math.max(clipStart, seconds)) - clipStart) / (talking ? speed : 1);
    const value = time.toFixed(3).padStart(6, '0');
    return '00:00:' + (format === 'VTT' ? value : value.replace('.', ','));
  };
  const workflows = [
    ['explainer', t('openmontage.settings.narratedShortFilm')],
    ['mixed', t('openmontage.settings.editExistingMedia')],
    ['talking', t('openmontage.settings.head')],
  ] as const;
  const start = (id: string, index: number) => {
    setWorkflow(id);
    setStage(index);
    setSelected(0);
    setApproved(false);
    setPage('board');
  };
  const [settings, setSettings] = useState(false);
  return (
    <RemainingPreview content={content} kind="openmontage">
      <header className="om-masthead">
        <div>
          <Clapperboard size={25} />
          <strong>{t('openmontage.masthead.openmontage')}</strong>
          <span>{t('openmontage.masthead.backlot')}</span>
        </div>
        <nav aria-label={t('openmontage.masthead.productionNavigation')}>
          <button
            type="button"
            aria-pressed={page === 'library'}
            onClick={() => setPage('library')}
          >
            {t('openmontage.masthead.library')}
          </button>
          <button type="button" aria-pressed={page === 'board'} onClick={() => setPage('board')}>
            {t('openmontage.masthead.productionDesk')}
          </button>
          <button
            type="button"
            aria-label={t('openmontage.masthead.productionSettings')}
            onClick={() => setSettings(!settings)}
          >
            <Settings2 size={17} />
          </button>
        </nav>
      </header>
      {settings && (
        <section className="om-settings">
          <label>
            {t('openmontage.settings.sampleWorkflow')}
            <select value={workflow} onChange={(event) => start(event.target.value, 1)}>
              {workflows.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <p>{t('openmontage.settings.thisPreviewShowsALandscape720pProduction')}</p>
        </section>
      )}
      <div role="region" aria-label={content.name} className="om-main">
        {page === 'library' ? (
          <>
            <div className="rp-heading">
              <h1>{t('openmontage.main.yourProductionSpace')}</h1>
              <PreviewButton
                primary
                onClick={() => setPage('pipelines')}
              >
                <Plus size={15} />
                {t('openmontage.main.newSampleProject')}
              </PreviewButton>
            </div>
            <button type="button" className="om-library-card" onClick={() => start('explainer', 3)}>
              <img src="/demo/storybook/harbor.jpg" alt={t('openmontage.main.sampleFilmCover')} />
              <h2>{t('openmontage.main.leaveTheWeekendToTheSeaBreeze')}</h2>
              <p>{t('openmontage.main.3Scenes20SecondsSample')}</p>
            </button>
          </>
        ) : page === 'pipelines' ? (
          <section className="om-brief">
            <h2>{t('openmontage.main.newSampleProject')}</h2>
            {workflows.map(([id, label]) => (
              <PreviewButton key={id} onClick={() => start(id, 1)}>{label}</PreviewButton>
            ))}
          </section>
        ) : (
          <>
            <div className="om-title">
              <div>
                <button type="button" onClick={() => setPage('library')}>
                  <ArrowLeft size={13} />
                  {t('openmontage.main.library')}
                </button>
                <h1>{t('openmontage.main.leaveTheWeekendToTheSeaBreeze')}</h1>
                <p>{t('openmontage.main.savedProductionProjectLandscape720p')}</p>
              </div>
              <span className="om-status">
                {approved
                  ? t('openmontage.main.sampleReviewKept')
                  : t('openmontage.main.samplePlanAwaitingReview')}
              </span>
            </div>
            <PreviewSteps
              steps={[
                t('openmontage.main.overview'),
                t('openmontage.main.materials'),
                t('openmontage.main.screenplay'),
                t('openmontage.main.shots'),
                t('openmontage.main.finalVideo'),
                t('openmontage.main.captions'),
              ]}
              active={stage}
              onSelect={setStage}
            />
            {stage === 1 ? (
              <section className="om-brief">
                <h2>{workflows.find(([id]) => id === workflow)?.[1]}</h2>
                {talking ? (
                  <>
                    <p>harbor.mp4 · 00:20 · {t('openmontage.brief.recording')}</p>
                    <div className="tp-fields">
                      <label>
                        {t('openmontage.brief.clip')}
                        <select value={trim ? 'middle' : 'all'} onChange={(event) => {
                          setTrim(event.target.value === 'middle');
                          setApproved(false);
                        }}>
                          <option value="all">00:00 – 00:20</option>
                          <option value="middle">00:06 – 00:14</option>
                        </select>
                      </label>
                      <label>
                        {t('openmontage.brief.speed')}
                        <select value={speed} onChange={(event) => {
                          setSpeed(Number(event.target.value));
                          setApproved(false);
                        }}>
                          <option value={0.75}>0.75×</option>
                          <option value={1}>1×</option>
                          <option value={1.25}>1.25×</option>
                        </select>
                      </label>
                    </div>
                    <p>{timestamp(clipEnd)} · 1280 × 720</p>
                  </>
                ) : (
                  <>
                    {workflow === 'mixed' && <p>{t('openmontage.brief.assets')}</p>}
                    <label>
                      {t('openmontage.brief.messageAndAudience')}
                      <textarea
                        rows={5}
                        value={brief}
                        onChange={(e) => {
                          setBrief(e.target.value);
                          setApproved(false);
                        }}
                      />
                    </label>
                    <div className="tp-fields">
                      <label>
                        {t('openmontage.brief.targetDuration')}
                        <select defaultValue="20 秒">
                          <option value="20 秒">{t('openmontage.brief.20Seconds')}</option>
                          <option value="30 秒">{t('openmontage.brief.30Seconds')}</option>
                          <option value="60 秒">{t('openmontage.brief.60Seconds')}</option>
                        </select>
                      </label>
                      <label>
                        {t('openmontage.brief.visualFormat')}
                        <select defaultValue="配图与素材混合">
                          <option value="配图与素材混合">
                            {t('openmontage.brief.illustrationsMixedWithMedia')}
                          </option>
                          <option value="已有素材剪辑">
                            {t('openmontage.brief.editExistingMedia')}
                          </option>
                        </select>
                      </label>
                    </div>
                  </>
                )}
                <PreviewButton primary onClick={() => {
                  setStage(2);
                  if (talking) setSelected(trim ? 1 : 0);
                }}>
                  {talking ? t('openmontage.brief.transcribe') : t('openmontage.brief.viewSavedScreenplay')}
                </PreviewButton>
              </section>
            ) : stage === 5 ? (
              <section className="om-brief om-captions">
                <h2>{t('openmontage.main.captions')}</h2>
                {captions.map(({ start, end, text }, index) => (
                  <fieldset key={index}>
                    <legend>{t('openmontage.captions.caption', { index: index + 1 })}</legend>
                    <div className="tp-fields">
                      <label>
                        {t('openmontage.captions.start')}
                        <input type="number" min={0} max={20} step={0.01} value={start}
                          onChange={(event) => updateCue(index, { start: Number(event.target.value) })} />
                      </label>
                      <label>
                        {t('openmontage.captions.end')}
                        <input type="number" min={0} max={20} step={0.01} value={end}
                          onChange={(event) => updateCue(index, { end: Number(event.target.value) })} />
                      </label>
                    </div>
                    <input aria-label={t('openmontage.captions.caption', { index: index + 1 })}
                      value={text} onChange={(event) => updateCue(index, { text: event.target.value })} />
                    <PreviewButton onClick={() => updateCue(index, { text: script[index]! })}>
                      {t('openmontage.captions.reset')}
                    </PreviewButton>
                  </fieldset>
                ))}
                <label>
                  {t('openmontage.captions.format')}
                  <select value={format} onChange={(event) => setFormat(event.target.value)}>
                    <option>SRT</option>
                    <option>VTT</option>
                  </select>
                </label>
                {validTimes ? (
                  <pre>
                    {format === 'VTT' && 'WEBVTT\n\n'}
                    {cues.map(({ start, end, text }, i) =>
                      [i + 1, timestamp(start) + ' --> ' + timestamp(end), text].join('\n')
                    ).join('\n\n')}
                  </pre>
                ) : <p role="alert">{t('openmontage.captions.range')}</p>}
              </section>
            ) : stage === 4 ? (
              <section className="om-final">
                <img
                  src="/demo/storybook/harbor.jpg"
                  alt={t('openmontage.final.sampleOutputScene')}
                />
                <div>
                  <h2>{t('openmontage.final.illustrativeFinalFrame')}</h2>
                  <p>{talking ? timestamp(clipEnd) + ' · 1280 × 720' : t('openmontage.final.20Seconds1280720')}</p>
                  <p>{t('openmontage.final.thisStaticPreviewDoesNotGenerateOr')}</p>
                  <PreviewButton onClick={() => setStage(3)}>
                    {t('openmontage.final.backToStoryboard')}
                  </PreviewButton>
                </div>
              </section>
            ) : (
              <div className="om-workspace">
                <section className="om-script">
                  <div>
                    <FileText size={16} />
                    <span>
                      {t('openmontage.script.screenplayScene')}
                      {selected + 1} {t('openmontage.script.label')}
                    </span>
                  </div>
                  <h2>{createSampleScenes(t)[selected]!.name}</h2>
                  <p className="om-scene-direction">
                    {t('openmontage.script.exterior')}
                    {selected === 0
                      ? t('openmontage.script.trainPlatform')
                      : selected === 1
                        ? t('openmontage.script.oldHarbor')
                        : t('openmontage.script.courtyard')}{' '}
                    {t('openmontage.script.evening')}
                  </p>
                  <label>
                    {t('openmontage.script.narrator')}
                    <textarea
                      rows={5}
                      value={script[selected]}
                      onChange={(e) => {
                        setScript((v) => v.map((x, i) => (i === selected ? e.target.value : x)));
                        setApproved(false);
                      }}
                    />
                  </label>
                  <p>
                    {t('openmontage.script.estimatedDuration')}
                    {createSampleScenes(t)[selected]!.duration} {t('openmontage.script.secondsSample')}
                  </p>
                  <PreviewButton onClick={() => setApproved(true)}>
                    <Check size={14} />
                    {approved
                      ? t('openmontage.script.sampleReviewKept')
                      : t('openmontage.script.keepThisSampleReview')}
                  </PreviewButton>
                </section>
                <section className="om-board">
                  <div className="rp-section-heading">
                    <h2>
                      <Layers3 size={17} />
                      {t('openmontage.board.storyboard')}
                    </h2>
                    <span>{t('openmontage.board.chooseASceneToContinueEditing')}</span>
                  </div>
                  <div className="om-scenes">
                    {createSampleScenes(t).map((scene, i) => (
                      <button
                        type="button"
                        key={scene.name}
                        aria-label={t('openmontage.board.reviewScene', { i1: i + 1 })}
                        aria-pressed={selected === i}
                        onClick={() => setSelected(i)}
                      >
                        <div>
                          <img
                            src={scene.image}
                            alt={t('openmontage.board.sampleShot', { sceneName: scene.name })}
                          />
                          <span>
                            {t('openmontage.board.sc')}
                            {String(i + 1).padStart(2, '0')} {' · '}
                            {scene.duration}
                            {t('openmontage.board.s')}
                          </span>
                        </div>
                        <h3>{scene.name}</h3>
                        <p>{script[i]}</p>
                      </button>
                    ))}
                  </div>
                  <section className="om-production">
                    <h2>{t('openmontage.production.productionDecisions')}</h2>
                    <div>
                      <span>{t('openmontage.production.voiceAndComposition')}</span>
                      <strong>{workflows.find(([id]) => id === workflow)?.[1]}</strong>
                    </div>
                    <div>
                      <span>{t('openmontage.production.status')}</span>
                      <strong>
                        {t('openmontage.production.savedExampleNoGenerationTaskSubmitted')}
                      </strong>
                    </div>
                    <PreviewButton primary onClick={() => setStage(4)}>
                      <Film size={15} />
                      {t('openmontage.production.viewIllustrativeOutput')}
                    </PreviewButton>
                  </section>
                </section>
              </div>
            )}
          </>
        )}
      </div>
    </RemainingPreview>
  );
}
