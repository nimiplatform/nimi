import { useEffect, useLayoutEffect, useRef } from 'react';
import type { NimiDeclaredAiSlot, NimiShellBootstrap, NimiShellElement } from '@nimiplatform/app-shell';
import { registerNimiShellElements } from '@nimiplatform/app-shell/runtime';
import { NimiToaster } from '@nimiplatform/kit/ui';
import { NimiAppChrome } from '@nimiplatform/kit/ui/app-chrome';
import { useI18n } from '../i18n.js';
import { useAppTheme } from '../theme.js';
import { AppNavigationProvider, useAppNavigation } from './routes/app-navigation.js';
import { AuthenticatedShell } from './authenticated-shell.js';
import { useTargetAppSession } from './workbench-target-adapter.js';

declare const __NIMI_HARNESS_VERSION__: string;
declare const __NIMI_APP_SHELL_BOOTSTRAP__: NimiShellBootstrap & {
  appId: string;
  displayName: string;
  aiSlots: readonly NimiDeclaredAiSlot[];
};

export function App() {
  return (
    <AppNavigationProvider>
      <AppFrame />
    </AppNavigationProvider>
  );
}

function AppFrame() {
  const owner = useAppNavigation();
  const { locale, t } = useI18n();
  const { scheme } = useAppTheme();
  const { session, snapshot } = useTargetAppSession();
  const windowRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<NimiShellElement | null>(null);

  useLayoutEffect(() => {
    const container = windowRef.current;
    if (!container) return;
    registerNimiShellElements();

    const doc = container.ownerDocument;
    let createdBootstrapScript: HTMLScriptElement | null = null;
    if (!doc.getElementById('nimi-shell-bootstrap')) {
      const script = doc.createElement('script');
      script.id = 'nimi-shell-bootstrap';
      script.type = 'application/json';
      script.textContent = JSON.stringify(__NIMI_APP_SHELL_BOOTSTRAP__);
      (doc.head ?? doc.documentElement).appendChild(script);
      createdBootstrapScript = script;
    }

    const shell = doc.createElement('nimi-shell') as NimiShellElement;
    shell.setAttribute('app-id', __NIMI_APP_SHELL_BOOTSTRAP__.appId);
    shell.setAttribute('surface-tone', scheme);
    shell.attachSession(session, { autoStart: false });
    container.prepend(shell);
    shellRef.current = shell;
    const refreshSlots = () => { void shell.refreshSlots(); };
    window.addEventListener('focus', refreshSlots);

    return () => {
      window.removeEventListener('focus', refreshSlots);
      shellRef.current = null;
      shell.remove();
      createdBootstrapScript?.remove();
    };
  }, [session]);

  useEffect(() => {
    shellRef.current?.setAttribute('surface-tone', scheme);
  }, [scheme]);

  useLayoutEffect(() => {
    const slots = __NIMI_APP_SHELL_BOOTSTRAP__.aiSlots;
    shellRef.current?.setDeclaredSlots(slots.map(slot =>
      locale === 'zh' && slot.slotId === 'transcription'
        ? { ...slot, label: t('app.transcription'), description: t('app.transcriptionDescription') }
        : slot));
  }, [session, locale, t]);

  const scope = snapshot.identity.status === 'signed-in' && snapshot.runtime.status === 'connected'
    ? snapshot.runtime.scope : null;

  return (
    <div ref={windowRef} className="harness-window">
      <NimiAppChrome
        metadata={{ name: __NIMI_APP_SHELL_BOOTSTRAP__.displayName, version: __NIMI_HARNESS_VERSION__ }}
        locale={locale}
        navigation={owner.navigation}
        navigationEnabled={owner.ready}
        commands={[{
          id: 'app.nimi-account',
          label: t('app.account'),
          menu: 'file',
          state: () => ({ visible: true, enabled: true }),
          execute: () => shellRef.current?.openCenter({ section: 'account' }),
        }]}
        sidebar={owner.ready ? { visible: owner.sidebarVisible, onVisibleChange: owner.setSidebarVisible } : undefined}
      />
      <div className="harness-window-content">
        {scope && <AuthenticatedShell key={scope.viewKey} scope={scope} />}
      </div>
      <NimiToaster />
    </div>
  );
}
