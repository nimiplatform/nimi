import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import { syncPublicStorefronts } from '../storefront-publish-v2.mjs';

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
  await write('catalog.json', { schema_version: 2, revision, products: [item, second] });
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
  const shared = { schema_version: 2, publisher: null, repository: repo, license: 'MIT', native_info: {} };
  await write('apps/garden.json', { ...shared, product: item, storefront_release: record });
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
          bindings: { NIMI_STOREFRONT_V2: '1' },
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB'),
    bucket = await mf.getR2Bucket('ASSETS_BUCKET');
  for (const statement of (await readFile(path.join(here, 'schema.sql'), 'utf8')).split(/\n(?=CREATE )/u))
    await db.prepare(statement).run();
  for (const p of [item, second])
    await db
      .prepare(
        "INSERT INTO products(slug,app_id,display_name,publisher,repository,license,summary_en,summary_zh,pc_targets,capabilities,visible,blocked,origin,source_active,active_version,ready,policy_commit) VALUES(?,?,?,'test',?,'MIT','','','[]','[]',1,0,'community',1,'1.0.0',1,?)",
      )
      .bind(p.slug, p.app_id, p.display_name, repo, commit)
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
    download: async (url) => (url.endsWith('.zip') ? archive : manifestBytes),
  };
  const result = await syncPublicStorefronts(root, commit, store, info);
  assert.equal(result.products, 2);
  const get = (q) => mf.dispatchFetch('https://catalog.internal/.well-known/nimi-apps' + q);
  const h = await (await get('/home')).json();
  assert.equal(h.hero_spotlight[0].product.web.url, 'https://garden.nimi.xyz/');
  assert.equal(h.shelves[0].items.length, 1);
  const first = await (await get('?limit=1')).json();
  assert.equal(first.products.length, 1);
  assert.ok(first.next);
  const next = await (await get('?limit=1&after=' + first.next)).json();
  assert.equal(next.products[0].slug, 'notes');
  assert.equal(next.next, null);
  assert.equal((await get('?genre=research&after=' + first.next)).status, 400);
  const details = await (await get('/garden')).json();
  assert.equal(details.detail_status, 'storefront_only');
  assert.equal(details.storefront.locales.zh.introduction_markdown, '# 花园');
  const variant = details.media.capsule_wide.default.variants.w480;
  const image = await mf.dispatchFetch(variant);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  await db.prepare('UPDATE products SET blocked=1 WHERE slug=?').bind('garden').run();
  assert.equal((await (await get('/garden')).json()).detail_status, 'blocked');
  assert.deepEqual((await (await get('/home')).json()).hero_spotlight, []);
  assert.equal((await mf.dispatchFetch(variant)).status, 404);
});
