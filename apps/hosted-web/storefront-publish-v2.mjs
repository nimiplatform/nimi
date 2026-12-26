import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Transformer } from '@napi-rs/image';
import { APP_INFO_MAX_BYTES, validateAppInfo } from '../../app-tools/lib/app-info.mjs';
import {
  PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES,
  PUBLIC_STOREFRONT_MAX_BYTES,
  storefrontSummarySnapshot,
} from '../../app-tools/lib/public-storefront.mjs';
import { verifyPublicStorefrontArchive } from '../../app-tools/lib/storefront-release-verification.mjs';
import { compareSemverDesc } from '../../config/semver.mjs';

const digest = (b) => createHash('sha256').update(b).digest('hex');
const baseUrl = 'https://media.nimi.ai/';
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const TARGET_BASELINE_ORDER = ['windows-x86_64', 'macos-aarch64'];
const appIdPattern = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u;
const semverPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;
const SNAPSHOT_TABLES = [
  'storefront_products_v2',
  'storefront_publishers',
  'storefront_taxonomy',
  'storefront_home',
];

function targetBaselineRank(targetId) {
  const idx = TARGET_BASELINE_ORDER.indexOf(targetId);
  return idx === -1 ? TARGET_BASELINE_ORDER.length : idx;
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

async function publishPresentation(detail, store, io, saved) {
  const record = detail.storefront_release,
    p = detail.product;
  if (!record) return { media: null, key: null };
  if (
    record.app_id !== p.app_id ||
    record.revision !== p.active_revision ||
    record.release?.immutable !== true ||
    record.release.tag !== 'storefront-' + p.slug + '-v' + record.revision
  ) {
    throw new Error('Inconsistent storefront release for ' + p.app_id);
  }
  const name = p.app_id + '-storefront-' + record.revision;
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

async function syncTechnicalDocs(root, detail, store, io, technical) {
  const p = detail.product;
  const nativeInfo = detail.native_info ?? {};
  const pcReleases = p.pc_target_releases ?? {};
  for (const [targetId, rel] of Object.entries(pcReleases)) {
    if (nativeInfo[targetId]?.version !== rel?.version) {
      throw new Error(`Inconsistent native_info for ${p.app_id} target ${targetId}`);
    }
  }
  const targetEntries = Object.entries(nativeInfo);
  if (targetEntries.length === 0) return;
  if (!appIdPattern.test(p.app_id)) throw new Error('Invalid app_id in catalog: ' + p.app_id);

  const byVersion = new Map();
  for (const [targetId, entry] of targetEntries) {
    const version = entry?.version;
    if (typeof version !== 'string' || version.length > 128 || !semverPattern.test(version)) {
      throw new Error(`Invalid native release version for ${p.app_id} target ${targetId}`);
    }
    if (!byVersion.has(version)) byVersion.set(version, []);
    byVersion.get(version).push([targetId, entry]);
  }

  const activeVersions = [...byVersion.keys()].sort(compareSemverDesc);
  for (const version of activeVersions) {
    const [baselineTargetId, baselineEntry] = byVersion
      .get(version)
      .sort(([leftId], [rightId]) => {
        const diff = targetBaselineRank(leftId) - targetBaselineRank(rightId);
        return diff !== 0 ? diff : leftId.localeCompare(rightId, 'en');
      })[0];
    const descriptor = await readJson(path.join(root, 'descriptors', p.app_id, version + '.json'));
    if (descriptor?.candidate?.app_id !== p.app_id || descriptor?.candidate?.version !== version) {
      throw new Error(`Registry descriptor identity mismatch for ${p.app_id}@${version}`);
    }
    const target = Array.isArray(descriptor.candidate.targets)
      ? descriptor.candidate.targets.find((t) => t.target_id === baselineTargetId)
      : null;
    const expected = target?.app_info;
    const projected = baselineEntry?.app_info;
    if (
      !expected ||
      !projected ||
      typeof expected.asset_url !== 'string' ||
      !expected.asset_url ||
      !Number.isSafeInteger(expected.size) ||
      expected.size < 1 ||
      expected.size > APP_INFO_MAX_BYTES ||
      typeof expected.sha256 !== 'string' ||
      !sha256Pattern.test(expected.sha256) ||
      projected.asset_url !== expected.asset_url ||
      projected.size !== expected.size ||
      projected.sha256 !== expected.sha256
    ) {
      throw new Error(`Projected app_info does not match Registry descriptor for ${p.app_id}@${version}`);
    }
    const trustTier = descriptor.admission?.trust_tier ?? null;
    if (baselineEntry.trust_tier !== undefined && baselineEntry.trust_tier !== trustTier) {
      throw new Error(`Projected trust_tier differs from Registry descriptor for ${p.app_id}@${version}`);
    }

    const docKey = `storefront-docs/${p.app_id}/${version}.json`;
    const saved = technical.get(p.app_id + '@' + version);
    if (saved && saved.target_id === baselineTargetId) {
      if (saved.app_info_sha !== expected.sha256 || saved.doc_key !== docKey) {
        throw new Error(`Immutable technical doc changed for ${p.app_id}@${version}`);
      }
      continue;
    }

    const infoBytes = Buffer.from(await io.download(expected.asset_url, expected.size));
    if (infoBytes.length !== expected.size || digest(infoBytes) !== expected.sha256) {
      throw new Error(`App info digest mismatch for ${p.app_id}@${version}`);
    }
    const info = validateAppInfo(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(infoBytes)));
    if (info.app_id !== p.app_id || info.version !== version || info.target_id !== baselineTargetId) {
      throw new Error(`App info identity mismatch for ${p.app_id}@${version}`);
    }
    const immutableDoc = {
      schema_version: 1,
      app_id: p.app_id,
      version,
      display_name: info.display_name,
      summary: info.summary,
      readme_markdown: info.readme_markdown,
      release_notes_markdown: info.release_notes_markdown || '',
      license: info.license,
      author: info.author || '',
      homepage_url: info.homepage_url || '',
      support_url: info.support_url || '',
      carriers: info.carriers,
      surface_tone: info.surface_tone,
      access_mode: info.access_mode,
      app_access: info.app_access,
      ai_slots: info.ai_slots,
      capability_contract_refs: info.capability_contract_refs,
      storage_policy: info.storage_policy,
      safety_profile: info.safety_profile ?? null,
      admission_trust_tier: trustTier,
      ...(info.storefront ? { storefront: info.storefront } : {}),
      ...(info.localization ? { localization: info.localization } : {}),
    };
    await store.put(docKey, Buffer.from(JSON.stringify(immutableDoc), 'utf8'));
    const write = await store.query(
      'INSERT INTO storefront_technical_docs(app_id,version,target_id,app_info_sha,doc_key) VALUES(?,?,?,?,?) ON CONFLICT(app_id,version) DO UPDATE SET target_id=excluded.target_id, app_info_sha=excluded.app_info_sha, doc_key=excluded.doc_key WHERE (storefront_technical_docs.target_id=excluded.target_id AND storefront_technical_docs.app_info_sha=excluded.app_info_sha) OR storefront_technical_docs.target_id<>excluded.target_id',
      p.app_id,
      version,
      baselineTargetId,
      expected.sha256,
      docKey,
    );
    if (write.meta?.changes === 0) {
      throw new Error(`Technical doc changed concurrently for ${p.app_id}@${version}`);
    }
  }
}

async function pruneSupersededRevisions(store, activeRev, previousRev) {
  const keep = previousRev && previousRev !== activeRev ? [activeRev, previousRev] : [activeRev];
  const placeholders = keep.map(() => '?').join(',');
  for (const table of SNAPSHOT_TABLES) {
    await store.query(
      `DELETE FROM ${table} WHERE revision NOT IN (${placeholders}) AND (SELECT revision FROM storefront_active_catalog WHERE singleton=1)=?`,
      ...keep,
      activeRev,
    );
  }
}

const productColumns = ['app_id','slug','publisher_id','primary_genre','featured_rank','updated_at','sort_name',
  'search_text','genres_json','tags_json','modes_json','card_json','detail_key'];

async function prefetch(store, products, previousRev) {
  const presentations = new Map(), technical = new Map(), previous = new Map();
  for (let i = 0; i < products.length; i += 50) {
    const batch = products.slice(i, i + 50);
    const ids = JSON.stringify(batch.map(p => p.app_id));
    const mediaKeys = JSON.stringify(batch.map(p => [p.app_id, p.active_revision]));
    const docKeys = JSON.stringify(batch.flatMap(p =>
      [...new Set(Object.values(p.pc_target_releases).map(t => t.version))].map(v => [p.app_id, v])));
    const [media, docs, cards] = await Promise.all([
      store.query("SELECT m.* FROM json_each(?) k JOIN storefront_media_revisions m ON m.app_id=json_extract(k.value,'$[0]') AND m.storefront_revision=json_extract(k.value,'$[1]')", mediaKeys),
      store.query("SELECT d.* FROM json_each(?) k JOIN storefront_technical_docs d ON d.app_id=json_extract(k.value,'$[0]') AND d.version=json_extract(k.value,'$[1]')", docKeys),
      previousRev ? store.query('SELECT * FROM storefront_products_v2 WHERE revision=? AND app_id IN (SELECT value FROM json_each(?))', previousRev, ids) : null,
    ]);
    for (const row of media.results) presentations.set(row.app_id, row);
    for (const row of docs.results) technical.set(row.app_id + '@' + row.version, row);
    for (const row of cards?.results ?? []) previous.set(row.app_id, row);
  }
  return { presentations, technical, previous };
}

// The D1 HTTP adapter submits one statement per request. Stay below 100 bound parameters.
async function writeRows(store, table, columns, rows) {
  const size = Math.floor(100 / columns.length);
  for (let i = 0; i < rows.length; i += size) {
    const batch = rows.slice(i, i + size);
    const values = batch.map(() => '(' + columns.map(() => '?').join(',') + ')');
    const write = await store.query(
      'INSERT OR REPLACE INTO ' + table + '(' + columns.join(',') + ') VALUES ' + values.join(','),
      ...batch.flat(),
    );
    if (write.meta?.changes !== batch.length) throw new Error('Incomplete storefront write for ' + table);
  }
}

export async function syncPublicStorefronts(root, commit, store, io) {
  const dir = path.join(root, 'projections/catalog/v2');
  const catalog = await readJson(path.join(dir, 'catalog.json'));
  if ((await io.head()) !== commit) throw new Error('Registry changed before public storefront sync');
  const home = await readJson(path.join(dir, 'home.json'));
  const revision = catalog.revision;
  if (
    catalog.schema_version !== 2 ||
    !/^[0-9a-f]{64}$/u.test(revision) ||
    home.revision !== revision ||
    home.schema_version !== 2
  )
    throw new Error('Inconsistent catalog projections');
  // Policy may have applied independent changes while one desktop target is still propagating.
  // Use a distinct partial revision so retrying this very commit can activate the complete catalog.
  const applied = (await store.query('SELECT app_id,blocked,pc_target_versions_json FROM products')).results;
  const policies = new Map(applied.map(row => [row.app_id, row]));
  const deferred = new Set();
  for (const p of catalog.products) {
    const policy = policies.get(p.app_id);
    const current = JSON.parse(policy?.pc_target_versions_json ?? '{}');
    if (policy?.blocked || Object.entries(p.pc_target_releases).some(([id, target]) => current[id] !== target.version)) {
      deferred.add(p.app_id);
    }
  }
  const rev = deferred.size ? digest(JSON.stringify([revision, [...deferred].sort()])) : revision;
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
  const publishers = new Map(), changed = [], unchanged = [];
  const saved = await prefetch(store, catalog.products, previous?.revision);
  const ranks = new Map(ranked.map((id, i) => [id, i]));
  for (const p of catalog.products) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(p.slug))
      throw new Error('Invalid product slug in catalog');
    const detail = await readJson(path.join(dir, 'apps', p.slug + '.json'));
    if (!isDeepStrictEqual(p, detail.product)) throw new Error('Catalog/detail product mismatch');
    if (detail.publisher) publishers.set(detail.publisher.publisher_id, detail.publisher);
    if (deferred.has(p.app_id)) {
      const old = saved.previous.get(p.app_id);
      if (old?.detail_key && old.publisher_id === p.publisher_id) unchanged.push(p.app_id);
      continue;
    }
    const { media, key } = await publishPresentation(detail, store, io, saved.presentations.get(p.app_id));
    await syncTechnicalDocs(root, detail, store, io, saved.technical);
    const baseline = Object.values(detail.native_info).sort((a, b) =>
      compareSemverDesc(a.version, b.version),
    )[0];
    const card = {
      ...p,
      media,
      license: detail.license,
      repository: detail.repository,
      ...(detail.web_info ? { web_info: detail.web_info } : {}),
      adult_targets: Object.entries(detail.native_info)
        .filter(([, info]) => info.sensitive_adult)
        .map(([target, info]) => [target, info.version]),
      safety_summary: baseline ? { version: baseline.version, declared: baseline.safety_declared } : null,
    };
    const search = [
      p.app_id,
      p.slug,
      p.display_name,
      ...Object.values(p.names),
      ...Object.values(p.taglines),
      ...Object.values(p.summaries),
    ]
      .join('\n')
      .toLowerCase();
    const row = [
      p.app_id,
      p.slug,
      p.publisher_id,
      p.primary_genre,
      ranks.get(p.app_id),
      p.updated_at ?? '',
      p.display_name.toLowerCase(),
      search,
      JSON.stringify([p.primary_genre, ...p.secondary_genres].filter(Boolean)),
      JSON.stringify(p.tag_ids),
      JSON.stringify(p.distribution_modes),
      JSON.stringify(card),
      key,
    ];
    const old = saved.previous.get(p.app_id);
    if (old && productColumns.every((field, index) => old[field] === row[index])) unchanged.push(p.app_id);
    else changed.push([rev, ...row]);
  }
  if ((await io.head()) !== commit) throw new Error('Registry changed during catalog staging');
  if (unchanged.length) {
    const fields = productColumns.join(',');
    const copy = await store.query(
      'INSERT OR REPLACE INTO storefront_products_v2(revision,' + fields + ') SELECT ?,' + fields +
        ' FROM storefront_products_v2 WHERE revision=? AND app_id IN (SELECT value FROM json_each(?))',
      rev, previous.revision, JSON.stringify(unchanged),
    );
    if (copy.meta?.changes !== unchanged.length) throw new Error('Incomplete storefront copy');
  }
  await writeRows(store, 'storefront_products_v2', ['revision', ...productColumns], changed);
  await writeRows(store, 'storefront_publishers', ['revision','publisher_id','document_json'],
    [...publishers].map(([id, publisher]) => [rev, id, JSON.stringify(publisher)]));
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
  await pruneSupersededRevisions(store, rev, previous?.revision ?? null);
  return { enabled: true, revision: rev, products: unchanged.length + changed.length };
}
