import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { HomeSettingsWorkspace } from '@nimiplatform/home-shell-ui';
import { getSettingsMenuSections } from './settings-assets.js';
import { renderSettingsPage } from './settings-pages.js';
import { SETTINGS_LABELS } from './settings-sections.js';
import { openHomeSettings, subscribeSettingsEntry } from './settings-entry.js';
import { useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';

const GROUP_KEYS: Record<string, string> = {
  Preferences: 'Settings.sectionPreferences', Account: 'Settings.sectionAccount',
  Device: 'Settings.sectionDevice', Support: 'Settings.sectionSupport',
};

// @nimi-authority: rule.nimi.desktop.shell-ui.settings-navigation
export function SettingsPanelBody() {
  const { t } = useTranslation();
  const navigation = useHomeNavigation();
  const selectedId = useHomeDestination().settingsSection ?? 'appearance';
  const subscribeReveal = useCallback((show: () => void) => subscribeSettingsEntry(navigation, show), [navigation]);
  return (
    <HomeSettingsWorkspace
      selectedId={selectedId}
      subscribeReveal={subscribeReveal}
      onSelect={id => { void openHomeSettings(navigation, id); }}
      labels={{
        title: t('Navigation.settings'), search: t('Settings.search'), clear: t('Common.clear'),
        empty: t('Settings.searchEmpty'), resize: t('Settings.resizeSidebarAriaLabel'), back: t('Settings.back'),
      }}
      groups={getSettingsMenuSections().map(group => ({
        label: t(GROUP_KEYS[group.label]!),
        items: group.items.map(({ id, icon }) => ({
          id, icon, label: t(SETTINGS_LABELS[id]!), terms: t(`Settings.searchTerms.${id}`),
          description: t(`Settings.searchSummary.${id}`),
        })),
      }))}
    >
      {renderSettingsPage(selectedId)}
    </HomeSettingsWorkspace>
  );
}
