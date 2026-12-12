import { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { NimiMotionProvider, NimiOverlayContainer, TooltipProvider } from '@nimiplatform/kit/ui';
import { AppAgentCenterEntry, type AgentCenterEntryNavigation, type AppAgentCenterEntryProps } from './components/AppAgentCenterEntry.js';

/** The embedding host owns the shadow tree and the lifetime of its connection. */
export function mountEmbeddedAgentCenter(
  container: HTMLElement,
  props: Pick<AppAgentCenterEntryProps, 'client' | 'initialAgentHandle' | 'language' | 'hostMechanics' | 'placementActions'>,
) {
  const root = createRoot(container);
  const navigationRef = createRef<AgentCenterEntryNavigation>();
  const portals = container.ownerDocument.createElement('div');
  container.after(portals);
  root.render(
    <NimiOverlayContainer value={portals}>
      <NimiMotionProvider>
        <TooltipProvider>
          <AppAgentCenterEntry
            {...props}
            chrome="embedded"
            navigationRef={navigationRef}
          />
        </TooltipProvider>
      </NimiMotionProvider>
    </NimiOverlayContainer>,
  );
  return {
    get selectedAgentHandle() { return navigationRef.current?.selectedAgentHandle; },
    requestLeave(proceed: () => void) {
      if (navigationRef.current) navigationRef.current.requestLeave(proceed);
      else proceed();
    },
    dispose() {
      root.unmount();
      portals.remove();
    },
  };
}
