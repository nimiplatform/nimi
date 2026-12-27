import * as React from 'react';
import type { ReactNode, Ref } from 'react';
import { Timeline, TimelineGroup } from '@nimiplatform/kit/ui';
import type { WorldArticleSection, WorldReadingEntry } from './reading-model.js';
import { WorldStoryMarkdown } from './world-story-markdown.js';

const sectionLabels = {
  zh: {
    "rules": "世界规则",
    "systems": "世界系统",
    "levels": "层级",
    "taboos": "禁忌",
    "topology": "世界结构",
    "causality": "因果设定",
    "languages": "语言",
    "history": "世界历史"
  },
  en: {
    "rules": "Rules",
    "systems": "World systems",
    "levels": "Levels",
    "taboos": "Taboos",
    "topology": "World structure",
    "causality": "Causality",
    "languages": "Languages",
    "history": "World history"
  },
};

function ReaderParagraph({ text, preWrap }: { text: string; preWrap?: boolean }) {
  return (
    <p className={preWrap ? 'world-reader-paragraph world-reader-paragraph--prewrap' : 'world-reader-paragraph'}>
      {text}
    </p>
  );
}

function ReaderEntryTitle({ text }: { text: string }) {
  return <h3 className="world-reader-entry-title">{text}</h3>;
}

function ReaderEntry({ entry }: { entry: WorldReadingEntry }) {
  return (
    <article className="world-reader-entry">
      {entry.title ? <ReaderEntryTitle text={entry.title} /> : null}
      {entry.body.length ? (
        <div className="world-reader-entry-body">
          {entry.body.map((text, index) => <ReaderParagraph key={index} text={text} preWrap />)}
        </div>
      ) : null}
    </article>
  );
}

type HistoryChunk =
  | { kind: 'timeline'; items: WorldReadingEntry[] }
  | { kind: 'entry'; entry: WorldReadingEntry };

// Dated events keep their supplied order and render on one quiet timeline;
// undated entries fall back to the regular reading layout in place.
function ReaderHistoryEntries({ entries }: { entries: WorldReadingEntry[] }) {
  const chunks: HistoryChunk[] = [];
  entries.forEach((entry) => {
    if (entry.time) {
      const last = chunks[chunks.length - 1];
      if (last && last.kind === 'timeline') last.items.push(entry);
      else chunks.push({ kind: 'timeline', items: [entry] });
    } else {
      chunks.push({ kind: 'entry', entry });
    }
  });
  return (
    <div className="world-reader-entries">
      {chunks.map((chunk, chunkIndex) => chunk.kind === 'timeline' ? (
        <Timeline key={`timeline-${chunkIndex}`} className="world-reader-timeline">
          {chunk.items.map((entry, itemIndex) => (
            <TimelineGroup
              key={entry.id}
              date={entry.time ? <span className="world-reader-timeline-date">{entry.time}</span> : undefined}
              tone="neutral"
              isLast={itemIndex === chunk.items.length - 1}
            >
              {entry.title ? <ReaderEntryTitle text={entry.title} /> : null}
              {entry.body.length ? (
                <div className="world-reader-entry-body">
                  {entry.body.map((text, index) => <ReaderParagraph key={index} text={text} preWrap />)}
                </div>
              ) : null}
            </TimelineGroup>
          ))}
        </Timeline>
      ) : (
        <ReaderEntry key={chunk.entry.id} entry={chunk.entry} />
      ))}
    </div>
  );
}

function ReaderCausalityFacts({ facts }: { facts: { id: string; label: string; value: string }[] }) {
  return (
    <dl className="world-reader-facts">
      {facts.map((fact) => (
        <div key={fact.id} className="world-reader-fact-row">
          <dt className="world-reader-fact-label">{fact.label}</dt>
          <dd className="world-reader-fact-value">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ExploreWorldArticle({ locale, title, eraLabel, articleRef, story, sections, notice, openLink }: {
  locale: 'zh' | 'en';
  title: string;
  eraLabel?: string | null;
  articleRef?: Ref<HTMLElement>;
  story: string;
  sections: WorldArticleSection[];
  notice?: ReactNode;
  openLink?: (url: string) => void;
}) {
  const labels = sectionLabels[locale];
  const storyLabel = locale === 'zh' ? '世界设定' : 'World setting';
  const masthead = (
    <header className="world-reader-masthead" data-testid="world-reader-masthead">
      <div className="world-reader-masthead-kicker">
        <span>{storyLabel}</span>
        {eraLabel ? (
          <>
            <span className="world-reader-masthead-dot" aria-hidden="true" />
            <span>{eraLabel}</span>
          </>
        ) : null}
      </div>
      <h1 className="world-reader-masthead-title">{title}</h1>
      <div className="world-reader-masthead-rule" aria-hidden="true" />
    </header>
  );

  return (
    <article ref={articleRef} className="world-reader-article" data-testid="world-detail-reader-content">
      {notice}
      {story ? (
        <section id="world-reader-story" data-toc-label={storyLabel} tabIndex={-1} className="world-reader-story-section">
          {masthead}
          <WorldStoryMarkdown content={story} title={title} openLink={openLink} />
        </section>
      ) : masthead}
      {sections.map(({ section, items, causalityFacts }) => (
        <section key={section} id={'world-reader-' + section} data-reading-section={section} data-toc-label={labels[section]} tabIndex={-1} className="world-reader-section">
          <h2 className="world-reader-section-title">{labels[section]}</h2>
          {section === 'history' ? <ReaderHistoryEntries entries={items} /> : (
            <div className="world-reader-entries">
              {items.map((entry) => <ReaderEntry key={entry.id} entry={entry} />)}
              {causalityFacts?.length ? <ReaderCausalityFacts facts={causalityFacts} /> : null}
            </div>
          )}
        </section>
      ))}
    </article>
  );
}
