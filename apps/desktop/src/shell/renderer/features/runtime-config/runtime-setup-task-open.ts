import type { NimiMachineLoadout, NimiRuntimeLocalVerifiedAssetDescriptor } from '@nimiplatform/sdk/runtime';
import type { NimiJsonObject } from '@nimiplatform/sdk/contracts';
import {
  runtimeSetupOwnerRouteKey,
  type RuntimeSetupTask,
  type RuntimeSetupTaskSource,
  type RuntimeSetupTaskStore,
} from './runtime-setup-task-store.js';
import { validateHomeDestination, type HomeDestination, type HomeNavigation } from '../../app-shell/providers/home-navigation.js';

/**
 * Consumer entry helper: Apps/Chat open (or reuse) a setup task for the exact
 * owner, slot and capability. A catalog entry additionally matches its cloud intent,
 * preserving unrelated drafts when the user chooses a different model.
 */
// @nimi-authority: rule.nimi.desktop.ai-consumption.r026

export type RuntimeSetupTaskOpenSource = RuntimeSetupTaskSource & {
  readonly kind: 'app' | 'local-agent';
};

/** Catalog hints only; the setup must still resolve the owner's exact options. */
export type RuntimeSetupTaskCloudCatalogEntry = {
  readonly connectorId: string;
  readonly providerModelId: string;
};

/** Reopen only the original saved model setup, never another task for the same capability. */
export function openSavedLoadoutSetup(
  store: RuntimeSetupTaskStore,
  source: RuntimeSetupTaskSource,
  loadout: NimiMachineLoadout,
  catalog: readonly NimiRuntimeLocalVerifiedAssetDescriptor[],
  preferredOffers?: Readonly<Record<string, string>>,
): string {
  const requested = Object.entries(preferredOffers ?? {});
  const existing = [...store.getSnapshot().tasks].reverse().find(task =>
    task.capabilityContract === loadout.capabilityContract && task.candidateLoadoutId === loadout.loadoutId
    && task.candidateRevisionBaseline === loadout.revision && !task.supersededBy
    && !['done', 'stopped', 'prepared'].includes(task.status) && !task.draft?.profileUseId
    && task.source.returnFocus === source.returnFocus
    && runtimeSetupOwnerRouteKey(task.source) === runtimeSetupOwnerRouteKey(source)
    && Object.keys(task.draft?.preferredOffers ?? {}).length === requested.length
    && requested.every(([slot, offer]) => task.draft?.preferredOffers?.[slot] === offer));
  if (existing) return existing.taskId;

  const task = store.createTask({ source, capabilityContract: loadout.capabilityContract });
  const pendingAxes = loadout.modelAxes.flatMap(axis => {
    if (axis.resolution !== 'unresolved' || !axis.expectedContentId || preferredOffers?.[axis.slotId]) return [];
    const matches = catalog.filter(item => item.contentId === axis.expectedContentId);
    const descriptor = matches.length === 1 ? matches[0] : undefined;
    return [{
      slotId: axis.slotId, contentId: axis.expectedContentId,
      ...(descriptor ? { templateId: descriptor.templateId, expectedHash: descriptor.hashes[descriptor.entry],
        source: { repo: descriptor.repo, revision: descriptor.revision, file: descriptor.entry } } : {}),
    }];
  });
  store.updateTask(task.taskId, () => ({
    candidateLoadoutId: loadout.loadoutId,
    candidateRevisionBaseline: loadout.revision,
    nextAction: 'review-preparation',
    draft: {
      route: 'local', recipeId: loadout.recipeId, options: loadout.options as NimiJsonObject,
      axes: loadout.modelAxes.filter(axis => axis.modelAssetId && axis.expectedContentId)
        .map(({ slotId, modelAssetId, expectedContentId }) => ({ slotId, modelAssetId, expectedContentId })),
      ...(pendingAxes.length ? { pendingAxes } : {}),
      ...(preferredOffers ? { preferredOffers } : {}),
    },
  }));
  return task.taskId;
}

function taskIsOpenable(task: RuntimeSetupTask): boolean {
  return task.status !== 'done' && task.status !== 'failed' && task.status !== 'stopped';
}

/** Finds a live task for the same capability and account-scoped owner record. */
// @nimi-authority: rule.nimi.desktop.ai-consumption.cloud-services-workspace
export function findReusableRuntimeSetupTask(
  store: RuntimeSetupTaskStore,
  input: {
    readonly capabilityContract: string;
    readonly source: RuntimeSetupTaskOpenSource;
    readonly cloudCatalogEntry?: RuntimeSetupTaskCloudCatalogEntry;
  },
): RuntimeSetupTask | null {
  const ownerKey = runtimeSetupOwnerRouteKey(input.source);
  const candidates = store.getSnapshot().tasks.filter((task) => (
    task.capabilityContract === input.capabilityContract
    && taskIsOpenable(task)
    && !task.supersededBy
    && runtimeSetupOwnerRouteKey(task.source) === ownerKey
    // A Profile-use member opens its whole preparation group. Never hand a
    // cloud catalog choice to that group or overwrite its saved draft.
    && (!input.cloudCatalogEntry || (
      !task.draft?.profileUseId
      && task.draft?.route === 'cloud'
      && task.draft.cloudConnectorRef === input.cloudCatalogEntry.connectorId
      && task.draft.cloudTargetSearch === input.cloudCatalogEntry.providerModelId
    ))
  ));
  if (candidates.length === 0) return null;
  // Newest first: the latest task for the same owner wins the reuse.
  return candidates.sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null;
}

/**
 * Reuses a live task or creates a new one, then hands the task id to the
 * caller's navigation. Returns the task id and whether it was reused.
 */
export function openOrCreateRuntimeSetupTask(
  store: RuntimeSetupTaskStore,
  input: {
    readonly capabilityContract: string;
    readonly source: RuntimeSetupTaskOpenSource;
    readonly cloudCatalogEntry?: RuntimeSetupTaskCloudCatalogEntry;
    readonly openTask: (taskId: string) => void;
  },
): { readonly taskId: string; readonly reused: boolean } {
  const existing = findReusableRuntimeSetupTask(store, input);
  if (existing) {
    if (existing.source.returnFocus !== input.source.returnFocus) {
      store.updateTask(existing.taskId, task => ({ source: { ...task.source, returnFocus: input.source.returnFocus } }));
    }
    input.openTask(existing.taskId);
    return { taskId: existing.taskId, reused: true };
  }
  const task = store.createTask({
    capabilityContract: input.capabilityContract,
    source: { ...input.source },
  });
  const { cloudCatalogEntry } = input;
  if (cloudCatalogEntry) {
    store.updateTask(task.taskId, () => ({ draft: {
      route: 'cloud',
      cloudConnectorRef: cloudCatalogEntry.connectorId,
      cloudTargetSearch: cloudCatalogEntry.providerModelId,
    } }));
  }
  input.openTask(task.taskId);
  return { taskId: task.taskId, reused: false };
}

export type RuntimeSetupReturnTarget =
  | { readonly kind: 'destination'; readonly destination: HomeDestination }
  | { readonly kind: 'tab'; readonly tab: 'apps' | 'contacts' }
  | { readonly kind: 'runtime' }
  | null;

/** Prepare an entry's source without letting its late result take navigation. */
export async function openRuntimeSetupTaskFromEntry(store: RuntimeSetupTaskStore, input: {
  navigation: HomeNavigation;
  capabilityContract: string;
  cloudCatalogEntry?: RuntimeSetupTaskCloudCatalogEntry;
  loadSource: (destination: HomeDestination) => Promise<RuntimeSetupTaskOpenSource>;
  openTask: (taskId: string) => void;
}) {
  const origin = input.navigation.getSnapshot();
  let left = false;
  const current = () => {
    const next = input.navigation.getSnapshot();
    return store.isCurrent() && !left && next.generation === origin.generation && next.current === origin.current;
  };
  // Back may restore the same history entry. Remember that this operation
  // already lost its page, without adding a second navigation generation.
  const unsubscribe = input.navigation.subscribe(() => { if (!current()) left = true; });
  try {
    const source = await input.loadSource(origin.current.destination);
    if (!current()) return null;
    return openOrCreateRuntimeSetupTask(store, { ...input, source });
  } catch (error) { if (current()) throw error; return null; }
  finally { unsubscribe(); }
}

/**
 * Resolves the navigation-only return handle recorded on the task source to
 * an existing tab/focus mechanism. The handle grants no authority; unknown
 * handles resolve to staying on the Runtime surface.
 */
export function resolveRuntimeSetupReturnTarget(returnFocus: string | undefined): RuntimeSetupReturnTarget {
  const value = (returnFocus ?? '').trim();
  if (!value) return null;
  if (value.startsWith('home:')) {
    try {
      const destination = validateHomeDestination(JSON.parse(decodeURIComponent(value.slice(5))));
      return { kind: 'destination', destination };
    }
    catch { return null; }
  }
  if (value === 'apps' || value.startsWith('app:') || value.startsWith('apps:')) {
    return { kind: 'tab', tab: 'apps' };
  }
  if (value === 'contacts') {
    return { kind: 'tab', tab: 'contacts' };
  }
  if (value.startsWith('runtime')) {
    return { kind: 'runtime' };
  }
  return null;
}



/** Finish this setup detour through the existing navigation owner. */
export async function returnFromRuntimeSetup(navigation: HomeNavigation, destination: HomeDestination) {
  while (navigation.getSnapshot().current.destination.id === 'runtime' && navigation.getSnapshot().canGoBack) {
    const result = await navigation.back();
    if (result.status !== 'committed') return result;
  }
  return navigation.getSnapshot().current.destination.id === destination.id
    ? navigation.replace(destination) : navigation.push(destination);
}
