import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { npmDependencyFloor, npmPublicationTag, requireComponentVersion } from './release/component-version.mjs';
import test from 'node:test';
import { CI_LANES, selectCiScope, assertCiResults } from './lib/ci-scope.mjs';
import { discoverScriptTests } from './run-script-tests.mjs';

test('Runtime-only changes retain Linux checks without building unrelated Apps', () => {
  const scope = selectCiScope(['runtime/go.mod', 'runtime/go.sum']);
  assert.equal(scope.runtime_changed, true);
  assert.equal(scope.workspace_changed, false);
  assert.equal(scope.desktop_changed, false);
  assert.equal(scope.kit_native_changed, false);
  assert.equal(scope.authority_changed, false);
});

test('published installers select both storefront consumers without expanding unrelated lanes', () => {
  const snapshot = 'config/published-installers.json';
  const scope = selectCiScope([snapshot]);
  assert.deepEqual(scope.workspace_filters, ['./apps/web', './apps/hosted-web']);
  assert.equal(scope.docs_changed, true);
  for (const flag of ['kit_changed', 'sdk_changed', 'runtime_changed', 'remote_clients_changed',
    'desktop_changed', 'native_runtime_changed', 'windows_runtime_changed', 'connector_auth_changed']) {
    assert.equal(scope[flag], false, flag);
  }
  const mixed = selectCiScope([snapshot, 'runtime/go.mod', 'apps/harness/src/main.tsx']);
  assert.equal(mixed.runtime_changed, true);
  assert.deepEqual(mixed.workspace_filters, ['./apps/web', './apps/hosted-web', './apps/harness', './apps/desktop']);
  assert.ok(selectCiScope([snapshot, 'config/unknown-surface.json']).workspace_filters.includes('*'));

  for (const webPortalFile of [
    'config/creative-public-web.json',
    'scripts/release/compose-official-web.mjs',
  ]) {
    const webLockScope = selectCiScope([webPortalFile]);
    assert.deepEqual(webLockScope.workspace_filters, ['./apps/web'], webPortalFile);
    assert.equal(webLockScope.runtime_changed, false, webPortalFile);
    assert.equal(webLockScope.desktop_changed, false, webPortalFile);
    assert.equal(webLockScope.kit_native_changed, false, webPortalFile);
  }
});

test('connector auth inputs, generators and both language projections select the installed drift gates', () => {
  for (const path of [
    'config/runtime-connector-auth-profiles.yaml',
    'config/sdks-connector-auth-acquisition-profiles.yaml',
    'scripts/generate-runtime-connector-auth-profiles.mjs',
    'scripts/generate-sdk-connector-auth-acquisition-profiles.mjs',
    'runtime/internal/services/connector/auth_profiles.generated.go',
    'sdks/typescript/runtime/connector-auth-profiles.generated.ts',
    'sdks/typescript/runtime/connector-auth-acquisition-profiles.generated.ts',
  ]) {
    const scope = selectCiScope([path]);
    assert.equal(scope.core_changed && scope.connector_auth_changed, true, path);
    if (path.startsWith('scripts/')) assert.deepEqual(scope.workspace_filters, [], path);
  }
  assert.equal(selectCiScope([], { full: true }).connector_auth_changed, true);
  const { jobs } = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  assert.equal(jobs.changes.outputs.connector_auth_changed, '${{ steps.detect.outputs.connector_auth_changed }}');
  const gates = jobs['core-static'].steps.filter(step => step.if?.includes('connector_auth_changed')).map(step => step.run).join('\n');
  assert.match(gates, /pnpm check:runtime-connector-auth-profile-drift/u);
  assert.match(gates, /pnpm check:sdk-connector-auth-acquisition-profile-drift/u);
});

test('SDK changes exercise adapter upstream compatibility once in workspace regression', () => {
  const adapter = JSON.parse(readFileSync(new URL('../sdks/typescript/adapters/vercel-ai/package.json', import.meta.url), 'utf8'));
  assert.equal(adapter.devDependencies['@nimiplatform/sdk'], 'workspace:*');
  assert.match(adapter.scripts.test, /\bvercel-ai\.upstream-compat\.test\.ts\b/u);
  for (const file of ['sdks/typescript/runtime/index.ts', 'sdks/typescript/adapters/vercel-ai/index.ts', 'pnpm-lock.yaml']) {
    assert.ok(selectCiScope([file]).workspace_filters.includes('...@nimiplatform/sdk'), file);
  }
  const { jobs } = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  assert.equal(jobs['sdk-quality'].steps.some(step => step.run?.includes('test:sdks-adapters:upstream')), false);
});

test('App source selects its own workspace while documentation does not select code', () => {
  const app = selectCiScope(['apps/desktop/src-electron/main.ts']);
  assert.deepEqual(app.workspace_filters, ['./apps/desktop']);
  assert.equal(app.kit_native_changed, false);
  const docs = selectCiScope(['docs/avatar/index.md', 'apps/desktop/AGENTS.md']);
  assert.equal(docs.docs_changed, true);
  assert.equal(docs.workspace_changed, false);
  assert.equal(docs.desktop_changed, false);
});

test('Kit and SDK contracts select pnpm consumers and the source-copy App Tools consumer', () => {
  const kit = selectCiScope(['kit/features/chat/src/types.ts']);
  assert.deepEqual(kit.workspace_filters, ['...@nimiplatform/kit', '@nimiplatform/app-tools']);
  assert.equal(kit.kit_changed, true);
  assert.equal(kit.runtime_changed, false);
  const sdk = selectCiScope(['sdks/typescript/core/runtime/client.ts']);
  assert.ok(sdk.workspace_filters.includes('...@nimiplatform/sdk'));
  assert.equal(sdk.sdk_changed, true);
  assert.equal(sdk.kit_changed, true);
  assert.ok(selectCiScope(['apps/lab/src/lab/view.tsx']).workspace_filters.includes('@nimiplatform/app-tools'));
});

test('SDK generator and conformance sources select typed-core behavior without unrelated native lanes', () => {
  for (const file of [
    'sdks/conformance/behavior/typescript.ts',
    'sdks/generators/generate.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.sdk_changed, true, file);
    assert.equal(scope.sdk_conformance_changed, true, file);
    assert.equal(scope.runtime_changed, false, file);
    assert.equal(scope.kit_native_changed, false, file);
  }
  const docs = selectCiScope(['sdks/README.md']);
  assert.equal(docs.sdk_conformance_changed, false);
  assert.equal(docs.docs_changed, true);
});

test('native and proto changes retain their supported platform checks', () => {
  const native = selectCiScope(['kit/shell/protected-local/src/lib.rs']);
  assert.equal(native.kit_native_changed, true);
  assert.equal(native.desktop_changed, true);
  assert.equal(native.macos_host_changed, true);
  const nodeBinding = selectCiScope(['kit/shell/protected-local-node/src/lib.rs']);
  assert.equal(nodeBinding.kit_native_changed, true);
  assert.equal(nodeBinding.macos_carrier_changed, true);
  assert.equal(nodeBinding.macos_host_changed, true);
  for (const file of [
    'kit/shell/electron/src/main/harness-security-host.ts',
    'kit/shell/electron/test/agent-session-protected-smoke.test.ts',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.kit_changed, true, file);
    assert.equal(scope.kit_native_changed, true, file);
  }
  const proto = selectCiScope(['proto/runtime/v1/model.proto']);
  for (const flag of ['proto_changed', 'sdk_changed', 'runtime_changed', 'kit_native_changed', 'desktop_changed', 'macos_host_changed']) {
    assert.equal(proto[flag], true, flag);
  }
  for (const file of [
    'runtime/proto/runtime-v1.baseline.json',
    'scripts/proto-breaking.test.mjs',
    'scripts/proto-baseline-refresh.mjs',
    'scripts/lib/proto-wire-baseline.mjs',
  ]) assert.equal(selectCiScope([file]).proto_changed, true, file);
});

test('native jobs follow their owners; portable Electron host checks follow the selected workspace', () => {
  const macJobs = paths => {
    const scope = selectCiScope(paths);
    return CI_LANES['macos-platform-tests'].some(flag => scope[flag]);
  };
  for (const file of [
    'runtime/internal/protectedlocal/local_app_revalidation_darwin.go',
    'runtime/internal/services/localservice/model_object_store.go',
    'kit/shell/protected-local-node/src/local_app.rs',
    'kit/shell/electron/src/main/app-host-profile.ts',
    'apps/desktop/src-electron/support-logs-host.ts',
    'scripts/doctor-dev.mjs',
  ]) assert.equal(macJobs([file]), true, file);
  for (const file of ['apps/web/src/view.tsx', 'apps/harness/src/product/conversations.tsx', 'apps/desktop/AGENTS.md']) {
    assert.equal(macJobs([file]), false, file);
  }
  for (const app of ['harness', 'lab']) {
    const files = [`apps/${app}/src-electron/main.ts`];
    assert.ok(selectCiScope(files).workspace_filters.includes(`./apps/${app}`));
    assert.equal(macJobs(files), false);
  }
  const needs = successfulResults(['kit/shell/electron/src/main/app-host-profile.ts']);
  assert.throws(() => assertCiResults({ ...needs, 'macos-platform-tests': { result: 'skipped' } }), /macos-platform-tests/u);
});

test('the shipping updater and compiler inputs select the credential-free Apple Silicon build', () => {
  for (const file of [
    'apps/desktop/macos/product-updater/main.swift', 'apps/desktop/scripts/build-macos-product-updater.mjs',
    'apps/desktop/scripts/lib/macos-release-process.mjs', 'apps/desktop/scripts/lib/release-source-maps.mjs',
    'config/product-update-policy.mjs',
  ]) assert.equal(selectCiScope([file]).macos_updater_changed, true, file);
  const swift = ['apps/desktop/macos/product-updater/main.swift'];
  const scope = selectCiScope(swift);
  assert.equal(CI_LANES['macos-platform-tests'].some(flag => scope[flag]), false);
  assert.equal(selectCiScope(['apps/web/src/account-foundation.css']).macos_updater_changed, false);
  assert.throws(() => assertCiResults({ ...successfulResults(swift), 'macos-updater-build': { result: 'skipped' } }), /macos-updater-build/u);
});

test('signed macOS candidates are built manually for one source and default to local acceptance', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/build-macos-production.yml', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  const { inputs } = workflow.on.workflow_dispatch;
  assert.deepEqual(Object.keys(inputs).sort(), ['realm_target', 'source_ref']);
  assert.equal(inputs.realm_target.default, 'local-acceptance');
  assert.deepEqual(inputs.realm_target.options.toSorted(), ['local-acceptance', 'production']);
  const { security, candidate } = workflow.jobs;
  assert.equal(security.with.component, 'product');
  assert.equal(security.with.source_ref, candidate.env.SOURCE_SHA);
  assert.equal(candidate.env.REALM_TARGET, '${{ inputs.realm_target }}');
});

test('Web generator inputs, shared TypeScript config and lockfile reach their consumers', () => {
  const componentDocs = selectCiScope(['kit/CHANGELOG.md', 'sdks/typescript/CHANGELOG.md']);
  assert.equal(componentDocs.docs_changed, true);
  assert.equal(componentDocs.workspace_changed, false);
  const catalog = selectCiScope(['runtime/catalog/cloud/xai.yaml']);
  assert.equal(catalog.workspace_filters.includes('./apps/web'), false);
  assert.equal(catalog.runtime_changed, true);
  assert.equal(catalog.native_runtime_changed || catalog.windows_runtime_changed, false);
  assert.equal(selectCiScope(['tsconfig.json']).sdk_changed, true);
  const lock = selectCiScope(['pnpm-lock.yaml']);
  for (const flags of Object.values(CI_LANES)) assert.ok([flags].flat().some(flag => lock[flag]));
  assert.equal(lock.kit_windows_package_changed && lock.kit_macos_package_changed, true);
});

test('authority and shared command changes retain complete checks, workflow-only changes retain lint', () => {
  assert.equal(selectCiScope(['.nimi/spec/platform/core.authority.md']).authority_changed, true);
  assert.equal(selectCiScope(['scripts/run-runtime-go-tests.mjs']).runtime_changed, true);
  assert.equal(selectCiScope(['scripts/lib/ci-scope.mjs']).scripts_changed, true);
  assert.equal(selectCiScope(['.github/workflows/security.yml']).core_changed, true);
  const full = selectCiScope([], { full: true });
  for (const flag of Object.values(CI_LANES).flat()) assert.equal(full[flag], true, flag);
});

function successfulResults(files) {
  const scope = selectCiScope(files);
  return {
    changes: { result: 'success', outputs: Object.fromEntries(Object.entries(scope).map(([key, value]) => [key, JSON.stringify(value)])) },
    ...Object.fromEntries(Object.entries(CI_LANES).map(([lane, flags]) => [lane, { result: [flags].flat().some((flag) => scope[flag]) ? 'success' : 'skipped' }])),
  };
}

test('only expected unselected lanes may be skipped; selector and required-lane failures remain failures', () => {
  const needs = successfulResults(['runtime/go.mod']);
  assert.doesNotThrow(() => assertCiResults(needs));
  for (const result of ['skipped', 'failure', 'cancelled', undefined]) {
    assert.throws(() => assertCiResults({ ...needs, 'runtime-quality': { result } }), /runtime-quality/u);
  }
  assert.throws(() => assertCiResults({ ...needs, changes: { result: 'failure' } }), /selection/u);
  assert.throws(() => assertCiResults({ ...needs, changes: { result: 'success', outputs: {} } }), /selection/u);
});

test('known check-only and methodology changes do not rebuild product workspaces', () => {
  for (const file of ['scripts/check-eol-noise.mjs', 'scripts/check-text-encoding-gate.mjs', 'scripts/lib/text-encoding-gate.mjs', '.nimi/methodology/authority-authoring.yaml', '.nimi/config/authority-verifiers.yaml']) {
    const scope = selectCiScope([file]);
    assert.equal(scope.core_changed, true, file);
    assert.equal(scope.workspace_changed, false, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }
  assert(selectCiScope(['scripts/lib/unknown-build-helper.mjs']).workspace_filters.includes('*'));
  assert(selectCiScope(['.nimi/spec/harness/assistant.authority.yaml']).workspace_filters.includes('*'));
});

test('Windows Runtime and App Tools changes select the native Windows lane', () => {
  for (const file of [
    'runtime/internal/protectedlocal/windows_pipe.go',
    'runtime/tools/prepare-source-partitions/main.go',
    'scripts/install-windows-runtime-service.ps1',
    'scripts/accept-runtime-fixed-service.mjs',
    'scripts/lib/windows-powershell.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.windows_runtime_changed, true, file);
    assert.equal(scope.windows_app_tools_changed, false, file);
  }
  const appTools = selectCiScope(['app-tools/lib/app-scaffold.mjs']);
  assert.equal(appTools.windows_app_tools_changed, true);
  assert.equal(appTools.windows_runtime_changed, false);
  for (const file of ['apps/web/src/view.tsx', 'kit/features/chat/src/types.ts', 'docs/index.md']) {
    const scope = selectCiScope([file]);
    assert.equal(scope.windows_runtime_changed || scope.windows_app_tools_changed, false, file);
  }
  const needs = successfulResults(['scripts/install-windows-runtime-service.ps1']);
  assert.doesNotThrow(() => assertCiResults(needs));
  assert.throws(() => assertCiResults({ ...needs, 'windows-runtime-tests': { result: 'skipped' } }), /windows-runtime-tests/u);
  const unselected = successfulResults(['apps/web/src/view.tsx']);
  assert.throws(() => assertCiResults({ ...unselected, 'windows-runtime-tests': { result: 'success' } }), /windows-runtime-tests/u);
});

test('Desktop Electron layout inputs select the native Desktop check', () => {
  for (const file of [
    'apps/desktop/test/electron-local-ai-host-layout.test.mjs',
    'apps/harness/nimi.app.yaml',
    'app-tools/lib/app-manifest-v2.mjs',
    'kit/shell/electron/src/main/index.ts',
  ]) {
    assert.equal(selectCiScope([file]).desktop_changed, true, file);
  }
  for (const file of [
    'apps/harness/src/product/conversations.tsx',
    'apps/harness/src-electron/engine-worker.ts',
    'apps/harness/scripts/bundle-electron-preload.mjs',
  ]) {
    const bundled = selectCiScope([file]);
    assert.equal(bundled.desktop_changed, true, file);
    assert.deepEqual(bundled.workspace_filters, ['./apps/harness', './apps/desktop'], file);
  }
  const packaging = selectCiScope(['apps/desktop/scripts/lib/home-harness.mjs']);
  assert.equal(packaging.desktop_changed && packaging.macos_host_changed, true);
  assert.deepEqual(packaging.workspace_filters, ['./apps/desktop']);
  assert.deepEqual(selectCiScope(['app-tools/lib/app-icons.mjs']).workspace_filters,
    ['@nimiplatform/app-tools', './apps/harness', './apps/desktop']);
});

test('SDK and adapter changes compile the SDK examples; example edits run the docs gate', async () => {
  const { readFile } = await import('node:fs/promises');
  const examples = JSON.parse(await readFile(new URL('../examples/package.json', import.meta.url), 'utf8'));
  // The workspace lane runs each selected package's `test`; SDK consumers
  // include the examples package, whose test is its compile gate.
  assert.equal(examples.dependencies['@nimiplatform/sdk'], 'workspace:*');
  assert.match(examples.scripts.test, /\bpnpm run check\b/u);
  assert.match(examples.scripts.check, /\btsc -p tsconfig\.json --noEmit\b/u);
  for (const file of ['sdks/typescript/core/app/local-app-runtime-platform.ts', 'sdks/typescript/adapters/vercel-ai/index.ts']) {
    const scope = selectCiScope([file]);
    assert.equal(scope.workspace_changed, true, file);
    assert.ok(scope.workspace_filters.includes('...@nimiplatform/sdk'), file);
  }
  const edited = selectCiScope(['examples/sdk/01-first-call.ts']);
  assert.equal(edited.docs_changed, true);
});

test('remote client checks follow shared contracts and mapped guides without every prose edit', () => {
  assert.equal(selectCiScope(['docs/avatar/index.md'], { docsReviewTargets: ['docs/avatar/index.md'] }).remote_clients_changed, false);
  for (const page of ['platform/index', 'platform/protocol', 'build/kit-ui', 'build/app-shell', 'ship/web-and-mobile']) {
    for (const prefix of ['docs/', 'docs/zh/']) {
      const file = prefix + page + '.md';
      assert.equal(selectCiScope([file], { docsReviewTargets: [file] }).remote_clients_changed, true, file);
    }
  }
  for (const file of ['sdks/typescript/runtime/remote.ts', 'kit/auth/src/app/mobile.ts', 'examples/remote-runtime-web/src/client.ts']) {
    const scope = selectCiScope([file]);
    assert.equal(scope.docs_changed, true);
    assert.equal(scope.remote_clients_changed, true);
  }
  const scope = selectCiScope(['.nimi/spec/runtime/remote-access.authority.yaml'], { docsReviewTargets: ['docs/sdk/runtime-client.md'] });
  assert.equal(scope.remote_clients_changed, true);
});

test('public entry checks follow diagram and catalog changes', () => {
  for (const file of ['.cursorrules', '.nimi/methodology/authority-authoring.yaml',
    '.nimi/spec/runtime/service-operations.authority.yaml', 'scripts/source-boundary-checks.test.mjs',
    'assets/readme/readme-workflow-en.svg', 'config/platform-canonical-capability-catalog.yaml',
    'config/runtime-provider-capabilities.yaml', 'package.json']) {
    assert.equal(selectCiScope([file]).docs_changed, true, file);
  }
});

test('docs checks run when their own scripts change', () => {
  const preparation = selectCiScope(['scripts/prepare-docs-mobile-reference.mjs']);
  assert.equal(preparation.docs_changed, true);
  assert.equal(preparation.remote_clients_changed, true);

  for (const file of ['config/docs-engineering-basis.json', 'scripts/check-docs-source.mjs', 'scripts/docs-source.test.mjs', 'scripts/public-entrypoints.test.mjs', 'scripts/ci-scope.test.mjs', 'scripts/lib/docs-source.mjs']) {
    const scope = selectCiScope([file]);
    assert.equal(scope.docs_changed, true, file);
    assert.equal(scope.remote_clients_changed, false, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }
});

test('the required workspace suite covers the focused documentation and boundary tests on mixed changes', () => {
  const { jobs } = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  const suite = new Set(discoverScriptTests().nodeTests);
  for (const job of ['docs-contract', 'core-static']) {
    const checks = jobs[job].steps.flatMap(step => step.run?.match(/scripts\/[\w./-]+\.test\.mjs/gu) ?? []);
    assert.ok(checks.length > 0);
    for (const file of checks) assert.ok(suite.has(path.resolve(import.meta.dirname, '..', file)), file);
  }
  const docs = 'scripts/docs-source.test.mjs';
  assert.equal(selectCiScope([docs]).workspace_changed, false);
  const mixed = successfulResults([docs, 'apps/web/src/auth/account-partner.tsx']);
  assert.equal(mixed.changes.outputs.scripts_changed, 'true');
  assert.equal(mixed['docs-contract'].result, 'success');
  assert.equal(mixed['workspace-regression'].result, 'success');
  mixed['workspace-regression'].result = 'skipped';
  assert.throws(() => assertCiResults(mixed), /workspace-regression/u);
});

test('private SDK unit tests run the SDK suite and public testing changes retain consumers', () => {
  const testPath = 'sdks/typescript/core/app/local-app-conversation-quote.test.ts';
  assert.deepEqual(selectCiScope([testPath]).workspace_filters, ['@nimiplatform/sdk']);
  assert.equal(selectCiScope([testPath]).sdk_changed, false);
  assert.equal(selectCiScope([testPath]).remote_clients_changed, false);
  assert.deepEqual(selectCiScope(['scripts/ci-scope.test.mjs']).workspace_filters, []);
  const needs = successfulResults([testPath]);
  assert.throws(() => assertCiResults({ ...needs, 'workspace-regression': { result: 'failure' } }), /workspace-regression/u);
  assert.equal(selectCiScope([testPath, 'sdks/typescript/testing/index.ts']).sdk_changed, true);
});

test('component validation across the full PR follows both sides of a rename', () => {
  const releases = ['release', 'release-kit', 'release-app-tools', 'release-sdk-adapter-vercel-ai'].map(name =>
    parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8')));
  function selectedWorkflows(paths) {
    return releases.filter(workflow =>
      paths.some(file => workflow.on.pull_request.paths.reduce((include, glob) => {
        const negative = glob.startsWith('!');
        return path.posix.matchesGlob(file, negative ? glob.slice(1) : glob) ? !negative : include;
      }, false))).map(workflow => workflow.name);
  }
  const unit = 'sdks/typescript/core/app/local-app-conversation-quote.test.ts';
  assert.deepEqual(selectedWorkflows([unit]), []);
  assert.deepEqual(selectedWorkflows(['scripts/ci-scope.test.mjs']), []);
  for (const securityOnly of [
    '.github/workflows/release-security.yml',
    'scripts/lib/secret-scan-scope.mjs',
    'scripts/lib/secret-scan-result.mjs',
    'scripts/check-secrets.mjs',
    '.secrets.baseline',
  ]) {
    assert.deepEqual(selectedWorkflows([securityOnly]), [], securityOnly);
  }
  for (const paths of [
    ['sdks/typescript/core/app/old.ts', unit],
    [unit, 'sdks/typescript/core/app/new.ts'],
    ['sdks/typescript/testing/index.ts'],
  ]) {
    assert.deepEqual(selectedWorkflows(paths), ['release', 'release-kit', 'release-sdk-adapter-vercel-ai']);
    const scope = selectCiScope(paths);
    assert.equal(scope.kit_macos_package_changed || scope.kit_windows_package_changed, false);
  }
  for (const [file, mac, win] of [
    ['kit/shell/protected-local/src/lib.rs', true, true],
    ['kit/shell/protected-local-node/npm/darwin-arm64/package.json', true, false],
    ['kit/shell/protected-local-node/scripts/build-windows-x64-package.mjs', false, true],
    ['kit/features/chat/src/types.ts', false, false],
  ]) {
    assert.ok(selectedWorkflows([file]).includes('release-kit'));
    const scope = selectCiScope([file]);
    assert.equal(scope.kit_macos_package_changed, mac, file);
    assert.equal(scope.kit_windows_package_changed, win, file);
  }
  for (const w of releases) assert.deepEqual(w.on.push.tags.length, 1);
});

test('candidate version admission is limited to stable and canonical rc versions', () => {
  assert.equal(requireComponentVersion('1.2.3', false), '1.2.3');
  assert.equal(requireComponentVersion('1.2.3-rc.7', true), '1.2.3-rc.7');
  for (const version of ['1.2.3-rc.07', '1.2.3-beta.1', 'v1.2.3', '']) assert.throws(() => requireComponentVersion(version, true));
  assert.throws(() => requireComponentVersion('1.2.3-rc.7', false));
});

test('RC component publication selects pre and keeps stable dependency checks', () => {
  assert.equal(npmPublicationTag('1.2.3-rc.4'), 'pre');
  assert.equal(npmPublicationTag('1.2.3'), 'latest');
  assert.equal(npmPublicationTag('0.12.4', 'maintenance-0.12'), 'maintenance-0.12');
  assert.equal(npmDependencyFloor('1.2.3-rc.4', '^1.0.0-rc.2'), '1.0.0-rc.2');
  assert.throws(() => npmDependencyFloor('1.2.3', '^1.0.0-rc.2'));
  assert.throws(() => npmDependencyFloor('1.2.3-rc.4', 'latest'));
});

test('first-party protected profiles and public account token gates match real inputs and activate core-static', () => {
  for (const file of [
    'config/runtime-first-party-protected-runtime-profiles.yaml',
    'proto/runtime/v1/agent_session.proto',
    'sdks/generators/lib/runtime-proto.mjs',
    'sdks/generators/lib/context.mjs',
    'scripts/generate-first-party-protected-runtime-profiles.mjs',
    'scripts/generate-first-party-protected-runtime-profiles.test.mjs',
    'scripts/lib/first-party-protected-runtime-profile-compiler.mjs',
    'runtime/internal/protectedlocal/first_party_profiles_generated.go',
    'kit/shell/protected-local/src/first_party_profiles_generated.rs',
    'kit/shell/electron/src/main/first-party-protected-runtime-profiles.generated.ts',
    'sdks/typescript/runtime/first-party-protected-runtime-profiles.generated.ts',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.first_party_protected_profiles_changed, true, file);
    assert.equal(scope.core_changed, true, file);
  }
  assert.equal(selectCiScope(['runtime/internal/protectedlocal/local_app_revalidation_darwin.go']).first_party_protected_profiles_changed, false);

  for (const file of [
    'proto/runtime/v1/account.proto',
    'runtime/gen/runtime/v1/account.pb.go',
    'runtime/internal/services/account/service.go',
    'runtime/internal/grpcserver/server.go',
    'sdks/typescript/core-generated/runtime-client.ts',
    'sdks/typescript/runtime/client.ts',
    'kit/core/src/index.ts',
    'apps/web/src/account-main.tsx',
    'scripts/check-no-public-runtime-account-token.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.public_account_token_changed, true, file);
    assert.equal(scope.core_changed, true, file);
  }
});

test('confirmed single-domain scripts avoid full workspace fan-out while preserving expected consumers', () => {
  for (const file of [
    'scripts/check-docs-source.mjs',
    'scripts/docs-source.test.mjs',
    'scripts/lib/docs-source.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.docs_changed, true, file);
    assert.equal(scope.core_changed, true, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }

  const profileCompiler = selectCiScope(['scripts/lib/first-party-protected-runtime-profile-compiler.mjs']);
  assert.equal(profileCompiler.first_party_protected_profiles_changed, true);
  assert.equal(profileCompiler.core_changed, true);
  assert.deepEqual(profileCompiler.workspace_filters, []);

  for (const file of [
    'scripts/check-no-app-realm-rest-bypass.mjs',
    'scripts/source-boundary-checks.test.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.source_boundary_checks_changed, true, file);
    assert.equal(scope.core_changed, true, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }

  for (const file of [
    'scripts/check-no-absolute-user-paths.mjs',
    'scripts/check-install-script-smoke.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.docs_changed, true, file);
    assert.equal(scope.core_changed, true, file);
    assert.equal(scope.remote_clients_changed, false, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }

  for (const file of [
    'scripts/generate-runtime-realm-broker-policy.mjs',
    'scripts/check-no-private-repo-topology.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.core_changed, true, file);
    assert.equal(scope.scripts_changed, true, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }

  for (const file of [
    'scripts/check-runtime-import-boundary.mjs',
    'scripts/check-runtime-catalog-drift.mjs',
    'scripts/generate-managed-image-backend-packages.mjs',
    'scripts/generate-managed-image-backend-packages.test.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.runtime_changed, true, file);
    assert.equal(scope.core_changed, true, file);
    assert.equal(scope.native_runtime_changed, false, file);
    assert.equal(scope.windows_runtime_changed, false, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }

  for (const file of [
    'scripts/check-sdk-vnext-public-surface-smoke.mjs',
    'scripts/check-platform-catalog-drift.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.sdk_changed, true, file);
    assert.equal(scope.core_changed, true, file);
    assert.equal(scope.kit_changed, false, file);
    assert.equal(scope.docs_changed, false, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }

  for (const file of [
    'scripts/check-nimi-kit.mjs',
    'scripts/check-kit-feature-adapter-boundary.mjs',
    'scripts/check-kit-ui-consistency.mjs',
    'scripts/check-kit-package-dist.mjs',
    'scripts/check-canonical-capability-catalog.mjs',
    'scripts/generate-nimi-design-md.mjs',
  ]) {
    const scope = selectCiScope([file]);
    assert.equal(scope.kit_changed, true, file);
    assert.equal(scope.core_changed, true, file);
    assert.equal(scope.sdk_changed, false, file);
    assert.equal(scope.docs_changed, false, file);
    assert.deepEqual(scope.workspace_filters, [], file);
  }

  // Desktop shell-ui authority has Kit and SDK consumers; keep broad coverage.
  const shellUiSpec = selectCiScope(['.nimi/spec/desktop/shell-ui.authority.yaml']);
  assert.equal(shellUiSpec.authority_changed, true);
  assert.ok(shellUiSpec.workspace_filters.includes('*'));
});

test('a change to either Home binding exercises both hosts and shared product views', () => {
  for (const file of [
    'apps/web/src/auth/account-overview.tsx',
    'apps/web/src/auth/account-partner.tsx',
    'apps/web/src/auth/account-messages-sources.ts',
    'apps/web/src/auth/account-connect.tsx',
    'apps/web/src/auth/web-account-page.tsx',
    'apps/web/src/shared/download-content.tsx',
    'apps/desktop/src/shell/renderer/main.tsx',
    'apps/desktop/src/shell/renderer/features/chat/home-partner-conversation.tsx',
    'apps/desktop/src/shell/renderer/app-shell/providers/app-providers.tsx',
    'apps/web/src/auth/account-center-layout.tsx',
    'apps/web/src/auth/web-app-entry.ts',
    'apps/web/src/auth/account-manager-session.tsx',
    'apps/web/src/auth/account-friends.tsx',
    'apps/web/src/auth/account-profile.tsx',
    'apps/web/src/auth/account-privacy.tsx',
    'apps/web/src/account-foundation.css',
    'apps/desktop/src/shell/renderer/features/settings/settings-panel-body.tsx',
    'apps/desktop/src/shell/renderer/features/profile/public-profile-editor.tsx',
    'apps/desktop/src/shell/renderer/features/relationship/human-contacts-panel.tsx',
    'apps/desktop/src/shell/renderer/features/source-detail/source-detail-character-content.tsx',
    'apps/desktop/src-electron/storefront-directory-host.ts',
    'apps/web/src/explore/account-explore.tsx',
    'apps/desktop/src/shell/renderer/app-shell/layouts/main-layout-view.tsx',
    'apps/desktop/src/shell/renderer/features/home/nimi-overview.tsx',
    'apps/desktop/src/shell/renderer/features/apps/store/apps-store-view.tsx',
    'apps/desktop/src/shell/renderer/features/explore/explore-panel.tsx',
  ]) {
    const scope = selectCiScope([file]);
    assert.ok(scope.workspace_filters.includes('...@nimiplatform/home-shell-ui'), file);
    assert.ok(scope.workspace_filters.includes('...@nimiplatform/storefront-ui'), file);
    assert.equal(scope.desktop_changed, true, file);
  }
});

test('shared Home packages select both consumers without touching Kit release lanes', () => {
  for (const [pkg, files] of [
    ['@nimiplatform/storefront-ui', ['packages/storefront-ui/src/detail.tsx', 'packages/storefront-ui/src/styles.css']],
    ['@nimiplatform/home-shell-ui', ['packages/home-shell-ui/src/stage.tsx', 'packages/home-shell-ui/src/styles.css']],
  ]) {
    for (const file of files) {
      const scope = selectCiScope([file]);
      assert.equal(scope.workspace_changed, true, file);
      assert.equal(scope.desktop_changed, true, file);
      assert.equal(scope.core_changed, true, file);
      assert.equal(scope.kit_changed, false, file);
      assert.deepEqual(scope.workspace_filters, [`...${pkg}`], file);
    }
  }
  const both = selectCiScope(['packages/storefront-ui/src/detail.tsx', 'packages/home-shell-ui/src/stage.tsx']);
  assert.deepEqual(both.workspace_filters, ['...@nimiplatform/storefront-ui', '...@nimiplatform/home-shell-ui']);
  for (const docFile of ['packages/storefront-ui/README.md', 'packages/home-shell-ui/README.md']) {
    const docsOnly = selectCiScope([docFile]);
    assert.equal(docsOnly.docs_changed, true, docFile);
    assert.equal(docsOnly.desktop_changed, false, docFile);
    assert.equal(docsOnly.workspace_changed, false, docFile);
    assert.deepEqual(docsOnly.workspace_filters, [], docFile);
  }
});

test('packages/app-shell changes select workspace, core, desktop, remote clients, and all consumers', () => {
  const scope = selectCiScope(['packages/app-shell/src/elements/nimi-shell.ts']);
  assert.equal(scope.workspace_changed, true);
  assert.equal(scope.core_changed, true);
  assert.equal(scope.desktop_changed, true);
  assert.equal(scope.remote_clients_changed, true);
  assert.equal(scope.docs_changed, true);
  assert.deepEqual(scope.workspace_filters, [
    '...@nimiplatform/app-shell',
    '@nimiplatform/app-tools',
    './apps/hosted-web',
    './apps/desktop',
  ]);

  const docsOnly = selectCiScope(['packages/app-shell/README.md']);
  assert.equal(docsOnly.docs_changed, true);
  assert.equal(docsOnly.workspace_changed, false);
  assert.equal(docsOnly.desktop_changed, false);
  assert.equal(docsOnly.remote_clients_changed, false);
  assert.deepEqual(docsOnly.workspace_filters, []);
});
