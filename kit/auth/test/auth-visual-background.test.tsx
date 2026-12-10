import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AuthVisualBackground } from '../src/components/auth-visual-background.js';

const imports = vi.hoisted(() => ({ attempts: 0 }));
vi.mock('three', () => {
  imports.attempts++;
  throw new Error("Cannot find package 'three'");
});

it('keeps sign-in available when the optional Three.js peer is missing', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => {
      root.render(<div><button>Sign in</button><AuthVisualBackground isLogoHovered={false} profile="web" /></div>);
    });
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(imports.attempts).toBe(1);
    expect(container.querySelector('button')?.textContent).toBe('Sign in');
    expect(container.querySelector('canvas')).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
