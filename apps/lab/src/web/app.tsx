import { lazy, Suspense, useEffect, useState } from 'react';
import { InlineAlert, LoadingSkeleton } from '@nimiplatform/kit/ui';
import { getNimiShell, waitForNimiShell, type NimiAppWebView } from '@nimiplatform/app-shell';
import type { NimiRendererHostBindingV1, NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { clearRuntimePlatformProjection } from '../shell/auth/runtime-platform.js';
import { setLabRemoteRuntime } from '../shell/local-app-runtime-platform.js';
import { useTranslation } from '../shell/i18n/index.js';

const Lab = lazy(async () => ({ default: (await import('./workbench.js')).LabWebWorkbench }));

export function LabWebApp({ rendererHost, configurationErrors }: {
  rendererHost: NimiRendererHostBindingV1<NimiRendererHostMethodMap>;
  configurationErrors: readonly string[];
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<NimiAppWebView | null>(null);

  useEffect(() => {
    if (configurationErrors.length) return;
    const lifetime = new AbortController();
    const sync = () => {
      const state = getNimiShell()?.snapshot;
      const signedIn = state?.identity.status === 'signed-in' && !state.pendingRevocation;
      setLabRemoteRuntime(signedIn && state.runtime.status === 'connected'
        ? { ...state.runtime.scope, user: state.identity.user }
        : null);
      clearRuntimePlatformProjection();
      setView(signedIn ? state.webView ?? null : null);
    };
    for (const event of ['nimi:ready', 'nimi:state-change', 'nimi:scope-change', 'nimi:revoked']) {
      document.addEventListener(event, sync, { signal: lifetime.signal });
    }
    void waitForNimiShell({ signal: lifetime.signal }).then(sync, () => {});
    return () => {
      lifetime.abort();
      setLabRemoteRuntime(null);
      clearRuntimePlatformProjection();
    };
  }, [configurationErrors.length]);

  if (configurationErrors.length) {
    return <InlineAlert tone="warning">{t('Auth.web.configure')} {configurationErrors.join(', ')}</InlineAlert>;
  }
  return view ? (
    <div className="lab-web-workbench">
      <Suspense fallback={<LoadingSkeleton lines={4} />}>
        <Lab key={view.viewKey} rendererHost={rendererHost} view={view} />
      </Suspense>
    </div>
  ) : null;
}
