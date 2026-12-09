import { useState } from 'react';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { hasElectronInvoke, openDesktopIntent } from '@nimiplatform/kit/shell/renderer/bridge';
import { useTranslation } from '../../i18n/index.js';

export function OpenContacts() {
  const { t } = useTranslation();
  const [openingContacts, setOpeningContacts] = useState(false);
  const [openContactsError, setOpenContactsError] = useState<string | null>(null);
  const openContacts = async () => {
    setOpeningContacts(true);
    setOpenContactsError(null);
    try {
      const result = await openDesktopIntent({ intent: { kind: 'open-contacts' } });
      if (result.status === 'accepted') return;
      switch (result.reasonCode) {
        case 'desktop-open-desktop-not-running':
          setOpenContactsError(t('Settings.openContactsDesktopNotRunning'));
          break;
        case 'desktop-open-desktop-not-ready':
          setOpenContactsError(t('Settings.openContactsDesktopNotReady'));
          break;
        case 'desktop-open-target-unsupported':
          setOpenContactsError(t('Settings.openContactsUnsupported'));
          break;
        default:
          setOpenContactsError(t('Settings.openContactsFailed'));
      }
    } catch {
      setOpenContactsError(t('Settings.openContactsFailed'));
    } finally {
      setOpeningContacts(false);
    }
  };

  return hasElectronInvoke() ? (
    <div>
      <Button type="button" size="sm" tone="secondary" loading={openingContacts} onClick={() => void openContacts()}>
        {t('Settings.openContacts')}
      </Button>
      {openContactsError ? <InlineAlert tone="warning" className="mt-2">{openContactsError}</InlineAlert> : null}
    </div>
  ) : null;
}
