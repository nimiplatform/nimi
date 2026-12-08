import {
  projectPlainCloudModelTarget,
  type NimiAIConfigEffectiveSelection,
  type NimiPortableAppAIConfigIntent,
} from '@nimiplatform/sdk/ai';

export type ModelPickerBadgeTone = 'neutral' | 'accent' | 'success' | 'warning';

export interface ModelPickerBadge {
  readonly label: string;
  readonly tone?: ModelPickerBadgeTone;
}

export interface ModelPickerDetailRow {
  readonly label: string;
  readonly value: string;
}

export interface ModelPickerGroup<TCandidate> {
  readonly key: string;
  readonly label: string;
  readonly candidates: readonly TCandidate[];
}

export interface ModelPickerCandidateAdapter<TCandidate> {
  listCandidates(): Promise<readonly TCandidate[]> | readonly TCandidate[];
  getId(candidate: TCandidate): string;
  getTitle(candidate: TCandidate): string;
  getDescription?(candidate: TCandidate): string | undefined;
  getCapabilities?(candidate: TCandidate): readonly string[];
  getBadges?(candidate: TCandidate): readonly ModelPickerBadge[];
  getSource?(candidate: TCandidate): string | undefined;
  getDetailRows?(candidate: TCandidate): readonly ModelPickerDetailRow[];
  getGroupKey?(candidate: TCandidate): string | undefined;
  getGroupLabel?(groupKey: string, candidates: readonly TCandidate[]): string;
  getSearchText?(candidate: TCandidate): string | undefined;
}

export type ModelConfigEffectiveSelectionProjection = NimiAIConfigEffectiveSelection;

export type ModelConfigCapabilityPosture =
  | 'not-configured'
  | 'local-selection-missing'
  | 'local-configuration-blocked'
  | 'local-configuration-unavailable'
  | 'local-feature-mismatch'
  | 'local-configured'
  | 'cloud-selection-missing'
  | 'cloud-configuration-blocked'
  | 'cloud-configuration-unavailable'
  | 'cloud-configured'
  | 'external-selection-missing'
  | 'external-configuration-blocked'
  | 'external-configuration-unavailable'
  | 'external-configured';

function normalized(value: string | undefined): string {
  return String(value || '').trim().toLowerCase();
}

export function extractModelPickerCapabilityOptions<TCandidate>(
  candidates: readonly TCandidate[],
  adapter: Pick<ModelPickerCandidateAdapter<TCandidate>, 'getCapabilities'>,
): readonly string[] {
  const values = new Set<string>();
  for (const candidate of candidates) {
    for (const capability of adapter.getCapabilities?.(candidate) || []) {
      const value = capability.trim();
      if (value) values.add(value);
    }
  }
  return [...values].sort((left, right) => left.localeCompare(right));
}

export function extractModelPickerSourceOptions<TCandidate>(
  candidates: readonly TCandidate[],
  adapter: Pick<ModelPickerCandidateAdapter<TCandidate>, 'getSource'>,
  declaredSourceOptions?: readonly string[],
): readonly string[] {
  if (declaredSourceOptions) {
    return [...new Set(declaredSourceOptions.map((value) => value.trim()).filter(Boolean))];
  }
  const values = new Set<string>();
  for (const candidate of candidates) {
    const value = adapter.getSource?.(candidate)?.trim();
    if (value) values.add(value);
  }
  return [...values];
}

export function filterModelPickerCandidates<TCandidate>(options: {
  readonly candidates: readonly TCandidate[];
  readonly adapter: Pick<
    ModelPickerCandidateAdapter<TCandidate>,
    'getId' | 'getTitle' | 'getDescription' | 'getSearchText' | 'getCapabilities' | 'getSource'
  >;
  readonly searchQuery?: string;
  readonly capabilityFilter?: string;
  readonly sourceFilter?: string;
}): readonly TCandidate[] {
  const query = normalized(options.searchQuery);
  const capabilityFilter = options.capabilityFilter ?? 'all';
  const sourceFilter = options.sourceFilter ?? 'all';

  return options.candidates.filter((candidate) => {
    const capabilities = options.adapter.getCapabilities?.(candidate) || [];
    const source = options.adapter.getSource?.(candidate) || '';
    if (capabilityFilter !== 'all' && !capabilities.includes(capabilityFilter)) return false;
    if (sourceFilter !== 'all' && source !== sourceFilter) return false;
    if (!query) return true;
    const haystack = [
      options.adapter.getId(candidate),
      options.adapter.getTitle(candidate),
      options.adapter.getDescription?.(candidate),
      options.adapter.getSearchText?.(candidate),
      source,
      ...capabilities,
    ]
      .map(normalized)
      .join(' ');
    return haystack.includes(query);
  });
}

export function groupModelPickerCandidates<TCandidate>(
  candidates: readonly TCandidate[],
  adapter: Pick<ModelPickerCandidateAdapter<TCandidate>, 'getGroupKey' | 'getGroupLabel'>,
  defaultLabel = 'All',
): readonly ModelPickerGroup<TCandidate>[] {
  if (!adapter.getGroupKey) {
    return [{ key: 'all', label: defaultLabel, candidates }];
  }
  const groups = new Map<string, TCandidate[]>();
  for (const candidate of candidates) {
    const key = adapter.getGroupKey(candidate)?.trim() || 'other';
    const entries = groups.get(key);
    if (entries) entries.push(candidate);
    else groups.set(key, [candidate]);
  }
  return [...groups.entries()].map(([key, entries]) => ({
    key,
    label: adapter.getGroupLabel?.(key, entries) || key,
    candidates: entries,
  }));
}

function exactCloudTargetText(value: unknown): string {
  return typeof value === 'string' && value.trim() === value && value.length > 0 ? value : '';
}

export function modelConfigJsonHasExactCloudTarget(
  fields: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return false;
  try {
    projectPlainCloudModelTarget(fields);
    return true;
  } catch {
    return false;
  }
}

export function modelConfigHasExactCloudTarget(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
): boolean {
  if (intent?.route.oneofKind !== 'cloud') return false;
  return Boolean(exactCloudTargetText(intent.route.cloud.connectorRef))
    && Boolean(intent.route.cloud.target)
    && modelConfigJsonHasExactCloudTarget(
      intent.route.cloud.target as unknown as Record<string, unknown>,
    );
}

export function modelConfigHasExactExternalTarget(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
): boolean {
  if (intent?.route.oneofKind !== 'external') return false;
  return Boolean(exactCloudTargetText(intent.route.external.executorRef))
    && Boolean(exactCloudTargetText(intent.route.external.targetRef));
}

const LOCAL_CAPABILITY_MISMATCH_REASON = 'AI_LOCAL_CAPABILITY_MISMATCH';

export function modelConfigMissingRequiredFeatures(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
  selection: ModelConfigEffectiveSelectionProjection | null | undefined,
): readonly string[] {
  const local = selection?.resource?.oneofKind === 'local' ? selection.resource.local : null;
  if (!intent || intent.route.oneofKind !== 'local' || !local) return [];
  const eligible =
    selection?.state === 'ready'
    || (selection?.state === 'blocked' && selection.reasons.includes(LOCAL_CAPABILITY_MISMATCH_REASON));
  if (!eligible) return [];
  const supported = new Set(local.configuredFeatures);
  return intent.requiredFeatures.filter((feature) => !supported.has(feature));
}

export function modelConfigCapabilityPosture(
  intent: NimiPortableAppAIConfigIntent | null | undefined,
  selection: ModelConfigEffectiveSelectionProjection | null | undefined,
): ModelConfigCapabilityPosture {
  if (!intent || !intent.route.oneofKind) return 'not-configured';
  if (intent.route.oneofKind === 'cloud') {
    if (!modelConfigHasExactCloudTarget(intent)) return 'not-configured';
    if (selection === undefined) return 'cloud-configured';
    if (selection === null || selection.state === 'unavailable') return 'cloud-configuration-unavailable';
    if (selection.state === 'missing') return 'cloud-selection-missing';
    if (selection.state === 'blocked') return 'cloud-configuration-blocked';
    return selection.resource?.oneofKind === 'cloud'
      ? 'cloud-configured'
      : 'cloud-configuration-unavailable';
  }
  if (intent.route.oneofKind === 'external') {
    if (!modelConfigHasExactExternalTarget(intent)) return 'not-configured';
    if (selection === undefined) return 'external-configured';
    if (selection === null || selection.state === 'unavailable') return 'external-configuration-unavailable';
    if (selection.state === 'missing') return 'external-selection-missing';
    if (selection.state === 'blocked') return 'external-configuration-blocked';
    return selection.resource?.oneofKind === 'external'
      ? 'external-configured'
      : 'external-configuration-unavailable';
  }
  if (selection === undefined) return 'local-configured';
  if (selection === null || selection.state === 'unavailable') return 'local-configuration-unavailable';
  if (selection.state === 'missing') return 'local-selection-missing';
  if (selection.state === 'blocked') {
    const missing = modelConfigMissingRequiredFeatures(intent, selection);
    if (
      missing.length > 0
      && selection.reasons.length > 0
      && selection.reasons.every((reason) => reason === LOCAL_CAPABILITY_MISMATCH_REASON)
    ) {
      return 'local-feature-mismatch';
    }
    return 'local-configuration-blocked';
  }
  if (selection.resource?.oneofKind !== 'local') return 'local-configuration-unavailable';
  return modelConfigMissingRequiredFeatures(intent, selection).length > 0
    ? 'local-feature-mismatch'
    : 'local-configured';
}

export function modelConfigCapabilityFallbackLabel(capabilityContract: string): string {
  return capabilityContract
    .split(/[._-]/gu)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ');
}
