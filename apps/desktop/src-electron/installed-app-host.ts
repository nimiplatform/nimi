import type { DesktopExecutorObservation } from './execution-notices-host.js';
import type { SystemEntryFocusAuthorization } from './system-entry-admission.js';
import { parseSystemEntryFocusContext } from '../src/shell/shared/system-entry-types.js';
import { writeDesktopStderr } from './stderr-log.js';
import {
  createNimiElectronInstalledAppControl,
  NIMI_APP_HOST_RESTART_EXIT_CODE,
  NimiElectronInstalledAppError,
  type NimiElectronInstalledAppControl,
} from '@nimiplatform/kit/shell/electron/main';
import type { InstalledAppRun } from '../src/shell/shared/installed-app-types.js';
import {
  createDesktopDataRootOperationGate,
  type DesktopDataRootOperationGate,
} from './data-root-operation-gate.js';

type Run = { readonly selector: Uint8Array; displayName?: string; launchId?: string; exitState?: 'stopped' | 'crashed'; pending: boolean; launchQueued?: boolean; stopRequested?: boolean; launchAbort?: AbortController; view: InstalledAppRun };
const COMMANDS = ['installed_app_launch', 'installed_app_focus', 'installed_app_stop', 'installed_app_runs_list', 'installed_app_uninstall'] as const;
export type DesktopInstalledAppHost = ReturnType<typeof createDesktopInstalledAppHost>;

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-040c
export function createDesktopInstalledAppHost(
  control: NimiElectronInstalledAppControl = createNimiElectronInstalledAppControl(),
  operationGate: DesktopDataRootOperationGate = createDesktopDataRootOperationGate(),
  onExecutorChanged?: (value: DesktopExecutorObservation) => void,
  authorizeSystemEntryFocus?: SystemEntryFocusAuthorization,
  onInventoryChanged?: () => void,
) {
  const runs = new Map<string, Run>();
  const monitorRuns = Boolean(onExecutorChanged || onInventoryChanged);
  let closing = false;
  let observing = false;
  let inventoryChanged = false;
  // A single supervisor pass can reap several Apps. Let Home read the settled
  // run list once, independently of whether any exit warrants a notice.
  const publishRunChanges = () => {
    if (observing || !inventoryChanged) return;
    inventoryChanged = false;
    if (!closing) onInventoryChanged?.();
  };
  let observationTimer: ReturnType<typeof setTimeout> | undefined;
  const observe = (run: Run, intentional = false, access?: Awaited<ReturnType<NimiElectronInstalledAppControl['access']>>) => onExecutorChanged?.({
    key: `installed:${Buffer.from(run.selector).toString('base64')}`,
    displayName: run.displayName ?? 'Installed App',
    state: run.view.state !== 'running' ? 'stopped'
      : access?.available ? 'running'
      : access?.reasonCode === 'LOCAL_APP_SESSION_REVOKED' ? 'scope-unavailable' : 'scope-unknown',
    ...(access?.available ? { executionScopeRef: access.executionScopeRef } : {}),
    intentional,
  });
  // The Supervisor owns the handles. Home attaches to its existing runs on
  // startup, including before a full product stop or a data-root handoff.
  let attached: Promise<void> | undefined;
  const attach = () => {
    if (!control.list) return Promise.resolve();
    if (attached) return attached;
    const observed = [...runs].flatMap(([key, run]) =>
      run.launchId && !run.pending ? [{ key, run, id: run.launchId }] : []);
    attached = control.list().then(async live => {
      const active = new Set(live.map(item => item.launchId));
      for (const item of live) {
        const selector = Buffer.from(item.launchSelector, 'utf8');
        const key = selector.toString('base64');
        const known = runs.get(key);
        if (!known || (!known.pending && known.launchId !== item.launchId)) runs.set(key, { selector, launchId: item.launchId, displayName: item.appId, pending: false,
          view: { launchSelector: [...selector], launchVersion: item.version, state: 'running', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '' } });
      }
      // The Mac supervisor removes a run after it reaps the process and releases its lease.
      // Its terminal exit code is available only while that supervisor still exists.
      await Promise.all(observed.map(async ({ key, run, id }) => {
        if (active.has(id) || runs.get(key) !== run || run.pending || run.launchId !== id) return;
        const status = await control.status(id).catch((error: unknown) => {
          if (error instanceof NimiElectronInstalledAppError && error.reasonCode === 'runtime-service-unavailable') return null;
          throw error;
        });
        if (runs.get(key) !== run || run.pending || run.launchId !== id || status?.running) return;
        run.launchId = undefined;
        if (!run.exitState) inventoryChanged = true;
        run.exitState ??= status?.exitCode && status.exitCode !== NIMI_APP_HOST_RESTART_EXIT_CODE ? 'crashed' : 'stopped';
        run.view = { ...run.view, state: run.exitState, accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '', reasonCode: undefined };
        observe(run);
      }));
    }).finally(() => { attached = undefined; publishRunChanges(); });
    return attached;
  };
  const observeRuns = async () => {
    if (closing || observing) return;
    observing = true;
    try {
      await attach();
      for (const run of runs.values()) {
        if (!run.launchId || run.pending) continue;
        try { await refresh(run); }
        catch { onExecutorChanged?.({ key: `installed:${Buffer.from(run.selector).toString('base64')}`, displayName: run.displayName ?? 'Installed App', state: 'scope-unknown' }); }
      }
    } catch {
      for (const run of runs.values()) {
        if (run.launchId) onExecutorChanged?.({ key: `installed:${Buffer.from(run.selector).toString('base64')}`, displayName: run.displayName || 'Installed App', state: 'scope-unknown' });
      }
    } finally { observing = false; scheduleObservation(); publishRunChanges(); }
  };
  const scheduleObservation = () => {
    if (!monitorRuns || closing || observing || observationTimer) return;
    if (![...runs.values()].some(run => run.launchId)) return;
    observationTimer = setTimeout(() => {
      observationTimer = undefined;
      void observeRuns();
    }, 2000);
    observationTimer.unref?.();
  };

  const releaseLease = async (run: Run, id: string): Promise<void> => {
    await control.end(id);
    if (run.launchId === id) run.launchId = undefined;
  };
  const refresh = async (run: Run): Promise<InstalledAppRun> => {
    if (!run.launchId || run.pending) return project(run);
    const id = run.launchId;
    const before = run.view;
    const previousExit = run.exitState;
    if (!previousExit) {
      const status = await control.status(id);
      if (run.pending || run.launchId !== id || run.view !== before) return project(run);
      if (status.running) {
        const access = await control.access(id).catch((error: unknown) => ({ available: false, reasonCode: reason(error), executionScopeRef: '' }));
        if (run.pending || run.launchId !== id || run.view !== before) return project(run);
        run.view = { ...run.view, state: 'running', accessAvailable: access.available, accessReasonCode: access.reasonCode };
        observe(run, false, access);
        return project(run);
      }
      // @nimi-authority: definition.nimi.platform.app-ecosystem.app-host-restart-request
      if (!control.list && status.exitCode === NIMI_APP_HOST_RESTART_EXIT_CODE && !closing && !run.stopRequested) {
        return await invoke('installed_app_launch', { payload: { launchSelector: [...run.selector] } }) as InstalledAppRun;
      }
      run.exitState = run.view.state === 'stopped' || status.exitCode === null || status.exitCode === 0 ? 'stopped' : 'crashed';
      run.view = { ...run.view, state: run.exitState, accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED' };
      observe(run);
    }
    const exited = run.view;
    try {
      await control.stop(id);
      await releaseLease(run, id);
      if (!run.pending && run.view === exited) run.view = { ...exited, message: '', reasonCode: undefined };
    } catch (error) {
      if (!run.pending && run.launchId === id && run.view === exited) {
        run.view = { ...exited, message: failureMessage(error), reasonCode: reason(error) };
      }
    }
    if (!previousExit && !run.pending && run.view.state === run.exitState) {
      inventoryChanged = true;
      publishRunChanges();
    }
    return project(run);
  };
  const focusRunningSelector = async (selector: Uint8Array, authorize: () => Promise<() => void>): Promise<InstalledAppRun> => {
    const key = Buffer.from(selector).toString('base64');
    const run = runs.get(key);
    const id = run?.launchId;
    if (!run || !id || run.pending) throw new Error('installed-app-run-unavailable');
    const assertCurrent = await authorize();
    if (closing || run.stopRequested || run.pending || run.launchId !== id || runs.get(key) !== run || run.view.state !== 'running') throw new Error('installed-app-run-unavailable');
    assertCurrent();
    await control.focus(id);
    run.view = { ...run.view, reasonCode: undefined, message: '' };
    return project(run);
  };
  const invoke = async (command: typeof COMMANDS[number], payload: Readonly<Record<string, unknown>>, focusRunning = true): Promise<unknown> => {
    await attach();
    if (command === 'installed_app_runs_list') return Promise.all([...runs.values()].map(refresh));
    const selector = parseSelector(payload, command);
    const key = Buffer.from(selector).toString('base64');
    let run = runs.get(key);
    if (command === 'installed_app_uninstall') {
      if (run?.pending) throw new Error('installed-app-action-pending');
      const jobId = Uint8Array.from((payload.payload as { jobId: number[] }).jobId);
      if (run) run.pending = true;
      try {
        const id = run?.launchId;
        if (run && id) {
          await control.stop(id);
          run.exitState = 'stopped';
          run.view = { ...run.view, state: 'stopped', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '' };
          await releaseLease(run, id);
        }
        await control.completeUninstall(jobId, selector);
        runs.delete(key);
        return { uninstalled: true };
      } catch (error) {
        throw new Error(failureMessage(error), { cause: error });
      } finally { if (run) run.pending = false; }
    }
    if (command === 'installed_app_launch') {
      if (closing) throw new Error('installed-app-owner-closing');
      if (run?.pending) return project(run);
      run ??= { selector, pending: false, view: { launchSelector: [...selector], state: 'stopped', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '' } };
      run.pending = true;
      run.stopRequested = false;
      runs.set(key, run);
      try {
        const id = run.launchId;
        if (id) {
          const status = run.exitState ? null : await control.status(id);
          if (status?.running) {
            run.view = { ...run.view, state: 'running' };
            try { if (focusRunning && !run.stopRequested && !closing) {
              await control.focus(id);
              run.view = { ...run.view, reasonCode: undefined, message: '' };
            } }
            catch (error) { run.view = { ...run.view, reasonCode: reason(error), message: failureMessage(error) }; }
            if (run.stopRequested || closing) {
              run.view = { ...run.view, state: 'stopping', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED' };
              await control.stop(id);
              await releaseLease(run, id);
              run.exitState = 'stopped';
              run.view = { ...run.view, state: 'stopped' };
              observe(run);
            }
            return project(run);
          }
          run.exitState ??= status?.exitCode === null || status?.exitCode === 0 || status?.exitCode === NIMI_APP_HOST_RESTART_EXIT_CODE ? 'stopped' : 'crashed';
          run.view = { ...run.view, state: run.exitState, accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED' };
      observe(run);
          await control.stop(id);
          await releaseLease(run, id);
        }
        if (run.stopRequested || closing) {
          run.view = { ...run.view, state: 'stopped', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED' };
          return project(run);
        }
        run.exitState = undefined;
        run.view = { launchSelector: [...selector], state: 'launching', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '' };
        // @nimi-authority: rule.nimi.platform.product-lifecycle.p-mig-007h
        // Prepare, Host profile preparation and spawn/bind hold the data-root
        // shared gate for this bounded launch; a launch still queued when a root
        // handoff stops this owner is refused on admission.
        const queued = run;
        queued.launchAbort = new AbortController();
        queued.launchQueued = true;
        const launched = await operationGate.runShared(async () => {
          queued.launchQueued = false;
          if (closing) throw new Error('installed-app-owner-closing');
          if (queued.stopRequested) return null;
          return control.launch(selector, queued.launchAbort?.signal);
        }).finally(() => { queued.launchQueued = false; });
        if (launched) {
          run.launchId = launched.launchId;
          run.displayName = launched.appId;
          run.view = { ...run.view, launchVersion: launched.version };
        }
        if (run.stopRequested) {
          // Stop arrived while Runtime was still preparing: end the child the
          // launch just bound instead of leaving it running.
          if (launched) {
            await control.stop(launched.launchId);
            await releaseLease(run, launched.launchId);
          }
          run.exitState = 'stopped';
          run.view = { ...run.view, state: 'stopped', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '' };
          if (launched) observe(run, true);
          return project(run);
        }
        run.view = { ...run.view, state: 'running' };
      } catch (error) {
        if (run.stopRequested && !run.launchId) {
          run.exitState = 'stopped';
          run.view = { ...run.view, state: 'stopped', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '' };
          return project(run);
        }
        run.view = { ...run.view, state: run.exitState ?? 'crashed', reasonCode: reason(error), message: failureMessage(error), accessAvailable: false };
        return project(run);
      } finally { run.pending = false; run.launchAbort = undefined; scheduleObservation(); }
      return refresh(run);
    }
    if (command === 'installed_app_stop' && run?.pending) {
      // Cancel the native RPC; its guards terminate an unresumed child and
      // release the pending lease. The completion branch handles a bound race.
      run.stopRequested = true;
      run.launchAbort?.abort();
      run.view = { ...run.view, state: 'stopping' };
      return project(run);
    }
    if (!run?.launchId) throw new Error('installed-app-run-unavailable');
    if (run.pending) {
      if (command === 'installed_app_focus') throw new Error('installed-app-run-unavailable');
      return project(run);
    }
    const id = run.launchId;
    if (command === 'installed_app_focus') {
      if (!authorizeSystemEntryFocus) throw new Error('system-entry-admission-required');
      const focusContext = payload.payload as { generation: unknown; requestId: unknown };
      const { generation, requestId } = parseSystemEntryFocusContext({ generation: focusContext.generation, requestId: focusContext.requestId });
      await focusRunningSelector(selector, () => authorizeSystemEntryFocus(generation, requestId, { kind: 'installed', launchSelector: [...selector] }));
      return refresh(run);
    }
    run.pending = true;
    try {
      run.view = { ...run.view, state: 'stopping' };
      await control.stop(id);
      run.exitState = 'stopped';
      run.view = { ...run.view, state: 'stopped', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '' };
      observe(run, true);
      await releaseLease(run, id);
    } catch (error) {
      const running = run.exitState ? false : (await control.status(id)).running;
      run.view = { ...run.view, state: running ? 'running' : 'stopped', message: failureMessage(error), reasonCode: reason(error), accessAvailable: false };
      throw error;
    } finally { run.pending = false; }
    return project(run);
  };
  if (monitorRuns) void observeRuns();
  return {
    async detach(): Promise<void> {
      closing = true;
      if (observationTimer) clearTimeout(observationTimer);
      observationTimer = undefined;
      // Already accepted launches must become visible for the next Home.
      while ([...runs.values()].some(run => run.pending)) await new Promise(resolve => setTimeout(resolve, 25));
    },
    resume(): void { closing = false; if (monitorRuns) void observeRuns(); },
    async focusRunningSelector(selector: Uint8Array, authorize: () => Promise<() => void>): Promise<InstalledAppRun> {
      await attach();
      return focusRunningSelector(selector, authorize);
    },
    quitImpact(): readonly string[] {
      return [...runs.values()]
        .filter(run => run.pending || run.launchQueued || (run.launchId && !run.exitState))
        .map(run => run.displayName || 'Installed App');
    },
    /** Launches or focuses the exact installed registration selected by Runtime. */
    launchSelector: (selector: Uint8Array, focusRunning = true): Promise<unknown> => invoke('installed_app_launch', {
      payload: { launchSelector: [...selector] },
    }, focusRunning),
    /** Whether any installed App is starting, running, or awaiting release. */
    async hasActiveRuns(): Promise<boolean> {
      await attach();
      for (const run of runs.values()) {
        if (run.pending) return true;
        if (!run.launchId || run.exitState) continue;
        if ((await control.status(run.launchId)).running) return true;
      }
      return false;
    },
    commandHandlers: Object.fromEntries(COMMANDS.map((command) => [command, (context: { readonly payload: Readonly<Record<string, unknown>> }) => invoke(command, context.payload)])),
    async shutdown(releasePolicy: 'required' | 'quit-after-process-exit' = 'required'): Promise<void> {
      await attach();
      closing = true;
      if (observationTimer) clearTimeout(observationTimer);
      observationTimer = undefined;
      if (control.drain) {
        await control.drain();
        for (const run of runs.values()) {
          run.view = { ...run.view, state: 'stopped', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED' };
          observe(run, true);
        }
        runs.clear();
        return;
      }
      for (const [key, run] of [...runs]) {
        // A queued launch is refused on gate admission while closing; after an
        // aborted handoff resumes this owner it proceeds and stays tracked.
        if (run.launchQueued) continue;
        if (run.pending) throw new Error('installed-app-action-pending');
        const id = run.launchId;
        if (id) {
          await control.stop(id);
          run.exitState = 'stopped';
          run.view = { ...run.view, state: 'stopped', accessAvailable: false, accessReasonCode: 'LOCAL_APP_SESSION_REVOKED', message: '' };
          try {
            await releaseLease(run, id);
          } catch (error) {
            // Ordinary quit needs confirmed native process cleanup, not a live
            // Runtime just to acknowledge its now-inactive lease. Keep the
            // unacknowledged lease for retry if another owner blocks quit.
            // Update/data-root handoff and explicit Stop remain strict.
            if (releasePolicy !== 'quit-after-process-exit'
              || !(error instanceof NimiElectronInstalledAppError)
              || error.reasonCode !== 'runtime-service-unavailable') throw error;
            writeDesktopStderr('[installed-app-shutdown] stage=run-release code=runtime-service-unavailable\n');
            continue;
          }
        }
        runs.delete(key);
      }
    },
  };
}

function parseSelector(value: Readonly<Record<string, unknown>>, command: typeof COMMANDS[number]): Uint8Array {
  const payload = value.payload;
  const keys = command === 'installed_app_uninstall' ? 'jobId|launchSelector' : command === 'installed_app_focus' ? 'generation|launchSelector|requestId' : 'launchSelector';
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).sort().join('|') !== keys) throw new Error('installed-app-intent-invalid');
  if (command === 'installed_app_uninstall') {
    const jobId = (payload as { jobId: unknown }).jobId;
    if (!Array.isArray(jobId) || jobId.length === 0 || jobId.length > 160 || jobId.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error('installed-app-intent-invalid');
  }
  const bytes = (payload as { launchSelector: unknown }).launchSelector;
  if (!Array.isArray(bytes) || bytes.length === 0 || bytes.length > 160 || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error('installed-app-intent-invalid');
  return Uint8Array.from(bytes);
}
function project(run: Run): InstalledAppRun { return { ...run.view, launchSelector: [...run.selector] }; }
function reason(error: unknown): string { return error instanceof NimiElectronInstalledAppError ? error.reasonCode : 'installed-app-launch-failed'; }
function failureMessage(error: unknown): string {
  if (!(error instanceof NimiElectronInstalledAppError)) return reason(error);
  return [error.reasonCode, ...['native_operation', 'native_error_code', 'runtime_reason_code', 'policy_reason', 'policy_revision'].flatMap((key) => error.reasonMetadata[key] ? [`${key}=${error.reasonMetadata[key]}`] : [])].join(' · ');
}
