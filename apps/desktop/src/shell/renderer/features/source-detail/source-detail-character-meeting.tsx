import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NimiTabs } from '@nimiplatform/kit/ui';
import type { SourceDetailData } from './source-detail-model.js';
import { CharacterProfileText } from './source-detail-character-content.js';
import { CharacterDialogue, CharacterDialogueExchange } from './source-detail-character-dialogue.js';

// @nimi-authority: rule.nimi.desktop.product-surfaces.r033
export function CharacterFirstMeeting({ source, asReference = false }: { source: SourceDetailData; asReference?: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const interaction = source.characterProfile.interaction;
  const scenes = interaction?.meetingScenes ?? [];
  const selected = Math.max(0, scenes.findIndex(scene => scene.sceneId === selectedId));
  const scene = scenes[selected];
  const scenario = scene?.scenario ?? interaction?.scenario?.trim();
  const multiple = scenes.length > 1;
  const title = asReference ? t('runtimeConfig.partners.meetingReference') : t('SourceDetail.worldCharacter.firstMeetingTitle');
  const heading = <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--nimi-text-primary)]">{title}</h2>;

  return <div className="grid min-w-0 gap-6">
    {scenario ? <section data-testid="world-character-first-meeting-section" className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        {heading}
        {!multiple && scene ? <span className="text-xs text-[var(--nimi-text-muted)]">{scene.title}</span> : null}
      </div>
      {multiple ? (
        <div data-testid="world-character-meeting-tabs" className="mt-3">
          <NimiTabs
            ariaLabel={title}
            value={scene?.sceneId ?? ''}
            onValueChange={setSelectedId}
            className="max-w-full overflow-x-auto"
            items={scenes.map((item, index) => ({
              value: item.sceneId,
              label: item.title,
              id: `${id}-tab-${index}`,
              ariaControls: `${id}-panel`,
            }))}
          />
        </div>
      ) : null}
      <div key={scene?.sceneId ?? 'scenario'} id={`${id}-panel`} role={multiple ? 'tabpanel' : undefined}
        aria-labelledby={multiple ? `${id}-tab-${selected}` : undefined} tabIndex={multiple ? 0 : undefined}
        className="mt-4 grid min-w-0 gap-4 focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]">
        <CharacterProfileText testId="world-character-meeting-scene" text={scenario} lines={asReference ? 0 : 4} textClassName="text-sm leading-[1.76] text-[var(--nimi-text-secondary)]" />
        {scene ? <CharacterDialogueExchange source={source} character={scene.greeting} fullText={asReference} /> : null}
      </div>
    </section> : asReference ? heading : null}
    <CharacterDialogue source={source} includeGreeting={!scene} showTitle={Boolean(scene)} separated={Boolean(scenario)} fullText={asReference} />
  </div>;
}
