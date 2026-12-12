import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  collectModelPickerCapabilityOptions,
  collectModelPickerSourceOptions,
  filterModelPickerCandidates,
  findModelPickerCandidate,
  groupModelPickerCandidates,
} from '../headless.js';
import type { ModelPickerCandidateAdapter, ModelPickerGroup } from '../types.js';

export type UseModelPickerOptions<TCandidate> = {
  readonly adapter: ModelPickerCandidateAdapter<TCandidate>;
  readonly selectedId?: string;
  readonly initialSelectedId?: string;
  readonly initialSourceFilter?: string;
  /** Declares routes that remain available even before their candidates can be loaded. */
  readonly sourceOptions?: readonly string[];
  readonly onSelectCandidate?: (id: string, candidate: TCandidate) => void;
};

export type UseModelPickerResult<TCandidate> = {
  readonly adapter: ModelPickerCandidateAdapter<TCandidate>;
  readonly candidates: readonly TCandidate[];
  readonly filteredCandidates: readonly TCandidate[];
  readonly groupedCandidates: readonly ModelPickerGroup<TCandidate>[];
  readonly selectedId: string;
  readonly selectedCandidate: TCandidate | null;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly searchQuery: string;
  readonly capabilityFilter: string;
  readonly sourceFilter: string;
  readonly capabilityOptions: readonly string[];
  readonly sourceOptions: readonly string[];
  readonly setSearchQuery: (value: string) => void;
  readonly setCapabilityFilter: (value: string) => void;
  readonly setSourceFilter: (value: string) => void;
  readonly selectCandidate: (id: string) => void;
  readonly refresh: () => Promise<void>;
};

// @nimi-authority: definition.nimi.platform.ui-design-system.model-picker-surface
// @nimi-authority: rule.nimi.platform.ui-design-system.p-model-picker-001
export function useModelPicker<TCandidate>({
  adapter,
  selectedId,
  initialSelectedId = '',
  initialSourceFilter = 'all',
  sourceOptions: declaredSourceOptions,
  onSelectCandidate,
}: UseModelPickerOptions<TCandidate>): UseModelPickerResult<TCandidate> {
  const [candidates, setCandidates] = useState<readonly TCandidate[]>([]);
  const [internalSelectedId, setInternalSelectedId] = useState(initialSelectedId);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [capabilityFilter, setCapabilityFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState(initialSourceFilter);
  const deferredQuery = useDeferredValue(searchQuery);
  const ownerSearch = adapter.searchSource === sourceFilter ? deferredQuery.trim() : '';
  const currentSelectedId = selectedId ?? internalSelectedId;

  const refresh = useCallback(async (cancelled?: () => boolean) => {
    setIsLoading(true);
    setError(null);
    try {
      const next = await (ownerSearch ? adapter.listCandidates(ownerSearch) : adapter.listCandidates());
      if (cancelled?.()) return;
      setCandidates(next);
    } catch (nextError) {
      if (cancelled?.()) return;
      setCandidates([]);
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      if (!cancelled?.()) setIsLoading(false);
    }
  }, [adapter, ownerSearch]);

  useEffect(() => {
    let cancelled = false;
    void refresh(() => cancelled);
    return () => { cancelled = true; };
  }, [refresh]);

  const capabilityOptions = useMemo(
    () => collectModelPickerCapabilityOptions(adapter, candidates),
    [adapter, candidates],
  );

  const sourceOptions = useMemo(
    () => collectModelPickerSourceOptions(adapter, candidates, declaredSourceOptions),
    [adapter, candidates, declaredSourceOptions],
  );

  const filteredCandidates = useMemo(
    () => filterModelPickerCandidates(adapter, candidates, {
      searchQuery: ownerSearch ? '' : deferredQuery,
      capabilityFilter,
      sourceFilter,
    }),
    [adapter, candidates, capabilityFilter, deferredQuery, ownerSearch, sourceFilter],
  );

  const selectedCandidate = useMemo(
    () => findModelPickerCandidate(adapter, filteredCandidates, currentSelectedId),
    [adapter, currentSelectedId, filteredCandidates],
  );

  const groupedCandidates = useMemo(
    () => groupModelPickerCandidates(adapter, filteredCandidates),
    [adapter, filteredCandidates],
  );

  const selectCandidate = useCallback((id: string) => {
    const candidate = findModelPickerCandidate(adapter, candidates, id);
    if (!candidate) return;
    if (selectedId === undefined) setInternalSelectedId(id);
    onSelectCandidate?.(id, candidate);
  }, [adapter, candidates, onSelectCandidate, selectedId]);

  return {
    adapter,
    candidates,
    filteredCandidates,
    groupedCandidates,
    selectedId: currentSelectedId,
    selectedCandidate,
    isLoading,
    error,
    searchQuery,
    capabilityFilter,
    sourceFilter,
    capabilityOptions,
    sourceOptions,
    setSearchQuery,
    setCapabilityFilter,
    setSourceFilter,
    selectCandidate,
    refresh,
  };
}
