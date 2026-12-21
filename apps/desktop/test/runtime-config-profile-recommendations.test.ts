import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';
import { loadNimiAppAIProfileFactoryRows, type NimiAppAIProfileFactoryRow } from '@nimiplatform/sdk/app';
import type { NimiRuntimeFactoryProfileRecommendation } from '@nimiplatform/sdk/runtime';

import { joinFactoryRecommendations, ProfileRecommendationCardView, ProfileRecommendationsPage } from '../src/shell/renderer/features/runtime-config/runtime-config-profile-recommendations.js';
import { DesktopRendererBindingProvider } from '../src/shell/renderer/renderer/binding-context.js';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import { initI18n } from '../src/shell/renderer/i18n/index.js';

(globalThis as { React?: typeof React }).React = React;

test('opening recommendations queries all capabilities without choosing a provider, model or destination', async () => {
  const { cleanup } = installDomGlobals();
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root')!);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requests: unknown[] = [];
  const bindings = {
    sdk: {
      localEnvironmentRpc: () => ({
        async listFactoryProfileRecommendations(input: unknown) {
          requests.push(input);
          return { profiles: [] };
        },
      }),
    },
  } as unknown as DesktopCanonicalRendererBindings;
  try {
    await initI18n();
    await act(async () => {
      root.render(React.createElement(QueryClientProvider, { client },
        React.createElement(DesktopRendererBindingProvider, { bindings },
          React.createElement(ProfileRecommendationsPage, {
            onOpenLoadouts: () => assert.fail('opening recommendations selected a local model'),
            onOpenCloudConnectors: () => assert.fail('opening recommendations selected a cloud service'),
          }))));
    });
    assert.deepEqual(requests, [{ capabilityContract: '' }]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    cleanup();
  }
});

test('factory Profile projection preserves Runtime order and only joins canonical aliases', () => {
  const rows = [
    { alias: 'profile-a', capabilitySet: ['text.generate'] },
    { alias: 'profile-b', capabilitySet: ['image.generate'] },
  ] as unknown as readonly NimiAppAIProfileFactoryRow[];
  const recommendations = [
    { profileAlias: 'profile-b', capabilities: [] },
    { profileAlias: 'unknown-profile', capabilities: [] },
    { profileAlias: 'profile-a', capabilities: [] },
  ] as readonly NimiRuntimeFactoryProfileRecommendation[];

  assert.deepEqual(
    joinFactoryRecommendations(rows, recommendations).map((item) => item.row.alias),
    ['profile-b', 'profile-a'],
  );
});

test('factory recommendations offer the settings entry appropriate to their execution intent', async () => {
  await initI18n();
  const rows = loadNimiAppAIProfileFactoryRows();
  assert.ok(rows.some((row) => row.computePosture === 'cloud-only'));
  assert.ok(rows.some((row) => row.routingPolicy === 'local-first'));
  assert.ok(rows.some((row) => row.routingPolicy === 'hybrid-explicit'));

  for (const row of rows) {
    const markup = renderToStaticMarkup(React.createElement(ProfileRecommendationCardView, {
      card: {
        row,
        recommendation: {
          profileAlias: row.alias,
          capabilities: row.capabilitySet.map((capabilityContract) => ({ capabilityContract, applicability: 'unknown' as const, reasons: ['LOCAL_HOST_PROFILE_UNKNOWN'] })),
        },
      },
      onOpenLoadouts: () => {},
      onOpenCloudConnectors: () => {},
    }));
    assert.equal(markup.includes('data-testid="profile-local-plans:'), row.computePosture !== 'cloud-only');
    assert.equal(markup.includes('data-testid="profile-cloud-setup:'), row.routingPolicy !== 'local-first');
    assert.ok(markup.includes(row.privacyPosture));
    assert.ok(markup.includes(row.computePosture));
    assert.ok(markup.includes(row.routingPolicy));
    assert.ok(markup.includes('LOCAL_HOST_PROFILE_UNKNOWN'));
  }
});
