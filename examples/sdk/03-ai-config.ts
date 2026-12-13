/**
 * AI slot posture, Nimi Center handoff, seeding, option discovery, and AIConfig.
 *
 * In Nimi Apps, Nimi Center (`<nimi-shell>`, `<nimi-model-pill slot-id="...">`,
 * `shell.openCenter({ section: 'models', slotId })`) owns model-selection UI.
 * Check slot posture and hand off to Nimi Center first; use `client.aiConfig`
 * directly only for seeding account defaults, inspecting options, or persisting
 * an explicit route intent with optimistic revision checking.
 */

import type {
  NimiAIConfigOptionsResult,
  NimiAIConfigOverwriteResult,
  NimiAIConfigSeedResult,
  NimiPortableAppAIConfigIntent,
} from '@nimiplatform/sdk';
import type { ModelConfigCapabilityPosture } from '@nimiplatform/sdk/ai';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

/** Structural subset of `NimiShellElement` from `@nimiplatform/app-shell`. */
export type NimiCenterShell = {
  getSlotState(slotId: string): {
    readonly slotId: string;
    readonly source: 'local' | 'local-service' | 'cloud' | 'unset';
    readonly posture: string;
  } | null;
  openCenter(target?: { readonly section: 'models'; readonly slotId?: string }): void;
};

// #region slot-posture
const CONFIGURED_SLOT_POSTURES: ReadonlySet<ModelConfigCapabilityPosture> = new Set([
  'local-configured',
  'cloud-configured',
  'external-configured',
]);

/**
 * Check whether an AI slot has a configured route before running inference.
 * Configured means a Local, Cloud, or Local-Service route is selected in
 * Nimi Center (not that inference has already succeeded).
 * If the slot is unset, missing, blocked, or unavailable, open Nimi Center.
 */
export function ensureSlotReady(shell: NimiCenterShell, slotId = 'main'): boolean {
  const slot = shell.getSlotState(slotId);
  if (
    !slot
    || slot.source === 'unset'
    || !CONFIGURED_SLOT_POSTURES.has(slot.posture as ModelConfigCapabilityPosture)
  ) {
    shell.openCenter({ section: 'models', slotId });
    return false;
  }
  return true;
}
// #endregion slot-posture

// #region seed-defaults
/**
 * Seed empty declared slots from the user's Account Default in Runtime.
 * Already-configured slots are left untouched.
 */
export async function seedTextSlotFromAccountDefault(
  client: NimiAppRuntimeClient,
  slotId = 'main',
): Promise<NimiAIConfigSeedResult> {
  return client.aiConfig.seedFromAccountDefault({
    slots: [{ slotId, capabilityContracts: ['text.generate'] }],
  });
}
// #endregion seed-defaults

// #region list-options
/**
 * Inspect prepared Local Loadouts and configured Cloud Connectors for a
 * capability without reading credentials or raw provider config.
 */
export async function listSlotModelOptions(
  client: NimiAppRuntimeClient,
  capabilityContract = 'text.generate',
): Promise<{
  readonly localLoadouts: NimiAIConfigOptionsResult;
  readonly cloudConnectors: NimiAIConfigOptionsResult;
}> {
  const [localLoadouts, cloudConnectors] = await Promise.all([
    client.aiConfig.listOptions({ kind: 'local-loadouts', capabilityContract }),
    client.aiConfig.listOptions({ kind: 'cloud-connectors', capabilityContract }),
  ]);
  return { localLoadouts, cloudConnectors };
}
// #endregion list-options

// #region overwrite-slot
/**
 * Save a Local `text.generate` intent for a named AI slot in this App.
 *
 * AIConfig is keyed per `(app, slotId)` (defaulting to `"main"`): an overwrite
 * replaces every capability in that slot, so keep the ones the slot already has.
 * Pass `expectedRevision` for optimistic concurrency; on `conflict`, surface
 * `result.config` to the owner instead of blindly retrying.
 */
export async function useLocalTextGeneration(
  client: NimiAppRuntimeClient,
  slotId = 'main',
): Promise<NimiAIConfigOverwriteResult> {
  const current = await client.aiConfig.get({ slotId });
  const textGeneration: NimiPortableAppAIConfigIntent = {
    capabilityContract: 'text.generate',
    requiredFeatures: [],
    route: { oneofKind: 'local', local: {} },
  };
  const otherCapabilities = (current.config?.capabilities ?? [])
    .filter((capability) => capability.capabilityContract !== textGeneration.capabilityContract);
  return client.aiConfig.overwrite({
    slotId,
    expectedRevision: current.revision,
    capabilities: [...otherCapabilities, textGeneration],
  });
}
// #endregion overwrite-slot
