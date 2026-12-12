import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  getNimiShell,
  waitForNimiShell,
  type NimiAppWebView,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { NimiMotionProvider } from '@nimiplatform/kit/ui/motion';
import {
  createNimiRendererHostBinding,
  createNimiRendererThemeController,
  NimiRendererHostProvider,
  type NimiRendererHostMethodMap,
} from '@nimiplatform/kit/shell/renderer/host';
import { ZhiyuWebFrame } from '../production/remote-shell.js';
import { ZhiyuNavigationOwner } from '../shell/app/navigation.js';
import { resolveSystemScheme, useSystemScheme } from '../production/system-scheme.js';
import '../styles.css';
import '../renderer/styles.css';

function readWebView(shell: NimiShellElement | null): NimiAppWebView | null {
  const snap = shell?.snapshot;
  if (!snap || snap.identity.status !== 'signed-in' || snap.pendingRevocation) return null;
  return snap.webView ?? null;
}

function mountZhiyuHostedWeb(title: string) {
  const root = document.getElementById('root')!;
  root.classList.add('nimi-ui-module--zhiyu');
  const overlayRoot = document.createElement('div');
  overlayRoot.classList.add('nimi-ui-module--zhiyu');
  document.body.append(overlayRoot);

  const themeController = createNimiRendererThemeController({
    scheme: resolveSystemScheme(),
    density: 'regular',
  });
  const rendererHost = createNimiRendererHostBinding<NimiRendererHostMethodMap>({
    opaqueScopePrefix: 'zhiyu-web',
    declaredMethods: [],
    capabilities: [],
    localization: { locale: 'zh-CN', language: 'zh', direction: 'ltr' },
    targets: { renderer: root, overlay: overlayRoot },
    theme: themeController,
    operations: { invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
    overlays: { target: overlayRoot, acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
    surfaceLifecycle: { reportReadyCandidate: () => undefined },
  });

  function HostedWebRoot() {
    const scheme = useSystemScheme(themeController);
    const [webView, setWebView] = useState<NimiAppWebView | null>(() => readWebView(getNimiShell()));

    useEffect(() => {
      let disposed = false;
      const controller = new AbortController();
      const sync = () => {
        if (disposed) return;
        setWebView(readWebView(getNimiShell()));
      };
      const onRevoked = () => {
        if (disposed) return;
        setWebView(null);
      };
      document.addEventListener('nimi:ready', sync);
      document.addEventListener('nimi:state-change', sync);
      document.addEventListener('nimi:scope-change', sync);
      document.addEventListener('nimi:revoked', onRevoked);
      void waitForNimiShell({ signal: controller.signal }).then(sync, () => {});
      return () => {
        disposed = true;
        controller.abort();
        document.removeEventListener('nimi:ready', sync);
        document.removeEventListener('nimi:state-change', sync);
        document.removeEventListener('nimi:scope-change', sync);
        document.removeEventListener('nimi:revoked', onRevoked);
      };
    }, []);

    return (
      <NimiRendererHostProvider binding={rendererHost}>
        <NimiThemeProvider scheme={scheme}>
          <NimiMotionProvider>
            <TooltipProvider>
              <div className="flex h-full min-h-0 flex-col bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]">
                {webView ? (
                  <div className="min-h-0 flex-1 overflow-hidden">
                    <ZhiyuNavigationOwner key={webView.viewKey} viewKey={webView.viewKey} runtimeSignal={webView.scope?.signal ?? null}>
                      <ZhiyuWebFrame view={webView} host={rendererHost.facade} title={title} />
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
      <HostedWebRoot />
    </React.StrictMode>,
  );
  return () => {
    reactRoot.unmount();
    overlayRoot.remove();
  };
}

const dispose = mountZhiyuHostedWeb('织羽网页版');
if (import.meta.hot) import.meta.hot.dispose(dispose);
