import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { NimiElectronInstalledAppError } from '@nimiplatform/kit/shell/electron/main';
import { createDesktopInstalledAppHost } from '../src-electron/installed-app-host.js';
import { runDesktopShutdownSteps } from '../src-electron/product-update-shutdown.js';
import { createSystemEntryAdmission } from '../src-electron/system-entry-admission.js';

test('a new Home reattaches and stops the same installed run after the previous Home detaches', async () => {
  const id = '42'.repeat(32);
  const selector = 'installed-harness';
  let running = true;
  const stopped: string[] = [];
  const ended: string[] = [];
  const focused: string[] = [];
  const control = {
    async list() { return running ? [{ launchId: id, appId: 'ai.nimi.harness', launchSelector: selector, version: '1.2.0' }] : []; },
    async launch(): Promise<never> { throw new Error('reattaching must preserve the existing process'); },
    async status(handle: string) { assert.equal(handle, id); return { running, exitCode: null }; },
    async access(handle: string) { assert.equal(handle, id); return { available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: '' }; },
    async stop(handle: string) { stopped.push(handle); running = false; },
    async end(handle: string) { ended.push(handle); },
    async focus(handle: string) { focused.push(handle); }, async completeUninstall() {},
  };
  const previous = createDesktopInstalledAppHost(control);
  assert.equal(await previous.hasActiveRuns(), true);
  await previous.detach();
  assert.deepEqual(stopped, []);
  const reopened = createDesktopInstalledAppHost(control);
  try {
    const [view] = await reopened.commandHandlers.installed_app_runs_list!({ payload: {} }) as InstalledAppRun[];
    assert.ok(view);
    assert.equal(view.state, 'running');
    assert.equal(view.launchVersion, '1.2.0');
    assert.equal(view.accessAvailable, true);
    const allowFocus = async () => () => {};
    await reopened.focusRunningSelector(Buffer.from(selector), allowFocus);
    assert.deepEqual(focused, [id]);
    await reopened.commandHandlers.installed_app_stop!({ payload: { payload: { launchSelector: [...Buffer.from(selector)] } } });
    await assert.rejects(reopened.focusRunningSelector(Buffer.from(selector), allowFocus), /installed-app-run-unavailable/);
    assert.deepEqual(focused, [id]);
    assert.deepEqual(stopped, [id]);
    assert.deepEqual(ended, [id]);
  } finally { await reopened.detach(); }
});

test('reconciles reaped runs when the Mac supervisor exits before Home polls again', async () => {
  const id = '53'.repeat(32);
  const selector = 'installed-example';
  let listed = true;
  let statusAvailable = true;
  let launches = 0;
  const host = createDesktopInstalledAppHost({
    async list() { return listed ? [{ launchId: id, appId: 'example', launchSelector: selector, version: '1' }] : []; },
    async status() {
      if (!statusAvailable) throw new NimiElectronInstalledAppError('runtime-service-unavailable');
      return { running: true, exitCode: null };
    },
    async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
    async launch() { launches++; listed = true; statusAvailable = true; return { launchId: id, processId: 123, appId: 'example', version: '1' }; },
    async focus() {}, async stop() { throw new Error('supervisor already reaped the process'); },
    async end() { throw new Error('supervisor already ended this lease'); }, async completeUninstall() {},
  });
  const list = () => host.commandHandlers.installed_app_runs_list!({ payload: {} }) as Promise<{ state: string }[]>;
  assert.equal((await list())[0]?.state, 'running');
  statusAvailable = false;
  await assert.rejects(list(), /runtime-service-unavailable/, 'report the status failure while the supervisor still lists the run');
  listed = false;
  assert.equal((await list())[0]?.state, 'stopped');
  assert.equal(await host.hasActiveRuns(), false);
  assert.equal(launches, 0);
  await host.commandHandlers.installed_app_launch!({ payload: { payload: { launchSelector: [...Buffer.from(selector)] } } });
  assert.equal(launches, 1);
  assert.equal((await list())[0]?.state, 'running');
  await host.detach();
});

test('installed system-entry focus rejects scope loss or Stop while fresh native admission is pending', async () => {
  for (const change of ['invalidate', 'locked', 'stop'] as const) {
    let blockRead = false, release!: () => void, entered!: () => void;
    const reading = new Promise<void>(resolve => { entered = resolve; });
    const admission = createSystemEntryAdmission({
      readAccount: async () => ({ state: 'authenticated', accountProjection: { accountId: 'account', realmEnvironmentId: 'realm' } }),
      readProduct: async () => {
        if (blockRead) { entered(); await new Promise<void>(resolve => { release = resolve; }); }
        return { state: 'ready_for_use', record: { dataRoot: { status: 'ready', rootActivationId: 'root' } }, rootHandoff: { disposition: 'active_current_process', rootActivationId: 'root' } };
      },
      normalWorkAllowed: () => true, onInvalidated() {},
    });
    const { generation } = await admission.read();
    let running = false, launches = 0, focuses = 0;
    const host = createDesktopInstalledAppHost({
      async launch() { launches++; running = true; return { launchId: '17'.repeat(32), processId: 123, appId: 'example', version: '1' }; },
      async status() { return { running, exitCode: running ? null : 0 }; },
      async stop() { running = false; }, async end() {}, async focus() { focuses++; }, async completeUninstall() {},
      async access() { return { available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'A'.repeat(43)}` }; },
    }, undefined, undefined, admission.authorizeFocus);
    const ordinary = { payload: { launchSelector: [17] } };
    const focus = { payload: { launchSelector: [17], generation, requestId: 'focus-request' } };
    try {
      await host.commandHandlers.installed_app_launch!({ payload: ordinary });
      await assert.rejects(host.commandHandlers.installed_app_focus!({ payload: ordinary }), /installed-app-intent-invalid/);
      blockRead = true;
      const pending = host.commandHandlers.installed_app_focus!({ payload: focus });
      await reading;
      if (change === 'invalidate') admission.invalidate();
      else if (change === 'locked') admission.setLocked(true);
      else await host.commandHandlers.installed_app_stop!({ payload: ordinary });
      release();
      await assert.rejects(pending, change === 'stop' ? /installed-app-run-unavailable/ : /system-entry-view-stale/);
      assert.equal(focuses, 0);
      assert.equal(launches, 1);
      if (change !== 'stop') {
        blockRead = false; admission.setLocked(false);
        const current = await admission.read();
        await host.commandHandlers.installed_app_focus!({ payload: { payload: { launchSelector: [17], generation: current.generation, requestId: 'focus-request' } } });
        assert.equal(focuses, 1);
        assert.equal(launches, 1);
      }
    } finally { await host.shutdown(); }
  }
});

test('installed focus does not acknowledge a still-running projection while uninstall owns the run', async () => {
  let release!: () => void, entered!: () => void, focuses = 0;
  const stopping = new Promise<void>(resolve => { entered = resolve; });
  const host = createDesktopInstalledAppHost({
    async launch() { return { launchId: '18'.repeat(32), processId: 123, appId: 'example', version: '1' }; },
    async status() { return { running: true, exitCode: null }; },
    async stop() { entered(); await new Promise<void>(resolve => { release = resolve; }); },
    async end() {}, async focus() { focuses++; }, async completeUninstall() {},
    async access() { return { available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'A'.repeat(43)}` }; },
  });
  await host.commandHandlers.installed_app_launch!({ payload: { payload: { launchSelector: [18] } } });
  const uninstall = host.commandHandlers.installed_app_uninstall!({ payload: { payload: { launchSelector: [18], jobId: [19] } } });
  try {
    await stopping;
    await assert.rejects(host.commandHandlers.installed_app_focus!({ payload: { payload: { launchSelector: [18], generation: 'g', requestId: 'request' } } }), /installed-app-run-unavailable/);
    assert.equal(focuses, 0);
  } finally { release(); await uninstall; await host.shutdown(); }
});

test('ordinary quit stops a real child while offline lease cleanup stays pending and strict handoff still fails', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const exited = once(child, 'exit');
  await once(child, 'spawn');
  const id = '12'.repeat(32);
  const releases: string[] = [];
  let offline = true;
  let stopFails = true;
  const host = createDesktopInstalledAppHost({
    async launch() { return { launchId: id, processId: child.pid!, appId: 'example', version: '1' }; },
    async status() { return { running: child.exitCode === null && child.signalCode === null, exitCode: child.exitCode }; },
    async stop() {
      if (stopFails) throw new NimiElectronInstalledAppError('runtime-service-unavailable');
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
    },
    async end(launchId) {
      releases.push(launchId);
      assert.ok(child.exitCode !== null || child.signalCode !== null);
      if (offline) throw new NimiElectronInstalledAppError('runtime-service-unavailable');
    },
    async focus() {}, async completeUninstall() {},
    async access() { return { available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'A'.repeat(43)}` }; },
  });
  try {
    await host.commandHandlers.installed_app_launch!({ payload: { payload: { launchSelector: [1] } } });
    await assert.rejects(host.shutdown('quit-after-process-exit'), /runtime-service-unavailable/);
    assert.doesNotThrow(() => process.kill(child.pid!, 0));
    assert.deepEqual(releases, [], 'failed process cleanup cannot be excused as an offline lease');
    stopFails = false;
    await host.shutdown('quit-after-process-exit');
    assert.ok(child.exitCode !== null || child.signalCode !== null);
    assert.deepEqual(releases, [id]);
    const report = await runDesktopShutdownSteps([
      { operation: 'installed-app-host', critical: true, timeoutMs: 1000, run: () => host.shutdown() },
    ]);
    assert.equal(report.criticalCleanupComplete, false, 'ordinary quit did not fabricate a Runtime receipt for update or data-root handoff');
    assert.deepEqual(report.criticalFailures, [{ operation: 'installed-app-host', reason: 'runtime-service-unavailable' }]);
    offline = false;
    await host.shutdown();
    assert.deepEqual(releases, [id, id, id], 'retry keeps the exact unacknowledged lease');
    await host.shutdown();
    assert.equal(releases.length, 3);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
});

test('ordinary quit keeps denied, untrusted and untyped lease failures blocking', async () => {
  for (const error of [
    new NimiElectronInstalledAppError('runtime-permission-denied'),
    new NimiElectronInstalledAppError('runtime-service-untrusted'),
    new Error('runtime-service-unavailable'),
  ]) {
    let running = true;
    const host = createDesktopInstalledAppHost({
      async launch() { return { launchId: '13'.repeat(32), processId: 123, appId: 'example', version: '1' }; },
      async status() { return { running, exitCode: running ? null : 0 }; },
      async stop() { running = false; }, async end() { throw error; },
      async focus() {}, async completeUninstall() {},
      async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
    });
    await host.commandHandlers.installed_app_launch!({ payload: { payload: { launchSelector: [1] } } });
    await assert.rejects(host.shutdown('quit-after-process-exit'), (actual) => actual === error);
    assert.equal(running, false);
  }
});

test('installed self-restart releases the exited child and reuses only its owner selector', async () => {
  const selector = [...new TextEncoder().encode('opaque-source-selector')];
  const order: string[] = [];
  let generation = 0;
  let running = false;
  let exitCode: number | null = null;
  const host = createDesktopInstalledAppHost({
    async launch(bytes) { assert.deepEqual([...bytes], selector); generation++; running = true; exitCode = null; order.push('launch'); return { launchId: generation.toString().padStart(64, '0'), processId: generation, appId: 'example', version: '1.0.0' }; },
    async status() { return { running, exitCode }; },
    async focus() {},
    async stop() { order.push('stop'); running = false; },
    async end() { order.push('end'); },
    async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
    async completeUninstall() { throw new Error('unexpected uninstall'); },
  });
  try {
    await host.commandHandlers.installed_app_launch!({ payload: { payload: { launchSelector: selector } } });
    running = false; exitCode = 75;
    const result = await host.commandHandlers.installed_app_runs_list!({ payload: {} }) as InstalledAppRun[];
    assert.equal(generation, 2);
    assert.deepEqual(order, ['launch', 'stop', 'end', 'launch']);
    assert.equal(result[0]?.state, 'running');
    assert.equal(result[0]?.accessAvailable, false);
  } finally { await host.shutdown(); }
});

test('Stop during self-restart lease cleanup prevents the replacement launch', async () => {
  const selector = [...new TextEncoder().encode('opaque-stop-during-restart')];
  let launches = 0;
  let running = false;
  let exitCode: number | null = null;
  let releaseEnd!: () => void;
  let enteredEnd!: () => void;
  const endGate = new Promise<void>(resolve => { releaseEnd = resolve; });
  const entered = new Promise<void>(resolve => { enteredEnd = resolve; });
  let delayEnd = false;
  let ended = 0;
  const host = createDesktopInstalledAppHost({
    async launch() { launches++; running = true; return { launchId: '11'.repeat(32), processId: launches, appId: 'example', version: '1.0.0' }; },
    async status() { return { running, exitCode }; },
    async focus() {},
    async stop() { running = false; },
    async end() { if (delayEnd) { enteredEnd(); await endGate; } ended++; },
    async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
    async completeUninstall() { throw new Error('unexpected uninstall'); },
  });
  const payload = { payload: { launchSelector: selector } };
  try {
    await host.commandHandlers.installed_app_launch!({ payload });
    running = false; exitCode = 75; delayEnd = true;
    const restarting = host.commandHandlers.installed_app_runs_list!({ payload: {} });
    await entered;
    await host.commandHandlers.installed_app_stop!({ payload });
    releaseEnd();
    const result = await restarting as InstalledAppRun[];
    assert.equal(launches, 1);
    assert.equal(ended, 1);
    assert.equal(result[0]?.state, 'stopped');
  } finally { releaseEnd(); await host.shutdown(); }
});

test('Stop while repeated Launch awaits focus still stops the running child', async () => {
  const selector = [...new TextEncoder().encode('opaque-focus-stop')];
  let running = true;
  let stopped = 0;
  let ended = 0;
  let release!: () => void;
  let entered!: () => void;
  const enteredFocus = new Promise<void>(resolve => { entered = resolve; });
  const focusGate = new Promise<void>(resolve => { release = resolve; });
  const host = createDesktopInstalledAppHost({
    async launch() { return { launchId: '22'.repeat(32), processId: 2, appId: 'example', version: '1.0.0' }; },
    async status() { return { running, exitCode: null }; },
    async focus() { entered(); await focusGate; },
    async stop() { stopped++; running = false; },
    async end() { ended++; },
    async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
    async completeUninstall() { throw new Error('unexpected uninstall'); },
  });
  const payload = { payload: { launchSelector: selector } };
  try {
    await host.commandHandlers.installed_app_launch!({ payload });
    const focusing = host.commandHandlers.installed_app_launch!({ payload });
    await enteredFocus;
    await host.commandHandlers.installed_app_stop!({ payload });
    release();
    const result = await focusing as InstalledAppRun;
    assert.equal(stopped, 1); assert.equal(ended, 1); assert.equal(result.state, 'stopped');
  } finally { release(); await host.shutdown(); }
});
import type { NimiElectronInstalledAppControl } from '@nimiplatform/kit/shell/electron/main';
import type { InstalledAppRun } from '../src/shell/shared/installed-app-types.js';
import type { DesktopExecutorObservation } from '../src-electron/execution-notices-host.js';

test('installed Host detects an idle executor exit without a renderer list request', async () => {
  let running = true;
  let launches = 0;
  let releases = 0;
  let changes = 0;
  const stopped: string[] = [];
  let inventoryChanged!: () => void;
  const exited = new Promise<void>(resolve => { inventoryChanged = resolve; });
  const control: NimiElectronInstalledAppControl = {
    launch: async () => { launches++; return { launchId: '11'.repeat(32), processId: 123, appId: 'example.app', version: '1' }; },
    status: async () => ({ running, exitCode: running ? null : 17 }),
    access: async () => ({ available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'A'.repeat(43)}` }),
    focus: async () => undefined, stop: async () => { running = false; },
    end: async () => { if (++releases === 1) throw new Error('temporary end failure'); },
    completeUninstall: async () => undefined,
  };
  const host = createDesktopInstalledAppHost(control, undefined, value => {
    if (value.state === 'stopped') stopped.push(value.displayName);
  }, undefined, () => { changes++; inventoryChanged(); });
  await host.launchSelector(Uint8Array.from([1, 2, 3]));
  running = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([exited, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('idle executor exit not observed')), 4000); })]);
    assert.equal(releases, 1);
    const [run] = await host.commandHandlers.installed_app_runs_list!({ payload: {} }) as InstalledAppRun[];
    assert.equal(run?.state, 'crashed');
    assert.equal(releases, 2);
    assert.deepEqual(stopped, ['example.app']);
    assert.equal(changes, 1, 'retrying a lease release is not another exit');
    assert.equal(launches, 1, 'technical observation never launches an App');
  } finally { if (timeout) clearTimeout(timeout); await host.shutdown(); }
});

test('installed host keeps exact process, focus, stop and Access independent', async () => {
  const selector = [...new TextEncoder().encode('opaque-committed-selector')];
  let launches = 0;
  let focuses = 0;
  let focusFails = false;
  let running = false;
  let access = false;
  let accessPending = false;
  let resolveAccess: ((value: { available: boolean; reasonCode: string; executionScopeRef: string }) => void) | undefined;
  const control: NimiElectronInstalledAppControl = {
    async launch(bytes) { assert.deepEqual([...bytes], selector); launches += 1; running = true; return { launchId: '11'.repeat(32), processId: 123, appId: 'example', version: '1.0.0' }; },
    async status() { return { running, exitCode: running ? null : 0 }; },
    async focus() { focuses += 1; if (focusFails) throw new Error('activation declined'); },
    async stop() { running = false; },
    async end() { assert.equal(running, false); },
    async completeUninstall() { assert.equal(running, false); },
    async access() {
      if (accessPending) return new Promise((resolve) => { resolveAccess = resolve; });
      return { available: access, reasonCode: access ? 'ACTION_EXECUTED' : 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: access ? `execution_scope_${'A'.repeat(43)}` : '' };
    },
  };
  const admission = createSystemEntryAdmission({
    readAccount: async () => ({ state: 'authenticated', accountProjection: { accountId: 'account', realmEnvironmentId: 'realm' } }),
    readProduct: async () => ({ state: 'ready_for_use', record: { dataRoot: { status: 'ready', rootActivationId: 'root' } }, rootHandoff: { disposition: 'active_current_process', rootActivationId: 'root' } }),
    normalWorkAllowed: () => true, onInvalidated() {},
  });
  const { generation } = await admission.read();
  const host = createDesktopInstalledAppHost(control, undefined, undefined, admission.authorizeFocus);
  const call = (command: string, payload = { payload: { launchSelector: selector, ...(command === 'installed_app_focus' ? { generation, requestId: 'focus-request' } : {}) } }) => host.commandHandlers[command]!({ payload });
  let run = await call('installed_app_launch') as InstalledAppRun;
  assert.equal(run.state, 'running');
  assert.equal(run.accessAvailable, false);
  assert.equal('launchId' in run, false);
  assert.equal('processId' in run, false);
  assert.equal('executablePath' in run, false);
  assert.equal('executionScopeRef' in run, false);
  await host.launchSelector(Uint8Array.from(selector), false);
  assert.equal(focuses, 0, 'display receivers decide whether to reveal their own windows');
  await call('installed_app_launch');
  assert.equal(launches, 1);
  assert.equal(focuses, 1);
  access = true;
  const projectedRuns = await call('installed_app_runs_list') as InstalledAppRun[];
  assert.equal(projectedRuns.length, 1);
  assert.ok(projectedRuns[0]);
  run = projectedRuns[0];
  assert.equal(run.accessAvailable, true);
  for (const retryCommand of ['installed_app_launch', 'installed_app_focus']) {
    focusFails = true;
    run = await call('installed_app_launch') as InstalledAppRun;
    assert.equal(run.state, 'running');
    assert.equal(run.accessAvailable, true);
    assert.ok(run.message);
    assert.ok(run.reasonCode);
    focusFails = false;
    run = await call(retryCommand) as InstalledAppRun;
    assert.equal(run.message, '', 'successful activation clears the previous action failure');
    assert.equal(run.reasonCode, undefined);
    assert.equal(run.state, 'running');
    assert.equal(run.accessAvailable, true);
    assert.equal(launches, 1, 'focus recovery keeps the existing App process');
  }
  accessPending = true;
  const stalePoll = call('installed_app_runs_list');
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(resolveAccess);
  run = await call('installed_app_stop') as InstalledAppRun;
  assert.equal(run.state, 'stopped');
  assert.equal(run.accessAvailable, false);
  resolveAccess({ available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${'A'.repeat(43)}` });
  const afterStop = await stalePoll as InstalledAppRun[];
  assert.equal(afterStop[0]?.state, 'stopped');
  assert.equal(afterStop[0]?.accessAvailable, false);
  await assert.rejects(() => host.commandHandlers.installed_app_launch!({ payload: { payload: { launchSelector: selector, executablePath: 'caller.exe' } } }));
  assert.equal(launches, 1);
  await host.shutdown();
});

test('installed Host scopes stay private and unknown reads do not claim revocation', async () => {
  const observations: DesktopExecutorObservation[] = [];
  let scope = 'A'; let unknown = false;
  const host = createDesktopInstalledAppHost({
    launch: async () => ({ launchId: '11'.repeat(32), processId: 123, appId: 'example', version: '1' }),
    status: async () => ({ running: true, exitCode: null }),
    access: async () => unknown ? { available: false, reasonCode: 'LOCAL_APP_OWNER_UNAVAILABLE', executionScopeRef: '' }
      : { available: true, reasonCode: 'ACTION_EXECUTED', executionScopeRef: `execution_scope_${scope.repeat(43)}` },
    focus: async () => undefined, stop: async () => undefined, end: async () => undefined, completeUninstall: async () => undefined,
  }, undefined, value => observations.push(value));
  try {
    await host.launchSelector(Uint8Array.from([5]));
    unknown = true;
    await host.commandHandlers.installed_app_runs_list!({ payload: {} });
    unknown = false; scope = 'B';
    const projected = await host.commandHandlers.installed_app_runs_list!({ payload: {} });
    assert.deepEqual(observations.map(row => row.state), ['running', 'scope-unknown', 'running']);
    assert.equal(observations[2]?.executionScopeRef, `execution_scope_${'B'.repeat(43)}`);
    assert.equal(JSON.stringify(projected).includes('execution_scope_'), false);
  } finally { await host.shutdown(); }
});

test('installed host preserves an abnormal exit across later polls and resets it on relaunch', async () => {
  let running = false;
  let tracked = false;
  let statuses = 0;
  let changes = 0;
  const control: NimiElectronInstalledAppControl = {
    async launch() { running = true; tracked = true; return { launchId: '22'.repeat(32), processId: 234, appId: 'example', version: '1.0.0' }; },
    async status() { statuses += 1; return { running, exitCode: tracked && !running ? 17 : null }; },
    async focus() {},
    async stop() { running = false; tracked = false; },
    async end() {},
    async completeUninstall() {},
    async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
  };
  const host = createDesktopInstalledAppHost(control, undefined, undefined, undefined, () => { changes++; });
  const payload = { payload: { launchSelector: [1] } };
  await host.commandHandlers.installed_app_launch!({ payload });
  running = false;
  const first = await host.commandHandlers.installed_app_runs_list!({ payload: {} }) as InstalledAppRun[];
  assert.equal(changes, 1, 'a remote wake can read the exit before the idle observer');
  assert.equal(first[0]?.launchVersion, '1.0.0');
  assert.equal(first[0]?.state, 'crashed');
  const readsAtExit = statuses;
  const next = await host.commandHandlers.installed_app_runs_list!({ payload: {} }) as InstalledAppRun[];
  assert.equal(next[0]?.state, 'crashed');
  assert.equal(statuses, readsAtExit);
  assert.equal(changes, 1);
  const restarted = await host.commandHandlers.installed_app_launch!({ payload }) as InstalledAppRun;
  assert.equal(restarted.state, 'running');
  await host.shutdown();
});

for (const retryVia of ['poll', 'launch', 'shutdown'] as const) {
  test(`installed host retains a failed end lease for retry through ${retryVia}`, async () => {
    let running = false;
    let tracked = false;
    let lease: string | null = null;
    let launches = 0;
    let endFailures = 1;
    let statuses = 0;
    const ended: string[] = [];
    const control: NimiElectronInstalledAppControl = {
      async launch() {
        if (lease) throw new Error('LOCAL_APP_LAUNCH_LEASE_REPLAY');
        lease = String(++launches).padStart(64, '0');
        running = true; tracked = true;
        return { launchId: lease, processId: 123, appId: 'example', version: '1.0.0' };
      },
      async status() { statuses += 1; return { running, exitCode: tracked && !running ? 17 : null }; },
      async stop() { running = false; tracked = false; },
      async end(id) {
        ended.push(id);
        if (endFailures-- > 0) throw new Error('temporary end failure');
        assert.equal(id, lease);
        lease = null;
      },
      async focus() {},
      async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
      async completeUninstall() {},
    };
    const host = createDesktopInstalledAppHost(control);
    const payload = { payload: { launchSelector: [1] } };
    await host.commandHandlers.installed_app_launch!({ payload });
    const firstLease = lease;
    running = false;
    let rows = await host.commandHandlers.installed_app_runs_list!({ payload: {} }) as InstalledAppRun[];
    assert.equal(rows[0]?.state, 'crashed');
    assert.equal(lease, firstLease);
    const readsAfterExit = statuses;
    if (retryVia === 'poll') {
      rows = await host.commandHandlers.installed_app_runs_list!({ payload: {} }) as InstalledAppRun[];
      assert.equal(rows[0]?.state, 'crashed');
      assert.equal(statuses, readsAfterExit, 'terminal cleanup does not re-read a cleared native process');
      assert.equal(lease, null);
    }
    if (retryVia === 'shutdown') {
      await host.shutdown();
      host.resume();
      assert.equal(lease, null);
    }
    const restarted = await host.commandHandlers.installed_app_launch!({ payload }) as InstalledAppRun;
    assert.equal(restarted.state, 'running');
    assert.equal(launches, 2);
    assert.deepEqual(ended.slice(0, 2), [firstLease, firstLease]);
    await host.shutdown();
  });
}

test('relaunch keeps its captured lease while an overlapping poll completes cleanup', async () => {
  let running = false;
  let lease: string | null = null;
  let launches = 0;
  let stopCalls = 0;
  let endCalls = 0;
  let releaseEnd!: () => void;
  let releaseStop!: () => void;
  const endPending = new Promise<void>((resolve) => { releaseEnd = resolve; });
  const stopPending = new Promise<void>((resolve) => { releaseStop = resolve; });
  const control: NimiElectronInstalledAppControl = {
    async launch() {
      assert.equal(lease, null);
      lease = String(++launches).padStart(64, '0'); running = true;
      return { launchId: lease, processId: 123, appId: 'example', version: '1.0.0' };
    },
    async status() { return { running, exitCode: running ? null : 17 }; },
    async stop() { running = false; if (++stopCalls === 2) await stopPending; },
    async end(id) {
      assert.equal(typeof id, 'string');
      if (++endCalls === 1) await endPending;
      if (id === lease) lease = null;
    },
    async focus() {},
    async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
    async completeUninstall() {},
  };
  const host = createDesktopInstalledAppHost(control);
  const payload = { payload: { launchSelector: [1] } };
  await host.commandHandlers.installed_app_launch!({ payload });
  running = false;
  const poll = host.commandHandlers.installed_app_runs_list!({ payload: {} });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const restart = host.commandHandlers.installed_app_launch!({ payload });
  await new Promise<void>((resolve) => setImmediate(resolve));
  releaseEnd();
  await poll;
  releaseStop();
  assert.equal((await restart as InstalledAppRun).state, 'running');
  assert.equal(launches, 2);
  await host.shutdown();
});

test('installed launches share the data-root gate and a queued launch never outlives a handoff stop', async () => {
  const { createDesktopDataRootOperationGate } = await import('../src-electron/data-root-operation-gate.js');
  const selector = [...new TextEncoder().encode('opaque-committed-selector')];
  let launches = 0;
  let running = false;
  const control: NimiElectronInstalledAppControl = {
    async launch() { launches += 1; running = true; return { launchId: '11'.repeat(32), processId: 123, appId: 'example', version: '1.0.0' }; },
    async status() { return { running, exitCode: running ? null : 0 }; },
    async focus() {},
    async stop() { running = false; },
    async end() {},
    async completeUninstall() {},
    async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
  };
  const gate = createDesktopDataRootOperationGate();
  const host = createDesktopInstalledAppHost(control, gate);
  const call = (command: string) => host.commandHandlers[command]!({ payload: { payload: { launchSelector: selector } } });
  let release!: () => void;
  // A root handoff holds the gate and stops the owner before the queued launch runs.
  const handoff = gate.runExclusive(async () => {
    await new Promise<void>((resolve) => { release = resolve; });
    await host.shutdown();
  });
  const queued = call('installed_app_launch') as Promise<InstalledAppRun>;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(await host.hasActiveRuns(), true, 'a queued launch is an active managed start');
  release();
  await handoff;
  const refused = await queued;
  assert.equal(refused.state, 'crashed');
  assert.equal(refused.reasonCode, 'installed-app-launch-failed');
  assert.equal(launches, 0, 'the owner closed before the queued launch was admitted');

  host.resume();
  const launched = await call('installed_app_launch') as InstalledAppRun;
  assert.equal(launched.state, 'running');
  assert.equal(launches, 1);
  assert.equal(await host.hasActiveRuns(), true);
  await host.shutdown();
  assert.equal(await host.hasActiveRuns(), false);
});

test('a stop during Prepare ends the bound child and a stop before admission never launches', async () => {
  const { createDesktopDataRootOperationGate } = await import('../src-electron/data-root-operation-gate.js');
  const selector = [...new TextEncoder().encode('opaque-committed-selector')];
  let launches = 0;
  let stops = 0;
  let ends = 0;
  let running = false;
  let finishPrepare!: () => void;
  const control: NimiElectronInstalledAppControl = {
    async launch() {
      launches += 1;
      await new Promise<void>((resolve) => { finishPrepare = resolve; });
      running = true;
      return { launchId: '11'.repeat(32), processId: 123, appId: 'example', version: '1.0.0' };
    },
    async status() { return { running, exitCode: running ? null : 0 }; },
    async focus() {},
    async stop() { stops += 1; running = false; },
    async end() { ends += 1; },
    async completeUninstall() {},
    async access() { return { available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }; },
  };
  const gate = createDesktopDataRootOperationGate();
  const host = createDesktopInstalledAppHost(control, gate);
  const call = (command: string) => host.commandHandlers[command]!({ payload: { payload: { launchSelector: selector } } });

  const launching = call('installed_app_launch') as Promise<InstalledAppRun>;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(launches, 1);
  const stopping = await call('installed_app_stop') as InstalledAppRun;
  assert.equal(stopping.state, 'stopping', 'the stop is accepted while Runtime still prepares');
  assert.equal(((await call('installed_app_runs_list')) as InstalledAppRun[])[0]?.state, 'stopping');
  finishPrepare();
  const settled = await launching;
  assert.equal(settled.state, 'stopped');
  assert.equal(running, false, 'the child bound by the late launch is terminated');
  assert.equal(stops, 1);
  assert.equal(ends, 1, 'its Runtime lease is released');
  assert.equal(await host.hasActiveRuns(), false);

  // A stop while the launch still waits for the gate skips Prepare entirely.
  let release!: () => void;
  const held = gate.runExclusive(() => new Promise<void>((resolve) => { release = resolve; }));
  const queued = call('installed_app_launch') as Promise<InstalledAppRun>;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await call('installed_app_stop') as InstalledAppRun).state, 'stopping');
  release();
  await held;
  assert.equal((await queued).state, 'stopped');
  assert.equal(launches, 1, 'a launch stopped before admission never reaches Runtime');

  const relaunch = call('installed_app_launch') as Promise<InstalledAppRun>;
  await new Promise<void>((resolve) => setImmediate(resolve));
  finishPrepare();
  assert.equal((await relaunch).state, 'running', 'an earlier stop never cancels a later launch');
  await host.shutdown();
});

test('stopping one preparation cancels its signal while another App can launch', async () => {
  const starts: string[] = [];
  const control: NimiElectronInstalledAppControl = {
    async launch(selector, signal) {
      const name = new TextDecoder().decode(selector);
      starts.push(name);
      if (name === 'slow') await new Promise<void>((_, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
      });
      return { launchId: '22'.repeat(32), processId: 123, appId: name, version: '1' };
    },
    status: async () => ({ running: true, exitCode: null }),
    focus: async () => {}, stop: async () => {}, end: async () => {}, completeUninstall: async () => {},
    access: async () => ({ available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }),
  };
  const host = createDesktopInstalledAppHost(control);
  const slow = new TextEncoder().encode('slow');
  const starting = host.launchSelector(slow) as Promise<InstalledAppRun>;
  await new Promise<void>(resolve => setImmediate(resolve));
  try {
    assert.equal((await host.launchSelector(new TextEncoder().encode('fast')) as InstalledAppRun).state, 'running');
    assert.deepEqual(starts, ['slow', 'fast']);
    await host.commandHandlers.installed_app_stop!({ payload: { payload: { launchSelector: [...slow] } } });
    assert.equal((await starting).state, 'stopped');
  } finally { await host.shutdown(); }
});
