import { createContext, useContext } from 'react';

export type OverlayContentLayer = 'popover' | 'dialog';

// Embedded Kit surfaces supply a portal destination inside their modal boundary.
const OverlayContainer = createContext<HTMLElement | null>(null);
export const NimiOverlayContainer = OverlayContainer.Provider;

export function useOverlayContainer() {
  return useContext(OverlayContainer);
}

// Portalled floating controls inside a Kit dialog inherit the dialog layer
// so they stack above the containing dialog backdrop and panel.
const OverlayContentLayerContext = createContext<OverlayContentLayer>('popover');
export const OverlayContentLayerProvider = OverlayContentLayerContext.Provider;

export function useOverlayContentLayer(explicitLayer?: OverlayContentLayer): OverlayContentLayer {
  const inheritedLayer = useContext(OverlayContentLayerContext);
  return explicitLayer ?? inheritedLayer;
}

export function overlayContentLayerClassName(layer: OverlayContentLayer): string {
  return layer === 'dialog'
    ? 'z-[calc(var(--nimi-z-dialog)+1)]'
    : 'z-[var(--nimi-z-popover)]';
}

export function currentFocusTarget(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active instanceof HTMLElement ? active : null;
}
