import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { AvatarStage } from '../src/components/avatar-stage.js';
import type { AvatarBackendKind } from '../src/types.js';

(
  globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  }
).IS_REACT_ACT_ENVIRONMENT = true;

function flush() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
      await flush();
    });
  }
  container?.remove();
  root = null;
  container = null;
});

async function render(node: ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(node);
    await flush();
    await flush();
  });
}

function buildStageSnapshot(backendKind: AvatarBackendKind, assetRef: string) {
  return {
    presentation: {
      backendKind,
      avatarAssetRef: assetRef,
    },
    interaction: {
      phase: 'idle' as const,
    },
  };
}

describe('avatar stage media resilience', () => {
  it('falls back to the letter mark when the poster image fails to load', async () => {
    await render(
      <AvatarStage
        snapshot={buildStageSnapshot('sprite2d', 'desktop-avatar://resource-6/avatar.png')}
        label="Companion"
        fallbackLabel="C"
        imageUrl="https://cdn.nimi.test/broken-avatar.png"
        size="md"
      />,
    );

    const image = container?.querySelector('img');
    expect(image).toBeTruthy();

    await act(async () => {
      image?.dispatchEvent(new Event('error'));
      await flush();
    });

    expect(container?.querySelector('img')).toBeNull();
    expect(container?.textContent).toContain('C');
  });

  it('marks the decorative video as aria-hidden and falls back when it fails', async () => {
    await render(
      <AvatarStage
        snapshot={buildStageSnapshot('video', 'https://cdn.nimi.test/avatar-loop.mp4')}
        label="Companion"
        fallbackLabel="C"
        size="md"
      />,
    );

    const video = container?.querySelector('video');
    expect(video).toBeTruthy();
    expect(video?.getAttribute('aria-hidden')).toBe('true');

    await act(async () => {
      video?.dispatchEvent(new Event('error'));
      await flush();
    });

    expect(container?.querySelector('video')).toBeNull();
    expect(container?.textContent).toContain('C');
  });
});
