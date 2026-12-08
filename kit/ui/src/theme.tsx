import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { type NimiDensity, type NimiThemeScheme } from './design-tokens.js';

type NimiThemeContextValue = {
  scheme: NimiThemeScheme;
  density: NimiDensity;
  setScheme: (scheme: NimiThemeScheme) => void;
  setDensity: (density: NimiDensity) => void;
};

const NimiThemeContext = createContext<NimiThemeContextValue | null>(null);

type NimiThemeProviderProps = {
  scheme?: NimiThemeScheme;
  defaultScheme?: NimiThemeScheme;
  /** Density runtime axis (P-DESIGN-028). `regular` is the default and emits no attribute. */
  density?: NimiDensity;
  defaultDensity?: NimiDensity;
  children: ReactNode;
};

export interface NimiThemeAttributeInput {
  readonly scheme: NimiThemeScheme;
  readonly density?: NimiDensity;
}

interface NimiThemeAttributeSnapshot {
  readonly scheme: string | undefined;
  readonly density: string | undefined;
  readonly dark: boolean;
}

// @nimi-authority: definition.nimi.platform.ui-design-system.density-system
// @nimi-authority: rule.nimi.platform.ui-design-system.p-design-002a
// @nimi-authority: rule.nimi.platform.ui-design-system.p-design-004
// @nimi-authority: rule.nimi.platform.ui-design-system.p-design-028a
/** Apply Kit theme attributes to one explicit target and restore it exactly. */
export function applyNimiThemeAttributesToTarget(
  target: HTMLElement,
  {
    scheme,
    density = 'regular',
  }: NimiThemeAttributeInput,
): () => void {
  const before: NimiThemeAttributeSnapshot = {
    scheme: target.dataset.nimiScheme,
    density: target.dataset.nimiDensity,
    dark: target.classList.contains('dark'),
  };

  target.dataset.nimiScheme = scheme;
  target.classList.toggle('dark', scheme === 'dark');
  if (density === 'regular') {
    delete target.dataset.nimiDensity;
  } else {
    target.dataset.nimiDensity = density;
  }

  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    restoreDatasetValue(target, 'nimiScheme', before.scheme);
    restoreDatasetValue(target, 'nimiDensity', before.density);
    target.classList.toggle('dark', before.dark);
  };
}

export function applyNimiThemeAttributes({
  scheme,
  density = 'regular',
}: NimiThemeAttributeInput): (() => void) | undefined {
  if (typeof document === 'undefined') {
    return;
  }
  return applyNimiThemeAttributesToTarget(document.documentElement, {
    scheme,
    density,
  });
}

export function NimiThemeProvider({
  scheme,
  defaultScheme = 'light',
  density,
  defaultDensity = 'regular',
  children,
}: NimiThemeProviderProps) {
  const [internalScheme, setInternalScheme] = useState<NimiThemeScheme>(defaultScheme);
  const [internalDensity, setInternalDensity] = useState<NimiDensity>(defaultDensity);
  const activeScheme = scheme ?? internalScheme;
  const activeDensity = density ?? internalDensity;

  useLayoutEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    return applyNimiThemeAttributes({
      scheme: activeScheme,
      density: activeDensity,
    });
  }, [activeScheme, activeDensity]);

  const value = useMemo<NimiThemeContextValue>(() => ({
    scheme: activeScheme,
    density: activeDensity,
    setScheme: setInternalScheme,
    setDensity: setInternalDensity,
  }), [activeScheme, activeDensity]);

  return <NimiThemeContext.Provider value={value}>{children}</NimiThemeContext.Provider>;
}

export function useNimiTheme() {
  const value = useContext(NimiThemeContext);
  if (!value) {
    throw new Error('NIMI_THEME_PROVIDER_MISSING');
  }
  return value;
}

function restoreDatasetValue(
  target: HTMLElement,
  key: 'nimiScheme' | 'nimiDensity',
  value: string | undefined,
): void {
  if (value === undefined) {
    delete target.dataset[key];
    return;
  }
  target.dataset[key] = value;
}
