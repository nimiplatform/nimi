import React, { useSyncExternalStore, type ReactNode } from 'react';
import {
  AmbientBackground,
  Tooltip,
  TooltipProvider,
  cn,
  motion,
  useNimiReducedMotion,
} from '@nimiplatform/kit/ui';
import { HomeStageCard } from './stage.js';

const compactQuery = '(max-width: 767px)';

function subscribeCompact(onChange: () => void) {
  const viewport = window.matchMedia?.(compactQuery);
  viewport?.addEventListener('change', onChange);
  return () => viewport?.removeEventListener('change', onChange);
}

function isCompact() {
  return window.matchMedia?.(compactQuery).matches ?? false;
}

// Wide workspaces use the same Kit control sizes. Keep larger touch targets
// when the navigation moves to the bottom of the screen.
export function useHomeViewport() {
  const narrow = useSyncExternalStore(subscribeCompact, isCompact, () => false);
  return { narrow, density: narrow ? 'regular' : 'compact' } as const;
}

export type HomeShellNavItem = {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly active?: boolean;
  readonly badge?: number | boolean | null;
  readonly testId?: string;
};

export type HomeShellNavGroup = {
  readonly id: string;
  readonly items: readonly HomeShellNavItem[];
};

export type HomeShellFrameProps = {
  /** Skip-link target element rendered before the chrome (accessibility). */
  skipLink?: ReactNode;
  /** Brand logo control rendered at the top of the 50px Desktop rail and mobile topbar. */
  brandSlot?: ReactNode;
  /** Desktop topbar leading content (e.g., quiet brand wordmark or title). */
  desktopTopBarLeading?: ReactNode;
  /** Desktop & mobile topbar trailing controls (e.g., language toggle, pending alert, account trigger). */
  topBarTrailing?: ReactNode;
  /** Mobile (<768px) topbar leading content; falls back to `brandSlot`. */
  mobileTopBarLeading?: ReactNode;
  /** Desktop left 50px rail nav groups (separated by subtle 1px hairlines). */
  railGroups: readonly HomeShellNavGroup[];
  /** Bottom utility controls inside the Desktop left 50px rail (e.g., Download Nimi, Account Avatar). */
  railFooter?: ReactNode;
  /** Mobile (<768px) fixed 56px bottom tab items. */
  mobileNavItems?: readonly HomeShellNavItem[];
  /** Accessible label for primary navigation landmarks. */
  navLabel: string;
  /** Render prop for interactive nav controls (lets callers bind React Router `<NavLink>` or `<button>`). */
  renderRailItem: (
    item: HomeShellNavItem,
    className: string,
    content: ReactNode,
  ) => ReactNode;
  /** Render prop for mobile bottom-tab controls. */
  renderMobileItem?: (
    item: HomeShellNavItem,
    className: string,
    content: ReactNode,
  ) => ReactNode;
  /** Hide both Desktop left rail and Mobile bottom tab bar (e.g. focused `/account/connect` mode). */
  railVisible?: boolean;
  /** Optional extra data attribute(s) or classes on the shell root. */
  className?: string;
  stageCardClassName?: string;
  dataAccountLayout?: string;
  children: ReactNode;
};

const RAIL_BUTTON_BASE_CLASS =
  'relative mx-auto flex h-8 w-8 items-center justify-center rounded-lg transition-[color,background-color,transform] duration-[var(--nimi-motion-fast)] active:scale-[var(--nimi-motion-pressed-scale)] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-[length:var(--nimi-focus-ring-width)] focus-visible:ring-[color:var(--nimi-focus-ring-color)] focus-visible:ring-offset-1';

const MOBILE_TAB_BASE_CLASS =
  'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-medium leading-none transition-colors duration-[var(--nimi-motion-fast)] focus-visible:outline-none focus-visible:ring-[length:var(--nimi-focus-ring-width)] focus-visible:ring-[color:var(--nimi-focus-ring-color)] focus-visible:ring-inset';

/**
 * Shared Desktop + Web Nimi Home outer shell:
 * - Desktop (`>= 768px`): Mesh ambient canvas, quiet 40px top bar, 50px left icon rail
 *   with right-placed Kit tooltips and active indicator pill, and docked `HomeStageCard`.
 * - Mobile (`< 768px`): 48px top header bar, full-bleed stage surface, and 56px fixed
 *   bottom tab bar exposing all primary destinations.
 */
export function HomeShellFrame({
  skipLink,
  brandSlot,
  desktopTopBarLeading,
  topBarTrailing,
  mobileTopBarLeading,
  railGroups,
  railFooter,
  mobileNavItems,
  navLabel,
  renderRailItem,
  renderMobileItem,
  railVisible = true,
  className,
  stageCardClassName,
  dataAccountLayout,
  children,
}: HomeShellFrameProps) {
  const reducedMotion = useNimiReducedMotion();
  const hasMobileTabs = railVisible && Boolean(mobileNavItems && mobileNavItems.length > 0 && renderMobileItem);

  return (
    <TooltipProvider delayDuration={150}>
      <AmbientBackground
        variant="mesh"
        data-account-layout={dataAccountLayout}
        className={cn(
          'nimi-home-shell flex h-[100dvh] w-full min-h-0 min-w-0 flex-col overflow-clip bg-[var(--nimi-surface-canvas)] text-[var(--nimi-text-primary)]',
          className,
        )}
      >
        {skipLink}

        {/* Quiet 40px Desktop top chrome / 48px Mobile top header */}
        <header
          className={cn(
            'relative z-30 flex w-full shrink-0 items-center justify-between gap-3 border-b border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-canvas)] px-3 md:h-10 md:border-b-0 md:bg-transparent md:px-3.5',
            'h-12',
          )}
        >
          <div className="flex min-w-0 items-center gap-2 md:hidden">
            {mobileTopBarLeading ?? brandSlot}
          </div>
          <div className="hidden min-w-0 items-center gap-2 md:flex">
            {desktopTopBarLeading}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {topBarTrailing}
          </div>
        </header>

        {/* Body: Desktop 50px Left Icon Rail + Docked HomeStageCard */}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {railVisible ? (
            <aside
              aria-label={navLabel}
              className="hidden h-full w-[50px] shrink-0 flex-col items-center pb-3 pt-1 md:flex"
            >
              {brandSlot ? (
                <div className="mb-2.5 flex shrink-0 items-center justify-center">
                  {brandSlot}
                </div>
              ) : null}

              <nav
                aria-label={navLabel}
                data-testid="home-shell-desktop-rail"
                className="flex min-h-0 w-full flex-1 flex-col items-center gap-1"
              >
                {railGroups.map((group, groupIndex) => (
                  <div key={group.id} className="flex w-full flex-col items-center gap-1">
                    {groupIndex > 0 ? (
                      <div
                        aria-hidden="true"
                        className="my-1.5 h-px w-5 bg-[var(--nimi-border-subtle)]"
                      />
                    ) : null}
                    {group.items.map((item) => {
                      const active = Boolean(item.active);
                      const itemClassName = cn(
                        RAIL_BUTTON_BASE_CLASS,
                        active
                          ? 'text-[var(--nimi-action-primary-bg)]'
                          : 'text-[var(--nimi-text-secondary)] hover:bg-[var(--nimi-action-ghost-hover)] hover:text-[var(--nimi-text-primary)]',
                      );
                      const content = (
                        <>
                          {active ? (
                            <motion.span
                              layoutId="home-shell-active-nav-indicator"
                              transition={
                                reducedMotion
                                  ? { duration: 0 }
                                  : { type: 'spring', stiffness: 460, damping: 34 }
                              }
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 rounded-lg bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_14%,transparent)]"
                            />
                          ) : null}
                          <span className="relative z-10 flex items-center justify-center">
                            {item.icon}
                          </span>
                          {item.badge ? (
                            <span
                              aria-hidden="true"
                              className="absolute right-1 top-1 z-20 h-1.5 w-1.5 rounded-full bg-[var(--nimi-action-primary-bg)]"
                            />
                          ) : null}
                        </>
                      );

                      return (
                        <Tooltip key={item.id} content={item.label} placement="right">
                          {renderRailItem(item, itemClassName, content)}
                        </Tooltip>
                      );
                    })}
                  </div>
                ))}
              </nav>

              {railFooter ? (
                <div className="mt-auto flex w-full shrink-0 flex-col items-center gap-1.5 pt-2">
                  {railFooter}
                </div>
              ) : null}
            </aside>
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <HomeStageCard
              dockedLeft={railVisible}
              className={cn(
                'max-md:rounded-none max-md:border-x-0 max-md:border-t-0',
                stageCardClassName,
              )}
            >
              {children}
            </HomeStageCard>
          </div>
        </div>

        {/* Mobile (< 768px) Fixed 56px Bottom Tab Bar */}
        {hasMobileTabs && mobileNavItems && renderMobileItem ? (
          <nav
            aria-label={navLabel}
            data-testid="home-shell-mobile-tabs"
            className="relative z-30 flex h-[calc(3.5rem+env(safe-area-inset-bottom))] w-full shrink-0 items-stretch border-t border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] pb-[env(safe-area-inset-bottom)] md:hidden"
          >
            {mobileNavItems.map((item) => {
              const active = Boolean(item.active);
              const tabClassName = cn(
                MOBILE_TAB_BASE_CLASS,
                active
                  ? 'text-[var(--nimi-action-primary-bg)] font-semibold'
                  : 'text-[var(--nimi-text-secondary)] hover:text-[var(--nimi-text-primary)]',
              );
              const content = (
                <>
                  <span className="relative flex items-center justify-center">
                    {item.icon}
                    {item.badge ? (
                      <span
                        aria-hidden="true"
                        className="absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full bg-[var(--nimi-action-primary-bg)]"
                      />
                    ) : null}
                  </span>
                  <span className="max-w-full truncate">{item.label}</span>
                </>
              );
              return (
                <div key={item.id} className="flex min-w-0 flex-1">
                  {renderMobileItem(item, tabClassName, content)}
                </div>
              );
            })}
          </nav>
        ) : null}
      </AmbientBackground>
    </TooltipProvider>
  );
}
