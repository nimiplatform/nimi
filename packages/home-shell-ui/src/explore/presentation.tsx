import * as React from 'react';
import { createContext, useContext, type HTMLAttributes, type ReactNode } from 'react';

export type ExploreTarget = {
  href?: string;
  open: () => void;
};

export function ExploreLink({ target, ...props }: HTMLAttributes<HTMLElement> & { target: ExploreTarget }) {
  return target.href ? (
    <a {...props} href={target.href} onClick={event => {
      if (event.button || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      target.open();
    }} />
  ) : <button {...props} type="button" onClick={target.open} />;
}

type ExplorePresentation = {
  locale: 'zh' | 'en';
  worldTarget: (worldId: string) => ExploreTarget;
  reducedMotion?: boolean;
  spotlightPosition?: { owner: object; entry: string };
};

const Presentation = createContext<ExplorePresentation | null>(null);

export function ExploreProvider({ children, ...presentation }: ExplorePresentation & { children: ReactNode }) {
  return <Presentation.Provider value={presentation}>{children}</Presentation.Provider>;
}

export function useExplore() {
  const presentation = useContext(Presentation);
  if (!presentation) throw new Error('ExploreProvider is required');
  return presentation;
}
