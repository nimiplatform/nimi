import { useEffect, useMemo, useRef, useState } from 'react';
import type { NimiAppWebView } from '@nimiplatform/app-shell';
import { NimiRendererHostProvider, type NimiRendererHostBindingV1, type NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { NimiToaster } from '@nimiplatform/kit/ui';
import { labCanonicalRendererFactory } from '../renderer/factory.js';
import { LabWebViewContext } from '../renderer/context.js';
import { createLabProductionBindings } from '../renderer/production-bindings.js';
import { LabNavigationOwner, LabNavigationScope, useLabNavigationOwner } from '../shell/routes/app-navigation.js';
import '../renderer/styles.css';

type LabCanonicalInstance = ReturnType<typeof labCanonicalRendererFactory.createInstance>;

function LabWebFrame({ rendererHost, view }: {
  rendererHost: NimiRendererHostBindingV1<NimiRendererHostMethodMap>;
  view: NimiAppWebView;
}) {
  const owner = useLabNavigationOwner();
  const [canonical, setCanonical] = useState<LabCanonicalInstance | null>(null);
  const committedRef = useRef<LabCanonicalInstance | null>(null);
  committedRef.current = canonical;

  useEffect(() => {
    if (!view.scope) {
      setCanonical(null);
      return;
    }
    const bindings = createLabProductionBindings(rendererHost.facade, view.scope);
    const instance = labCanonicalRendererFactory.createInstance(bindings);
    setCanonical(instance);
    return () => {
      if (committedRef.current !== instance) instance.dispose();
    };
  }, [rendererHost, view.scope]);

  useEffect(() => {
    if (!canonical) return;
    return () => canonical.dispose();
  }, [canonical]);

  useEffect(() => {
    owner.setReady(true);
    return () => owner.setReady(false);
  }, [owner.setReady]);

  const connected = Boolean(view.scope);
  const webViewState = useMemo(() => ({ viewKey: view.viewKey, connected }), [view.viewKey, connected]);

  return (
    <LabWebViewContext.Provider value={webViewState}>
      <LabNavigationScope>
        {canonical?.surfaces.main.render() ?? null}
        <NimiToaster />
      </LabNavigationScope>
    </LabWebViewContext.Provider>
  );
}

export function LabWebWorkbench(props: Parameters<typeof LabWebFrame>[0]) {
  return (
    <NimiRendererHostProvider binding={props.rendererHost}>
      <LabNavigationOwner><LabWebFrame {...props} /></LabNavigationOwner>
    </NimiRendererHostProvider>
  );
}
