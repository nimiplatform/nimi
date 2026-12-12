import React from 'react';
import { createRoot } from 'react-dom/client';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { NimiMotionProvider } from '@nimiplatform/kit/ui/motion';
import type { NimiAppSession, NimiShellBootstrap } from '@nimiplatform/app-shell';
import { createNimiRendererHostBinding, createNimiRendererThemeController, NimiRendererHostProvider, type NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { mountBodyNimiShell } from './app-shell-host.js';
import { ZhiyuRemoteShell } from './remote-shell.js';
import { resolveSystemScheme, useSystemScheme } from './system-scheme.js';
import '../styles.css';
import '../renderer/styles.css';

export { ZhiyuRemoteShell } from './remote-shell.js';

export function mountZhiyuRemote(session: NimiAppSession, title: string, bootstrap?: NimiShellBootstrap) {
  const root = document.getElementById('root')!;
  root.classList.add('nimi-ui-module--zhiyu');
  const overlayRoot = document.createElement('div');
  overlayRoot.classList.add('nimi-ui-module--zhiyu');
  document.body.append(overlayRoot);

  const unmountShell = mountBodyNimiShell(session, bootstrap);

  const themeController = createNimiRendererThemeController({
    scheme: resolveSystemScheme(),
    density: 'regular',
  });
  const rendererHost = createNimiRendererHostBinding<NimiRendererHostMethodMap>({
    opaqueScopePrefix: 'zhiyu-mobile',
    declaredMethods: [],
    capabilities: [],
    localization: { locale: 'zh-CN', language: 'zh', direction: 'ltr' },
    targets: { renderer: root, overlay: overlayRoot },
    theme: themeController,
    operations: { invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
    overlays: { target: overlayRoot, acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
    surfaceLifecycle: { reportReadyCandidate: () => undefined },
  });

  function RemoteRoot() {
    const scheme = useSystemScheme(themeController);
    return (
      <NimiRendererHostProvider binding={rendererHost}>
        <NimiThemeProvider scheme={scheme}>
          <NimiMotionProvider>
            <TooltipProvider>
              <ZhiyuRemoteShell
                session={session}
                host={rendererHost.facade}
                title={title}
              />
            </TooltipProvider>
          </NimiMotionProvider>
        </NimiThemeProvider>
      </NimiRendererHostProvider>
    );
  }

  const reactRoot = createRoot(root);
  reactRoot.render(
    <React.StrictMode>
      <RemoteRoot />
    </React.StrictMode>,
  );
  void session.start();
  return () => {
    unmountShell();
    session.dispose();
    reactRoot.unmount();
    overlayRoot.remove();
  };
}
