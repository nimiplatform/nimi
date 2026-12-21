// Runtime owns source-qualified installed/package state; local-development
// registration remains a separate source; Desktop owns supervised run state.
// Public Catalog facts are accepted only through the Runtime SDK projection.
// The production Apps consumer supplies the sole Runtime Catalog port.
// Rows and actions remain keyed by source identity.

import type {
  LocalDevelopmentRegistration,
  LocalDevelopmentRun,
} from '../local-development/local-development-types.js';
import type { InstalledAppRun } from '../../../shared/installed-app-types.js';
import { AppsPresentationCache } from './apps-presentation-cache.js';
import { CANONICAL_CAPABILITY_IDS } from '@nimiplatform/kit/core/runtime-capabilities';
import type { NimiAIConfigSnapshot } from '@nimiplatform/kit/core/sdk-contract';
import {
  AppPackageJobPhase,
  AppPackageSourceClass,
  AppPackageTerminalResult,
  type ApprovedAppCatalogTarget,
  type AppPackageJob,
  type CommittedAppRelease,
  type AppPackageInfo,
  type GetAppPackageInfoRequest,
} from '@nimiplatform/sdk/runtime/wire-types';

export type DesktopAppAIConfigRoutePosture =
  | 'unconfigured'
  | 'partial-local'
  | 'partial-cloud'
  | 'partial-external'
  | 'partial-mixed'
  | 'local'
  | 'cloud'
  | 'external'
  | 'mixed';

export type DesktopAppAIConfigHealthPosture = 'healthy' | 'blocked' | 'unavailable';

export interface DesktopAppAIConfigIssue {
  readonly capabilityContract: string;
  readonly route: 'local' | 'cloud' | 'external';
  readonly reasons: readonly string[];
  readonly executorRef?: string;
}

export interface DesktopAppAIConfigSummary {
  readonly routePosture: DesktopAppAIConfigRoutePosture;
  readonly healthPosture: DesktopAppAIConfigHealthPosture;
  readonly intentCount: number;
  readonly total: number;
  readonly blockedCount: number;
  readonly localCount: number;
  readonly cloudCount: number;
  readonly externalCount?: number;
  /** Actionable failures within this source's declared usage; empty declarations cover saved intent. */
  readonly issues: readonly DesktopAppAIConfigIssue[];
}

export interface DesktopAppAIConfigReadOptions {
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}

export interface DesktopAppsCatalogReadOptions {
  readonly forceRefresh?: boolean;
  readonly awaitRefresh?: boolean;
}

export interface DesktopAppsCatalogProjection {
  readonly status: 'loading' | 'not-implemented' | 'loaded' | 'stale' | 'unavailable';
  readonly targets: readonly ApprovedAppCatalogTarget[];
  readonly updatedAtUnixMs?: number | null;
  readonly refreshInProgress?: boolean;
  readonly error?: unknown;
}

export type DesktopAppsCatalogTargetsResponse =
  | readonly ApprovedAppCatalogTarget[]
  | {
      readonly targets: readonly ApprovedAppCatalogTarget[];
      readonly stale?: boolean;
      readonly updatedAtUnixMs?: number | null;
      readonly refreshInProgress?: boolean;
    };

export function normalizeCatalogTargetsResponse(
  response: DesktopAppsCatalogTargetsResponse,
): DesktopAppsCatalogProjection {
  if (Array.isArray(response)) {
    return { status: 'loaded', targets: response, updatedAtUnixMs: null, refreshInProgress: false };
  }
  const result = response as {
    readonly targets: readonly ApprovedAppCatalogTarget[];
    readonly stale?: boolean;
    readonly updatedAtUnixMs?: number | null;
    readonly refreshInProgress?: boolean;
  };
  return {
    status: result.stale ? 'stale' : 'loaded',
    targets: result.targets,
    updatedAtUnixMs: typeof result.updatedAtUnixMs === 'number' && Number.isFinite(result.updatedAtUnixMs) && result.updatedAtUnixMs > 0
      ? result.updatedAtUnixMs
      : null,
    refreshInProgress: Boolean(result.refreshInProgress),
  };
}

export interface DesktopAppsProjectionSource {
  readonly presentationCache?: AppsPresentationCache;
  readPackageInfo?(request: GetAppPackageInfoRequest): Promise<AppPackageInfo>;
  listApprovedCatalogTargets?(options?: DesktopAppsCatalogReadOptions): Promise<DesktopAppsCatalogTargetsResponse>;
  listCommittedReleases(): Promise<readonly CommittedAppRelease[]>;
  listPackageJobs(): Promise<readonly AppPackageJob[]>;
  listRegistrations(): Promise<readonly LocalDevelopmentRegistration[]>;
  listRuns(): Promise<readonly LocalDevelopmentRun[]>;
  listInstalledRuns?(): Promise<readonly InstalledAppRun[]>;
  readAppAIConfig?(appId: string, options: DesktopAppAIConfigReadOptions): Promise<NimiAIConfigSnapshot>;
  readAppIcon?(selector: string): Promise<string | null>;
  readProjectReadme?(selector: string): Promise<{ readonly content: string | null; readonly summary?: string | null }>;
}

export interface DesktopAppsCommonIdentity {
  readonly entryKey: string;
  readonly appId: string;
  readonly sourceClass: DesktopAppSourceClass;
  readonly displayName: string;
  readonly updatedAtUnixMs: number;
}

export type DesktopAppSourceClass = 'local_development' | 'user_imported' | 'verified';

export function desktopAppsEntryKey(appId: string, sourceClass: DesktopAppSourceClass, selector = ''): string {
  return sourceClass === 'local_development'
    ? `${sourceClass}:${appId}:${selector}`
    : `${sourceClass}:${appId}`;
}

export interface DesktopAppsEntry {
  readonly appInfo?: AppPackageInfo | null;
  readonly appInfoKey?: string;
  readonly appInfoError?: string | null;
  readonly identity: DesktopAppsCommonIdentity;
  readonly catalogTarget: ApprovedAppCatalogTarget | null;
  readonly catalogStale?: boolean;
  readonly localDevelopment: LocalDevelopmentRegistration | null;
  readonly committedRelease: CommittedAppRelease | null;
  readonly packageJob: AppPackageJob | null;
  readonly run: LocalDevelopmentRun | InstalledAppRun | null;
  readonly aiConfigSummary: DesktopAppAIConfigSummary | null;
  /** Validated source artwork; display content only, never admission or runnable truth. */
  readonly iconUrl: string | null;
  /** Portable App summary, or development project description. */
  readonly summary: string | null;
}

export type DesktopAppsPanelProjection =
  | {
      readonly status: 'loaded';
      readonly entries: readonly DesktopAppsEntry[];
      readonly catalogStatus: DesktopAppsCatalogProjection['status'];
      readonly catalogUpdatedAtUnixMs?: number | null;
      readonly catalogRefreshInProgress?: boolean;
      readonly runtimeError: string | null;
    }
  | { readonly status: 'error'; readonly detail: string };

export type AppsPresentationPatch = Partial<Pick<DesktopAppsEntry, 'iconUrl' | 'summary' | 'appInfo' | 'appInfoKey' | 'appInfoError' | 'aiConfigSummary'>>;

export function appPresentationKey(entry: DesktopAppsEntry): string {
  const dev = entry.localDevelopment;
  return dev ? JSON.stringify([entry.identity.appId, dev.canonicalProjectRoot, dev.sourceGeneration, dev.declarationGeneration])
    : packageInfoKey(entry);
}

export function mergeAppPresentation(current: DesktopAppsPanelProjection | null, selected: DesktopAppsEntry, patch: AppsPresentationPatch): DesktopAppsPanelProjection | null {
  if (current?.status !== 'loaded') return current;
  let changed = false;
  const entries = current.entries.map(entry => {
    if (entry.identity.entryKey !== selected.identity.entryKey || appPresentationKey(entry) !== appPresentationKey(selected)
      || Object.entries(patch).every(([key, value]) => entry[key as keyof AppsPresentationPatch] === value)) return entry;
    changed = true;
    return { ...entry, ...patch };
  });
  return changed ? { ...current, entries } : current;
}

export function retainCurrentAppPresentation(current: DesktopAppsPanelProjection | null, next: DesktopAppsPanelProjection): DesktopAppsPanelProjection {
  if (current?.status !== 'loaded' || next.status !== 'loaded') return next;
  const currentByKey = new Map(current.entries.map(entry => [entry.identity.entryKey, entry]));
  return { ...next, entries: next.entries.map(entry => {
    const latest = currentByKey.get(entry.identity.entryKey);
    return latest && appPresentationKey(latest) === appPresentationKey(entry) ? {
      ...entry, iconUrl: latest.iconUrl, summary: latest.summary, appInfo: latest.appInfo,
      appInfoKey: latest.appInfoKey, appInfoError: latest.appInfoError, aiConfigSummary: latest.aiConfigSummary,
    } : entry;
  }) };
}

const sourceCaches = new WeakMap<DesktopAppsProjectionSource, AppsPresentationCache>();
function presentationCache(source: DesktopAppsProjectionSource): AppsPresentationCache {
  if (source.presentationCache) return source.presentationCache;
  let cache = sourceCaches.get(source);
  if (!cache) { cache = new AppsPresentationCache(); sourceCaches.set(source, cache); }
  return cache;
}

/** Home and Apps cards preserve their source identity; App-only intents must be unambiguous. */
export function resolveRequestedAppDetailEntry(
  entries: readonly DesktopAppsEntry[],
  appId: string,
  entryKey: string | null,
): DesktopAppsEntry | null {
  const candidates = entries.filter((entry) => entry.identity.appId === appId);
  if (entryKey) return candidates.find((entry) => entry.identity.entryKey === entryKey) ?? null;
  return candidates.length === 1 ? candidates[0]! : null;
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-home-009a
// @nimi-authority: rule.nimi.platform.product-lifecycle.p-home-009e
// @nimi-authority: rule.nimi.desktop.shell-ui.r102
export async function projectAppsPanel(
  source: DesktopAppsProjectionSource,
  options: {
    readonly previous?: DesktopAppsPanelProjection | null;
    readonly refreshAIConfig?: boolean;
    readonly aiConfigReadTimeoutMs?: number;
    readonly catalog?: DesktopAppsCatalogProjection;
    readonly onInventory?: (projection: DesktopAppsPanelProjection) => void;
    readonly background?: boolean;
    readonly signal?: AbortSignal;
    readonly onEntry?: (entry: DesktopAppsEntry, patch: AppsPresentationPatch) => void;
  } = {},
): Promise<DesktopAppsPanelProjection> {
  if (
    !source
    || typeof source.listCommittedReleases !== 'function'
    || typeof source.listPackageJobs !== 'function'
    || typeof source.listRegistrations !== 'function'
    || typeof source.listRuns !== 'function'
  ) {
    return { status: 'error', detail: 'projectAppsPanel: Runtime lifecycle and local-development sources are required' };
  }

  try {
    options.signal?.throwIfAborted();
    const runtimeRequest = Promise.all([
      source.listCommittedReleases(),
      source.listPackageJobs(),
    ]).then(([releases, jobs]) => ({ ok: true as const, releases, jobs }))
      .catch((error: unknown) => ({ ok: false as const, error }));
    const catalogResult: DesktopAppsCatalogProjection = options.catalog ?? {
      status: source.listApprovedCatalogTargets ? 'loading' : 'not-implemented', targets: [],
    };
    const [registrations, runs, runtimeResult, installedRuns] = await Promise.all([
      source.listRegistrations().catch((reason: unknown) => { throw new Error(`Development registrations: ${errorMessage(reason)}`); }),
      source.listRuns().catch((reason: unknown) => { throw new Error(`Development runs: ${errorMessage(reason)}`); }),
      runtimeRequest,
      source.listInstalledRuns?.().catch((reason: unknown) => { throw new Error(`Installed runs: ${errorMessage(reason)}`); }) ?? Promise.resolve([] as readonly InstalledAppRun[]),
    ]);
    options.signal?.throwIfAborted();
    const previousEntries = options.previous?.status === 'loaded'
      ? new Map(options.previous.entries.map((entry) => [entry.identity.entryKey, entry]))
      : new Map<string, DesktopAppsEntry>();
    const entriesByKey = new Map<string, DesktopAppsEntry>();
    const runtimeRows = runtimeResult.ok
      ? indexRuntimeLifecycle(runtimeResult.releases, runtimeResult.jobs)
      : {
          releasesByKey: new Map(options.previous?.status === 'loaded'
            ? options.previous.entries.flatMap((entry) => entry.committedRelease
                ? [[entry.identity.entryKey, entry.committedRelease] as const]
                : [])
            : []),
          jobsByKey: new Map(options.previous?.status === 'loaded'
            ? options.previous.entries.flatMap((entry) => entry.packageJob
                ? [[entry.identity.entryKey, entry.packageJob] as const]
                : [])
            : []),
          conflict: null,
        };
    if (runtimeRows.conflict) {
      return { status: 'error', detail: runtimeRows.conflict };
    }
    const catalogRows = indexRuntimeCatalog(catalogResult.targets);
    if (catalogRows.conflict) {
      return { status: 'error', detail: catalogRows.conflict };
    }
    const catalogStale = catalogResult.status === 'stale';
    for (const [entryKey, catalogTarget] of catalogRows.targetsByKey) {
      entriesByKey.set(entryKey, {
        identity: {
          entryKey,
          appId: catalogTarget.appId,
          sourceClass: 'verified',
          displayName: catalogTarget.displayName,
          updatedAtUnixMs: 0,
        },
        catalogTarget,
        catalogStale,
        localDevelopment: null,
        committedRelease: null,
        packageJob: null,
        run: null,
        aiConfigSummary: null,
        iconUrl: null,
        summary: null,
      });
    }
    for (const registration of registrations) {
      const entryKey = desktopAppsEntryKey(registration.appId, 'local_development', registration.selector);
      entriesByKey.set(entryKey, {
        identity: {
          entryKey,
          appId: registration.appId,
          sourceClass: 'local_development',
          displayName: registration.displayName,
          updatedAtUnixMs: registration.updatedAtUnixMs,
        },
        catalogTarget: null,
        localDevelopment: registration,
        committedRelease: null,
        packageJob: null,
        run: runs.find((run) => run.selector === registration.selector) ?? null,
        aiConfigSummary: null,
        iconUrl: null,
        summary: null,
      });
    }
    for (const [entryKey, committedRelease] of runtimeRows.releasesByKey) {
      const sourceClass = runtimeSourceClass(committedRelease.sourceClass);
      const current = entriesByKey.get(entryKey) ?? emptyRuntimeAppsEntry(committedRelease.appId, sourceClass);
      entriesByKey.set(entryKey, {
        ...current,
        identity: {
          ...current.identity,
          displayName: committedRelease.displayName || current.identity.displayName,
          updatedAtUnixMs: Math.max(
            current.identity.updatedAtUnixMs,
            timestampUnixMs(committedRelease.committedAt),
          ),
        },
        committedRelease,
        // An update preserves the registration. A previous process failure belongs to the version that ran.
        run: installedRuns.find((run) => (run.state !== 'crashed' || !run.launchVersion || run.launchVersion === committedRelease.version)
          && run.launchSelector.length === committedRelease.launchSelector.length
          && run.launchSelector.every((byte, index) => byte === committedRelease.launchSelector[index])) ?? null,
      });
    }
    for (const [entryKey, packageJob] of runtimeRows.jobsByKey) {
      const sourceClass = runtimeSourceClass(packageJob.sourceClass);
      const current = entriesByKey.get(entryKey) ?? emptyRuntimeAppsEntry(packageJob.appId, sourceClass);
      entriesByKey.set(entryKey, {
        ...current,
        identity: {
          ...current.identity,
          updatedAtUnixMs: Math.max(
            current.identity.updatedAtUnixMs,
            timestampUnixMs(packageJob.startedAt),
          ),
        },
        packageJob,
      });
    }
    const mergedEntries = [...entriesByKey.values()].map((entry) => {
      const previous = previousEntries.get(entry.identity.entryKey);
      if (!previous || entry.localDevelopment?.sourceUnavailable) return entry;
      const sameSelection = entry.localDevelopment
        ? previous.localDevelopment?.selector === entry.localDevelopment.selector && appPresentationKey(previous) === appPresentationKey(entry)
        : packageInfoKey(entry) === previous.appInfoKey;
      return sameSelection ? { ...entry, iconUrl: previous.iconUrl, summary: previous.summary, appInfo: previous.appInfo, appInfoKey: previous.appInfoKey, appInfoError: previous.appInfoError, aiConfigSummary: previous.aiConfigSummary } : entry;
    }).sort((left, right) => (
      right.identity.updatedAtUnixMs - left.identity.updatedAtUnixMs
      || left.identity.appId.localeCompare(right.identity.appId)
    ));
    // A catalog that cannot be read is shown as catalog status; it never marks
    // installed Apps as failed.
    const runtimeError = runtimeResult.ok ? null : `Runtime Apps lifecycle list failed: ${errorMessage(runtimeResult.error)}`;
    const inventory: DesktopAppsPanelProjection = {
      status: 'loaded',
      entries: reconcileAppsEntries(previousEntries, mergedEntries),
      catalogStatus: catalogResult.status,
      ...(catalogResult.updatedAtUnixMs ? { catalogUpdatedAtUnixMs: catalogResult.updatedAtUnixMs } : {}),
      ...(catalogResult.refreshInProgress ? { catalogRefreshInProgress: true } : {}),
      runtimeError,
    };
    options.onInventory?.(inventory);
    const enrich = async (): Promise<DesktopAppsPanelProjection> => {
      if (options.signal?.aborted) return inventory;
      const entries = [...inventory.entries];
      const cache = presentationCache(source);
      const content = entries.map((entry, index) => {
        const publish = (patch: AppsPresentationPatch) => {
          if (options.signal?.aborted) return;
          entries[index] = { ...entries[index]!, ...patch };
          options.onEntry?.(entry, patch);
        };
        const dev = entry.localDevelopment;
        if (dev?.sourceUnavailable) return;
        if (dev) {
          const key = appPresentationKey(entry);
          // Icon and README are independent. Neither waits for the other.
          return Promise.all([
            source.readAppIcon ? cache.get(`icon:${key}`, () => source.readAppIcon!(dev.selector), {
              maxAgeMs: 5 * 60_000, onCached: iconUrl => publish({ iconUrl }),
            }).then(iconUrl => publish({ iconUrl })).catch(() => {}) : undefined,
            source.readProjectReadme ? cache.get(`summary:${key}`, async () => {
              const readme = await source.readProjectReadme!(dev.selector);
              return readme.summary || deriveAppSummary(readme.content);
            }, { maxAgeMs: 5 * 60_000, onCached: summary => publish({ summary }) })
              .then(summary => publish({ summary })).catch(() => {}) : undefined,
          ]);
        }
        if (!source.readPackageInfo || (!entry.committedRelease && !entry.catalogTarget)) return Promise.resolve();
        const catalogDisplayKey = entry.catalogTarget
          ? `${entry.catalogTarget.descriptorId}:${entry.catalogTarget.targetId}`
          : packageInfoKey(entry);
        const key = JSON.stringify([entry.identity.sourceClass, entry.identity.appId, entry.committedRelease?.releaseRef ?? catalogDisplayKey]);
        const publishInfo = (appInfo: AppPackageInfo) => publish({
          appInfo, appInfoKey: packageInfoKey(entry), appInfoError: null,
          iconUrl: `data:image/png;base64,${appInfo.iconPngBase64}`, summary: appInfo.summary,
        });
        // Stale catalog browse rows carry no live selector and never perform
        // remote package-info fetches; reuse previously persisted display info only.
        if (!entry.committedRelease && entry.catalogTarget && (entry.catalogStale || entry.catalogTarget.approvedTargetSelector.length === 0)) {
          return cache.readCached<AppPackageInfo>(`package:${key}`)
            .then((cached) => { if (cached) publishInfo(cached); })
            .catch(() => {});
        }
        return cache.get(`package:${key}`, async () => {
          const result = await projectPackageInfo(entry, previousEntries.get(entry.identity.entryKey), source);
          if (!result.appInfo) throw new Error(result.appInfoError ?? 'App information is unavailable');
          return result.appInfo;
        }, { maxAgeMs: entry.committedRelease ? Infinity : 60_000, persist: true, onCached: publishInfo })
          .then(publishInfo).catch(error => publish({ appInfoError: errorMessage(error) }));
      });
      // Configuration has its own bounded lane; slow AI reads cannot consume
      // metadata slots or postpone an icon that has already arrived.
      const configurations = projectEntriesBounded(mergedEntries, async (entry) => {
        const aiConfigSummary = !entry.localDevelopment?.sourceUnavailable && appAccessForAIConfig(entry).includes('runtime.consume')
          ? await projectAppAIConfigSummary({
              appId: entry.identity.appId,
              appAccess: appAccessForAIConfig(entry),
              declaredCapabilities: entry.localDevelopment?.capabilityContractRefs
                ?? entry.appInfo?.capabilityContractRefs ?? null,
              source,
              previous: previousEntries.get(entry.identity.entryKey)?.aiConfigSummary ?? null,
              refresh: options.refreshAIConfig !== false,
              timeoutMs: options.aiConfigReadTimeoutMs ?? 10_000,
              signal: options.signal,
            })
          : null;
        if (options.signal?.aborted) return;
        const index = mergedEntries.indexOf(entry);
        entries[index] = { ...entries[index]!, aiConfigSummary };
        if (options.refreshAIConfig !== false) options.onEntry?.(entry, { aiConfigSummary });
      }, options.signal);
      // Background artwork remains independent, while the caller's AI lane
      // stays occupied until every requested configuration read has settled.
      await Promise.all([...(options.background ? [] : content), configurations]);
      return { ...inventory, entries: reconcileAppsEntries(previousEntries, entries) };
    };
    if (options.background) {
      // Publish membership before any metadata callbacks (including warm-cache
      // hits). Slow artwork never holds a lifecycle or configuration reload.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    return await enrich();
  } catch (error) {
    return {
      status: 'error',
      detail: `Apps inventory projection failed: ${errorMessage(error)}`,
    };
  }
}

function emptyRuntimeAppsEntry(appId: string, sourceClass: Exclude<DesktopAppSourceClass, 'local_development'>): DesktopAppsEntry {
  const entryKey = desktopAppsEntryKey(appId, sourceClass);
  return {
    identity: { entryKey, appId, sourceClass, displayName: appId, updatedAtUnixMs: 0 },
    catalogTarget: null,
    localDevelopment: null,
    committedRelease: null,
    packageJob: null,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: null,
  };
}

function indexRuntimeCatalog(targets: readonly ApprovedAppCatalogTarget[]): {
  readonly targetsByKey: Map<string, ApprovedAppCatalogTarget>;
  readonly conflict: string | null;
} {
  const targetsByKey = new Map<string, ApprovedAppCatalogTarget>();
  for (const target of targets) {
    const entryKey = desktopAppsEntryKey(target.appId, 'verified');
    if (targetsByKey.has(entryKey)) {
      return { targetsByKey, conflict: `Runtime Apps Catalog conflict: multiple targets for ${entryKey}` };
    }
    targetsByKey.set(entryKey, cloneApprovedAppCatalogTarget(target));
  }
  return { targetsByKey, conflict: null };
}

function cloneApprovedAppCatalogTarget(target: ApprovedAppCatalogTarget): ApprovedAppCatalogTarget {
  return {
    ...target,
    approvedTargetSelector: target.approvedTargetSelector.slice(),
    appAccess: [...target.appAccess],
    capabilityContractRefs: [...target.capabilityContractRefs],
    osStorageDisclosures: target.osStorageDisclosures.map((disclosure) => ({ ...disclosure })),
  };
}

function indexRuntimeLifecycle(
  releases: readonly CommittedAppRelease[],
  jobs: readonly AppPackageJob[],
): {
  readonly releasesByKey: Map<string, CommittedAppRelease>;
  readonly jobsByKey: Map<string, AppPackageJob>;
  readonly conflict: string | null;
} {
  const releasesByKey = new Map<string, CommittedAppRelease>();
  for (const release of releases) {
    const sourceClass = runtimeSourceClass(release.sourceClass);
    const entryKey = desktopAppsEntryKey(release.appId, sourceClass);
    if (releasesByKey.has(entryKey)) {
      return {
        releasesByKey,
        jobsByKey: new Map(),
        conflict: `Runtime Apps lifecycle conflict: multiple committed releases for ${entryKey}`,
      };
    }
    releasesByKey.set(entryKey, release);
  }

  const jobsByOwner = new Map<string, AppPackageJob[]>();
  for (const job of jobs) {
    const entryKey = desktopAppsEntryKey(job.appId, runtimeSourceClass(job.sourceClass));
    const ownerJobs = jobsByOwner.get(entryKey) ?? [];
    ownerJobs.push(job);
    jobsByOwner.set(entryKey, ownerJobs);
  }
  const jobsByKey = new Map<string, AppPackageJob>();
  for (const [entryKey, ownerJobs] of jobsByOwner) {
    const active = ownerJobs.filter((job) => !isTerminalPackageJob(job));
    if (active.length > 1) {
      return {
        releasesByKey,
        jobsByKey,
        conflict: `Runtime Apps lifecycle conflict: multiple active package jobs for ${entryKey}`,
      };
    }
    const latestTerminal = ownerJobs
      .filter(isTerminalPackageJob)
      .sort((left, right) => (
        timestampUnixMs(right.startedAt) - timestampUnixMs(left.startedAt)
        || bytesKey(left.jobId).localeCompare(bytesKey(right.jobId))
      ))[0] ?? null;
    const current = active[0] ?? (latestTerminal && isFailedPackageJob(latestTerminal)
      ? latestTerminal
      : null);
    if (current) jobsByKey.set(entryKey, current);
  }
  return { releasesByKey, jobsByKey, conflict: null };
}

function runtimeSourceClass(sourceClass: AppPackageSourceClass): 'verified' | 'user_imported' {
  if (sourceClass === AppPackageSourceClass.USER_IMPORTED) return 'user_imported';
  if (sourceClass === AppPackageSourceClass.VERIFIED) return 'verified';
  throw new Error(`Unsupported Runtime App package source: ${String(sourceClass)}`);
}

function isTerminalPackageJob(job: AppPackageJob): boolean {
  return job.phase === AppPackageJobPhase.COMPLETED
    || job.phase === AppPackageJobPhase.FAILED
    || job.phase === AppPackageJobPhase.CANCELED;
}

function isFailedPackageJob(job: AppPackageJob): boolean {
  return job.phase === AppPackageJobPhase.FAILED
    || job.terminalResult === AppPackageTerminalResult.FAILED;
}

function bytesKey(value: Uint8Array): string {
  return Array.from(value, (item) => item.toString(16).padStart(2, '0')).join('');
}

export function timestampUnixMs(timestamp: { readonly seconds: string; readonly nanos: number } | undefined): number {
  if (!timestamp) return 0;
  const seconds = Number(timestamp.seconds);
  if (!Number.isSafeInteger(seconds) || !Number.isInteger(timestamp.nanos)) return 0;
  return seconds * 1_000 + timestamp.nanos / 1_000_000;
}

function appAccessForAIConfig(entry: DesktopAppsEntry): readonly string[] {
  if (entry.localDevelopment) return entry.localDevelopment.appAccess;
  return entry.committedRelease?.appAccess ?? [];
}

export function packageInfoKey(entry: DesktopAppsEntry): string {
  if (entry.committedRelease) {
    return `installed:${bytesKey(entry.committedRelease.launchSelector)}:${entry.committedRelease.releaseRef}`;
  }
  if (entry.catalogTarget) {
    return entry.catalogTarget.approvedTargetSelector.length > 0
      ? `catalog:${bytesKey(entry.catalogTarget.approvedTargetSelector)}`
      : `catalog-stale:${entry.catalogTarget.descriptorId}:${entry.catalogTarget.targetId}`;
  }
  return '';
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042c
async function projectPackageInfo(entry: DesktopAppsEntry, previous: DesktopAppsEntry | undefined, source: DesktopAppsProjectionSource): Promise<Pick<DesktopAppsEntry, 'appInfo' | 'appInfoKey' | 'appInfoError'>> {
  if (entry.localDevelopment || !source.readPackageInfo) return {};
  const release = entry.committedRelease;
  const target = entry.catalogTarget;
  if (!release && !target) return {};
  const key = packageInfoKey(entry);
  if (previous?.appInfo && previous.appInfoKey === key) return { appInfo: previous.appInfo, appInfoKey: key, appInfoError: null };
  try {
    const info = await source.readPackageInfo({
      approvedTargetSelector: release ? new Uint8Array() : target!.approvedTargetSelector,
      launchSelector: release?.launchSelector ?? new Uint8Array(),
      installedReleaseRef: release?.releaseRef ?? '',
    });
    if (info.appId !== entry.identity.appId || info.version !== (release?.version ?? target?.version) || !info.iconPngBase64) throw new Error('App information does not match the selected release');
    return { appInfo: info, appInfoKey: key, appInfoError: null };
  } catch (error) {
    return { appInfo: null, appInfoKey: key, appInfoError: errorMessage(error) };
  }
}

const APP_SUMMARY_MAX_LENGTH = 160;

/**
 * Card intro derived from the host-read root NIMI_APP.md: the first prose
 * paragraph after skipping headings, badge/link rows, images, HTML blocks,
 * lists, quotes, tables, and fenced code. Presentation content only.
 */
export function deriveAppSummary(readmeContent: string | null): string | null {
  if (!readmeContent) return null;
  const paragraph: string[] = [];
  let inFence = false;
  for (const rawLine of readmeContent.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('```')) {
      if (paragraph.length > 0) break;
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (line === '') {
      if (paragraph.length > 0) break;
      continue;
    }
    if (paragraph.length === 0 && isNonProseReadmeLine(line)) continue;
    if (paragraph.length > 0 && line.startsWith('#')) break;
    paragraph.push(line);
  }
  const text = paragraph
    .join(' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/[*_~`]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (text === '') return null;
  return text.length > APP_SUMMARY_MAX_LENGTH
    ? `${text.slice(0, APP_SUMMARY_MAX_LENGTH)}…`
    : text;
}

function isNonProseReadmeLine(line: string): boolean {
  return line.startsWith('#')
    || line.startsWith('!')
    || line.startsWith('<')
    || line.startsWith('[')
    || line.startsWith('>')
    || line.startsWith('|')
    || /^[-*+]\s/u.test(line)
    || /^\d+[.)]\s/u.test(line)
    || /^(-{3,}|={3,}|\*{3,}|_{3,})$/u.test(line);
}

async function projectEntriesBounded<TInput, TOutput>(
  input: readonly TInput[],
  project: (value: TInput) => Promise<TOutput>,
  signal?: AbortSignal,
): Promise<readonly TOutput[]> {
  const output = new Array<TOutput>(input.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < input.length && !signal?.aborted) {
      const index = cursor;
      cursor += 1;
      output[index] = await project(input[index]!);
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(4, input.length) },
    () => worker(),
  ));
  return output;
}

async function projectAppAIConfigSummary(input: {
  readonly appId: string;
  readonly declaredCapabilities: readonly string[] | null;
  readonly appAccess: readonly string[];
  readonly source: DesktopAppsProjectionSource;
  readonly previous: DesktopAppAIConfigSummary | null;
  readonly refresh: boolean;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}): Promise<DesktopAppAIConfigSummary | null> {
  if (!input.appAccess.includes('runtime.consume')) return null;
  if (!input.refresh) return input.previous;
  if (input.signal?.aborted) return input.previous;
  if (!input.source.readAppAIConfig) return unavailableAIConfigSummary();
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abortRead: (() => void) | undefined;
  try {
    const cancelled = new Promise<never>((_resolve, reject) => {
      abortRead = () => {
        controller.abort(input.signal?.reason);
        reject(input.signal?.reason ?? new DOMException('Apps projection cancelled', 'AbortError'));
      };
      input.signal?.addEventListener('abort', abortRead, { once: true });
    });
    const timedOut = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort('desktop-app-ai-config-summary-timeout');
        reject(new Error('Nimi App AIConfig summary read timed out'));
      }, input.timeoutMs);
    });
    const snapshot = await Promise.race([
      input.source.readAppAIConfig(input.appId, {
        timeoutMs: input.timeoutMs,
        signal: controller.signal,
      }),
      timedOut,
      cancelled,
    ]);
    return summarizeAppAIConfig(snapshot, input.declaredCapabilities);
  } catch {
    return input.signal?.aborted ? input.previous : unavailableAIConfigSummary(input.previous);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (abortRead) input.signal?.removeEventListener('abort', abortRead);
  }
}

export function summarizeAppAIConfig(
  snapshot: NimiAIConfigSnapshot,
  declaredCapabilities: readonly string[] | null = [],
): DesktopAppAIConfigSummary {
  const config = snapshot.config;
  const capabilities = config?.capabilities ?? [];
  const localCount = capabilities.filter((entry) => entry.route.oneofKind === 'local').length;
  const cloudCount = capabilities.filter((entry) => entry.route.oneofKind === 'cloud').length;
  const externalCount = capabilities.filter((entry) => entry.route.oneofKind === 'external').length;
  const intentCount = localCount + cloudCount + externalCount;
  const total = CANONICAL_CAPABILITY_IDS.length;
  const partial = intentCount > 0 && intentCount < total;
  const activeRouteKinds = (localCount > 0 ? 1 : 0) + (cloudCount > 0 ? 1 : 0) + (externalCount > 0 ? 1 : 0);
  const route = activeRouteKinds > 1
    ? 'mixed'
    : externalCount > 0 ? 'external' : cloudCount > 0 ? 'cloud' : 'local';
  const routePosture: DesktopAppAIConfigRoutePosture = intentCount === 0
    ? 'unconfigured'
    : partial ? `partial-${route}` : route;
  const effectiveByCapability = new Map(
    snapshot.effectiveSelections.map((selection) => [selection.capabilityContract, selection]),
  );
  const blockedCount = capabilities.filter((capability) => {
    const state = effectiveByCapability.get(capability.capabilityContract)?.state;
    return state === 'missing' || state === 'blocked';
  }).length;
  const effectiveUnavailable = capabilities.some((capability) => {
    const state = effectiveByCapability.get(capability.capabilityContract)?.state;
    return state === undefined || state === 'unavailable';
  });
  const healthPosture: DesktopAppAIConfigHealthPosture = effectiveUnavailable
    ? 'unavailable'
    : blockedCount > 0 ? 'blocked' : 'healthy';
  const relevant = new Set(declaredCapabilities ?? []);
  const issues = capabilities.flatMap((capability): DesktopAppAIConfigIssue[] => {
    if (declaredCapabilities === null) return [];
    if (relevant.size > 0 && !relevant.has(capability.capabilityContract)) return [];
    const selection = effectiveByCapability.get(capability.capabilityContract);
    const route = capability.route.oneofKind;
    if (!selection || !['missing', 'blocked'].includes(selection.state) || (route !== 'local' && route !== 'cloud' && route !== 'external')) return [];
    const executorRef = capability.route.oneofKind === 'external'
      ? capability.route.external.executorRef.trim()
      : '';
    return [{
      capabilityContract: capability.capabilityContract,
      route,
      reasons: selection.reasons,
      ...(executorRef ? { executorRef } : {}),
    }];
  });
  return { routePosture, healthPosture, intentCount, total, blockedCount, localCount, cloudCount, externalCount, issues };
}

function unavailableAIConfigSummary(
  previous: DesktopAppAIConfigSummary | null = null,
): DesktopAppAIConfigSummary {
  if (previous) return { ...previous, healthPosture: 'unavailable', issues: [] };
  return {
    routePosture: 'unconfigured',
    healthPosture: 'unavailable',
    intentCount: 0,
    total: CANONICAL_CAPABILITY_IDS.length,
    blockedCount: 0,
    localCount: 0,
    cloudCount: 0,
    externalCount: 0,
    issues: [],
  };
}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const cause = (error as { readonly cause?: unknown }).cause;
  if (cause instanceof Error && cause.message) return `${error.message}: ${cause.message}`;
  return error.message;
}

/**
 * Structural sharing: an entry whose projected inputs are unchanged keeps its
 * previous object identity, so memoized list rows skip re-rendering on quiet
 * polls. Wire payloads are compared by their serialized content.
 */
function reconcileAppsEntries(
  previousEntries: ReadonlyMap<string, DesktopAppsEntry>,
  entries: readonly DesktopAppsEntry[],
): readonly DesktopAppsEntry[] {
  if (previousEntries.size === 0) return entries;
  return entries.map((entry) => {
    const previous = previousEntries.get(entry.identity.entryKey);
    return previous && appsEntryEqual(previous, entry) ? previous : entry;
  });
}

function appsEntryEqual(left: DesktopAppsEntry, right: DesktopAppsEntry): boolean {
  return left.identity.entryKey === right.identity.entryKey
    && left.appInfo === right.appInfo
    && left.appInfoKey === right.appInfoKey
    && left.appInfoError === right.appInfoError
    && left.identity.appId === right.identity.appId
    && left.identity.sourceClass === right.identity.sourceClass
    && left.identity.displayName === right.identity.displayName
    && left.identity.updatedAtUnixMs === right.identity.updatedAtUnixMs
    && left.iconUrl === right.iconUrl
    && left.summary === right.summary
    && Boolean(left.catalogStale) === Boolean(right.catalogStale)
    && stableJson(left.catalogTarget) === stableJson(right.catalogTarget)
    && stableJson(left.localDevelopment) === stableJson(right.localDevelopment)
    && stableJson(left.committedRelease) === stableJson(right.committedRelease)
    && stableJson(left.packageJob) === stableJson(right.packageJob)
    && stableJson(left.run) === stableJson(right.run)
    && stableJson(left.aiConfigSummary) === stableJson(right.aiConfigSummary);
}

function stableJson(value: unknown): string {
  return value === undefined || value === null ? '' : JSON.stringify(value);
}
