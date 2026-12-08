/**
 * Save a Local `text.generate` intent for a named AI slot in this App.
 *
 * AIConfig is keyed per `(app, slotId)` (defaulting to `"main"`): an overwrite
 * replaces every capability in that slot, so keep the ones the slot already has.
 * The intent names no model, connector or machine selection; Runtime captures
 * the machine-selected Loadout at submission. A revision conflict means another
 * writer saved first.
 */

import type {
  NimiAIConfigOverwriteResult,
  NimiLocalAppClient,
  NimiPortableAppAIConfigIntent,
} from '@nimiplatform/sdk';

export async function useLocalTextGeneration(
  client: NimiLocalAppClient,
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
  const result = await client.aiConfig.overwrite({
    slotId,
    expectedRevision: current.revision,
    capabilities: [...otherCapabilities, textGeneration],
  });
  // On `conflict`, show `result.config` to the owner and let them decide again;
  // do not retry blindly with the newer revision.
  return result;
}
