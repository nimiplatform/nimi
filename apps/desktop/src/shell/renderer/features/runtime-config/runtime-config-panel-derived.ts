import { type NimiRuntimeConfigProviderStatus } from '@nimiplatform/sdk/runtime';
import { useMemo } from 'react';
import { type RuntimeConfigState } from './runtime-config-state-types';
import {
  selectFilteredConnectorModelsV11,
  selectOrderedConnectorsV11,
} from './runtime-config-selectors-v11';

export type RuntimeConfigPanelDerivedModel = {
  selectedConnector: RuntimeConfigState['connectors'][number] | null;
  orderedConnectors: RuntimeConfigState['connectors'];
  filteredConnectorModels: string[];
  runtimeStatus: NimiRuntimeConfigProviderStatus | null;
};

export function useRuntimeConfigPanelDerived(input: {
  state: RuntimeConfigState | null;
  connectorModelQuery: string;
  selectedConnectorId?: string;
}): RuntimeConfigPanelDerivedModel {
  const selectedConnector = input.state
    ? (input.selectedConnectorId ? input.state.connectors.find(connector => connector.id === input.selectedConnectorId) ?? null : input.state.connectors[0] ?? null)
    : null;

  const orderedConnectors = useMemo(
    () => selectOrderedConnectorsV11(input.state),
    [input.state],
  );

  const filteredConnectorModels = useMemo(
    () => selectFilteredConnectorModelsV11(selectedConnector, input.connectorModelQuery),
    [input.connectorModelQuery, selectedConnector],
  );

  const runtimeStatus: NimiRuntimeConfigProviderStatus | null = input.state
    ? (input.state.local.status === 'healthy' ? 'healthy' : (selectedConnector?.status || input.state.local.status))
    : null;

  return {
    selectedConnector,
    orderedConnectors,
    filteredConnectorModels,
    runtimeStatus,
  };
}
