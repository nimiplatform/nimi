import React, { useEffect, useState, type MouseEventHandler, type ReactNode } from 'react';
import { ArrowRight, ArrowUp, LoaderCircle, Plus, Search, Settings } from 'lucide-react';
import { Tooltip } from '@nimiplatform/kit/ui';
import { COMPOSER_FOCUS_WITHIN_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import { HomeQuickJumpModal, type HomeQuickJumpItem, type QuickJumpLabels } from './quick-jump.js';

export type HomeDockItem = {
  id: string;
  name: string;
  label: string;
  artwork: ReactNode;
  badge?: string;
  active?: boolean;
  busy?: boolean;
  update?: boolean;
  action: { href: string; onClick: MouseEventHandler<HTMLAnchorElement> } | { onActivate: () => void };
  manage: () => void;
};

export type HomeDockProps = {
  title: string;
  manageLabel: string;
  allLabel: string;
  items: readonly HomeDockItem[];
  overflow?: number;
  loading?: string;
  feedback?: ReactNode;
  onOpenAll: () => void;
};

export function HomeApplicationDock({ title, manageLabel, allLabel, items, overflow, loading, feedback, onOpenAll }: HomeDockProps) {
  return (
    <section className="home-applications" aria-label={title} data-testid="home-apps">
      <div className="home-dock" data-testid="home-apps-dock">
        <h2>{title}</h2>
        {loading && <span className="home-dock-loading" role="status" aria-label={loading} aria-busy="true">
          {Array.from({ length: 6 }, (_, index) => <span key={index} aria-hidden="true" />)}
        </span>}
        {items.map((item) => {
          const content = (
            <>
              <span className="home-dock-art">{item.artwork}</span>
              {item.busy ? <LoaderCircle className="home-dock-mark animate-spin motion-reduce:animate-none" size={12} aria-hidden="true" />
                : item.update && <ArrowUp className="home-dock-mark" size={12} aria-hidden="true" />}
              {item.badge && <span className="home-dock-badge" data-testid={`home-app-dev-badge:${item.id}`} aria-hidden="true">{item.badge}</span>}
              {item.active && <span className="home-dock-dot" data-testid={`home-app-running:${item.id}`} aria-hidden="true" />}
            </>
          );
          const props = { 'aria-label': item.label, 'data-testid': `home-app:${item.id}`, className: 'home-dock-control' };
          return (
            <div className="home-dock-tile" key={item.id}>
              <Tooltip content={item.label} placement="top">
                {'href' in item.action
                  ? <a {...props} href={item.action.href} onClick={item.action.onClick} onAuxClick={item.action.onClick} target="_blank" rel="noreferrer">{content}</a>
                  : <button {...props} type="button" disabled={item.busy} onClick={item.action.onActivate}
                      onContextMenu={(event) => { event.preventDefault(); item.manage(); }}>{content}</button>}
              </Tooltip>
              <Tooltip content={manageLabel} placement="top">
                <button type="button" className="home-dock-manage" onClick={item.manage}
                  aria-label={`${item.name} · ${manageLabel}`} data-testid={`home-app-manage:${item.id}`}>
                  <Settings size={11} aria-hidden="true" />
                </button>
              </Tooltip>
            </div>
          );
        })}
        <Tooltip content={allLabel} placement="top">
          <button className="home-dock-more" type="button" aria-label={allLabel} onClick={onOpenAll}
            data-testid={overflow ? 'home-apps-overflow-tile' : 'home-apps-more-tile'} data-overflow-count={overflow || undefined}>
            {overflow ? <span>+{overflow}</span> : <Plus size={14} aria-hidden="true" />}
          </button>
        </Tooltip>
      </div>
      {feedback}
    </section>
  );
}

export type HomeStatusItem = {
  id: string;
  label: string;
  state?: string;
  tone?: 'success' | 'warning' | 'danger' | 'muted';
  note?: ReactNode;
  onSelect: () => void;
};

export function HomeStatusStrip({ label, items }: { label: string; items: readonly HomeStatusItem[] }) {
  return (
    <footer className="home-status-strip" aria-label={label} data-testid="home-ambient-status-strip">
      {items.map((item) => (
        <button key={item.id} type="button" data-testid={`home-ambient-${item.id}`} data-state={item.state} onClick={item.onSelect}>
          {item.tone && <span className="home-status-dot" data-tone={item.tone} aria-hidden="true" />}
          <span>{item.label}</span>{item.note}
        </button>
      ))}
    </footer>
  );
}

export function homeGreetingPeriod(hour: number) {
  if (hour < 5) return 'Night';
  if (hour < 12) return 'Morning';
  return hour < 18 ? 'Afternoon' : 'Evening';
}

export type HomeSearchScope = {
  id: string;
  label: string;
  prompt: string;
  icon: ReactNode;
  maxLength: number;
  search: (query: string) => void;
};

// The surrounding form owns the focus treatment for both the editor and search.
export const HOME_TASK_FIELD_CLASS_NAME =
  'min-w-0 w-full bg-transparent text-[0.96875rem] leading-6 text-[var(--nimi-text-primary)] placeholder:text-[var(--nimi-text-muted)] outline-none focus:outline-none focus-visible:outline-none';

export function HomeTaskPanel({ className, draggingFiles, ...props }: React.ComponentProps<'form'> & {
  draggingFiles?: boolean;
}) {
  return (
    <form
      {...props}
      data-drag-over={draggingFiles || undefined}
      className={[
        'home-task-panel outline-none [--nimi-composer-elevation-focus:var(--nimi-home-composer-shadow-focus)]',
        COMPOSER_FOCUS_WITHIN_CLASS_NAME,
        className,
      ].join(' ')}
    />
  );
}

export function HomeDestinationSearch({ scopes, label }: {
  scopes: readonly [HomeSearchScope, ...HomeSearchScope[]];
  label: string;
}) {
  const [selected, setSelected] = useState(scopes[0].id);
  const scope = scopes.find((item) => item.id === selected) ?? scopes[0];
  const [draft, setDraft] = useState('');
  const field = React.useRef<HTMLInputElement>(null);
  return (
    <HomeTaskPanel className="home-destination-search" role="search" aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.length <= scope.maxLength) scope.search(draft.trim());
      }}>
      <input ref={field} className={HOME_TASK_FIELD_CLASS_NAME} type="search" value={draft} onChange={(event) => setDraft(event.target.value)}
        placeholder={scope.prompt} aria-label={scope.prompt} maxLength={scope.maxLength} />
      <div className="home-search-actions">
        <div role="group" aria-label={label}>
          {scopes.map((target) => (
            <button type="button" key={target.id} aria-pressed={target.id === scope.id}
              onClick={() => { setSelected(target.id); field.current?.focus(); }}>
              {target.icon}{target.label}
            </button>
          ))}
        </div>
        <button type="submit" aria-label={scope.prompt} disabled={draft.length > scope.maxLength}>
          <ArrowRight size={17} aria-hidden="true" />
        </button>
      </div>
      {draft.length > scope.maxLength && <span role="alert">{draft.length} / {scope.maxLength}</span>}
    </HomeTaskPanel>
  );
}

export function HomeOverview({ date, greeting, attention, jump, task, dock, receivers, status }: {
  date: string;
  greeting: string;
  attention?: ReactNode;
  jump: { items: readonly HomeQuickJumpItem[]; labels: QuickJumpLabels; shortcut: string };
  task: ReactNode;
  dock: ReactNode;
  receivers?: ReactNode;
  status: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.isComposing) {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="home-personal" data-testid="home-overview-root">
      <header className="home-personal-tools" data-testid="home-hero-header">
        <span data-testid="home-date">{date}</span>
        {attention}
        <button type="button" className="home-jump-trigger" data-testid="home-quick-jump-trigger" aria-label={jump.labels.title}
          aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          <Search size={13} aria-hidden="true" /><kbd>{jump.shortcut}</kbd>
        </button>
      </header>
      <div className="home-personal-center">
        <h1 tabIndex={-1}>{greeting}</h1>
        {task}
        <div className="home-personal-shortcuts" data-testid="home-shortcuts-row">
          {dock}
          {receivers}
        </div>
      </div>
      {status}
      <HomeQuickJumpModal open={open} items={jump.items} labels={jump.labels} onClose={() => setOpen(false)} />
    </div>
  );
}
