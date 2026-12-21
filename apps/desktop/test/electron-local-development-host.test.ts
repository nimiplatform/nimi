import { PNG } from 'pngjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type {
  NimiElectronLocalDevelopmentControl,
  NimiElectronLocalDevelopmentRegistration,
} from '@nimiplatform/kit/shell/electron/main';
import {
  captureLocalDevelopmentElectronSourceFingerprint,
  projectRegistration,
  formatLocalDevelopmentWatchTrigger,
  ElectronLocalDevelopmentHost,
  isLocalDevelopmentRuntimeTransportFailure,
  localDevelopmentFailureMessage,
  resolveLocalDevelopmentRegistrationFailureState,
  sameLocalDevelopmentProject,
  waitForDevToolsActivePort,
} from '../src-electron/local-development-host.js';
import {
  readElectronCapabilityContractRefs,
  resolveElectronLocalDevelopmentPlan,
  type ElectronLocalDevelopmentPlan,
} from '../src-electron/local-development-plan.js';
import { resolveLocalDevelopmentElectronHostLaunch } from '../src-electron/local-development-host-arguments.js';
import { createDesktopAppActivitySourceLaunch } from '../src-electron/app-activity-source-launch-host.js';
import { createDesktopDataRootOperationGate } from '../src-electron/data-root-operation-gate.js';
import { localDevelopmentCdpPort } from '../src-electron/local-development-host-protocol.js';
import type { DesktopExecutorObservation } from '../src-electron/execution-notices-host.js';
import { createSystemEntryAdmission } from '../src-electron/system-entry-admission.js';
import { createSystemEntryActionRelay } from '../src-electron/system-entry-action-relay.js';
import type { SystemEntryActionDispatch } from '../src/shell/shared/system-entry-types.js';

import { parseRegistration } from '../src/shell/renderer/features/local-development/local-development-bridge.js';

const HANDLE = '11'.repeat(32);
const SUPERVISOR = '22'.repeat(32);
const enabledDeveloperMode = { readDeveloperModeStatus: async () => ({ state: 'enabled' as const, revision: 2 }) };

function registration(
  overrides: Partial<NimiElectronLocalDevelopmentRegistration> = {},
): NimiElectronLocalDevelopmentRegistration {
  return {
    registrationHandle: HANDLE,
    project: {
      appId: 'example.local-app',
      displayName: 'Example Local App',
      canonicalProjectRoot: '/projects/example',
      canonicalManifestPath: path.resolve(import.meta.dirname, '../../lab/nimi.app.yaml'),
      shell: 'electron',
      appAccess: ['realm.data', 'future.unknown'],
      sourceGeneration: 3,
      declarationGeneration: 4,
    },
    registeredAtUnixMs: 1_721_000_000_000,
    updatedAtUnixMs: 1_722_000_000_000,
    ...overrides,
  };
}

it('round-trips native registrations through the renderer including the optional receiver selector', () => {
  for (const appAccess of [['realm.data'], ['agent.body.pc']]) {
    const reg = registration();
    const projected = projectRegistration('dev-project-test', {
      ...reg, project: { ...reg.project, appAccess },
    }, []);
    assert.equal('receiverSelectorDigest' in projected, appAccess.includes('agent.body.pc'));
    if (appAccess.includes('agent.body.pc')) {
      // Runtime hashes the canonical rar_v1_ identifier for the 32 bytes in HANDLE.
      assert.equal(projected.receiverSelectorDigest, '0dbd6c57b5b2e2759cd720ab2d134093e2c1f2276e1a672481ac79964cc43a32'); // pragma: allowlist secret -- fixture digest
    }
    assert.deepEqual(parseRegistration(projected), projected);
  }
});

function control(overrides: Partial<NimiElectronLocalDevelopmentControl> = {}): NimiElectronLocalDevelopmentControl {
  return {
    register: async () => registration(),
    listRegistrations: async () => [registration()],
    removeRegistration: async () => undefined,
    launch: async () => ({
      processId: 10,
      bindDeadlineUnixMs: Date.now() + 10_000,
      hostProfileRoot: '/data/app-hosts/scope/apps/subject',
    }),
    access: async () => ({ available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'A'.repeat(43)}` }),
    hostStatus: async () => ({ running: false, exitCode: null }),
    focusHost: async () => undefined,
    terminateHost: async () => undefined,
    endRun: async () => undefined,
    connectLocalDevelopmentWebPeer: async () => ({
      connectionId: 'dev-conn-1',
      answerSdp: 'v=0\r\n',
      expiresAtUnixMs: Date.now() + 60_000,
    }),
    disconnectLocalDevelopmentWebPeers: async ({ connectionIds }) => ({
      closedPeers: connectionIds.length,
    }),
    ...overrides,
  };
}

function plan(): ElectronLocalDevelopmentPlan {
  return {
    carrier: 'native',
    appId: 'example.local-app',
    displayName: 'Example Local App',
    projectRoot: '/projects/example',
    rendererOrigin: 'http://127.0.0.1:1420',
    electronExecutable: '/runtime/electron',
    mainEntry: '/projects/example/dist/main.js',
    hostSourceDirectory: '/projects/example/src-electron',
  };
}

function activeRun() {
  return {
    intentSequence: 1,
    developerModeRevision: 2,
    plan: plan(),
    supervisorRunId: SUPERVISOR,
    desktopManaged: false,
    registrationOwnerHandle: HANDLE as string | undefined,
    registrationHandle: HANDLE as string | undefined,
    pendingEndRunRegistrationHandle: undefined as string | undefined,
    stopped: false,
    stoppedCleanupComplete: false,
    tearingDown: false,
    supervising: false,
    rebuilding: false,
    rebuildRequested: false,
    electronSourceWatchTriggers: new Set<string>(),
    refreshingRegistration: false,
    refreshRegistrationPromise: undefined as Promise<void> | undefined,
    recoveringRuntimeTransport: false,
    electronSourceFingerprint: undefined as string | undefined,
    renderer: undefined as object | undefined,
    watcher: undefined as { close: () => void } | undefined,
    healthTimer: undefined as ReturnType<typeof setInterval> | undefined,
    stopPromise: undefined as Promise<void> | undefined,
    teardownPromise: undefined as Promise<void> | undefined,
    status: {
      schemaVersion: 1,
      runId: 'dev-run-example',
      state: 'running',
      appId: 'example.local-app',
      displayName: 'Example Local App',
      canonicalProjectRoot: '/projects/example',
      shell: 'electron' as const,
      rendererOrigin: 'http://127.0.0.1:1420',
      message: 'Supervised electron host is running',
      reasonCode: undefined as string | undefined,
      retryable: false,
      hostGeneration: 1,
      logSequence: 0,
      logs: [] as Array<{ sequence: number; stream: string; message: string }>,
    },
  };
}

type ActivityHost = {
  runs: Map<string, ReturnType<typeof activeRun>>;
  startIntent(app: string, root: string, shell: string, cdp: undefined, origin: 'activity', handle: string): Promise<unknown>;
  admitRun(plan: ElectronLocalDevelopmentPlan, cdp: undefined, origin: 'activity', handle: string, revision: number): unknown;
  startSupervisor(run: ReturnType<typeof activeRun>): void;
};

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => { resolve = complete; });
  return { promise, resolve };
}

describe('Desktop Electron local-development registration host', () => {
  for (const phase of ['build', 'renderer'] as const) {
    it(`does not submit an old registration launch after Developer Mode cycles during ${phase}`, {
      skip: process.platform !== 'win32', timeout: 10_000,
    }, async (t) => {
      const root = path.resolve(import.meta.dirname, '../../harness');
      const app = registration({ project: { ...registration().project, appId: 'nimi.harness', canonicalProjectRoot: root } });
      const probe = createServer();
      await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
      const address = probe.address();
      assert.ok(address && typeof address !== 'string');
      await new Promise<void>(resolve => probe.close(() => resolve()));
      let revision = 2;
      let launches = 0;
      let releases = 0;
      let rendererStarts = 0;
      const host = new ElectronLocalDevelopmentHost(control({
        listRegistrations: async () => [app],
        launch: async input => { launches++; return control().launch(input); },
        endRun: async handle => { assert.equal(handle, HANDLE); releases++; },
      }), os.tmpdir(), undefined, undefined, undefined, undefined, undefined, {
        readDeveloperModeStatus: async () => ({ state: 'enabled', revision }),
      });
      t.after(() => host.quiesceDataRoot());
      const internal = host as unknown as ActivityHost & { supervise(run: ReturnType<typeof activeRun>): Promise<void> };
      let supervision: Promise<void> | undefined;
      internal.startSupervisor = run => {
        run.plan = { ...run.plan, rendererOrigin: `http://127.0.0.1:${address.port}`, mainEntry: path.join(root, 'src-electron/main.ts') };
        supervision = internal.supervise(run);
      };
      Reflect.set(host, 'runPackageScript', async () => { if (phase === 'build') revision = 4; });
      Reflect.set(host, 'spawnPackageScript', () => {
        rendererStarts++;
        return Object.assign(new EventEmitter(), { exitCode: null });
      });
      t.mock.method(globalThis, 'fetch', async () => {
        if (phase === 'renderer') revision = 4;
        return new Response();
      });
      assert.equal(await host.startRegistrationHandle(HANDLE), true);
      await supervision;
      assert.equal(launches, 0);
      assert.equal(releases, 1);
      assert.equal(rendererStarts, phase === 'build' ? 0 : 1);
      assert.equal(host.hasActiveRuns(), false);
      assert.equal(await host.startRegistrationHandle(HANDLE), true);
      await supervision;
      assert.equal(launches, 1, 'a new launch may use the unchanged registration');
    });
  }

  it('publishes the current registration state as a supervised host starts and stops', async (t) => {
    t.mock.property(process, 'platform', 'darwin');
    const events: string[] = [];
    const host = new ElectronLocalDevelopmentHost(
      control(), os.tmpdir(), undefined, undefined, undefined, undefined, undefined, enabledDeveloperMode,
      () => events.push([...internal.runs.values()][0]!.status.state),
    );
    const internal = host as unknown as ActivityHost & {
      launchHost(run: ReturnType<typeof activeRun>): Promise<void>;
      stopRun(run: ReturnType<typeof activeRun>, state: string): Promise<void>;
    };
    internal.startSupervisor = () => {};
    internal.admitRun({ ...plan(), projectRoot: import.meta.dirname, mainEntry: import.meta.filename }, undefined, 'activity', HANDLE, 2);
    const run = [...internal.runs.values()][0]!;
    await internal.launchHost(run);
    await internal.stopRun(run, 'stopped');
    assert.deepEqual(events, ['preparing', 'starting', 'running', 'stopped']);
  });

  it('waits for the same project Stop to finish before a new launch and preserves cleanup failures', {
    skip: process.platform !== 'win32', timeout: 10_000,
  }, async () => {
    const appRoot = path.resolve(import.meta.dirname, '../../harness');
    const resolved = await resolveElectronLocalDevelopmentPlan(appRoot, 'nimi.harness', 'electron');
    for (const fails of [false, true]) {
      const cleanupStarted = signal();
      const releaseCleanup = signal();
      const restartWaiting = signal();
      const order: string[] = [];
      const host = new ElectronLocalDevelopmentHost(control({
        terminateHost: async () => {
          cleanupStarted.resolve();
          await releaseCleanup.promise;
          if (fails) throw new Error('termination failed');
          order.push('terminated');
        },
        endRun: async () => { order.push('released'); },
      }), os.tmpdir(), undefined, undefined, undefined, undefined, undefined, enabledDeveloperMode);
      const run = activeRun();
      // Editable launch metadata must not let this project bypass its old cleanup.
      run.plan = { ...resolved, displayName: `${resolved.displayName} before edit` };
      const internal = host as unknown as {
        runs: Map<string, typeof run>;
        stopRun(candidate: typeof run, state: string): Promise<void>;
        startIntent(appId: string, root: string, shell: string, cdp: undefined, origin: 'desktop', handle: string): Promise<unknown>;
        startSupervisor(candidate: typeof run): void;
      };
      internal.runs.set(run.status.runId, run);
      internal.startSupervisor = () => { order.push('started'); };
      const stop = internal.stopRun.bind(internal);
      const stopping = stop(run, 'stopped');
      const stopResult = stopping.catch(error => error as Error);
      await Promise.race([
        cleanupStarted.promise,
        stopping.then(() => assert.fail('Stop completed before terminating the old Host')),
      ]);
      internal.stopRun = (old, state) => {
        restartWaiting.resolve();
        return stop(old, state);
      };
      const starting = internal.startIntent(resolved.appId, resolved.projectRoot, 'electron', undefined, 'desktop', HANDLE);
      const startResult = starting.catch(error => error as Error);
      try {
        await Promise.race([
          restartWaiting.promise,
          starting.then(() => assert.fail('the new launch completed before waiting for Stop')),
        ]);
        assert.deepEqual(order, [], 'the old Host still owns its process and lease');
      } finally {
        releaseCleanup.resolve();
      }
      if (fails) {
        assert.match(String(await startResult), /local-development-process-cleanup-failed/u);
        assert.deepEqual(order, [], 'failed cleanup admits no replacement or lease release');
      } else {
        await starting;
        assert.deepEqual(order, ['terminated', 'released', 'started']);
      }
      await stopResult;
    }
  });

  it('reopens its real supervisor endpoint after another quit owner fails without restarting stopped Apps', async (context) => {
    // macOS exposes os.tmpdir() through /var → /private/var. Use a real owner
    // root; production must continue rejecting symlink ancestry for presence.
    const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'nimi-quit-recovery-')));
    const host = new ElectronLocalDevelopmentHost(control({ listRegistrations: async () => [] }), home);
    context.after(async () => { await host.shutdown(); await rm(home, { recursive: true, force: true }); });
    const presencePath = path.join(home, '.nimi/run/desktop/local-development/presence.v1.json');
    await host.start();
    await host.shutdown();
    await assert.rejects(readFile(presencePath), { code: 'ENOENT' });
    await host.resumeAfterFailedShutdown();
    const presence = JSON.parse(await readFile(presencePath, 'utf8')) as { endpoint: string };
    assert.equal((await fetch(presence.endpoint)).status, 401, 'the same owner exposes a live, protected supervisor again');
    assert.equal(await host.startRegistrationHandle('ff'.repeat(32)), false, 'new intent reaches current registration lookup after recovery');
    assert.equal(host.hasActiveRuns(), false, 'recovery starts no stopped App');
    await host.shutdown();
    await assert.rejects(readFile(presencePath), { code: 'ENOENT' }, 'the recovered host must still close on the next quit');
  });

  it('quits after confirmed process cleanup when only Runtime run release is unavailable', async (context) => {
    let terminated = 0;
    let ended = 0;
    const home = await mkdtemp(path.join(os.tmpdir(), 'nimi-quit-contract-'));
    context.after(() => rm(home, { recursive: true, force: true }));
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => { terminated++; },
      endRun: async () => {
        ended++;
        throw Object.assign(new Error(`private handle ${HANDLE} and proof ${SUPERVISOR}`), { reasonCode: 'runtime-service-unavailable' });
      },
    }), home);
    const run = activeRun();
    const internal = host as unknown as { runs: Map<string, ReturnType<typeof activeRun>> };
    internal.runs.set(run.status.runId, run);
    await host.shutdown();
    assert.equal(terminated, 1);
    assert.equal(ended, 2, 'existing idempotent transport retry is bounded');
    assert.equal(run.stoppedCleanupComplete, true);
    assert.equal(run.pendingEndRunRegistrationHandle, HANDLE, 'no fabricated Runtime acknowledgment');
    assert.match(run.status.logs[0]!.message, /Owned processes stopped; Runtime run release unavailable/u);
    assert.equal(JSON.stringify(run.status.logs).includes(HANDLE), false);
    assert.equal(JSON.stringify(run.status.logs).includes(SUPERVISOR), false);
    await assert.rejects(host.startRegistrationHandle(HANDLE), /local-development-owner-closing/u,
      'a later installed-owner quit failure must not permit a new untracked development child');
  });

  it('keeps explicit Stop strict for unavailable Runtime metadata and distinguishes its failure stage', async (context) => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'nimi-quit-contract-'));
    context.after(() => rm(home, { recursive: true, force: true }));
    const host = new ElectronLocalDevelopmentHost(control({
      endRun: async () => { throw Object.assign(new Error('unavailable'), { reasonCode: 'runtime-service-unavailable' }); },
    }), home);
    const run = activeRun();
    const internal = host as unknown as { stopRun(context: typeof run, state: string): Promise<void> };
    await assert.rejects(internal.stopRun(run, 'stopped'), /local-development-run-release-failed/u);
    assert.equal(run.stoppedCleanupComplete, false);
    assert.equal(run.pendingEndRunRegistrationHandle, HANDLE);
    assert.equal(run.status.reasonCode, 'local-development-run-release-failed');
  });

  it('does not release native process ownership or permit quit after unconfirmed child cleanup', async (context) => {
    let childAlive = true;
    let ended = 0;
    const home = await mkdtemp(path.join(os.tmpdir(), 'nimi-quit-contract-'));
    context.after(() => rm(home, { recursive: true, force: true }));
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => {
        if (childAlive) throw Object.assign(new Error('unavailable'), { reasonCode: 'runtime-service-unavailable' });
      },
      endRun: async () => { ended++; },
    }), home);
    const run = activeRun();
    const internal = host as unknown as { runs: Map<string, ReturnType<typeof activeRun>> };
    internal.runs.set(run.status.runId, run);
    await assert.rejects(host.shutdown(), /local-development-supervisor-shutdown-failed/u);
    assert.equal(ended, 0, 'endRun would discard the native process entry needed by a retry');
    assert.equal(host.hasActiveRuns(), true);
    assert.equal(run.pendingEndRunRegistrationHandle, HANDLE);
    childAlive = false;
    await host.shutdown();
    assert.equal(ended, 1);
    assert.equal(run.stoppedCleanupComplete, true);
  });

  it('does not treat unrelated lease errors as proof of Runtime unavailability', async (context) => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'nimi-quit-contract-'));
    context.after(() => rm(home, { recursive: true, force: true }));
    const host = new ElectronLocalDevelopmentHost(control({ endRun: async () => { throw new Error('LOCAL_APP_SESSION_REVOKED'); } }), home);
    const run = activeRun();
    const internal = host as unknown as { runs: Map<string, ReturnType<typeof activeRun>> };
    internal.runs.set(run.status.runId, run);
    await assert.rejects(host.shutdown(), /local-development-supervisor-shutdown-failed/u);
    assert.equal(run.stoppedCleanupComplete, false);
    assert.equal(run.pendingEndRunRegistrationHandle, HANDLE);
  });

  it('waits for an overlapping strict Stop before applying quit process and metadata policies', async (context) => {
    let release!: () => void;
    let markStarted!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let ended = 0;
    let terminated = 0;
    const home = await mkdtemp(path.join(os.tmpdir(), 'nimi-quit-contract-'));
    context.after(() => rm(home, { recursive: true, force: true }));
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => { terminated++; },
      endRun: async () => {
        if (++ended === 1) { markStarted(); await blocked; }
        throw Object.assign(new Error('unavailable'), { reasonCode: 'runtime-service-unavailable' });
      },
    }), home);
    const run = activeRun();
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      stopRun(context: typeof run, state: string): Promise<void>;
    };
    internal.runs.set(run.status.runId, run);
    const stopping = assert.rejects(internal.stopRun(run, 'stopped'), /local-development-run-release-failed/u);
    await started;
    const quitting = host.shutdown();
    release();
    await stopping;
    await quitting;
    assert.equal(terminated, 2);
    assert.equal(ended, 4);
    assert.equal(run.stoppedCleanupComplete, true);
  });

  it('observes exact scope facts while idle and does not stop a Host after an unconfirmed access read', async () => {
    const observations: DesktopExecutorObservation[] = [];
    let access: Awaited<ReturnType<NimiElectronLocalDevelopmentControl['access']>> | Error = { available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'A'.repeat(43)}` };
    let stops = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      hostStatus: async () => ({ running: true, exitCode: null }),
      access: async (registrationHandle, supervisorRunId) => {
        assert.equal(registrationHandle, HANDLE); assert.equal(supervisorRunId, SUPERVISOR);
        if (access instanceof Error) throw access;
        return access;
      },
      terminateHost: async () => { stops++; },
    }), '/tmp');
    const run = { ...activeRun(), renderer: {}, onExecutorChanged: (value: DesktopExecutorObservation) => { observations.push(value); } };
    const internal = host as unknown as { refreshRegistration(context: typeof run): Promise<void> };
    await internal.refreshRegistration(run);
    access = new Error('permission mismatch is not proof of invalidation');
    await internal.refreshRegistration(run);
    for (const reasonCode of ['local-app-operation-unavailable', 'runtime-request-canceled']) {
      access = Object.assign(new Error('incomplete observation'), { reasonCode });
      await internal.refreshRegistration(run);
    }
    access = { available: false, reasonCode: 'LOCAL_APP_OWNER_UNAVAILABLE', executionScopeRef: '' };
    await internal.refreshRegistration(run);
    access = { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' };
    await internal.refreshRegistration(run);
    access = { available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'B'.repeat(43)}` };
    await internal.refreshRegistration(run);
    assert.deepEqual(observations.map(row => row.state), [
      'running', 'scope-unknown', 'scope-unknown', 'scope-unknown', 'scope-unknown', 'scope-unavailable', 'running',
    ]);
    assert.equal(observations[0]?.executionScopeRef, `execution_scope_${'A'.repeat(43)}`);
    assert.equal(observations.at(-1)?.executionScopeRef, `execution_scope_${'B'.repeat(43)}`);
    assert.equal(stops, 0); assert.equal(run.status.hostGeneration, 1);
  });
  it('ends the supervised run when the health read confirms Developer Mode was disabled', async () => {
    let stops = 0, ended = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      hostStatus: async () => ({ running: true, exitCode: null }),
      access: async () => { throw new Error('local-app-developer-mode-disabled'); },
      terminateHost: async () => { stops++; },
      endRun: async () => { ended++; },
    }), '/tmp');
    const run = activeRun();
    const internal = host as unknown as { refreshRegistration(context: typeof run): Promise<void> };
    await internal.refreshRegistration(run);
    await internal.refreshRegistration(run);
    assert.equal(run.stopped, true);
    assert.equal(run.status.reasonCode, 'local-app-developer-mode-disabled');
    assert.equal(stops, 1);
    assert.equal(ended, 1);
  });

  it('focuses only the Runtime-selected running activity source without relaunching', async () => {
    const focused: string[] = [];
    const host = new ElectronLocalDevelopmentHost(control({
      focusHost: async (runId) => { focused.push(runId); },
      listRegistrations: async () => { throw new Error('running source must not be relaunched'); },
    }), '/tmp');
    const internal = host as unknown as { runs: Map<string, ReturnType<typeof activeRun>> };
    const run = activeRun();
    internal.runs.set(run.status.runId, run);
    assert.equal(await host.startRegistrationHandle(HANDLE, false), true);
    assert.deepEqual(focused, []);
    assert.equal(await host.startRegistrationHandle(HANDLE), true);
    assert.deepEqual(focused, [SUPERVISOR]);
    assert.equal(await host.startRegistrationHandle('invalid'), false);
    run.status.state = 'preparing';
    assert.equal(await host.startRegistrationHandle(HANDLE), true);
    assert.deepEqual(focused, [SUPERVISOR], 'a pending launch has no focusable Host yet');
  });

  it('refuses a second renderer on a reserved endpoint without launching, focusing or stopping another source', async () => {
    const other = '33'.repeat(32);
    const registrations = [registration(), registration({
      registrationHandle: other,
      project: { ...registration().project, canonicalProjectRoot: '/projects/copy' },
    })];
    const host = new ElectronLocalDevelopmentHost(control({
      listRegistrations: async () => registrations,
      focusHost: async () => assert.fail('a display request may not focus another copy'),
      terminateHost: async () => assert.fail('a display request may not stop another copy'),
    }), '/tmp');
    const internal = host as unknown as ActivityHost;
    const started: string[] = [];
    let copyOrigin = 'http://localhost:1420';
    internal.startSupervisor = run => { started.push(run.registrationHandle!); };
    // Supply resolved manifests without requiring a native installation.
    internal.startIntent = async (_app, root, _shell, cdp, origin, handle) => internal.admitRun({
      ...plan(), projectRoot: root, rendererOrigin: handle === other ? copyOrigin : plan().rendererOrigin,
    }, cdp, origin, handle, 2);
    const launch = createDesktopAppActivitySourceLaunch({
      resolve: () => async id => ({
        sourceClass: 'local-development', appId: plan().appId,
        launchSelector: Buffer.from(id.endsWith('B') ? other : HANDLE, 'hex'),
      }),
      launchInstalled: () => undefined,
      startLocalDevelopment: () => host.startRegistrationHandle.bind(host),
    });
    const first = () => launch('dpr_' + 'A'.repeat(32));
    const second = () => launch('dpr_' + 'B'.repeat(32));
    const unavailable = { status: 'unavailable', reason: 'source-unavailable' };
    assert.deepEqual(await Promise.all([first(), second(), first()]), [
      { status: 'requested' }, unavailable, { status: 'requested' },
    ]);
    const [active] = internal.runs.values();
    assert.ok(active);
    assert.equal(active.status.state, 'preparing');
    active.status.state = 'running';
    assert.deepEqual(await second(), unavailable);
    assert.deepEqual(await first(), { status: 'requested' });
    assert.equal(active.stopped, false);
    assert.deepEqual(started, [HANDLE]);
    copyOrigin = 'http://127.0.0.1:1421';
    assert.deepEqual(await second(), { status: 'requested' });
    assert.deepEqual(started, [HANDLE, other]);
  });

  it('keeps the CLI lease and CDP port if the selected source starts during manifest resolution', async () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
    const active = { ...activeRun(), requestedCdpPort: 9468 };
    const internal = host as unknown as ActivityHost;
    internal.startIntent = async (_app, _root, _shell, cdp, origin, handle) => {
      internal.runs.set(active.status.runId, active);
      return internal.admitRun(plan(), cdp, origin, handle, 2);
    };
    assert.equal(await host.startRegistrationHandle(HANDLE, false), true);
    assert.equal(internal.runs.size, 1);
    assert.equal(active.desktopManaged, false);
    assert.equal(active.requestedCdpPort, 9468);
  });

  it('system-entry focus cannot survive account, lock or activation invalidation during registration listing', async () => {
    for (const change of ['account', 'locked', 'activation'] as const) {
      let accountId = 'account-a';
      const admission = createSystemEntryAdmission({
        readAccount: async () => ({ state: 'authenticated', accountProjection: { accountId, realmEnvironmentId: 'realm' } }),
        readProduct: async () => ({ state: 'ready_for_use', record: { dataRoot: { status: 'ready', rootActivationId: 'root' } }, rootHandoff: { disposition: 'active_current_process', rootActivationId: 'root' } }),
        normalWorkAllowed: () => true, onInvalidated() {},
      });
      const { generation } = await admission.read();
      let release!: () => void, entered!: () => void;
      const listing = new Promise<void>(resolve => { entered = resolve; });
      let defer = true;
      const focused: string[] = [];
      const host = new ElectronLocalDevelopmentHost(control({
        listRegistrations: async () => { if (defer) { entered(); await new Promise<void>(resolve => { release = resolve; }); } return [registration()]; },
        focusHost: async id => { focused.push(id); },
        launch: async () => { throw new Error('focus must not launch'); },
      }), '/tmp', undefined, undefined, undefined, admission.authorizeFocus);
      const internal = host as unknown as { runs: Map<string, ReturnType<typeof activeRun>>; registrationSelectors: Map<string, string> };
      const run = activeRun();
      internal.runs.set(run.status.runId, run);
      internal.registrationSelectors.set('dev-project-example', HANDLE);
      const request = { payload: { selector: 'dev-project-example', generation, requestId: 'focus-request' } };
      const pending = host.invoke('local_development_registration_focus', request);
      await listing;
      if (change === 'account') { accountId = 'account-b'; admission.observeAccount({ state: 'authenticated', accountProjection: { accountId, realmEnvironmentId: 'realm' } }); }
      else if (change === 'locked') admission.setLocked(true);
      else admission.invalidate();
      release();
      await assert.rejects(pending, /system-entry-view-stale/);
      assert.deepEqual(focused, [], change);
      admission.setLocked(false); defer = false;
      const current = await admission.read();
      await host.invoke('local_development_registration_focus', { payload: { selector: 'dev-project-example', generation: current.generation, requestId: 'focus-request' } });
      assert.deepEqual(focused, [SUPERVISOR]);
      await assert.rejects(host.invoke('local_development_registration_focus', { payload: { selector: 'dev-project-example' } }));
      run.stopped = true;
      await assert.rejects(host.invoke('local_development_registration_focus', { payload: { selector: 'dev-project-example', generation: current.generation, requestId: 'focus-request' } }), /local-development-run-not-found/);
      assert.deepEqual(focused, [SUPERVISOR]);
    }
  });

  it('system-entry focus waiting for a registration read cannot execute after its relay deadline', async () => {
    let sent!: SystemEntryActionDispatch;
    const relay = createSystemEntryActionRelay({ send: value => { sent = value; }, timeoutMs: 15 });
    const source = { kind: 'local-development' as const, selector: 'dev-project-example' };
    const expired = assert.rejects(relay.dispatch({ kind: 'focus-app', entryKey: 'local_development:example:dev-project-example', source }, { generation: 'g', revision: 1 }), /action-unconfirmed/);
    let release!: () => void, entered!: () => void, focuses = 0;
    const listing = new Promise<void>(resolve => { entered = resolve; });
    const host = new ElectronLocalDevelopmentHost(control({
      listRegistrations: async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); return [registration()]; },
      focusHost: async () => { focuses++; }, launch: async () => { throw new Error('unexpected launch'); },
    }), '/tmp', undefined, undefined, undefined, async (generation, requestId, actualSource) => relay.prepareFocus(requestId, generation, actualSource));
    const internal = host as unknown as { runs: Map<string, ReturnType<typeof activeRun>>; registrationSelectors: Map<string, string> };
    const run = activeRun(); internal.runs.set(run.status.runId, run); internal.registrationSelectors.set(source.selector, HANDLE);
    const pending = host.invoke('local_development_registration_focus', { payload: { selector: source.selector, generation: 'g', requestId: sent.requestId } });
    await listing;
    await new Promise(resolve => setTimeout(resolve, 25));
    await expired;
    release();
    await assert.rejects(pending, /system-entry-action-stale/);
    assert.equal(focuses, 0);
  });

  it('reports build launcher failures without exposing error payloads or requiring another supervisor', async () => {
    for (const asynchronous of [false, true]) {
      const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
      const internal = host as unknown as {
        spawnPackageScript(): EventEmitter;
        runPackageScript(run: unknown, script: string): Promise<void>;
      };
      const failure = Object.assign(new Error('private environment payload'), { code: 'EINVAL' });
      internal.spawnPackageScript = () => {
        if (!asynchronous) throw failure;
        const child = new EventEmitter();
        queueMicrotask(() => child.emit('error', failure));
        return child;
      };
      const run = { ...activeRun(), buildChild: undefined };
      await assert.rejects(internal.runPackageScript(run, 'build:electron'), {
        message: 'local-development-build-spawn-failed',
      });
      assert.deepEqual(run.status.logs.map((entry) => entry.message), ['build:electron launcher failed (EINVAL)']);
      assert.equal(run.buildChild, undefined);
    }
  });

  it('accepts the internal automatic CDP selector without admitting privileged fixed ports', () => {
    assert.equal(localDevelopmentCdpPort(0), 0);
    assert.equal(localDevelopmentCdpPort(19483), 19483);
    assert.throws(() => localDevelopmentCdpPort(80), /local-development-cdp-port-invalid/u);
  });

  it('projects capability contracts independently of slot routes and rejects invalid declarations', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-ai-config-routes-test-'));
    const manifestPath = path.join(projectRoot, 'nimi.app.yaml');
    try {
      await writeFile(manifestPath, 'schema_version: 2\napp_id: example.local-app\n', 'utf8');
      assert.deepEqual(await readElectronCapabilityContractRefs(manifestPath), []);
      await writeFile(
        manifestPath,
        'schema_version: 2\napp_id: example.local-app\nai_slots:\n  - slot_id: main\n    capability_contract: text.generate\n    allowed_routes:\n      - local\n      - external\n',
        'utf8',
      );
      assert.deepEqual(await readElectronCapabilityContractRefs(manifestPath), ['text.generate']);
      await writeFile(
        manifestPath,
        'schema_version: 2\napp_id: example.local-app\nai_slots:\n  - slot_id: main\n    capability_contract: text.generate\n    allowed_routes:\n      - local\n      - cloud\n      - external\n',
        'utf8',
      );
      assert.deepEqual(await readElectronCapabilityContractRefs(manifestPath), ['text.generate']);
      // Duplicate or unknown slot route fails closed
      await writeFile(
        manifestPath,
        'schema_version: 2\napp_id: example.local-app\nai_slots:\n  - slot_id: main\n    capability_contract: text.generate\n    allowed_routes:\n      - local\n      - local\n',
        'utf8',
      );
      await assert.rejects(
        readElectronCapabilityContractRefs(manifestPath),
        /local-development-project-changed/u,
      );
      await writeFile(
        manifestPath,
        'schema_version: 2\napp_id: example.local-app\nai_slots:\n  - slot_id: main\n    capability_contract: text.generate\n    allowed_routes:\n      - unknown\n',
        'utf8',
      );
      await assert.rejects(
        readElectronCapabilityContractRefs(manifestPath),
        /local-development-project-changed/u,
      );
      // Retired v1 ai_config_ui and omitted schema_version fail closed
      await writeFile(manifestPath, 'app_id: example.local-app\n', 'utf8');
      await assert.rejects(
        readElectronCapabilityContractRefs(manifestPath),
        { reasonCode: 'local-development-manifest-version-unsupported' },
      );
      await writeFile(manifestPath, 'schema_version: 2\napp_id: example.local-app\nai_config_ui:\n  allowed_routes:\n    - local\n', 'utf8');
      await assert.rejects(
        readElectronCapabilityContractRefs(manifestPath),
        /local-development-project-changed/u,
      );
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('projects registration selectors without exposing management handles', async () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
    const rows = await host.invoke('local_development_registrations_list', {}) as Array<Record<string, unknown>>;

    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.appId, 'example.local-app');
    assert.deepEqual(rows[0]?.appAccess, ['realm.data', 'future.unknown']);
    assert.equal(rows[0]?.sourceUnavailable, undefined);
    assert.equal(rows[0]?.sourceGeneration, 3);
    assert.equal(rows[0]?.declarationGeneration, 4);
    assert.match(String(rows[0]?.selector), /^dev-project-/u);
    assert.equal(JSON.stringify(rows).includes(HANDLE), false);

    // Dedicated tunnel binding resolve maps only an active selector to its canonical rar_v1_ handle.
    const binding = await host.invoke('local_development_tunnel_binding_resolve', {
      payload: { selector: rows[0]?.selector },
    }) as { selector: string; launchSelector: string };
    assert.deepEqual(binding, {
      selector: String(rows[0]?.selector),
      launchSelector: `rar_v1_${Buffer.from(HANDLE, 'hex').toString('base64url')}`,
    });
    await assert.rejects(
      () => host.invoke('local_development_tunnel_binding_resolve', { payload: { selector: HANDLE } }),
      /local-development/,
    );
  });

  it('keeps a stale registration removable when its manifest no longer exists', async () => {
    const valid = registration();
    const stale = registration({
      registrationHandle: '33'.repeat(32),
      project: {
        ...valid.project,
        appId: 'stale.local-app',
        canonicalProjectRoot: path.resolve('missing-local-app'),
        canonicalManifestPath: path.resolve('missing-local-app', 'nimi.app.yaml'),
      },
    });
    const host = new ElectronLocalDevelopmentHost(control({
      listRegistrations: async () => [stale, valid],
      removeRegistration: async (handle) => { assert.equal(handle, stale.registrationHandle); },
    }), '/tmp');

    const rows = await host.invoke('local_development_registrations_list', {}) as Array<Record<string, unknown>>;
    assert.deepEqual(rows.map((row) => row.appId), ['stale.local-app', 'example.local-app']);
    assert.equal(parseRegistration(rows[0]).sourceUnavailable, true);
    assert.deepEqual(rows[0]!.capabilityContractRefs, []);
    assert.equal(parseRegistration(rows[1]).sourceUnavailable, undefined);
    const selector = rows[0]!.selector;
    assert.deepEqual(await host.invoke('local_development_registration_remove', {
      payload: { selector },
    }), { selector, removed: true });
  });

  it('isolates malformed YAML, then restores the same registration when its manifest is repaired', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-broken-project-'));
    const manifest = path.join(root, 'nimi.app.yaml');
    const valid = registration();
    const broken = registration({
      registrationHandle: '44'.repeat(32),
      project: { ...valid.project, appId: 'broken.app', canonicalProjectRoot: root, canonicalManifestPath: manifest },
    });
    const host = new ElectronLocalDevelopmentHost(control({ listRegistrations: async () => [valid, broken] }), '/tmp');
    const read = async () => (await host.invoke('local_development_registrations_list', {}) as unknown[]).map(parseRegistration);
    try {
      await writeFile(manifest, 'schema_version: 2\nai_slots: [');
      const [healthy, damaged] = await read();
      assert.equal(healthy?.sourceUnavailable, undefined);
      assert.equal(damaged?.sourceUnavailable, true);
      assert.throws(() => parseRegistration({ ...healthy, sourceUnavailable: 'true' }));
      await writeFile(manifest, 'schema_version: 2\napp_id: broken.app\n');
      const [, repaired] = await read();
      assert.equal(repaired?.selector, damaged?.selector);
      assert.equal(repaired?.sourceUnavailable, undefined);
      assert.deepEqual(repaired?.capabilityContractRefs, []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('removes by renderer selector and never accepts the private handle directly', async () => {
    const removed: string[] = [];
    const host = new ElectronLocalDevelopmentHost(control({
      removeRegistration: async (handle) => { removed.push(handle); },
    }), '/tmp');
    const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;

    assert.deepEqual(await host.invoke('local_development_registration_remove', {
      payload: { selector: row!.selector },
    }), { selector: row!.selector, removed: true });
    assert.deepEqual(removed, [HANDLE]);

    await assert.rejects(
      host.invoke('local_development_registration_remove', { payload: { selector: HANDLE } }),
      /local-development-selector-invalid/u,
    );
  });

  it('preserves the registration when removal cannot finish Host cleanup', async () => {
    let cleanupFails = true;
    const removed: string[] = [];
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => {
        if (cleanupFails) throw new Error('terminate failed');
      },
      removeRegistration: async (handle) => { removed.push(handle); },
    }), '/tmp');
    const run = activeRun();
    run.registrationHandle = undefined;
    run.stopped = true;
    run.stoppedCleanupComplete = false;
    run.status.state = 'cleanup-failed';
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      registrationSelectors: Map<string, string>;
      resolveRegistration(context: typeof run): Promise<void>;
      startSupervisor(context: typeof run): void;
    };
    internal.registrationSelectors.set('dev-project-example', HANDLE);
    internal.runs.set(run.status.runId, run);

    await assert.rejects(
      host.invoke('local_development_registration_remove', {
        payload: { selector: 'dev-project-example' },
      }),
      /local-development-process-cleanup-failed/u,
    );
    assert.deepEqual(removed, []);
    assert.equal(internal.registrationSelectors.get('dev-project-example'), HANDLE);

    const freshRun = activeRun();
    freshRun.intentSequence = 2;
    freshRun.status.runId = 'dev-run-after-remove-failure';
    freshRun.status.state = 'preparing';
    freshRun.status.hostGeneration = 0;
    freshRun.registrationOwnerHandle = undefined;
    freshRun.registrationHandle = undefined;
    let supervisorStarts = 0;
    internal.runs.set(freshRun.status.runId, freshRun);
    internal.startSupervisor = () => { supervisorStarts += 1; };
    await internal.resolveRegistration(freshRun);
    assert.equal(supervisorStarts, 1);
    assert.equal(freshRun.registrationHandle, HANDLE);

    cleanupFails = false;
    assert.deepEqual(await host.invoke('local_development_registration_remove', {
      payload: { selector: 'dev-project-example' },
    }), { selector: 'dev-project-example', removed: true });
    assert.deepEqual(removed, [HANDLE]);
    assert.equal(internal.registrationSelectors.has('dev-project-example'), false);
    assert.equal(run.stoppedCleanupComplete, true);
    assert.equal(freshRun.stoppedCleanupComplete, true);
  });

  it('starts a listed project as a Desktop-managed supervised run', async () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
    const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
    let captured: readonly unknown[] = [];
    const commandHost = host as unknown as {
      startIntent: (...args: readonly unknown[]) => Promise<ReturnType<typeof activeRun>['status']>;
    };
    commandHost.startIntent = async (...args) => {
      captured = args;
      return activeRun().status;
    };

    const result = await host.invoke('local_development_registration_start', {
      payload: { selector: row!.selector },
    }) as Record<string, unknown>;

    assert.deepEqual(captured, ['example.local-app', '/projects/example', 'electron', undefined, 'desktop', HANDLE]);
    assert.equal(result.state, 'running');
    assert.equal(result.appId, 'example.local-app');
  });

  it('resumes only the exact selected registration and rejects a different project without reminting', async () => {
    const otherHandle = '33'.repeat(32);
    let registerCalls = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      register: async () => { registerCalls += 1; throw new Error('must not register'); },
      listRegistrations: async () => [registration(), registration({ registrationHandle: otherHandle })],
    }), '/tmp');
    const rows = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
    let captured: readonly unknown[] = [];
    const internal = host as unknown as {
      resumeIntent: (selector: string, appId: string, projectRoot: string, shell: string, cdpPort?: number) => Promise<unknown>;
      startIntent: (...args: readonly unknown[]) => Promise<ReturnType<typeof activeRun>['status']>;
    };
    internal.startIntent = async (...args) => { captured = args; return activeRun().status; };
    await internal.resumeIntent(rows[1]!.selector, 'example.local-app', '/projects/example', 'electron', 19482);
    assert.deepEqual(captured, ['example.local-app', '/projects/example', 'electron', 19482, 'launcher', otherHandle]);
    await assert.rejects(internal.resumeIntent(rows[1]!.selector, 'example.local-app', '/projects/other', 'electron'), /local-development-project-changed/);
    await assert.rejects(internal.resumeIntent('dev-project-missing', 'example.local-app', '/projects/example', 'electron'), /local-development-registration-not-found/);
    assert.equal(registerCalls, 0);
  });

  it('starts only the exact development registration requested by a source launch', async () => {
    const selected = registration();
    const other = registration({ registrationHandle: '44'.repeat(32) });
    const host = new ElectronLocalDevelopmentHost(control({ listRegistrations: async () => [other, selected] }), '/tmp');
    const starts: unknown[][] = [];
    const internal = host as unknown as {
      startIntent: (...args: unknown[]) => Promise<ReturnType<typeof activeRun>['status']>;
    };
    internal.startIntent = async (...args) => { starts.push(args); return activeRun().status; };
    assert.equal(await host.startRegistrationHandle('ff'.repeat(32)), false);
    assert.equal(await host.startRegistrationHandle(HANDLE), true);
    assert.deepEqual(starts, [['example.local-app', '/projects/example', 'electron', undefined, 'activity', HANDLE]]);
  });

  it('starts an existing registration by exact handle without registering a new Subject', async () => {
    const existing = registration();
    let registerCalls = 0;
    let starts = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      register: async () => {
        registerCalls += 1;
        throw new Error('existing registration must not be reminted');
      },
      listRegistrations: async () => [existing],
    }), '/tmp');
    const internal = host as unknown as {
      startIntent: (...args: readonly unknown[]) => Promise<ReturnType<typeof activeRun>['status']>;
    };
    internal.startIntent = async (...args) => {
      starts += 1;
      assert.deepEqual(args, [
        'example.local-app',
        '/projects/example',
        'electron',
        undefined,
        'desktop',
        HANDLE,
      ]);
      return activeRun().status;
    };
    const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;

    await host.invoke('local_development_registration_start', { payload: { selector: row!.selector } });

    assert.equal(registerCalls, 0);
    assert.equal(starts, 1);
  });

  it('focuses an already-running registration started with CDP without throwing a CDP conflict', async () => {
    const existing = registration();
    const focused: string[] = [];
    const host = new ElectronLocalDevelopmentHost(control({
      listRegistrations: async () => [existing],
      focusHost: async (supervisorRunId) => {
        focused.push(supervisorRunId);
      },
    }), '/tmp');
    const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;

    const run = {
      ...activeRun(),
      requestedCdpPort: 9229,
      cdpPort: 9229,
      desktopManaged: false,
    };
    const internal = host as unknown as {
      runs: Map<string, typeof run>;
      startIntent: (...args: readonly unknown[]) => Promise<typeof run.status>;
    };
    internal.runs.set(run.status.runId, run);
    internal.startIntent = async () => {
      throw new Error('must not re-enter startIntent for an already active matching registration');
    };

    const result = await host.invoke('local_development_registration_start', {
      payload: { selector: row!.selector },
    }) as Record<string, unknown>;

    assert.equal(result.state, 'running');
    assert.equal(run.desktopManaged, true);
    assert.deepEqual(focused, [SUPERVISOR]);
  });

  it('does not remint after an ambiguous fresh-registration response loss', async () => {
    let registerCalls = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      register: async () => {
        registerCalls += 1;
        throw Object.assign(new Error('runtime response unavailable'), {
          reasonCode: 'runtime-service-unavailable',
        });
      },
    }), '/tmp');
    const run = activeRun();
    run.registrationHandle = undefined;
    run.status.state = 'preparing';
    const internal = host as unknown as {
      resolveRegistration(context: typeof run): Promise<void>;
      refreshRegistration(context: typeof run): Promise<void>;
    };

    await internal.resolveRegistration(run);
    await internal.refreshRegistration(run);

    assert.equal(registerCalls, 1);
    assert.equal(run.registrationHandle, undefined);
    assert.equal(run.status.state, 'registration-unavailable');
    assert.equal(run.status.retryable, false);
  });

  it('ends a registration that resolves after its preparing run was canceled', async () => {
    let resolveRegister!: (value: NimiElectronLocalDevelopmentRegistration) => void;
    let markRegisterStarted!: () => void;
    const registerResult = new Promise<NimiElectronLocalDevelopmentRegistration>((resolve) => {
      resolveRegister = resolve;
    });
    const registerStarted = new Promise<void>((resolve) => {
      markRegisterStarted = resolve;
    });
    const ended: Array<readonly [string, string]> = [];
    const host = new ElectronLocalDevelopmentHost(control({
      register: async () => {
        markRegisterStarted();
        return registerResult;
      },
      endRun: async (registrationHandle, supervisorRunId) => {
        ended.push([registrationHandle, supervisorRunId]);
      },
    }), '/tmp');
    const run = activeRun();
    run.registrationOwnerHandle = undefined;
    run.registrationHandle = undefined;
    run.status.state = 'preparing';
    run.status.hostGeneration = 0;
    const internal = host as unknown as {
      resolveRegistration(context: typeof run): Promise<void>;
      stopRun(context: typeof run, state: string): Promise<void>;
    };

    const resolving = internal.resolveRegistration(run);
    await registerStarted;
    await internal.stopRun(run, 'stopped');
    resolveRegister(registration());
    await resolving;

    assert.equal(run.registrationOwnerHandle, HANDLE);
    assert.equal(run.registrationHandle, undefined);
    assert.equal(run.pendingEndRunRegistrationHandle, undefined);
    assert.equal(run.stoppedCleanupComplete, true);
    assert.deepEqual(ended, [[HANDLE, SUPERVISOR]]);
  });

  it('does not launch a registration removed before its fresh response returns', async () => {
    let resolveRegister!: (value: NimiElectronLocalDevelopmentRegistration) => void;
    let markRegisterStarted!: () => void;
    const registerResult = new Promise<NimiElectronLocalDevelopmentRegistration>((resolve) => {
      resolveRegister = resolve;
    });
    const registerStarted = new Promise<void>((resolve) => {
      markRegisterStarted = resolve;
    });
    const removed: string[] = [];
    const ended: Array<readonly [string, string]> = [];
    const host = new ElectronLocalDevelopmentHost(control({
      register: async () => {
        markRegisterStarted();
        return registerResult;
      },
      removeRegistration: async (handle) => { removed.push(handle); },
      endRun: async (registrationHandle, supervisorRunId) => {
        ended.push([registrationHandle, supervisorRunId]);
      },
    }), '/tmp');
    const run = activeRun();
    run.registrationOwnerHandle = undefined;
    run.registrationHandle = undefined;
    run.status.state = 'preparing';
    run.status.hostGeneration = 0;
    let supervisorStarts = 0;
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      registrationSelectors: Map<string, string>;
      resolveRegistration(context: typeof run): Promise<void>;
      startSupervisor(context: typeof run): void;
    };
    internal.runs.set(run.status.runId, run);
    internal.registrationSelectors.set('dev-project-example', HANDLE);
    internal.startSupervisor = () => { supervisorStarts += 1; };

    const resolving = internal.resolveRegistration(run);
    await registerStarted;
    assert.deepEqual(await host.invoke('local_development_registration_remove', {
      payload: { selector: 'dev-project-example' },
    }), { selector: 'dev-project-example', removed: true });
    resolveRegister(registration());
    await resolving;

    assert.deepEqual(removed, [HANDLE]);
    assert.deepEqual(ended, [[HANDLE, SUPERVISOR]]);
    assert.equal(supervisorStarts, 0);
    assert.equal(run.registrationHandle, undefined);
    assert.equal(run.stoppedCleanupComplete, true);
  });

  it('keeps the old-response cutoff when an exact Launch fails after Remove', async () => {
    let resolveRegister!: (value: NimiElectronLocalDevelopmentRegistration) => void;
    let markRegisterStarted!: () => void;
    const registerResult = new Promise<NimiElectronLocalDevelopmentRegistration>((resolve) => {
      resolveRegister = resolve;
    });
    const registerStarted = new Promise<void>((resolve) => {
      markRegisterStarted = resolve;
    });
    let endRunCalls = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      register: async () => {
        markRegisterStarted();
        return registerResult;
      },
      listRegistrations: async () => { throw new Error('list failed'); },
      removeRegistration: async () => { throw new Error('remove failed'); },
      endRun: async () => { endRunCalls += 1; },
    }), '/tmp');
    const run = activeRun();
    run.registrationOwnerHandle = undefined;
    run.registrationHandle = undefined;
    run.status.state = 'preparing';
    run.status.hostGeneration = 0;
    let supervisorStarts = 0;
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      registrationSelectors: Map<string, string>;
      resolveRegistration(context: typeof run): Promise<void>;
      startSupervisor(context: typeof run): void;
    };
    internal.runs.set(run.status.runId, run);
    internal.registrationSelectors.set('dev-project-example', HANDLE);
    internal.startSupervisor = () => { supervisorStarts += 1; };

    const resolving = internal.resolveRegistration(run);
    await registerStarted;
    await assert.rejects(
      host.invoke('local_development_registration_remove', {
        payload: { selector: 'dev-project-example' },
      }),
      /remove failed/u,
    );
    await assert.rejects(
      host.invoke('local_development_registration_start', {
        payload: { selector: 'dev-project-example' },
      }),
      /list failed/u,
    );
    resolveRegister(registration());
    await resolving;

    assert.equal(supervisorStarts, 0);
    assert.equal(endRunCalls, 1);
    assert.equal(run.registrationHandle, undefined);
    assert.equal(run.stoppedCleanupComplete, true);
  });

  it('keeps the removal high-water mark after a newer changed-plan intent succeeds', async () => {
    const registerResolvers: Array<(value: NimiElectronLocalDevelopmentRegistration) => void> = [];
    const started: string[] = [];
    let endRunCalls = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      register: async () => new Promise<NimiElectronLocalDevelopmentRegistration>((resolve) => {
        registerResolvers.push(resolve);
      }),
      removeRegistration: async () => { throw new Error('remove failed'); },
      endRun: async () => { endRunCalls += 1; },
    }), '/tmp');
    const oldRun = activeRun();
    oldRun.plan = { ...oldRun.plan, rendererOrigin: 'http://127.0.0.1:1421' };
    oldRun.status.runId = 'dev-run-old-plan';
    oldRun.status.state = 'preparing';
    oldRun.registrationOwnerHandle = undefined;
    oldRun.registrationHandle = undefined;
    const newRun = activeRun();
    newRun.intentSequence = 2;
    newRun.status.runId = 'dev-run-new-plan';
    newRun.status.state = 'preparing';
    newRun.registrationOwnerHandle = undefined;
    newRun.registrationHandle = undefined;
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      registrationSelectors: Map<string, string>;
      resolveRegistration(context: typeof oldRun): Promise<void>;
      startSupervisor(context: typeof oldRun): void;
    };
    internal.runs.set(oldRun.status.runId, oldRun);
    internal.runs.set(newRun.status.runId, newRun);
    internal.registrationSelectors.set('dev-project-example', HANDLE);
    internal.startSupervisor = (run) => { started.push(run.status.runId); };

    const oldResolving = internal.resolveRegistration(oldRun);
    await assert.rejects(
      host.invoke('local_development_registration_remove', {
        payload: { selector: 'dev-project-example' },
      }),
      /remove failed/u,
    );
    const newResolving = internal.resolveRegistration(newRun);
    assert.equal(registerResolvers.length, 2);

    registerResolvers[1]!(registration());
    await newResolving;
    registerResolvers[0]!(registration());
    await oldResolving;

    assert.deepEqual(started, ['dev-run-new-plan']);
    assert.equal(newRun.registrationHandle, HANDLE);
    assert.equal(oldRun.registrationHandle, undefined);
    assert.equal(oldRun.stoppedCleanupComplete, true);
    assert.equal(endRunCalls, 1);
  });

  it('projects only the latest run for an exact registration selector', async () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
    const oldRun = activeRun();
    oldRun.status.runId = 'dev-run-old';
    oldRun.status.state = 'launcher-disconnected';
    oldRun.stopped = true;
    oldRun.stoppedCleanupComplete = true;
    const currentRun = activeRun();
    currentRun.status.runId = 'dev-run-current';
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      registrationSelectors: Map<string, string>;
    };
    internal.registrationSelectors.set('dev-project-example', HANDLE);
    internal.runs.set(oldRun.status.runId, oldRun);
    internal.runs.set(currentRun.status.runId, currentRun);

    const runs = await host.invoke('local_development_runs_list', {}) as Array<Record<string, unknown>>;

    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.selector, 'dev-project-example');
    assert.equal(runs[0]?.appId, 'example.local-app');
    assert.equal(runs[0]?.state, 'running');
  });

  it('keeps same-app registrations distinct and stops only the selected run', async () => {
    const secondHandle = '44'.repeat(32);
    const secondSupervisor = '55'.repeat(32);
    const first = registration();
    const second = registration({ registrationHandle: secondHandle });
    const terminated: string[] = [];
    const ended: Array<readonly [string, string]> = [];
    const host = new ElectronLocalDevelopmentHost(control({
      listRegistrations: async () => [first, second],
      terminateHost: async (supervisorRunId) => { terminated.push(supervisorRunId); },
      endRun: async (registrationHandle, supervisorRunId) => {
        ended.push([registrationHandle, supervisorRunId]);
      },
    }), '/tmp');
    const registrations = await host.invoke(
      'local_development_registrations_list',
      {},
    ) as Array<{ selector: string }>;
    assert.equal(registrations.length, 2);

    const firstRun = activeRun();
    firstRun.status.runId = 'dev-run-first';
    const secondRun = activeRun();
    secondRun.status.runId = 'dev-run-second';
    secondRun.supervisorRunId = secondSupervisor;
    secondRun.registrationOwnerHandle = secondHandle;
    secondRun.registrationHandle = secondHandle;
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
    };
    internal.runs.set(firstRun.status.runId, firstRun);
    internal.runs.set(secondRun.status.runId, secondRun);

    const projected = await host.invoke(
      'local_development_runs_list',
      {},
    ) as Array<{ selector: string }>;
    assert.deepEqual(
      new Set(projected.map((run) => run.selector)),
      new Set(registrations.map((row) => row.selector)),
    );

    await host.invoke('local_development_run_stop', {
      payload: { selector: registrations[0]!.selector },
    });

    assert.equal(firstRun.stopped, true);
    assert.equal(secondRun.stopped, false);
    assert.deepEqual(terminated, [SUPERVISOR]);
    assert.deepEqual(ended, [[HANDLE, SUPERVISOR]]);
  });

  it('treats a repeated selector stop as idempotent after real teardown', async () => {
    let terminateCalls = 0;
    let endRunCalls = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => { terminateCalls += 1; },
      endRun: async () => { endRunCalls += 1; },
    }), '/tmp');
    const stoppedRun = activeRun();
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      registrationSelectors: Map<string, string>;
    };
    internal.registrationSelectors.set('dev-project-example', HANDLE);
    internal.runs.set(stoppedRun.status.runId, stoppedRun);

    assert.deepEqual(await host.invoke('local_development_run_stop', {
      payload: { selector: 'dev-project-example' },
    }), { selector: 'dev-project-example', stopped: true });
    assert.equal(stoppedRun.registrationHandle, undefined);
    assert.equal(stoppedRun.stoppedCleanupComplete, true);
    assert.deepEqual(await host.invoke('local_development_run_stop', {
      payload: { selector: 'dev-project-example' },
    }), { selector: 'dev-project-example', stopped: true });
    assert.equal(terminateCalls, 1);
    assert.equal(endRunCalls, 1);
    await assert.rejects(
      host.invoke('local_development_run_stop', { payload: { selector: 'dev-project-missing' } }),
      /local-development-run-not-found/u,
    );
  });

  it('joins overlapping selector stops onto one teardown', async () => {
    let terminateCalls = 0;
    let endRunCalls = 0;
    let releaseTerminate!: () => void;
    let markTerminateStarted!: () => void;
    const terminateGate = new Promise<void>((resolve) => {
      releaseTerminate = resolve;
    });
    const terminateStarted = new Promise<void>((resolve) => {
      markTerminateStarted = resolve;
    });
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => {
        terminateCalls += 1;
        markTerminateStarted();
        await terminateGate;
      },
      endRun: async () => { endRunCalls += 1; },
    }), '/tmp');
    const run = activeRun();
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      registrationSelectors: Map<string, string>;
    };
    internal.registrationSelectors.set('dev-project-example', HANDLE);
    internal.runs.set(run.status.runId, run);

    const first = host.invoke('local_development_run_stop', {
      payload: { selector: 'dev-project-example' },
    });
    await terminateStarted;
    const second = host.invoke('local_development_run_stop', {
      payload: { selector: 'dev-project-example' },
    });
    releaseTerminate();

    assert.deepEqual(await Promise.all([first, second]), [
      { selector: 'dev-project-example', stopped: true },
      { selector: 'dev-project-example', stopped: true },
    ]);
    assert.equal(terminateCalls, 1);
    assert.equal(endRunCalls, 1);
    assert.equal(run.stoppedCleanupComplete, true);
  });

  it('serializes an explicit Stop after an in-flight fail-closed teardown', async () => {
    let terminateCalls = 0;
    let concurrentTerminateCalls = 0;
    let maxConcurrentTerminateCalls = 0;
    let endRunCalls = 0;
    let releaseFirstTerminate!: () => void;
    let markFirstTerminateStarted!: () => void;
    const firstTerminateGate = new Promise<void>((resolve) => {
      releaseFirstTerminate = resolve;
    });
    const firstTerminateStarted = new Promise<void>((resolve) => {
      markFirstTerminateStarted = resolve;
    });
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => {
        terminateCalls += 1;
        concurrentTerminateCalls += 1;
        maxConcurrentTerminateCalls = Math.max(maxConcurrentTerminateCalls, concurrentTerminateCalls);
        if (terminateCalls === 1) {
          markFirstTerminateStarted();
          await firstTerminateGate;
        }
        concurrentTerminateCalls -= 1;
      },
      endRun: async () => { endRunCalls += 1; },
    }), '/tmp');
    const run = activeRun();
    const internal = host as unknown as {
      failClosedRun(context: typeof run, outcome: {
        state: string;
        message: string;
        reasonCode: string;
        retryable: boolean;
        endRun: boolean;
        resumeRegistrationRefresh: boolean;
      }): Promise<void>;
      stopRun(context: typeof run, state: string): Promise<void>;
    };

    const failingClosed = internal.failClosedRun(run, {
      state: 'runtime-unavailable',
      message: 'runtime unavailable',
      reasonCode: 'runtime-service-unavailable',
      retryable: true,
      endRun: false,
      resumeRegistrationRefresh: true,
    });
    await firstTerminateStarted;
    const stopping = internal.stopRun(run, 'stopped');
    releaseFirstTerminate();
    await Promise.all([failingClosed, stopping]);

    assert.equal(terminateCalls, 2);
    assert.equal(maxConcurrentTerminateCalls, 1);
    assert.equal(endRunCalls, 1);
    assert.equal(run.status.state, 'stopped');
    assert.equal(run.stoppedCleanupComplete, true);
  });

  it('physically rejects retired decision commands', async () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
    await assert.rejects(
      host.invoke('local_development_decide', { payload: {} }),
      /local-development-command-unavailable/u,
    );
  });

  it('compares the Runtime-resolved registration to the exact launch project', () => {
    assert.equal(sameLocalDevelopmentProject(registration(), plan()), true);
    assert.equal(sameLocalDevelopmentProject(registration({
      project: { ...registration().project, appId: 'other.app' },
    }), plan()), false);
  });

  it('separates transport failures from registration failures', () => {
    assert.equal(resolveLocalDevelopmentRegistrationFailureState('runtime-service-unavailable'), 'runtime-unavailable');
    assert.equal(resolveLocalDevelopmentRegistrationFailureState('local-app-developer-mode-disabled'), 'registration-unavailable');
    assert.equal(isLocalDevelopmentRuntimeTransportFailure('runtime-service-untrusted'), true);
    assert.equal(isLocalDevelopmentRuntimeTransportFailure('runtime-service-error-unclassified'), true);
    assert.equal(isLocalDevelopmentRuntimeTransportFailure('local-development-project-changed'), false);
    assert.match(
      localDevelopmentFailureMessage('runtime-service-untrusted'),
      /source-local-development.*do not request privilege elevation/iu,
    );
    assert.equal(
      localDevelopmentFailureMessage('local-development-project-changed'),
      'local-development-project-changed',
    );
  });

  for (const read of ['listRegistrations', 'hostStatus'] as const) {
    it(`keeps the same Host after canceled ${read} and still acts on confirmed removal`, async () => {
      let canceled = true;
      let removed = false;
      let reads = 0;
      let stops = 0;
      const check = () => {
        reads++;
        if (canceled) throw Object.assign(new Error('read canceled'), { reasonCode: 'runtime-request-canceled' });
      };
      const host = new ElectronLocalDevelopmentHost(control({
        listRegistrations: async () => {
          if (read === 'listRegistrations') check();
          return removed ? [] : [registration()];
        },
        hostStatus: async () => {
          if (read === 'hostStatus') check();
          return { running: true, exitCode: null };
        },
        terminateHost: async () => { stops++; },
      }), '/tmp');
      const run = { ...activeRun(), renderer: {} };
      const internal = host as unknown as { refreshRegistration(context: typeof run): Promise<void> };
      await internal.refreshRegistration(run);
      assert.equal(reads, 1);
      assert.equal(run.status.state, 'running');
      assert.equal(run.recoveringRuntimeTransport, false);
      assert.equal(run.registrationHandle, HANDLE);
      assert.equal(stops, 0);
      canceled = false;
      await internal.refreshRegistration(run);
      assert.equal(reads, 2);
      assert.equal(run.status.hostGeneration, 1);
      removed = true;
      await internal.refreshRegistration(run);
      assert.equal(run.status.state, 'registration-removed');
      assert.equal(run.stopped, true);
      assert.equal(stops, 1);
    });
  }

  it('fails closed on an unrecognized Host health failure', async () => {
    let stops = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      hostStatus: async () => { throw new Error('unknown-health-failure'); },
      terminateHost: async () => { stops++; },
    }), '/tmp');
    const run = activeRun();
    const internal = host as unknown as { refreshRegistration(context: typeof run): Promise<void> };
    try {
      await internal.refreshRegistration(run);
      assert.equal(run.status.state, 'registration-unavailable');
      assert.equal(run.status.reasonCode, 'unknown-health-failure');
      assert.equal(stops, 1);
    } finally {
      clearInterval(run.healthTimer);
    }
  });

  it('preserves the same Host across Runtime transport loss and restores running after rebind', async () => {
    let transportAvailable = false;
    let terminateCalls = 0;
    const appControl = control({
      listRegistrations: async () => {
        if (!transportAvailable) {
          throw Object.assign(new Error('runtime-service-unavailable'), {
            reasonCode: 'runtime-service-unavailable',
          });
        }
        return [registration()];
      },
      hostStatus: async () => ({ running: true, exitCode: null }),
      terminateHost: async () => { terminateCalls += 1; },
    });
    const host = new ElectronLocalDevelopmentHost(appControl, '/tmp');
    const run = {
      plan: plan(),
      supervisorRunId: SUPERVISOR,
      registrationHandle: HANDLE,
      stopped: false,
      tearingDown: false,
      supervising: false,
      rebuilding: false,
      rebuildRequested: false,
      refreshingRegistration: false,
      recoveringRuntimeTransport: false,
      renderer: {},
      status: {
        schemaVersion: 1,
        runId: 'dev-run-example',
        state: 'running',
        appId: 'example.local-app',
        displayName: 'Example Local App',
        canonicalProjectRoot: '/projects/example',
        shell: 'electron',
        rendererOrigin: 'http://127.0.0.1:1420',
        message: 'Supervised electron host is running',
        retryable: false,
        hostGeneration: 1,
        logSequence: 0,
        logs: [],
      },
    };
    const healthHost = host as unknown as {
      refreshRegistration(context: typeof run): Promise<void>;
    };

    await healthHost.refreshRegistration(run);
    assert.equal(run.status.state, 'runtime-unavailable');
    assert.match(run.status.message, /source-local-development.*do not request privilege elevation/iu);
    assert.equal(run.recoveringRuntimeTransport, true);
    assert.equal(run.registrationHandle, HANDLE);
    assert.equal(terminateCalls, 0);

    transportAvailable = true;
    await healthHost.refreshRegistration(run);
    assert.equal(run.status.state, 'running');
    assert.equal(run.recoveringRuntimeTransport, false);
    assert.equal(run.status.hostGeneration, 1);
    assert.equal(terminateCalls, 0);
  });

  it('ends the run when its Host exits during Runtime transport recovery', async () => {
    let transportAvailable = false;
    let terminateCalls = 0;
    let endRunCalls = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      listRegistrations: async () => {
        if (!transportAvailable) {
          throw Object.assign(new Error('runtime-service-unavailable'), {
            reasonCode: 'runtime-service-unavailable',
          });
        }
        return [registration()];
      },
      hostStatus: async () => ({ running: false, exitCode: null }),
      terminateHost: async () => { terminateCalls += 1; },
      endRun: async () => { endRunCalls += 1; },
    }), '/tmp');
    const run = activeRun();
    run.renderer = {};
    const healthHost = host as unknown as {
      refreshRegistration(context: typeof run): Promise<void>;
    };

    await healthHost.refreshRegistration(run);
    assert.equal(run.status.state, 'runtime-unavailable');
    assert.equal(run.recoveringRuntimeTransport, true);

    transportAvailable = true;
    await healthHost.refreshRegistration(run);

    assert.equal(run.recoveringRuntimeTransport, false);
    assert.equal(run.stopped, true);
    assert.equal(run.stoppedCleanupComplete, true);
    assert.equal(run.status.state, 'stopped');
    assert.equal(run.renderer, undefined);
    assert.equal(terminateCalls, 1);
    assert.equal(endRunCalls, 1);
  });

  it('starts one full supervisor after recovery when renderer cleanup removed the prior Host', async () => {
    const host = new ElectronLocalDevelopmentHost(control({
      hostStatus: async () => ({ running: false, exitCode: null }),
    }), '/tmp');
    const run = activeRun();
    let supervisorStarts = 0;
    let hostReplacements = 0;
    Reflect.set(host, 'startSupervisor', () => { supervisorStarts += 1; });
    Reflect.set(host, 'replaceHost', async () => { hostReplacements += 1; });
    const healthHost = host as unknown as {
      refreshRegistration(context: typeof run): Promise<void>;
    };

    await healthHost.refreshRegistration(run);

    assert.equal(supervisorStarts, 1);
    assert.equal(hostReplacements, 0);
  });

  it('waits for an in-flight health refresh before rebuilding the Host', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-rebuild-test-'));
    try {
      const sourceRoot = path.join(projectRoot, 'electron');
      await mkdir(sourceRoot);
      await writeFile(path.join(sourceRoot, 'main.ts'), 'export const generation = 2;\n', 'utf8');
      const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
      const run = activeRun();
      run.plan = { ...run.plan, projectRoot, hostSourceDirectory: sourceRoot };
      run.renderer = {};
      run.electronSourceFingerprint = 'previous-source';
      run.electronSourceWatchTriggers = new Set(['change:main.ts']);
      const order: string[] = [];
      let completeRefresh!: () => void;
      run.refreshRegistrationPromise = new Promise<void>((resolve) => { completeRefresh = resolve; });
      Reflect.set(host, 'runPackageScript', async () => { order.push('build'); });
      Reflect.set(host, 'replaceHost', async () => { order.push('replace'); });
      const rebuildHost = host as unknown as {
        rebuild(context: typeof run): Promise<void>;
      };

      const rebuilding = rebuildHost.rebuild(run);
      await Promise.resolve();
      assert.deepEqual(order, []);

      completeRefresh();
      await rebuilding;
      assert.deepEqual(order, ['build', 'replace']);
      assert.equal(run.status.state, 'restarting');
      assert.ok(run.status.logs.some((entry) => entry.message.includes('observed watch triggers: change:main.ts')));
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('restarts the full supervisor when health recovery removed the renderer before rebuilding', async () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
    const run = activeRun();
    run.renderer = {};
    let supervisorStarts = 0;
    let packageBuilds = 0;
    let completeRefresh!: () => void;
    run.refreshRegistrationPromise = new Promise<void>((resolve) => { completeRefresh = resolve; });
    Reflect.set(host, 'startSupervisor', () => { supervisorStarts += 1; });
    Reflect.set(host, 'runPackageScript', async () => { packageBuilds += 1; });
    const rebuildHost = host as unknown as {
      rebuild(context: typeof run): Promise<void>;
    };

    const rebuilding = rebuildHost.rebuild(run);
    run.renderer = undefined;
    completeRefresh();
    await rebuilding;

    assert.equal(supervisorStarts, 1);
    assert.equal(packageBuilds, 0);
  });

  it('revokes the previous Runtime run lease before launching a replacement Host', async () => {
    const order: string[] = [];
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => { order.push('terminate'); },
      endRun: async () => { order.push('end-run'); },
    }), '/tmp');
    Reflect.set(host, 'launchHost', async () => { order.push('launch'); });
    const run = activeRun();
    const replacementHost = host as unknown as {
      replaceHost(context: typeof run): Promise<void>;
    };

    await replacementHost.replaceHost(run);

    assert.deepEqual(order, ['end-run', 'terminate', 'launch']);
    assert.equal(run.registrationHandle, HANDLE);
  });

  it('a tracked self-restart exit replaces only the same run after releasing its old lease', async () => {
    const order: string[] = [];
    const host = new ElectronLocalDevelopmentHost(control({
      hostStatus: async () => ({ running: false, exitCode: 75 }),
      endRun: async () => { order.push('end-run'); },
      terminateHost: async () => { order.push('terminate'); },
    }), '/tmp');
    Reflect.set(host, 'launchHost', async () => { order.push('launch'); });
    const run = activeRun();
    run.status.hostGeneration = 1;
    run.renderer = {};
    await (host as unknown as { refreshRegistration(context: typeof run): Promise<void> }).refreshRegistration(run);
    assert.deepEqual(order, ['end-run', 'terminate', 'launch']);
    assert.equal(run.registrationHandle, HANDLE);
    assert.equal(run.stopped, false);
  });

  it('fingerprints src-electron content without treating timestamp changes as edits', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-source-watch-test-'));
    try {
      const sourceRoot = path.join(projectRoot, 'src-electron');
      const mainPath = path.join(sourceRoot, 'main.ts');
      await mkdir(sourceRoot);
      await writeFile(mainPath, 'export const generation = 1;\n', 'utf8');
      const initial = await captureLocalDevelopmentElectronSourceFingerprint(sourceRoot);

      const touchedAt = new Date(Date.now() + 2_000);
      await utimes(mainPath, touchedAt, touchedAt);
      assert.equal(await captureLocalDevelopmentElectronSourceFingerprint(sourceRoot), initial);

      await writeFile(mainPath, 'export const generation = 2;\n', 'utf8');
      assert.notEqual(await captureLocalDevelopmentElectronSourceFingerprint(sourceRoot), initial);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('reports bounded relative watch paths without logging private file content or escaping the source root', () => {
    assert.equal(formatLocalDevelopmentWatchTrigger('change', 'renderer\\main.tsx'), 'change:renderer/main.tsx');
    assert.equal(formatLocalDevelopmentWatchTrigger('rename', Buffer.from('preload.ts')), 'rename:preload.ts');
    for (const value of [null, '../secret', 'C:\\private\\file', '/private/file', 'main.ts\nforged log']) {
      assert.equal(formatLocalDevelopmentWatchTrigger('change', value), 'change:path unavailable');
    }
    for (const code of [...Array.from({ length: 32 }, (_, index) => index), 0x7f]) {
      assert.equal(formatLocalDevelopmentWatchTrigger('change', `main${String.fromCharCode(code)}.ts`), 'change:path unavailable');
    }
    assert.equal(formatLocalDevelopmentWatchTrigger('change', 'a'.repeat(500)).length, 207);
  });

  it('ends the run when its supervised Host exits instead of launching a replacement', async () => {
    const terminated: string[] = [];
    const ended: Array<readonly [string, string]> = [];
    let removed = 0;
    let replacements = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async (supervisorRunId) => { terminated.push(supervisorRunId); },
      endRun: async (registrationHandle, supervisorRunId) => {
        ended.push([registrationHandle, supervisorRunId]);
      },
      removeRegistration: async () => { removed += 1; },
    }), '/tmp');
    Reflect.set(host, 'replaceHost', async () => { replacements += 1; });
    const run = activeRun();
    run.renderer = {};
    let watcherClosed = 0;
    run.watcher = { close: () => { watcherClosed += 1; } };
    run.healthTimer = setInterval(() => {}, 60_000);
    const healthHost = host as unknown as {
      refreshRegistration(context: typeof run): Promise<void>;
    };

    try {
      await healthHost.refreshRegistration(run);
      assert.deepEqual(terminated, [SUPERVISOR]);
      assert.deepEqual(ended, [[HANDLE, SUPERVISOR]]);
      assert.equal(removed, 0);
      assert.equal(replacements, 0);
      assert.equal(run.registrationHandle, undefined);
      assert.equal(run.pendingEndRunRegistrationHandle, undefined);
      assert.equal(run.renderer, undefined);
      assert.equal(run.watcher, undefined);
      assert.equal(watcherClosed, 1);
      assert.equal(run.healthTimer, undefined);
      assert.equal(run.stopped, true);
      assert.equal(run.stoppedCleanupComplete, true);
      assert.equal(run.status.state, 'stopped');
      assert.equal(run.status.reasonCode, undefined);
      assert.equal(run.status.retryable, false);
      assert.equal(run.status.hostGeneration, 1);
      assert.match(run.status.logs.at(-1)?.message ?? '', /host exited \(code unknown\); ending the development run/u);
    } finally {
      if (run.healthTimer) clearInterval(run.healthTimer);
    }
  });

  it('retries the idempotent endRun once after a stale Runtime transport failure', async () => {
    let calls = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      endRun: async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(new Error('runtime-service-unavailable'), {
            reasonCode: 'runtime-service-unavailable',
          });
        }
      },
    }), '/tmp');
    const cleanupHost = host as unknown as {
      endRunWithTransportRetry(registrationHandle: string, supervisorRunId: string): Promise<void>;
    };

    await cleanupHost.endRunWithTransportRetry(HANDLE, SUPERVISOR);
    assert.equal(calls, 2);
  });

  it('allows Home shutdown after local processes stop while preserving the unconfirmed offline Runtime receipt', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'nimi-offline-shutdown-'));
    const order: string[] = [];
    let removed = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => { order.push('terminate'); },
      endRun: async () => {
        order.push('end-run');
        throw new Error('runtime-service-unavailable');
      },
      removeRegistration: async () => { removed += 1; },
    }), home);
    const run = activeRun();
    Reflect.get(host, 'runs').set(run.status.runId, run);
    try {
      await host.shutdown();
      assert.deepEqual(order, ['terminate', 'end-run', 'end-run']);
      assert.equal(run.stopped, true);
      assert.equal(run.registrationHandle, undefined);
      assert.equal(run.pendingEndRunRegistrationHandle, HANDLE);
      assert.equal(run.stoppedCleanupComplete, true);
      assert.equal(removed, 0);
      await host.shutdown();
      assert.equal(order.length, 3);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('refuses shutdown while a real owned process remains alive, then permits a safe retry', { timeout: 10_000 }, async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'nimi-failed-shutdown-'));
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore', windowsHide: true,
    });
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    let terminationFails = true;
    let endRunCalls = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => {
        // The same unavailable code in local cleanup must not excuse a live
        // or unconfirmed process; only endRun after safe cleanup may defer.
        if (terminationFails) throw new Error('runtime-service-unavailable');
        child.kill();
        await exited;
      },
      endRun: async () => { endRunCalls += 1; },
    }), home);
    const run = activeRun();
    Reflect.get(host, 'runs').set(run.status.runId, run);
    try {
      await assert.rejects(host.shutdown(), /local-development-supervisor-shutdown-failed/u);
      assert.equal(child.exitCode, null);
      assert.equal(child.signalCode, null);
      assert.doesNotThrow(() => process.kill(child.pid!, 0));
      assert.equal(endRunCalls, 0);
      assert.equal(run.pendingEndRunRegistrationHandle, HANDLE);
      assert.equal(run.stoppedCleanupComplete, false);
      assert.equal(host.hasActiveRuns(), true);
      terminationFails = false;
      await host.shutdown();
      assert.ok(child.exitCode !== null || child.signalCode !== null);
      assert.equal(endRunCalls, 1);
      assert.equal(run.pendingEndRunRegistrationHandle, undefined);
      assert.equal(run.stoppedCleanupComplete, true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      await rm(home, { recursive: true, force: true });
    }
  });

  it('does not excuse denied or unknown endRun failures during Home shutdown', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'nimi-untrusted-shutdown-'));
    try {
      for (const code of ['runtime-permission-denied', 'unknown-run-release-error']) {
        const host = new ElectronLocalDevelopmentHost(control({
          endRun: async () => { throw new Error(code); },
        }), home);
        const run = activeRun();
        Reflect.get(host, 'runs').set(run.status.runId, run);
        await assert.rejects(host.shutdown(), /local-development-supervisor-shutdown-failed/u);
        assert.equal(run.pendingEndRunRegistrationHandle, HANDLE);
        assert.equal(run.stoppedCleanupComplete, false);
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('requires the real Runtime receipt for selector Stop and data-root handoff, and retries it after recovery', async () => {
    const host = new ElectronLocalDevelopmentHost(control({
      endRun: async () => { throw new Error('runtime-service-unavailable'); },
    }), '/tmp');
    const run = activeRun();
    Reflect.get(host, 'runs').set(run.status.runId, run);
    Reflect.get(host, 'registrationSelectors').set('dev-project-example', HANDLE);
    await assert.rejects(host.invoke('local_development_run_stop', {
      payload: { selector: 'dev-project-example' },
    }), /local-development-run-release-failed/u);
    await assert.rejects(host.quiesceDataRoot(), /local-development-data-root-quiesce-failed/u);
    assert.equal(run.pendingEndRunRegistrationHandle, HANDLE);
    Reflect.get(host, 'control').endRun = async () => undefined;
    assert.deepEqual(await host.invoke('local_development_run_stop', {
      payload: { selector: 'dev-project-example' },
    }), { selector: 'dev-project-example', stopped: true });
    assert.equal(run.pendingEndRunRegistrationHandle, undefined);
    assert.equal(run.stoppedCleanupComplete, true);
  });

  it('ends the run when the launcher stops renewing its lease', async () => {
    let terminated = 0;
    let ended = 0;
    const host = new ElectronLocalDevelopmentHost(control({
      terminateHost: async () => { terminated += 1; },
      endRun: async () => { ended += 1; },
    }), '/tmp', createDesktopDataRootOperationGate(), 25);
    const run = {
      plan: plan(),
      supervisorRunId: SUPERVISOR,
      registrationHandle: HANDLE,
      stopped: false,
      tearingDown: false,
      supervising: false,
      rebuilding: false,
      rebuildRequested: false,
      refreshingRegistration: false,
      recoveringRuntimeTransport: false,
      status: {
        schemaVersion: 1,
        runId: 'dev-run-example',
        state: 'running',
        appId: 'example.local-app',
        displayName: 'Example Local App',
        canonicalProjectRoot: '/projects/example',
        shell: 'electron',
        rendererOrigin: 'http://127.0.0.1:1420',
        message: 'Supervised electron host is running',
        retryable: false,
        hostGeneration: 1,
        logSequence: 0,
        logs: [],
      },
    };
    const leaseHost = host as unknown as {
      touchLauncherLease(context: typeof run): void;
      stopRun(context: typeof run, state: string): Promise<void>;
    };

    leaseHost.touchLauncherLease(run);
    await new Promise((resolve) => setTimeout(resolve, 75));

    assert.equal(run.stopped, true);
    assert.equal(run.status.state, 'launcher-disconnected');
    assert.equal(terminated, 1);
    assert.equal(ended, 1);

    await leaseHost.stopRun(run, 'stopped');
    assert.equal(terminated, 1);
    assert.equal(ended, 1);
  });

  it('uses a positional source Electron entry only for source local development', () => {
    const base = {
      mainEntry: '/projects/example/dist/main.js',
      rendererOrigin: 'http://127.0.0.1:1420',
      platform: 'darwin' as const,
    };
    assert.ok(resolveLocalDevelopmentElectronHostLaunch(base).arguments.includes(
      '--nimi-local-app-main=/projects/example/dist/main.js',
    ));
    assert.ok(resolveLocalDevelopmentElectronHostLaunch({ ...base, sourceLocalDevelopment: true }).arguments.includes(
      '/projects/example/dist/main.js',
    ));
    // Desktop never chooses the profile: the native carrier prepends the
    // Runtime-derived --user-data-dir of the launch's Host technical profile.
    assert.deepEqual(resolveLocalDevelopmentElectronHostLaunch({ ...base, cdpPort: 0 }), {
      arguments: [
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        '--nimi-local-app-main=/projects/example/dist/main.js',
        '--nimi-dev-renderer-url=http://127.0.0.1:1420',
      ],
    });
  });

  it('discovers auto CDP output in the native-returned Host profile after a gated launch', async (t) => {
    t.mock.property(process, 'platform', 'darwin');
    const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-dev-launch-profile-'));
    try {
      const projectRoot = path.join(root, 'project');
      const mainEntry = path.join(projectRoot, 'dist-electron', 'main.js');
      const hostProfileRoot = path.join(root, 'nimi_data', 'app-hosts', 'scope', 'apps', 'subject');
      await mkdir(path.dirname(mainEntry), { recursive: true });
      await writeFile(mainEntry, 'export {};\n');
      await mkdir(path.join(hostProfileRoot, 'session-data'), { recursive: true });
      const gate = createDesktopDataRootOperationGate();
      const launches: Array<readonly string[]> = [];
      const host = new ElectronLocalDevelopmentHost(control({
        launch: async (input) => {
          launches.push(input.hostArguments);
          // A standard shell with the profile helper announces in session data.
          await writeFile(path.join(hostProfileRoot, 'session-data', 'DevToolsActivePort'), '19491\n/devtools/browser/x\n');
          return { processId: 42, bindDeadlineUnixMs: Date.now() + 10_000, hostProfileRoot };
        },
      }), root, gate, undefined, undefined, undefined, undefined, enabledDeveloperMode);
      const run = { ...activeRun(), requestedCdpPort: 0, plan: { ...plan(), projectRoot, mainEntry } };
      await (host as unknown as { launchHost(context: typeof run): Promise<void> }).launchHost(run);
      assert.equal((run.status as { cdpPort?: number }).cdpPort, 19491);
      assert.equal(launches.length, 1);
      assert.equal(launches[0]!.some((argument) => argument.startsWith('--user-data-dir')), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('starts an activity source while the requesting Home operation still holds the shared gate', async (t) => {
    t.mock.property(process, 'platform', 'darwin');
    const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-dev-activity-launch-'));
    let finishOpen!: () => void;
    let openPending = true;
    const gate = createDesktopDataRootOperationGate();
    const open = gate.runShared(() => new Promise<void>(resolve => {
      finishOpen = () => { openPending = false; resolve(); };
    }));
    let launch: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const projectRoot = path.join(root, 'project');
      const mainEntry = path.join(projectRoot, 'dist-electron', 'main.js');
      await mkdir(path.dirname(mainEntry), { recursive: true });
      await writeFile(mainEntry, 'export {};\n');
      let launchedWhileOpen = false;
      const host = new ElectronLocalDevelopmentHost(control({
        launch: async () => {
          launchedWhileOpen = openPending;
          return { processId: 42, bindDeadlineUnixMs: Date.now() + 10_000, hostProfileRoot: root };
        },
      }), root, gate, undefined, undefined, undefined, undefined, enabledDeveloperMode);
      const run = { ...activeRun(), plan: { ...plan(), projectRoot, mainEntry } };
      launch = (host as unknown as { launchHost(context: typeof run): Promise<void> }).launchHost(run);
      await Promise.race([
        launch,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('source launch waited for its own opening request')), 1_000); }),
      ]);
      assert.equal(launchedWhileOpen, true);
    } finally {
      if (timer) clearTimeout(timer);
      finishOpen();
      await open;
      await launch;
      await rm(root, { recursive: true, force: true });
    }
  });

  it('never starts a host for a run stopped while its launch waited on the data-root gate', async (t) => {
    t.mock.property(process, 'platform', 'darwin');
    const root = await mkdtemp(path.join(os.tmpdir(), 'nimi-dev-launch-gate-'));
    try {
      const projectRoot = path.join(root, 'project');
      const mainEntry = path.join(projectRoot, 'dist-electron', 'main.js');
      await mkdir(path.dirname(mainEntry), { recursive: true });
      await writeFile(mainEntry, 'export {};\n');
      const gate = createDesktopDataRootOperationGate();
      let launched = 0;
      const host = new ElectronLocalDevelopmentHost(control({
        launch: async () => {
          launched += 1;
          return { processId: 42, bindDeadlineUnixMs: Date.now() + 10_000, hostProfileRoot: root };
        },
      }), root, gate, undefined, undefined, undefined, undefined, enabledDeveloperMode);
      const run = { ...activeRun(), plan: { ...plan(), projectRoot, mainEntry } };
      (host as unknown as { runs: Map<string, typeof run> }).runs.set(run.status.runId, run);
      let release!: () => void;
      const handoff = gate.runExclusive(async () => {
        await new Promise<void>((resolve) => { release = resolve; });
        // A root handoff stops runs while it holds the gate; stopping never
        // enters the gate, so it completes instead of waiting on the launch.
        await host.quiesceDataRoot();
      });
      const launch = (host as unknown as { launchHost(context: typeof run): Promise<void> }).launchHost(run);
      await new Promise<void>((resolve) => setImmediate(resolve));
      release();
      await handoff;
      await assert.rejects(launch, /local-development-run-stopped/u);
      assert.equal(launched, 0);
      assert.equal(host.hasActiveRuns(), false);

      gate.close('desktop-data-root-handoff-committed');
      const closedRun = { ...activeRun(), plan: { ...plan(), projectRoot, mainEntry } };
      await assert.rejects(
        (host as unknown as { launchHost(context: typeof closedRun): Promise<void> }).launchHost(closedRun),
        /desktop-data-root-handoff-committed/u,
      );
      assert.equal(launched, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('counts a failed run that stopped its processes as idle, not as a running App', () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/home/test', createDesktopDataRootOperationGate());
    const runs = (host as unknown as { runs: Map<string, ReturnType<typeof activeRun>> }).runs;
    const run = activeRun();
    runs.set(run.status.runId, run);
    assert.equal(host.hasActiveRuns(), true, 'a running Host is active');
    // A launch refused by the gate or a failed build leaves the registration
    // for a retry after supervision stopped every process.
    run.status.state = 'failed';
    assert.equal(host.hasActiveRuns(), false);
    run.tearingDown = true;
    assert.equal(host.hasActiveRuns(), true, 'teardown still owns processes');
    run.tearingDown = false;
    run.status.state = 'cleanup-failed';
    assert.equal(host.hasActiveRuns(), true, 'processes may have survived a failed cleanup');
    run.status.state = 'stopped';
    run.stopped = true;
    assert.equal(host.hasActiveRuns(), true, 'a stopped run is active until cleanup completes');
    run.stoppedCleanupComplete = true;
    assert.equal(host.hasActiveRuns(), false);
  });

  it('discovers Chromium auto CDP output from the isolated Host profile', async () => {
    const profileRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-cdp-profile-test-'));
    try {
      const discovered = waitForDevToolsActivePort(profileRoot, () => false);
      await writeFile(
        path.join(profileRoot, 'DevToolsActivePort'),
        '19483\n/devtools/browser/example\n',
        'utf8',
      );
      assert.equal(await discovered, 19483);
    } finally {
      await rm(profileRoot, { recursive: true, force: true });
    }
  });

  it('keeps supervisor identifiers independent from registration handles', async () => {
    const seen: string[] = [];
    const appControl = control({
      register: async ({ supervisorRunId }) => {
        seen.push(supervisorRunId);
        return registration();
      },
    });
    await appControl.register({
      expectedAppId: 'example.local-app',
      projectRoot: '/projects/example',
      shell: 'electron',
      supervisorRunId: SUPERVISOR,
    });
    assert.deepEqual(seen, [SUPERVISOR]);
    assert.notEqual(SUPERVISOR, HANDLE);
  });
});

describe('Desktop local-development App introduction', () => {
  it('returns the bounded NIMI_APP.md content for a registered project', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-readme-test-'));
    try {
      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        'schema_version: 2\napp_id: example.local-app\nai_slots:\n  - slot_id: main\n    capability_contract: text.generate\n    local_only: true\n',
        'utf8',
      );
      await writeFile(path.join(projectRoot, 'NIMI_APP.md'), '# Example App\n\nHello from the project.\n', 'utf8');
      const appControl = control({
        listRegistrations: async () => [registration({
          project: {
            appId: 'example.local-app',
            displayName: 'Example Local App',
            canonicalProjectRoot: projectRoot,
            canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'),
            shell: 'electron',
            appAccess: [],
            sourceGeneration: 3,
            declarationGeneration: 4,
          },
        })],
      });
      const host = new ElectronLocalDevelopmentHost(appControl, '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string; capabilityContractRefs: readonly string[] }>;
      assert.deepEqual(row?.capabilityContractRefs, ['text.generate']);
      const result = await host.invoke('local_development_project_readme', {
        payload: { selector: row!.selector },
      }) as { selector: string; content: string | null; fileName: string | null };
      assert.equal(result.selector, row!.selector);
      assert.equal(result.fileName, 'NIMI_APP.md');
      assert.ok(result.content?.includes('Hello from the project.'));
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('reports a missing NIMI_APP.md without falling back to README.md', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-readme-test-'));
    try {
      await writeFile(path.join(projectRoot, 'nimi.app.yaml'), 'schema_version: 2\napp_id: example.local-app\n', 'utf8');
      const appControl = control({
        listRegistrations: async () => [registration({
          project: {
            appId: 'example.local-app',
            displayName: 'Example Local App',
            canonicalProjectRoot: projectRoot,
            canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'),
            shell: 'electron',
            appAccess: [],
            sourceGeneration: 3,
            declarationGeneration: 4,
          },
        })],
      });
      const host = new ElectronLocalDevelopmentHost(appControl, '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
      await writeFile(path.join(projectRoot, 'README.md'), 'Developer setup only.');
      await assert.rejects(host.invoke('local_development_project_readme', { payload: { selector: row!.selector } }), /NIMI_APP.md is missing/u);
      await writeFile(path.join(projectRoot, 'NIMI_APP.md'), '  \n');
      await assert.rejects(host.invoke('local_development_project_readme', { payload: { selector: row!.selector } }), /nonempty App introduction/u);
      await writeFile(path.join(projectRoot, 'NIMI_APP.md'), 'Use this App.');
      await writeFile(path.join(projectRoot, 'nimi.app.yaml'), 'schema_version: 2\napp_id: example.local-app\nmetadata: {readme: README.md}');
      await assert.rejects(host.invoke('local_development_project_readme', { payload: { selector: row!.selector } }), /metadata.readme is not supported/u);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('fails closed for an unknown readme selector', async () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
    await assert.rejects(
      host.invoke('local_development_project_readme', { payload: { selector: 'dev-project-unknown' } }),
      /local-development-registration-not-found/u,
    );
  });

  it('truncates long development documentation without losing its summary or splitting UTF-8', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-readme-limit-'));
    try {
      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        'schema_version: 2\napp_id: example.local-app\nlocales:\n  en:\n    display_name: Example Local App\n    summary: Author summary\n',
      );
      const appControl = control({ listRegistrations: async () => [registration({ project: {
        appId: 'example.local-app', displayName: 'Example Local App', canonicalProjectRoot: projectRoot,
        canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'), shell: 'electron', appAccess: [], sourceGeneration: 3, declarationGeneration: 4,
      } })] });
      const host = new ElectronLocalDevelopmentHost(appControl, '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
      const prefix = 'a'.repeat(96 * 1024 - 1);
      await writeFile(path.join(projectRoot, 'NIMI_APP.md'), `${prefix}中文尾部`);
      const result = await host.invoke('local_development_project_readme', { payload: { selector: row!.selector } });
      assert.deepEqual(result, { selector: row!.selector, content: prefix, fileName: 'NIMI_APP.md', summary: 'Author summary', truncated: true });
      await writeFile(path.join(projectRoot, 'NIMI_APP.md'), 'a'.repeat(96 * 1024));
      const exactLimit = await host.invoke('local_development_project_readme', { payload: { selector: row!.selector } }) as { truncated: boolean };
      assert.equal(exactLimit.truncated, false);
    } finally { await rm(projectRoot, { recursive: true, force: true }); }
  });
});

describe('Desktop local-development capability contract refs', () => {
  it('projects declared capability contracts strictly from v2 ai_slots in the project manifest', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-capability-refs-'));
    try {
      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        [
          'schema_version: 2',
          'app_id: example.local-app',
          'ai_slots:',
          '  - slot_id: main',
          '    capability_contract: text.generate',
          '  - slot_id: voice',
          '    capability_contract: audio.synthesize',
          '',
        ].join('\n'),
        'utf8',
      );
      const appControl = control({
        listRegistrations: async () => [registration({
          project: {
            appId: 'example.local-app',
            displayName: 'Example Local App',
            canonicalProjectRoot: projectRoot,
            canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'),
            shell: 'electron',
            appAccess: [],
            sourceGeneration: 3,
            declarationGeneration: 4,
          },
        })],
      });
      const host = new ElectronLocalDevelopmentHost(appControl, '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ capabilityContractRefs: readonly string[] }>;
      assert.deepEqual(row?.capabilityContractRefs, ['text.generate', 'audio.synthesize']);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('defaults to no declared refs when the v2 manifest omits ai_slots', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-capability-refs-'));
    try {
      await writeFile(path.join(projectRoot, 'nimi.app.yaml'), 'schema_version: 2\napp_id: example.local-app\n', 'utf8');
      const appControl = control({
        listRegistrations: async () => [registration({
          project: {
            appId: 'example.local-app',
            displayName: 'Example Local App',
            canonicalProjectRoot: projectRoot,
            canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'),
            shell: 'electron',
            appAccess: [],
            sourceGeneration: 3,
            declarationGeneration: 4,
          },
        })],
      });
      const host = new ElectronLocalDevelopmentHost(appControl, '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ capabilityContractRefs: readonly string[] }>;
      assert.deepEqual(row?.capabilityContractRefs, []);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('fails closed on duplicate ai_slots slot_id and retired v1 capability_contract_refs', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-capability-refs-'));
    try {
      const appControl = control({
        listRegistrations: async () => [registration({
          project: {
            appId: 'example.local-app',
            displayName: 'Example Local App',
            canonicalProjectRoot: projectRoot,
            canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'),
            shell: 'electron',
            appAccess: [],
            sourceGeneration: 3,
            declarationGeneration: 4,
          },
        })],
      });
      const host = new ElectronLocalDevelopmentHost(appControl, '/tmp');
      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        'schema_version: 2\napp_id: example.local-app\nai_slots:\n  - slot_id: main\n    capability_contract: text.generate\n  - slot_id: main\n    capability_contract: audio.synthesize\n',
        'utf8',
      );
      assert.deepEqual((await host.invoke('local_development_registrations_list', {}) as Array<{ capabilityContractRefs: string[] }>).map(row => row.capabilityContractRefs), [[]]);

      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        'schema_version: 2\napp_id: example.local-app\ncapability_contract_refs:\n  - text.generate\n',
        'utf8',
      );
      assert.deepEqual((await host.invoke('local_development_registrations_list', {}) as Array<{ capabilityContractRefs: string[] }>).map(row => row.capabilityContractRefs), [[]]);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });
});

describe('Desktop local-development project icon', () => {
  const PNG_BYTES = PNG.sync.write(Object.assign(new PNG({ width: 128, height: 128 }), { data: Buffer.alloc(128 * 128 * 4, 255) }));

  function iconControl(projectRoot: string) {
    return control({
      listRegistrations: async () => [registration({
        project: {
          appId: 'example.local-app',
          displayName: 'Example Local App',
          canonicalProjectRoot: projectRoot,
          canonicalManifestPath: path.join(projectRoot, 'nimi.app.yaml'),
          shell: 'electron',
          appAccess: [],
          sourceGeneration: 3,
          declarationGeneration: 4,
        },
      })],
    });
  }

  it('coalesces concurrent presentation ownership lookups without retaining a revoked registration', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-icon-coalescing-'));
    try {
      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        'schema_version: 2\napp_id: example.local-app\nmetadata:\n  icon: icon.png\n',
      );
      await writeFile(path.join(projectRoot, 'icon.png'), PNG_BYTES);
      await writeFile(path.join(projectRoot, 'NIMI_APP.md'), 'App description.');
      const base = iconControl(projectRoot);
      let calls = 0;
      let revoked = false;
      let finish!: () => void;
      const gate = new Promise<void>(resolve => { finish = resolve; });
      const host = new ElectronLocalDevelopmentHost({ ...base, listRegistrations: async () => {
        calls++;
        if (calls > 1 && !revoked) await gate;
        return revoked ? [] : base.listRegistrations();
      } }, '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
      const icon = host.invoke('local_development_project_icon', { payload: { selector: row!.selector } });
      const readme = host.invoke('local_development_project_readme', { payload: { selector: row!.selector } });
      assert.equal(calls, 2, 'one inventory read and one shared presentation lookup');
      finish();
      await Promise.all([icon, readme]);
      revoked = true;
      await assert.rejects(host.invoke('local_development_project_icon', { payload: { selector: row!.selector } }), /registration-not-found/);
      assert.equal(calls, 3, 'the completed owner response was not retained');
    } finally { await rm(projectRoot, { recursive: true, force: true }); }
  });

  it('reads the declared PNG path and decodes the complete artwork', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-icon-test-'));
    try {
      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        'schema_version: 2\napp_id: example.local-app\nmetadata:\n  icon: src-tauri/icons/icon.png\n',
        'utf8',
      );
      await mkdir(path.join(projectRoot, 'src-tauri', 'icons'), { recursive: true });
      await writeFile(path.join(projectRoot, 'src-tauri', 'icons', 'icon.png'), PNG_BYTES);
      const host = new ElectronLocalDevelopmentHost(iconControl(projectRoot), '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
      const result = await host.invoke('local_development_project_icon', {
        payload: { selector: row!.selector },
      }) as { selector: string; iconDataUrl: string | null };
      assert.equal(result.selector, row!.selector);
      assert.equal(result.iconDataUrl, `data:image/png;base64,${PNG_BYTES.toString('base64')}`);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('uses an explicitly declared shell artwork path', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-icon-test-'));
    try {
      await writeFile(
        path.join(projectRoot, 'nimi.app.yaml'),
        'schema_version: 2\napp_id: example.local-app\nmetadata:\n  icon: src/shell/assets/app-icon.png\n',
        'utf8',
      );
      await mkdir(path.join(projectRoot, 'src', 'shell', 'assets'), { recursive: true });
      await writeFile(path.join(projectRoot, 'src', 'shell', 'assets', 'app-icon.png'), PNG_BYTES);
      const host = new ElectronLocalDevelopmentHost(iconControl(projectRoot), '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
      const result = await host.invoke('local_development_project_icon', {
        payload: { selector: row!.selector },
      }) as { selector: string; iconDataUrl: string | null };
      assert.equal(result.iconDataUrl, `data:image/png;base64,${PNG_BYTES.toString('base64')}`);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('does not guess an icon from undeclared conventional files', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-icon-test-'));
    try {
      await writeFile(path.join(projectRoot, 'nimi.app.yaml'), 'schema_version: 2\napp_id: example.local-app\n', 'utf8');
      await mkdir(path.join(projectRoot, 'src-tauri', 'icons'), { recursive: true });
      await writeFile(path.join(projectRoot, 'src-tauri', 'icons', 'icon.png'), 'not a png', 'utf8');
      const host = new ElectronLocalDevelopmentHost(iconControl(projectRoot), '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
      const result = await host.invoke('local_development_project_icon', {
        payload: { selector: row!.selector },
      }) as { selector: string; iconDataUrl: string | null };
      assert.deepEqual(result, { selector: row!.selector, iconDataUrl: null });
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('rejects the transparent placeholder and incomplete PNGs at a declared path', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-icon-validation-'));
    try {
      await writeFile(path.join(projectRoot, 'nimi.app.yaml'), 'schema_version: 2\napp_id: example.local-app\nmetadata: { icon: icon.png }\n');
      const host = new ElectronLocalDevelopmentHost(iconControl(projectRoot), '/tmp');
      const [row] = await host.invoke('local_development_registrations_list', {}) as Array<{ selector: string }>;
      for (const content of [PNG_BYTES.subarray(0, 16), PNG.sync.write(new PNG({ width: 1, height: 1 })), PNG.sync.write(new PNG({ width: 128, height: 128 }))]) {
        await writeFile(path.join(projectRoot, 'icon.png'), content);
        await assert.rejects(host.invoke('local_development_project_icon', { payload: { selector: row!.selector } }), /local-development-icon-invalid/u);
      }
    } finally { await rm(projectRoot, { recursive: true, force: true }); }
  });

  it('fails closed for an unknown icon selector', async () => {
    const host = new ElectronLocalDevelopmentHost(control(), '/tmp');
    await assert.rejects(
      host.invoke('local_development_project_icon', { payload: { selector: 'dev-project-unknown' } }),
      /local-development-registration-not-found/u,
    );
  });
});

describe('Desktop local-development caller boundary', () => {
  it('rejects implicit fresh registration for a known project and never falls back from a stale selector', async () => {
    let registrations = 0;
    const host = new ElectronLocalDevelopmentHost(control({ register: async () => { registrations++; return registration(); } }), '/tmp');
    const internal = host as unknown as {
      startLauncherIntent(appId: string, projectRoot: string, shell: string): Promise<unknown>;
      resumeIntent(selector: string, appId: string, projectRoot: string, shell: string): Promise<unknown>;
    };
    await assert.rejects(internal.startLauncherIntent('example.local-app', '/projects/example', 'electron'), /local-development-registration-selection-required/);
    await assert.rejects(internal.startLauncherIntent('example.local-app', '/projects/other', 'electron'), /local-development-project-already-registered/);
    await assert.rejects(internal.resumeIntent('dev-project-expired', 'example.local-app', '/projects/example', 'electron'), /local-development-registration-not-found/);
    assert.equal(registrations, 0);
  });

  it('serializes first-launch checks so a concurrent request cannot create another identity', async () => {
    const host = new ElectronLocalDevelopmentHost(control({ listRegistrations: async () => [] }), '/tmp');
    const internal = host as unknown as {
      runs: Map<string, ReturnType<typeof activeRun>>;
      startLauncherIntent(appId: string, projectRoot: string, shell: string, cdpPort?: number, newRegistration?: boolean): Promise<unknown>;
      startIntent(): Promise<ReturnType<typeof activeRun>['status']>;
    };
    let starts = 0;
    internal.startIntent = async () => {
      starts++;
      const run = activeRun(); run.registrationHandle = undefined;
      run.status.state = 'preparing'; internal.runs.set(run.status.runId, run);
      return run.status;
    };
    const results = await Promise.allSettled([
      internal.startLauncherIntent('example.local-app', '/projects/example', 'electron'),
      internal.startLauncherIntent('example.local-app', '/projects/example', 'electron'),
    ]);
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[1].status, 'rejected');
    assert.equal(starts, 1);
    internal.runs.clear();
    await internal.startLauncherIntent('example.local-app', '/projects/example', 'electron', undefined, true);
    assert.equal(starts, 2);
  });

  it('answers only a caller that presents the owner-only presence token', async () => {
    const home = await (await import('node:fs/promises')).realpath(await mkdtemp(path.join(os.tmpdir(), 'nimi-dev-caller-')));
    const host = new ElectronLocalDevelopmentHost(control(), home);
    try {
      await host.start();
      const presencePath = path.join(home, '.nimi', 'run', 'desktop', 'local-development', 'presence.v1.json');
      const presence = JSON.parse(await (await import('node:fs/promises')).readFile(presencePath, 'utf8')) as { endpoint: string; callerToken: string };
      assert.match(presence.callerToken, /^[0-9a-f]{64}$/u);
      const post = (headers: Record<string, string>) => fetch(`${presence.endpoint}/v1/registrations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ schemaVersion: 1, appId: 'acme.widget', projectRoot: '/tmp/not-a-project', shell: 'electron' }),
      });
      const refusedHeaders: Record<string, string>[] = [{}, { authorization: `Bearer ${'0'.repeat(64)}` }, { authorization: presence.callerToken }];
      for (const headers of refusedHeaders) {
        const refused = await post(headers);
        assert.equal(refused.status, 401, JSON.stringify(headers));
        assert.equal((await refused.json() as { reasonCode: string }).reasonCode, 'local-development-caller-unverified');
      }
      const admitted = await post({ authorization: `Bearer ${presence.callerToken}` });
      assert.notEqual(admitted.status, 401);
      await admitted.body?.cancel();
    } finally {
      await host.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  });
});
