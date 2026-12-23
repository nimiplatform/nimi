import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appIndex, guard, changes, publish } from './lib/handoff-publish.mjs';
import { deployedShell, collectHome, collectHomeOffline, collectToolsOffline, collectAppsOffline } from './lib/handoff-facts.mjs';
import { extractMarkdownStructure, collectManuscripts } from './lib/handoff-docs.mjs';
import { checkDocsSources } from './lib/docs-source.mjs';

const card = { app_id: 'com.example.notes', slug: 'notes', web: { client_id: 'com.example.notes.web', version: '2.3.1' } };
const shell = {
  slug: card.slug,
  appId: card.app_id,
  clientId: card.web.client_id,
  iconUrl: '/_releases/2.3.1/icon.png',
  shellVersion: '0.28.0',
  remoteAccess: { mode: 'direct' },
  accessMode: 'guest-preview',
  aiSlots: [],
};
function html(extra = {}) {
  return `<script id="nimi-shell-bootstrap">${JSON.stringify({ ...shell, ...extra })}</script><script src="/__nimi/shell/0.28.0/shell.js"></script>`;
}

test('Web declaration cannot grant guest verification or follow version changes', () => {
  const webEntry = deployedShell(card, html());
  const apps = { products: [{ detail: card, webEntry }] };
  assert.equal(appIndex(apps)[0].journey, 'NOT-VERIFIED');
  const observation = { shell: shell.shellVersion, observations: [['notes', '2.3.1', 'draft-login']] };
  assert.equal(appIndex(apps, observation)[0].journey, 'VERIFIED');
  const updated = { products: [{ detail: { ...card, web: { ...card.web, version: '2.3.2' } }, webEntry }] };
  assert.equal(appIndex(updated, observation)[0].guest, null);
  assert.equal(appIndex({ products: [{ detail: { ...card, blocked: true }, webEntry }] }, observation)[0].journey, 'BLOCKED');
  for (const invalid of [{ slug: 'another' }, { iconUrl: '/_releases/1.0.0/icon.png' }, { remoteAccess: { mode: 'pc-app-tunnel' } }]) {
    assert.throws(() => deployedShell(card, html(invalid)));
  }
});

test('missing feed and invalid signed metadata cannot advertise an installer', async () => {
  const home = await collectHome(async (url) =>
    url.includes('windows') ? { status: 404, body: '{"error":"UPDATE_RELEASE_NOT_FOUND"}' } : { status: 200, body: '{}' },
  );
  assert(!home.complete);
  assert(home.feeds.every((f) => f.status === (f.target.includes('windows') ? 'PENDING' : 'BLOCKED') && !f.release));
});

test('offline collectors mark remote feeds and registry checks NOT-VERIFIED without claiming completion', () => {
  const home = collectHomeOffline();
  assert.equal(home.offline, true);
  assert.equal(home.complete, false);
  assert(home.feeds.every((f) => f.status === 'NOT-VERIFIED'));
  const tools = collectToolsOffline();
  assert.equal(tools.offline, true);
  assert(tools.items.every((i) => i.status === 'NOT-VERIFIED'));
  const apps = collectAppsOffline();
  assert.equal(apps.offline, true);
  assert.deepEqual(apps.products, []);
});

test('missing identities, lost carrier, changed checksum, and domain/manuscript updates are tracked in changes', () => {
  const old = {
    id: 'previous',
    apps: [{ id: 'a', web: '1' }, { id: 'b' }],
    downloads: [{ target: 'mac', version: '1', sha256: 'old' }],
    domains: { manuscripts: { domainDigest: 'd1' }, product: { domainDigest: 'p1' } },
    manuscripts: { 'PHILOSOPHY.md': 'm1' },
  };
  const now = {
    apps: [{ id: 'a', web: null }, { id: 'c' }],
    downloads: [{ target: 'mac', version: '1', sha256: 'new' }],
    packages: {},
    facts: {},
    domains: { manuscripts: { domainDigest: 'd2' }, product: { domainDigest: 'p1' } },
    manuscripts: { 'PHILOSOPHY.md': 'm2' },
    impactedDocsTopics: ['runtime/integrations'],
  };
  const diff = changes(old, now);
  assert.deepEqual(diff.removed, ['b']);
  assert.deepEqual(diff.added, ['c']);
  assert.deepEqual(diff.withdrawalReview.sort(), ['a', 'b', 'mac 1']);
  assert.deepEqual(diff.domains, ['manuscripts']);
  assert.deepEqual(diff.manuscriptsChanged, ['PHILOSOPHY.md']);
  assert.deepEqual(diff.impactedDocsTopics, ['runtime/integrations']);
});

test('canonical mother texts preserve bilingual explicit anchor parity including #p8', (t) => {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-manuscripts-'));
  t.after(() => fs.rmSync(stage, { recursive: true, force: true }));
  const parsed = extractMarkdownStructure('# Title\n\n## Core {#thesis}\n\n### P8 | Bounds {#p8}\n');
  assert.deepEqual(parsed.anchors, ['thesis', 'p8']);
  const manifest = collectManuscripts(stage, '0'.repeat(40), '2026-12-23T00:00:00.000Z');
  assert.equal(manifest.domain, 'manuscripts');
  assert.deepEqual(
    manifest.files['PHILOSOPHY.md'].anchors,
    manifest.files['PHILOSOPHY.zh-CN.md'].anchors,
  );
  assert(manifest.files['PHILOSOPHY.md'].anchors.includes('p8'));
});

test('allow the agents article without shipping project instructions or credentials', () => {
  guard('developer/examples/sdk/agents.md', Buffer.from('article'));
  for (const file of ['docs/AGENTS.md', 'docs/.env.local', 'docs/.git/objects/foo', 'docs/env.key']) {
    assert.throws(() => guard(file, Buffer.alloc(0)));
  }
  assert.throws(() => guard('file.md', Buffer.from('Bearer ' + 'a'.repeat(40))));
});

const temporary = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-handoff-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};

test('portable source index authorizes references but cannot invent a code snippet', (t) => {
  const root = temporary(t);
  fs.mkdirSync(root + '/docs');
  fs.writeFileSync(
    root + '/docs/notes.md',
    '<<< ../absent.ts\n## Source Basis\n- [ref](https://github.com/nimiplatform/nimi/blob/main/mapped.ts)',
  );
  const sources = new Set(['absent.ts', 'mapped.ts']);
  const check = () => checkDocsSources(root, { authority: new Map(), sources });
  assert.equal(check().errors.length, 1);
  fs.writeFileSync(root + '/absent.ts', 'export {};');
  assert.deepEqual(check().errors, []);
  sources.clear();
  assert.equal(check().errors.length, 1);
});

test('another snapshot cannot overwrite prior output or supersede a newer pointer', (t) => {
  const root = temporary(t);
  const stage = path.join(root, 'stage');
  const out = path.join(root, 'delivery');
  fs.mkdirSync(stage);
  fs.writeFileSync(stage + '/marker', 'one');
  const old = { id: 'old', snapshot: 'snapshots/old' };
  const next = { id: 'next', snapshot: 'snapshots/next' };
  publish(out, stage, old, null, 'first', 'a');
  fs.writeFileSync(stage + '/marker', 'two');
  assert.throws(() => publish(out, stage, old, old, 'repeat', 'b'));
  publish(out, stage, next, old, 'second', 'c');
  assert.throws(() => publish(out, stage, old, null, 'stale', 'd'));
  assert.equal(fs.readFileSync(out + '/snapshots/old/marker', 'utf8'), 'one');
  assert.equal(fs.readFileSync(out + '/HANDOFF.md', 'utf8'), 'second');
});

test('incremental ecosystem-only changes preserve inherited packages, downloads, and manuscripts without false withdrawal alerts', () => {
  const baseline = {
    id: 'n1-baseline',
    apps: [
      { id: 'io.github.nimiplatform.actual', slug: 'actual', web: '26.12.1', desktop: {}, blocked: false, status: 'storefront_only' },
    ],
    packages: { 'app-tools': '0.18.3', kit: '0.27.1' },
    downloads: [{ target: 'macos-arm64', version: '0.4.0', sha256: 'abc' }],
    domains: {
      manuscripts: { domainDigest: 'm1' },
      product: { domainDigest: 'p1' },
      developer: { domainDigest: 'd1' },
      ecosystem: { domainDigest: 'e1' },
    },
    manuscripts: { 'PHILOSOPHY.md': 'sha-phil' },
    facts: { 'home.json': 'h1', 'apps.json': 'a1' },
  };
  const incremental = {
    selectedDomains: ['ecosystem'],
    apps: [
      {
        id: 'io.github.nimiplatform.actual',
        slug: 'actual',
        web: '26.12.1',
        desktop: { 'desktop-universal': { version: '26.12.1' } },
        blocked: false,
        status: 'published',
      },
    ],
    packages: baseline.packages,
    downloads: baseline.downloads,
    domains: { ecosystem: { domainDigest: 'e2' } },
    manuscripts: baseline.manuscripts,
    facts: { 'apps.json': 'a2' },
  };
  const delta = changes(baseline, incremental);
  assert.deepEqual(delta.selectedDomains, ['ecosystem']);
  assert.deepEqual(delta.domains, ['ecosystem']);
  assert.deepEqual(delta.packages, []);
  assert.deepEqual(delta.manuscriptsChanged, []);
  assert.deepEqual(delta.withdrawalReview, []);
  assert.equal(delta.changed.length, 1);
  assert.equal(delta.changed[0].slug, 'actual');
});
