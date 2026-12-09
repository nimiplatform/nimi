import { z } from 'zod';
import path from 'node:path';
import type { app as ElectronApp } from 'electron';
import type {
  createElectronRuntimeBridgeCommandNames,
  createNimiElectronDesktopControlHost,
  NimiElectronIpcMainInvokeEvent,
} from '@nimiplatform/kit/shell/electron/main';
import { getRuntimeWireCodec, RuntimeHealthStatus } from '@nimiplatform/sdk/runtime/generated';
import { ProductUpdateError } from '../../../config/product-update-contract.mjs';
import { desktopBootstrapFailureCode } from './desktop-bootstrap-failure.js';
import { MacOSProductUpdateAdapter } from './macos-product-update-adapter.js';
import { ProductUpdateFailureStore, readUpdateFailureDiagnostic } from './product-update-failure-store.js';
import { DesktopProductUpdateHost } from './product-update-host.js';
import { verifyProductInstaller } from './product-update-installer-verification.js';
import type { DesktopShutdownReport } from './product-update-shutdown.js';
import { writeDesktopStderr } from './stderr-log.js';
import { WindowsProductUpdateAdapter } from './windows-product-update-adapter.js';

const retentionSelection = z.strictObject({
  consentApproved: z.literal(true),
  versions: z.array(z.string()).max(256),
});

export type ProductUpdateRuntimeLifecycle = Readonly<{
  invoke(command: string, commandNames: ReturnType<typeof createElectronRuntimeBridgeCommandNames>): Promise<unknown>;
}>;

export function windowsUpdateCacheRoot(appDataPath: string): string {
  return path.join(appDataPath, 'Nimi', 'product-updates');
}

export function createDesktopProductUpdateWiring(deps: {
  readonly app: typeof ElectronApp;
  readonly electronDevelopmentBuild: boolean;
  readonly packageVersion: string;
  readonly onStatusChanged?: () => void;
  readonly authorizeRendererSender: (event: NimiElectronIpcMainInvokeEvent) => boolean;
  readonly normalHomeWorkAllowed: () => boolean;
  readonly blockHomeProfileWork: () => void;
  readonly invalidateSystemEntryAdmission: () => void;
  readonly shutdownBeforeQuit: (mode?: 'quit' | 'handoff' | 'update') => Promise<DesktopShutdownReport>;
  readonly prepareCurrentVersionReopenQuit: () => Promise<void>;
  readonly finalizeUpdateQuit: () => void;
  readonly getRuntimeStartupFailure: () => string | null;
  readonly clearRuntimeStartupFailure: () => void;
  readonly requestDesktopMaintenanceRelaunch: () => void;
}) {
  let adapter: MacOSProductUpdateAdapter | WindowsProductUpdateAdapter | undefined;
  let host: DesktopProductUpdateHost | undefined;
  let productUpdateHomeReady = false;
  let productRetentionBusy = false;
  let activationInFlight: Promise<void> | undefined;
  let runtimeBinding: {
    readonly runtimeLifecycleHost: ProductUpdateRuntimeLifecycle;
    readonly runtimeCommandNames: ReturnType<typeof createElectronRuntimeBridgeCommandNames>;
    readonly machineControl: ReturnType<typeof createNimiElectronDesktopControlHost>;
  } | undefined;

  const ensureEarlyWindowsAdapter = (): WindowsProductUpdateAdapter => {
    const updates = new WindowsProductUpdateAdapter(
      windowsUpdateCacheRoot(deps.app.getPath('appData')),
      deps.app.isPackaged && !deps.electronDevelopmentBuild,
    );
    adapter = updates;
    return updates;
  };

  const initializeHost = async (): Promise<void> => {
    const updateCacheRoot = process.platform === 'darwin'
      ? path.join(deps.app.getPath('home'), 'Library', 'Caches', 'ai.nimi.product-update')
      : process.platform === 'win32'
        ? windowsUpdateCacheRoot(deps.app.getPath('appData'))
        : path.join(deps.app.getPath('userData'), 'product-updates');
    const productionUpdate = deps.app.isPackaged && !deps.electronDevelopmentBuild;
    adapter ??= process.platform === 'win32'
      ? new WindowsProductUpdateAdapter(updateCacheRoot, productionUpdate)
      : new MacOSProductUpdateAdapter(updateCacheRoot, productionUpdate);
    const windowsUpdate = adapter instanceof WindowsProductUpdateAdapter ? adapter : undefined;
    const updateFailureStore = new ProductUpdateFailureStore(
      updateCacheRoot,
      windowsUpdate ? (file) => windowsUpdate.validatePrivateFile(file) : undefined,
    );
    // @nimi-authority: rule.nimi.platform.product-lifecycle.p-pkgrel-002
    const productVersion = deps.electronDevelopmentBuild ? deps.packageVersion : deps.app.getVersion();
    host = new DesktopProductUpdateHost({
      currentVersion: productVersion,
      onChanged: deps.onStatusChanged,
      maintenanceAvailable: Boolean(windowsUpdate && productionUpdate),
      target: process.platform === 'darwin' && process.arch === 'arm64'
        ? 'macos-arm64'
        : process.platform === 'win32' && process.arch === 'x64'
          ? 'windows-amd64'
          : 'unsupported',
      osVersion: process.getSystemVersion(),
      cacheRoot: updateCacheRoot,
      prepareCache: windowsUpdate ? () => windowsUpdate.prepareCache() : undefined,
      verifyInstaller: verifyProductInstaller,
      installation: {
        ready: () => adapter!.ready(),
        preflight: (candidate) => adapter!.preflight(candidate),
        shutdown: async () => {
          deps.blockHomeProfileWork();
          deps.invalidateSystemEntryAdmission();
          return deps.shutdownBeforeQuit('update');
        },
        handoff: (candidate, report) => adapter!.handoff(candidate, report),
        preserveFailure: async (failure) => {
          try {
            await updateFailureStore.save(failure);
          } catch (error) {
            writeDesktopStderr('[product-update] diagnostic-write-unavailable\n');
            throw error;
          }
        },
        reopenCurrentVersion: async () => {
          await adapter!.prepareCurrentVersionReopen();
          await deps.prepareCurrentVersionReopenQuit();
        },
        quit: () => deps.finalizeUpdateQuit(),
      },
    });
    let updateDiagnosticUnavailable = false;
    const previousUpdateFailure = await readUpdateFailureDiagnostic(updateFailureStore, () => {
      updateDiagnosticUnavailable = true;
      writeDesktopStderr('[product-update] diagnostic-read-unavailable\n');
    });
    if (previousUpdateFailure) host.restorePreinstallationFailure(previousUpdateFailure);
    if (!await adapter.hasPending()) host.start(!previousUpdateFailure);
    if (updateDiagnosticUnavailable) host.projectDiagnosticUnavailable();
  };

  const readProductRuntimeHealth = async () => {
    const binding = runtimeBinding;
    if (!binding) throw new ProductUpdateError('UPDATE_RETENTION_UNAVAILABLE');
    const lifecycle = await binding.runtimeLifecycleHost.invoke(
      binding.runtimeCommandNames.status,
      binding.runtimeCommandNames,
    ) as { running: boolean; managed?: boolean; launchMode?: string; version?: string; lastError?: string };
    if (!lifecycle.running) {
      return {
        ...lifecycle,
        healthy: false,
        homeReady: false,
        approvalPending: lifecycle.lastError === 'runtime-service-approval-required',
      };
    }
    if (deps.getRuntimeStartupFailure() === 'runtime-service-approval-required') {
      deps.clearRuntimeStartupFailure();
      deps.requestDesktopMaintenanceRelaunch();
    }
    const method = '/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth';
    const codec = getRuntimeWireCodec(method);
    const bytes = await binding.machineControl.machineProductUnary({
      methodId: method,
      requestBytes: codec.encodeRequest({}),
      timeoutMs: 2_000,
    });
    const health = codec.decodeResponse(bytes) as { status?: number };
    return {
      ...lifecycle,
      healthy: lifecycle.managed === true && lifecycle.launchMode === 'RELEASE' && health.status === RuntimeHealthStatus.READY,
      homeReady: productUpdateHomeReady && deps.normalHomeWorkAllowed(),
    };
  };

  const assertProductRetentionReady = async (expected?: { currentVersion: string; runtimeVersion: string }) => {
    if (!productUpdateHomeReady || !deps.normalHomeWorkAllowed() || !(adapter instanceof WindowsProductUpdateAdapter)
      || await adapter.hasPending()
      || ['quiescing', 'handoff', 'awaiting-activation', 'recovery-required'].includes(host?.status().phase ?? '')) {
      throw new ProductUpdateError('UPDATE_RETENTION_UNAVAILABLE');
    }
    const facts = await readProductRuntimeHealth();
    if (!facts.healthy || !facts.homeReady
      || (expected && (expected.currentVersion !== deps.app.getVersion() || expected.runtimeVersion !== facts.version))) {
      throw new ProductUpdateError('UPDATE_RETENTION_UNAVAILABLE');
    }
  };

  const reconcileProductActivation = (): Promise<void> => {
    activationInFlight ??= (async () => {
      const result = await adapter?.reconcile(readProductRuntimeHealth);
      if (result) host?.projectActivation(result.phase, result.release, result.reason);
      if (result?.phase === 'completed') host?.start(false);
    })().catch((error: unknown) => {
      host?.projectRecoveryFailure(error instanceof ProductUpdateError ? error.code : 'UPDATE_ACTIVATION_IDENTITY_FAILED');
      writeDesktopStderr(`[product-update] activation:${desktopBootstrapFailureCode(error)}\n`);
    }).finally(() => {
      activationInFlight = undefined;
    });
    return activationInFlight;
  };

  const bindRuntime = (binding: {
    readonly runtimeLifecycleHost: ProductUpdateRuntimeLifecycle;
    readonly runtimeCommandNames: ReturnType<typeof createElectronRuntimeBridgeCommandNames>;
    readonly machineControl: ReturnType<typeof createNimiElectronDesktopControlHost>;
  }): void => {
    runtimeBinding = binding;
  };

  const assertProductUpdateRequest = (
    payload: Readonly<Record<string, unknown>>,
    event: NimiElectronIpcMainInvokeEvent,
  ): void => {
    if (!deps.authorizeRendererSender(event) || Object.keys(payload).length !== 0 || !host) {
      throw new Error('desktop-product-update-request-rejected');
    }
  };

  const createCommandHandlers = () => ({
    // @nimi-authority: rule.nimi.platform.product-lifecycle.p-supd-009
    nimi_product_update_status: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertProductUpdateRequest(payload, event);
      if (host?.status().phase !== 'failed' && await adapter?.hasPending()) await reconcileProductActivation();
      return host?.status();
    },
    nimi_product_update_install: ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      if (!deps.authorizeRendererSender(event) || Object.keys(payload).sort().join(',') !== 'consentApproved,releaseId'
        || payload.consentApproved !== true || typeof payload.releaseId !== 'string' || !host || productRetentionBusy) {
        throw new Error('desktop-product-update-request-rejected');
      }
      void host.install(payload.releaseId, true);
      return host.status();
    },
    nimi_product_update_home_ready: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertProductUpdateRequest(payload, event);
      productUpdateHomeReady = true;
      if (host?.status().phase !== 'failed' && await adapter?.hasPending()) await reconcileProductActivation();
      return host?.status();
    },
    nimi_product_update_check: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertProductUpdateRequest(payload, event);
      if (!host?.status().checkAvailable) throw new ProductUpdateError('UPDATE_CHECK_UNAVAILABLE');
      if (await adapter?.hasPending()) {
        await host?.checkAfterFailedHandoffCleared(deps.normalHomeWorkAllowed, () => adapter!.clearFailedPending());
      } else if (deps.normalHomeWorkAllowed()) {
        await host?.checkAfterFailedHandoffCleared(deps.normalHomeWorkAllowed, async () => true);
      } else {
        void host?.check();
      }
      return host?.status();
    },
    nimi_product_update_cancel: ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertProductUpdateRequest(payload, event);
      host?.cancel();
      return host?.status();
    },
    nimi_product_update_reopen_current: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertProductUpdateRequest(payload, event);
      await host?.reopenCurrentVersion();
      return host?.status();
    },
    // @nimi-authority: rule.nimi.platform.product-lifecycle.p-supd-013
    nimi_product_retention_preview: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      assertProductUpdateRequest(payload, event);
      if (productRetentionBusy) throw new ProductUpdateError('UPDATE_HANDOFF_IN_PROGRESS');
      productRetentionBusy = true;
      try {
        await assertProductRetentionReady();
        const winAdapter = adapter as WindowsProductUpdateAdapter;
        const preview = await winAdapter.previewRetention();
        await assertProductRetentionReady(preview);
        return preview;
      } finally {
        productRetentionBusy = false;
      }
    },
    nimi_product_retention_cleanup: async ({ payload, event }: { payload: Readonly<Record<string, unknown>>; event: NimiElectronIpcMainInvokeEvent }) => {
      const selection = retentionSelection.safeParse(payload);
      if (!deps.authorizeRendererSender(event) || !selection.success || productRetentionBusy
        || !(adapter instanceof WindowsProductUpdateAdapter)) {
        throw new ProductUpdateError('UPDATE_RETENTION_SELECTION_INVALID');
      }
      productRetentionBusy = true;
      try {
        await assertProductRetentionReady(adapter.retentionIdentity());
        return await adapter.cleanupRetention(selection.data.versions);
      } finally {
        productRetentionBusy = false;
      }
    },
  });

  return {
    ensureEarlyWindowsAdapter,
    initializeHost,
    bindRuntime,
    reconcileIfPending: async (): Promise<void> => {
      if (await adapter?.hasPending()) await reconcileProductActivation();
    },
    hasPending: async (): Promise<boolean> => Boolean(await adapter?.hasPending()),
    canSafelyReopen: (): boolean => !adapter || adapter.canSafelyReopen(),
    getHost: (): DesktopProductUpdateHost | undefined => host,
    createCommandHandlers,
  };
}
