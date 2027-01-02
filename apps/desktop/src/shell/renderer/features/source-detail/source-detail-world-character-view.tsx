import {
  CharacterVisualGallery, ExploreSourceDetail, ExploreSourceAbout, CharacterFirstMeeting, CharacterGuidanceCard,
  hasCharacterMeeting, characterHero, characterGuidance, characterAbout, characterProfileSpecs, CharacterProfileSpecsCard,
} from '@nimiplatform/home-shell-ui/explore';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollText } from 'lucide-react';
import { DesktopStageContent } from '../../components/desktop-unified-stage-shell.js';
import type { CharacterDetailView } from './source-detail-model.js';
import { abbreviatedWorkReference, relationshipDetailCopy, sourceDetailDisplayText } from './source-detail-world-character-copy.js';
import {
  buildRelationshipClueItems,
  WorldCharacterRelationshipCluesSection,
  WorldCharacterBackgroundSections,
} from './source-detail-world-character-relationship-clues.js';
import { CharacterActions } from './source-detail-character-actions.js';
import { CharacterLifeEventsSection } from './source-detail-character-content.js';
import { characterKnowledgeTopicText } from './source-detail-world-character-theme.js';

type CharacterSourceDetailPageProps = {
  source: CharacterDetailView;
  partner?: {
    displayName: string;
    avatarUrl?: string | null;
    actions: ReactNode;
    stickyActions?: ReactNode;
    status: ReactNode;
    sourceNotice: ReactNode;
    worldUnavailable?: boolean;
  };
  stats?: { friendsCount: number; likesCount: number } | null;
  onBack?: () => void;
  onOpenWorld: () => void;
  onPrimaryAction: () => void;
  onStartChat?: (initialComposerText?: string) => void;
  primaryActionJoining?: boolean;
};

function WorldCharacterWorksBlock({ source }: { source: CharacterDetailView }) {
  const { t, i18n } = useTranslation();
  const display = (text: string) => sourceDetailDisplayText(text, i18n.resolvedLanguage ?? i18n.language);
  const works = source.works.filter((work) => !work.textClue).map(work => ({
    ...work,
    summary: relationshipDetailCopy(work.summary, source.displayName, work.title, 'text'),
  }));
  const introducedWorks = works.filter(work => work.summary || work.timeLabel);
  const bibliography = works.filter(work => !work.summary && !work.timeLabel);
  const referenceClues = source.works.filter(work => work.textClue).map(work => ({
    work, reference: abbreviatedWorkReference(work.summary, source.displayName),
  }));
  const compactReferences = referenceClues.flatMap(({ work, reference }) => reference ? [{ work, reference }] : []);
  const textClues = referenceClues.filter(clue => !clue.reference).map(clue => clue.work);
  if (source.works.length === 0) return null;
  const countText = compactReferences.length === 0 && works.length > 0
    ? t('SourceDetail.works.count', {
        count: works.length,
        defaultValue: '{{count}} related works collected',
      })
    : null;
  return (
    <section data-testid="world-character-works-section" className="border-t border-[var(--nimi-border-subtle)] pt-10 pb-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold tracking-[-0.01em] text-[var(--nimi-text-primary)]">
            {t('SourceDetail.works.title', { defaultValue: 'Works collections' })}
          </h2>
          {countText ? (
            <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">{countText}</p>
          ) : null}
        </div>
      </div>

      {introducedWorks.length > 0 ? (
        <div data-testid="world-character-works-grid" className="mt-5 grid gap-4 md:grid-cols-2">
          {introducedWorks.map((work) => (
            <article key={work.id} className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-5">
              <div className="min-w-0">
                <h3 className="text-[0.9375rem] font-semibold text-[var(--nimi-text-primary)] [overflow-wrap:anywhere]">{display(work.title)}</h3>
                {work.romanizedTitle ? (
                  <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">{display(work.romanizedTitle)}</p>
                ) : null}
                {work.timeLabel ? (
                  <p className="mt-1 text-xs font-medium tabular-nums text-[var(--nimi-text-muted)]">{display(work.timeLabel)}</p>
                ) : null}
              </div>
              {work.summary ? (
                <p className="mt-2.5 text-sm leading-[1.75] text-[var(--nimi-text-secondary)]">{display(work.summary)}</p>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}

      {bibliography.length > 0 || compactReferences.length > 0 ? <div className="mt-6">
        <h3 className="text-xs font-semibold tracking-[0.02em] text-[var(--nimi-text-muted)]">{t('SourceDetail.works.bibliographyTitle')}</h3>
        <ul data-testid="world-character-bibliography" className="mt-3 grid gap-x-8 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {bibliography.map(work => <li key={work.id} className="min-w-0 text-sm leading-6 text-[var(--nimi-text-primary)] [overflow-wrap:anywhere]">
            {display(work.title)}
            {work.romanizedTitle ? <p className="text-xs text-[var(--nimi-text-muted)]">{display(work.romanizedTitle)}</p> : null}
          </li>)}
          {compactReferences.map(({ work, reference }) => <li key={work.id} className="min-w-0 text-sm leading-6 text-[var(--nimi-text-primary)] [overflow-wrap:anywhere]">
            {display(reference)}
            {work.timeLabel ? <p className="text-xs tabular-nums text-[var(--nimi-text-muted)]">{display(work.timeLabel)}</p> : null}
          </li>)}
        </ul>
      </div> : null}

      {textClues.length > 0 ? (
        <div
          data-testid="world-character-text-clues"
          className="mt-6 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-5 py-4"
        >
          <div className="flex items-center gap-1.5 text-[var(--nimi-text-muted)]">
            <ScrollText aria-hidden className="h-3.5 w-3.5" />
            <h4 className="text-xs font-semibold">
              {t('SourceDetail.works.textCluesTitle', { defaultValue: 'Writing clues' })}
            </h4>
          </div>
          <ul className="mt-2.5 space-y-1.5">
            {textClues.map((clue) => (
              <li
                key={clue.id}
                className="text-sm leading-6 text-[var(--nimi-text-secondary)]"
              >
                {display(clue.summary ?? clue.title)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r033
// One layout serves both source kinds. Optional sections use authored data;
// names, species and narrative prose never choose a character-specific template.
export function CharacterSourceDetailPage(props: CharacterSourceDetailPageProps) {
  const { t, i18n } = useTranslation();
  const { source } = props;
  const partner = props.partner;
  const profile = source.characterProfile;

  // Prefer the character's own cover over the shared World banner when authored.
  const bannerMedia = source.profileCoverMedia ?? source.worldBannerMedia ?? source.referenceImageMedia;
  const bannerUrl = source.profileCoverUrl ?? source.worldBannerUrl ?? source.referenceImageUrl;

  const hasMeeting = hasCharacterMeeting(profile);
  const lifeEvents = profile.milestones.filter(milestone => milestone.kind !== 'work');
  const relationships = buildRelationshipClueItems(source, t);
  const hasPeople = relationships.some(item => item.group === 'people');
  const hasLifeOrObjects = relationships.some(item => item.group === 'life' || item.group === 'objects');
  const guidance = characterGuidance(profile);
  const locale = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const hero = characterHero(locale, source.displayName, profile);
  const specs = characterProfileSpecs(profile);
  const about = characterAbout({
    narrative: profile.narrativeSummary, entitySummary: source.entity?.summary, summary: source.bio,
    role: profile.role, profileLine: profile.profileLine, disposition: profile.disposition,
  });

  const hasStageColumn = Boolean(
    about.introduction || about.disposition
    || hasMeeting
    || lifeEvents.length
    || partner?.sourceNotice,
  );
  const hasDossierColumn = Boolean(
    partner?.status
    || guidance
    || specs
    || hasPeople
    || hasLifeOrObjects,
  );

  const displayName = partner?.displayName ?? source.displayName;
  const avatarUrl = partner ? partner.avatarUrl : source.avatarUrl;
  const avatarMedia = partner?.avatarUrl ? undefined : source.avatarMedia;

  const pageContent = (
    <>
      <ExploreSourceDetail
        locale={locale} compact={Boolean(partner)}
        displayName={displayName} {...hero}
        bannerMedia={bannerMedia} bannerUrl={bannerUrl}
        world={!partner?.worldUnavailable && source.worldId && source.worldName ? { name: source.worldName, target: { open: props.onOpenWorld } } : undefined}
        avatarMedia={avatarMedia} avatarUrl={avatarUrl}
        voiceSample={source.voiceSample}
        stickyActions={partner ? null : <CharacterActions {...props} compact />}
        actions={partner ? partner.actions : <CharacterActions {...props} />}
        gallery={source.visualGallery.length > 0 ? (
          <CharacterVisualGallery locale={locale}
            characterName={source.displayName}
            items={source.visualGallery}
          />
        ) : null}
        profile={hasStageColumn ? <>
          {partner?.sourceNotice}
          <ExploreSourceAbout locale={locale} name={source.displayName} {...about} />
          {hasMeeting && <CharacterFirstMeeting locale={locale}
            source={{ displayName: source.displayName, avatarUrl: source.avatarUrl, avatarMedia: source.avatarMedia,
              interaction: profile.interaction, dialogueExemplars: profile.dialogueExemplars }}
            referenceTitle={partner ? t('runtimeConfig.partners.meetingReference') : undefined} />}
          <CharacterLifeEventsSection lifeEvents={lifeEvents} />
        </> : null}
        dossier={hasDossierColumn ? <>
          {partner?.status ? <div className="char-folio-section">{partner.status}</div> : null}
          {specs && <CharacterProfileSpecsCard locale={locale} specs={specs} inlineAppearance={Boolean(partner)} />}
          {guidance && <CharacterGuidanceCard locale={locale} guidance={guidance} topicLabel={value => characterKnowledgeTopicText(value, t)} />}
          <WorldCharacterRelationshipCluesSection source={source} />
          <WorldCharacterBackgroundSections source={source} />
        </> : null}
      />

      <WorldCharacterWorksBlock source={source} />
    </>
  );

  return (
    <div data-testid="character-source-detail-page" data-source-kind={source.sourceKind} className="char-profile-root flex min-h-0 flex-1 flex-col">
      {partner ? (
        <div className="@container min-w-0 flex-1">
          {pageContent}
        </div>
      ) : (
        <DesktopStageContent className="min-w-0 flex-1">
          {pageContent}
        </DesktopStageContent>
      )}
    </div>
  );
}
