import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';

test('same name, App ID and shell use exact registration times, never display order', async () => {
  const { ambiguousConsumer, registrationLabel } = await import('../src/shell/renderer/features/integrations/integration-consumer-details.js');
  const consumers = ['old', 'new'].map(consumerRef => ({ consumerRef, appId:'same.app',displayName:'Same app',sourceKind:'development' }));
  const snapshot = { targets:[], permissions:[], calls:[], consumers, developmentConsumerShells:{old:'electron' as const,new:'electron' as const} };
  assert.equal(ambiguousConsumer(snapshot,consumers[0]!),true);
  const origins = {
    old:{appId:'same.app',sourceKind:'development',registeredAt:'2026-12-09T05:31:50.176Z'},
    new:{appId:'same.app',sourceKind:'development',registeredAt:'2026-12-16T10:21:22.788Z'},
  };
  const resolved={...snapshot,consumers:[...consumers].reverse(),appRegistrations:origins};
  assert.equal(ambiguousConsumer(resolved,consumers[0]!),false);
  assert.match(registrationLabel(resolved,'new','en'),/same\.app.*788/);
  assert.match(registrationLabel(resolved,'old','zh'),/same\.app.*176/);
  assert.equal(ambiguousConsumer({...resolved,appRegistrations:{...origins,new:origins.old}},consumers[1]!),true);
});

test('same-named permission rows expose their distinct connection references without merging', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { IntegrationPermissionsView } = await import('../src/shell/renderer/features/integrations/integration-permissions-view.js');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n(); await changeLocale('en');
  (globalThis as { React?: typeof React }).React = React;
  const consumer = { consumerRef: 'same-app-source', appId: 'same.app', displayName: 'Same app', sourceKind: 'development' as const };
  const snapshot = {
    targets: ['connection-a', 'connection-b'].map(targetRef => ({ targetRef, displayName: 'Same connection', kind: 'app-provided', available: false, operations: [] })),
    consumers: [consumer],
    permissions: ['connection-a', 'connection-b'].map(targetRef => ({ targetRef, consumerRef: consumer.consumerRef, operations: ['read'] })),
    calls: [],
  } as unknown as React.ComponentProps<typeof IntegrationPermissionsView>['snapshot'];
  const html = renderToStaticMarkup(<IntegrationPermissionsView snapshot={snapshot} all busy={false} onAdd={() => {}} onEdit={() => {}} onRevoke={() => {}} />);
  const dom = new JSDOM(html);
  const rows = [...dom.window.document.querySelectorAll('tbody tr')];
  assert.equal(rows.length, 2);
  rows.forEach((row, index) => {
    const detail = row.querySelector('details');
    assert.ok(detail);
    assert.equal(detail.open, false);
    assert.match(detail.textContent || '', /same-app-source/u);
    assert.ok(detail.textContent?.includes(index === 0 ? 'connection-a' : 'connection-b'));
  });
  dom.window.close();
});

test('same-name development grants distinguish the Web and Electron registrations by their exact references', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { IntegrationPermissionsView } = await import('../src/shell/renderer/features/integrations/integration-permissions-view.js');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n();
  await changeLocale('en');
  (globalThis as { React?: typeof React }).React = React;
  const consumers = ['desktop-ref', 'web-ref', 'unknown-ref'].map(consumerRef => ({
    consumerRef, appId: 'same.app', displayName: 'Same app', sourceKind: 'development',
  }));
  const snapshot = {
    targets: [], consumers, calls: [], developmentConsumerShells: { 'web-ref': 'web', 'desktop-ref': 'electron' },
    permissions: consumers.map(consumer => ({ consumerRef: consumer.consumerRef, targetRef: 'target-ref', operations: ['read'], consumer })),
  } as React.ComponentProps<typeof IntegrationPermissionsView>['snapshot'];
  const html = renderToStaticMarkup(<IntegrationPermissionsView snapshot={snapshot} all busy={false} onAdd={() => {}} onEdit={() => {}} onRevoke={() => {}} />);
  const dom = new JSDOM(html);
  const rows = [...dom.window.document.querySelectorAll('tbody tr')];
  for (const [ref, label] of [['web-ref', 'Web development app'], ['desktop-ref', 'Desktop development app (Electron)'], ['unknown-ref', 'Development app']]) {
    assert.ok(rows.find(row => row.querySelector('details')?.textContent?.includes(ref))?.textContent?.includes(label));
  }
  dom.window.close();
});

