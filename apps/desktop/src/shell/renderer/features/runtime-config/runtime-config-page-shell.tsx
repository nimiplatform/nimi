import type { ReactNode } from 'react';
import { cn } from '@nimiplatform/kit/ui';

export function resetRuntimePageViewport(
  viewport: Pick<HTMLDivElement, 'scrollTo'> | null,
): void {
  viewport?.scrollTo({ top: 0, left: 0 });
}

// Single home for the runtime panel content width. Outer column width and
// horizontal padding are owned by DesktopStageContent (`--nimi-home-content-max-w`,
// 1040px); sub-views stay full width inside that column without double padding.
export const RUNTIME_PAGE_WIDTH_CLASS = 'w-full max-w-[var(--nimi-home-content-max-w)]';

export function RuntimePageShell({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('w-full min-w-0 space-y-4', className)}>
      {children}
    </div>
  );
}

// Canonical runtime page header: one H1 (`var(--nimi-type-page-title-size)` = 20px),
// optional one-line description, primary actions pinned to the title row's right end.
export function RuntimePageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn('flex flex-wrap items-center justify-between gap-3', className)}>
      <div className="min-w-0">
        <h1 className="desktop-module-title">{title}</h1>
        {description ? (
          <p className="mt-1 max-w-3xl text-sm text-[var(--nimi-text-muted)]">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}
