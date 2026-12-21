import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createDesktopFinalExit } from '../src-electron/desktop-final-exit.js';
import {
  createDesktopShutdownController,
  type DesktopShutdownWindowLike,
} from '../src-electron/desktop-quit-shutdown.js';
import { DesktopShutdownBlockedError } from '../src-electron/product-update-shutdown.js';
import { createDesktopQuitCoordinator } from '../src-electron/system-entry-quit-coordinator.js';

const mainSource = await readFile(new URL('../src-electron/main.ts', import.meta.url), 'utf8');
const mainTree = ts.createSourceFile('main.ts', mainSource, ts.ScriptTarget.Latest, true);

const finalExitDeclaration = mainTree.statements.find((statement) => (
  ts.isVariableStatement(statement) && statement.declarationList.declarations.some((declaration) => (
    ts.isIdentifier(declaration.name) && declaration.name.text === 'desktopFinalExit'
  ))
));
const willQuitRegistration = mainTree.statements.find((statement) => {
  if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) return false;
  const call = statement.expression;
  return ts.isPropertyAccessExpression(call.expression) && call.expression.expression.getText(mainTree) === 'app'
    && call.expression.name.text === 'on' && call.arguments[0]?.getText(mainTree) === "'will-quit'";
});
const sourceOwnerRegistration = mainTree.statements.find((statement) =>
  ts.isIfStatement(statement) && statement.expression.getText(mainTree) === 'SOURCE_PER_USER_RUNTIME_D2');
assert.ok(finalExitDeclaration, 'main must own final IPC teardown');
assert.ok(willQuitRegistration, 'main must defer ordinary IPC teardown until will-quit');
assert.ok(sourceOwnerRegistration, 'source Home must observe its launcher');

function shutdownFixture(
  stopLocal: () => Promise<void> = async () => {},
  startup: 'normal' | 'setup' | 'runtime-failed' = 'normal',
) {
  let registered = true;
  let unregisterCount = 0;
  let quitCount = 0;
  const exits: number[] = [];
  const listeners = new Map<string, () => void>();
  const launcher = Object.assign(new EventEmitter(), { platform: 'darwin', connected: true });
  const bridge = {
    disposeFormalAppResources: async () => {},
    restoreFormalAppResources: async () => false,
    unregister() { registered = false; unregisterCount += 1; },
  };
  let registeredRuntimeBridge: typeof bridge | undefined = bridge;
  let localDevelopmentHost: { shutdown(): Promise<void>; resumeAfterFailedShutdown?(): Promise<void> } | undefined = { shutdown: stopLocal };
  let installedAppHost: { detach(): Promise<void>; shutdown(mode?: 'required' | 'quit-after-process-exit'): Promise<void>; resume(): void } | undefined;
  let desktopOpenIntentHost: { shutdown(): Promise<void> } | undefined;
  let systemEntryHost: { setQuitPhase(phase: 'idle' | 'confirming' | 'stopping' | 'system-ending'): void; dispose(): void | Promise<void> } | undefined;
  let connectorAuthAcquisitionHost: { shutdown(): Promise<void> } | undefined;
  let stopProductRuntime: (() => Promise<void>) | undefined = async () => {};
  let mainWindow: DesktopShutdownWindowLike | undefined;
  let homeHostProfile: { mode: 'root' | 'bootstrap'; profileRoot: string } | undefined = { mode: 'root', profileRoot: 'root-profile' };
  let homeRelaunchRequested = false;
  let maintenanceRelaunchRequested = false;
  let releaseSlot: (profileRoot: string) => Promise<void> = async () => {};

  const appStub = {
    on(event: string, listener: () => void) { listeners.set(event, listener); },
    quit() { quitCount += 1; },
    relaunch() {},
    exit(code: number) { exits.push(code); },
  };

  // Run actual main-process finalizer + will-quit wiring without booting Electron.
  const wiringState: Record<string, unknown> = {
    createDesktopFinalExit,
    app: appStub,
    process: launcher,
    SOURCE_PER_USER_RUNTIME_D2: true,
    writeDesktopStderr() {},
  };
  Object.defineProperty(wiringState, 'registeredRuntimeBridge', {
    get: () => registeredRuntimeBridge,
    set: (value) => { registeredRuntimeBridge = value as typeof bridge | undefined; },
    enumerable: true,
    configurable: true,
  });

  const finalExitSetup = ts.transpileModule(
    [finalExitDeclaration!, willQuitRegistration!].map((node) => node.getText(mainTree)).join('\n'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText;
  const desktopFinalExit = runInNewContext(
    `${finalExitSetup}\ndesktopFinalExit;`,
    wiringState,
  ) as ReturnType<typeof createDesktopFinalExit>;

  const controller = createDesktopShutdownController({
    app: appStub,
    dialog: { showErrorBox() {}, showMessageBox: async () => ({ response: 0 }) },
    platform: 'darwin',
    argv: ['electron'],
    sourcePerUserRuntimeD2: true,
    homeProfileRelaunchArgument: '--nimi-home-profile-relaunch',
    homeProfileRelaunchExitCode: 75,
    formalResourceShutdownTimeoutMs: 100,
    desktopFinalExit,
    releaseDesktopHomeBootstrapSlot: (profileRoot) => releaseSlot(profileRoot),
    writeDesktopStderr() {},
    hosts: {
      getLocalDevelopmentHost: () => localDevelopmentHost,
      clearLocalDevelopmentHost: (expected) => { if (localDevelopmentHost === expected) localDevelopmentHost = undefined; },
      getInstalledAppHost: () => installedAppHost,
      clearInstalledAppHost: (expected) => { if (installedAppHost === expected) installedAppHost = undefined; },
      getDesktopOpenIntentHost: () => desktopOpenIntentHost,
      clearDesktopOpenIntentHost: (expected) => { if (desktopOpenIntentHost === expected) desktopOpenIntentHost = undefined; },
      getSystemEntryHost: () => systemEntryHost,
      clearSystemEntryHost: (expected) => { if (systemEntryHost === expected) systemEntryHost = undefined; },
      getConnectorAuthAcquisitionHost: () => connectorAuthAcquisitionHost,
      clearConnectorAuthAcquisitionHost: (expected) => { if (connectorAuthAcquisitionHost === expected) connectorAuthAcquisitionHost = undefined; },
      getRegisteredRuntimeBridge: () => registeredRuntimeBridge,
      getProductUpdateHost: () => undefined,
      getStopProductRuntime: () => stopProductRuntime,
      cleanupSystemEntryObservation() {},
    },
    getMainWindow: () => mainWindow,
    focusDesktopMainWindow: async () => {},
    getLocale: () => 'en',
    getHomeHostProfile: () => homeHostProfile,
    getHomeTemporaryEnvironment: () => ({ restore() {} }),
    isDesktopStartupSettled: () => true,
    normalHomeWorkAllowed: () => startup === 'normal',
    runtimeStartupFailed: () => startup === 'runtime-failed',
    canSafelyReopenUpdate: () => true,
    getHomeRelaunchRequested: () => homeRelaunchRequested,
    setHomeRelaunchRequested: (requested) => { homeRelaunchRequested = requested; },
    getMaintenanceRelaunchRequested: () => maintenanceRelaunchRequested,
    setMaintenanceRelaunchRequested: (requested) => { maintenanceRelaunchRequested = requested; },
    getQuitCoordinator: () => ({
      requestUserQuit: async () => true,
      beginSystemEnd() {},
    }),
  });

  // Wire actual source launcher disconnect handler from main.ts against the real controller.
  wiringState.desktopShutdown = controller;
  const sourceOwnerSetup = ts.transpileModule(
    sourceOwnerRegistration!.getText(mainTree),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText;
  runInNewContext(sourceOwnerSetup, wiringState);

  return {
    bridge,
    controller,
    exits,
    launcher,
    getRegisteredRuntimeBridge: () => registeredRuntimeBridge,
    setInstalledAppHost: (value: typeof installedAppHost) => { installedAppHost = value; },
    setStopProductRuntime: (value: typeof stopProductRuntime) => { stopProductRuntime = value; },
    setMainWindow: (value: typeof mainWindow) => { mainWindow = value; },
    setHomeHostProfile: (value: typeof homeHostProfile) => { homeHostProfile = value; },
    setReleaseSlot: (value: typeof releaseSlot) => { releaseSlot = value; },
    setHomeRelaunchRequested: (value: boolean) => { homeRelaunchRequested = value; },
    setMaintenanceRelaunchRequested: (value: boolean) => { maintenanceRelaunchRequested = value; },
    prepareQuit: controller.prepareDesktopQuit,
    shutdown: controller.shutdownBeforeQuit,
    finishHomeProfile: controller.finishDesktopHomeProfileBeforeExit,
    recover: controller.recoverDesktopAfterFailedQuit,
    finishNativeQuit: () => { listeners.get('will-quit')!(); },
    quitCount: () => quitCount,
    unregisterCount: () => unregisterCount,
    invokeFromStillOpenRenderer: () => {
      if (!registered) throw new Error("No handler registered for 'nimi:runtime:invoke'");
      return 'current-owner-read';
    },
  };
}

test('a source launcher disconnect requests one owner quit even if a signal follows', () => {
  const fixture = shutdownFixture();
  assert.equal(fixture.controller.isOwnerQuitRequested(), false);
  fixture.launcher.emit('disconnect');
  assert.equal(fixture.controller.isOwnerQuitRequested(), true);
  fixture.launcher.emit('SIGTERM');
  assert.equal(fixture.quitCount(), 1);
});

test('resource cleanup retains the IPC owner while Home can still send its final observations', async () => {
  const fixture = shutdownFixture();
  await fixture.shutdown();
  assert.equal(fixture.getRegisteredRuntimeBridge(), fixture.bridge);
  assert.equal(fixture.unregisterCount(), 0);
  assert.equal(fixture.invokeFromStillOpenRenderer(), 'current-owner-read');
  await fixture.finishHomeProfile();
  assert.equal(fixture.quitCount(), 1);
  assert.equal(fixture.getRegisteredRuntimeBridge(), fixture.bridge);
  fixture.finishNativeQuit();
  fixture.finishNativeQuit();
  assert.equal(fixture.getRegisteredRuntimeBridge(), undefined);
  assert.equal(fixture.unregisterCount(), 1);
});

test('only final Home or product quit permits an offline realtime session release', async () => {
  for (const action of ['quit', 'home-only', 'profile-relaunch', 'maintenance-relaunch', 'update', 'handoff'] as const) {
    const fixture = shutdownFixture();
    const modes: Array<'process-exit' | undefined> = [];
    const shutdown = async (mode?: 'process-exit') => { modes.push(mode); };
    fixture.bridge.disposeFormalAppResources = shutdown;
    fixture.controller.setExitHomeOnly(action === 'home-only');
    fixture.setHomeRelaunchRequested(action === 'profile-relaunch');
    fixture.setMaintenanceRelaunchRequested(action === 'maintenance-relaunch');
    if (action === 'update' || action === 'handoff') await fixture.shutdown(action);
    else await fixture.prepareQuit();
    const mode = action === 'quit' || action === 'home-only' ? 'process-exit' : undefined;
    assert.deepEqual(modes, [mode], action);
  }
});

test('a failed Mac startup permits Home-only exit for repair without claiming the service stopped', async () => {
  const home = shutdownFixture(undefined, 'runtime-failed');
  const calls: string[] = [];
  home.setInstalledAppHost({
    detach: async () => { calls.push('detach'); },
    shutdown: async () => { calls.push('shutdown'); },
    resume() {},
  });
  home.setStopProductRuntime(async () => { throw new Error('runtime-service-unavailable'); });
  home.controller.requestHomeExit();
  assert.equal(home.quitCount(), 1);
  await home.prepareQuit();
  assert.deepEqual(calls, ['detach']);

  const product = shutdownFixture(undefined, 'runtime-failed');
  product.setStopProductRuntime(async () => { throw new Error('runtime-service-unavailable'); });
  await assert.rejects(product.prepareQuit(), DesktopShutdownBlockedError);
  assert.equal(product.quitCount(), 0);

  const setup = shutdownFixture(undefined, 'setup');
  setup.controller.requestHomeExit();
  assert.equal(setup.controller.isExitHomeOnly(), false);
});

test('Home waits for installed app cleanup before disposing its formal bridge', async () => {
  const fixture = shutdownFixture();
  let entered!: () => void;
  let release!: () => void;
  let closed = false;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  fixture.setInstalledAppHost({
    detach: async () => {}, resume() {},
    shutdown: async () => { entered(); await pending; closed = true; },
  });
  fixture.bridge.disposeFormalAppResources = async () => { assert.equal(closed, true); };
  const stopping = fixture.shutdown();
  await started;
  assert.equal(fixture.getRegisteredRuntimeBridge(), fixture.bridge);
  release();
  await stopping;
});

test('late quit failure replaces stopped formal owners and reloads Home before resuming App launches', async () => {
  const fixture = shutdownFixture();
  const calls: string[] = [];
  let stopped = false;
  fixture.bridge.disposeFormalAppResources = async () => { stopped = true; calls.push('dispose'); };
  fixture.bridge.restoreFormalAppResources = async () => { assert.equal(stopped, true); calls.push('restore'); stopped = false; return true; };
  fixture.setStopProductRuntime(async () => { throw new Error('runtime-stop-failed'); });
  fixture.setInstalledAppHost({ detach: async () => {}, shutdown: async () => {}, resume: () => { calls.push('resume'); } });
  fixture.setMainWindow({ isDestroyed: () => false, webContents: { reload: () => { calls.push('reload'); } } });
  await assert.rejects(fixture.shutdown(), DesktopShutdownBlockedError);
  await fixture.recover(new DesktopShutdownBlockedError({ criticalCleanupComplete: false, criticalFailures: [], diagnostics: [] }));
  assert.deepEqual(calls, ['dispose', 'restore', 'reload', 'resume']);
  assert.equal(fixture.getRegisteredRuntimeBridge(), fixture.bridge);
  assert.equal(fixture.unregisterCount(), 0);
});

test('failed critical quit preserves the bridge for a real retry and never finalizes', async () => {
  let attempts = 0;
  let recoveries = 0;
  const fixture = shutdownFixture(async () => {
    if (++attempts === 1) throw new Error('app-stop-failed');
  });
  const coordinator = createDesktopQuitCoordinator({
    readImpact: async () => ({ apps: 1 }),
    confirm: async () => true,
    shutdown: async () => { await fixture.shutdown(); },
    finishQuit: fixture.finishHomeProfile,
    recoverAfterFailedQuit: () => { recoveries += 1; },
  });
  await assert.rejects(coordinator.requestUserQuit(), DesktopShutdownBlockedError);
  assert.equal(coordinator.phase(), 'idle');
  assert.equal(recoveries, 1);
  assert.equal(fixture.quitCount(), 0);
  assert.equal(fixture.unregisterCount(), 0);
  assert.equal(fixture.getRegisteredRuntimeBridge(), fixture.bridge);
  assert.equal(fixture.invokeFromStillOpenRenderer(), 'current-owner-read');
  assert.equal(await coordinator.requestUserQuit(), true);
  assert.equal(fixture.quitCount(), 1);
  assert.equal(fixture.unregisterCount(), 0);
  fixture.finishNativeQuit();
  assert.equal(fixture.unregisterCount(), 1);
});

test('both SOURCE relaunch paths finish profile waits before synchronous IPC teardown and exit', async () => {
  for (const mode of ['home', 'maintenance'] as const) {
    const fixture = shutdownFixture();
    let release!: () => void;
    const releasing = new Promise<void>((resolve) => { release = resolve; });
    fixture.setHomeHostProfile({ mode: 'bootstrap', profileRoot: 'task-owned-profile' });
    fixture.setReleaseSlot(() => releasing);
    fixture.setHomeRelaunchRequested(mode === 'home');
    fixture.setMaintenanceRelaunchRequested(mode === 'maintenance');
    const finishing = fixture.finishHomeProfile();
    await Promise.resolve();
    assert.equal(fixture.getRegisteredRuntimeBridge(), fixture.bridge);
    assert.equal(fixture.unregisterCount(), 0);
    assert.deepEqual(fixture.exits, []);
    release();
    await finishing;
    assert.equal(fixture.getRegisteredRuntimeBridge(), undefined);
    assert.equal(fixture.unregisterCount(), 1);
    assert.deepEqual(fixture.exits, [75]);
    assert.equal(fixture.quitCount(), 0);
    fixture.finishNativeQuit();
    assert.equal(fixture.unregisterCount(), 1);
  }
});

test('forced exit remains synchronous when unregister fails and reports only a bounded diagnostic', async () => {
  for (const [message, expected] of [
    ['bridge-release-failed', 'bridge-release-failed'],
    ['private path or unexpected error details', 'cleanup-failed'],
  ]) {
    const calls: string[] = [];
    const owner = createDesktopFinalExit({
      takeRuntimeBridge: () => ({
        unregister() {
          calls.push('unregister');
          queueMicrotask(() => { calls.push('later'); });
          throw new Error(message);
        },
      }),
      reportDiagnostic: (reason) => { calls.push(`diagnostic:${reason}`); },
      exit: (code) => { calls.push(`exit:${code}`); },
    });
    owner.exit(1);
    owner.finish();
    assert.deepEqual(calls, ['unregister', `diagnostic:${expected}`, 'exit:1']);
    await Promise.resolve();
    assert.deepEqual(calls, ['unregister', `diagnostic:${expected}`, 'exit:1', 'later']);
  }
});

test('early forced exit is valid before any Runtime bridge was registered', () => {
  const exits: number[] = [];
  const owner = createDesktopFinalExit({
    takeRuntimeBridge: () => undefined,
    reportDiagnostic: () => assert.fail('no cleanup should fail'),
    exit: (code) => { exits.push(code); },
  });
  owner.exit(1);
  owner.finish();
  assert.deepEqual(exits, [1]);
});

test('all direct Electron exit calls delegate through the finalizer installed before startup exits', async () => {
  const collectExitCalls = (tree: ts.SourceFile): ts.CallExpression[] => {
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'exit') calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(tree);
    return calls;
  };

  const mainCalls = collectExitCalls(mainTree);
  const rawMain = mainCalls.filter((call) => (call.expression as ts.PropertyAccessExpression).expression.getText(mainTree) === 'app');
  assert.ok(rawMain.length > 0, 'the finalizer must call app.exit');
  assert.ok(
    rawMain.every((call) => call.pos >= finalExitDeclaration!.pos && call.end <= finalExitDeclaration!.end),
    'a direct app.exit outside the finalizer bypasses IPC cleanup',
  );
  const routed = mainCalls.filter((call) => (call.expression as ts.PropertyAccessExpression).expression.getText(mainTree) === 'desktopFinalExit');
  assert.ok(routed.length > 0, 'forced exits must route through the finalizer');
  assert.ok(routed.every((call) => call.pos > willQuitRegistration!.end), 'forced exits must follow cleanup registration');

  const shutdownSource = await readFile(new URL('../src-electron/desktop-quit-shutdown.ts', import.meta.url), 'utf8');
  const shutdownTree = ts.createSourceFile('desktop-quit-shutdown.ts', shutdownSource, ts.ScriptTarget.Latest, true);
  const shutdownCalls = collectExitCalls(shutdownTree);
  const rawShutdown = shutdownCalls.filter((call) => {
    const target = (call.expression as ts.PropertyAccessExpression).expression.getText(shutdownTree);
    return target === 'app' || target.endsWith('.app');
  });
  assert.equal(rawShutdown.length, 0, 'desktop-quit-shutdown.ts must never invoke raw app.exit');
  const routedShutdown = shutdownCalls.filter((call) => (
    (call.expression as ts.PropertyAccessExpression).expression.getText(shutdownTree).endsWith('desktopFinalExit')
  ));
  assert.ok(routedShutdown.length > 0, 'desktop-quit-shutdown.ts forced exits must route through desktopFinalExit');
});
