import React, { useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import {
  AmbientBackground,
  ScrollArea,
  Tooltip,
  TooltipProvider,
  cn,
  motion,
  useNimiReducedMotion,
} from '@nimiplatform/kit/ui';
import { nimiReducedFade, nimiSpring } from '@nimiplatform/kit/ui/motion';
import { HomeStageCard } from './stage.js';

type NavControl = {
  'data-home-destination': string;
  'aria-label': string;
  'aria-current'?: 'page';
  className: string;
  children: ReactNode;
};

export type HomeShellNavItem = {
  label: string;
  badge?: string;
  active?: boolean;
  render: (control: NavControl, compact: boolean) => ReactElement;
};

type AdditionalItem = HomeShellNavItem & { icon: ReactNode };

export type HomeShellFrameProps = {
  navLabel: string;
  logoSrc: string;
  navigation: {
    home: HomeShellNavItem;
    explore: HomeShellNavItem;
    apps: HomeShellNavItem;
    connections: HomeShellNavItem;
    runtime?: AdditionalItem;
    cloud?: AdditionalItem;
    integrations?: AdditionalItem;
    contacts?: AdditionalItem;
    download?: AdditionalItem;
  };
  /** Utilities that remain available in the compact toolbar. */
  utilities?: ReactNode;
  /** Account actions that move to the header on small screens. */
  railFooter?: ReactNode;
  topBar?: (compact: boolean) => ReactNode;
  skipLink?: ReactNode;
  beforeStage?: ReactNode;
  railVisible?: boolean;
  reducedMotion?: boolean;
  className?: string;
  stageCardClassName?: string;
  stageTestId?: string;
  railTestId?: string;
  'data-testid'?: string;
  dataAccountLayout?: string;
  children: ReactNode;
};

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

const icons = {
  explore: <><circle cx="12" cy="12" r="10" /><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" /></>,
  apps: <><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0" /></>,
  connections: <>
    <rect x="9" y="2" width="6" height="6" rx="1" />
    <rect x="2" y="16" width="6" height="6" rx="1" />
    <rect x="16" y="16" width="6" height="6" rx="1" />
    <path d="M12 8v4M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" />
  </>,
};

const separator = <div aria-hidden="true" className="mx-auto my-1 h-px w-5 bg-[var(--nimi-border-subtle)]" />;

/** The host supplies its own links or commands. Only the current layout mounts controls. */
export function HomeShellFrame({
  navLabel,
  logoSrc,
  navigation,
  utilities,
  railFooter,
  topBar,
  skipLink,
  beforeStage,
  railVisible = true,
  reducedMotion,
  className,
  stageCardClassName,
  stageTestId,
  railTestId,
  'data-testid': testId,
  dataAccountLayout,
  children,
}: HomeShellFrameProps) {
  const { narrow: compact, density } = useHomeViewport();
  const prefersReducedMotion = useNimiReducedMotion();
  const reduced = reducedMotion || prefersReducedMotion;

  function entry(id: keyof typeof navigation) {
    const item = navigation[id];
    if (!item) return null;
    const tab = compact && !('icon' in item);
    const label = item.badge ? `${item.label} · ${item.badge}` : item.label;
    const control = item.render({
      'data-home-destination': id,
      'aria-label': label,
      'aria-current': item.active ? 'page' : undefined,
      className: cn(
        'relative flex min-w-0 items-center justify-center overflow-hidden rounded-lg transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nimi-focus-ring-color)]',
        tab ? 'h-12 flex-1 flex-col gap-1 px-1 text-[11px] font-medium leading-none' : 'h-8 w-8 shrink-0',
        item.active
          ? 'text-[var(--nimi-status-info-soft-text)]'
          : 'text-[var(--nimi-text-secondary)] hover:bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,transparent)] hover:text-[var(--nimi-text-primary)]',
      ),
      children: (
        <>
          {item.active && (
            <motion.span
              layoutId="home-shell-active-nav-indicator"
              className="pointer-events-none absolute inset-0 rounded-[inherit] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_14%,transparent)]"
              transition={reduced ? nimiReducedFade() : nimiSpring('default')}
              aria-hidden="true"
            />
          )}
          <span className="relative z-10 flex size-[22px] items-center justify-center" aria-hidden="true">
            {id === 'home' ? (
              <img src={logoSrc} alt="" width={22} height={22} className="object-contain" />
            ) : id === 'explore' || id === 'apps' || id === 'connections' ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
                {icons[id]}
              </svg>
            ) : navigation[id]?.icon}
            {item.badge && (
              <span className={cn('absolute right-0 top-0 size-2 rounded-full',
                id === 'contacts' ? 'bg-[var(--nimi-status-danger)]' : 'bg-[var(--nimi-status-success)]')} />
            )}
          </span>
          {tab && <span className="relative line-clamp-2 max-w-full text-center">{item.label}</span>}
        </>
      ),
    }, compact);
    return tab ? control : (
      <Tooltip content={label} placement={compact ? 'top' : 'right'} contentClassName="whitespace-nowrap">
        {control}
      </Tooltip>
    );
  }

  const discovery = <>{entry('explore')}{entry('apps')}</>;
  const services = <>{entry('runtime')}{entry('cloud')}</>;
  const tools = <>{entry('integrations')}{!compact && navigation.contacts && separator}{entry('contacts')}</>;
  const docked = railVisible && !compact;

  return (
    <TooltipProvider delayDuration={150}>
      <AmbientBackground
        variant="none"
        data-testid={testId}
        data-account-layout={dataAccountLayout}
        data-nimi-density={density}
        className={cn(
          'nimi-home-shell flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-clip bg-[var(--nimi-surface-canvas)] text-[var(--nimi-text-primary)]',
          className,
        )}
      >
        {skipLink}
        {topBar && (
          <header className="relative z-30 flex h-12 w-full shrink-0 items-center justify-between gap-3 px-3 md:h-10 md:px-3.5">
            {topBar(compact)}
          </header>
        )}
        <div className="relative z-10 flex min-h-0 min-w-0 flex-1">
          {docked && (
            <aside data-testid={railTestId} className="flex h-full w-[50px] shrink-0 flex-col pb-3 pt-2.5">
              <nav aria-label={navLabel} data-testid="home-shell-desktop-rail" className="flex min-h-0 flex-1 flex-col items-center gap-1">
                {entry('home')}
                <ScrollArea className="min-h-0 w-full flex-1" viewportClassName="py-0">
                  <div className="flex flex-col items-center gap-1">
                    {discovery}
                    {separator}
                    {services}
                    {entry('connections')}
                    {tools}
                  </div>
                </ScrollArea>
                <div className="flex w-full shrink-0 flex-col items-center gap-1">
                  {entry('download')}
                  {utilities}
                  {railFooter}
                </div>
              </nav>
            </aside>
          )}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {beforeStage}
            <HomeStageCard dockedLeft={docked} data-testid={stageTestId} className={stageCardClassName}>
              {children}
            </HomeStageCard>
          </div>
        </div>
        {railVisible && compact && (
          <nav aria-label={navLabel} data-testid="home-shell-mobile-tabs"
            className="relative z-30 shrink-0 border-t border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] pb-[env(safe-area-inset-bottom)]">
            <div className="flex gap-1 px-2 py-1">
              {entry('home')}
              {discovery}
              {entry('connections')}
            </div>
            <div className="flex items-center justify-evenly gap-1 px-2 pb-1 empty:hidden">
              {services}
              {tools}
              {utilities}
            </div>
          </nav>
        )}
      </AmbientBackground>
    </TooltipProvider>
  );
}
