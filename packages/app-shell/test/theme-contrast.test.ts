import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NIMI_SHELL_ACCENT,
  DEFAULT_NIMI_SHELL_RADIUS,
  DEFAULT_NIMI_SHELL_Z_INDEX,
  buildThemePalette,
  contrastRatio,
  parseCssColor,
  relativeLuminance,
  resolveAccessibleAccent,
  resolveSurfaceTone,
} from '../src/core/theme.js';

describe('theme tokens & WCAG AA >= 4.5:1 contrast guarantees', () => {
  it('parses hex, rgb, rgba, hsl, and named CSS colors', () => {
    expect(parseCssColor('#1476D4')).toEqual({ r: 20, g: 118, b: 212 });
    expect(parseCssColor('#0f0')).toEqual({ r: 0, g: 255, b: 0 });
    expect(parseCssColor('rgb(15, 23, 42)')).toEqual({ r: 15, g: 23, b: 42 });
    expect(parseCssColor('rgba(255, 255, 255, 0.9)')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseCssColor('hsl(210, 100%, 50%)')).toEqual({ r: 0, g: 128, b: 255 });
    expect(parseCssColor('gold')).toEqual({ r: 255, g: 215, b: 0 });
    expect(parseCssColor('not-a-color')).toBeNull();
  });

  it('computes accurate WCAG relative luminance and contrast ratio', () => {
    const black = parseCssColor('#000000')!;
    const white = parseCssColor('#ffffff')!;
    expect(relativeLuminance(black)).toBe(0);
    expect(relativeLuminance(white)).toBe(1);
    expect(contrastRatio(black, white)).toBeCloseTo(21, 5);
  });

  it('guarantees >= 4.5:1 contrast across default, light, dark, and adversarial custom --nimi-shell-accent colors', () => {
    const accents = [
      DEFAULT_NIMI_SHELL_ACCENT,
      '#FFFFFF',
      '#000000',
      '#FFEE00',
      '#00FFFF',
      '#FF8800',
      '#16A34A',
      '#DC2626',
      '#808080',
      '#FFC0CB',
      '#22C55E',
      '#F59E0B',
      '#3B82F6',
      '#A855F7',
      'rgb(120, 140, 160)',
      'hsl(45, 95%, 52%)',
      'coral',
      'invalid-fallback',
    ];

    for (const tone of ['light', 'dark'] as const) {
      for (const accent of accents) {
        const resolved = resolveAccessibleAccent(accent);
        const bgRgb = parseCssColor(resolved.bg)!;
        const textRgb = parseCssColor(resolved.text)!;
        const measured = contrastRatio(textRgb, bgRgb);
        expect(measured, `accent=${accent} tone=${tone} bg=${resolved.bg} text=${resolved.text}`).toBeGreaterThanOrEqual(4.5);
        expect(resolved.contrastRatio).toBeGreaterThanOrEqual(4.5);

        const palette = buildThemePalette({ tone, accent });
        expect(palette.accentContrastRatio).toBeGreaterThanOrEqual(4.5);
        // Also verify body primary text on card surface achieves strong WCAG AA contrast
        const cardRgb = parseCssColor(palette.surfaceCard)!;
        const primaryTextRgb = parseCssColor(palette.textPrimary)!;
        expect(contrastRatio(primaryTextRgb, cardRgb)).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it('resolves --nimi-shell-tone priority: cssVar -> attr -> bootstrap -> system', () => {
    expect(resolveSurfaceTone({ cssVarTone: 'dark', attrTone: 'light', bootstrapTone: 'light' })).toBe('dark');
    expect(resolveSurfaceTone({ cssVarTone: '', attrTone: 'dark', bootstrapTone: 'light' })).toBe('dark');
    expect(resolveSurfaceTone({ cssVarTone: '', attrTone: null, bootstrapTone: 'dark' })).toBe('dark');
    expect(resolveSurfaceTone({ cssVarTone: 'auto', attrTone: 'dark', bootstrapTone: 'dark' })).toBe('light');
  });

  it('sanitizes radius and z-index host CSS properties with safe defaults', () => {
    const valid = buildThemePalette({ tone: 'light', radius: '16px', zIndex: '999999' });
    expect(valid.radius).toBe('16px');
    expect(valid.zIndex).toBe('999999');

    const unsafe = buildThemePalette({
      tone: 'dark',
      radius: '12px; background: red',
      zIndex: 'not-an-int',
    });
    expect(unsafe.radius).toBe(DEFAULT_NIMI_SHELL_RADIUS);
    expect(unsafe.zIndex).toBe(DEFAULT_NIMI_SHELL_Z_INDEX);
  });
});
