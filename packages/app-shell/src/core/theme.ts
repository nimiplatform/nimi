import type { NimiShellResolvedTone, NimiShellSurfaceTone } from './types.js';

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface NimiShellThemePalette {
  readonly tone: NimiShellResolvedTone;
  readonly accentBg: string;
  readonly accentBgHover: string;
  readonly accentText: string;
  readonly accentSoftBg: string;
  readonly accentContrastRatio: number;
  readonly radius: string;
  readonly zIndex: string;
  readonly surfaceAppBg: string;
  readonly surfacePanel: string;
  readonly surfaceCard: string;
  readonly surfaceOverlay: string;
  readonly surfaceElevated: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly borderSubtle: string;
  readonly borderStrong: string;
  readonly secondaryBg: string;
  readonly secondaryBorder: string;
  readonly secondaryText: string;
  readonly scrimModal: string;
  readonly shadowFloating: string;
  readonly shadowModal: string;
  readonly statusSuccess: string;
  readonly statusSuccessText: string;
  readonly statusSuccessBg: string;
  readonly statusWarning: string;
  readonly statusWarningText: string;
  readonly statusWarningBg: string;
  readonly statusDanger: string;
  readonly statusDangerText: string;
  readonly statusDangerBg: string;
  readonly statusInfo: string;
  readonly statusInfoText: string;
  readonly statusInfoBg: string;
  readonly statusNeutral: string;
  readonly statusNeutralBg: string;
  readonly fieldBg: string;
  readonly fieldBorder: string;
  readonly fieldText: string;
  readonly fieldPlaceholder: string;
}

export const DEFAULT_NIMI_SHELL_ACCENT = '#1476D4';
export const DEFAULT_NIMI_SHELL_RADIUS = '12px';
export const DEFAULT_NIMI_SHELL_Z_INDEX = '2147483000';

const WHITE_RGB: RgbColor = { r: 255, g: 255, b: 255 };
const SLATE_900_RGB: RgbColor = { r: 15, g: 23, b: 42 };
const BLACK_RGB: RgbColor = { r: 0, g: 0, b: 0 };

const NAMED_COLORS: Readonly<Record<string, RgbColor>> = {
  black: { r: 0, g: 0, b: 0 },
  white: { r: 255, g: 255, b: 255 },
  red: { r: 255, g: 0, b: 0 },
  green: { r: 0, g: 128, b: 0 },
  blue: { r: 0, g: 0, b: 255 },
  yellow: { r: 255, g: 255, b: 0 },
  cyan: { r: 0, g: 255, b: 255 },
  magenta: { r: 255, g: 0, b: 255 },
  orange: { r: 255, g: 165, b: 0 },
  purple: { r: 128, g: 0, b: 128 },
  indigo: { r: 75, g: 0, b: 130 },
  teal: { r: 0, g: 128, b: 128 },
  navy: { r: 0, g: 0, b: 128 },
  gray: { r: 128, g: 128, b: 128 },
  grey: { r: 128, g: 128, b: 128 },
  gold: { r: 255, g: 215, b: 0 },
  lime: { r: 0, g: 255, b: 0 },
  pink: { r: 255, g: 192, b: 203 },
  coral: { r: 255, g: 127, b: 80 },
  crimson: { r: 220, g: 20, b: 60 },
  emerald: { r: 16, g: 185, b: 129 },
  skyblue: { r: 135, g: 206, b: 235 },
};

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function rgbToHex(rgb: RgbColor): string {
  const hex = (channel: number) => clampChannel(channel).toString(16).padStart(2, '0');
  return `#${hex(rgb.r)}${hex(rgb.g)}${hex(rgb.b)}`.toUpperCase();
}

function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    r = c; g = x; b = 0;
  } else if (hue < 120) {
    r = x; g = c; b = 0;
  } else if (hue < 180) {
    r = 0; g = c; b = x;
  } else if (hue < 240) {
    r = 0; g = x; b = c;
  } else if (hue < 300) {
    r = x; g = 0; b = c;
  } else {
    r = c; g = 0; b = x;
  }
  return {
    r: clampChannel((r + m) * 255),
    g: clampChannel((g + m) * 255),
    b: clampChannel((b + m) * 255),
  };
}

export function parseCssColor(input: string | null | undefined): RgbColor | null {
  const raw = String(input ?? '').trim().toLowerCase();
  if (!raw) return null;
  if (Object.hasOwn(NAMED_COLORS, raw)) {
    return NAMED_COLORS[raw] ?? null;
  }

  const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/u);
  if (hex) {
    const digits = hex[1]!;
    if (digits.length === 3 || digits.length === 4) {
      return {
        r: Number.parseInt(digits[0]! + digits[0]!, 16),
        g: Number.parseInt(digits[1]! + digits[1]!, 16),
        b: Number.parseInt(digits[2]! + digits[2]!, 16),
      };
    }
    return {
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
    };
  }

  const rgbMatch = raw.match(
    /^rgba?\(\s*([0-9.]+%?)\s*(?:,|\s)\s*([0-9.]+%?)\s*(?:,|\s)\s*([0-9.]+%?)(?:\s*(?:,|\/)\s*[0-9.]+%?)?\s*\)$/u,
  );
  if (rgbMatch) {
    const parsePart = (token: string) =>
      token.endsWith('%')
        ? clampChannel((Number.parseFloat(token) / 100) * 255)
        : clampChannel(Number.parseFloat(token));
    const r = parsePart(rgbMatch[1]!);
    const g = parsePart(rgbMatch[2]!);
    const b = parsePart(rgbMatch[3]!);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return { r, g, b };
    }
  }

  const hslMatch = raw.match(
    /^hsla?\(\s*(-?[0-9.]+)(?:deg)?\s*(?:,|\s)\s*([0-9.]+)%\s*(?:,|\s)\s*([0-9.]+)%(?:\s*(?:,|\/)\s*[0-9.]+%?)?\s*\)$/u,
  );
  if (hslMatch) {
    const h = Number.parseFloat(hslMatch[1]!);
    const s = Number.parseFloat(hslMatch[2]!) / 100;
    const l = Number.parseFloat(hslMatch[3]!) / 100;
    if (Number.isFinite(h) && Number.isFinite(s) && Number.isFinite(l)) {
      return hslToRgb(h, s, l);
    }
  }

  return null;
}

/** WCAG 2.1 relative luminance in [0, 1]. */
export function relativeLuminance(rgb: RgbColor): number {
  const linearize = (channel: number): number => {
    const s = Math.max(0, Math.min(255, channel)) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(rgb.r) + 0.7152 * linearize(rgb.g) + 0.0722 * linearize(rgb.b);
}

/** WCAG 2.1 contrast ratio in [1, 21]. */
export function contrastRatio(foreground: RgbColor, background: RgbColor): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(base: RgbColor, target: RgbColor, amount: number): RgbColor {
  const ratio = Math.max(0, Math.min(1, amount));
  return {
    r: clampChannel(base.r + (target.r - base.r) * ratio),
    g: clampChannel(base.g + (target.g - base.g) * ratio),
    b: clampChannel(base.b + (target.b - base.b) * ratio),
  };
}

/**
 * Resolves an accessible primary button background + foreground pair guaranteed
 * to satisfy WCAG AA >= 4.5:1 contrast ratio.
 */
export function resolveAccessibleAccent(accentInput: string | null | undefined): {
  readonly bg: string;
  readonly bgHover: string;
  readonly text: string;
  readonly softBg: string;
  readonly contrastRatio: number;
} {
  const parsed = parseCssColor(accentInput) ?? parseCssColor(DEFAULT_NIMI_SHELL_ACCENT)!;
  let candidateBg = parsed;
  const whiteRatio = contrastRatio(WHITE_RGB, candidateBg);
  const slateRatio = contrastRatio(SLATE_900_RGB, candidateBg);
  let textRgb: RgbColor = whiteRatio >= slateRatio ? WHITE_RGB : SLATE_900_RGB;
  let bestRatio = Math.max(whiteRatio, slateRatio);

  if (bestRatio < 4.5) {
    // Try pure black before adjusting background lightness slightly.
    const blackRatio = contrastRatio(BLACK_RGB, candidateBg);
    if (blackRatio >= 4.5) {
      textRgb = BLACK_RGB;
      bestRatio = blackRatio;
    } else {
      // Nudge background luminance toward darker (with white text) or lighter (with slate text)
      // until >= 4.5:1 is guaranteed.
      const darkenForWhite = whiteRatio >= slateRatio;
      const target = darkenForWhite ? BLACK_RGB : WHITE_RGB;
      textRgb = darkenForWhite ? WHITE_RGB : SLATE_900_RGB;
      for (let step = 1; step <= 20; step += 1) {
        const mixed = mixRgb(parsed, target, step * 0.05);
        const ratio = contrastRatio(textRgb, mixed);
        if (ratio >= 4.5) {
          candidateBg = mixed;
          bestRatio = ratio;
          break;
        }
      }
    }
  }

  const hoverTarget = textRgb === WHITE_RGB ? BLACK_RGB : WHITE_RGB;
  const hoverBg = mixRgb(candidateBg, hoverTarget, 0.14);

  return {
    bg: rgbToHex(candidateBg),
    bgHover: rgbToHex(hoverBg),
    text: rgbToHex(textRgb),
    softBg: `rgba(${candidateBg.r}, ${candidateBg.g}, ${candidateBg.b}, 0.14)`,
    contrastRatio: bestRatio,
  };
}

export function normalizeSurfaceTone(value: string | null | undefined): NimiShellSurfaceTone | undefined {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'light' || normalized === 'dark' || normalized === 'auto') {
    return normalized;
  }
  return undefined;
}

export function detectSystemTone(): NimiShellResolvedTone {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    } catch {
      // Ignore matchMedia errors in restricted environments.
    }
  }
  return 'light';
}

export function resolveSurfaceTone(options: {
  readonly cssVarTone?: string | null;
  readonly attrTone?: string | null;
  readonly bootstrapTone?: NimiShellSurfaceTone | null;
}): NimiShellResolvedTone {
  const requested =
    normalizeSurfaceTone(options.cssVarTone)
    ?? normalizeSurfaceTone(options.attrTone)
    ?? normalizeSurfaceTone(options.bootstrapTone)
    ?? 'auto';
  if (requested === 'light' || requested === 'dark') {
    return requested;
  }
  return detectSystemTone();
}

export function sanitizeCssLength(value: string | null | undefined, fallback: string): string {
  const trimmed = String(value ?? '').trim();
  if (/^(?:0|[0-9]+(?:\.[0-9]+)?(?:px|rem|em|%))$/u.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

export function sanitizeCssZIndex(value: string | null | undefined, fallback: string): string {
  const trimmed = String(value ?? '').trim();
  if (/^-?[0-9]{1,10}$/u.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

/**
 * Builds the complete resolved theme palette aligned with
 * `config/platform-nimi-ui-themes.yaml` (`nimi-light`, `nimi-dark`, `nimi-accent`).
 */
export function buildThemePalette(options: {
  readonly tone: NimiShellResolvedTone;
  readonly accent?: string | null;
  readonly radius?: string | null;
  readonly zIndex?: string | null;
}): NimiShellThemePalette {
  const accent = resolveAccessibleAccent(options.accent);
  const radius = sanitizeCssLength(options.radius, DEFAULT_NIMI_SHELL_RADIUS);
  const zIndex = sanitizeCssZIndex(options.zIndex, DEFAULT_NIMI_SHELL_Z_INDEX);

  if (options.tone === 'dark') {
    return {
      tone: 'dark',
      accentBg: accent.bg,
      accentBgHover: accent.bgHover,
      accentText: accent.text,
      accentSoftBg: accent.softBg,
      accentContrastRatio: accent.contrastRatio,
      radius,
      zIndex,
      surfaceAppBg: '#0b1220',
      surfacePanel: '#162033',
      surfaceCard: '#111827',
      surfaceOverlay: 'rgba(15, 23, 42, 0.96)',
      surfaceElevated: '#1f293b',
      textPrimary: '#f8fafc',
      textSecondary: '#cbd5e1',
      textMuted: '#94a3b8',
      borderSubtle: 'rgba(148, 163, 184, 0.18)',
      borderStrong: 'rgba(148, 163, 184, 0.36)',
      secondaryBg: 'rgba(15, 23, 42, 0.64)',
      secondaryBorder: 'rgba(148, 163, 184, 0.24)',
      secondaryText: '#e2e8f0',
      scrimModal: 'rgba(0, 0, 0, 0.60)',
      shadowFloating: '0 18px 48px rgba(2, 6, 23, 0.42)',
      shadowModal: '0 28px 72px rgba(2, 6, 23, 0.56)',
      statusSuccess: '#4ade80',
      statusSuccessText: '#4ade80',
      statusSuccessBg: 'rgba(74, 222, 128, 0.16)',
      statusWarning: '#fbbf24',
      statusWarningText: '#fbbf24',
      statusWarningBg: 'rgba(251, 191, 36, 0.16)',
      statusDanger: '#f87171',
      statusDangerText: '#f87171',
      statusDangerBg: 'rgba(248, 113, 113, 0.16)',
      statusInfo: '#60a5fa',
      statusInfoText: '#60a5fa',
      statusInfoBg: 'rgba(96, 165, 250, 0.16)',
      statusNeutral: '#cbd5e1',
      statusNeutralBg: 'rgba(203, 213, 225, 0.16)',
      fieldBg: 'rgba(15, 23, 42, 0.72)',
      fieldBorder: 'rgba(148, 163, 184, 0.24)',
      fieldText: '#f8fafc',
      fieldPlaceholder: '#94a3b8',
    };
  }

  return {
    tone: 'light',
    accentBg: accent.bg,
    accentBgHover: accent.bgHover,
    accentText: accent.text,
    accentSoftBg: accent.softBg,
    accentContrastRatio: accent.contrastRatio,
    radius,
    zIndex,
    surfaceAppBg: '#f1f6fb',
    surfacePanel: '#f6f9fc',
    surfaceCard: '#ffffff',
    surfaceOverlay: 'rgba(255, 255, 255, 0.98)',
    surfaceElevated: '#ffffff',
    textPrimary: '#0f172a',
    textSecondary: '#475569',
    textMuted: '#5b6678',
    borderSubtle: 'rgba(226, 232, 240, 0.9)',
    borderStrong: 'rgba(148, 163, 184, 0.34)',
    secondaryBg: '#ffffff',
    secondaryBorder: 'rgba(226, 232, 240, 0.9)',
    secondaryText: '#0f172a',
    scrimModal: 'rgba(15, 23, 42, 0.40)',
    shadowFloating: '0 18px 44px rgba(15, 23, 42, 0.16)',
    shadowModal: '0 28px 72px rgba(15, 23, 42, 0.20)',
    statusSuccess: '#16a34a',
    statusSuccessText: '#166534',
    statusSuccessBg: 'rgba(22, 163, 74, 0.15)',
    statusWarning: '#d97706',
    statusWarningText: '#92400e',
    statusWarningBg: 'rgba(217, 119, 6, 0.15)',
    statusDanger: '#dc2626',
    statusDangerText: '#b91c1c',
    statusDangerBg: 'rgba(220, 38, 38, 0.15)',
    statusInfo: '#2563eb',
    statusInfoText: '#1d4ed8',
    statusInfoBg: 'rgba(37, 99, 235, 0.15)',
    statusNeutral: '#475569',
    statusNeutralBg: 'rgba(71, 85, 105, 0.14)',
    fieldBg: '#ffffff',
    fieldBorder: 'rgba(226, 232, 240, 0.9)',
    fieldText: '#0f172a',
    fieldPlaceholder: '#5b6678',
  };
}
