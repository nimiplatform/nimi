import { asNimiError } from '@nimiplatform/sdk';
import type { NimiDesktopMachineProductRuntimeClient } from '@nimiplatform/sdk/runtime';
import {
  ReasonCode,
  type ApprovedAppCatalogTarget,
  type ResolveApprovedAppTargetRequest,
} from '@nimiplatform/sdk/runtime/wire-types';
import { timestampUnixMs, type DesktopAppsCatalogReadOptions } from './apps-panel-projection.js';

export const installedCatalogKey = ['desktop', 'apps-overview-catalog'] as const;
type Apps = NimiDesktopMachineProductRuntimeClient['apps'];

export async function readApprovedCatalog(
  apps: Pick<Apps, 'listApprovedAppCatalogTargets'>,
  options: DesktopAppsCatalogReadOptions = {},
) {
  const result = await apps.listApprovedAppCatalogTargets({
    appIds: options.appIds ?? [],
    forceRefresh: Boolean(options.forceRefresh),
    awaitRefresh: Boolean(options.awaitRefresh),
  });
  if (result.reasonCode !== ReasonCode.ACTION_EXECUTED) throw new Error(String(result.reasonCode));
  return {
    hostTarget: result.hostTarget,
    targets: result.targets,
    status: result.stale ? 'stale' as const : 'loaded' as const,
    updatedAtUnixMs: timestampUnixMs(result.updatedAt) || null,
    refreshInProgress: result.refreshInProgress,
  };
}

export type AppTargetSelection = ResolveApprovedAppTargetRequest;
export type ResolveAppTarget = (selection: AppTargetSelection) => Promise<ApprovedAppCatalogTarget>;

function matchesTarget(target: ApprovedAppCatalogTarget, selection: AppTargetSelection) {
  return target.appId === selection.appId && target.targetId === selection.targetId && target.version === selection.version;
}

export async function resolveApprovedCatalogTarget(
  apps: Pick<Apps, 'listApprovedAppCatalogTargets' | 'resolveApprovedAppTarget'>,
  selection: AppTargetSelection,
): Promise<ApprovedAppCatalogTarget> {
  const { appId, targetId, version } = selection;
  async function resolve() {
    const { target, reasonCode } = await apps.resolveApprovedAppTarget({ appId, targetId, version });
    if (reasonCode !== ReasonCode.ACTION_EXECUTED || !target || !matchesTarget(target, selection)
      || (!target.policyBlocked && !target.approvedTargetSelector.length)) {
      throw new Error('Runtime did not resolve the selected App version.');
    }
    return target;
  }
  try {
    return await resolve();
  } catch (error) {
    if (asNimiError(error).reasonCode !== 'APP_PACKAGE_SELECTION_STALE') throw error;
    // Refresh once and retry only the original choice. The user must select a changed version.
    const current = await readApprovedCatalog(apps, { appIds: [appId], forceRefresh: true }).catch(() => null);
    if (!current || current.status === 'stale' || !current.targets.some(t => matchesTarget(t, selection) && !t.policyBlocked)) throw error;
    return resolve();
  }
}
