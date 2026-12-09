import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import type { ConnectorCheckIdentity } from './runtime-config-connector-test-command.js';
import type { RuntimeConfigState } from './runtime-config-state-types';

export type RuntimeConfigPanelStateModel = {
  state: RuntimeConfigState | null;
  setState: Dispatch<SetStateAction<RuntimeConfigState | null>>;
  hydrated: boolean;
  setHydrated: Dispatch<SetStateAction<boolean>>;
  showCloudApiKey: boolean;
  setShowCloudApiKey: Dispatch<SetStateAction<boolean>>;
  connectorModelQuery: string;
  setConnectorModelQuery: Dispatch<SetStateAction<string>>;
  vaultEntryCount: number;
  setVaultEntryCount: Dispatch<SetStateAction<number>>;
  vaultVersion: number;
  setVaultVersion: Dispatch<SetStateAction<number>>;
  checkingConnector: ConnectorCheckIdentity | null;
  setCheckingConnector: Dispatch<SetStateAction<ConnectorCheckIdentity | null>>;
  checkingHealth: boolean;
  setCheckingHealth: Dispatch<SetStateAction<boolean>>;
  updateState: (updater: (prev: RuntimeConfigState) => RuntimeConfigState) => void;
};

export function useRuntimeConfigPanelState(): RuntimeConfigPanelStateModel {
  const [state, setState] = useState<RuntimeConfigState | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [showCloudApiKey, setShowCloudApiKey] = useState(false);
  const [connectorModelQuery, setConnectorModelQuery] = useState('');
  const [vaultEntryCount, setVaultEntryCount] = useState(0);
  const [vaultVersion, setVaultVersion] = useState(0);
  const [checkingConnector, setCheckingConnector] = useState<ConnectorCheckIdentity | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const updateState = useCallback((updater: (prev: RuntimeConfigState) => RuntimeConfigState) => {
    setState((prev) => (prev ? updater(prev) : prev));
  }, []);

  return {
    state,
    setState,
    hydrated,
    setHydrated,
    showCloudApiKey,
    setShowCloudApiKey,
    connectorModelQuery,
    setConnectorModelQuery,
    vaultEntryCount,
    setVaultEntryCount,
    vaultVersion,
    setVaultVersion,
    checkingConnector,
    setCheckingConnector,
    checkingHealth,
    setCheckingHealth,
    updateState,
  };
}
