import { existsSync, readFileSync } from 'node:fs';
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { hostedWebIdentity } from './app-identifiers.mjs';
import { scanDirectoryRuntimeLeaks } from './app-ast-checks.mjs';
import {
  DEFAULT_BUILD_OUTPUT_DIR,
  SUPPORTED_ACCESS_MODES,
  SUPPORTED_REMOTE_ACCESS_MODES,
  SUPPORTED_SURFACE_TONES,
  isForbiddenBundleEntry,
  parseAppManifestV2,
  projectShellBootstrapFromManifest,
} from './app-manifest-v2.mjs';
import { MAX_ZIP32_ENTRIES, writeNimiAppArchive } from './app-pack.mjs';
import { resolveDevelopmentRealm } from './development-environment.mjs';
import { assertPublishedNimiDependencies } from './release-dependencies.mjs';
import { validateWebCredentialMode } from './web-coordination.mjs';

export { assertPublishedNimiDependencies };

const HOSTED_WEB_MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const HOSTED_WEB_MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const MAX_SHELL_BOOTSTRAP_BYTES = 64 * 1024;

const versionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

export const HOSTED_WEB_ROUTING_MODES = Object.freeze(['spa', 'static-pages']);

export function validateHostedWebRoutingMode(value) {
  if (value === undefined) return undefined;
  if (value !== 'spa' && value !== 'static-pages') {
    throw new Error('Invalid hosted Web routing_mode; expected "spa" or "static-pages".');
  }
  return value;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateHostedWebShellBootstrap(bundleInfo) {
  const bootstrap = bundleInfo?.shell_bootstrap;
  if (!isPlainObject(bootstrap)) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap metadata.');
  }
  if (Buffer.byteLength(JSON.stringify(bootstrap), 'utf8') > MAX_SHELL_BOOTSTRAP_BYTES) {
    throw new Error('Hosted Web shell_bootstrap exceeds maximum size (64 KiB).');
  }
  if (typeof bootstrap.appId !== 'string' || !bootstrap.appId.trim()) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.appId.');
  }
  if (typeof bundleInfo.app_id !== 'string' || !bundleInfo.app_id.trim() || bootstrap.appId !== bundleInfo.app_id) {
    throw new Error('Hosted Web shell_bootstrap.appId must match bundle app_id.');
  }
  if (typeof bootstrap.slug !== 'string' || !bootstrap.slug.trim()) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.slug.');
  }
  if (bundleInfo.slug !== undefined && bootstrap.slug !== bundleInfo.slug) {
    throw new Error('Hosted Web shell_bootstrap.slug must match bundle slug.');
  }
  if (typeof bootstrap.clientId !== 'string' || !bootstrap.clientId.trim()) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.clientId.');
  }
  if (typeof bundleInfo.client_id !== 'string' || !bundleInfo.client_id.trim() || bootstrap.clientId !== bundleInfo.client_id) {
    throw new Error('Hosted Web shell_bootstrap.clientId must match bundle client_id.');
  }
  if (typeof bootstrap.displayName !== 'string' || !bootstrap.displayName.trim()) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.displayName.');
  }
  if (typeof bootstrap.accessMode !== 'string' || !SUPPORTED_ACCESS_MODES.includes(bootstrap.accessMode)) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.accessMode.');
  }
  if (typeof bootstrap.surfaceTone !== 'string' || !SUPPORTED_SURFACE_TONES.includes(bootstrap.surfaceTone)) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.surfaceTone.');
  }
  if (!Array.isArray(bootstrap.aiSlots)) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.aiSlots.');
  }
  if (!isPlainObject(bootstrap.remoteAccess)) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.remoteAccess.');
  }
  if (
    typeof bootstrap.remoteAccess.mode !== 'string'
    || !SUPPORTED_REMOTE_ACCESS_MODES.includes(bootstrap.remoteAccess.mode)
  ) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.remoteAccess.mode.');
  }
  if (bootstrap.remoteAccess.mode === 'direct') {
    if (
      bootstrap.remoteAccess.routes !== undefined
      && (!Array.isArray(bootstrap.remoteAccess.routes) || bootstrap.remoteAccess.routes.length > 0)
    ) {
      throw new Error('Direct hosted Web shell_bootstrap.remoteAccess must not declare tunnel routes.');
    }
  } else if (!Array.isArray(bootstrap.remoteAccess.routes)) {
    throw new Error('Hosted Web shell_bootstrap.remoteAccess.routes must be an array for pc-app-tunnel.');
  }
}

function hasExportedHtmlPages(entryNames) {
  for (const name of entryNames) {
    if (name !== 'index.html' && name.endsWith('.html') && !name.startsWith('_releases/')) {
      return true;
    }
  }
  return false;
}

function readPackageVersion(root) {
  if (!root) return undefined;
  const pkgPath = path.join(root, 'package.json');
  if (!existsSync(pkgPath)) return undefined;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return typeof pkg?.version === 'string' ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

function findProjectRootForHostedWeb(directory) {
  let current = path.resolve(directory);
  for (let depth = 0; depth < 6; depth += 1) {
    if (
      existsSync(path.join(current, 'nimi.app.yaml'))
      || existsSync(path.join(current, 'pnpm-workspace.yaml'))
      || existsSync(path.join(current, 'pnpm-lock.yaml'))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.hosted-web-publication
export function hostedWebViteConfig(manifestInput, env = {}, credentialMode, options = {}) {
  validateWebCredentialMode(credentialMode);
  const manifest = manifestInput?.schema_version === 2 && manifestInput.hasDesktopCarrier !== undefined
    ? manifestInput
    : parseAppManifestV2(manifestInput);
  if (!manifest.public_slug) {
    throw new Error('Hosted Web release requires public_slug in nimi.app.yaml.');
  }
  const resolvedRoot = options.root ? path.resolve(options.root) : process.cwd();
  if (options.production !== false) {
    assertPublishedNimiDependencies(resolvedRoot);
  }
  const identity = hostedWebIdentity(manifest.app_id, manifest.public_slug, env.NIMI_WEB_CLIENT_ID);
  const official = resolveDevelopmentRealm('official');
  const version = env.NIMI_WEB_VERSION ?? options.version ?? readPackageVersion(resolvedRoot);
  if (typeof version !== 'string' || version.length > 120 || !versionPattern.test(version)) {
    throw new Error('Invalid Web release version (set NIMI_WEB_VERSION or package.json version).');
  }
  const config = {
    ...(credentialMode ? { credentialMode } : {}),
    appId: identity.appId,
    clientId: identity.clientId,
    realmEnvironmentId: official.environmentId,
    officialWebBaseUrl: official.webOrigin,
    realmBaseUrl: identity.origin,
    redirectUri: identity.redirectUri,
  };
  for (const [key, expected] of Object.entries({
    NIMI_WEB_ORIGIN: identity.origin,
    NIMI_WEB_CLIENT_ID: config.clientId,
    NIMI_WEB_REDIRECT_URI: config.redirectUri,
    NIMI_WEB_REALM_ENVIRONMENT_ID: config.realmEnvironmentId,
    NIMI_WEB_OFFICIAL_WEB_URL: config.officialWebBaseUrl,
  })) {
    if (env[key] !== undefined && env[key] !== expected) {
      throw new Error(key + ' conflicts with hosted Web identity.');
    }
  }
  const manifestRoutingMode = validateHostedWebRoutingMode(manifest.routing_mode);
  const envRoutingMode = validateHostedWebRoutingMode(env.NIMI_WEB_ROUTING_MODE);
  if (manifestRoutingMode && envRoutingMode && manifestRoutingMode !== envRoutingMode) {
    throw new Error('NIMI_WEB_ROUTING_MODE conflicts with manifest routing_mode.');
  }
  const routingMode = envRoutingMode ?? manifestRoutingMode;
  const shellBootstrap = projectShellBootstrapFromManifest(manifest, {
    slug: identity.slug,
    clientId: config.clientId,
    officialWebBaseUrl: config.officialWebBaseUrl,
    realmEnvironmentId: config.realmEnvironmentId,
  });
  if (Buffer.byteLength(JSON.stringify(shellBootstrap), 'utf8') > MAX_SHELL_BOOTSTRAP_BYTES) {
    throw new Error('Hosted Web shell_bootstrap exceeds maximum size (64 KiB).');
  }

  const info = {
    format: 'nimi.web-bundle/v1',
    app_id: identity.appId,
    slug: identity.slug,
    version,
    client_id: config.clientId,
    origin: identity.origin,
    redirect_uri: config.redirectUri,
    official_web_url: config.officialWebBaseUrl,
    realm_environment_id: config.realmEnvironmentId,
    entry: 'index.html',
    ...(routingMode ? { routing_mode: routingMode } : {}),
    carriers: [...manifest.carriers],
    surface_tone: manifest.surface_tone,
    access_mode: manifest.access_mode,
    app_access: [...manifest.app_access],
    ai_slots: manifest.ai_slots.map((slot) => ({
      slot_id: slot.slot_id,
      capability_contract: slot.capability_contract,
      ...(slot.label !== undefined ? { label: slot.label } : {}),
      ...(slot.description !== undefined ? { description: slot.description } : {}),
      ...(slot.required !== undefined ? { required: slot.required } : {}),
      ...(slot.local_only !== undefined ? { local_only: slot.local_only } : {}),
      ...(slot.allowed_routes !== undefined ? { allowed_routes: [...slot.allowed_routes] } : {}),
    })),
    capability_contract_refs: [...manifest.capability_contract_refs],
    ...(manifest.remote_access !== undefined ? {
      remote_access: manifest.remote_access.mode === 'pc-app-tunnel'
        ? {
            mode: 'pc-app-tunnel',
            routes: manifest.remote_access.routes.map((route) => ({
              path: route.path,
              ...(route.methods ? { methods: [...route.methods] } : {}),
              kind: route.kind ?? 'http',
            })),
          }
        : { mode: 'direct' },
    } : {}),
    shell_bootstrap: shellBootstrap,
  };
  const resolvedOutDir = options.outDir ?? manifest.build?.output_dir ?? DEFAULT_BUILD_OUTPUT_DIR;
  return {
    base: '/',
    define: {
      __NIMI_APP_WEB_CONFIG__: JSON.stringify(config),
      __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(shellBootstrap),
    },
    build: {
      outDir: resolvedOutDir,
      assetsDir: '_releases/' + version + '/assets',
    },
    plugins: [
      {
        name: 'nimi-hosted-web-release',
        async writeBundle(writeOptions) {
          if (env.NIMI_WEB_ARCHIVE) {
            if (!writeOptions.dir) {
              throw new Error('Hosted Web packaging requires one static output directory.');
            }
            await packHostedWeb(
              writeOptions.dir,
              env.NIMI_WEB_ARCHIVE,
              options.root ? { root: options.root } : undefined,
            );
          }
        },
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'nimi-web-bundle.json',
            source: JSON.stringify(info, null, 2) + '\n',
          });
        },
      },
    ],
  };
}

export async function packHostedWeb(directory, outputFile, options = {}) {
  const root = path.resolve(directory);
  if (options?.production !== false) {
    const dependencyRoot = options?.root
      ? path.resolve(options.root)
      : findProjectRootForHostedWeb(root);
    if (!dependencyRoot) {
      throw new Error(
        'Production hosted Web packaging requires options.root or a static directory inside a project root with nimi.app.yaml or pnpm-lock.yaml.',
      );
    }
    assertPublishedNimiDependencies(dependencyRoot);
  }
  const runtimeLeaks = scanDirectoryRuntimeLeaks(root);
  if (runtimeLeaks.length > 0) {
    throw new Error(runtimeLeaks[0]);
  }
  if (path.resolve(outputFile).startsWith(root + path.sep)) {
    throw new Error('Write the archive outside the static directory.');
  }
  const entries = [];
  let totalUncompressed = 0;
  async function collect(relative) {
    for (const item of await readdir(path.join(root, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + item.name : item.name;
      if (/^(?:_headers|_redirects|_routes\.json|_worker\.js|wrangler\.[^/]+|functions)(?:\/|$)/iu.test(name)) {
        continue;
      }
      if (/^(?:\.git|\.env(?:\..*)?)(?:\/|$)/u.test(name)) {
        throw new Error('Private working files cannot be hosted: ' + name);
      }
      const forbiddenReason = isForbiddenBundleEntry(name);
      if (forbiddenReason) {
        throw new Error(forbiddenReason);
      }
      if (item.isDirectory()) {
        await collect(name);
      } else if (item.isFile()) {
        const fullPath = path.join(root, name);
        const st = await lstat(fullPath);
        if (!st.isFile() || st.isSymbolicLink()) {
          throw new Error('Unsupported file in hosted Web bundle: ' + name);
        }
        if (entries.length >= MAX_ZIP32_ENTRIES) {
          throw new Error(`Hosted Web bundle exceeds ${MAX_ZIP32_ENTRIES} entries.`);
        }
        totalUncompressed += st.size;
        if (totalUncompressed > HOSTED_WEB_MAX_UNCOMPRESSED_BYTES) {
          throw new Error(`Hosted Web bundle exceeds ${HOSTED_WEB_MAX_UNCOMPRESSED_BYTES} bytes uncompressed.`);
        }
        const bytes = await readFile(fullPath);
        if (bytes.length !== st.size) {
          throw new Error('Hosted Web bundle file changed during packaging: ' + name);
        }
        entries.push({ name, bytes });
      } else {
        throw new Error('Unsupported file in hosted Web bundle: ' + name);
      }
    }
  }
  await collect('');
  const bundleEntry = entries.find((e) => e.name === 'nimi-web-bundle.json');
  if (!entries.some((e) => e.name === 'index.html') || !bundleEntry) {
    throw new Error('Missing hosted Web entry or release manifest.');
  }
  let bundleInfo;
  try {
    bundleInfo = JSON.parse(bundleEntry.bytes.toString('utf8'));
  } catch {
    throw new Error('Invalid hosted Web release manifest.');
  }
  const bundleRoutingMode = validateHostedWebRoutingMode(bundleInfo?.routing_mode);
  if (bundleRoutingMode === 'spa' && hasExportedHtmlPages(entries.map((e) => e.name))) {
    throw new Error('Hosted Web bundle declares spa routing_mode but contains exported HTML pages.');
  }
  validateHostedWebShellBootstrap(bundleInfo);
  const archive = writeNimiAppArchive(entries, {
    compress: true,
    maxArchiveBytes: HOSTED_WEB_MAX_ARCHIVE_BYTES,
    maxTotalUncompressedBytes: HOSTED_WEB_MAX_UNCOMPRESSED_BYTES,
  });
  await writeFile(outputFile, archive, { flag: 'wx' });
}
