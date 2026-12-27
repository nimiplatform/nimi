import React from 'react';
import { sourceCopy } from './source-copy.js';
import { CharacterProfileText, DOSSIER_BODY_TEXT_CLASS, DOSSIER_SECTION_HEADING_CLASS } from './source-profile.js';

function distinct(values: readonly string[] = []) {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}

export function characterGuidance(profile: {
  drives?: readonly string[];
  knowledgeTopics?: readonly string[];
  boundaries?: readonly string[];
  knowledgeConstraints?: readonly string[];
}) {
  const drives = distinct(profile.drives);
  const topics = distinct(profile.knowledgeTopics);
  const boundaries = distinct(profile.boundaries);
  const constraints = distinct(profile.knowledgeConstraints).filter(item => !boundaries.includes(item));
  return drives.length || topics.length || boundaries.length || constraints.length
    ? { drives, topics, boundaries, constraints } : null;
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r033
export function CharacterGuidanceCard({ locale, guidance, topicLabel }: {
  locale: 'zh' | 'en';
  guidance: NonNullable<ReturnType<typeof characterGuidance>>;
  topicLabel?: (value: string) => string;
}) {
  const copy = sourceCopy(locale);
  const { topics, drives, boundaries, constraints } = guidance;
  const localizedTopics = topics.map((topic) => ({
    raw: topic,
    label: topicLabel ? topicLabel(topic) : topic,
  }));
  const compactTopicChips = localizedTopics.length > 0
    && localizedTopics.every((item) => item.label.length <= 14 && !/[:：]/u.test(item.label));

  return (
    <div data-testid="world-character-guidance-card" className="char-folio-section grid min-w-0 gap-6">
      {drives.length ? (
        <section data-testid="world-character-drives-section" className="min-w-0">
          <h2 className={DOSSIER_SECTION_HEADING_CLASS}>
            {copy.drivesTitle}
          </h2>
          <ul role="list" className="mt-2.5 space-y-2.5">
            {drives.map((text) => (
              <li key={text}>
                <CharacterProfileText locale={locale} text={text} lines={3} textClassName={DOSSIER_BODY_TEXT_CLASS} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {topics.length || boundaries.length || constraints.length ? (
        <section
          data-testid="world-character-knowledge-section"
          className={`min-w-0 ${drives.length ? 'border-t border-[color-mix(in_srgb,var(--nimi-border-subtle)_75%,transparent)] pt-5' : ''}`}
        >
          {topics.length ? (
            <>
              <h2 className={DOSSIER_SECTION_HEADING_CLASS}>
                {copy.knowledgeTitle}
              </h2>
              {compactTopicChips ? (
                <ul role="list" className="mt-2.5 flex flex-wrap gap-1.5">
                  {localizedTopics.map((item) => (
                    <li
                      key={item.raw}
                      className="rounded-[6px] bg-[var(--nimi-surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--nimi-text-secondary)]"
                    >
                      {item.label}
                    </li>
                  ))}
                </ul>
              ) : (
                <ul role="list" className={`mt-2.5 space-y-2 ${DOSSIER_BODY_TEXT_CLASS}`}>
                  {localizedTopics.map((item) => (
                    <li key={item.raw} className="min-w-0 break-words">
                      {item.label}
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}

          {boundaries.length || constraints.length ? (
            <div data-testid="world-character-guidance" className={`${topics.length ? 'mt-5 border-t border-[color-mix(in_srgb,var(--nimi-border-subtle)_75%,transparent)] pt-5' : ''} grid gap-5`}>
              {boundaries.length ? (
                <aside data-testid="world-character-boundaries" className="min-w-0">
                  <h3 className={DOSSIER_SECTION_HEADING_CLASS}>
                    {copy.boundariesTitle}
                  </h3>
                  <ul role="list" className="mt-2.5 space-y-2">
                    {boundaries.map((text) => (
                      <li key={text}>
                        <CharacterProfileText locale={locale} text={text} lines={3} textClassName={DOSSIER_BODY_TEXT_CLASS} />
                      </li>
                    ))}
                  </ul>
                </aside>
              ) : null}

              {constraints.length ? (
                <aside
                  data-testid="world-character-constraints"
                  className={`min-w-0 ${boundaries.length ? 'border-t border-[color-mix(in_srgb,var(--nimi-border-subtle)_75%,transparent)] pt-5' : ''}`}
                >
                  <h3 className={DOSSIER_SECTION_HEADING_CLASS}>
                    {copy.constraintsTitle}
                  </h3>
                  <ul role="list" className="mt-2.5 space-y-2">
                    {constraints.map((text) => (
                      <li key={text}>
                        <CharacterProfileText locale={locale} text={text} lines={3} textClassName={DOSSIER_BODY_TEXT_CLASS} />
                      </li>
                    ))}
                  </ul>
                </aside>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
