import { normalizeReleaseShellBootstrap } from '../../app-tools/lib/web-shell-bootstrap.mjs';
import { createHash, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AwsClient } from 'aws4fetch';
import { readNimiAppArchive } from '../../app-tools/lib/app-pack.mjs';
import { REALM_PROFILES } from '../../app-tools/lib/realm-environments.generated.mjs';
import { compareSemverDesc } from '../../config/semver.mjs';
import {
  isForbiddenBundleEntry,
  isValidSha256,
  isValidShellVersion,
  isValidSlug,
  shellRelease,
} from './shell-bootstrap.mjs';
import { syncPublicStorefronts } from './storefront-publish-v2.mjs';

export { compareSemverDesc };

const repository = 'nimiplatform/nimi-app-registry';
const columns = [
  'slug',
  'app_id',
  'pc_target_versions_json',
  'visible',
  'blocked',
  'origin',
  'client_id',
  'source_revision',
  'source_active',
  'policy_commit',
];
const HOSTED_WEB_MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const HOSTED_WEB_MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const git = (root, ...args) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 128 * 1024 * 1024 }).trim();
function required(env, name) {
  if (!env[name]) throw new Error('Missing ' + name);
  return env[name];
}
const readJson = async (root, file) => JSON.parse(await readFile(path.join(root, file), 'utf8'));
async function dir(root, name) {
  try {
    return await readdir(path.join(root, name));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export function cloudflareStore(env) {
  const account = required(env, 'CLOUDFLARE_ACCOUNT_ID'),
    database = required(env, 'CLOUDFLARE_HOSTED_WEB_DATABASE_ID');
  const bucket = required(env, 'CLOUDFLARE_HOSTED_WEB_BUCKET'),
    token = required(env, 'CLOUDFLARE_HOSTED_WEB_API_TOKEN');
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(account);
  let r2Signer;
  async function request(url, init) {
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      headers: { ...init.headers, Authorization: 'Bearer ' + token },
    });
    if (!response.ok) throw new Error('Cloudflare request failed: HTTP ' + response.status);
    const envelope = await response.json();
    if (envelope.success !== true)
      throw new Error('Cloudflare rejected the operation: ' + JSON.stringify(envelope.errors));
    return envelope.result;
  }
  async function ensureR2Signer() {
    if (!r2Signer) {
      const identity = await request(base + '/tokens/verify', { method: 'GET' });
      if (!identity?.id || identity.status !== 'active') throw new Error('Inactive R2 publisher token');
      r2Signer = new AwsClient({
        accessKeyId: identity.id,
        secretAccessKey: createHash('sha256').update(token).digest('hex'),
        region: 'auto',
        service: 's3',
      });
    }
    return r2Signer;
  }
  return {
    async query(statement, ...values) {
      // The D1 HTTP API takes string parameters; represent null as SQL NULL in our own fixed statements.
      const params = [];
      let index = 0;
      const sql = statement.replace(/\?/g, () => {
        const value = values[index++];
        if (value === null) return 'NULL';
        params.push(String(value));
        return '?';
      });
      if (index !== values.length) throw new Error('Incorrect D1 argument count');
      const result = await request(base + '/d1/database/' + encodeURIComponent(database) + '/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql, params }),
      });
      if (result.length !== 1 || result[0].success !== true) throw new Error('D1 statement failed');
      return result[0];
    },
    async put(key, bytes, putOptions = {}) {
      const signer = await ensureR2Signer();
      const objectPath = [bucket, ...key.split('/')].map(encodeURIComponent).join('/');
      const headers = {
        'Content-Type': 'application/octet-stream',
        ...(putOptions?.ifNoneMatch ? { 'If-None-Match': putOptions.ifNoneMatch } : {}),
      };
      const signed = await signer.sign('https://' + account + '.r2.cloudflarestorage.com/' + objectPath, {
        method: 'PUT',
        headers,
        body: bytes,
      });
      const response = await fetch(signed, { redirect: 'error' });
      await response.body?.cancel();
      if (putOptions?.ifNoneMatch && response.status === 412) {
        return { preconditionFailed: true };
      }
      if (!response.ok) throw new Error('R2 S3 upload failed: HTTP ' + response.status);
      return { preconditionFailed: false };
    },
    async get(key) {
      const signer = await ensureR2Signer();
      const objectPath = [bucket, ...key.split('/')].map(encodeURIComponent).join('/');
      const signed = await signer.sign('https://' + account + '.r2.cloudflarestorage.com/' + objectPath, {
        method: 'GET',
      });
      const response = await fetch(signed, { redirect: 'error' });
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('R2 S3 download failed: HTTP ' + response.status);
      }
      return Buffer.from(await response.arrayBuffer());
    },
  };
}

async function checkoutProduct(root, appId, product) {
  const stem = 'products/' + appId;
  const p = product ?? await readJson(root, stem + '/product.json');
  if (p.app_id !== appId || !isValidSlug(p.slug))
    throw new Error('Unexpected Registry product');
  const sources = await Promise.all(
    (await dir(root, stem + '/sources')).map((f) => readJson(root, stem + '/sources/' + f)),
  );
  return { p, web: sources.find((s) => s.kind === 'hosted-web'), stem };
}

async function liveHead() {
  const result = await fetch('https://api.github.com/repos/' + repository + '/commits/main', {
    headers: {
      Accept: 'application/vnd.github.sha',
      ...(process.env.GITHUB_TOKEN ? { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN } : {}),
    },
    redirect: 'error',
  });
  if (!result.ok) throw new Error('Could not confirm Registry main: HTTP ' + result.status);
  return (await result.text()).trim();
}

function nativeTargetVersions(row) {
  if (row?.visibility !== 'public' || !row.latest_admitted_release_by_target) return {};
  const out = {};
  for (const targetId of Object.keys(row.latest_admitted_release_by_target).sort()) {
    const descriptorId = row.latest_admitted_release_by_target[targetId]?.descriptor_id;
    const at = typeof descriptorId === 'string' ? descriptorId.lastIndexOf('@') : -1;
    const version = at > 0 ? descriptorId.slice(at + 1) : '';
    if (!version) throw new Error('Invalid desktop target pointer for ' + targetId);
    out[targetId] = version;
  }
  return out;
}

export async function readPublishedDesktopIndex(key = required(process.env, 'NIMI_REGISTRY_PUBLIC_KEY')) {
  const base = 'https://registry.nimi.ai/desktop/v1/';
  const read = async (key, max) => {
    const response = await fetch(base + key, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (response.status !== 200) throw new Error('Desktop publication unavailable: ' + response.status);
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > max) throw new Error('Invalid desktop object size');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, length);
  };
  const envelope = JSON.parse(await read('current.json', 16384));
  const publicKey = Buffer.from(key, 'base64');
  const payload = Buffer.from(envelope.payload, 'base64');
  if (envelope.kid !== 'registry-v1' || publicKey.length !== 32 || !verify(null, payload, {
    key: { kty: 'OKP', crv: 'Ed25519', x: publicKey.toString('base64url') }, format: 'jwk',
  }, Buffer.from(envelope.signature, 'base64'))) throw new Error('Desktop publication signature failed');
  const { schema, repository: source, issued, expires, targets, commit, generation } = JSON.parse(payload);
  const now = Math.floor(Date.now() / 1000);
  if (schema !== 'nimi-desktop/v1' || source !== repository || !Number.isSafeInteger(issued) ||
      !Number.isSafeInteger(generation) || generation < 1 || !/^[a-f0-9]{40}$/u.test(commit) ||
      !Number.isSafeInteger(expires) || issued > now || expires <= now || expires - issued > 30 * 86400 ||
      !isValidSha256(targets?.sha256)) throw new Error('Invalid or expired desktop publication');
  const bytes = await read('indexes/' + targets.sha256 + '.json', 4 * 1024 * 1024);
  if (bytes.length !== targets.size || createHash('sha256').update(bytes).digest('hex') !== targets.sha256)
    throw new Error('Desktop index readback mismatch');
  const index = JSON.parse(bytes);
  if (index.schema !== 1 || !index.apps) throw new Error('Invalid desktop index');
  return index.apps;
}

async function checkPublishedTargets(root, p, versions, published) {
  if (published?.visibility !== 'public' || published.kill_switch?.active !== false ||
      published.kill_switch.revision !== p.kill_switch.revision)
    throw new Error('Desktop policy is not published for ' + p.app_id);
  for (const [id, version] of Object.entries(versions)) {
    const target = published.targets[id];
    const bytes = await readFile(path.join(root, 'descriptors', p.app_id, version + '.json'));
    if (target?.version !== version || target.descriptor_bytes !== bytes.length ||
        target.descriptor_sha256 !== createHash('sha256').update(bytes).digest('hex'))
      throw new Error('Desktop target is not published for ' + p.app_id + '/' + id);
  }
}

export async function reconcilePolicies(root, sha, store, confirmHead = liveHead, readDesktop = readPublishedDesktopIndex) {
  const checkpoint = (await store.query('SELECT revision FROM registry_state WHERE singleton=1')).results[0]
    ?.revision;
  if ((await confirmHead()) !== sha) throw new Error('Registry checkout superseded');
  const legacy = (await readdir(root)).includes('index.json');
  if (checkpoint && checkpoint !== sha) git(root, 'merge-base', '--is-ancestor', checkpoint, sha);
  // A partially applied commit can be reverted before the next successful checkpoint.
  const paths = checkpoint && checkpoint !== sha ? git(root, 'log', '--format=', '--name-only', checkpoint + '..' + sha, '--', 'products')
    .split(/\r?\n/u).filter(Boolean) : [];
  // A mixed checkout must not translate missing desktop approvals into empty D1 pointers.
  // Read every required local input before the first normal write, including on the initial migration.
  const products = new Map();
  let inputError = legacy ? new Error('Legacy Registry root index.json is not a supported input') : null;
  for (const id of await readdir(path.join(root, 'products'))) {
    const stem = 'products/' + id;
    const product = await readJson(root, stem + '/product.json');
    let versions = {};
    const active = (await dir(root, stem + '/desktop')).includes('active.json');
    if (active !== product.distribution_modes.includes('desktop')) {
      inputError ??= new Error('Expected desktop/active.json to match distribution_modes for ' + id);
    } else if (active) {
      const row = await readJson(root, stem + '/desktop/active.json');
      if (!['public', 'hidden'].includes(row.visibility) || !Object.keys(row.latest_admitted_release_by_target ?? {}).length)
        inputError ??= new Error('Invalid desktop/active.json for ' + id);
      else versions = nativeTargetVersions(row);
    }
    products.set(id, { product, versions });
  }
  if (!products.size) throw new Error('Registry product input is empty');
  const ids = new Set(checkpoint ? paths.map((name) => name.split('/')[1]) : products.keys());
  // A Web checkpoint can precede desktop convergence. Compare the actual live pointers
  // even when main has not moved since the previous attempt.
  const appliedRows = (await store.query('SELECT app_id,pc_target_versions_json,blocked,visible FROM products')).results;
  const live = new Map(appliedRows.map(row => [row.app_id, row]));
  for (const [id, { product, versions }] of products) {
    const row = live.get(id);
    if (!row || row.visible !== Number(product.visibility === 'public') || row.blocked !== Number(product.kill_switch.active) ||
        (!row.blocked && row.pc_target_versions_json !== JSON.stringify(versions))) ids.add(id);
  }
  if (!ids.size && !inputError && checkpoint === sha) return;
  const pendingProducts = [];
  const requested = [...ids];
  for (let i = 0; i < requested.length; i += 50) {
    const batch = requested.slice(i, i + 50);
    const { results } = await store.query('SELECT * FROM products WHERE app_id IN (SELECT value FROM json_each(?))', JSON.stringify(batch));
    const applied = new Map(results.map((row) => [row.app_id, row]));
    for (const id of batch) {
      const previous = applied.get(id);
      if (previous && previous.policy_commit !== sha) git(root, 'merge-base', '--is-ancestor', previous.policy_commit, sha);
      const entry = products.get(id);
      if (!entry) throw new Error('Missing Registry product ' + id);
      const { p, web } = await checkoutProduct(root, id, entry.product);
      if (inputError) {
        if (previous && p.kill_switch.active && !previous.blocked) {
          const blocked = await store.query(
            'UPDATE products SET blocked=1 WHERE app_id=? AND policy_commit=?', id, previous.policy_commit);
          if (!blocked.meta?.changes) throw new Error('Concurrent suspension change for ' + id);
        }
        continue;
      }
      const targetVersions = p.kill_switch.active ? {} : entry.versions;
      const prior = JSON.parse(previous?.pc_target_versions_json ?? '{}');
      const awaitDesktop = Object.entries(targetVersions).some(([key, version]) =>
        previous?.blocked || !previous?.visible || prior[key] !== version);
      pendingProducts.push({ id, p, web, previous, targetVersions, awaitDesktop });
    }
  }
  if (inputError) throw inputError;
  // Enforce suspensions and independent Web changes before doing any desktop readback.
  pendingProducts.sort((a, b) => Number(b.p.kill_switch.active) - Number(a.p.kill_switch.active) ||
    Number(a.awaitDesktop) - Number(b.awaitDesktop));
  let publication;
  const deferred = [];
  for (const { id, p, web, previous, targetVersions, awaitDesktop } of pendingProducts) {
    let liveVersions = targetVersions;
    if (awaitDesktop) {
      publication ??= readDesktop();
      try {
        await checkPublishedTargets(root, p, targetVersions, (await publication)[id]);
      } catch (error) {
        deferred.push(id + ': ' + error.message);
        // Keep existing suspensions and only the previously served targets still present in this checkout.
        if (previous && (previous.blocked || !previous.visible)) continue;
        const prior = JSON.parse(previous?.pc_target_versions_json ?? '{}');
        liveVersions = Object.fromEntries(Object.entries(prior).filter(([key]) => Object.hasOwn(targetVersions, key)));
      }
    }
    const values = [
      p.slug, id, JSON.stringify(liveVersions), Number(p.visibility === 'public'),
      Number(p.kill_switch.active), p.origin ?? null, web?.client_id ?? null,
      web?.source_revision ?? null, Number(web?.status === 'active'), sha,
    ];
    const newSource = previous && previous.source_revision !== (web?.source_revision ?? null);
    const update = columns
      .filter((c) => !['app_id', 'slug'].includes(c))
      .map((c) => c + '=excluded.' + c)
      .join(',');
    const stmt =
      'INSERT INTO products(' +
      columns.join(',') +
      ',pending) VALUES(' +
      values.map(() => '?').join(',') +
      ',?) ON CONFLICT(app_id) DO UPDATE SET ' +
      update +
      // Preserve a concurrent asset publication at the same policy revision.
      ', pending=CASE WHEN products.policy_commit=excluded.policy_commit THEN products.pending ELSE excluded.pending END' +
      ', ready=CASE WHEN ? THEN 0 ELSE products.ready END, active_version=CASE WHEN ? THEN NULL ELSE products.active_version END, active_digest=CASE WHEN ? THEN NULL ELSE products.active_digest END, active_routing_mode=CASE WHEN ? THEN \'static-pages\' ELSE products.active_routing_mode END, active_cross_origin_isolation=CASE WHEN ? THEN 0 ELSE products.active_cross_origin_isolation END, active_shell_bootstrap_json=CASE WHEN ? THEN NULL ELSE products.active_shell_bootstrap_json END WHERE products.policy_commit=?';
    const pending = Number(
      Boolean(
        web?.stable_version &&
        web.status === 'active' &&
        !p.kill_switch.active &&
        (previous?.active_version !== web.stable_version ||
          newSource ||
          !previous?.ready ||
          previous.pending),
      ),
    );
    const result = await store.query(
      stmt,
      ...values,
      pending,
      Number(Boolean(newSource)),
      Number(Boolean(newSource)),
      Number(Boolean(newSource)),
      Number(Boolean(newSource)),
      Number(Boolean(newSource)),
      Number(Boolean(newSource)),
      previous?.policy_commit ?? null,
    );
    if (result.meta.changes === 0) throw new Error('Concurrent policy change for ' + id);
  }
  if ((await confirmHead()) !== sha) throw new Error('Registry changed during policy synchronization');
  const done = await store.query(
    'INSERT INTO registry_state(singleton,revision,checked_at) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,checked_at=excluded.checked_at WHERE registry_state.revision=?',
    sha,
    Date.now(),
    checkpoint ?? null,
  );
  if (done.meta.changes === 0) throw new Error('Concurrent checkpoint update');
  if (deferred.length) {
    const error = new Error('Desktop publication pending: ' + deferred.join(', '));
    error.desktopPending = true;
    throw error;
  }
}

async function fetchBundle(url, size) {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error('Unable to download approved artifact: HTTP ' + r.status);
  const chunks = [];
  let length = 0;
  for await (const part of r.body) {
    length += part.length;
    if (length > size) throw new Error('Release exceeded declared length');
    chunks.push(part);
  }
  if (length !== size) throw new Error('Incomplete approved archive');
  return Buffer.concat(chunks, length);
}

async function uploadReleaseAssets(store, prefix, entries) {
  const put = async ([name, entry]) => store.put(prefix + name, entry.bytes);
  const assets = Array.from(entries);
  // The first write initializes the shared R2 signer. Drain each batch before
  // failing so a later product never inherits outstanding uploads.
  await put(assets[0]);
  const batchSize = 4;
  for (let i = 1; i < assets.length; i += batchSize) {
    const results = await Promise.allSettled(assets.slice(i, i + batchSize).map(put));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

export async function publishProduct(
  root,
  sha,
  store,
  row,
  io = { head: liveHead, download: fetchBundle, probe: fetch },
) {
  const { p, web, stem } = await checkoutProduct(root, row.app_id);
  if (
    !web ||
    p.kill_switch.active ||
    web.status !== 'active' ||
    row.blocked ||
    !row.source_active ||
    row.source_revision !== web.source_revision
  )
    throw new Error('Source is not eligible');
  const release = await readJson(root, stem + '/web/releases/' + web.stable_version + '.json');
  const v = release.version;
  if (
    v !== web.stable_version ||
    release.client_id !== web.client_id ||
    release.source_revision !== web.source_revision
  )
    throw new Error('Incompatible selected release');
  if ((await io.head()) !== sha) throw new Error('Superseded production selection');
  const history = (await store.query('SELECT * FROM releases WHERE app_id=? AND version=?', row.app_id, v))
    .results[0];
  if (history && (history.digest !== release.sha256 || history.source_revision !== release.source_revision))
    throw new Error('Retained release differs from approved descriptor');
  let routingMode;
  let crossOriginIsolation;
  let shellBootstrapJson;
  if (history) {
    routingMode = history.routing_mode;
    if (routingMode !== 'spa' && routingMode !== 'static-pages') {
      throw new Error('Retained release has invalid routing_mode');
    }
    if (history.cross_origin_isolation !== 0 && history.cross_origin_isolation !== 1) {
      throw new Error('Retained release has invalid cross_origin_isolation');
    }
    crossOriginIsolation = history.cross_origin_isolation;
    if (typeof history.shell_bootstrap_json !== 'string' || !history.shell_bootstrap_json.trim()) {
      throw new Error('Retained release missing shell_bootstrap_json');
    }
    let parsedBootstrap;
    try {
      parsedBootstrap = JSON.parse(history.shell_bootstrap_json);
    } catch {
      throw new Error('Retained release has invalid shell_bootstrap_json');
    }
    if (!parsedBootstrap || typeof parsedBootstrap !== 'object' || Array.isArray(parsedBootstrap)) {
      throw new Error('Retained release has invalid shell_bootstrap_json');
    }
    shellBootstrapJson = history.shell_bootstrap_json;
  } else {
    if (!Number.isSafeInteger(release.size) || release.size <= 0 || release.size > HOSTED_WEB_MAX_ARCHIVE_BYTES) {
      throw new Error('Web release archive size exceeds budget');
    }
    const url = p.repository + '/releases/download/web-v' + v + '/nimi-web-' + v + '.zip';
    const bytes = await io.download(url, release.size);
    if (bytes.length !== release.size || createHash('sha256').update(bytes).digest('hex') !== release.sha256)
      throw new Error('Web release digest mismatch');
    const entries = readNimiAppArchive(bytes, {
      maxArchiveBytes: HOSTED_WEB_MAX_ARCHIVE_BYTES,
      maxTotalUncompressedBytes: HOSTED_WEB_MAX_UNCOMPRESSED_BYTES,
    });
    for (const [name, entry] of entries) {
      const forbiddenReason = isForbiddenBundleEntry(name);
      if (forbiddenReason) throw new Error(forbiddenReason);
      if (entry.mode !== 0o644) throw new Error('Web asset must be a regular file');
    }
    const info = JSON.parse(entries.get('nimi-web-bundle.json')?.bytes.toString('utf8') ?? 'null');
    if (
      info?.app_id !== row.app_id ||
      info.client_id !== web.client_id ||
      info.version !== v ||
      !entries.has('index.html')
    )
      throw new Error('Incorrect approved archive');
    if (info.routing_mode !== undefined && info.routing_mode !== 'spa' && info.routing_mode !== 'static-pages') {
      throw new Error('Invalid hosted Web routing_mode');
    }
    if (info.cross_origin_isolation !== undefined && typeof info.cross_origin_isolation !== 'boolean') {
      throw new Error('Invalid hosted Web cross_origin_isolation');
    }
    crossOriginIsolation = info.cross_origin_isolation === true ? 1 : 0;
    let hasExportedPages = false;
    for (const name of entries.keys()) {
      if (name !== 'index.html' && name.endsWith('.html') && !name.startsWith('_releases/')) {
        hasExportedPages = true;
        break;
      }
    }
    if (info.routing_mode === 'spa' && hasExportedPages) {
      throw new Error('Hosted Web bundle declares spa routing_mode but contains exported HTML pages');
    }
    routingMode = info.routing_mode ?? (hasExportedPages ? 'static-pages' : 'spa');
    if (info.shell_bootstrap?.iconUrl && !entries.has(info.shell_bootstrap.iconUrl.slice(1)))
      throw new Error('Hosted Web release lacks its declared icon asset');
    shellBootstrapJson = normalizeReleaseShellBootstrap(info, {
      product: p,
      web,
      officialRealm: REALM_PROFILES.official,
    });
    await uploadReleaseAssets(store, row.app_id + '/' + release.sha256 + '/', entries);
  }
  if ((await io.head()) !== sha) throw new Error('Superseded Web publication');
  const change = await store.query(
    'UPDATE products SET ready=0,active_version=?,active_digest=?,active_routing_mode=?,active_cross_origin_isolation=?,active_shell_bootstrap_json=? WHERE app_id=? AND policy_commit=? AND source_revision=? AND source_active=1 AND blocked=0 AND active_version IS ? AND pending=1 AND (SELECT revision FROM registry_state WHERE singleton=1)=?',
    v,
    release.sha256,
    routingMode,
    crossOriginIsolation,
    shellBootstrapJson,
    row.app_id,
    row.policy_commit,
    web.source_revision,
    row.active_version,
    sha,
  );
  if (!change.meta.changes) throw new Error('Web selection changed before activation');
  if (!row.ready) {
    const lookup = await io.probe(
      'https://realm.nimi.ai/api/auth/runtime-clients/' + encodeURIComponent(web.client_id),
      { redirect: 'error', cache: 'no-store' },
    );
    if (!lookup.ok) throw new Error('Realm does not recognize the production source');
    const admitted = await lookup.json();
    if (
      admitted.clientId !== web.client_id ||
      admitted.appId !== p.app_id ||
      admitted.role !== 'app' ||
      admitted.sourceRevision !== web.source_revision ||
      admitted.origin !== 'https://' + p.slug + '.nimi.xyz' ||
      admitted.redirectUri !== admitted.origin + '/'
    )
      throw new Error('Realm source revision mismatch');
  }
  const actual = await io.probe('https://' + p.slug + '.nimi.xyz/', {
    method: 'HEAD',
    redirect: 'error',
    cache: 'no-store',
  });
  if (
    !actual.ok ||
    actual.headers.get('X-Nimi-Web-Digest') !== release.sha256 ||
    actual.headers.get('X-Nimi-Web-Version') !== v
  )
    throw new Error('Published host has not verified the selected version');
  const marked = await store.query(
    'UPDATE products SET ready=1,pending=0 WHERE app_id=? AND policy_commit=? AND active_version=? AND active_digest=? AND blocked=0 AND source_active=1',
    row.app_id,
    row.policy_commit,
    v,
    release.sha256,
  );
  if (!marked.meta.changes) throw new Error('Policy changed during public verification');
}


function sha256Buffer(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function readShellBundleFiles(bundleDir) {
  const dirPath = path.resolve(bundleDir);
  const [shellBytes, preloadBytes, agentBytes] = await Promise.all([
    readFile(path.join(dirPath, 'shell.js')),
    readFile(path.join(dirPath, 'shell-preload.js')),
    readFile(path.join(dirPath, 'agent-center.js')),
  ]);
  if (shellBytes.length === 0 || preloadBytes.length === 0 || agentBytes.length === 0) {
    throw new Error('Platform shell bundle files must be non-empty');
  }
  const shellDigest = sha256Buffer(shellBytes);
  const preloadDigest = sha256Buffer(preloadBytes);
  const agentDigest = sha256Buffer(agentBytes);
  const manifest = await readFile(path.join(dirPath, 'manifest.json'), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (manifest !== undefined) {
    const files = JSON.parse(manifest)?.files;
    for (const [name, digest] of [['shell.js', shellDigest], ['shell-preload.js', preloadDigest], ['agent-center.js', agentDigest]]) {
      if (files?.[name]?.sha256 !== digest) throw new Error('Platform ' + name + ' digest mismatch against manifest.json');
    }
  }
  return { shellBytes, preloadBytes, agentBytes, shellDigest, preloadDigest, agentDigest };
}

function normalizeCanarySlugs(slugs) {
  if (!Array.isArray(slugs)) throw new Error('canarySlugs must be an array of valid slugs');
  const unique = new Set();
  for (const raw of slugs) {
    const slug = typeof raw === 'string' ? raw.trim() : '';
    if (!isValidSlug(slug)) throw new Error('Invalid canary slug: ' + String(raw));
    unique.add(slug);
  }
  return [...unique].sort();
}

export async function publishPlatformShell(bundleDir, version, store, options = {}) {
  if (!isValidShellVersion(version)) {
    throw new Error('Invalid platform shell version: ' + String(version));
  }
  if (typeof store?.get !== 'function') {
    throw new Error('Platform shell publish requires store.get to enforce version immutability');
  }
  const isCanary = Boolean(options.canary || (options.canarySlugs !== undefined && options.promote === false));
  const canarySlugs = isCanary ? normalizeCanarySlugs(options.canarySlugs ?? []) : [];
  const { shellBytes, preloadBytes, agentBytes, shellDigest, preloadDigest, agentDigest } = await readShellBundleFiles(bundleDir);
  // Check the installed D1 schema before writing any immutable R2 objects.
  const { results: [state] } = await store.query(
    'SELECT active_version,active_shell_digest,active_preload_digest,active_agent_digest,canary_agent_digest FROM platform_shell_state WHERE singleton=1',
  );
  if (isCanary && (!state || !shellRelease(state.active_version, state.active_shell_digest, state.active_preload_digest, state.active_agent_digest))) {
    throw new Error('A complete active platform shell is required before staging a canary');
  }

  const missing = [];
  for (const [name, bytes, digest] of [
    ['shell.js', shellBytes, shellDigest],
    ['shell-preload.js', preloadBytes, preloadDigest],
    ['agent-center.js', agentBytes, agentDigest],
  ]) {
    const key = `platform-shell/${version}/${name}`;
    const existing = await store.get(key);
    if (!existing) missing.push({ key, bytes, digest });
    else if (sha256Buffer(existing) !== digest) {
      throw new Error('Refusing to overwrite immutable platform shell version ' + version + ': existing R2 digest mismatch');
    }
  }
  for (const { key, bytes, digest } of missing) {
    const putResult = await store.put(key, bytes, { ifNoneMatch: '*' });
    if (putResult?.preconditionFailed) {
      const raced = await store.get(key);
      if (!raced || sha256Buffer(raced) !== digest) {
        throw new Error('Refusing to overwrite immutable platform shell version ' + version + ': concurrent R2 digest mismatch');
      }
    }
  }
  const updatedAt = options.now ?? new Date().toISOString();

  if (isCanary) {
    const result = await store.query(
      'UPDATE platform_shell_state SET canary_version=?,canary_shell_digest=?,canary_preload_digest=?,canary_agent_digest=?,canary_slugs_json=?,updated_at=? WHERE singleton=1 AND active_version=?',
      version,
      shellDigest,
      preloadDigest,
      agentDigest,
      JSON.stringify(canarySlugs),
      updatedAt,
      state.active_version,
    );
    if (!result.meta?.changes) {
      throw new Error('Active platform shell changed while staging the canary');
    }
    return { version, mode: 'canary', shellDigest, preloadDigest, agentDigest, canarySlugs, updatedAt };
  }

  const clearCanary = Number(options.clearCanary !== false);
  await store.query(
    "INSERT INTO platform_shell_state(singleton,active_version,active_shell_digest,active_preload_digest,active_agent_digest,canary_version,canary_shell_digest,canary_preload_digest,canary_slugs_json,updated_at) VALUES(1,?,?,?,?,NULL,NULL,NULL,'[]',?) ON CONFLICT(singleton) DO UPDATE SET active_version=excluded.active_version,active_shell_digest=excluded.active_shell_digest,active_preload_digest=excluded.active_preload_digest,active_agent_digest=excluded.active_agent_digest,canary_version=CASE WHEN ? THEN NULL ELSE platform_shell_state.canary_version END,canary_shell_digest=CASE WHEN ? THEN NULL ELSE platform_shell_state.canary_shell_digest END,canary_preload_digest=CASE WHEN ? THEN NULL ELSE platform_shell_state.canary_preload_digest END,canary_agent_digest=CASE WHEN ? THEN NULL ELSE platform_shell_state.canary_agent_digest END,canary_slugs_json=CASE WHEN ? THEN '[]' ELSE platform_shell_state.canary_slugs_json END,updated_at=excluded.updated_at",
    version,
    shellDigest,
    preloadDigest,
    agentDigest,
    updatedAt,
    clearCanary,
    clearCanary,
    clearCanary,
    clearCanary,
    clearCanary,
  );
  return { version, mode: 'active', shellDigest, preloadDigest, agentDigest, canarySlugs: [], updatedAt };
}

async function retainedShellDigests(store, version) {
  const [shell, preload, agent] = await Promise.all([
    store.get(`platform-shell/${version}/shell.js`),
    store.get(`platform-shell/${version}/shell-preload.js`),
    store.get(`platform-shell/${version}/agent-center.js`),
  ]);
  if (!shell?.length || !preload?.length || !agent?.length) {
    throw new Error('Retained platform shell assets are missing or empty in R2 for version ' + version);
  }
  return { shellDigest: sha256Buffer(shell), preloadDigest: sha256Buffer(preload), agentDigest: sha256Buffer(agent) };
}

export async function promoteCanaryPlatformShell(store, { expectedVersion = null, now = new Date().toISOString() } = {}) {
  if (expectedVersion !== null && !isValidShellVersion(expectedVersion)) {
    throw new Error('Invalid expected canary platform shell version: ' + String(expectedVersion));
  }
  const { results: [row] } = await store.query('SELECT * FROM platform_shell_state WHERE singleton=1');
  const canary = row && shellRelease(row.canary_version, row.canary_shell_digest, row.canary_preload_digest, row.canary_agent_digest);
  if (!canary || (expectedVersion !== null && expectedVersion !== canary.version)) {
    throw new Error('No matching canary platform shell to promote');
  }
  const { shellDigest, preloadDigest, agentDigest } = await retainedShellDigests(store, canary.version);
  if (shellDigest !== row.canary_shell_digest || preloadDigest !== row.canary_preload_digest || agentDigest !== row.canary_agent_digest) {
    throw new Error('Canary platform shell digest mismatch against retained R2 assets');
  }
  const result = await store.query(
    `UPDATE platform_shell_state SET active_version=canary_version,active_shell_digest=canary_shell_digest,
      active_preload_digest=canary_preload_digest,active_agent_digest=canary_agent_digest,
      canary_version=NULL,canary_shell_digest=NULL,canary_preload_digest=NULL,canary_agent_digest=NULL,
      canary_slugs_json='[]',updated_at=?
      WHERE singleton=1 AND canary_version=? AND canary_shell_digest=? AND canary_preload_digest=? AND canary_agent_digest=?`,
    now, canary.version, shellDigest, preloadDigest, agentDigest,
  );
  if (!result.meta?.changes) {
    throw new Error('No matching canary platform shell to promote');
  }
  return (await store.query('SELECT * FROM platform_shell_state WHERE singleton=1')).results[0];
}

export async function rollbackPlatformShell(
  targetVersion,
  store,
  {
    bundleDir = null,
    shellDigest = null,
    preloadDigest = null,
    agentDigest = null,
    expectedActiveVersion = null,
    clearCanary = true,
    verifyR2 = true,
    now = new Date().toISOString(),
  } = {},
) {
  if (!isValidShellVersion(targetVersion)) {
    throw new Error('Invalid rollback platform shell version: ' + String(targetVersion));
  }
  if (expectedActiveVersion !== null && !isValidShellVersion(expectedActiveVersion)) {
    throw new Error('Invalid expected active platform shell version: ' + String(expectedActiveVersion));
  }

  let resolvedShellDigest = shellDigest;
  let resolvedPreloadDigest = preloadDigest;
  let resolvedAgentDigest = agentDigest;

  if (bundleDir) {
    const files = await readShellBundleFiles(bundleDir);
    if (resolvedShellDigest && resolvedShellDigest !== files.shellDigest) {
      throw new Error('Rollback shellDigest does not match bundleDir shell.js');
    }
    if (resolvedPreloadDigest && resolvedPreloadDigest !== files.preloadDigest) {
      throw new Error('Rollback preloadDigest does not match bundleDir shell-preload.js');
    }
    if (resolvedAgentDigest && resolvedAgentDigest !== files.agentDigest) {
      throw new Error('Rollback agentDigest does not match bundleDir agent-center.js');
    }
    resolvedAgentDigest = files.agentDigest;
    resolvedShellDigest = files.shellDigest;
    resolvedPreloadDigest = files.preloadDigest;
  }

  if (verifyR2) {
    const retained = await retainedShellDigests(store, targetVersion);
    if (resolvedShellDigest && resolvedShellDigest !== retained.shellDigest) {
      throw new Error('Rollback shellDigest does not match retained R2 shell.js');
    }
    if (resolvedPreloadDigest && resolvedPreloadDigest !== retained.preloadDigest) {
      throw new Error('Rollback preloadDigest does not match retained R2 shell-preload.js');
    }
    if (resolvedAgentDigest && resolvedAgentDigest !== retained.agentDigest) {
      throw new Error('Rollback agentDigest does not match retained R2 agent-center.js');
    }
    resolvedShellDigest = retained.shellDigest;
    resolvedPreloadDigest = retained.preloadDigest;
    resolvedAgentDigest = retained.agentDigest;
  }

  if (!isValidSha256(resolvedShellDigest) || !isValidSha256(resolvedPreloadDigest) || !isValidSha256(resolvedAgentDigest)) {
    throw new Error('Rollback requires valid shell, preload and Agent Center SHA-256 digests');
  }

  const clearFlag = Number(Boolean(clearCanary));
  const result = expectedActiveVersion
    ? await store.query(
        "UPDATE platform_shell_state SET active_version=?,active_shell_digest=?,active_preload_digest=?,active_agent_digest=?,canary_version=CASE WHEN ? THEN NULL ELSE canary_version END,canary_shell_digest=CASE WHEN ? THEN NULL ELSE canary_shell_digest END,canary_preload_digest=CASE WHEN ? THEN NULL ELSE canary_preload_digest END,canary_agent_digest=CASE WHEN ? THEN NULL ELSE canary_agent_digest END,canary_slugs_json=CASE WHEN ? THEN '[]' ELSE canary_slugs_json END,updated_at=? WHERE singleton=1 AND active_version=?",
        targetVersion,
        resolvedShellDigest,
        resolvedPreloadDigest,
        resolvedAgentDigest,
        clearFlag,
        clearFlag,
        clearFlag,
        clearFlag,
        clearFlag,
        now,
        expectedActiveVersion,
      )
    : await store.query(
        "UPDATE platform_shell_state SET active_version=?,active_shell_digest=?,active_preload_digest=?,active_agent_digest=?,canary_version=CASE WHEN ? THEN NULL ELSE canary_version END,canary_shell_digest=CASE WHEN ? THEN NULL ELSE canary_shell_digest END,canary_preload_digest=CASE WHEN ? THEN NULL ELSE canary_preload_digest END,canary_agent_digest=CASE WHEN ? THEN NULL ELSE canary_agent_digest END,canary_slugs_json=CASE WHEN ? THEN '[]' ELSE canary_slugs_json END,updated_at=? WHERE singleton=1",
        targetVersion,
        resolvedShellDigest,
        resolvedPreloadDigest,
        resolvedAgentDigest,
        clearFlag,
        clearFlag,
        clearFlag,
        clearFlag,
        clearFlag,
        now,
      );
  if (!result.meta?.changes) {
    throw new Error('Platform shell rollback failed: active state did not match');
  }
  return {
    activeVersion: targetVersion,
    shellDigest: resolvedShellDigest,
    preloadDigest: resolvedPreloadDigest,
    agentDigest: resolvedAgentDigest,
    updatedAt: now,
  };
}

export async function clearCanaryPlatformShell(store, { now = new Date().toISOString() } = {}) {
  const result = await store.query(
    "UPDATE platform_shell_state SET canary_version=NULL,canary_shell_digest=NULL,canary_preload_digest=NULL,canary_agent_digest=NULL,canary_slugs_json='[]',updated_at=? WHERE singleton=1",
    now,
  );
  if (!result.meta?.changes) {
    throw new Error('No platform_shell_state row exists to clear canary');
  }
  return { updatedAt: now };
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (
    ![
      'policy',
      'publish',
      'storefront',
      'shell-publish',
      'shell-promote',
      'shell-rollback',
      'shell-clear-canary',
    ].includes(mode)
  ) {
    throw new Error(
      'Expected policy|publish|storefront|shell-publish|shell-promote|shell-rollback|shell-clear-canary',
    );
  }
  const store = cloudflareStore(process.env);
  if (mode === 'shell-publish') {
    const [version, bundleDir, flag, slugsArg] = rest;
    if (!version || !bundleDir) {
      throw new Error('Expected: shell-publish <version> <browser-dist-dir> [--canary slug1,slug2]');
    }
    const canary = flag === '--canary';
    if (flag && !canary) throw new Error('Unknown shell-publish flag: ' + flag);
    const canarySlugs = canary
      ? (slugsArg ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    await publishPlatformShell(bundleDir, version, store, { canary, canarySlugs });
    return;
  }
  if (mode === 'shell-promote') {
    await promoteCanaryPlatformShell(store, { expectedVersion: rest[0] ?? null });
    return;
  }
  if (mode === 'shell-rollback') {
    const [version, bundleDir] = rest;
    if (!version) throw new Error('Expected: shell-rollback <version> [browser-dist-dir]');
    await rollbackPlatformShell(version, store, { bundleDir: bundleDir ?? null });
    return;
  }
  if (mode === 'shell-clear-canary') {
    await clearCanaryPlatformShell(store);
    return;
  }
  const [target] = rest;
  if (!target) throw new Error('Expected a trusted Registry checkout');
  const root = path.resolve(target),
    sha = git(root, 'rev-parse', 'HEAD');
  if (mode === 'policy') {
    try {
      return await reconcilePolicies(root, sha, store);
    } catch (error) {
      if (error.desktopPending && process.env.GITHUB_OUTPUT) {
        await appendFile(process.env.GITHUB_OUTPUT, 'desktop_pending=true\n');
      }
      throw error;
    }
  }
  if (mode === 'storefront') {
    const compiled = await readFile(path.join(root, 'projections/catalog/v2/registry_commit.txt'), 'utf8');
    const checkpoint = (await store.query('SELECT revision FROM registry_state WHERE singleton=1')).results[0];
    if (compiled.trim() !== sha || checkpoint?.revision !== sha)
      throw new Error('Registry compilation or applied policies differ from selected commit');
    return syncPublicStorefronts(root, sha, store, { head: liveHead, download: fetchBundle });
  }
  let after = '',
    failed = false;
  for (;;) {
    const { results } = await store.query(
      'SELECT * FROM products WHERE pending=1 AND blocked=0 AND source_active=1 AND app_id>? ORDER BY app_id LIMIT 50',
      after,
    );
    for (const row of results) {
      try {
        await publishProduct(root, sha, store, row);
      } catch (error) {
        failed = true;
        console.error(row.app_id, error.message);
      }
    }
    if (results.length < 50) break;
    after = results.at(-1).app_id;
  }
  if (failed) throw new Error('One or more Web publications failed. See the affected products above.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
