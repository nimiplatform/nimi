import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Compass,
  Fingerprint,
  Leaf,
  LockKeyhole,
  MessagesSquare,
  Users,
} from 'lucide-react';
import type { RemainingPreviewMeta } from '../content/landing-content.remaining-apps.js';
import { PreviewButton } from './demo-third-party-shared.js';
import { PreviewHeading, PreviewNav, RemainingPreview } from './demo-remaining-shared.js';

/** Inscape's sage-paper Today / Relationships / Self shell and inner-landscape artwork. */
export function DemoInscapePreview({ content }: { content: RemainingPreviewMeta }) {
  const { t } = useAppPreviewLocale();
  const [view, setView] = useState('today');
  const moodLabels: Record<string, string> = {
    calm: t('inscape.mood.calm'),
    bright: t('inscape.mood.bright'),
    tangled: t('inscape.mood.tangled'),
    low: t('inscape.mood.low'),
    restless: t('inscape.mood.restless'),
  };
  const [mood, setMood] = useState('calm');
  const [exploring, setExploring] = useState<'note' | 'roundtable' | 'reading' | null>(null);
  const [voice, setVoice] = useState(0);
  const [tried, setTried] = useState(false);
  const voices = [
    ['Ni', t('inscape.roundtable.ni')], ['Ne', t('inscape.roundtable.ne')],
    ['Si', t('inscape.roundtable.si')], ['Se', t('inscape.roundtable.se')],
    ['Ti', t('inscape.roundtable.ti')], ['Te', t('inscape.roundtable.te')],
    ['Fi', t('inscape.roundtable.fi')], ['Fe', t('inscape.roundtable.fe')],
  ] as const;
  const [draft, setDraft] = useState(() => t('inscape.workspace.iWantToTrySomethingNewBut'));
  const [entries, setEntries] = useState(() => [
    { text: t('inscape.workspace.afterSlowingDownINoticedIWas'), tried: false },
  ]);
  const [card, setCard] = useState(0);
  const nav = [
    { id: 'today', label: t('inscape.workspace.today'), Icon: Compass },
    { id: 'relationship', label: t('inscape.workspace.betweenUs'), Icon: Users },
    { id: 'self', label: t('inscape.workspace.aboutMe'), Icon: Fingerprint },
    { id: 'archive', label: t('inscape.workspace.fieldNotes'), Icon: BookOpen },
  ];
  return (
    <RemainingPreview content={content} kind="inscape">
      <div className="rp-shell">
        <PreviewNav
          content={content}
          items={nav}
          active={view}
          onSelect={(id) => {
            setView(id);
            setExploring(null);
          }}
          footer={
            <>
              <Leaf size={23} />
              <p>{t('inscape.workspace.gettingToKnowYourselfIsAnAdventure')}</p>
              <small>{t('inscape.workspace.sampleSpace18')}</small>
            </>
          }
        />
        <div role="region" aria-label={content.name} className="rp-main">
          <div className="is-breadcrumb">
            {t('inscape.main.mySpace')}
            {nav.find((x) => x.id === view)?.label}
            <span>
              <LockKeyhole size={13} />
              {t('inscape.main.privateLocalFirst')}
            </span>
          </div>
          <div className="rp-page">
            {view === 'today' && !exploring ? (
              <>
                <PreviewHeading
                  title={t('inscape.main.aLittleCloserToYourself')}
                  description={t('inscape.main.beginWithASmallMomentAFeeling')}
                />
                <section className="is-hero">
                  <h2>
                    {t('inscape.hero.everyFeelingHas')}
                    <br />
                    {t('inscape.hero.aStoryBehindIt')}
                  </h2>
                  <p>
                    {t('inscape.hero.putThatThoughtYouVeBeenCirclingHere')}
                    <br />
                    {t('inscape.hero.considerAPossibilityBeyondYourUsualHabits')}
                  </p>
                  <PreviewButton primary onClick={() => setExploring('note')}>
                    {t('inscape.hero.startWithASmallMoment')}
                    <ArrowUpRight size={16} />
                  </PreviewButton>
                </section>
                <section className="is-mood">
                  <h3>{t('inscape.mood.whatIsYourInnerWeather')}</h3>
                  <div>
                    {[
                      { value: 'calm', label: t('inscape.mood.calm') },
                      { value: 'bright', label: t('inscape.mood.bright') },
                      { value: 'tangled', label: t('inscape.mood.tangled') },
                      { value: 'low', label: t('inscape.mood.low') },
                      { value: 'restless', label: t('inscape.mood.restless') },
                    ].map(({ value: x, label }) => (
                      <button
                        type="button"
                        key={x}
                        aria-pressed={mood === x}
                        onClick={() => setMood(x)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </section>
                <h2 className="rp-section-title">{t('inscape.main.whereShallWeWander')}</h2>
                <div className="is-paths">
                  {[
                    {
                      mode: 'roundtable',
                      name: t('inscape.main.innerRoundtable'),
                      text: t('inscape.main.whenYouReTornLetDifferentPerspectivesSit'),
                      Icon: MessagesSquare,
                    },
                    {
                      mode: 'reading',
                      name: t('inscape.main.behindTheFeeling'),
                      text: t('inscape.main.startWithASmallMomentAndNotice'),
                      Icon: Leaf,
                    },
                    {
                      mode: 'relationship',
                      name: t('inscape.relationships.title'),
                      text: t('inscape.main.whyCanTheSameWordsSoundSo'),
                      Icon: Users,
                    },
                  ].map(({ mode, name, text, Icon }) => (
                    <button
                      type="button"
                      key={name}
                      onClick={() => mode === 'relationship'
                        ? setView('relationship')
                        : setExploring(mode === 'roundtable' ? 'roundtable' : 'reading')}
                    >
                      <Icon size={25} />
                      <h3>{name}</h3>
                      <p>{text}</p>
                      <ArrowUpRight size={16} />
                    </button>
                  ))}
                </div>
                <section className="is-reflection-card">
                  <p>
                    {
                      [
                        t('inscape.reflectionCard.whichRecentSmallDecisionFeltMostLike'),
                        t('inscape.reflectionCard.withoutAnyShouldsHowWouldYouSpend'),
                      ][card]
                    }
                  </p>
                  <PreviewButton onClick={() => setCard(1 - card)}>
                    {t('inscape.reflectionCard.drawAnotherCard')}
                  </PreviewButton>
                </section>
              </>
            ) : exploring ? (
              <>
                <PreviewButton onClick={() => setExploring(null)}>
                  <ArrowLeft size={15} />
                  {t('inscape.main.backToYourSpace')}
                </PreviewButton>
                <PreviewHeading
                  title={exploring === 'roundtable' ? t('inscape.main.innerRoundtable') : t('inscape.main.startWithThisSmallMoment')}
                  description={t('inscape.main.feelingNowSampleReflection', {
                    mood: moodLabels[mood]!,
                  })}
                />
                <label>
                  {t('inscape.main.whatHappened')}
                  <textarea
                    rows={6}
                    value={draft}
                    onChange={(e) => {
                      setDraft(e.target.value);
                    }}
                  />
                </label>
                {exploring === 'roundtable' ? (
                  <section className="is-reading">
                    <p>{t('inscape.roundtable.example')}</p>
                    <div className="is-mood">
                      <div>
                        {voices.map(([label], i) => (
                          <button type="button" key={label} aria-pressed={voice === i} onClick={() => setVoice(i)}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <p aria-live="polite">{voices[voice]![1]}</p>
                    <p>{t('inscape.roundtable.experiment')}</p>
                    <PreviewButton aria-pressed={tried} onClick={() => setTried(!tried)}>
                      {tried ? t('inscape.roundtable.undo') : t('inscape.roundtable.tried')}
                    </PreviewButton>
                  </section>
                ) : exploring === 'reading' ? (
                  <section className="is-reading">
                    <h2>{t('inscape.reading.lookFromAnotherAngle')}</h2>
                    <p>{t('inscape.reading.thisSavedExampleInvitesYouToNotice')}</p>
                    <p>{t('inscape.reading.askYourselfIsThereAVerySmall')}</p>
                  </section>
                ) : (
                  <PreviewButton disabled={!draft.trim()} onClick={() => setExploring('reading')}>
                    {t('inscape.roundtable.read')}
                  </PreviewButton>
                )}
                <PreviewButton
                  primary
                  disabled={!draft.trim()}
                  onClick={() => {
                    setEntries((v) => [{ text: draft, tried: exploring === 'roundtable' && tried }, ...v]);
                    setTried(false);
                    setView('archive');
                    setExploring(null);
                  }}
                >
                  {t('inscape.main.addToSampleJournal')}
                </PreviewButton>
              </>
            ) : view === 'archive' ? (
              <>
                <PreviewHeading
                  title={t('inscape.main.fieldNotes')}
                  description={t('inscape.main.keepDiscoveriesFromYourJourneyHereEdits')}
                />
                {entries.map((entry, i) => (
                  <article className="is-journal" key={i}>
                    <span>
                      {t('inscape.main.entry')}
                      {entries.length - i} {t('inscape.main.sample')}
                    </span>
                    <p>{entry.text}</p>
                    {entry.tried && <small>{t('inscape.roundtable.tried')} · {t('inscape.roundtable.experiment')}</small>}
                  </article>
                ))}
              </>
            ) : view === 'self' ? (
              <>
                <PreviewHeading
                  title={t('inscape.main.aboutMe')}
                  description={t('inscape.main.takeYourTimeGettingToKnowDifferent')}
                />
                <section className="is-reading">
                  <h2>{t('inscape.reading.aSelfPortraitStillGrowing')}</h2>
                  <p>{t('inscape.reading.cognitiveFunctionsOfferOnePerspectiveOnUnderstanding')}</p>
                </section>
                <div className="is-functions">
                  {[
                    [t('inscape.main.introvertedIntuitionNi'), 72],
                    [t('inscape.main.extravertedFeelingFe'), 61],
                    [t('inscape.main.introvertedThinkingTi'), 54],
                    [t('inscape.main.extravertedSensingSe'), 43],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <span>{label}</span>
                      <meter
                        min={0}
                        max={100}
                        value={Number(value)}
                        aria-label={t('inscape.main.sampleTendency', { label: label ?? '' })}
                      />
                      <small>{t('inscape.main.sample2')}</small>
                    </div>
                  ))}
                </div>
                <PreviewButton onClick={() => setView('archive')}>
                  {t('inscape.main.viewReflectionJournal')}
                </PreviewButton>
              </>
            ) : (
              <>
                <PreviewHeading
                  title={t('inscape.main.betweenUs')}
                  description={t('inscape.main.lookThroughAnotherWindowIntoEachOtherS')}
                />
                <section className="is-reading">
                  <h2>{t('inscape.reading.twoRhythmsOfCommunication')}</h2>
                  <p>{t('inscape.reading.somePeopleThinkAloudOthersOrganizeThoughts')}</p>
                  <label>
                    {t('inscape.reading.somethingYouWantToSay')}
                    <textarea
                      value={draft}
                      rows={4}
                      onChange={(e) => {
                        setDraft(e.target.value);
                      }}
                    />
                  </label>
                  <details>
                    <summary>{t('inscape.reading.viewAPerspectiveTakingExample')}</summary>
                    <p>{t('inscape.reading.thisMattersToMeIDLikeTo')}</p>
                  </details>
                </section>
              </>
            )}
            <p className="is-disclaimer">
              {t('inscape.main.inscapeHelpsYouExploreNotDefineYourself')}
            </p>
          </div>
        </div>
      </div>
    </RemainingPreview>
  );
}
