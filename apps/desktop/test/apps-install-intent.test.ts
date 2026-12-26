import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  approvedCatalogTargetMatchesIntent,
  createAppsInstallIntentController,
  snapshotAppsInstallIntent,
  type AppsInstallStartResult,
} from '../src/shell/renderer/features/apps/apps-install-intent.js';
import { createNimiError } from '@nimiplatform/sdk';
import {
  AppPackageJobKind,
  AppPackageJobPhase,
  AppPackageSourceClass,
  ReasonCode,
  type StartAppPackageInstallResponse,
  type ApprovedAppCatalogTarget,
} from '@nimiplatform/sdk/runtime/wire-types';
import { readApprovedCatalog, resolveApprovedCatalogTarget } from '../src/shell/renderer/features/apps/apps-catalog.js';
import { startAppsPackageInstall, startAppsPackageUpdate } from '../src/shell/renderer/features/apps/apps-install-runtime.js';
import { canRequestCatalogUpdate, hasAvailableCatalogUpdate } from '../src/shell/renderer/features/apps/apps-card-actions.js';

function catalogTarget(overrides: Partial<ApprovedAppCatalogTarget> = {}): ApprovedAppCatalogTarget {
  return {
    approvedTargetSelector: new Uint8Array([1, 2, 3]),
    observedRegistryRevision: 'a'.repeat(40),
    descriptorId: 'publisher.example@1.2.3',
    appId: 'publisher.example',
    displayName: 'Example App',
    version: '1.2.3',
    publisherGithubNamespace: 'publisher',
    sourceRepository: 'https://github.com/publisher/example',
    sourceLicenseSpdxExpression: 'MIT',
    appAccess: ['runtime.consume'],
    capabilityContractRefs: ['text.generate'],
    storagePolicyKind: 'nimi-mediated-default',
    osStorageDisclosures: [],
    targetId: 'windows-x86_64',
    os: 'windows',
    arch: 'x86_64',
    assetName: 'publisher.example-1.2.3-windows-x86_64.nimiapp',
    assetSize: '42',
    executionProfileRef: 'windows-user-mode-as-invoker-v1',
    windowsCodeSigning: 'unsigned',
    macosNotarization: 'not-applicable',
    policyBlocked: false,
    policyRevision: '0',
    productOrigin: '',
    admissionTrustTier: '',
    ...overrides,
  };
}

describe('Desktop approved App install intent', () => {
  it('requires exact macOS absent-native-posture confirmation without creating a job on cancel', async () => {
    let starts = 0;
    const controller = createAppsInstallIntentController({ startInstall: async () => { starts += 1; return { kind: 'started' }; }, refresh: () => undefined });
    const macos = catalogTarget({ os: 'macos', arch: 'arm64', targetId: 'macos-aarch64', executionProfileRef: 'macos-user-mode-same-session-v1', windowsCodeSigning: 'not-applicable', macosNotarization: 'absent' });
    assert.equal((await controller.requestInstall(macos)).kind, 'confirmation-required');
    assert.equal(controller.pending()?.os, 'macos');
    controller.cancel();
    assert.equal((await controller.confirm()).kind, 'no-pending-intent');
    assert.equal(starts, 0);
    const signed = { ...macos, macosDeveloperIdSubject: 'Developer ID Application: Publisher', observedSigningSubject: 'Developer ID Application: Publisher' };
    assert.equal((await controller.requestInstall(signed)).kind, 'confirmation-required');
    await controller.confirm();
    assert.equal(starts, 1);
    assert.equal((await controller.requestInstall({ ...signed, macosNotarization: 'notarized' })).kind, 'start-result');
    assert.equal(starts, 2);
    assert.throws(() => snapshotAppsInstallIntent({ ...macos, macosNotarization: 'notarized' }), /Contradictory macOS/u);
    assert.throws(() => snapshotAppsInstallIntent({ ...signed, observedSigningSubject: 'different' }), /Contradictory macOS/u);
  });
  it('offers only newer verified versions and requires the current Host to be stopped', () => {
    const entry = { catalogTarget: catalogTarget(), committedRelease: { sourceClass: AppPackageSourceClass.VERIFIED, version: '1.2.2' }, localDevelopment: null, packageJob: null, run: null };
    assert.equal(canRequestCatalogUpdate(entry), true);
    assert.equal(hasAvailableCatalogUpdate({ ...entry, run: { state: 'running' } }), true);
    assert.equal(canRequestCatalogUpdate({ ...entry, run: { state: 'running' } }), false);
    assert.equal(canRequestCatalogUpdate({ ...entry, catalogTarget: catalogTarget({ policyBlocked: true }) }), false);
    assert.equal(canRequestCatalogUpdate({ ...entry, committedRelease: { ...entry.committedRelease, version: '1.2.3' } }), false);
    assert.equal(canRequestCatalogUpdate({ ...entry, committedRelease: { ...entry.committedRelease, version: '1.3.0' } }), false);
    assert.equal(canRequestCatalogUpdate({ ...entry, localDevelopment: {} }), false);
  });

  it('freezes both update selectors and dispatches only once after confirmation', async () => {
    const calls: unknown[] = [];
    const controller = createAppsInstallIntentController({ startInstall: async () => { throw new Error('wrong operation'); }, startUpdate: async (target, installed, version) => { calls.push([[...target], [...installed], version]); return { kind: 'started' }; }, refresh: () => undefined });
    const installed = { displayName: 'Example', appAccess: [], programFilesMissing: false, productOrigin: '', admissionTrustTier: '', appId: 'publisher.example', sourceClass: AppPackageSourceClass.VERIFIED, version: '1.2.2', releaseRef: 'old-release', launchSelector: new Uint8Array([4, 5, 6]) };
    const target = catalogTarget();
    const result = await controller.requestUpdate(target, installed);
    assert.equal(result.kind, 'confirmation-required');
    assert.equal(controller.pending()?.update?.installedVersion, '1.2.2');
    target.approvedTargetSelector[0] = 9;
    installed.launchSelector[0] = 9;
    assert.equal(calls.length, 0);
    await controller.confirm();
    assert.deepEqual(calls, [[[1, 2, 3], [4, 5, 6], "1.2.2"]]);
    assert.equal((await controller.confirm()).kind, 'no-pending-intent');
    await controller.requestUpdate(catalogTarget(), installed);
    controller.cancel();
    assert.equal((await controller.confirm()).kind, 'no-pending-intent');
    assert.equal(calls.length, 1);
  });

  it('requires an UPDATE response and preserves the Runtime stop-required result', async () => {
    const target = new TextEncoder().encode('approved-update');
    const response: StartAppPackageInstallResponse = { reasonCode: ReasonCode.ACTION_EXECUTED, job: { jobId: new Uint8Array([1]), appId: 'publisher.example', kind: AppPackageJobKind.UPDATE, sourceClass: AppPackageSourceClass.VERIFIED, phase: AppPackageJobPhase.QUEUED, targetRef: 'approved-update', progressBasis: 0, bytesCompleted: '0', stepsCompleted: '0', terminalResult: 0, reasonCode: '', cancelable: true, queuePosition: 1, speedBytesPerSec: '0', etaSeconds: '0', displayName: 'Example', targetVersion: '1.2.3', previousVersion: '1.2.2', targetOs: 'windows', targetArch: 'x86_64' } };
    assert.deepEqual(await startAppsPackageUpdate(async (request) => { assert.deepEqual([...request.launchSelector], [5]); assert.equal(request.installedVersion, "1.2.2"); return response; }, target, new Uint8Array([5]), "1.2.2"), { kind: 'started' });
    response.job!.kind = AppPackageJobKind.INSTALL;
    await assert.rejects(startAppsPackageUpdate(async () => response, target, new Uint8Array([5]), "1.2.2"), /inconsistent/);
    assert.deepEqual(await startAppsPackageUpdate(async () => { throw createNimiError({ reasonCode: 'APP_PACKAGE_HOST_RUNNING', message: 'stop first' }); }, target, new Uint8Array([5]), "1.2.2"), { kind: 'host-running' });
  });

  it('starts only from the same opaque selector and rejects a different returned job', async () => {
    const selector = new TextEncoder().encode('opaque-approved-target');
    const original = selector.slice();
    let sent: Uint8Array = new Uint8Array();
    const response: StartAppPackageInstallResponse = {
      reasonCode: ReasonCode.ACTION_EXECUTED,
      job: {
        jobId: new Uint8Array([1]), appId: 'publisher.example',
        kind: AppPackageJobKind.INSTALL, sourceClass: AppPackageSourceClass.VERIFIED,
        phase: AppPackageJobPhase.QUEUED, targetRef: 'opaque-approved-target',
        progressBasis: 0, bytesCompleted: '0', stepsCompleted: '0',
        terminalResult: 0, reasonCode: '', cancelable: true, queuePosition: 1, speedBytesPerSec: '0', etaSeconds: '0', displayName: 'Example', targetVersion: '1.2.3', previousVersion: '1.2.2', targetOs: 'windows', targetArch: 'x86_64',
      },
    };
    const started = startAppsPackageInstall(async (request) => {
      sent = request.approvedTargetSelector;
      return response;
    }, selector);
    selector[0] = 0;
    assert.deepEqual(await started, { kind: 'started' });
    assert.deepEqual(sent, original);
    response.job!.targetRef = 'another-approved-target';
    await assert.rejects(startAppsPackageInstall(async () => response, original), /inconsistent/u);
  });

  it('preserves Runtime stale and policy outcomes without another start request', async () => {
    let calls = 0;
    const selector = new Uint8Array([1]);
    assert.deepEqual(await startAppsPackageInstall(async () => {
      calls += 1;
      throw createNimiError({ reasonCode: 'APP_PACKAGE_SELECTION_STALE', message: 'stale' });
    }, selector), { kind: 'stale-selection' });
    const blocked = createNimiError({
      reasonCode: 'APP_PACKAGE_POLICY_BLOCKED', message: 'blocked',
      details: { reasonMetadata: { policy_reason: 'maintainer-suspended', policy_revision: '7' } },
    });
    assert.deepEqual(await startAppsPackageInstall(async () => {
      calls += 1;
      throw blocked;
    }, selector), { kind: 'policy-blocked', reason: 'maintainer-suspended', revision: '7' });
    assert.equal(calls, 2);
    blocked.details = { reasonMetadata: {} };
    await assert.rejects(startAppsPackageInstall(async () => { throw blocked; }, selector),
      (error) => error === blocked);
  });

  it('copies the exact selector and Cancel creates no install request', async () => {
    const calls: Uint8Array[] = [];
    const controller = createAppsInstallIntentController({
      startInstall: async (selector) => {
        calls.push(selector);
        return { kind: 'started' };
      },
      refresh: () => undefined,
    });
    const target = catalogTarget();
    const requested = await controller.requestInstall(target);
    assert.equal(requested.kind, 'confirmation-required');
    target.approvedTargetSelector[0] = 9;
    assert.deepEqual([...controller.pending()!.approvedTargetSelector], [1, 2, 3]);
    assert.equal(controller.pending()!.publisherGithubNamespace, 'publisher');
    controller.cancel();
    assert.equal((await controller.confirm()).kind, 'no-pending-intent');
    assert.equal(calls.length, 0);
  });

  it('consumes unsigned confirmation once and signed Install is already explicit intent', async () => {
    const calls: Uint8Array[] = [];
    const controller = createAppsInstallIntentController({
      startInstall: async (selector) => {
        calls.push(selector);
        return { kind: 'started' };
      },
      refresh: () => undefined,
    });
    await controller.requestInstall(catalogTarget());
    assert.deepEqual((await controller.confirm()), { kind: 'start-result', result: { kind: 'started' } });
    assert.equal((await controller.confirm()).kind, 'no-pending-intent');
    assert.equal(calls.length, 1);

    const signed = await controller.requestInstall(catalogTarget({
      windowsCodeSigning: 'signed', observedSigningSubject: 'CN=Publisher',
    }));
    assert.deepEqual(signed, { kind: 'start-result', result: { kind: 'started' } });
    assert.equal(calls.length, 2);
  });

  it('keeps policy blocking separate from stale selection and refreshes both', async () => {
    let refreshes = 0;
    let next: AppsInstallStartResult = { kind: 'stale-selection' };
    const controller = createAppsInstallIntentController({
      startInstall: async () => next,
      refresh: () => { refreshes += 1; },
    });
    await controller.requestInstall(catalogTarget());
    assert.deepEqual((await controller.confirm()), {
      kind: 'start-result', result: { kind: 'stale-selection' },
    });
    assert.equal(refreshes, 1);

    const blockedBeforeIntent = await controller.requestInstall(catalogTarget({
      policyBlocked: true, policyReason: 'security-review-revoked', policyRevision: '7',
    }));
    assert.deepEqual(blockedBeforeIntent, {
      kind: 'policy-blocked', reason: 'security-review-revoked', revision: '7',
    });
    assert.equal(refreshes, 2);

    next = { kind: 'policy-blocked', reason: 'new-block', revision: '8' };
    await controller.requestInstall(catalogTarget());
    assert.deepEqual((await controller.confirm()), { kind: 'start-result', result: next });
    assert.equal(refreshes, 3);
  });

  it('preserves the original choice across unrelated commits and rejects changed disclosure facts', () => {
    const target = catalogTarget();
    const intent = snapshotAppsInstallIntent(target);
    assert.equal(approvedCatalogTargetMatchesIntent(target, intent), true);
    assert.equal(approvedCatalogTargetMatchesIntent(catalogTarget({ policyBlocked: true }), intent), false);
    assert.equal(approvedCatalogTargetMatchesIntent(catalogTarget({
      observedRegistryRevision: 'c'.repeat(40), approvedTargetSelector: new Uint8Array([1, 2, 4]),
    }), intent), true);
    assert.equal(approvedCatalogTargetMatchesIntent(catalogTarget({ approvedTargetSelector: new Uint8Array() }), intent), true);
    assert.equal(approvedCatalogTargetMatchesIntent(catalogTarget({ targetId: 'desktop-universal' }), intent), false);
    assert.equal(approvedCatalogTargetMatchesIntent(catalogTarget({ appAccess: ['realm.data'] }), intent), false);
    assert.equal(approvedCatalogTargetMatchesIntent(catalogTarget({ version: '1.2.4' }), intent), false);
    assert.deepEqual([...intent.approvedTargetSelector], [1, 2, 3]);
  });

  it('starts managed-web desktop-universal installation directly in one step and rejects contradictory posture', async () => {
    let starts = 0;
    const controller = createAppsInstallIntentController({
      startInstall: async () => { starts += 1; return { kind: 'started' }; },
      refresh: () => undefined,
    });
    const managedWeb = catalogTarget({
      targetId: 'desktop-universal',
      os: 'any',
      arch: 'any',
      assetName: 'publisher.example-1.2.3-desktop-universal.nimiapp',
      executionProfileRef: 'nimi-managed-web-v1',
      windowsCodeSigning: 'not-applicable',
      macosNotarization: 'not-applicable',
    });
    const result = await controller.requestInstall(managedWeb);
    assert.deepEqual(result, { kind: 'start-result', result: { kind: 'started' } });
    assert.equal(starts, 1);
    assert.equal(snapshotAppsInstallIntent(managedWeb).os, 'any');
    assert.throws(
      () => snapshotAppsInstallIntent({ ...managedWeb, windowsCodeSigning: 'unsigned' }),
      /Contradictory managed-web posture/u,
    );
    assert.throws(
      () => snapshotAppsInstallIntent({ ...managedWeb, executionProfileRef: 'windows-user-mode-as-invoker-v1' }),
      /Unsupported App Catalog target/u,
    );
    assert.throws(
      () => snapshotAppsInstallIntent(catalogTarget({
        os: 'windows',
        arch: 'x86_64',
        targetId: 'windows-x86_64',
        executionProfileRef: 'nimi-managed-web-v1',
        windowsCodeSigning: 'signed',
        macosNotarization: 'notarized',
        observedSigningSubject: 'CN=Publisher',
      })),
      /Unsupported App Catalog target/u,
    );
    assert.throws(
      () => snapshotAppsInstallIntent(catalogTarget({
        os: 'windows',
        arch: 'x86_64',
        targetId: 'windows-x86_64',
        executionProfileRef: 'windows-user-mode-as-invoker-v1',
        windowsCodeSigning: 'signed',
        macosNotarization: 'notarized',
        observedSigningSubject: 'CN=Publisher',
      })),
      /Contradictory Windows native posture/u,
    );
  });

  it('fails closed on an unsupported target or native posture', () => {
    assert.throws(() => snapshotAppsInstallIntent(catalogTarget({ targetId: 'macos-aarch64', os: 'macos', arch: 'aarch64' })), /Unsupported App Catalog target/u);
    assert.throws(() => snapshotAppsInstallIntent(catalogTarget({ windowsCodeSigning: 'invalid' })), /Unsupported Windows native posture/u);
    assert.throws(() => snapshotAppsInstallIntent(catalogTarget({ windowsCodeSigning: 'signed' })), /Contradictory Windows native posture/u);
    assert.throws(() => snapshotAppsInstallIntent(catalogTarget({ observedSigningSubject: 'CN=Publisher' })), /Contradictory Windows native posture/u);
  });

  it('ships truthful unsigned disclosure in both Desktop locales', () => {
    for (const locale of ['en', 'zh']) {
      const document = JSON.parse(readFileSync(new URL(`../src/shell/renderer/locales/${locale}/56-Apps.json`, import.meta.url), 'utf8')) as {
        catalog: { unsignedConfirmMessage: string; unsignedConfirmInstall: string };
        sourceBadge: { verified: string };
      };
      assert.match(document.catalog.unsignedConfirmMessage, locale === 'en' ? /sandbox/iu : /沙盒/u);
      assert.match(document.catalog.unsignedConfirmMessage, locale === 'en' ? /neither .* guarantees safety/iu : /不保证安全/u);
      assert.match(document.catalog.unsignedConfirmInstall, locale === 'en' ? /non-elevated|administrator/iu : /非提权|管理员/u);
      assert.doesNotMatch(document.sourceBadge.verified, /certif|认证/iu);
    }
  });
});

describe('Desktop install intent carries the publisher safety declaration', () => {
  const declaration = {
    intendedAudience: 'teen', contentDescriptors: ['violence'], aiDirectInteraction: true, aiInteractionNotice: 'present', aiRiskFeatures: [], aiSubjectNotice: 'not-applicable',
    aiOutputs: [], publisherDirectExternalNetwork: false, telemetry: [], thirdPartyAccount: 'none', userContentSharing: 'none', commercialFeatures: [], sensitiveDataCategories: [], highImpactDecisionUses: [],
  };
  it('snapshots the admitted declaration or null when undeclared without adding a confirmation', async () => {
    assert.equal(snapshotAppsInstallIntent(catalogTarget()).safetyDeclaration, null);
    assert.deepEqual(snapshotAppsInstallIntent(catalogTarget({ safetyDeclaration: declaration })).safetyDeclaration, declaration);
    let starts = 0;
    const controller = createAppsInstallIntentController({ startInstall: async () => { starts += 1; return { kind: 'started' }; }, refresh: () => undefined });
    const signed = catalogTarget({ windowsCodeSigning: 'signed', observedSigningSubject: 'CN=Publisher', safetyDeclaration: declaration });
    assert.equal((await controller.requestInstall(signed)).kind, 'start-result', 'a declaration never adds a confirmation for a signed target');
    assert.equal(starts, 1);
  });
  it('keeps the installed declaration on an update intent so the confirmation can show the difference', async () => {
    const controller = createAppsInstallIntentController({
      startInstall: async () => ({ kind: 'started' }),
      startUpdate: async () => ({ kind: 'started' }),
      refresh: () => undefined,
    });
    const installed = { appId: 'publisher.example', version: '1.0.0', launchSelector: new Uint8Array([9, 9]) } as unknown as Parameters<typeof controller.requestUpdate>[1];
    const result = await controller.requestUpdate(catalogTarget({ safetyDeclaration: declaration }), installed, null);
    assert.equal(result.kind, 'confirmation-required');
    assert.equal(controller.pending()?.update?.installedSafetyDeclaration, null);
    assert.deepEqual(controller.pending()?.safetyDeclaration, declaration);
    const unknown = await controller.requestUpdate(catalogTarget({ safetyDeclaration: declaration }), installed);
    assert.equal(unknown.kind, 'confirmation-required');
    assert.equal(controller.pending()?.update?.installedSafetyDeclaration, undefined, 'an unread installed declaration stays unknown rather than undeclared');
  });
});

it('queries installed updates with zero IDs and rechecks a stale selection once without changing targets', async () => {
  const requests: unknown[] = [];
  const selection = { appId: 'publisher.example', targetId: 'windows-x86_64', version: '1.2.3' };
  let version = '1.2.4';
  let resolveCalls = 0;
  const stale = createNimiError({ reasonCode: 'APP_PACKAGE_SELECTION_STALE', message: 'stale' });
  const apps: Parameters<typeof resolveApprovedCatalogTarget>[0] = {
    async listApprovedAppCatalogTargets(request) {
      requests.push(request);
      return {
        targets: request.appIds.length ? [catalogTarget({ version, approvedTargetSelector: new Uint8Array() })] : [],
        reasonCode: ReasonCode.ACTION_EXECUTED, updatedAt: undefined, refreshInProgress: false, stale: false,
        hostTarget: 'windows-x86_64',
      };
    },
    async resolveApprovedAppTarget(request) {
      resolveCalls++;
      assert.deepEqual(request, selection);
      if (resolveCalls < 3) throw stale;
      return { reasonCode: ReasonCode.ACTION_EXECUTED, target: catalogTarget() };
    },
  };
  const updates = await readApprovedCatalog(apps);
  assert.equal(updates.hostTarget, 'windows-x86_64');
  assert.deepEqual(updates.targets, []);
  await assert.rejects(resolveApprovedCatalogTarget(apps, selection), error => error === stale);
  assert.equal(resolveCalls, 1);
  version = '1.2.3';
  assert.equal((await resolveApprovedCatalogTarget(apps, selection)).version, selection.version);
  assert.equal(resolveCalls, 3);
  assert.deepEqual(requests, [
    { appIds: [], forceRefresh: false, awaitRefresh: false },
    { appIds: ['publisher.example'], forceRefresh: true, awaitRefresh: false },
    { appIds: ['publisher.example'], forceRefresh: true, awaitRefresh: false },
  ]);
  await assert.rejects(resolveApprovedCatalogTarget({
    ...apps,
    resolveApprovedAppTarget: async () => ({ reasonCode: ReasonCode.ACTION_EXECUTED, target: catalogTarget({ version: '1.2.4' }) }),
  }, selection), /selected App version/);
  await assert.rejects(resolveApprovedCatalogTarget({
    resolveApprovedAppTarget: async () => { throw stale; },
    listApprovedAppCatalogTargets: async () => { throw new Error('offline'); },
  }, selection), error => error === stale, 'failed refresh must not hide the need to choose again');
});
