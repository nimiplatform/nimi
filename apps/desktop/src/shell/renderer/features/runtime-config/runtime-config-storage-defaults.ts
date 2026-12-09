import type { RuntimeConfigState } from './runtime-config-state-types';

export const RUNTIME_CONFIG_STORAGE_KEY_V16 = 'nimi:runtime-config:v16';

export type StoredStateV11 = {
  version: 16;
  diagnosticsCollapsed: boolean;
  uiMode: RuntimeConfigState['uiMode'];
  selectedSource: RuntimeConfigState['selectedSource'];
  local: RuntimeConfigState['local'];
};

export function createDefaultStateV11(): RuntimeConfigState {
  return {
    version: 16,
    diagnosticsCollapsed: true,
    uiMode: 'simple',
    selectedSource: 'local',
    local: {
      status: 'idle',
      lastCheckedAt: null,
      lastDetail: '',
    },
    connectors: [],
  };
}
