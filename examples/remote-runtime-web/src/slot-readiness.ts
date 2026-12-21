import { isNimiSlotReady, type NimiShellSlotState } from '@nimiplatform/app-shell';

export function workspaceReadiness(write: NimiShellSlotState | null, annotate: NimiShellSlotState | null) {
  return {
    write: isNimiSlotReady(write),
    annotate: isNimiSlotReady(annotate) && annotate?.source === 'local',
  };
}
