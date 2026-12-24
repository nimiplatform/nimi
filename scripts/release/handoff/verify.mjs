// Run on a clean snapshot. For an independent trust decision, pin the public key
// and inventory digest from the engineering publisher, outside of this directory.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { PRODUCT_UPDATE_POLICY as policy } from './config/product-update-policy.mjs';
import { verifyProductEnvelope, readBoundedResponse, PRODUCT_TARGETS } from './config/product-update-contract.mjs';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const inventory = load('inventory.json');
const snapshot = load('snapshot.json');
const actual = [];
function walk(dir = '') {
  for (const file of fs.readdirSync(dir || '.', { withFileTypes: true })) {
    const p = dir + file.name;
    if (file.isDirectory()) walk(p + '/');
    else {
      assert(file.isFile(), 'Unexpected symlink or special file: ' + p);
      if (p !== 'inventory.json') actual.push(p);
    }
  }
}
walk();
assert.deepEqual(actual.sort(), Object.keys(inventory).sort(), 'Files added or removed');
for (const file of actual) assert.equal(sha(file), inventory[file], file);
console.log(`${actual.length} files verified. inventory.json SHA-256 ${sha('inventory.json')}`);

const live = process.argv.includes('--live');
if (live && snapshot.offline) throw new Error('Offline snapshot has no remote observations to compare. Export online first.');
const issues = [];
const hasDomain = (d) => Array.isArray(snapshot.selectedDomains) ? snapshot.selectedDomains.includes(d) : true;

if (hasDomain('manuscripts')) {
  const m = load('manuscripts/manifest.json');
  for (const [name, info] of Object.entries(m.files)) {
    assert.equal(sha(info.path), info.sha256, `Manuscript hash mismatch: ${name}`);
  }
  assert.deepEqual(
    m.files['PHILOSOPHY.md'].anchors,
    m.files['PHILOSOPHY.zh-CN.md'].anchors,
    'Philosophy bilingual anchor mismatch',
  );
}

async function online(url, limit = policy.maximumMetadataBytes) {
  const res = await fetch(url, {
    cache: 'no-store',
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(30000),
  });
  assert.equal(res.status, 200, url + ' HTTP ' + res.status);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBoundedResponse(res, limit)));
}

if (hasDomain('product') && fs.existsSync('product/home.json')) {
  const home = load('product/home.json');
  if (!home.offline) {
    for (const f of home.feeds) {
      const url = `${policy.endpoint}/${f.channel}/${f.target}/latest.json`;
      assert.equal(f.url, url);
      if (f.status !== 'VERIFIED') {
        if (f.status === 'BLOCKED' || f.channel === policy.channel) issues.push(`${url} ${f.reason}`);
        if (live && f.status === 'PENDING') {
          const res = await fetch(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30000) });
          if (res.status !== 404 || (await res.json()).error !== 'UPDATE_RELEASE_NOT_FOUND') issues.push(url + ' changed');
        }
        continue;
      }
      const release = await verifyProductEnvelope(f.envelope);
      assert.deepEqual(f.release, release);
      assert.equal(release.target, f.target);
      assert.equal(release.channel, f.channel);
      if (live) assert.deepEqual(await verifyProductEnvelope(await online(url)), release, 'Publication changed: ' + url);
    }
    const current = home.feeds.filter((f) => f.channel === policy.channel && f.status === 'VERIFIED');
    if (
      !home.complete ||
      PRODUCT_TARGETS.some((t) => !current.some((f) => f.target === t && f.release.version === home.targetVersion)) ||
      new Set(current.map((f) => f.release.sourceRevision)).size !== 1
    ) {
      issues.push('No matching target cohort');
    }
  }
}

let slugCount = 0;
if (hasDomain('ecosystem') && fs.existsSync('ecosystem/apps.json')) {
  const apps = load('ecosystem/apps.json');
  const ecoManifest = load('ecosystem/manifest.json');
  const appIndex = load('ecosystem/app-index.json');
  const expectedEcoDigest = createHash('sha256')
    .update(
      JSON.stringify({
        apps: sha('ecosystem/apps.json'),
        appIndex: sha('ecosystem/app-index.json'),
        otherProjects: sha('ecosystem/other-projects.json'),
      }),
    )
    .digest('hex');
  assert.equal(ecoManifest.domainDigest, expectedEcoDigest, 'Ecosystem domainDigest mismatch');
  assert.equal(ecoManifest.productCount, appIndex.length, 'Ecosystem productCount mismatch');
  assert.equal(
    ecoManifest.desktopCount,
    appIndex.filter((p) => Object.keys(p.desktop || {}).length > 0).length,
    'Ecosystem desktopCount mismatch',
  );
  if (!apps.offline) {
    assert.equal(ecoManifest.storefrontRevision, apps.home.revision, 'Ecosystem storefrontRevision mismatch');
    const slugs = new Set();
    for (const row of apps.products) {
      assert(!slugs.has(row.detail.slug));
      slugs.add(row.detail.slug);
      if (row.webEntry?.status === 'BLOCKED') issues.push(row.detail.slug + ' unconfirmed');
    }
    slugCount = slugs.size;
    assert.equal(ecoManifest.productCount, slugCount, 'Ecosystem manifest productCount differs from apps.json');
    if (live) {
      assert.equal(apps.directory, 'https://nimi.ai/.well-known/nimi-apps');
      const latest = await online(apps.directory + '/home', 4 * 1024 * 1024);
      assert.equal(latest.revision, apps.home.revision, 'Storefront changed, refresh the entire snapshot');
    }
  }
}

if (live && hasDomain('developer') && fs.existsSync('developer/toolchain.json')) {
  const tools = load('developer/toolchain.json');
  if (!tools.offline) {
    for (const item of tools.items) {
      const registry = await online('https://registry.npmjs.org/' + item.name.replace('/', '%2F'), 8 * 1024 * 1024);
      assert.equal(registry['dist-tags'].latest, item.tags.latest, item.name);
      assert.equal(registry.versions[item.target]?.dist.integrity, item.released?.integrity, item.name);
      assert.equal(registry.versions[item.target]?.deprecated, item.released?.deprecated, item.name);
    }
  }
}

if (issues.length) {
  console.error(issues.join('\n'));
  process.exitCode = 1;
} else {
  console.log(
    `Domains [${(snapshot.selectedDomains || []).join(', ')}] verified (${slugCount} captured App identities). Offline=${Boolean(snapshot.offline)}. Live comparison=${live}.`,
  );
}
