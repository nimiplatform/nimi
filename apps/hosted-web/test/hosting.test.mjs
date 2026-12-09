import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { writeNimiAppArchive } from '../../../app-tools/lib/app-pack.mjs';
import { compareSemverDesc, migrateStorefrontSchema, reconcilePolicies, publishProduct } from '../publish.mjs';
import { serveHostedWeb } from '../worker.mjs';

const here = fileURLToPath(new URL('../', import.meta.url));

function makeTestWebp(width, height) {
  const payload = Buffer.alloc(6);
  payload[0] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  payload.writeUInt32LE(bits >>> 0, 1);
  const chunk = Buffer.alloc(8);
  chunk.write('VP8L', 0, 'ascii');
  chunk.writeUInt32LE(payload.length, 4);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunk, payload]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

async function seedV2Catalog(db, slugs, rev = 'a'.repeat(64), commit = 'b'.repeat(40)) {
  await db
    .prepare('INSERT OR REPLACE INTO storefront_active_catalog(singleton,revision,registry_commit) VALUES(1,?,?)')
    .bind(rev, commit)
    .run();
  await db
    .prepare('INSERT OR REPLACE INTO storefront_taxonomy(revision,document_json) VALUES(?,?)')
    .bind(rev, JSON.stringify({ schema_version: 2, genres: [], tags: [] }))
    .run();
  await db
    .prepare('INSERT OR REPLACE INTO storefront_home(revision,document_json) VALUES(?,?)')
    .bind(rev, JSON.stringify({ hero_spotlight: [], shelves: [] }))
    .run();
  for (const [rank, slug] of slugs.entries()) {
    const appId = 'test.' + slug;
    const card = {
      app_id: appId,
      slug,
      publisher_id: null,
      display_name: slug,
      names: { en: slug, zh: slug },
      taglines: { en: slug, zh: slug },
      summaries: { en: slug, zh: slug },
      default_locale: 'en',
      origin: 'community',
      upstream: null,
      distribution_modes: ['hosted-web'],
      bundled_target: null,
      pc_targets: [],
      pc_target_releases: {},
      capabilities: [],
      primary_genre: 'creation',
      secondary_genres: [],
      tag_ids: [],
      accent_color: '#1476d4',
      surface_tone: 'light',
      has_storefront: true,
      active_revision: 1,
      updated_at: '2026-11-01T00:00:00Z',
      published_at: '2026-11-01T00:00:00Z',
      blocked: false,
      media: null,
      license: 'MIT',
      repository: 'https://github.com/test/' + slug,
      safety_summary: null,
    };
    await db
      .prepare(
        'INSERT OR REPLACE INTO storefront_products_v2(revision,app_id,slug,publisher_id,primary_genre,featured_rank,updated_at,sort_name,search_text,genres_json,tags_json,modes_json,card_json,detail_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .bind(rev, appId, slug, null, 'creation', rank, card.updated_at, slug, slug, '["creation"]', '[]', '["hosted-web"]', JSON.stringify(card), `storefront-docs/${appId}/storefront-1.json`)
      .run();
  }
}

test('one gateway stages immutable assets, switches and rolls back versions, and preserves suspension and tenant isolation', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-hosted-registry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bundle = await build({
    entryPoints: [path.join(here, 'worker.mjs')],
    bundle: true,
    format: 'esm',
    write: false,
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'hosted-web',
          modules: true,
          script: bundle.outputFiles[0].text,
          compatibilityDate: '2026-08-01',
          d1Databases: ['DB'],
          r2Buckets: ['ASSETS_BUCKET'],
          bindings: { NIMI_REALM_URL: 'https://realm.example', NIMI_ISOLATED_WEB_APPS: ' test.alpha , test.other ' },
          outboundService(request) {
            assert.equal(request.headers.get('cookie'), null);
            const origin = 'https://alpha.nimi.xyz';
            if (request.headers.get('origin') === origin) {
              const identity = {
                appId: 'test.alpha', clientId: 'test.alpha.web', accountId: 'alpha', displayName: 'Alpha',
                contextId: 'context-a', expiresAt: '2099-01-02T00:00:00Z', realmEnvironmentId: 'production',
              };
              const p = new URL(request.url).pathname;
              if (p.endsWith('/token')) return Response.json({ ...identity, contextToken: 'X'.repeat(43) });
              assert.equal(request.headers.get('authorization'), 'Bearer ' + 'X'.repeat(43));
              if (p.endsWith('/context')) {
                return Response.json({
                  ...identity, primary: null, stunUrls: [],
                  source: { kind: 'web', role: 'app', appId: identity.appId, clientId: identity.clientId, origin, redirectUri: origin + '/', sourceRevision: 1 },
                });
              }
              return Response.json({ ended: true });
            }
            return Response.json({ test: 'realm' });
          },
        },
        {
          name: 'portal',
          modules: true,
          script: await readFile(path.join(here, '../web/public/_worker.js'), 'utf8'),
          compatibilityDate: '2026-08-01',
          serviceBindings: { APP_HOST: 'hosted-web' },
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB'),
    bucket = await mf.getR2Bucket('ASSETS_BUCKET');
  for (const stmt of (await readFile(path.join(here, 'schema.sql'), 'utf8')).split(/\n(?=CREATE )/u))
    await db.prepare(stmt).run();
  await db
    .prepare(
      "INSERT INTO platform_shell_state(singleton,active_version,active_shell_digest,active_preload_digest,canary_version,canary_shell_digest,canary_preload_digest,canary_slugs_json,updated_at) VALUES(1,'1.0.0',?,?,NULL,NULL,NULL,'[]','2026-01-01T00:00:00Z')",
    )
    .bind('a'.repeat(64), 'b'.repeat(64))
    .run();
  const store = {
    query: (sql, ...params) =>
      db
        .prepare(sql)
        .bind(...params)
        .all(),
    put: (key, bytes) => bucket.put(key, bytes),
  };
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  const write = async (name, data) => {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data));
  };
  const bodies = new Map();
  async function product(slug, version, paused = false, blocked = false, { spaOnly = false } = {}) {
    const id = 'test.' + slug,
      stem = 'products/' + id;
    const info = {
      app_id: id,
      client_id: id + '.web',
      version,
      shell_bootstrap: {
        appId: id,
        slug,
        clientId: id + '.web',
        displayName: slug,
        accessMode: 'auth-required',
        surfaceTone: 'auto',
        aiSlots: [],
        remoteAccess: { mode: 'direct' },
      },
    };
    const files = [
      { name: 'index.html', bytes: 'entry-' + slug + '-' + version },
      ...(!spaOnly
        ? [
            { name: 'reader.html', bytes: 'reader-' + slug + '-' + version },
            { name: 'guide/index.html', bytes: 'guide-' + slug + '-' + version },
          ]
        : []),
      { name: 'nimi-web-bundle.json', bytes: JSON.stringify(info) },
      { name: '_releases/' + version + '/assets/lazy.js', bytes: slug + '-' + version },
    ];
    const zip = writeNimiAppArchive(files);
    const digest = createHash('sha256').update(zip).digest('hex');
    bodies.set(slug + '/' + version, zip);
    await write(stem + '/product.json', {
      app_id: id,
      slug,
      display_name: slug,
      publisher: 'test',
      repository: 'https://github.com/test/' + slug,
      license: 'MIT',
      summary: { en: slug, zh: slug },
      visibility: 'public',
      kill_switch: { active: blocked },
    });
    await write(stem + '/sources/' + id + '.web.json', {
      client_id: id + '.web',
      kind: 'hosted-web',
      source_revision: 1,
      status: paused ? 'paused' : 'active',
      stable_version: version,
    });
    await write(stem + '/web/releases/' + version + '.json', {
      ...info,
      source_revision: 1,
      sha256: digest,
      size: zip.length,
    });
  }
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await write('index.json', { apps: {} });
  await product('alpha', '1.0.0');
  await product('beta', '1.0.0');
  let head;
  const apply = async () => {
    git('add', '.');
    git('commit', '-qm', 'selection');
    head = git('rev-parse', 'HEAD');
    await reconcilePolicies(root, head, store, async () => head);
  };
  const get = (url, opts) => mf.dispatchFetch(url, opts);
  const row = async (slug) => (await store.query('SELECT * FROM products WHERE slug=?', slug)).results[0];
  const io = {
    head: async () => head,
    download: async (url) => {
      const parts = new URL(url).pathname.split('/');
      return bodies.get(parts[2] + '/' + parts[5].slice(5));
    },
    probe: async (url, opts) => {
      if (url.startsWith('https://realm.nimi.ai/')) {
        const clientId = url.split('/').at(-1),
          appId = clientId.slice(0, -4),
          origin = 'https://' + appId.slice(5) + '.nimi.xyz';
        return Response.json({
          appId,
          clientId,
          role: 'app',
          sourceRevision: 1,
          origin,
          redirectUri: origin + '/',
        });
      }
      return get(url, opts);
    },
  };
  await apply();
  for (const slug of ['alpha', 'beta']) await publishProduct(root, head, store, await row(slug), io);
  await seedV2Catalog(db, ['alpha', 'beta'], 'a'.repeat(64), head);

  assert.equal((await row('alpha')).active_routing_mode, 'static-pages');
  const portal = await mf.getWorker('portal');
  const directory = await portal.fetch('https://nimi.ai/.well-known/nimi-apps/alpha');
  assert.equal(directory.status, 200);
  assert.equal(directory.headers.get('cache-control'), 'public, max-age=60, must-revalidate');
  const directoryEtag = directory.headers.get('etag');
  assert.ok(directoryEtag);
  const directory304 = await portal.fetch('https://nimi.ai/.well-known/nimi-apps/alpha', {
    headers: { 'If-None-Match': directoryEtag },
  });
  assert.equal(directory304.status, 304);
  assert.equal((await directory.json()).web.version, '1.0.0');
  assert.equal(
    (await (await get('https://catalog.internal/.well-known/nimi-apps/alpha')).json()).web.version,
    '1.0.0',
  );
  assert.ok(
    (await (await get('https://alpha.nimi.xyz/deep/link', { headers: { Accept: 'text/html' } })).text()).includes(
      'entry-alpha-1.0.0',
    ),
  );
  const reader = await get('https://alpha.nimi.xyz/reader?book=1', { headers: { Accept: 'text/html' } });
  const readerHtml = await reader.text();
  assert.ok(readerHtml.includes('reader-alpha-1.0.0'));
  assert.ok(readerHtml.includes('id="nimi-shell-bootstrap"'));
  assert.equal(reader.headers.get('Cache-Control'), 'no-cache');
  assert.equal(reader.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.equal(reader.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
  const readerEtag = reader.headers.get('ETag');
  assert.ok(readerEtag);
  const reader304 = await get('https://alpha.nimi.xyz/reader?book=1', {
    headers: { Accept: 'text/html', 'If-None-Match': readerEtag },
  });
  assert.equal(reader304.status, 304);
  assert.equal(reader304.headers.get('Cache-Control'), 'no-cache');
  assert.equal(await reader304.text(), '');
  for (const [requested, canonical, content] of [
    ['/guide', '/guide/', 'guide-alpha-1.0.0'],
    ['/reader/', '/reader', 'reader-alpha-1.0.0'],
  ]) {
    const headers = { Accept: 'text/html' };
    const redirect = await get('https://alpha.nimi.xyz' + requested + '?book=1', { headers, redirect: 'manual' });
    assert.equal(redirect.status, 307);
    assert.equal(redirect.headers.get('Cache-Control'), 'no-store');
    const location = redirect.headers.get('Location');
    assert.equal(location, 'https://alpha.nimi.xyz' + canonical + '?book=1');
    assert.ok((await (await get(location, { headers })).text()).includes(content));
  }
  const legacy = await get('https://beta.nimi.xyz/reader', { headers: { Accept: 'text/html' } });
  assert.equal(legacy.headers.get('Cross-Origin-Opener-Policy'), null);
  assert.equal(legacy.headers.get('Cross-Origin-Embedder-Policy'), null);
  assert.equal(reader.headers.get('Content-Security-Policy'), legacy.headers.get('Content-Security-Policy'));
  const readerHead = await get('https://alpha.nimi.xyz/reader', { method: 'HEAD', headers: { Accept: 'text/html' } });
  assert.equal(readerHead.headers.get('ETag'), readerEtag);
  assert.equal(await readerHead.text(), '');
  const lazy = '/_releases/1.0.0/assets/lazy.js';
  const lazyRes = await get('https://alpha.nimi.xyz' + lazy);
  assert.equal(lazyRes.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  const lazyEtag = lazyRes.headers.get('ETag');
  assert.ok(lazyEtag);
  assert.equal(await lazyRes.text(), 'alpha-1.0.0');
  const lazy304 = await get('https://alpha.nimi.xyz' + lazy, { headers: { 'If-None-Match': lazyEtag } });
  assert.equal(lazy304.status, 304);
  assert.equal(lazy304.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.equal(await (await get('https://beta.nimi.xyz' + lazy)).text(), 'beta-1.0.0');
  assert.equal((await get('https://unknown.nimi.xyz/')).status, 404);
  assert.equal(
    (
      await get('https://alpha.nimi.xyz/_releases/1.0.0/assets/missing.js', {
        headers: { Accept: 'text/html' },
      })
    ).status,
    404,
  );
  const betaPolicy = (await row('beta')).policy_commit;
  const nativeIndex = { apps: { 'test.alpha': {
    visibility: 'public', latest_admitted_release_by_target: { 'windows-x86_64': { version: '1.0.0' } },
  } } };
  await write('index.json', nativeIndex);
  await apply();
  assert.deepEqual(JSON.parse((await row('alpha')).pc_targets), ['windows-x86_64']);
  const alphaPolicy = (await row('alpha')).policy_commit;
  nativeIndex.apps['test.alpha'].latest_admitted_release_by_target['windows-x86_64'].version = '1.0.1';
  await write('index.json', nativeIndex);
  await apply();
  assert.equal((await row('alpha')).policy_commit, alphaPolicy);
  assert.equal((await row('beta')).policy_commit, betaPolicy);

  // Switch alpha 1.0.1 to a SPA-only bundle -> routing_mode becomes 'spa'.
  await product('alpha', '1.0.1', false, false, { spaOnly: true });
  await apply();
  await assert.rejects(
    publishProduct(root, head, store, await row('alpha'), {
      ...io,
      download: async () => Buffer.from('wrong'),
    }),
    /digest mismatch/,
  );
  assert.equal((await row('alpha')).active_version, '1.0.0');
  await publishProduct(root, head, store, await row('alpha'), io);
  assert.equal((await row('alpha')).active_routing_mode, 'spa');
  const alpha = 'https://alpha.nimi.xyz';
  const exchange = {
    method: 'POST',
    headers: { Origin: alpha, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'test.alpha.web', redirectUri: alpha + '/', authorizationCode: 'code', codeVerifier: 'verifier' }),
  };
  const api = alpha + '/api/runtime-access/';
  // Both cookie and legacy bearer exchange work directly without extra protocol probes.
  const issued = await get(api + 'browser/v1/token', exchange);
  assert.equal(issued.status, 200);
  const issuedBody = await issued.json();
  assert.equal(issuedBody.contextToken, undefined);
  assert.equal(issuedBody.source.clientId, 'test.alpha.web');
  const cookie = issued.headers.get('set-cookie').split(';')[0];
  const browserHeaders = { Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' };
  const restored = await get(api + 'browser/v1/context', { headers: browserHeaders });
  assert.equal((await restored.json()).accountId, 'alpha');
  assert.equal((await get(api + 'browser/v1/context', { headers: { ...browserHeaders, 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  const asset = await get(alpha + lazy, { headers: browserHeaders });
  assert.equal(await asset.text(), 'alpha-1.0.0');
  assert.equal(asset.headers.get('set-cookie'), null);
  assert.equal((await (await get(api + 'token', exchange)).json()).contextToken, 'X'.repeat(43));
  assert.equal(await (await get('https://alpha.nimi.xyz' + lazy)).text(), 'alpha-1.0.0');
  assert.equal((await get('https://alpha.nimi.xyz/')).headers.get('X-Nimi-Web-Version'), '1.0.1');

  // Rollback from 1.0.1 (spa) back to 1.0.0 (static-pages) preserves retained routing_mode without re-downloading.
  await product('alpha', '1.0.0');
  await apply();
  await publishProduct(root, head, store, await row('alpha'), {
    ...io,
    download: async () => {
      throw Error('rollback must use retained assets');
    },
  });
  assert.equal((await row('alpha')).active_routing_mode, 'static-pages');
  assert.equal((await get('https://alpha.nimi.xyz/')).headers.get('X-Nimi-Web-Version'), '1.0.0');
  assert.ok((await (await get('https://alpha.nimi.xyz/reader', { headers: { Accept: 'text/html' } })).text()).includes('reader-alpha-1.0.0'));

  await product('alpha', '1.0.2');
  await apply();
  const staleHead = head,
    staleRow = await row('alpha');
  await assert.rejects(
    publishProduct(root, staleHead, store, staleRow, {
      ...io,
      download: async (url) => {
        const bytes = await io.download(url);
        await product('alpha', '1.0.2', true);
        await apply();
        return bytes;
      },
    }),
    /Superseded/,
  );
  assert.equal((await row('alpha')).active_version, '1.0.0');
  assert.equal(await get('https://alpha.nimi.xyz' + lazy).then((r) => r.status), 403);
  const suspendedEnd = await get(api + 'browser/v1/context/end', {
    method: 'POST',
    headers: { ...browserHeaders, Origin: alpha, 'X-Nimi-Expected-Context-Id': 'context-a' },
  });
  assert.equal(suspendedEnd.status, 200);
  assert.match(suspendedEnd.headers.get('set-cookie'), /^__Host-nimi_rc=; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=0;/);
  assert.equal(
    (await get('https://alpha.nimi.xyz/api/runtime-access/token', { method: 'POST' })).status,
    403,
  );
  assert.equal(
    (await (await get('https://alpha.nimi.xyz/api/runtime-access/context')).json()).reasonCode,
    'RUNTIME_CLIENT_SOURCE_PAUSED',
  );
  assert.equal(
    (
      await get('https://alpha.nimi.xyz/api/runtime-access/context/end', {
        method: 'POST',
        headers: { Cookie: 'probe=1' },
      })
    ).status,
    200,
  );
  assert.equal((await get('https://beta.nimi.xyz/')).status, 200);
  assert.equal((await (await get('https://catalog.internal/.well-known/nimi-apps/alpha')).json()).web, null);
  await product('alpha', '1.0.2', false, true);
  await apply();
  const blocked = await (await get('https://catalog.internal/.well-known/nimi-apps/alpha')).json();
  assert.equal(blocked.blocked, true);
  assert.deepEqual(blocked.pc_targets, []);
  assert.equal(blocked.web, null);
  assert.equal((await get('https://alpha.nimi.xyz/')).status, 403);
  assert.equal((await get('https://alpha.nimi.xyz/api/runtime-access/context/end', { method: 'POST' })).status, 200);
  assert.equal((await get('https://beta.nimi.xyz/')).status, 200);
});

test('SPA routing_mode performs 1 R2 lookup with zero speculative probes, validates bundle metadata strictly, and caches HTML with 304 + 0ms takedown', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-hosted-spa-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [{ name: 'db-only', modules: true, script: 'export default { fetch() { return new Response("ok"); } }', compatibilityDate: '2026-08-01', d1Databases: ['DB'], r2Buckets: ['ASSETS_BUCKET'] }],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const bucket = await mf.getR2Bucket('ASSETS_BUCKET');
  for (const stmt of (await readFile(path.join(here, 'schema.sql'), 'utf8')).split(/\n(?=CREATE )/u)) {
    await db.prepare(stmt).run();
  }
  const store = {
    query: (sql, ...params) => db.prepare(sql).bind(...params).all(),
    put: (key, bytes) => bucket.put(key, bytes),
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  const write = async (name, data) => {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data));
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await write('index.json', { apps: {} });

  const stageBundle = async (slug, version, files, routingMode) => {
    const id = 'test.' + slug;
    const stem = 'products/' + id;
    const info = {
      app_id: id,
      client_id: id + '.web',
      version,
      ...(routingMode !== undefined ? { routing_mode: routingMode } : {}),
      shell_bootstrap: {
        appId: id,
        slug,
        clientId: id + '.web',
        displayName: slug,
        accessMode: 'auth-required',
        surfaceTone: 'auto',
        aiSlots: [],
        remoteAccess: { mode: 'direct' },
      },
    };
    const zip = writeNimiAppArchive([...files, { name: 'nimi-web-bundle.json', bytes: JSON.stringify(info) }]);
    const digest = createHash('sha256').update(zip).digest('hex');
    await write(stem + '/product.json', {
      app_id: id, slug, display_name: slug, publisher: 'test',
      repository: 'https://github.com/test/' + slug, license: 'MIT',
      summary: { en: slug, zh: slug }, visibility: 'public', kill_switch: { active: false },
    });
    await write(stem + '/sources/' + id + '.web.json', {
      client_id: id + '.web', kind: 'hosted-web', source_revision: 1, status: 'active', stable_version: version,
    });
    await write(stem + '/web/releases/' + version + '.json', {
      app_id: id, client_id: id + '.web', version, source_revision: 1, sha256: digest, size: zip.length,
    });
    git('add', '.');
    git('commit', '-qm', `${slug}@${version}`);
    const head = git('rev-parse', 'HEAD');
    await reconcilePolicies(root, head, store, async () => head);
    return { head, zip, digest };
  };

  // Reject unknown routing_mode.
  const badMode = await stageBundle('badmode', '1.0.0', [{ name: 'index.html', bytes: '<html></html>' }], 'bogus');
  await assert.rejects(
    publishProduct(root, badMode.head, store, (await store.query('SELECT * FROM products WHERE slug=?', 'badmode')).results[0], {
      head: async () => badMode.head,
      download: async () => badMode.zip,
      probe: async () => { throw new Error('must fail before probe'); },
    }),
    /Invalid hosted Web routing_mode/,
  );

  // Reject spa routing_mode when exported HTML pages are present.
  const conflict = await stageBundle(
    'conflict',
    '1.0.0',
    [{ name: 'index.html', bytes: '<html></html>' }, { name: 'docs/page.html', bytes: '<html>docs</html>' }],
    'spa',
  );
  await assert.rejects(
    publishProduct(root, conflict.head, store, (await store.query('SELECT * FROM products WHERE slug=?', 'conflict')).results[0], {
      head: async () => conflict.head,
      download: async () => conflict.zip,
      probe: async () => { throw new Error('must fail before probe'); },
    }),
    /exported HTML pages/,
  );

  // Direct serveHostedWeb test counting exact R2 probes and cache operations.
  const originalCaches = globalThis.caches;
  t.after(() => {
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  });

  const cacheStore = new Map();
  let cacheMatchCalls = 0;
  let cachePutCalls = 0;
  globalThis.caches = {
    default: {
      async match(req) {
        cacheMatchCalls += 1;
        const stored = cacheStore.get(req.url);
        return stored ? new Response(stored.body.slice(0), { status: stored.status, headers: new Headers(stored.headers) }) : undefined;
      },
      async put(req, res) {
        cachePutCalls += 1;
        const body = await res.arrayBuffer();
        cacheStore.set(req.url, { body, status: res.status, headers: new Headers(res.headers) });
      },
    },
  };

  const r2Calls = [];
  let currentRow = {
    slug: 'spa',
    app_id: 'test.spa',
    client_id: 'test.spa.web',
    source_revision: 1,
    active_version: '1.0.0',
    ready: 1,
    visible: 1,
    blocked: 0,
    source_active: 1,
  };
  const mockEnv = {
    NIMI_REALM_URL: 'https://realm.example',
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              async first() {
                if (sql.includes('FROM releases')) {
                  return {
                    digest: 'cafebabe',
                    routing_mode: 'spa',
                    shell_bootstrap_json: JSON.stringify({
                      appId: 'test.spa',
                      slug: 'spa',
                      displayName: 'spa',
                      clientId: 'test.spa.web',
                      sourceRevision: 1,
                      officialWebBaseUrl: 'https://nimi.ai',
                      realmEnvironmentId: 'production',
                      accessMode: 'auth-required',
                      surfaceTone: 'auto',
                      aiSlots: [],
                      remoteAccess: { mode: 'direct' },
                    }),
                  };
                }
                if (sql.includes('FROM platform_shell_state')) {
                  return {
                    active_version: '1.0.0',
                    active_shell_digest: 'a'.repeat(64),
                    active_preload_digest: 'b'.repeat(64),
                    canary_version: null,
                    canary_shell_digest: null,
                    canary_preload_digest: null,
                    canary_slugs_json: '[]',
                  };
                }
                return currentRow;
              },
            };
          },
        };
      },
    },
    ASSETS_BUCKET: {
      async get(key) {
        r2Calls.push('get:' + key);
        if (key === 'test.spa/cafebabe/index.html') {
          return {
            httpEtag: '"spa-etag-1"',
            body: new Response('<!doctype html><main>SPA</main>').body,
          };
        }
        return null;
      },
      async head(key) {
        r2Calls.push('head:' + key);
        return null;
      },
    },
  };
  const pending = [];
  const ctx = { waitUntil(p) { pending.push(p); } };

  // 1. Cold SPA deep link -> 1 R2 lookup (index.html), 0 speculative probes, client receives no-cache + ETag.
  const cold = await serveHostedWeb(
    new Request('https://spa.nimi.xyz/deep/nested/route', { headers: { Accept: 'text/html' } }),
    mockEnv,
    ctx,
  );
  assert.equal(cold.status, 200);
  const [coldText] = await Promise.all([cold.text(), ...pending.splice(0)]);
  assert.ok(coldText.startsWith('<!doctype html>'), 'injected scripts must appear AFTER <!doctype html>');
  assert.ok(coldText.includes('<main>SPA</main>'));
  assert.ok(coldText.includes('id="nimi-shell-bootstrap"'));
  assert.ok(coldText.includes('/__nimi/shell/1.0.0/shell.js'));
  assert.equal(cold.headers.get('Cache-Control'), 'no-cache');
  const spaEtag = cold.headers.get('ETag');
  assert.match(spaEtag, /^W\/"cafebabe-[0-9a-f]{16}-spa-etag-1"$/u);
  assert.deepEqual(r2Calls, ['get:test.spa/cafebabe/index.html']);
  assert.equal(cachePutCalls, 1);
  // Stored internal cache copy uses public, max-age=86400 for Cloudflare Cache API compatibility.
  assert.equal([...cacheStore.values()][0].headers.get('Cache-Control'), 'public, max-age=86400');

  // 2. Warm SPA deep link on a DIFFERENT route hits the same index.html cache entry with 0 R2 lookups.
  r2Calls.length = 0;
  const warm = await serveHostedWeb(
    new Request('https://spa.nimi.xyz/other/page', { headers: { Accept: 'text/html' } }),
    mockEnv,
    ctx,
  );
  assert.equal(warm.status, 200);
  assert.equal(warm.headers.get('Cache-Control'), 'no-cache');
  assert.equal(await warm.text(), coldText);
  assert.deepEqual(r2Calls, []);

  // 3. Matching If-None-Match on warm cache returns 304 Not Modified with 0 R2 lookups.
  const warm304 = await serveHostedWeb(
    new Request('https://spa.nimi.xyz/other/page', {
      headers: { Accept: 'text/html', 'If-None-Match': spaEtag },
    }),
    mockEnv,
    ctx,
  );
  assert.equal(warm304.status, 304);
  assert.equal(warm304.headers.get('Cache-Control'), 'no-cache');
  assert.equal(warm304.body, null);
  assert.deepEqual(r2Calls, []);

  // 4. Cold R2 read with matching If-None-Match returns 304 Not Modified and NEVER poisons cache with raw unrewritten HTML.
  cacheStore.clear();
  const cold304 = await serveHostedWeb(
    new Request('https://spa.nimi.xyz/fresh/link', {
      headers: { Accept: 'text/html', 'If-None-Match': spaEtag },
    }),
    mockEnv,
    ctx,
  );
  await Promise.all(pending.splice(0));
  assert.equal(cold304.status, 304);
  assert.equal(cold304.body, null);
  assert.deepEqual(r2Calls, ['get:test.spa/cafebabe/index.html']);
  assert.equal(cacheStore.size, 0);

  // 5. Suspending product rejects BEFORE cache lookup even when If-None-Match matches!
  cacheMatchCalls = 0;
  r2Calls.length = 0;
  currentRow = { ...currentRow, blocked: 1 };
  const suspended = await serveHostedWeb(
    new Request('https://spa.nimi.xyz/other/page', {
      headers: { Accept: 'text/html', 'If-None-Match': spaEtag },
    }),
    mockEnv,
    ctx,
  );
  assert.equal(suspended.status, 403);
  assert.equal(suspended.headers.get('Cache-Control'), 'no-store');
  assert.equal(cacheMatchCalls, 0);
  assert.deepEqual(r2Calls, []);
});

test('media.nimi.ai enforces D1 visibility/suspension gate before caches.default, supports ETag 304 and rendition variants', async (t) => {
  const bundle = await build({
    entryPoints: [path.join(here, 'worker.mjs')],
    bundle: true,
    format: 'esm',
    write: false,
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'hosted-web',
          modules: true,
          script: bundle.outputFiles[0].text,
          compatibilityDate: '2026-08-01',
          d1Databases: ['DB'],
          r2Buckets: ['ASSETS_BUCKET'],
          bindings: { NIMI_REALM_URL: 'https://realm.example' },
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const bucket = await mf.getR2Bucket('ASSETS_BUCKET');
  for (const stmt of (await readFile(path.join(here, 'schema.sql'), 'utf8')).split(/\n(?=CREATE )/u)) {
    await db.prepare(stmt).run();
  }
  await db
    .prepare(
      "INSERT INTO platform_shell_state(singleton,active_version,active_shell_digest,active_preload_digest,canary_version,canary_shell_digest,canary_preload_digest,canary_slugs_json,updated_at) VALUES(1,'1.0.0',?,?,NULL,NULL,NULL,'[]','2026-01-01T00:00:00Z')",
    )
    .bind('a'.repeat(64), 'b'.repeat(64))
    .run();
  await db
    .prepare(
      "INSERT INTO products(slug,app_id,display_name,publisher,repository,license,summary_en,summary_zh,pc_targets,capabilities,visible,blocked,origin,source_active,policy_commit) VALUES('shijing','nimi.shijing','时镜','nimiplatform','https://github.com/nimiplatform/shijing','MIT','','','[]','[]',1,0,'nimi-official',0,'commit1')",
    )
    .run();

  const coverBytes = makeTestWebp(1280, 720);
  const coverSha = createHash('sha256').update(coverBytes).digest('hex');
  const thumbnail = makeTestWebp(480, 270);
  const coverKey = `storefront-media/nimi.shijing/${coverSha}.webp`;
  const thumbName = `${coverSha}.w480.webp`;
  await bucket.put(coverKey, coverBytes);
  await bucket.put(`storefront-media/nimi.shijing/${thumbName}`, thumbnail);

  const publicCover = `https://media.nimi.ai/nimi.shijing/${coverSha}.webp`;
  const publicImage = await mf.dispatchFetch(publicCover, { headers: { Origin: 'https://nimi.ai' } });
  assert.equal(publicImage.status, 200);
  assert.deepEqual(Buffer.from(await publicImage.arrayBuffer()), coverBytes);
  assert.equal(publicImage.headers.get('Content-Type'), 'image/webp');
  assert.equal(publicImage.headers.get('Cache-Control'), 'public, max-age=3600, must-revalidate');
  assert.equal(publicImage.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');
  assert.equal(publicImage.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(publicImage.headers.get('Content-Security-Policy'), "default-src 'none'; sandbox");
  assert.equal(publicImage.headers.get('Set-Cookie'), null);
  const mediaEtag = publicImage.headers.get('ETag');
  assert.ok(mediaEtag);

  // Confirm media.nimi.ai caches immutable bytes in caches.default after D1 admission.
  await bucket.delete(coverKey);
  const cachedImage = await mf.dispatchFetch(publicCover);
  assert.equal(cachedImage.status, 200);
  assert.equal(cachedImage.headers.get('Cache-Control'), 'public, max-age=3600, must-revalidate');
  assert.equal(cachedImage.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(Buffer.from(await cachedImage.arrayBuffer()), coverBytes);

  const revalidatedGet = await mf.dispatchFetch(publicCover, { headers: { 'If-None-Match': mediaEtag } });
  assert.equal(revalidatedGet.status, 304);
  assert.equal(revalidatedGet.headers.get('Access-Control-Allow-Origin'), '*');
  const revalidatedHead = await mf.dispatchFetch(publicCover, { method: 'HEAD', headers: { 'If-None-Match': mediaEtag } });
  assert.equal(revalidatedHead.status, 304);
  assert.equal(revalidatedHead.headers.get('Access-Control-Allow-Origin'), '*');

  // Rendition variant & error paths.
  const publicThumb = await mf.dispatchFetch(`https://media.nimi.ai/nimi.shijing/${thumbName}`);
  assert.equal(publicThumb.status, 200);
  assert.deepEqual(Buffer.from(await publicThumb.arrayBuffer()), thumbnail);
  assert.equal((await mf.dispatchFetch(publicCover, { method: 'POST' })).status, 405);
  assert.equal((await mf.dispatchFetch(publicCover + '?v=1')).status, 404);
  assert.equal((await mf.dispatchFetch('https://media.nimi.ai/.well-known/nimi-apps')).status, 404);
  assert.equal((await mf.dispatchFetch('https://media.nimi.ai/nimi.shijing/../../secret.png')).status, 404);

  // Blocking product rejects immediately BEFORE caches.default hit (even with matching ETag).
  await db.prepare('UPDATE products SET blocked=1 WHERE app_id=?').bind('nimi.shijing').run();
  assert.equal((await mf.dispatchFetch(publicCover)).status, 404);
  assert.equal((await mf.dispatchFetch(publicCover, { headers: { 'If-None-Match': mediaEtag } })).status, 404);

  // Unblocking + hiding also rejects before cache hit.
  await db.prepare('UPDATE products SET blocked=0, visible=0 WHERE app_id=?').bind('nimi.shijing').run();
  assert.equal((await mf.dispatchFetch(publicCover)).status, 404);
});

test('reconcilePolicies requires migrateStorefrontSchema on pre-migration D1 tables', async (t) => {
  const preMigrationMf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [{ name: 'db-only', modules: true, script: 'export default { fetch() { return new Response("ok"); } }', compatibilityDate: '2026-08-01', d1Databases: ['DB'] }],
    }),
  );
  t.after(() => preMigrationMf.dispose());
  const db = await preMigrationMf.getD1Database('DB');
  const store = {
    query: (sql, ...params) => db.prepare(sql).bind(...params).all(),
    put: async () => {},
  };
  await db.prepare('CREATE TABLE registry_state (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), revision TEXT NOT NULL, checked_at INTEGER NOT NULL)').run();
  await db.prepare(
    'CREATE TABLE products (slug TEXT PRIMARY KEY, app_id TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, publisher TEXT NOT NULL, repository TEXT NOT NULL, license TEXT NOT NULL, summary_en TEXT NOT NULL, summary_zh TEXT NOT NULL, pc_targets TEXT NOT NULL, capabilities TEXT NOT NULL, visible INTEGER NOT NULL, blocked INTEGER NOT NULL, client_id TEXT, source_revision INTEGER, source_active INTEGER NOT NULL, policy_commit TEXT NOT NULL, active_version TEXT, active_digest TEXT, pending INTEGER NOT NULL DEFAULT 0, ready INTEGER NOT NULL DEFAULT 0)',
  ).run();
  await db.prepare(
    'CREATE TABLE releases (app_id TEXT NOT NULL, version TEXT NOT NULL, source_revision INTEGER NOT NULL, digest TEXT NOT NULL, PRIMARY KEY (app_id, version))',
  ).run();
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-migrate-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  await mkdir(path.join(root, 'products/nimi.one'), { recursive: true });
  await writeFile(path.join(root, 'products/nimi.one/product.json'), JSON.stringify({
    app_id: 'nimi.one',
    slug: 'one',
    display_name: 'One',
    publisher: 'nimiplatform',
    repository: 'https://github.com/nimiplatform/one',
    license: 'MIT',
    summary: { en: 'One', zh: '一' },
    visibility: 'public',
    origin: 'nimi-official',
    kill_switch: { active: false, reason: null, revision: 0 },
  }));
  await writeFile(path.join(root, 'index.json'), JSON.stringify({
    schema_version: 1,
    apps: { 'nimi.one': { visibility: 'public', latest_admitted_release_by_target: {
      'windows-x86_64': { descriptor_id: 'nimi.one@1.0.0', path: 'descriptors/nimi.one/1.0.0.json' },
    } } },
  }));
  git('add', '.');
  git('commit', '-qm', 'init');
  const rev = git('rev-parse', 'HEAD');

  await assert.rejects(reconcilePolicies(root, rev, store, async () => rev), /no column named/i);
  await db.prepare('INSERT INTO registry_state VALUES(1,?,?)').bind(rev, Date.now()).run();
  await db.prepare(
    'INSERT INTO products(slug,app_id,display_name,publisher,repository,license,summary_en,summary_zh,pc_targets,capabilities,visible,blocked,source_active,policy_commit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).bind('one', 'nimi.one', 'One', 'nimiplatform', 'https://github.com/nimiplatform/one', 'MIT', 'One', '一',
    '["windows-x86_64"]', '[]', 1, 0, 0, rev).run();
  await migrateStorefrontSchema(root, rev, store, async () => rev);
  await migrateStorefrontSchema(root, rev, store, async () => rev); // same checkpoint
  await reconcilePolicies(root, rev, store, async () => rev);
  const row = await db.prepare('SELECT origin, pc_target_versions_json, active_routing_mode FROM products WHERE app_id = ?').bind('nimi.one').first();
  assert.equal(row.origin, 'nimi-official');
  assert.equal(row.active_routing_mode, 'static-pages');
  assert.deepEqual(JSON.parse(row.pc_target_versions_json), { 'windows-x86_64': '1.0.0' });
  // Trigger persists active_routing_mode and active_shell_bootstrap_json into releases.
  await db.prepare("UPDATE products SET source_revision=1, active_version='1.0.0', active_digest='abc', active_routing_mode='spa', active_shell_bootstrap_json='{\"appId\":\"nimi.one\"}' WHERE app_id=?").bind('nimi.one').run();
  const rel = await db.prepare('SELECT digest, routing_mode, shell_bootstrap_json FROM releases WHERE app_id=? AND version=?').bind('nimi.one', '1.0.0').first();
  assert.deepEqual(rel, { digest: 'abc', routing_mode: 'spa', shell_bootstrap_json: '{"appId":"nimi.one"}' });
  const shellStateTable = await db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='platform_shell_state'")
    .first();
  assert.equal(shellStateTable?.name, 'platform_shell_state');
});

test('compareSemverDesc orders release and numeric prerelease identifiers per SemVer 2.0', () => {
  const ordered = ['0.2.0-rc.2', '0.2.0-rc.10', '0.2.0', '0.2.0-alpha.1', '0.1.9'].sort(compareSemverDesc);
  assert.deepEqual(ordered, ['0.2.0', '0.2.0-rc.10', '0.2.0-rc.2', '0.2.0-alpha.1', '0.1.9']);
});

test('explicit publish/suspend delivery continues past 24h checked_at, rejects suspended or disabled apps before cache hit, and preserves catalog-only hiding', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-hosted-explicit-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bundle = await build({
    entryPoints: [path.join(here, 'worker.mjs')],
    bundle: true,
    format: 'esm',
    write: false,
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'hosted-web',
          modules: true,
          script: bundle.outputFiles[0].text,
          compatibilityDate: '2026-08-01',
          d1Databases: ['DB'],
          r2Buckets: ['ASSETS_BUCKET'],
          bindings: { NIMI_REALM_URL: 'https://realm.example' },
          outboundService(request) {
            assert.equal(request.headers.get('cookie'), null);
            return Response.json({ test: 'realm' });
          },
        },
        {
          name: 'portal',
          modules: true,
          script: await readFile(path.join(here, '../web/public/_worker.js'), 'utf8'),
          compatibilityDate: '2026-08-01',
          serviceBindings: { APP_HOST: 'hosted-web' },
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const bucket = await mf.getR2Bucket('ASSETS_BUCKET');
  for (const stmt of (await readFile(path.join(here, 'schema.sql'), 'utf8')).split(/\n(?=CREATE )/u)) {
    await db.prepare(stmt).run();
  }
  await db
    .prepare(
      "INSERT INTO platform_shell_state(singleton,active_version,active_shell_digest,active_preload_digest,canary_version,canary_shell_digest,canary_preload_digest,canary_slugs_json,updated_at) VALUES(1,'1.0.0',?,?,NULL,NULL,NULL,'[]','2026-01-01T00:00:00Z')",
    )
    .bind('a'.repeat(64), 'b'.repeat(64))
    .run();
  const store = {
    query: (sql, ...params) => db.prepare(sql).bind(...params).all(),
    put: (key, bytes) => bucket.put(key, bytes),
  };
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  const write = async (name, data) => {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data));
  };
  const bodies = new Map();
  const digests = new Map();
  async function writeProduct(slug, version, { paused = false, blocked = false, visibility = 'public' } = {}) {
    const id = 'test.' + slug;
    const stem = 'products/' + id;
    const info = {
      app_id: id,
      client_id: id + '.web',
      version,
      shell_bootstrap: {
        appId: id,
        slug,
        clientId: id + '.web',
        displayName: slug,
        accessMode: 'auth-required',
        surfaceTone: 'auto',
        aiSlots: [],
        remoteAccess: { mode: 'direct' },
      },
    };
    const zip = writeNimiAppArchive([
      { name: 'index.html', bytes: 'entry-' + slug + '-' + version },
      { name: 'nimi-web-bundle.json', bytes: JSON.stringify(info) },
      { name: '_releases/' + version + '/assets/lazy.js', bytes: slug + '-' + version },
    ]);
    const digest = createHash('sha256').update(zip).digest('hex');
    bodies.set(slug + '/' + version, zip);
    digests.set(slug + '/' + version, digest);
    await write(stem + '/product.json', {
      app_id: id,
      slug,
      display_name: slug,
      publisher: 'test',
      repository: 'https://github.com/test/' + slug,
      license: 'MIT',
      summary: { en: slug, zh: slug },
      visibility,
      kill_switch: { active: blocked },
    });
    await write(stem + '/sources/' + id + '.web.json', {
      client_id: id + '.web',
      kind: 'hosted-web',
      source_revision: 1,
      status: paused ? 'paused' : 'active',
      stable_version: version,
    });
    await write(stem + '/web/releases/' + version + '.json', {
      ...info,
      source_revision: 1,
      sha256: digest,
      size: zip.length,
    });
  }

  git('init', '-qb', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await write('index.json', { apps: {} });
  await writeProduct('alpha', '1.0.0');
  await writeProduct('beta', '1.0.0');
  await writeProduct('gamma', '1.0.0');
  let head;
  const apply = async () => {
    git('add', '.');
    git('commit', '-qm', 'policy update');
    head = git('rev-parse', 'HEAD');
    await reconcilePolicies(root, head, store, async () => head);
  };
  const get = (url, opts) => mf.dispatchFetch(url, opts);
  const row = async (slug) => (await store.query('SELECT * FROM products WHERE slug=?', slug)).results[0];
  const io = {
    head: async () => head,
    download: async (url) => {
      const parts = new URL(url).pathname.split('/');
      return bodies.get(parts[2] + '/' + parts[5].slice(5));
    },
    probe: async (url, opts) => {
      if (url.startsWith('https://realm.nimi.ai/')) {
        const clientId = url.split('/').at(-1);
        const appId = clientId.slice(0, -4);
        const origin = 'https://' + appId.slice(5) + '.nimi.xyz';
        return Response.json({
          appId,
          clientId,
          role: 'app',
          sourceRevision: 1,
          origin,
          redirectUri: origin + '/',
        });
      }
      return get(url, opts);
    },
  };

  await apply();
  for (const slug of ['alpha', 'beta', 'gamma']) {
    await publishProduct(root, head, store, await row(slug), io);
  }
  await seedV2Catalog(db, ['alpha', 'beta', 'gamma'], 'e'.repeat(64), head);

  const portal = await mf.getWorker('portal');
  const lazy = '/_releases/1.0.0/assets/lazy.js';

  // 1. Stale checked_at > 24h (48h and 7d) + failed sync keeps serving catalog & direct delivery.
  for (const ageMs of [48 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000]) {
    const staleCheckedAt = Date.now() - ageMs;
    await db.prepare('UPDATE registry_state SET checked_at = ? WHERE singleton = 1').bind(staleCheckedAt).run();
    await assert.rejects(
      reconcilePolicies(root, head, store, async () => {
        throw new Error('simulated sync outage');
      }),
      /simulated sync outage/,
    );
    const state = await db.prepare('SELECT checked_at FROM registry_state WHERE singleton = 1').first();
    assert.equal(state.checked_at, staleCheckedAt);

    const listRes = await portal.fetch('https://nimi.ai/.well-known/nimi-apps');
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const alphaCard = listJson.products.find((p) => p.slug === 'alpha');
    assert.deepEqual(alphaCard?.web, { url: 'https://alpha.nimi.xyz/', version: '1.0.0', client_id: 'test.alpha.web' });

    const detailRes = await portal.fetch('https://nimi.ai/.well-known/nimi-apps/alpha');
    assert.equal(detailRes.status, 200);
    assert.deepEqual((await detailRes.json()).web, alphaCard.web);

    const pageRes = await get('https://alpha.nimi.xyz/deep/link', { headers: { Accept: 'text/html' } });
    assert.equal(pageRes.status, 200);
    assert.ok((await pageRes.text()).includes('entry-alpha-1.0.0'));

    const scriptRes = await get('https://alpha.nimi.xyz' + lazy);
    assert.equal(scriptRes.status, 200);
    assert.equal(await scriptRes.text(), 'alpha-1.0.0');

    const ctxRes = await get('https://alpha.nimi.xyz/api/runtime-access/context');
    assert.equal(ctxRes.status, 200);
    assert.deepEqual(await ctxRes.json(), { test: 'realm' });

    const tokenRes = await get('https://alpha.nimi.xyz/api/runtime-access/token', { method: 'POST' });
    assert.equal(tokenRes.status, 200);
  }

  // 2. Warm workerd caches.default for BOTH unversioned HTML and immutable versioned scripts, delete from R2, and confirm cache hits while active.
  const alphaPageWarm = await get('https://alpha.nimi.xyz/');
  const alphaPageEtag = alphaPageWarm.headers.get('ETag');
  assert.equal(alphaPageWarm.headers.get('Cache-Control'), 'no-cache');
  const alphaWarmHtml = await alphaPageWarm.text();
  assert.ok(alphaWarmHtml.includes('entry-alpha-1.0.0'));
  assert.equal(await (await get('https://alpha.nimi.xyz' + lazy)).text(), 'alpha-1.0.0');
  const betaWarmHtml = await (await get('https://beta.nimi.xyz/')).text();
  assert.ok(betaWarmHtml.includes('entry-beta-1.0.0'));
  assert.equal(await (await get('https://beta.nimi.xyz' + lazy)).text(), 'beta-1.0.0');
  await bucket.delete(`test.alpha/${digests.get('alpha/1.0.0')}/index.html`);
  await bucket.delete(`test.alpha/${digests.get('alpha/1.0.0')}${lazy}`);
  await bucket.delete(`test.beta/${digests.get('beta/1.0.0')}/index.html`);
  await bucket.delete(`test.beta/${digests.get('beta/1.0.0')}${lazy}`);
  // Serving from caches.default while still active proves both HTML and versioned scripts actually exist in workerd cache.
  const alphaPageHit = await get('https://alpha.nimi.xyz/');
  assert.equal(alphaPageHit.headers.get('Cache-Control'), 'no-cache');
  assert.equal(await alphaPageHit.text(), alphaWarmHtml);
  assert.equal((await get('https://alpha.nimi.xyz/', { headers: { 'If-None-Match': alphaPageEtag } })).status, 304);
  assert.equal(await (await get('https://alpha.nimi.xyz' + lazy)).text(), 'alpha-1.0.0');
  assert.equal(await (await get('https://beta.nimi.xyz/')).text(), betaWarmHtml);
  assert.equal(await (await get('https://beta.nimi.xyz' + lazy)).text(), 'beta-1.0.0');

  // Explicitly suspend alpha (kill_switch) and disable beta's Web source (paused).
  await writeProduct('alpha', '1.0.0', { blocked: true });
  await writeProduct('beta', '1.0.0', { paused: true });
  await apply();

  // Suspended product: cached HTML (even with ETag) and cached script rejected BEFORE cache hit; cleanup paths remain available.
  const suspendedPage = await get('https://alpha.nimi.xyz/', { headers: { 'If-None-Match': alphaPageEtag } });
  assert.equal(suspendedPage.status, 403);
  assert.equal(suspendedPage.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await suspendedPage.json(), { error: 'hosted_source_unavailable' });

  const suspendedCachedScript = await get('https://alpha.nimi.xyz' + lazy);
  assert.equal(suspendedCachedScript.status, 403);
  assert.equal(suspendedCachedScript.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await suspendedCachedScript.json(), { error: 'hosted_source_unavailable' });

  const suspendedHead = await get('https://alpha.nimi.xyz' + lazy, { method: 'HEAD' });
  assert.equal(suspendedHead.status, 403);
  assert.equal(await suspendedHead.text(), '');

  const suspendedCtx = await get('https://alpha.nimi.xyz/api/runtime-access/context');
  assert.equal(suspendedCtx.status, 403);
  assert.deepEqual(await suspendedCtx.json(), { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' });
  assert.equal((await get('https://alpha.nimi.xyz/api/runtime-access/context/end', { method: 'POST' })).status, 200);
  assert.equal((await get('https://alpha.nimi.xyz/api/runtime-access/token', { method: 'POST' })).status, 403);

  const suspendedCatalog = await (await portal.fetch('https://nimi.ai/.well-known/nimi-apps/alpha')).json();
  assert.equal(suspendedCatalog.blocked, true);
  assert.equal(suspendedCatalog.detail_status, 'blocked');
  assert.equal(suspendedCatalog.web, null);

  // Disabled Web source: cached page and cached script rejected BEFORE cache hit; cleanup paths remain available.
  const disabledPage = await get('https://beta.nimi.xyz/');
  assert.equal(disabledPage.status, 403);
  assert.deepEqual(await disabledPage.json(), { error: 'hosted_source_unavailable' });

  const disabledCachedScript = await get('https://beta.nimi.xyz' + lazy);
  assert.equal(disabledCachedScript.status, 403);
  assert.equal(disabledCachedScript.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await disabledCachedScript.json(), { error: 'hosted_source_unavailable' });

  const disabledCtx = await get('https://beta.nimi.xyz/api/runtime-access/context');
  assert.equal(disabledCtx.status, 403);
  assert.deepEqual(await disabledCtx.json(), { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' });
  assert.equal((await get('https://beta.nimi.xyz/api/runtime-access/context/end', { method: 'POST' })).status, 200);
  assert.equal((await get('https://beta.nimi.xyz/api/runtime-access/token', { method: 'POST' })).status, 403);

  const disabledCatalog = await (await portal.fetch('https://nimi.ai/.well-known/nimi-apps/beta')).json();
  assert.equal(disabledCatalog.blocked, false);
  assert.equal(disabledCatalog.web, null);

  // 3. Pure public-catalog hiding keeps existing discovery-only semantics (hidden from catalog, direct access still works).
  await writeProduct('gamma', '1.0.0', { visibility: 'unlisted' });
  await apply();
  await db
    .prepare('UPDATE registry_state SET checked_at = ? WHERE singleton = 1')
    .bind(Date.now() - 48 * 60 * 60 * 1000)
    .run();

  const listAfterHide = await (await portal.fetch('https://nimi.ai/.well-known/nimi-apps')).json();
  assert.equal(listAfterHide.products.some((p) => p.slug === 'gamma'), false);
  assert.equal((await portal.fetch('https://nimi.ai/.well-known/nimi-apps/gamma')).status, 404);

  assert.ok((await (await get('https://gamma.nimi.xyz/')).text()).includes('entry-gamma-1.0.0'));
  assert.equal(await (await get('https://gamma.nimi.xyz' + lazy)).text(), 'gamma-1.0.0');
  assert.equal((await get('https://gamma.nimi.xyz/api/runtime-access/token', { method: 'POST' })).status, 200);
});

test('serveHostedWeb never consults caches.default when product is suspended or Web source is disabled', async (t) => {
  const originalCaches = globalThis.caches;
  t.after(() => {
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  });

  let cacheMatchCalls = 0;
  let bucketCalls = 0;
  globalThis.caches = {
    default: {
      async match() {
        cacheMatchCalls += 1;
        return new Response('cached-script', { status: 200 });
      },
      async put() {},
    },
  };

  let currentRow;
  const env = {
    NIMI_REALM_URL: 'https://realm.example',
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              async first() {
                if (sql.includes('FROM releases')) return { digest: 'deadbeef', routing_mode: 'spa' };
                return currentRow;
              },
            };
          },
        };
      },
    },
    ASSETS_BUCKET: {
      async get() {
        bucketCalls += 1;
        throw new Error('R2 must not be queried on cache hit or pre-cache rejection');
      },
      async head() {
        bucketCalls += 1;
        throw new Error('R2 must not be queried on cache hit or pre-cache rejection');
      },
    },
  };
  const ctx = { waitUntil() {} };

  // Active row hits cache.match (confirms test harness exercises the real cache lookup).
  currentRow = {
    slug: 'alpha',
    app_id: 'test.alpha',
    client_id: 'test.alpha.web',
    source_revision: 1,
    active_version: '1.0.0',
    ready: 1,
    visible: 1,
    blocked: 0,
    source_active: 1,
  };
  const activeRes = await serveHostedWeb(
    new Request('https://alpha.nimi.xyz/_releases/1.0.0/assets/lazy.js'),
    env,
    ctx,
  );
  assert.equal(activeRes.status, 200);
  assert.equal(await activeRes.text(), 'cached-script');
  assert.equal(cacheMatchCalls, 1);
  assert.equal(bucketCalls, 0);

  // Suspended product rejects page & script BEFORE cache.match.
  cacheMatchCalls = 0;
  currentRow = { ...currentRow, blocked: 1, source_active: 1 };
  for (const targetUrl of ['https://alpha.nimi.xyz/', 'https://alpha.nimi.xyz/_releases/1.0.0/assets/lazy.js']) {
    const res = await serveHostedWeb(new Request(targetUrl), env, ctx);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'hosted_source_unavailable' });
  }
  assert.equal(cacheMatchCalls, 0);
  assert.equal(bucketCalls, 0);

  // Disabled Web source rejects page & script BEFORE cache.match.
  currentRow = { ...currentRow, blocked: 0, source_active: 0 };
  for (const targetUrl of ['https://alpha.nimi.xyz/', 'https://alpha.nimi.xyz/_releases/1.0.0/assets/lazy.js']) {
    const res = await serveHostedWeb(new Request(targetUrl), env, ctx);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'hosted_source_unavailable' });
  }
  assert.equal(cacheMatchCalls, 0);
  assert.equal(bucketCalls, 0);
});
