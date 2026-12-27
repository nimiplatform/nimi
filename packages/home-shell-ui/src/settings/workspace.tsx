import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent } from 'react';
import { Button, NimiText, ScrollArea, SidebarHeader, SidebarSearch, SidebarSection, SidebarShell, SidebarResizeHandle } from '@nimiplatform/kit/ui';
import { FOCUS_RING_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import { HomeStageLayout } from '../stage.js';

export function HomeSettingsHeading({ title, description, action, headingAs = 'h1' }: {
  title: string;
  description?: string;
  action?: ReactNode;
  headingAs?: 'h1' | 'h2';
}) {
  return (
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-48">
        <NimiText as={headingAs} role="page-title" tabIndex={-1}
          className="w-fit max-w-full break-words font-semibold outline-none focus-visible:outline-none">
          {title}
        </NimiText>
        {description ? <NimiText role="helper" className="mt-1">{description}</NimiText> : null}
      </div>
      {action ? <div className="flex max-w-full flex-wrap items-center gap-2 pt-0.5">{action}</div> : null}
    </header>
  );
}

type SettingsItem = {
  id: string;
  label: string;
  icon: ReactNode;
  terms?: string;
  description?: string;
  badge?: ReactNode;
};
type SettingsLinkProps = {
  'aria-current'?: 'page';
  'data-testid': string;
  title: string;
  className: string;
  children: ReactNode;
  onClick: () => void;
};

type SettingsWorkspaceProps = {
  labels: { title: string; search: string; clear: string; empty: string; resize: string; back: string };
  groups: readonly { label: string; items: readonly SettingsItem[] }[];
  selectedId: string;
  paneId?: string;
  children: ReactNode;
} & (
  | { renderLink: (id: string, props: SettingsLinkProps) => ReactNode; onSelect?: never; subscribeReveal?: never }
  | { renderLink?: never; onSelect: (id: string) => void; subscribeReveal: (listener: () => void) => () => void }
);

const DEFAULT_WIDTH = 248;
const MIN_WIDTH = 220;
const MAX_WIDTH = 300;

export function HomeSettingsWorkspace({ labels, groups, selectedId, renderLink, onSelect, subscribeReveal, paneId, children }: SettingsWorkspaceProps) {
  const container = useRef<HTMLDivElement>(null);
  const sidebar = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const resizeSession = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const requestedFocus = useRef<'list' | 'detail' | null>('detail');
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [compact, setCompact] = useState(false);
  const [view, setView] = useState<'list' | 'detail'>('detail');
  const [query, setQuery] = useState('');
  const [entry, setEntry] = useState(0);
  const reveal = () => { setQuery(''); requestedFocus.current = 'detail'; setView('detail'); setEntry(value => value + 1); };
  useEffect(() => subscribeReveal?.(reveal), [subscribeReveal]);
  useEffect(() => { reveal(); }, [selectedId]);
  useEffect(() => {
    if (!container.current || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(entries => {
      for (const event of entries) {
        const next = event.contentRect.width < 620;
        setCompact(previous => {
          if (next !== previous) requestedFocus.current = next && sidebar.current?.contains(document.activeElement) ? 'list' : 'detail';
          return next;
        });
      }
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const request = requestedFocus.current;
    if (!request) return;
    if (compact && view !== request) { setView(request); return; }
    const frame = window.requestAnimationFrame(() => {
      const target = request === 'list'
        ? sidebar.current?.querySelector<HTMLElement>(`[data-testid="settings-nav:${selectedId}"]`) ?? sidebar.current?.querySelector<HTMLElement>('input')
        : detail.current?.querySelector<HTMLElement>('h2, h1');
      if (target) { if (!target.matches('button, input, select, textarea, a')) target.tabIndex = -1; target.focus({ preventScroll: true }); }
      requestedFocus.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedId, compact, view, entry]);

  const words = query.toLocaleLowerCase().trim().split(/\s+/);
  const selected = groups.flatMap(group => group.items).find(item => item.id === selectedId);
  const shown = groups.map(group => ({
    ...group,
    items: group.items.filter(item => {
      const terms = [item.label, item.terms, item.description].join(' ').toLocaleLowerCase();
      return words.every(word => terms.includes(word));
    }),
  })).filter(group => group.items.length);
  const control = (item: SettingsItem) => {
    const active = item.id === selectedId;
    const props: SettingsLinkProps = {
      'aria-current': active ? 'page' : undefined,
      'data-testid': `settings-nav:${item.id}`,
      title: item.label,
      className: `home-settings-item ${FOCUS_RING_CLASS_NAME}`,
      onClick: () => {
        if (onSelect) onSelect(item.id);
        else if (active) reveal();
      },
      children: <>
        <span aria-hidden="true">{item.icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block">{item.label}</span>
          {query.trim() && item.description && <span className="block truncate text-xs text-[var(--nimi-text-muted)]">{item.description}</span>}
        </span>
        {item.badge}
      </>,
    };
    return renderLink ? renderLink(item.id, props) : <button type="button" {...props} />;
  };
  const beginResize = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    resizeSession.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const resize = (event: PointerEvent<HTMLDivElement>) => {
    const session = resizeSession.current;
    if (!session || session.pointerId !== event.pointerId) return;
    setWidth(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(session.startWidth + (event.clientX - session.startX)))));
  };
  const endResize = (event: PointerEvent<HTMLDivElement>) => {
    if (resizeSession.current?.pointerId !== event.pointerId) return;
    resizeSession.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return (
    <HomeStageLayout
      ref={container}
      paneAs={paneId ? 'main' : 'div'}
      paneId={paneId}
      data-testid="panel:settings-body"
      contentPaneClassName={compact && view === 'list' ? 'hidden' : 'flex'}
      sidebar={(
        <div ref={sidebar} className={compact && view === 'detail' ? 'hidden' : 'contents'}>
          <SidebarShell width={compact ? '100%' : width} data-testid="panel:settings-sidebar"
            className={`home-settings-sidebar h-full rounded-none border-0 bg-[var(--nimi-sidebar-canvas)] shadow-none ${compact ? 'flex-1' : 'border-r border-[var(--nimi-sidebar-border)]'}`}>
            <SidebarHeader className="min-h-0 px-5 pt-4 pb-3"
              title={<h1 className="text-lg leading-6 font-semibold">{labels.title}</h1>} />
            <div className="shrink-0 px-3 pb-3" data-testid="settings-search">
              <SidebarSearch className="w-full p-0" value={query} onValueChange={setQuery} ariaLabel={labels.search}
                placeholder={labels.search} onClear={() => setQuery('')} clearLabel={labels.clear} />
            </div>
            <ScrollArea className="min-h-0 flex-1" contentClassName="px-3 pt-1 pb-3">
              <nav className="flex flex-col gap-5" aria-label={labels.title}>
                {shown.map(group => (
                  <SidebarSection key={group.label} label={group.label} className="p-0">
                    {group.items.map(item => <React.Fragment key={item.id}>{control(item)}</React.Fragment>)}
                  </SidebarSection>
                ))}
                {!shown.length && <p role="status" className="px-2 text-sm text-[var(--nimi-text-secondary)]">{labels.empty}</p>}
              </nav>
            </ScrollArea>
            {!compact ? (
              <SidebarResizeHandle
                ariaLabel={labels.resize}
                aria-valuenow={width}
                aria-valuemin={MIN_WIDTH}
                aria-valuemax={MAX_WIDTH}
                onPointerDown={beginResize}
                onPointerMove={resize}
                onPointerUp={endResize}
                onPointerCancel={endResize}
                onKeyDown={event => {
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    event.preventDefault();
                    setWidth(value => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, value + (event.key === 'ArrowRight' ? 8 : -8))));
                  }
                }}
              />
            ) : null}
          </SidebarShell>
        </div>
      )}
    >
      {compact ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--nimi-border-subtle)] px-4 py-2">
          <Button tone="ghost" size="sm" data-testid="settings-compact-back" onClick={() => { requestedFocus.current = 'list'; setView('list'); }}>
            {labels.back}
          </Button>
          <span className="truncate text-sm text-[var(--nimi-text-secondary)]">{selected?.label}</span>
        </div>
      ) : null}
      <div ref={detail} className="flex min-h-0 flex-1 flex-col" data-testid="settings-detail">
        {children}
      </div>
    </HomeStageLayout>
  );
}
