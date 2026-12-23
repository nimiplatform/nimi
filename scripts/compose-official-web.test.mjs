import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeOfficialWeb, validateCreativePublicDist } from './release/compose-official-web.mjs';
import { startComposedPreviewServer } from './release/preview-composed-web.mjs';
import { assertComposedProductionLock } from './release/web-promotion.mjs';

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
  const distEntries = {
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

test('composeOfficialWeb validates candidate SHA256SUMS, strips sourcemaps, injects PORTAL_CONFIG, and serves end-to-end HTTP preview', async () => {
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
    assert.equal(fs.existsSync(path.join(outDir, '_worker.js')), true);
    assert.equal(fs.existsSync(path.join(outDir, '_headers')), true);
    assert.equal(fs.existsSync(path.join(outDir, '_routes.json')), true);

    const handle = await startComposedPreviewServer({ distDir: outDir, port: 0 });
    try {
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
      assert.match(await mdRes.text(), /Nimi 哲学/u);

      const rangeRes = await fetch(`${handle.origin}/demo/sample.mp3`, {
        headers: { Range: 'bytes=4-9' },
      });
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get('content-range'), 'bytes 4-9/16');
      assert.equal(await rangeRes.text(), '456789');

      const etag = mdRes.headers.get('etag');
      assert.ok(etag);
      const notModified = await fetch(`${handle.origin}/texts/zh/philosophy.md`, {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(notModified.status, 304);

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

test('assertComposedProductionLock blocks pending-w1 and unpinned archive overrides from promoting to production', () => {
  assert.throws(
    () => assertComposedProductionLock({ mode: 'pending-w1', creative: {} }),
    /mode="composed"/u,
  );
  assert.throws(
    () =>
      assertComposedProductionLock(
        {
          mode: 'composed',
          creative: {
            archiveUrl: 'https://github.com/nimiplatform/nimi/releases/download/web-v1/web.tar.gz',
            archiveSha256: 'a'.repeat(64),
          },
        },
        { creativeArchiveOverride: 'https://example.com/override.tar.gz' },
      ),
    /unpinned creative_archive_url/u,
  );
  assert.doesNotThrow(() =>
    assertComposedProductionLock({
      mode: 'composed',
      creative: {
        archiveUrl: 'https://github.com/nimiplatform/nimi/releases/download/web-v1/web.tar.gz',
        archiveSha256: 'a'.repeat(64),
      },
    }),
  );
});
