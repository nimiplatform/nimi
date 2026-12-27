import React, { useLayoutEffect, useRef, type ReactNode } from 'react';
import { ChevronRight, Pencil } from 'lucide-react';
import { ScrollArea, Surface, Tooltip } from '@nimiplatform/kit/ui';
import { MediaAvatar } from '@nimiplatform/kit/features/media';
import { FOCUS_RING_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';

type ControlProps = {
  role: 'menuitem';
  className: string;
  children: ReactNode;
  'aria-current'?: 'page';
  'aria-label'?: string;
  'data-testid'?: string;
};

export type HomeAccountAction = {
  label: string;
  icon?: ReactNode;
  testId?: string;
  active?: boolean;
  badge?: ReactNode;
  danger?: boolean;
} & ({ select: () => void; disabled?: boolean } | { link: (props: ControlProps) => React.ReactElement });

function action(item: HomeAccountAction, edit = false) {
  const control: ControlProps = {
    role: 'menuitem',
    className: [
      'flex items-center transition-colors duration-150 active:scale-[0.99] focus-visible:ring-inset',
      FOCUS_RING_CLASS_NAME,
      edit ? 'size-7 shrink-0 justify-center rounded-lg' : 'w-full gap-3 rounded-[var(--nimi-radius-md)] px-3 py-2.5 text-[13px]',
      !edit && item.active ? 'bg-[var(--nimi-action-ghost-hover)] text-[var(--nimi-status-info-soft-text)]' : 'text-[var(--nimi-text-primary)]',
      item.danger ? 'hover:bg-[var(--nimi-status-danger-soft-bg)] hover:text-[var(--nimi-status-danger-soft-text)]'
        : 'hover:bg-[var(--nimi-action-ghost-hover)]',
    ].join(' '),
    'aria-current': !edit && item.active ? 'page' : undefined,
    'aria-label': edit ? item.label : undefined,
    'data-testid': item.testId,
    children: edit ? <Pencil size={14} aria-hidden /> : (
      <>
        <span className="w-4 shrink-0 opacity-80">{item.icon}</span>
        <span className="min-w-0 flex-1 text-left font-medium">{item.label}</span>
        {item.badge}
        <ChevronRight className="shrink-0 text-[var(--nimi-text-muted)]" size={14} aria-hidden />
      </>
    ),
  };
  return 'link' in item ? item.link(control) : <button {...control} type="button" onClick={item.select} disabled={item.disabled} />;
}

export function HomeAccountMenu({ id, name, seed, photo, identity, edit, groups }: {
  id?: string;
  name: string;
  seed: string;
  photo?: string | null;
  identity?: string | null;
  edit: HomeAccountAction;
  groups: HomeAccountAction[][];
}) {
  const header = useRef<HTMLDivElement>(null);
  // Focus before the first key press can move the selection elsewhere.
  useLayoutEffect(() => {
    header.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, []);
  const divider = <div className="mx-4 my-2 h-px shrink-0 bg-gradient-to-r from-transparent via-[var(--nimi-border-subtle)] to-transparent" />;
  return (
    <Surface id={id} role="menu" aria-label={name} tone="overlay" material="solid" padding="none"
      className="flex max-h-[calc(100dvh-6rem)] w-64 max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl py-2 shadow-[var(--nimi-elevation-floating)]"
      onKeyDown={event => {
        if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'));
        event.preventDefault();
        const current = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (current + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length;
        items[next]?.focus();
      }}>
      <div ref={header} className="flex shrink-0 items-center gap-3 px-4 py-3">
        <MediaAvatar externalUrl={photo} alt={name} seed={seed} shape="circle" tone="neutral"
          className="size-10 rounded-full" fallbackClassName="text-sm font-semibold" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-[var(--nimi-text-primary)]">{name}</p>
          {identity && <p className="truncate text-xs text-[var(--nimi-text-secondary)]">{identity}</p>}
        </div>
        <Tooltip content={edit.label} placement="top">{action(edit, true)}</Tooltip>
      </div>
      {divider}
      <ScrollArea className="min-h-0 flex-1">
        {groups.map((group, index) => (
          <React.Fragment key={index}>
            {index > 0 && divider}
            <div className="px-2 last:pb-2">
              {group.map(item => <React.Fragment key={item.label}>{action(item)}</React.Fragment>)}
            </div>
          </React.Fragment>
        ))}
      </ScrollArea>
    </Surface>
  );
}
