import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { accountLoginUrl, accountReturnTo } from '../src/auth/account-center-model.js';
import {
  readRuntimeConnectRequest,
  resolveUnauthenticatedSilentConnectRedirect,
  runtimeConnectSearch,
} from '../src/auth/runtime-connect-request.js';
import {
  AccountConnectView,
  isSilentConnectContinuation,
  isTier1AutoAdmitSource,
  shouldSuppressConnectConsentCard,
  type ConnectPrimaryRuntime,
  type ConnectSource,
} from '../src/auth/account-connect.js';
import { initializeWebAccountI18n } from '../src/auth/i18n.js';

const request = { clientId: 'publisher.editor.web', redirectUri: 'https://editor.example/nimi/callback',
  codeChallenge: 'a'.repeat(43), codeChallengeMethod: 'S256' as const, state: 'b'.repeat(43) };

test('official sign-in preserves only the client PKCE request and never a bearer or open redirect', () => {
  const search = '?' + runtimeConnectSearch(request);
  assert.deepEqual(readRuntimeConnectRequest(search), request);
  const url = new URL(accountLoginUrl('/account/connect', search + '&token=never-retain'), 'https://nimi.example');
  const returned = accountReturnTo(url.search);
  assert.equal(returned, '/account/connect' + search);
  assert.equal(returned.includes('never-retain'), false);
  for (const patch of [{ redirectUri: 'https://user:pass@editor.example/cb' }, { redirectUri: 'javascript:alert(1)' },
    { redirectUri: 'https://editor.example/cb#token' }, { codeChallenge: '' }, { state: '' }]) {
    const bad = '?' + runtimeConnectSearch({ ...request, ...patch });
    assert.equal(readRuntimeConnectRequest(bad), null);
    assert.equal(accountReturnTo('?returnTo=' + encodeURIComponent('/account/connect' + bad)), '/account');
  }
});

test('official sign-in accepts canonical private-use callbacks without treating an arbitrary scheme as admitted', () => {
  const local = { ...request, redirectUri: 'ai.nimi.editor.dev:/oauth/callback' };
  assert.deepEqual(readRuntimeConnectRequest('?' + runtimeConnectSearch(local)), local);
  assert.equal(accountReturnTo('?returnTo=' + encodeURIComponent('/account/connect?' + runtimeConnectSearch(local))),
    '/account/connect?' + runtimeConnectSearch(local));
  for (const uri of ['javascript:alert(1)', 'myapp:/callback', 'ai.nimi.editor.dev://host/callback',
    'ai.nimi.editor.dev:/callback#fragment', 'ai.nimi.editor.dev:/callback?next=other']) {
    assert.equal(readRuntimeConnectRequest('?' + runtimeConnectSearch({ ...request, redirectUri: uri })), null);
  }
});

test('prompt=none round-trips only with bounded expectedAccountId and positive sourceRevision', () => {
  const silent = {
    ...request,
    prompt: 'none' as const,
    expectedAccountId: 'acc_123',
    sourceRevision: 5,
  };
  const search = '?' + runtimeConnectSearch(silent);
  assert.deepEqual(readRuntimeConnectRequest(search), silent);
  assert.equal(
    accountReturnTo('?returnTo=' + encodeURIComponent('/account/connect' + search)),
    '/account/connect' + search,
  );
  assert.equal(readRuntimeConnectRequest('?' + runtimeConnectSearch(request) + '&prompt=consent'), null);
  assert.equal(readRuntimeConnectRequest('?' + runtimeConnectSearch(request) + '&expected_account_id=acc_123'), null);
  assert.equal(
    readRuntimeConnectRequest('?' + runtimeConnectSearch(request) + '&prompt=none&expected_account_id=acc_123&source_revision=0'),
    null,
  );
});

test('AccountConnectView suppresses consent card, heading, and Cancel flash during prompt=none loading and auto-submit', async () => {
  await initializeWebAccountI18n();
  const silent = {
    ...request,
    prompt: 'none' as const,
    expectedAccountId: 'acc_123',
    sourceRevision: 5,
  };
  const source: ConnectSource = {
    clientId: request.clientId,
    appId: 'publisher.editor',
    displayName: 'Editor',
    kind: 'web',
    role: 'app',
    origin: 'https://editor.example',
    redirectUri: request.redirectUri,
    sourceRevision: 5,
    appAccess: [],
    capabilityContractRefs: [],
  };

  assert.equal(
    shouldSuppressConnectConsentCard({
      request: silent,
      source: null,
      accountId: 'acc_123',
      loading: true,
      error: null,
    }),
    true,
  );

  const personal = { ...source, appAccess: ['agent.personal'] };
  assert.equal(isSilentConnectContinuation(silent, personal, 'acc_123'), false);
  const blocked = renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(AccountConnectView, {
    accountId: 'acc_123', displayName: 'Alice', request, source: personal,
    loading: false, error: null, busy: false, confirmationAction: 'https://realm.nimi.test/confirm', onSubmit: () => {}, onCancel: () => {},
  })));
  assert.doesNotMatch(blocked, /<form|name="codeChallenge"/);

  const loadingHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountConnectView, {
        accountId: 'acc_123',
        displayName: 'Alice',
        request: silent,
        source: null,
        loading: true,
        error: null,
        busy: false,
        confirmationAction: 'https://realm.nimi.test/confirm',
        onSubmit: () => {},
        onCancel: () => {},
      }),
    ),
  );
  assert.match(loadingHtml, /data-connect-mode="silent"/);
  assert.match(loadingHtml, /animate-spin motion-reduce:animate-none/, 'Silent loading spinner respects prefers-reduced-motion');
  assert.ok(!loadingHtml.includes('ac-page-heading'), 'Silent loading suppresses the interactive consent heading');
  assert.ok(!loadingHtml.includes('Cancel') && !loadingHtml.includes('取消'), 'Silent loading suppresses the Cancel button flash');

  const interactiveLoadingHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountConnectView, {
        accountId: 'acc_123',
        displayName: 'Alice',
        request,
        source: null,
        loading: true,
        error: null,
        busy: false,
        confirmationAction: 'https://realm.nimi.test/confirm',
        onSubmit: () => {},
        onCancel: () => {},
      }),
    ),
  );
  assert.match(interactiveLoadingHtml, /data-connect-mode="interactive"/);
  assert.match(interactiveLoadingHtml, /animate-spin motion-reduce:animate-none/, 'Interactive loading spinner respects prefers-reduced-motion');

  const autoSubmitHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountConnectView, {
        accountId: 'acc_123',
        displayName: 'Alice',
        request: silent,
        source,
        loading: false,
        error: null,
        busy: false,
        confirmationAction: 'https://realm.nimi.test/confirm',
        onSubmit: () => {},
        onCancel: () => {},
      }),
    ),
  );
  assert.match(autoSubmitHtml, /data-connect-mode="silent"/);
  assert.ok(autoSubmitHtml.includes('name="prompt" value="none"'));
  assert.ok(autoSubmitHtml.includes('name="sourceRevision" value="5"'));
  assert.ok(!autoSubmitHtml.includes('Cancel') && !autoSubmitHtml.includes('取消'));

  // Revision drift falls back cleanly to the interactive consent card
  const driftHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountConnectView, {
        accountId: 'acc_123',
        displayName: 'Alice',
        request: silent,
        source: { ...source, sourceRevision: 6 },
        loading: false,
        error: null,
        busy: false,
        confirmationAction: 'https://realm.nimi.test/confirm',
        onSubmit: () => {},
        onCancel: () => {},
      }),
    ),
  );
  assert.match(driftHtml, /data-connect-mode="interactive"/);
  assert.ok(!driftHtml.includes('name="prompt"'));
  assert.ok(driftHtml.includes('name="sourceRevision" value="6"'));
});

test('AccountConnectView displays target PC status, passes expectedBindingId only for interactive Tier-1 apps, and omits it for Tier-2, manager, and prompt=none', async () => {
  await initializeWebAccountI18n();
  const primaryRuntime: ConnectPrimaryRuntime = {
    accountId: 'acc_123',
    serverTime: '2026-12-07T00:00:00.000Z',
    binding: {
      bindingId: '11111111-2222-3333-4444-555555555555',
      runtimeId: 'rt_1',
      publicKey: 'pk_1',
      displayName: 'Living Room Mac Studio',
      validAfter: '2026-12-01T00:00:00.000Z',
      presence: 'recently_online',
    },
  };
  const tier1Source: ConnectSource = {
    clientId: request.clientId,
    appId: 'publisher.editor',
    displayName: 'Editor',
    kind: 'web',
    role: 'app',
    origin: 'https://editor.example',
    redirectUri: request.redirectUri,
    sourceRevision: 5,
    appAccess: ['runtime.consume', 'realm.data', 'app.activity'],
    capabilityContractRefs: ['text.generate'],
  };
  const tier2Source: ConnectSource = {
    ...tier1Source,
    appAccess: ['runtime.consume', 'agent.body.pc'],
  };
  const emptyAccessSource: ConnectSource = {
    ...tier1Source,
    appAccess: [],
  };
  const managerSource: ConnectSource = {
    ...tier1Source,
    role: 'official_manager',
    appAccess: [],
  };

  assert.equal(isTier1AutoAdmitSource(tier1Source), true);
  assert.equal(isTier1AutoAdmitSource(tier2Source), false);
  assert.equal(isTier1AutoAdmitSource(emptyAccessSource), false);
  assert.equal(isTier1AutoAdmitSource(managerSource), false);

  const tier1Html = renderToStaticMarkup(
    createElement(MemoryRouter, {}, createElement(AccountConnectView, {
      accountId: 'acc_123',
      displayName: 'Alice',
      request,
      source: tier1Source,
      primaryRuntime,
      loading: false,
      error: null,
      busy: false,
      confirmationAction: 'https://realm.nimi.test/confirm',
      onSubmit: () => {},
      onCancel: () => {},
    })),
  );
  assert.match(tier1Html, /data-connect-tier="tier1"/);
  assert.match(tier1Html, /data-connect-pc="bound"/);
  assert.ok(tier1Html.includes('Living Room Mac Studio'));
  assert.ok(tier1Html.includes('name="expectedBindingId" value="11111111-2222-3333-4444-555555555555"'));

  const tier2Html = renderToStaticMarkup(
    createElement(MemoryRouter, {}, createElement(AccountConnectView, {
      accountId: 'acc_123',
      displayName: 'Alice',
      request,
      source: tier2Source,
      primaryRuntime,
      loading: false,
      error: null,
      busy: false,
      confirmationAction: 'https://realm.nimi.test/confirm',
      onSubmit: () => {},
      onCancel: () => {},
    })),
  );
  assert.match(tier2Html, /data-connect-tier="tier2"/);
  assert.ok(!tier2Html.includes('expectedBindingId'));

  const emptyAccessHtml = renderToStaticMarkup(
    createElement(MemoryRouter, {}, createElement(AccountConnectView, {
      accountId: 'acc_123',
      displayName: 'Alice',
      request,
      source: emptyAccessSource,
      primaryRuntime,
      loading: false,
      error: null,
      busy: false,
      confirmationAction: 'https://realm.nimi.test/confirm',
      onSubmit: () => {},
      onCancel: () => {},
    })),
  );
  assert.match(emptyAccessHtml, /data-connect-tier="tier2"/);
  assert.ok(!emptyAccessHtml.includes('expectedBindingId'));

  const managerHtml = renderToStaticMarkup(
    createElement(MemoryRouter, {}, createElement(AccountConnectView, {
      accountId: 'acc_123',
      displayName: 'Alice',
      request,
      source: managerSource,
      primaryRuntime,
      loading: false,
      error: null,
      busy: false,
      confirmationAction: 'https://realm.nimi.test/confirm',
      onSubmit: () => {},
      onCancel: () => {},
    })),
  );
  assert.ok(!managerHtml.includes('<form'));
  assert.ok(!managerHtml.includes('expectedBindingId'));

  const silentTier1Html = renderToStaticMarkup(
    createElement(MemoryRouter, {}, createElement(AccountConnectView, {
      accountId: 'acc_123',
      displayName: 'Alice',
      request: { ...request, prompt: 'none', expectedAccountId: 'acc_123', sourceRevision: 5 },
      source: tier1Source,
      primaryRuntime,
      loading: false,
      error: null,
      busy: false,
      confirmationAction: 'https://realm.nimi.test/confirm',
      onSubmit: () => {},
      onCancel: () => {},
    })),
  );
  assert.match(silentTier1Html, /data-connect-mode="silent"/);
  assert.ok(!silentTier1Html.includes('expectedBindingId'));
});

test('unauthenticated prompt=none verifies registered redirectUri before redirecting and fails closed on Open Redirect attempts', async () => {
  const { readFile } = await import('node:fs/promises');
  const silent = {
    ...request,
    prompt: 'none' as const,
    expectedAccountId: 'acc_123',
    sourceRevision: 5,
  };

  const external = {
    clientId: silent.clientId, redirectUri: silent.redirectUri, role: 'app' as const,
    appAccess: [] as string[], kind: 'web' as const, sourceRevision: 5,
  };
  for (const invalid of [
    { ...external, appAccess: ['agent.personal'] },
    { ...external, role: 'official_manager' as const },
    { ...external, sourceRevision: 4 },
  ]) {
    const response = await resolveUnauthenticatedSilentConnectRedirect({
      request: silent, fetchSource: async () => invalid,
    });
    assert.deepEqual(response, { ok: false, reason: 'invalid' });
  }

  // Exact match succeeds and returns login_required to registered redirectUri
  const ok = await resolveUnauthenticatedSilentConnectRedirect({
    request: silent,
    fetchSource: async () => external,
  });
  assert.deepEqual(ok, {
    ok: true,
    redirectUrl: `${silent.redirectUri}?error=login_required&state=${silent.state}`,
  });

  // Open Redirect attempt with attacker redirectUri fails closed
  const mismatchedRedirect = await resolveUnauthenticatedSilentConnectRedirect({
    request: { ...silent, redirectUri: 'https://evil.example/steal' },
    fetchSource: async () => external,
  });
  assert.deepEqual(mismatchedRedirect, { ok: false, reason: 'invalid' });

  // Client ID mismatch fails closed
  const mismatchedClient = await resolveUnauthenticatedSilentConnectRedirect({
    request: silent,
    fetchSource: async () => ({ ...external, clientId: 'other.client.web' }),
  });
  assert.deepEqual(mismatchedClient, { ok: false, reason: 'invalid' });

  // Lookup failure fails closed
  const unavailable = await resolveUnauthenticatedSilentConnectRedirect({
    request: silent,
    fetchSource: async () => { throw new Error('404'); },
  });
  assert.deepEqual(unavailable, { ok: false, reason: 'unavailable' });

  // /account/connect bypasses AccountFrame chrome
  const pageSrc = await readFile(new URL('../src/auth/account-management-page.tsx', import.meta.url), 'utf8');
  const connectBranchStart = pageSrc.indexOf('if (isConnectRoute)');
  const connectBranchEnd = pageSrc.indexOf('<AccountManagerProvider', connectBranchStart);
  assert.ok(connectBranchStart > 0 && connectBranchEnd > connectBranchStart);
  const connectBranch = pageSrc.slice(connectBranchStart, connectBranchEnd);
  assert.doesNotMatch(connectBranch, /<AccountFrame/);
  assert.match(connectBranch, /data-connect-chrome="none"/);
});
