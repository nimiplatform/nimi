import { useEffect, useMemo, useRef, useState } from 'react';
import type { NimiAppWebView } from '@nimiplatform/kit/core/app-session';
import { NimiRendererHostProvider, type NimiRendererHostBindingV1, type NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { NimiMotionProvider, NimiToaster, TooltipProvider } from '@nimiplatform/kit/ui';
import { NimiAppChrome } from '@nimiplatform/kit/ui/app-chrome';
import appPackage from '../../package.json';
import { labCanonicalRendererFactory } from '../renderer/factory.js';
import { LabWebViewContext } from '../renderer/context.js';
import { createLabProductionBindings } from '../renderer/production-bindings.js';
import '../renderer/styles.css';
import { AuthGate } from './auth/auth-gate.js';
import { useTranslation } from './i18n/index.js';
import { LabNavigationOwner, LabNavigationScope, useLabNavigationOwner } from './routes/app-navigation.js';
import { LabThemeProvider, type LabThemeSnapshot } from './theme.js';

type LabCanonicalInstance = ReturnType<typeof labCanonicalRendererFactory.createInstance>;

export function App(props: {
  readonly rendererHost: NimiRendererHostBindingV1<NimiRendererHostMethodMap>;
  readonly webView?: NimiAppWebView;
  readonly onThemeSnapshotChange?: (snapshot: LabThemeSnapshot) => void;
}) {
  const frame = (
    <LabNavigationOwner>
      {props.webView
        ? <LabWebFrame rendererHost={props.rendererHost} view={props.webView} />
        : <LabFrame rendererHost={props.rendererHost} />}
    </LabNavigationOwner>
  );
  if (props.webView) {
    return (
      <NimiRendererHostProvider binding={props.rendererHost}>
        {frame}
      </NimiRendererHostProvider>
    );
  }
  return (
    <NimiRendererHostProvider binding={props.rendererHost}>
      <LabThemeProvider onThemeSnapshotChange={props.onThemeSnapshotChange}>
        <NimiMotionProvider>
          <TooltipProvider>
            {frame}
          </TooltipProvider>
        </NimiMotionProvider>
      </LabThemeProvider>
    </NimiRendererHostProvider>
  );
}

function LabWebFrame({ rendererHost, view }: {
  rendererHost: NimiRendererHostBindingV1<NimiRendererHostMethodMap>;
  view: NimiAppWebView;
}) {
  const owner = useLabNavigationOwner();
  const [canonical, setCanonical] = useState<LabCanonicalInstance | null>(null);
  const committedRef = useRef<LabCanonicalInstance | null>(null);
  committedRef.current = canonical;

  useEffect(() => {
    if (!view.scope) return;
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

function LabFrame(props: { readonly rendererHost: NimiRendererHostBindingV1<NimiRendererHostMethodMap> }) {
  const owner = useLabNavigationOwner();
  const { t, i18n } = useTranslation();
  const [canonical, setCanonical] = useState<{ instance: LabCanonicalInstance; viewer: boolean } | null>(null);
  useEffect(() => {
    const bindings = createLabProductionBindings(props.rendererHost.facade);
    const instance = labCanonicalRendererFactory.createInstance(bindings);
    setCanonical({ instance, viewer: bindings.route.get().pathname.startsWith('/world-tour-viewer') });
    return () => { owner.setReady(false); void instance.dispose(); };
  }, [props.rendererHost, owner.setReady]);
  const viewer = canonical?.viewer ?? false;
  const content = <div className="flex h-full min-h-0 flex-col overflow-hidden">
    <NimiAppChrome metadata={{ name: viewer ? 'World Tour' : 'Nimi Lab', version: appPackage.version }} locale={i18n.language.startsWith('zh') ? 'zh' : 'en'}
      navigation={viewer ? undefined : owner.navigation} navigationEnabled={owner.ready}
      sidebar={!viewer && owner.ready ? { visible: owner.sidebarVisible, onVisibleChange: owner.setSidebarVisible } : undefined}
      commands={viewer ? [] : [{ id: 'lab.open-settings', label: t('Settings.title'), menu: 'file', state: () => ({ visible: true, enabled: owner.ready }), execute: () => { void owner.navigation.push({ id: 'settings' }); } }]} />
    <div className="min-h-0 flex-1 overflow-hidden"><AuthGate>{owner.ready ? canonical?.instance.surfaces.main.render() ?? null : null}</AuthGate></div>
    <NimiToaster />
  </div>;
  return viewer ? content : <LabNavigationScope>{content}</LabNavigationScope>;
}
