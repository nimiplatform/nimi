import { Cloud, UsersRound, Network } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@nimiplatform/kit/ui';
import { motion } from 'motion/react';
import { useHomeDestination, type AppTab } from '../providers/app-store';
import { toggleHomeMessagesDrawer, useHomeMessagesDrawerOpen } from '../../features/home/home-messages-drawer-state.js';
import { E2E_IDS } from '../../testability/e2e-ids';
import {
  SHELL_CHROME_INTERACTIVE_RADIUS_CLASS,
  SHELL_CHROME_RAIL_ICON_SIZE,
  SHELL_CHROME_RAIL_ICON_STROKE_WIDTH,
  SHELL_CHROME_RAIL_ITEM_SIZE_CLASS,
  SHELL_CHROME_RAIL_SELECTED_BG_CLASS,
  SHELL_CHROME_TOOLTIP_CLASS,
} from './shell-chrome-classes';
import {
  desktopActiveIndicatorTransition,
  useDesktopInteractiveMotion,
  useDesktopReducedMotion,
} from '../../ui/motion/desktop-motion';

export type NavItem = { id: AppTab | string; label: string; icon: ReactNode };

const NAV_ICON_PROPS = {
  width: SHELL_CHROME_RAIL_ICON_SIZE,
  height: SHELL_CHROME_RAIL_ICON_SIZE,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: SHELL_CHROME_RAIL_ICON_STROKE_WIDTH,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

const ICON_HOME = (
  <svg {...NAV_ICON_PROPS}>
    <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <polyline points="9 22 9 12 15 12 15 22" />
  </svg>
);

const ICON_CHAT = (
  <svg {...NAV_ICON_PROPS}>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </svg>
);

const ICON_EXPLORE = (
  <svg {...NAV_ICON_PROPS}>
    <circle cx="12" cy="12" r="10" />
    <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
  </svg>
);

const ICON_RUNTIME = (
  <svg {...NAV_ICON_PROPS}>
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <rect x="9" y="9" width="6" height="6" />
    <path d="M15 2v2M15 20v2M2 15h2M20 15h2M9 2v2M9 20v2M2 9h2M20 9h2" />
  </svg>
);

const ICON_PROFILE = (
  <svg {...NAV_ICON_PROPS}>
    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </svg>
);

const ICON_SETTINGS = (
  <svg {...NAV_ICON_PROPS}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

const ICON_STORE = (
  <svg {...NAV_ICON_PROPS}>
    <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
    <line x1="3" y1="6" x2="21" y2="6" />
    <path d="M16 10a4 4 0 0 1-8 0" />
  </svg>
);

const ICON_PUZZLE = (
  <svg {...NAV_ICON_PROPS}>
    <path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.878-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 2c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.878.29.493-.075.84-.505 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.968 1.02z" />
  </svg>
);

const ICON_GLOBE = (
  <svg {...NAV_ICON_PROPS}>
    <circle cx="12" cy="12" r="10" />
    <line x1="2" y1="12" x2="22" y2="12" />
    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
  </svg>
);

const ICON_WORLD = (
  <svg {...NAV_ICON_PROPS}>
    <circle cx="12" cy="12" r="10" />
    <path d="M2 12h20" />
    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
  </svg>
);



const ICON_AGENT = (
  <svg {...NAV_ICON_PROPS}>
    <rect x="4" y="7" width="16" height="12" rx="2" />
    <path d="M9 11h6M9 15h6" />
    <path d="M12 3v4" />
  </svg>
);

const ICON_FILE_TEXT = (
  <svg {...NAV_ICON_PROPS}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <path d="M14 2v6h6" />
    <path d="M8 13h8M8 17h8M8 9h2" />
  </svg>
);

const ICON_SHIELD = (
  <svg {...NAV_ICON_PROPS}>
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
  </svg>
);

const ICON_LOGOUT = (
  <svg {...NAV_ICON_PROPS}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </svg>
);

const ICON_SWITCH_ACCOUNT = (
  <svg {...NAV_ICON_PROPS}>
    <path d="m16 3 4 4-4 4" />
    <path d="M20 7H4" />
    <path d="m8 21-4-4 4-4" />
    <path d="M4 17h16" />
  </svg>
);

const ICON_SUPPORT = (
  <svg {...NAV_ICON_PROPS}>
    <circle cx="12" cy="12" r="10" />
    <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
    <path d="M12 17h.01" />
  </svg>
);

// @nimi-authority: rule.nimi.desktop.shell-ui.r008
export function renderShellNavIcon(icon: string): ReactNode {
  const normalized = String(icon || '').trim().toLowerCase();
  if (normalized === 'connections') return <Network size={SHELL_CHROME_RAIL_ICON_SIZE} strokeWidth={SHELL_CHROME_RAIL_ICON_STROKE_WIDTH} />;
  if (normalized === 'home') return ICON_HOME;
  if (normalized === 'contacts') return <UsersRound size={SHELL_CHROME_RAIL_ICON_SIZE} strokeWidth={SHELL_CHROME_RAIL_ICON_STROKE_WIDTH} />;
  if (normalized === 'chat') return ICON_CHAT;
  if (normalized === 'explore') return ICON_EXPLORE;
  if (normalized === 'runtime') return ICON_RUNTIME;
  if (normalized === 'cloud') return <Cloud size={SHELL_CHROME_RAIL_ICON_SIZE} strokeWidth={SHELL_CHROME_RAIL_ICON_STROKE_WIDTH} />;
  if (normalized === 'profile') return ICON_PROFILE;
  if (normalized === 'settings') return ICON_SETTINGS;
  if (normalized === 'support' || normalized === 'help' || normalized === 'circle-help') return ICON_SUPPORT;
  if (normalized === 'apps' || normalized === 'store') return ICON_STORE;
  if (normalized === 'globe') return ICON_GLOBE;
  if (normalized === 'world') return ICON_WORLD;
  if (normalized === 'agent' || normalized === 'agents' || normalized === 'my-agents' || normalized === 'bot') return ICON_AGENT;
  if (normalized === 'terms' || normalized === 'file' || normalized === 'document' || normalized === 'terms-of-service') return ICON_FILE_TEXT;
  if (normalized === 'privacy' || normalized === 'shield' || normalized === 'privacy-policy') return ICON_SHIELD;
  if (normalized === 'logout' || normalized === 'log-out') return ICON_LOGOUT;
  if (normalized === 'switch-account' || normalized === 'switch') return ICON_SWITCH_ACCOUNT;
  return ICON_PUZZLE;
}

// @nimi-authority: definition.nimi.desktop.shell-ui.shell-plane
// @nimi-authority: rule.nimi.desktop.shell-ui.r001
// @nimi-authority: rule.nimi.desktop.shell-ui.r001
const BASE_CORE_NAV_ITEMS: NavItem[] = [
  { id: 'home', label: 'Home', icon: renderShellNavIcon('home') },
  { id: 'explore', label: 'Explore', icon: renderShellNavIcon('explore') },
  { id: 'apps', label: 'Apps', icon: renderShellNavIcon('apps') },
  { id: 'runtime', label: 'AI Capabilities', icon: renderShellNavIcon('runtime') },
  { id: 'cloud', label: 'Cloud Services', icon: renderShellNavIcon('cloud') },
  { id: 'connections', label: 'Connections & access', icon: renderShellNavIcon('connections') },
];

export function getCoreNavItems(): NavItem[] {
  return BASE_CORE_NAV_ITEMS;
}

export function getQuickNavItems(): NavItem[] {
  return [{ id: 'contacts', label: 'Contacts & Conversations', icon: renderShellNavIcon('contacts') }];
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r036
export function MessagesBell({ hasUnread }: { hasUnread: boolean }) {
  const { t } = useTranslation();
  const reducedMotion = useDesktopReducedMotion();
  const interactiveMotion = useDesktopInteractiveMotion();
  const open = useHomeMessagesDrawerOpen();
  const centerActive = useHomeDestination().id === 'notification';
  const active = centerActive || open;

  return (
    <Tooltip
      content={t('Navigation.notifications')}
      placement="right"
      contentClassName={SHELL_CHROME_TOOLTIP_CLASS}
    >
      <motion.button
        type="button"
        data-testid="messages-bell"
        onClick={() => toggleHomeMessagesDrawer()}
        whileHover={interactiveMotion.whileHover}
        whileTap={interactiveMotion.whileTap}
        transition={interactiveMotion.transition}
        className={`relative flex ${SHELL_CHROME_RAIL_ITEM_SIZE_CLASS} items-center justify-center overflow-hidden transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nimi-focus-ring-color)] ${SHELL_CHROME_INTERACTIVE_RADIUS_CLASS} ${
          active
            ? `${centerActive ? '' : SHELL_CHROME_RAIL_SELECTED_BG_CLASS} text-[var(--nimi-action-primary-bg)]`
            : 'text-[var(--nimi-text-secondary)] hover:bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,transparent)] hover:text-[var(--nimi-text-primary)]'
        }`}
        aria-label={t('Common.openNotifications')}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-current={centerActive ? 'page' : undefined}
      >
        {centerActive ? (
          <motion.span
            layoutId="desktop-shell-active-nav-indicator"
            className={`absolute inset-0 rounded-[inherit] ${SHELL_CHROME_RAIL_SELECTED_BG_CLASS}`}
            transition={desktopActiveIndicatorTransition(reducedMotion)}
            aria-hidden="true"
          />
        ) : null}
        <span className="relative z-10 flex items-center justify-center">
          <svg {...NAV_ICON_PROPS} aria-hidden="true">
            <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          </svg>
        </span>
        {hasUnread ? (
          <span
            className="absolute right-1.5 top-1.5 z-10 h-2 w-2 rounded-full bg-[var(--nimi-status-danger)]"
            role="status"
            aria-label={t('runtimeConfig.overview.messages.hasUnread')}
          />
        ) : null}
      </motion.button>
    </Tooltip>
  );
}

export function NavLink({
  item,
  active,
  onClick,
  collapsed = false,
  badge,
  testId,
}: {
  item: NavItem;
  active: boolean;
  onClick: () => void;
  collapsed?: boolean;
  badge?: ReactNode;
  testId?: string;
}) {
  const { t } = useTranslation();
  const reducedMotion = useDesktopReducedMotion();
  const interactiveMotion = useDesktopInteractiveMotion();
  const translatedLabel = t(`Navigation.${String(item.id)}`, { defaultValue: item.label });
  const button = (
      <motion.button
        type="button"
        data-testid={testId ?? E2E_IDS.navTab(String(item.id))}
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
        layout
        whileHover={interactiveMotion.whileHover}
        whileTap={interactiveMotion.whileTap}
        transition={interactiveMotion.transition}
        className={`relative flex items-center overflow-hidden text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nimi-focus-ring-color)] ${
          active
            ? 'font-semibold text-[var(--nimi-text-primary)]'
            : 'text-[var(--nimi-text-secondary)] hover:bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,transparent)] hover:text-[var(--nimi-text-primary)]'
        } ${collapsed
          ? `mx-auto ${SHELL_CHROME_RAIL_ITEM_SIZE_CLASS} justify-center ${SHELL_CHROME_INTERACTIVE_RADIUS_CLASS}`
          : `w-full gap-3 ${SHELL_CHROME_INTERACTIVE_RADIUS_CLASS} px-3 py-2.5`
        }`}
      >
        {active ? (
          <motion.span
            layoutId="desktop-shell-active-nav-indicator"
            className={`absolute inset-0 rounded-[inherit] ${SHELL_CHROME_RAIL_SELECTED_BG_CLASS}`}
            transition={desktopActiveIndicatorTransition(reducedMotion)}
            aria-hidden="true"
          />
        ) : null}
        <span
          className={`relative z-10 flex items-center justify-center transition-colors duration-200 ${
            active
              ? 'text-[var(--nimi-action-primary-bg)]'
              : 'text-[var(--nimi-text-secondary)]'
          }`}
        >
          {item.icon}
        </span>
        {collapsed ? null : <span className="relative z-10 flex-1 text-left">{translatedLabel}</span>}
        {collapsed ? null : badge}
        {collapsed && badge ? (
          <span className="absolute right-1.5 top-1.5 inline-flex h-2 w-2 rounded-full bg-[var(--nimi-status-danger)]"><span className="sr-only">{badge}</span></span>
        ) : null}
        {collapsed ? (
          <span className="sr-only">{translatedLabel}</span>
        ) : null}
      </motion.button>
  );

  if (!collapsed) {
    return button;
  }

  return (
    <Tooltip
      content={translatedLabel}
      placement="right"
      className="mx-auto"
      contentClassName={SHELL_CHROME_TOOLTIP_CLASS}
    >
      {button}
    </Tooltip>
  );
}
