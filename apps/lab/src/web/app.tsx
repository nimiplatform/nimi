import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { InlineAlert, LoadingSkeleton } from '@nimiplatform/kit/ui';
import { getNimiShell, waitForNimiShell, type NimiAppWebView } from '@nimiplatform/app-shell';
import type { NimiRendererHostBindingV1, NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { notifyStudioAIConfigChanged } from '../ai-studio-core/ai-config.js';
import { buildLabShellAiSlots } from '../lab/lab-ai-slots.js';
import { clearRuntimePlatformProjection } from '../shell/auth/runtime-platform.js';
import { setLabRemoteRuntime } from '../shell/local-app-runtime-platform.js';
import { useTranslation } from '../shell/i18n/index.js';

const Lab = lazy(async () => ({ default: (await import('./workbench.js')).LabWebWorkbench }));

export function LabWebApp({ rendererHost, configurationErrors }: {
  rendererHost: NimiRendererHostBindingV1<NimiRendererHostMethodMap>;
  configurationErrors: readonly string[];
}) {
  const { t } = useTranslation();
  const aiSlots = useMemo(() => buildLabShellAiSlots(t), [t]);
  const aiSlotsRef = useRef(aiSlots);
  aiSlotsRef.current = aiSlots;
  const [view, setView] = useState<NimiAppWebView | null>(null);

  useEffect(() => {
    if (configurationErrors.length) return;
    const lifetime = new AbortController();
    const syncSlots = () => {
      getNimiShell()?.setDeclaredSlots(aiSlotsRef.current);
    };
    const sync = () => {
      const state = getNimiShell()?.snapshot;
      const signedIn = state?.identity.status === 'signed-in' && !state.pendingRevocation;
      setLabRemoteRuntime(signedIn && state.runtime.status === 'connected'
        ? { ...state.runtime.scope, user: state.identity.user }
        : null);
      clearRuntimePlatformProjection();
      setView(signedIn ? state.webView ?? null : null);
    };
    const onReady = () => {
      syncSlots();
      sync();
    };
    const onSlotChange = () => {
      notifyStudioAIConfigChanged(window);
    };
    document.addEventListener('nimi:ready', onReady, { signal: lifetime.signal });
    for (const event of ['nimi:state-change', 'nimi:scope-change', 'nimi:revoked']) {
      document.addEventListener(event, sync, { signal: lifetime.signal });
    }
    document.addEventListener('nimi:slot-change', onSlotChange, { signal: lifetime.signal });
    void waitForNimiShell({ signal: lifetime.signal }).then(onReady, () => {});
    return () => {
      lifetime.abort();
      setLabRemoteRuntime(null);
      clearRuntimePlatformProjection();
    };
  }, [configurationErrors.length]);

  useEffect(() => {
    if (configurationErrors.length) return;
    getNimiShell()?.setDeclaredSlots(aiSlots);
  }, [aiSlots, configurationErrors.length]);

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
