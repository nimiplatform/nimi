import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { PRODUCT_UPDATE_POLICY as policy } from '../../config/product-update-policy.mjs';
import { PRODUCT_CHANNELS, PRODUCT_TARGETS, verifyProductEnvelope, readBoundedResponse } from '../../config/product-update-contract.mjs';
import { storefrontDetailSchema, storefrontPageSchema, storefrontHomeSchema } from '../../packages/storefront-ui/src/core.ts';
import { CANONICAL_CAPABILITY_IDS } from '../../app-tools/lib/canonical-capability-ids.generated.mjs';

const directory = 'https://nimi.ai/.well-known/nimi-apps';
const json = name => JSON.parse(readFileSync(name, 'utf8'));
const pick = (o, fields) => Object.fromEntries(fields.filter(k => o?.[k] !== undefined).map(k => [k, o[k]]));
const select = (o, fields) => pick(o, fields.split(' '));

// Public origins only. No browser sessions, tokens, redirects or deployment APIs.
export async function request(url, limit = 4 * 1024 * 1024) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(25000) });
      if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const body = new TextDecoder('utf-8', { fatal: true }).decode(await readBoundedResponse(res, limit));
      return { status: res.status, body, cache: res.headers.get('cache-control'), observedAt: new Date().toISOString() };
    } catch (error) {
      if (attempt === 2) throw new Error(`${url}: ${error.message}`);
    }
  }
}

async function readPublicJson(url, get) {
  const reply = await get(url);
  assert.equal(reply.status, 200, `HTTP ${reply.status} ${url}`);
  return JSON.parse(reply.body);
}

export async function collectHome(get = request) {
  const targetVersion = json('apps/desktop/package.json').version;
  const feeds = await Promise.all(PRODUCT_CHANNELS.flatMap(channel => PRODUCT_TARGETS.map(async target => {
    const url = `${policy.endpoint}/${channel}/${target}/latest.json`;
    const ref = { channel, target, url };
    try {
      const { status, body, cache, observedAt } = await get(url, policy.maximumMetadataBytes);
      const envelope = JSON.parse(body);
      if (status === 404 && envelope.error === 'UPDATE_RELEASE_NOT_FOUND')
        return { ...ref, status: 'PENDING', observedAt, reason: 'UPDATE_RELEASE_NOT_FOUND' };
      assert.equal(status, 200);
      const release = await verifyProductEnvelope(envelope);
      assert.equal(release.target, target);
      assert.equal(release.channel, channel);
      return { ...ref, status: 'VERIFIED', observedAt, cache, release, envelope };
    } catch (error) {
      return { ...ref, status: 'BLOCKED', reason: error.code || 'INVALID_OR_UNAVAILABLE' };
    }
  })));
  const selected = feeds.filter(f => f.channel === policy.channel);
  const complete = selected.every(f => f.release?.version === targetVersion)
    && new Set(selected.map(f => f.release?.sourceRevision)).size === 1;
  const siteInventory = json('config/published-installers.json').map(a => select(a, 'target version bundledApps sha256 url minimumOsVersion'));
  return { targetVersion, policyChannel: policy.channel, complete, feeds, siteInventory,
    siteDrift: selected.length !== siteInventory.length || selected.some(({ target, release }) =>
      !release || !siteInventory.some(a => a.target === target && a.version === release.version
        && a.sha256 === release.asset.sha256 && a.url === release.asset.url
        && a.minimumOsVersion === release.compatibility.minimumOsVersion)) };
}

export async function collectTools(get = request) {
  const root = json('package.json');
  const packages = ['app-tools','sdks/typescript','packages/app-shell','kit','sdks/typescript/adapters/vercel-ai',
    'kit/shell/protected-local-node/npm/darwin-arm64','kit/shell/protected-local-node/npm/win32-x64'].map(dir => json(dir + '/package.json'));
  packages.push({name: '@nimiplatform/nimi-coding', version: root.devDependencies['@nimiplatform/nimi-coding']});
  const items = await Promise.all(packages.map(async ({name, version}) => {
    const url = 'https://registry.npmjs.org/' + name.replace('/', '%2F');
    const registry = await readPublicJson(url, get);
    const tags = registry['dist-tags'];
    const published = registry.versions[version];
    assert.equal(registry.name, name);
    const info = v => {
      const p = registry.versions[v];
      if (!p) return null;
      assert(p.name === name && p.version === v && p.dist.integrity?.startsWith('sha512-'));
      return { version: v, publishedAt: registry.time[v], integrity: p.dist.integrity,
        ...select(p, 'deprecated engines peerDependencies peerDependenciesMeta'),
        dependencies: Object.fromEntries(Object.entries(p.dependencies || {}).filter(([key]) => key.startsWith('@nimiplatform/'))) };
    };
    return { name, url, target: version, tags, released: info(version), latest: info(tags.latest),
      releaseHistory: Object.values(registry.versions).filter(p=>/^\d+\.\d+\.\d+$/u.test(p.version))
        .map(p=>({version:p.version, publishedAt:registry.time[p.version], deprecated:p.deprecated||null})),
      status: !published ? 'PENDING' : published.deprecated ? 'BLOCKED' : 'VERIFIED',
      drift: version !== tags.latest };
  }));
  return {engines: root.engines, packageManager: root.packageManager, items};
}

// Web shell delivery is independent of the last desktop technical profile.
export function deployedShell(card, html) {
  const scripts = [...html.matchAll(/<script\b[^>]*\bid="nimi-shell-bootstrap"[^>]*>([^<]*)<\/script>/gu)];
  assert.equal(scripts.length, 1);
  const b = JSON.parse(scripts[0][1]);
  assert.equal(b.appId, card.app_id);
  assert.equal(b.slug, card.slug);
  assert.equal(b.clientId, card.web.client_id);
  assert(b.iconUrl?.startsWith('/_releases/'+card.web.version+'/'), 'Hosted asset does not match directory version');
  const mode = b.remoteAccess?.mode;
  assert(['direct','pc-app-tunnel'].includes(mode));
  assert(['auth-required','guest-preview'].includes(b.accessMode));
  assert(mode === 'direct' || b.accessMode === 'auth-required');
  assert(/^\d+\.\d+\.\d+$/u.test(b.shellVersion) && html.includes('/__nimi/shell/' + b.shellVersion + '/shell.js'));
  assert(Array.isArray(b.aiSlots));
  return { status: 'VERIFIED', mode, ...select(b,'accessMode shellVersion sourceRevision'),
    slots: b.aiSlots.map(s => select(s,'slotId capabilityContract required localOnly label')) };
}

export async function collectApps(get = request) {
  // Deployments switch revisions while edge caches for the list, home and
  // individual details may still be serving different generations.
  for(let attempt=1;;attempt++) {
    try { return await readDirectory(get); }
    catch(error) {
      if(attempt>=3 || !/Directory changed|Storefront changed|versions differ|inconsistent/u.test(error.message)) throw error;
      console.warn('Inconsistent storefront, waiting for the 60 s catalog TTL before recollecting');
      await new Promise(resolve=>setTimeout(resolve,61000));
    }
  }
}

async function readDirectory(get) {
  const home = storefrontHomeSchema.parse(await readPublicJson(directory + '/home', get));
  const products = [], cursors = new Set(), ids = new Set(), slugs = new Set();
  let cursor;
  do {
    const url = directory + (cursor ? '?after=' + encodeURIComponent(cursor) : '');
    const page = storefrontPageSchema.parse(await readPublicJson(url, get));
    assert.equal(page.revision, home.revision, 'Directory changed during pagination');
    for (const card of page.products) {
      assert(!ids.has(card.app_id) && !slugs.has(card.slug), 'Duplicate product identity');
      ids.add(card.app_id);
      slugs.add(card.slug);
      products.push(card);
    }
    cursor = page.next;
    assert(!cursors.has(cursor), 'Repeated directory cursor');
    cursors.add(cursor);
  } while (cursor);
  assert(products.length, 'Empty directory requires withdrawal review');
  const details = {};
  async function product(card) {
    const source = directory + '/' + card.slug;
    const raw = await readPublicJson(source, get);
    const detail = storefrontDetailSchema.parse(raw);
    for (const key of ['slug','app_id','blocked','active_revision','pc_target_releases','displayed_version'])
      assert(isDeepStrictEqual(detail[key], card[key]), `${card.slug}: inconsistent ${key}`);
    assert(isDeepStrictEqual(detail.web && select(detail.web, 'url version client_id'), card.web),
      card.slug+': directory and detail Web versions differ');
    const info = raw.technical;
    if (info) {
      assert.equal(info.app_id, card.app_id);
      assert(Array.isArray(info.ai_slots));
      detail.technical.ai_slots = info.ai_slots.map(s => select(s, 'slot_id capability_contract required label local_only allowed_routes'));
      Object.assign(detail.technical, select(info,'carriers access_mode'));
    }
    // Never copy raw HTML, request data, or additional service fields into this bundle.
    let webEntry = null;
    if (card.web && !card.blocked && !['blocked','pending'].includes(detail.detail_status)) {
      assert.equal(card.web.url, `https://${card.slug}.nimi.xyz/`);
      try {
        const res = await get(card.web.url);
        assert.equal(res.status, 200);
        webEntry = {...deployedShell(card,res.body), observedAt: res.observedAt};
      } catch {
        webEntry = {status: 'BLOCKED', reason: 'HOSTED_BOOTSTRAP_UNCONFIRMED'};
      }
    }
    details[card.slug] = { source, page: 'https://nimi.ai/apps/' + card.slug, webEntry, detail };
  }
  const queue = products.values();
  async function worker() { for(const card of queue) await product(card); }
  await Promise.all(Array.from({length:6},worker));
  const end = storefrontHomeSchema.parse(await readPublicJson(directory + '/home', get));
  assert.equal(end.revision,home.revision,'Storefront changed, recollect before delivery');
  return { directory, home, products: products.map(c => details[c.slug]) };
}

export function collectHomeOffline() {
  const targetVersion = json('apps/desktop/package.json').version;
  const siteInventory = json('config/published-installers.json').map(a => select(a, 'target version bundledApps sha256 url minimumOsVersion'));
  const feeds = PRODUCT_CHANNELS.flatMap(channel => PRODUCT_TARGETS.map(target => ({
    channel,
    target,
    url: `${policy.endpoint}/${channel}/${target}/latest.json`,
    status: 'NOT-VERIFIED',
    reason: 'OFFLINE_EXPORT',
  })));
  return {
    targetVersion,
    policyChannel: policy.channel,
    complete: false,
    offline: true,
    feeds,
    siteInventory,
    siteDrift: false,
  };
}

export function collectToolsOffline() {
  const root = json('package.json');
  const packages = ['app-tools', 'sdks/typescript', 'packages/app-shell', 'kit', 'sdks/typescript/adapters/vercel-ai',
    'kit/shell/protected-local-node/npm/darwin-arm64', 'kit/shell/protected-local-node/npm/win32-x64'].map(dir => json(dir + '/package.json'));
  packages.push({ name: '@nimiplatform/nimi-coding', version: root.devDependencies['@nimiplatform/nimi-coding'] });
  return {
    engines: root.engines,
    packageManager: root.packageManager,
    offline: true,
    items: packages.map(pkg => ({
      name: pkg.name,
      url: 'https://registry.npmjs.org/' + pkg.name.replace('/', '%2F'),
      target: pkg.version,
      tags: { latest: null },
      released: null,
      latest: null,
      releaseHistory: [],
      peerDependencies: pkg.peerDependencies || undefined,
      status: 'NOT-VERIFIED',
      drift: false,
    })),
  };
}

export function collectAppsOffline() {
  return {
    directory,
    offline: true,
    home: { schema_version: 2, revision: 'OFFLINE_NOT_VERIFIED' },
    products: [],
  };
}

export function modelCatalog() {
  const read = file => {
    const data = parse(readFileSync(file,'utf8'));
    assert.equal(data.schema_version,4);
    return { file, ...select(data, 'provider catalog_version'),
      runtime: select(data.runtime, 'runtime_plane managed_connector_supported requires_explicit_endpoint'),
      models: (data.models || []).map(m => ({...select(m,'model_id model_type updated_at capabilities context_window_tokens lifecycle'),
        ...(m.install && {install:select(m.install,'preferred_engine install_kind repo')})})) };
  };
  const dir = 'runtime/catalog/cloud/';
  const cloud = readdirSync(dir).filter(f=>f.endsWith('.yaml')).sort().map(f=>read(dir+f));
  const contractFile = 'config/platform-canonical-capability-catalog.yaml';
  const providerFile = 'config/runtime-provider-capabilities.yaml';
  const contracts=parse(readFileSync(contractFile,'utf8')).capabilities
    .map(c=>select(c,'capabilityId section runtimeEvidenceClass'));
  assert.deepEqual(contracts.map(c=>c.capabilityId).sort(), [...CANONICAL_CAPABILITY_IDS].sort());
  const providers=parse(readFileSync(providerFile,'utf8')).providers
    .map(c=>select(c,'provider runtime_plane managed_connector_supported endpoint_requirement capabilities'));
  return { contractFile, contracts, providerFile, providers, cloud, local: read('runtime/catalog/local/offers.yaml'), providerExecution:'NOT-VERIFIED' };
}
