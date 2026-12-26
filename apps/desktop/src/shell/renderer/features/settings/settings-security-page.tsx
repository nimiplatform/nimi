import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NimiText } from '@nimiplatform/kit/ui';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { InlineFeedback, type InlineFeedbackState } from '../../ui/feedback/inline-feedback';
import { toDesktopErrorFeedback } from '../../ui/feedback/user-facing-error.js';
import { Button, Card, PageShell, Section } from './settings-layout-components.js';
import { ShieldIcon } from './settings-assets.js';
import { HomeLoginSessions } from './home-login-sessions.js';

// @nimi-authority: rule.nimi.desktop.shell-runtime.r023
export function SecurityPage() {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const [opening, setOpening] = useState(false);
  const [errorFeedback, setErrorFeedback] = useState<InlineFeedbackState | null>(null);

  const openAccountManagement = async () => {
    if (opening) return;
    setOpening(true);
    setErrorFeedback(null);
    try {
      await bindings.app.commands.openAccountManagement();
    } catch (reason) {
      setErrorFeedback(toDesktopErrorFeedback(reason, t('SecuritySettings.accountManagementUnavailable'), t));
    } finally {
      setOpening(false);
    }
  };

  return (
    <PageShell title={t('SecuritySettings.pageTitle')} description={t('SecuritySettings.pageDescription')}>
      <HomeLoginSessions />
      <Section title={t('SecuritySettings.accountSecurityTitle')}>
        <Card>
          <div className="flex items-center justify-between gap-6">
            <div className="flex items-center gap-4">
              <ShieldIcon className="h-5 w-5 text-[var(--nimi-text-muted)]" />
              <div className="flex min-w-0 flex-col gap-1">
                <NimiText role="label">{t('SecuritySettings.loginMethods')}</NimiText>
                <NimiText role="caption">{t('SecuritySettings.manageAccountDescription')}</NimiText>
              </div>
            </div>
            <Button variant="secondary" disabled={opening} onClick={() => void openAccountManagement()}>
              {opening ? t('SecuritySettings.openingAccount') : t('SecuritySettings.manageAccount')}
            </Button>
          </div>
          {errorFeedback ? (
            <InlineFeedback
              feedback={errorFeedback}
              onDismiss={() => setErrorFeedback(null)}
              className="mt-4"
            />
          ) : null}
        </Card>
      </Section>
    </PageShell>
  );
}
