import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const project = 'nimi';
const DEPLOYMENT_UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const COMMIT_TAG_META = /^portal\/v(0|[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)|[0-9]+\.[0-9]+\.[0-9]+)\s+tree\s+([0-9a-f]{64})\b/u;
const rawArgs = process.argv.slice(2);
const requireComposed = rawArgs.includes('--require-composed');
const [command, value, dist = 'apps/web/dist', extraArg = ''] = rawArgs.filter((arg) => arg !== '--require-composed');

function compareSemver(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function evaluateProductionPreflight({
  remoteProject,
  requestedTag,
  requestedTreeSha256,
  expectedPreviousDeploymentId = '',
}) {
  assert.equal(remoteProject?.name, project, `Unexpected Cloudflare Pages project: ${String(remoteProject?.name)}`);
  assert.equal(remoteProject?.production_branch, 'main', `Expected production_branch=main, got ${String(remoteProject?.production_branch)}`);
  const prodAppHost = remoteProject?.deployment_configs?.production?.services?.APP_HOST;
  assert.equal(
    prodAppHost?.service,
    'nimi-hosted-web',
    'Production Cloudflare Pages project nimi must bind APP_HOST -> nimi-hosted-web before deployment',
  );
  const previewAppHost = remoteProject?.deployment_configs?.preview?.services?.APP_HOST;
  assert.equal(
    previewAppHost,
    undefined,
    'Preview Cloudflare Pages config must not bind production APP_HOST',
  );

  const currentCanonical = remoteProject?.canonical_deployment;
  const currentId = currentCanonical?.id || '';
  if (expectedPreviousDeploymentId && currentId !== expectedPreviousDeploymentId) {
    throw new Error(
      `Production canonical_deployment changed during approval (${expectedPreviousDeploymentId} -> ${currentId}); aborting to prevent overwriting another release`,
    );
  }

  const reqVerMatch = /^portal\/v(\d+\.\d+\.\d+)$/u.exec(requestedTag || '');
  assert.ok(reqVerMatch, `Invalid requestedTag "${String(requestedTag)}"`);
  assert.match(requestedTreeSha256 || '', /^[0-9a-f]{64}$/u, 'Invalid requestedTreeSha256');
  const requestedVersion = reqVerMatch[1];

  const liveMsg = currentCanonical?.deployment_trigger?.metadata?.commit_message || '';
  const parsedLive = COMMIT_TAG_META.exec(liveMsg);
  if (parsedLive) {
    const [, liveVersion, liveTree] = parsedLive;
    if (liveVersion === requestedVersion && liveTree === requestedTreeSha256) {
      return {
        action: 'skip-identical',
        previousDeploymentId: currentId,
        liveVersion,
        liveTree,
      };
    }
    if (liveVersion === requestedVersion && liveTree !== requestedTreeSha256) {
      throw new Error(
        `Conflict: portal/v${liveVersion} is already live (${currentId}) with different tree ${liveTree} (requested ${requestedTreeSha256})`,
      );
    }
    if (compareSemver(liveVersion, requestedVersion) > 0) {
      throw new Error(
        `Conflict: live production serves newer portal/v${liveVersion} (${currentId}); use explicit rollback instead of deploying older ${requestedTag}`,
      );
    }
  }

  return {
    action: 'deploy',
    previousDeploymentId: currentId,
  };
}

export function validateRollbackTarget({ target, currentCanonicalId = '' }) {
  assert.ok(target && DEPLOYMENT_UUID.test(target.id || ''), 'Exact deployment UUID is required');
  assert.equal(target.environment, 'production', 'Preview deployment UUID is never a valid production rollback target');
  if (target.project_name) {
    assert.equal(target.project_name, project, `Deployment ${target.id} belongs to ${target.project_name}, not ${project}`);
  }
  assert.equal(target.latest_stage?.status, 'success', 'Rollback target must have deployed successfully');
  if (currentCanonicalId && target.id === currentCanonicalId) {
    return { action: 'already-active', targetId: target.id };
  }
  return { action: 'rollback', targetId: target.id, previousId: currentCanonicalId };
}

async function verifyRollbackLive(origin) {
  const base = new URL(origin);
  for (const pathname of ['/', '/login', '/account/runtime', '/account/connect']) {
    const res = await fetchPublishedAsset(new URL(pathname, base));
    assert.ok([200, 302].includes(res.status), `Post-rollback ${pathname} returned HTTP ${res.status}`);
    if (res.status === 200) {
      assertCommonHtmlSecurity(res, base, pathname);
    }
    await res.body?.cancel();
  }
  const catalog = await fetch(new URL('/.well-known/nimi-apps/home', base), {
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(catalog.status, 200, `Post-rollback /.well-known/nimi-apps/home returned HTTP ${catalog.status}`);
  await catalog.body?.cancel();
}

async function cloudflare(endpoint, method = 'GET') {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  assert.match(account || '', /^[a-f0-9]{32}$/u, 'Cloudflare account ID is required');
  assert.ok(token, 'Cloudflare API token is required');
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/pages/projects/${project}${endpoint}`, {
    method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json();
  if (!response.ok || body.success !== true) {
    throw new Error(`Cloudflare ${method} ${endpoint}: ${response.status} ${JSON.stringify(body.errors)}`);
  }
  return body.result;
}

async function fetchPublishedAsset(url, extraHeaders = {}) {
  const options = { redirect: 'manual', cache: 'no-store', headers: extraHeaders };
  let response = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
  // Pages can report a successful deployment before its assets reach the verifying edge.
  for (const wait of [1000, 2000, 4000, 8000, 16000]) {
    if (response.status !== 404) break;
    console.log(`${url.pathname}: Pages returned 404, retrying in ${wait / 1000}s`);
    await response.body?.cancel();
    await delay(wait);
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
  }
  return response;
}

function assertCommonHtmlSecurity(response, base, pathname, { allowSameOriginFrame = false } = {}) {
  assert.match(response.headers.get('content-type') || '', /text\/html/u);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), allowSameOriginFrame ? 'SAMEORIGIN' : 'DENY');
  assert.equal(
    response.headers.get('referrer-policy'),
    base.origin === 'https://nimi.ai' && pathname === '/account/connect' ? 'strict-origin' : 'no-referrer',
    `${pathname}: authorization form Origin or callback referrer policy changed`,
  );
  assert.equal(response.headers.get('set-cookie'), null, 'Static hosting must not set account cookies');
  if (base.hostname.endsWith('.pages.dev')) {
    assert.match(response.headers.get('content-security-policy') || '', /connect-src 'self'/u);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  }
}

async function verifyAccountRoutes(base, accountHtmlPath) {
  const accountHtml = await readFile(accountHtmlPath, 'utf8');
  const accountEntry = accountHtml.match(/<script\b[^>]*src="(\/(?:account-)?assets\/[^"]+\.js)"/u)?.[1];
  assert.ok(accountEntry, 'Account module entry is missing');
  const accountPaths = ['/login', '/register', '/account/recovery', '/account/runtime', '/account/connect'];
  for (const pathname of accountPaths) {
    const response = await fetchPublishedAsset(new URL(pathname, base));
    assert.equal(response.status, 200, `${pathname}: HTTP ${response.status}`);
    assertCommonHtmlSecurity(response, base, pathname);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    assert.ok(html.includes(accountEntry), `${pathname}: different account build`);
  }
  const asset = await fetchPublishedAsset(new URL(accountEntry, base));
  assert.equal(asset.status, 200, `${accountEntry}: HTTP ${asset.status}`);
  assert.match(asset.headers.get('content-type') || '', /javascript/u);
  assert.match(asset.headers.get('cache-control') || '', /immutable/u);
  return { accountEntry, accountPathsCount: accountPaths.length };
}

async function verifyComposedPortal(base, directory) {
  const routes = new Set(JSON.parse(await readFile(path.join(directory, 'routes.json'), 'utf8')));
  const { accountEntry, accountPathsCount } = await verifyAccountRoutes(base, path.join(directory, 'account.html'));

  const requiredPublicCandidates = [
    '/zh/',
    '/en/',
    '/zh/home/',
    '/en/home/',
    '/zh/apps/',
    '/en/apps/',
    '/zh/platform/',
    '/en/platform/',
    '/zh/developers/',
    '/en/developers/',
    '/zh/download/',
    '/en/download/',
    '/zh/code-signing/',
    '/en/code-signing/',
    '/zh/terms/',
    '/en/terms/',
    '/zh/privacy/',
    '/en/privacy/',
  ].filter((p) => routes.has(p));
  assert(requiredPublicCandidates.length >= 2, 'Composed routes.json missing localized homepages');

  for (const pathname of requiredPublicCandidates) {
    const response = await fetchPublishedAsset(new URL(pathname, base));
    assert.equal(response.status, 200, `${pathname}: HTTP ${response.status}`);
    assertCommonHtmlSecurity(response, base, pathname);
    await response.text();
  }

  // Root language negotiation redirect (must be private, no-store)
  const rootEn = await fetch(new URL('/', base), {
    redirect: 'manual',
    cache: 'no-store',
    headers: { 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(rootEn.status, 302, '/ should 302 redirect by negotiated language');
  assert.equal(rootEn.headers.get('location'), new URL('/en/', base).href);
  assert.match(rootEn.headers.get('cache-control') || '', /no-store/u);

  // Same-origin window.html frame policy check if present
  if (existsSync(path.join(directory, 'window.html'))) {
    const winRes = await fetchPublishedAsset(new URL('/window.html', base));
    assert.equal(winRes.status, 200, '/window.html: HTTP ' + winRes.status);
    assertCommonHtmlSecurity(winRes, base, '/window.html', { allowSameOriginFrame: true });
    assert.equal(winRes.headers.get('x-robots-tag'), 'noindex');
    await winRes.text();
  }

  // Retired 410 and /api 404 guards
  const gone = await fetch(new URL('/blueyard', base), { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  assert.equal(gone.status, 410, '/blueyard must return 410');
  const apiRes = await fetch(new URL('/api/auth/login', base), { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  assert.equal(apiRes.status, 404, '/api must return 404');

  if (base.hostname === 'nimi.ai') {
    for (const host of ['www.nimi.ai', 'web.nimi.ai']) {
      const pathname = '/account/runtime?lang=zh';
      const redirect = await fetch(`https://${host}${pathname}`, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
      assert.equal(redirect.status, 308);
      assert.equal(redirect.headers.get('location'), `${base.origin}${pathname}`);
    }
  }
  console.log(
    `Verified composed portal ${base.origin}: ${requiredPublicCandidates.length} public routes, ${accountPathsCount} account routes, and ${accountEntry}`,
  );
}

async function verifyLegacyPortal(base, directory) {
  const local = await readFile(path.join(directory, 'index.html'), 'utf8');
  const entry = local.match(/<script\b[^>]*src="(\/assets\/main-[^"]+\.js)"/u)?.[1];
  assert.ok(entry, 'Vite main entry is missing');
  const standaloneHtmlByPath = new Map([
    ['/home', 'home.html'],
    ['/apps', 'apps.html'],
    ['/platform', 'platform.html'],
    ['/developers', 'developers.html'],
    ['/download', 'download.html'],
    ['/code-signing', 'code-signing.html'],
    ['/terms', 'terms.html'],
    ['/privacy', 'privacy.html'],
  ]);
  const expectedScriptByPath = new Map();
  for (const [pathname, filename] of standaloneHtmlByPath) {
    const pageHtml = await readFile(path.join(directory, filename), 'utf8');
    const scriptSrc = pageHtml.match(/<script\b[^>]*src="(\/assets\/[^"]+\.js)"/u)?.[1];
    if (scriptSrc) expectedScriptByPath.set(pathname, scriptSrc);
  }
  const publicPaths = [
    '/',
    '/home',
    '/apps',
    '/apps/parentos',
    '/platform',
    '/developers',
    '/download',
    '/code-signing',
    '/terms',
    '/privacy',
  ];
  const accountPaths = ['/login', '/register', '/account/recovery', '/account/runtime', '/account/connect'];
  const paths = [...publicPaths, ...accountPaths];
  for (const pathname of paths) {
    const response = await fetchPublishedAsset(new URL(pathname, base));
    assert.equal(response.status, 200, `${pathname}: HTTP ${response.status}`);
    assertCommonHtmlSecurity(response, base, pathname);
    const html = await response.text();
    const expectedScript = expectedScriptByPath.get(pathname) ?? (standaloneHtmlByPath.has(pathname) ? null : entry);
    if (expectedScript) assert.ok(html.includes(expectedScript), `${pathname}: different build`);
    if (pathname.startsWith('/account') || ['/login', '/register'].includes(pathname)) {
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  }
  const asset = await fetchPublishedAsset(new URL(entry, base));
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') || '', /javascript/u);
  assert.match(asset.headers.get('cache-control') || '', /immutable/u);
  if (base.hostname === 'nimi.ai') {
    for (const host of ['www.nimi.ai', 'web.nimi.ai']) {
      const pathname = '/account/runtime?lang=zh';
      const redirect = await fetch(`https://${host}${pathname}`, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
      assert.equal(redirect.status, 308);
      assert.equal(redirect.headers.get('location'), `${base.origin}${pathname}`);
    }
  }
  console.log(`Verified ${base.origin}: ${paths.length} HTML routes and ${entry}`);
}

export async function verify(origin, directory, options = {}) {
  const base = new URL(origin);
  assert.equal(base.protocol, 'https:');
  assert.ok(
    ['nimi.ai', 'nimi-6jb.pages.dev'].includes(base.hostname)
      || /^[a-z0-9-]+\.nimi-6jb\.pages\.dev$/u.test(base.hostname),
  );
  const isComposed = existsSync(path.join(directory, 'routes.json'))
    && existsSync(path.join(directory, 'account.html'))
    && !existsSync(path.join(directory, 'home.html'));
  if (options.requireComposed) {
    assert.ok(isComposed, 'Production Web release requires a composed Creative Public Web + Account Web bundle');
  }
  if (isComposed) {
    await verifyComposedPortal(base, directory);
  } else {
    await verifyLegacyPortal(base, directory);
  }
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isCliEntry) {
  if (command === 'verify') {
    await verify(value, dist, { requireComposed });
  } else if (command === 'preflight') {
    // Usage: cloudflare-release.mjs preflight <portal-tag> <composed-tree-sha256> [expected-prev-uuid]
    const remoteProject = await cloudflare('');
    const decision = evaluateProductionPreflight({
      remoteProject,
      requestedTag: value,
      requestedTreeSha256: dist,
      expectedPreviousDeploymentId: extraArg,
    });
    console.log(JSON.stringify(decision));
  } else if (command === 'deployment') {
    const records = (await readFile(value, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    const deployed = records.findLast((record) => record.type === 'pages-deploy-detailed');
    assert.equal(deployed?.pages_project, project);
    const remote = await cloudflare(`/deployments/${deployed.deployment_id}`);
    assert.equal(remote.latest_stage?.status, 'success', 'Deployment is not confirmed successful');
    assert.equal(remote.url, deployed.url);
    await verify(remote.url, dist, { requireComposed });
    console.log(`Deployment ${remote.id}; source ${remote.deployment_trigger.metadata.commit_hash}; ${remote.environment}`);
  } else if (command === 'rollback') {
    assert.match(value || '', DEPLOYMENT_UUID, 'Exact deployment UUID is required');
    const target = await cloudflare(`/deployments/${value}`);
    const current = await cloudflare('');
    const plan = validateRollbackTarget({
      target,
      currentCanonicalId: current.canonical_deployment?.id || '',
    });
    if (plan.action === 'already-active') {
      console.log(`Production already serves deployment ${value}; verifying live origin`);
      await verifyRollbackLive('https://nimi.ai');
    } else {
      console.log(`Rolling back ${plan.previousId} to ${target.id}; source ${target.deployment_trigger?.metadata?.commit_hash || 'unknown'}`);
      await cloudflare(`/deployments/${value}/rollback`, 'POST');
      const after = await cloudflare('');
      assert.equal(after.canonical_deployment.id, value);
      await verifyRollbackLive('https://nimi.ai');
      console.log(`Production now serves deployment ${value} (previous: ${plan.previousId})`);
    }
  } else {
    throw new Error(
      'Usage: cloudflare-release.mjs verify <https-origin> [dist] [--require-composed] | preflight <portal-tag> <tree-sha256> [expected-prev-uuid] | deployment <wrangler-output-jsonl> [dist] [--require-composed] | rollback <deployment-uuid>',
    );
  }
}
