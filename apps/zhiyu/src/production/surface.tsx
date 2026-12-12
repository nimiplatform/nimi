import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { NimiRendererHostFacadeV1, NimiRendererHostMethodMap } from '@nimiplatform/kit/shell/renderer/host';
import { NimiToaster } from '@nimiplatform/kit/ui';
import { NimiAppChrome } from '@nimiplatform/kit/ui/app-chrome';
import type { NimiAppCommand } from '@nimiplatform/kit/core/app-commands';
import { zhiyuCanonicalRendererFactory } from '../renderer/factory.js';
import { createZhiyuProductionBindings } from './renderer-bindings.js';
import { ZhiyuRuntimeClientContext, ZhiyuTransportConnectedContext } from './transport-context.js';
import { useZhiyuNavigationOwner } from '../shell/app/navigation.js';
import appPackage from '../../package.json';

type CanonicalInstance = ReturnType<typeof zhiyuCanonicalRendererFactory.createInstance>;

function ZhiyuProductionSurface({
  host,
  client,
}: {
  host: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;
  client?: NimiAppRuntimeClient | null;
}) {
  const [canonical, setCanonical] = useState<CanonicalInstance | null>(null);
  const committedRef = useRef<CanonicalInstance | null>(null);
  committedRef.current = canonical;

  useEffect(() => {
    // Keep the live surface mounted across transient Web disconnects (`client === null`)
    // so styled messages, quotes, scroll position, and editable drafts stay intact.
    if (client === null) return;
    const instance = zhiyuCanonicalRendererFactory.createInstance(
      createZhiyuProductionBindings(host, { client }),
    );
    setCanonical(instance);
    return () => {
      if (committedRef.current !== instance) instance.dispose();
    };
  }, [host, client]);

  useEffect(() => {
    if (!canonical) return;
    return () => canonical.dispose();
  }, [canonical]);

  return (
    <ZhiyuRuntimeClientContext.Provider value={client ?? null}>
      <ZhiyuTransportConnectedContext.Provider value={client !== null}>
        {canonical?.surfaces.main.render() ?? null}
      </ZhiyuTransportConnectedContext.Provider>
    </ZhiyuRuntimeClientContext.Provider>
  );
}

export function ZhiyuFrame({
  host,
  client,
  commands,
  appName = '织羽',
  chromeTrailing,
  children,
}: {
  client?: NimiAppRuntimeClient | null;
  host: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>;
  commands?: readonly NimiAppCommand[];
  appName?: string;
  chromeTrailing?: ReactNode;
  children?: ReactNode;
}) {
  const owner = useZhiyuNavigationOwner();
  useEffect(() => { owner.setReady(true); return () => owner.setReady(false); }, [owner.setReady]);
  const chrome = (
    <NimiAppChrome
      metadata={{ name: appName, version: appPackage.version }}
      locale="zh"
      commands={commands}
      navigation={owner.navigation}
      navigationEnabled={owner.ready}
      sidebar={owner.ready && owner.hasSidebar ? { visible: owner.sidebarVisible, onVisibleChange: owner.setSidebarVisible } : undefined}
    />
  );
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--nimi-app-background)] text-[var(--nimi-text-primary)]">
      {chromeTrailing ? (
        <div className="zhiyu-top-chrome" data-zhiyu-unified-chrome="true">
          {chrome}
          <div className="zhiyu-top-chrome__trailing">{chromeTrailing}</div>
        </div>
      ) : chrome}
      <div className="min-h-0 flex-1 overflow-hidden">
        {children !== undefined ? (
          <ZhiyuRuntimeClientContext.Provider value={client ?? null}>
            <ZhiyuTransportConnectedContext.Provider value={client !== null}>
              {children}
            </ZhiyuTransportConnectedContext.Provider>
          </ZhiyuRuntimeClientContext.Provider>
        ) : (
          <ZhiyuProductionSurface host={host} client={client} />
        )}
      </div>
      <NimiToaster dismissLabel="关闭" />
    </div>
  );
}
