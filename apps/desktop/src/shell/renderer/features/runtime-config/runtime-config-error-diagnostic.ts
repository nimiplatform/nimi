import {
  extractNimiErrorFields,
  readNimiExecutionDiagnostic,
  type NimiExecutionDiagnostic,
} from '@nimiplatform/sdk/types';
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
