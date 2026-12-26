import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppPackageJobKind, AppPackageJobPhase, AppPackageSourceClass, type AppPackageJob } from '@nimiplatform/sdk/runtime/wire-types';
import { initI18n, changeLocale } from '../src/shell/renderer/i18n';
import { AppsDownloadsView, downloadJobSelection, failedDownloadNeedsAttention } from '../src/shell/renderer/features/apps/apps-downloads-view.js';
import { dismissDownloadsHint, readDownloadsHintDismissed } from '../src/shell/renderer/features/apps/apps-downloads-hint-preferences.js';
import type { AppsDownloadsContextValue } from '../src/shell/renderer/features/apps/apps-downloads-context.js';
import { DownloadMetrics } from '../src/shell/renderer/components/download-metrics.js';

(globalThis as { React?: typeof React }).React = React;

function job(id = 1, phase = AppPackageJobPhase.QUEUED): AppPackageJob {
  return {
    jobId: new Uint8Array([id]), appId: `example.${id}`, sourceClass: AppPackageSourceClass.VERIFIED, kind: AppPackageJobKind.UPDATE,
    phase, targetRef: 'opaque-target', bytesCompleted: '1024', bytesTotal: '2048', progressBasis: 1, stepsCompleted: '0', terminalResult: 0,
    cancelable: ![AppPackageJobPhase.COMPLETED, AppPackageJobPhase.CANCELED, AppPackageJobPhase.FAILED].includes(phase), reasonCode: '',
    queuePosition: id, speedBytesPerSec: '1024', etaSeconds: '1', displayName: `Test App ${id}`, targetVersion: '2.0.0', previousVersion: '1.0.0',
    targetOs: 'macos', targetArch: 'aarch64', startedAt: { seconds: String(id), nanos: 0 },
    progressObservedAt: { seconds: String(Math.floor(Date.now() / 1000)), nanos: 0 },
  };
}

function render(jobs: AppPackageJob[], selectedJobId: string | null = null, status: 'ready' | 'unavailable' = 'ready') {
  const downloads = { jobs, selectedJobId, view: 'downloads', status, pendingIds: [], error: null } as unknown as AppsDownloadsContextValue;
  return renderToStaticMarkup(<AppsDownloadsView downloads={downloads} entries={[]} onViewApp={() => undefined} onRetry={() => undefined} />);
}

test('downloads renders every queued job and names keyboard reorder controls', async () => {
  await initI18n(); await changeLocale('en');
  const html = render(Array.from({ length: 9 }, (_, index) => job(index + 1)));
  for (let index = 1; index <= 9; index++) assert.ok(html.includes(`Move Test App ${index} up`));
  assert.match(html, /Download Test App 9 next/);
  assert.doesNotMatch(html, /Apps\.downloads\./);
});

test('a download has one progress display and one set of controls with details closed or open', async () => {
  await initI18n(); await changeLocale('en');
  for (const selected of [null, '01']) {
    const html = render([job(1, AppPackageJobPhase.DOWNLOADING)], selected);
    assert.equal((html.match(/role="progressbar"/g) ?? []).length, 1);
    assert.equal((html.match(/aria-label="Pause Test App 1"/g) ?? []).length, 1);
    assert.equal((html.match(/aria-label="Cancel task for Test App 1"/g) ?? []).length, 1);
    assert.equal((html.match(/>Test App 1<\/h3>/g) ?? []).length, 1);
    assert.doesNotMatch(html, /Pause all|Resume all/);
    assert.match(html, /Update 1\.0\.0 → 2\.0\.0/);
    assert.match(html, /cannot open while its update is active, queued, or paused/);
    assert.equal(html.includes('data-testid="apps-download-detail"'), selected !== null);
  }
});

test('opening a recent task keeps it in history and leaves the current download visible once', async () => {
  await initI18n(); await changeLocale('en');
  const html = render([job(1, AppPackageJobPhase.DOWNLOADING), job(2, AppPackageJobPhase.COMPLETED)], '02');
  assert.equal((html.match(/data-testid="app-download-job-01"/g) ?? []).length, 1);
  assert.equal((html.match(/data-testid="app-download-job-02"/g) ?? []).length, 1);
  assert.match(html, /aria-expanded="true" aria-controls="app-download-recent"/);
  assert.match(html, /aria-expanded="true" aria-controls="app-download-details-02"/);
  assert.equal((html.match(/role="progressbar"/g) ?? []).length, 1);
  assert.equal((html.match(/data-testid="apps-download-detail"/g) ?? []).length, 1);
});

test('repairs stay visible through shared-file verification and restoration', async () => {
  await initI18n(); await changeLocale('en');
  const repair = { ...job(1, AppPackageJobPhase.VERIFYING_INSTALLED), kind: AppPackageJobKind.REPAIR };
  const verifying = render([repair], '01');
  assert.match(verifying, /Restore 2\.0\.0/);
  assert.match(verifying, /Checking the shared program files/);
  const completed = render([{ ...repair, phase: AppPackageJobPhase.COMPLETED }], '01');
  assert.match(completed, /Program files for 2\.0\.0 were restored/);
});

test('completed uninstall still reports pending file cleanup and names the current settings action', async () => {
  await initI18n(); await changeLocale('en');
  const pending = { ...job(1, AppPackageJobPhase.COMPLETED), kind: AppPackageJobKind.UNINSTALL, reasonCode: 'program-cleanup-pending' };
  assert.match(render([pending], '01'), /Cleanup pending/);
  assert.match(render([pending], '01'), /Verify &amp; repair local files/);
  await changeLocale('zh');
  assert.match(render([pending], '01'), /检查并修复本地资源/);
});

test('in-flight tasks surface the dismissible background hint while settled history does not', async () => {
  await initI18n(); await changeLocale('en');
  const html = render([job(1)]);
  assert.match(html, /Closing this window will not interrupt them/);
  assert.match(html, /aria-label="Dismiss"/);
  const settled = render([job(1, AppPackageJobPhase.COMPLETED)]);
  assert.doesNotMatch(settled, /Closing this window will not interrupt them/);
});

test('downloads hint dismissal persists through device storage', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  } as unknown as Storage;
  assert.equal(readDownloadsHintDismissed(storage), false);
  dismissDownloadsHint(storage);
  assert.equal(readDownloadsHintDismissed(storage), true);
});

test('completed and canceled detail does not retain update-in-progress instructions', async () => {
  await initI18n(); await changeLocale('en');
  const completed = render([job(1, AppPackageJobPhase.COMPLETED)], '01');
  assert.match(completed, /2\.0\.0 was installed/);
  assert.doesNotMatch(completed, /cannot open while its update/);
  const canceled = render([job(1, AppPackageJobPhase.CANCELED)], '01');
  assert.match(canceled, /Temporary downloads were removed/);
  assert.doesNotMatch(canceled, /cannot open while its update/);
  const paused = render([job(1, AppPackageJobPhase.PAUSED)], '01');
  assert.match(paused, /cannot open while its update is active, queued, or paused/);
  assert.match(paused, /Resuming adds this task to the end/);
});

test('disconnected task view retains bytes and read-only detail while disabling writes', async () => {
  await initI18n(); await changeLocale('zh');
  const html = render([job(1, AppPackageJobPhase.DOWNLOADING)], '01', 'unavailable');
  assert.match(html, /显示上次确认的进度/);
  assert.match(html, /1\.0 KB \/ 2\.0 KB/);
  assert.match(html, /重新获取状态/);
  assert.doesNotMatch(html, /1\.0 KB\/s/);
  assert.doesNotMatch(html, /预计下载剩余 1s/);
});

test('old failures remain history when a later owner job exists', () => {
  const failed = job(1, AppPackageJobPhase.FAILED);
  const retry = { ...job(2), appId: failed.appId };
  assert.equal(failedDownloadNeedsAttention(failed, [failed]), true);
  assert.equal(failedDownloadNeedsAttention(failed, [failed, retry]), false);
});

test('local import tasks preserve source and omit network controls', async () => {
  await initI18n(); await changeLocale('en');
  const imported = { ...job(1, AppPackageJobPhase.VERIFYING), sourceClass: AppPackageSourceClass.USER_IMPORTED };
  const html = render([imported], '01');
  assert.match(html, /Local import/);
  assert.match(html, /Checking the selected local package/);
  assert.doesNotMatch(html, /Download complete|Pause Test App 1|Move Test App 1 up|1\.0 KB\/s/);
  const canceled = render([{ ...imported, phase: AppPackageJobPhase.CANCELED, cancelable: false }], '01');
  assert.match(canceled, /Temporary installation files were removed/);
});

test('an explicit task awaiting observation never opens another task detail', async () => {
  await initI18n(); await changeLocale('en');
  const html = render([job(1, AppPackageJobPhase.DOWNLOADING)], '02');
  assert.doesNotMatch(html, /data-testid="apps-download-detail"/);
});

test('shared download display gates unknown total, zero ETA, and expired observations', async () => {
  await initI18n(); await changeLocale('en');
  const props = { name: 'Transfer', received: 1024, speed: 1024, eta: 0, observedAt: Date.now() - 1000, available: true, transferring: true };
  const unknown = renderToStaticMarkup(<DownloadMetrics {...props} />);
  assert.match(unknown, /total size not available yet/);
  assert.doesNotMatch(unknown, /aria-valuenow=/);
  assert.doesNotMatch(unknown, /0s/);
  const stale = renderToStaticMarkup(<DownloadMetrics {...props} total={2048} eta={1} observedAt={Date.now() - 10_000} />);
  assert.match(stale, /Latest transfer metrics unavailable/);
  assert.doesNotMatch(stale, /1\.0 KB\/s/);
  assert.doesNotMatch(stale, /time left: 1s/);
});

test('retry selects only the recorded verified version for a matching runtime host or a universal target', () => {
  const failed = job(1, AppPackageJobPhase.FAILED);
  assert.deepEqual(downloadJobSelection({ ...failed, targetArch: 'arm64' }, 'macos-aarch64'), {
    appId: 'example.1', targetId: 'macos-aarch64', version: '2.0.0',
  });
  assert.equal(downloadJobSelection(failed, 'windows-x86_64'), null);
  assert.equal(downloadJobSelection({ ...failed, sourceClass: AppPackageSourceClass.USER_IMPORTED }, 'macos-aarch64'), null);
  assert.equal(downloadJobSelection({ ...failed, kind: AppPackageJobKind.REPAIR }, 'macos-aarch64'), null);
  assert.deepEqual(downloadJobSelection({ ...failed, targetOs: 'any', targetArch: 'any' }, 'windows-x86_64'), {
    appId: 'example.1', targetId: 'desktop-universal', version: '2.0.0',
  });
});
