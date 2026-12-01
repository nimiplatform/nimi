import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteSourceAccessState, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import {
  appAccessBadgeForCard,
  matchesPublishedSource,
  projectAppAccess,
  readWorkspaceApp,
  type AdmittedSource,
} from '../src/auth/account-app-access.js';

const baseApp = {
  app_id: 'nimi.shijing',
  web: {
    url: 'https://shijing.nimi.xyz/',
    version: '0.3.0',
    client_id: 'nimi.shijing.web',
  },
};

const baseSource: AdmittedSource = {
  clientId: 'nimi.shijing.web',
  appId: 'nimi.shijing',
  displayName: '时镜',
  kind: 'web',
  role: 'app',
  origin: 'https://shijing.nimi.xyz',
  redirectUri: 'https://shijing.nimi.xyz/',
  sourceRevision: 4,
  appAccess: [],
  capabilityContractRefs: ['text.generate'],
};

function makeAccess(
  sources: GetRemoteAccessStateResponse['sources'],
  bindingId = 'binding-1',
): GetRemoteAccessStateResponse {
  return {
    enabled: true,
    bindingId,
    connectionState: 3,
    connectedPeers: 1,
    reasonCode: '',
    connections: [],
    sources,
  };
}

function makeSourceRow(
  overrides: Partial<GetRemoteAccessStateResponse['sources'][number]> = {},
): GetRemoteAccessStateResponse['sources'][number] {
  return {
    clientId: 'nimi.shijing.web',
    appId: 'nimi.shijing',
    displayName: '时镜',
    origin: 'https://shijing.nimi.xyz',
    sourceRevision: '4',
    officialManager: false,
    appAccess: [],
    capabilityContractRefs: ['text.generate'],
    state: RemoteSourceAccessState.ALLOWED,
    pendingRequestId: '',
    ...overrides,
  };
}

test('matchesPublishedSource requires matching clientId, appId, web app role, origin, redirectUri, and positive sourceRevision', () => {
  assert.equal(matchesPublishedSource(baseApp, baseSource), true);
  assert.equal(matchesPublishedSource({ ...baseApp, web: null }, baseSource), false);
  assert.equal(matchesPublishedSource(baseApp, { ...baseSource, role: 'official_manager' }), false);
  assert.equal(matchesPublishedSource(baseApp, { ...baseSource, kind: 'android' as 'web' }), false);
  assert.equal(matchesPublishedSource(baseApp, { ...baseSource, origin: 'https://other.nimi.xyz' }), false);
  assert.equal(matchesPublishedSource(baseApp, { ...baseSource, sourceRevision: 0 }), false);
});

test('projectAppAccess covers all 9 Option A access states including sourceRevision drift and pending expiry', () => {
  const now = Date.parse('2026-12-01T12:00:00.000Z');

  // 1. no-web
  assert.deepEqual(
    projectAppAccess({ app_id: 'nimi.pc', web: null }, 'binding-1', 'recently_online', makeAccess([]), baseSource, now),
    { status: 'no-web' },
  );

  // 2. unbound
  assert.deepEqual(
    projectAppAccess(baseApp, null, 'unknown', null, baseSource, now),
    { status: 'unbound' },
  );

  // 3. offline
  assert.deepEqual(
    projectAppAccess(baseApp, 'binding-1', 'offline', null, baseSource, now),
    { status: 'offline' },
  );

  // 4. unknown (no live access snapshot or binding mismatch or missing client_id)
  assert.deepEqual(
    projectAppAccess(baseApp, 'binding-1', 'recently_online', null, baseSource, now),
    { status: 'unknown' },
  );
  assert.deepEqual(
    projectAppAccess(baseApp, 'binding-1', 'recently_online', makeAccess([], 'other-binding'), baseSource, now),
    { status: 'unknown' },
  );
  assert.deepEqual(
    projectAppAccess({ app_id: 'nimi.shijing', web: { url: 'https://shijing.nimi.xyz/', version: '0.3.0' } }, 'binding-1', 'recently_online', makeAccess([]), baseSource, now),
    { status: 'unknown' },
  );

  // 5. new (source absent in PC access state)
  assert.deepEqual(
    projectAppAccess(baseApp, 'binding-1', 'recently_online', makeAccess([]), baseSource, now),
    { status: 'new' },
  );

  // 6. allowed
  assert.deepEqual(
    projectAppAccess(baseApp, 'binding-1', 'recently_online', makeAccess([makeSourceRow()]), baseSource, now),
    { status: 'allowed' },
  );

  // 7. updated (sourceRevision drift or explicit CHANGED state)
  assert.deepEqual(
    projectAppAccess(
      baseApp,
      'binding-1',
      'recently_online',
      makeAccess([makeSourceRow({ sourceRevision: '3' })]),
      baseSource,
      now,
    ),
    { status: 'updated' },
  );
  assert.deepEqual(
    projectAppAccess(
      baseApp,
      'binding-1',
      'recently_online',
      makeAccess([makeSourceRow({ state: RemoteSourceAccessState.CHANGED })]),
      baseSource,
      now,
    ),
    { status: 'updated' },
  );

  // 8. paused
  assert.deepEqual(
    projectAppAccess(
      baseApp,
      'binding-1',
      'recently_online',
      makeAccess([makeSourceRow({ state: RemoteSourceAccessState.PAUSED })]),
      baseSource,
      now,
    ),
    { status: 'paused' },
  );

  // 9. pending (future expiry vs expired fallback to new)
  const futureSeconds = Math.floor((now + 120_000) / 1000);
  const pendingResult = projectAppAccess(
    baseApp,
    'binding-1',
    'recently_online',
    makeAccess([
      makeSourceRow({
        state: RemoteSourceAccessState.PENDING,
        pendingRequestId: 'req-123',
        pendingExpiresAt: { seconds: String(futureSeconds), nanos: 0 },
      }),
    ]),
    baseSource,
    now,
  );
  assert.equal(pendingResult.status, 'pending');
  assert.equal(pendingResult.expiresAt, futureSeconds * 1000);

  const pastSeconds = Math.floor((now - 10_000) / 1000);
  assert.deepEqual(
    projectAppAccess(
      baseApp,
      'binding-1',
      'recently_online',
      makeAccess([
        makeSourceRow({
          state: RemoteSourceAccessState.PENDING,
          pendingRequestId: 'req-expired',
          pendingExpiresAt: { seconds: String(pastSeconds), nanos: 0 },
        }),
      ]),
      baseSource,
      now,
    ),
    { status: 'new' },
  );
});

test('appAccessBadgeForCard provides localized Option A badges for every status', () => {
  assert.equal(appAccessBadgeForCard('allowed', 'zh').label, '已获准接入');
  assert.equal(appAccessBadgeForCard('allowed', 'en').label, 'Access approved');
  assert.equal(appAccessBadgeForCard('pending', 'zh').label, '请在电脑端确认');
  assert.equal(appAccessBadgeForCard('paused', 'en').label, 'Access paused');
  assert.equal(appAccessBadgeForCard('no-web', 'zh').label, '仅桌面版');
});

test('readWorkspaceApp rejects blocked entries and parses valid legacy products', () => {
  assert.equal(readWorkspaceApp({ slug: 'x', blocked: true }), null);
  const parsed = readWorkspaceApp({
    app_id: 'nimi.shijing',
    slug: 'shijing',
    display_name: '时镜',
    summary: { zh: '历史对话', en: 'History mirror' },
    blocked: false,
    pc_targets: ['macos-aarch64'],
    web: { url: 'https://shijing.nimi.xyz/', version: '0.3.0', client_id: 'nimi.shijing.web' },
  });
  assert.ok(parsed);
  assert.equal(parsed.app_id, 'nimi.shijing');
  assert.equal(parsed.web?.client_id, 'nimi.shijing.web');
});
