export const CI_LANES = {
  'docs-contract': 'docs_changed',
  'core-static': 'core_changed',
  'workspace-regression': 'workspace_changed',
  'kit-native-tests': 'kit_native_changed',
  'windows-runtime-tests': ['windows_runtime_changed', 'windows_app_tools_changed'],
  'macos-platform-tests': ['native_runtime_changed', 'macos_carrier_changed', 'macos_host_changed'],
  'macos-updater-build': 'macos_updater_changed',
  'sdk-quality': 'sdk_changed',
  'runtime-quality': 'runtime_changed',
  'proto-quality': 'proto_changed',
  'desktop-web-quality': 'desktop_changed',
};

const sdkUnitTest = /^sdks\/typescript\/(?:core|runtime)\/.+\.test\.ts$/u;
const webBuildFiles = new Set([
  'package.json', 'tsconfig.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.pnpmfile.cjs',
  'config/creative-public-web.json',
  'scripts/with-workspace-surfaces.mjs', 'scripts/lib/workspace-surfaces.mjs',
  'scripts/lib/sdk-dist-lock.mjs', 'scripts/lib/command-runner.mjs',
  'scripts/with-sdk-dist-lock.mjs', 'scripts/build-typescript-package.mjs', 'scripts/lib/build-output-publisher.mjs',
  'scripts/release/compose-official-web.mjs', 'scripts/release/web-promotion.mjs',
  '.github/workflows/deploy-web.yml',
]);

export function webBuildInputsChanged(paths) {
  return paths.some(file => {
    if (file === 'config/docs-engineering-basis.json') return false;
    if (webBuildFiles.has(file)) return true;
    if (sdkUnitTest.test(file) || /^(?:apps\/web|kit|packages\/(?:storefront-ui|home-shell-ui)|sdks\/typescript)\/(?:README|AGENTS|CHANGELOG)\.md$/u.test(file)) return false;
    return /^(?:apps\/web|kit|packages\/(?:storefront-ui|home-shell-ui)|sdks\/typescript|config)\//u.test(file);
  });
}

export function selectCiScope(files, { full = false, docsReviewTargets = [] } = {}) {
  const paths = files.map((file) => file.replaceAll('\\', '/'));
  const sdkTestsChanged = paths.some(file => sdkUnitTest.test(file));
  const codePaths = paths.filter(file => !sdkUnitTest.test(file)
    && (!/\.(?:md|mdx)$/u.test(file) || file.endsWith('.authority.md')));
  const touches = (pattern) => full || codePaths.some((file) => pattern.test(file));
  const shared = touches(/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.pnpmfile\.cjs|\.node-version|\.github\/workflows\/ci\.yml)$/u);
  const scripts = touches(/^scripts\//u);
  const runtimeCheckerScripts = /^scripts\/(?:check-runtime-(?:import-boundary|catalog-drift)|generate-managed-image-backend-packages(?:\.test)?)\.mjs$/u;
  const sdkCheckerScripts = /^scripts\/check-(?:sdk-vnext-public-surface-smoke|platform-catalog-drift)\.mjs$/u;
  const authGenerators = /^scripts\/generate-(?:runtime-connector-auth-profiles|sdk-connector-auth-acquisition-profiles)\.mjs$/u;
  const connectorAuth = shared || touches(authGenerators)
    || touches(/^(?:config\/(?:runtime-connector-auth-profiles|sdks-connector-auth-acquisition-profiles)\.yaml|runtime\/internal\/services\/connector\/auth_profiles\.generated\.go|sdks\/typescript\/runtime\/connector-auth-(?:acquisition-)?profiles\.generated\.ts)$/u);
  const kitCheckerScripts = /^scripts\/(?:check-(?:nimi-kit|kit-feature-adapter-boundary|kit-ui-consistency|kit-package-dist|canonical-capability-catalog)|generate-nimi-design-md)\.mjs$/u;
  const docsBasisConfig = 'config/docs-engineering-basis.json';
  const creativeWebLock = 'config/creative-public-web.json';
  const webReleaseScripts = /^scripts\/(?:compose-official-web\.test|release\/(?:compose-official-web|preview-composed-web|web-promotion))\.mjs$/u;
  const docsCheckerScripts = /^(?:config\/docs-engineering-basis\.json|scripts\/(?:check-docs-source|check-install-script-smoke|check-no-absolute-user-paths|docs-source\.test|public-entrypoints\.test|ci-scope\.test|lib\/docs-source)\.mjs)$/u;
  const checkerOnly = (file) => runtimeCheckerScripts.test(file)
    || authGenerators.test(file)
    || sdkCheckerScripts.test(file)
    || kitCheckerScripts.test(file)
    || docsCheckerScripts.test(file)
    || webReleaseScripts.test(file)
    || /^(?:scripts\/(?:source-boundary-checks\.test|check-(?:eol-noise|text-encoding-gate|no-public-runtime-account-token|no-app-realm-rest-bypass|app-identity-surfaces|no-private-repo-topology|license-headers|actionlint)|generate-runtime-realm-broker-policy|generate-first-party-protected-runtime-profiles(?:\.test)?)\.mjs|scripts\/lib\/(?:text-encoding-gate|first-party-protected-runtime-profile-compiler)\.mjs)$/u.test(file);
  const productScripts = full || codePaths.some((file) => file.startsWith('scripts/') && !checkerOnly(file));
  const firstPartyProtectedProfiles = shared || touches(/^(?:config\/runtime-(?:first-party-protected-runtime-profiles|rpc-methods)\.yaml|scripts\/generate-first-party-protected-runtime-profiles(?:\.test)?\.mjs|scripts\/lib\/first-party-protected-runtime-profile-compiler\.mjs|runtime\/internal\/protectedlocal\/first_party_profiles_generated\.go|kit\/shell\/protected-local\/src\/first_party_profiles_generated\.rs|kit\/shell\/electron\/src\/main\/first-party-protected-runtime-profiles\.generated\.ts|sdks\/typescript\/runtime\/first-party-protected-runtime-profiles\.generated\.ts)$/u);
  const publicAccountToken = shared || touches(/^(?:proto\/runtime\/v1\/account\.proto$|runtime\/(?:gen\/runtime\/v1\/|internal\/(?:services\/account\/|grpcserver\/))|sdks\/typescript\/(?:core-generated\/|runtime\/)|kit\/|apps\/|scripts\/check-no-public-runtime-account-token\.mjs$)/u);
  const sourceBoundaryChecks = shared || touches(/^scripts\/(?:check-no-app-realm-rest-bypass|source-boundary-checks\.test)\.mjs$/u);
  const productAuthority = full || codePaths.some((file) => file.startsWith('.nimi/')
    && !file.startsWith('.nimi/methodology/')
    && file !== '.nimi/config/authority-verifiers.yaml'
    && /^(?:\.nimi\/(?:spec|config)\/)/u.test(file));
  const installerSnapshot = 'config/published-installers.json';
  const config = full || codePaths.some(file => file.startsWith('config/') && file !== installerSnapshot && file !== docsBasisConfig && file !== creativeWebLock);
  const authority = touches(/^\.nimi\/(?:spec\/|config\/|methodology\/)/u);
  const proto = shared || touches(/^(?:proto\/|runtime\/(?:gen|proto)\/|scripts\/(?:proto-breaking|proto-baseline|check-proto-drift|run-buf)[^/]*\.mjs$|scripts\/lib\/proto-wire-baseline\.mjs$)/u);
  const sdk = shared || config || proto || touches(/^(?:sdks\/|\.nimi\/spec\/sdks\/|tsconfig\.json$)/u);
  const kit = shared || config || sdk || touches(/^(?:kit\/|\.nimi\/spec\/platform\/ui-design-system\.authority\.)/u);
  const cognition = shared || touches(/^(?:nimi-cognition\/|go\.work(?:\.sum)?$)/u);
  const runtime = cognition || config || proto || touches(/^(?:runtime\/|npm-packages\/|\.goreleaser\.yml$|\.nimi\/spec\/runtime\/|scripts\/(?:build-runtime|dev-runtime|run-runtime-go-tests)\.mjs$)/u);
  const macPackageFiles = /^kit\/shell\/protected-local-node\/(?:npm\/darwin-arm64\/|scripts\/build-darwin-arm64-package\.mjs$)/u;
  const windowsPackageFiles = /^kit\/shell\/protected-local-node\/(?:npm\/win32-x64\/|scripts\/build-windows-x64-package\.mjs$)/u;
  const carrierSource = codePaths.some(file => /^kit\/shell\/protected-local(?:-node)?\//u.test(file)
    && !macPackageFiles.test(file) && !windowsPackageFiles.test(file));
  const macosCarrier = proto || carrierSource || touches(/^rust-toolchain\.toml$/u);
  const harnessSecurity = touches(/^kit\/shell\/electron\/(?:src\/main\/harness-security-host\.ts|test\/agent-session-protected-smoke\.test\.ts)$/u);
  const kitNative = macosCarrier || harnessSecurity || touches(/^kit\/shell\/capabilities\//u);
  const kitNativePackage = macosCarrier || touches(/^(?:kit\/package\.json|config\/product-update-policy\.mjs|\.github\/workflows\/release-kit\.yml|scripts\/release\/(?:component-version|build-component-package)\.mjs)$/u);
  const protectedLocalCore = shared || proto || touches(/^kit\/shell\/protected-local\//u);
  const storefrontUi = touches(/^packages\/storefront-ui\//u);
  const homeShellUi = touches(/^packages\/home-shell-ui\//u);
  // Exercise both consumers even when only one production binding changes.
  // This selects workspace checks, without promoting Web for Desktop-only edits.
  const homeEntry = touches(/^apps\/web\/src\/(?:account-(?:main|foundation)|auth\/(?:account-(?:center|overview|management-page|manager-session|friends|profile|privacy|credentials|security-controls|export|app|runtime)|web-app-entry|catalog-navigation|primary-pc-status)|explore\/|shared\/(?:storefront|publication|catalog-cache|catalog-query))/u)
    || touches(/^apps\/desktop\/src\/shell\/renderer\/(?:app-shell\/layouts\/|components\/desktop-unified-stage-shell|features\/(?:home|apps|explore|world|source-detail|profile)\/|features\/relationship\/(?:human-contacts-panel|friend-handle-lookup-view|my-handle-share-card)|features\/settings\/(?:connections-panel|home-remote-access|home-primary-runtime|home-login-sessions|settings-(?:panel-body|layout-components|privacy-page))|foundation\.css)/u)
    || touches(/^apps\/desktop\/src-electron\/storefront-directory-host\.ts$/u);
  const appShell = touches(/^packages\/app-shell\//u);
  const desktop = protectedLocalCore || storefrontUi || homeShellUi || homeEntry || appShell
    || touches(/^apps\/desktop\/(?!AGENTS\.md$)/u)
    || touches(/^(?:kit\/shell\/electron\/|apps\/harness\/nimi\.app\.yaml$|app-tools\/lib\/app-manifest-v2\.mjs$)/u);
  const macosUpdater = shared || touches(/^(?:apps\/desktop\/macos\/product-updater\/|apps\/desktop\/scripts\/(?:build-macos-(?:product-updater|electron-release)|lib\/(?:macos-release-process|release-source-maps))\.mjs$|config\/product-update-policy\.mjs$)/u);
  // Keep shared Go inputs conservative. Provider catalog data is exercised by
  // runtime-quality on Ubuntu without triggering native macOS/Windows lanes.
  const nativeRuntime = cognition || proto || touches(/^(?:runtime\/(?!catalog\/(?:cloud\/[^/]+|local\/offers)\.ya?ml$)|config\/runtime-(?!provider-)|npm-packages\/|scripts\/(?:build-runtime|dev-runtime)\.mjs$)/u);
  const macosHost = protectedLocalCore || macosCarrier
    || touches(/^(?:kit\/shell\/electron\/|apps\/desktop\/(?:src-electron\/|macos\/local-app-host\/))/u)
    || touches(/^apps\/desktop\/test\/(?:electron-(?:desktop-open-intent|support-logs|system-resources)-host|macos-(?:local-app-host-contract|release-policy))\.test\./u)
    || touches(/^scripts\/(?:dev-app|dev-runtime|doctor-dev|build-supervised-app-electron)[^/]*\.mjs$/u)
    || touches(/^scripts\/lib\/(?:dev-app-launch(?:\.test)?|electron-carrier-processes|supervised-app-electron-production|ci-scope)\.mjs$/u);
  const windowsRuntime = nativeRuntime || touches(/^config\/windows-/u) || touches(/^(?:scripts\/(?:install-windows-runtime-service\.ps1|accept-runtime-fixed-service(?:\.test)?\.mjs|windows-runtime-service-installer-contract\.test\.mjs|build-windows-runtime-service-installer\.mjs)|scripts\/lib\/windows-powershell\.mjs)$/u);
  const windowsAppTools = shared || touches(/^app-tools\//u);
  const filters = new Set();

  // pnpm resolves transitive workspace consumers; only source-copy dependencies
  // that are not package dependencies need an explicit edge here.
  if (shared || productScripts || config || productAuthority) filters.add('*');
  if (paths.includes(installerSnapshot)) {
    filters.add('./apps/web');
    filters.add('./apps/hosted-web');
  }
  if (paths.includes(creativeWebLock) || touches(webReleaseScripts)) {
    filters.add('./apps/web');
  }
  if (sdk) filters.add('...@nimiplatform/sdk');
  else if (kit) filters.add('...@nimiplatform/kit');
  else {
    if (storefrontUi) filters.add('...@nimiplatform/storefront-ui');
    if (homeShellUi || homeEntry) filters.add('...@nimiplatform/home-shell-ui');
    if (homeEntry) filters.add('...@nimiplatform/storefront-ui');
  }
  if (!sdk && appShell) filters.add('...@nimiplatform/app-shell');
  if (sdk || kit || appShell) filters.add('@nimiplatform/app-tools');
  if (appShell) {
    filters.add('./apps/hosted-web');
    if (!sdk && !kit) filters.add('./apps/desktop');
  }
  if (touches(/^app-tools\/lib\/(?:web-coordination|app-pack)\.mjs$/u)) filters.add('./apps/hosted-web');
  for (const file of paths) {
    if (/\.(?:md|mdx)$/u.test(file)) continue;
    const app = file.match(/^(apps\/[^/]+)\//u);
    if (app) filters.add(`./${app[1]}`);
    if (file.startsWith('apps/lab/')) filters.add('@nimiplatform/app-tools');
    if (file.startsWith('app-tools/')) filters.add('@nimiplatform/app-tools');
  }

  const productWorkspaces = filters.size > 0;
  if (sdkTestsChanged && !sdk && !filters.has('*')) filters.add('@nimiplatform/sdk');

  const remoteGuide = /^(?:docs\/(?:zh\/)?)?(?:sdk\/|start\/(?:connect-|install(?:\.|$)|troubleshooting(?:\.|$)|use-nimi-lab(?:\.|$))|runtime\/(?:account-and-session|multimodal)|platform\/(?:index\.md$|index$|home$|platform$|protocol(?:\.md$|$))|build\/(?:kit-ui|app-shell)(?:\.md$|$)|ship\/web-and-mobile(?:\.md$|$))/u;
  const remoteClients = full || sdk || kit || appShell || touches(/^app-tools\//u)
    || touches(/^scripts\/prepare-docs-mobile-reference\.mjs$/u)
    || paths.some(file => /^examples\/remote-runtime-/u.test(file))
    || docsReviewTargets.some(file => remoteGuide.test(file));
  const docsSourceChecks = touches(docsCheckerScripts)
    || touches(/^(?:assets\/readme\/|\.nimi\/(?:spec|methodology)\/|\.cursorrules$|scripts\/source-boundary-checks\.test\.mjs$)/u)
    || paths.some(file => [installerSnapshot, 'package.json', 'config/platform-canonical-capability-catalog.yaml',
      'config/runtime-provider-capabilities.yaml'].includes(file));

  return {
    remote_clients_changed: remoteClients,
    docs_changed: full || remoteClients || docsSourceChecks || docsReviewTargets.length > 0
      || paths.some((file) => /^(?:docs\/|examples\/)|\.(?:md|mdx)$/u.test(file)),
    core_changed: shared || scripts || config || authority || productWorkspaces || connectorAuth
      || firstPartyProtectedProfiles || publicAccountToken || sourceBoundaryChecks
      || touches(/^(?:\.github\/|licenses\/|LICENSE$|\.gitignore$|\.gitattributes$|\.editorconfig$)/u),
    first_party_protected_profiles_changed: firstPartyProtectedProfiles,
    connector_auth_changed: connectorAuth,
    public_account_token_changed: publicAccountToken,
    source_boundary_checks_changed: sourceBoundaryChecks,
    workspace_changed: filters.size > 0,
    workspace_filters: [...filters],
    scripts_changed: scripts || shared,
    authority_changed: authority || shared,
    kit_changed: kit || touches(kitCheckerScripts),
    sdk_changed: sdk || touches(sdkCheckerScripts),
    sdk_conformance_changed: config || proto || touches(/^(?:sdks\/(?:conformance|generators)\/|\.nimi\/spec\/sdks\/)/u),
    proto_changed: proto,
    runtime_changed: runtime || touches(runtimeCheckerScripts),
    cognition_changed: cognition,
    desktop_changed: desktop,
    kit_native_changed: kitNative,
    native_runtime_changed: nativeRuntime,
    macos_carrier_changed: macosCarrier,
    macos_host_changed: macosHost,
    kit_macos_package_changed: kitNativePackage || touches(macPackageFiles),
    kit_windows_package_changed: kitNativePackage || touches(windowsPackageFiles),
    web_changed: full || webBuildInputsChanged(paths),
    macos_updater_changed: macosUpdater,
    windows_runtime_changed: windowsRuntime,
    windows_app_tools_changed: windowsAppTools,
  };
}

export function assertCiResults(needs) {
  if (needs.changes?.result !== 'success') throw new Error('CI path selection did not pass');
  const failures = [];
  for (const [lane, flags] of Object.entries(CI_LANES)) {
    const selections = [flags].flat().map((flag) => {
      const selected = needs.changes.outputs[flag];
      if (!['true', 'false'].includes(selected)) throw new Error(`missing CI selection: ${flag}`);
      return selected;
    });
    const selected = selections.includes('true') ? 'true' : 'false';
    const result = needs[lane]?.result;
    const expected = selected === 'true' ? ['success'] : ['skipped'];
    if (!expected.includes(result)) failures.push(`${lane}=${result} (selected=${selected})`);
  }
  if (failures.length > 0) throw new Error(`CI lanes did not pass: ${failures.join(', ')}`);
}
