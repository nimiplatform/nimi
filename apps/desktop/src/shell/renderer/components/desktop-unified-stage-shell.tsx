import {
  HOME_STAGE_CONTENT_COLUMN_CLASS,
  HomeRecessedWell,
  HomeStageContent,
  HomeStageLayout,
  type HomeRecessedWellProps,
  type HomeStageContentProps,
  type HomeStageLayoutProps,
} from '@nimiplatform/home-shell-ui';
import { cn } from '@nimiplatform/kit/ui';
import type { ElementType } from 'react';

/**
 * Shared centered content column class locked to `--nimi-home-content-max-w`
 * (1040px) with consistent horizontal padding and container query boundary.
 */
export const DESKTOP_STAGE_CONTENT_COLUMN_CLASS = HOME_STAGE_CONTENT_COLUMN_CLASS;

export type DesktopUnifiedStageLayoutProps = Omit<HomeStageLayoutProps, 'paneAs' | 'paneId'>;

/**
 * Canonical 2-layout frame inside HomeStageCard:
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
export function DesktopStageContent({ className, ...rest }: DesktopStageContentProps) {
  return <HomeStageContent className={cn('desktop-stage-content', className)} {...rest} />;
}

export type DesktopRecessedWellProps<T extends ElementType = 'div'> = HomeRecessedWellProps<T>;

/**
 * Recessed group surface inside the solid HomeStageCard, pairing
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
