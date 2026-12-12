import type { NimiShellSlotState } from '@nimiplatform/app-shell';

const CONFIGURED_SLOT_POSTURES = new Set([
  'local-configured',
  'cloud-configured',
  'external-configured',
]);

export function isWriteSlotReady(
  slot: Pick<NimiShellSlotState, 'posture'> | null | undefined,
): boolean {
  return Boolean(slot && CONFIGURED_SLOT_POSTURES.has(slot.posture));
}

export function isLocalOnlySlotReady(
  slot: Pick<NimiShellSlotState, 'posture'> | null | undefined,
): boolean {
  return slot?.posture === 'local-configured';
}
