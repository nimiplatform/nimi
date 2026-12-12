import { createContext, useContext } from 'react';

// Embedded Kit surfaces supply a portal destination inside their modal boundary.
const OverlayContainer = createContext<HTMLElement | null>(null);
export const NimiOverlayContainer = OverlayContainer.Provider;

export function useOverlayContainer() {
  return useContext(OverlayContainer);
}

export function currentFocusTarget(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active instanceof HTMLElement ? active : null;
}
