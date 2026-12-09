import {
  type NimiRuntimeConnectorAuthMode,
  createNimiRuntimeConnectorInventoryClient,
  defaultNimiRuntimeConnectorAuthOptionForProvider,
  listNimiRuntimeConnectorAuthOptionsForProvider,
  providerToNimiRuntimeConnectorVendor,
  resolveNimiRuntimeConnectorProviderEndpoint,
  nimiRuntimeConnectorAuthProfileForId,
  nimiRuntimeConnectorToProjection,
  runtimeConnectorProjectionToNimiRuntimeConfigConnector,
  nimiRuntimeConnectorVendorToProvider,
  type NimiRuntimeConnectorAuthProfileSpec,
  type NimiRuntimeConnectorAuthOption,
  type NimiRuntimeConnectorClient,
  type NimiRuntimeConnectorModelInfo,
  type NimiRuntimeConnectorModelListOptions,
  type NimiRuntimeConnectorCatalogEntry,
  type NimiRuntimeConnectorDeleteResult,
  type NimiRuntimeConnectorProjection,
  type NimiRuntimeConnectorProjectionInput,
} from '@nimiplatform/sdk/runtime';
import { type RuntimeTypedCallOptions } from '@nimiplatform/sdk/runtime/generated';
import { type ProviderCatalogEntry, type ConnectorMediaStorageUpdate, type ConnectorSVGAuthorUpdate, type ConnectorAzureDeployments, type ConnectorBedrockInvocations } from '@nimiplatform/sdk/runtime/wire-types';
import type { ApiConnector, ApiVendor } from './runtime-config-state-types';
import type { DesktopRendererSdkPort } from '../../renderer/sdk-port.js';

const CONNECTOR_CALL_OPTIONS: RuntimeTypedCallOptions = {
  timeoutMs: 5000,
  metadata: {
    surfaceId: 'runtime.config',
  },
};

export type ApiConnectorAuthOption = {
  value: string;
  label: string;
  authMode: NimiRuntimeConnectorAuthMode;
  providerAuthProfile?: string;
};

export type ConnectorModelInfo = NimiRuntimeConnectorModelInfo;

export type RuntimeConfigConnectorSdkService = Readonly<{
  clearCaches(): void;
  sdkListProviderCatalog(): Promise<ProviderCatalogEntry[]>;
  sdkListConnectors(): Promise<ApiConnector[]>;
  sdkCreateConnector(input: {
    provider: string;
    endpoint: string;
    label: string;
    credentialValue?: string;
    authMode?: 'api_key';
    mediaStorage?: ConnectorMediaStorageUpdate;
  }): Promise<ApiConnector | null>;
  sdkUpdateConnector(input: {
    connectorId: string;
    label?: string;
    endpoint?: string;
    credentialValue?: string;
    authMode?: 'api_key';
    mediaStorage?: ConnectorMediaStorageUpdate;
    svgAuthor?: ConnectorSVGAuthorUpdate;
    azureDeployments?: ConnectorAzureDeployments;
    bedrockInvocations?: ConnectorBedrockInvocations;
  }): Promise<ApiConnector | null>;
  sdkDeleteConnector(connectorId: string): Promise<NimiRuntimeConnectorDeleteResult>;
  sdkTestConnector(connectorId: string): Promise<ApiConnector>;
  sdkListConnectorModels(connectorId: string, options?: boolean | NimiRuntimeConnectorModelListOptions): Promise<string[]>;
  sdkListConnectorCatalog(connectorId: string, options?: boolean | NimiRuntimeConnectorModelListOptions): Promise<readonly NimiRuntimeConnectorCatalogEntry[]>;
  sdkListConnectorModelDescriptors(
    connectorId: string,
    options?: boolean | NimiRuntimeConnectorModelListOptions,
  ): Promise<ConnectorModelInfo[]>;
}>;

function runtimeConnectorProjectionToApiConnector(
  connector: NimiRuntimeConnectorProjection,
): ApiConnector {
  return runtimeConnectorProjectionToNimiRuntimeConfigConnector(connector);
}

function runtimeConnectorAuthOptionToApiOption(
  option: NimiRuntimeConnectorAuthOption,
): ApiConnectorAuthOption {
  return {
    value: option.value,
    label: option.label,
    authMode: option.authMode,
    providerAuthProfile: option.providerAuthProfile,
  };
}

export function createRuntimeConfigConnectorSdkService(
  getConnectors: () => ReturnType<DesktopRendererSdkPort['connectorAdmin']>,
  onAuditDiagnostic?: () => void,
): RuntimeConfigConnectorSdkService {
  const runtimeConnectors: NimiRuntimeConnectorClient = Object.freeze({
    listProviderCatalog: (request, options) => getConnectors().listProviderCatalog(request, options),
    listConnectors: (request, options) => getConnectors().listConnectors(request, options),
    createConnector: (request, options) => getConnectors().createConnector(request, options),
    updateConnector: (request, options) => getConnectors().updateConnector(request, options),
    deleteConnector: (request, options) => getConnectors().deleteConnector(request, options),
    // The Runtime check owns a 30-second network budget. Leave time for its
    // persisted observation to return without extending ordinary local CRUD.
    testConnector: (request, options) => getConnectors().testConnector(request, { ...options, timeoutMs: 35_000 }),
    // Account-scoped model inventory can perform the same outbound lookup as
    // a connection check. Do not apply the local CRUD deadline to that read.
    listConnectorModels: (request, options) => getConnectors().listConnectorModels(request, { ...options, timeoutMs: 35_000 }),
  });
  const inventory = createNimiRuntimeConnectorInventoryClient({
    connectors: runtimeConnectors,
    onAuditDiagnostic,
    callOptions: CONNECTOR_CALL_OPTIONS,
  });

  return Object.freeze({
    clearCaches: () => inventory.clearCaches(),
    async sdkListProviderCatalog() {
      return [...await inventory.listProviderCatalog()];
    },
    async sdkListConnectors() {
      const connectors = await inventory.listConnectors();
      return connectors.map(runtimeConnectorProjectionToApiConnector);
    },
    async sdkCreateConnector(input) {
      assertRendererConnectorMutation(input);
      const connector = await inventory.createConnector(input);
      return connector ? runtimeConnectorProjectionToApiConnector(connector) : null;
    },
    async sdkUpdateConnector(input) {
      assertRendererConnectorMutation(input);
      const connector = await inventory.updateConnector(input);
      return connector ? runtimeConnectorProjectionToApiConnector(connector) : null;
    },
    async sdkDeleteConnector(connectorId) {
      return inventory.deleteConnector(connectorId);
    },
    async sdkTestConnector(connectorId) {
      return runtimeConnectorProjectionToApiConnector(await inventory.testConnector(connectorId));
    },
    async sdkListConnectorModels(connectorId, options = false) {
      return [...await inventory.listConnectorModels(connectorId, options)];
    },
    async sdkListConnectorModelDescriptors(connectorId, options = false) {
      return [...await inventory.listConnectorModelDescriptors(connectorId, options)];
    },
    sdkListConnectorCatalog: (connectorId, options = false) => inventory.listConnectorCatalog(connectorId, options),
  });
}

function assertRendererConnectorMutation(input: Readonly<Record<string, unknown>>): void {
  if (input.authMode === 'oauth_managed' || Object.hasOwn(input, 'credentialJson')) {
    throw new Error('Managed OAuth credential custody requires the Desktop native host.');
  }
}

export function resolveProviderEndpoint(
  provider: string,
  catalog: ProviderCatalogEntry[],
): string {
  return resolveNimiRuntimeConnectorProviderEndpoint(provider, catalog);
}

export function providerToVendor(provider: string): ApiVendor {
  return providerToNimiRuntimeConnectorVendor(provider) as ApiVendor;
}

export function vendorToProvider(vendor: ApiVendor): string {
  return nimiRuntimeConnectorVendorToProvider(vendor);
}

export function connectorAuthProfileForId(profileId: string | undefined): NimiRuntimeConnectorAuthProfileSpec | null {
  return nimiRuntimeConnectorAuthProfileForId(profileId);
}

export function listConnectorAuthOptionsForProvider(
  provider: string,
  catalog?: ProviderCatalogEntry[],
): ApiConnectorAuthOption[] {
  return listNimiRuntimeConnectorAuthOptionsForProvider(provider, catalog).map(runtimeConnectorAuthOptionToApiOption);
}

export function defaultConnectorAuthOptionForProvider(
  provider: string,
  catalog?: ProviderCatalogEntry[],
): ApiConnectorAuthOption {
  return runtimeConnectorAuthOptionToApiOption(defaultNimiRuntimeConnectorAuthOptionForProvider(provider, catalog));
}

export function sdkConnectorToApiConnector(
  connector: NimiRuntimeConnectorProjectionInput,
  providerCatalog: ProviderCatalogEntry[],
  models?: string[],
): ApiConnector {
  return runtimeConnectorProjectionToApiConnector(
    nimiRuntimeConnectorToProjection(connector, providerCatalog, models),
  );
}
