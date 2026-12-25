import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import YAML from 'yaml';
import { initApp } from '../lib/app-doctor-update.mjs';
import {
  adoptAppProject,
  buildAppProject,
  checkAppProject,
  syncAppProject,
  testAppProject,
  validateAppInitialization,
} from '../lib/app-project-lifecycle.mjs';
import {
  hashScaffoldManagedContent,
  managedAppReleaseWorkflowSource,
  MANAGED_RELEASE_WORKFLOW_HEADER,
  SCAFFOLD_LOCK_PATH,
  SCAFFOLD_RETIRED_INTENT_PATH,
} from '../lib/app-scaffold.mjs';
import { appScaffoldVersions, checkApp, createApp, syncApp } from '../lib/index.mjs';

function makeTempDir(prefix = 'nimi-app-lifecycle-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

test('workflow planning refreshes marked files and protects unmarked files for each release target', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions } = createAndInitApp(tempRoot, { carrier: 'managed-web,web' });
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.public_slug = 'acme-lifecycle';
    manifest.metadata = { ...manifest.metadata, storefront: { schema_version: 2, media: {} } };
    writeFileSync(manifestPath, YAML.stringify(manifest));

    for (const name of ['nimi-app-release.yml', 'nimi-web-release.yml', 'nimi-storefront-release.yml']) {
      const workflow = path.join(targetDir, '.github/workflows', name);
      const custom = 'name: App-owned release\n';
      writeFileSync(workflow, custom);
      assert.throws(() => validateAppInitialization(targetDir, versions), {
        message: new RegExp(`Unknown release workflow collision: .*${name}.*rerun nimi-app sync`, 'u'),
      });
      assert.equal(readFileSync(workflow, 'utf8'), custom);

      writeFileSync(workflow, `${MANAGED_RELEASE_WORKFLOW_HEADER}\r\nname: Previous release\r\n`);
      const planned = validateAppInitialization(targetDir, versions).find((entry) => entry.path === workflow);
      assert.ok(planned.content.startsWith(`${MANAGED_RELEASE_WORKFLOW_HEADER}\n`));
      assert.match(planned.content, /node-version: '>=24\.24\.0 <25\.0\.0'\n\s+check-latest: true/u);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

const routeConfig = {
  repository: 'acme/example',
  macos_workflow: `acme/ci/.github/workflows/apple.yml@${'a'.repeat(40)}`,
};

function evaluateWorkflowStep(root, step, env, extraArgs = []) {
  const output = path.join(root, 'output');
  writeFileSync(output, '');
  execFileSync(process.execPath, [...extraArgs, '-e', step.run], {
    cwd: root, env: { GITHUB_OUTPUT: output, ...env }, stdio: 'pipe',
  });
  const text = readFileSync(output, 'utf8').trim();
  if (!text) return {};
  return Object.fromEntries(text.split('\n').map((line) => {
    const i = line.indexOf('=');
    return [line.slice(0, i), line.slice(i + 1)];
  }));
}

function runProtectionStep(root, step, env, responses) {
  const output = path.join(root, 'output');
  const fixturePath = path.join(root, 'gh-mock-responses.json');
  const preloadPath = path.join(root, 'gh-mock-preload.cjs');
  writeFileSync(output, '');
  writeFileSync(fixturePath, JSON.stringify(responses));
  writeFileSync(preloadPath, [
    "const cp = require('node:child_process');",
    "const fs = require('node:fs');",
    "const fixtures = JSON.parse(fs.readFileSync(process.env.MOCK_GH_FIXTURES, 'utf8'));",
    "const orig = cp.execFileSync;",
    "cp.execFileSync = function mockedExecFileSync(file, args, options) {",
    "  if (file !== 'gh') return orig.call(this, file, args, options);",
    "  const key = JSON.stringify(args);",
    "  if (!Object.hasOwn(fixtures, key)) throw new Error('Unexpected gh call: ' + key);",
    "  const entry = fixtures[key];",
    "  if (entry && entry.__error) throw new Error(entry.__error);",
    "  return typeof entry === 'string' ? entry : JSON.stringify(entry);",
    "};",
  ].join('\n'));
  const result = spawnSync(process.execPath, ['-r', preloadPath, '-e', step.run], {
    cwd: root,
    encoding: 'utf8',
    env: {
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: 'acme/example',
      GITHUB_REF_NAME: 'v0.40.4',
      GITHUB_REF: 'refs/tags/v0.40.4',
      GITHUB_REF_TYPE: 'tag',
      GITHUB_EVENT_NAME: 'push',
      GH_TOKEN: 'ghp_test_token',
      MOCK_GH_FIXTURES: fixturePath,
      ...env,
    },
  });
  const rawOutput = readFileSync(output, 'utf8').trim();
  const parsedOutput = rawOutput
    ? Object.fromEntries(rawOutput.split('\n').map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i), line.slice(i + 1)];
    }))
    : {};
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, outputs: parsedOutput };
}

test('the default workflow is independently hosted and isolates the release setup token', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = managedAppReleaseWorkflowSource();
  assert.doesNotMatch(source.slice(MANAGED_RELEASE_WORKFLOW_HEADER.length), /nimiplatform|self-hosted|macos_runner|dedicated|GITHUB_REF_PROTECTED|\.github\/workflows\//iu);
  const { jobs } = YAML.parse(source);
  const policy = jobs.policy;
  assert.equal(policy['runs-on'], 'ubuntu-latest');
  assert.deepEqual(policy.permissions, {});
  assert.equal(policy.steps.length, 2);
  assert.ok(policy.steps.every(step => !step.uses));
  const [admin, matrix] = policy.steps;
  assert.equal(admin.id, 'protection');
  assert.equal(admin.if, "github.event_name == 'push' && github.ref_type == 'tag'");
  assert.equal(admin.shell, 'node {0}');
  assert.equal(admin.env.GH_TOKEN, '${{ secrets.NIMI_REPOSITORY_ADMIN_TOKEN }}');
  assert.deepEqual(matrix.env, {
    DECLARED_TARGETS: '${{ needs.prepare.outputs.targets }}',
    TAG_PROTECTION_VERIFIED: '${{ steps.protection.outputs.verified }}',
    IMMUTABLE_RELEASES_VERIFIED: '${{ steps.protection.outputs.immutable }}',
    TAG_PROTECTION_REF: '${{ steps.protection.outputs.ref }}',
  });
  for (const [name, job] of Object.entries(jobs)) {
    if (name !== 'policy') assert.doesNotMatch(JSON.stringify(job), /NIMI_REPOSITORY_ADMIN_TOKEN/);
    if (name !== 'build-target') assert.equal(job['runs-on'], 'ubuntu-latest');
    assert.equal(job.uses, undefined);
  }
  assert.equal(jobs['build-target'].strategy.matrix, '${{ fromJSON(needs.policy.outputs.matrix) }}');
  assert.equal(jobs['build-target']['runs-on'], '${{ matrix.runner }}');
  assert.deepEqual(jobs['build-target'].permissions, { contents: 'read' });
  for (const repo of ['acme/example', 'person/project', 'nimiplatform/other-app']) {
    const result = evaluateWorkflowStep(root, matrix, {
      GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: 'workflow_dispatch', MACOS_RUNNER: 'dedicated',
      DECLARED_TARGETS: '["windows-x86_64","web","macos-aarch64"]',
    });
    assert.deepEqual(JSON.parse(result.matrix).include, [
      { target: 'windows-x86_64', runner: 'windows-latest' },
      { target: 'macos-aarch64', runner: 'macos-15' },
    ]);
  }
  const verifiedTag = evaluateWorkflowStep(root, matrix, {
    GITHUB_REPOSITORY: 'acme/example', GITHUB_EVENT_NAME: 'push', GITHUB_REF_TYPE: 'tag',
    GITHUB_REF: 'refs/tags/v0.40.4', GITHUB_REF_PROTECTED: 'false',
    TAG_PROTECTION_VERIFIED: 'true', IMMUTABLE_RELEASES_VERIFIED: 'true', TAG_PROTECTION_REF: 'refs/tags/v0.40.4',
    DECLARED_TARGETS: '["desktop-universal"]',
  });
  assert.deepEqual(JSON.parse(verifiedTag.matrix).include, [{ target: 'desktop-universal', runner: 'ubuntu-latest' }]);
  assert.throws(() => evaluateWorkflowStep(root, matrix, {
    GITHUB_REPOSITORY: 'acme/example', GITHUB_EVENT_NAME: 'push', GITHUB_REF_TYPE: 'tag',
    GITHUB_REF: 'refs/tags/v0.40.4', GITHUB_REF_PROTECTED: 'true',
    DECLARED_TARGETS: '["desktop-universal"]',
  }), /verified tag protection and immutable releases/u);
  assert.equal(readFileSync(path.join(root, 'output'), 'utf8'), '');
  for (const targets of [null, [], ['web'], ['macos-aarch64','macos-aarch64'],
    ['self-hosted'], [{ target: 'macos-aarch64', runner: 'unreviewed' }], { include: [] }]) {
    assert.throws(() => evaluateWorkflowStep(root, matrix, { DECLARED_TARGETS: JSON.stringify(targets) }), /Invalid target|unsupported desktop/u);
    assert.equal(readFileSync(path.join(root, 'output'), 'utf8'), '');
  }
});

test('policy verifies current tag protection, immutability, and fails closed on missing rules, exclusions, or API errors', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { jobs } = YAML.parse(managedAppReleaseWorkflowSource());
  const protection = jobs.policy.steps.find(step => step.id === 'protection');
  const immutableKey = JSON.stringify(['api', 'repos/acme/example/immutable-releases']);
  const listKey = JSON.stringify(['api', '--paginate', '--slurp', 'repos/acme/example/rulesets?includes_parents=true&per_page=100']);
  const rulesetKey = id => JSON.stringify(['api', `repos/acme/example/rulesets/${id}`]);
  const validRuleset = {
    id: 10, target: 'tag', enforcement: 'active',
    conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } },
    rules: [{ type: 'update' }, { type: 'deletion' }],
  };
  const validFixtures = {
    [immutableKey]: { enabled: true },
    [listKey]: [[{ id: 10, target: 'tag', enforcement: 'active' }]],
    [rulesetKey(10)]: validRuleset,
  };

  // Standard active repo tag ruleset passes and emits exact ref verification outputs.
  const ok = runProtectionStep(root, protection, {}, validFixtures);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.deepEqual(ok.outputs, { verified: 'true', immutable: 'true', ref: 'refs/tags/v0.40.4' });

  // Paginated parent/org ~ALL ruleset passes even after an earlier excluded ruleset.
  const paginatedOk = runProtectionStep(root, protection, {}, {
    [immutableKey]: { enabled: true },
    [listKey]: [
      [{ id: 1, target: 'branch', enforcement: 'active' }, { id: 2, target: 'tag', enforcement: 'active' }],
      [{ id: 3, target: 'tag', enforcement: 'active' }],
    ],
    [rulesetKey(2)]: { ...validRuleset, id: 2, conditions: { ref_name: { include: ['refs/tags/v*'], exclude: ['refs/tags/v0.40.4'] } } },
    [rulesetKey(3)]: { ...validRuleset, id: 3, conditions: { ref_name: { include: ['~ALL'], exclude: ['refs/tags/web-v*'] } } },
  });
  assert.equal(paginatedOk.status, 0, paginatedOk.stdout + paginatedOk.stderr);
  assert.deepEqual(paginatedOk.outputs, { verified: 'true', immutable: 'true', ref: 'refs/tags/v0.40.4' });

  // Every permission failure, API error, exclusion, or missing rule must fail closed with empty outputs.
  const failureCases = [
    ['missing token', { GH_TOKEN: '' }, validFixtures, /Missing release setup/u],
    ['immutable API 403', {}, { ...validFixtures, [immutableKey]: { __error: 'HTTP 403' } }, /Release settings inaccessible/u],
    ['immutable disabled', {}, { ...validFixtures, [immutableKey]: { enabled: false } }, /Immutable releases required/u],
    ['rulesets list 403', {}, { ...validFixtures, [listKey]: { __error: 'HTTP 403' } }, /Release settings inaccessible/u],
    ['rulesets malformed JSON', {}, { ...validFixtures, [listKey]: 'not-json' }, /Release settings inaccessible/u],
    ['ruleset detail 500', {}, { ...validFixtures, [rulesetKey(10)]: { __error: 'HTTP 500' } }, /Release settings inaccessible/u],
    ['no rulesets', {}, { [immutableKey]: { enabled: true }, [listKey]: [[]] }, /Version tag protection required/u],
    ['inactive ruleset', {}, { [immutableKey]: { enabled: true }, [listKey]: [[{ id: 10, target: 'tag', enforcement: 'evaluate' }]] }, /Version tag protection required/u],
    ['branch-only ruleset', {}, { [immutableKey]: { enabled: true }, [listKey]: [[{ id: 10, target: 'branch', enforcement: 'active' }]] }, /Version tag protection required/u],
    ['exact tag excluded', {}, { ...validFixtures, [rulesetKey(10)]: { ...validRuleset, conditions: { ref_name: { include: ['refs/tags/v*'], exclude: ['refs/tags/v0.40.4'] } } } }, /Version tag protection required/u],
    ['glob tag excluded', {}, { ...validFixtures, [rulesetKey(10)]: { ...validRuleset, conditions: { ref_name: { include: ['refs/tags/v*'], exclude: ['refs/tags/v0.40.*'] } } } }, /Version tag protection required/u],
    ['~ALL excluded', {}, { ...validFixtures, [rulesetKey(10)]: { ...validRuleset, conditions: { ref_name: { include: ['refs/tags/v*'], exclude: ['~ALL'] } } } }, /Version tag protection required/u],
    ['unsupported exclude pattern fails closed', {}, { ...validFixtures, [rulesetKey(10)]: { ...validRuleset, conditions: { ref_name: { include: ['refs/tags/v*'], exclude: ['refs/tags/{v0,v1}'] } } } }, /Version tag protection required/u],
    ['missing deletion rule', {}, { ...validFixtures, [rulesetKey(10)]: { ...validRuleset, rules: [{ type: 'update' }] } }, /Version tag protection required/u],
    ['missing update rule', {}, { ...validFixtures, [rulesetKey(10)]: { ...validRuleset, rules: [{ type: 'deletion' }] } }, /Version tag protection required/u],
    ['non-matching include pattern', {}, { ...validFixtures, [rulesetKey(10)]: { ...validRuleset, conditions: { ref_name: { include: ['refs/tags/web-v*'], exclude: [] } } } }, /Version tag protection required/u],
    ['ref mismatch', { GITHUB_REF: 'refs/tags/v0.40.5' }, validFixtures, /Release settings inaccessible/u],
    ['non-v tag', { GITHUB_REF_NAME: 'web-v0.40.4', GITHUB_REF: 'refs/tags/web-v0.40.4' }, validFixtures, /Release settings inaccessible/u],
  ];
  for (const [label, envOverride, fixtures, pattern] of failureCases) {
    const failed = runProtectionStep(root, protection, envOverride, fixtures);
    assert.notEqual(failed.status, 0, label);
    assert.match(failed.stdout, pattern, label);
    assert.deepEqual(failed.outputs, {}, label);
  }
});

test('only an explicit same-owner workflow pin changes desktop sync, lock and check', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { targetDir, versions, runners } = createAndInitApp(root, { carrier: 'native,web' });
  const config = path.join(targetDir, '.github/nimi-app-build.json');
  const file = path.join(targetDir, '.github/workflows/nimi-app-release.yml');
  const sync = (dryRun = false) => syncAppProject(targetDir, { json: true, dryRun }, versions, runners);
  const check = () => checkAppProject(targetDir, { json: true }, versions, runners);
  assert.equal(readFileSync(file, 'utf8'), managedAppReleaseWorkflowSource());
  for (const bad of [
    null, [], {}, { ...routeConfig, labels: ['self-hosted'] },
    { ...routeConfig, repository: 'someone/example' }, { ...routeConfig, repository: 'acme/..' },
    { ...routeConfig, repository: 'acme/test\nmalicious: true' },
    ...['main', 'v2', 'abc', '${{ vars.SHA }}', 'a'.repeat(40)+'\nfoo'].map(ref => ({
      ...routeConfig, macos_workflow: 'acme/ci/.github/workflows/apple.yml@' + ref,
    })),
    { ...routeConfig, macos_workflow: routeConfig.macos_workflow.replace('apple', '../other/apple') },
  ]) {
    writeFileSync(config, JSON.stringify(bad));
    assert.throws(() => sync(), /Invalid \.github\/nimi-app-build\.json/u);
    assert.equal(readFileSync(file, 'utf8'), managedAppReleaseWorkflowSource());
  }
  writeFileSync(config, JSON.stringify(routeConfig));
  assert.throws(check, /must match the app-tools managed workflow/u);
  const preview = sync(true);
  assert.ok(preview.changes.some(change => change.path === '.github/workflows/nimi-app-release.yml'));
  assert.equal(readFileSync(file, 'utf8'), managedAppReleaseWorkflowSource());
  sync();
  const configured = readFileSync(file, 'utf8');
  assert.equal(configured, managedAppReleaseWorkflowSource(targetDir));
  assert.equal(YAML.parse(configured).jobs['build-macos'].uses, routeConfig.macos_workflow);
  assert.equal(check().ok, true);
  assert.deepEqual(sync().changes, []);
  assert.deepEqual(sync(true).changes, []);
  assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), routeConfig);
  rmSync(config);
  assert.throws(check, /must match the app-tools managed workflow/u);
  sync();
  assert.equal(readFileSync(file, 'utf8'), managedAppReleaseWorkflowSource());
  assert.equal(check().ok, true);
});

test('the caller selects the pinned macOS job only for its own dispatch or protected version tag', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github/nimi-app-build.json'), JSON.stringify(routeConfig));
  const source = managedAppReleaseWorkflowSource(root);
  assert.doesNotMatch(source, /GITHUB_REF_PROTECTED/u);
  const { jobs, on } = YAML.parse(source);
  const protection = jobs.policy.steps.find(step => step.id === 'protection');
  const route = jobs.policy.steps.find(step => step.id === 'matrix');
  const caller = jobs['build-macos'];
  assert.equal(caller.uses, routeConfig.macos_workflow);
  assert.deepEqual(caller.permissions, { contents: 'read' });
  assert.equal(caller.secrets, undefined);
  assert.equal(caller.with, undefined);
  assert.equal(on.workflow_dispatch.inputs.macos_runner.type, 'choice');
  assert.equal(on.workflow_dispatch.inputs.macos_runner.default, 'dedicated');
  assert.deepEqual(on.workflow_dispatch.inputs.macos_runner.options, ['dedicated', 'hosted']);
  assert.match(jobs['attest-target'].if, /github\.event_name == 'push' && github\.ref_type == 'tag'/u);
  assert.match(jobs.release.if, /github\.event_name == 'push' && github\.ref_type == 'tag'/u);
  const select = (overrides = {}) => evaluateWorkflowStep(root, route, {
    CONFIGURED_REPOSITORY: route.env.CONFIGURED_REPOSITORY,
    DECLARED_TARGETS: '["windows-x86_64","web","macos-aarch64"]',
    GITHUB_REPOSITORY: routeConfig.repository, GITHUB_REF: 'refs/heads/pilot', GITHUB_REF_TYPE: 'branch',
    GITHUB_EVENT_NAME: 'workflow_dispatch', MACOS_RUNNER: 'dedicated', ...overrides,
  });

  // End-to-end policy handoff: protection step output feeds matrix step directly, independent of GITHUB_REF_PROTECTED.
  const verified = runProtectionStep(root, protection, {
    GITHUB_REF_NAME: 'v1.0.0', GITHUB_REF: 'refs/tags/v1.0.0',
  }, {
    [JSON.stringify(['api', 'repos/acme/example/immutable-releases'])]: { enabled: true },
    [JSON.stringify(['api', '--paginate', '--slurp', 'repos/acme/example/rulesets?includes_parents=true&per_page=100'])]: [[{ id: 1, target: 'tag', enforcement: 'active' }]],
    [JSON.stringify(['api', 'repos/acme/example/rulesets/1'])]: {
      id: 1, target: 'tag', enforcement: 'active',
      conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } },
      rules: [{ type: 'update' }, { type: 'deletion' }],
    },
  });
  assert.equal(verified.status, 0);
  const push = {
    GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v1.0.0', GITHUB_REF_TYPE: 'tag', MACOS_RUNNER: '',
    TAG_PROTECTION_VERIFIED: verified.outputs.verified,
    IMMUTABLE_RELEASES_VERIFIED: verified.outputs.immutable,
    TAG_PROTECTION_REF: verified.outputs.ref,
  };
  const windows = { target: 'windows-x86_64', runner: 'windows-latest' };
  const mac = { target: 'macos-aarch64', runner: 'macos-15' };
  for (const event of [
    {},
    { ...push, GITHUB_REF_PROTECTED: 'true' },
    { ...push, GITHUB_REF_PROTECTED: 'false' },
    push,
  ]) {
    const output = select(event);
    assert.equal(output.dedicated, 'true');
    assert.equal(output.has_hosted, 'true');
    assert.deepEqual(JSON.parse(output.matrix).include, [windows]);
  }
  for (const event of [
    { MACOS_RUNNER: 'hosted' }, { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_EVENT_NAME: 'pull_request_target' }, { GITHUB_REPOSITORY: 'fork/example' },
    { ...push, GITHUB_REPOSITORY: 'acme/other' }, { ...push, GITHUB_REF: 'refs/tags/web-v1.0.0' },
  ]) {
    const output = select(event);
    assert.equal(output.dedicated, 'false');
    assert.deepEqual(JSON.parse(output.matrix).include, [windows, mac]);
  }
  for (const unverified of [
    { ...push, TAG_PROTECTION_VERIFIED: '', GITHUB_REF_PROTECTED: 'true' },
    { ...push, TAG_PROTECTION_VERIFIED: 'false', GITHUB_REF_PROTECTED: 'true' },
    { ...push, IMMUTABLE_RELEASES_VERIFIED: 'false', GITHUB_REF_PROTECTED: 'true' },
    { ...push, TAG_PROTECTION_REF: 'refs/tags/v0.9.9', GITHUB_REF_PROTECTED: 'true' },
    { ...push, GITHUB_REF_TYPE: 'branch', GITHUB_REF_PROTECTED: 'true' },
  ]) {
    assert.throws(() => select(unverified), /verified tag protection and immutable releases/u);
    assert.equal(readFileSync(path.join(root, 'output'), 'utf8'), '');
  }
  for (const badChoice of ['', 'unknown']) {
    assert.throws(() => select({ MACOS_RUNNER: badChoice }), /Unknown macOS runner/u);
  }
  assert.equal(select({ DECLARED_TARGETS: '["macos-aarch64"]' }).has_hosted, 'false');
  assert.equal(select({ DECLARED_TARGETS: '["windows-x86_64"]' }).dedicated, 'false');
  assert.equal(select({ DECLARED_TARGETS: '["desktop-universal"]' }).dedicated, 'false');
});

test('attestation and aggregation bind the complete set of immutable build outputs', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github/nimi-app-build.json'), JSON.stringify(routeConfig));
  const win = 'windows-x86_64';
  const mac = 'macos-aarch64';
  for (const configured of [false, true]) {
    const { jobs } = YAML.parse(managedAppReleaseWorkflowSource(configured ? root : undefined));
    const step = jobs.artifacts.steps[0];
    const bind = (hosted, ids, env = {}) => evaluateWorkflowStep(root, step, {
      HOSTED: JSON.stringify({ include: hosted.map(target => ({ target })) }),
      HOSTED_RESULT: 'success', HOSTED_IDS: JSON.stringify(ids),
      MACOS_RESULT: 'skipped', DEDICATED: 'false', ...env,
    });
    const hosted = bind([win, mac], { [win]: '101', [mac]: '102' });
    assert.equal(hosted.ids, '101,102');
    assert.deepEqual(JSON.parse(hosted.matrix).include, [{target:win,id:'101'}, {target:mac,id:'102'}]);
    const singleUniversal = bind(['desktop-universal'], { 'desktop-universal': '303' });
    assert.equal(singleUniversal.ids, '303');
    assert.deepEqual(JSON.parse(singleUniversal.matrix).include, [{ target: 'desktop-universal', id: '303' }]);
    for (const invalid of ['', undefined, '101', '1,2', 'whole-name', '0']) {
      assert.throws(() => bind([win, mac], { [win]: '101', [mac]: invalid }), /upload ID/u);
    }
    for (const badResult of ['failure', 'cancelled']) {
      assert.throws(() => bind([win], { [win]: '101' }, { HOSTED_RESULT: badResult }), /incomplete/u);
    }
    assert.equal(jobs['attest-target'].steps[0].with['artifact-ids'], '${{ matrix.id }}');
    assert.equal(jobs.aggregate.steps.find(step => step.uses?.startsWith('actions/download-artifact')).with['artifact-ids'], '${{ needs.artifacts.outputs.ids }}');
    assert.match(jobs.release.steps[0].with['artifact-ids'], /needs.aggregate.outputs.artifact_id/u);
    if (!configured) continue;
    const delegated = { DEDICATED: 'true', MACOS_RESULT: 'success', MACOS_ID: '202' };
    const macOnly = bind([], {}, { ...delegated, HOSTED_RESULT: 'skipped' });
    assert.equal(macOnly.ids, '202');
    assert.equal(bind([win], { [win]: '101' }, delegated).ids, '101,202');
    for (const badMacResult of ['skipped', 'failure', 'cancelled']) {
      assert.throws(() => bind([win], { [win]: '101' }, { ...delegated, MACOS_RESULT: badMacResult }), /incomplete/u);
    }
    assert.throws(() => bind([win], { [win]: '101' }, { ...delegated, MACOS_ID: '' }), /upload ID/u);
  }
});

test('aggregate collects the complete declared artifact set without cross-target overwrites', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { jobs } = YAML.parse(managedAppReleaseWorkflowSource());
  const step = jobs.aggregate.steps.find(step => step.id === 'collect');
  const targets = ['windows-x86_64', 'macos-aarch64'];
  const out = path.join(root, 'dist/nimi-app');
  const collect = (selected = targets) => {
    rmSync(out, { recursive: true, force: true });
    execFileSync(process.execPath, ['-e', step.run], {
      cwd: root, stdio: 'pipe',
      env: { RUNNER_TEMP: root, MATRIX: JSON.stringify({ include: selected.map(target => ({ target })) }) },
    });
  };
  const writeTarget = (target, id = target, folder = `nimi-app-${target}`) => {
    const dir = path.join(root, 'target-assets', folder);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `example.app-1.0.0-${target}`);
    writeFileSync(`${file}.target.json`, JSON.stringify({ target_id: id }));
    writeFileSync(`${file}.nimiapp`, target);
    writeFileSync(`${file}.app-info.json`, '{}');
    return file;
  };
  writeTarget('desktop-universal', 'desktop-universal', '');
  collect(['desktop-universal']);
  assert.equal(readdirSync(out).length, 3);
  assert.throws(collect, /Unexpected desktop artifact count/u);
  rmSync(path.join(root, 'target-assets'), { recursive: true });
  writeTarget(targets[0]);
  writeTarget(targets[1], targets[0]);
  assert.throws(collect, /Invalid artifact/u);
  const mac = writeTarget(targets[1]);
  writeFileSync(`${mac}.extra.nimiapp`, 'unexpected');
  assert.throws(collect, /Invalid artifact/u);
  rmSync(`${mac}.extra.nimiapp`);
  collect();
  assert.equal(readdirSync(out).length, 6);
  assert.equal(readFileSync(path.join(out, path.basename(mac) + '.nimiapp'), 'utf8'), targets[1]);
  rmSync(`${mac}.app-info.json`);
  assert.throws(collect, /Invalid artifact/u);
});

test('native release jobs select an unambiguous Go version file before tests and both builds', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { targetDir } = createAndInitApp(root, { carrier: 'native,web' });
  const workflow = YAML.parse(readFileSync(path.join(targetDir, '.github/workflows/nimi-app-release.yml'), 'utf8'));
  const { steps } = workflow.jobs['build-target'];
  const detect = steps.find((step) => step.id === 'native_go');
  const setup = steps.find((step) => step.uses?.startsWith('actions/setup-go@'));
  assert.ok(detect && setup);
  assert.equal(detect.if, "matrix.target == 'macos-aarch64' || matrix.target == 'windows-x86_64'");
  assert.equal(detect.shell, 'node {0}');
  assert.equal(setup.if, "steps.native_go.outputs.file != ''");
  assert.equal(setup.with['go-version-file'], '${{ steps.native_go.outputs.file }}');
  assert.equal(setup.with.cache, false);
  assert.ok(steps.indexOf(detect) < steps.indexOf(setup));
  const restore = steps[steps.indexOf(setup) + 1];
  assert.equal(restore.if, setup.if);
  assert.equal(restore.env.ORIGINAL_GOTOOLCHAIN, '${{ steps.native_go.outputs.toolchain }}');
  assert.match(restore.run, /GOTOOLCHAIN=\$ORIGINAL_GOTOOLCHAIN.*GITHUB_ENV/u);
  for (const name of ['Test declared target', 'Build development target', 'Build production target']) {
    assert.ok(steps.indexOf(restore) < steps.findIndex((step) => step.name === name), name);
  }

  const script = path.join(root, 'detect');
  const output = path.join(root, 'output');
  writeFileSync(script, detect.run);
  const git = (...args) => execFileSync('git', args, { cwd: targetDir });
  git('init', '--quiet');
  const add = (file, content) => {
    mkdirSync(path.dirname(path.join(targetDir, file)), { recursive: true });
    writeFileSync(path.join(targetDir, file), content);
    git('add', '--', file);
  };
  const resolve = (toolchain = '') => {
    writeFileSync(output, '');
    execFileSync(process.execPath, [script], {
      cwd: targetDir, env: { ...process.env, GITHUB_OUTPUT: output, GOTOOLCHAIN: toolchain },
    });
    return readFileSync(output, 'utf8');
  };
  assert.equal(resolve(), '');
  add('scripts/example/go.mod', 'module example\ngo 1.25\n');
  assert.equal(resolve(), '');
  add('backend/go.mod', 'module backend\n');
  assert.equal(resolve(), '');
  add('backend/go.mod', 'module backend\ngo 1.27.0\n');
  assert.equal(resolve(), 'file=backend/go.mod\ntoolchain=\n');
  add('kernel/go.mod', 'module kernel\ngo 1.26.11\n');
  assert.equal(resolve(), '');
  add('go.mod', 'module root\ngo 1.26.10\ntoolchain go1.27.4\n');
  assert.equal(resolve('auto'), 'file=go.mod\ntoolchain=auto\n');
  add('go.work', 'go 1.27.5\nuse ./kernel\n');
  assert.equal(resolve(), 'file=go.work\ntoolchain=\n');
});

test('sync upgrades a hash-matched release workflow without a header and preserves local edits', () => {
  const root = makeTempDir();
  try {
    const { targetDir } = createAndInitApp(root);
    const name = '.github/workflows/nimi-app-release.yml';
    const workflow = path.join(targetDir, name);
    const current = readFileSync(workflow, 'utf8').replaceAll('\r\n', '\n');
    const old = current.slice(current.indexOf('\n') + 1);
    const lockPath = path.join(targetDir, SCAFFOLD_LOCK_PATH);
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    lock.managedFileHashes[name].sha256 = hashScaffoldManagedContent(name, old);
    writeFileSync(lockPath, JSON.stringify(lock));
    writeFileSync(workflow, old + '# local step\n');
    assert.throws(() => syncApp(targetDir, { json: true }), /Unknown release workflow collision/u);
    assert.equal(readFileSync(workflow, 'utf8'), old + '# local step\n');
    writeFileSync(workflow, old);
    syncApp(targetDir, { json: true });
    assert.equal(readFileSync(workflow, 'utf8'), current);
    assert.equal(checkApp(targetDir, { json: true }).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sync previews and upgrades linked lifecycle guidance without changing surrounding App instructions', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { targetDir, versions, runners } = createAndInitApp(root);
  const read = (name) => readFileSync(path.join(targetDir, name), 'utf8');
  const skillDir = '.agents/skills/nimi-app-lifecycle';
  const skill = `${skillDir}/SKILL.md`;
  const block = read('AGENTS.md');
  assert.ok(block.includes(`](${skill})`));

  // Follow relative links from the projected skill, including links between scenario guides.
  const linked = new Set([skill]);
  for (const file of linked) {
    const content = read(file);
    assert.ok(content.trim(), file);
    for (const [, href] of content.matchAll(/\]\(([^:#)\s]+\.md)(?:#[^)]+)?\)/gu)) {
      const destination = path.posix.join(path.posix.dirname(file), href);
      assert.ok(destination.startsWith(`${skillDir}/`), `${file} links outside the skill to ${href}`);
      linked.add(destination);
    }
  }
  const guides = readdirSync(new URL('../skills/nimi-app-lifecycle/references/', import.meta.url))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `${skillDir}/references/${name}`);
  for (const guide of guides) assert.ok(linked.has(guide), `Unreachable guide: ${guide}`);

  // Model an earlier scaffold whose lock predates one of the linked guides.
  const [missing] = guides;
  const before = '# App instructions\r\n\r\n';
  const after = '\r\nKeep local conventions.';
  const expected = new Map([['AGENTS.md', before + block + after], [skill, read(skill)], [missing, read(missing)]]);
  const oldBlock = `${before}<!-- nimi-app:managed:start -->\nOld guidance\n<!-- nimi-app:managed:end -->\n${after}`;
  const oldSkill = '# Earlier lifecycle guide\n';
  const lock = JSON.parse(read(SCAFFOLD_LOCK_PATH));
  lock.managedFileHashes[skill].sha256 = hashScaffoldManagedContent(skill, oldSkill);
  delete lock.managedFileHashes[missing];
  lock.managedFileTaxonomy.scaffoldManagedGlue = lock.managedFileTaxonomy.scaffoldManagedGlue.filter((file) => file !== missing);
  writeFileSync(path.join(targetDir, SCAFFOLD_LOCK_PATH), JSON.stringify(lock));
  writeFileSync(path.join(targetDir, 'AGENTS.md'), oldBlock);
  writeFileSync(path.join(targetDir, skill), oldSkill);
  rmSync(path.join(targetDir, missing));
  assert.throws(() => checkAppProject(targetDir, {}, versions, runners), /Lifecycle guidance drift/u);

  const previewRunners = makeRunners();
  const preview = syncAppProject(targetDir, { dryRun: true }, versions, previewRunners);
  assert.deepEqual(previewRunners.calls, []);
  for (const file of [...expected.keys(), SCAFFOLD_LOCK_PATH]) {
    const change = preview.changes.find((entry) => entry.path === file);
    assert.ok(change, file);
    assert.equal(existsSync(path.join(targetDir, file)) ? read(file) : null, change.before);
  }
  syncAppProject(targetDir, {}, versions, runners);
  for (const [file, content] of expected) assert.equal(read(file), content, file);
  assert.equal(checkAppProject(targetDir, {}, versions, runners).ok, true);
  assert.deepEqual(syncAppProject(targetDir, {}, versions, runners).synchronizedFiles, []);
});

test('check verifies the browser assets consumed from the installed App Shell', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot);
    const browser = path.join(targetDir, 'node_modules/@nimiplatform/app-shell/dist/browser');
    rmSync(path.join(browser, 'shell.js'));
    assert.throws(() => checkAppProject(targetDir, { json: true }, versions, runners), /missing dist\/browser\/shell\.js/u);

    writeFileSync(path.join(browser, 'shell.js'), '');
    rmSync(path.join(browser, 'shell-preload.js'));
    assert.equal(checkAppProject(targetDir, { json: true }, versions, runners).ok, true);

    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.app_access.push('remote.tunnel');
    manifest.remote_access = { mode: 'pc-app-tunnel', routes: [{ path: '/api/items', methods: ['GET'] }] };
    writeFileSync(manifestPath, YAML.stringify(manifest));
    assert.throws(() => checkAppProject(targetDir, { json: true }, versions, runners), /missing dist\/browser\/shell-preload\.js required by pc-app-tunnel/u);
    writeFileSync(path.join(browser, 'shell-preload.js'), '');
    assert.equal(checkAppProject(targetDir, { json: true }, versions, runners).ok, true);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('sync fills a missing pnpm pin and rejects a different major without rewriting the App', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot);
    const pkgPath = path.join(targetDir, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    delete pkg.packageManager;
    writeFileSync(pkgPath, JSON.stringify(pkg));
    syncAppProject(targetDir, { json: true }, versions, runners);
    assert.equal(JSON.parse(readFileSync(pkgPath, 'utf8')).packageManager, versions.packageManager);

    pkg.packageManager = 'pnpm@11.28.5';
    const incompatible = JSON.stringify(pkg);
    writeFileSync(pkgPath, incompatible);
    assert.throws(() => syncAppProject(targetDir, { json: true }, versions, runners), /must use pnpm 10\.x.*Migrate from pnpm@11\.28\.5 explicitly/u);
    assert.equal(readFileSync(pkgPath, 'utf8'), incompatible);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('the public lifecycle executes the project-local nimi-coding bin within the declared range', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir } = createAndInitApp(tempRoot);
    assert.equal(syncApp(targetDir, { json: true }).nimicodingSync, 'sync --apply --json');
    installFakePnpmState(targetDir, { overrideLockedVersions: { '@nimiplatform/nimi-coding': '0.7.2' } });
    assert.equal(syncApp(targetDir, { json: true }).nimicodingSync, 'sync --apply --json');
    assert.equal(checkApp(targetDir, { json: true }).ok, true);

    installNimiPackage(targetDir, '@nimiplatform/nimi-coding', '0.8.0');
    assert.throws(() => syncApp(targetDir, { json: true }), /must satisfy \^0\.7\.1 and >=0\.7\.1, found 0\.8\.0/u);

    const pkgPath = path.join(targetDir, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.devDependencies['@nimiplatform/nimi-coding'] = '^0.7.2-rc.1';
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    installFakePnpmState(targetDir, { overrideLockedVersions: { '@nimiplatform/nimi-coding': '0.7.2-rc.1' } });
    assert.equal(syncApp(targetDir, { json: true }).nimicodingSync, 'sync --apply --json');
    assert.equal(checkApp(targetDir, { json: true }).ok, true);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

function writeValidAppIcon(targetDir, relativePath = 'assets/app-icon.png') {
  const png = new PNG({ width: 256, height: 256 });
  for (let y = 0; y < 256; y += 1) {
    for (let x = 0; x < 256; x += 1) {
      const idx = (256 * y + x) << 2;
      png.data[idx] = (x + y) % 255;
      png.data[idx + 1] = 120;
      png.data[idx + 2] = 220;
      png.data[idx + 3] = 255;
    }
  }
  const dest = path.join(targetDir, relativePath);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, PNG.sync.write(png));
}

function stripRange(spec) {
  return String(spec || '').replace(/^[~^]/u, '');
}

function installNimiPackage(targetDir, name, version) {
  const pkgDir = path.join(targetDir, 'node_modules', ...name.split('/'));
  mkdirSync(pkgDir, { recursive: true });
  const pkg = { name, version };
  if (name === '@nimiplatform/nimi-coding') {
    pkg.bin = { nimicoding: './nimicoding.mjs' };
    writeFileSync(path.join(pkgDir, 'nimicoding.mjs'), 'console.log(JSON.stringify({ summary: process.argv.slice(2).join(" ") }));\n');
  }
  if (name === '@nimiplatform/app-shell') {
    pkg.main = './dist/index.js';
    mkdirSync(path.join(pkgDir, 'dist/browser'), { recursive: true });
    writeFileSync(path.join(pkgDir, 'dist/index.js'), '');
    writeFileSync(path.join(pkgDir, 'dist/browser/shell.js'), '');
    writeFileSync(path.join(pkgDir, 'dist/browser/shell-preload.js'), '');
  }
  writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(pkg));
}

function installFakePnpmState(targetDir, options = {}) {
  const pkg = JSON.parse(readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
  const localOverrides = options.localOverrides || {};
  const overrideInstalledVersions = options.overrideInstalledVersions || {};
  const missingInstalledPackages = new Set(options.missingInstalledPackages || []);
  const importer = { dependencies: {}, devDependencies: {} };
  const packages = {};
  const lockOverrides = {};

  for (const section of ['dependencies', 'devDependencies']) {
    for (const [name, spec] of Object.entries(pkg[section] || {})) {
      const localEntry = localOverrides[name];
      if (localEntry) {
        const archiveSpec = localEntry.tarball;
        const localVersion = localEntry.version || stripRange(spec);
        const integrity = localEntry.integrity || 'sha512-fakeLocalTarballIntegrity==';
        lockOverrides[name] = archiveSpec;
        importer[section][name] = { specifier: archiveSpec, version: archiveSpec };
        packages[`${name}@${archiveSpec}`] = {
          version: localVersion,
          resolution: { tarball: archiveSpec, integrity },
        };
        if (!missingInstalledPackages.has(name)) {
          installNimiPackage(targetDir, name, overrideInstalledVersions[name] ?? localVersion);
        }
      } else {
        const resolved = options.overrideLockedVersions?.[name] ?? stripRange(spec);
        importer[section][name] = { specifier: spec, version: resolved };
        if (name.startsWith('@nimiplatform/') && !missingInstalledPackages.has(name)) {
          installNimiPackage(targetDir, name, overrideInstalledVersions[name] ?? resolved);
        }
      }
    }
  }

  const rootLock = {
    lockfileVersion: '9.0',
    ...(Object.keys(lockOverrides).length > 0 ? { overrides: lockOverrides } : {}),
    importers: { '.': importer },
    ...(Object.keys(packages).length > 0 ? { packages } : {}),
  };
  writeFileSync(path.join(targetDir, 'pnpm-lock.yaml'), YAML.stringify(rootLock, { lineWidth: 0 }));

  if (!options.skipModulesYaml) {
    mkdirSync(path.join(targetDir, 'node_modules/.pnpm'), { recursive: true });
    writeFileSync(path.join(targetDir, 'node_modules/.modules.yaml'), 'virtualStoreDir: .pnpm\n');
    const installedLock = options.staleInstalledLock
      ? options.staleInstalledLock(structuredClone(rootLock))
      : rootLock;
    writeFileSync(path.join(targetDir, 'node_modules/.pnpm/lock.yaml'), YAML.stringify(installedLock, { lineWidth: 0 }));
  }
}

function makeRunners(onCommand) {
  const calls = [];
  return {
    calls,
    runNimicodingSync(_targetDir, mode) {
      calls.push({ kind: 'nimicoding', mode });
      return { ok: true, summary: { mode } };
    },
    async runAppCommand(targetDir, command, options) {
      calls.push({ kind: 'command', command, options });
      if (onCommand) return await onCommand(targetDir, command, options);
      return { status: 0, stdout: 'ok\n', stderr: '' };
    },
  };
}

function createAndInitApp(tempRoot, opts = {}) {
  const versions = appScaffoldVersions();
  const targetDir = path.join(tempRoot, opts.folder || 'demo-app');
  createApp(tempRoot, {
    dir: targetDir,
    appId: opts.appId || 'acme.lifecycle',
    name: opts.name || 'Acme Lifecycle',
    carrier: opts.carrier || 'managed-web',
    silent: true,
  });
  const runners = makeRunners(opts.onCommand);
  const workflows = validateAppInitialization(targetDir, versions);
  initApp(tempRoot, { dir: targetDir }, versions, runners, workflows);
  installFakePnpmState(targetDir, opts.pnpm);
  return { targetDir, versions, runners };
}

for (const [carrier, previousLock] of [['native,web', true], ['managed-web', false]]) {
  test(`sync preserves authored configuration and receiver declarations for ${carrier}`, (t) => {
    const root = makeTempDir();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const { targetDir, versions, runners } = createAndInitApp(root, { carrier });
    const read = (file) => readFileSync(path.join(targetDir, file), 'utf8');
    const write = (file, text) => writeFileSync(path.join(targetDir, file), text);
    const config = {
      '.gitignore': 'local-outputs/\n',
      'vite.config.ts': "export default { plugins: [{ name: 'author' }], resolve: { alias: { '@app': '/src' } } };\n",
    };
    const lock = JSON.parse(read(SCAFFOLD_LOCK_PATH));
    for (const [file, content] of Object.entries(config)) {
      if (previousLock) {
        delete lock.appOwnedInitialHashes[file];
        const taxonomy = lock.managedFileTaxonomy;
        taxonomy.appOwnedProductCode = taxonomy.appOwnedProductCode.filter((item) => item !== file);
        taxonomy.scaffoldManagedGlue.push(file);
        lock.managedFileHashes[file] = { class: 'scaffold-managed glue', sha256: hashScaffoldManagedContent(file, read(file)) };
      }
      write(file, content);
    }
    if (previousLock) write(SCAFFOLD_LOCK_PATH, JSON.stringify(lock));
    const manifest = YAML.parse(read('nimi.app.yaml'));
    manifest.app_access.push('agent.embodiment', 'agent.body.pc');
    manifest.embodiment_formats = ['glb'];
    manifest.accepts_pc_work_handoff = true;
    if (manifest.local_development?.web) {
      const pkg = JSON.parse(read('package.json'));
      pkg.scripts['launch-web'] = 'vite --mode custom';
      manifest.local_development.web.command = 'pnpm run launch-web';
      write('package.json', JSON.stringify(pkg));
    }
    write('nimi.app.yaml', YAML.stringify(manifest));
    const preview = syncAppProject(targetDir, { dryRun: true }, versions, runners);
    assert.deepEqual(preview.ownershipHandover.map(({ path }) => path).sort(), previousLock ? Object.keys(config).sort() : []);
    for (const change of preview.changes) assert.ok(!Object.hasOwn(config, change.path));
    syncAppProject(targetDir, {}, versions, runners);
    assert.deepEqual(syncAppProject(targetDir, {}, versions, runners).synchronizedFiles, []);
    assert.deepEqual(YAML.parse(read('nimi.app.yaml')), manifest);
    for (const [file, content] of Object.entries(config)) assert.equal(read(file), content);
    assert.equal(checkAppProject(targetDir, {}, versions, runners).ok, true);
    if (manifest.carriers.includes('native')) {
      const host = 'src-electron/main.ts';
      const original = read(host);
      const modified = original + '\nstartMyApp();\n';
      write(host, modified);
      assert.throws(() => syncAppProject(targetDir, {}, versions, runners), /Local Host edits/u);
      assert.equal(read(host), modified);
      write(host, original);
    }
    manifest.app_access = manifest.app_access.filter((access) => access !== 'agent.body.pc');
    write('nimi.app.yaml', YAML.stringify(manifest));
    assert.throws(() => syncAppProject(targetDir, {}, versions, runners), /must declare agent.body.pc/u);
  });
}

test('managed-web and web-only full lifecycle: create -> init -> sync -> check -> test -> build (dev & production)', async () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions } = createAndInitApp(tempRoot, { folder: 'managed-web-app' });
    const runners = makeRunners((dir, command) => {
      if (command.includes('build')) {
        mkdirSync(path.join(dir, 'dist/renderer'), { recursive: true });
        writeFileSync(path.join(dir, 'dist/renderer/index.html'), '<!doctype html><html></html>\n');
      }
      return { status: 0, stdout: 'built\n', stderr: '' };
    });

    const synced = syncAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(synced.ok, true);
    assert.equal(synced.dependencyCombination.sdk, versions.sdkVersion);
    assert.deepEqual(synced.carriers, ['managed-web']);

    const checked = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.targets, ['desktop-universal']);
    assert.deepEqual(checked.warnings, []);

    const tested = await testAppProject(tempRoot, { dir: targetDir, json: true }, runners);
    assert.equal(tested.ok, true);
    assert.equal(tested.ownerCommand, 'pnpm run test:app');

    const built = await buildAppProject(tempRoot, { dir: targetDir, json: true }, runners);
    assert.equal(built.ok, true);
    assert.equal(built.target, 'desktop-universal');

    // Production check & build require non-empty summary + valid icon
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, production: true, json: true }, versions, runners),
      /summary must be non-empty/u,
    );
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.locales.en.summary = 'Production ready Nimi app.';
    writeFileSync(manifestPath, YAML.stringify(manifest, { lineWidth: 0 }));
    writeValidAppIcon(targetDir);

    const prodChecked = checkAppProject(tempRoot, { dir: targetDir, production: true, json: true }, versions, runners);
    assert.equal(prodChecked.ok, true);
    assert.equal(prodChecked.production, true);

    const prodBuilt = await buildAppProject(tempRoot, { dir: targetDir, production: true, json: true }, runners);
    assert.equal(prodBuilt.ok, true);
    assert.equal(prodBuilt.target, 'desktop-universal');

    // Web-only carrier: check --production requires public_slug; build --production directs to build:release
    const webCtx = createAndInitApp(tempRoot, { folder: 'web-only-app', appId: 'acme.webonly', carrier: 'web' });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: webCtx.targetDir, production: true, json: true }, versions, runners),
      /requires a hosted public_slug/u,
    );
    const webManifestPath = path.join(webCtx.targetDir, 'nimi.app.yaml');
    const webManifest = YAML.parse(readFileSync(webManifestPath, 'utf8'));
    webManifest.public_slug = 'acme-webonly';
    writeFileSync(webManifestPath, YAML.stringify(webManifest, { lineWidth: 0 }));
    syncAppProject(tempRoot, { dir: webCtx.targetDir, json: true }, versions, runners);
    assert.equal(existsSync(path.join(webCtx.targetDir, '.github/workflows/nimi-web-release.yml')), true);
    const webProdCheck = checkAppProject(tempRoot, { dir: webCtx.targetDir, production: true, json: true }, versions, runners);
    assert.equal(webProdCheck.ok, true);
    await assert.rejects(
      () => buildAppProject(tempRoot, { dir: webCtx.targetDir, production: true, json: true }, runners),
      /use nimi-app check --production and your build:release script/u,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('unconditional node_modules staleness check catches registry and .tgz drift across ALL @nimiplatform/* packages', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot, { folder: 'stale-app' });

    // 1. Stale installed @nimiplatform/sdk version in node_modules
    installFakePnpmState(targetDir, { overrideInstalledVersions: { '@nimiplatform/sdk': '0.1.0' } });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Installed Nimi package is stale: @nimiplatform\/sdk/u,
    );

    // 2. Stale installed @nimiplatform/app-shell version in node_modules
    installFakePnpmState(targetDir, { overrideInstalledVersions: { '@nimiplatform/app-shell': '0.0.1' } });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Installed Nimi package is stale: @nimiplatform\/app-shell/u,
    );

    // 3. Missing node_modules/@nimiplatform/app-shell
    rmSync(path.join(targetDir, 'node_modules/@nimiplatform/app-shell'), { recursive: true, force: true });
    installFakePnpmState(targetDir, { missingInstalledPackages: ['@nimiplatform/app-shell'] });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Nimi package is not installed in node_modules: @nimiplatform\/app-shell/u,
    );

    // 4. Stale node_modules/.pnpm/lock.yaml for registry dependency
    installFakePnpmState(targetDir, {
      staleInstalledLock: (lock) => {
        lock.importers['.'].dependencies['@nimiplatform/sdk'].version = '0.1.0';
        return lock;
      },
    });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Installed Nimi package lock is stale: dependencies\.@nimiplatform\/sdk/u,
    );

    // 5. Missing node_modules/.modules.yaml
    rmSync(path.join(targetDir, 'node_modules'), { recursive: true, force: true });
    installFakePnpmState(targetDir, { skipModulesYaml: true });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /pnpm installation metadata is missing/u,
    );

    // 6. Stale local .tgz integrity between pnpm-lock.yaml and node_modules/.pnpm/lock.yaml
    mkdirSync(path.join(targetDir, 'local-packages'), { recursive: true });
    writeFileSync(path.join(targetDir, 'local-packages/app-shell.tgz'), 'fake-tgz');
    writeFileSync(
      path.join(targetDir, 'pnpm-workspace.yaml'),
      YAML.stringify({ overrides: { '@nimiplatform/app-shell': 'file:local-packages/app-shell.tgz' } }),
    );
    installFakePnpmState(targetDir, {
      localOverrides: {
        '@nimiplatform/app-shell': {
          tarball: 'file:local-packages/app-shell.tgz',
          version: stripRange(versions.appShellVersion),
          integrity: 'sha512-newIntegrity==',
        },
      },
      staleInstalledLock: (lock) => {
        lock.packages['@nimiplatform/app-shell@file:local-packages/app-shell.tgz'].resolution.integrity = 'sha512-oldIntegrity==';
        return lock;
      },
    });
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Local Nimi package installation is stale: @nimiplatform\/app-shell/u,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('.tgz local overrides are allowed in dev check/build and HARD-BLOCKED in check/build --production', async () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions } = createAndInitApp(tempRoot, { folder: 'tgz-gate-app' });
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.locales.en.summary = 'App testing local tgz gates.';
    writeFileSync(manifestPath, YAML.stringify(manifest, { lineWidth: 0 }));
    writeValidAppIcon(targetDir);

    mkdirSync(path.join(targetDir, 'local-packages'), { recursive: true });
    writeFileSync(path.join(targetDir, 'local-packages/app-shell.tgz'), 'fake-tgz-bytes');
    writeFileSync(
      path.join(targetDir, 'pnpm-workspace.yaml'),
      YAML.stringify({ overrides: { '@nimiplatform/app-shell': 'file:local-packages/app-shell.tgz' } }),
    );
    installFakePnpmState(targetDir, {
      localOverrides: {
        '@nimiplatform/app-shell': {
          tarball: 'file:local-packages/app-shell.tgz',
          version: stripRange(versions.appShellVersion),
        },
      },
    });

    const runners = makeRunners((dir) => {
      mkdirSync(path.join(dir, 'dist/renderer'), { recursive: true });
      writeFileSync(path.join(dir, 'dist/renderer/index.html'), '<!doctype html><html></html>\n');
      return { status: 0, stdout: '', stderr: '' };
    });

    // Dev check & build allow local .tgz overrides
    const devCheck = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(devCheck.ok, true);
    const devBuild = await buildAppProject(tempRoot, { dir: targetDir, json: true }, runners);
    assert.equal(devBuild.ok, true);

    // Production check & build hard-block local .tgz overrides
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, production: true, json: true }, versions, runners),
      /Production release preflight requires published registry dependencies/u,
    );
    await assert.rejects(
      () => buildAppProject(tempRoot, { dir: targetDir, production: true, json: true }, runners),
      /requires published Nimi dependencies/iu,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('retired legacy scaffold state files fail closed across every lifecycle command', async () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot, { folder: 'retired-state-app' });
    for (const retiredRel of [
      '.nimi/scaffold.lock.json',
      SCAFFOLD_RETIRED_INTENT_PATH,
      '.nimi/config/app-identity.yaml',
      '.nimi/config/build-profile.yaml',
      '.nimi/admission/submission.yaml',
      '.nimi/contracts/scaffold-boundary.yaml',
    ]) {
      const fullPath = path.join(targetDir, retiredRel);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, 'retired: true\n');
      assert.throws(() => syncAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners), /Retired legacy scaffold file is unsupported/u);
      assert.throws(() => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners), /Retired legacy scaffold file is unsupported/u);
      await assert.rejects(() => testAppProject(tempRoot, { dir: targetDir, json: true }, runners), /Retired legacy scaffold file is unsupported/u);
      await assert.rejects(() => buildAppProject(tempRoot, { dir: targetDir, json: true }, runners), /Retired legacy scaffold file is unsupported/u);
      rmSync(fullPath);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('init --adopt gives fork guidance only in human output and preserves the README', (t) => {
  const root = makeTempDir();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'existing-app');
  createApp(root, { dir, appId: 'acme.existing', carrier: 'managed-web', silent: true });
  installFakePnpmState(dir);
  const readme = '# Original project\r\n\r\nMaintained by the original author.\r\n';
  writeFileSync(path.join(dir, 'README.md'), readme);
  const cli = path.resolve(import.meta.dirname, '../bin/nimi-app.mjs');
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' });
  const notice = /independent fork.*upstream.*README.*unofficial.*maintains.*report issues/u;
  assert.doesNotMatch(run('init', '--dry-run'), notice);
  assert.match(run('init', '--adopt', '--dry-run'), notice);
  const preview = JSON.parse(run('init', '--adopt', '--dry-run', '--json'));
  assert.equal(preview.dryRun, true);
  assert.ok(!preview.changes.some((file) => file.path === 'README.md'));
  assert.equal(existsSync(path.join(dir, 'AGENTS.md')), false);
  assert.match(run('init', '--adopt'), notice);
  assert.doesNotMatch(run('sync'), notice);
  assert.equal(readFileSync(path.join(dir, 'README.md'), 'utf8'), readme);
});

test('adoptAppProject supports native apps with optional build.targets and build.test_command and rejects retired build_profile input', async () => {
  const tempRoot = makeTempDir();
  try {
    const versions = appScaffoldVersions();
    const targetDir = path.join(tempRoot, 'adopted-native');
    mkdirSync(path.join(targetDir, 'src'), { recursive: true });
    writeFileSync(path.join(targetDir, 'NIMI_APP.md'), '# Adopted Native App\n\nRuns on Nimi.\n');
    writeFileSync(path.join(targetDir, 'LICENSE'), 'Copyright (c) 2026 Existing Author\n');
    writeFileSync(path.join(targetDir, 'index.html'), '<!doctype html><html><body><nimi-shell></nimi-shell></body></html>\n');
    writeFileSync(path.join(targetDir, 'src/main.ts'), "import '@nimiplatform/app-shell/runtime';\nexport const ok = true;\n");
    writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({
      name: 'adopted-native',
      version: '1.0.0',
      private: true,
      license: 'MIT',
      type: 'module',
      packageManager: versions.packageManager,
      scripts: {
        'dev:renderer': 'vite --host 127.0.0.1 --port 1455 --strictPort',
        'build:electron': 'node -e "process.exit(0)"',
        'build:electron:production': 'node -e "process.exit(0)"',
      },
      dependencies: {
        '@nimiplatform/sdk': versions.sdkVersion,
        '@nimiplatform/app-shell': versions.appShellVersion,
        '@nimiplatform/kit': versions.kitVersion,
      },
      devDependencies: {
        '@nimiplatform/app-tools': versions.appToolsVersion,
        '@nimiplatform/nimi-coding': versions.nimicodingVersion,
      },
    }, null, 2));

    const manifestObj = {
      schema_version: 2,
      app_id: 'acme.adopted-native',
      profile: 'standalone',
      manifest_role: 'submitted-input',
      carriers: ['native'],
      locales: { en: { display_name: 'Adopted Native', summary: 'Existing Electron app.' } },
      app_access: ['runtime.consume', 'agent.body.pc', 'agent.embodiment'],
      embodiment_formats: ['glb'],
      accepts_pc_work_handoff: true,
      storage_policy: { kind: 'nimi-mediated-default' },
      local_development: { electron: { renderer_origin: 'http://127.0.0.1:1455' } },
    };

    // Retired build_profile in adoption --input is rejected
    const badInput = path.join(tempRoot, 'bad-adopt.json');
    writeFileSync(badInput, JSON.stringify({ manifest: manifestObj, build_profile: { targets: {} } }));
    assert.throws(
      () => adoptAppProject(tempRoot, { dir: targetDir, input: badInput, json: true }, versions, makeRunners()),
      /adoption input contains unsupported field: build_profile/u,
    );

    // Valid { manifest } adoption succeeds without creating a scaffold lock
    const goodInput = path.join(tempRoot, 'good-adopt.json');
    writeFileSync(goodInput, JSON.stringify({ manifest: manifestObj }));
    const adopted = adoptAppProject(tempRoot, { dir: targetDir, input: goodInput, json: true }, versions, makeRunners());
    assert.equal(adopted.ok, true);
    assert.equal(adopted.managed, false);
    const vite = path.join(targetDir, 'vite.config.ts');
    const viteSource = "export default { plugins: [{ name: 'custom' }] };\n";
    writeFileSync(vite, viteSource);
    syncAppProject(targetDir, {}, versions, makeRunners());
    assert.deepEqual(syncAppProject(targetDir, {}, versions, makeRunners()).synchronizedFiles, []);
    assert.equal(readFileSync(vite, 'utf8'), viteSource);
    const saved = YAML.parse(readFileSync(path.join(targetDir, 'nimi.app.yaml'), 'utf8'));
    assert.deepEqual(saved.embodiment_formats, ['glb']);
    assert.equal(saved.accepts_pc_work_handoff, true);
    assert.equal(existsSync(path.join(targetDir, SCAFFOLD_LOCK_PATH)), false);
    assert.equal(existsSync(path.join(targetDir, '.github/workflows/nimi-app-release.yml')), true);
    assert.equal(existsSync(path.join(targetDir, '.agents/skills/nimi-app-lifecycle/SKILL.md')), true);
    assert.equal(readFileSync(path.join(targetDir, 'LICENSE'), 'utf8'), 'Copyright (c) 2026 Existing Author\n');

    installFakePnpmState(targetDir);
    const checked = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, makeRunners());
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.targets, ['macos-aarch64', 'windows-x86_64']);

    // Optional build.test_command for native: testAppProject skips cleanly instead of failing
    const tested = await testAppProject(tempRoot, { dir: targetDir, json: true }, makeRunners());
    assert.equal(tested.ok, true);
    assert.equal(tested.skipped, true);
    assert.equal(tested.ownerCommand, null);

    // Optional build.targets for native: buildAppProject infers host Electron target & payload entry
    const isWin = process.platform === 'win32' && process.arch === 'x64';
    const isMac = process.platform === 'darwin' && process.arch === 'arm64';
    if (isWin || isMac) {
      const expectedTarget = isWin ? 'windows-x86_64' : 'macos-aarch64';
      const buildRunners = makeRunners((dir) => {
        if (isWin) {
          const exePath = path.join(dir, 'dist-electron-package/adopted-native-shell-win32-x64/adopted-native-shell.exe');
          mkdirSync(path.dirname(exePath), { recursive: true });
          writeFileSync(exePath, 'MZ');
        } else {
          const binPath = path.join(dir, 'dist-electron-package/adopted-native-shell-darwin-arm64/adopted-native-shell.app/Contents/MacOS/adopted-native-shell');
          mkdirSync(path.dirname(binPath), { recursive: true });
          writeFileSync(binPath, 'mach-o');
        }
        return { status: 0, stdout: '', stderr: '' };
      });
      const built = await buildAppProject(tempRoot, { dir: targetDir, json: true }, buildRunners);
      assert.equal(built.ok, true);
      assert.equal(built.target, expectedTarget);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('AST checks in checkAppProject enforce hard errors, emit non-blocking warnings, and allow third-party /api/* fetches', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot, { folder: 'ast-lifecycle-app' });
    const indexPath = path.join(targetDir, 'index.html');
    const mainPath = path.join(targetDir, 'src/main.ts');
    const origIndex = readFileSync(indexPath, 'utf8');
    const origMain = readFileSync(mainPath, 'utf8');

    // 1. Third-party relative /api/* fetches and WebSocket pass with ZERO errors or warnings
    writeFileSync(mainPath, `${origMain}\nexport async function load() { await fetch('/api/items'); new WebSocket('/ws/live'); }\n`);
    const clean = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(clean.ok, true);
    assert.deepEqual(clean.warnings, []);

    // 2. Hard error on <nimi-model-pill slot="main">
    writeFileSync(indexPath, origIndex.replace('<nimi-shell></nimi-shell>', '<nimi-shell></nimi-shell><nimi-model-pill slot="main"></nimi-model-pill>'));
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App AST check failed.*slot-id/u,
    );
    writeFileSync(indexPath, origIndex.replace('</body>', '<nimi-status-pill></nimi-status-pill></body>'));
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App AST check failed.*retired <nimi-status-pill>.*Nimi Center/u,
    );
    writeFileSync(indexPath, origIndex);

    // 3. Hard error on @nimiplatform/app-shell/runtime inside managed-web
    writeFileSync(mainPath, `import '@nimiplatform/app-shell/runtime';\n${origMain}`);
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App AST check failed.*@nimiplatform\/app-shell\/runtime/u,
    );

    // 4. Hard error on deleted legacy SDK/Kit symbols (NimiAppClient)
    writeFileSync(mainPath, `import { NimiAppClient } from '@nimiplatform/sdk';\nvoid NimiAppClient;\n`);
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App AST check failed.*NimiAppClient/u,
    );

    // 5. Warning (surface_tone_mismatch) does NOT fail checkAppProject, and hub-managed ai_slots do NOT warn
    writeFileSync(mainPath, origMain);
    const manifestPath = path.join(targetDir, 'nimi.app.yaml');
    const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'));
    manifest.surface_tone = 'dark';
    manifest.ai_slots.push({ slot_id: 'embed_slot', capability_contract: 'text.embed' });
    writeFileSync(manifestPath, YAML.stringify(manifest, { lineWidth: 0 }));
    writeFileSync(indexPath, origIndex.replace('body {', 'body { background: #ffffff;'));
    const withWarnings = checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(withWarnings.ok, true);
    const codes = withWarnings.warnings.map((w) => w.code);
    assert.equal(codes.includes('unused_ai_slot'), false);
    assert.ok(codes.includes('surface_tone_mismatch'), `expected surface_tone_mismatch warning, got: ${JSON.stringify(codes)}`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('sync preserves App-owned registry ranges, and check retains the release guards', () => {
  const tempRoot = makeTempDir();
  try {
    const { targetDir, versions, runners } = createAndInitApp(tempRoot, { folder: 'guard-app' });

    const pkgPath = path.join(targetDir, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.dependencies = {
      '@nimiplatform/sdk': '^0.25.0',
      '@nimiplatform/app-shell': '^1.0.0',
      '@nimiplatform/kit': '1.0.0',
    };
    pkg.packageManager = 'pnpm@10.34.7';
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    const lockPath = path.join(targetDir, SCAFFOLD_LOCK_PATH);
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    lock.dependencyMatrix = { npm: { '@nimiplatform/sdk': versions.sdkVersion } };
    writeFileSync(lockPath, JSON.stringify(lock));

    const preview = syncAppProject(tempRoot, { dir: targetDir, dryRun: true, json: true }, versions, runners);
    assert.deepEqual(preview.dependencyChanges, []);
    const synced = syncAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners);
    assert.equal(synced.ok, true);
    const syncedPkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    assert.deepEqual(syncedPkg.dependencies, pkg.dependencies);
    assert.equal(syncedPkg.packageManager, 'pnpm@10.34.7');
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(lockPath, 'utf8')), 'dependencyMatrix'), false);
    installFakePnpmState(targetDir);
    assert.equal(checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners).ok, true);

    // 2. Parallel GitHub release workflow is rejected
    const parallelWorkflow = path.join(targetDir, '.github/workflows/custom-release.yml');
    writeFileSync(parallelWorkflow, 'name: custom\non: push\njobs:\n  pub:\n    runs-on: ubuntu-latest\n    steps:\n      - run: gh release create v1.0.0\n');
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /Parallel App production workflow is forbidden/u,
    );
    rmSync(parallelWorkflow);

    // 3. App-local scripts/pack.mjs is forbidden
    mkdirSync(path.join(targetDir, 'scripts'), { recursive: true });
    writeFileSync(path.join(targetDir, 'scripts/pack.mjs'), 'console.log("bypass");\n');
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /App-local scripts\/pack\.mjs is forbidden/u,
    );
    rmSync(path.join(targetDir, 'scripts/pack.mjs'));

    // 4. Retired doctor script fails check
    const retiredPkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    retiredPkg.scripts.doctor = 'nimi-app doctor';
    writeFileSync(pkgPath, `${JSON.stringify(retiredPkg, null, 2)}\n`);
    assert.throws(
      () => checkAppProject(tempRoot, { dir: targetDir, json: true }, versions, runners),
      /retains a retired nimi-app command/u,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
