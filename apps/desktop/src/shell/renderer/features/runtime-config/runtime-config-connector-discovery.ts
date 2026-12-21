import {
  type NimiRuntimeConfigProviderStatus,
  projectNimiRuntimeHealthSummary,
} from '@nimiplatform/sdk/runtime';
import type { RuntimeConfigState } from './runtime-config-state-types';
import type { GetRuntimeHealthResponse } from '@nimiplatform/sdk/runtime/wire-types';
import type { RuntimeConfigConnectorSdkService } from './runtime-config-connector-sdk-service';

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
