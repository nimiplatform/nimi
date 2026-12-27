import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { DialogDescription, DialogTitle, OverlayShell, ScrollArea, SearchField } from '@nimiplatform/kit/ui';
import { useHomeViewport } from './shell-frame.js';

export type HomeQuickJumpGroup = 'apps' | 'partners' | 'capabilities' | 'pages';

export type HomeQuickJumpItem = Readonly<{
  id: string;
  group: HomeQuickJumpGroup;
  label: string;
  badge?: string;
  keywords: string;
  icon: ReactNode;
  onSelect: () => void;
}>;


export type QuickJumpLabels = {
  title: string;
  description: string;
  placeholder: string;
  clear: string;
  empty: string;
  groups: Record<HomeQuickJumpGroup, string>;
};

export function filterHomeQuickJumpItems(
  items: readonly HomeQuickJumpItem[],
  query: string,
): HomeQuickJumpItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    let shownPartners = 0;
    return items.filter((item) => item.group !== 'partners' || ++shownPartners <= 12);
  }
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(normalized)
      || item.keywords.toLowerCase().includes(normalized),
  );
}

export function HomeQuickJumpModal({
  open,
  onClose,
  items,
  labels,
}: {
  labels: QuickJumpLabels;
  open: boolean;
  onClose: () => void;
  items: readonly HomeQuickJumpItem[];
}) {
  const [query, setQuery] = useState('');
  const { density } = useHomeViewport();
  const [activeIndex, setActiveIndex] = useState(0);
  const listId = useId();
  const activeOption = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const filtered = useMemo(() => filterHomeQuickJumpItems(items, query), [items, query]);
  const boundedIndex = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);
  const selectedItem = filtered[boundedIndex];
  useLayoutEffect(() => {
    if (open) activeOption.current?.scrollIntoView({ block: 'nearest' });
  }, [open, selectedItem?.id]);

  const grouped = useMemo(() => {
    const order: readonly HomeQuickJumpGroup[] = ['apps', 'partners', 'capabilities', 'pages'];
    return order
      .map((group) => ({
        group,
        entries: filtered.filter((item) => item.group === group),
      }))
      .filter((section) => section.entries.length > 0);
  }, [filtered]);

  const commitItem = (item: HomeQuickJumpItem) => {
    onClose();
    item.onSelect();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((boundedIndex + 1) % filtered.length);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((boundedIndex - 1 + filtered.length) % filtered.length);
      }
      return;
    }
    if (event.key === 'Enter' && boundedIndex >= 0) {
      event.preventDefault();
      const target = filtered[boundedIndex];
      if (target) commitItem(target);
    }
  };

  return (
    <OverlayShell
      open={open}
      kind="dialog"
      onClose={onClose}
      data-testid="home-quick-jump-modal"
      panelClassName="home-quick-jump-panel w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)]"
      contentClassName="flex flex-col p-0"
    >
      <DialogTitle className="sr-only">{labels.title}</DialogTitle>
      <DialogDescription className="sr-only">{labels.description}</DialogDescription>
      <div className="border-b border-[var(--nimi-border-subtle)] p-3" data-nimi-density={density}>
        <SearchField
          autoFocus
          role="combobox"
          aria-autocomplete="list"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={selectedItem ? `${listId}-${selectedItem.id}` : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
          onClear={() => {
            setQuery('');
            setActiveIndex(0);
          }}
          clearLabel={labels.clear}
          placeholder={labels.placeholder}
          aria-label={labels.title}
          data-testid="home-quick-jump-input"
        />
      </div>
      <ScrollArea className="max-h-96" contentClassName="p-2">
        <div id={listId} role="listbox" aria-label={labels.title} className="flex flex-col gap-3">
          {grouped.map((section) => (
            <div key={section.group} role="group" aria-labelledby={`${listId}-group-${section.group}`} className="flex flex-col gap-1">
              <p id={`${listId}-group-${section.group}`} className="px-2.5 py-1 text-xs font-semibold text-[var(--nimi-text-secondary)]">
                {labels.groups[section.group]}
              </p>
              {section.entries.map((item) => {
                const selected = item === selectedItem;
                return (
                  <button
                    key={item.id}
                    id={`${listId}-${item.id}`}
                    ref={selected ? activeOption : undefined}
                    role="option"
                    aria-selected={selected}
                    tabIndex={-1}
                    type="button"
                    onPointerMove={() => { if (!selected) setActiveIndex(filtered.indexOf(item)); }}
                    onClick={() => commitItem(item)}
                    data-testid={`home-quick-jump-item:${item.id}`}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm transition-colors ${
                      selected
                        ? 'bg-[var(--nimi-surface-active)] font-medium text-[var(--nimi-text-primary)]'
                        : 'text-[var(--nimi-text-primary)] hover:bg-[var(--nimi-surface-panel)]'
                    }`}
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--nimi-surface-panel)] text-[var(--nimi-text-secondary)]">
                      {item.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.badge ? (
                      <span className="shrink-0 rounded-md bg-[var(--nimi-surface-panel)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--nimi-text-secondary)]">
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        {grouped.length === 0 ? (
          <p role="status" className="py-8 text-center text-sm text-[var(--nimi-text-secondary)]" data-testid="home-quick-jump-empty">
            {labels.empty}
          </p>
        ) : null}
      </ScrollArea>
    </OverlayShell>
  );
}
