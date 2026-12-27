import React, { type ComponentPropsWithoutRef, type ElementType, type ReactNode, type Ref } from 'react';
import {
  ScrollArea,
  Surface,
  cn,
  type ScrollAreaFadeEdges,
} from '@nimiplatform/kit/ui';

export type HomeStageContentWidth = 'reading' | 'default' | 'wide';

const HOME_STAGE_CONTENT_WIDTH_CLASSES: Readonly<Record<HomeStageContentWidth, string>> = {
  reading: 'max-w-[var(--nimi-home-content-max-w-reading)]',
  default: 'max-w-[var(--nimi-home-content-max-w)]',
  wide: 'max-w-[var(--nimi-home-content-max-w-wide)]',
};

/**
 * Shared centered content column class locked to `--nimi-home-content-max-w`
 * (default 1040px) with consistent horizontal padding and container query boundary.
 */
export const HOME_STAGE_CONTENT_COLUMN_CLASS =
  '@container mx-auto w-full max-w-[var(--nimi-home-content-max-w)] min-w-0 px-6';

export function resolveHomeStageContentColumnClass(width: HomeStageContentWidth = 'default'): string {
  return cn('@container mx-auto w-full min-w-0 px-6', HOME_STAGE_CONTENT_WIDTH_CLASSES[width]);
}

export type HomeStageCardProps = {
  children: ReactNode;
  /**
   * When `true` (default, docked beside the 50px primary rail), rounds ONLY the
   * top-left corner (`--nimi-radius-md`) with top+left `1px` borders while sitting
   * flush against the right and bottom viewport edges.
   * When `false` (rail collapsed or mobile full-bleed), sits flush edge-to-edge
   * with `0px` radii and top `1px` border only.
   */
  dockedLeft?: boolean;
  className?: string;
  dataTestId?: string;
  'data-testid'?: string;
};

/**
 * Single motionless outer card mounted once inside the Home shell beside the
 * primary rail and flush to the right and bottom edges.
 */
export function HomeStageCard({
  children,
  dockedLeft = true,
  className,
  dataTestId,
  'data-testid': attrTestId,
}: HomeStageCardProps) {
  return (
    <Surface
      tone="card"
      material="solid"
      elevation="base"
      padding="none"
      data-testid={attrTestId ?? dataTestId ?? 'home-stage-card'}
      data-docked-left={dockedLeft ? 'true' : 'false'}
      className={cn(
        'home-stage-card flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--nimi-surface-card)] shadow-none',
        dockedLeft
          ? 'rounded-none rounded-tl-[var(--nimi-radius-md)] rounded-tr-none rounded-br-none rounded-bl-none border-0 border-t border-l border-r-0 border-b-0 border-[var(--nimi-border-subtle)]'
          : 'rounded-none border-0 border-t border-l-0 border-r-0 border-b-0 border-[var(--nimi-border-subtle)]',
        className,
      )}
    >
      {children}
    </Surface>
  );
}

export type HomeStageLayoutProps = {
  /** Present for Layout A (`Sidebar + Content`); omit for Layout B (`Content Only`). */
  sidebar?: ReactNode;
  children: ReactNode;
  className?: string;
  contentPaneClassName?: string;
  paneAs?: 'div' | 'main';
  paneId?: string;
  dataTestId?: string;
  'data-testid'?: string;
  ref?: Ref<HTMLDivElement>;
};

/**
 * Canonical 2-layout frame inside HomeStageCard:
 * - Layout A (`Sidebar + Content`): joined left sidebar + right content column.
 * - Layout B (`Content Only`): full-width content column (preserving `h-full` & `cn`).
 */
export function HomeStageLayout({
  sidebar,
  children,
  className,
  contentPaneClassName,
  paneAs = 'div',
  paneId,
  dataTestId,
  'data-testid': attrTestId,
  ref,
}: HomeStageLayoutProps) {
  const testId = attrTestId ?? dataTestId;
  const PaneTag = paneAs;
  if (sidebar) {
    return (
      <div
        ref={ref}
        data-testid={testId}
        data-stage-layout="sidebar-content"
        className={cn('home-stage-workspace flex h-full min-h-0 min-w-0 flex-1 overflow-hidden', className)}
      >
        {sidebar}
        <PaneTag
          id={paneId}
          tabIndex={paneId ? -1 : undefined}
          className={cn(
            'home-stage-pane flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
            contentPaneClassName,
          )}
        >
          {children}
        </PaneTag>
      </div>
    );
  }

  return (
    <PaneTag
      ref={ref as Ref<HTMLDivElement>}
      id={paneId}
      tabIndex={paneId ? -1 : undefined}
      data-testid={testId}
      data-stage-layout="content-only"
      className={cn(
        'home-stage-pane flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
        className,
        contentPaneClassName,
      )}
    >
      {children}
    </PaneTag>
  );
}

export type HomeStageContentProps = {
  children: ReactNode;
  /** Semantic canvas max-width: `reading` (640px), `default` (1040px), or `wide` (1400px, for cover walls & catalogs). */
  width?: HomeStageContentWidth;
  /** Optional header pinned above the scrollable content, locked to the same max-width column. */
  header?: ReactNode;
  /** Optional footer pinned below the scrollable content, locked to the same max-width column. */
  footer?: ReactNode;
  className?: string;
  headerClassName?: string;
  footerClassName?: string;
  viewportClassName?: string;
  contentClassName?: string;
  /** Ref forwarded to the ScrollArea viewport for scroll control. */
  scrollRef?: Ref<HTMLDivElement>;
  /** Keeps the inner content flex column at least full viewport height (e.g. centered Home/Chat). */
  fillHeight?: boolean;
  /** Bypass ScrollArea when a child owns its own canonical scroll viewport (e.g. transcript). */
  disableScroll?: boolean;
  fadeEdges?: ScrollAreaFadeEdges;
  dataTestId?: string;
  'data-testid'?: string;
};

/**
 * Single scrollable content column inside HomeStageLayout locked to
 * `--nimi-home-content-max-w` (1040px) with consistent horizontal padding.
 */
export function HomeStageContent({
  children,
  width = 'default',
  header,
  footer,
  className,
  headerClassName,
  footerClassName,
  viewportClassName,
  contentClassName,
  scrollRef,
  fillHeight = false,
  disableScroll = false,
  fadeEdges,
  dataTestId,
  'data-testid': attrTestId,
}: HomeStageContentProps) {
  const testId = attrTestId ?? dataTestId;
  const columnClass = resolveHomeStageContentColumnClass(width);
  return (
    <div
      data-testid={testId}
      data-stage-width={width}
      className={cn('home-stage-content flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden', className)}
    >
      {header ? (
        <div className={cn('shrink-0', headerClassName)}>
          <div className={cn(columnClass, 'pt-5')}>{header}</div>
        </div>
      ) : null}

      {disableScroll ? (
        <div
          className={cn(
            columnClass,
            'flex min-h-0 flex-1 flex-col',
            header ? 'pt-4' : 'pt-5',
            footer ? 'pb-0' : 'pb-6',
            contentClassName,
          )}
        >
          {children}
        </div>
      ) : (
        <ScrollArea
          viewportRef={scrollRef}
          fadeEdges={fadeEdges}
          className="min-h-0 min-w-0 flex-1"
          viewportClassName={cn(
            'home-stage-scroll-viewport bg-transparent',
            fillHeight ? '[&>div]:!flex [&>div]:min-h-full [&>div]:flex-col' : '[&>div]:!block',
            viewportClassName,
          )}
          contentClassName={cn(
            columnClass,
            header ? 'pt-4' : 'pt-5',
            'pb-8',
            fillHeight && 'flex flex-1 flex-col',
            contentClassName,
          )}
        >
          {children}
        </ScrollArea>
      )}

      {footer ? (
        <div className={cn('shrink-0', footerClassName)}>
          <div className={cn(columnClass, 'pb-4')}>{footer}</div>
        </div>
      ) : null}
    </div>
  );
}

export type HomeRecessedWellProps<T extends ElementType = 'div'> = {
  as?: T;
  padding?: 'none' | 'sm' | 'md' | 'lg';
  interactive?: boolean;
  active?: boolean;
  className?: string;
  children?: ReactNode;
  dataTestId?: string;
  'data-testid'?: string;
} & Omit<ComponentPropsWithoutRef<T>, 'as' | 'children' | 'className'>;

/**
 * Recessed group surface inside the solid HomeStageCard, pairing
 * `--nimi-surface-panel` with a single `1px` `--nimi-border-subtle` hairline
 * symmetrically across Light and Dark themes.
 */
export function HomeRecessedWell<T extends ElementType = 'div'>({
  as,
  padding = 'md',
  interactive = false,
  active = false,
  className,
  children,
  dataTestId,
  'data-testid': attrTestId,
  ...rest
}: HomeRecessedWellProps<T>) {
  const surfaceProps = {
    as: (as ?? 'div') as ElementType,
    tone: 'panel' as const,
    material: 'solid' as const,
    elevation: 'base' as const,
    padding,
    interactive,
    active,
    'data-testid': attrTestId ?? dataTestId,
    className: cn(
      'home-recessed-well rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] shadow-none',
      className,
    ),
    ...rest,
  };
  return <Surface {...surfaceProps}>{children}</Surface>;
}
