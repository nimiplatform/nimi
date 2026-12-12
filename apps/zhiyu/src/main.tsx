import { getNimiShell } from '@nimiplatform/app-shell';
import { createDesktopNimiAppSession } from '@nimiplatform/app-shell/runtime';
import type { NimiAppSession, NimiAppSessionSnapshot } from '@nimiplatform/app-shell';
import type { NimiAppCommand } from '@nimiplatform/kit/core/app-commands';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import React, { useMemo } from 'react';
import { ZhiyuFrame } from './production/surface.js';
import { createRoot } from 'react-dom/client';
import {
  NimiRendererHostProvider,
  createNimiRendererHostBinding,
  createNimiRendererThemeController,
  type NimiRendererHostMethodMap,
} from '@nimiplatform/kit/shell/renderer/host';
import { installNimiShellRuntimeBridge } from '@nimiplatform/kit/shell/renderer/bridge';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { NimiMotionProvider } from '@nimiplatform/kit/ui/motion';
import './styles.css';
import './renderer/styles.css';
import { ZhiyuNavigationOwner } from './shell/app/navigation.js';
import { resolveSystemScheme, useSystemScheme } from './production/system-scheme.js';
import { mountBodyNimiShell, useNimiAppSessionSnapshot } from './production/app-shell-host.js';

installNimiShellRuntimeBridge();
const appSession = createDesktopNimiAppSession();

const root = document.getElementById('root');
if (!root) {
  throw new Error('zhiyu root element is missing');
}
root.classList.add('nimi-ui-module--zhiyu');

const overlayRoot = document.createElement('div');
overlayRoot.id = 'zhiyu-production-overlays';
overlayRoot.classList.add('nimi-ui-module--zhiyu');
document.body.append(overlayRoot);

const unmountShell = mountBodyNimiShell(appSession, __NIMI_APP_SHELL_BOOTSTRAP__);

const themeController = createNimiRendererThemeController({
  scheme: resolveSystemScheme(),
  density: 'regular',
});

const rendererHost = createNimiRendererHostBinding<NimiRendererHostMethodMap>({
  opaqueScopePrefix: 'zhiyu-production',
  declaredMethods: [],
  capabilities: [],
  localization: { locale: 'zh-CN', language: 'zh', direction: 'ltr' },
  targets: { renderer: root, overlay: overlayRoot },
  theme: themeController,
  operations: {
    invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }),
  },
  overlays: {
    target: overlayRoot,
    acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }),
  },
  surfaceLifecycle: { reportReadyCandidate: () => undefined },
});

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-app-chrome
function DesktopZhiyuFrame({
  client,
  session,
  snapshot,
}: {
  client: NimiAppRuntimeClient;
  session: NimiAppSession;
  snapshot: NimiAppSessionSnapshot;
}) {
  const account = session.account;
  const name = snapshot.identity.status === 'signed-in' ? snapshot.identity.user?.displayName : null;
  const commands = useMemo<readonly NimiAppCommand[]>(() => account.kind === 'home-managed' ? [{
    id: 'zhiyu.account.manage', menu: 'file', group: 'account', order: 10,
    label: name ? `Nimi Center · ${name}` : 'Nimi Center',
    state: () => ({ visible: true, enabled: true }),
    execute: () => getNimiShell()?.openCenter({ section: 'account' }),
  }] : [], [account, name]);
  return (
    <ZhiyuFrame
      host={rendererHost.facade}
      client={client}
      commands={commands}
      chromeTrailing={<nimi-status-pill variant="compact" />}
    />
  );
}

function DesktopZhiyuRoot() {
  const scheme = useSystemScheme(themeController);
  const snapshot = useNimiAppSessionSnapshot(appSession);
  const connectedScope = snapshot.identity.status === 'signed-in' && snapshot.runtime.status === 'connected'
    ? snapshot.runtime.scope
    : null;
  return (
    <NimiRendererHostProvider binding={rendererHost}>
      <NimiThemeProvider scheme={scheme}>
        <NimiMotionProvider>
          <TooltipProvider>
            <div className="flex h-full min-h-0 flex-col bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]">
              {connectedScope ? (
                <div className="min-h-0 flex-1 overflow-hidden">
                  <ZhiyuNavigationOwner key={connectedScope.viewKey} viewKey={connectedScope.viewKey} runtimeSignal={connectedScope.signal}>
                    <DesktopZhiyuFrame
                      client={connectedScope.client}
                      session={appSession}
                      snapshot={snapshot}
                    />
                  </ZhiyuNavigationOwner>
                </div>
              ) : null}
            </div>
          </TooltipProvider>
        </NimiMotionProvider>
      </NimiThemeProvider>
    </NimiRendererHostProvider>
  );
}

const reactRoot = createRoot(root);
reactRoot.render(
  <React.StrictMode>
    <DesktopZhiyuRoot />
  </React.StrictMode>,
);

void appSession.start();
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    unmountShell();
    appSession.dispose();
    reactRoot.unmount();
    overlayRoot.remove();
  });
}
