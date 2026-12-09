import {
  HOME_STAGE_CONTENT_COLUMN_CLASS,
  HomeRecessedWell,
  HomeStageCard,
  HomeStageContent,
  HomeStageLayout,
  type HomeRecessedWellProps,
  type HomeStageCardProps,
  type HomeStageContentProps,
  type HomeStageContentWidth,
  type HomeStageLayoutProps,
} from '@nimiplatform/home-shell-ui';
import { cn } from '@nimiplatform/kit/ui';
import type { ElementType } from 'react';

/**
 * Shared centered content column class locked to `--nimi-home-content-max-w`
 * (1040px) with consistent horizontal padding and container query boundary.
 */
export const DESKTOP_STAGE_CONTENT_COLUMN_CLASS = HOME_STAGE_CONTENT_COLUMN_CLASS;

// Ensure Desktop's `tailwindcss source(none)` scan retains stage utility classes
// applied inside `@nimiplatform/home-shell-ui`.
const DESKTOP_STAGE_DOCKED_LEFT_CLASS =
  'desktop-unified-stage-card rounded-none rounded-tl-[var(--nimi-radius-md)] rounded-tr-none rounded-br-none rounded-bl-none border-0 border-t border-l border-r-0 border-b-0 border-[var(--nimi-border-subtle)]';
const DESKTOP_STAGE_FLUSH_CLASS =
  'desktop-unified-stage-card rounded-none border-0 border-t border-l-0 border-r-0 border-b-0 border-[var(--nimi-border-subtle)]';
const DESKTOP_STAGE_FILL_VIEWPORT_CLASS = '[&>div]:!flex [&>div]:min-h-full [&>div]:flex-col';
const DESKTOP_STAGE_BLOCK_VIEWPORT_CLASS = '[&>div]:!block';
const DESKTOP_STAGE_WIDTH_CLASSES: Readonly<Record<HomeStageContentWidth, string>> = {
  reading: 'max-w-[var(--nimi-home-content-max-w-reading)]',
  default: 'max-w-[var(--nimi-home-content-max-w)]',
  wide: 'max-w-[var(--nimi-home-content-max-w-wide)]',
};

export type DesktopUnifiedStageCardProps = HomeStageCardProps;

/**
 * Single motionless outer card mounted once in MainLayoutView, flush to the
 * right and bottom window edges and directly beneath the 40px NimiAppChrome.
 */
export function DesktopUnifiedStageCard({
  dockedLeft = true,
  className,
  dataTestId,
  'data-testid': attrTestId,
  ...rest
}: DesktopUnifiedStageCardProps) {
  return (
    <HomeStageCard
      dockedLeft={dockedLeft}
      data-testid={attrTestId ?? dataTestId ?? 'desktop-unified-stage-card'}
      className={cn(
        dockedLeft ? DESKTOP_STAGE_DOCKED_LEFT_CLASS : DESKTOP_STAGE_FLUSH_CLASS,
        className,
      )}
      {...rest}
    />
  );
}

export type DesktopUnifiedStageLayoutProps = Omit<HomeStageLayoutProps, 'paneAs' | 'paneId'>;

/**
 * Canonical 2-layout frame inside DesktopUnifiedStageCard:
 * - Layout A (`Sidebar + Content`): joined left sidebar + right content column.
 * - Layout B (`Content Only`): full-width content column.
 */
export function DesktopUnifiedStageLayout({
  sidebar,
  className,
  contentPaneClassName,
  ...rest
}: DesktopUnifiedStageLayoutProps) {
  return (
    <HomeStageLayout
      sidebar={sidebar}
      className={cn(sidebar ? 'desktop-module-workspace' : 'desktop-stage-pane', className)}
      contentPaneClassName={cn(sidebar ? 'desktop-stage-pane' : undefined, contentPaneClassName)}
      {...rest}
    />
  );
}

export type DesktopStageContentProps = HomeStageContentProps;

/**
 * Single scrollable content column inside DesktopUnifiedStageLayout locked to
 * `--nimi-home-content-max-w` (1040px) with consistent horizontal padding.
 */
export function DesktopStageContent({
  width = 'default',
  className,
  contentClassName,
  viewportClassName,
  fillHeight = false,
  ...rest
}: DesktopStageContentProps) {
  return (
    <HomeStageContent
      width={width}
      fillHeight={fillHeight}
      className={cn('desktop-stage-content', className)}
      contentClassName={cn(DESKTOP_STAGE_WIDTH_CLASSES[width], contentClassName)}
      viewportClassName={cn(
        fillHeight ? DESKTOP_STAGE_FILL_VIEWPORT_CLASS : DESKTOP_STAGE_BLOCK_VIEWPORT_CLASS,
        viewportClassName,
      )}
      {...rest}
    />
  );
}

export type DesktopRecessedWellProps<T extends ElementType = 'div'> = HomeRecessedWellProps<T>;

/**
 * Recessed group surface inside the solid DesktopUnifiedStageCard, pairing
 * `--nimi-surface-panel` with a single `1px` `--nimi-border-subtle` hairline
 * symmetrically across Light and Dark themes.
 */
export function DesktopRecessedWell<T extends ElementType = 'div'>({
  className,
  ...rest
}: DesktopRecessedWellProps<T>) {
  return (
    <HomeRecessedWell
      className={cn('desktop-recessed-well', className)}
      {...(rest as HomeRecessedWellProps<T>)}
    />
  );
}
