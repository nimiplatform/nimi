import publishedInstallers from '../../config/published-installers.json' with { type: 'json' };
import { bundledInstallers } from '../../config/bundled-installers.mjs';
import { compareSemverDesc, validVersion } from '../../config/semver.mjs';

const root = '/.well-known/nimi-apps';
const validSlug = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const select =
  "SELECT json_extract(p.active_shell_bootstrap_json, '$.accessMode') AS web_access,c.*,b.value AS bundled_installers,p.blocked AS live_blocked,p.source_active,p.active_version,p.client_id,p.ready,p.pc_target_versions_json FROM storefront_products_v2 c JOIN products p ON p.app_id=c.app_id LEFT JOIN json_each(?) b ON b.key=c.app_id";
const publishedWeb = 'p.ready=1 AND p.source_active=1 AND p.active_version IS NOT NULL AND p.client_id IS NOT NULL';
const admittedDesktop = "EXISTS(SELECT 1 FROM json_each(p.pc_target_versions_json))";
const admittedBundle = 'b.key IS NOT NULL';
const bundledAppIds = [...new Set(publishedInstallers.flatMap(asset => asset.bundledApps))];

async function verifiedBundleTargets(db, revision) {
  if (!bundledAppIds.length) return {};
  const { results } = await db.prepare(`
    SELECT c.app_id, json_extract(c.card_json, '$.bundled_target.min_host_version') AS minimum
    FROM storefront_products_v2 c JOIN products p ON p.app_id=c.app_id
    WHERE c.revision=? AND p.visible=1 AND p.blocked=0 AND c.detail_key IS NOT NULL
      AND c.app_id IN (SELECT value FROM json_each(?))
      AND json_extract(c.card_json, '$.bundled_target.bundled_in')='nimi-home-desktop'
      AND EXISTS(SELECT 1 FROM json_each(c.modes_json) WHERE value='bundled')
  `).bind(revision, JSON.stringify(bundledAppIds)).all();
  const bundles = {};
  for (const row of results) {
    const installers = bundledInstallers(row.app_id, row.minimum, publishedInstallers)
      .map(({ target, version, url }) => ({ target, version, url }));
    if (installers.length) bundles[row.app_id] = installers;
  }
  return bundles;
}
const availableCarrier = `(${publishedWeb} OR ${admittedDesktop} OR ${admittedBundle})`;
const orderColumns = {
  featured: ['featured_rank', 'ASC'],
  updated: ['updated_at', 'DESC'],
  name: ['sort_name', 'ASC'],
};
function json(value, status) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const stripWeak = (value) => value.trim().replace(/^W\//u, '');
  const target = stripWeak(etag);
  return ifNoneMatch
    .split(',')
    .some((candidate) => candidate.trim() === '*' || stripWeak(candidate) === target);
}
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function cacheableJson(value) {
  const body = JSON.stringify(value);
  const etag = '"' + (await sha256Hex(new TextEncoder().encode(body))).slice(0, 32) + '"';
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'public, max-age=60, must-revalidate',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
  };
  return new Response(body, { status: 200, headers });
}
async function readCachedR2Json(bucket, objectKey, context, cacheVersion = null) {
  if (!objectKey) return null;
  const cache = globalThis.caches?.default ?? null;
  const cacheKey = cache
    ? new Request(
        'https://catalog.internal/_r2-doc-cache/' +
          objectKey.split('/').map(encodeURIComponent).join('/') +
          (cacheVersion ? '?v=' + encodeURIComponent(cacheVersion) : ''),
      )
    : null;
  if (cache && cacheKey) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit.json();
  }
  const object = await bucket.get(objectKey);
  if (!object) return null;
  const text = await object.text();
  const parsed = JSON.parse(text);
  if (cache && cacheKey) {
    const cached = new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=86400',
      },
    });
    if (context?.waitUntil) context.waitUntil(cache.put(cacheKey, cached));
    else await cache.put(cacheKey, cached);
  }
  return parsed;
}
function card(row, includeWebDeclaration = false) {
  const { web_info: webInfo, adult_targets: adultTargets = [], ...p } = JSON.parse(row.card_json),
    blocked = Boolean(row.live_blocked);
  const policyVersions = blocked ? {} : JSON.parse(row.pc_target_versions_json || '{}');
  const releases = {};
  for (const [target, version] of Object.entries(policyVersions)) {
    releases[target] =
      p.pc_target_releases[target]?.version === version ? p.pc_target_releases[target] : { version };
  }
  const installers = !blocked && row.bundled_installers ? JSON.parse(row.bundled_installers) : [];
  const displayed = Object.values(policyVersions).sort(compareSemverDesc)[0] ?? null;
  const web =
    !blocked && row.source_active && row.ready && row.active_version && row.client_id
      ? { url: 'https://' + p.slug + '.nimi.xyz/', version: row.active_version, client_id: row.client_id,
          ...(row.web_access === 'guest-preview' ? { access_mode: row.web_access } : {}) }
      : null;
  const reviewedWeb = web && webInfo?.version === web.version ? webInfo : null;
  const profile = reviewedWeb?.safety_profile;
  const adultWeb = profile?.intended_audience === 'adult' &&
    profile.content_descriptors.some(item => item === 'sexual-content' || item === 'violence');
  return {
    ...p,
    blocked,
    bundled_target: installers.length ? { ...p.bundled_target, installers } : null,
    distribution_modes: installers.length ? p.distribution_modes : p.distribution_modes.filter(mode => mode !== 'bundled'),
    pc_targets: Object.keys(releases),
    sensitive_adult: Boolean(adultWeb || adultTargets.some(([id, v]) => policyVersions[id] === v)),
    pc_target_releases: releases,
    displayed_version: displayed,
    web: web && includeWebDeclaration === true && reviewedWeb ? { ...web, safety_profile: reviewedWeb.safety_profile } : web,
    media: blocked ? null : p.media,
    has_storefront: !blocked && p.has_storefront,
    safety_summary: !blocked && displayed && p.safety_summary?.version === displayed
      ? p.safety_summary : !displayed && reviewedWeb ? { version: reviewedWeb.version, declared: Boolean(reviewedWeb.safety_profile) } : null,
  };
}
const cursorEncode = (obj) =>
  btoa(Array.from(new TextEncoder().encode(JSON.stringify(obj)), (b) => String.fromCharCode(b)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
function cursorDecode(s) {
  if (!/^[A-Za-z0-9_-]{1,2048}$/u.test(s)) return null;
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)),
      ),
    );
  } catch {
    return null;
  }
}
function requestFilter(url) {
  const p = url.searchParams;
  const sort = p.get('sort') ?? 'featured',
    carrier = p.get('carrier') || '',
    access = p.get('access') || '',
    cap = p.get('cap') || '',
    os = p.get('os') || '';
  const origin = p.get('origin') || '',
    genre = p.get('genre') || '',
    tag = p.get('tag') || '',
    q = (p.get('q') || '').trim().toLowerCase();
  const ls = p.get('limit') ?? '50',
    limit = Number(ls);
  if (
    !Object.hasOwn(orderColumns, sort) ||
    !['', 'desktop', 'hosted-web', 'bundled'].includes(carrier) ||
    !['', 'windows', 'macos'].includes(os) ||
    !['', 'guest-preview'].includes(access) ||
    (cap && !/^[a-z][a-z0-9_.-]{0,119}$/u.test(cap)) ||
    !['', 'nimi-official', 'open-source-adapted', 'community'].includes(origin) ||
    (genre && !validSlug.test(genre)) ||
    (tag && !validSlug.test(tag)) ||
    q.length > 160 ||
    !/^[1-9][0-9]?$/u.test(ls) ||
    limit > 50
  )
    return null;
  return { sort, carrier, access, cap, os, origin, genre, tag, q, limit };
}
async function list(url, rev, db, bundles, view, f) {
  const [column, direction] = orderColumns[f.sort];
  const conditions = ['c.revision=?', 'p.visible=1', 'p.blocked=0', 'c.detail_key IS NOT NULL', availableCarrier],
    args = [bundles, rev];
  if (f.q) {
    conditions.push('instr(c.search_text,?)>0');
    args.push(f.q);
  }
  if (f.origin) {
    conditions.push('p.origin=?');
    args.push(f.origin);
  }
  for (const [field, value] of [
    ['genres_json', f.genre],
    ['tags_json', f.tag],
    ['modes_json', f.carrier],
  ]) {
    if (value) {
      conditions.push('EXISTS(SELECT 1 FROM json_each(c.' + field + ') WHERE value=?)');
      args.push(value);
    }
  }
  if (f.access) {
    conditions.push(publishedWeb, "json_extract(p.active_shell_bootstrap_json,'$.accessMode')=?");
    args.push(f.access);
  }
  if (f.cap) {
    conditions.push("EXISTS(SELECT 1 FROM json_each(c.card_json,'$.capabilities') WHERE value=?)");
    args.push(f.cap);
  }
  if (f.carrier === 'bundled') conditions.push(admittedBundle);
  if (f.carrier === 'desktop') conditions.push(admittedDesktop);
  if (f.carrier === 'hosted-web')
    conditions.push(publishedWeb);
  if (f.os) {
    const osConditions = [];
    if (f.carrier !== 'bundled') {
      osConditions.push("EXISTS(SELECT 1 FROM json_each(p.pc_target_versions_json) WHERE key='desktop-universal' OR key=?)");
      args.push(f.os === 'windows' ? 'windows-x86_64' : 'macos-aarch64');
    }
    if (f.carrier !== 'desktop') {
      osConditions.push("EXISTS(SELECT 1 FROM json_each(b.value) WHERE json_extract(value, '$.target')=?)");
      args.push(f.os === 'windows' ? 'windows-amd64' : 'macos-arm64');
    }
    conditions.push('(' + osConditions.join(' OR ') + ')');
  }
  const scope = [view, f.sort, f.carrier, f.access, f.cap, f.os, f.origin, f.genre, f.tag, f.q];
  if (url.searchParams.has('after')) {
    const cursor = cursorDecode(url.searchParams.get('after'));
    if (
      !cursor ||
      JSON.stringify(cursor.scope) !== JSON.stringify(scope) ||
      !validSlug.test(cursor.slug) ||
      (f.sort === 'featured' ? !Number.isSafeInteger(cursor.value) : typeof cursor.value !== 'string')
    )
      return json({ error: 'invalid_cursor' }, 400);
    conditions.push(
      '(c.' + column + (direction === 'DESC' ? ' < ?' : ' > ?') + ' OR (c.' + column + '=? AND c.slug>?))',
    );
    args.push(cursor.value, cursor.value, cursor.slug);
  }
  const { results } = await db
    .prepare(
      select +
        ' WHERE ' +
        conditions.join(' AND ') +
        ' ORDER BY c.' +
        column +
        ' ' +
        direction +
        ',c.slug ASC LIMIT ?',
    )
    .bind(...args, f.limit + 1)
    .all();
  const rows = results.slice(0, f.limit),
    last = rows.at(-1);
  const next =
    results.length > f.limit ? cursorEncode({ scope, value: last[column], slug: last.slug }) : null;
  return cacheableJson({ schema_version: 2, revision: rev, products: rows.map(card), next });
}
async function home(rev, db, targets) {
  const bundles = JSON.stringify(targets);
  const [h, t] = await Promise.all([
    db.prepare('SELECT document_json FROM storefront_home WHERE revision=?').bind(rev).first(),
    db.prepare('SELECT document_json FROM storefront_taxonomy WHERE revision=?').bind(rev).first(),
  ]);
  if (!h || !t) return json({ error: 'catalog_unavailable' }, 503);
  const editorial = JSON.parse(h.document_json),
    now = Date.now();
  const publicWhere = ` WHERE c.revision=? AND p.visible=1 AND p.blocked=0 AND c.detail_key IS NOT NULL AND ${availableCarrier}`;
  async function pinned(ids) {
    if (!ids.length) return [];
    const { results } = await db
      .prepare(select + publicWhere + ' AND c.app_id IN (SELECT value FROM json_each(?))')
      .bind(bundles, rev, JSON.stringify(ids))
      .all();
    const byId = new Map(results.map((r) => [r.app_id, card(r)]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }
  const spots = editorial.hero_spotlight.filter(
    (s) => (!s.starts_at || Date.parse(s.starts_at) <= now) && (!s.ends_at || Date.parse(s.ends_at) > now),
  );
  const featured = new Map((await pinned(spots.map((s) => s.app_id))).map((p) => [p.app_id, p]));
  const shelves = [];
  for (const shelf of editorial.shelves) {
    let items;
    if (Array.isArray(shelf.app_ids)) items = await pinned(shelf.app_ids);
    else {
      let where = publicWhere,
        order = 'c.featured_rank,c.slug';
      const args = [rev];
      if (shelf.genre_id) {
        where += ' AND EXISTS(SELECT 1 FROM json_each(c.genres_json) WHERE value=?)';
        args.push(shelf.genre_id);
      }
      if (shelf.kind === 'instant-web-play')
        where += ' AND ' + publishedWeb;
      if (shelf.kind === 'bundled-core')
        where += ' AND ' + admittedBundle;
      if (shelf.kind === 'new-releases') order = "json_extract(c.card_json,'$.published_at') DESC,c.slug";
      const { results } = await db
        .prepare(select + where + ' ORDER BY ' + order + ' LIMIT ?')
        .bind(bundles, ...args, shelf.max_items)
        .all();
      items = results.map(card);
    }
    if (shelf.kind === 'instant-web-play') items = items.filter((p) => p.web);
    if (shelf.kind === 'bundled-core') items = items.filter((p) => p.distribution_modes.includes('bundled'));
    if (shelf.genre_id)
      items = items.filter(
        (p) => p.primary_genre === shelf.genre_id || p.secondary_genres.includes(shelf.genre_id),
      );
    if (items.length) {
      const { app_ids: _appIds, ...publicShelf } = shelf;
      shelves.push({ ...publicShelf, items: items.slice(0, shelf.max_items) });
    }
  }
  return cacheableJson(
    {
      schema_version: 2,
      revision: rev,
      taxonomy: JSON.parse(t.document_json),
      has_bundled_apps: Object.keys(targets).length > 0,
      hero_spotlight: spots
        .filter((s) => featured.has(s.app_id))
        .map((s) => ({ ...s, slug: featured.get(s.app_id).slug, product: featured.get(s.app_id) })),
      shelves,
    },
  );
}
function publicCacheKey(url, view, headers, filters) {
  if (headers.has('Authorization') || headers.has('Cookie') || headers.has('Range')) return null;
  const params = url.searchParams;
  const key = new URL('https://catalog.internal/_store/' + view + url.pathname);
  let allowed;
  if (url.pathname === root) {
    if (params.has('q')) return null;
    allowed = ['sort', 'carrier', 'access', 'cap', 'os', 'origin', 'genre', 'tag', 'limit', 'after'];
    for (const name of allowed) {
      const value = name === 'after' ? params.get(name) : filters[name];
      if (value !== null && value !== '') key.searchParams.set(name, value);
    }
    if (params.get('after') === '') return null;
  } else if (url.pathname === root + '/home') allowed = [];
  else if (url.pathname.startsWith(root + '/') && validSlug.test(url.pathname.slice(root.length + 1))) {
    allowed = ['version'];
    if (params.has('version')) key.searchParams.set('version', params.get('version'));
  } else return null;
  for (const name of params.keys()) if (!allowed.includes(name) || params.getAll(name).length > 1) return null;
  return new Request(key);
}

export async function publicStorefrontResponse(url, method, db, bucket, headers, context) {
  const filters = url.pathname === root ? requestFilter(url) : null;
  if (url.pathname === root && !filters) return json({ error: 'invalid_filter' }, 400);
  const state = await db.prepare(
    'SELECT revision, COALESCE((SELECT sequence FROM storefront_view_clock WHERE singleton=1),0) AS sequence FROM storefront_active_catalog WHERE singleton=1'
  ).first();
  if (!state) return json({ error: 'catalog_pending' }, 503);
  // The activation pointer does not change during suspensions or Web rollout.
  const view = await sha256Hex(new TextEncoder().encode(JSON.stringify([state.revision, state.sequence, publishedInstallers])));
  const cache = globalThis.caches?.default;
  const key = publicCacheKey(url, view, headers, filters);
  let response = cache && key ? await cache.match(key) : null;
  let age = null;
  if (response) {
    age = Math.ceil((Date.now() - Number(response.headers.get('X-Storefront-Cached-At'))) / 1000);
    if (age < 0 || age >= 60) response = null;
  }
  if (!response) {
    age = null;
    response = await readStorefront(url, state.revision, view, db, bucket, context, filters);
    if (response.status === 200 && key && cache && response.headers.get('Cache-Control')?.startsWith('public,')) {
      const copy = response.clone();
      copy.headers.set('X-Storefront-Cached-At', String(Date.now()));
      context.waitUntil(cache.put(key, copy));
    }
  }
  const result = new Headers(response.headers);
  result.delete('X-Storefront-Cached-At');
  if (age !== null) result.set('Age', String(age));
  if (!key) result.set('Cache-Control', 'no-store');
  else if (response.status === 200) result.set('X-Storefront-Served-At', String(Date.now()));
  const fresh = response.status === 200 && etagMatches(headers.get('If-None-Match'), result.get('ETag'));
  if (fresh || method === 'HEAD') await response.body?.cancel();
  return new Response(fresh || method === 'HEAD' ? null : response.body, {
    status: fresh ? 304 : response.status, headers: result,
  });
}

async function readStorefront(url, rev, view, db, bucket, context, filters) {
  const targets = await verifiedBundleTargets(db, rev);
  if (url.pathname === root + '/home') return home(rev, db, targets);
  const bundles = JSON.stringify(targets);
  if (url.pathname === root) return list(url, rev, db, bundles, view, filters);
  const key = url.pathname.slice(root.length + 1);
  if (!url.pathname.startsWith(root + '/') || !validSlug.test(key))
    return json({ error: 'not_found' }, 404);
  const row = await db
    .prepare(select + ` WHERE c.revision=? AND p.visible=1 AND c.detail_key IS NOT NULL AND (p.blocked=1 OR ${availableCarrier}) AND c.slug=?`)
    .bind(bundles, rev, key)
    .first();
  if (!row) {
    const withdrawn = await db.prepare('SELECT blocked FROM products WHERE slug=? AND blocked=1').bind(key).first();
    return withdrawn ? json({ error: 'blocked' }, 410) : json({ error: 'product_not_found' }, 404);
  }
  const p = card(row, true);
  if (p.blocked)
    return json(
      {
        schema_version: 2,
        ...p,
        revision: rev,
        detail_status: 'blocked',
        publisher: null,
        storefront: null,
        technical: null,
      },
      200,
    );
  let version = p.displayed_version;
  if (url.searchParams.has('version')) {
    const requestedVersions = url.searchParams.getAll('version');
    const requestedVersion = requestedVersions[0];
    if (
      requestedVersions.length !== 1 ||
      !requestedVersion ||
      requestedVersion.length > 128 ||
      !validVersion.test(requestedVersion)
    ) {
      return json({ error: 'invalid_version' }, 400);
    }
    if (!Object.values(p.pc_target_releases).some((t) => t.version === requestedVersion)) {
      return json({ error: 'version_not_found' }, 404);
    }
    version = requestedVersion;
  }
  const [pub, storefront, techDoc] = await Promise.all([
    row.publisher_id
      ? db
          .prepare('SELECT document_json FROM storefront_publishers WHERE revision=? AND publisher_id=?')
          .bind(rev, row.publisher_id)
          .first()
      : null,
    readCachedR2Json(bucket, row.detail_key, context),
    version
      ? db
          .prepare('SELECT app_info_sha, doc_key FROM storefront_technical_docs WHERE app_id=? AND version=?')
          .bind(p.app_id, version)
          .first()
      : null,
  ]);
  const nativeInfo =
    version && techDoc?.doc_key
      ? await readCachedR2Json(
          bucket,
          techDoc.doc_key,
          context,
          techDoc.app_info_sha ?? null,
        )
      : null;
  let technical = null;
  if (nativeInfo) {
    const { storefront: _oldMarketing, ...facts } = nativeInfo;
    technical = { ...facts, pc_target_releases: p.pc_target_releases };
  }
  const safetyDocument = version ? technical : p.web;
  const status =
    (row.detail_key && !storefront) || (version && !nativeInfo)
      ? 'pending'
      : storefront
        ? technical
          ? 'published'
          : 'storefront_only'
        : technical
          ? 'published'
          : 'product_only';
  const detail = {
    schema_version: 2,
    ...p,
    revision: rev,
    safety_summary: safetyDocument ? { version: safetyDocument.version, declared: Boolean(safetyDocument.safety_profile) } : null,
    detail_status: status,
    publisher: pub ? JSON.parse(pub.document_json) : null,
    storefront,
    technical,
  };
  return status === 'pending' ? json(detail, 200) : cacheableJson(detail);
}
