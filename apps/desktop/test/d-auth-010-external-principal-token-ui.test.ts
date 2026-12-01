import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';

const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options?: { url?: string }) => {
    window: Record<string, unknown> & { navigator: Navigator; close(): void };
  };
};

import { createNimiRuntimeExternalAgentAccessSurface } from '@nimiplatform/sdk/runtime';
import { createDesktopI18n } from '../src/shell/renderer/i18n/desktop-i18n.js';
import { DesktopRendererBindingProvider } from '../src/shell/renderer/renderer/binding-context.js';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import { ExternalAgentAccessPanel } from '../src/shell/renderer/features/runtime-config/runtime-config-external-agent-access.js';

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://desktop.invalid/',
  });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const assign = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of [
    'window', 'document', 'HTMLElement', 'HTMLButtonElement', 'SVGElement',
    'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle',
  ]) {
    assign(key, dom.window[key as keyof typeof dom.window]);
  }
  assign('navigator', dom.window.navigator);
  assign('IS_REACT_ACT_ENVIRONMENT', true);
  return {
    dom,
    restore() {
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

test('D-AUTH-010: external principal token SDK Runtime surface stays available', () => {
  assert.equal(typeof createNimiRuntimeExternalAgentAccessSurface, 'function');
});

test('D-AUTH-010: ExternalAgentAccessPanel renders read-only diagnostics and token ledger without issuance or revoke controls', async () => {
  const env = installDom();
  const desktopI18n = createDesktopI18n({ initialLocale: 'en', development: false, now: () => 1_700_000_000_000 });
  await desktopI18n.init();

  let issueCalls = 0;
  let revokeCalls = 0;
  const nowMs = Date.parse('2026-12-01T12:00:00.000Z');
  const bindings = {
    clock: {
      now: () => nowMs,
      schedule: () => () => {},
    },
    app: {
      commands: {
        writeClipboardText: async () => {},
      },
    },
    sdk: {
      externalAgent: () => ({
        getExternalAgentGatewayStatus: async () => ({
          enabled: true,
          bindAddress: '127.0.0.1:46380',
          issuer: 'nimi.local',
          actionCount: 2,
          status: 'ready',
          reasonCode: '',
        }),
        listExternalAgentTokens: async () => ({
          tokens: [
            {
              tokenId: 'tok_active_001',
              principalId: 'openclaw.local',
              subjectAccountId: 'user_123',
              mode: 'delegated',
              issuer: 'nimi.local',
              actions: ['agent.read', 'agent.run'],
              scopes: [],
              issuedAt: { seconds: String(Math.floor(Date.parse('2026-12-01T11:00:00.000Z') / 1000)), nanos: 0 },
              expiresAt: { seconds: String(Math.floor(Date.parse('2026-12-01T14:00:00.000Z') / 1000)), nanos: 0 },
              revokedAt: '',
            },
            {
              tokenId: 'tok_revoked_002',
              principalId: 'legacy.worker',
              subjectAccountId: 'service_9',
              mode: 'autonomous',
              issuer: 'nimi.local',
              actions: ['agent.read'],
              scopes: [],
              issuedAt: { seconds: String(Math.floor(Date.parse('2026-11-30T10:00:00.000Z') / 1000)), nanos: 0 },
              expiresAt: { seconds: String(Math.floor(Date.parse('2026-12-02T10:00:00.000Z') / 1000)), nanos: 0 },
              revokedAt: { seconds: String(Math.floor(Date.parse('2026-12-01T08:00:00.000Z') / 1000)), nanos: 0 },
            },
          ],
        }),
        issueExternalAgentToken: async () => {
          issueCalls += 1;
          throw new Error('issueExternalAgentToken must not be called from Desktop UI');
        },
        revokeExternalAgentToken: async () => {
          revokeCalls += 1;
          throw new Error('revokeExternalAgentToken must not be called from Desktop UI');
        },
      }),
    },
  } as unknown as DesktopCanonicalRendererBindings;

  const container = document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        createElement(
          I18nextProvider,
          { i18n: desktopI18n.instance },
          createElement(
            DesktopRendererBindingProvider,
            { bindings },
            createElement(ExternalAgentAccessPanel),
          ),
        ),
      );
    });
    await flushMicrotasks();

    const text = container.textContent ?? '';
    assert.match(text, /Gateway is accepting connections/);
    assert.match(text, /127\.0\.0\.1:46380/);
    assert.match(text, /nimi\.local/);
    assert.match(text, /openclaw\.local/);
    assert.match(text, /legacy\.worker/);

    // No issuance form, no Issue Token trigger, no Revoke buttons or inputs
    assert.equal(container.querySelectorAll('input').length, 0);
    const buttonTexts = Array.from(container.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
    assert.equal(buttonTexts.some((label) => /issue token/i.test(label)), false);
    assert.equal(buttonTexts.some((label) => /^revoke$/i.test(label)), false);
    assert.equal(issueCalls, 0);
    assert.equal(revokeCalls, 0);

    // Expanding a token row reveals read-only ledger metadata
    const expandBtn = Array.from(container.querySelectorAll('button[aria-expanded="false"]'))[0] as HTMLButtonElement | undefined;
    assert.ok(expandBtn, 'expected expandable token row button');
    await act(async () => {
      expandBtn.click();
    });
    await flushMicrotasks();
    assert.match(container.textContent ?? '', /tok_active_001/);
    assert.match(container.textContent ?? '', /agent\.run/);
  } finally {
    await act(async () => {
      root.unmount();
    });
    env.restore();
  }
});

test('D-AUTH-010: ExternalAgentAccessPanel surfaces honest deferred gateway state with empty read-only ledger', async () => {
  const env = installDom();
  const desktopI18n = createDesktopI18n({ initialLocale: 'en', development: false, now: () => 1_700_000_000_000 });
  await desktopI18n.init();

  const bindings = {
    clock: { now: () => Date.parse('2026-12-01T12:00:00.000Z'), schedule: () => () => {} },
    app: { commands: { writeClipboardText: async () => {} } },
    sdk: {
      externalAgent: () => ({
        getExternalAgentGatewayStatus: async () => ({
          enabled: false,
          bindAddress: '',
          issuer: '',
          actionCount: 0,
          status: 'disabled',
          reasonCode: 'EXTERNAL_AGENT_ACTION_REGISTRY_EMPTY',
        }),
        listExternalAgentTokens: async () => ({ tokens: [] }),
      }),
    },
  } as unknown as DesktopCanonicalRendererBindings;

  const container = document.getElementById('root')!;
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        createElement(
          I18nextProvider,
          { i18n: desktopI18n.instance },
          createElement(
            DesktopRendererBindingProvider,
            { bindings },
            createElement(ExternalAgentAccessPanel),
          ),
        ),
      );
    });
    await flushMicrotasks();

    const text = container.textContent ?? '';
    assert.match(text, /External Agent access is unavailable/);
    assert.match(text, /Runtime has no available external-agent actions/);
    assert.match(text, /No tokens issued\./);
    assert.match(text, /Tokens will appear here after Runtime enables the External Agent action plane\./);
    assert.doesNotMatch(text, /Issue a token to let an external agent call the runtime/i);
  } finally {
    await act(async () => {
      root.unmount();
    });
    env.restore();
  }
});
