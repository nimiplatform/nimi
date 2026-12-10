import { SOURCE_DATA_ROOT_RESTART_REQUIRED } from './data-root-operation-gate.js';
import { DESKTOP_FORMAL_SESSION_INVALIDATED_EVENT } from '../src/shell/shared/formal-session.js';
import { LOCAL_DEVELOPMENT_REGISTRATIONS_CHANGED_EVENT } from '../src/shell/shared/local-development-events.js';
import { parseZhiyuConversationOpenTarget, zhiyuAppVersion } from '@nimiplatform/zhiyu/home';
import { createDesktopExecutionNoticesHost } from './execution-notices-host.js';
import { writeDesktopStderr } from './stderr-log.js';
import { showSourceDataRootRepair } from './source-data-root-repair.js';
import desktopPackage from '../package.json' with { type: 'json' };
import { createDesktopBundledZhiyuHost } from './bundled-zhiyu-host.js';
import { getRuntimeWireCodec } from '@nimiplatform/sdk/runtime/generated';
import { createDesktopFinalExit } from './desktop-final-exit.js';
import { createDesktopHomeCommandPolicy } from './home-host-policy.js';
import { installDesktopPermissionPolicy } from './desktop-permission-policy.js';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  protocol,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import {
  NIMI_ELECTRON_SHELL_FILE_PROTOCOL_REGISTRATION,
  NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION,
  NimiElectronShellHostError,
  createElectronRuntimeBridgeCommandNames,
  createElectronShellFileProtocolHost,
  createNimiElectronDesktopControlHost,
  createNimiElectronDeveloperModeStatusProbe,
  createNimiElectronRuntimeLifecycleHost,
  createNimiElectronAppChromeHost,
  type NimiElectronAppChromeHost,
  registerNimiElectronRuntimeBridge,
  type NimiElectronShellFileProtocolHost,
  type RegisteredNimiElectronRuntimeBridge,
} from '@nimiplatform/kit/shell/electron/main';
import { buildAvatarHostHandoffRequest } from '@nimiplatform/kit/features/avatar/headless';
import {
  readOrCreateDesktopConnectorAuthHostId,
  startDesktopConnectorAuthCallback,
} from './connector-auth-callback-host.js';
import {
  createDesktopElectronLocalDevelopmentHost,
  type DesktopElectronLocalDevelopmentHost,
} from './local-development-host.js';
import { importPickedModelFile } from './model-file-import.js';
import { createDesktopElectronProductControlHost } from './product-control-host.js';
import { createDesktopMacOSRuntimeServiceHost } from './macos-runtime-service.js';
import {
  NIMI_RUNTIME_STORED_DATA_UNSUPPORTED,
  observeDesktopRuntimeMaintenance,
  readDesktopRuntimeMaintenance,
  readStartupHomeProfileScope,
  startWindowsHomeRuntime,
  type WindowsHomeRuntimeStart,
} from './runtime-maintenance.js';
import { createDesktopInstalledAppHost, type DesktopInstalledAppHost } from './installed-app-host.js';
import { storefrontDirectoryCommands } from './storefront-directory-host.js';
import { requireDesktopSourceRuntime } from './source-runtime-bootstrap.js';
import {
  createDesktopElectronOpenIntentHost,
  type DesktopElectronOpenIntentHost,
} from './desktop-open-intent-host.js';
import { requestRunningZhiyuResourcePackPlacement } from './zhiyu-resource-pack-placement.js';
import { createDesktopAppActivitySourceLaunch } from './app-activity-source-launch-host.js';
import {
  assertMacOSElectronSecurity,
  resolveElectronRuntimeDeploymentProfile,
} from './macos-electron-security.js';
import {
  createDesktopElectronBundledAvatarHost,
  resolveDesktopAvatarFormalLaunchBinding,
  resolveDesktopAvatarFormalPresentation,
  type DesktopElectronBundledAvatarHost,
} from './bundled-avatar-host.js';
import { createDesktopElectronSystemResourcesHost } from './system-resources-host.js';
import { createDesktopElectronSupportLogsHost } from './support-logs-host.js';
import { createDesktopElectronDataCleanupHost } from './data-cleanup-host.js';
import {
  createDesktopDataRootOperationGate,
  type DesktopDataRootOperationGate,
} from './data-root-operation-gate.js';
import {
  captureDesktopTemporaryEnvironment,
  prepareDesktopHomeHostProfile,
  prepareDesktopHomeRootProfile,
  shouldRetryDesktopHomeProfile,
  releaseDesktopHomeBootstrapSlot,
  type DesktopHomeHostProfile,
  type DesktopTemporaryEnvironment,
} from './home-host-profile.js';
import { createDesktopHostLocaleStore, type DesktopHostLocaleStore } from './host-locale-store.js';
import { createDesktopElectronHttpHost } from './http-request-host.js';
import {
  createDesktopElectronConnectorAuthAcquisitionHost,
  createDesktopManagedConnectorCredentialRuntime,
  type DesktopElectronConnectorAuthAcquisitionHost,
} from './connector-auth-acquisition-host.js';
import { createDesktopElectronRendererLogHost } from './renderer-log-host.js';
import { createDesktopSystemEntryHost, type DesktopSystemEntryHost } from './system-entry-host.js';
import { createSystemEntryAdmission, type SystemEntryFocusAuthorization } from './system-entry-admission.js';
import { createSystemEntryActionRelay } from './system-entry-action-relay.js';
import { createDesktopQuitCoordinator } from './system-entry-quit-coordinator.js';
import {
  createDesktopAppOriginProtocol,
  desktopRendererOrigin,
  NIMI_DESKTOP_APP_PROTOCOL_PRIVILEGES,
  NIMI_DESKTOP_APP_PROTOCOL_SCHEME,
} from './app-origin-protocol.js';
import {
  createDesktopBootstrapError,
  desktopBootstrapFailureCode,
  desktopBootstrapFailureMessage,
  resolveDesktopBootstrapFailurePresentation,
} from './desktop-bootstrap-failure.js';
import { createDesktopMainWindowController } from './desktop-main-window.js';
import { createDesktopProductUpdateWiring } from './desktop-product-update-wiring.js';
import { createDesktopShutdownController } from './desktop-quit-shutdown.js';
import { createDesktopSystemEntryBridge } from './desktop-system-entry-bridge.js';

const APP_ID = 'nimi.desktop';
const ELECTRON_RUNTIME_EVENT_CHANNEL_PREFIX = 'nimi:runtime:event:';
const LOCAL_DEVELOPMENT_WEB_APPROVALS_CHANGED_EVENT = 'local-development.web-approvals.changed';
declare const __NIMI_ELECTRON_DEVELOPMENT_BUILD__: boolean;
const ELECTRON_DEVELOPMENT_BUILD = typeof __NIMI_ELECTRON_DEVELOPMENT_BUILD__ !== 'undefined'
  && __NIMI_ELECTRON_DEVELOPMENT_BUILD__;
const SOURCE_PER_USER_RUNTIME_D2 = ELECTRON_DEVELOPMENT_BUILD
  && (
    (process.platform === 'darwin' && process.env.NIMI_MACOS_SOURCE_LOCAL_DEVELOPMENT === '1')
    || (process.platform === 'win32' && process.env.NIMI_WINDOWS_SOURCE_LOCAL_DEVELOPMENT === '1')
  );

const currentFilePath = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFilePath);
const appRoot = path.resolve(currentDir, '..');
const preloadPath = path.join(currentDir, 'preload.cjs');
const systemEntryPreloadPath = path.join(currentDir, 'system-entry-preload.cjs');
const rendererDistIndex = path.join(appRoot, 'dist', 'index.html');
const rendererDistAvatarIndex = path.join(appRoot, 'avatar', 'dist', 'index.html');
const appOriginProtocol = createDesktopAppOriginProtocol({
  protocol,
  roots: {
    desktop: path.dirname(rendererDistIndex),
    avatar: path.dirname(rendererDistAvatarIndex),
  },
});
const rendererUrl = ELECTRON_DEVELOPMENT_BUILD
  ? normalizeText(process.env.NIMI_DESKTOP_ELECTRON_RENDERER_URL)
  : '';
const bundledAvatarRendererUrl = ELECTRON_DEVELOPMENT_BUILD
  ? normalizeText(process.env.NIMI_DESKTOP_ELECTRON_BUNDLED_AVATAR_RENDERER_URL) || 'http://127.0.0.1:1427'
  : appOriginProtocol.rendererUrl('avatar');
const AVATAR_ONLY_DEVELOPMENT_MODE = ELECTRON_DEVELOPMENT_BUILD
  && normalizeText(process.env.NIMI_DESKTOP_ELECTRON_AVATAR_ONLY) === '1';
// Nimi Desktop has no public Runtime TCP endpoint. Kit uses this non-endpoint
// label only in lifecycle/error projections; every admitted unary is carried
// by the native protected Desktop control session.
const PROTECTED_DESKTOP_RUNTIME_TRANSPORT_REF = 'protected-desktop-control';

// Standard shell local-asset protocol host. Serves only files explicitly
// registered readable (kit host also allows configured `roots`; desktop keeps
// the historical registered-only serving gate by passing no roots). The
// path-allow gate for which absolute paths may be resolved stays on the
// standard shell host via `localAssetRoots`.
//
// Privileged scheme registration is centralized below because Electron reads
// these declarations during app bootstrap.
const localAssetProtocolHost: NimiElectronShellFileProtocolHost = createElectronShellFileProtocolHost({
  protocol: {
    registerSchemesAsPrivileged: () => {
      throw new Error('Desktop registers Electron privileged schemes once during app bootstrap.');
    },
    handle: (scheme, handler) =>
      protocol.handle(scheme, async (request) => (await handler(request)) as Response),
  },
});
const systemEntryDeniedWebContents = new Set<number>();
const systemNotices = new Set<Notification>();
let localDevelopmentHost: DesktopElectronLocalDevelopmentHost | undefined;
let installedAppHost: DesktopInstalledAppHost | undefined;
let desktopOpenIntentHost: DesktopElectronOpenIntentHost | undefined;
let bundledAvatarHost: DesktopElectronBundledAvatarHost | undefined;
let bundledZhiyuHost: ReturnType<typeof createDesktopBundledZhiyuHost> | undefined;
let systemEntryHost: DesktopSystemEntryHost | undefined;
let systemEntryAdmission: ReturnType<typeof createSystemEntryAdmission> | undefined;
let systemEntryActionRelay: ReturnType<typeof createSystemEntryActionRelay> | undefined;
let systemEntryAccountUnsubscribe: (() => void) | undefined;
let systemEntryLocale: 'en' | 'zh' = 'en';
let desktopHostLocaleStore: DesktopHostLocaleStore | undefined;
let connectorAuthAcquisitionHost: DesktopElectronConnectorAuthAcquisitionHost | undefined;
let registeredRuntimeBridge: RegisteredNimiElectronRuntimeBridge | undefined;
const desktopFinalExit = createDesktopFinalExit({
  takeRuntimeBridge: () => {
    const bridge = registeredRuntimeBridge;
    registeredRuntimeBridge = undefined;
    return bridge;
  },
  reportDiagnostic: (reason) => writeDesktopStderr(`[desktop-shutdown] runtime-bridge:${reason}\n`),
  exit: (code) => app.exit(code),
});
// Install before startup can exit. Home remains an IPC consumer until all
// windows close; synchronous app.exit paths use the same finalizer directly.
app.on('will-quit', desktopFinalExit.finish);
let homeChromeHost: NimiElectronAppChromeHost | undefined;
let stopProductRuntime: (() => Promise<void>) | undefined;
type DesktopRuntimeStatus = { readonly running: boolean; readonly managed: boolean; readonly launchMode: string; readonly version?: string; readonly lastError?: string };
const runtimeLifecycleProfile = SOURCE_PER_USER_RUNTIME_D2 ? 'source' : 'fixed';
const runtimeCommandNames = createElectronRuntimeBridgeCommandNames();
let earlyWindowsRuntime: Promise<WindowsHomeRuntimeStart> | undefined;
let fixedRuntimeHost: ReturnType<typeof createNimiElectronRuntimeLifecycleHost> | undefined;
const DESKTOP_FORMAL_RESOURCE_SHUTDOWN_TIMEOUT_MS = 5_000;
// Home's own Host technical profile (P-MIG-006d / P-COLD-017a).
const HOME_PROFILE_RELAUNCH_ARGUMENT = '--nimi-home-profile-relaunch';
const HOME_PROFILE_RELAUNCH_EXIT_CODE = 75;
const HOME_PROFILE_SCOPE_READ_TIMEOUT_MS = 12_000;
// This D2 launcher outcome may only select the restricted bootstrap profile.
const sourceRootRepair = SOURCE_PER_USER_RUNTIME_D2 && process.platform === 'win32'
  ? process.env.NIMI_WINDOWS_SOURCE_DATA_ROOT_REPAIR : undefined;
const HOME_PROFILE_RELAUNCHED = process.argv.includes(HOME_PROFILE_RELAUNCH_ARGUMENT);
const HOME_PROFILE_REPAIR_COMMANDS: ReadonlySet<string> = new Set([
  'product_control_record_select_data_root',
  'product_control_root_activation_initialize',
  'product_control_record_admit_ready_for_use',
  'product_control_check_sync_start',
]);
let homeHostProfile: DesktopHomeHostProfile | undefined;
let homeTemporaryEnvironment: DesktopTemporaryEnvironment | undefined;
let homeRelaunchRequested = false;
let homeProfileWorkBlocked = false;
let homeDataRootOperationGate: DesktopDataRootOperationGate | undefined;
let homeProfileCheckAt = 0;
// While Runtime serves only its maintenance surface, Home runs no root-bound
// work; a committed maintenance replacement relaunches Home into the new root.
let runtimeMaintenance = false;
let runtimeStartupFailure: string | null = null;
let maintenanceRelaunchRequested = false;
// Until startup finished constructing its hosts, a requested relaunch waits
// for startup's own checkpoint so shutdown sees every host it must dispose.
let desktopStartupSettled = false;

const executionNotices = createDesktopExecutionNoticesHost({
  onChanged: () => mainWindowController.sendRuntimeEvent('home://execution-notices-changed', null),
  supported: () => Notification.isSupported(),
  readAdmission: async () => systemEntryAdmission?.read() ?? { generation: 'unavailable', state: 'unknown' },
  notify: (title, body, outcome) => {
    const notification = new Notification({ title, body });
    systemNotices.add(notification);
    notification.once('show', () => outcome('shown'));
    notification.once('failed', () => { outcome('failed'); systemNotices.delete(notification); });
    notification.once('close', () => systemNotices.delete(notification));
    notification.on('click', () => mainWindowController.focusDesktopMainWindow());
    notification.show();
  },
});

const desktopShutdown = createDesktopShutdownController({
  app,
  dialog,
  platform: process.platform,
  argv: process.argv,
  sourcePerUserRuntimeD2: SOURCE_PER_USER_RUNTIME_D2,
  avatarOnlyDevelopmentMode: AVATAR_ONLY_DEVELOPMENT_MODE,
  homeProfileRelaunchArgument: HOME_PROFILE_RELAUNCH_ARGUMENT,
  homeProfileRelaunchExitCode: HOME_PROFILE_RELAUNCH_EXIT_CODE,
  formalResourceShutdownTimeoutMs: DESKTOP_FORMAL_RESOURCE_SHUTDOWN_TIMEOUT_MS,
  desktopFinalExit,
  releaseDesktopHomeBootstrapSlot,
  writeDesktopStderr,
  hosts: {
    getLocalDevelopmentHost: () => localDevelopmentHost,
    clearLocalDevelopmentHost: (expected) => { if (localDevelopmentHost === expected) localDevelopmentHost = undefined; },
    getInstalledAppHost: () => installedAppHost,
    clearInstalledAppHost: (expected) => { if (installedAppHost === expected) installedAppHost = undefined; },
    getDesktopOpenIntentHost: () => desktopOpenIntentHost,
    clearDesktopOpenIntentHost: (expected) => { if (desktopOpenIntentHost === expected) desktopOpenIntentHost = undefined; },
    getBundledAvatarHost: () => bundledAvatarHost,
    clearBundledAvatarHost: (expected) => { if (bundledAvatarHost === expected) bundledAvatarHost = undefined; },
    getBundledZhiyuHost: () => bundledZhiyuHost,
    getSystemEntryHost: () => systemEntryHost,
    clearSystemEntryHost: (expected) => { if (systemEntryHost === expected) systemEntryHost = undefined; },
    getConnectorAuthAcquisitionHost: () => connectorAuthAcquisitionHost,
    clearConnectorAuthAcquisitionHost: (expected) => { if (connectorAuthAcquisitionHost === expected) connectorAuthAcquisitionHost = undefined; },
    getRegisteredRuntimeBridge: () => registeredRuntimeBridge,
    getProductUpdateHost: () => productUpdate.getHost(),
    getStopProductRuntime: () => stopProductRuntime,
    cleanupSystemEntryObservation: () => {
      systemEntryAccountUnsubscribe?.();
      systemEntryAccountUnsubscribe = undefined;
      systemEntryAdmission?.invalidate();
      systemEntryActionRelay?.invalidate();
      systemEntryBridge.setRendererReady(false);
      systemEntryBridge.detachPowerMonitor();
    },
  },
  getMainWindow: () => mainWindowController.getMainWindow(),
  focusDesktopMainWindow: () => mainWindowController.focusDesktopMainWindow(),
  getLocale: () => systemEntryLocale,
  getHomeHostProfile: () => homeHostProfile,
  getHomeTemporaryEnvironment: () => homeTemporaryEnvironment,
  isDesktopStartupSettled: () => desktopStartupSettled,
  normalHomeWorkAllowed,
  canSafelyReopenUpdate: () => productUpdate.canSafelyReopen(),
  getHomeRelaunchRequested: () => homeRelaunchRequested,
  setHomeRelaunchRequested: (requested) => { homeRelaunchRequested = requested; },
  getMaintenanceRelaunchRequested: () => maintenanceRelaunchRequested,
  setMaintenanceRelaunchRequested: (requested) => { maintenanceRelaunchRequested = requested; },
  getQuitCoordinator: () => desktopQuitCoordinator,
});

const desktopQuitCoordinator = createDesktopQuitCoordinator({
  readImpact: async () => {
    const view = await systemEntryHost?.snapshot();
    const work = view?.observation === 'current' && view.admission.state === 'ready' ? view.projection?.work : undefined;
    return {
      installed: installedAppHost?.quitImpact() ?? [],
      development: localDevelopmentHost?.quitImpact() ?? [],
      avatar: bundledAvatarHost?.quitImpact() ?? { active: 0, pending: false },
      observedWorkCount: work?.total ?? null,
      workComplete: work?.status === 'available' && work.total !== null,
    };
  },
  confirm: desktopShutdown.confirmDesktopUserQuit,
  shutdown: desktopShutdown.prepareDesktopQuit,
  finishQuit: async () => {
    desktopShutdown.setQuitCleanupComplete(true);
    await desktopShutdown.finishDesktopHomeProfileBeforeExit();
  },
  recoverAfterFailedQuit: desktopShutdown.recoverDesktopAfterFailedQuit,
  phaseChanged: (phase) => {
    systemEntryHost?.setQuitPhase(phase);
    if (phase === 'stopping' || phase === 'system-ending') systemEntryAdmission?.invalidate();
  },
});

const mainWindowController = createDesktopMainWindowController({
  appId: APP_ID,
  appRoot,
  preloadPath,
  rendererUrl,
  desktopOriginUrl: () => appOriginProtocol.rendererUrl('desktop'),
  runtimeEventChannelPrefix: ELECTRON_RUNTIME_EVENT_CHANNEL_PREFIX,
  electronDevelopmentBuild: ELECTRON_DEVELOPMENT_BUILD,
  avatarOnlyDevelopmentMode: AVATAR_ONLY_DEVELOPMENT_MODE,
  isDesktopStartupSettled: () => desktopStartupSettled,
  isQuitCleanupComplete: () => desktopShutdown.isQuitCleanupComplete(),
  isSystemSessionEnding: () => desktopShutdown.isSystemSessionEnding(),
  isLaunchBlocked: () => desktopQuitCoordinator.isLaunchBlocked(),
  requestUserQuit: () => desktopQuitCoordinator.requestUserQuit(),
  getHomeChromeHost: () => homeChromeHost,
  getSystemEntryHost: () => systemEntryHost,
  getSystemEntryAdmission: () => systemEntryAdmission,
  getLocale: () => systemEntryLocale,
  disableExecutionNotifications: () => executionNotices.disableNotifications(),
  setSystemEntryRendererReady: (ready) => systemEntryBridge.setRendererReady(ready),
  publishDesktopHomeVisibility: () => systemEntryBridge.publishHomeVisibility(),
  handleDesktopSystemSessionEnd: () => desktopShutdown.handleDesktopSystemSessionEnd(),
});

const systemEntryBridge = createDesktopSystemEntryBridge({
  app,
  Notification,
  powerMonitor,
  runtimeEventChannelPrefix: ELECTRON_RUNTIME_EVENT_CHANNEL_PREFIX,
  authorizeRendererSender: mainWindowController.authorizeDesktopRendererSender,
  getMainWindow: mainWindowController.getMainWindow,
  isMainRendererUnavailable: mainWindowController.isRendererUnavailable,
  focusDesktopMainWindow: mainWindowController.focusDesktopMainWindow,
  getSystemEntryHost: () => systemEntryHost,
  getSystemEntryAdmission: () => systemEntryAdmission,
  getSystemEntryActionRelay: () => systemEntryActionRelay,
  getInstalledAppHost: () => installedAppHost,
  getLocalDevelopmentHost: () => localDevelopmentHost,
  getBundledZhiyuHost: () => bundledZhiyuHost,
  getLocale: () => systemEntryLocale,
  onLocalePublished: async (nextLocale) => {
    systemEntryLocale = nextLocale;
    await desktopHostLocaleStore?.sync(nextLocale);
  },
  onSystemSessionEnd: desktopShutdown.handleDesktopSystemSessionEnd,
});

const productUpdate = createDesktopProductUpdateWiring({
  onStatusChanged: () => mainWindowController.sendRuntimeEvent('home://product-update-changed', null),
  app,
  electronDevelopmentBuild: ELECTRON_DEVELOPMENT_BUILD,
  packageVersion: desktopPackage.version,
  authorizeRendererSender: mainWindowController.authorizeDesktopRendererSender,
  normalHomeWorkAllowed,
  blockHomeProfileWork: () => { homeProfileWorkBlocked = true; },
  invalidateSystemEntryAdmission: () => systemEntryAdmission?.invalidate(),
  shutdownBeforeQuit: desktopShutdown.shutdownBeforeQuit,
  prepareCurrentVersionReopenQuit: async () => {
    await desktopShutdown.shutdownBeforeQuit();
    maintenanceRelaunchRequested = true;
    desktopShutdown.setQuitCleanupComplete(true);
    await desktopShutdown.finishDesktopHomeProfileBeforeExit();
  },
  finalizeUpdateQuit: () => {
    desktopShutdown.setQuitCleanupComplete(true);
    app.quit();
  },
  getRuntimeStartupFailure: () => runtimeStartupFailure,
  clearRuntimeStartupFailure: () => { runtimeStartupFailure = null; },
  requestDesktopMaintenanceRelaunch,
});

app.setName('Nimi');
if (process.platform === 'win32') {
  // Explorer resolves matching installed shortcuts before the window icon.
  // Keep the workspace Electron carrier separate from installed Home.
  app.setAppUserModelId(ELECTRON_DEVELOPMENT_BUILD ? `${APP_ID}.dev` : APP_ID);
}
if (SOURCE_PER_USER_RUNTIME_D2) {
  const quitFromOwner = () => {
    if (desktopShutdown.isOwnerQuitRequested()) return;
    desktopShutdown.setOwnerQuitRequested(true);
    app.quit();
  };
  if (process.platform === 'darwin' && process.connected) process.once('disconnect', quitFromOwner);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, quitFromOwner);
  }
}
configureDesktopElectronChromiumRuntime();

const unregisterProductionService = process.platform === 'darwin' && app.isPackaged
  && !ELECTRON_DEVELOPMENT_BUILD
  && process.argv.includes('--unregister-runtime-service');
// The single-instance lock keeps its fixed location: it is requested before
// the profile preflight moves userData, so modes and roots never split Home.
const ownsDesktopInstanceLock = unregisterProductionService || app.requestSingleInstanceLock();
if (!ownsDesktopInstanceLock) {
  app.quit();
} else if (!await configureDesktopHomeHostProfile()) {
  desktopFinalExit.exit(1);
} else if (sourceRootRepair) {
  void showSourceDataRootRepair(sourceRootRepair, code => desktopFinalExit.exit(code)).catch(() => {
    writeDesktopStderr('[desktop-bootstrap] source-data-root-recovery-window-failed\n');
    desktopFinalExit.exit(1);
  });
} else {
  app.on('second-instance', () => {
    void mainWindowController.focusDesktopMainWindow();
  });

  protocol.registerSchemesAsPrivileged([
    NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION,
    {
      scheme: NIMI_ELECTRON_SHELL_FILE_PROTOCOL_REGISTRATION.scheme,
      privileges: { ...NIMI_ELECTRON_SHELL_FILE_PROTOCOL_REGISTRATION.privileges },
    },
    {
      scheme: NIMI_DESKTOP_APP_PROTOCOL_SCHEME,
      privileges: { ...NIMI_DESKTOP_APP_PROTOCOL_PRIVILEGES },
    },
  ]);

  void bootstrapDesktopElectronHost();
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-cold-017a
// Bounded pre-ready preflight: only this runs before `app.whenReady()`; the
// bootstrap below awaits readiness, so awaiting it here would self-wait.
async function configureDesktopHomeHostProfile(): Promise<boolean> {
  const temporaryEnvironment = captureDesktopTemporaryEnvironment();
  if (process.platform === 'win32' && runtimeLifecycleProfile === 'fixed' && !unregisterProductionService) {
    const updates = productUpdate.ensureEarlyWindowsAdapter();
    const host = createNimiElectronRuntimeLifecycleHost(PROTECTED_DESKTOP_RUNTIME_TRANSPORT_REF, 'fixed');
    fixedRuntimeHost = host;
    earlyWindowsRuntime = startWindowsHomeRuntime(
      () => updates.hasPending(),
      () => host.invoke(runtimeCommandNames.start, runtimeCommandNames) as Promise<DesktopRuntimeStatus>,
    );
  }
  try {
    const profile = await prepareDesktopHomeHostProfile({
      readScopeRoot: () => {
        if (sourceRootRepair) throw new Error('source-runtime-data-root-repair-required');
        return readStartupHomeProfileScope(earlyWindowsRuntime,
          () => createDesktopElectronProductControlHost().resolveHostProfileScope(), HOME_PROFILE_SCOPE_READ_TIMEOUT_MS);
      },
      singleInstanceScope: app.getPath('userData'),
      temporaryEnvironment,
      reportCleanupFailure: (error) => {
        writeDesktopStderr(`[desktop-home-profile] bootstrap-slot-cleanup:${desktopBootstrapFailureCode(error)}\n`);
      },
    });
    app.setPath('userData', profile.userData);
    app.setPath('sessionData', profile.sessionData);
    app.setPath('temp', profile.temp);
    temporaryEnvironment.apply(profile.temp);
    homeHostProfile = profile;
    homeTemporaryEnvironment = temporaryEnvironment;
    if (profile.mode === 'bootstrap') {
      writeDesktopStderr(`[desktop-home-profile] bootstrap:${profile.bootstrapReason ?? 'unavailable'}\n`);
    }
    return true;
  } catch (error) {
    const failureCode = desktopBootstrapFailureCode(error);
    const failureMessage = desktopBootstrapFailureMessage(error);
    writeDesktopStderr(`[desktop-home-profile] ${failureCode}: ${failureMessage}\n`);
    if (AVATAR_ONLY_DEVELOPMENT_MODE) {
      writeDesktopStderr(`[desktop-home-profile] ${JSON.stringify({
        status: 'failed',
        mode: 'avatar-only',
        failureCode,
        message: failureMessage,
      })}\n`);
    } else {
      dialog.showErrorBox(
        'Nimi could not prepare its startup profile',
        `Nimi could not prepare its temporary setup profile (${failureCode}). Close other Nimi windows or free the temporary folder, then open Nimi again.`,
      );
    }
    return false;
  }
}

function requestDesktopMaintenanceRelaunch(): void {
  if (maintenanceRelaunchRequested) return;
  maintenanceRelaunchRequested = true;
  // Let the renderer receive the reply that started this before Home quits.
  setTimeout(() => app.quit(), 250);
}

// Bootstrap serves setup and repair only: App launches are refused until Home
// relaunches into the selected root's profile.
function normalHomeWorkAllowed(): boolean {
  return homeHostProfile?.mode === 'root' && !homeProfileWorkBlocked && !homeRelaunchRequested
    && !homeDataRootOperationGate?.isClosed();
}

function desktopAppLaunchGate(gate: DesktopDataRootOperationGate): DesktopDataRootOperationGate {
  const requireNormalHomeWork = <T>(operation: () => Promise<T>) => async (): Promise<T> => {
    if (desktopQuitCoordinator.isLaunchBlocked() || desktopShutdown.isOwnerQuitRequested()
      || desktopShutdown.hasQuitCleanup() || desktopShutdown.isSystemSessionEnding()) {
      throw new Error('desktop-home-quit-in-progress');
    }
    if (!normalHomeWorkAllowed()) throw new Error('desktop-home-profile-repair-required');
    return operation();
  };
  return Object.freeze({
    ...gate,
    runExclusive<T>(operation: () => Promise<T>): Promise<T> {
      return gate.runExclusive(requireNormalHomeWork(operation));
    },
    runShared<T>(operation: () => Promise<T>): Promise<T> {
      return gate.runShared(requireNormalHomeWork(operation));
    },
  });
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-mig-007h
// Home adopts a different profile only by relaunching: from bootstrap once the
// selected root is usable and GUI-writable, or after a committed root switch.
async function checkDesktopHomeProfileScope(
  resolveScope: () => Promise<string>,
  trigger: 'startup' | 'activation' | 'command' | 'user-action',
): Promise<boolean> {
  const current = homeHostProfile;
  if (!current || homeRelaunchRequested) return false;
  // Bound automatic retries, not an explicit user repair attempt. A marker
  // from the previous process must never permanently strand setup/repair.
  if (!shouldRetryDesktopHomeProfile({
    mode: current.mode, alreadyRelaunched: HOME_PROFILE_RELAUNCHED,
    startupSettled: desktopStartupSettled, trigger,
  })) return false;
  const now = Date.now();
  if (trigger === 'command' && now - homeProfileCheckAt < 2_000) return false;
  homeProfileCheckAt = now;
  let scope: string;
  try {
    scope = await resolveScope();
  } catch {
    return false;
  }
  if (current.mode === 'root' && scope === current.scopeRoot) return true;
  try {
    await prepareDesktopHomeRootProfile(scope);
  } catch {
    return false;
  }
  writeDesktopStderr(`[desktop-home-profile] relaunch:${trigger}\n`);
  homeProfileWorkBlocked = true;
  homeRelaunchRequested = true;
  if (desktopStartupSettled) app.quit();
  return false;
}

async function bootstrapDesktopElectronHost(): Promise<void> {
  try {
    await app.whenReady();
    desktopHostLocaleStore = createDesktopHostLocaleStore({
      homeDirectory: app.getPath('home'),
      reportError: (operation, error) => {
        writeDesktopStderr(`[desktop-host-locale] ${operation}:${desktopBootstrapFailureCode(error)}\n`);
      },
    });
    systemEntryLocale = await desktopHostLocaleStore.initialize(app.getLocale());
    if (process.platform === 'darwin' && !app.isPackaged) {
      app.dock?.setIcon(path.join(appRoot, 'assets', 'macos-icon.png'));
    }
    await productUpdate.initializeHost();
    if (SOURCE_PER_USER_RUNTIME_D2) {
      runtimeMaintenance = await requireDesktopSourceRuntime(createNimiElectronDeveloperModeStatusProbe())
        === 'maintenance';
    }
    localAssetProtocolHost.registerProtocolHandler();
    appOriginProtocol.register();
    installDesktopPermissionPolicy(session.defaultSession, new Set([
      ...mainWindowController.allowedRendererOrigins(),
      desktopRendererOrigin(bundledAvatarRendererUrl),
    ]), systemEntryDeniedWebContents);
    const dataRootOperationGate = createDesktopDataRootOperationGate();
    homeDataRootOperationGate = dataRootOperationGate;
    const appLaunchGate = desktopAppLaunchGate(dataRootOperationGate);
    const authorizeSystemEntryFocus: SystemEntryFocusAuthorization = async (generation, requestId, source) => {
      if (!systemEntryAdmission || !systemEntryActionRelay) throw new Error('system-entry-admission-required');
      const claim = systemEntryActionRelay.prepareFocus(requestId, generation, source);
      const assertCurrent = await systemEntryAdmission.authorizeFocus(generation);
      return () => { assertCurrent(); claim(); };
    };
    const developerModeStatusProbe = createNimiElectronDeveloperModeStatusProbe();
    localDevelopmentHost = await createDesktopElectronLocalDevelopmentHost({
      homeDirectory: app.getPath('home'),
      authorizeSystemEntryFocus,
      operationGate: appLaunchGate,
      onExecutorChanged: executionNotices.observe,
      onRegistrationsChanged: () => mainWindowController.sendRuntimeEvent(LOCAL_DEVELOPMENT_REGISTRATIONS_CHANGED_EVENT, null),
      localAssetProtocolHost,
      webHost: {
        readDeveloperModeStatus: () => developerModeStatusProbe.probe(),
        readAccountSessionStatus: async () => {
          const read = registeredRuntimeBridge?.readDesktopAccountSessionStatus;
          return read ? read() : null;
        },
        focusHomeWindow: mainWindowController.focusDesktopMainWindow,
        onPendingWebApprovalsChanged: () => {
          mainWindowController.sendRuntimeEvent(LOCAL_DEVELOPMENT_WEB_APPROVALS_CHANGED_EVENT, null);
        },
      },
    });
    installedAppHost = createDesktopInstalledAppHost(undefined, appLaunchGate, executionNotices.observe, authorizeSystemEntryFocus);
    const runtimeDeploymentProfile = resolveElectronRuntimeDeploymentProfile({
      electronDevelopmentBuild: ELECTRON_DEVELOPMENT_BUILD,
    });
    const fixedRuntimeLifecycleHost = fixedRuntimeHost ?? createNimiElectronRuntimeLifecycleHost(
      PROTECTED_DESKTOP_RUNTIME_TRANSPORT_REF,
      runtimeLifecycleProfile,
    );
    const macOSProductionService = process.platform === 'darwin' && runtimeDeploymentProfile === 'production'
      ? createDesktopMacOSRuntimeServiceHost(fixedRuntimeLifecycleHost, {
          runtimeEndpoint: PROTECTED_DESKTOP_RUNTIME_TRANSPORT_REF,
          socketExists: () => existsSync('/private/var/run/nimi/runtime-desktop.sock'),
          registration: async (operation) => {
            const native = createRequire(import.meta.url)(path.join(
              process.resourcesPath, 'nimi-native', 'protected-local', 'index.cjs',
            )) as { macosRuntimeServiceRegistration(operation: string): Promise<{
              status: string; reasonCode?: string; value?: { registrationStatus?: number };
            }> };
            const result = await native.macosRuntimeServiceRegistration(operation);
            if (result.status !== 'ok' || ![0, 1, 2, 3].includes(result.value?.registrationStatus ?? -1)) {
              throw new Error(result.reasonCode || 'runtime-service-unavailable');
            }
            return result.value!.registrationStatus!;
          },
          showApproval: async () => (await dialog.showMessageBox({
            type: 'info',
            title: systemEntryLocale === 'zh' ? '批准 Nimi 本地 AI 服务' : 'Approve Nimi Runtime',
            message: systemEntryLocale === 'zh' ? 'Nimi 本地 AI 服务需要批准才能在后台运行。' : 'Nimi Runtime needs approval to run in the background.',
            detail: systemEntryLocale === 'zh' ? '请在“系统设置 → 登录项与扩展”中允许 Nimi 在后台运行。等待批准期间 Nimi 会先关闭，允许后重新打开 Nimi 即可。只需 Mac 管理员批准一次，日常使用无需管理员权限。这不会让 Nimi 在登录时自动打开：本地 AI 服务会随 Nimi Home 一同运行（即使窗口已隐藏），并在你选择“退出 Nimi”时停止。' : 'Allow Nimi in System Settings → Login Items & Extensions. Nimi will close while waiting for approval—once allowed, open Nimi again. A Mac administrator only needs to approve this once, and daily use requires no administrator privileges. This does not set Nimi to launch at login: the local AI service runs alongside Nimi Home (even when its window is hidden) and stops when you choose Quit Nimi.',
            buttons: systemEntryLocale === 'zh' ? ['打开系统设置', '稍后'] : ['Open System Settings', 'Later'],
            defaultId: 0,
            cancelId: 1,
          })).response === 0,
        })
      : undefined;
    if (macOSProductionService && unregisterProductionService) {
      await macOSProductionService.unregister();
      desktopFinalExit.exit(0);
      return;
    }
    if (macOSProductionService) {
      try {
        const prepared = await macOSProductionService.prepare(runtimeCommandNames);
        if (prepared === 'approval-pending') {
          if (await productUpdate.hasPending()) {
            runtimeStartupFailure = 'runtime-service-approval-required';
            homeProfileWorkBlocked = true;
          } else { app.quit(); return; }
        }
        runtimeMaintenance = prepared === 'maintenance';
      } catch (error) {
        // Home's bootstrap profile and repair UI remain usable. This failure
        // says nothing about stored-data compatibility or ordinary readiness.
        runtimeStartupFailure = desktopBootstrapFailureCode(error);
        homeProfileWorkBlocked = true;
        writeDesktopStderr(`[desktop-bootstrap] runtime-start-failed:${runtimeStartupFailure}\n`);
      }
    }
    const runtimeLifecycleHost = observeDesktopRuntimeMaintenance(
      macOSProductionService ?? fixedRuntimeLifecycleHost,
      () => {
        runtimeMaintenance = true;
        dataRootOperationGate.close(NIMI_RUNTIME_STORED_DATA_UNSUPPORTED);
      },
    );
    if (!SOURCE_PER_USER_RUNTIME_D2) stopProductRuntime = () => runtimeLifecycleHost.stop();
    const machineControl = createNimiElectronDesktopControlHost();
    productUpdate.bindRuntime({ runtimeLifecycleHost, runtimeCommandNames, machineControl });
    await productUpdate.reconcileIfPending();
    const invokeRuntimeLifecycle = async (
      command: string,
    ): Promise<DesktopRuntimeStatus> => (
      await runtimeLifecycleHost.invoke(command, runtimeCommandNames)
    ) as DesktopRuntimeStatus;
    if (!SOURCE_PER_USER_RUNTIME_D2 && !macOSProductionService) {
      const early = await earlyWindowsRuntime;
      if (!early || early.kind === 'deferred') {
        // A pending update retains its existing activation-before-start order.
        runtimeMaintenance = await readDesktopRuntimeMaintenance(() => invokeRuntimeLifecycle(runtimeCommandNames.start));
      } else if (early.kind === 'failed') {
        runtimeStartupFailure = desktopBootstrapFailureCode(early.error);
        homeProfileWorkBlocked = true;
        writeDesktopStderr(`[desktop-bootstrap] runtime-start-failed:${runtimeStartupFailure}\n`);
      } else {
        runtimeMaintenance = early.kind === 'maintenance';
      }
    }
    const productControlHost = createDesktopElectronProductControlHost({
      operationGate: dataRootOperationGate,
      runtimeLifecycleProfile,
      restartRuntime: () => invokeRuntimeLifecycle(runtimeCommandNames.restart),
      quiesceHostDataRoot: async () => {
        systemEntryAdmission?.invalidate();
        await localDevelopmentHost?.quiesceDataRoot();
        await installedAppHost?.shutdown();
        await bundledZhiyuHost?.close();
        await bundledAvatarHost?.quiesceDataRoot();
        await registeredRuntimeBridge?.quiesceFormalAppResources?.();
        await localAssetProtocolHost.quiesceDataRootReadableGrants();
      },
      abortHostDataRoot: () => {
        installedAppHost?.resume();
        localAssetProtocolHost.resumeDataRootReadableGrants();
        bundledAvatarHost?.resumeDataRoot();
      },
      commitHostDataRoot: () => localAssetProtocolHost.retireDataRootReadableGrants(),
      activateHostDataRoot: async () => {
        homeProfileWorkBlocked = true;
        const active = await checkDesktopHomeProfileScope(
          () => productControlHost.resolveHostProfileScope(), 'activation',
        );
        if (!active) return false;
        homeProfileWorkBlocked = false;
        installedAppHost?.resume();
        localAssetProtocolHost.activateDataRootReadableGrants();
        bundledAvatarHost?.resumeDataRoot();
        return true;
      },
      runtimeMaintenance: () => runtimeMaintenance,
      relaunchHome: requestDesktopMaintenanceRelaunch,
    });
    if (runtimeStartupFailure) {
      dataRootOperationGate.close(runtimeStartupFailure);
    } else if (runtimeMaintenance) {
      // @nimi-authority: rule.nimi.desktop.shell-runtime.r025
      // The refused root is never handed to Hosts, cleanup, or a Home profile;
      // only repair commands and the maintenance replacement stay reachable.
      dataRootOperationGate.close(NIMI_RUNTIME_STORED_DATA_UNSUPPORTED);
      writeDesktopStderr(`[desktop-bootstrap] runtime-maintenance:${NIMI_RUNTIME_STORED_DATA_UNSUPPORTED}\n`);
    } else {
      await productControlHost.bootstrapDataRootHandoff();
      if (homeHostProfile?.mode === 'bootstrap') {
        await checkDesktopHomeProfileScope(() => productControlHost.resolveHostProfileScope(), 'startup');
      }
    }
    if (homeRelaunchRequested) {
      // Only the launch hosts exist yet; relaunch before building the rest.
      app.quit();
      return;
    }
    const productControlCommandHandlers = Object.fromEntries(
      Object.entries(productControlHost.commandHandlers).map(([command, handler]) => [
        command,
        async (context: Parameters<typeof handler>[0]) => {
          const result = await handler(context);
          if (homeHostProfile?.mode === 'bootstrap' && !runtimeMaintenance && !runtimeStartupFailure) {
            void checkDesktopHomeProfileScope(
              () => productControlHost.resolveHostProfileScope(),
              HOME_PROFILE_REPAIR_COMMANDS.has(command) ? 'user-action' : 'command',
            );
          }
          return result;
        },
      ]),
    ) as typeof productControlHost.commandHandlers;
    const resolveProductControlDataRoot = createDesktopProductControlDataRootResolver(
      productControlHost.resolveSelectedDataRoot,
    );
    const resolveProductControlSupportDataRoot = createDesktopProductControlDataRootResolver(
      productControlHost.resolveSupportDataRoot,
    );
    const systemResourcesHost = createDesktopElectronSystemResourcesHost({
      resolveDataRoot: resolveProductControlSupportDataRoot,
    });
    const supportLogsHost = createDesktopElectronSupportLogsHost({
      resolveSelectedDataRoot: resolveProductControlSupportDataRoot,
      downloadsDirectory: app.getPath('downloads'),
      revealFile: (filePath) => shell.showItemInFolder(filePath),
      operationGate: dataRootOperationGate,
    });
    const dataCleanupHost = createDesktopElectronDataCleanupHost({
      resolveReadyDataRoot: productControlHost.resolveReadyDataRoot,
      resolveHostProfileScope: productControlHost.resolveHostProfileScope,
      hasActiveManagedApps: async () => Boolean(localDevelopmentHost?.hasActiveRuns())
        || Boolean(await installedAppHost?.hasActiveRuns()),
      operationGate: dataRootOperationGate,
    });
    const httpRequestHost = createDesktopElectronHttpHost({});
    connectorAuthAcquisitionHost = createDesktopElectronConnectorAuthAcquisitionHost({
      proxyHttp: httpRequestHost.connectorAuthRequest,
      runtime: createDesktopManagedConnectorCredentialRuntime(
        createNimiElectronDesktopControlHost(),
      ),
      openExternalUrl: openDesktopExternalUrl,
      startAuthorizationCallback: startDesktopConnectorAuthCallback,
      hostIdentifier: () => readOrCreateDesktopConnectorAuthHostId(app.getPath('userData')),
      authorizeSender: mainWindowController.authorizeDesktopRendererSender,
      subscribeSenderInvalidation: mainWindowController.subscribeSenderInvalidation,
    });
    const rendererLogHost = createDesktopElectronRendererLogHost();
    systemEntryActionRelay = createSystemEntryActionRelay({ send: systemEntryBridge.emitAction });
    systemEntryAdmission = createSystemEntryAdmission({
      readAccount: async () => {
        const read = registeredRuntimeBridge?.readDesktopAccountSessionStatus;
        if (!read || !systemEntryAccountUnsubscribe) throw new Error('system-entry-account-unavailable');
        return read();
      },
      readProduct: () => productControlHost.commandHandlers.product_control_record_get({ command: 'product_control_record_get', payload: {} }),
      normalWorkAllowed: () => normalHomeWorkAllowed()
        && !['stopping', 'committed', 'system-ending'].includes(desktopQuitCoordinator.phase())
        && !desktopShutdown.isOwnerQuitRequested() && !desktopShutdown.hasQuitCleanup() && !desktopShutdown.isSystemSessionEnding(),
      onInvalidated: () => {
        void bundledZhiyuHost?.close().catch((error) => writeDesktopStderr(`[bundled-zhiyu] ${desktopBootstrapFailureCode(error)}\n`));
        executionNotices.disableNotifications();
        systemEntryBridge.clearHumanChatNotices();
        systemEntryHost?.invalidate();
        systemEntryActionRelay?.invalidate();
      },
      onScopeChanged: (previous) => {
        if (previous.state === 'ready') void bundledZhiyuHost?.close().catch((error) => writeDesktopStderr(`[bundled-zhiyu] ${desktopBootstrapFailureCode(error)}\n`));
        if (previous.state === 'ready') executionNotices.disableNotifications();
        if (previous.state === 'ready') systemEntryBridge.clearHumanChatNotices();
        systemEntryActionRelay?.invalidate();
      },
    });
    systemEntryHost = createDesktopSystemEntryHost({
      electron: { Menu, Tray, BrowserWindow, ipcMain, screen },
      icon: process.platform === 'darwin' ? mainWindowController.createDesktopMenuBarIcon() : mainWindowController.createDesktopIcon(),
      popup: { url: new URL('system-entry.html', rendererUrl || appOriginProtocol.rendererUrl('desktop')).href, preloadPath: systemEntryPreloadPath },
      configurePopup: (window) => {
        const id = window.webContents.id;
        systemEntryDeniedWebContents.add(id);
        window.webContents.once('destroyed', () => systemEntryDeniedWebContents.delete(id));
      },
      getAdmission: () => systemEntryAdmission!.read(),
      executeAction: systemEntryBridge.dispatchAction,
      ensureHomeWindow: mainWindowController.focusDesktopMainWindow,
      hideHomeWindow: mainWindowController.hideDesktopMainWindow,
      requestQuit: () => desktopQuitCoordinator.requestUserQuit(),
      locale: systemEntryLocale,
      reportError: (operation, error) => {
        writeDesktopStderr(`[desktop-system-entry] ${normalizeText(operation) || 'operation'}:${desktopBootstrapFailureCode(error)}\n`);
      },
    });
    bundledAvatarHost = await createDesktopElectronBundledAvatarHost({
      rendererUrl: bundledAvatarRendererUrl,
      packagedRendererIndexPath: ELECTRON_DEVELOPMENT_BUILD ? undefined : rendererDistAvatarIndex,
      ...(!rendererUrl ? {
        publishPreviewImage: (bytes: Uint8Array) => appOriginProtocol.publishAvatarPreview(bytes),
      } : {}),
      preloadPath,
      resolveFormalLaunchBinding: (request) => {
        const host = registeredRuntimeBridge?.bundledAvatarLocalAppHost;
        if (!host) throw new Error('Avatar formal App host is unavailable.');
        return resolveDesktopAvatarFormalLaunchBinding(host, request);
      },
      resolveFormalPresentation: (request) => {
        const host = registeredRuntimeBridge?.bundledAvatarLocalAppHost;
        if (!host) throw new Error('Avatar formal App host is unavailable.');
        return resolveDesktopAvatarFormalPresentation(host, request);
      },
      resolveAppPrivateDataRoot: async () => path.join(
        await productControlHost.resolveHostProfileScope(),
        'desktop',
        'bundled-avatar',
      ),
      localAssetProtocolHost,
      revalidateFormalPresentationForMaterialization: async ({
        avatarHostTargetRef,
        agentHandle,
        conversationAnchorId,
        avatarAssetRef,
        backendKind,
        presentationRevision,
      }) => {
        const localAppHost = registeredRuntimeBridge?.bundledAvatarLocalAppHost;
        if (!localAppHost) throw new Error('Avatar formal App host is unavailable.');
        const presentation = await resolveDesktopAvatarFormalPresentation(localAppHost, {
          avatarHostTargetRef,
          agentHandle,
          conversationAnchorId,
        });
        if (presentation.presentationRevision !== presentationRevision
          || presentation.avatarAssetRef !== avatarAssetRef
          || presentation.backendKind !== backendKind) {
          throw new Error('Avatar materialization request no longer matches the formal presentation.');
        }
      },
      resolveFormalAvatarHostTarget: async ({ agentHandle, conversationAnchorId }) => {
        const localAppHost = registeredRuntimeBridge?.bundledAvatarLocalAppHost;
        if (!localAppHost) throw new Error('Avatar formal App host is unavailable.');
        const resolved = await localAppHost.avatarHostTargetResolve({
          agentHandle,
          conversationAnchorId,
        });
        const avatarHostTargetRef = normalizeText(resolved.avatarHostTargetRef);
        if (!/^avatar_target_[A-Za-z0-9_-]{43}$/u.test(avatarHostTargetRef)) {
          throw new Error('Avatar formal App target is invalid.');
        }
        return avatarHostTargetRef;
      },
      runDataRootOperation: (operation) => appLaunchGate.runShared(operation),
      resolveFormalPresentationAsset: async ({ agentHandle, assetRef }) => {
        const localAppHost = registeredRuntimeBridge?.bundledAvatarLocalAppHost;
        if (!localAppHost) throw new Error('Avatar formal App host is unavailable.');
        return localAppHost.agentPresentationReadAsset({ agentHandle, assetRef }) as never;
      },
      revalidateCurrentAvatarHostTarget: async (avatarHostTargetRef) => {
        const revalidate = registeredRuntimeBridge?.revalidateAvatarHostTarget;
        if (!revalidate) throw new Error('Avatar current Host target revalidation is unavailable.');
        return revalidate(avatarHostTargetRef);
      },
      devRendererRoot: ELECTRON_DEVELOPMENT_BUILD
        ? normalizeText(process.env.NIMI_DESKTOP_ELECTRON_BUNDLED_AVATAR_DEV_ROOT)
        : undefined,
    });
    bundledZhiyuHost = createDesktopBundledZhiyuHost({
      rendererIndexPath: ELECTRON_DEVELOPMENT_BUILD
        ? path.resolve(appRoot, '../zhiyu/dist/index.html')
        : path.join(appRoot, 'zhiyu/dist/index.html'),
      preloadPath: path.join(currentDir, 'zhiyu-preload.cjs'),
      version: zhiyuAppVersion,
      canOpen: () => normalHomeWorkAllowed() && !desktopQuitCoordinator.isLaunchBlocked(),
      onFocus: systemEntryBridge.clearPartnerChatNotices,
      reportError: (error) => writeDesktopStderr(`[bundled-zhiyu] ${desktopBootstrapFailureCode(error)}\n`),
    });
    const appActivitySourceLaunch = createDesktopAppActivitySourceLaunch({
      isAvailable: normalHomeWorkAllowed,
      resolve: () => registeredRuntimeBridge?.resolveAppActivityOpenLaunch,
      launchInstalled: () => installedAppHost?.launchSelector,
      startLocalDevelopment: () => localDevelopmentHost?.startRegistrationHandle,
    });
    desktopOpenIntentHost = await createDesktopElectronOpenIntentHost({
      homeDirectory: app.getPath('home'),
      focusMainWindow: mainWindowController.focusDesktopMainWindow,
      emitIntent: mainWindowController.emitDesktopOpenIntent,
      canReceiveIntent: mainWindowController.canReceiveIntent,
      avatarHostHandoff: bundledAvatarHost.hostHandoff,
      appActivitySourceLaunch,
      openPartnerConversation: async (target) => {
        if (!bundledZhiyuHost) throw new Error('bundled-zhiyu-host-unavailable');
        await bundledZhiyuHost.openConversation(parseZhiyuConversationOpenTarget(target));
      },
      zhiyuResourcePackPlacement: (request) => requestRunningZhiyuResourcePackPlacement({
        homeDirectory: app.getPath('home'),
        request,
        expectedPid: process.pid,
        startExactZhiyu: async () => { await bundledZhiyuHost!.open(); return true; },
      }),
    });
    mainWindowController.subscribeSenderInvalidation(desktopOpenIntentHost.invalidateRenderer);
    // @nimi-authority: definition.nimi.desktop.bridge-ipc.command-registration-plane
    // @nimi-authority: definition.nimi.desktop.command-execution.registered-surface
    // @nimi-authority: rule.nimi.desktop.command-execution.r005
    // @nimi-authority: rule.nimi.desktop.command-execution.r006
    homeChromeHost = createNimiElectronAppChromeHost({
      metadata: { name: 'Nimi Home', version: desktopPackage.version },
      allowedRendererUrls: mainWindowController.allowedRendererUrls(),
      app: { quit: desktopShutdown.requestHomeExit },
      appCommands: [
        { id: 'home.open-settings', menu: 'file', labels: { en: 'Settings', zh: '设置' }, shortcut: 'Ctrl+,', macShortcut: 'Cmd+,' },
        { id: 'home.open-troubleshooting', menu: 'help', labels: { en: 'Troubleshooting', zh: '故障排查' } },
        { id: 'home.open-logs', menu: 'help', labels: { en: 'Export Logs', zh: '日志导出' } },
        { id: 'home.open-terms', menu: 'help', labels: { en: 'Terms of Service', zh: '服务条款' } },
        { id: 'home.open-privacy', menu: 'help', labels: { en: 'Privacy Policy', zh: '隐私政策' } },
        { id: 'home.open-downloads', menu: 'view', labels: { en: 'Downloads', zh: '下载' } },
        { id: 'home.open-docs', menu: 'help', labels: { en: 'Documentation', zh: '文档' } },
        { id: 'home.check-update', menu: 'help', labels: { en: 'Check for updates', zh: '检查更新' } },
      ],
      menu: {
        buildFromTemplate: (template) => Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]),
        setApplicationMenu: (menu) => Menu.setApplicationMenu(menu as Electron.Menu | null),
      },
    });
    registeredRuntimeBridge = registerNimiElectronRuntimeBridge({
      appId: APP_ID,
      commandPolicy: createDesktopHomeCommandPolicy(normalHomeWorkAllowed),
      onDesktopFormalSessionInvalidated: () => {
        mainWindowController.sendRuntimeEvent(DESKTOP_FORMAL_SESSION_INVALIDATED_EVENT, null);
      },
      runtimeEndpoint: PROTECTED_DESKTOP_RUNTIME_TRANSPORT_REF,
      runtimeDeploymentProfile,
      runtimeLifecycleProfile,
      allowedOrigins: mainWindowController.allowedRendererOrigins(),
      allowedRendererUrls: mainWindowController.allowedRendererUrls(),
      ipcMain,
      desktopHost: {
        runtimeLifecycle: runtimeLifecycleHost,
        authorizeSender: mainWindowController.authorizeDesktopRendererSender,
        subscribeSenderInvalidation: mainWindowController.subscribeSenderInvalidation,
      },
      commandHandlers: {
        ...storefrontDirectoryCommands(mainWindowController.authorizeDesktopRendererSender),
        desktop_import_selected_model_file: ({ event, payload }) => {
          if (!mainWindowController.authorizeDesktopRendererSender(event) || Object.keys(payload).length !== 0) {
            throw new Error('desktop-model-file-picker-required');
          }
          return dataRootOperationGate.runShared(() => importPickedModelFile(
            mainWindowController.openDesktopStandardFileDialog,
            async (sourcePath) => {
              if (process.platform === 'darwin' && runtimeLifecycleProfile === 'fixed') {
                await machineControl.importSelectedModelFile(sourcePath);
                return;
              }
              const methodId = '/nimi.runtime.v1.RuntimeLocalService/ImportModelAsset';
              await machineControl.machineProductUnary({
                methodId,
                requestBytes: getRuntimeWireCodec(methodId).encodeRequest({ sourcePath, displayName: path.basename(sourcePath) }),
                timeoutMs: 30_000,
              });
            },
          ));
        },
        ...systemEntryBridge.createCommandHandlers(),
        ...productUpdate.createCommandHandlers(),
        // @nimi-authority: rule.nimi.platform.product-lifecycle.p-pkgrel-009
        bundled_zhiyu_open: async ({ payload, event }) => {
          if (!mainWindowController.authorizeDesktopRendererSender(event) || Object.keys(payload).some((key) => key !== 'target')) {
            throw new Error('bundled-zhiyu-home-request-required');
          }
          if (!bundledZhiyuHost) throw new Error('bundled-zhiyu-host-unavailable');
          if (payload.target === undefined) await bundledZhiyuHost.open();
          else await bundledZhiyuHost.openConversation(parseZhiyuConversationOpenTarget(payload.target));
          return { opened: true };
        },
        // @nimi-authority: rule.nimi.runtime.agent-participation.r197
        desktop_agent_reference_resolve: async ({ payload, event }) => {
          if (!mainWindowController.authorizeDesktopRendererSender(event)) throw new Error('Desktop sender is required.');
          if (Object.keys(payload).length !== 1 || typeof payload.localAgentRef !== 'string'
            || !payload.localAgentRef || payload.localAgentRef !== payload.localAgentRef.trim()
            || payload.localAgentRef.length > 512 || payload.localAgentRef.includes('\0')) {
            throw new Error('A single LocalAgent reference is required.');
          }
          const resolve = registeredRuntimeBridge?.resolveDesktopAgentReference;
          if (!resolve) throw new Error('Desktop Agent reference resolution is unavailable.');
          return resolve({ localAgentRef: payload.localAgentRef });
        },
        desktop_runtime_maintenance_relaunch: () => {
          if (!runtimeMaintenance) throw new Error('desktop-runtime-not-in-maintenance');
          requestDesktopMaintenanceRelaunch();
          return { requested: true };
        },
        desktop_home_profile_status_get: () => ({
          mode: homeHostProfile?.mode ?? 'bootstrap',
          workAllowed: normalHomeWorkAllowed(),
          relaunchRequested: homeRelaunchRequested,
          sourceRuntimeRestartRequired: dataRootOperationGate.blockingReason() === SOURCE_DATA_ROOT_RESTART_REQUIRED,
          startupFailure: runtimeStartupFailure,
        }),
        desktop_home_profile_retry: async () => {
          if (runtimeStartupFailure && macOSProductionService) {
            const prepared = await macOSProductionService.prepare(runtimeCommandNames);
            if (prepared === 'approval-pending') { app.quit(); return { requested: true }; }
            runtimeMaintenance = prepared === 'maintenance';
            runtimeStartupFailure = null;
            requestDesktopMaintenanceRelaunch();
            return { requested: true };
          }
          if (runtimeStartupFailure && process.platform === 'win32' && runtimeLifecycleProfile === 'fixed') {
            const status = await invokeRuntimeLifecycle(runtimeCommandNames.start);
            if (!status.running && status.lastError !== NIMI_RUNTIME_STORED_DATA_UNSUPPORTED) {
              throw new Error(status.lastError || 'runtime-service-unavailable');
            }
            runtimeStartupFailure = null;
            requestDesktopMaintenanceRelaunch();
            return { requested: true };
          }
          if (dataRootOperationGate.isClosed()) {
            await productControlHost.commandHandlers.product_control_check_sync_start({
              command: 'product_control_check_sync_start', payload: {},
            });
          }
          await checkDesktopHomeProfileScope(() => productControlHost.resolveHostProfileScope(), 'user-action');
          return { requested: homeRelaunchRequested || normalHomeWorkAllowed() };
        },
        ...executionNotices.commandHandlers,
        ...localDevelopmentHost.commandHandlers,
        ...installedAppHost.commandHandlers,
        ...desktopOpenIntentHost.commandHandlers,
        ...productControlCommandHandlers,
        ...systemResourcesHost.commandHandlers,
        ...supportLogsHost.commandHandlers,
        ...dataCleanupHost.commandHandlers,
        ...connectorAuthAcquisitionHost.commandHandlers,
        ...rendererLogHost.commandHandlers,
        ...bundledAvatarHost.desktopCommandHandlers,
      },
      standardShellHost: {
        chromeHost: homeChromeHost,
        allowAllStandardShellCommands: true,
        runDataRootOperation: (operation) => dataRootOperationGate.runShared(operation),
        standardDataRootBinding: {
          source: 'product-control-projection',
          resolveDataRoot: resolveProductControlDataRoot,
        },
        localAssetRoots: mainWindowController.resolveStandardLocalAssetRoots(),
        localAssetProtocolHost,
        openFileDialog: mainWindowController.openDesktopStandardFileDialog,
        revealInOs: (targetPath) => shell.showItemInFolder(targetPath),
        openExternalUrl: openDesktopExternalUrl,
        confirmDialog: mainWindowController.confirmDesktopDialog,
        focusMainWindow: mainWindowController.focusDesktopMainWindow,
        appActivitySourceLaunch,
        agentCenterResourcePackPlacement: (payload) => (
          desktopOpenIntentHost?.requestZhiyuResourcePackPlacement({
            conversationAnchorId: payload.conversationAnchorId,
          }) ?? Promise.resolve({
            status: 'unavailable',
            reasonCode: 'operation-unavailable',
            actionHint: 'retry_resource_pack_placement',
          })
        ),
      },
      bundledAvatarHost: bundledAvatarHost.runtimeBridgeHost,
    });
    systemEntryAccountUnsubscribe = registeredRuntimeBridge.subscribeDesktopAccountSessionProjection?.((projection) => {
      systemEntryAdmission?.observeAccount(projection);
      localDevelopmentHost?.observeAccountProjection(projection);
    });
    systemEntryBridge.attachPowerMonitor();

    desktopStartupSettled = true;
    if (homeRelaunchRequested) {
      app.quit();
      return;
    }

    if (AVATAR_ONLY_DEVELOPMENT_MODE) {
      const localAppHost = registeredRuntimeBridge.bundledAvatarLocalAppHost;
      if (!localAppHost) {
        throw createDesktopBootstrapError(
          'avatar-only-host-unavailable',
          'Avatar formal App host is unavailable.',
        );
      }
      await localAppHost.sessionStatus();
      const references = await localAppHost.agentReferenceList();
      const requestedHandle = normalizeText(process.env.NIMI_DESKTOP_ELECTRON_BUNDLED_AVATAR_AGENT_HANDLE);
      const selected = requestedHandle
        ? references.find((reference) => reference.agentHandle === requestedHandle)
        : references.length === 1 ? references[0] : undefined;
      if (!selected) {
        throw requestedHandle
          ? createDesktopBootstrapError(
              'avatar-only-agent-handle-not-found',
              `Avatar requested Agent handle "${requestedHandle}" is not present in the formal App reference catalog (found ${references.length}).`,
            )
          : references.length === 0
            ? createDesktopBootstrapError(
                'avatar-only-no-partner-available',
                'Avatar-only Electron dev requires at least one local partner, but 0 formal App Agent references are present. Add a local partner in Nimi Home first.',
              )
            : createDesktopBootstrapError(
                'avatar-only-multiple-partners-require-handle',
                `Avatar-only Electron dev requires exactly one current formal App Agent reference (found ${references.length}). Set NIMI_DESKTOP_ELECTRON_BUNDLED_AVATAR_AGENT_HANDLE to choose one.`,
              );
      }
      const selectedAgentHandle = normalizeText(selected.agentHandle);
      if (!selectedAgentHandle) {
        throw createDesktopBootstrapError(
          'avatar-only-agent-handle-invalid',
          'Avatar formal Agent handle is invalid.',
        );
      }
      const conversation = await localAppHost.conversationOpen({ agentHandle: selectedAgentHandle });
      const conversationAnchorId = normalizeText(conversation.conversationAnchorId);
      if (!conversationAnchorId) {
        throw createDesktopBootstrapError(
          'avatar-only-conversation-anchor-unavailable',
          'Avatar formal Conversation anchor is unavailable.',
        );
      }
      const hostTarget = await localAppHost.avatarHostTargetResolve({
        agentHandle: selectedAgentHandle,
        conversationAnchorId,
      });
      const launchResult = await bundledAvatarHost.hostHandoff({
        sourceApp: 'nimi.desktop',
        avatarHostTargetRef: normalizeText(hostTarget.avatarHostTargetRef),
        request: buildAvatarHostHandoffRequest({
          command: 'launch',
          target: {
            agentHandle: selectedAgentHandle,
            conversationAnchorId,
            avatarInstanceId: normalizeText(process.env.NIMI_DESKTOP_ELECTRON_BUNDLED_AVATAR_INSTANCE_ID) || null,
            launchSource: 'official-avatar-electron-dev-launcher',
            switchIntentRef: null,
            committedPresentationRef: null,
            temporaryCustodyRef: null,
          },
        }),
      });
      if (launchResult.state !== 'present' && launchResult.state !== 'focused') {
        throw createDesktopBootstrapError(
          'avatar-only-launch-failed',
          `Avatar-only Electron dev launch did not create or focus an Avatar instance (state: ${String(launchResult.state)}).`,
        );
      }
    } else {
      if (systemEntryHost.enabled) {
        try { await systemEntryHost.initialize(); }
        catch (error) { writeDesktopStderr(`[desktop-system-entry] initialize:${desktopBootstrapFailureCode(error)}\n`); }
      }
      await mainWindowController.createMainWindow();
    }

    app.on('activate', () => {
      if (AVATAR_ONLY_DEVELOPMENT_MODE) return;
      void mainWindowController.focusDesktopMainWindow();
    });
  } catch (error: unknown) {
    await desktopShutdown.shutdownBeforeQuit().catch(() => undefined);
    const failure = resolveDesktopBootstrapFailurePresentation(error, {
      sourcePerUserRuntimeD2: SOURCE_PER_USER_RUNTIME_D2,
      avatarOnlyDevelopmentMode: AVATAR_ONLY_DEVELOPMENT_MODE,
    });
    for (const line of failure.stderrLines) {
      writeDesktopStderr(line);
    }
    if (failure.dialog) {
      dialog.showErrorBox(failure.dialog.title, failure.dialog.message);
    }
    desktopFinalExit.exit(1);
  }
}

function configureDesktopElectronChromiumRuntime(): void {
  app.commandLine.appendSwitch('disable-background-networking');
  assertMacOSElectronSecurity({
    platform: process.platform,
    commandLine: app.commandLine,
  });
}

app.on('window-all-closed', () => {
  if (desktopShutdown.isQuitCleanupComplete() || desktopShutdown.isSystemSessionEnding()
    || !desktopStartupSettled || AVATAR_ONLY_DEVELOPMENT_MODE) {
    desktopShutdown.setOwnerQuitRequested(true);
    app.quit();
    return;
  }
  if (!systemEntryHost?.hasRecoverableEntry()) {
    void mainWindowController.focusDesktopMainWindow().catch((error) =>
      writeDesktopStderr(`[desktop-system-entry] restore:${desktopBootstrapFailureCode(error)}\n`),
    );
  }
});

app.on('before-quit', desktopShutdown.handleBeforeQuit);

app.on('browser-window-focus', (_event, window) => {
  if (window === mainWindowController.getMainWindow()) systemEntryBridge.clearPartnerChatNotices();
});

function createDesktopProductControlDataRootResolver(
  resolveSelectedDataRoot: () => Promise<string>,
): () => Promise<string> {
  return async () => {
    try {
      const dataRoot = await resolveSelectedDataRoot();
      if (!path.isAbsolute(dataRoot)) {
        throw new NimiElectronShellHostError({
          code: 'host-internal-error',
          message: 'Desktop canonical Product Control data root is not absolute',
          reasonCode: 'electron-product-control-data-root-invalid',
          actionHint: 'repair_canonical_product_control_data_root',
          details: { valueType: typeof dataRoot },
        });
      }
      return dataRoot;
    } catch (error) {
      if (error instanceof NimiElectronShellHostError) {
        throw error;
      }
      throw new NimiElectronShellHostError({
        code: 'capability-unavailable',
        message: 'Desktop canonical Product Control data root is unavailable',
        reasonCode: 'electron-product-control-data-root-unavailable',
        actionHint: 'complete_or_repair_canonical_product_control',
        details: {
          cause: error instanceof Error ? error.message : String(error ?? ''),
        },
      });
    }
  };
}

async function openDesktopExternalUrl(url: string): Promise<void> {
  await shell.openExternal(url);
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
