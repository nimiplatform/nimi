import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageShell } from './settings-layout-components.js';
import { DeveloperModeToggle } from '../developer/developer-mode-toggle.js';
import { LocalDevelopmentRegistrations } from '../local-development/local-development-registrations.js';
import { closeWebStorefrontPreview, type LocalDevelopmentStorefrontPreview } from '../local-development/local-development-bridge.js';
import { DevelopmentStorefrontPage } from '../apps/store/apps-dev-storefront-preview.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';

// @nimi-authority: rule.nimi.desktop.shell-ui.r084

export function DeveloperPage() {
  const { t, i18n } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const [developerModeEnabled, setDeveloperModeEnabled] = useState(
    () => bindings.app.projection.developerModeEnabled(),
  );
  const [preview, setPreview] = useState<{selector: string; content: LocalDevelopmentStorefrontPreview} | null>(null);
  useEffect(() => () => {
    if (preview) void closeWebStorefrontPreview(preview.selector).catch(() => undefined);
  }, [preview]);
  useEffect(() => bindings.app.events.subscribeDeveloperMode((enabled) => {
    setDeveloperModeEnabled(enabled);
    if (!enabled) setPreview(null);
  }), [bindings.app.events]);
  useEffect(() => bindings.app.events.subscribeFormalSessionInvalidation(() => setPreview(null)), [bindings.app.events]);
  if (developerModeEnabled && preview) {
    return <DevelopmentStorefrontPage preview={preview.content} language={i18n.language}
      backLabel={t('LocalDevelopment.action.backToRegistrations')} onBack={() => setPreview(null)} />;
  }

  return (
    <PageShell
      title={t('Developer.pageTitle')}
      description={t('Developer.pageDescription')}
    >
      <DeveloperModeToggle onEnabledChange={setDeveloperModeEnabled} />
      {developerModeEnabled ? <LocalDevelopmentRegistrations onPreview={setPreview} /> : null}
    </PageShell>
  );
}
