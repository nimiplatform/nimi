import { describe, expect, it } from 'vitest';
import { analyzeIconArtworkPixels } from '@nimiplatform/kit/ui/icon-frame';

function makeRgba(size: number, fill: (x: number, y: number) => number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      const alpha = fill(x, y);
      data[idx] = 24;
      data[idx + 1] = 100;
      data[idx + 2] = 200;
      data[idx + 3] = alpha;
    }
  }
  return data;
}

describe('analyzeIconArtworkPixels', () => {
  it('treats a transparent silhouette as needing a backing tile', () => {
    const rgba = makeRgba(64, (x, y) => {
      const dx = x - 32;
      const dy = y - 32;
      return dx * dx + dy * dy <= 16 * 16 ? 255 : 0;
    });
    expect(analyzeIconArtworkPixels(rgba, 64, 64)).toEqual({
      hasOwnBackground: false,
      scale: 1,
      offsetXPercent: 0,
      offsetYPercent: 0,
    });
  });

  it('detects full-bleed opaque squares without extra scaling', () => {
    const rgba = makeRgba(64, () => 255);
    expect(analyzeIconArtworkPixels(rgba, 64, 64)).toEqual({
      hasOwnBackground: true,
      scale: 1,
      offsetXPercent: 0,
      offsetYPercent: 0,
    });
  });

  it('computes crop scale for padded macOS-style squircles', () => {
    const rgba = makeRgba(64, (x, y) => (x >= 6 && x < 58 && y >= 6 && y < 58 ? 255 : 0));
    const frame = analyzeIconArtworkPixels(rgba, 64, 64);
    expect(frame.hasOwnBackground).toBe(true);
    expect(frame.scale).toBeGreaterThan(1.1);
    expect(frame.scale).toBeLessThanOrEqual(1.45);
    expect(frame.offsetXPercent).toBe(0);
    expect(frame.offsetYPercent).toBe(0);
  });
});
