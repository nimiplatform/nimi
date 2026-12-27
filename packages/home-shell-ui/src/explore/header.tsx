import * as React from 'react';
import { useEffect, useState, type ReactNode } from 'react';
import { UsersRound } from 'lucide-react';
import { SearchField, NimiText } from '@nimiplatform/kit/ui';
import { useExplore } from './presentation.js';
import { exploreCopy } from './copy.js';

export type ExploreDiscoveryViewId = 'worlds' | 'characters';

export const EXPLORE_DISCOVERY_VIEW_IDS: readonly ExploreDiscoveryViewId[] = [
  'worlds',
  'characters',
] as const;

const ICON_WORLDS = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <path d="M2 12h20" />
    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
  </svg>
);

const ICON_CHARACTERS = <UsersRound size={16} aria-hidden="true" />;

export function ExploreSectionNav({
  active,
  onSelect,
}: {
  active: ExploreDiscoveryViewId | null;
  onSelect: (section: ExploreDiscoveryViewId) => void;
}) {
  const { locale } = useExplore();
  const copy = exploreCopy(locale);
  const navLabel = copy.sectionNavLabel;
  const activeIndex = active === null ? -1 : EXPLORE_DISCOVERY_VIEW_IDS.indexOf(active);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <nav
        aria-label={navLabel}
        className="flex min-w-0 items-center"
        data-testid="explore-section-nav"
      >
        <div
          role="tablist"
          aria-label={navLabel}
          className="flex min-w-0 items-center gap-7"
          onKeyDown={(event) => {
            if (EXPLORE_DISCOVERY_VIEW_IDS.length <= 1) return;
            const current = activeIndex >= 0 ? activeIndex : 0;
            const next = event.key === 'ArrowRight'
              ? (current + 1) % EXPLORE_DISCOVERY_VIEW_IDS.length
              : event.key === 'ArrowLeft'
                ? (current + EXPLORE_DISCOVERY_VIEW_IDS.length - 1) % EXPLORE_DISCOVERY_VIEW_IDS.length
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? EXPLORE_DISCOVERY_VIEW_IDS.length - 1
                    : null;
            if (next === null) return;
            event.preventDefault();
            onSelect(EXPLORE_DISCOVERY_VIEW_IDS[next]!);
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
          }}
        >
          {EXPLORE_DISCOVERY_VIEW_IDS.map((id, index) => {
            const isActive = id === active;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={isActive || (activeIndex < 0 && index === 0) ? 0 : -1}
                data-testid={`explore-section-tab-${id}`}
                data-titlebar-interactive="true"
                onClick={() => onSelect(id)}
                className={`relative inline-flex h-12 shrink-0 items-center gap-2 rounded-md text-[15px] transition-[color,transform] duration-200 ease-out after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:transition-colors hover:text-[color:var(--nimi-fg-1)] active:scale-[0.97] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] ${isActive ? 'font-semibold text-[color:var(--nimi-status-info-soft-text)] after:bg-[color:var(--nimi-action-primary-bg)]' : 'font-medium text-[color:var(--nimi-fg-2)] after:bg-transparent'}`}
                style={{ fontFamily: 'var(--nimi-font-sans)', background: 'transparent' }}
              >
                <span aria-hidden className="shrink-0">{id === 'worlds' ? ICON_WORLDS : ICON_CHARACTERS}</span>
                {id === 'worlds' ? copy.sectionWorlds : copy.discoverPartners}
              </button>
            );
          })}
        </div>
      </nav>

    </div>
  );
}

export function useExploreSearch(value: string) {
  const [query, setQuery] = useState(value.trim());
  useEffect(() => {
    const timer = setTimeout(() => setQuery(value.trim()), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return query;
}

export function ExploreSearchInput({ value, onChange, label, clearLabel, className, maxLength }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  clearLabel: string;
  className?: string;
  maxLength?: number;
}) {
  const [composition, setComposition] = useState<string | null>(null);
  return (
    <SearchField
      className={className}
      aria-label={label}
      placeholder={label}
      value={composition ?? value}
      maxLength={maxLength}
      onCompositionStart={event => setComposition(event.currentTarget.value)}
      onCompositionEnd={event => {
        setComposition(null);
        onChange(event.currentTarget.value);
      }}
      onChange={event => {
        if (composition !== null) setComposition(event.target.value);
        else onChange(event.target.value);
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && composition === null && value) {
          event.preventDefault();
          onChange('');
        }
      }}
      onClear={() => { setComposition(null); onChange(''); }}
      clearLabel={clearLabel}
    />
  );
}

export function ExploreCatalogHeader({ view, navigation, count, tools, value, onChange, trailing }: {
  view: ExploreDiscoveryViewId;
  navigation: ReactNode;
  count?: number;
  tools?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  trailing?: ReactNode;
}) {
  const { locale } = useExplore();
  const copy = exploreCopy(locale);
  const characters = view === 'characters';
  return (
    <header className="world-atlas-header world-atlas-header-combined" data-nimi-density="regular">
      <div className="world-atlas-title">
        {navigation}
        {count !== undefined && (
          <NimiText role="caption" data-testid={characters ? 'explore-character-count' : undefined} className="world-atlas-count">
            {characters ? copy.peopleCount(count) : copy.worldCount(count)}
          </NimiText>
        )}
      </div>
      <div className="world-atlas-tools">
        {tools}
        <ExploreSearchInput key={view} className="world-atlas-search" value={value} onChange={onChange}
          maxLength={characters ? 100 : undefined} clearLabel={copy.clearSearch}
          label={characters ? copy.characterSearch : copy.searchByNameOrDescription} />
        {trailing}
      </div>
    </header>
  );
}
