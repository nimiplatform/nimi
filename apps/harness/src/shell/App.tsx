import { useEffect, useLayoutEffect, useRef } from 'react';
import type { NimiShellBootstrap, NimiShellElement } from '@nimiplatform/app-shell';
import { registerNimiShellElements } from '@nimiplatform/app-shell/runtime';
import { NimiToaster } from '@nimiplatform/kit/ui';
import { NimiAppChrome } from '@nimiplatform/kit/ui/app-chrome';
import appPackage from '../../package.json';
import { useI18n } from '../i18n.js';
import { useAppTheme } from '../theme.js';
import { AppNavigationProvider, useAppNavigation } from './routes/app-navigation.js';
import { AuthenticatedShell } from './authenticated-shell.js';
import { appId, appTitle } from './auth/app-identity.js';
import { getTargetAppSession, useTargetAppSession } from './workbench-target-adapter.js';

declare const __NIMI_APP_SHELL_BOOTSTRAP__: NimiShellBootstrap;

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
      const bootstrap: NimiShellBootstrap = {
        ...__NIMI_APP_SHELL_BOOTSTRAP__,
        surfaceTone: scheme,
      };
      const script = doc.createElement('script');
      script.id = 'nimi-shell-bootstrap';
      script.type = 'application/json';
      script.textContent = JSON.stringify(bootstrap);
      (doc.head ?? doc.documentElement).appendChild(script);
      createdBootstrapScript = script;
    }

    const shell = doc.createElement('nimi-shell') as NimiShellElement;
    shell.setAttribute('app-id', appId);
    shell.setAttribute('surface-tone', scheme);
    shell.attachSession(session, { autoStart: false });
    container.prepend(shell);
    shellRef.current = shell;

    return () => {
      shellRef.current = null;
      shell.remove();
      createdBootstrapScript?.remove();
    };
  }, [session]);

  useEffect(() => {
    shellRef.current?.setAttribute('surface-tone', scheme);
  }, [scheme]);

  const connected = snapshot.identity.status === 'signed-in' && snapshot.runtime.status === 'connected';

  return (
    <div ref={windowRef} className="harness-window">
      <NimiAppChrome
        metadata={{ name: appTitle, version: appPackage.version }}
        locale={locale}
        navigation={owner.navigation}
        navigationEnabled={owner.ready}
        commands={[{
          id: 'app.nimi-account',
          label: t('app.account'),
          menu: 'file',
          state: () => ({ visible: true, enabled: true }),
          execute: async () => {
            const account = getTargetAppSession().account;
            if (account.kind === 'home-managed') await account.openAccountOwner();
          },
        }]}
        sidebar={owner.ready ? { visible: owner.sidebarVisible, onVisibleChange: owner.setSidebarVisible } : undefined}
      />
      <div className="harness-window-content">
        {connected ? <AuthenticatedShell /> : null}
      </div>
      <NimiToaster />
    </div>
  );
}
