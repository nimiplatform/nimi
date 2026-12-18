import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

declare const __NIMI_ELECTRON_DEVELOPMENT_BUILD__: boolean;

const ELECTRON_DEVELOPMENT_BUILD = typeof __NIMI_ELECTRON_DEVELOPMENT_BUILD__ !== 'undefined'
  && __NIMI_ELECTRON_DEVELOPMENT_BUILD__;
const MACOS_PER_USER_RUNTIME_D2 = ELECTRON_DEVELOPMENT_BUILD
  && process.env.NIMI_MACOS_SOURCE_LOCAL_DEVELOPMENT === '1';
const WINDOWS_PER_USER_RUNTIME_D2 = ELECTRON_DEVELOPMENT_BUILD
  && process.env.NIMI_WINDOWS_SOURCE_LOCAL_DEVELOPMENT === '1';
const MACOS_PRODUCTION_LOCAL_APP_HOST_PATH = '/Applications/Nimi.app/Contents/Frameworks/Nimi Local App Host.app/Contents/MacOS/Nimi Local App Host';

export type ElectronLocalDevelopmentCarrier = 'native' | 'managed-web';

export type ElectronLocalDevelopmentPlan = {
  readonly appId: string;
  readonly displayName: string;
  readonly shell?: 'electron';
  readonly carrier: ElectronLocalDevelopmentCarrier;
  readonly aiConfigAllowedRoutes: readonly ElectronAIConfigAllowedRoute[];
  readonly projectRoot: string;
  readonly rendererOrigin: string;
  readonly electronExecutable: string;
  readonly mainEntry: string;
  readonly hostSourceDirectory: string;
  readonly carrierScript?: string;
};

export type ElectronAIConfigAllowedRoute = 'local' | 'cloud' | 'external';

export async function resolveElectronLocalDevelopmentPlan(
  rawRoot: string,
  expectedAppId: string,
  requestedShell: string,
): Promise<ElectronLocalDevelopmentPlan> {
  if (process.platform !== 'win32' && process.platform !== 'darwin') fail('local-development-platform-unsupported');
  if (requestedShell !== 'electron') fail('local-development-platform-unsupported');
  const projectRoot = await canonicalDirectory(rawRoot);
  const manifestPath = within(projectRoot, path.join(projectRoot, 'nimi.app.yaml'));
  const manifest = parseYaml(await readFile(manifestPath, 'utf8')) as unknown;
  const document = record(manifest);
  assertSchemaVersion2Document(document);
  const appId = exactAppId(document.app_id);
  const displayName = resolveManifestDisplayName(document);
  const aiConfigAllowedRoutes = parseAIConfigAllowedRoutes(document.ai_slots);
  if (expectedAppId !== appId) fail('local-development-project-changed');
  const localDevelopment = record(document.local_development);
  const electron = record(localDevelopment.electron);
  const rendererOrigin = loopbackOrigin(electron.renderer_origin);
  const carrier = resolveLocalDevelopmentCarrier(document);

  const packagePath = within(projectRoot, path.join(projectRoot, 'package.json'));
  const packageDocument = record(JSON.parse(await readFile(packagePath, 'utf8')) as unknown);
  assertLocalDevelopmentPackageScripts(packageDocument.scripts, carrier);

  if (carrier === 'managed-web') {
    const resolvedCarrier = await resolveManagedWebDevCarrierHost();
    return {
      appId,
      displayName,
      shell: 'electron',
      carrier,
      aiConfigAllowedRoutes,
      projectRoot,
      rendererOrigin,
      electronExecutable: resolvedCarrier.electronExecutable,
      mainEntry: '',
      hostSourceDirectory: '',
      ...(resolvedCarrier.carrierScript ? { carrierScript: resolvedCarrier.carrierScript } : {}),
    };
  }

  const hostSourceDirectory = await resolveLocalDevelopmentHostSourceDirectory(projectRoot, electron.host_source_directory);
  const electronExecutable = process.platform === 'darwin'
    ? await canonicalFile(macOSLocalAppHostPath())
    : await canonicalFile(within(projectRoot, path.join(
      projectRoot, 'node_modules', 'electron', 'dist', 'electron.exe',
    )));
  const mainEntry = within(projectRoot, path.join(projectRoot, 'dist-electron', 'main.js'));
  return { appId, displayName, shell: 'electron', carrier, aiConfigAllowedRoutes, projectRoot, rendererOrigin, electronExecutable, mainEntry, hostSourceDirectory };
}

const SUPPORTED_MANIFEST_CARRIERS = new Set(['managed-web', 'native', 'web', 'mobile']);
const RETIRED_V1_MANIFEST_KEYS = new Set([
  'display_name',
  'appId',
  'displayName',
  'ai_config_ui',
  'capability_contract_refs',
  'platform',
  'version',
  'summary',
  'permissions',
  'storage',
  'required_standardized_feature_refs',
]);

function assertSchemaVersion2Document(document: Readonly<Record<string, unknown>>): void {
  if (document.schema_version !== 2) {
    throw new ElectronLocalDevelopmentPlanError(
      'local-development-manifest-version-unsupported',
      'Local development requires nimi.app.yaml with schema_version: 2 and Nimi Home 0.3.0-rc.1 or later.',
    );
  }
  for (const key of Object.keys(document)) {
    if (RETIRED_V1_MANIFEST_KEYS.has(key)) {
      fail('local-development-project-changed');
    }
  }
  if (document.cross_origin_isolation !== undefined && typeof document.cross_origin_isolation !== 'boolean') {
    fail('local-development-project-changed');
  }
}

export function resolveLocalDevelopmentCarrier(
  document: Readonly<Record<string, unknown>>,
): ElectronLocalDevelopmentCarrier {
  const rawCarriers = document.carriers;
  if (!Array.isArray(rawCarriers) || rawCarriers.length === 0) {
    fail('local-development-project-changed');
  }
  const seen = new Set<string>();
  for (const entry of rawCarriers) {
    if (typeof entry !== 'string' || !SUPPORTED_MANIFEST_CARRIERS.has(entry) || seen.has(entry)) {
      fail('local-development-project-changed');
    }
    seen.add(entry);
  }
  const hasManagedWeb = seen.has('managed-web');
  const hasNative = seen.has('native');
  if (hasManagedWeb && hasNative) {
    fail('local-development-project-changed');
  }
  if (hasManagedWeb) return 'managed-web';
  if (hasNative) return 'native';
  fail('local-development-platform-unsupported');
}

function resolveManifestDisplayName(document: Readonly<Record<string, unknown>>): string {
  const locales = record(document.locales);
  const en = record(locales.en);
  return text(en.display_name);
}

async function resolveManagedWebDevCarrierHost(): Promise<{
  readonly electronExecutable: string;
  readonly carrierScript?: string;
}> {
  if (process.platform === 'win32') {
    if (WINDOWS_PER_USER_RUNTIME_D2) {
      const repoRoot = await resolveSourceRepoRoot();
      return {
        electronExecutable: await canonicalFile(path.join(repoRoot, '.nimi', 'local', 'dev-carrier', 'win32-x64', 'NimiAppHost.exe')),
        carrierScript: await canonicalFile(path.join(repoRoot, 'apps', 'desktop', 'dist-electron', 'managed-web-carrier.js')),
      };
    }
    return {
      electronExecutable: await canonicalFile(path.join(path.dirname(process.execPath), 'NimiAppHost.exe')),
    };
  }
  if (process.platform === 'darwin') {
    if (MACOS_PER_USER_RUNTIME_D2) {
      const repoRoot = await resolveSourceRepoRoot();
      return {
        electronExecutable: await canonicalFile(path.join(repoRoot, '.nimi', 'local', 'dev-carrier', 'Nimi Local App Host Dev.app', 'Contents', 'MacOS', 'Electron')),
        carrierScript: await canonicalFile(path.join(repoRoot, 'apps', 'desktop', 'macos', 'local-app-host', 'main.mjs')),
      };
    }
    return {
      electronExecutable: await canonicalFile(macOSLocalAppHostPath()),
    };
  }
  fail('local-development-platform-unsupported');
}

async function resolveSourceRepoRoot(): Promise<string> {
  const fromEnv = process.env.NIMI_SOURCE_RUNTIME_REPO_ROOT?.trim();
  const candidate = fromEnv && path.isAbsolute(fromEnv)
    ? fromEnv
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  return canonicalDirectory(candidate);
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-008
export async function resolveLocalDevelopmentHostSourceDirectory(projectRoot: string, value: unknown): Promise<string> {
  const relative = value === undefined ? 'src-electron' : text(value);
  if (/[\\:\r\n\0]/u.test(relative)
    || relative.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    fail('local-development-host-source-unavailable');
  }
  const root = await realpath(projectRoot);
  const source = await realpath(within(root, path.join(root, relative)))
    .catch(() => fail('local-development-host-source-unavailable'));
  const contained = path.relative(root, source);
  if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)
    || !(await stat(source)).isDirectory()) fail('local-development-host-source-unavailable');
  return source;
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-008
export function assertLocalDevelopmentPackageScripts(
  value: unknown,
  carrier: ElectronLocalDevelopmentCarrier = 'native',
): void {
  const scripts = record(value);
  if (scripts.dev !== 'nimi-app dev --shell electron'
    || scripts['dev:shell'] !== 'nimi-app dev'
    || !isRendererCommand(scripts['dev:renderer'])) {
    fail('local-development-project-changed');
  }
  if (carrier === 'native' && (
    typeof scripts['build:electron'] !== 'string'
    || scripts['build:electron'].trim() !== scripts['build:electron']
    || scripts['build:electron'].length === 0
  )) {
    fail('local-development-project-changed');
  }
}

// The renderer framework is App-owned; the supervisor verifies the declared
// loopback endpoint and owns the process tree launched by this package script.
function isRendererCommand(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
    && !/[\r\n\0]/u.test(value)
    && !/\b(?:nimi-app\s+dev|(?:pnpm|npm)\s+(?:run\s+)?(?:dev|dev:renderer))(?=\s|$)/u.test(value);
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-004
export async function readElectronAIConfigAllowedRoutes(
  manifestPath: string,
): Promise<readonly ElectronAIConfigAllowedRoute[]> {
  const document = record(parseYaml(await readFile(await canonicalFile(manifestPath), 'utf8')) as unknown);
  assertSchemaVersion2Document(document);
  return parseAIConfigAllowedRoutes(document.ai_slots);
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-004
export async function readElectronCapabilityContractRefs(
  manifestPath: string,
): Promise<readonly string[]> {
  const document = record(parseYaml(await readFile(await canonicalFile(manifestPath), 'utf8')) as unknown);
  assertSchemaVersion2Document(document);
  if (document.ai_slots === undefined) {
    return [];
  }
  return parseCapabilityContractRefsFromAiSlots(document.ai_slots);
}

function parseCapabilityContractRefsFromAiSlots(value: unknown): readonly string[] {
  if (!Array.isArray(value)) fail('local-development-project-changed');
  const refs: string[] = [];
  const seenContracts = new Set<string>();
  const seenSlotIds = new Set<string>();
  for (const item of value) {
    const slot = record(item);
    const slotId = text(slot.slot_id);
    if (seenSlotIds.has(slotId)) fail('local-development-project-changed');
    seenSlotIds.add(slotId);
    const contract = text(slot.capability_contract);
    if (!seenContracts.has(contract)) {
      seenContracts.add(contract);
      refs.push(contract);
    }
  }
  return refs;
}

function parseAIConfigAllowedRoutes(
  aiSlots: unknown,
): readonly ElectronAIConfigAllowedRoute[] {
  if (aiSlots === undefined) return ['local', 'cloud', 'external'];
  if (!Array.isArray(aiSlots)) fail('local-development-project-changed');
  if (aiSlots.length === 0) return ['local', 'cloud', 'external'];
  const union = new Set<ElectronAIConfigAllowedRoute>();
  for (const item of aiSlots) {
    const slot = record(item);
    if (slot.local_only === true) {
      if (slot.allowed_routes !== undefined) {
        if (!Array.isArray(slot.allowed_routes) || slot.allowed_routes.some((route) => route !== 'local')) {
          fail('local-development-project-changed');
        }
      }
      union.add('local');
      continue;
    }
    if (slot.allowed_routes !== undefined) {
      if (!Array.isArray(slot.allowed_routes) || slot.allowed_routes.length === 0 || slot.allowed_routes.length > 3) {
        fail('local-development-project-changed');
      }
      const seenRoutes = new Set<string>();
      for (const route of slot.allowed_routes) {
        if ((route !== 'local' && route !== 'cloud' && route !== 'external') || seenRoutes.has(route)) {
          fail('local-development-project-changed');
        }
        seenRoutes.add(route);
        union.add(route);
      }
    } else {
      union.add('local');
      union.add('cloud');
      union.add('external');
    }
  }
  if (union.size > 0) {
    return (['local', 'cloud', 'external'] as const).filter((route) => union.has(route));
  }
  return ['local', 'cloud', 'external'];
}

function macOSLocalAppHostPath(): string {
  if (MACOS_PER_USER_RUNTIME_D2) return process.execPath;
  return MACOS_PRODUCTION_LOCAL_APP_HOST_PATH;
}

export async function canonicalElectronMain(plan: ElectronLocalDevelopmentPlan): Promise<string> {
  return canonicalFile(within(plan.projectRoot, plan.mainEntry));
}

function loopbackOrigin(value: unknown): string {
  let url: URL;
  try {
    url = new URL(text(value));
  } catch {
    fail('local-development-dev-server-uncontrolled');
  }
  if (url.protocol !== 'http:'
    || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || !url.port
    || url.username
    || url.password
    || url.pathname !== '/'
    || url.search
    || url.hash) {
    fail('local-development-dev-server-uncontrolled');
  }
  return url.origin;
}

function exactAppId(value: unknown): string {
  const appId = text(value);
  if (appId.length > 160
    || !/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u.test(appId)) {
    fail('local-development-project-changed');
  }
  return appId;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0 || value.length > 4096) {
    fail('local-development-project-changed');
  }
  return value;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('local-development-project-changed');
  return value as Record<string, unknown>;
}

async function canonicalDirectory(value: string): Promise<string> {
  const candidate = path.resolve(text(value));
  const canonical = await realpath(candidate).catch(() => fail('local-development-project-changed'));
  const metadata = await stat(canonical);
  if (!metadata.isDirectory()) fail('local-development-project-changed');
  return canonical;
}

async function canonicalFile(value: string): Promise<string> {
  const canonical = await realpath(value).catch(() => fail('local-development-project-changed'));
  const metadata = await stat(canonical);
  if (!metadata.isFile()) fail('local-development-project-changed');
  return canonical;
}

function within(root: string, candidate: string): string {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    if (relative) fail('local-development-project-changed');
  }
  return path.resolve(candidate);
}

function fail(reasonCode: string): never {
  throw new ElectronLocalDevelopmentPlanError(reasonCode);
}

export class ElectronLocalDevelopmentPlanError extends Error {
  readonly reasonCode: string;

  constructor(reasonCode: string, message = reasonCode) {
    super(message);
    this.name = 'ElectronLocalDevelopmentPlanError';
    this.reasonCode = reasonCode;
  }
}
