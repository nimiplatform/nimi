import { parseArgs } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  collectApps,
  collectAppsOffline,
  collectHome,
  collectHomeOffline,
  collectTools,
  collectToolsOffline,
  modelCatalog,
} from './lib/handoff-facts.mjs';
import {
  collectDeveloperExamples,
  collectEngineeringDocsBasis,
  collectManuscripts,
  digest,
  git,
  load,
  run,
  write,
} from './lib/handoff-docs.mjs';
import { collectWorkspaceDeveloperContracts, inventory, knownProjects, starter } from './lib/handoff-build.mjs';
import { appIndex, changes, guard, handoff, publish } from './lib/handoff-publish.mjs';

const ALL_DOMAINS = ['manuscripts', 'product', 'developer', 'ecosystem'];

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    out: { type: 'string' },
    base: { type: 'string' },
    installers: { type: 'string' },
    observations: { type: 'string' },
    domains: { type: 'string' },
    offline: { type: 'boolean', default: false },
    'skip-starter': { type: 'boolean', default: false },
  },
});

const repoRoot = path.resolve('.');
const output = path.resolve(values.out || '.nimi/local/handoffs/web-docs-v1');
const relOut = path.relative(repoRoot, output).replaceAll('\\', '/');
assert(
  relOut.startsWith('.nimi/local/handoffs/') || relOut.startsWith('..') || path.isAbsolute(values.out || ''),
  'Output directory must be inside .nimi/local/handoffs/ or an external directory',
);
assert(
  relOut !== '' && (!relOut.startsWith('.') || relOut.startsWith('.nimi/local/handoffs/') || relOut.startsWith('..')),
  'Refusing to write handoff output into tracked repository root',
);

const selectedDomains = values.domains
  ? [...new Set(values.domains.split(',').map((d) => d.trim()).filter(Boolean))]
  : [...ALL_DOMAINS];
for (const d of selectedDomains) {
  assert(ALL_DOMAINS.includes(d), `Unknown handoff domain "${d}". Expected subset of: ${ALL_DOMAINS.join(', ')}`);
}
const hasDomain = (d) => selectedDomains.includes(d);

const revision = git('rev-parse', 'HEAD');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nimi-handoff-v2-'));
const stage = path.join(work, 'snapshot');
const kit = 'scripts/release/handoff/';
const startedAt = new Date().toISOString();

async function build() {
  const existingLatestFile = path.join(output, 'latest.json');
  const existingLatest = fs.existsSync(existingLatestFile) ? load(existingLatestFile) : null;
  const baseFile = values.base ? path.resolve(values.base) : existingLatestFile;
  if (values.base) {
    assert(fs.existsSync(baseFile), `Base handoff pointer not found: ${baseFile}`);
  }
  const previous = fs.existsSync(baseFile) ? load(baseFile) : null;
  const warnings = [];
  if (values.offline) {
    warnings.push('NOT-VERIFIED · offline mode selected; remote feeds, npm registry, and live directory not queried');
  }

  let home = null;
  let tools = null;
  let apps = null;

  const tasks = [];
  if (hasDomain('product')) {
    tasks.push((values.offline ? Promise.resolve(collectHomeOffline()) : collectHome()).then((res) => { home = res; }));
  }
  if (hasDomain('developer')) {
    tasks.push((values.offline ? Promise.resolve(collectToolsOffline()) : collectTools()).then((res) => { tools = res; }));
  }
  if (hasDomain('ecosystem')) {
    tasks.push((values.offline ? Promise.resolve(collectAppsOffline()) : collectApps()).then((res) => { apps = res; }));
  }

  if (tasks.length) {
    console.log(`Collecting selected domains (${selectedDomains.join(', ')}) [${values.offline ? 'offline' : 'live'}]...`);
    await Promise.all(tasks);
  }

  const target = home?.targetVersion ?? load('apps/desktop/package.json').version;
  const policyChannel = home?.policyChannel ?? 'beta';
  let currentRelease = null;
  if (home) {
    const selected = home.feeds.filter((f) => f.channel === home.policyChannel);
    currentRelease = selected.find((f) => f.release)?.release ?? null;
    const tag = 'nimi/v' + target;
    if (home.complete && git('tag', '--list', tag) === tag) {
      assert.equal(git('rev-parse', tag + '^{}'), currentRelease.sourceRevision, 'Local product tag conflicts with signed source');
    }
    const releaseNotes = fs.readFileSync('scripts/release/PRODUCT-RELEASE-NOTES.md', 'utf8');
    assert(releaseNotes.includes(target), 'Review release notes for target version');
    const verified = inventory(work, values.installers, home);
    if (verified.status !== 'VERIFIED') {
      warnings.push('PENDING · full installer bytes and bundled Apps not checked locally');
    }
    home.inventory = verified;
    if (!home.complete && !values.offline) {
      warnings.push('BLOCKED · update cohort incomplete or different from source target');
    }
    if (home.siteDrift) {
      warnings.push('PENDING · engineering config/published-installers.json differs from signed feeds');
    }
  }

  const versions = {};
  let publicVersions = false;
  if (tools) {
    for (const item of tools.items.filter((i) => !i.name.includes('protected-local'))) {
      versions[item.name.split('/')[1]] = item.target;
    }
    versions.peer =
      tools.items.find((i) => i.name.endsWith('sdk-adapter-vercel-ai'))?.released?.peerDependencies?.[
        '@nimiplatform/sdk'
      ] ||
      load('sdks/typescript/adapters/vercel-ai/package.json').peerDependencies?.['@nimiplatform/sdk'] ||
      null;
    versions.home = home?.complete ? target : target;
    publicVersions = !values.offline && tools.items.every((t) => t.status === 'VERIFIED');
    if (!values.offline && !publicVersions) {
      warnings.push('BLOCKED · one or more target npm packages unavailable or deprecated');
    }
    for (const t of tools.items.filter((i) => i.drift)) {
      warnings.push('PENDING · npm latest drift ' + t.name);
    }
  }

  const observed = values.observations ? load(path.join(values.observations, 'observations.json')) : null;
  const index = apps ? appIndex(apps, observed) : [];
  const reviewed = Boolean(home?.complete && currentRelease && observed?.productRevision === currentRelease.sourceRevision);
  if (hasDomain('product') && !reviewed) {
    warnings.push('NOT-VERIFIED · refresh product and installer acceptance for this revision');
  }
  for (const a of index.filter((item) => item.web && item.journey !== 'VERIFIED')) {
    warnings.push(a.journey + ' · ' + a.slug + ' Web entry');
  }

  for (const f of fs.readdirSync(kit).filter((name) => name.endsWith('.md'))) {
    write(stage, f, fs.readFileSync(path.join(kit, f)));
  }
  write(stage, 'verify.mjs', fs.readFileSync(path.join(kit, 'verify.mjs')));
  write(stage, 'config/product-update-contract.mjs', fs.readFileSync('config/product-update-contract.mjs'));
  write(stage, 'config/product-update-policy.mjs', fs.readFileSync('config/product-update-policy.mjs'));

  const generatedAt = new Date().toISOString();
  const domainManifests = {};

  // 1. Manuscripts Domain
  let manuscriptsManifest = null;
  if (hasDomain('manuscripts')) {
    manuscriptsManifest = collectManuscripts(stage, revision, generatedAt);
    domainManifests.manuscripts = {
      manifest: 'manuscripts/manifest.json',
      domainDigest: manuscriptsManifest.domainDigest,
      workingTreeModified: manuscriptsManifest.workingTreeModified,
    };
  }

  // 2. Product Domain
  if (hasDomain('product') && home) {
    const navigation = Object.fromEntries(
      ['zh', 'en'].map((lang) => [lang, load(`apps/desktop/src/shell/renderer/locales/${lang}/01-Navigation.json`)]),
    );
    const integrationBoundary = load(path.join(kit, 'website.json'));
    const releaseNotesBytes = fs.readFileSync('scripts/release/PRODUCT-RELEASE-NOTES.md');
    write(stage, 'product/home.json', home);
    write(stage, 'product/navigation.json', navigation);
    write(stage, 'product/integration-boundary.json', integrationBoundary);
    write(stage, 'product/release-notes.md', releaseNotesBytes);
    // Compatibility facts/* mirror for existing Creative receive.mjs consumers
    write(stage, 'facts/home.json', home);
    write(stage, 'facts/navigation.json', navigation);
    write(stage, 'facts/website.json', integrationBoundary);

    const productDigest = digest(
      JSON.stringify({
        home: digest(fs.readFileSync(path.join(stage, 'product/home.json'))),
        navigation: digest(fs.readFileSync(path.join(stage, 'product/navigation.json'))),
        integrationBoundary: digest(fs.readFileSync(path.join(stage, 'product/integration-boundary.json'))),
        releaseNotes: digest(releaseNotesBytes),
      }),
    );
    const productManifest = {
      schema: 2,
      domain: 'product',
      domainDigest: productDigest,
      sourceRevision: revision,
      productRevision: currentRelease?.sourceRevision || null,
      targetVersion: target,
      policyChannel,
      complete: home.complete,
      installerInventoryStatus: home.inventory?.status || 'PENDING',
      offline: Boolean(values.offline),
      generatedAt,
    };
    write(stage, 'product/manifest.json', productManifest);
    domainManifests.product = {
      manifest: 'product/manifest.json',
      domainDigest: productDigest,
      complete: home.complete,
    };
  }

  // 3. Developer Domain
  let docsBasis = null;
  if (hasDomain('developer') && tools) {
    const models = modelCatalog();
    docsBasis = collectEngineeringDocsBasis(stage, revision, previous?.sourceRevision || null);
    const examplesManifest = collectDeveloperExamples(stage);
    const workspaceContracts = await collectWorkspaceDeveloperContracts(stage);
    let starterTested = null;
    if (publicVersions && !values['skip-starter']) {
      console.log('Testing scaffold with published npm dependencies...');
      starterTested = await starter(work, stage, versions);
      write(stage, 'developer/starter.json', starterTested);
      tools.tested = starterTested;
    }
    write(stage, 'developer/toolchain.json', tools);
    write(stage, 'developer/models.json', models);
    write(stage, 'developer/versions.json', versions);
    // Compatibility facts/* mirror
    write(stage, 'facts/toolchain.json', tools);
    write(stage, 'facts/models.json', models);

    const developerDigest = digest(
      JSON.stringify({
        toolchain: digest(fs.readFileSync(path.join(stage, 'developer/toolchain.json'))),
        models: digest(fs.readFileSync(path.join(stage, 'developer/models.json'))),
        docsBasis: digest(fs.readFileSync(path.join(stage, 'developer/docs-basis.json'))),
        examples: digest(fs.readFileSync(path.join(stage, 'developer/examples-manifest.json'))),
        manifestV2: digest(fs.readFileSync(path.join(stage, 'developer/manifest-v2.json'))),
      }),
    );
    const developerManifest = {
      schema: 2,
      domain: 'developer',
      domainDigest: developerDigest,
      sourceRevision: revision,
      engines: tools.engines,
      packageManager: tools.packageManager,
      packages: versions,
      publicVersionsVerified: publicVersions,
      starterVerified: Boolean(starterTested),
      skillFileCount: workspaceContracts.skillFiles,
      exampleFileCount: examplesManifest.count,
      docsBasisSummary: docsBasis.summary,
      offline: Boolean(values.offline),
      generatedAt,
    };
    write(stage, 'developer/manifest.json', developerManifest);
    domainManifests.developer = {
      manifest: 'developer/manifest.json',
      domainDigest: developerDigest,
      publicVersionsVerified: publicVersions,
    };
  }

  // 4. Ecosystem Domain
  if (hasDomain('ecosystem') && apps) {
    const otherProjects = knownProjects(apps.products).filter((p) => !p.directoryMatch);
    write(stage, 'ecosystem/apps.json', apps);
    write(stage, 'ecosystem/app-index.json', index);
    write(stage, 'ecosystem/other-projects.json', otherProjects);
    // Compatibility facts/* mirror
    write(stage, 'facts/apps.json', apps);
    write(stage, 'facts/app-index.json', index);
    write(stage, 'facts/other-projects.json', otherProjects);
    if (reviewed && values.observations && index.some((p) => p.slug === 'deer-flow' && p.observed?.outcome === 'public-sample-login')) {
      for (const f of ['deer-login.png', 'deer-sample.png']) {
        const obsImg = path.join(values.observations, f);
        if (fs.existsSync(obsImg)) write(stage, 'review/' + f, fs.readFileSync(obsImg));
      }
    }
    const ecosystemDigest = digest(
      JSON.stringify({
        apps: digest(fs.readFileSync(path.join(stage, 'ecosystem/apps.json'))),
        appIndex: digest(fs.readFileSync(path.join(stage, 'ecosystem/app-index.json'))),
        otherProjects: digest(fs.readFileSync(path.join(stage, 'ecosystem/other-projects.json'))),
      }),
    );
    const ecosystemManifest = {
      schema: 2,
      domain: 'ecosystem',
      domainDigest: ecosystemDigest,
      storefrontRevision: apps.home?.revision || null,
      productCount: index.length,
      desktopCount: index.filter((p) => Object.keys(p.desktop || {}).length > 0).length,
      webCount: index.filter((p) => Boolean(p.web)).length,
      tunnelCount: index.filter((p) => p.mode === 'pc-app-tunnel').length,
      offline: Boolean(values.offline),
      generatedAt,
    };
    write(stage, 'ecosystem/manifest.json', ecosystemManifest);
    domainManifests.ecosystem = {
      manifest: 'ecosystem/manifest.json',
      domainDigest: ecosystemDigest,
      storefrontRevision: apps.home?.revision || null,
    };
  }

  const id = `${target}-${generatedAt.replace(/[:.]/gu, '-')}-${revision.slice(0, 9)}`;
  assert.equal(git('rev-parse', 'HEAD'), revision, 'HEAD commit changed during export');
  const exporterFiles = [
    'scripts/export-release-handoff.mjs',
    'scripts/lib/docs-source.mjs',
    'config/docs-engineering-basis.json',
    ...['build', 'docs', 'facts', 'publish'].map((f) => `scripts/lib/handoff-${f}.mjs`),
    ...fs.readdirSync(kit).sort().map((f) => path.join(kit, f).replaceAll('\\', '/')),
  ];
  const exporter = Object.fromEntries(exporterFiles.map((f) => [f, digest(fs.readFileSync(f))]));

  const inheritedDomains = Object.fromEntries(
    ALL_DOMAINS.filter((d) => !hasDomain(d) && previous?.domains?.[d]).map((d) => [
      d,
      {
        ...previous.domains[d],
        inheritedFromSnapshotId: previous.id,
      },
    ]),
  );

  const status = {
    schema: 2,
    id,
    startedAt,
    generatedAt,
    offline: Boolean(values.offline),
    selectedDomains,
    baseSnapshot: previous
      ? {
          id: previous.id,
          sourceRevision: previous.sourceRevision || null,
          inventorySha256: previous.inventorySha256 || null,
          selectedDomains: previous.selectedDomains || ALL_DOMAINS,
        }
      : null,
    sourceRevision: revision,
    productRevision: currentRelease?.sourceRevision || (!hasDomain('product') ? previous?.productRevision || null : null),
    reviewed,
    version: target,
    channel: policyChannel,
    publicVersions: hasDomain('developer') ? publicVersions : Boolean(previous?.publicVersions),
    storefrontRevision: apps?.home?.revision || (!hasDomain('ecosystem') ? previous?.storefrontRevision || null : null),
    domains: domainManifests,
    inheritedDomains,
    exporter,
    warnings,
  };

  const factsDir = path.join(stage, 'facts');
  const factsHashes = fs.existsSync(factsDir)
    ? Object.fromEntries(
        fs.readdirSync(factsDir).sort().map((f) => [f, digest(fs.readFileSync(path.join(factsDir, f)))]),
      )
    : {};
  const manuscriptsHashes = manuscriptsManifest
    ? Object.fromEntries(Object.entries(manuscriptsManifest.files).map(([k, v]) => [k, v.sha256]))
    : !hasDomain('manuscripts') && previous?.manuscripts
      ? previous.manuscripts
      : {};
  const effectivePackages = hasDomain('developer') ? versions : previous?.packages || {};
  const effectiveDownloads = hasDomain('product')
    ? (home?.inventory?.installers || []).map((i) => ({
        target: i.target,
        version: i.version,
        sha256: i.sha256,
      }))
    : previous?.downloads || [];
  const effectiveApps = hasDomain('ecosystem') ? index : previous?.apps || [];

  const latest = {
    ...status,
    snapshot: 'snapshots/' + id,
    apps: effectiveApps,
    packages: effectivePackages,
    downloads: effectiveDownloads,
    manuscripts: manuscriptsHashes,
    impactedDocsTopics: hasDomain('developer') ? docsBasis?.impactedTopics || [] : previous?.impactedDocsTopics || [],
    facts: factsHashes,
  };

  const delta = changes(previous, latest);
  write(stage, 'snapshot.json', status);
  write(stage, 'changes.json', delta);
  write(stage, 'INDEX.md', handoff(status, home, index, tools, docsBasis, manuscriptsManifest, delta, false));

  const inventoryHashes = {};
  for (const f of fs.readdirSync(stage, { recursive: true }).sort()) {
    const file = path.join(stage, f);
    if (fs.lstatSync(file).isDirectory()) continue;
    assert(fs.lstatSync(file).isFile(), f);
    const normalized = f.replaceAll('\\', '/');
    const data = fs.readFileSync(file);
    guard(normalized, data);
    inventoryHashes[normalized] = digest(data);
  }
  write(stage, 'inventory.json', inventoryHashes);

  for (const [, targetLink] of fs.readFileSync(path.join(stage, 'INDEX.md'), 'utf8').matchAll(/\]\((?!https?:\/\/)([^)]+)\)/gu)) {
    assert(fs.statSync(path.join(stage, targetLink)).isFile(), 'Missing handoff entry ' + targetLink);
  }

  latest.inventorySha256 = digest(fs.readFileSync(path.join(stage, 'inventory.json')));
  const verifyOut = run(stage, process.execPath, 'verify.mjs').trim();
  console.log(verifyOut);

  publish(output, stage, latest, existingLatest, handoff(status, home, index, tools, docsBasis, manuscriptsManifest, delta, true), randomUUID());
  console.log(`${output}/HANDOFF.md\n${id} · domains=${selectedDomains.join(',')} · ${index.length} Apps · ${warnings.length} alerts`);
}

try {
  await build();
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
