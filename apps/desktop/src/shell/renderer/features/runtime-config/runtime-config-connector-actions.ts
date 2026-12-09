import {
  type ApiConnector,
  type RuntimeConfigState,
} from './runtime-config-state-types';

export function addConnectorToState(
  prev: RuntimeConfigState,
  connector: ApiConnector,
): RuntimeConfigState {
  return {
    ...prev,
    connectors: [...prev.connectors, connector],
  };
}

export function replaceConnectorsInState(
  prev: RuntimeConfigState,
  connectors: ApiConnector[],
): RuntimeConfigState {
  // Runtime owns persisted observations and their invalidation. An absent
  // result must never revive an older renderer-local check after token changes.
  return {
    ...prev,
    connectors,
  };
}

export function removeConnectorFromState(prev: RuntimeConfigState, connectorId: string | null): RuntimeConfigState {
  if (!connectorId) return prev;
  return { ...prev, connectors: prev.connectors.filter(connector => connector.id !== connectorId) };
}

export function updateConnectorField(
  prev: RuntimeConfigState,
  connectorId: string | null,
  patch: Partial<RuntimeConfigState['connectors'][number]>,
): RuntimeConfigState {
  if (!connectorId) return prev;
  return {
    ...prev,
    connectors: prev.connectors.map((connector) => (
      connector.id === connectorId ? { ...connector, ...patch } : connector
    )),
  };
}
