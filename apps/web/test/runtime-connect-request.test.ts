import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { accountLoginUrl, accountReturnTo } from '../src/auth/account-center-model.js';
import { readRuntimeConnectRequest, runtimeConnectSearch } from '../src/auth/runtime-connect-request.js';
import {
  AccountConnectView,
  shouldSuppressConnectConsentCard,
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
