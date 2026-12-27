import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { buildHomeProfileDraft, profileDraftPatch } from '@nimiplatform/home-shell-ui';
import {
  accountHandle,
  accountLoginUrl,
  accountReturnTo,
  admittedDestination,
  buildAppLaunchUrl,
  evaluateHandleDraft,
  normalizeHandleInput,
  postLoginAccountPath,
  resolveWebAuthHeadingKey,
} from '../src/auth/account-center-model.js';
import { friendRequestFailure, loadAccountPeople } from '../src/auth/account-friends.js';
import { createNimiError } from '@nimiplatform/sdk/types';
import { accountReadProblem } from '../src/auth/account-center-copy.js';
import {
  AccountOverviewView,
  hostedWebAppsFromProducts,
  loadHostedWebApps,
} from '../src/auth/account-overview.js';
import { readProductSummary } from '../src/shared/storefront.js';
import { AccountAvatar, AccountFrame } from '../src/auth/account-center-layout.js';
import { AccountDownloadView } from '../src/auth/account-download.js';
import { AccountRuntimeView } from '../src/auth/account-runtime.js';
import { deriveLivePhase, primaryPcStatus } from '../src/auth/primary-pc-status.js';
import { AccountRuntimeManagerView } from '../src/auth/account-runtime-manager.js';
import { authorizeRuntimeClientOwnerInline } from '../src/auth/account-manager-session.js';
import {
  ACCESS_POLL_IDLE_INTERVAL_MS,
  ACCESS_POLL_PENDING_INTERVAL_MS,
  MAX_CONCURRENT_VERIFICATIONS,
  resolveAccessPollIntervalMs,
  resolveEarliestPendingExpiry,
  runVerifiedPublishedSourcesRefresh,
  SOURCE_VERIFICATION_TTL_MS,
  type VerifiedSourceCache,
  type VerifiedSourcesEvidence,
} from '../src/auth/account-apps.js';
import {
  appAccessBadgeForCard,
  projectAppAccess,
  type AdmittedSource,
} from '../src/auth/account-app-access.js';
import { RemoteSourceAccessState, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import { initializeWebAccountI18n } from '../src/auth/i18n.js';
import {
  detectVisitorPlatform,
  macosInstaller,
  windowsInstaller,
} from '../src/shared/download-assets.js';

test('sign-in returns to an admitted account page and preserves the selected request list', () => {
  const link = accountLoginUrl('/account/friends', '?view=received');
  assert.equal(
    accountReturnTo(new URL(link, 'https://nimi.test').search),
    '/account/friends?view=received',
  );
  assert.equal(accountReturnTo('?returnTo=%2Faccount%2Fprivacy'), '/account/privacy');
  for (const target of [
    'https://evil.test/account',
    '//evil.test/account',
    '/account/../login',
    '/account/not-real',
    'javascript:alert(1)',
  ]) {
    assert.equal(accountReturnTo(`?returnTo=${encodeURIComponent(target)}`), '/account');
  }
  assert.equal(
    accountReturnTo(
      `?returnTo=${encodeURIComponent('/account/friends?view=sent&token=do-not-propagate')}`,
    ),
    '/account/friends?view=sent',
  );
  assert.equal(accountReturnTo('?next=https%3A%2F%2Frealm.test%2Fauthorize'), '/account');
  assert.equal(accountLoginUrl('/account', '?lang=zh'), '/login?returnTo=%2Faccount&lang=zh');
  assert.equal(
    accountReturnTo(new URL(accountLoginUrl('/account', '?lang=zh'), 'https://nimi.test').search),
    '/account',
  );
  assert.equal(resolveWebAuthHeadingKey('/login', ''), 'Auth.signInTitle');
  assert.equal(resolveWebAuthHeadingKey('/register', ''), 'Auth.signUpTitle');
  assert.equal(
    resolveWebAuthHeadingKey('/login', `?returnTo=${encodeURIComponent('/account/runtime?intent=6b05fd00-4c98-40dd-9c0c-2ca0d9d60ab7')}`),
    'Auth.runtimeSignInTitle',
  );
  assert.equal(
    resolveWebAuthHeadingKey('/login', '?oauth_next=https%3A%2F%2Frealm.nimi.ai%2Fapi%2Fauth%2Foauth%2Fauthorize%3Fstate%3Dabc'),
    'Auth.oauthSignInTitle',
  );
});

test('manager callback survives ordinary login only with the exact bounded code and state', () => {
  const callback = `?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`;
  const login = accountLoginUrl('/account/runtime', callback);
  assert.equal(accountReturnTo(new URL(login, 'https://nimi.test').search), '/account/runtime' + callback);
  assert.equal(accountReturnTo(`?returnTo=${encodeURIComponent('/account/runtime' + callback + '&token=unsafe')}`), '/account/runtime');
  assert.equal(accountReturnTo(`?returnTo=${encodeURIComponent('/account/runtime?code=invalid&state=invalid')}`), '/account/runtime');
});

test('profile editing sends only changed fields and explicitly clears optional information', () => {
  const original = buildHomeProfileDraft({
    displayName: 'Alice',
    bio: '  Authored spacing  ',
    city: 'Shanghai',
    countryCode: 'CN',
    gender: 'FEMALE',
    languages: ['fr'],
    tags: ['Music'],
    avatarUrl: 'https://example.test/photo.png',
    avatarResourceId: 'profile-photo',
  });
  assert.deepEqual(
    profileDraftPatch(original, {
      ...original,
      displayName: 'Alice',
      bio: original.bio,
      city: 'Shanghai',
      countryCode: 'CN',
    }),
    {},
  );
  assert.deepEqual(
    profileDraftPatch(original, {
      ...original,
      displayName: ' Alice New ',
      bio: '',
      city: 'Shanghai',
      countryCode: 'CN',
    }),
    { displayName: 'Alice New', bio: null },
  );
  assert.deepEqual(
    profileDraftPatch(original, { ...original, gender: '', languages: [], tags: [] }),
    { gender: null, languages: [], tags: [] },
  );
  assert.deepEqual(
    profileDraftPatch(original, { ...original, avatarResourceId: null, avatarUrl: null }),
    { avatarResourceId: null, avatarUrl: null },
  );
  assert.equal(accountHandle('@alice'), 'alice');
  assert.equal(accountHandle('alice'), 'alice');
});

test('username draft normalization strips leading @, lowercases when required, and evaluates rules', () => {
  assert.deepEqual(normalizeHandleInput('@Halliday_01'), {
    value: 'halliday_01',
    strippedAt: true,
    lowercased: true,
  });
  assert.deepEqual(normalizeHandleInput('@@alice'), {
    value: 'alice',
    strippedAt: true,
    lowercased: false,
  });
  assert.deepEqual(normalizeHandleInput('Halliday', true), {
    value: 'Halliday',
    strippedAt: false,
    lowercased: false,
  });

  const rule = { handle: '@halliday', minLength: 4, maxLength: 16, pattern: '^[a-z0-9_]+$' };
  assert.deepEqual(evaluateHandleDraft('', rule), {
    touched: false,
    lengthOk: false,
    patternOk: false,
    differentOk: false,
    formatValid: false,
  });
  assert.deepEqual(evaluateHandleDraft('halliday', rule), {
    touched: true,
    lengthOk: true,
    patternOk: true,
    differentOk: false,
    formatValid: false,
  });
  assert.deepEqual(evaluateHandleDraft('hi!', rule), {
    touched: true,
    lengthOk: false,
    patternOk: false,
    differentOk: true,
    formatValid: false,
  });
  assert.deepEqual(evaluateHandleDraft('new_halliday', rule), {
    touched: true,
    lengthOk: true,
    patternOk: true,
    differentOk: true,
    formatValid: true,
  });
});

test('primary Runtime sign-in keeps only a well-formed intent in the account destination', () => {
  const id = '6b05fd00-4c98-40dd-9c0c-2ca0d9d60ab7';
  const link = accountLoginUrl('/account/runtime', `?intent=${id}&token=never-forward`);
  assert.equal(accountReturnTo(new URL(link, 'https://nimi.test').search), `/account/runtime?intent=${id}`);
  assert.equal(accountReturnTo(`?returnTo=${encodeURIComponent('/account/runtime?intent=invalid')}`), '/account/runtime');
});

test('request pages retain exact relationship identities and read only the requested direction', async () => {
  const calls: unknown[] = [];
  const realm = {
    generated: {
      getMyPendingFriendRequests: async (request: unknown) => {
        calls.push(request);
        return {
          items: [
            {
              userId: 'peer',
              displayName: 'Peer',
              handle: '@peer',
              avatarUrl: null,
              isDeleted: false,
              relationshipId: 'request-specific-id',
              requestMessage: 'Hello',
              requestedAt: '2026-10-31T00:00:00Z',
            },
          ],
          nextCursor: 'next-boundary',
          total: 29,
        };
      },
      getUser: () => assert.fail('A request list must not require a full profile read'),
    },
  };
  for (const direction of ['received', 'sent'] as const) {
    const page = await loadAccountPeople(realm as never, direction, 'start-boundary');
    assert.equal(page.items[0]?.id, 'peer');
    assert.equal(page.items[0]?.relationshipId, 'request-specific-id');
    assert.equal(page.total, 29);
    assert.equal(page.nextCursor, 'next-boundary');
  }
  assert.deepEqual(
    calls,
    ['received', 'sent'].map((direction) => ({
      path: {},
      query: { cursor: 'start-boundary', direction, limit: 20 },
    })),
  );
});

test('a failed people list remains a read error instead of a false empty list', async () => {
  const error = new Error('Realm unavailable');
  const realm = {
    generated: {
      getMyPendingFriendRequests: async () => {
        throw error;
      },
    },
  };
  await assert.rejects(loadAccountPeople(realm as never, 'received'), (value) => value === error);
});

test('account reads explain a rate limit without exposing server exception text or asking for login', () => {
  const failure = createNimiError({
    source: 'realm',
    reasonCode: 'REALM_REQUEST_FAILED',
    message: 'ThrottlerException: Too Many Requests',
    details: { status: 429 },
  });
  assert.equal(
    accountReadProblem(failure, (key) => key),
    'tooManyRequests',
  );
});

test('a rejected request can be corrected while an uncertain submission requires checking its result', () => {
  const failure = (status: number) =>
    createNimiError({
      source: 'realm',
      reasonCode: 'REALM_REQUEST_FAILED',
      message: 'Request failed',
      details: { status },
    });
  assert.deepEqual(friendRequestFailure(failure(404)), { uncertain: false, copy: 'userNotFound' });
  assert.deepEqual(friendRequestFailure(failure(403)), { uncertain: false, copy: 'requestDenied' });
  assert.equal(friendRequestFailure(failure(500)).uncertain, true);
  assert.equal(friendRequestFailure(failure(200)).uncertain, true);
  assert.equal(friendRequestFailure(failure(408)).uncertain, true);
  assert.equal(friendRequestFailure(new Error('connection lost')).uncertain, true);
});

test('visitor platform detection classifies desktop, mobile, and linux user agents', () => {
  assert.equal(detectVisitorPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), null);
  assert.equal(detectVisitorPlatform('Macintosh', { architecture: 'arm', bitness: '64' }), 'macos');
  assert.equal(detectVisitorPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), null);
  assert.equal(detectVisitorPlatform('Windows', { architecture: 'x86', bitness: '64' }), 'windows');
  assert.equal(detectVisitorPlatform('Windows', { architecture: 'arm', bitness: '64' }), null);
  assert.equal(detectVisitorPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'mobile');
  assert.equal(detectVisitorPlatform('Mozilla/5.0 (Linux; Android 15; Pixel 9)'), 'mobile');
  assert.equal(detectVisitorPlatform('Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
  assert.equal(detectVisitorPlatform(''), null);
});

test('hosted web app parser keeps only unblocked v2 storefront cards with verified slug-matched Web URLs', () => {
  const hash = 'a'.repeat(64);
  const baseCard = {
    app_id: 'nimi.zhiyu',
    slug: 'zhiyu',
    publisher_id: 'nimi',
    display_name: '织羽',
    names: { zh: '织羽', en: 'Zhiyu' },
    taglines: {},
    summaries: { zh: '日常陪伴应用', en: 'Companion chat app' },
    default_locale: 'zh',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['hosted-web'],
    bundled_target: null,
    pc_targets: [],
    pc_target_releases: {},
    displayed_version: null,
    web: { url: 'https://zhiyu.nimi.xyz/', version: '0.4.0' },
    capabilities: [],
    primary_genre: 'companions-worlds',
    secondary_genres: [],
    tag_ids: [],
    accent_color: '#1476d4',
    surface_tone: 'light',
    active_revision: 1,
    updated_at: null,
    blocked: false,
    media: {
      icon: {
        alt: { zh: '织羽' },
        default: { url: `https://media.nimi.ai/nimi.zhiyu/${hash}.png`, width: 256, height: 256, media_type: 'image/png' },
      },
      capsule_wide: {
        alt: { zh: '织羽' },
        default: { url: `https://media.nimi.ai/nimi.zhiyu/${hash}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
      },
      hero_banner: {
        alt: { zh: '织羽' },
        default: { url: `https://media.nimi.ai/nimi.zhiyu/${hash}.webp`, width: 1920, height: 620, media_type: 'image/webp' },
      },
    },
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/nimi',
    safety_summary: null,
  };
  const parsed = hostedWebAppsFromProducts([
    baseCard,
    { ...baseCard, slug: 'blocked-app', app_id: 'nimi.blocked', blocked: true, web: { url: 'https://blocked-app.nimi.xyz/', version: '1.0.0' } },
    { ...baseCard, slug: 'desktop-only', app_id: 'nimi.desktop', web: null },
    { ...baseCard, slug: 'spoofed', app_id: 'nimi.spoofed', web: { url: 'https://evil.example/', version: '1.0.0' } },
    // Legacy v1 shape must be rejected.
    {
      slug: 'legacy-v1',
      display_name: 'Legacy',
      summary: { zh: '旧格式', en: 'Legacy' },
      blocked: false,
      web: { url: 'https://legacy-v1.nimi.xyz/', version: '0.1.0' },
    },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.slug, 'zhiyu');
  assert.equal(parsed[0]?.displayName, '织羽');
  assert.deepEqual(parsed[0]?.summary, { zh: '日常陪伴应用', en: 'Companion chat app' });
  assert.equal(parsed[0]?.iconUrl, `https://media.nimi.ai/nimi.zhiyu/${hash}.png`);
  assert.deepEqual(parsed[0]?.web, { url: 'https://zhiyu.nimi.xyz/', version: '0.4.0' });
});

test('the launchpad loads hosted-web apps via v2 list(carrier=hosted-web) + home(), localizes genres/tags, and tolerates home() failure', async (t) => {
  const revision = 'a'.repeat(64);
  const genre = { id: 'ai-games', slug: 'ai-games', label: { en: 'Games', zh: '游戏' }, description: { en: 'Play', zh: '游玩' }, icon_token: 'gamepad', display_order: 1 };
  const tag = { id: 'adventure', label: { en: 'Adventure', zh: '冒险' }, group: 'experience' };
  const hash = 'b'.repeat(64);
  const card = {
    app_id: 'studio.garden', slug: 'garden', publisher_id: 'studio', display_name: 'Garden', names: { en: 'Garden', zh: '花园' },
    taglines: {}, summaries: { en: 'Visit a garden', zh: '游览花园' }, default_locale: 'en', origin: 'community', upstream: null,
    distribution_modes: ['hosted-web'], bundled_target: null, pc_targets: [], pc_target_releases: {}, displayed_version: null,
    web: { url: 'https://garden.nimi.xyz/', version: '1.1.0' }, capabilities: [], primary_genre: 'ai-games', secondary_genres: [],
    tag_ids: ['adventure'], accent_color: '#1476d4', surface_tone: 'light', active_revision: 1, updated_at: null,
    blocked: false,
    media: {
      icon: { alt: { en: 'Garden' }, default: { url: `https://media.nimi.ai/studio.garden/${hash}.png`, width: 512, height: 512, media_type: 'image/png' } },
      capsule_wide: { alt: { en: 'Garden' }, default: { url: `https://media.nimi.ai/studio.garden/${hash}.webp`, width: 1280, height: 720, media_type: 'image/webp' } },
    },
    license: 'MIT', repository: 'https://github.com/studio/garden', safety_summary: null,
  };
  const cursor = 'R2F0ZV9BRDU6MTIz-AB_9';
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    if (url === '/.well-known/nimi-apps/home') {
      return Response.json({ schema_version: 2, revision, taxonomy: { genres: [genre], tags: [tag] }, hero_spotlight: [], shelves: [] });
    }
    assert.equal(url, '/.well-known/nimi-apps?carrier=hosted-web&limit=6');
    return Response.json({ schema_version: 2, revision, products: [card], next: cursor });
  });
  const [app, ...rest] = await loadHostedWebApps(new AbortController().signal);
  assert.equal(rest.length, 0);
  assert.equal(app?.names?.zh, '花园');
  assert.equal(app?.genre?.label.en, 'Games');
  assert.equal(app?.category, 'ai-games');
  assert.deepEqual(app?.tags, { en: ['Adventure'], zh: ['冒险'] });
  assert.equal(app?.web.url, 'https://garden.nimi.xyz/');
  assert.deepEqual(
    urls.sort(),
    [
      '/.well-known/nimi-apps/home',
      '/.well-known/nimi-apps?carrier=hosted-web&limit=6',
    ],
  );

  // Temporary /home failure leaves valid launch URLs usable without taxonomy labels.
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/.well-known/nimi-apps/home') return new Response('unavailable', { status: 503 });
    return Response.json({ schema_version: 2, revision, products: [card], next: null });
  });
  const fallbackApps = await loadHostedWebApps(new AbortController().signal);
  assert.equal(fallbackApps.length, 1);
  assert.equal(fallbackApps[0]?.web.url, 'https://garden.nimi.xyz/');
  assert.equal(fallbackApps[0]?.genre, undefined);
});

test('unbound account overview guides new desktop users with honest Beta disclosures and next steps', () => {
  const user = {
    id: 'u-1',
    displayName: 'Halliday',
    handle: '@halliday',
    isTwoFactorEnabled: false,
  };

  for (const locale of ['zh', 'en'] as const) {
    const macHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        {},
        createElement(AccountOverviewView, {
          user,
          runtimeStatus: { kind: 'unbound' },
          platform: 'macos',
          locale,
        }),
      ),
    );
    assert.match(macHtml, /data-overview-mode="onboarding"/);
    assert.ok(macosInstaller ? macHtml.includes(`href="${macosInstaller.url}"`) : !macHtml.includes('/releases/download/'));
    assert.ok(macHtml.includes('href="/account/runtime"'));
    assert.ok(macHtml.includes('href="/account/security"'));
    assert.ok(macHtml.includes('href="/account/friends"'));
    assert.ok(macHtml.includes(`href="/account/apps?lang=${locale}"`));
    assert.ok(macHtml.includes(`href="/account/explore?lang=${locale}"`));
    assert.ok(!macHtml.includes('ONBOARDING_FEATURED_APPS') && !macHtml.includes('ac-stage-play-btn'), 'Unbound overview stays single-screen without hardcoded landing showcase clones');
    assert.ok(!macHtml.includes('两步验证 · 未开启') && !macHtml.includes('Two-step verification · Not enabled'), 'New unbound users are not nagged with an admin-style 2FA warning badge');

    const winHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        {},
        createElement(AccountOverviewView, {
          user,
          runtimeStatus: { kind: 'unbound' },
          platform: 'windows',
          locale,
        }),
      ),
    );
    const warningIdx = winHtml.indexOf('SmartScreen');
    if (windowsInstaller) {
      const exeIdx = winHtml.indexOf(`href="${windowsInstaller.url}"`);
      assert.ok(warningIdx > 0 && exeIdx > warningIdx, 'Windows Authenticode/SmartScreen notice must precede direct .exe CTA');
    } else {
      assert.ok(!winHtml.includes('/releases/download/'));
    }

    const enrichedHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        {},
        createElement(AccountOverviewView, {
          user: { ...user, isTwoFactorEnabled: true },
          runtimeStatus: { kind: 'unbound' },
          pendingReceivedCount: 3,
          platform: 'macos',
          locale,
        }),
      ),
    );
    assert.ok(enrichedHtml.includes('href="/account/friends?view=received"'), 'Pending friend requests remain surfaced in onboarding footer');
    assert.ok(enrichedHtml.includes('ac-quiet-footer-pill'), 'Enabled 2FA renders as a calm positive indicator');

    const mobileHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        {},
        createElement(AccountOverviewView, {
          user,
          runtimeStatus: { kind: 'unbound' },
          platform: 'mobile',
          locale,
        }),
      ),
    );
    assert.ok(!mobileHtml.includes('/releases/download/'));
    assert.match(mobileHtml, /复制电脑端下载链接|Copy desktop download link/u);
  }
});

test('bound account overview keeps launches, app details, discovery and account links distinct', () => {
  const user = {
    id: 'u-1',
    displayName: 'Halliday',
    handle: '@halliday',
    isTwoFactorEnabled: true,
  };
  const html = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountOverviewView, {
        user,
        runtimeStatus: {
          kind: 'bound',
          binding: {
            bindingId: 'b-1',
            displayName: 'Halliday MacBook Pro',
            validAfter: '2026-11-24T04:00:00.000Z',
          },
        },
        hostedWebApps: [
          {
            appId: 'nimi.zhiyu',
            slug: 'zhiyu',
            displayName: '织羽',
            summary: { zh: '跨软件接续的伙伴应用', en: 'Companion app across screens' },
            iconUrl: null,
            web: { url: 'https://zhiyu.nimi.xyz/', version: '0.4.0' },
          },
        ],
        pendingReceivedCount: 2,
        platform: 'macos',
        locale: 'zh',
      }),
    ),
  );
  assert.match(html, /data-overview-mode="bound"/);
  assert.ok(!html.includes('Halliday MacBook Pro'), 'The top bar owns the PC status');
  assert.ok(html.includes('href="/account/download?lang=zh"'));
  assert.ok(html.includes('href="/account/profile?lang=zh"'));
  assert.ok(html.includes('href="https://zhiyu.nimi.xyz/?nimi_launch=1&amp;lang=zh"'));
  assert.ok(html.includes('href="/account/apps/zhiyu?lang=zh"'));
  assert.ok(html.includes('href="/account/explore?lang=zh"'));
  assert.ok(!html.includes('href="/account/friends?view=received"'), 'Pending requests are in the global account menu');
  assert.ok(!html.includes('v0.4.0'), 'Launchpad app tiles omit semver clutter on the main face');
});

test('Home only links published matching app ideas, and routes both launch targets to details when paused', () => {
  const app = {
    appId: 'io.github.nimiplatform.chatbox',
    slug: 'chatbox',
    displayName: 'Chatbox',
    summary: { zh: '文档对话', en: 'Chat over documents' },
    iconUrl: null,
    web: { url: 'https://chatbox.nimi.xyz/', version: '1.0.0', client_id: 'chatbox.web' },
  };
  function home(appId: string, paused: boolean) {
    return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(AccountOverviewView, {
      user: { id: 'u-1' }, runtimeStatus: { kind: 'bound', binding: { bindingId: 'b-1', displayName: 'PC', validAfter: '' } },
      platform: 'windows', locale: 'en', hostedWebApps: [{ ...app, appId }],
      access: paused ? {
        enabled: true, bindingId: 'b-1', connectionState: 3, connectedPeers: 1,
        reasonCode: '', connections: [], wakePolicies: [],
        sources: [{
          clientId: app.web.client_id, appId, displayName: 'Chatbox', origin: 'https://chatbox.nimi.xyz',
          sourceRevision: '1', officialManager: false, appAccess: [], capabilityContractRefs: [],
          state: RemoteSourceAccessState.PAUSED, pendingRequestId: '', autoApproved: false,
          remoteWakeAllowed: false, boundWakeLaunchSelector: new Uint8Array(),
        }],
      } : null,
    })));
  }
  const live = home(app.appId, false);
  assert.match(live, /Read a long document/);
  assert.equal(live.match(/href="https:\/\/chatbox\.nimi\.xyz\/\?nimi_launch=1&amp;lang=en"/g)?.length, 2);
  assert.doesNotMatch(home('another.publisher.chatbox', false), /Read a long document/);
  const paused = home(app.appId, true);
  assert.doesNotMatch(paused, /nimi_launch/);
  assert.match(paused, /Paused/);
  assert.equal(paused.match(/href="\/account\/apps\/chatbox\?lang=en"/g)?.length, 2);
});

test('hosted web app parser maps v2 taxonomy genres and tags while omitting unknown genres', () => {
  const taxonomy = {
    genres: [
      {
        id: 'research-learning',
        slug: 'research-learning',
        label: { en: 'Research & Learning', zh: '研究与学习' },
        description: { en: 'Research', zh: '研究' },
        icon_token: 'book',
        display_order: 1,
      },
    ],
    tags: [
      { id: 'privacy-research', label: { en: 'Research', zh: '隐私研究' }, group: 'privacy' as const },
    ],
  };
  const hash = 'c'.repeat(64);
  const makeCard = (slug: string, primaryGenre: string, tagIds: string[]) => ({
    app_id: `nimi.${slug}`,
    slug,
    publisher_id: 'nimi',
    display_name: slug,
    names: { en: slug, zh: slug },
    taglines: {},
    summaries: { zh: '工作区', en: 'Workspace' },
    default_locale: 'en',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['hosted-web'],
    bundled_target: null,
    pc_targets: [],
    pc_target_releases: {},
    displayed_version: null,
    web: { url: `https://${slug}.nimi.xyz/`, version: '1.0.0' },
    capabilities: [],
    primary_genre: primaryGenre,
    secondary_genres: [],
    tag_ids: tagIds,
    accent_color: '#1476d4',
    surface_tone: 'light',
    active_revision: 1,
    updated_at: null,
    blocked: false,
    media: {
      icon: { alt: { en: slug }, default: { url: `https://media.nimi.ai/nimi.${slug}/${hash}.png`, width: 512, height: 512, media_type: 'image/png' } },
      capsule_wide: { alt: { en: slug }, default: { url: `https://media.nimi.ai/nimi.${slug}/${hash}.webp`, width: 1280, height: 720, media_type: 'image/webp' } },
    },
    license: 'MIT',
    repository: `https://github.com/nimiplatform/${slug}`,
    safety_summary: null,
  });
  const parsed = hostedWebAppsFromProducts(
    [
      makeCard('open-notebook', 'research-learning', ['privacy-research']),
      makeCard('mystery', 'unlisted-genre', []),
    ],
    taxonomy,
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.category, 'research-learning');
  assert.deepEqual(parsed[0]?.tags, { zh: ['隐私研究'], en: ['Research'] });
  assert.equal(parsed[1]?.category, undefined);
});

test('bound overview preserves future activation notices and app descriptions without repeating the directory', () => {
  const user = {
    id: 'u-1',
    displayName: 'Halliday',
    handle: '@halliday',
    isTwoFactorEnabled: false,
  };
  const apps = [
    {
      appId: 'nimi.open-notebook',
      slug: 'open-notebook',
      displayName: 'Open Notebook',
      summary: { zh: '个人研究工作区', en: 'Private research workspace' },
      iconUrl: null,
      category: 'research-learning' as const,
      tags: { zh: ['隐私研究'] },
      web: { url: 'https://open-notebook.nimi.xyz/', version: '1.15.1' },
    },
    {
      appId: 'nimi.openmontage',
      slug: 'openmontage',
      displayName: 'OpenMontage',
      summary: { zh: '视频编排工坊', en: 'Video composition studio' },
      iconUrl: null,
      category: 'video-media' as const,
      web: { url: 'https://openmontage.nimi.xyz/', version: '0.1.3' },
    },
  ];

  const pastHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountOverviewView, {
        user,
        runtimeStatus: {
          kind: 'bound',
          binding: {
            bindingId: 'b-1',
            displayName: 'Harness Source Dev',
            validAfter: '2026-11-19T05:09:18.000Z',
          },
        },
        hostedWebApps: apps,
        pendingReceivedCount: 0,
        platform: 'macos',
        locale: 'zh',
        nowMs: Date.parse('2026-11-24T04:00:00.000Z'),
      }),
    ),
  );
  assert.ok(!pastHtml.includes('远程接入最早生效时间'), 'Past activation timestamps belong in /account/runtime');
  assert.ok(!pastHtml.includes('ac-space-pending-link'), 'Pending requests pill stays hidden when count is 0');
  assert.ok(!pastHtml.includes('ac-category-pills'), 'Overview stays a compact Quick Launch without duplicating the full Apps catalog filter bar');
  assert.ok(pastHtml.includes('Open Notebook'));
  assert.ok(pastHtml.includes('OpenMontage'));
  assert.ok(pastHtml.includes('隐私研究'));

  const futureHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountOverviewView, {
        user,
        runtimeStatus: {
          kind: 'bound',
          binding: {
            bindingId: 'b-1',
            displayName: 'Harness Source Dev',
            validAfter: '2026-11-24T04:01:00.000Z',
          },
        },
        hostedWebApps: apps,
        pendingReceivedCount: 0,
        platform: 'macos',
        locale: 'zh',
        nowMs: Date.parse('2026-11-24T04:00:00.000Z'),
      }),
    ),
  );
  assert.ok(futureHtml.includes('远程接入最早生效时间'), 'Future activation window stays visible during the initial minute');
});

test('account frame keeps only in-portal tabs in topbar and renders a left sidebar only on settings routes', async () => {
  await initializeWebAccountI18n();
  const user = { id: 'u-1', displayName: 'Halliday', handle: '@halliday', isTwoFactorEnabled: false };

  const portalHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/account'] },
      createElement(AccountFrame, {
        user,
        working: false,
        pendingReceivedCount: 2,
        hostStatus: { displayName: 'My PC', state: 'online' },
        onSignOut: () => {},
        children: createElement('div', {}, 'portal-body'),
      }),
    ),
  );
  assert.match(portalHtml, /data-account-layout="portal"/);
  assert.ok(!portalHtml.includes('ac-settings-sidebar'), 'Home stays sidebar-free');
  assert.ok(portalHtml.includes('home-stage-scroll-viewport'), 'HomeStageContent marks its ScrollArea viewport');
  assert.ok(portalHtml.includes('data-stage-width="wide"'), 'Portal/Apps/Explore routes use wide 1400px canvas');
  assert.ok(!portalHtml.includes('data-testid="home-shell-desktop-rail"'));
  assert.ok(!portalHtml.includes('data-testid="home-shell-mobile-tabs"'));
  assert.match(portalHtml, /aria-current="page"[^>]*href="\/account\?lang=(?:zh|en)"/);
  for (const path of ['apps', 'explore', 'runtime']) {
    assert.ok(portalHtml.includes(`href="/account/${path}?lang=`));
  }
  assert.ok(portalHtml.includes('role="search"'));
  assert.ok(portalHtml.includes('name="q"'));
  assert.equal(portalHtml.match(/home-shell-pc-status/g)?.length, 1);
  assert.ok(portalHtml.includes('href="/account/friends?view=received"'));
  assert.ok(portalHtml.includes('ac-friend-alert-pill'));
  assert.ok(portalHtml.includes('ac-topbar-lang'), 'Account topbar uses the shared LanguageToggle');
  assert.match(portalHtml, /aria-haspopup="menu"[^>]*aria-label="(?:语言|Language)"/);

  const connectHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/account/connect'] },
      createElement(AccountFrame, {
        user,
        working: false,
        pendingReceivedCount: 0,
        onSignOut: () => {},
        children: createElement('div', {}, 'connect-body'),
      }),
    ),
  );
  assert.match(connectHtml, /data-account-layout="connect"/);
  assert.ok(!connectHtml.includes('data-testid="home-shell-desktop-rail"'), 'Focused /account/connect suppresses the workspace rail');
  assert.ok(!connectHtml.includes('data-testid="home-shell-mobile-tabs"'), 'Focused /account/connect suppresses the mobile tab bar');

  const settingsHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/account/profile'] },
      createElement(AccountFrame, {
        user,
        working: false,
        pendingReceivedCount: 0,
        onSignOut: () => {},
        children: createElement('div', {}, 'profile-body'),
      }),
    ),
  );
  assert.match(settingsHtml, /data-account-layout="settings"/);
  assert.ok(settingsHtml.includes('ac-settings-sidebar'), 'Settings subpages render the vertical left sidebar');
  assert.ok(settingsHtml.includes('ac-back-portal'));
  assert.ok(!settingsHtml.includes('ac-friend-alert-pill'));

  const hostHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/account/runtime'] },
      createElement(AccountFrame, {
        user,
        working: false,
        pendingReceivedCount: 0,
        onSignOut: () => {},
        children: createElement('div', {}, 'host-body'),
      }),
    ),
  );
  assert.match(hostHtml, /data-account-layout="host"/);
  assert.ok(hostHtml.includes('data-testid="home-shell-desktop-rail"'));
  assert.ok(hostHtml.includes('data-testid="home-shell-mobile-tabs"'));
  assert.ok(!hostHtml.includes('ac-settings-sidebar'));

  const downloadHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/account/download'] },
      createElement(AccountFrame, {
        user,
        working: false,
        pendingReceivedCount: 0,
        onSignOut: () => {},
        children: createElement(AccountDownloadView, { platform: 'windows', locale: 'zh' }),
      }),
    ),
  );
  assert.match(downloadHtml, /data-account-layout="download"/);
  assert.ok(!downloadHtml.includes('ac-settings-sidebar'));
  assert.ok(downloadHtml.includes('id="preview-scope"'), '/account/download reuses the shared download hero');
  assert.ok(downloadHtml.includes('id="download-desktop"'), '/account/download reuses the shared platform card');
  assert.ok(downloadHtml.includes('id="download-onboarding-heading"'), '/account/download reuses the shared onboarding steps');
  assert.ok(macosInstaller ? downloadHtml.includes(`href="${macosInstaller.url}"`) : !downloadHtml.includes('id="installer-macos"'));
  if (windowsInstaller) {
    const winWarningIdx = downloadHtml.indexOf('id="preview-warning"');
    const winExeIdx = downloadHtml.indexOf(`href="${windowsInstaller.url}"`);
    assert.ok(winWarningIdx > 0 && winExeIdx > winWarningIdx, 'Windows Authenticode/SmartScreen warning precedes Windows .exe link in /account/download');
  } else {
    assert.ok(!downloadHtml.includes('id="installer-windows"'));
  }
  assert.equal(accountReturnTo('?returnTo=%2Faccount%2Fdownload'), '/account/download');
});

test('my host view renders honest standby state, past vs future eligibility, unbound onboarding, and reinitialize diff', () => {
  const noop = () => {};
  const boundSnapshot = {
    accountId: 'u-1',
    serverTime: '2026-11-24T07:00:00.000Z',
    binding: {
      bindingId: 'b-1',
      runtimeId: 'rt-1',
      publicKey: 'pk-1',
      displayName: 'Harness Source Dev',
      validAfter: '2026-11-19T05:09:18.000Z',
      presence: 'unknown' as const,
    },
  };

  const standbyHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountRuntimeView, {
        locale: 'zh',
        platform: 'macos',
        userHandle: 'halliday',
        snapshot: boundSnapshot,
        intent: null,
        loading: false,
        working: false,
        error: null,
        completed: false,
        verifyAgain: false,
        nowMs: Date.parse('2026-11-24T07:00:00.000Z'),
        onRefresh: noop,
        onConfirm: noop,
        onCancelIntent: noop,
        onVerifyAgain: noop,
      }),
    ),
  );
  assert.match(standbyHtml, /data-host-view="bound"/);
  assert.match(standbyHtml, /data-host-phase="idle"/);
  assert.ok(standbyHtml.includes('Harness Source Dev'));
  assert.ok(standbyHtml.includes('已绑定 · 未直连'), 'Binding without direct connection never fakes online or AI readiness');
  assert.ok(standbyHtml.includes('已具备远程接入资格'), 'Past validAfter renders as calm eligibility metadata');
  assert.ok(standbyHtml.includes('href="/account/apps?lang=zh&amp;carrier=hosted-web"'));
  assert.match(standbyHtml, /<h1[^>]*>连接与接入<\/h1>/);
  assert.ok(standbyHtml.includes('aria-label="刷新状态"'), 'Refresh action is integrated into the page header');

  const pendingEligibilityHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountRuntimeView, {
        locale: 'zh',
        platform: 'macos',
        snapshot: {
          ...boundSnapshot,
          binding: { ...boundSnapshot.binding, validAfter: '2026-11-24T07:01:00.000Z' },
        },
        intent: null,
        loading: false,
        working: false,
        error: null,
        completed: false,
        verifyAgain: false,
        nowMs: Date.parse('2026-11-24T07:00:00.000Z'),
        onRefresh: noop,
        onConfirm: noop,
        onCancelIntent: noop,
        onVerifyAgain: noop,
      }),
    ),
  );
  assert.ok(pendingEligibilityHtml.includes('ac-host-fact--pending'));
  assert.ok(pendingEligibilityHtml.includes('远程接入最早生效时间'));

  const unboundHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountRuntimeView, {
        locale: 'zh',
        platform: 'macos',
        userHandle: 'halliday',
        snapshot: { accountId: 'u-1', serverTime: '2026-11-24T07:00:00.000Z', binding: null },
        intent: null,
        loading: false,
        working: false,
        error: null,
        completed: false,
        verifyAgain: false,
        onRefresh: noop,
        onConfirm: noop,
        onCancelIntent: noop,
        onVerifyAgain: noop,
      }),
    ),
  );
  assert.match(unboundHtml, /data-host-view="unbound"/);
  assert.ok(unboundHtml.includes('@halliday'));
  assert.ok(macosInstaller ? unboundHtml.includes(`href="${macosInstaller.url}"`) : !unboundHtml.includes('/releases/download/'));

  const reinitHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountRuntimeView, {
        locale: 'zh',
        platform: 'macos',
        snapshot: boundSnapshot,
        intent: {
          intentId: 'intent-1',
          expectedAccountId: 'u-1',
          operation: 'reinitialize',
          displayName: 'Studio Mac Mini',
          runtimeId: 'rt-2',
          confirmationUrl: 'https://nimi.ai/account/runtime?intent=intent-1',
          expiresAt: '2026-11-24T07:10:00.000Z',
        },
        loading: false,
        working: false,
        error: '请重新登录验证账号所有权，再确认本次请求。',
        completed: false,
        verifyAgain: true,
        onRefresh: noop,
        onConfirm: noop,
        onCancelIntent: noop,
        onVerifyAgain: noop,
      }),
    ),
  );
  assert.match(reinitHtml, /data-host-view="intent"/);
  assert.ok(reinitHtml.includes('Harness Source Dev'));
  assert.ok(reinitHtml.includes('Studio Mac Mini'));
  assert.ok(reinitHtml.includes('旧配置与本地数据不会迁移'));
  assert.ok(reinitHtml.includes('重新验证账号'));
});

test('direct connectivity alone never claims ordinary service or maintenance', () => {
  assert.equal(primaryPcStatus('idle', 'recently_online', 'zh'), '近期在线 · 未直连');
  assert.equal(primaryPcStatus('idle', 'offline', 'zh'), '主电脑离线');
  assert.equal(primaryPcStatus('maintenance', 'recently_online', 'zh'), '已直连 · 维护模式');
  assert.equal(deriveLivePhase(true, 'connected'), 'connected');
  assert.equal(deriveLivePhase(true, 'maintenance'), 'maintenance');
  assert.equal(deriveLivePhase(true, 'running'), 'running');
  assert.equal(deriveLivePhase(false, 'closed'), 'idle');
  for (const [state, label] of [
    ['connected', '已直连 · 服务状态待确认'],
    ['running', '已直连 · 服务运行中'],
    ['maintenance', '已直连 · 维护模式'],
  ] as const) {
    const noop = () => {};
    const html = renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(AccountRuntimeView, {
      locale: 'zh', platform: 'macos',
      snapshot: { accountId: 'a', serverTime: '', binding: {
        bindingId: 'b', runtimeId: 'rt', publicKey: 'pk', displayName: 'PC', validAfter: '', presence: 'unknown' as const,
      } },
      intent: null, loading: false, working: false, error: null, completed: false, verifyAgain: false,
      liveSummary: { phase: deriveLivePhase(true, state), connectedPeers: null },
      onRefresh: noop, onConfirm: noop, onCancelIntent: noop, onVerifyAgain: noop,
    })));
    assert.ok(html.includes(label));
  }
});

test('remote runtime manager view covers non-HTTPS unavailability, ready standby, and live console controls', () => {
  const noop = () => {};

  const unavailableHtml = renderToStaticMarkup(
    createElement(AccountRuntimeManagerView, {
      locale: 'zh',
      ready: false,
      connected: false,
      busy: false,
      state: '',
      error: null,
      access: null,
      selectedAppId: '',
      pendingPauseClientId: null,
      confirmingStop: false,
      onConnect: noop,
      onRefreshState: noop,
      onDisconnect: noop,
      onRequestToggleSource: noop,
      onConfirmPauseSelf: noop,
      onCancelPauseSelf: noop,
      onSelectApp: noop,
      onRequestStop: noop,
      onConfirmStop: noop,
      onCancelStop: noop,
    }),
  );
  assert.match(unavailableHtml, /data-manager-mode="standby"/);
  assert.match(unavailableHtml, /data-manager-ready="false"/);
  assert.ok(unavailableHtml.includes('此部署尚未配置 HTTPS 官方管理来源'));
  assert.ok(!unavailableHtml.includes('验证并连接'), 'Non-HTTPS standby omits fake disabled connect button');

  const connectedHtml = renderToStaticMarkup(
    createElement(AccountRuntimeManagerView, {
      locale: 'zh',
      ready: true,
      connected: true,
      busy: false,
      state: 'connected',
      error: null,
      currentClientId: 'mgr-client',
      access: {
        enabled: true,
        bindingId: 'b-1',
        connectionState: 3,
        connectedPeers: 2,
        reasonCode: '',
        connections: [{ connectionId: 'c-1', clientId: 'mgr-client' }],
        wakePolicies: [],
        sources: [
          {
            clientId: 'mgr-client',
            appId: 'nimi.web.manager',
            displayName: 'Nimi Web Manager',
            origin: 'https://nimi.ai',
            sourceRevision: '1',
            officialManager: true,
            appAccess: [],
            capabilityContractRefs: [],
            state: RemoteSourceAccessState.ALLOWED,
            pendingRequestId: '',
            autoApproved: false,
            remoteWakeAllowed: false,
            boundWakeLaunchSelector: new Uint8Array(),
          },
          {
            clientId: 'app-zhiyu',
            appId: 'nimi.zhiyu',
            displayName: '织羽',
            origin: 'https://zhiyu.nimi.xyz',
            sourceRevision: '2',
            officialManager: false,
            appAccess: [],
            capabilityContractRefs: ['text.generate', 'speech.synthesize'],
            state: RemoteSourceAccessState.ALLOWED,
            pendingRequestId: '',
            autoApproved: false,
            remoteWakeAllowed: false,
            boundWakeLaunchSelector: new Uint8Array(),
          },
          {
            clientId: 'app-pending',
            appId: 'nimi.pending',
            displayName: 'New App',
            origin: 'https://new.nimi.xyz',
            sourceRevision: '1',
            officialManager: false,
            appAccess: [],
            capabilityContractRefs: [],
            state: RemoteSourceAccessState.PENDING,
            pendingRequestId: 'req-1',
            autoApproved: false,
            remoteWakeAllowed: false,
            boundWakeLaunchSelector: new Uint8Array(),
          },
        ],
      },
      selectedAppId: 'nimi.zhiyu',
      pendingPauseClientId: 'mgr-client',
      confirmingStop: true,
      onConnect: noop,
      onRefreshState: noop,
      onDisconnect: noop,
      onRequestToggleSource: noop,
      onConfirmPauseSelf: noop,
      onCancelPauseSelf: noop,
      onSelectApp: noop,
      onRequestStop: noop,
      onConfirmStop: noop,
      onCancelStop: noop,
      modelConfigSlot: createElement('div', { 'data-mock-model-config': 'true' }, 'ModelConfig'),
    }),
  );
  assert.match(connectedHtml, /data-manager-mode="connected"/);
  assert.ok(connectedHtml.includes('已直连主设备，服务状态尚未确认。'));
  assert.ok(!connectedHtml.includes('普通服务正在运行'));
  assert.ok(connectedHtml.includes('Nimi Web Manager'));
  assert.ok(connectedHtml.includes('官方管理端'));
  assert.ok(connectedHtml.includes('当前会话'));
  assert.ok(connectedHtml.includes('1 条实时连接'));
  assert.ok(connectedHtml.includes('确认暂停并断开'), 'Pausing active manager uses inline confirmation');
  assert.ok(connectedHtml.includes('在 PC Home 确认'));
  assert.ok(connectedHtml.includes('织羽'));
  assert.ok(connectedHtml.includes('2 项能力'));
  assert.ok(connectedHtml.includes('data-mock-model-config="true"'));
  assert.ok(connectedHtml.includes('确认停止服务'), 'Stopping primary host uses inline two-step confirmation');
});

test('AccountAvatar renders Scheme A deterministic mesh monogram without photo and skips mesh when photo exists', () => {
  const fallbackHtml = renderToStaticMarkup(
    createElement(AccountAvatar, {
      user: { id: 'acc-halliday', displayName: 'Halliday', handle: 'halliday' },
      size: 'large',
    }),
  );
  assert.match(fallbackHtml, /data-nimi-avatar-mesh="(glacier|mint|apricot|sage|rose|amber|periwinkle|slate)"/);
  assert.ok(fallbackHtml.includes('>H<'));

  const cjkFallbackHtml = renderToStaticMarkup(
    createElement(AccountAvatar, {
      user: { id: 'acc-lin', displayName: '林夏' },
      size: 'small',
    }),
  );
  assert.match(cjkFallbackHtml, /data-nimi-avatar-mesh=/);
  assert.ok(cjkFallbackHtml.includes('>林<'));

  const photoHtml = renderToStaticMarkup(
    createElement(AccountAvatar, {
      user: { id: 'acc-halliday', displayName: 'Halliday', avatarUrl: 'https://cdn.nimi.test/avatar.png' },
      size: 'normal',
    }),
  );
  assert.doesNotMatch(photoHtml, /data-nimi-avatar-mesh=/);
  assert.ok(photoHtml.includes('https://cdn.nimi.test/avatar.png'));
});

test('single-locale v2 summaries fall back via default_locale', () => {
  const hash = 'd'.repeat(64);
  const singleLocaleCard = {
    app_id: 'nimi.odd-bureau',
    slug: 'odd-bureau',
    publisher_id: 'nimi',
    display_name: 'Odd Bureau',
    names: { zh: '异调局' },
    taglines: {},
    summaries: { zh: '仅提供中文的案件推演简介' },
    default_locale: 'zh',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['hosted-web'],
    bundled_target: null,
    pc_targets: [],
    pc_target_releases: {},
    displayed_version: null,
    web: { url: 'https://odd-bureau.nimi.xyz/', version: '0.2.0' },
    capabilities: [],
    primary_genre: 'ai-games',
    secondary_genres: [],
    tag_ids: [],
    accent_color: '#1476d4',
    surface_tone: 'dark',
    active_revision: 1,
    updated_at: null,
    blocked: false,
    media: {
      icon: { alt: { zh: '异调局' }, default: { url: `https://media.nimi.ai/nimi.odd-bureau/${hash}.png`, width: 512, height: 512, media_type: 'image/png' } },
      capsule_wide: { alt: { zh: '异调局' }, default: { url: `https://media.nimi.ai/nimi.odd-bureau/${hash}.webp`, width: 1280, height: 720, media_type: 'image/webp' } },
    },
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/odd-bureau',
    safety_summary: null,
  };

  const summaryRow = readProductSummary(singleLocaleCard);
  assert.ok(summaryRow);
  assert.equal(summaryRow.summary.zh, '仅提供中文的案件推演简介');
  assert.equal(summaryRow.summary.en, '仅提供中文的案件推演简介');

  const apps = hostedWebAppsFromProducts([singleLocaleCard]);
  assert.equal(apps.length, 1);
  assert.equal(apps[0]?.defaultLocale, 'zh');
  assert.equal(apps[0]?.summary.en, '仅提供中文的案件推演简介');

  const html = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(AccountOverviewView, {
        user: { id: 'u-1', displayName: 'Halliday', handle: '@halliday', isTwoFactorEnabled: false },
        runtimeStatus: {
          kind: 'bound',
          binding: {
            bindingId: 'b-1',
            displayName: 'Halliday PC',
            validAfter: '2026-11-24T04:00:00.000Z',
          },
        },
        hostedWebApps: apps,
        pendingReceivedCount: 0,
        platform: 'macos',
        locale: 'en',
      }),
    ),
  );
  assert.ok(html.includes('异调局'));
  assert.ok(html.includes('仅提供中文的案件推演简介'));
});

test('admittedDestination, postLoginAccountPath, and buildAppLaunchUrl handle deep Home Web links and launch hints safely', () => {
  assert.equal(admittedDestination('/account/apps/shijing'), '/account/apps/shijing');
  assert.equal(admittedDestination('/account/apps/BAD_SLUG'), '/account');
  assert.equal(admittedDestination('/account/explore?tab=worlds&q=ember&extra=drop'), '/account/explore?tab=worlds&q=ember');
  assert.equal(admittedDestination('/account/explore/worlds/world-1'), '/account/explore/worlds/world-1');
  assert.equal(
    admittedDestination('/account/explore/characters/worldCharacter/w1/c1'),
    '/account/explore/characters/worldCharacter/w1/c1',
  );
  assert.equal(admittedDestination('/account/explore/worlds/..'), '/account');
  assert.equal(postLoginAccountPath('/account/apps/zhiyu', 'zh'), '/account/apps/zhiyu?lang=zh');
  assert.equal(
    postLoginAccountPath(`/account/runtime?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`, 'zh'),
    `/account/runtime?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`,
  );
  assert.equal(buildAppLaunchUrl('https://shijing.nimi.xyz/', 'zh'), 'https://shijing.nimi.xyz/?nimi_launch=1&lang=zh');
  assert.equal(buildAppLaunchUrl('https://shijing.nimi.xyz/', 'en-US'), 'https://shijing.nimi.xyz/?nimi_launch=1&lang=en');
});

test('source refresh retains previous evidence while in flight and reverts failed sources to unknown upon completion', async () => {
  type FakePeer = { closed: boolean };
  const appA = {
    app_id: 'nimi.shijing',
    web: { url: 'https://shijing.nimi.xyz/', version: '0.3.0', client_id: 'nimi.shijing.web' },
  };
  const appB = {
    app_id: 'nimi.zhiyu',
    web: { url: 'https://zhiyu.nimi.xyz/', version: '0.4.0', client_id: 'nimi.zhiyu.web' },
  };
  const sourceA: AdmittedSource = {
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
  const sourceB: AdmittedSource = {
    clientId: 'nimi.zhiyu.web',
    appId: 'nimi.zhiyu',
    displayName: '织羽',
    kind: 'web',
    role: 'app',
    origin: 'https://zhiyu.nimi.xyz',
    redirectUri: 'https://zhiyu.nimi.xyz/',
    sourceRevision: 2,
    appAccess: [],
    capabilityContractRefs: ['text.generate'],
  };
  const access: GetRemoteAccessStateResponse = {
    enabled: true,
    bindingId: 'binding-1',
    connectionState: 3,
    connectedPeers: 1,
    reasonCode: '',
    connections: [],
    wakePolicies: [],
    sources: [
      {
        clientId: sourceA.clientId,
        appId: sourceA.appId,
        displayName: sourceA.displayName,
        origin: sourceA.origin,
        sourceRevision: String(sourceA.sourceRevision),
        officialManager: false,
        appAccess: [],
        capabilityContractRefs: ['text.generate'],
        state: RemoteSourceAccessState.ALLOWED,
        pendingRequestId: '',
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
      {
        clientId: sourceB.clientId,
        appId: sourceB.appId,
        displayName: sourceB.displayName,
        origin: sourceB.origin,
        sourceRevision: String(sourceB.sourceRevision),
        officialManager: false,
        appAccess: [],
        capabilityContractRefs: ['text.generate'],
        state: RemoteSourceAccessState.ALLOWED,
        pendingRequestId: '',
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
    ],
  };

  const state: { evidence: VerifiedSourcesEvidence<FakePeer> | null } = { evidence: null };
  const setEvidence = (
    updater: (prev: VerifiedSourcesEvidence<FakePeer> | null) => VerifiedSourcesEvidence<FakePeer> | null,
  ) => {
    state.evidence = updater(state.evidence);
  };
  const peer1: FakePeer = { closed: false };
  const now = Date.parse('2026-12-01T12:00:00.000Z');

  // 1. Initial verification succeeds for both apps.
  await runVerifiedPublishedSourcesRefresh({
    connection: peer1,
    webTargets: [appA, appB],
    signal: new AbortController().signal,
    setEvidence,
    verify: async (product) => (product.app_id === appA.app_id ? sourceA : sourceB),
  });
  assert.equal(projectAppAccess(appA, 'binding-1', 'recently_online', access, state.evidence?.sources.get(appA.app_id), now).status, 'allowed');
  assert.equal(projectAppAccess(appB, 'binding-1', 'recently_online', access, state.evidence?.sources.get(appB.app_id), now).status, 'allowed');

  // 2. Refresh on the same connection keeps prev visible while in flight (zero Alt-Tab flicker),
  // then replaces evidence with `next` directly so failed App A honestly reverts to `unknown`.
  let releaseRefresh!: () => void;
  const inFlightGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  const refreshPromise = runVerifiedPublishedSourcesRefresh({
    connection: peer1,
    webTargets: [appA, appB],
    signal: new AbortController().signal,
    setEvidence,
    verify: async (product) => {
      await inFlightGate;
      if (product.app_id === appA.app_id) throw new Error('re-verification failed');
      return sourceB;
    },
  });

  // Still in flight: previous evidence for App A remains visible without flashing unknown.
  assert.equal(state.evidence?.peer, peer1);
  assert.equal(state.evidence?.sources.get(appA.app_id), sourceA);

  releaseRefresh();
  await refreshPromise;

  assert.equal(state.evidence?.sources.has(appA.app_id), false, 'Failed source must not be retained from prev.sources');
  assert.equal(state.evidence?.sources.get(appB.app_id), sourceB, 'Succeeded source remains verified');
  const failedStatus = projectAppAccess(appA, 'binding-1', 'recently_online', access, state.evidence?.sources.get(appA.app_id), now).status;
  assert.equal(failedStatus, 'unknown');
  assert.equal(appAccessBadgeForCard(failedStatus, 'zh').label, '接入状态未知');
  assert.equal(projectAppAccess(appB, 'binding-1', 'recently_online', access, state.evidence?.sources.get(appB.app_id), now).status, 'allowed');

  // 3. Switching to a different peer drops old evidence immediately before the new fetch settles.
  const peer2: FakePeer = { closed: false };
  const abortPeer2 = new AbortController();
  let releasePeer2!: () => void;
  const peer2Gate = new Promise<void>((resolve) => { releasePeer2 = resolve; });
  const peer2Promise = runVerifiedPublishedSourcesRefresh({
    connection: peer2,
    webTargets: [appB],
    signal: abortPeer2.signal,
    setEvidence,
    verify: async () => {
      await peer2Gate;
      return sourceB;
    },
  });
  assert.equal(state.evidence, null, 'Switching peers clears prior peer evidence immediately');
  abortPeer2.abort();
  releasePeer2();
  await peer2Promise;
  assert.equal(state.evidence, null, 'Aborted refresh never commits stale results');
});

test('source refresh bounds concurrency to 4, reuses 5-minute per-clientId freshness cache across pagination, and honors force refresh', async () => {
  type FakePeer = { closed: boolean };
  const makeTarget = (idx: number) => ({
    app_id: `nimi.app-${idx}`,
    web: { url: `https://app-${idx}.nimi.xyz/`, version: '1.0.0', client_id: `nimi.app-${idx}.web` },
  });
  const makeSource = (idx: number): AdmittedSource => ({
    clientId: `nimi.app-${idx}.web`,
    appId: `nimi.app-${idx}`,
    displayName: `App ${idx}`,
    kind: 'web',
    role: 'app',
    origin: `https://app-${idx}.nimi.xyz`,
    redirectUri: `https://app-${idx}.nimi.xyz/`,
    sourceRevision: 1,
    appAccess: [],
    capabilityContractRefs: [],
  });

  const peer: FakePeer = { closed: false };
  const cache: VerifiedSourceCache = new Map();
  let fakeNow = 10_000_000;
  const state: { evidence: VerifiedSourcesEvidence<FakePeer> | null } = { evidence: null };
  const setEvidence = (
    updater: (prev: VerifiedSourcesEvidence<FakePeer> | null) => VerifiedSourcesEvidence<FakePeer> | null,
  ) => {
    state.evidence = updater(state.evidence);
  };

  // 1. Concurrency is capped at MAX_CONCURRENT_VERIFICATIONS (4) across 10 targets.
  const firstTen = Array.from({ length: 10 }, (_, idx) => makeTarget(idx + 1));
  let inFlight = 0;
  let maxInFlight = 0;
  const verifiedCalls: string[] = [];
  await runVerifiedPublishedSourcesRefresh({
    connection: peer,
    webTargets: firstTen,
    signal: new AbortController().signal,
    setEvidence,
    cache,
    now: () => fakeNow,
    verify: async (product) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      verifiedCalls.push(product.app_id);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      const idx = Number(product.app_id.split('-')[1]);
      return makeSource(idx);
    },
  });
  assert.equal(MAX_CONCURRENT_VERIFICATIONS, 4);
  assert.equal(maxInFlight, 4);
  assert.equal(verifiedCalls.length, 10);
  assert.equal(state.evidence?.sources.size, 10);

  // 2. Pagination adds 2 new targets within 5 minutes -> only the 2 new clientIds are verified.
  fakeNow += 60_000;
  verifiedCalls.length = 0;
  const twelve = [...firstTen, makeTarget(11), makeTarget(12)];
  await runVerifiedPublishedSourcesRefresh({
    connection: peer,
    webTargets: twelve,
    signal: new AbortController().signal,
    setEvidence,
    cache,
    now: () => fakeNow,
    verify: async (product) => {
      verifiedCalls.push(product.app_id);
      const idx = Number(product.app_id.split('-')[1]);
      return makeSource(idx);
    },
  });
  assert.deepEqual(verifiedCalls, ['nimi.app-11', 'nimi.app-12']);
  assert.equal(state.evidence?.sources.size, 12);

  // 3. Explicit Refresh (force: true) re-verifies all 12 targets even while fresh.
  verifiedCalls.length = 0;
  await runVerifiedPublishedSourcesRefresh({
    connection: peer,
    webTargets: twelve,
    signal: new AbortController().signal,
    setEvidence,
    cache,
    force: true,
    now: () => fakeNow,
    verify: async (product) => {
      verifiedCalls.push(product.app_id);
      const idx = Number(product.app_id.split('-')[1]);
      return makeSource(idx);
    },
  });
  assert.equal(verifiedCalls.length, 12);

  // 4. After 5-minute TTL expires, stale entries are re-verified even with force: false.
  fakeNow += SOURCE_VERIFICATION_TTL_MS;
  verifiedCalls.length = 0;
  await runVerifiedPublishedSourcesRefresh({
    connection: peer,
    webTargets: [makeTarget(1), makeTarget(2)],
    signal: new AbortController().signal,
    setEvidence,
    cache,
    force: false,
    now: () => fakeNow,
    verify: async (product) => {
      verifiedCalls.push(product.app_id);
      const idx = Number(product.app_id.split('-')[1]);
      return makeSource(idx);
    },
  });
  assert.deepEqual(verifiedCalls, ['nimi.app-1', 'nimi.app-2']);

  // 5. Adaptive WebRTC polling interval: 5s when pending, 30s when idle.
  assert.equal(resolveAccessPollIntervalMs(true), ACCESS_POLL_PENDING_INTERVAL_MS);
  assert.equal(resolveAccessPollIntervalMs(true), 5_000);
  assert.equal(resolveAccessPollIntervalMs(false), ACCESS_POLL_IDLE_INTERVAL_MS);
  assert.equal(resolveAccessPollIntervalMs(false), 30_000);
});

test('resolveEarliestPendingExpiry advances across sequential expiries and drops to Infinity once all expire', () => {
  const baseNow = Date.parse('2026-12-01T12:00:00.000Z');
  const firstExpiryMs = baseNow + 10_000;
  const secondExpiryMs = baseNow + 30_000;
  const appA = {
    app_id: 'nimi.alpha',
    web: { url: 'https://alpha.nimi.xyz/', version: '1.0.0', client_id: 'nimi.alpha.web' },
  };
  const appB = {
    app_id: 'nimi.beta',
    web: { url: 'https://beta.nimi.xyz/', version: '1.0.0', client_id: 'nimi.beta.web' },
  };
  const sourceA: AdmittedSource = {
    clientId: 'nimi.alpha.web',
    appId: 'nimi.alpha',
    displayName: 'Alpha',
    kind: 'web',
    role: 'app',
    origin: 'https://alpha.nimi.xyz',
    redirectUri: 'https://alpha.nimi.xyz/',
    sourceRevision: 1,
    appAccess: [],
    capabilityContractRefs: [],
  };
  const sourceB: AdmittedSource = {
    clientId: 'nimi.beta.web',
    appId: 'nimi.beta',
    displayName: 'Beta',
    kind: 'web',
    role: 'app',
    origin: 'https://beta.nimi.xyz',
    redirectUri: 'https://beta.nimi.xyz/',
    sourceRevision: 1,
    appAccess: [],
    capabilityContractRefs: [],
  };
  const sources = new Map<string, AdmittedSource>([
    [appA.app_id, sourceA],
    [appB.app_id, sourceB],
  ]);
  const access: GetRemoteAccessStateResponse = {
    enabled: true,
    bindingId: 'binding-1',
    connectionState: 3,
    connectedPeers: 1,
    reasonCode: '',
    connections: [],
    wakePolicies: [],
    sources: [
      {
        clientId: sourceA.clientId,
        appId: sourceA.appId,
        displayName: sourceA.displayName,
        origin: sourceA.origin,
        sourceRevision: '1',
        officialManager: false,
        appAccess: [],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.PENDING,
        pendingRequestId: 'req-a',
        pendingExpiresAt: { seconds: String(Math.floor(firstExpiryMs / 1000)), nanos: 0 },
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
      {
        clientId: sourceB.clientId,
        appId: sourceB.appId,
        displayName: sourceB.displayName,
        origin: sourceB.origin,
        sourceRevision: '1',
        officialManager: false,
        appAccess: [],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.PENDING,
        pendingRequestId: 'req-b',
        pendingExpiresAt: { seconds: String(Math.floor(secondExpiryMs / 1000)), nanos: 0 },
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
    ],
  };

  assert.equal(
    resolveEarliestPendingExpiry({
      active: true,
      cards: [appA, appB],
      bindingId: 'binding-1',
      presence: 'recently_online',
      access,
      sources,
      nowMs: baseNow,
    }),
    firstExpiryMs,
  );
  // Once App A expires, earliestExpiry advances to App B so its timer can be scheduled.
  assert.equal(
    resolveEarliestPendingExpiry({
      active: true,
      cards: [appA, appB],
      bindingId: 'binding-1',
      presence: 'recently_online',
      access,
      sources,
      nowMs: firstExpiryMs + 1,
    }),
    secondExpiryMs,
  );
  // Once App B also expires, earliestExpiry drops to Infinity so polling backs off to 30s.
  const afterAllExpired = resolveEarliestPendingExpiry({
    active: true,
    cards: [appA, appB],
    bindingId: 'binding-1',
    presence: 'recently_online',
    access,
    sources,
    nowMs: secondExpiryMs + 1,
  });
  assert.equal(afterAllExpired, Number.POSITIVE_INFINITY);
  assert.equal(resolveAccessPollIntervalMs(Number.isFinite(afterAllExpired)), ACCESS_POLL_IDLE_INTERVAL_MS);
});

test('runtime manager surfaces awaiting-pc-approval state cleanly and uses 1-click JSON authorize/owner without PKCE redirect', async () => {
  const { readFile } = await import('node:fs/promises');
  const noop = () => {};

  assert.equal(deriveLivePhase(false, 'awaiting-pc-approval'), 'awaiting-pc-approval');

  const awaitingHeroHtml = renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(AccountRuntimeView, {
    locale: 'en',
    platform: 'macos',
    snapshot: {
      accountId: 'acc-1',
      serverTime: '',
      binding: {
        bindingId: 'b-1',
        runtimeId: 'rt-1',
        publicKey: 'pk-1',
        displayName: 'Studio Mac',
        validAfter: '',
        presence: 'recently_online',
      },
    },
    intent: null,
    loading: false,
    working: false,
    error: null,
    completed: false,
    verifyAgain: false,
    liveSummary: { phase: 'awaiting-pc-approval', connectedPeers: null },
    onRefresh: noop,
    onConfirm: noop,
    onCancelIntent: noop,
    onVerifyAgain: noop,
  })));
  assert.match(awaitingHeroHtml, /data-host-phase="awaiting-pc-approval"/);
  assert.ok(awaitingHeroHtml.includes('Waiting for PC approval'));

  const awaitingManagerHtml = renderToStaticMarkup(createElement(AccountRuntimeManagerView, {
    locale: 'en',
    ready: true,
    connected: false,
    busy: true,
    state: 'awaiting-pc-approval',
    error: null,
    access: null,
    selectedAppId: '',
    pendingPauseClientId: null,
    confirmingStop: false,
    onConnect: noop,
    onRefreshState: noop,
    onDisconnect: noop,
    onRequestToggleSource: noop,
    onConfirmPauseSelf: noop,
    onCancelPauseSelf: noop,
    onSelectApp: noop,
    onRequestStop: noop,
    onConfirmStop: noop,
    onCancelStop: noop,
  }));
  assert.match(awaitingManagerHtml, /ac-host-connecting-bar--approval/);
  assert.match(awaitingManagerHtml, /data-live-state="awaiting-pc-approval"/);
  assert.ok(awaitingManagerHtml.includes('Approve this connection in Nimi Home on your computer'));

  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  const stateToken = 's'.repeat(43);
  const codeToken = 'c'.repeat(43);
  const authorized = await authorizeRuntimeClientOwnerInline({
    realmBaseUrl: 'https://realm.nimi.test',
    expectedAccountId: 'acc-1',
    clientId: 'nimi.web.manager',
    redirectUri: 'https://nimi.test/account/runtime',
    codeChallenge: 'a'.repeat(43),
    codeChallengeMethod: 'S256',
    state: stateToken,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init });
      return new Response(
        JSON.stringify({ code: codeToken, state: stateToken, expiresAt: '2026-12-08T00:00:00.000Z' }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });
  assert.equal(authorized.code, codeToken);
  assert.equal(authorized.state, stateToken);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, 'https://realm.nimi.test/api/auth/runtime-clients/authorize/owner');
  assert.equal(requests[0]?.init?.method, 'POST');
  assert.equal(requests[0]?.init?.credentials, 'include');
  assert.equal(requests[0]?.init?.redirect, 'error');
  assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), {
    expectedAccountId: 'acc-1',
    clientId: 'nimi.web.manager',
    redirectUri: 'https://nimi.test/account/runtime',
    codeChallenge: 'a'.repeat(43),
    codeChallengeMethod: 'S256',
    state: stateToken,
  });

  // Fail closed on state mismatch
  await assert.rejects(() =>
    authorizeRuntimeClientOwnerInline({
      realmBaseUrl: 'https://realm.nimi.test',
      expectedAccountId: 'acc-1',
      clientId: 'nimi.web.manager',
      redirectUri: 'https://nimi.test/account/runtime',
      codeChallenge: 'a'.repeat(43),
      codeChallengeMethod: 'S256',
      state: stateToken,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ code: codeToken, state: 'wrong-state', expiresAt: '2026-12-08T00:00:00.000Z' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch,
    }),
  );

  // Verify legacy PKCE redirect/sessionStorage callback branch is completely gone
  const sessionSrc = await readFile(new URL('../src/auth/account-manager-session.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(sessionSrc, /sessionStorage/);
  assert.doesNotMatch(sessionSrc, /window\.location\.assign/);
  assert.doesNotMatch(sessionSrc, /matchesRuntimeClientCallback/);
});
