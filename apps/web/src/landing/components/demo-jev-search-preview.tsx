import { useAppPreviewLocale } from '../i18n/app-preview-locale.js';
import { useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Globe2,
  Search,
  KeyRound,
  SlidersHorizontal,
} from 'lucide-react';
import type { JevSearchPreviewContent } from '../content/landing-content.third-party.js';
import { PreviewButton, PreviewCredits } from './demo-third-party-shared.js';

/** Landing-owned replica of jev-search's routes/index, search-box, filters and results. */
export function DemoJevSearchPreview({ content }: { content: JevSearchPreviewContent }) {
  const { previewLang, t } = useAppPreviewLocale();
  const [query, setQuery] = useState<string>(() => content.query);
  const [searched, setSearched] = useState(false);
  const [example, setExample] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const [settings, setSettings] = useState(false);
  const [range, setRange] = useState(30);
  const [newest, setNewest] = useState(false);
  const [sources, setSources] = useState<string[]>([]);
  const search = (value: string) => {
    const index = Math.max(0, content.examples.indexOf(value.trim()));
    setExample(index);
    setQuery(value);
    setHovered(null);
    setSources([...new Set(content.results.filter((row) => row.example === index).map((row) => row.source))]);
    setRange(index === 1 ? 0 : 30);
    setSearched(true);
  };
  const available = content.results.filter((row) => row.example === example && (!range || row.days <= range));
  const results = available.filter((row) => sources.includes(row.source));
  if (newest) results.sort((a, b) => a.days - b.days);
  return (
    <div className="tp-preview jev-search-preview" data-demo-jev-search-root lang={previewLang}>
      <header className="jev-search-header">
        <button type="button" className="jev-wordmark" onClick={() => setSearched(false)}>
          {t('jevSearch.searchHeader.jev')}
          <span>{t('jevSearch.searchHeader.search')}</span>
        </button>
        <PreviewButton
          aria-label={t('jevSearch.searchHeader.searchSettings')}
          onClick={() => setSettings(!settings)}
        >
          <KeyRound size={17} />
        </PreviewButton>
      </header>
      <div
        role="region"
        aria-label={t('jevSearch.workspace.search')}
        className={`jev-search-main${searched ? ' jev-search-main--results' : ''}`}
      >
        {settings ? (
          <section className="jev-settings">
            <h2>{t('jevSearch.settings.searchSettings')}</h2>
            <p>{t('jevSearch.settings.inTheInstalledAppConnectYourSearch1api')}</p>
            <p>{t('jevSearch.settings.thisPreviewUsesASavedExampleAnd')}</p>
            <PreviewButton onClick={() => setSettings(false)}>
              {t('jevSearch.settings.backToSearch')}
            </PreviewButton>
          </section>
        ) : (
          <>
            {!searched && (
              <>
                <h1 className="jev-wordmark">
                  {t('jevSearch.workspace.jev')}
                  <span>{t('jevSearch.workspace.search')}</span>
                </h1>
                <p className="jev-tagline">{content.tagline}</p>
              </>
            )}
            <form
              className="jev-query"
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                if (query.trim()) search(query);
              }}
            >
              <Search size={20} aria-hidden="true" />
              <input
                aria-label={t('jevSearch.workspace.search')}
                placeholder={t('jevSearch.workspace.askInPlainLanguage')}
                value={query}
                maxLength={300}
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
              />
              <button
                type="submit"
                aria-label={t('jevSearch.workspace.showExampleSearchResults')}
                disabled={!query.trim()}
              >
                <ArrowUpRight size={21} />
              </button>
            </form>
            {!searched ? (
              <>
                <ul className="jev-examples" aria-label={t('jevSearch.workspace.exampleSearches')}>
                  {content.examples.map((example, index) => (
                    <li key={example}>
                      <button
                        type="button"
                        onMouseEnter={() => setHovered(index)}
                        onMouseLeave={() => setHovered(null)}
                        onFocus={() => setHovered(index)}
                        onBlur={() => setHovered(null)}
                        onClick={() => search(example)}
                      >
                        {example}
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="jev-engine-strip">
                  {['Google', 'DuckDuckGo', 'Yandex', 'Hacker News', 'Reddit', 'GitHub', 'X', 'arXiv', 'YouTube', 'Wikipedia', 'IMDb', 'WeChat'].map((name) => (
                    <span key={name} data-active={content.results.some((row) => row.example === hovered && row.source === name)}>
                      {name}
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="jev-filter-row">
                  <SlidersHorizontal size={15} aria-hidden="true" />
                  <label>
                    <span className="tp-sr-only">{t('jevSearch.workspace.timeRange')}</span>
                    <select value={range} onChange={(event) => setRange(Number(event.target.value))}>
                      <option value={0}>{t('jevSearch.workspace.anyTime')}</option>
                      <option value={7}>{t('jevSearch.workspace.pastWeek')}</option>
                      <option value={30}>{t('jevSearch.workspace.pastMonth')}</option>
                      <option value={365}>{t('jevSearch.workspace.pastYear')}</option>
                    </select>
                  </label>
                  {[...new Set(content.results.filter((row) => row.example === example).map((row) => row.source))].map((name) => (
                    <PreviewButton
                      key={name}
                      aria-pressed={sources.includes(name)}
                      disabled={sources.length === 1 && sources.includes(name)}
                      onClick={() => setSources(sources.includes(name) ? sources.filter((source) => source !== name) : [...sources, name])}
                    >
                      {name} · {available.filter((row) => row.source === name).length}
                    </PreviewButton>
                  ))}
                  <label>
                    <span className="tp-sr-only">{t('jevSearch.workspace.order')}</span>
                    <select value={newest ? 'date' : 'rank'} onChange={(event) => setNewest(event.target.value === 'date')}>
                      <option value="rank">{t('jevSearch.workspace.match')}</option>
                      <option value="date">{t('jevSearch.workspace.newest')}</option>
                    </select>
                  </label>
                  <span>
                    {results.length} {t('jevSearch.workspace.exampleLinks')}
                  </span>
                </div>
                <p className="jev-example-note">
                  {t('jevSearch.workspace.savedExampleResultsFiltersExploreThis', { topic: content.examples[example]! })}
                </p>
                <details className="jev-details">
                  <summary>{t('jevSearch.workspace.details')}</summary>
                  {sources.map((name) => (
                    <p key={name}>{name} · {['Rust async runtimes', 'Framework laptop reviews', 'speculative decoding'][example]}</p>
                  ))}
                </details>
                {!results.length && <p>{t('jevSearch.workspace.empty')}</p>}
                <ol className="jev-results">
                  {results.map((result) => (
                    <li key={result.title}>
                      <div>
                        <Globe2 size={13} aria-hidden="true" />
                        {result.url}
                        <span>
                          {'· '}
                          {result.source} · {t('jevSearch.workspace.age', { days: result.days })}
                        </span>
                      </div>
                      <h2>{result.title}</h2>
                      <p>{result.description}</p>
                      <small>
                        <i />
                        {result.relevance}
                        {t('jevSearch.workspace.onTopicIllustrativeScore')}
                      </small>
                    </li>
                  ))}
                </ol>
                <PreviewButton onClick={() => setSearched(false)}>
                  <ArrowLeft size={15} />
                  {t('jevSearch.workspace.backToExamples')}
                </PreviewButton>
              </>
            )}
          </>
        )}
      </div>
      <PreviewCredits />
    </div>
  );
}
