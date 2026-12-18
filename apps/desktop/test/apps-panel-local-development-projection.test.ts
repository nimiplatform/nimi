import { PNG } from 'pngjs';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { LocalDevelopmentRegistration, LocalDevelopmentRun } from '../src/shell/renderer/features/local-development/local-development-types.js';
import { deriveAppSummary, desktopAppsEntryKey, projectAppsPanel, resolveRequestedAppDetailEntry, type DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection.js';
import {
  filterAppGroupsByState,
  groupAppsEntries,
  isGroupInstalled,
  sortAppGroups,
  splitRailGroups,
} from '../src/shell/renderer/features/apps/apps-entry-groups.js';
import {
  AppPackageJobKind,
  AppPackageJobPhase,
  AppPackageProgressBasis,
  AppPackageSourceClass,
  AppPackageTerminalResult,
  type ApprovedAppCatalogTarget,
  type AppPackageJob,
  type CommittedAppRelease,
} from '@nimiplatform/sdk/runtime/wire-types';

function registration(overrides: Partial<LocalDevelopmentRegistration> = {}): LocalDevelopmentRegistration {
  return {
    selector: 'dev-example-shared', appId: 'example.shared', displayName: 'Example development App',
    canonicalProjectRoot: '/projects/example.shared', shell: 'electron', appAccess: ['runtime.consume'],
    aiConfigAllowedRoutes: ['local', 'cloud'], capabilityContractRefs: [], sourceGeneration: 1, declarationGeneration: 1,
    registeredAtUnixMs: 1_700_000_000_000, updatedAtUnixMs: 1_700_000_001_000,
    ...overrides,
  };
}

function run(): LocalDevelopmentRun {
  return {
    selector: 'dev-example-shared', appId: 'example.shared', displayName: 'Example development App', canonicalProjectRoot: '/projects/example.shared',
    shell: 'electron', state: 'running', message: '', retryable: false, hostGeneration: 1,
  };
}

function release(sourceClass: AppPackageSourceClass, version: string): CommittedAppRelease {
  return {
    displayName: 'Example installed App', appAccess: [], programFilesMissing: false, appId: 'example.shared', sourceClass, version, releaseRef: `release:${sourceClass}:${version}`,
    launchSelector: new Uint8Array([sourceClass]), committedAt: { seconds: '1788134400', nanos: 0 },
  };
}

function job(sourceClass: AppPackageSourceClass, phase = AppPackageJobPhase.DOWNLOADING): AppPackageJob {
  return {
    jobId: new Uint8Array([sourceClass, phase]), appId: 'example.shared', sourceClass,
    kind: AppPackageJobKind.UPDATE, targetRef: `target:${sourceClass}`, phase,
    progressBasis: AppPackageProgressBasis.INDETERMINATE, bytesCompleted: '0', stepsCompleted: '0',
    terminalResult: AppPackageTerminalResult.UNSPECIFIED, reasonCode: '', cancelable: true,
    queuePosition: 0, speedBytesPerSec: '0', etaSeconds: '0', displayName: 'Example', targetVersion: '2.0.0', previousVersion: '1.0.0', targetOs: 'windows', targetArch: 'x86_64',
    startedAt: { seconds: '1788134401', nanos: 0 },
  };
}

function catalogTarget(overrides: Partial<ApprovedAppCatalogTarget> = {}): ApprovedAppCatalogTarget {
  return {
    approvedTargetSelector: new Uint8Array([1, 2, 3]), observedRegistryRevision: 'a'.repeat(40),
    descriptorId: 'example.shared@2.0.0', appId: 'example.shared', displayName: 'Example Catalog App', version: '2.0.0',
    publisherGithubNamespace: 'publisher', sourceRepository: 'https://github.com/publisher/example.shared', sourceLicenseSpdxExpression: 'MIT', appAccess: ['runtime.consume'],
    capabilityContractRefs: [], storagePolicyKind: 'nimi-mediated-default', osStorageDisclosures: [],
    targetId: 'windows-x86_64', os: 'windows', arch: 'x86_64', assetName: 'example.shared-2.0.0-windows-x86_64.nimiapp',
    assetSize: '42', executionProfileRef: 'windows-user-mode-as-invoker-v1', windowsCodeSigning: 'unsigned', macosNotarization: 'not-applicable', policyBlocked: false, policyRevision: '0', productOrigin: '', admissionTrustTier: '',
    ...overrides,
  };
}

const emptyLocal = {
  listRegistrations: async () => [] as LocalDevelopmentRegistration[],
  listRuns: async () => [] as LocalDevelopmentRun[],
};

describe('Desktop Apps source-qualified projection', () => {
  it('keeps a crash on the version that exited when an update retains its launch selector', async () => {
    const imported = AppPackageSourceClass.USER_IMPORTED;
    const original = release(imported, '1.0.0');
    for (const version of ['1.0.0', '1.0.1']) {
      const projection = await projectAppsPanel({
        ...emptyLocal, listPackageJobs: async () => [],
        listCommittedReleases: async () => [release(imported, version)],
        listInstalledRuns: async () => [{
          launchSelector: [...original.launchSelector], launchVersion: original.version, state: 'crashed',
          accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '',
        }],
      });
      assert.equal(projection.status, 'loaded');
      if (projection.status !== 'loaded') return;
      const entry = projection.entries[0]!;
      assert.equal(entry.committedRelease?.version, version);
      if (version === original.version) assert.equal(entry.run?.state, 'crashed');
      else assert.equal(entry.run, null);
    }
  });

  it('keeps local-development and verified rows distinct for one appId', async () => {
    const projection = await projectAppsPanel({
      listRegistrations: async () => [registration()], listRuns: async () => [run()],
      listCommittedReleases: async () => [release(AppPackageSourceClass.VERIFIED, '1.0.0')],
      listPackageJobs: async () => [job(AppPackageSourceClass.VERIFIED)],
    });
    assert.equal(projection.status, 'loaded');
    if (projection.status !== 'loaded') return;
    assert.equal(projection.catalogStatus, 'not-implemented');
    assert.deepEqual(projection.entries.map((entry) => entry.identity.sourceClass).sort(), ['local_development', 'verified']);
    assert.equal(new Set(projection.entries.map((entry) => entry.identity.entryKey)).size, 2);
    assert.equal(projection.entries.find((entry) => entry.identity.sourceClass === 'local_development')?.run?.state, 'running');
    assert.equal(projection.entries.find((entry) => entry.identity.sourceClass === 'verified')?.committedRelease?.version, '1.0.0');
  });

  it('merges one Catalog target with the same verified lifecycle row without collapsing Developer Mode', async () => {
    const target = catalogTarget();
    const projection = await projectAppsPanel({
      listApprovedCatalogTargets: async () => [target],
      listRegistrations: async () => [registration()], listRuns: async () => [run()],
      listCommittedReleases: async () => [release(AppPackageSourceClass.VERIFIED, '2.0.0')],
      listPackageJobs: async () => [],
    }, { catalog: { status: 'loaded', targets: [target] } });
    assert.equal(projection.status, 'loaded');
    if (projection.status !== 'loaded') return;
    assert.equal(projection.catalogStatus, 'loaded');
    assert.equal(projection.entries.length, 2);
    const verified = projection.entries.find((entry) => entry.identity.sourceClass === 'verified');
    assert.equal(verified?.identity.displayName, 'Example installed App');
    assert.equal(verified?.catalogTarget?.descriptorId, 'example.shared@2.0.0');
    assert.equal(verified?.committedRelease?.version, '2.0.0');
    target.approvedTargetSelector[0] = 9;
    assert.deepEqual([...(verified?.catalogTarget?.approvedTargetSelector ?? [])], [1, 2, 3]);
  });

  it('joins same-app local-development runs only by exact selector', async () => {
    const second = registration({
      selector: 'dev-example-shared-second',
      displayName: 'Second development App',
      canonicalProjectRoot: '/projects/example.shared.second',
      updatedAtUnixMs: 1_700_000_002_000,
    });
    const projection = await projectAppsPanel({
      listRegistrations: async () => [registration(), second],
      listRuns: async () => [run()],
      listCommittedReleases: async () => [],
      listPackageJobs: async () => [],
    });
    assert.equal(projection.status, 'loaded');
    if (projection.status !== 'loaded') return;
    const first = projection.entries.find((entry) => entry.localDevelopment?.selector === 'dev-example-shared');
    const other = projection.entries.find((entry) => entry.localDevelopment?.selector === 'dev-example-shared-second');
    assert.equal(first?.run && 'selector' in first.run ? first.run.selector : undefined, 'dev-example-shared');
    assert.equal(other?.run, null);
  });

  it('permits one verified active job and rejects duplicates', async () => {
    const allowed = await projectAppsPanel({ ...emptyLocal, listCommittedReleases: async () => [], listPackageJobs: async () => [job(AppPackageSourceClass.VERIFIED)] });
    assert.equal(allowed.status, 'loaded');
    const conflict = await projectAppsPanel({ ...emptyLocal, listCommittedReleases: async () => [], listPackageJobs: async () => [job(AppPackageSourceClass.VERIFIED), job(AppPackageSourceClass.VERIFIED, AppPackageJobPhase.VERIFYING)] });
    assert.equal(conflict.status, 'error');
    if (conflict.status === 'error') assert.match(conflict.detail, /verified:example\.shared/u);
  });

  it('projects installed rows without fabricating catalog or running truth', async () => {
    const projection = await projectAppsPanel({ ...emptyLocal, listCommittedReleases: async () => [release(AppPackageSourceClass.VERIFIED, '2.0.0')], listPackageJobs: async () => [] });
    assert.equal(projection.status, 'loaded');
    if (projection.status !== 'loaded') return;
    assert.equal(projection.entries[0]?.identity.entryKey, desktopAppsEntryKey('example.shared', 'verified'));
    assert.equal(projection.entries[0]?.localDevelopment, null);
    assert.equal(projection.entries[0]?.run, null);
    assert.equal(projection.entries[0]?.aiConfigSummary, null);
  });

  it('keeps imported, verified and development sources independent for the same app', async () => {
    const projection = await projectAppsPanel({
      ...emptyLocal,
      listRegistrations: async () => [registration()],
      listApprovedCatalogTargets: async () => [catalogTarget()],
      listCommittedReleases: async () => [release(AppPackageSourceClass.VERIFIED, '2.0.0'), release(AppPackageSourceClass.USER_IMPORTED, '1.0.0')],
      listPackageJobs: async () => [],
    }, { catalog: { status: 'loaded', targets: [catalogTarget()] } });
    assert.equal(projection.status, 'loaded');
    if (projection.status !== 'loaded') return;
    assert.deepEqual(projection.entries.map((entry) => entry.identity.sourceClass).sort(), ['local_development', 'user_imported', 'verified']);
    const imported = projection.entries.find((entry) => entry.identity.sourceClass === 'user_imported');
    assert.equal(imported?.catalogTarget, null);
    assert.equal(imported?.committedRelease?.version, '1.0.0');
    // An update card must open its verified detail even when imported and dev entries coexist.
    const verifiedKey = desktopAppsEntryKey('example.shared', 'verified');
    assert.equal(resolveRequestedAppDetailEntry(projection.entries, 'example.shared', verifiedKey)?.identity.sourceClass, 'verified');
    assert.equal(resolveRequestedAppDetailEntry(projection.entries, 'example.shared', null), null);
    assert.equal(resolveRequestedAppDetailEntry(projection.entries, 'example.shared', 'removed-entry'), null);
    assert.equal(resolveRequestedAppDetailEntry(projection.entries, 'another.app', verifiedKey), null);
    assert.equal(resolveRequestedAppDetailEntry([imported!], 'example.shared', null), imported);
  });

  it('fails closed on the unknown package source wire value', async () => {
    const projection = await projectAppsPanel({
      ...emptyLocal,
      listCommittedReleases: async () => [release(99 as AppPackageSourceClass, '2.0.0')],
      listPackageJobs: async () => [],
    });
    assert.equal(projection.status, 'error');
    if (projection.status === 'error') assert.match(projection.detail, /unsupported Runtime App package source: 99/iu);
  });

  it('marks catalog search unimplemented instead of calling Realm or returning fake rows', async () => {
    const projection = await projectAppsPanel({ ...emptyLocal, listCommittedReleases: async () => [], listPackageJobs: async () => [] });
    assert.deepEqual(projection, { status: 'loaded', entries: [], catalogStatus: 'not-implemented', runtimeError: null });
  });
});

describe('Desktop Apps project summary projection', () => {
  it('derives the card summary from the host-read project README', async () => {
    const projection = await projectAppsPanel({
      ...emptyLocal,
      listRegistrations: async () => [registration()],
      listCommittedReleases: async () => [],
      listPackageJobs: async () => [],
      readProjectReadme: async (selector: string) => {
        assert.equal(selector, 'dev-example-shared');
        return { content: '# Example App\n\n[![badge](img)](link)\n\n本地示例 App，用来演示平台能力。\n\n## Usage\n' };
      },
    });
    assert.equal(projection.status, 'loaded');
    if (projection.status !== 'loaded') return;
    assert.equal(projection.entries[0]?.summary, '本地示例 App，用来演示平台能力。');
  });

  it('keeps the summary null when the README bridge or prose is absent', async () => {
    const withoutBridge = await projectAppsPanel({
      ...emptyLocal,
      listRegistrations: async () => [registration()],
      listCommittedReleases: async () => [],
      listPackageJobs: async () => [],
    });
    assert.equal(withoutBridge.status, 'loaded');
    if (withoutBridge.status !== 'loaded') return;
    assert.equal(withoutBridge.entries[0]?.summary, null);

    const emptyReadme = await projectAppsPanel({
      ...emptyLocal,
      listRegistrations: async () => [registration()],
      listCommittedReleases: async () => [],
      listPackageJobs: async () => [],
      readProjectReadme: async () => ({ content: '# Only a title\n\n- bullet list is not an intro\n' }),
    });
    assert.equal(emptyReadme.status, 'loaded');
    if (emptyReadme.status !== 'loaded') return;
    assert.equal(emptyReadme.entries[0]?.summary, null);
  });

  it('reuses the previous summary while the registration is unchanged', async () => {
    let reads = 0;
    const source = {
      ...emptyLocal,
      listRegistrations: async () => [registration()],
      listCommittedReleases: async () => [],
      listPackageJobs: async () => [],
      readProjectReadme: async () => {
        reads += 1;
        return { content: '第一段简介。' };
      },
    };
    const first = await projectAppsPanel(source);
    assert.equal(first.status, 'loaded');
    if (first.status !== 'loaded') return;
    assert.equal(first.entries[0]?.summary, '第一段简介。');
    const second = await projectAppsPanel(source, { previous: first });
    assert.equal(second.status, 'loaded');
    if (second.status !== 'loaded') return;
    assert.equal(second.entries[0]?.summary, '第一段简介。');
    assert.equal(reads, 1, 'unchanged registration must not re-read the README');
  });
});

describe('deriveAppSummary', () => {
  it('skips headings, badges, HTML, and fences to reach the first prose paragraph', () => {
    const readme = [
      '# Title',
      '',
      '<p align="center"><img src="x.png" /></p>',
      '',
      '[![ci](badge.svg)](ci)',
      '',
      '```sh',
      'npm install',
      '```',
      '',
      '第一行简介。',
      '第二行继续。',
      '',
      '## 安装',
    ].join('\n');
    assert.equal(deriveAppSummary(readme), '第一行简介。 第二行继续。');
  });

  it('strips inline markdown and bounds the excerpt', () => {
    assert.equal(
      deriveAppSummary('使用 [Nimi SDK](https://example.com) 和 `nimi-app` 构建 **本地** App。'),
      '使用 Nimi SDK 和 nimi-app 构建 本地 App。',
    );
    const long = deriveAppSummary(`开头${'很长的介绍'.repeat(40)}`);
    assert.ok(long !== null && long.length <= 161 && long.endsWith('…'), 'expected a bounded excerpt');
  });

  it('returns null for empty or non-prose content', () => {
    assert.equal(deriveAppSummary(null), null);
    assert.equal(deriveAppSummary(''), null);
    assert.equal(deriveAppSummary('# 只有标题\n\n- 只有列表\n'), null);
  });
});

it('reads portable information for the exact installed source and replaces it with the release', async () => {
  let currentVersion = '1.0.0';
  const calls: string[] = [];
  const source = {
    listRegistrations: async () => [], listRuns: async () => [], listPackageJobs: async () => [],
    listCommittedReleases: async () => [release(AppPackageSourceClass.USER_IMPORTED, currentVersion)],
    readPackageInfo: async (request: import('@nimiplatform/sdk/runtime/wire-types').GetAppPackageInfoRequest) => {
      assert.equal(request.approvedTargetSelector.length, 0);
      assert.deepEqual(request.launchSelector, release(AppPackageSourceClass.USER_IMPORTED, currentVersion).launchSelector);
      calls.push(request.installedReleaseRef);
      return {
        appId: 'example.shared', version: currentVersion, targetId: 'macos-aarch64', displayName: 'Example App', summary: `Summary ${currentVersion}`,
        acceptsPcWorkHandoff: false, embodimentFormats: [], iconPngBase64: PNG.sync.write(Object.assign(new PNG({ width: 128, height: 128 }), { data: Buffer.alloc(128 * 128 * 4, 255) })).toString('base64'), readmeMarkdown: 'Use the app.', releaseNotesMarkdown: currentVersion, licenseIdentifier: 'MIT', licenseText: 'MIT',
        appAccess: [], capabilityContractRefs: [], storagePolicyKind: 'nimi-mediated-default', osStorageDisclosure: [], author: '', homepageUrl: '', supportUrl: '',
      };
    },
  };
  const first = await projectAppsPanel(source);
  assert.equal(first.status, 'loaded');
  if (first.status !== 'loaded') return;
  assert.equal(first.entries[0]?.summary, 'Summary 1.0.0');
  const second = await projectAppsPanel(source, { previous: first, onInventory: (inventory) => {
    if (inventory.status === 'loaded') assert.equal(inventory.entries[0]?.appInfo, first.entries[0]?.appInfo);
  } });
  assert.equal(calls.length, 1);
  currentVersion = '2.0.0';
  const third = await projectAppsPanel(source, { previous: second });
  assert.equal(third.status, 'loaded');
  if (third.status === 'loaded') assert.equal(third.entries[0]?.summary, 'Summary 2.0.0');
  assert.equal(calls.length, 2);
});

it('keeps App information failures visible without retrying on every lifecycle poll', async () => {
  const target = catalogTarget();
  let attempts = 0;
  const source = {
    listRegistrations: async () => [], listRuns: async () => [], listPackageJobs: async () => [], listCommittedReleases: async () => [],
    listApprovedCatalogTargets: async () => [target],
    readPackageInfo: async (request: import('@nimiplatform/sdk/runtime/wire-types').GetAppPackageInfoRequest) => {
      attempts += 1;
      assert.deepEqual(request.approvedTargetSelector, target.approvedTargetSelector);
      assert.equal(request.launchSelector.length, 0);
      throw new Error('information asset unavailable');
    },
  };
  const first = await projectAppsPanel(source, { catalog: { status: 'loaded', targets: [target] } });
  assert.equal(first.status, 'loaded');
  if (first.status === 'loaded') {
    assert.match(first.entries[0]?.appInfoError ?? '', /asset unavailable/u);
    assert.equal(first.entries[0]?.iconUrl, null);
  }
  await projectAppsPanel(source, { previous: first, catalog: { status: 'loaded', targets: [target] } });
  assert.equal(attempts, 1);
});

describe('Desktop Apps projection structural sharing', () => {
  it('reuses entry identity for unchanged inputs across projections', async () => {
    const source = {
      listRegistrations: async () => [registration()],
      listRuns: async () => [run()],
      listCommittedReleases: async () => [release(AppPackageSourceClass.VERIFIED, '1.0.0')],
      listPackageJobs: async () => [job(AppPackageSourceClass.VERIFIED)],
    };
    const first = await projectAppsPanel(source);
    if (first.status !== 'loaded') throw new Error('projection failed');
    const second = await projectAppsPanel(source, { previous: first });
    if (second.status !== 'loaded') throw new Error('projection failed');
    assert.equal(second.entries.length, first.entries.length);
    for (const entry of second.entries) {
      const before: DesktopAppsEntry | undefined = first.entries.find((candidate) => candidate.identity.entryKey === entry.identity.entryKey);
      assert.equal(entry, before, `entry ${entry.identity.entryKey} should keep its object identity`);
    }
  });

  it('rebuilds only the entry whose inputs changed', async () => {
    let version = '1.0.0';
    const source = {
      ...emptyLocal,
      listCommittedReleases: async () => [release(AppPackageSourceClass.VERIFIED, version)],
      listPackageJobs: async () => [],
    };
    const first = await projectAppsPanel(source);
    if (first.status !== 'loaded') throw new Error('projection failed');
    version = '2.0.0';
    const second = await projectAppsPanel(source, { previous: first });
    if (second.status !== 'loaded') throw new Error('projection failed');
    const firstVerified = first.entries.find((entry) => entry.identity.sourceClass === 'verified');
    const secondVerified = second.entries.find((entry) => entry.identity.sourceClass === 'verified');
    assert.notEqual(secondVerified, firstVerified, 'a changed release produces a new entry object');
    assert.equal(secondVerified?.committedRelease?.version, '2.0.0');
  });
});

describe('Desktop Apps Steam-style installed grouping and filtering', () => {
  it('orders installed/local-dev apps above uninstalled catalog apps and supports installed-only filtering', async () => {
    const devReg = registration({ appId: 'example.dev', displayName: 'Dev App', updatedAtUnixMs: 1_000 });
    const runningReg = registration({ selector: 'dev-running', appId: 'example.running', displayName: 'Running App', updatedAtUnixMs: 500 });
    const runningRun: LocalDevelopmentRun = { ...run(), selector: 'dev-running', appId: 'example.running', displayName: 'Running App' };
    const installedRel: CommittedAppRelease = { ...release(AppPackageSourceClass.VERIFIED, '1.0.0'), appId: 'example.installed', displayName: 'Installed App' };
    const catalogOnly = catalogTarget({ appId: 'example.catalog-only', displayName: 'Catalog Only' });

    const projection = await projectAppsPanel({
      listRegistrations: async () => [devReg, runningReg],
      listRuns: async () => [runningRun],
      listCommittedReleases: async () => [installedRel],
      listPackageJobs: async () => [],
      listApprovedCatalogTargets: async () => [catalogOnly],
    }, { catalog: { status: 'loaded', targets: [catalogOnly] } });
    assert.equal(projection.status, 'loaded');
    if (projection.status !== 'loaded') return;

    const groups = sortAppGroups(groupAppsEntries(projection.entries), 'updated');
    const installedFlags = groups.map((group) => ({ appId: group.appId, installed: isGroupInstalled(group) }));
    assert.equal(installedFlags.at(-1)?.appId, 'example.catalog-only');
    assert.equal(installedFlags.at(-1)?.installed, false);
    assert.ok(installedFlags.slice(0, -1).every((item) => item.installed));

    const installedOnly = filterAppGroupsByState(groups, 'installed');
    assert.deepEqual(installedOnly.map((group) => group.appId).sort(), ['example.dev', 'example.installed', 'example.running']);

    const sections = splitRailGroups(groups);
    assert.deepEqual(sections.running.map((group) => group.appId), ['example.running']);
    assert.deepEqual(sections.installed.map((group) => group.appId).sort(), ['example.dev', 'example.installed']);
    assert.deepEqual(sections.catalog.map((group) => group.appId), ['example.catalog-only']);
  });
});
