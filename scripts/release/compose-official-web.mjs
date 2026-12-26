#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const FORBIDDEN_CREATIVE_PATH = /^(?:_worker\.js(?:\/|$)|_headers$|_routes\.json$|_redirects$|functions(?:\/|$)|account\.html$|account-assets(?:\/|$)|(?:login|register|account|api|\.well-known)(?:\.html$|\/|$)|.*\.map$|(?:^|.*\/)\.(?:env|git|nimi|DS_Store)(?:\/|$|\..*))/iu;

function walkFiles(rootDir) {
  const results = [];
  function visit(relDir) {
    const absDir = relDir ? path.join(rootDir, relDir) : rootDir;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const full = path.join(rootDir, rel);
      const lstat = fs.lstatSync(full);
      assert(!lstat.isSymbolicLink(), `Creative bundle must not contain symlinks: ${rel}`);
      if (lstat.isDirectory()) visit(rel);
      else if (lstat.isFile()) results.push(rel);
      else assert.fail(`Unexpected special file in Creative bundle: ${rel}`);
    }
  }
  visit('');
  return results;
}

export function inspectCreativeCandidateInput(inputDir) {
  const resolved = path.resolve(inputDir);
  assert(fs.existsSync(resolved) && fs.statSync(resolved).isDirectory(), `Missing Creative input directory: ${resolved}`);

  let candidateRoot = null;
  let creativeDistDir = resolved;
  if (fs.existsSync(path.join(resolved, 'manifest.json')) && fs.existsSync(path.join(resolved, 'dist', 'routes.json'))) {
    candidateRoot = resolved;
    creativeDistDir = path.join(resolved, 'dist');
  } else if (
    fs.existsSync(path.join(resolved, 'routes.json')) &&
    fs.existsSync(path.join(path.dirname(resolved), 'manifest.json'))
  ) {
    const parentManifest = JSON.parse(fs.readFileSync(path.join(path.dirname(resolved), 'manifest.json'), 'utf8'));
    if (parentManifest?.schema === 'nimi-web-public-candidate/v1') {
      candidateRoot = path.dirname(resolved);
    }
  }

  let candidateManifest = null;
  if (candidateRoot) {
    candidateManifest = JSON.parse(fs.readFileSync(path.join(candidateRoot, 'manifest.json'), 'utf8'));
    assert.equal(
      candidateManifest?.schema,
      'nimi-web-public-candidate/v1',
      `Unsupported Creative candidate manifest schema: ${String(candidateManifest?.schema)}`,
    );
    assert.equal(
      candidateManifest?.origins?.siteOrigin,
      'https://nimi.ai',
      `Creative candidate siteOrigin must be https://nimi.ai, got ${String(candidateManifest?.origins?.siteOrigin)}`,
    );
    assert.equal(
      candidateManifest?.origins?.accountOrigin,
      'https://nimi.ai',
      `Creative candidate accountOrigin must be https://nimi.ai, got ${String(candidateManifest?.origins?.accountOrigin)}`,
    );

    const shaSumsFile = path.join(candidateRoot, 'SHA256SUMS');
    if (fs.existsSync(shaSumsFile)) {
      const lines = fs.readFileSync(shaSumsFile, 'utf8').split(/\r?\n/u).filter(Boolean);
      const expectedDistDigests = new Map();
      for (const line of lines) {
        const match = /^([0-9a-f]{64})\s+\*?(.+)$/u.exec(line.trim());
        assert(match, `Malformed SHA256SUMS entry in Creative candidate: ${line}`);
        const [, digest, relPath] = match;
        if (relPath.startsWith('dist/')) {
          expectedDistDigests.set(relPath.slice('dist/'.length), digest);
        }
      }
      const actualDistFiles = walkFiles(creativeDistDir);
      assert.equal(
        actualDistFiles.length,
        expectedDistDigests.size,
        `Creative dist file count (${actualDistFiles.length}) does not match SHA256SUMS dist entries (${expectedDistDigests.size})`,
      );
      for (const rel of actualDistFiles) {
        const expected = expectedDistDigests.get(rel);
        assert(expected, `Creative dist file missing from SHA256SUMS: dist/${rel}`);
        const actual = sha256(fs.readFileSync(path.join(creativeDistDir, rel)));
        assert.equal(actual, expected, `Creative dist SHA-256 mismatch for dist/${rel}`);
      }
    }
  }

  return { creativeDistDir, candidateRoot, candidateManifest };
}

export function validateCreativePublicDist(creativeDistDir) {
  assert(fs.existsSync(creativeDistDir) && fs.statSync(creativeDistDir).isDirectory(), `Missing Creative dist directory: ${creativeDistDir}`);
  const routesFile = path.join(creativeDistDir, 'routes.json');
  assert(fs.existsSync(routesFile), 'Creative dist is missing routes.json');
  const routesRaw = fs.readFileSync(routesFile);
  const routes = JSON.parse(routesRaw.toString('utf8'));
  assert(Array.isArray(routes) && routes.length > 0, 'Creative routes.json must be a non-empty array');
  for (const route of routes) {
    assert(typeof route === 'string' && /^\/(?:[a-z0-9_-]+\/)*$/iu.test(route), `Invalid Creative canonical route: ${String(route)}`);
    assert(!/^\/(?:login|register|account|api|\.well-known)\//iu.test(route), `Creative route encroaches on trusted service boundary: ${route}`);
    const pageHtml = path.join(creativeDistDir, route.slice(1), 'index.html');
    assert(fs.existsSync(pageHtml) && fs.statSync(pageHtml).isFile(), `Creative route ${route} missing ${route}index.html`);
  }
  assert(routes.includes('/zh/') && routes.includes('/en/'), 'Creative routes.json must include /zh/ and /en/ homepages');

  const files = walkFiles(creativeDistDir);
  for (const rel of files) {
    assert(!FORBIDDEN_CREATIVE_PATH.test(rel), `Forbidden or trusted-boundary file in Creative public dist: ${rel}`);
  }
  for (const language of ['zh', 'en']) {
    const template = '_storefront/' + language + '.tpl';
    assert(files.includes(template), 'Missing Creative storefront template: ' + template);
    const markup = fs.readFileSync(path.join(creativeDistDir, template), 'utf8');
    for (const slot of ['name', 'summary', 'cover', 'icon', 'desktop', 'web', 'versions', 'introduction', 'included', 'bundle', 'age', 'declaration', 'profiles']) {
      assert(markup.includes('data-store="' + slot + '"'), 'Missing storefront slot ' + slot + ' in ' + template);
    }
    assert(markup.includes('<script type="application/json" id="store-product"></script>'),
      'Missing storefront product JSON slot in ' + template);
    assert(markup.includes('rel="canonical"') && markup.includes('property="og:title"') &&
      markup.includes('property="og:url"') && markup.includes('<title>'), 'Missing storefront metadata in ' + template);
  }
  return {
    routes: [...new Set(routes)].sort(),
    routesSha256: sha256(routesRaw),
    files,
  };
}

export function buildComposedHeaders() {
  return [
    '# Composed Cloudflare Pages headers for nimi.ai (Creative Public Web + Nimi Account Web).',
    '# Page-level frame-ancestors / X-Frame-Options (including /window.html SAMEORIGIN) are enforced by _worker.js.',
    '/*',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: no-referrer',
    '  Strict-Transport-Security: max-age=31536000',
    '',
    '/account-assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '',
    '/experience-assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '',
    'https://:project.pages.dev/*',
    '  X-Robots-Tag: noindex',
    '',
    'https://:version.:project.pages.dev/*',
    '  X-Robots-Tag: noindex',
    '',
  ].join('\n');
}

export function buildComposedRoutesJson() {
  return JSON.stringify(
    {
      version: 1,
      include: ['/*'],
      // Keep /exhibits/* routed through _worker.js so fixed-name entries (/exhibits/everyday.js, /exhibits/readers.js)
      // revalidate (max-age=0, must-revalidate) while fingerprinted chunks remain immutable.
      exclude: ['/account-assets/*', '/experience-assets/*'],
    },
    null,
    2,
  ) + '\n';
}

export function composeOfficialWeb({
  creativeDistDir,
  accountDistDir = path.join(repoRoot, 'apps/web/dist-account'),
  workerSourceFile = path.join(repoRoot, 'apps/web/public/_worker.js'),
  webPublicDir = path.join(repoRoot, 'apps/web/public'),
  outDir,
  withdrawn = [],
  provenance = {},
  stripSourcemaps = true,
}) {
  const inspected = inspectCreativeCandidateInput(creativeDistDir);
  creativeDistDir = inspected.creativeDistDir;
  const creative = validateCreativePublicDist(creativeDistDir);
  assert(fs.existsSync(path.join(accountDistDir, 'account.html')), `Missing Account Web build at ${accountDistDir}/account.html`);
  assert(fs.existsSync(path.join(accountDistDir, 'account-assets')), `Missing Account Web assets at ${accountDistDir}/account-assets`);

  for (const w of withdrawn) {
    assert(typeof w === 'string' && w.startsWith('/'), `Invalid withdrawn path: ${String(w)}`);
    assert(!/^\/(?:login|register|account|api|\.well-known)(?:\/|$)/iu.test(w), `Cannot withdraw trusted service route: ${w}`);
  }

  const parentDir = path.dirname(path.resolve(outDir));
  fs.mkdirSync(parentDir, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(parentDir, '.compose-web-'));

  try {
    // 1. Copy validated Creative Public Web static files (never overwriting trusted files)
    for (const rel of creative.files) {
      const dest = path.join(stageDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(creativeDistDir, rel), dest);
    }

    // 2. Copy Nimi Account Web entry and fingerprinted /account-assets/*
    fs.copyFileSync(path.join(accountDistDir, 'account.html'), path.join(stageDir, 'account.html'));
    const accountAssetsSrc = path.join(accountDistDir, 'account-assets');
    for (const rel of walkFiles(accountAssetsSrc)) {
      if (stripSourcemaps && rel.endsWith('.map')) continue;
      const dest = path.join(stageDir, 'account-assets', rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(accountAssetsSrc, rel), dest);
    }

    // 3. Ensure shared brand icons needed by Account Web exist at root without overwriting Creative's own assets
    for (const icon of ['logo.svg', 'favicon.svg', 'favicon-32x32.png', 'favicon.ico']) {
      const dest = path.join(stageDir, icon);
      const src = path.join(webPublicDir, icon);
      if (!fs.existsSync(dest) && fs.existsSync(src)) {
        fs.copyFileSync(src, dest);
      }
    }

    const { composedAt, ...deterministicProvenanceInput } = provenance || {};
    const effectiveProvenance = {
      ...(inspected.candidateManifest
        ? {
            creativeVersion: inspected.candidateManifest.tag || null,
            creativeSourceRevision: inspected.candidateManifest.creativeSource?.gitCommit || null,
            creativeCandidateTreeSha256: inspected.candidateManifest.summary?.treeSha256 || null,
            creativeStorefrontRevision:
              inspected.candidateManifest.engineeringBasis?.publicStorefrontRevision || null,
            creativeManuscriptsRevision: inspected.candidateManifest.manuscripts?.revision ?? null,
            factsHandoffSnapshotId: inspected.candidateManifest.engineeringBasis?.handoffSnapshotId || null,
          }
        : {}),
      ...Object.fromEntries(
        Object.entries(deterministicProvenanceInput).filter(([, v]) => v !== null && v !== undefined),
      ),
    };

    // 4. Inject static PORTAL_CONFIG into single-file _worker.js (Cloudflare Pages --no-bundle compatible)
    const workerTemplate = fs.readFileSync(workerSourceFile, 'utf8');
    const slotMarker = 'const PORTAL_CONFIG = null; // __NIMI_PORTAL_CONFIG_SLOT__';
    assert(workerTemplate.includes(slotMarker), 'Missing __NIMI_PORTAL_CONFIG_SLOT__ in _worker.js');
    const portalConfig = {
      mode: 'composed',
      routes: creative.routes,
      withdrawn: [...new Set(withdrawn)].sort(),
      provenance: effectiveProvenance,
    };
    const composedWorker = workerTemplate.replace(
      slotMarker,
      `const PORTAL_CONFIG = Object.freeze(${JSON.stringify(portalConfig)});`,
    );
    fs.writeFileSync(path.join(stageDir, '_worker.js'), composedWorker, 'utf8');
    fs.writeFileSync(path.join(stageDir, '_headers'), buildComposedHeaders(), 'utf8');
    fs.writeFileSync(path.join(stageDir, '_routes.json'), buildComposedRoutesJson(), 'utf8');

    // 5. Compute deterministic tree digest across all deployed files
    const deployedFiles = walkFiles(stageDir);
    const treeHash = createHash('sha256');
    for (const rel of deployedFiles) {
      treeHash.update(`${rel}:${sha256(fs.readFileSync(path.join(stageDir, rel)))}\n`);
    }
    const composedTreeSha256 = treeHash.digest('hex');

    const finalOut = path.resolve(outDir);
    fs.rmSync(finalOut, { recursive: true, force: true });
    fs.renameSync(stageDir, finalOut);

    return {
      outDir: finalOut,
      composedAt: composedAt || new Date().toISOString(),
      routeCount: creative.routes.length,
      routesSha256: creative.routesSha256,
      creativeFileCount: creative.files.length,
      creativeCandidateTreeSha256: inspected.candidateManifest?.summary?.treeSha256 || null,
      deployedFileCount: deployedFiles.length,
      composedTreeSha256,
      provenance: effectiveProvenance,
    };
  } catch (error) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw error;
  }
}

async function resolveCreativeDistFromArchive(archiveSource, expectedSha256, tempRoot) {
  let archivePath = archiveSource;
  if (/^https:\/\//iu.test(archiveSource)) {
    assert(
      !/\/releases\/latest(?:\/|$)/iu.test(archiveSource),
      `Creative archive URL must be an immutable versioned release asset URL, never latest: ${archiveSource}`,
    );
    archivePath = path.join(tempRoot, 'creative-public-web.tar.gz');
    try {
      execFileSync(
        'curl',
        ['-fSL', '--retry', '3', '--retry-delay', '2', '--connect-timeout', '30', '--max-time', '300', '-o', archivePath, archiveSource],
        { stdio: 'inherit' },
      );
    } catch (curlError) {
      if (curlError?.code !== 'ENOENT') {
        throw new Error(`Failed to download Creative archive ${archiveSource}: ${curlError.message}`, { cause: curlError });
      }
      const res = await fetch(archiveSource, { redirect: 'follow', signal: AbortSignal.timeout(300_000) });
      assert(res.ok, `Failed to download Creative archive ${archiveSource}: HTTP ${res.status}`);
      fs.writeFileSync(archivePath, Buffer.from(await res.arrayBuffer()));
    }
  } else {
    archivePath = path.resolve(archiveSource);
  }
  const actualSha = sha256(fs.readFileSync(archivePath));
  if (expectedSha256) {
    assert.equal(actualSha, expectedSha256, `Creative archive SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha}`);
  }
  const unpackDir = path.join(tempRoot, 'unpacked');
  fs.mkdirSync(unpackDir, { recursive: true });
  execFileSync('tar', ['-xzf', archivePath, '-C', unpackDir], { stdio: 'inherit' });

  // Support archives containing dist/ directly at root, or <wrapper>/web/dist, or <wrapper>/dist
  const candidates = [
    unpackDir,
    path.join(unpackDir, 'dist'),
    path.join(unpackDir, 'web/dist'),
  ];
  for (const entry of fs.readdirSync(unpackDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      candidates.push(path.join(unpackDir, entry.name));
      candidates.push(path.join(unpackDir, entry.name, 'dist'));
      candidates.push(path.join(unpackDir, entry.name, 'web/dist'));
    }
  }
  const found = candidates.find((dir) => fs.existsSync(path.join(dir, 'routes.json')));
  assert(found, 'Unpacked Creative archive does not contain a dist directory with routes.json');
  return { creativeDistDir: found, archiveSha256: actualSha };
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: {
      lock: { type: 'string', default: path.join(repoRoot, 'config/creative-public-web.json') },
      'creative-dist': { type: 'string' },
      'creative-archive': { type: 'string' },
      'creative-sha256': { type: 'string' },
      'account-dist': { type: 'string', default: path.join(repoRoot, 'apps/web/dist-account') },
      out: { type: 'string', default: path.join(repoRoot, 'apps/web/dist-integrated') },
      'provenance-out': { type: 'string' },
      'bundle-meta-dir': { type: 'string' },
      'portal-tag': { type: 'string' },
      'keep-sourcemaps': { type: 'boolean', default: false },
    },
  });

  const lock = JSON.parse(fs.readFileSync(path.resolve(values.lock), 'utf8'));
  const mainSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nimi-creative-web-'));

  try {
    let creativeDistDir = values['creative-dist'] ? path.resolve(values['creative-dist']) : null;
    let archiveSha256 = values['creative-sha256'] || lock.creative?.archiveSha256 || null;
    const archiveSource = values['creative-archive'] || lock.creative?.archiveUrl || null;

    if (!creativeDistDir) {
      assert(
        archiveSource,
        'No Creative Public Web input specified (--creative-dist, --creative-archive, or config/creative-public-web.json creative.archiveUrl)',
      );
      if (lock.mode === 'composed' && !values['creative-archive']) {
        assert(archiveSha256, 'config/creative-public-web.json in composed mode requires creative.archiveSha256');
      }
      const unpacked = await resolveCreativeDistFromArchive(archiveSource, archiveSha256, tempRoot);
      creativeDistDir = unpacked.creativeDistDir;
      archiveSha256 = unpacked.archiveSha256;
    }

    const provenance = {
      composedAt: new Date().toISOString(),
      portalTag: values['portal-tag'] || undefined,
      mainSourceRevision: mainSha,
      creativeVersion: lock.creative?.tag || lock.creative?.version || undefined,
      creativeSourceRevision: lock.creative?.sourceRevision || undefined,
      creativeHandoffId: lock.creative?.handoffId || undefined,
      creativeArchiveSha256: archiveSha256 || undefined,
      factsHandoffSnapshotId: lock.factsHandoff?.snapshotId || undefined,
      factsHandoffInventorySha256: lock.factsHandoff?.inventorySha256 || undefined,
    };

    const result = composeOfficialWeb({
      creativeDistDir,
      accountDistDir: path.resolve(values['account-dist']),
      outDir: path.resolve(values.out),
      withdrawn: Array.isArray(lock.withdrawn) ? lock.withdrawn : [],
      provenance,
      stripSourcemaps: !values['keep-sourcemaps'],
    });

    if (lock.mode === 'composed' && !values['creative-dist'] && !values['creative-archive']) {
      if (lock.creative?.routesSha256) {
        assert.equal(result.routesSha256, lock.creative.routesSha256, 'Creative routes.json SHA-256 drifted from pinned lock');
      }
      if (lock.creative?.candidateTreeSha256 && result.creativeCandidateTreeSha256) {
        assert.equal(
          result.creativeCandidateTreeSha256,
          lock.creative.candidateTreeSha256,
          'Creative candidate treeSha256 drifted from pinned lock',
        );
      }
      if (Number.isInteger(lock.creative?.fileCount)) {
        assert.equal(result.creativeFileCount, lock.creative.fileCount, 'Creative public fileCount drifted from pinned lock');
      }
    }

    const provenanceRecord = { ...result };
    if (values['provenance-out']) {
      fs.mkdirSync(path.dirname(path.resolve(values['provenance-out'])), { recursive: true });
      fs.writeFileSync(path.resolve(values['provenance-out']), JSON.stringify(provenanceRecord, null, 2) + '\n');
    }
    if (values['bundle-meta-dir']) {
      const metaDir = path.resolve(values['bundle-meta-dir']);
      fs.mkdirSync(metaDir, { recursive: true });
      const sums = walkFiles(result.outDir).map(
        (rel) => `${sha256(fs.readFileSync(path.join(result.outDir, rel)))}  ${rel}`,
      );
      fs.writeFileSync(path.join(metaDir, 'SHA256SUMS'), sums.join('\n') + '\n', 'utf8');
      fs.writeFileSync(path.join(metaDir, 'manifest.json'), JSON.stringify(provenanceRecord, null, 2) + '\n', 'utf8');
    }
    console.log(JSON.stringify(provenanceRecord, null, 2));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
