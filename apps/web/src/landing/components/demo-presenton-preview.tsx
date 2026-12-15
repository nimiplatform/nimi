import type { PreviewTranslate } from '../i18n/preview-messages.js';
import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  LayoutTemplate,
  Play,
  Plus,
  Presentation,
  SlidersHorizontal,
} from 'lucide-react';
import type { RemainingPreviewMeta } from '../content/landing-content.remaining-apps.js';
import { PreviewButton } from './demo-third-party-shared.js';
import { RemainingPreview } from './demo-remaining-shared.js';

type SampleSlide = { title: string; body: string; image?: string; notes?: string };
const createSampleSlides = (t: PreviewTranslate): SampleSlide[] => [
  {
    title: t('presenton.workspace.aLittleMoreRoomForEverydayLife'),
    body: t('presenton.workspace.designingCalmerMoreWelcomingPlacesAnIllustrative'),
    image: '/demo/remaining/inscape-landscape.webp',
  },
  {
    title: t('presenton.workspace.startWithTheJourney'),
    body: t('presenton.workspace.connectThePlacesPeopleAlreadyVisitMake'),
  },
  {
    title: t('presenton.workspace.smallChangesSharedPossibilities'),
    body: t('presenton.workspace.aShadedBenchASaferCrossingA'),
    image: '/demo/storybook/garden.jpg',
  },
];

/** Presenton's slide strip, editable canvas, template settings and presentation mode. */
export function DemoPresentonPreview({ content }: { content: RemainingPreviewMeta }) {
  const { t } = useAppPreviewLocale();
  const [slides, setSlides] = useState(() => createSampleSlides(t));
  const [selected, setSelected] = useState(0);
  const [title, setTitle] = useState(() => t('presenton.workspace.aMoreWelcomingCity'));
  const themes = [
    { value: 'Fern', label: t('presenton.settings.fern') },
    { value: 'Slate', label: t('presenton.settings.slate') },
    { value: 'Paper', label: t('presenton.settings.paper') },
  ];
  const [creating, setCreating] = useState(false);
  const [mode, setMode] = useState('smart');
  const [topic, setTopic] = useState(title);
  const [count, setCount] = useState(3);
  const [outline, setOutline] = useState(() => createSampleSlides(t));
  const [template, setTemplate] = useState('Fern');
  const [previous, setPrevious] = useState<{ slides: SampleSlide[]; title: string; theme: string } | null>(null);
  const [theme, setTheme] = useState('Fern');
  const [presenting, setPresenting] = useState(false);
  const [settings, setSettings] = useState(true);
  const [exportOpen, setExportOpen] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!presenting) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setPresenting(false);
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setSelected((current) => Math.max(0, current - 1));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setSelected((current) => Math.min(slides.length - 1, current + 1));
      }
    };
    document.addEventListener('keydown', onKey, { capture: true });
    return () => document.removeEventListener('keydown', onKey, { capture: true });
  }, [presenting, slides.length]);

  const slide = slides[selected]!;
  const update = (field: 'title' | 'body' | 'notes', value: string) => {
    setSlides((v) => v.map((s, i) => (i === selected ? { ...s, [field]: value } : s)));
    setSaved(false);
  };
  return (
    <RemainingPreview content={content} kind="presenton">
      {creating && (
        <section className="pn-create">
          <h1>{t('presenton.create.new')}</h1>
          <p>{t('presenton.create.sample')}</p>
          <label>
            {t('presenton.create.prompt')}
            <textarea value={topic} rows={3} onChange={(event) => setTopic(event.target.value)} />
          </label>
          <div className="tp-fields">
            <label>
              {t('presenton.create.mode')}
              <select value={mode} onChange={(event) => setMode(event.target.value)}>
                <option value="smart">{t('presenton.create.smart')}</option>
                <option value="standard">{t('presenton.create.standard')}</option>
              </select>
            </label>
            <label>
              {t('presenton.create.count')}
              <select value={count} onChange={(event) => setCount(Number(event.target.value))}>
                {[1, 2, 3].map((value) => <option key={value}>{value}</option>)}
              </select>
            </label>
          </div>
          {mode === 'standard' && (
            <>
              <h2>{t('presenton.create.review')}</h2>
              {outline.slice(0, count).map((item, index) => (
                <label key={index}>
                  {t('presenton.main.slide')} {index + 1}
                  <input value={item.title} onChange={(event) => setOutline(outline.map((entry, i) => index === i ? { ...entry, title: event.target.value } : entry))} />
                </label>
              ))}
              <label>
                {t('presenton.create.template')}
                <select value={template} onChange={(event) => setTemplate(event.target.value)}>
                  {themes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </>
          )}
          <div className="tp-inline">
            <PreviewButton onClick={() => setCreating(false)}>{t('presenton.create.cancel')}</PreviewButton>
            <PreviewButton primary disabled={!topic.trim()} onClick={() => {
              setPrevious({ slides, title, theme });
              setSlides((mode === 'smart' ? createSampleSlides(t) : outline).slice(0, count));
              setTitle(topic);
              setTheme(mode === 'smart' ? 'Fern' : template);
              setSelected(0);
              setSaved(false);
              setCreating(false);
            }}>
              {t('presenton.create.edit')}
            </PreviewButton>
          </div>
        </section>
      )}
      {!creating && !presenting && (
        <>
          <header className="pn-header">
            <div>
              <img src={content.icon} alt={''} />
              <strong>{t('presenton.header.presenton')}</strong>
              <input
                aria-label={t('presenton.header.presentationTitle')}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setSaved(false);
                }}
              />
            </div>
            <div>
              <PreviewButton onClick={() => setSaved(true)}>
                <Check size={14} />
                {saved ? t('presenton.header.keptInPreview') : t('presenton.header.saveExample')}
              </PreviewButton>
              <PreviewButton onClick={() => setExportOpen(!exportOpen)}>
                {t('presenton.header.exportOptions')}
              </PreviewButton>
              <PreviewButton primary onClick={() => setPresenting(true)}>
                <Play size={15} />
                {t('presenton.header.present')}
              </PreviewButton>
            </div>
          </header>
          {exportOpen && (
            <section className="pn-export" role="status">
              <strong>{t('presenton.export.exportInTheInstalledApp')}</strong>
              <span>{t('presenton.export.powerPointPptxPdfPdf')}</span>
              <p>{t('presenton.export.thisStaticPreviewDoesNotCreateAn')}</p>
            </section>
          )}
          <div className={`pn-workspace${settings ? '' : ' pn-workspace--wide'}`}>
            <aside className="pn-slides">
              <div>
                <h2>{t('presenton.slides.slides')}</h2>
                <button
                  type="button"
                  aria-label={t('presenton.slides.addSampleSlide')}
                  onClick={() => {
                    setSlides((v) => [
                      ...v,
                      {
                        title: t('presenton.slides.aNewIdea'),
                        body: t('presenton.slides.writeAFewLinesToDevelopIt'),
                      },
                    ]);
                    setSelected(slides.length);
                    setSaved(false);
                  }}
                >
                  <Plus size={17} />
                </button>
              </div>
              {slides.map((s, i) => (
                <button
                  type="button"
                  key={i}
                  aria-label={t('presenton.slides.slide', {
                    number: i + 1,
                    title: s.title.replace('\n', ' '),
                  })}
                  aria-pressed={selected === i}
                  onClick={() => setSelected(i)}
                >
                  <span>{i + 1}</span>
                  <div className={`pn-mini pn-theme-${theme.toLowerCase()}`}>
                    <strong>{s.title}</strong>
                    <small>{s.body.split('\n')[0]}</small>
                  </div>
                </button>
              ))}
            </aside>
            <div role="region" aria-label={content.name} className="pn-main">
              <div className="pn-toolbar">
                <span>
                  {t('presenton.main.slide')}
                  {selected + 1} {' / '}
                  {slides.length}
                </span>
                <PreviewButton onClick={() => {
                  setExportOpen(false);
                  setCreating(true);
                }}>
                  <Plus size={15} /> {t('presenton.create.new')}
                </PreviewButton>
                {previous && (
                  <PreviewButton onClick={() => {
                    setPrevious({ slides, title, theme });
                    setTitle(previous.title);
                    setSlides(previous.slides);
                    setTheme(previous.theme);
                    setSelected(0);
                    setSaved(false);
                  }}>
                    {t('presenton.create.previous')}
                  </PreviewButton>
                )}
                <PreviewButton onClick={() => setSettings(!settings)}>
                  <SlidersHorizontal size={15} />
                  {settings ? t('presenton.main.hideSettings') : t('presenton.main.slideSettings')}
                </PreviewButton>
              </div>
              <section
                className={`pn-canvas pn-theme-${theme.toLowerCase()}${slide.image ? ' pn-canvas--image' : ''}`}
                aria-label={t('presenton.main.slideCanvas')}
              >
                <div>
                  <textarea
                    aria-label={t('presenton.main.slideTitle')}
                    rows={3}
                    value={slide.title}
                    onChange={(e) => {
                      update('title', e.target.value);
                    }}
                  />
                  <textarea
                    aria-label={t('presenton.main.slideContent')}
                    rows={4}
                    value={slide.body}
                    onChange={(e) => {
                      update('body', e.target.value);
                    }}
                  />
                  <span>{t('presenton.main.presentonSampleDeck')}</span>
                </div>
                {slide.image && (
                  <img src={slide.image} alt={t('presenton.main.sampleSlideIllustration')} />
                )}
              </section>
              <p className="pn-edit-hint">{t('presenton.main.clickTheTitleOrBodyToEdit')}</p>
              <label className="pn-speaker-notes">
                {t('presenton.main.speakerNotes')}
                <textarea
                  aria-label={t('presenton.main.speakerNotes')}
                  rows={2}
                  placeholder={t('presenton.main.addANoteForThisSlide')}
                  value={slide.notes ?? ''}
                  onChange={(e) => {
                    update('notes', e.target.value);
                  }}
                />
              </label>
            </div>
            {settings && (
              <aside className="pn-settings">
                <h2>
                  <LayoutTemplate size={17} />
                  {t('presenton.settings.slideSettings')}
                </h2>
                <label>
                  {t('presenton.settings.theme')}
                  <select value={theme} onChange={(e) => { setTheme(e.target.value); setSaved(false); }}>
                    {themes.map(({ value: x, label }) => (
                      <option value={x} key={x}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="pn-theme-swatches">
                  {themes.map(({ value: x, label }) => (
                    <button
                      type="button"
                      key={x}
                      aria-label={t('presenton.settings.useTheme', {
                        theme: label,
                      })}
                      aria-pressed={theme === x}
                      className={`pn-theme-${x.toLowerCase()}`}
                      onClick={() => { setTheme(x); setSaved(false); }}
                    >
                      <span>{t('presenton.settings.aa')}</span>
                      {label}
                    </button>
                  ))}
                </div>
                <h3>{t('presenton.settings.layout')}</h3>
                <p>
                  {slide.image
                    ? t('presenton.settings.textWithImage')
                    : t('presenton.settings.textSlide')}{' '}
                  {t('presenton.settings.illustrativeTemplate')}
                </p>
                <PreviewButton
                  onClick={() => {
                    setSlides((v) =>
                      v.map((s, i) =>
                        i === selected
                          ? { ...s, image: s.image ? undefined : '/demo/storybook/garden.jpg' }
                          : s,
                      ),
                    );
                    setSaved(false);
                  }}
                >
                  {t('presenton.settings.toggleSampleImage')}
                </PreviewButton>
              </aside>
            )}
          </div>
        </>
      )}
      {presenting && (
        <section
          className="pn-presentation"
          data-demo-nested-dialog="true"
          aria-label={t('presenton.presentation.presentationMode')}
        >
          <header>
            <strong>{title}</strong>
            <PreviewButton onClick={() => setPresenting(false)}>
              {t('presenton.presentation.exitPresentation')}
            </PreviewButton>
          </header>
          <div
            className={`pn-canvas pn-theme-${theme.toLowerCase()}${slide.image ? ' pn-canvas--image' : ''}`}
          >
            <div>
              <h1>{slide.title}</h1>
              <p>{slide.body}</p>
              <span>{t('presenton.presentation.presentonSampleDeck')}</span>
            </div>
            {slide.image && (
              <img src={slide.image} alt={t('presenton.presentation.sampleSlideIllustration')} />
            )}
          </div>
          <footer>
            <PreviewButton
              aria-label={t('presenton.presentation.previousSlide')}
              disabled={selected === 0}
              onClick={() => setSelected(selected - 1)}
            >
              <ArrowLeft size={18} />
            </PreviewButton>
            <span>
              {selected + 1} {' / '}
              {slides.length}
            </span>
            <PreviewButton
              aria-label={t('presenton.presentation.nextSlide')}
              disabled={selected === slides.length - 1}
              onClick={() => setSelected(selected + 1)}
            >
              <ArrowRight size={18} />
            </PreviewButton>
          </footer>
        </section>
      )}
    </RemainingPreview>
  );
}
