import { useState } from 'react';
import { useLabRendererHost } from '../../renderer/context.js';
import { t } from '../i18n/index.js';
import { SettingsRouteView } from './settings/view.js';

export function SettingsRoute() {
  const rendererHost = useLabRendererHost();
  const [draftPersistence, setDraftPersistence] = useState(() => rendererHost.app.projection.preferences().draftPersistence);
  const [savingDraftPreference, setSavingDraftPreference] = useState(false);
  const [draftPreferenceError, setDraftPreferenceError] = useState<string | null>(null);

  const saveDraftPreference = async (enabled: boolean) => {
    setSavingDraftPreference(true);
    setDraftPreferenceError(null);
    try {
      await rendererHost.app.commands.savePreferences({
        ...rendererHost.app.projection.preferences(),
        draftPersistence: enabled,
      });
      setDraftPersistence(enabled);
    } catch {
      setDraftPreferenceError(t('Settings.draftPreferenceError'));
    } finally {
      setSavingDraftPreference(false);
    }
  };

  return (
    <SettingsRouteView
      draftPersistence={draftPersistence}
      savingDraftPreference={savingDraftPreference}
      draftPreferenceError={draftPreferenceError}
      onDraftPersistenceChange={saveDraftPreference}
    />
  );
}
