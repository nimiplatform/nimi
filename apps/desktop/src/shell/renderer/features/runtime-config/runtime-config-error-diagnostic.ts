import {
  extractNimiErrorFields,
  readNimiExecutionDiagnostic,
  type NimiExecutionDiagnostic,
} from '@nimiplatform/sdk/types';
import {
  createNimiRuntimeConnectorInventoryClient,
  type NimiRuntimeConnectorClient,
} from '@nimiplatform/sdk/runtime';
import type { NimiAIConfigCloudTargetOption } from '@nimiplatform/sdk/ai';

export function isOpenAICompatibleProviderId(provider: string | undefined): boolean {
  const normalized = (provider || '').trim().toLowerCase().replaceAll('-', '_');
  return normalized === 'openai_compatible' || normalized === 'nimillm';
}

export function formatNimiExecutionDiagnosticSummary(
  diagnostic: NimiExecutionDiagnostic | undefined,
  options?: { readonly includeUpstreamMessage?: boolean },
): string {
  if (!diagnostic) return '';
  const parts: string[] = [];
  if (diagnostic.layer) parts.push(`layer=${diagnostic.layer}`);
  if (diagnostic.dialect) parts.push(`dialect=${diagnostic.dialect}`);
  if (diagnostic.field) parts.push(`field=${diagnostic.field}`);
  if (diagnostic.upstreamStatus !== undefined) parts.push(`status=${diagnostic.upstreamStatus}`);
  if (diagnostic.upstreamCode) parts.push(`code=${diagnostic.upstreamCode}`);
  if (options?.includeUpstreamMessage !== false && diagnostic.upstreamMessage) {
    parts.push(`upstream=${diagnostic.upstreamMessage}`);
  }
  return parts.join(' · ');
}

export function extractNimiExecutionDiagnostic(error: unknown): NimiExecutionDiagnostic | undefined {
  return readNimiExecutionDiagnostic(error) ?? extractNimiErrorFields(error).diagnostic;
}

export function formatNimiErrorTechnicalDetail(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error || '');
  const diagnosticSummary = formatNimiExecutionDiagnosticSummary(extractNimiExecutionDiagnostic(error));
  if (!diagnosticSummary) return base;
  return base ? `${base} [${diagnosticSummary}]` : diagnosticSummary;
}

export async function listLiveDiscoverySupportByProvider(
  connectors: Pick<NimiRuntimeConnectorClient, 'listProviderCatalog'>,
): Promise<ReadonlyMap<string, boolean>> {
  const inventory = createNimiRuntimeConnectorInventoryClient({
    connectors: connectors as NimiRuntimeConnectorClient,
    callOptions: {
      timeoutMs: 15_000,
      metadata: { surfaceId: 'runtime.config' },
    },
  });
  const catalog = await inventory.listProviderCatalog();
  const byProvider = new Map<string, boolean>();
  for (const entry of catalog) {
    const provider = entry.provider.trim().toLowerCase().replaceAll('-', '_');
    if (provider) {
      byProvider.set(provider, entry.supportsLiveDiscovery);
    }
  }
  return byProvider;
}

export async function refreshLiveCloudTargetOptions(input: {
  readonly connectors: NimiRuntimeConnectorClient;
  readonly connectorRef: string;
  readonly capabilityContract: string;
}): Promise<readonly NimiAIConfigCloudTargetOption[]> {
  const inventory = createNimiRuntimeConnectorInventoryClient({
    connectors: input.connectors,
    callOptions: {
      timeoutMs: 35_000,
      metadata: { surfaceId: 'runtime.config' },
    },
  });
  const rows = await inventory.listConnectorCatalog(input.connectorRef, {
    mode: 'live',
    forceRefresh: true,
  });
  return rows
    .filter((entry) => entry.capabilities.length === 0 || entry.capabilities.includes(input.capabilityContract))
    .map((entry): NimiAIConfigCloudTargetOption => ({
      connectorRef: input.connectorRef,
      label: entry.modelLabel || entry.providerModelId,
      capabilityContract: input.capabilityContract,
      target: {
        provider: entry.provider,
        modelId: entry.providerModelId,
        wireDialect: entry.defaultWireDialectByCapability[input.capabilityContract] ?? '',
        targetSource: entry.targetSource ?? 'discovered',
      },
      supportedFeatures: [],
      state: entry.available ? 'ready' : 'blocked',
      reasons: [],
      verificationState: entry.verificationState ?? 'unverified',
      ...(entry.contextWindowTokens !== undefined
        ? {
          capabilityProfile: {
            wireDialect: entry.defaultWireDialectByCapability[input.capabilityContract] ?? '',
            inputRoles: [],
            silentIgnoreFields: [],
            contextWindowTokens: entry.contextWindowTokens,
          },
        }
        : {}),
    }));
}
