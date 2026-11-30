import { projectNimiRuntimeHealthStatusName } from '@nimiplatform/sdk/runtime';
import type { GetRuntimeHealthResponse } from '@nimiplatform/sdk/runtime/wire-types';

export type HomeRuntimeState = 'checking' | 'ready' | 'attention' | 'unavailable';

export function homeRuntimeState(health: {
  isPending: boolean;
  isError: boolean;
  data: Pick<GetRuntimeHealthResponse, 'status'> | undefined;
}): HomeRuntimeState {
  if (health.isError) return 'unavailable';
  if (health.isPending || !health.data) return 'checking';
  return projectNimiRuntimeHealthStatusName(health.data.status) === 'READY' ? 'ready' : 'attention';
}

// CPU and disk at or above these are tinted as a warning. Memory is tinted only
// when the OS itself reports pressure: its share also counts cache the system
// can reclaim. No advice text: Home has no action that would relieve the
// pressure, so it only points at diagnostics.
export const HOME_RESOURCE_WARN_PERCENT = { cpu: 90, disk: 90 } as const;
