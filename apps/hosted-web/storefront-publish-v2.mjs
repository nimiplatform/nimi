import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Transformer } from '@napi-rs/image';
import {
  PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES,
  PUBLIC_STOREFRONT_MAX_BYTES,
  storefrontSummarySnapshot,
} from '../../app-tools/lib/public-storefront.mjs';
import { verifyPublicStorefrontArchive } from '../../app-tools/lib/storefront-release-verification.mjs';
import { compareSemverDesc } from './semver.mjs';

const digest = (b) => createHash('sha256').update(b).digest('hex');
const baseUrl = 'https://media.nimi.ai/';
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

export async function migratePublicStorefrontTables(store) {
  const sql = await readFile(new URL('./migrations/0003-storefront-v2.sql', import.meta.url), 'utf8');
  for (const stmt of sql.split(/;\s*(?:\n|$)/u).filter((s) => s.trim())) await store.query(stmt);
}

async function downloadAsset(asset, max, url, io) {
  if (asset.asset_url !== url || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > max)
    throw new Error('Invalid immutable storefront asset locator');
  const bytes = Buffer.from(await io.download(url, asset.size));
  if (bytes.length !== asset.size || digest(bytes) !== asset.sha256)
    throw new Error('Storefront release digest mismatch for ' + asset.asset_name);
  return bytes;
}

function mediaProjection(media, appId, variants) {
  const urlFor = (name) => baseUrl + encodeURIComponent(appId) + '/' + name;
  function asset(ref) {
    const name = ref.sha256 + (ref.media_type === 'image/png' ? '.png' : '.webp');
    return {
      width: ref.width,
      height: ref.height,
      media_type: ref.media_type,
      url: urlFor(name),
      ...(variants.has(name)
        ? { variants: Object.fromEntries(variants.get(name).map(([key, file]) => [key, urlFor(file)])) }
        : {}),
    };
  }
  function slot(s) {
    return {
      ...s,
      default: asset(s.default),
      ...(s.locales
        ? { locales: Object.fromEntries(Object.entries(s.locales).map(([k, v]) => [k, asset(v)])) }
        : {}),
    };
  }
  return Object.fromEntries(
    Object.entries(media).map(([role, v]) => [role, role === 'showcase' ? v.map(slot) : slot(v)]),
  );
}

async function publishPresentation(detail, store, io) {
  const record = detail.storefront_release,
    p = detail.product;
  if (!record) return { media: null, key: null };
  if (
    record.app_id !== p.app_id ||
    record.revision !== p.active_revision ||
    record.release?.immutable !== true ||
    !['storefront-v' + record.revision, 'storefront-' + p.slug + '-v' + record.revision].includes(
      record.release.tag,
    )
  ) {
    throw new Error('Inconsistent storefront release for ' + p.app_id);
  }
  const name = p.app_id + '-storefront-' + record.revision;
  const saved = (
    await store.query(
      'SELECT * FROM storefront_media_revisions WHERE app_id=? AND storefront_revision=?',
      p.app_id,
      record.revision,
    )
  ).results[0];
  if (saved) {
    if (
      saved.manifest_sha !== record.manifest_asset.sha256 ||
      saved.archive_sha !== record.media_archive.sha256
    )
      throw new Error('An immutable storefront revision changed: ' + name);
    return { media: JSON.parse(saved.slots_json), key: saved.detail_key };
  }
  const base = detail.repository + '/releases/download/' + record.release.tag + '/' + name;
  const [manifestBytes, zip] = await Promise.all([
    downloadAsset(record.manifest_asset, PUBLIC_STOREFRONT_MAX_BYTES, base + '.json', io),
    downloadAsset(record.media_archive, PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES, base + '-media.zip', io),
  ]);
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  const { manifest, refs, entries } = verifyPublicStorefrontArchive(doc, zip);
  if (
    manifest.app_id !== p.app_id ||
    manifest.revision !== record.revision ||
    !isDeepStrictEqual(storefrontSummarySnapshot(manifest), record.summary_snapshot)
  )
    throw new Error('Reviewed storefront snapshot differs for ' + p.app_id);
  const prefix = 'storefront-media/' + p.app_id + '/';
  const variants = new Map();
  for (const [file, info] of refs) {
    const bytes = entries.get(file).bytes;
    await store.put(prefix + file, bytes);
    if (
      ![...info.roles].some((role) =>
        ['capsule_wide', 'capsule_portrait', 'hero_banner', 'showcase'].includes(role),
      )
    )
      continue;
    const generated = [];
    for (const width of [480, 960]) {
      if (info.ref.width <= width) continue;
      const height = Math.max(1, Math.round((info.ref.height * width) / info.ref.width));
      const filename = info.ref.sha256 + '.w' + width + '.webp';
      await store.put(prefix + filename, new Transformer(bytes).resize(width, height).webpSync(86));
      generated.push(['w' + width, filename]);
    }
    if (generated.length) variants.set(file, generated);
  }
  const media = mediaProjection(manifest.media, p.app_id, variants);
  const key = 'storefront-docs/' + p.app_id + '/storefront-' + record.revision + '.json';
  const { format: _format, revision, brand, ...fields } = manifest;
  const projected = { ...fields, rev: revision, ...brand, media };
  await store.put(key, Buffer.from(JSON.stringify(projected)));
  const { showcase: _showcase, ...cardMedia } = media;
  const write = await store.query(
    'INSERT INTO storefront_media_revisions(app_id,storefront_revision,manifest_sha,archive_sha,detail_key,slots_json) VALUES(?,?,?,?,?,?) ON CONFLICT(app_id,storefront_revision) DO UPDATE SET detail_key=excluded.detail_key WHERE storefront_media_revisions.manifest_sha=excluded.manifest_sha AND storefront_media_revisions.archive_sha=excluded.archive_sha',
    p.app_id,
    record.revision,
    record.manifest_asset.sha256,
    record.media_archive.sha256,
    key,
    JSON.stringify(cardMedia),
  );
  if (write.meta?.changes === 0) throw new Error('Storefront revision changed concurrently: ' + name);
  return { media: cardMedia, key };
}

export async function syncPublicStorefronts(root, commit, store, io) {
  const dir = path.join(root, 'projections/catalog/v2');
  let catalog;
  try {
    catalog = await readJson(path.join(dir, 'catalog.json'));
  } catch (err) {
    if (err.code === 'ENOENT') return { enabled: false };
    throw err;
  }
  if ((await io.head()) !== commit) throw new Error('Registry changed before public storefront sync');
  const home = await readJson(path.join(dir, 'home.json'));
  const rev = catalog.revision;
  if (
    catalog.schema_version !== 2 ||
    !/^[0-9a-f]{64}$/u.test(rev) ||
    home.revision !== rev ||
    home.schema_version !== 2
  )
    throw new Error('Inconsistent catalog projections');
  const previous = (await store.query('SELECT * FROM storefront_active_catalog WHERE singleton=1'))
    .results[0];
  if (previous?.revision === rev) return { enabled: true, revision: rev, unchanged: true };
  const ranked = [
    ...new Set([
      ...home.hero_spotlight.map((s) => s.app_id),
      ...home.shelves.flatMap((s) => s.app_ids ?? []),
      ...catalog.products.map((p) => p.app_id),
    ]),
  ];
  const publishers = new Map();
  for (const p of catalog.products) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(p.slug))
      throw new Error('Invalid product slug in catalog');
    const detail = await readJson(path.join(dir, 'apps', p.slug + '.json'));
    if (!isDeepStrictEqual(p, detail.product)) throw new Error('Catalog/detail product mismatch');
    if (detail.publisher) publishers.set(detail.publisher.publisher_id, detail.publisher);
    const { media, key } = await publishPresentation(detail, store, io);
    const baseline = Object.values(detail.native_info).sort((a, b) =>
      compareSemverDesc(a.version, b.version),
    )[0];
    const card = {
      ...p,
      media,
      license: detail.license,
      repository: detail.repository,
      safety_summary: baseline ? { version: baseline.version, declared: baseline.safety_declared } : null,
    };
    const search = [
      p.slug,
      p.display_name,
      ...Object.values(p.names),
      ...Object.values(p.taglines),
      ...Object.values(p.summaries),
    ]
      .join('\n')
      .toLowerCase();
    await store.query(
      'INSERT OR REPLACE INTO storefront_products_v2(revision,app_id,slug,publisher_id,primary_genre,featured_rank,updated_at,sort_name,search_text,genres_json,tags_json,modes_json,card_json,detail_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      rev,
      p.app_id,
      p.slug,
      p.publisher_id,
      p.primary_genre,
      ranked.indexOf(p.app_id),
      p.updated_at ?? '',
      p.display_name.toLowerCase(),
      search,
      JSON.stringify([p.primary_genre, ...p.secondary_genres].filter(Boolean)),
      JSON.stringify(p.tag_ids),
      JSON.stringify(p.distribution_modes),
      JSON.stringify(card),
      key,
    );
  }
  for (const [id, publisher] of publishers)
    await store.query(
      'INSERT OR REPLACE INTO storefront_publishers VALUES (?,?,?)',
      rev,
      id,
      JSON.stringify(publisher),
    );
  await store.query(
    'INSERT OR REPLACE INTO storefront_taxonomy VALUES (?,?)',
    rev,
    JSON.stringify(home.taxonomy),
  );
  await store.query(
    'INSERT OR REPLACE INTO storefront_home VALUES (?,?)',
    rev,
    JSON.stringify({ hero_spotlight: home.hero_spotlight, shelves: home.shelves }),
  );
  if ((await io.head()) !== commit) throw new Error('Registry changed before catalog activation');
  const result = await store.query(
    'INSERT INTO storefront_active_catalog(singleton,revision,registry_commit) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision, registry_commit=excluded.registry_commit WHERE storefront_active_catalog.registry_commit IS ?',
    rev,
    commit,
    previous?.registry_commit ?? null,
  );
  if (result.meta?.changes === 0) throw new Error('Catalog activation conflicted with another publication');
  return { enabled: true, revision: rev, products: catalog.products.length };
}
