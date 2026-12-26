import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import {
  evaluateProductionPreflight,
  validateRollbackTarget,
  verify as verifyCloudflareRelease,
} from '../apps/web/scripts/cloudflare-release.mjs';
import {
  buildComposedHeaders,
  buildComposedRoutesJson,
  composeOfficialWeb,
  validateCreativePublicDist,
} from './release/compose-official-web.mjs';
import { startComposedPreviewServer } from './release/preview-composed-web.mjs';
import {
  assertComposedProductionLock,
  evaluatePortalReleaseAdmission,
} from './release/web-promotion.mjs';

const sha256 = (content) => createHash('sha256').update(content).digest('hex');

function writeFixtureFile(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return sha256(fs.readFileSync(full));
}

function createSyntheticCandidate(rootDir, { extraFiles = {}, tag = 'w1-synthetic' } = {}) {
  const candidateDir = path.join(rootDir, 'candidate');
  const distDir = path.join(candidateDir, 'dist');
  const routes = ['/zh/', '/en/', '/zh/philosophy/', '/en/philosophy/', '/zh/apps/open-notebook/', '/en/apps/open-notebook/'];
  const storefront = '<html><head><title>Apps</title><meta property="og:title" content=""><meta property="og:url" content=""><link rel="canonical" href=""></head>' +
    '<body><h1 data-store="name"></h1><p data-store="summary"></p><img data-store="cover"><img data-store="icon">' +
    '<a data-store="desktop">Home</a><a data-store="web">Web</a><p data-store="versions"></p><div data-store="introduction"></div>' +
    '<a data-store="included">Included</a><p data-store="bundle"></p><b data-store="age"></b>' +
    '<p data-store="declaration"></p><pre data-store="profiles"></pre>' +
    '<script type="application/json" id="store-product"></script></body></html>';
  const distEntries = {
    '_storefront/zh.tpl': storefront,
    '_storefront/en.tpl': storefront,
    'routes.json': JSON.stringify(routes, null, 2),
    'index.html': '<!doctype html><html lang="zh"><title>Fallback</title></html>',
    '404.html': '<!doctype html><html><body>Not Found 404</body></html>',
    'window.html': '<!doctype html><html><body>Demo Island Frame</body></html>',
    'zh/index.html': '<!doctype html><html lang="zh"><body>首页</body></html>',
    'en/index.html': '<!doctype html><html lang="en"><body>Home</body></html>',
    'zh/philosophy/index.html': '<!doctype html><html lang="zh"><body>哲学</body></html>',
    'en/philosophy/index.html': '<!doctype html><html lang="en"><body>Philosophy</body></html>',
    'zh/apps/open-notebook/index.html': '<!doctype html><html lang="zh"><body>笔记本</body></html>',
    'en/apps/open-notebook/index.html': '<!doctype html><html lang="en"><body>Open Notebook</body></html>',
    'texts/zh/philosophy.md': '# Nimi 哲学\n\n锚点正文。\n',
    'experience-assets/island-1234abcd.js': 'export const demo = true;\n',
    'exhibits/everyday.js': 'export const everyday = 1;\n',
    'exhibits/readers.js': 'export const readers = 1;\n',
    'exhibits/exhibits-abcd1234.js': 'export const hashedExhibit = 1;\n',
    'demo/sample.mp3': '0123456789abcdef',
    ...extraFiles,
  };

  const sums = [];
  for (const [rel, body] of Object.entries(distEntries).sort(([a], [b]) => a.localeCompare(b))) {
    const digest = writeFixtureFile(distDir, rel, body);
    sums.push(`${digest}  dist/${rel}`);
  }
  writeFixtureFile(
    candidateDir,
    'manifest.json',
    JSON.stringify(
      {
        schema: 'nimi-web-public-candidate/v1',
        tag,
        origins: {
          siteOrigin: 'https://nimi.ai',
          accountOrigin: 'https://nimi.ai',
          docsOrigin: 'https://docs.nimi.ai',
        },
        creativeSource: { gitCommit: 'd'.repeat(40) },
        engineeringBasis: { publicStorefrontRevision: 'a'.repeat(64) },
        manuscripts: { revision: 1 },
        summary: { treeSha256: 'b'.repeat(64) },
      },
      null,
      2,
    ),
  );
  writeFixtureFile(candidateDir, 'SHA256SUMS', sums.join('\n') + '\n');

  const accountDir = path.join(rootDir, 'dist-account');
  writeFixtureFile(
    accountDir,
    'account.html',
    '<!doctype html><html><body><div id="root"></div><script type="module" src="/account-assets/account-feedbead.js"></script></body></html>',
  );
  writeFixtureFile(accountDir, 'account-assets/account-feedbead.js', 'console.log("trusted-account");\n');
  writeFixtureFile(accountDir, 'account-assets/account-feedbead.js.map', '{"version":3}');

  return { candidateDir, distDir, accountDir };
}

test('composeOfficialWeb validates candidate SHA256SUMS, fixes unhashed /exhibits/*.js cache headers, and serves end-to-end HTTP preview', async () => {
  const headersText = buildComposedHeaders();
  assert.ok(!headersText.includes('/exhibits/*'), '_headers must not force blanket 1-year immutable on unhashed /exhibits/*');
  const routesConfig = JSON.parse(buildComposedRoutesJson());
  assert.ok(!routesConfig.exclude.includes('/exhibits/*'), '_routes.json must route /exhibits/* through _worker.js');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-web-test-'));
  try {
    const { candidateDir, accountDir } = createSyntheticCandidate(tempRoot);
    const outDir = path.join(tempRoot, 'dist-integrated');
    const result = composeOfficialWeb({
      creativeDistDir: candidateDir,
      accountDistDir: accountDir,
      outDir,
      withdrawn: ['/zh/apps/retired-item/'],
      provenance: { mainSourceRevision: 'c'.repeat(40) },
    });

    assert.equal(result.routeCount, 6);
    assert.equal(result.provenance.creativeVersion, 'w1-synthetic');
    assert.equal(result.provenance.creativeSourceRevision, 'd'.repeat(40));
    assert.equal(fs.existsSync(path.join(outDir, 'account-assets/account-feedbead.js.map')), false);

    const handle = await startComposedPreviewServer({ distDir: outDir, port: 0 });
    try {
      // Unhashed /exhibits/everyday.js and /exhibits/readers.js must revalidate, while hashed chunks stay immutable
      for (const unhashed of ['/exhibits/everyday.js', '/exhibits/readers.js']) {
        const res = await fetch(`${handle.origin}${unhashed}`);
        assert.equal(res.status, 200, unhashed);
        assert.equal(res.headers.get('cache-control'), 'public, max-age=0, must-revalidate', unhashed);
      }
      const hashedExhibit = await fetch(`${handle.origin}/exhibits/exhibits-abcd1234.js`);
      assert.equal(hashedExhibit.status, 200);
      assert.equal(hashedExhibit.headers.get('cache-control'), 'public, max-age=31536000, immutable');

      const rootRedirect = await fetch(`${handle.origin}/`, {
        redirect: 'manual',
        headers: { 'Accept-Language': 'en-US' },
      });
      assert.equal(rootRedirect.status, 302);
      assert.equal(rootRedirect.headers.get('location'), `${handle.origin}/en/`);

      const accountRes = await fetch(`${handle.origin}/account/runtime?code=123`);
      assert.equal(accountRes.status, 200);
      assert.equal(accountRes.headers.get('cache-control'), 'no-store');
      assert.equal(accountRes.headers.get('x-frame-options'), 'DENY');
      assert.match(await accountRes.text(), /account-feedbead\.js/u);

      const windowRes = await fetch(`${handle.origin}/window.html`);
      assert.equal(windowRes.status, 200);
      assert.equal(windowRes.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.match(windowRes.headers.get('content-security-policy') || '', /frame-ancestors 'self'/u);

      const mdRes = await fetch(`${handle.origin}/texts/zh/philosophy.md`);
      assert.equal(mdRes.status, 200);
      assert.equal(mdRes.headers.get('content-type'), 'text/markdown; charset=utf-8');

      const rangeRes = await fetch(`${handle.origin}/demo/sample.mp3`, {
        headers: { Range: 'bytes=4-9' },
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(await rangeRes.text(), '456789');

      const missingRes = await fetch(`${handle.origin}/nonexistent-route`);
      assert.equal(missingRes.status, 404);
      assert.match(await missingRes.text(), /Not Found 404/u);
    } finally {
      await handle.close();
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('composed Worker renders live and existing slugs, escapes untrusted text and excludes unpublished actions', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-store-test-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const { candidateDir, distDir, accountDir } = createSyntheticCandidate(tempRoot);
  const outDir = path.join(tempRoot, 'composed');
  composeOfficialWeb({ creativeDistDir: candidateDir, accountDistDir: accountDir, outDir });
  const template = path.join(distDir, '_storefront/zh.tpl');
  fs.writeFileSync(template, fs.readFileSync(template, 'utf8').replace('data-store="declaration"', ''));
  assert.throws(() => validateCreativePublicDist(distDir), /Missing storefront slot declaration/u);
  fs.unlinkSync(template);
  assert.throws(() => validateCreativePublicDist(distDir), /Missing Creative storefront template/u);
  const appHost = { fetch(request) {
    const url = new URL(request.url);
    const slug = url.pathname.split('/').at(-1);
    if (slug === 'retired') return new Response(null, { status: 410 });
    if (slug === 'missing') return new Response(null, { status: 404 });
    const selected = url.searchParams.get('version');
    const split = slug === 'mixed' || slug === 'split-loading';
    const desktop = slug !== 'bundle' && slug !== 'web-only';
    const pending = slug === 'loading' || (slug === 'split-loading' && selected);
    const adult = { intended_audience: 'adult', content_descriptors: ['violence', '</pre><script>alert(5)</script>'] };
    return Response.json({
      schema_version: 2, revision: 'a'.repeat(64), slug, app_id: 'io.test.' + slug,
      has_storefront: true, detail_status: pending ? 'pending' : desktop ? 'published' : 'storefront_only',
      names: { zh: '新商品', en: 'New </script><script>alert(1)</script>' }, summaries: { en: '<img onerror=alert(2)>' },
      storefront: { locales: { en: { introduction_markdown: '<button onclick=alert(3)>' } } },
      web: slug === 'bundle' ? null : {
        client_id: 'io.test.web', version: '1.0.0',
        url: ['homebox', 'open-notebook'].includes(slug) ? 'https://elsewhere.invalid/' : 'https://' + slug + '.nimi.xyz/',
        safety_profile: slug === 'web-only' ? adult : null,
      },
      pc_target_releases: desktop ? {
        'windows-x86_64': { version: '1.2.0' },
        ...(split ? { 'macos-aarch64': { version: '1.1.0' } } : {}),
      } : {},
      technical: desktop ? { version: selected ?? '1.2.0', safety_profile: selected === '1.1.0' ? adult : null } : null,
      bundled_target: slug === 'bundle' ? {
        bundled_in: 'nimi-home-desktop', min_host_version: '0.4.0',
        installers: [{ target: 'macos-arm64', version: '0.4.1', url: 'https://install.nimi.ai/download.pkg' }],
      } : null,
    });
  } };
  const handle = await startComposedPreviewServer({ distDir: outDir, port: 0, appHost });
  t.after(() => handle.close());
  for (const slug of ['homebox', 'open-notebook']) {
    const response = await fetch(handle.origin + '/apps/' + slug + '?lang=en');
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /New &lt;\/script/u);
    assert.doesNotMatch(html, /<script>alert|<img onerror|<button onclick|elsewhere\.invalid/u);
    assert.ok(html.includes('https://nimi.ai/en/apps/' + slug + '/'));
    assert.ok(html.includes('/en/download/?app=' + slug));
    const data = JSON.parse(html.match(/id="store-product">([^<]+)<\/script>/u)[1]);
    assert.equal(data.slug, slug);
    assert.equal(data.web, null);
    const zh = await fetch(handle.origin + '/zh/apps/' + slug + '/');
    assert.match(await zh.text(), /<h1 data-store="name">新商品<\/h1>/u);
  }
  const mixed = await (await fetch(handle.origin + '/en/apps/mixed/')).text();
  assert.match(mixed, /Windows x64\) v1\.2\.0 · No publisher declaration/u);
  assert.match(mixed, /macOS arm64\) v1\.1\.0 \(18\+\) · Declared by the publisher/u);
  assert.match(mixed, /Web v1\.0\.0 · No publisher declaration/u);
  assert.match(mixed, /<b data-store="age">18\+<\/b>/u);
  assert.match(mixed, /violence[\s\S]*&lt;\/pre&gt;/u);
  assert.doesNotMatch(mixed, /<script>alert/u);
  const web = await (await fetch(handle.origin + '/zh/apps/web-only/')).text();
  assert.match(web, /网页版 v1\.0\.0 \(18\+\) · 发行方已声明/u);
  assert.match(web, /href="https:\/\/web-only\.nimi\.xyz\/"/u);
  assert.doesNotMatch(web, /download\/\?app=|桌面版/u);
  const bundle = await (await fetch(handle.origin + '/en/apps/bundle/')).text();
  assert.match(bundle, /macOS arm64 · Nimi Home v0\.4\.1 \(included\)/u);
  assert.match(bundle, /Requires Nimi Home v0\.4\.0 or later/u);
  assert.match(bundle, /data-store="included" href="\/en\/download\/\?app=bundle"/u);
  assert.doesNotMatch(bundle, /Windows|data-store="desktop"|data-store="web"|data-store="age"/u);
  for (const [slug, expected] of [['retired', 410], ['missing', 404], ['loading', 503], ['split-loading', 503]]) {
    const res = await fetch(handle.origin + '/en/apps/' + slug + '/');
    assert.equal(res.status, expected);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await res.text(), /href=/u);
  }
});

test('composeOfficialWeb rejects forbidden Creative boundary files, tampered SHA256SUMS, and symlinks', () => {
  for (const forbiddenRel of [
    '_worker.js',
    '_headers',
    '_routes.json',
    'account.html',
    'account-assets/hijack.js',
    'login/index.html',
    'account/index.html',
    'api/index.html',
    '.well-known/nimi-apps',
    'leak.js.map',
  ]) {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-web-forbidden-'));
    try {
      const { distDir } = createSyntheticCandidate(tempRoot, {
        extraFiles: { [forbiddenRel]: 'forbidden' },
      });
      assert.throws(() => validateCreativePublicDist(distDir), /Forbidden or trusted-boundary file/u, forbiddenRel);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }

  const tamperRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-web-tamper-'));
  try {
    const { candidateDir, distDir, accountDir } = createSyntheticCandidate(tamperRoot);
    fs.writeFileSync(path.join(distDir, 'zh/index.html'), '<!doctype html><html>tampered</html>');
    assert.throws(
      () =>
        composeOfficialWeb({
          creativeDistDir: candidateDir,
          accountDistDir: accountDir,
          outDir: path.join(tamperRoot, 'out'),
        }),
      /SHA-256 mismatch/u,
    );

    fs.symlinkSync(path.join(distDir, 'index.html'), path.join(distDir, 'evil-link.html'));
    assert.throws(() => validateCreativePublicDist(distDir), /symlinks/u);
  } finally {
    fs.rmSync(tamperRoot, { recursive: true, force: true });
  }
});

test('CI workflows decouple main pushes from deployment and enforce protected portal-production tag gating', () => {
  const ci = parseYaml(fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  assert.equal(ci.jobs['deploy-web'], undefined, 'ci.yml must never automatically call deploy-web on main pushes');

  const deployWeb = parseYaml(fs.readFileSync(new URL('../.github/workflows/deploy-web.yml', import.meta.url), 'utf8'));
  assert.equal(deployWeb.on.workflow_call, undefined, 'deploy-web.yml must not expose workflow_call');
  assert.deepEqual(deployWeb.on.push, { tags: ['portal/v*'] });
  assert.equal(deployWeb.on.workflow_dispatch.inputs.deploy_target.default, 'verify-only');
  assert.equal(deployWeb.on.workflow_dispatch.inputs.publish, undefined);
  assert.equal(deployWeb.jobs['deploy-production'].environment, 'portal-production');
  assert.equal(deployWeb.jobs['deploy-production'].concurrency['cancel-in-progress'], false);
  assert.equal(deployWeb.jobs.rollback.environment, 'portal-production');
  assert.equal(deployWeb.jobs.rollback.concurrency['cancel-in-progress'], false);
});

test('credential-free simulation: blocks main pushes, portal/v1.0.0 baseline, bad archives, wrong branches, unapproved runs, legacy artifacts, and bad rollbacks', async () => {
  const validLock = {
    schema: 2,
    mode: 'composed',
    creative: {
      tag: 'web/v1.0.0',
      sourceRevision: 'e'.repeat(40),
      archiveUrl: 'https://github.com/nimiplatform/nimi-creative/releases/download/web/v1.0.0/web-v1.0.0.tar.gz',
      archiveSha256: 'a'.repeat(64),
      candidateTreeSha256: 'b'.repeat(64),
      routesSha256: 'f'.repeat(64),
    },
  };
  const validSha = '9'.repeat(40);

  // 1. Ordinary branch push is rejected
  assert.throws(
    () =>
      evaluatePortalReleaseAdmission({
        event: 'push',
        refType: 'branch',
        refName: 'main',
        headSha: validSha,
        tagSha: validSha,
        isMainAncestor: true,
        lock: validLock,
        productionApprovalEnabled: true,
      }),
    /Ordinary branch pushes/u,
  );

  // 2. Baseline tag portal/v1.0.0 is permanently excluded across push, manual dispatch, and rerun
  for (const [event, extra] of [
    ['push', { refType: 'tag', refName: 'portal/v1.0.0' }],
    ['workflow_dispatch', { dispatchTag: 'portal/v1.0.0', deployTarget: 'verify-only' }],
    ['workflow_dispatch', { dispatchTag: 'portal/v1.0.0', deployTarget: 'production' }],
  ]) {
    assert.throws(
      () =>
        evaluatePortalReleaseAdmission({
          event,
          ...extra,
          headSha: validSha,
          tagSha: validSha,
          isMainAncestor: true,
          lock: validLock,
          productionApprovalEnabled: true,
        }),
      /permanently excluded/u,
    );
  }

  // 3. Invalid tag formats, wrong repository, and non-mainline commits are rejected
  for (const badTag of ['v1.0.1', 'web/v1.0.1', 'docs/v1.0.1', 'portal/v01.0.1', 'portal/v1.0', 'main']) {
    assert.throws(
      () =>
        evaluatePortalReleaseAdmission({
          event: 'workflow_dispatch',
          dispatchTag: badTag,
          deployTarget: 'verify-only',
          headSha: validSha,
          tagSha: validSha,
          isMainAncestor: true,
          lock: validLock,
        }),
      /Invalid portal release tag/u,
    );
  }
  assert.throws(
    () =>
      evaluatePortalReleaseAdmission({
        repository: 'fork/nimi',
        event: 'push',
        refType: 'tag',
        refName: 'portal/v1.0.1',
        headSha: validSha,
        tagSha: validSha,
        isMainAncestor: true,
        lock: validLock,
        productionApprovalEnabled: true,
      }),
    /restricted to nimiplatform\/nimi/u,
  );
  assert.throws(
    () =>
      evaluatePortalReleaseAdmission({
        event: 'push',
        refType: 'tag',
        refName: 'portal/v1.0.1',
        headSha: validSha,
        tagSha: validSha,
        isMainAncestor: false,
        lock: validLock,
        productionApprovalEnabled: true,
      }),
    /not reachable on origin\/main/u,
  );

  // 4. Unpinned, pending, or mutable /latest/ Creative locks are rejected
  assert.throws(() => assertComposedProductionLock({ schema: 2, mode: 'pending-web-release', creative: {} }), /mode="composed"/u);
  assert.throws(
    () =>
      assertComposedProductionLock({
        ...validLock,
        creative: {
          ...validLock.creative,
          archiveUrl: 'https://github.com/nimiplatform/nimi-creative/releases/latest/download/web-v1.0.0.tar.gz',
        },
      }),
    /immutable Creative GitHub Release asset URL/u,
  );

  // 5. Unapproved production / disabled preview is blocked; verify-only and approved production pass
  assert.throws(
    () =>
      evaluatePortalReleaseAdmission({
        event: 'push',
        refType: 'tag',
        refName: 'portal/v1.0.1',
        headSha: validSha,
        tagSha: validSha,
        isMainAncestor: true,
        lock: validLock,
        productionApprovalEnabled: false,
      }),
    /PORTAL_PRODUCTION_ENABLED=true/u,
  );
  const verifyOnlyDecision = evaluatePortalReleaseAdmission({
    event: 'workflow_dispatch',
    dispatchTag: 'portal/v1.0.1',
    deployTarget: 'verify-only',
    headSha: validSha,
    tagSha: validSha,
    isMainAncestor: true,
    lock: validLock,
    productionApprovalEnabled: false,
  });
  assert.equal(verifyOnlyDecision.deployTarget, 'verify-only');
  assert.equal(verifyOnlyDecision.portalVersion, '1.0.1');

  // 6. Duplicate rerun skips identical deployment; version/tree/UUID conflicts fail closed
  const baseProject = {
    name: 'nimi',
    production_branch: 'main',
    deployment_configs: {
      production: { services: { APP_HOST: { service: 'nimi-hosted-web' } } },
      preview: { services: {} },
    },
    canonical_deployment: {
      id: '11111111-2222-3333-4444-555555555555',
      deployment_trigger: {
        metadata: { commit_message: `portal/v1.0.1 tree ${'a'.repeat(64)}` },
      },
    },
  };
  const skipDup = evaluateProductionPreflight({
    remoteProject: baseProject,
    requestedTag: 'portal/v1.0.1',
    requestedTreeSha256: 'a'.repeat(64),
  });
  assert.equal(skipDup.action, 'skip-identical');

  assert.throws(
    () =>
      evaluateProductionPreflight({
        remoteProject: baseProject,
        requestedTag: 'portal/v1.0.1',
        requestedTreeSha256: 'b'.repeat(64),
      }),
    /different tree/u,
  );
  assert.throws(
    () =>
      evaluateProductionPreflight({
        remoteProject: baseProject,
        requestedTag: 'portal/v1.0.1',
        requestedTreeSha256: 'a'.repeat(64),
        expectedPreviousDeploymentId: '99999999-2222-3333-4444-555555555555',
      }),
    /changed during approval/u,
  );
  assert.throws(
    () =>
      evaluateProductionPreflight({
        remoteProject: {
          ...baseProject,
          canonical_deployment: {
            id: '11111111-2222-3333-4444-555555555555',
            deployment_trigger: { metadata: { commit_message: `portal/v1.0.2 tree ${'c'.repeat(64)}` } },
          },
        },
        requestedTag: 'portal/v1.0.1',
        requestedTreeSha256: 'a'.repeat(64),
      }),
    /serves newer portal\/v1\.0\.2/u,
  );

  // 7. Legacy non-composed artifacts and preview/failed rollback targets are rejected
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-artifact-'));
  try {
    fs.writeFileSync(path.join(legacyDir, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(legacyDir, 'home.html'), '<html></html>');
    await assert.rejects(
      () => verifyCloudflareRelease('https://nimi.ai', legacyDir, { requireComposed: true }),
      /requires a composed Creative Public Web/u,
    );
  } finally {
    fs.rmSync(legacyDir, { recursive: true, force: true });
  }

  assert.throws(
    () =>
      validateRollbackTarget({
        target: {
          id: '22222222-3333-4444-5555-666666666666',
          environment: 'preview',
          latest_stage: { status: 'success' },
        },
      }),
    /Preview deployment UUID is never a valid production rollback target/u,
  );
  assert.throws(
    () =>
      validateRollbackTarget({
        target: {
          id: '22222222-3333-4444-5555-666666666666',
          environment: 'production',
          latest_stage: { status: 'failure' },
        },
      }),
    /deployed successfully/u,
  );
});
