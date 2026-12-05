import type { MessageBoxOptions } from 'electron';
import { desktopBootstrapFailureCode } from './desktop-bootstrap-failure.js';
import type { DesktopHomeHostProfile, DesktopTemporaryEnvironment } from './home-host-profile.js';
import {
  DesktopShutdownBlockedError,
  runDesktopProductShutdown,
  type DesktopShutdownReport,
} from './product-update-shutdown.js';

export type DesktopShutdownWindowLike = Readonly<{
  isDestroyed(): boolean;
  isMinimized?(): boolean;
  restore?(): void;
  show?(): void;
  moveTop?(): void;
  focus?(): void;
  readonly webContents: Readonly<{
    reload(): void;
  }>;
}>;

export type DesktopShutdownAppLike = Readonly<{
  quit(): void;
  relaunch(options?: { args?: string[] }): void;
  focus?(options?: { steal?: boolean }): void;
}>;

export type DesktopShutdownDialogLike = Readonly<{
  showErrorBox(title: string, content: string): void;
  showMessageBox(
    windowOrOptions: unknown,
    maybeOptions?: MessageBoxOptions,
  ): Promise<{ readonly response: number }>;
}>;

export type DesktopShutdownHosts = {
  getLocalDevelopmentHost(): { shutdown(): Promise<void>; resumeAfterFailedShutdown?(): Promise<void> } | undefined;
  clearLocalDevelopmentHost(expected: unknown): void;
  getInstalledAppHost(): { detach(): Promise<void>; shutdown(mode?: 'required' | 'quit-after-process-exit'): Promise<void>; resume(): void } | undefined;
  clearInstalledAppHost(expected: unknown): void;
  getDesktopOpenIntentHost(): { shutdown(): Promise<void> } | undefined;
  clearDesktopOpenIntentHost(expected: unknown): void;
  getBundledAvatarHost(): { shutdown(): Promise<void>; hasUnclosedProcesses(): boolean } | undefined;
  clearBundledAvatarHost(expected: unknown): void;
  getBundledZhiyuHost(): { shutdown(mode?: 'process-exit'): Promise<void>; resumeAfterFailedShutdown?(): void } | undefined;
  getSystemEntryHost(): { setQuitPhase(phase: 'idle' | 'confirming' | 'stopping' | 'system-ending'): void; dispose(): void | Promise<void> } | undefined;
  clearSystemEntryHost(expected: unknown): void;
  getConnectorAuthAcquisitionHost(): { shutdown(): Promise<void> } | undefined;
  clearConnectorAuthAcquisitionHost(expected: unknown): void;
  getRegisteredRuntimeBridge(): {
    disposeFormalAppResources?(mode?: 'process-exit'): Promise<void>;
    restoreFormalAppResources?(): Promise<boolean>;
  } | undefined;
  getProductUpdateHost(): { stop(): Promise<void>; start(checkNow?: boolean): void } | undefined;
  getStopProductRuntime(): (() => Promise<void>) | undefined;
  cleanupSystemEntryObservation(): void;
};

export function createDesktopShutdownController(deps: {
  readonly app: DesktopShutdownAppLike;
  readonly dialog: DesktopShutdownDialogLike;
  readonly platform: string;
  readonly argv: readonly string[];
  readonly sourcePerUserRuntimeD2: boolean;
  readonly avatarOnlyDevelopmentMode: boolean;
  readonly homeProfileRelaunchArgument: string;
  readonly homeProfileRelaunchExitCode: number;
  readonly formalResourceShutdownTimeoutMs: number;
  readonly desktopFinalExit: Readonly<{ exit(code: number): void }>;
  readonly releaseDesktopHomeBootstrapSlot: (profileRoot: string) => Promise<void>;
  readonly writeDesktopStderr: (line: string) => void;
  readonly hosts: DesktopShutdownHosts;
  readonly getMainWindow: () => DesktopShutdownWindowLike | undefined;
  readonly focusDesktopMainWindow: () => Promise<void>;
  readonly getLocale: () => 'en' | 'zh';
  readonly getHomeHostProfile: () => Pick<DesktopHomeHostProfile, 'mode' | 'profileRoot'> | undefined;
  readonly getHomeTemporaryEnvironment: () => Pick<DesktopTemporaryEnvironment, 'restore'> | undefined;
  readonly isDesktopStartupSettled: () => boolean;
  readonly normalHomeWorkAllowed: () => boolean;
  readonly canSafelyReopenUpdate: () => boolean;
  readonly getHomeRelaunchRequested: () => boolean;
  readonly setHomeRelaunchRequested: (requested: boolean) => void;
  readonly getMaintenanceRelaunchRequested: () => boolean;
  readonly setMaintenanceRelaunchRequested: (requested: boolean) => void;
  readonly getQuitCoordinator: () => {
    requestUserQuit(): Promise<boolean>;
    beginSystemEnd(): void;
  };
}) {
  let quitCleanup: Promise<void> | undefined;
  let quitCleanupComplete = false;
  let ownerQuitRequested = false;
  let exitHomeOnly = false;
  let systemSessionEnding = false;

  const shutdownBeforeQuit = async (mode: 'quit' | 'handoff' | 'update' = 'handoff'): Promise<DesktopShutdownReport> => {
    const forUpdate = mode === 'update';
    const formalShutdownMode = mode === 'quit' ? 'process-exit' : undefined;
    const localHost = deps.hosts.getLocalDevelopmentHost();
    const installedHost = deps.hosts.getInstalledAppHost();
    const openIntentHost = deps.hosts.getDesktopOpenIntentHost();
    const avatarHost = deps.hosts.getBundledAvatarHost();
    const currentSystemEntryHost = deps.hosts.getSystemEntryHost();
    currentSystemEntryHost?.setQuitPhase('stopping');
    const connectorAuthHost = deps.hosts.getConnectorAuthAcquisitionHost();
    const runtimeBridge = deps.hosts.getRegisteredRuntimeBridge();
    const ordinaryDiagnostics: Array<{ operation: string; reason: string }> = [];
    const stopAvatar = async (): Promise<void> => {
      if (!avatarHost) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (forUpdate) {
          await avatarHost.shutdown();
        } else {
          await Promise.race([
            avatarHost.shutdown(),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error('avatar-resource-cleanup-timeout')), 25_000);
            }),
          ]);
        }
      } catch (error) {
        if (forUpdate || avatarHost.hasUnclosedProcesses()) throw error;
        // Native processes are already confirmed closed. Ordinary exit may
        // retain a resource-release diagnostic; update installation may not.
        ordinaryDiagnostics.push({ operation: 'avatar-resources', reason: desktopBootstrapFailureCode(error) });
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const steps = [
      { operation: 'product-update-download', critical: true, abortRemainingOnFailure: false, timeoutMs: 30_000, run: () => deps.hosts.getProductUpdateHost()?.stop() },
      { operation: 'local-app-host', critical: true, timeoutMs: 30_000, run: () => localHost?.shutdown() },
      {
        operation: 'installed-app-host',
        critical: true,
        timeoutMs: 30_000,
        run: () => (exitHomeOnly && !forUpdate
          ? installedHost?.detach()
          : installedHost?.shutdown(
              forUpdate || deps.getHomeRelaunchRequested() || deps.getMaintenanceRelaunchRequested()
                ? 'required'
                : 'quit-after-process-exit',
            )),
      },
      { operation: 'bundled-zhiyu-host', critical: true, timeoutMs: 30_000, run: () => deps.hosts.getBundledZhiyuHost()?.shutdown(formalShutdownMode) },
      { operation: 'formal-app-resources', critical: true, abortRemainingOnFailure: false, timeoutMs: deps.formalResourceShutdownTimeoutMs, run: () => runtimeBridge?.disposeFormalAppResources?.(formalShutdownMode) },
      { operation: 'avatar-host', critical: true, timeoutMs: 30_000, run: stopAvatar },
      { operation: 'system-entry-observation', critical: false, timeoutMs: 5_000, run: () => deps.hosts.cleanupSystemEntryObservation() },
      { operation: 'open-intent', critical: false, timeoutMs: 5_000, run: () => openIntentHost?.shutdown() },
      { operation: 'connector-auth', critical: false, timeoutMs: 5_000, run: () => connectorAuthHost?.shutdown() },
      { operation: 'system-entry', critical: false, timeoutMs: 5_000, run: () => currentSystemEntryHost?.dispose() },
    ];
    const result = await runDesktopProductShutdown({
      steps,
      forUpdate,
      stopRuntime: exitHomeOnly || deps.getHomeRelaunchRequested() || deps.getMaintenanceRelaunchRequested()
        ? undefined
        : deps.hosts.getStopProductRuntime(),
    });
    const report: DesktopShutdownReport = { ...result, diagnostics: [...result.diagnostics, ...ordinaryDiagnostics] };
    for (const failure of [...report.criticalFailures, ...report.diagnostics]) {
      deps.writeDesktopStderr(`[desktop-shutdown] ${failure.operation}:${failure.reason}\n`);
    }
    if (forUpdate) return report;
    // Product exit requires complete critical cleanup and verified Runtime stop.
    // Keep the bridge and system entry on failure so the same quit can be retried.
    // Updates consume their separate critical report before installer handoff.
    if (!report.criticalCleanupComplete) {
      throw new DesktopShutdownBlockedError(report);
    }
    deps.hosts.clearLocalDevelopmentHost(localHost);
    deps.hosts.clearInstalledAppHost(installedHost);
    deps.hosts.clearDesktopOpenIntentHost(openIntentHost);
    deps.hosts.clearBundledAvatarHost(avatarHost);
    deps.hosts.clearSystemEntryHost(currentSystemEntryHost);
    deps.hosts.clearConnectorAuthAcquisitionHost(connectorAuthHost);
    return report;
  };

  const prepareDesktopQuit = (): Promise<void> => {
    if (!quitCleanup) {
      const cleanup = shutdownBeforeQuit(
        deps.getHomeRelaunchRequested() || deps.getMaintenanceRelaunchRequested() ? 'handoff' : 'quit',
      ).then(() => undefined);
      const tracked = cleanup.catch((error: unknown) => {
        if (quitCleanup === tracked) quitCleanup = undefined;
        throw error;
      });
      quitCleanup = tracked;
    }
    return quitCleanup;
  };

  // Relaunch only after supervised Apps stopped. The original temporary
  // environment is restored first so the next Home never nests its bootstrap
  // slot inside this profile; it re-reads Product Control itself.
  const finishDesktopHomeProfileBeforeExit = async (): Promise<void> => {
    const profile = deps.getHomeHostProfile();
    if (profile?.mode === 'bootstrap') {
      await Promise.race([
        deps.releaseDesktopHomeBootstrapSlot(profile.profileRoot),
        new Promise((resolve) => setTimeout(resolve, 1_000)),
      ]);
    }
    if (deps.getMaintenanceRelaunchRequested()) {
      // A fresh Home reads the committed root from Runtime like any other start,
      // so this relaunch carries no Home-profile relaunch marker.
      deps.getHomeTemporaryEnvironment()?.restore();
      if (deps.sourcePerUserRuntimeD2) {
        deps.desktopFinalExit.exit(deps.homeProfileRelaunchExitCode);
        return;
      }
      deps.app.relaunch({
        args: deps.argv.slice(1).filter((argument) => argument !== deps.homeProfileRelaunchArgument),
      });
      deps.app.quit();
      return;
    }
    if (!deps.getHomeRelaunchRequested()) {
      deps.app.quit();
      return;
    }
    deps.getHomeTemporaryEnvironment()?.restore();
    if (deps.sourcePerUserRuntimeD2) {
      // The source dev launcher owns the renderer and restarts this host.
      deps.desktopFinalExit.exit(deps.homeProfileRelaunchExitCode);
      return;
    }
    deps.app.relaunch({
      args: [
        ...deps.argv.slice(1).filter((argument) => argument !== deps.homeProfileRelaunchArgument),
        deps.homeProfileRelaunchArgument,
      ],
    });
    deps.app.quit();
  };

  const recoverDesktopAfterFailedQuit = async (error: unknown): Promise<void> => {
    ownerQuitRequested = false;
    exitHomeOnly = false;
    deps.setHomeRelaunchRequested(false);
    deps.setMaintenanceRelaunchRequested(false);
    // @nimi-authority: rule.nimi.desktop.shell-ui.r066
    // IPC can still be registered after later shutdown steps fail, while its
    // formal Agent owners have already been disposed. Replace those owners and
    // discard renderer-held handles before allowing ordinary Home work again.
    try {
      const replaced = await deps.hosts.getRegisteredRuntimeBridge()?.restoreFormalAppResources?.();
      const window = deps.getMainWindow();
      if (replaced && window && !window.isDestroyed()) window.webContents.reload();
    } catch (recoveryError) {
      deps.writeDesktopStderr(`[desktop-quit] work-recovery:${desktopBootstrapFailureCode(recoveryError)}\n`);
    }
    deps.hosts.getSystemEntryHost()?.setQuitPhase('idle');
    deps.hosts.getBundledZhiyuHost()?.resumeAfterFailedShutdown?.();
    deps.hosts.getInstalledAppHost()?.resume();
    try {
      await deps.hosts.getLocalDevelopmentHost()?.resumeAfterFailedShutdown?.();
    } catch (resumeError) {
      deps.writeDesktopStderr(`[desktop-quit] supervisor-recovery:${desktopBootstrapFailureCode(resumeError)}\n`);
    }
    deps.hosts.getProductUpdateHost()?.start();
    await deps.focusDesktopMainWindow().catch((focusError) =>
      deps.writeDesktopStderr(`[desktop-quit] window-recovery:${desktopBootstrapFailureCode(focusError)}\n`),
    );
    const chinese = deps.getLocale() === 'zh';
    const failed = error instanceof DesktopShutdownBlockedError
      ? error.report.criticalFailures.map((failure) => failure.operation)
      : [];
    const labels: Record<string, string> = chinese
      ? {
          'formal-app-resources': 'App 的运行连接',
          'local-app-host': '开发中的 App',
          'installed-app-host': '已安装的 App',
          'avatar-host': 'Avatar',
          'product-update-download': '更新下载',
          'runtime-service': '本地 AI 服务',
        }
      : {
          'formal-app-resources': 'App connections',
          'local-app-host': 'development Apps',
          'installed-app-host': 'installed Apps',
          'avatar-host': 'Avatar',
          'product-update-download': 'the update download',
          'runtime-service': 'the local AI service',
        };
    const owners = failed.map((key) => labels[key] ?? key).join(chinese ? '、' : ', ');
    deps.dialog.showErrorBox(
      chinese ? 'Nimi Home 尚未退出' : 'Nimi Home could not close',
      (owners ? (chinese ? `尚未确认以下项目已关闭：${owners}。` : `Still waiting for ${owners} to close. `) : '')
      + (chinese ? '请再次选择“退出 Nimi”。' : 'Choose Quit Nimi to try again.'),
    );
  };

  const confirmDesktopUserQuit = async (): Promise<boolean> => {
    const chinese = deps.getLocale() === 'zh';
    const detail = deps.sourcePerUserRuntimeD2
      ? (chinese ? 'Home 和正在运行的 App 将关闭。' : 'Home and running Apps will close.')
      : (chinese
        ? 'Home、正在运行的 App 和本地 AI 服务将关闭，进行中的任务可能中断。'
        : 'Home, running Apps, and the local AI service will close. Active tasks may be interrupted.');
    const options: MessageBoxOptions = {
      type: 'question',
      title: chinese ? '退出 Nimi' : 'Quit Nimi',
      message: chinese ? '退出 Nimi？' : 'Quit Nimi?',
      detail,
      buttons: chinese ? ['取消', '退出'] : ['Cancel', 'Quit'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    // A sheet on a hidden window is inaccessible; a standalone macOS dialog
    // can merely bounce the Dock icon while the app is inactive. Explicit quit
    // must restore the owner window before asking the user to confirm.
    if (systemSessionEnding) return false;
    const currentWindow = deps.getMainWindow();
    const window = currentWindow && !currentWindow.isDestroyed() ? currentWindow : undefined;
    // Keep native quit independent of a crashed/unresponsive renderer: do not
    // await Home creation or loadURL just to make the confirmation actionable.
    if (window) {
      if (window.isMinimized?.()) window.restore?.();
      window.show?.();
      window.moveTop?.();
      window.focus?.();
    }
    if (deps.platform === 'darwin') deps.app.focus?.({ steal: true });
    const result = window
      ? await deps.dialog.showMessageBox(window, options)
      : await deps.dialog.showMessageBox(options);
    return result.response === 1;
  };

  // @nimi-authority: rule.nimi.platform.product-lifecycle.p-home-runtime-lifecycle
  const requestHomeExit = (): void => {
    if (deps.platform !== 'darwin' || !deps.normalHomeWorkAllowed()) {
      deps.app.quit();
      return;
    }
    if (quitCleanup || systemSessionEnding || !deps.canSafelyReopenUpdate()) return;
    exitHomeOnly = true;
    deps.app.quit();
  };

  const handleBeforeQuit = (event: { preventDefault(): void }): void => {
    if (systemSessionEnding) return;
    if (!deps.canSafelyReopenUpdate()) {
      event.preventDefault();
      deps.dialog.showErrorBox(
        'Nimi could not close safely',
        'The canceled update helper has not stopped yet. Nimi remains open to prevent an unintended installation. Try closing Nimi again after it stops.',
      );
      return;
    }
    if (quitCleanupComplete) return;
    event.preventDefault();
    if (exitHomeOnly || ownerQuitRequested || deps.getHomeRelaunchRequested() || deps.getMaintenanceRelaunchRequested()
      || !deps.isDesktopStartupSettled() || deps.avatarOnlyDevelopmentMode) {
      void prepareDesktopQuit().then(async () => {
        quitCleanupComplete = true;
        await finishDesktopHomeProfileBeforeExit();
      }).catch(recoverDesktopAfterFailedQuit);
      return;
    }
    void deps.getQuitCoordinator().requestUserQuit().catch((error) =>
      deps.writeDesktopStderr(`[desktop-quit] ${desktopBootstrapFailureCode(error)}\n`),
    );
  };

  const handleDesktopSystemSessionEnd = (): void => {
    if (systemSessionEnding) return;
    systemSessionEnding = true;
    deps.getQuitCoordinator().beginSystemEnd();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The OS owns process termination. Best-effort cleanup is bounded and
    // never invokes ordinary confirmation or a Home relaunch. Runtime stop is
    // attempted within the same bound; system shutdown retains final OS control.
    void Promise.race([
      prepareDesktopQuit().catch((error) => deps.writeDesktopStderr(`[desktop-session-end] ${desktopBootstrapFailureCode(error)}\n`)),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, 2_000); }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
      deps.desktopFinalExit.exit(0);
    });
  };

  return {
    requestHomeExit,
    handleBeforeQuit,
    prepareDesktopQuit,
    shutdownBeforeQuit,
    recoverDesktopAfterFailedQuit,
    confirmDesktopUserQuit,
    handleDesktopSystemSessionEnd,
    finishDesktopHomeProfileBeforeExit,
    hasQuitCleanup: (): boolean => Boolean(quitCleanup),
    isQuitCleanupComplete: (): boolean => quitCleanupComplete,
    setQuitCleanupComplete: (complete: boolean): void => { quitCleanupComplete = complete; },
    isOwnerQuitRequested: (): boolean => ownerQuitRequested,
    setOwnerQuitRequested: (requested: boolean): void => { ownerQuitRequested = requested; },
    isExitHomeOnly: (): boolean => exitHomeOnly,
    setExitHomeOnly: (value: boolean): void => { exitHomeOnly = value; },
    isSystemSessionEnding: (): boolean => systemSessionEnding,
  };
}
