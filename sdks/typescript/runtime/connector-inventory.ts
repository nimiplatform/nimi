import {
  ConnectorAuthKind,
  ConnectorKind,
  ConnectorModelListMode,
  ConnectorOwnerType,
  ConnectorStatus,
  type Connector,
  type ConnectorMediaStorageUpdate,
  type ConnectorSVGAuthorUpdate,
  type ConnectorAzureDeployments,
  type ConnectorBedrockInvocations,
  type ErrorInfo,
  type ConnectorModelDescriptor,
  type ProviderCatalogEntry,
  type RuntimeTypedCallOptions,
  type RuntimeTypedClient,
} from '../core-generated/runtime-typed-client';
import {
  projectCloudModelTargetSource,
  projectVerificationState,
  toRuntimeConnectorModelListMode,
  type NimiCloudModelTargetSource,
  type NimiConnectorModelListMode,
  type NimiVerificationState,
} from '../core/ai/capability-profile.js';
import { createNimiError } from '../types';
import {
  CONNECTOR_AUTH_PROFILES,
  type ConnectorAuthProfileSpec,
} from './connector-auth-profiles.generated.js';
import {
  nimiRuntimeConfigConnectorVendorLabel,
  type NimiRuntimeConnectorAuthMode,
  type NimiRuntimeConnectorProjection,
  type NimiRuntimeConnectorScope,
} from './config-projections';
import {
  NIMI_RUNTIME_REASON_CODES,
  normalizeNimiRuntimeReasonCode,
} from './reason-messages';

const DEFAULT_CONNECTOR_MODELS_PAGE_SIZE = 200;
const DEFAULT_CONNECTOR_MODELS_MAX_PAGES = 200;
const DEFAULT_PROVIDER_CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_CONNECTOR_LIST_CACHE_TTL_MS = 15 * 1000;
const DEFAULT_CONNECTOR_MODEL_CACHE_TTL_MS = 30 * 1000;

export type NimiRuntimeConnectorAuthProfileSpec = ConnectorAuthProfileSpec;

export const NIMI_RUNTIME_CONNECTOR_AUTH_PROFILES: Readonly<Record<string, NimiRuntimeConnectorAuthProfileSpec>> =
  CONNECTOR_AUTH_PROFILES;

export interface NimiRuntimeConnectorAuthOption {
  readonly value: string;
  readonly label: string;
  readonly authMode: NimiRuntimeConnectorAuthMode;
  readonly providerAuthProfile?: string;
}

export interface NimiRuntimeProviderCapabilityDialects {
  readonly capabilityContract: string;
  readonly wireDialects: readonly string[];
}

export interface NimiRuntimeConnectorModelListOptions {
  readonly mode?: NimiConnectorModelListMode;
  readonly forceRefresh?: boolean;
}

export interface NimiRuntimeConnectorModelInfo {
  readonly modelLabel: string;
  readonly provider: string;
  readonly providerModelId: string;
  readonly capabilities: readonly string[];
  readonly targetSource?: NimiCloudModelTargetSource;
  readonly verificationState?: NimiVerificationState;
  readonly defaultWireDialectByCapability: Readonly<Record<string, string>>;
  readonly selectableDialects: readonly NimiRuntimeProviderCapabilityDialects[];
  readonly contextWindowTokens?: number;
}

/** Runtime catalog facts for browsing, independently of a connection diagnostic. */
export interface NimiRuntimeConnectorCatalogEntry extends NimiRuntimeConnectorModelInfo {
  readonly available: boolean;
}

export interface NimiRuntimeConnectorProjectionInput {
  readonly connectorId: string;
  readonly provider: string;
  readonly endpoint: string;
  readonly label: string;
  readonly hasCredential: boolean;
  readonly mediaStorage?: Connector['mediaStorage'];
  readonly svgAuthor?: Connector['svgAuthor'];
  readonly azureDeployments?: Connector['azureDeployments'];
  readonly bedrockInvocations?: Connector['bedrockInvocations'];
  readonly authKind?: ConnectorAuthKind;
  readonly providerAuthProfile?: string;
  readonly oauthRegistration?: { readonly accountLabel?: string };
  readonly ownerType: ConnectorOwnerType;
  readonly ownerId?: string;
  readonly kind: ConnectorKind;
  readonly status: ConnectorStatus;
  readonly lastCheck?: Connector['lastCheck'];
  readonly updatedAt?: Connector['updatedAt'];
}

export type NimiRuntimeConnectorClient = Pick<
  RuntimeTypedClient,
  | 'listProviderCatalog'
  | 'listConnectors'
  | 'createConnector'
  | 'updateConnector'
  | 'deleteConnector'
  | 'testConnector'
  | 'listConnectorModels'
>;

export interface NimiRuntimeConnectorInventoryClientOptions {
  /** Receives a committed mutation whose audit record could not be saved. */
  readonly onAuditDiagnostic?: (diagnostic: ErrorInfo) => void;
  readonly connectors: NimiRuntimeConnectorClient | (() => NimiRuntimeConnectorClient);
  readonly callOptions?: RuntimeTypedCallOptions;
  readonly modelPageSize?: number;
  readonly maxModelPages?: number;
  readonly providerCatalogCacheTtlMs?: number;
  readonly connectorListCacheTtlMs?: number;
  readonly connectorModelCacheTtlMs?: number;
  readonly now?: () => number;
}

export interface NimiRuntimeConnectorDeleteResult {
  /** Runtime's typed follow-up for a committed deletion, such as an unconfirmed ChatGPT plan sign-out. */
  readonly actionHint: string | null;
}

export interface NimiRuntimeConnectorInventoryClient {
  clearCaches(): void;
  listProviderCatalog(): Promise<readonly ProviderCatalogEntry[]>;
  listConnectors(): Promise<readonly NimiRuntimeConnectorProjection[]>;
  createConnector(input: {
    readonly provider: string;
    readonly endpoint: string;
    readonly label: string;
    readonly credentialValue?: string;
    readonly authMode?: 'api_key';
    readonly mediaStorage?: ConnectorMediaStorageUpdate;
  }): Promise<NimiRuntimeConnectorProjection | null>;
  updateConnector(input: {
    readonly connectorId: string;
    readonly label?: string;
    readonly endpoint?: string;
    readonly credentialValue?: string;
    readonly authMode?: 'api_key';
    readonly mediaStorage?: ConnectorMediaStorageUpdate;
    readonly svgAuthor?: ConnectorSVGAuthorUpdate;
    readonly azureDeployments?: ConnectorAzureDeployments;
    readonly bedrockInvocations?: ConnectorBedrockInvocations;
  }): Promise<NimiRuntimeConnectorProjection | null>;
  deleteConnector(connectorId: string): Promise<NimiRuntimeConnectorDeleteResult>;
  testConnector(connectorId: string): Promise<NimiRuntimeConnectorProjection>;
  listConnectorModels(
    connectorId: string,
    options?: boolean | NimiRuntimeConnectorModelListOptions,
  ): Promise<readonly string[]>;
  listConnectorCatalog(
    connectorId: string,
    options?: boolean | NimiRuntimeConnectorModelListOptions,
  ): Promise<readonly NimiRuntimeConnectorCatalogEntry[]>;
  listConnectorModelDescriptors(
    connectorId: string,
    options?: boolean | NimiRuntimeConnectorModelListOptions,
  ): Promise<readonly NimiRuntimeConnectorModelInfo[]>;
}

function cloneProviderCatalog(catalog: readonly ProviderCatalogEntry[]): ProviderCatalogEntry[] {
  return catalog.map((entry) => ({
    ...entry,
    defaultWireDialectByCapability: { ...(entry.defaultWireDialectByCapability ?? {}) },
    selectableDialects: (entry.selectableDialects ?? []).map((item) => ({
      capabilityContract: item.capabilityContract,
      wireDialects: [...item.wireDialects],
    })),
  }));
}

function projectSvgAuthor(
  author: Readonly<{ providerModelId?: unknown; wireDialect?: unknown }> | undefined,
): Readonly<{ providerModelId: string; wireDialect: string }> | undefined {
  if (!author) return undefined;
  return {
    providerModelId: normalizeText(author.providerModelId),
    wireDialect: normalizeText(author.wireDialect),
  };
}

function cloneConnector(connector: NimiRuntimeConnectorProjection): NimiRuntimeConnectorProjection {
  return {
    ...connector,
    lastCheck: connector.lastCheck ? { ...connector.lastCheck } : undefined,
    ...(connector.mediaStorage ? { mediaStorage: { region: connector.mediaStorage.region, bucket: connector.mediaStorage.bucket, keyPrefix: connector.mediaStorage.keyPrefix } } : {}),
    ...(connector.svgAuthor ? { svgAuthor: { providerModelId: connector.svgAuthor.providerModelId, wireDialect: connector.svgAuthor.wireDialect } } : {}),
    ...(connector.azureDeployments ? { azureDeployments: { deployments: connector.azureDeployments.deployments.map((binding) => ({ providerModelId: binding.providerModelId, deploymentName: binding.deploymentName })) } } : {}),
    ...(connector.bedrockInvocations ? { bedrockInvocations: { invocations: connector.bedrockInvocations.invocations.map((binding) => ({ providerModelId: binding.providerModelId, invocationModelId: binding.invocationModelId })) } } : {}),
    models: [...connector.models],
  };
}

function cloneConnectors(
  connectors: readonly NimiRuntimeConnectorProjection[],
): NimiRuntimeConnectorProjection[] {
  return connectors.map(cloneConnector);
}

function cloneConnectorModelInfo(model: NimiRuntimeConnectorModelInfo): NimiRuntimeConnectorModelInfo {
  return {
    modelLabel: model.modelLabel,
    provider: model.provider,
    providerModelId: model.providerModelId,
    capabilities: [...model.capabilities],
    ...(model.targetSource ? { targetSource: model.targetSource } : {}),
    ...(model.verificationState ? { verificationState: model.verificationState } : {}),
    defaultWireDialectByCapability: { ...model.defaultWireDialectByCapability },
    selectableDialects: model.selectableDialects.map((entry) => ({
      capabilityContract: entry.capabilityContract,
      wireDialects: [...entry.wireDialects],
    })),
    ...(model.contextWindowTokens !== undefined ? { contextWindowTokens: model.contextWindowTokens } : {}),
  };
}

function cloneConnectorModelInfos(
  models: readonly NimiRuntimeConnectorModelInfo[],
): NimiRuntimeConnectorModelInfo[] {
  return models.map(cloneConnectorModelInfo);
}

function cloneConnectorCatalog(models: readonly NimiRuntimeConnectorCatalogEntry[]): NimiRuntimeConnectorCatalogEntry[] {
  return models.map((model) => ({ ...cloneConnectorModelInfo(model), available: model.available }));
}

function incompleteConnectorInventory(): never {
  throw createNimiError({ message: 'Runtime connector inventory did not complete pagination',
    reasonCode: NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED, source: 'runtime', actionHint: 'retry_inventory_read' });
}

function normalizeText(value: unknown): string {
  return String(value ?? '').trim();
}

function normalizeLower(value: unknown): string {
  return normalizeText(value).toLowerCase();
}

function normalizeProviderAuthProfile(value: unknown): string {
  return normalizeLower(value);
}

function resolveConnectors(
  connectors: NimiRuntimeConnectorClient | (() => NimiRuntimeConnectorClient),
): NimiRuntimeConnectorClient {
  return typeof connectors === 'function' ? connectors() : connectors;
}

function assertRendererSafeConnectorMutation(input: object): void {
  const record = input as Readonly<Record<string, unknown>>;
  if (
    record.authMode === 'oauth_managed'
    || ['credentialJson', 'providerAuthProfile', 'accessToken', 'refreshToken', 'raw']
      .some((field) => Object.hasOwn(record, field))
  ) {
    throw new Error('Managed OAuth credential custody requires an authorized non-renderer host.');
  }
}

export function nimiRuntimeConnectorVendorLabel(vendor: string): string {
  return nimiRuntimeConfigConnectorVendorLabel(vendor);
}

export function providerToNimiRuntimeConnectorVendor(provider: string): string {
  return normalizeLower(provider) || 'custom';
}

export function nimiRuntimeConnectorVendorToProvider(vendor: string): string {
  return normalizeLower(vendor) || 'custom';
}

export function nimiRuntimeConnectorAuthProfileForId(
  profileId: string | undefined,
): NimiRuntimeConnectorAuthProfileSpec | null {
  const normalized = normalizeProviderAuthProfile(profileId);
  return normalized ? (CONNECTOR_AUTH_PROFILES[normalized] || null) : null;
}

// Auth choices only consume identity and inline-credential admission. A static
// consumer need not invent unrelated Runtime configuration feature flags.
type ConnectorAuthCatalogEntry = Pick<ProviderCatalogEntry, 'provider' | 'inlineSupported'>;

function providerCatalogEntryForProvider(
  provider: string,
  catalog: readonly ConnectorAuthCatalogEntry[] | undefined,
): ConnectorAuthCatalogEntry | null {
  const normalizedProvider = normalizeLower(provider);
  if (!normalizedProvider || !Array.isArray(catalog)) {
    return null;
  }
  return catalog.find((item) => normalizeLower(item.provider) === normalizedProvider) || null;
}

function providerSupportsInlineCredential(
  provider: string,
  catalog?: readonly ConnectorAuthCatalogEntry[],
): boolean {
  const entry = providerCatalogEntryForProvider(provider, catalog);
  return entry?.inlineSupported !== false;
}

export function resolveNimiRuntimeConnectorProviderEndpoint(
  provider: string,
  catalog: readonly ProviderCatalogEntry[],
): string {
  const normalizedProvider = normalizeLower(provider);
  const entry = catalog.find((item) => normalizeLower(item.provider) === normalizedProvider);
  return normalizeText(entry?.defaultEndpoint);
}

function authOptionLabelForProfile(profile: NimiRuntimeConnectorAuthProfileSpec): string {
  return `Managed OAuth Token (${nimiRuntimeConnectorVendorLabel(profile.id)})`;
}

export function listNimiRuntimeConnectorAuthProfiles(provider: string): NimiRuntimeConnectorAuthProfileSpec[] {
  const normalizedProvider = normalizeLower(provider);
  if (!normalizedProvider) {
    return [];
  }
  return Object.values(CONNECTOR_AUTH_PROFILES)
    .filter((profile) => profile.allowedProviders.map(normalizeLower).includes(normalizedProvider))
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function listNimiRuntimeConnectorAuthOptionsForProvider(
  provider: string,
  catalog?: readonly ConnectorAuthCatalogEntry[],
): NimiRuntimeConnectorAuthOption[] {
  const normalizedProvider = normalizeLower(provider);
  const profileOptions = listNimiRuntimeConnectorAuthProfiles(normalizedProvider).map((profile) => ({
    value: `oauth:${profile.id}`,
    label: authOptionLabelForProfile(profile),
    authMode: 'oauth_managed' as const,
    providerAuthProfile: profile.id,
  }));
  if (!providerSupportsInlineCredential(normalizedProvider, catalog)) {
    return profileOptions;
  }
  return [
    {
      value: 'api_key',
      label: 'API Key',
      authMode: 'api_key',
    },
    ...profileOptions,
  ];
}

export function defaultNimiRuntimeConnectorAuthOptionForProvider(
  provider: string,
  catalog?: readonly ConnectorAuthCatalogEntry[],
): NimiRuntimeConnectorAuthOption {
  return listNimiRuntimeConnectorAuthOptionsForProvider(provider, catalog)[0] || {
    value: 'api_key',
    label: 'API Key',
    authMode: 'api_key',
  };
}

function authModeFromRuntimeAuthKind(value: unknown): NimiRuntimeConnectorAuthMode {
  return Number(value) === Number(ConnectorAuthKind.OAUTH_MANAGED) ? 'oauth_managed' : 'api_key';
}

function connectorScopeFromOwner(connector: NimiRuntimeConnectorProjectionInput): NimiRuntimeConnectorScope {
  if (connector.ownerType !== ConnectorOwnerType.SYSTEM) {
    return 'user';
  }
  return normalizeLower(connector.ownerId) === 'machine' ? 'machine-global' : 'runtime-system';
}

export function nimiRuntimeConnectorToProjection(
  connector: NimiRuntimeConnectorProjectionInput,
  providerCatalog: readonly ProviderCatalogEntry[],
  models?: readonly string[],
): NimiRuntimeConnectorProjection {
  const vendor = providerToNimiRuntimeConnectorVendor(connector.provider);
  const defaultEndpoint = resolveNimiRuntimeConnectorProviderEndpoint(connector.provider, providerCatalog);
  const scope = connectorScopeFromOwner(connector);
  return {
    id: normalizeText(connector.connectorId),
    label: normalizeText(connector.label) || `${nimiRuntimeConnectorVendorLabel(vendor)} Connector`,
    vendor,
    provider: normalizeText(connector.provider),
    authMode: authModeFromRuntimeAuthKind(connector.authKind),
    providerAuthProfile: normalizeProviderAuthProfile(connector.providerAuthProfile) || undefined,
    accountLabel: normalizeText(connector.oauthRegistration?.accountLabel) || undefined,
    endpoint: normalizeText(connector.endpoint) || defaultEndpoint,
    scope,
    hasCredential: Boolean(connector.hasCredential),
    ...(connector.mediaStorage ? { mediaStorage: { region: connector.mediaStorage.region, bucket: connector.mediaStorage.bucket, keyPrefix: connector.mediaStorage.keyPrefix } } : {}),
    ...(connector.svgAuthor ? { svgAuthor: projectSvgAuthor(connector.svgAuthor) } : {}),
    ...(connector.azureDeployments ? { azureDeployments: { deployments: connector.azureDeployments.deployments.map((binding) => ({ providerModelId: normalizeText(binding.providerModelId), deploymentName: normalizeText(binding.deploymentName) })) } } : {}),
    ...(connector.bedrockInvocations ? { bedrockInvocations: { invocations: connector.bedrockInvocations.invocations.map((binding) => ({ providerModelId: normalizeText(binding.providerModelId), invocationModelId: normalizeText(binding.invocationModelId) })) } } : {}),
    isSystemOwned: scope !== 'user',
    managementStatus: connector.status === ConnectorStatus.ACTIVE ? 'active' : connector.status === ConnectorStatus.DISABLED ? 'disabled' : 'unknown',
    configurationVersion: connector.updatedAt ? `${connector.updatedAt.seconds}:${connector.updatedAt.nanos}` : '',
    models: models && models.length > 0 ? models.map(normalizeText).filter(Boolean) : [],
    lastCheck: connector.lastCheck?.checkedAt ? {
      ok: connector.lastCheck.ok,
      checkedAt: new Date(Number(connector.lastCheck.checkedAt.seconds) * 1000 + connector.lastCheck.checkedAt.nanos / 1e6).toISOString(),
      reasonCode: normalizeNimiRuntimeReasonCode(connector.lastCheck.reasonCode) || NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED,
    } : undefined,
  };
}

export function createNimiRuntimeConnectorInventoryClient(
  options: NimiRuntimeConnectorInventoryClientOptions,
): NimiRuntimeConnectorInventoryClient {
  const modelPageSize = options.modelPageSize ?? DEFAULT_CONNECTOR_MODELS_PAGE_SIZE;
  const maxModelPages = options.maxModelPages ?? DEFAULT_CONNECTOR_MODELS_MAX_PAGES;
  const providerCatalogCacheTtlMs = options.providerCatalogCacheTtlMs ?? DEFAULT_PROVIDER_CATALOG_CACHE_TTL_MS;
  const connectorListCacheTtlMs = options.connectorListCacheTtlMs ?? DEFAULT_CONNECTOR_LIST_CACHE_TTL_MS;
  const connectorModelCacheTtlMs = options.connectorModelCacheTtlMs ?? DEFAULT_CONNECTOR_MODEL_CACHE_TTL_MS;
  const now = options.now || (() => Date.now());

  let cachedProviderCatalog: ProviderCatalogEntry[] | null = null;
  let cachedProviderCatalogAt = 0;
  let cachedConnectors: NimiRuntimeConnectorProjection[] | null = null;
  let cachedConnectorsAt = 0;
  let pendingConnectors: Promise<NimiRuntimeConnectorProjection[]> | null = null;
  let connectorInventoryCacheGeneration = 0;
  const cachedConnectorModels = new Map<string, { at: number; value: NimiRuntimeConnectorCatalogEntry[] }>();
  const pendingConnectorModels = new Map<string, Promise<NimiRuntimeConnectorCatalogEntry[]>>();

  function connectors(): NimiRuntimeConnectorClient {
    return resolveConnectors(options.connectors);
  }

  function invalidateConnectorInventoryCache(): void {
    connectorInventoryCacheGeneration += 1;
    cachedConnectors = null;
    cachedConnectorsAt = 0;
    pendingConnectors = null;
    cachedConnectorModels.clear();
    pendingConnectorModels.clear();
  }

  async function listProviderCatalog(): Promise<ProviderCatalogEntry[]> {
    const currentTime = now();
    if (
      cachedProviderCatalog
      && currentTime - cachedProviderCatalogAt < providerCatalogCacheTtlMs
    ) {
      return cloneProviderCatalog(cachedProviderCatalog);
    }
    const response = await connectors().listProviderCatalog({}, options.callOptions);
    const providers = Array.isArray(response.providers) ? response.providers : [];
    cachedProviderCatalog = cloneProviderCatalog(providers);
    cachedProviderCatalogAt = currentTime;
    return cloneProviderCatalog(providers);
  }

  async function listConnectors(): Promise<NimiRuntimeConnectorProjection[]> {
    const currentTime = now();
    if (
      cachedConnectors
      && currentTime - cachedConnectorsAt < connectorListCacheTtlMs
    ) {
      return cloneConnectors(cachedConnectors);
    }
    if (pendingConnectors) {
      return cloneConnectors(await pendingConnectors);
    }
    const cacheGeneration = connectorInventoryCacheGeneration;
    pendingConnectors = (async () => {
      const providerCatalog = await listProviderCatalog();
      const result: NimiRuntimeConnectorProjection[] = [];
      const seenIds = new Set<string>();
      const seenTokens = new Set<string>();
      let pageToken = '';
      for (let page = 0; page < DEFAULT_CONNECTOR_MODELS_MAX_PAGES; page += 1) {
        const response = await connectors().listConnectors({ pageSize: 200, pageToken,
          kindFilter: ConnectorKind.REMOTE_MANAGED, statusFilter: ConnectorStatus.UNSPECIFIED, providerFilter: '' }, options.callOptions);
        for (const connector of response.connectors ?? []) {
          if (connector.kind !== ConnectorKind.REMOTE_MANAGED || seenIds.has(connector.connectorId)) continue;
          seenIds.add(connector.connectorId);
          result.push(nimiRuntimeConnectorToProjection(connector, providerCatalog));
        }
        pageToken = normalizeText(response.nextPageToken);
        if (!pageToken) break;
        if (seenTokens.has(pageToken)) incompleteConnectorInventory();
        seenTokens.add(pageToken);
      }
      if (pageToken) incompleteConnectorInventory();
      if (cacheGeneration === connectorInventoryCacheGeneration) {
        cachedConnectors = cloneConnectors(result);
        cachedConnectorsAt = now();
      }
      return result;
    })();
    const pending = pendingConnectors;
    try {
      return cloneConnectors(await pending);
    } finally {
      if (pendingConnectors === pending) {
        pendingConnectors = null;
      }
    }
  }

  async function createConnector(input: {
    readonly provider: string;
    readonly endpoint: string;
    readonly label: string;
    readonly credentialValue?: string;
    readonly authMode?: 'api_key';
    readonly mediaStorage?: ConnectorMediaStorageUpdate;
  }): Promise<NimiRuntimeConnectorProjection | null> {
    assertRendererSafeConnectorMutation(input);
    const credentialValue = normalizeText(input.credentialValue);
    const response = await connectors().createConnector({
      provider: input.provider,
      endpoint: input.endpoint,
      label: input.label,
      apiKey: credentialValue,
      authKind: ConnectorAuthKind.API_KEY,
      providerAuthProfile: '',
      credentialJson: '',
      ...(input.mediaStorage === undefined ? {} : { mediaStorage: input.mediaStorage }),
    }, options.callOptions);
    invalidateConnectorInventoryCache();
    if (response.auditDiagnostic) options.onAuditDiagnostic?.(response.auditDiagnostic);
    if (!response.connector) return null;
    const providerCatalog = await listProviderCatalog();
    return nimiRuntimeConnectorToProjection(response.connector, providerCatalog);
  }

  async function updateConnector(input: {
    readonly connectorId: string;
    readonly label?: string;
    readonly endpoint?: string;
    readonly credentialValue?: string;
    readonly authMode?: 'api_key';
    readonly mediaStorage?: ConnectorMediaStorageUpdate;
    readonly svgAuthor?: ConnectorSVGAuthorUpdate;
    readonly azureDeployments?: ConnectorAzureDeployments;
    readonly bedrockInvocations?: ConnectorBedrockInvocations;
  }): Promise<NimiRuntimeConnectorProjection | null> {
    assertRendererSafeConnectorMutation(input);
    const credentialValue = normalizeText(input.credentialValue);
    const response = await connectors().updateConnector({
      connectorId: input.connectorId,
      label: input.label === undefined ? undefined : normalizeText(input.label),
      endpoint: input.endpoint === undefined ? undefined : normalizeText(input.endpoint),
      apiKey: input.credentialValue === undefined ? undefined : credentialValue,
      status: ConnectorStatus.UNSPECIFIED,
      authKind: input.authMode
        ? ConnectorAuthKind.API_KEY
        : undefined,
      providerAuthProfile: undefined,
      credentialJson: undefined,
      ...(input.mediaStorage === undefined ? {} : { mediaStorage: input.mediaStorage }),
      ...(input.svgAuthor === undefined ? {} : { svgAuthor: input.svgAuthor }),
      ...(input.azureDeployments === undefined ? {} : { azureDeployments: input.azureDeployments }),
      ...(input.bedrockInvocations === undefined ? {} : { bedrockInvocations: input.bedrockInvocations }),
    }, options.callOptions);
    invalidateConnectorInventoryCache();
    if (response.auditDiagnostic) options.onAuditDiagnostic?.(response.auditDiagnostic);
    if (!response.connector) return null;
    const providerCatalog = await listProviderCatalog();
    return nimiRuntimeConnectorToProjection(response.connector, providerCatalog);
  }

  async function deleteConnector(connectorId: string): Promise<NimiRuntimeConnectorDeleteResult> {
    const response = await connectors().deleteConnector({ connectorId }, options.callOptions);
    invalidateConnectorInventoryCache();
    if (response?.auditDiagnostic) options.onAuditDiagnostic?.(response.auditDiagnostic);
    const actionHint = String(response?.ack?.actionHint || '').trim();
    return Object.freeze({ actionHint: actionHint || null });
  }

  async function testConnector(connectorId: string): Promise<NimiRuntimeConnectorProjection> {
    const response = await connectors().testConnector({ connectorId }, options.callOptions).finally(invalidateConnectorInventoryCache);
    const ack = response.ack;
    if (!ack) {
      throw createNimiError({
        message: 'connector test failed: empty ack payload',
        reasonCode: NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED,
        actionHint: 'retry_or_check_runtime_status',
        source: 'runtime',
        details: { connectorId },
      });
    }
    if (ack.ok) {
      if (!response.connector?.lastCheck?.ok || !response.connector.lastCheck.checkedAt) {
        throw createNimiError({ message: 'connector check response has no persisted observation',
          reasonCode: NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED, actionHint: 'retry_or_check_runtime_status', source: 'runtime' });
      }
      return nimiRuntimeConnectorToProjection(response.connector, await listProviderCatalog());
    }

    const reasonCode = normalizeNimiRuntimeReasonCode(ack.reasonCode)
      || NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED;
    throw createNimiError({
      message: `connector test failed: ${reasonCode}`,
      reasonCode,
      code: reasonCode,
      actionHint: normalizeText(ack.actionHint) || 'check_connector_config',
      source: 'runtime',
      details: {
        connectorId,
        ackReasonCode: ack.reasonCode,
      },
    });
  }

  function resolveListModelsOptions(
    raw?: boolean | NimiRuntimeConnectorModelListOptions,
  ): { readonly mode: NimiConnectorModelListMode; readonly forceRefresh: boolean; readonly bypassCache: boolean } {
    if (typeof raw === 'boolean') {
      // Boolean cache bypass reloads the passive snapshot without requesting provider discovery.
      return { mode: 'snapshot', forceRefresh: false, bypassCache: raw };
    }
    const mode: NimiConnectorModelListMode = raw?.mode === 'live' ? 'live' : 'snapshot';
    const forceRefresh = mode === 'live' ? Boolean(raw?.forceRefresh) : false;
    return { mode, forceRefresh, bypassCache: Boolean(raw?.forceRefresh) || mode === 'live' };
  }

  function parseOptionalContextWindowTokens(value: string | undefined): number | undefined {
    const trimmed = normalizeText(value);
    if (!trimmed || trimmed === '0' || !/^[1-9][0-9]*$/u.test(trimmed)) {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }

  // @nimi-authority: rule.nimi.runtime.ai-provider.r024
  async function listConnectorCatalog(
    connectorId: string,
    rawOptions?: boolean | NimiRuntimeConnectorModelListOptions,
  ): Promise<NimiRuntimeConnectorCatalogEntry[]> {
    const normalizedConnectorId = normalizeText(connectorId);
    const listOptions = resolveListModelsOptions(rawOptions);
    const cacheKey = normalizedConnectorId;
    const currentTime = now();
    if (!listOptions.bypassCache) {
      const cached = cachedConnectorModels.get(cacheKey);
      if (cached && currentTime - cached.at < connectorModelCacheTtlMs) {
        return cloneConnectorCatalog(cached.value);
      }
      const pending = pendingConnectorModels.get(cacheKey);
      if (pending) {
        return cloneConnectorCatalog(await pending);
      }
    }
    const cacheGeneration = connectorInventoryCacheGeneration;
    const wireMode: ConnectorModelListMode = toRuntimeConnectorModelListMode(listOptions.mode);
    const pending = (async () => {
      const descriptors: NimiRuntimeConnectorCatalogEntry[] = [];
      const seenModelKeys = new Set<string>();
      const seenTokens = new Set<string>();
      let pageToken = '';
      for (let pageIndex = 0; pageIndex < maxModelPages; pageIndex += 1) {
        const response = await connectors().listConnectorModels({
          connectorId: normalizedConnectorId,
          forceRefresh: listOptions.forceRefresh,
          pageSize: modelPageSize,
          pageToken,
          mode: wireMode,
        }, options.callOptions);
        const pageItems = (response.models ?? [])
          .map((item: ConnectorModelDescriptor): NimiRuntimeConnectorCatalogEntry => {
            const targetSource = projectCloudModelTargetSource(item.targetSource);
            const verificationState = projectVerificationState(item.verificationState);
            const contextWindowTokens = parseOptionalContextWindowTokens(item.contextWindowTokens);
            const defaultWireDialectByCapability: Record<string, string> = {};
            for (const [capability, dialect] of Object.entries(item.defaultWireDialectByCapability ?? {})) {
              const normalizedCap = normalizeText(capability);
              const normalizedDialect = normalizeText(dialect);
              if (normalizedCap && normalizedDialect) {
                defaultWireDialectByCapability[normalizedCap] = normalizedDialect;
              }
            }
            const selectableDialects: NimiRuntimeProviderCapabilityDialects[] = (item.selectableDialects ?? [])
              .map((entry) => ({
                capabilityContract: normalizeText(entry.capabilityContract),
                wireDialects: (entry.wireDialects ?? []).map(normalizeText).filter(Boolean),
              }))
              .filter((entry) => Boolean(entry.capabilityContract));
            return {
              modelLabel: normalizeText(item.modelLabel) || normalizeText(item.providerModelId),
              provider: normalizeLower(item.provider),
              providerModelId: normalizeText(item.providerModelId),
              capabilities: (item.capabilities ?? []).map(normalizeText).filter(Boolean),
              ...(targetSource ? { targetSource } : {}),
              ...(verificationState ? { verificationState } : {}),
              defaultWireDialectByCapability,
              selectableDialects,
              ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
              available: Boolean(item.available),
            };
          });
        if (pageItems.some((item) => !item.provider || !item.providerModelId)) incompleteConnectorInventory();
        for (const item of pageItems) {
          const dedupeKey = `${item.provider}\u0000${item.providerModelId}`;
          if (seenModelKeys.has(dedupeKey)) {
            continue;
          }
          seenModelKeys.add(dedupeKey);
          descriptors.push(item);
        }
        pageToken = normalizeText(response.nextPageToken);
        if (!pageToken) {
          break;
        }
        if (seenTokens.has(pageToken)) incompleteConnectorInventory();
        seenTokens.add(pageToken);
      }
      if (pageToken) incompleteConnectorInventory();
      if (listOptions.mode === 'snapshot' && cacheGeneration === connectorInventoryCacheGeneration) {
        cachedConnectorModels.set(cacheKey, {
          at: now(),
          value: cloneConnectorCatalog(descriptors),
        });
      }
      return descriptors;
    })();
    if (!listOptions.bypassCache) {
      pendingConnectorModels.set(cacheKey, pending);
    }
    try {
      return cloneConnectorCatalog(await pending);
    } finally {
      if (!listOptions.bypassCache && pendingConnectorModels.get(cacheKey) === pending) {
        pendingConnectorModels.delete(cacheKey);
      }
    }
  }

  async function listConnectorModelDescriptors(
    connectorId: string,
    rawOptions?: boolean | NimiRuntimeConnectorModelListOptions,
  ): Promise<NimiRuntimeConnectorModelInfo[]> {
    const catalog = await listConnectorCatalog(connectorId, rawOptions);
    return cloneConnectorModelInfos(catalog.filter((entry) => entry.available));
  }

  async function listConnectorModels(
    connectorId: string,
    rawOptions?: boolean | NimiRuntimeConnectorModelListOptions,
  ): Promise<string[]> {
    const descriptors = await listConnectorModelDescriptors(connectorId, rawOptions);
    return descriptors.map((item) => item.providerModelId);
  }

  return {
    clearCaches(): void {
      cachedProviderCatalog = null;
      cachedProviderCatalogAt = 0;
      invalidateConnectorInventoryCache();
    },
    listProviderCatalog,
    listConnectors,
    createConnector,
    updateConnector,
    deleteConnector,
    testConnector,
    listConnectorModels,
    listConnectorModelDescriptors,
    listConnectorCatalog,
  };
}
