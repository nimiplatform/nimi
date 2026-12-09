import {
  type NimiRuntimeConfigProviderStatus,
  projectNimiRuntimeHealthSummary,
  NIMI_RUNTIME_REASON_CODES,
} from '@nimiplatform/sdk/runtime';
import type { RuntimeConfigState } from './runtime-config-state-types';
import type { GetRuntimeHealthResponse } from '@nimiplatform/sdk/runtime/wire-types';
import { asNimiError } from '@nimiplatform/sdk/types';
import type { RuntimeConfigConnectorSdkService } from './runtime-config-connector-sdk-service';
import type { DesktopRendererSdkPort } from '../../renderer/sdk-port.js';

type HealthResult = {
  status: 'healthy' | 'degraded' | 'unreachable' | 'unsupported';
  detail: string;
  checkedAt: string;
};

export function normalizeRuntimeHealthResult(result: GetRuntimeHealthResponse): {
  health: HealthResult;
  normalizedStatus: NimiRuntimeConfigProviderStatus;
} {
  const projection = projectNimiRuntimeHealthSummary(result);
  const normalizedStatus = projection.normalizedStatus as NimiRuntimeConfigProviderStatus;
  return {
    health: projection.health,
    normalizedStatus,
  };
}

export async function checkLocalHealth(sdk: DesktopRendererSdkPort): Promise<{
  health: HealthResult;
  normalizedStatus: NimiRuntimeConfigProviderStatus;
}> {
  try {
    const snapshot = await sdk.runtimeHealthCoordinator().forceRefresh('local-health-check');
    if (!snapshot.runtimeHealth) {
      throw new Error(snapshot.error || snapshot.streamError || 'runtime health unavailable');
    }
    return normalizeRuntimeHealthResult(snapshot.runtimeHealth);
  } catch (error) {
    throw asNimiError(error, {
      reasonCode: NIMI_RUNTIME_REASON_CODES.RUNTIME_UNAVAILABLE,
      actionHint: 'check_runtime_daemon_health',
      source: 'runtime',
    });
  }
}

export async function checkConnectorHealth(input: {
  connector: RuntimeConfigState['connectors'][number];
  connectorSdk: RuntimeConfigConnectorSdkService;
  now: () => number;
}): Promise<{
  endpoint: string;
  configurationVersion: string;
  health: HealthResult;
  normalizedStatus: NimiRuntimeConfigProviderStatus;
}> {
  const checked = await input.connectorSdk.sdkTestConnector(input.connector.id);
  return {
    endpoint: checked.endpoint,
    configurationVersion: checked.configurationVersion,
    health: {
      status: 'healthy',
      detail: '',
      checkedAt: checked.lastCheckedAt!,
    },
    normalizedStatus: 'healthy',
  };
}
