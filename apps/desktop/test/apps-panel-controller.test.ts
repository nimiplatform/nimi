import { cancelAppDownloadJob, assertCanceledPackageJobResponse, completeAppUninstall, dispatchAppsPanelCardAction } from '../src/shell/renderer/features/apps/apps-package-management.js';
import { createAppsInstallIntentController } from '../src/shell/renderer/features/apps/apps-install-intent.js';
import { createHomeNavigation } from '../src/shell/renderer/app-shell/providers/home-navigation.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyAppsPanelAIConfigAcknowledgement,
  mergeAppsPanelProjection,
  createAppsPanelProjectionReloader,
  appsPanelHasInFlightWork,
  assertAppsAction,
  requestAppsPackageFromDetail,
} from '../src/shell/renderer/features/apps/apps-panel-controller.js';
import type {
  DesktopAppsEntry,
  DesktopAppsPanelProjection,
} from '../src/shell/renderer/features/apps/apps-panel-projection.js';
import type { NimiAIConfigOverwriteResult } from '@nimiplatform/kit/core/sdk-contract';
import {
  actionPlanForEntry,
  canRequestCatalogInstall,
  canRequestUninstall,
  actionPlanForLocalDevelopmentEntry,
} from '../src/shell/renderer/features/apps/apps-card-actions.js';
import {
} from '../src/shell/renderer/features/apps/apps-panel.js';
import {
  AppPackageJobKind,
  AppPackageJobPhase,
  AppPackageProgressBasis,
  AppPackageSourceClass,
  AppPackageTerminalResult,
  ReasonCode,
  type AppPackageJob,
  type ApprovedAppCatalogTarget,
} from '@nimiplatform/sdk/runtime/wire-types';

describe('Desktop Apps controller action boundary', () => {
  it('accepts only the same completed uninstall after losing the host reply, without replaying it', async () => {
    const job = {
      jobId: new Uint8Array([42]), appId: 'publisher.one', targetRef: 'release-one',
      sourceClass: AppPackageSourceClass.VERIFIED, kind: AppPackageJobKind.UNINSTALL,
      phase: AppPackageJobPhase.QUEUED, cancelable: true,
    } as AppPackageJob;
    const completed = { ...job, jobId: job.jobId.slice(), phase: AppPackageJobPhase.COMPLETED, cancelable: false };
    let observed: AppPackageJob = completed;
    const error = new Error('host response timed out');
    const calls: string[] = [];
    const finish = async () => { calls.push('finish'); throw error; };
    const apps: Parameters<typeof completeAppUninstall>[1] = {
      getAppPackageJob: async request => {
        assert.deepEqual(request.jobId, job.jobId);
        calls.push('read');
        return { job: observed, reasonCode: ReasonCode.ACTION_EXECUTED };
      },
      cancelAppPackageJob: async request => {
        assert.deepEqual(request.jobId, job.jobId);
        assert.equal(request.expectedPhase, AppPackageJobPhase.QUEUED);
        calls.push('cancel');
        return { reasonCode: ReasonCode.ACTION_EXECUTED };
      },
    };
    for (const reasonCode of ['', 'program-retained', 'program-cleanup-pending', 'AUDIT_RESULT_UNRECORDED']) {
      calls.length = 0;
      observed = { ...completed, reasonCode };
      assert.equal(await completeAppUninstall(job, apps, finish), '2a');
      assert.deepEqual(calls, ['finish', 'read']);
    }
    for (const other of [{ ...completed, jobId: new Uint8Array([41]) }, { ...completed, targetRef: 'other' },
      { ...completed, phase: AppPackageJobPhase.FAILED }, { ...job, appId: 'publisher.two' }]) {
      calls.length = 0;
      observed = other;
      await assert.rejects(completeAppUninstall(job, apps, finish), error);
      assert.deepEqual(calls, ['finish', 'read']);
    }
    calls.length = 0;
    observed = job;
    await assert.rejects(completeAppUninstall(job, apps, finish), error);
    assert.deepEqual(calls, ['finish', 'read', 'cancel']);
  });

  it('maps stopped development apps to launch, running apps to focus + stop, and transitional failures to stop', () => {
    assert.equal(actionPlanForLocalDevelopmentEntry(null).primary?.id, 'launch');
    const runningPlan = actionPlanForLocalDevelopmentEntry('running');
    assert.equal(runningPlan.primary?.id, 'launch');
    assert.deepEqual(runningPlan.secondary.map((action) => action.id), ['details', 'stop', 'remove']);
    assert.equal(actionPlanForLocalDevelopmentEntry('build-failed').primary?.id, 'stop');
    assert.equal(actionPlanForLocalDevelopmentEntry('cleanup-failed').primary?.id, 'stop');
    assert.equal(actionPlanForLocalDevelopmentEntry('launcher-disconnected').primary?.id, 'launch');
  });

  it('fails closed if an untyped lifecycle action reaches the controller', () => {
    const unsafe = assertAppsAction as unknown as (action: string) => void;
    assert.throws(() => unsafe('update'), /Unsupported Apps action/);
    assert.throws(() => unsafe('repair'), /Unsupported Apps action/);
  });

  it('keeps non-development entries browse-only until installed lifecycle actions exist', () => {
    assert.deepEqual(actionPlanForEntry({ catalogTarget: null, committedRelease: null, localDevelopment: null, packageJob: null, run: null }), {
      primary: null,
      secondary: [{ id: 'details' }],
    });
  });

  it('keeps Catalog cards browse-only and enables install only from eligible detail facts', () => {
    const installable = {
      catalogTarget: { policyBlocked: false }, committedRelease: null, localDevelopment: null, packageJob: null, run: null,
    };
    assert.equal(actionPlanForEntry(installable).primary, null);
    assert.equal(canRequestCatalogInstall(installable), true);
    assert.equal(canRequestCatalogInstall({
      catalogTarget: { policyBlocked: true }, committedRelease: null, localDevelopment: null, packageJob: null, run: null,
    }), false);
    assert.equal(canRequestCatalogInstall({
      catalogTarget: { policyBlocked: false }, committedRelease: null, localDevelopment: null,
      packageJob: { cancelable: false, phase: AppPackageJobPhase.COMMITTING }, run: null,
    }), false);
  });

  it('composes detail Install with the exact unsigned intent controller without a product SDK port', async () => {
    const target = {
      approvedTargetSelector: new Uint8Array([1, 2, 3]), observedRegistryRevision: 'a'.repeat(40),
      descriptorId: 'publisher.example@1.0.0', appId: 'publisher.example', displayName: 'Example App', version: '1.0.0',
      publisherGithubNamespace: 'publisher', targetId: 'windows-x86_64', os: 'windows', arch: 'x86_64',
      executionProfileRef: 'windows-user-mode-as-invoker-v1',
      assetName: 'example.nimiapp', assetSize: '42', windowsCodeSigning: 'unsigned', macosNotarization: 'not-applicable',
      policyBlocked: false, policyRevision: '0', appAccess: [], capabilityContractRefs: [],
      sourceRepository: 'https://github.com/publisher/example', sourceLicenseSpdxExpression: 'MIT',
      storagePolicyKind: 'nimi-mediated-default', osStorageDisclosures: [], productOrigin: 'community', admissionTrustTier: 'community',
    } as ApprovedAppCatalogTarget;
    const starts: Uint8Array[] = [];
    const controller = createAppsInstallIntentController({
      startInstall: async (selector) => { starts.push(selector); return { kind: 'started' }; },
      refresh: () => undefined,
    });
    const requested = await requestAppsPackageFromDetail('install', undefined, target, async () => target, controller);
    assert.equal(requested.kind, 'confirmation-required');
    assert.equal(starts.length, 0);
    await controller.confirm();
    assert.deepEqual(starts.map((selector) => [...selector]), [[1, 2, 3]]);
  });

  it('exposes cancel only for a Runtime-cancelable package job', () => {
    const cancelable = actionPlanForEntry({
      catalogTarget: null,
      localDevelopment: null,
      committedRelease: null,
      packageJob: { cancelable: true, phase: AppPackageJobPhase.DOWNLOADING },
      run: null,
    });
    assert.deepEqual(cancelable.secondary.map((action) => action.id), ['details', 'cancel-job']);
  });

  it('sends the exact observed phase and accepts only a CANCELED receipt for the same job', async () => {
    const requested = {
      jobId: new Uint8Array([1, 2]),
      appId: 'example.catalog-app',
      sourceClass: AppPackageSourceClass.VERIFIED,
      kind: AppPackageJobKind.INSTALL,
      targetRef: 'release:example',
      phase: AppPackageJobPhase.DOWNLOADING,
      progressBasis: AppPackageProgressBasis.INDETERMINATE,
      bytesCompleted: '0',
      stepsCompleted: '0',
      terminalResult: AppPackageTerminalResult.UNSPECIFIED,
      reasonCode: '',
      cancelable: true,
    } as AppPackageJob;
    const canceled = {
      ...requested,
      phase: AppPackageJobPhase.CANCELED,
      terminalResult: AppPackageTerminalResult.CANCELED,
      cancelable: false,
    };
    await cancelAppDownloadJob(requested, async (request) => {
      assert.deepEqual(request, { jobId: requested.jobId, expectedPhase: requested.phase, reasonCode: 'user-canceled' });
      return { job: canceled, reasonCode: ReasonCode.ACTION_EXECUTED };
    });
    assert.doesNotThrow(() => assertCanceledPackageJobResponse(requested, {
      job: canceled,
      reasonCode: ReasonCode.ACTION_EXECUTED,
    }));
    assert.throws(() => assertCanceledPackageJobResponse(requested, {
      job: { ...canceled, jobId: new Uint8Array([9]) },
      reasonCode: ReasonCode.ACTION_EXECUTED,
    }), /Runtime rejected App package job cancellation/);
    assert.throws(() => assertCanceledPackageJobResponse(requested, {
      job: { ...canceled, phase: AppPackageJobPhase.DOWNLOADING },
      reasonCode: ReasonCode.ACTION_EXECUTED,
    }), /Runtime rejected App package job cancellation/);
  });

  it('replaces a stale external detail request when the user selects another App', () => {
    const events: string[] = [];
    const navigation = createHomeNavigation();
    dispatchAppsPanelCardAction({
      entryKey: 'local_development:nimi.parentos:dev-parentos',
      appId: 'nimi.parentos',
      action: 'details',
      navigation,
      runCardAction: (entryKey, action) => events.push(`controller:${entryKey}:${action}`),
    });

    assert.deepEqual(events, []);
    assert.deepEqual(navigation.getSnapshot().current.destination, { id: 'apps', appId: 'nimi.parentos', appEntryKey: 'local_development:nimi.parentos:dev-parentos' });
  });

  it('requests the ai-models section when the AI config pill opens the detail', () => {
    const events: string[] = [];
    const navigation = createHomeNavigation();
    dispatchAppsPanelCardAction({
      entryKey: 'local_development:nimi.parentos:dev-parentos',
      appId: 'nimi.parentos',
      action: 'open-ai-config',
      navigation,
      runCardAction: (entryKey, action) => events.push(`controller:${entryKey}:${action}`),
    });

    assert.deepEqual(events, []);
    assert.equal(navigation.getSnapshot().current.destination.appSection, 'ai-models');
  });

  it('retains an external destination when its App source is selected, without carrying it to another App', async () => {
    const navigation = createHomeNavigation();
    const origin = { id: 'apps', appId: 'nimi.lab', appSection: 'ai-models' } as const;
    for (const appId of ['nimi.lab', 'nimi.parentos']) {
      await navigation.push(origin);
      dispatchAppsPanelCardAction({ entryKey: `local_development:${appId}:source`, appId,
        action: 'details', navigation, runCardAction: () => assert.fail('navigation is not a lifecycle action') });
      assert.deepEqual(navigation.getSnapshot().current.destination, {
        id: 'apps', appId, appEntryKey: `local_development:${appId}:source`,
        ...(appId === 'nimi.lab' ? { appSection: 'ai-models' } : {}),
      });
      await navigation.back();
      assert.deepEqual(navigation.getSnapshot().current.destination, origin);
    }
    navigation.dispose();
  });

  it('returns from connections to the selected App access section and exact source', async () => {
    const navigation = createHomeNavigation();
    const origin = { id: 'apps', appId: 'nimi.lab', appEntryKey: 'local_development:nimi.lab:source', appSection: 'access' } as const;
    await navigation.push(origin);
    await navigation.push({ id: 'connections', connectionAppId: 'nimi.lab' });
    await navigation.back();
    assert.deepEqual(navigation.getSnapshot().current.destination, origin);
    navigation.dispose();
  });

  it('acknowledges AIConfig only on the exact source entry', () => {
    const entry = (entryKey: string, sourceClass: DesktopAppsEntry['identity']['sourceClass']): DesktopAppsEntry => ({
      identity: {
        entryKey,
        appId: 'example.shared',
        sourceClass,
        displayName: 'Example Shared',
        updatedAtUnixMs: 1,
      },
      catalogTarget: null,
      localDevelopment: null,
      committedRelease: null,
      packageJob: null,
      run: null,
      aiConfigSummary: null,
      iconUrl: null,
      summary: null,
    });
    const local = entry('local_development:example.shared:dev-example', 'local_development');
    const verified = entry('verified:example.shared', 'verified');
    const imported = entry('user_imported:example.shared', 'user_imported');
    const current: DesktopAppsPanelProjection = {
      status: 'loaded',
      entries: [local, verified, imported],
      catalogStatus: 'not-implemented',
      runtimeError: null,
    };
    const result: NimiAIConfigOverwriteResult = {
      outcome: 'committed',
      config: { capabilities: [] },
      revision: '2',
    };

    const acknowledged = applyAppsPanelAIConfigAcknowledgement(
      current,
      local.identity.entryKey,
      result,
    );

    assert.equal(acknowledged?.status, 'loaded');
    if (acknowledged?.status !== 'loaded') return;
    assert.notEqual(acknowledged.entries[0]?.aiConfigSummary, null);
    assert.equal(acknowledged.entries[1], verified);
    assert.equal(acknowledged.entries[2], imported);
  });
});

it('supports imported lifecycle without granting Catalog installation or trust', () => {
  const entry = { catalogTarget: null, committedRelease: { sourceClass: AppPackageSourceClass.USER_IMPORTED }, localDevelopment: null, packageJob: null, run: null };
  assert.equal(actionPlanForEntry(entry).primary?.id, 'launch');
  assert.equal(canRequestCatalogInstall(entry), false);
  assert.equal(canRequestUninstall(entry), true);
  assert.deepEqual(actionPlanForEntry(entry).secondary.map((action) => action.id), ['details', 'update']);
  const verified = { ...entry, committedRelease: { sourceClass: AppPackageSourceClass.VERIFIED } };
  assert.equal(actionPlanForEntry(verified).primary?.id, 'launch');
  assert.equal(canRequestUninstall(verified), true);
  assert.deepEqual(actionPlanForEntry({ ...verified, run: { state: 'running' } }).secondary.map((action) => action.id), ['details', 'stop']);
});

it('shows inventory on retry before project content loads, then fills in that content', async () => {
  let finishIcon!: (value: string) => void;
  const icon = new Promise<string>((resolve) => { finishIcon = resolve; });
  let current: DesktopAppsPanelProjection | null = { status: 'error', detail: 'previous inventory failure' };
  let firstPaint!: () => void;
  const painted = new Promise<void>((resolve) => { firstPaint = resolve; });
  let contentPaint!: () => void;
  const contentPainted = new Promise<void>(resolve => { contentPaint = resolve; });
  const reloader = createAppsPanelProjectionReloader({
    source: {
      listCommittedReleases: async () => [], listPackageJobs: async () => [], listRuns: async () => [],
      listRegistrations: async () => [{
        selector: 'dev-project-example', appId: 'example.app', displayName: 'Example',
        canonicalProjectRoot: '/example', shell: 'electron', appAccess: [],
        capabilityContractRefs: [],
        sourceGeneration: 1, declarationGeneration: 1, registeredAtUnixMs: 1, updatedAtUnixMs: 1,
      }],
      readAppIcon: () => icon,
      readProjectReadme: async () => ({ content: '# Example\n\nReal project description.' }),
    },
    getCurrent: () => current,
    commit: (next) => {
      current = next; firstPaint();
      if (next.status === 'loaded' && next.entries[0]?.iconUrl && next.entries[0]?.summary) contentPaint();
    },
  });
  const completed = reloader.reload();
  await Promise.race([painted, new Promise((_, reject) => setTimeout(() => reject(new Error('inventory waited for icon')), 200))]);
  assert.equal((current as DesktopAppsPanelProjection | null)?.status, 'loaded');
  finishIcon('data:image/png;base64,actual');
  await completed;
  await Promise.race([contentPainted, new Promise((_, reject) => setTimeout(() => reject(new Error('content was not published')), 200))]);
  const loaded = current as DesktopAppsPanelProjection | null;
  assert.equal(loaded?.status, 'loaded');
  if (loaded?.status === 'loaded') {
    assert.equal(loaded.entries[0]?.iconUrl, 'data:image/png;base64,actual');
    assert.equal(loaded.entries[0]?.summary, 'Real project description.');
  }
  reloader.dispose();
});

it('local lifecycle refresh completes while Catalog is pending and does not refetch it', async () => {
  let resolveCatalog!: (value: { status: 'loaded'; targets: ApprovedAppCatalogTarget[] }) => void;
  let catalogCalls = 0;
  let version = '1.0.0';
  let current: DesktopAppsPanelProjection | null = null;
  const observations: DesktopAppsPanelProjection[] = [];
  const reloader = createAppsPanelProjectionReloader({
    source: {
      listApprovedCatalogTargets: () => { catalogCalls += 1; return new Promise((resolve) => { resolveCatalog = resolve; }); },
      listCommittedReleases: async () => [{ displayName: 'Example', appAccess: [], programFilesMissing: false, productOrigin: '', admissionTrustTier: '', appId: 'example.app', sourceClass: AppPackageSourceClass.VERIFIED, version, releaseRef: 'release', launchSelector: new Uint8Array([1]) }],
      listPackageJobs: async () => [], listRegistrations: async () => [], listRuns: async () => [],
    },
    getCurrent: () => current,
    commit: (next) => { current = next; observations.push(next); },
  });
  const catalog = reloader.refreshCatalog();
  await reloader.reload(false);
  const initial = observations.at(-1)!;
  assert.equal(initial.status, 'loaded');
  if (initial.status !== 'loaded') throw new Error('local projection failed');
  assert.equal(initial.catalogStatus, 'loading');
  assert.equal(initial.entries[0]?.committedRelease?.version, '1.0.0');
  version = '2.0.0';
  await reloader.reload(false);
  const updated = observations.at(-1)!;
  if (updated.status !== 'loaded') throw new Error('local projection failed');
  assert.equal(updated.entries[0]?.committedRelease?.version, '2.0.0');
  assert.equal(catalogCalls, 1);
  resolveCatalog({ status: 'loaded', targets: [] });
  await catalog;
  const final = observations.at(-1)!;
  if (final.status !== 'loaded') throw new Error('local projection failed');
  assert.equal(final.catalogStatus, 'loaded');
  assert.equal(final.entries[0]?.committedRelease?.version, '2.0.0');
  reloader.dispose();
});

it('a late AI refresh cannot replace information from a newer installed release', () => {
  const entry = (version: string): DesktopAppsEntry => ({
    identity: { entryKey: 'verified:example.app', appId: 'example.app', sourceClass: 'verified', displayName: 'Example', updatedAtUnixMs: 1 },
    committedRelease: { appId: 'example.app', sourceClass: AppPackageSourceClass.VERIFIED, displayName: 'Example', appAccess: [], programFilesMissing: false, productOrigin: '', admissionTrustTier: '', version, releaseRef: `release:${version}`, launchSelector: new Uint8Array([1]) },
    catalogTarget: null, localDevelopment: null, packageJob: null, run: null, aiConfigSummary: null,
    appInfoKey: `installed:01:release:${version}`, iconUrl: `icon:${version}`, summary: `summary:${version}`,
  });
  const projection = (row: DesktopAppsEntry): DesktopAppsPanelProjection => ({ status: 'loaded', catalogStatus: 'loaded', runtimeError: null, entries: [row] });
  const old = projection(entry('1.0.0'));
  const updated = mergeAppsPanelProjection(old, projection(entry('2.0.0')), 'lifecycle');
  const late = mergeAppsPanelProjection(updated, old, 'ai-config');
  assert.equal(late.status, 'loaded');
  if (late.status !== 'loaded') throw new Error('projection did not load');
  assert.equal(late.entries[0]?.committedRelease?.version, '2.0.0');
  assert.equal(late.entries[0]?.iconUrl, 'icon:2.0.0');
  assert.equal(late.entries[0]?.summary, 'summary:2.0.0');
});

describe('appsPanelHasInFlightWork adaptive cadence signal', () => {
  const entryOf = (overrides: Partial<DesktopAppsEntry>): DesktopAppsEntry => ({
    identity: { entryKey: 'verified:example.app', appId: 'example.app', sourceClass: 'verified', displayName: 'Example', updatedAtUnixMs: 0 },
    catalogTarget: null,
    localDevelopment: null,
    committedRelease: null,
    packageJob: null,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: null,
    ...overrides,
  });
  const projectionOf = (entries: DesktopAppsEntry[]): DesktopAppsPanelProjection => ({
    status: 'loaded',
    entries,
    catalogStatus: 'loaded',
    runtimeError: null,
  });
  const jobOf = (phase: AppPackageJobPhase): AppPackageJob => ({
    jobId: new Uint8Array([1]),
    appId: 'example.app',
    sourceClass: AppPackageSourceClass.VERIFIED,
    kind: AppPackageJobKind.INSTALL,
    targetRef: 'release:example:1.0.0',
    phase,
    progressBasis: AppPackageProgressBasis.INDETERMINATE,
    bytesCompleted: '0',
    bytesTotal: '0',
    stepsCompleted: '0',
    terminalResult: AppPackageTerminalResult.UNSPECIFIED,
    reasonCode: '',
    cancelable: true,
    queuePosition: 0, speedBytesPerSec: '0', etaSeconds: '0', displayName: 'Example', targetVersion: '1.0.0', previousVersion: '', targetOs: 'windows', targetArch: 'x86_64',
  });

  it('relaxes on empty, errored, and steady projections', () => {
    assert.equal(appsPanelHasInFlightWork(null), false);
    assert.equal(appsPanelHasInFlightWork({ status: 'error', detail: 'x' }), false);
    assert.equal(appsPanelHasInFlightWork(projectionOf([])), false);
    assert.equal(appsPanelHasInFlightWork(projectionOf([entryOf({
      run: { launchSelector: [1], state: 'running', accessAvailable: true, accessReasonCode: '', message: '' },
    })])), false, 'a steady running App is not in-flight work');
    assert.equal(appsPanelHasInFlightWork(projectionOf([entryOf({ packageJob: jobOf(AppPackageJobPhase.COMPLETED) })])), false);
  });

  it('keeps the fast cadence for active jobs and transitioning runs', () => {
    assert.equal(appsPanelHasInFlightWork(projectionOf([entryOf({ packageJob: jobOf(AppPackageJobPhase.DOWNLOADING) })])), true);
    assert.equal(appsPanelHasInFlightWork(projectionOf([entryOf({ packageJob: jobOf(AppPackageJobPhase.COMMITTING) })])), true);
    assert.equal(appsPanelHasInFlightWork(projectionOf([entryOf({
      run: { launchSelector: [1], state: 'launching', accessAvailable: true, accessReasonCode: '', message: '' },
    })])), true, 'a launching App is still settling');
  });
});
