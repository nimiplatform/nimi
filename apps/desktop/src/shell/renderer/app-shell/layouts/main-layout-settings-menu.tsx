import { useTranslation } from 'react-i18next';
import { HomeAccountMenu } from '@nimiplatform/home-shell-ui';
import { renderShellNavIcon } from './navigation-config';

export type SettingsSubmenuItemId =
  | 'profile'
  | 'settings'
  | 'support'
  | 'logout';

export type SettingsMenuAnchorPosition = {
  bottom: number;
  left: number;
};

type MainLayoutSettingsMenuProps = {
  userAvatarUrl?: string | null;
  userSeed?: string | null;
  displayName: string;
  userEmail?: string | null;
  isItemActive: (itemId: SettingsSubmenuItemId) => boolean;
  onOpenItem: (itemId: SettingsSubmenuItemId) => void;
  onEditProfile: () => void;
  onSwitchAccount: () => void;
  onLogout: () => void;
};

export function MainLayoutSettingsMenu(props: MainLayoutSettingsMenuProps) {
  const { t } = useTranslation();
  const items = [
    ['profile', t('Menu.profile', 'Profile')],
    ['settings', t('Menu.settings', 'Settings')],
    ['support', t('Settings.menuTroubleshooting', 'Support')],
  ] as const;
  return (
    <HomeAccountMenu
      name={props.displayName}
      seed={props.userSeed ?? props.displayName}
      photo={props.userAvatarUrl}
      identity={props.userEmail}
      edit={{ label: t('Layout.editProfile', { defaultValue: 'Edit Profile' }), select: props.onEditProfile }}
      groups={[
        items.map(([id, label]) => ({
          label, icon: renderShellNavIcon(id), active: props.isItemActive(id),
          testId: `desktop-account-menu-item:${id}`, select: () => props.onOpenItem(id),
        })),
        [
          { label: t('Menu.switchAccount', 'Switch account'), icon: renderShellNavIcon('switch-account'),
            select: props.onSwitchAccount, testId: 'desktop-account-switch' },
          { label: t('Menu.logout', 'Log out'), icon: renderShellNavIcon('logout'), danger: true,
            select: props.onLogout, testId: 'desktop-account-logout' },
        ],
      ]}
    />
  );
}
