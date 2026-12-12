import { getNimiShell, type NimiDeclaredAiSlot } from '@nimiplatform/app-shell';

import { labCapabilities, labModelConfigCapabilityContracts } from './lab-capabilities.js';
import { isLabLocalRouteOnlyCapability } from './lab-only/capability-test-descriptors.js';

export const LAB_AI_CONFIG_RECORD_SLOT_ID = 'main';

export function buildLabShellAiSlots(
  translate: (key: string) => string,
): readonly NimiDeclaredAiSlot[] {
  return Object.freeze(
    labModelConfigCapabilityContracts.map((capabilityContract) => {
      const descriptor = labCapabilities.find(
        (entry) => entry.capabilityContract === capabilityContract,
      );
      const localOnly = isLabLocalRouteOnlyCapability(capabilityContract);
      return Object.freeze({
        slotId: capabilityContract,
        recordSlotId: LAB_AI_CONFIG_RECORD_SLOT_ID,
        capabilityContract,
        label: descriptor ? translate(descriptor.labelKey) : capabilityContract,
        required: false,
        ...(localOnly ? { localOnly: true } : {}),
      });
    }),
  );
}

export function openLabModelSettings(capabilityContract?: string): boolean {
  const shell = getNimiShell();
  if (!shell) return false;
  const normalized = capabilityContract?.trim();
  const slotId =
    normalized && labModelConfigCapabilityContracts.includes(normalized)
      ? normalized
      : undefined;
  shell.openCenter(slotId ? { section: 'models', slotId } : { section: 'models' });
  return true;
}
