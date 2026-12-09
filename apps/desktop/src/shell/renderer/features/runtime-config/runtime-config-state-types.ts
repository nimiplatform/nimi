import { createNimiClientId } from '@nimiplatform/sdk';
import type { TFunction } from 'i18next';
import {
  createNimiRuntimeConfigConnectorDraft,
  normalizeNimiRuntimeConfigConnectorProjection,
  type NimiRuntimeConfigConnectorProjection,
  type NimiRuntimeConfigProviderStatus,
} from '@nimiplatform/sdk/runtime';

type ModelSource = 'local' | 'cloud';
/** Runtime top-level destinations after the four-navigation hard cut. */
export type RuntimePageId =
  | 'aiSettings'
  | 'modelLibrary'
  | 'cloudServices'
  | 'externalExecutors'
  | 'advancedDiagnostics';
/** Sub-panes of the Advanced & Diagnostics page; deep-linkable from other surfaces. */
export type RuntimeAdvancedDiagnosticsPane = 'services' | 'activity' | 'access' | 'data';
type RuntimeUiMode = 'simple' | 'advanced';
export type ApiVendor = string;
export type RuntimeConfigActionFocus =
  | {
    page: 'cloudServices';
    action: 'add-connector';
    focus: 'runtime-config-action-focus.cloud-connector-draft';
  }
  | {
    page: 'aiSettings';
    action: 'open-saved-configs';
    focus: 'runtime-config-action-focus.saved-configs';
  }
  | {
    page: 'modelLibrary';
    action: 'install-model';
    focus: 'runtime-config-action-focus.model-library-install';
  }
  | {
    page: 'modelLibrary';
    action: 'import-model-files';
    focus: 'runtime-config-action-focus.model-library-import';
  }
  | {
    page: 'modelLibrary';
    action: 'manage-model-files';
    focus: 'runtime-config-action-focus.model-library-files';
  };

type LocalServiceState = {
  status: NimiRuntimeConfigProviderStatus;
  lastCheckedAt: string | null;
  lastDetail: string;
};

export type ApiConnector = NimiRuntimeConfigConnectorProjection;

export type RuntimeConfigState = {
  version: 16;
  diagnosticsCollapsed: boolean;
  selectedSource: ModelSource;
  uiMode: RuntimeUiMode;
  local: LocalServiceState;
  connectors: ApiConnector[];
};

export function normalizeModelSource(value: unknown): ModelSource {
  return value === 'cloud' ? 'cloud' : 'local';
}

export function normalizeRuntimeUiMode(value: unknown): RuntimeUiMode {
  return value === 'advanced' ? 'advanced' : 'simple';
}

export function runtimeStatusText(status: NimiRuntimeConfigProviderStatus): string {
  if (status === 'healthy') return 'Ready';
  if (status === 'degraded') return 'Degraded';
  if (status === 'unreachable') return 'Unreachable';
  if (status === 'unsupported') return 'Unsupported';
  return 'Not checked';
}

export function localizedRuntimeStatusText(status: NimiRuntimeConfigProviderStatus, t: TFunction): string {
  if (status === 'healthy') return t('runtimeConfig.common.statusHealthy', { defaultValue: runtimeStatusText(status) });
  if (status === 'degraded') return t('runtimeConfig.common.statusDegraded', { defaultValue: runtimeStatusText(status) });
  if (status === 'unreachable') return t('runtimeConfig.common.statusUnreachable', { defaultValue: runtimeStatusText(status) });
  if (status === 'unsupported') return t('runtimeConfig.common.statusUnsupported', { defaultValue: runtimeStatusText(status) });
  return t('runtimeConfig.common.statusNotChecked', { defaultValue: runtimeStatusText(status) });
}

export function createConnectorDraft(vendor: ApiVendor = 'custom', label?: string): ApiConnector {
  return createNimiRuntimeConfigConnectorDraft({ id: createNimiClientId('connector'), vendor, label });
}

export function normalizeConnectorDraft(raw: Partial<ApiConnector>): ApiConnector {
  return normalizeNimiRuntimeConfigConnectorProjection({
    ...raw,
    id: raw.id || createNimiClientId('connector'),
  });
}
