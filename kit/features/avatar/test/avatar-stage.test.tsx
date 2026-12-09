import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AvatarStage } from '../src/components/avatar-stage.js';
import type { AvatarStageRendererContext } from '../src/types.js';

describe('avatar stage product markup', () => {
  it('does not expose backend taxonomy in default product markup', () => {
    const markup = renderToStaticMarkup(
      <AvatarStage
        snapshot={{
          presentation: {
            backendKind: 'vrm',
            avatarAssetRef: 'desktop-avatar://resource-1/avatar.vrm',
          },
          interaction: {
            phase: 'idle',
            actionCue: 'Here with you',
          },
        }}
        label="Companion"
        imageUrl="https://cdn.nimi.test/avatar.png"
        fallbackLabel="C"
        size="md"
      />,
    );

    expect(markup).not.toMatch(/VRM/u);
    expect(markup).not.toMatch(/Live2D/u);
    expect(markup).toMatch(/Here with you/u);
  });

  it.each(['vrm', 'live2d'] as const)('renders the host-provided %s surface', (backendKind) => {
    const markup = renderToStaticMarkup(
      <AvatarStage
        snapshot={{ presentation: { backendKind, avatarAssetRef: 'local-avatar' }, interaction: { phase: 'idle' } }}
        label="Companion"
        renderers={{ [backendKind]: ({ renderer }: AvatarStageRendererContext) => <canvas data-model={renderer.assetRef} /> }}
      />,
    );
    expect(markup).toContain('<canvas data-model="local-avatar">');
  });

  it('keeps small fallback authorization status readable instead of squeezing the label', () => {
    const markup = renderToStaticMarkup(
      <AvatarStage
        snapshot={{
          presentation: {
            backendKind: 'sprite2d',
            avatarAssetRef: 'desktop-avatar://resource-2/avatar.png',
          },
          interaction: {
            phase: 'idle',
          },
        }}
        label="Companion"
        fallbackLabel="C"
        statusLabel="等待授权"
        size="sm"
      />,
    );

    expect(markup).toMatch(/data-avatar-stage-status-badge="true"/u);
    expect(markup).toMatch(/data-avatar-stage-status-label="true"/u);
    expect(markup).toMatch(/max-w-\[/u);
    expect(markup).toMatch(/whitespace-nowrap/u);
    expect(markup).toMatch(/truncate/u);
    expect(markup).toMatch(/等待授权/u);
  });

  it('shows the unified Idle default label and honors injected label overrides', () => {
    const snapshot = {
      presentation: {
        backendKind: 'sprite2d' as const,
        avatarAssetRef: 'desktop-avatar://resource-3/avatar.png',
      },
      interaction: {
        phase: 'idle' as const,
      },
    };

    const defaultMarkup = renderToStaticMarkup(
      <AvatarStage snapshot={snapshot} label="Companion" fallbackLabel="C" size="sm" />,
    );
    expect(defaultMarkup).toMatch(/>Idle</u);
    expect(defaultMarkup).not.toMatch(/Ready/u);

    const localizedMarkup = renderToStaticMarkup(
      <AvatarStage snapshot={snapshot} label="Companion" fallbackLabel="C" size="sm" labels={{ idle: '待命' }} />,
    );
    expect(localizedMarkup).toMatch(/待命/u);
  });

  it('renders the avatar frame through the kit glass material surface', () => {
    const markup = renderToStaticMarkup(
      <AvatarStage
        snapshot={{
          presentation: {
            backendKind: 'sprite2d',
            avatarAssetRef: 'desktop-avatar://resource-4/avatar.png',
          },
          interaction: {
            phase: 'idle',
          },
        }}
        label="Companion"
        fallbackLabel="C"
        size="md"
      />,
    );

    expect(markup).toContain('data-nimi-material="glass-chrome"');
    expect(markup).not.toMatch(/backdrop-blur-sm/u);
    expect(markup).not.toMatch(/bg-white\/86/u);
  });

  it('derives tone aura and ring colors from admitted status tokens', () => {
    const markup = renderToStaticMarkup(
      <AvatarStage
        snapshot={{
          presentation: {
            backendKind: 'sprite2d',
            avatarAssetRef: 'desktop-avatar://resource-5/avatar.png',
          },
          interaction: {
            phase: 'idle',
            emotion: 'neutral',
          },
        }}
        label="Companion"
        fallbackLabel="C"
        size="md"
      />,
    );

    expect(markup).toContain('var(--nimi-status-success)');
    expect(markup).not.toMatch(/rgba\(52, 211, 153/u);
    expect(markup).not.toMatch(/rgba\(16, 185, 129/u);
  });
});
