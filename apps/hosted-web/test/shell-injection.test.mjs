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
import {
  clearCanaryPlatformShell,
  promoteCanaryPlatformShell,
  publishPlatformShell,
  publishProduct,
  reconcilePolicies,
  rollbackPlatformShell,
} from '../publish.mjs';
import { isValidSlug } from '../shell-bootstrap.mjs';
import { normalizeReleaseShellBootstrap } from '../../../app-tools/lib/web-shell-bootstrap.mjs';
import { serveHostedWeb } from '../worker.mjs';
import { rolloutShell } from '../rollout-shell.mjs';

const here = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function createWorkerBundle() {
  const bundle = await build({
    entryPoints: [path.join(here, 'worker.mjs')],
    bundle: true,
    format: 'esm',
    write: false,
  });
  return bundle.outputFiles[0].text;
}

async function createShellBundleDir(root, version, { shellSource, preloadSource, corruptManifest = false } = {}) {
  const dir = path.join(root, 'shell-dist-' + version);
  await mkdir(dir, { recursive: true });
  const shellCode = shellSource ?? `console.log("nimi-shell:${version}");\n`;
  const agentCode = 'export const mount = () => {};\n';
  const preloadCode = preloadSource ?? `window.__NIMI_PRELOAD__="${version}";\n`;
  await writeFile(path.join(dir, 'shell.js'), shellCode, 'utf8');
  await writeFile(path.join(dir, 'shell-preload.js'), preloadCode, 'utf8');
  await writeFile(path.join(dir, 'agent-center.js'), agentCode, 'utf8');
  await writeFile(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      version,
      files: {
        'shell.js': { sha256: corruptManifest ? '0'.repeat(64) : sha256(shellCode) },
        'shell-preload.js': { sha256: sha256(preloadCode) },
        'agent-center.js': { sha256: sha256(agentCode) },
      },
    }),
    'utf8',
  );
  return { dir, shellCode, preloadCode, agentCode, shellDigest: sha256(shellCode), preloadDigest: sha256(preloadCode) };
}

async function setupMiniflareHostedWeb(t, { extraBindings = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'nimi-hosted-shell-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = await createWorkerBundle();
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'hosted-web',
          modules: true,
          script,
          compatibilityDate: '2026-08-01',
          d1Databases: ['DB'],
          r2Buckets: ['ASSETS_BUCKET'],
          bindings: {
            NIMI_REALM_URL: 'https://realm.example',
            ...extraBindings,
          },
          outboundService() {
            return Response.json({ test: 'realm' });
          },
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
  const store = {
    query: (sql, ...params) => db.prepare(sql).bind(...params).all(),
    put: (key, bytes) => bucket.put(key, bytes),
    get: async (key) => {
      const obj = await bucket.get(key);
      return obj ? Buffer.from(await obj.arrayBuffer()) : null;
    },
  };
  const registryRoot = path.join(root, 'registry');
  await mkdir(registryRoot, { recursive: true });
  const git = (...args) =>
    execFileSync('git', ['-C', registryRoot, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  const writeReg = async (name, data) => {
    const file = path.join(registryRoot, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data));
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await writeReg('index.json', { apps: {} });

  const archives = new Map();
  let head = '';

  async function stageProduct(
    slug,
    version,
    {
      displayName = slug,
      paused = false,
      blocked = false,
      files = null,
      shellBootstrap = undefined,
      omitShellBootstrap = false,
      routingMode = 'spa',
      crossOriginIsolation = undefined,
    } = {},
  ) {
    const appId = 'test.' + slug;
    const stem = 'products/' + appId;
    const effectiveBootstrap = omitShellBootstrap
      ? undefined
      : shellBootstrap !== undefined
        ? shellBootstrap
        : {
            appId,
            slug,
            clientId: appId + '.web',
            displayName,
            accessMode: 'auth-required',
            surfaceTone: 'auto',
            aiSlots: [],
            remoteAccess: { mode: 'direct' },
          };
    const info = {
      app_id: appId,
      client_id: appId + '.web',
      version,
      routing_mode: routingMode,
      ...(crossOriginIsolation !== undefined ? { cross_origin_isolation: crossOriginIsolation } : {}),
      ...(effectiveBootstrap !== undefined ? { shell_bootstrap: effectiveBootstrap } : {}),
    };
    const archiveFiles = files ?? [
      {
        name: 'index.html',
        bytes: `<!doctype html><html><head><title>${slug}-${version}</title><script type="module" src="/_releases/${version}/assets/app.js"></script></head><body><main>${slug}-${version}</main></body></html>`,
      },
      { name: `_releases/${version}/assets/app.js`, bytes: `export const app="${slug}-${version}";` },
    ];
    const zip = writeNimiAppArchive([
      ...archiveFiles,
      { name: 'nimi-web-bundle.json', bytes: JSON.stringify(info) },
    ]);
    const digest = sha256(zip);
    archives.set(`${slug}/${version}`, zip);
    await writeReg(stem + '/product.json', {
      app_id: appId,
      slug,
      display_name: displayName,
      publisher: 'test',
      repository: 'https://github.com/test/' + slug,
      license: 'MIT',
      summary: { en: slug, zh: slug },
      visibility: 'public',
      kill_switch: { active: blocked },
    });
    await writeReg(stem + '/sources/' + appId + '.web.json', {
      client_id: appId + '.web',
      kind: 'hosted-web',
      source_revision: 1,
      status: paused ? 'paused' : 'active',
      stable_version: version,
    });
    await writeReg(stem + '/web/releases/' + version + '.json', {
      app_id: appId,
      client_id: appId + '.web',
      version,
      source_revision: 1,
      sha256: digest,
      size: zip.length,
    });
    return { appId, digest, zip };
  }

  async function commitAndReconcile(message = 'update') {
    git('add', '.');
    git('commit', '-qm', message);
    head = git('rev-parse', 'HEAD');
    await reconcilePolicies(registryRoot, head, store, async () => head);
    return head;
  }

  const get = (url, opts) => mf.dispatchFetch(url, opts);
  const row = async (slug) => (await store.query('SELECT * FROM products WHERE slug=?', slug)).results[0];
  const io = {
    head: async () => head,
    download: async (url) => {
      const parts = new URL(url).pathname.split('/');
      return archives.get(parts[2] + '/' + parts[5].slice(5));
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

  async function publishSlug(slug) {
    await publishProduct(registryRoot, head, store, await row(slug), io);
  }

  return { root, registryRoot, mf, db, bucket, store, stageProduct, commitAndReconcile, publishSlug, get, row, io };
}

function extractBootstrapScriptContent(html) {
  const match = /<script type="application\/json" id="nimi-shell-bootstrap">([\s\S]*?)<\/script>/u.exec(html);
  assert.ok(match, 'Expected #nimi-shell-bootstrap JSON script tag in HTML');
  return match[1];
}

// Installed before per-release isolation. In a partially upgraded database this
// trigger still writes the default 0 even when products records an isolated App.
const legacyActivation = `CREATE TRIGGER activate_release AFTER UPDATE OF active_version, active_digest, active_routing_mode, active_shell_bootstrap_json ON products
WHEN NEW.active_version IS NOT NULL AND (OLD.active_version IS NOT NEW.active_version OR OLD.active_digest IS NOT NEW.active_digest OR OLD.active_routing_mode IS NOT NEW.active_routing_mode OR OLD.active_shell_bootstrap_json IS NOT NEW.active_shell_bootstrap_json) BEGIN
  SELECT RAISE(ABORT,'Conflicting immutable Web release') WHERE EXISTS (
    SELECT 1 FROM releases WHERE app_id=NEW.app_id AND version=NEW.active_version AND (digest<>NEW.active_digest OR source_revision<>NEW.source_revision OR routing_mode<>NEW.active_routing_mode OR shell_bootstrap_json IS NOT NEW.active_shell_bootstrap_json));
  INSERT INTO releases(app_id,version,source_revision,digest,routing_mode,shell_bootstrap_json)
    SELECT NEW.app_id,NEW.active_version,NEW.source_revision,NEW.active_digest,NEW.active_routing_mode,NEW.active_shell_bootstrap_json
    WHERE NOT EXISTS (SELECT 1 FROM releases WHERE app_id=NEW.app_id AND version=NEW.active_version);
END;`;

for (const installed of ['legacy', 'products only', 'releases only', 'both columns with legacy trigger', 'fresh']) {
  test(`D1 isolation activation and immutable history from ${installed}`, async (t) => {
    const env = await setupMiniflareHostedWeb(t);
    const { db } = env;
    const origin = 'https://upgrade.nimi.xyz';
    const bundle = await createShellBundleDir(env.root, '1.0.0');
    await publishPlatformShell(bundle.dir, '1.0.0', env.store);
    const original = await env.stageProduct('upgrade', '1.0.0');
    await env.commitAndReconcile('ordinary release');
    await env.publishSlug('upgrade');
    const previous = await db.prepare('SELECT * FROM releases').first();

    if (installed !== 'fresh') {
      await db.prepare('DROP TRIGGER activate_release').run();
      if (installed === 'legacy' || installed === 'releases only') {
        await db.prepare('ALTER TABLE products DROP COLUMN active_cross_origin_isolation').run();
      }
      if (installed === 'legacy' || installed === 'products only') {
        await db.prepare('ALTER TABLE releases DROP COLUMN cross_origin_isolation').run();
      }
      await db.prepare(legacyActivation).run();
      const sql = await readFile(path.join(here, 'migrate-cross-origin-isolation.sql'), 'utf8');
      const statements = sql.trim().split(/\n(?=ALTER TABLE |DROP TRIGGER |CREATE TRIGGER )/u);
      // Select only missing ADDs as in the runbook. Keep the complete trigger
      // as a single statement, including both statements in its body.
      const migration = [];
      for (const statement of statements) {
        const add = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/u.exec(statement);
        if (add) {
          const columns = await db.prepare(`PRAGMA table_info(${add[1]})`).all();
          if (columns.results.some(({ name }) => name === add[2])) continue;
        }
        migration.push(db.prepare(statement));
      }
      await db.batch(migration);
    }

    assert.deepEqual(await db.prepare('SELECT * FROM releases').first(), previous);
    assert.equal((await env.row('upgrade')).active_digest, original.digest);
    assert.equal((await env.row('upgrade')).active_cross_origin_isolation, 0);
    const home = await env.get(origin + '/');
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('Cross-Origin-Opener-Policy'), null);
    assert.equal((await env.get(origin + '/_releases/1.0.0/assets/app.js')).status, 200);

    await env.stageProduct('upgrade', '2.0.0', {
      crossOriginIsolation: true,
      files: [
        { name: 'index.html', bytes: '<html><head></head><body>isolated</body></html>' },
        { name: 'ordinary.js', bytes: 'export const isolated = true;' },
        { name: '_releases/2.0.0/assets/app.js', bytes: 'export const version = 2;' },
      ],
    });
    await env.commitAndReconcile('isolated release');
    await env.publishSlug('upgrade');
    assert.equal((await env.row('upgrade')).active_cross_origin_isolation, 1);
    const releases = await db.prepare('SELECT * FROM releases ORDER BY version').all();
    assert.deepEqual(releases.results[0], previous);
    assert.equal(releases.results[1].cross_origin_isolation, 1);
    for (const asset of ['/', '/ordinary.js', '/_releases/2.0.0/assets/app.js', '/__nimi/shell/1.0.0/shell.js']) {
      const result = await env.get(origin + asset);
      assert.equal(result.status, 200, asset);
      assert.equal(result.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
      assert.equal(result.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
      assert.equal(result.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
    }
    const retained = await env.get(origin + '/_releases/1.0.0/assets/app.js');
    assert.equal(retained.status, 200);
    assert.equal(retained.headers.get('Cross-Origin-Embedder-Policy'), null);
    await assert.rejects(
      db.prepare("UPDATE products SET active_cross_origin_isolation=0 WHERE slug='upgrade'").run(),
      /Conflicting immutable Web release/u,
    );
    assert.equal((await env.row('upgrade')).active_cross_origin_isolation, 1);
  });
}

test('production rollout checks active and staged versions, upgrades once and can revert', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const baseline = await createShellBundleDir(env.root, '2.0.0');
  const next = await createShellBundleDir(env.root, '3.0.0');
  await publishPlatformShell(baseline.dir, '2.0.0', env.store);
  await env.stageProduct('upgrade', '1.0.0', { displayName: 'Upgrade' });
  await env.stageProduct('control', '1.0.0', { displayName: 'Control' });
  await env.commitAndReconcile();
  await env.publishSlug('upgrade');
  await env.publishSlug('control');
  await env.db.prepare('ALTER TABLE platform_shell_state DROP COLUMN active_agent_digest').run();
  await env.db.prepare('ALTER TABLE platform_shell_state ADD COLUMN active_agent_digest TEXT').run();
  await env.db.prepare("UPDATE platform_shell_state SET active_version='1.0.0'").run();
  const apply = (action, overrides = {}) => rolloutShell(env.store, {
    action, expected: '2.0.0', version: '3.0.0', slugs: 'upgrade', bundleDir: next.dir, ...overrides,
  });
  await assert.rejects(apply('canary'), /Unexpected active/);
  await apply('upgrade-legacy', { expected: '1.0.0', version: '2.0.0', bundleDir: baseline.dir });
  await assert.rejects(apply('upgrade-legacy'), /two-script/);
  await assert.rejects(apply('canary', { slugs: 'upgrade,missing' }), /active hosted/);
  const selected = async (slug) => (await env.get('https://' + slug + '.nimi.xyz/')).headers.get('X-Nimi-Shell-Version');
  await apply('canary');
  assert.equal(await selected('upgrade'), '3.0.0');
  assert.equal(await selected('control'), '2.0.0');
  await assert.rejects(apply('canary'), /existing canary/);
  await assert.rejects(apply('clear', { version: '4.0.0' }), /Staged/);
  await apply('clear');
  assert.equal(await selected('upgrade'), '2.0.0');
  await assert.rejects(apply('promote'), /Staged/);
  await apply('canary');
  await apply('promote');
  assert.equal(await selected('control'), '3.0.0');
  await apply('rollback', { expected: '3.0.0', version: '2.0.0', bundleDir: baseline.dir });
  assert.equal(await selected('control'), '2.0.0');
});

test('D1 upgrade preserves existing pointers and serves only complete shell versions', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const bundle = await createShellBundleDir(env.root, '2.0.0');
  await publishPlatformShell(bundle.dir, '2.0.0', env.store);
  await env.stageProduct('upgrade', '1.0.0', { displayName: 'Upgrade' });
  await env.commitAndReconcile();
  await env.publishSlug('upgrade');

  // Recreate the installed two-script schema and a retained active pointer.
  await env.db.prepare('ALTER TABLE platform_shell_state DROP COLUMN active_agent_digest').run();
  await env.db.prepare('ALTER TABLE platform_shell_state DROP COLUMN canary_agent_digest').run();
  await env.db.prepare("UPDATE platform_shell_state SET active_version='1.0.0'").run();
  const canary = await createShellBundleDir(env.root, '3.0.0');
  const stage = () => publishPlatformShell(canary.dir, '3.0.0', env.store, { canary: true, canarySlugs: ['upgrade'] });
  await assert.rejects(stage());
  assert.equal(await env.store.get('platform-shell/3.0.0/shell.js'), null);
  await env.db.exec(await readFile(path.join(here, 'migrate-platform-shell-agent-center.sql'), 'utf8'));
  const migrated = await env.db.prepare('SELECT * FROM platform_shell_state').first();
  assert.equal(migrated.active_version, '1.0.0');
  assert.equal(migrated.active_shell_digest, bundle.shellDigest);
  assert.equal(migrated.active_agent_digest, null);
  assert.equal(migrated.canary_agent_digest, null);
  await assert.rejects(stage(), /complete active/i);
  assert.equal(await env.store.get('platform-shell/3.0.0/agent-center.js'), null);
  const origin = 'https://upgrade.nimi.xyz';
  assert.equal((await env.get(origin + '/')).status, 503);
  await publishPlatformShell(bundle.dir, '2.0.0', env.store);
  assert.equal((await env.get(origin + '/')).headers.get('X-Nimi-Shell-Version'), '2.0.0');
  assert.equal(await (await env.get(origin + '/__nimi/shell/2.0.0/agent-center.js')).text(), bundle.agentCode);

  await stage();
  await env.db.prepare('UPDATE platform_shell_state SET canary_agent_digest=NULL').run();
  assert.equal((await env.get(origin + '/')).status, 503);
  assert.equal((await env.get(origin + '/__nimi/shell/3.0.0/shell.js')).status, 404);
  assert.equal((await env.get(origin + '/__nimi/shell/2.0.0/shell.js')).status, 200);
});

test('an incomplete or changed three-script release cannot replace a working shell', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const active = await createShellBundleDir(env.root, '1.0.0');
  const candidate = await createShellBundleDir(env.root, '2.0.0');
  await publishPlatformShell(active.dir, '1.0.0', env.store);
  const options = { canary: true, canarySlugs: ['alpha'] };
  await publishPlatformShell(candidate.dir, '2.0.0', env.store, options);
  const promote = () => promoteCanaryPlatformShell(env.store, { expectedVersion: '2.0.0' });
  const key = 'platform-shell/2.0.0/agent-center.js';
  await env.bucket.delete(key);
  await assert.rejects(promote(), /missing/i);
  await env.bucket.put(key, 'export const different = true;');
  await assert.rejects(promote(), /digest/i);
  const state = await env.db.prepare('SELECT * FROM platform_shell_state').first();
  assert.equal(state.active_version, '1.0.0');
  assert.equal(state.canary_version, '2.0.0');
  await env.bucket.put(key, candidate.agentCode);
  assert.equal((await promote()).active_version, '2.0.0');
  await env.bucket.put('platform-shell/1.0.0/shell-preload.js', '');
  await assert.rejects(rollbackPlatformShell('1.0.0', env.store), /missing|empty/i);
  assert.equal((await env.db.prepare('SELECT active_version FROM platform_shell_state').first()).active_version, '2.0.0');
});

test('bundle checks precede any immutable writes, including conflicts in the last file', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const bundle = await createShellBundleDir(env.root, '1.0.0');
  const publish = () => publishPlatformShell(bundle.dir, '1.0.0', env.store);
  await env.bucket.put('platform-shell/1.0.0/agent-center.js', 'another build');
  await assert.rejects(publish(), /immutable/);
  assert.equal(await env.store.get('platform-shell/1.0.0/shell.js'), null);
  await env.bucket.delete('platform-shell/1.0.0/agent-center.js');
  const file = path.join(bundle.dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  delete manifest.files['shell-preload.js'];
  await writeFile(file, JSON.stringify(manifest));
  await assert.rejects(publish(), /shell-preload.js digest mismatch/);
  assert.equal(await env.store.get('platform-shell/1.0.0/shell.js'), null);
});

test('shell upgrade (v1 -> v2), canary routing, rollback (v2 -> v1), HEAD probe, COEP CORP, and direct immutable /__nimi/shell/* serving', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  const v2 = await createShellBundleDir(env.root, '2.0.0');

  // Manifest digest mismatch fails closed before any upload.
  const corrupt = await createShellBundleDir(env.root, '9.9.9', { corruptManifest: true });
  await assert.rejects(
    publishPlatformShell(corrupt.dir, '9.9.9', env.store),
    /digest mismatch against manifest\.json/,
  );

  // Publish active shell v1 before apps are published.
  await publishPlatformShell(v1.dir, '1.0.0', env.store);

  await env.stageProduct('alpha', '1.0.0', {
    displayName: 'Alpha Studio',
    routingMode: 'static-pages',
    crossOriginIsolation: true,
    files: [
      {
        name: 'index.html',
        bytes: '<!doctype html><html><head><title>Alpha</title><script type="module" src="/_releases/1.0.0/assets/app.js"></script></head><body><main>alpha</main></body></html>',
      },
      {
        name: 'reader.html',
        bytes: '<!doctype html><html><head><title>Reader</title></head><body><main>reader</main></body></html>',
      },
      { name: '_releases/1.0.0/assets/app.js', bytes: 'console.log("alpha-app");' },
    ],
    shellBootstrap: {
      appId: 'test.alpha',
      slug: 'alpha',
      clientId: 'test.alpha.web',
      displayName: 'Alpha Studio',
      accessMode: 'guest-preview',
      surfaceTone: 'dark',
      aiSlots: [{ slotId: 'chat', label: 'Primary Chat', capabilityContract: 'text.generate', allowedRoutes: ['local', 'cloud'] }],
      remoteAccess: { mode: 'direct' },
    },
  });
  // Beta carries explicit canonical shell_bootstrap with default auth-required / direct posture.
  await env.stageProduct('beta', '1.0.0', { displayName: 'Beta App' });
  await env.commitAndReconcile('stage alpha and beta');
  await env.publishSlug('alpha');
  await env.publishSlug('beta');

  // 1. Verify HTML injection on BOTH `/` AND explicit `/index.html` AND `/reader.html`!
  for (const pathname of ['/', '/index.html', '/reader.html']) {
    const res = await env.get('https://alpha.nimi.xyz' + pathname);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-cache');
    assert.equal(res.headers.get('Content-Length'), null);
    assert.equal(res.headers.get('X-Nimi-Shell-Version'), '1.0.0');
    assert.equal(res.headers.get('X-Nimi-Web-Version'), '1.0.0');
    assert.equal(res.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
    assert.equal(res.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
    assert.equal(res.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
    const expectedFrameAncestors = pathname === '/reader.html' ? "'self'" : "'none'";
    assert.equal(
      res.headers.get('Content-Security-Policy'),
      `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors ${expectedFrameAncestors}`,
    );
    const html = await res.text();
    const bootstrapIdx = html.indexOf('<script type="application/json" id="nimi-shell-bootstrap">');
    const shellScriptIdx = html.indexOf('<script type="module" src="/__nimi/shell/1.0.0/shell.js"></script>');
    const headIdx = html.indexOf('<head>');
    const titleIdx = html.indexOf('<title>');
    assert.ok(headIdx !== -1 && bootstrapIdx > headIdx, `bootstrap prepended inside <head> for ${pathname}`);
    assert.ok(shellScriptIdx > bootstrapIdx && shellScriptIdx < titleIdx, `shell.js ordered after bootstrap and before app <head> tags for ${pathname}`);
    assert.equal(html.includes('agent-center.js'), false, 'Agent Center must load only on demand');
    assert.equal(html.includes('shell-preload.js'), false, 'direct mode must not inject shell-preload.js');
    assert.equal(html.includes('tunnel-sw.js'), false, 'locked 1A forbids tunnel-sw.js');
    assert.equal(html.includes('shell-v1.js'), false, 'v7 §1 #1 forbids 2-level shell-v1.js loader');

    const bootstrap = JSON.parse(extractBootstrapScriptContent(html));
    assert.deepEqual(bootstrap, {
      appId: 'test.alpha',
      slug: 'alpha',
      displayName: 'Alpha Studio',
      clientId: 'test.alpha.web',
      sourceRevision: 1,
      officialWebBaseUrl: 'https://nimi.ai',
      realmEnvironmentId: 'production',
      accessMode: 'guest-preview',
      surfaceTone: 'dark',
      aiSlots: [{ slotId: 'chat', label: 'Primary Chat', capabilityContract: 'text.generate', allowedRoutes: ['local', 'cloud'] }],
      remoteAccess: { mode: 'direct' },
      shellVersion: '1.0.0',
    });
  }

  // Verify canonical bootstrap for beta and non-isolated headers.
  const betaV1Res = await env.get('https://beta.nimi.xyz/');
  assert.equal(betaV1Res.status, 200);
  assert.equal(betaV1Res.headers.get('Cross-Origin-Opener-Policy'), null);
  assert.equal(betaV1Res.headers.get('Cross-Origin-Embedder-Policy'), null);
  assert.equal(betaV1Res.headers.get('X-Nimi-Shell-Version'), '1.0.0');
  const betaBootstrap = JSON.parse(extractBootstrapScriptContent(await betaV1Res.text()));
  assert.deepEqual(betaBootstrap, {
    appId: 'test.beta',
    slug: 'beta',
    displayName: 'Beta App',
    clientId: 'test.beta.web',
    sourceRevision: 1,
    officialWebBaseUrl: 'https://nimi.ai',
    realmEnvironmentId: 'production',
    accessMode: 'auth-required',
    surfaceTone: 'auto',
    aiSlots: [],
    remoteAccess: { mode: 'direct' },
    previewSandboxUrl: 'https://sandbox.nimi.xyz/frame',
    shellVersion: '1.0.0',
  });

  // 2. HEAD / probe matches GET / synthetic weak ETag and headers without crashing.
  const alphaGetV1 = await env.get('https://alpha.nimi.xyz/');
  const v1Etag = alphaGetV1.headers.get('ETag');
  assert.match(v1Etag, /^W\/"[0-9a-f]{16}-[0-9a-f]{16}-[^"]+"$/u);
  await alphaGetV1.text();

  const alphaHeadV1 = await env.get('https://alpha.nimi.xyz/', { method: 'HEAD' });
  assert.equal(alphaHeadV1.status, 200);
  assert.equal(await alphaHeadV1.text(), '');
  assert.equal(alphaHeadV1.headers.get('ETag'), v1Etag);
  assert.equal(alphaHeadV1.headers.get('X-Nimi-Web-Version'), alphaGetV1.headers.get('X-Nimi-Web-Version'));
  assert.equal(alphaHeadV1.headers.get('X-Nimi-Web-Digest'), alphaGetV1.headers.get('X-Nimi-Web-Digest'));
  assert.equal(alphaHeadV1.headers.get('X-Nimi-Shell-Version'), '1.0.0');

  const alpha304V1 = await env.get('https://alpha.nimi.xyz/', { headers: { 'If-None-Match': v1Etag } });
  assert.equal(alpha304V1.status, 304);
  assert.equal(alpha304V1.headers.get('ETag'), v1Etag);
  assert.equal(alpha304V1.headers.get('X-Nimi-Shell-Version'), '1.0.0');
  assert.equal(alpha304V1.headers.get('Cache-Control'), 'no-cache');

  // 3. Direct immutable /__nimi/shell/<version>/shell.js serving & forbidden paths fail closed.
  const agentAsset = await env.get('https://alpha.nimi.xyz/__nimi/shell/1.0.0/agent-center.js');
  assert.equal(agentAsset.status, 200);
  assert.equal(agentAsset.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.equal(agentAsset.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
  assert.equal(agentAsset.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.equal(agentAsset.headers.get('ETag'), '"' + sha256(v1.agentCode) + '"');
  assert.equal(await agentAsset.text(), v1.agentCode);
  const shellAssetRes = await env.get('https://alpha.nimi.xyz/__nimi/shell/1.0.0/shell.js');
  assert.equal(shellAssetRes.status, 200);
  assert.equal(await shellAssetRes.text(), v1.shellCode);
  assert.equal(shellAssetRes.headers.get('Content-Type'), 'application/javascript; charset=utf-8');
  assert.equal(shellAssetRes.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.equal(shellAssetRes.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.equal(shellAssetRes.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
  assert.equal(shellAssetRes.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.equal(shellAssetRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(shellAssetRes.headers.get('X-Nimi-Shell-Version'), '1.0.0');
  assert.equal(shellAssetRes.headers.get('Strict-Transport-Security'), 'max-age=31536000');

  const betaShellAssetRes = await env.get('https://beta.nimi.xyz/__nimi/shell/1.0.0/shell.js');
  assert.equal(betaShellAssetRes.status, 200);
  assert.equal(await betaShellAssetRes.text(), v1.shellCode);
  assert.equal(betaShellAssetRes.headers.get('Cross-Origin-Opener-Policy'), null);
  assert.equal(betaShellAssetRes.headers.get('Cross-Origin-Embedder-Policy'), null);
  assert.equal(betaShellAssetRes.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');

  for (const forbiddenPath of [
    '/__nimi/shell-v1.js',
    '/__nimi/tunnel-sw.js',
    '/__nimi/evil.js',
    '/__nimi/shell/unknown/shell.js',
    '/__nimi/shell/../1.0.0/shell.js',
    '/__nimi/shell/..%2F1.0.0/shell.js',
    '/__nimi/shell/1.0..0/shell.js',
    '/__nimi/shell/1.0.0/other.js',
  ]) {
    assert.equal((await env.get('https://alpha.nimi.xyz' + forbiddenPath)).status, 404, `expected 404 for ${forbiddenPath}`);
  }

  // 4. Canary routing (`canary_slugs_json`): beta gets v2, alpha stays on v1 and cannot fetch v2.
  await publishPlatformShell(v2.dir, '2.0.0', env.store, { canary: true, canarySlugs: ['beta'] });

  const betaCanary = await env.get('https://beta.nimi.xyz/');
  assert.equal(betaCanary.status, 200);
  assert.equal(betaCanary.headers.get('X-Nimi-Shell-Version'), '2.0.0');
  const betaCanaryHtml = await betaCanary.text();
  assert.ok(betaCanaryHtml.includes('/__nimi/shell/2.0.0/shell.js'));
  assert.equal(JSON.parse(extractBootstrapScriptContent(betaCanaryHtml)).shellVersion, '2.0.0');
  assert.equal((await env.get('https://beta.nimi.xyz/__nimi/shell/2.0.0/shell.js')).status, 200);
  assert.equal((await env.get('https://beta.nimi.xyz/__nimi/shell/2.0.0/agent-center.js')).status, 200);

  const alphaStillV1 = await env.get('https://alpha.nimi.xyz/');
  assert.equal(alphaStillV1.headers.get('X-Nimi-Shell-Version'), '1.0.0');
  assert.equal(alphaStillV1.headers.get('ETag'), v1Etag);
  assert.equal((await env.get('https://alpha.nimi.xyz/__nimi/shell/2.0.0/shell.js')).status, 404);
  assert.equal((await env.get('https://alpha.nimi.xyz/__nimi/shell/2.0.0/agent-center.js')).status, 404);

  // 5. Promote canary v2 -> active_version: unchanged immutable App ZIP32 immediately loads v2 with new weak ETag!
  await promoteCanaryPlatformShell(env.store, { expectedVersion: '2.0.0' });
  // An old beta tab opens partner management for the first time. The asset is
  // retained in R2, but neither its cold request nor alpha's warm one is admitted.
  assert.ok(await env.store.get('platform-shell/1.0.0/agent-center.js'));
  for (const slug of ['alpha', 'beta']) {
    const old = await env.get(`https://${slug}.nimi.xyz/__nimi/shell/1.0.0/agent-center.js`);
    assert.equal(old.status, 404);
    assert.equal(old.headers.get('Cache-Control'), 'no-store');
    assert.equal((await env.get(`https://${slug}.nimi.xyz/__nimi/shell/2.0.0/agent-center.js`)).status, 200);
  }

  const alphaUpgraded = await env.get('https://alpha.nimi.xyz/', { headers: { 'If-None-Match': v1Etag } });
  assert.equal(alphaUpgraded.status, 200, 'old v1 ETag must miss cache and return 200 for upgraded v2');
  const v2Etag = alphaUpgraded.headers.get('ETag');
  assert.notEqual(v2Etag, v1Etag);
  assert.equal(alphaUpgraded.headers.get('X-Nimi-Shell-Version'), '2.0.0');
  const alphaV2Html = await alphaUpgraded.text();
  assert.ok(alphaV2Html.includes('<script type="module" src="/__nimi/shell/2.0.0/shell.js"></script>'));
  assert.equal(JSON.parse(extractBootstrapScriptContent(alphaV2Html)).shellVersion, '2.0.0');

  const alphaV2Shell = await env.get('https://alpha.nimi.xyz/__nimi/shell/2.0.0/shell.js');
  assert.equal(alphaV2Shell.status, 200);
  assert.equal(await alphaV2Shell.text(), v2.shellCode);

  // 6. Rollback active_version v2 -> v1 restores v1 immediately using retained R2 bytes and original v1 ETag!
  await rollbackPlatformShell('1.0.0', env.store, { expectedActiveVersion: '2.0.0' });

  const alphaRolledBack = await env.get('https://alpha.nimi.xyz/', { headers: { 'If-None-Match': v2Etag } });
  assert.equal(alphaRolledBack.status, 200, 'old v2 ETag must not hit stale v2 cache after rollback');
  assert.equal(alphaRolledBack.headers.get('ETag'), v1Etag);
  assert.equal(alphaRolledBack.headers.get('X-Nimi-Shell-Version'), '1.0.0');
  const alphaRolledBackHtml = await alphaRolledBack.text();
  assert.ok(alphaRolledBackHtml.includes('<script type="module" src="/__nimi/shell/1.0.0/shell.js"></script>'));
  assert.equal((await env.get('https://alpha.nimi.xyz/__nimi/shell/2.0.0/shell.js')).status, 404);
  assert.equal((await env.get('https://alpha.nimi.xyz/__nimi/shell/2.0.0/agent-center.js')).status, 404);
  assert.equal((await env.get('https://alpha.nimi.xyz/__nimi/shell/1.0.0/agent-center.js')).status, 200);

  // Verify clearCanaryPlatformShell clears staged canary cleanly.
  await publishPlatformShell(v2.dir, '2.0.0', env.store, { canary: true, canarySlugs: ['beta'] });
  await clearCanaryPlatformShell(env.store);
  assert.equal((await env.get('https://beta.nimi.xyz/')).headers.get('X-Nimi-Shell-Version'), '1.0.0');
  assert.equal((await env.get('https://beta.nimi.xyz/__nimi/shell/2.0.0/agent-center.js')).status, 404);
});

test('pc-app-tunnel release injects blocking shell-preload.js + module shell.js (NO tunnel-sw.js); direct release injects only shell.js', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.2.0');
  await publishPlatformShell(v1.dir, '1.2.0', env.store);

  await env.stageProduct('tunnelapp', '1.0.0', {
    displayName: 'Tunnel App',
    shellBootstrap: {
      appId: 'test.tunnelapp',
      slug: 'tunnelapp',
      clientId: 'test.tunnelapp.web',
      displayName: 'Tunnel App',
      accessMode: 'auth-required',
      surfaceTone: 'auto',
      aiSlots: [],
      remoteAccess: {
        mode: 'pc-app-tunnel',
        routes: [{ path: '/api/workspace/:slug/chats', methods: ['GET', 'POST'] }],
      },
    },
  });
  await env.stageProduct('directapp', '1.0.0', {
    displayName: 'Direct App',
    shellBootstrap: {
      appId: 'test.directapp',
      slug: 'directapp',
      clientId: 'test.directapp.web',
      displayName: 'Direct App',
      accessMode: 'auth-required',
      surfaceTone: 'auto',
      aiSlots: [],
      remoteAccess: { mode: 'direct' },
    },
  });
  await env.commitAndReconcile('stage tunnel and direct');
  await env.publishSlug('tunnelapp');
  await env.publishSlug('directapp');

  const tunnelRes = await env.get('https://tunnelapp.nimi.xyz/');
  assert.equal(tunnelRes.status, 200);
  const tunnelHtml = await tunnelRes.text();
  const bootstrapIdx = tunnelHtml.indexOf('<script type="application/json" id="nimi-shell-bootstrap">');
  const preloadTag = '<script src="/__nimi/shell/1.2.0/shell-preload.js"></script>';
  const shellTag = '<script type="module" src="/__nimi/shell/1.2.0/shell.js"></script>';
  const preloadIdx = tunnelHtml.indexOf(preloadTag);
  const shellIdx = tunnelHtml.indexOf(shellTag);
  const appScriptIdx = tunnelHtml.indexOf('/_releases/1.0.0/assets/app.js');
  assert.ok(bootstrapIdx !== -1 && preloadIdx > bootstrapIdx && shellIdx > preloadIdx && appScriptIdx > shellIdx);
  assert.equal(tunnelHtml.includes('tunnel-sw.js'), false);

  const preloadAsset = await env.get('https://tunnelapp.nimi.xyz/__nimi/shell/1.2.0/shell-preload.js');
  assert.equal(preloadAsset.status, 200);
  assert.equal(await preloadAsset.text(), v1.preloadCode);
  assert.equal(preloadAsset.headers.get('Content-Type'), 'application/javascript; charset=utf-8');
  assert.equal(preloadAsset.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.equal(preloadAsset.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.equal((await env.get('https://tunnelapp.nimi.xyz/__nimi/tunnel-sw.js')).status, 404);

  const directHtml = await (await env.get('https://directapp.nimi.xyz/')).text();
  assert.ok(directHtml.includes(shellTag));
  assert.equal(directHtml.includes('shell-preload.js'), false);
  assert.equal(directHtml.includes('tunnel-sw.js'), false);
});

test('XSS-safe JSON serialization escapes </script>, <, >, &, U+2028, and U+2029 inside displayName and aiSlots labels', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', env.store);

  const xssPayload = '</script><script>alert(1)</script>&\u2028\u2029';
  await env.stageProduct('xssapp', '1.0.0', {
    displayName: xssPayload,
    shellBootstrap: {
      appId: 'test.xssapp',
      slug: 'xssapp',
      clientId: 'test.xssapp.web',
      displayName: xssPayload,
      accessMode: 'auth-required',
      surfaceTone: 'auto',
      aiSlots: [{ slotId: 'chat', label: xssPayload, capabilityContract: 'text.generate' }],
      remoteAccess: { mode: 'direct' },
    },
  });
  await env.commitAndReconcile('stage xss payload test');
  await env.publishSlug('xssapp');

  const res = await env.get('https://xssapp.nimi.xyz/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.equal(html.includes('</script><script>alert(1)</script>'), false);

  const rawJson = extractBootstrapScriptContent(html);
  assert.equal(/[<>&\u2028\u2029]/u.test(rawJson), false, 'raw script JSON must contain zero unescaped <, >, &, U+2028, U+2029');
  assert.ok(rawJson.includes('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e\\u0026\\u2028\\u2029'));

  const parsed = JSON.parse(rawJson);
  assert.equal(parsed.displayName, xssPayload);
  assert.equal(parsed.aiSlots[0].label, xssPayload);
});

test('cold 304 NEVER poisons caches.default with unrewritten HTML, and warm cache serves rewritten HTML', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', env.store);

  const staged = await env.stageProduct('cacheapp', '1.0.0', { displayName: 'Cache App' });
  await env.commitAndReconcile('stage cacheapp');
  await env.publishSlug('cacheapp');

  // Obtain exact synthetic weak ETag via HEAD (which does not warm cache).
  const headRes = await env.get('https://cacheapp.nimi.xyz/', { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  const etag = headRes.headers.get('ETag');
  assert.match(etag, /^W\/"/u);

  // Send cold GET with matching If-None-Match -> returns 304 and MUST NOT cache raw unrewritten R2 HTML!
  const cold304 = await env.get('https://cacheapp.nimi.xyz/', { headers: { 'If-None-Match': etag } });
  assert.equal(cold304.status, 304);
  assert.equal(await cold304.text(), '');

  // Next GET must return REWRITTEN HTML (with injected bootstrap & shell.js), NOT raw unrewritten HTML!
  const firstGet = await env.get('https://cacheapp.nimi.xyz/');
  assert.equal(firstGet.status, 200);
  const firstHtml = await firstGet.text();
  assert.ok(firstHtml.includes('id="nimi-shell-bootstrap"'));
  assert.ok(firstHtml.includes('/__nimi/shell/1.0.0/shell.js'));

  // Delete R2 object so the next GET proves caches.default holds the REWRITTEN HTML!
  await env.bucket.delete(`test.cacheapp/${staged.digest}/index.html`);
  const warmGet = await env.get('https://cacheapp.nimi.xyz/');
  assert.equal(warmGet.status, 200);
  const warmHtml = await warmGet.text();
  assert.equal(warmHtml, firstHtml);
});

test('suspended or disabled product returns 403 on /__nimi/shell/* BEFORE caches.default or R2 reads', async (t) => {
  // 1. Instrumented direct serveHostedWeb check proving zero caches.default / R2 calls.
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
        return new Response('cached-shell', {
          status: 200,
          headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
        });
      },
      async put() {},
    },
  };

  let currentRow = {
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
  const shellRow = {
    active_version: '1.0.0',
    active_shell_digest: 'a'.repeat(64),
    active_preload_digest: 'b'.repeat(64),
    active_agent_digest: 'c'.repeat(64),
    canary_version: null,
    canary_shell_digest: null,
    canary_preload_digest: null,
    canary_slugs_json: '[]',
  };
  const mockEnv = {
    NIMI_REALM_URL: 'https://realm.example',
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              async first() {
                if (sql.includes('FROM platform_shell_state')) return shellRow;
                if (sql.includes('FROM releases')) return { digest: 'deadbeef', routing_mode: 'spa', cross_origin_isolation: 0, shell_bootstrap_json: null };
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
        throw new Error('R2 must not be queried on cache hit or pre-cache 403');
      },
      async head() {
        bucketCalls += 1;
        throw new Error('R2 must not be queried on cache hit or pre-cache 403');
      },
    },
  };
  const ctx = { waitUntil() {} };

  // Active product hits caches.default on /__nimi/shell/1.0.0/shell.js.
  const activeShell = await serveHostedWeb(
    new Request('https://alpha.nimi.xyz/__nimi/shell/1.0.0/shell.js'),
    mockEnv,
    ctx,
  );
  assert.equal(activeShell.status, 200);
  assert.equal(await activeShell.text(), 'cached-shell');
  assert.equal(cacheMatchCalls, 1);
  assert.equal(bucketCalls, 0);

  // Suspended product returns 403 BEFORE cache.match and R2.
  cacheMatchCalls = 0;
  currentRow = { ...currentRow, blocked: 1, source_active: 1 };
  for (const url of [
    'https://alpha.nimi.xyz/__nimi/shell/1.0.0/shell.js',
    'https://alpha.nimi.xyz/__nimi/shell/1.0.0/shell-preload.js',
    'https://alpha.nimi.xyz/__nimi/shell/1.0.0/agent-center.js',
  ]) {
    const res = await serveHostedWeb(new Request(url), mockEnv, ctx);
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await res.json(), { error: 'hosted_source_unavailable' });
  }
  assert.equal(cacheMatchCalls, 0);
  assert.equal(bucketCalls, 0);

  // Disabled Web source returns 403 BEFORE cache.match and R2.
  currentRow = { ...currentRow, blocked: 0, source_active: 0 };
  const disabledRes = await serveHostedWeb(
    new Request('https://alpha.nimi.xyz/__nimi/shell/1.0.0/shell.js'),
    mockEnv,
    ctx,
  );
  assert.equal(disabledRes.status, 403);
  assert.equal(cacheMatchCalls, 0);
  assert.equal(bucketCalls, 0);

  // 2. End-to-end Miniflare check with warmed caches.default + kill_switch.
  const mfEnv = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(mfEnv.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', mfEnv.store);
  await mfEnv.stageProduct('gamma', '1.0.0');
  await mfEnv.commitAndReconcile('stage gamma');
  await mfEnv.publishSlug('gamma');

  // Warm caches.default for shell.js and delete from R2.
  assert.equal((await mfEnv.get('https://gamma.nimi.xyz/__nimi/shell/1.0.0/shell.js')).status, 200);
  await mfEnv.bucket.delete('platform-shell/1.0.0/shell.js');
  assert.equal((await mfEnv.get('https://gamma.nimi.xyz/__nimi/shell/1.0.0/shell.js')).status, 200);

  // Suspend gamma -> immediately returns 403 even though shell.js is cached!
  await mfEnv.stageProduct('gamma', '1.0.0', { blocked: true });
  await mfEnv.commitAndReconcile('suspend gamma');
  const blockedShell = await mfEnv.get('https://gamma.nimi.xyz/__nimi/shell/1.0.0/shell.js');
  assert.equal(blockedShell.status, 403);
  assert.deepEqual(await blockedShell.json(), { error: 'hosted_source_unavailable' });
});

test('publish.mjs rejects ZIP32 containing __nimi/* or _releases/**/*.html with zero R2 uploads, and worker.mjs fails closed on defense-in-depth R2 objects', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', env.store);

  const uploadedKeys = [];
  const trackingStore = {
    query: env.store.query,
    put: async (key, bytes) => {
      uploadedKeys.push(key);
      return env.store.put(key, bytes);
    },
  };

  // Reject __nimi/evil.js
  await env.stageProduct('evilnimi', '1.0.0', {
    files: [
      { name: 'index.html', bytes: '<!doctype html><head></head><body>ok</body>' },
      { name: '__nimi/evil.js', bytes: 'alert("pwn")' },
    ],
  });
  await env.commitAndReconcile('stage evilnimi');
  await assert.rejects(
    publishProduct(env.registryRoot, await env.io.head(), trackingStore, await env.row('evilnimi'), env.io),
    /reserved __nimi\//,
  );
  assert.deepEqual(uploadedKeys, [], 'zero R2 uploads allowed when ZIP32 contains __nimi/');

  // Reject _releases/1.0.0/index.html
  await env.stageProduct('evilrel', '1.0.0', {
    files: [
      { name: 'index.html', bytes: '<!doctype html><head></head><body>ok</body>' },
      { name: '_releases/1.0.0/index.html', bytes: '<!doctype html><head></head><body>bypass</body>' },
    ],
  });
  await env.commitAndReconcile('stage evilrel');
  await assert.rejects(
    publishProduct(env.registryRoot, await env.io.head(), trackingStore, await env.row('evilrel'), env.io),
    /HTML files under _releases\//,
  );
  assert.deepEqual(uploadedKeys, [], 'zero R2 uploads allowed when ZIP32 contains _releases/**/*.html');

  // Reject missing or null shell_bootstrap on publish (hard-cut pre-v1 compat) with zero R2 uploads.
  await env.stageProduct('noboot', '1.0.0', { omitShellBootstrap: true });
  await env.commitAndReconcile('stage noboot');
  await assert.rejects(
    publishProduct(env.registryRoot, await env.io.head(), trackingStore, await env.row('noboot'), env.io),
    /Missing or invalid hosted Web shell_bootstrap/,
  );
  assert.deepEqual(uploadedKeys, [], 'zero R2 uploads allowed when shell_bootstrap is omitted');

  await env.stageProduct('nullboot', '1.0.0', { shellBootstrap: null });
  await env.commitAndReconcile('stage nullboot');
  await assert.rejects(
    publishProduct(env.registryRoot, await env.io.head(), trackingStore, await env.row('nullboot'), env.io),
    /Missing or invalid hosted Web shell_bootstrap/,
  );
  assert.deepEqual(uploadedKeys, [], 'zero R2 uploads allowed when shell_bootstrap is null');

  // Reject mismatched shell_bootstrap identity
  await env.stageProduct('badboot', '1.0.0', {
    shellBootstrap: { appId: 'test.other' },
  });
  await env.commitAndReconcile('stage badboot');
  await assert.rejects(
    publishProduct(env.registryRoot, await env.io.head(), trackingStore, await env.row('badboot'), env.io),
    /shell_bootstrap\.appId mismatch/,
  );

  // Defense-in-depth: even if R2 somehow held __nimi/evil.js or _releases/1.0.0/index.html for an active app, worker returns 404.
  const good = await env.stageProduct('goodapp', '1.0.0');
  await env.commitAndReconcile('stage goodapp');
  await env.publishSlug('goodapp');
  await env.bucket.put(`test.goodapp/${good.digest}/__nimi/evil.js`, 'alert(1)');
  await env.bucket.put(`test.goodapp/${good.digest}/_releases/1.0.0/index.html`, '<html>bypass</html>');
  assert.equal((await env.get('https://goodapp.nimi.xyz/__nimi/evil.js')).status, 404);
  assert.equal((await env.get('https://goodapp.nimi.xyz/_releases/1.0.0/index.html')).status, 404);

  // Reject retained release activation when stored releases.shell_bootstrap_json is missing/empty!
  await env.stageProduct('goodapp', '1.0.1');
  await env.commitAndReconcile('advance goodapp to 1.0.1');
  await env.publishSlug('goodapp');
  // Corrupt retained 1.0.0 row in D1 to have NULL shell_bootstrap_json, then attempt rollback to 1.0.0.
  await env.db.prepare('UPDATE releases SET shell_bootstrap_json = NULL WHERE app_id = ? AND version = ?').bind('test.goodapp', '1.0.0').run();
  await env.stageProduct('goodapp', '1.0.0');
  await env.commitAndReconcile('rollback goodapp to corrupted retained 1.0.0');
  await assert.rejects(
    publishProduct(env.registryRoot, await env.io.head(), env.store, await env.row('goodapp'), {
      ...env.io,
      download: async () => {
        throw new Error('retained branch must fail before download');
      },
    }),
    /Retained release missing shell_bootstrap_json/,
  );

  // Worker fails closed with HTTP 503 (never silent zero-slot degradation!) if active release row has NULL or corrupt shell_bootstrap_json.
  for (const corruptedBootstrap of [null, '', '{not-json', JSON.stringify({ accessMode: 'required' })]) {
    await env.db
      .prepare('UPDATE releases SET shell_bootstrap_json = ? WHERE app_id = ? AND version = ?')
      .bind(corruptedBootstrap, 'test.goodapp', '1.0.1')
      .run();
    const corruptedGet = await env.get('https://goodapp.nimi.xyz/');
    assert.equal(corruptedGet.status, 503, `GET must fail closed 503 for corrupted bootstrap=${String(corruptedBootstrap)}`);
    assert.equal(corruptedGet.headers.get('Cache-Control'), 'no-store');
    assert.equal((await corruptedGet.json()).error, 'platform_shell_unavailable');

    const corruptedHead = await env.get('https://goodapp.nimi.xyz/', { method: 'HEAD' });
    assert.equal(corruptedHead.status, 503, `HEAD must fail closed 503 for corrupted bootstrap=${String(corruptedBootstrap)}`);
    assert.equal(await corruptedHead.text(), '');
  }
});

test('Worker ignores env NIMI_SHELL_VERSION when D1 platform_shell_state is empty (503 fail-closed), configure.mjs omits NIMI_SHELL_VERSION, and CSP allows same-origin sub-HTML framing only', async (t) => {
  const env = await setupMiniflareHostedWeb(t, { extraBindings: { NIMI_SHELL_VERSION: 'dev-1.0.0' } });
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', env.store);
  await env.bucket.put('platform-shell/dev-1.0.0/shell.js', 'console.log("dev-shell");');
  await env.stageProduct('devapp', '1.0.0', {
    routingMode: 'static-pages',
    files: [
      { name: 'index.html', bytes: '<!doctype html><html><head><title>Dev</title></head><body>root</body></html>' },
      { name: 'drawio/index.html', bytes: '<!doctype html><html><head><title>DrawIO</title></head><body>drawio</body></html>' },
    ],
  });
  await env.commitAndReconcile('stage devapp');
  await env.publishSlug('devapp');

  // Top-level / keeps frame-ancestors 'none', while same-origin sub-page /drawio/index.html gets frame-ancestors 'self'.
  const rootPage = await env.get('https://devapp.nimi.xyz/');
  assert.equal(rootPage.status, 200);
  assert.ok(rootPage.headers.get('Content-Security-Policy')?.includes("frame-ancestors 'none'"));
  const subFrame = await env.get('https://devapp.nimi.xyz/drawio/index.html');
  assert.equal(subFrame.status, 200);
  assert.ok(subFrame.headers.get('Content-Security-Policy')?.includes("frame-ancestors 'self'"));

  // Delete D1 platform_shell_state: even with NIMI_SHELL_VERSION env bound, Worker fails closed with 503.
  await env.db.prepare('DELETE FROM platform_shell_state').run();
  const page = await env.get('https://devapp.nimi.xyz/');
  assert.equal(page.status, 503);
  assert.equal(page.headers.get('Cache-Control'), 'no-store');

  const asset = await env.get('https://devapp.nimi.xyz/__nimi/shell/dev-1.0.0/shell.js');
  assert.equal(asset.status, 404);

  // configure.mjs does not emit NIMI_SHELL_VERSION or retired NIMI_ISOLATED_WEB_APPS.
  const outFile = path.join(env.root, 'wrangler.json');
  const baseEnv = {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
    CLOUDFLARE_HOSTED_WEB_DATABASE_ID: '11111111-2222-3333-4444-555555555555',
    CLOUDFLARE_HOSTED_WEB_BUCKET: 'nimi-hosted-web-assets',
    NIMI_ISOLATED_WEB_APPS: 'test.alpha',
    NIMI_SHELL_VERSION: 'dev-1.0.0',
  };
  execFileSync(process.execPath, [path.join(here, 'configure.mjs'), outFile], { env: baseEnv, windowsHide: true });
  const generated = JSON.parse(await readFile(outFile, 'utf8'));
  assert.equal(Object.hasOwn(generated.vars, 'NIMI_SHELL_VERSION'), false);
  assert.equal(Object.hasOwn(generated.vars, 'NIMI_ISOLATED_WEB_APPS'), false);
});

test('missing shellVersion fails closed with HTTP 503 Service Unavailable (Cache-Control: no-store) on HTML while serving non-HTML assets', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', env.store);
  await env.stageProduct('noshell', '1.0.0', { displayName: 'No Shell App' });
  await env.commitAndReconcile('stage noshell');
  await env.publishSlug('noshell');

  // Remove platform_shell_state (and no NIMI_SHELL_VERSION env binding exists).
  await env.db.prepare('DELETE FROM platform_shell_state').run();

  for (const pathname of ['/', '/index.html', '/deep/route']) {
    const res = await env.get('https://noshell.nimi.xyz' + pathname, {
      headers: { Accept: 'text/html' },
    });
    assert.equal(res.status, 503, `HTML ${pathname} must fail closed with 503 when shellVersion is missing`);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    const body = await res.json();
    assert.equal(body.error, 'platform_shell_unavailable');
    assert.ok(typeof body.message === 'string' && body.message.length > 0);
  }

  const headRes = await env.get('https://noshell.nimi.xyz/', { method: 'HEAD' });
  assert.equal(headRes.status, 503);
  assert.equal(headRes.headers.get('Cache-Control'), 'no-store');
  assert.equal(await headRes.text(), '');

  // Non-HTML immutable release assets remain unaffected.
  const assetRes = await env.get('https://noshell.nimi.xyz/_releases/1.0.0/assets/app.js');
  assert.equal(assetRes.status, 200);
  assert.ok((await assetRes.text()).includes('noshell-1.0.0'));
});

test('publishPlatformShell enforces immutable versions: identical digests are idempotent without R2 overwrite, while digest or half-populated mismatch throws', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1a = await createShellBundleDir(env.root, '1.0.0-a', {
    shellSource: 'console.log("shell-v1");\n',
    preloadSource: 'window.__PRELOAD__="v1";\n',
  });
  const v1Same = await createShellBundleDir(env.root, '1.0.0-same', {
    shellSource: 'console.log("shell-v1");\n',
    preloadSource: 'window.__PRELOAD__="v1";\n',
  });
  const v1DifferentShell = await createShellBundleDir(env.root, '1.0.0-diff-shell', {
    shellSource: 'console.log("shell-v1-TAMPERED");\n',
    preloadSource: 'window.__PRELOAD__="v1";\n',
  });
  const v1DifferentPreload = await createShellBundleDir(env.root, '1.0.0-diff-preload', {
    shellSource: 'console.log("shell-v1");\n',
    preloadSource: 'window.__PRELOAD__="v1-TAMPERED";\n',
  });

  const putKeys = [];
  const trackingStore = {
    query: env.store.query,
    get: env.store.get,
    put: async (key, bytes) => {
      putKeys.push(key);
      return env.store.put(key, bytes);
    },
  };

  // First publish writes the immutable three-file release.
  const first = await publishPlatformShell(v1a.dir, '1.0.0', trackingStore);
  assert.equal(first.version, '1.0.0');
  assert.deepEqual(putKeys, ['platform-shell/1.0.0/shell.js', 'platform-shell/1.0.0/shell-preload.js', 'platform-shell/1.0.0/agent-center.js']);

  // Idempotent republish with identical bytes performs ZERO R2 overwrites.
  putKeys.length = 0;
  const second = await publishPlatformShell(v1Same.dir, '1.0.0', trackingStore);
  assert.equal(second.version, '1.0.0');
  assert.equal(second.shellDigest, first.shellDigest);
  assert.deepEqual(putKeys, [], 'identical immutable shell version must not overwrite R2');

  // Re-publishing same version with modified shell.js or shell-preload.js throws with zero writes.
  await assert.rejects(
    publishPlatformShell(v1DifferentShell.dir, '1.0.0', trackingStore),
    /Refusing to overwrite immutable platform shell version 1\.0\.0/,
  );
  await assert.rejects(
    publishPlatformShell(v1DifferentPreload.dir, '1.0.0', trackingStore),
    /Refusing to overwrite immutable platform shell version 1\.0\.0/,
  );
  assert.deepEqual(putKeys, []);

  // Half-populated R2 state (only shell.js present):
  // - identical bytes idempotently complete only the missing preload file;
  // - modified shell bytes are rejected with zero writes.
  await env.bucket.put('platform-shell/3.0.0/shell.js', v1a.shellCode);
  await assert.rejects(
    publishPlatformShell(v1DifferentShell.dir, '3.0.0', trackingStore),
    /Refusing to overwrite immutable platform shell version 3\.0\.0/,
  );
  assert.deepEqual(putKeys, []);
  const recovered = await publishPlatformShell(v1a.dir, '3.0.0', trackingStore);
  assert.equal(recovered.version, '3.0.0');
  assert.deepEqual(putKeys, ['platform-shell/3.0.0/shell-preload.js', 'platform-shell/3.0.0/agent-center.js']);

  // Concurrent first-publish conflict (412 preconditionFailed with different bytes) throws.
  const raceStore = {
    query: env.store.query,
    get: async (key) => (key === 'platform-shell/4.0.0/shell.js' && putKeys.includes('race-written')
      ? Buffer.from('console.log("other-winner");\n')
      : null),
    put: async (key, _bytes, opts) => {
      assert.equal(opts?.ifNoneMatch, '*');
      putKeys.push('race-written');
      return { preconditionFailed: true };
    },
  };
  await assert.rejects(
    publishPlatformShell(v1a.dir, '4.0.0', raceStore),
    /concurrent R2 digest mismatch/,
  );
});

test('normalizeReleaseShellBootstrap strictly validates aiSlots, remoteAccess routes, and single-track accessMode', async () => {
  const ctx = {
    product: { app_id: 'test.strict', slug: 'strict', display_name: 'Strict App' },
    web: { client_id: 'test.strict.web', source_revision: 1 },
    officialRealm: { webOrigin: 'https://nimi.ai', environmentId: 'production' },
  };

  const validBase = {
    appId: 'test.strict',
    slug: 'strict',
    clientId: 'test.strict.web',
    displayName: 'Strict App',
    accessMode: 'auth-required',
    surfaceTone: 'auto',
    aiSlots: [],
    remoteAccess: { mode: 'direct' },
  };

  // Valid canonical bootstrap passes and normalizes cleanly.
  const validJson = normalizeReleaseShellBootstrap(
    {
      shell_bootstrap: {
        ...validBase,
        aiSlots: [
          { slotId: 'chat', capabilityContract: 'text.generate', label: 'Primary Chat', allowedRoutes: ['local', 'cloud'] },
          { slotId: 'tts', capabilityContract: 'audio.synthesize', label: 'Local TTS', localOnly: true, allowedRoutes: ['local'] },
        ],
        remoteAccess: {
          mode: 'pc-app-tunnel',
          routes: [
            { path: '/api/workspaces', methods: ['GET', 'POST'], kind: 'http' },
            { path: '/api/workspace/:slug/stream', methods: ['POST'], websocket: true },
            { path: '/api/agent/:id', kind: 'websocket' },
            { path: '/api/previews/project..png', methods: ['GET'], kind: 'http' },
            { path: '/report/v1..v2', methods: ['GET'], kind: 'http' },
          ],
        },
      },
    },
    ctx,
  );
  const parsed = JSON.parse(validJson);
  assert.equal(parsed.accessMode, 'auth-required');
  assert.equal(parsed.aiSlots.length, 2);
  assert.equal(parsed.remoteAccess.routes.length, 5);
  assert.equal(Object.hasOwn(parsed, 'locales'), false);

  const withoutField = (field) => {
    const copy = { ...validBase };
    delete copy[field];
    return copy;
  };

  const invalidCases = [
    // Hard-cut `{}` and missing canonical fields (zero default synthesis!)
    [{}, /shell_bootstrap\.appId/],
    [withoutField('appId'), /shell_bootstrap\.appId/],
    [withoutField('slug'), /shell_bootstrap\.slug/],
    [withoutField('clientId'), /shell_bootstrap\.clientId/],
    [withoutField('displayName'), /shell_bootstrap\.displayName/],
    [withoutField('accessMode'), /shell_bootstrap\.accessMode/],
    [withoutField('surfaceTone'), /shell_bootstrap\.surfaceTone/],
    [withoutField('aiSlots'), /shell_bootstrap\.aiSlots/],
    [withoutField('remoteAccess'), /shell_bootstrap\.remoteAccess/],
    [{ ...validBase, remoteAccess: {} }, /shell_bootstrap\.remoteAccess\.mode/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel' } }, /shell_bootstrap\.remoteAccess\.routes/],
    // Legacy accessMode 'required' rejected
    [{ ...validBase, accessMode: 'required' }, /accessMode/],
    // aiSlots validation
    [{ ...validBase, aiSlots: [{ slotId: 'BadSlot', capabilityContract: 'text.generate', label: 'Chat' }] }, /aiSlots\[0\]\.slotId/],
    [{ ...validBase, aiSlots: [{ slotId: 'chat', capabilityContract: 'invalid', label: 'Chat' }] }, /aiSlots\[0\]\.capabilityContract/],
    [{ ...validBase, aiSlots: [{ slotId: 'chat', capabilityContract: 'text.generate', label: '' }] }, /aiSlots\[0\]\.label/],
    [{ ...validBase, aiSlots: [{ slotId: 'chat', capabilityContract: 'text.generate', label: '   ' }] }, /aiSlots\[0\]\.label/],
    [{ ...validBase, aiSlots: [{ slotId: 'chat', capabilityContracts: ['text.generate'] }] }, /unsupported field capabilityContracts/],
    [{ ...validBase, aiSlots: [{ slotId: 'chat', capabilityContract: 'text.generate', allowedRoutes: ['invalid'] }] }, /allowedRoutes/],
    [{ ...validBase, aiSlots: [{ slotId: 'chat', capabilityContract: 'text.generate', localOnly: true, allowedRoutes: ['cloud'] }] }, /localOnly conflicts/],
    [{ ...validBase, aiSlots: [{ slotId: 'dup', capabilityContract: 'text.generate' }, { slotId: 'dup', capabilityContract: 'text.embed' }] }, /aiSlots\[1\]\.slotId/],
    // remoteAccess validation: NO wildcards, exact/:param only, non-empty HTTP methods, no reserved prefixes
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/workspace/*', methods: ['GET'] }] } }, /routes\[0\]\.path/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/**', methods: ['GET'] }] } }, /routes\[0\]\.path/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/*', methods: ['GET'] }] } }, /routes\[0\]\.path/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/:/bad', methods: ['GET'] }] } }, /routes\[0\]\.path/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/../secret', methods: ['GET'] }] } }, /routes\[0\]\.path/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/./secret', methods: ['GET'] }] } }, /routes\[0\]\.path/],
    // Dead snake_case aliases are rejected (canonical camelCase single truth)
    [{ ...withoutField('appId'), app_id: 'test.strict' }, /shell_bootstrap\.appId/],
    [{ ...withoutField('clientId'), client_id: 'test.strict.web' }, /shell_bootstrap\.clientId/],
    [{ ...withoutField('displayName'), display_name: 'Strict App' }, /shell_bootstrap\.displayName/],
    [{ ...withoutField('accessMode'), access_mode: 'auth-required' }, /shell_bootstrap\.accessMode/],
    [{ ...withoutField('surfaceTone'), surface_tone: 'auto' }, /shell_bootstrap\.surfaceTone/],
    [{ ...withoutField('aiSlots'), ai_slots: [] }, /shell_bootstrap\.aiSlots/],
    [{ ...withoutField('remoteAccess'), remote_access: { mode: 'direct' } }, /shell_bootstrap\.remoteAccess/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/__nimi/shell', methods: ['GET'] }] } }, /shell_bootstrap\.remoteAccess\.routes\[0\]\.path/u],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/runtime-access/token', methods: ['POST'] }] } }, /shell_bootstrap\.remoteAccess\.routes\[0\]\.path/u],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/workspaces' }] } }, /non-empty methods/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/workspaces', methods: [] }] } }, /routes\[0\]\.methods/],
    [{ ...validBase, remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/agent/:id', kind: 'websocket', methods: ['GET'] }] } }, /not allowed for websocket/],
  ];

  for (const [shellBootstrap, pattern] of invalidCases) {
    assert.throws(
      () => normalizeReleaseShellBootstrap({ shell_bootstrap: shellBootstrap }, ctx),
      pattern,
      `Expected rejection for ${JSON.stringify(shellBootstrap)}`,
    );
  }

  // Missing, null, or non-object shell_bootstrap MUST fail closed (no pre-v1 fallback synthesis).
  for (const missingBundle of [{}, { shell_bootstrap: undefined }, { shell_bootstrap: null }, { shell_bootstrap: [] }, { shell_bootstrap: 'bad' }]) {
    assert.throws(
      () => normalizeReleaseShellBootstrap(missingBundle, ctx),
      /Missing or invalid hosted Web shell_bootstrap/,
      `Expected rejection for bundle ${JSON.stringify(missingBundle)}`,
    );
  }
});

test('headless HTML without <head> or <body> prepends shell bootstrap and shell-preload.js BEFORE the first app <script> in workerd', async (t) => {
  const headlessHtml = '<script type="module" src="/_releases/1.0.0/assets/app.js"></script><div id="root"></div>';

  // 1. Cloudflare Workers HTMLRewriter path (Miniflare)
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.5.0');
  await publishPlatformShell(v1.dir, '1.5.0', env.store);

  await env.stageProduct('headless', '1.0.0', {
    displayName: 'Headless App',
    files: [
      { name: 'index.html', bytes: headlessHtml },
      { name: '_releases/1.0.0/assets/app.js', bytes: 'console.log("app");' },
    ],
    shellBootstrap: {
      appId: 'test.headless',
      slug: 'headless',
      clientId: 'test.headless.web',
      displayName: 'Headless App',
      accessMode: 'auth-required',
      surfaceTone: 'auto',
      aiSlots: [],
      remoteAccess: {
        mode: 'pc-app-tunnel',
        routes: [{ path: '/api/items', methods: ['GET'] }],
      },
    },
  });
  await env.commitAndReconcile('stage headless html app');
  await env.publishSlug('headless');

  const mfRes = await env.get('https://headless.nimi.xyz/');
  assert.equal(mfRes.status, 200);
  const mfHtml = await mfRes.text();
  const mfBootstrapIdx = mfHtml.indexOf('<script type="application/json" id="nimi-shell-bootstrap">');
  const mfPreloadIdx = mfHtml.indexOf('<script src="/__nimi/shell/1.5.0/shell-preload.js"></script>');
  const mfShellIdx = mfHtml.indexOf('<script type="module" src="/__nimi/shell/1.5.0/shell.js"></script>');
  const mfAppScriptIdx = mfHtml.indexOf('<script type="module" src="/_releases/1.0.0/assets/app.js"></script>');
  assert.ok(mfBootstrapIdx !== -1 && mfPreloadIdx > mfBootstrapIdx && mfShellIdx > mfPreloadIdx, 'expected bootstrap -> preload -> shell order');
  assert.ok(mfShellIdx < mfAppScriptIdx, `HTMLRewriter must inject shell tags BEFORE app script:\n${mfHtml}`);


});

test('https://sandbox.nimi.xyz/frame serves isolated preview sandbox with strict CSP, zero DB/R2/cookies, and rejects other methods/paths/queries', async (t) => {
  const expectedCsp =
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' https: blob: data:; img-src https: data: blob:; font-src https: data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors https://*.nimi.xyz";

  // 1. Direct serveHostedWeb call proving ZERO D1 or R2 calls on sandbox origin.
  const forbiddenEnv = {
    DB: {
      prepare() {
        throw new Error('DB must never be touched by sandbox.nimi.xyz');
      },
    },
    ASSETS_BUCKET: {
      async get() {
        throw new Error('R2 get must never be touched by sandbox.nimi.xyz');
      },
      async head() {
        throw new Error('R2 head must never be touched by sandbox.nimi.xyz');
      },
    },
  };
  const frameRes = await serveHostedWeb(new Request('https://sandbox.nimi.xyz/frame'), forbiddenEnv, { waitUntil() {} });
  assert.equal(frameRes.status, 200);
  assert.equal(frameRes.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(frameRes.headers.get('Content-Security-Policy'), expectedCsp);
  assert.equal(frameRes.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');
  assert.equal(frameRes.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(frameRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(frameRes.headers.get('Strict-Transport-Security'), 'max-age=31536000');
  assert.equal(frameRes.headers.get('Set-Cookie'), null);
  const frameHtml = await frameRes.text();
  assert.ok(frameHtml.includes('<iframe id="stage" sandbox="allow-scripts" allow="fullscreen" allowfullscreen'));
  assert.ok(frameHtml.includes('nimi:sandbox-ready'));
  assert.ok(frameHtml.includes('nimi:sandbox-render'));
  assert.ok(frameHtml.includes('nimi:sandbox-rendered'));
  assert.ok(frameHtml.includes('event.source !== window.parent'));

  const headRes = await serveHostedWeb(
    new Request('https://sandbox.nimi.xyz/frame', { method: 'HEAD' }),
    forbiddenEnv,
    { waitUntil() {} },
  );
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('Content-Security-Policy'), expectedCsp);
  assert.equal(await headRes.text(), '');

  const otherPath = await serveHostedWeb(new Request('https://sandbox.nimi.xyz/other'), forbiddenEnv, { waitUntil() {} });
  assert.equal(otherPath.status, 404);
  assert.equal(otherPath.headers.get('Set-Cookie'), null);

  const queryPath = await serveHostedWeb(new Request('https://sandbox.nimi.xyz/frame?x=1'), forbiddenEnv, { waitUntil() {} });
  assert.equal(queryPath.status, 404);

  const postMethod = await serveHostedWeb(
    new Request('https://sandbox.nimi.xyz/frame', { method: 'POST' }),
    forbiddenEnv,
    { waitUntil() {} },
  );
  assert.equal(postMethod.status, 405);
  assert.equal(postMethod.headers.get('Allow'), 'GET, HEAD');

  // 2. End-to-end Miniflare verification alongside an active app origin.
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', env.store);
  await env.stageProduct('previewer', '1.0.0', { displayName: 'Previewer App' });
  await env.commitAndReconcile('stage previewer');
  await env.publishSlug('previewer');

  const mfSandbox = await env.get('https://sandbox.nimi.xyz/frame');
  assert.equal(mfSandbox.status, 200);
  assert.equal(mfSandbox.headers.get('Content-Security-Policy'), expectedCsp);
  assert.equal(mfSandbox.headers.get('Set-Cookie'), null);
  assert.ok((await mfSandbox.text()).includes('id="stage"'));

  const appRes = await env.get('https://previewer.nimi.xyz/');
  assert.equal(appRes.status, 200);
  assert.equal(
    appRes.headers.get('Content-Security-Policy'),
    "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  );
  const appBootstrap = JSON.parse(extractBootstrapScriptContent(await appRes.text()));
  assert.equal(appBootstrap.previewSandboxUrl, 'https://sandbox.nimi.xyz/frame');

  // Reserved slug `sandbox` is rejected by slug validation and policy reconciliation.
  assert.equal(isValidSlug('sandbox'), false);
});

test('normalizeReleaseShellBootstrap accepts mid-segment colons like /api/items:batchGet while rejecting malformed :param segments', () => {
  const baseArgs = {
    product: { app_id: 'test.rpc', slug: 'rpc', display_name: 'RPC App' },
    web: { client_id: 'test.rpc.web', source_revision: 1 },
    officialRealm: { webOrigin: 'https://nimi.ai', environmentId: 'production' },
  };
  const makeBundle = (routes) => ({
    shell_bootstrap: {
      appId: 'test.rpc',
      slug: 'rpc',
      clientId: 'test.rpc.web',
      displayName: 'RPC App',
      accessMode: 'auth-required',
      surfaceTone: 'auto',
      aiSlots: [],
      remoteAccess: { mode: 'pc-app-tunnel', routes },
    },
  });

  const accepted = JSON.parse(
    normalizeReleaseShellBootstrap(
      makeBundle([
        { path: '/api/items:batchGet', methods: ['POST'] },
        { path: '/api/v2/items/:id/state:sync', methods: ['POST'] },
      ]),
      baseArgs,
    ),
  );
  assert.deepEqual(accepted.remoteAccess.routes, [
    { path: '/api/items:batchGet', methods: ['POST'] },
    { path: '/api/v2/items/:id/state:sync', methods: ['POST'] },
  ]);

  for (const invalidPath of ['/api/:bad*param', '/api/:', '/api/:bad:param', '/api/:bad.param']) {
    assert.throws(
      () => normalizeReleaseShellBootstrap(makeBundle([{ path: invalidPath, methods: ['GET'] }]), baseArgs),
      /Invalid hosted Web shell_bootstrap\.remoteAccess\.routes\[0\]\.path/u,
      `expected rejection for ${invalidPath}`,
    );
  }
});

test('hosted Web only accepts bounded Chinese display copy within the 64 KiB release bootstrap', () => {
  const ctx = {
    product: { app_id: 'test.landing', slug: 'landing' },
    web: { client_id: 'test.landing.web', source_revision: 1 },
    officialRealm: { webOrigin: 'https://nimi.ai', environmentId: 'production' },
  };
  const normalize = (locales, aiSlots = []) => normalizeReleaseShellBootstrap({
    shell_bootstrap: {
      appId: 'test.landing', slug: 'landing', clientId: 'test.landing.web',
      displayName: 'Landing App', accessMode: 'auth-required', surfaceTone: 'auto',
      remoteAccess: { mode: 'direct' }, aiSlots, locales,
    },
  }, ctx);
  const zh = { displayName: '创作室' };
  assert.deepEqual(JSON.parse(normalize({ zh })).locales, { zh });
  for (const invalid of [
    null, [], {}, { en: zh, zh }, { 'zh-CN': zh }, { zh: {} }, { zh: null },
    { zh: { displayName: '字'.repeat(121) } },
    { zh: { ...zh, description: '字'.repeat(281) } },
    { zh: { ...zh, tagline: '字'.repeat(121) } },
    { zh: { ...zh, tagline: '首行\n第二行' } },
    { zh: { ...zh, highlights: Array(5).fill({ title: '亮点' }) } },
    { zh: { ...zh, highlights: [{ title: '亮点', iconUrl: '/app-icon.png' }] } },
    ...['appId', 'clientId', 'accessMode', 'remoteAccess', 'introductionUrl', 'sourceRevision', 'aiSlots']
      .map((key) => ({ zh: { ...zh, [key]: 'unexpected' } })),
  ]) {
    assert.throws(() => normalize(invalid), /Invalid hosted Web shell_bootstrap\.locales/u);
  }
  const aiSlots = [{
    slotId: 'chat', capabilityContract: 'text.generate',
    requiredFeatures: Array.from({ length: 272 }, (_, i) => String(i).padEnd(80, '字')),
  }];
  assert.ok(Buffer.byteLength(normalize(undefined, aiSlots)) < 64 * 1024);
  assert.throws(() => normalize({ zh: { ...zh, description: '字'.repeat(280) } }, aiSlots), /exceeds maximum size/u);
});

test('localized tagline and highlights flow safely through hosted-web publish and XSS-escaped HTML bootstrap injection', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', env.store);

  const xssTagline = 'Local studio </script><script>alert(1)</script>&\u2028\u2029';
  const highlights = [
    { title: 'Zero lock-in', description: 'Run on your own PC & cloud models' },
    { title: '</script>Safe', description: 'Escaped <b>text</b>' },
  ];
  const locales = { zh: {
    displayName: '创作室',
    description: '连接电脑工作区。',
    tagline: '开始创作 </script><script>alert(1)</script>&\u2028\u2029',
    highlights: [{ title: '本地优先', description: '数据保留在电脑上' }],
  } };
  await env.stageProduct('landing', '1.0.0', {
    displayName: 'Landing App',
    shellBootstrap: {
      appId: 'test.landing',
      slug: 'landing',
      clientId: 'test.landing.web',
      displayName: 'Landing App',
      tagline: xssTagline,
      description: 'Connect to your PC workspace.',
      highlights,
      locales,
      accessMode: 'auth-required',
      surfaceTone: 'auto',
      aiSlots: [],
      remoteAccess: {
        mode: 'pc-app-tunnel',
        routes: [{ path: '/api/health', methods: ['GET'] }],
      },
    },
  });
  await env.commitAndReconcile('stage landing app');
  await env.publishSlug('landing');

  const res = await env.get('https://landing.nimi.xyz/');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.equal(html.includes('</script><script>alert(1)</script>'), false);

  const rawJson = extractBootstrapScriptContent(html);
  assert.equal(/[<>&\u2028\u2029]/u.test(rawJson), false);
  const parsed = JSON.parse(rawJson);
  assert.equal(parsed.tagline, xssTagline);
  assert.deepEqual(parsed.highlights, highlights);
  assert.deepEqual(parsed.locales, locales);
  assert.equal(parsed.accessMode, 'auth-required');
  assert.equal(parsed.remoteAccess.mode, 'pc-app-tunnel');
});

test('publishProduct rejects non-boolean cross_origin_isolation in nimi-web-bundle.json fail closed', async (t) => {
  const env = await setupMiniflareHostedWeb(t);
  const v1 = await createShellBundleDir(env.root, '1.0.0');
  await publishPlatformShell(v1.dir, '1.0.0', env.store);

  await env.stageProduct('badcoi', '1.0.0', {
    displayName: 'Bad COI',
    crossOriginIsolation: 'true',
  });
  await env.commitAndReconcile('stage badcoi');
  await assert.rejects(env.publishSlug('badcoi'), /Invalid hosted Web cross_origin_isolation/u);
});
