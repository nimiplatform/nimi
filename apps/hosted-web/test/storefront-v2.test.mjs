import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { artwork, sample } from '../../../app-tools/test/storefront-fixture.mjs';
import { packStorefront } from '../../../app-tools/lib/storefront-pack.mjs';
import { storefrontSummarySnapshot } from '../../../app-tools/lib/public-storefront.mjs';
import { reconcilePolicies } from '../publish.mjs';
import { migratePublicStorefrontTables, syncPublicStorefronts } from '../storefront-publish-v2.mjs';

test('complete public catalog revision selects posters, derivatives and current carrier state atomically', async (t) => {
  const here = fileURLToPath(new URL('../', import.meta.url));
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-public-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = sample();
  await Promise.all([
    writeFile(path.join(root, 'nimi.app.yaml'), stringify(source)),
    writeFile(path.join(root, 'NIMI_APP.md'), '# Garden'),
    writeFile(path.join(root, 'NIMI_APP.zh.md'), '# 花园'),
    ...[
      ['icon.png', 512, 512],
      ['wide.png', 1280, 720],
      ['hero.png', 1920, 1080],
      ['night.png', 1280, 720],
    ].map(([name, w, h], i) => writeFile(path.join(root, name), artwork(w, h, [40 + i * 10, 112, 78, 255]))),
  ]);
  const pack = packStorefront(root, { rev: 1 });
  const [manifestBytes, archive] = await Promise.all([
    readFile(pack.manifest.path),
    readFile(pack.media_archive.path),
  ]);
  const manifest = JSON.parse(manifestBytes),
    snapshot = storefrontSummarySnapshot(manifest);
  const revision = 'a'.repeat(64),
    commit = 'b'.repeat(40);
  const item = {
    app_id: 'studio.garden',
    slug: 'garden',
    publisher_id: 'test-publisher',
    display_name: 'Garden',
    names: { en: 'Garden', zh: '花园' },
    taglines: { en: 'A garden', zh: '花园' },
    summaries: { en: 'Garden journal', zh: '花园手记' },
    default_locale: 'en',
    origin: 'community',
    upstream: null,
    distribution_modes: ['hosted-web'],
    bundled_target: null,
    pc_targets: [],
    pc_target_releases: {},
    capabilities: [],
    primary_genre: 'lifestyle',
    secondary_genres: [],
    tag_ids: ['garden'],
    accent_color: '#304830',
    surface_tone: 'light',
    has_storefront: true,
    active_revision: 1,
    updated_at: '2026-11-01T00:00:00Z',
    published_at: '2026-11-01T00:00:00Z',
    blocked: false,
  };
  const minimalRoot = path.join(root, 'minimal-app');
  await mkdir(minimalRoot, { recursive: true });
  const minimalSource = structuredClone(source);
  minimalSource.app_id = 'studio.minimal';
  minimalSource.locales.en.display_name = 'Minimal';
  minimalSource.locales.zh.display_name = '极简';
  delete minimalSource.metadata.storefront.secondary_genres;
  delete minimalSource.metadata.storefront.tag_ids;
  delete minimalSource.metadata.storefront.media.hero_banner;
  minimalSource.metadata.storefront.media.showcase = [minimalSource.metadata.storefront.media.showcase[0]];
  delete minimalSource.metadata.storefront.locales.en.highlights;
  delete minimalSource.metadata.storefront.locales.zh.highlights;
  await Promise.all([
    writeFile(path.join(minimalRoot, 'nimi.app.yaml'), stringify(minimalSource)),
    writeFile(path.join(minimalRoot, 'NIMI_APP.md'), '# Minimal'),
    writeFile(path.join(minimalRoot, 'NIMI_APP.zh.md'), '# 极简'),
    ...[
      ['icon.png', 512, 512],
      ['wide.png', 1280, 720],
    ].map(([name, w, h], i) => writeFile(path.join(minimalRoot, name), artwork(w, h, [70 + i * 15, 92, 140, 255]))),
  ]);
  const minimalPack = packStorefront(minimalRoot, { rev: 1 });
  const [minimalManifestBytes, minimalArchive] = await Promise.all([
    readFile(minimalPack.manifest.path),
    readFile(minimalPack.media_archive.path),
  ]);
  const minimalManifest = JSON.parse(minimalManifestBytes);
  const minimalSnapshot = storefrontSummarySnapshot(minimalManifest);

  const minimalItem = {
    ...item,
    app_id: 'studio.minimal',
    slug: 'minimal',
    display_name: 'Minimal',
    names: { en: 'Minimal', zh: '极简' },
    secondary_genres: [],
    tag_ids: [],
    has_storefront: true,
    active_revision: 1,
  };
  const second = {
    ...item,
    app_id: 'studio.notes',
    slug: 'notes',
    display_name: 'Notes',
    has_storefront: false,
    active_revision: null,
    primary_genre: null,
  };
  const dir = path.join(root, 'projections/catalog/v2'),
    repo = 'https://github.com/test/garden';
  await mkdir(path.join(dir, 'apps'), { recursive: true });
  const write = (name, object) => writeFile(path.join(dir, name), JSON.stringify(object));
  const spot = {
    id: 'visit',
    app_id: item.app_id,
    eyebrow: { en: 'Spotlight', zh: '精选' },
    headline: item.names,
    subheadline: item.summaries,
  };
  const taxonomy = {
    schema_version: 2,
    genres: [
      {
        id: 'lifestyle',
        slug: 'lifestyle',
        display_order: 1,
        label: item.names,
        description: item.summaries,
        icon_token: 'leaf',
      },
    ],
    tags: [{ id: 'garden', group: 'experience', label: item.names }],
  };
  const shelf = {
    id: 'web',
    kind: 'instant-web-play',
    layout: 'capsule-row',
    title: { en: 'Open in browser', zh: '网页版' },
    max_items: 5,
  };
  await write('home.json', {
    schema_version: 2,
    revision,
    taxonomy,
    hero_spotlight: [spot],
    shelves: [shelf],
  });
  await write('catalog.json', { schema_version: 2, revision, products: [item, minimalItem, second] });
  const meta = (name, bytes) => ({
    asset_url: repo + '/releases/download/storefront-v1/' + name,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  const record = {
    app_id: item.app_id,
    revision: 1,
    release: { tag: 'storefront-v1', immutable: true },
    summary_snapshot: snapshot,
    manifest_asset: meta('studio.garden-storefront-1.json', manifestBytes),
    media_archive: meta('studio.garden-storefront-1-media.zip', archive),
  };
  const minimalRecord = {
    app_id: minimalItem.app_id,
    revision: 1,
    release: { tag: 'storefront-v1', immutable: true },
    summary_snapshot: minimalSnapshot,
    manifest_asset: meta('studio.minimal-storefront-1.json', minimalManifestBytes),
    media_archive: meta('studio.minimal-storefront-1-media.zip', minimalArchive),
  };
  const shared = { schema_version: 2, publisher: null, repository: repo, license: 'MIT', native_info: {} };
  await write('apps/garden.json', { ...shared, product: item, storefront_release: record });
  await write('apps/minimal.json', { ...shared, product: minimalItem, storefront_release: minimalRecord });
  await write('apps/notes.json', { ...shared, product: second, storefront_release: null });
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
          name: 'public',
          modules: true,
          script: bundle.outputFiles[0].text,
          compatibilityDate: '2026-08-01',
          d1Databases: ['DB'],
          r2Buckets: ['ASSETS_BUCKET'],
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB'),
    bucket = await mf.getR2Bucket('ASSETS_BUCKET');
  for (const statement of (await readFile(path.join(here, 'schema.sql'), 'utf8')).split(/\n(?=CREATE )/u))
    await db.prepare(statement).run();
  for (const p of [item, minimalItem, second])
    await db
      .prepare(
        "INSERT INTO products(slug,app_id,display_name,publisher,repository,license,summary_en,summary_zh,pc_targets,capabilities,visible,blocked,origin,source_active,active_version,ready,policy_commit,client_id) VALUES(?,?,?,'test',?,'MIT','','','[]','[]',1,0,'community',1,'1.0.0',1,?,?)",
      )
      .bind(p.slug, p.app_id, p.display_name, repo, commit, 'web.' + p.slug)
      .run();
  const store = {
    query: (sql, ...v) =>
      db
        .prepare(sql)
        .bind(...v)
        .all(),
    put: (key, bytes) => bucket.put(key, bytes),
  };
  const info = {
    head: async () => commit,
    download: async (url) => {
      if (url.includes('studio.minimal')) return url.endsWith('.zip') ? minimalArchive : minimalManifestBytes;
      return url.endsWith('.zip') ? archive : manifestBytes;
    },
  };
  const result = await syncPublicStorefronts(root, commit, store, info);
  assert.equal(result.products, 3);
  const get = (q, opts) => mf.dispatchFetch('https://catalog.internal/.well-known/nimi-apps' + q, opts);
  const homeRes = await get('/home');
  assert.equal(homeRes.status, 200);
  assert.equal(homeRes.headers.get('cache-control'), 'public, max-age=60, must-revalidate');
  const homeEtag = homeRes.headers.get('etag');
  assert.ok(homeEtag);
  const home304 = await get('/home', { headers: { 'If-None-Match': homeEtag } });
  assert.equal(home304.status, 304);
  assert.equal(await home304.text(), '');
  const homeHead304 = await get('/home', { method: 'HEAD', headers: { 'If-None-Match': homeEtag } });
  assert.equal(homeHead304.status, 304);
  const h = await homeRes.json();
  assert.deepEqual(h.hero_spotlight[0].product.web, { url: 'https://garden.nimi.xyz/', version: '1.0.0', client_id: 'web.garden' });
  // Only products with reviewed storefronts (garden + minimal) appear; unreviewed `notes` is gated out fail closed!
  assert.equal(h.shelves[0].items.length, 2);
  const firstRes = await get('?limit=1');
  assert.equal(firstRes.headers.get('cache-control'), 'public, max-age=60, must-revalidate');
  const firstEtag = firstRes.headers.get('etag');
  assert.ok(firstEtag);
  assert.equal((await get('?limit=1', { headers: { 'If-None-Match': firstEtag } })).status, 304);
  const first = await firstRes.json();
  assert.equal(first.products.length, 1);
  assert.equal(first.products[0].slug, 'garden');
  assert.ok(first.next);
  const next = await (await get('?limit=1&after=' + first.next)).json();
  assert.equal(next.products[0].slug, 'minimal');
  assert.equal(next.products[0].media.hero_banner, undefined);
  assert.equal(next.next, null);
  const badFilterRes = await get('?genre=research&after=' + first.next);
  assert.equal(badFilterRes.status, 400);
  assert.equal(badFilterRes.headers.get('cache-control'), 'no-store');
  const detailRes = await get('/garden');
  assert.equal(detailRes.headers.get('cache-control'), 'public, max-age=60, must-revalidate');
  const detailEtag = detailRes.headers.get('etag');
  assert.ok(detailEtag);
  assert.equal((await get('/garden', { headers: { 'If-None-Match': detailEtag } })).status, 304);
  const details = await detailRes.json();
  assert.equal(details.detail_status, 'storefront_only');
  assert.equal(details.storefront.locales.zh.introduction_markdown, '# 花园');
  // Immutable presentation doc is edge-cached in caches.default after D1 admission: deleting from R2 still serves cached doc while unblocked.
  await bucket.delete('storefront-docs/studio.garden/storefront-1.json');
  const cachedDetailRes = await get('/garden');
  assert.equal(cachedDetailRes.status, 200);
  assert.equal((await cachedDetailRes.json()).storefront.locales.zh.introduction_markdown, '# 花园');
  const variant = details.media.capsule_wide.default.variants.w480;
  const image = await mf.dispatchFetch(variant);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  await db.prepare('UPDATE products SET blocked=1 WHERE slug=?').bind('garden').run();
  // Blocked product returns no-store and never returns stale 304 even with prior ETag.
  const blockedRes = await get('/garden', { headers: { 'If-None-Match': detailEtag } });
  assert.equal(blockedRes.status, 200);
  assert.equal(blockedRes.headers.get('cache-control'), 'no-store');
  const blockedBody = await blockedRes.json();
  assert.equal(blockedBody.detail_status, 'blocked');
  assert.equal(blockedBody.storefront, null);
  assert.equal(blockedBody.technical, null);
  assert.deepEqual((await (await get('/home')).json()).hero_spotlight, []);
  assert.equal((await mf.dispatchFetch(variant)).status, 404);
});

async function createV2WorkerFixture(t) {
  const here = fileURLToPath(new URL('../', import.meta.url));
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
          name: 'public',
          modules: true,
          script: bundle.outputFiles[0].text,
          compatibilityDate: '2026-08-01',
          d1Databases: ['DB'],
          r2Buckets: ['ASSETS_BUCKET'],
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const bucket = await mf.getR2Bucket('ASSETS_BUCKET');
  for (const statement of (await readFile(path.join(here, 'schema.sql'), 'utf8')).split(/\n(?=CREATE )/u)) {
    await db.prepare(statement).run();
  }
  const store = {
    query: (sql, ...v) =>
      db
        .prepare(sql)
        .bind(...v)
        .all(),
    put: (key, bytes) => bucket.put(key, bytes),
  };
  return { mf, db, bucket, store };
}

test('reconcilePolicies degrades missing or unreadable v2 catalog projections without blocking kill_switch sync and tracks projection updates', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-policy-decouple-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { db, store } = await createV2WorkerFixture(t);
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  const writeJsonFile = async (rel, data) => {
    const file = path.join(root, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data, null, 2));
  };

  git('init', '-qb', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await writeJsonFile('index.json', { apps: {} });
  await writeJsonFile('products/nimi.alpha/product.json', {
    schema_version: 2,
    app_id: 'nimi.alpha',
    slug: 'alpha',
    display_name: 'Alpha',
    publisher: 'nimiplatform',
    repository: 'https://github.com/nimiplatform/alpha',
    license: 'MIT',
    visibility: 'public',
    origin: 'nimi-official',
    kill_switch: { active: false, reason: null, revision: 0 },
  });
  await writeJsonFile('products/nimi.beta/product.json', {
    schema_version: 2,
    app_id: 'nimi.beta',
    slug: 'beta',
    display_name: 'Beta',
    publisher: 'nimiplatform',
    repository: 'https://github.com/nimiplatform/beta',
    license: 'MIT',
    visibility: 'public',
    origin: 'nimi-official',
    kill_switch: { active: false, reason: null, revision: 0 },
  });
  // alpha projection is missing (ENOENT); beta projection is unreadable malformed JSON.
  await mkdir(path.join(root, 'projections/catalog/v2/apps'), { recursive: true });
  await writeFile(path.join(root, 'projections/catalog/v2/apps/beta.json'), '{not-valid-json');

  const commitAll = (msg) => {
    git('add', '-A');
    git('commit', '-qm', msg);
    return git('rev-parse', 'HEAD');
  };

  let head = commitAll('initial v2 products without valid projections');
  await reconcilePolicies(root, head, store, async () => head);

  let alphaRow = await db.prepare('SELECT summary_en, summary_zh, blocked FROM products WHERE app_id=?').bind('nimi.alpha').first();
  let betaRow = await db.prepare('SELECT summary_en, summary_zh, blocked FROM products WHERE app_id=?').bind('nimi.beta').first();
  assert.deepEqual(alphaRow, { summary_en: '', summary_zh: '', blocked: 0 });
  assert.deepEqual(betaRow, { summary_en: '', summary_zh: '', blocked: 0 });

  // Touch alpha (still missing projection) AND trigger emergency kill_switch on beta in the same commit.
  await writeJsonFile('products/nimi.alpha/product.json', {
    schema_version: 2,
    app_id: 'nimi.alpha',
    slug: 'alpha',
    display_name: 'Alpha Updated',
    publisher: 'nimiplatform',
    repository: 'https://github.com/nimiplatform/alpha',
    license: 'MIT',
    visibility: 'public',
    origin: 'nimi-official',
    kill_switch: { active: false, reason: null, revision: 0 },
  });
  await writeJsonFile('products/nimi.beta/product.json', {
    schema_version: 2,
    app_id: 'nimi.beta',
    slug: 'beta',
    display_name: 'Beta',
    publisher: 'nimiplatform',
    repository: 'https://github.com/nimiplatform/beta',
    license: 'MIT',
    visibility: 'public',
    origin: 'nimi-official',
    kill_switch: { active: true, reason: 'emergency stop', revision: 1 },
  });
  head = commitAll('emergency kill switch on beta while alpha projection missing');
  await reconcilePolicies(root, head, store, async () => head);

  betaRow = await db.prepare('SELECT summary_en, summary_zh, blocked FROM products WHERE app_id=?').bind('nimi.beta').first();
  assert.deepEqual(betaRow, { summary_en: '', summary_zh: '', blocked: 1 });
  const state = await db.prepare('SELECT revision FROM registry_state WHERE singleton=1').first();
  assert.equal(state.revision, head);

  // Follow-up commit ONLY restores projections/catalog/v2/apps/alpha.json (products/ untouched).
  await writeJsonFile('projections/catalog/v2/apps/alpha.json', {
    schema_version: 2,
    product: {
      app_id: 'nimi.alpha',
      slug: 'alpha',
      summaries: { en: 'Restored English summary', zh: '已恢复中文摘要' },
    },
  });
  head = commitAll('restore alpha catalog projection');
  await reconcilePolicies(root, head, store, async () => head);

  alphaRow = await db.prepare('SELECT summary_en, summary_zh, blocked FROM products WHERE app_id=?').bind('nimi.alpha').first();
  assert.deepEqual(alphaRow, {
    summary_en: 'Restored English summary',
    summary_zh: '已恢复中文摘要',
    blocked: 0,
  });

  // The v1 portal still serves this product while its independent artwork is awaiting review.
  await writeJsonFile('projections/catalog/v2/apps/alpha.json', {
    schema_version: 2,
    product: { app_id: 'nimi.alpha', slug: 'alpha', summaries: {} },
  });
  head = commitAll('publish identity before its first storefront revision');
  await reconcilePolicies(root, head, store, async () => head);
  const retained = await db.prepare('SELECT summary_en, summary_zh FROM products WHERE app_id=?').bind('nimi.alpha').first();
  assert.deepEqual(retained, { summary_en: alphaRow.summary_en, summary_zh: alphaRow.summary_zh });
});

test('v2 publisher syncs technical docs idempotently without v1 syncStorefronts, rejects empty/invalid ?version=, and prunes superseded D1 revisions', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-v2-tech-prune-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { mf, db, bucket, store } = await createV2WorkerFixture(t);
  // Simulate a D1 database missing storefront_technical_docs and verify migratePublicStorefrontTables restores it idempotently from schema.sql.
  await db.prepare('DROP TABLE storefront_technical_docs').run();
  await migratePublicStorefrontTables(store);
  const migratedTable = await db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='storefront_technical_docs'")
    .first();
  assert.equal(migratedTable?.name, 'storefront_technical_docs');

  const iconBytes = artwork(128, 128, [30, 120, 180, 255]);
  const makeAppInfo = (version, targetId, readme) =>
    Buffer.from(
      JSON.stringify({
        format: 'nimi.app-info/v1',
        app_id: 'nimi.shijing',
        version,
        target_id: targetId,
        display_name: '时镜',
        summary: `ShiJing ${version} summary`,
        icon: { media_type: 'image/png', data_base64: iconBytes.toString('base64') },
        readme_markdown: readme,
        release_notes_markdown: `Notes for ${version}`,
        license: { identifier: 'MIT', text: 'MIT License' },
        carriers: ['native'],
        surface_tone: 'auto',
        access_mode: 'auth-required',
        app_access: ['runtime.consume'],
        ai_slots: [{ slot_id: 'main', capability_contract: 'text.generate', required: true }],
        capability_contract_refs: ['text.generate'],
        storage_policy: { kind: 'nimi-mediated-default', os_storage_disclosure: null },
        author: 'Nimi Team',
        homepage_url: 'https://nimi.ai/apps/shijing',
        support_url: 'https://github.com/nimiplatform/nimiapp-shijing/issues',
      }),
    );

  const infoV2Bytes = makeAppInfo('0.2.0', 'windows-x86_64', '# 时镜 0.2.0');
  const infoV1Bytes = makeAppInfo('0.1.0', 'macos-aarch64', '# 时镜 0.1.0');
  const sha = (buf) => createHash('sha256').update(buf).digest('hex');
  const infoV2Meta = {
    asset_url: 'https://example.invalid/nimi.shijing-0.2.0-windows-x86_64.app-info.json',
    size: infoV2Bytes.length,
    sha256: sha(infoV2Bytes),
  };
  const infoV1Meta = {
    asset_url: 'https://example.invalid/nimi.shijing-0.1.0-macos-aarch64.app-info.json',
    size: infoV1Bytes.length,
    sha256: sha(infoV1Bytes),
  };

  const writeJsonFile = async (rel, data) => {
    const file = path.join(root, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data));
  };

  await writeJsonFile('descriptors/nimi.shijing/0.2.0.json', {
    admission: { trust_tier: 'community' },
    candidate: {
      app_id: 'nimi.shijing',
      version: '0.2.0',
      targets: [
        {
          target_id: 'windows-x86_64',
          os: 'windows',
          arch: 'x86_64',
          size: 12000000,
          app_info: infoV2Meta,
        },
      ],
    },
  });
  await writeJsonFile('descriptors/nimi.shijing/0.1.0.json', {
    admission: { trust_tier: 'community' },
    candidate: {
      app_id: 'nimi.shijing',
      version: '0.1.0',
      targets: [
        {
          target_id: 'macos-aarch64',
          os: 'macos',
          arch: 'arm64',
          size: 11000000,
          app_info: infoV1Meta,
        },
      ],
    },
  });

  const publisher = {
    schema_version: 2,
    publisher_id: 'nimi-official',
    github_namespaces: ['nimiplatform'],
    display_name: { en: 'Nimi', zh: 'Nimi 官方' },
    website_url: 'https://nimi.ai',
    support_url: 'https://github.com/nimiplatform',
    verification_tier: 'first-party',
  };
  const taxonomy = {
    schema_version: 2,
    genres: [
      {
        id: 'lifestyle',
        slug: 'lifestyle',
        display_order: 1,
        label: { en: 'Lifestyle', zh: '生活' },
        description: { en: 'Lifestyle apps', zh: '生活应用' },
        icon_token: 'sun',
      },
    ],
    tags: [{ id: 'local-first', group: 'privacy', label: { en: 'Local first', zh: '本地优先' } }],
  };
  const product = {
    app_id: 'nimi.shijing',
    slug: 'shijing',
    publisher_id: 'nimi-official',
    display_name: '时镜',
    names: { en: 'ShiJing', zh: '时镜' },
    taglines: { en: 'Personal rhythm', zh: '个人节律' },
    summaries: { en: 'Rhythm companion', zh: '节律观察助手' },
    default_locale: 'zh',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['desktop'],
    bundled_target: null,
    pc_targets: ['macos-aarch64', 'windows-x86_64'],
    pc_target_releases: {
      'windows-x86_64': { version: '0.2.0', size: 12000000, os: 'windows', arch: 'x86_64', runtime_kind: 'managed-web' },
      'macos-aarch64': { version: '0.1.0', size: 11000000, os: 'macos', arch: 'arm64', runtime_kind: 'managed-web' },
    },
    capabilities: ['text.generate'],
    primary_genre: 'lifestyle',
    secondary_genres: [],
    tag_ids: ['local-first'],
    accent_color: '#203040',
    surface_tone: 'dark',
    has_storefront: false,
    active_revision: null,
    updated_at: '2026-11-01T00:00:00Z',
    published_at: '2026-11-01T00:00:00Z',
    blocked: false,
  };
  const nativeInfo = {
    'windows-x86_64': { version: '0.2.0', app_info: infoV2Meta, trust_tier: 'community', safety_declared: false },
    'macos-aarch64': { version: '0.1.0', app_info: infoV1Meta, trust_tier: 'community', safety_declared: false },
  };

  const writeCatalogRevision = async (rev, overrideNativeInfo = nativeInfo) => {
    await writeJsonFile('projections/catalog/v2/catalog.json', {
      schema_version: 2,
      revision: rev,
      products: [product],
    });
    await writeJsonFile('projections/catalog/v2/home.json', {
      schema_version: 2,
      revision: rev,
      taxonomy,
      hero_spotlight: [],
      shelves: [],
    });
    await writeJsonFile('projections/catalog/v2/apps/shijing.json', {
      schema_version: 2,
      product,
      publisher,
      license: 'MIT',
      repository: 'https://github.com/nimiplatform/nimiapp-shijing',
      native_info: overrideNativeInfo,
      storefront_release: null,
    });
  };

  const commit1 = '1'.repeat(40);
  await db
    .prepare(
      "INSERT INTO products(slug,app_id,display_name,publisher,repository,license,summary_en,summary_zh,pc_targets,pc_target_versions_json,capabilities,visible,blocked,origin,source_active,policy_commit) VALUES(?,?,?,'nimiplatform','https://github.com/nimiplatform/nimiapp-shijing','MIT','','',?,?,'[]',1,0,'nimi-official',0,?)",
    )
    .bind(
      product.slug,
      product.app_id,
      product.display_name,
      JSON.stringify(['macos-aarch64', 'windows-x86_64']),
      JSON.stringify({ 'windows-x86_64': '0.2.0', 'macos-aarch64': '0.1.0' }),
      commit1,
    )
    .run();

  const rev1 = '1'.repeat(64);
  // Negative check: projected sha256 mismatching Registry descriptor must reject before downloading.
  await writeCatalogRevision(rev1, {
    ...nativeInfo,
    'windows-x86_64': {
      ...nativeInfo['windows-x86_64'],
      app_info: { ...infoV2Meta, sha256: 'f'.repeat(64) },
    },
  });
  await assert.rejects(
    syncPublicStorefronts(root, commit1, store, {
      head: async () => commit1,
      download: async () => {
        throw new Error('must not download mismatched projection');
      },
    }),
    /does not match Registry descriptor/,
  );

  // Clean sync of rev1 writes storefront-docs/<appId>/<version>.json without v1 syncStorefronts.
  await writeCatalogRevision(rev1);
  const downloads = new Map([
    [infoV2Meta.asset_url, infoV2Bytes],
    [infoV1Meta.asset_url, infoV1Bytes],
  ]);
  let downloadCalls = 0;
  await syncPublicStorefronts(root, commit1, store, {
    head: async () => commit1,
    download: async (url) => {
      downloadCalls += 1;
      return downloads.get(url);
    },
  });
  assert.equal(downloadCalls, 2);
  assert.ok(await bucket.head('storefront-docs/nimi.shijing/0.2.0.json'));
  assert.ok(await bucket.head('storefront-docs/nimi.shijing/0.1.0.json'));

  const get = (q, opts) => mf.dispatchFetch('https://catalog.internal/.well-known/nimi-apps' + q, opts);
  const defaultRes = await get('/shijing');
  assert.equal(defaultRes.headers.get('cache-control'), 'public, max-age=60, must-revalidate');
  const defaultEtag = defaultRes.headers.get('etag');
  assert.ok(defaultEtag);
  assert.equal((await get('/shijing', { headers: { 'If-None-Match': defaultEtag } })).status, 304);
  const defaultDetail = await defaultRes.json();
  assert.equal(defaultDetail.detail_status, 'published');
  assert.equal(defaultDetail.technical.version, '0.2.0');
  assert.equal(defaultDetail.technical.readme_markdown, '# 时镜 0.2.0');
  assert.equal(defaultDetail.technical.admission_trust_tier, 'community');
  // Immutable technical doc is edge-cached in caches.default after D1 admission.
  await bucket.delete('storefront-docs/nimi.shijing/0.2.0.json');
  const cachedTechDetail = await (await get('/shijing')).json();
  assert.equal(cachedTechDetail.detail_status, 'published');
  assert.equal(cachedTechDetail.technical.readme_markdown, '# 时镜 0.2.0');

  // Updating app_info_sha in D1 busts the R2 edge cache key for the same (app_id, version).
  const prevTechRow = await db
    .prepare('SELECT app_info_sha FROM storefront_technical_docs WHERE app_id=? AND version=?')
    .bind('nimi.shijing', '0.2.0')
    .first();
  const rotatedSha = 'f'.repeat(64);
  await bucket.put(
    'storefront-docs/nimi.shijing/0.2.0.json',
    JSON.stringify({ ...defaultDetail.technical, readme_markdown: '# 时镜 0.2.0 (rotated)' }),
  );
  await db
    .prepare('UPDATE storefront_technical_docs SET app_info_sha=? WHERE app_id=? AND version=?')
    .bind(rotatedSha, 'nimi.shijing', '0.2.0')
    .run();
  const rotatedDetail = await (await get('/shijing')).json();
  assert.equal(rotatedDetail.technical.readme_markdown, '# 时镜 0.2.0 (rotated)');
  // Restore original sha + doc so subsequent rev2 reuse checks observe original state.
  await db
    .prepare('UPDATE storefront_technical_docs SET app_info_sha=? WHERE app_id=? AND version=?')
    .bind(prevTechRow.app_info_sha, 'nimi.shijing', '0.2.0')
    .run();
  await bucket.put('storefront-docs/nimi.shijing/0.2.0.json', JSON.stringify(defaultDetail.technical));

  const macDetail = await (await get('/shijing?version=0.1.0')).json();
  assert.equal(macDetail.detail_status, 'published');
  assert.equal(macDetail.technical.version, '0.1.0');
  assert.equal(macDetail.technical.readme_markdown, '# 时镜 0.1.0');

  // Absence of a storefront_technical_docs index row must treat technical doc as absent (pending) without probing unindexed R2 paths.
  const savedMacTechRow = await db
    .prepare('SELECT target_id, app_info_sha, doc_key FROM storefront_technical_docs WHERE app_id=? AND version=?')
    .bind('nimi.shijing', '0.1.0')
    .first();
  await db
    .prepare('DELETE FROM storefront_technical_docs WHERE app_id=? AND version=?')
    .bind('nimi.shijing', '0.1.0')
    .run();
  assert.ok(await bucket.head('storefront-docs/nimi.shijing/0.1.0.json'));
  const unindexedMacDetail = await (await get('/shijing?version=0.1.0')).json();
  assert.equal(unindexedMacDetail.detail_status, 'pending');
  assert.equal(unindexedMacDetail.technical, null);
  await db
    .prepare('INSERT INTO storefront_technical_docs(app_id,version,target_id,app_info_sha,doc_key) VALUES(?,?,?,?,?)')
    .bind('nimi.shijing', '0.1.0', savedMacTechRow.target_id, savedMacTechRow.app_info_sha, savedMacTechRow.doc_key)
    .run();

  // Explicit empty or invalid ?version= must return 400 invalid_version (not 200 with technical: null).
  for (const badQuery of [
    '/shijing?version=',
    '/shijing?version=not-a-semver',
    '/shijing?version=../secret',
    '/shijing?version=0.2.0&version=0.1.0',
  ]) {
    const res = await get(badQuery);
    assert.equal(res.status, 400, badQuery);
    assert.deepEqual(await res.json(), { error: 'invalid_version' });
  }
  const missingVersionRes = await get('/shijing?version=9.9.9');
  assert.equal(missingVersionRes.status, 404);
  assert.deepEqual(await missingVersionRes.json(), { error: 'version_not_found' });

  // Publish rev2 (different revision, same native versions) -> skips app-info downloads and retains [rev1, rev2].
  const rev2 = '2'.repeat(64);
  const commit2 = '2'.repeat(40);
  await writeCatalogRevision(rev2);
  await syncPublicStorefronts(root, commit2, store, {
    head: async () => commit2,
    download: async () => {
      throw new Error('technical docs must be idempotent across revisions');
    },
  });

  const snapshotTables = [
    'storefront_products_v2',
    'storefront_publishers',
    'storefront_taxonomy',
    'storefront_home',
  ];
  const revisionsIn = async (table) =>
    (await db.prepare(`SELECT DISTINCT revision FROM ${table} ORDER BY revision`).all()).results.map((r) => r.revision);

  for (const table of snapshotTables) {
    assert.deepEqual(await revisionsIn(table), [rev1, rev2], table + ' retains current + previous');
  }

  // Simulate an orphaned/aborted staging revision before rev3 activates.
  const revOrphan = '9'.repeat(64);
  await db
    .prepare(
      'INSERT INTO storefront_products_v2(revision,app_id,slug,publisher_id,primary_genre,featured_rank,updated_at,sort_name,search_text,genres_json,tags_json,modes_json,card_json,detail_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    .bind(revOrphan, product.app_id, product.slug, 'nimi-official', 'lifestyle', 0, '', 'orphan', 'orphan', '[]', '[]', '[]', '{}', null)
    .run();
  await db.prepare('INSERT INTO storefront_publishers VALUES (?,?,?)').bind(revOrphan, 'nimi-official', '{}').run();
  await db.prepare('INSERT INTO storefront_taxonomy VALUES (?,?)').bind(revOrphan, '{}').run();
  await db.prepare('INSERT INTO storefront_home VALUES (?,?)').bind(revOrphan, '{}').run();

  // Publish rev3 -> rev1 and revOrphan must be pruned from all 4 snapshot tables, keeping [rev2, rev3].
  const rev3 = '3'.repeat(64);
  const commit3 = '3'.repeat(40);
  await writeCatalogRevision(rev3);
  await syncPublicStorefronts(root, commit3, store, {
    head: async () => commit3,
    download: async () => {
      throw new Error('technical docs must remain cached');
    },
  });
  for (const table of snapshotTables) {
    assert.deepEqual(await revisionsIn(table), [rev2, rev3], table + ' prunes superseded revisions beyond current+1');
  }

  // Re-running sync at unchanged rev3 preserves [rev2, rev3] rollback window.
  const noop = await syncPublicStorefronts(root, commit3, store, {
    head: async () => commit3,
    download: async () => {
      throw new Error('unchanged revision must not download');
    },
  });
  assert.equal(noop.unchanged, true);
  for (const table of snapshotTables) {
    assert.deepEqual(await revisionsIn(table), [rev2, rev3], table + ' preserves rollback window on unchanged sync');
  }
});

test('bundled apps match ?os=windows|macos and empty hand-picked shelves are omitted without leaking app_ids', async (t) => {
  const { mf, db } = await createV2WorkerFixture(t);
  const rev = 'c'.repeat(64);
  const commit = 'd'.repeat(40);
  const taxonomy = {
    schema_version: 2,
    genres: [
      {
        id: 'companions-chat',
        slug: 'companions-chat',
        display_order: 1,
        label: { en: 'Companions', zh: '伙伴' },
        description: { en: 'Companion apps', zh: '伙伴应用' },
        icon_token: 'heart',
      },
    ],
    tags: [],
  };

  const makeCard = ({ app_id, slug, display_name, modes, pcTargets = {}, bundled = null }) => ({
    app_id,
    slug,
    publisher_id: null,
    display_name,
    names: { en: display_name, zh: display_name },
    taglines: { en: display_name, zh: display_name },
    summaries: { en: display_name, zh: display_name },
    default_locale: 'zh',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: modes,
    bundled_target: bundled,
    pc_targets: Object.keys(pcTargets),
    pc_target_releases: Object.fromEntries(
      Object.entries(pcTargets).map(([target, version]) => [target, { version }]),
    ),
    capabilities: [],
    primary_genre: 'companions-chat',
    secondary_genres: [],
    tag_ids: [],
    accent_color: '#223344',
    surface_tone: 'dark',
    has_storefront: true,
    active_revision: 1,
    updated_at: '2026-11-01T00:00:00Z',
    published_at: '2026-11-01T00:00:00Z',
    blocked: false,
    media: null,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/' + slug,
    safety_summary: null,
  });

  const apps = [
    {
      card: makeCard({
        app_id: 'nimi.zhiyu',
        slug: 'zhiyu',
        display_name: '织羽',
        modes: ['bundled'],
        bundled: { bundled_in: 'nimi-home-desktop', min_host_version: '0.3.0' },
      }),
      pcVersions: {},
      webActive: false,
    },
    {
      card: makeCard({
        app_id: 'nimi.winonly',
        slug: 'winonly',
        display_name: 'Win Only',
        modes: ['desktop'],
        pcTargets: { 'windows-x86_64': '1.0.0' },
      }),
      pcVersions: { 'windows-x86_64': '1.0.0' },
      webActive: false,
    },
    {
      card: makeCard({
        app_id: 'nimi.maconly',
        slug: 'maconly',
        display_name: 'Mac Only',
        modes: ['desktop'],
        pcTargets: { 'macos-aarch64': '1.0.0' },
      }),
      pcVersions: { 'macos-aarch64': '1.0.0' },
      webActive: false,
    },
    {
      card: makeCard({
        app_id: 'nimi.webonly',
        slug: 'webonly',
        display_name: 'Web Only',
        modes: ['hosted-web'],
      }),
      pcVersions: {},
      webActive: true,
    },
  ];

  await db
    .prepare('INSERT INTO storefront_active_catalog(singleton,revision,registry_commit) VALUES(1,?,?)')
    .bind(rev, commit)
    .run();
  await db
    .prepare('INSERT INTO storefront_taxonomy(revision,document_json) VALUES(?,?)')
    .bind(rev, JSON.stringify(taxonomy))
    .run();
  await db
    .prepare('INSERT INTO storefront_home(revision,document_json) VALUES(?,?)')
    .bind(
      rev,
      JSON.stringify({
        hero_spotlight: [],
        shelves: [
          {
            id: 'handpicked-mixed',
            kind: 'editorial-collection',
            layout: 'capsule-row',
            title: { en: 'Editor picks', zh: '编辑精选' },
            app_ids: ['nimi.winonly', 'nimi.maconly'],
            max_items: 4,
          },
          {
            id: 'handpicked-soon-blocked',
            kind: 'editorial-collection',
            layout: 'capsule-row',
            title: { en: 'Mac spotlight', zh: 'Mac 精选' },
            app_ids: ['nimi.maconly'],
            max_items: 4,
          },
          {
            id: 'handpicked-empty',
            kind: 'featured',
            layout: 'capsule-row',
            title: { en: 'Empty curated', zh: '空手选货架' },
            app_ids: [],
            max_items: 4,
          },
          {
            id: 'dynamic-web',
            kind: 'instant-web-play',
            layout: 'capsule-row',
            title: { en: 'Open in browser', zh: '网页直开' },
            max_items: 4,
          },
        ],
      }),
    )
    .run();

  for (const [rank, entry] of apps.entries()) {
    const c = entry.card;
    await db
      .prepare(
        "INSERT INTO products(slug,app_id,display_name,publisher,repository,license,summary_en,summary_zh,pc_targets,pc_target_versions_json,capabilities,visible,blocked,origin,source_active,active_version,ready,policy_commit,client_id) VALUES(?,?,?,'nimiplatform',?,'MIT','','',?,?,'[]',1,0,'nimi-official',?,?,?,?,?)",
      )
      .bind(
        c.slug,
        c.app_id,
        c.display_name,
        c.repository,
        JSON.stringify(c.pc_targets),
        JSON.stringify(entry.pcVersions),
        Number(entry.webActive),
        entry.webActive ? '1.0.0' : null,
        Number(entry.webActive),
        commit,
        entry.webActive ? 'web.' + c.slug : null,
      )
      .run();
    await db
      .prepare(
        'INSERT INTO storefront_products_v2(revision,app_id,slug,publisher_id,primary_genre,featured_rank,updated_at,sort_name,search_text,genres_json,tags_json,modes_json,card_json,detail_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .bind(
        rev,
        c.app_id,
        c.slug,
        null,
        c.primary_genre,
        rank,
        c.updated_at,
        c.display_name.toLowerCase(),
        `${c.slug}\n${c.display_name}`.toLowerCase(),
        JSON.stringify([c.primary_genre]),
        '[]',
        JSON.stringify(c.distribution_modes),
        JSON.stringify(c),
        `storefront-docs/${c.app_id}/storefront-1.json`,
      )
      .run();
  }

  const getJson = async (q) => (await mf.dispatchFetch('https://catalog.internal/.well-known/nimi-apps' + q)).json();
  const slugs = (page) => page.products.map((p) => p.slug).sort();

  // Bundled app 织羽 must be included for both ?os=windows and ?os=macos, with or without ?carrier=bundled.
  assert.deepEqual(slugs(await getJson('?carrier=bundled&os=windows')), ['zhiyu']);
  assert.deepEqual(slugs(await getJson('?carrier=bundled&os=macos')), ['zhiyu']);
  assert.deepEqual(slugs(await getJson('?os=windows')), ['winonly', 'zhiyu']);
  assert.deepEqual(slugs(await getJson('?os=macos')), ['maconly', 'zhiyu']);
  assert.deepEqual(slugs(await getJson('?carrier=desktop&os=windows')), ['winonly']);

  // Before blocking maconly: handpicked-empty is omitted (NOT filled dynamically); returned shelves never leak app_ids.
  const homeBefore = await getJson('/home');
  assert.deepEqual(
    homeBefore.shelves.map((s) => s.id),
    ['handpicked-mixed', 'handpicked-soon-blocked', 'dynamic-web'],
  );
  for (const shelf of homeBefore.shelves) {
    assert.equal(Object.hasOwn(shelf, 'app_ids'), false, `${shelf.id} must not expose raw app_ids`);
  }
  assert.deepEqual(
    homeBefore.shelves.find((s) => s.id === 'handpicked-mixed').items.map((p) => p.slug),
    ['winonly', 'maconly'],
  );

  // Block maconly -> handpicked-soon-blocked now has 0 surviving eligible apps and MUST be omitted from /home.
  await db.prepare('UPDATE products SET blocked=1 WHERE app_id=?').bind('nimi.maconly').run();
  const homeAfter = await getJson('/home');
  assert.deepEqual(
    homeAfter.shelves.map((s) => s.id),
    ['handpicked-mixed', 'dynamic-web'],
  );
  assert.deepEqual(
    homeAfter.shelves.find((s) => s.id === 'handpicked-mixed').items.map((p) => p.slug),
    ['winonly'],
  );
  assert.deepEqual(
    homeAfter.shelves.find((s) => s.id === 'dynamic-web').items.map((p) => p.slug),
    ['webonly'],
  );
});
