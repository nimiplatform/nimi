import React, { useId, useState } from 'react';
import { NimiTabs } from '@nimiplatform/kit/ui';
import { MediaAvatar } from '@nimiplatform/kit/features/media';
import type { MediaDeliveryDto } from '@nimiplatform/kit/core/sdk-contract';
import { CharacterProfileText } from './source-profile.js';
import { sourceCopy } from './source-copy.js';

type Meeting = {
  interaction?: {
    scenario?: string | null;
    greeting?: string | null;
    meetingScenes?: readonly { sceneId: string; title: string; scenario: string; greeting: string }[];
  } | null;
  dialogueExemplars?: readonly { user?: string | null; character: string }[];
};

type CharacterMeetingSource = Meeting & {
  displayName: string;
  avatarUrl?: string | null;
  avatarMedia?: MediaDeliveryDto | null;
};

export function hasCharacterMeeting({ interaction, dialogueExemplars }: Meeting) {
  return Boolean(interaction?.meetingScenes?.length || interaction?.scenario?.trim()
    || dialogueExemplars?.length || interaction?.greeting?.trim());
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r033
export function CharacterFirstMeeting({ locale, source, referenceTitle }: {
  locale: 'zh' | 'en';
  source: CharacterMeetingSource;
  referenceTitle?: string;
}) {
  const copy = sourceCopy(locale);
  const asReference = Boolean(referenceTitle);
  const id = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const interaction = source.interaction;
  const scenes = interaction?.meetingScenes ?? [];
  const selected = Math.max(0, scenes.findIndex(scene => scene.sceneId === selectedId));
  const scene = scenes[selected];
  const scenario = scene?.scenario ?? interaction?.scenario?.trim();
  const multiple = scenes.length > 1;
  const title = referenceTitle ?? copy.firstMeetingTitle;
  const heading = <h2 className="text-base font-semibold tracking-[-0.01em] text-[var(--nimi-text-primary)]">{title}</h2>;

  return <div
    data-testid={asReference ? 'world-character-partner-meeting-reference' : 'world-character-interaction-stage'}
    className="grid min-w-0 gap-6 rounded-[var(--nimi-radius-lg)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-6"
  >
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
        <CharacterProfileText locale={locale} testId="world-character-meeting-scene" text={scenario} lines={asReference ? 0 : 4} textClassName="text-sm leading-[1.76] text-[var(--nimi-text-secondary)]" />
        {scene ? <CharacterDialogueExchange locale={locale} source={source} character={scene.greeting} fullText={asReference} /> : null}
      </div>
    </section> : asReference ? heading : null}
    <CharacterDialogue locale={locale} source={source} includeGreeting={!scene} showTitle={Boolean(scene)} separated={Boolean(scenario)} fullText={asReference} />
  </div>;
}

function CharacterDialogue({ locale, source, includeGreeting = true, showTitle = false, separated = false, fullText = false }: {
  locale: 'zh' | 'en';
  source: CharacterMeetingSource;
  includeGreeting?: boolean;
  showTitle?: boolean;
  separated?: boolean;
  fullText?: boolean;
}) {
  const copy = sourceCopy(locale);
  const id = useId();
  const exemplars = source.dialogueExemplars ?? [];
  const greeting = includeGreeting ? source.interaction?.greeting?.trim() : null;
  const greetingSample = greeting && !exemplars.some(sample => !sample.user && sample.character === greeting)
    ? { user: null, character: greeting, label: copy.greetingTab } : null;
  const samples = [
    ...(greetingSample ? [greetingSample] : []),
    ...exemplars.map((sample, ordinal) => ({ ...sample,
      // Dialogue exemplars have no scene title. Do not infer one from ids or prose.
      label: copy.dialogueNumber(ordinal + 1),
    })),
  ];
  const [index, setIndex] = useState(greetingSample && exemplars.length ? 1 : 0);
  const selected = index < samples.length ? index : 0;
  const sample = samples[selected];
  if (!sample) return null;
  return <section
    data-testid="world-character-dialogue-section"
    className={`min-w-0 ${separated ? 'border-t border-[var(--nimi-border-subtle)] pt-6' : ''}`}
  >
    {showTitle || samples.length > 1 ? (
      <div className={showTitle ? 'flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--nimi-border-subtle)]' : 'min-w-0'}>
        {showTitle ? <h2 className="pb-2.5 text-base font-semibold tracking-[-0.01em] text-[var(--nimi-text-primary)]">{copy.dialogueTitle}</h2> : null}
        {samples.length > 1 ? (
          <div data-testid="world-character-dialogue-tabs" className="max-w-full">
            <NimiTabs
              ariaLabel={copy.dialogueTitle}
              value={String(selected)}
              onValueChange={(nextValue) => {
                const parsed = Number(nextValue);
                if (Number.isInteger(parsed) && parsed >= 0 && parsed < samples.length) {
                  setIndex(parsed);
                }
              }}
              className={showTitle ? 'max-w-full overflow-x-auto border-b-0' : 'max-w-full overflow-x-auto'}
              items={samples.map((item, ordinal) => ({
                value: String(ordinal),
                label: item.label,
                id: `${id}-tab-${ordinal}`,
                ariaControls: `${id}-panel`,
              }))}
            />
          </div>
        ) : null}
      </div>
    ) : null}
    <div key={selected} id={`${id}-panel`} role={samples.length > 1 ? 'tabpanel' : undefined}
      aria-labelledby={samples.length > 1 ? `${id}-tab-${selected}` : undefined}
      className={`${showTitle || samples.length > 1 ? 'mt-4' : ''} grid min-w-0 gap-3.5`}>
      <CharacterDialogueExchange locale={locale} source={source} user={sample.user} character={sample.character} fullText={fullText} />
    </div>
  </section>;
}

function CharacterDialogueExchange({ locale, source, user, character, fullText = false }: {
  locale: 'zh' | 'en';
  source: CharacterMeetingSource;
  user?: string | null;
  character: string;
  fullText?: boolean;
}) {
  const copy = sourceCopy(locale);
  return <>
      {user ? <div data-testid="world-character-dialogue-user" className="flex min-w-0 flex-col items-end gap-1">
        <span className="text-[0.6875rem] font-medium text-[var(--nimi-text-muted)]">{copy.dialogueYou}</span>
        <div className="char-dialogue-bubble-user max-w-[84%] rounded-[14px] rounded-tr-[4px] px-4 py-2.5">
          <CharacterProfileText locale={locale} text={user} lines={fullText ? 0 : 4} textClassName="text-sm leading-[1.72] text-[var(--nimi-text-primary)]" />
        </div>
      </div> : null}
      <div data-testid="world-character-dialogue-character" className="flex min-w-0 items-start gap-2.5">
        <MediaAvatar externalUrl={source.avatarUrl} delivery={source.avatarMedia} alt={source.displayName} seed={source.displayName}
          shape="circle" tone="neutral" className="mt-1 h-8 w-8 shrink-0 rounded-full"
          fallbackClassName="bg-[var(--nimi-surface-card)] text-xs font-semibold text-[var(--nimi-text-primary)]" />
        <div className="min-w-0 flex-1">
          <p className="text-[0.6875rem] font-medium text-[var(--nimi-text-muted)]">{source.displayName}</p>
          <div className="char-dialogue-bubble-character mt-1 rounded-[14px] rounded-tl-[4px] px-4 py-3">
            <CharacterProfileText locale={locale} testId="world-character-opening-line" text={character} lines={fullText ? 0 : 5} textClassName="text-[0.90625rem] leading-[1.76] text-[var(--nimi-text-primary)]" />
          </div>
        </div>
      </div>
  </>;
}
