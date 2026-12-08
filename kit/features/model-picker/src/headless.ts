import type { ModelPickerCandidateAdapter, ModelPickerGroup } from './types.js';

export type {
  ModelPickerBadge,
  ModelPickerBadgeTone,
  ModelPickerCandidateAdapter,
  ModelPickerCopy,
  ModelPickerDetailRow,
  ModelPickerGroup,
} from './types.js';

function normalized(value: string | undefined): string {
  return String(value || '').trim().toLowerCase();
}

export function collectModelPickerCapabilityOptions<TCandidate>(
  adapter: Pick<ModelPickerCandidateAdapter<TCandidate>, 'getCapabilities'>,
  candidates: readonly TCandidate[],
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

export function collectModelPickerSourceOptions<TCandidate>(
  adapter: Pick<ModelPickerCandidateAdapter<TCandidate>, 'getSource'>,
  candidates: readonly TCandidate[],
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

export type FilterModelPickerCandidatesInput = {
  readonly searchQuery?: string;
  readonly capabilityFilter?: string;
  readonly sourceFilter?: string;
};

export function filterModelPickerCandidates<TCandidate>(
  adapter: Pick<
    ModelPickerCandidateAdapter<TCandidate>,
    'getId' | 'getTitle' | 'getDescription' | 'getSearchText' | 'getSource' | 'getCapabilities'
  >,
  candidates: readonly TCandidate[],
  filters: FilterModelPickerCandidatesInput = {},
): readonly TCandidate[] {
  const query = normalized(filters.searchQuery);
  const capabilityFilter = filters.capabilityFilter ?? 'all';
  const sourceFilter = filters.sourceFilter ?? 'all';
  return candidates.filter((candidate) => {
    const capabilities = adapter.getCapabilities?.(candidate) || [];
    const source = adapter.getSource?.(candidate) || '';
    if (capabilityFilter !== 'all' && !capabilities.includes(capabilityFilter)) return false;
    if (sourceFilter !== 'all' && source !== sourceFilter) return false;
    if (!query) return true;
    const haystack = [
      adapter.getId(candidate),
      adapter.getTitle(candidate),
      adapter.getDescription?.(candidate),
      adapter.getSearchText?.(candidate),
      source,
      ...capabilities,
    ].map(normalized).join(' ');
    return haystack.includes(query);
  });
}

export function findModelPickerCandidate<TCandidate>(
  adapter: Pick<ModelPickerCandidateAdapter<TCandidate>, 'getId'>,
  candidates: readonly TCandidate[],
  selectedId: string,
): TCandidate | null {
  return candidates.find((candidate) => adapter.getId(candidate) === selectedId) || null;
}

export function groupModelPickerCandidates<TCandidate>(
  adapter: Pick<ModelPickerCandidateAdapter<TCandidate>, 'getGroupKey' | 'getGroupLabel'>,
  candidates: readonly TCandidate[],
): readonly ModelPickerGroup<TCandidate>[] {
  if (!adapter.getGroupKey) {
    return [{ key: 'all', label: 'All', candidates }];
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
