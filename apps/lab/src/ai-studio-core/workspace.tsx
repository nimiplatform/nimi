import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, InlineAlert, LoadingSkeleton, nimiToast } from '@nimiplatform/kit/ui';

import {
  StudioCapabilityParameterContext,
  StudioHistoryActionsContext,
  StudioHistoryLoadContext,
  StudioHistoryPanelContext,
  StudioHistoryResultContext,
  type StudioCapabilityParameterStore,
  type StudioHistoryActions,
  type StudioHistoryLoadState,
  type StudioHistoryPanelScope,
  type StudioHistoryPanelState,
  type StudioMediaHistoryRecord,
} from './contexts.js';
import {
  createStudioRunHistoryRecord,
  type StudioRunConfigSnapshot,
  type StudioRunHistory,
  type StudioRunHistoryRecord,
} from './history.js';
import {
  appendStudioRunHistoryRecord,
  studioHistoryClearOutcomeTone,
  studioHistoryFromRecords,
} from './history-policy.js';
import type { StudioCapabilityRegistration } from './module-registration.js';
import { createStudioNonSuccess } from './non-success-presentation.js';
import type { StudioParameterState } from './parameters.js';
import type { StudioCapabilityRunResult, StudioRuntimeInspection } from './runtime-types.js';
import { SectionAITesting } from './section-ai-testing.js';
import type { StudioAIConfigPanelRenderInput } from './section-ai-testing-surface.js';
import type { StudioTranslate } from './non-success-presentation.js';
import { useAIStudioHost } from './host-context.js';

export type AIStudioHistoryProjection = {
  readonly runHistory: StudioRunHistory;
  readonly mediaHistory: readonly StudioMediaHistoryRecord[];
};

type SavedHistoryRefreshFailure = { readonly record: StudioRunHistoryRecord; readonly refreshError: string };
export type AIStudioHistoryPersistOutcome =
  | ({ readonly ok: true } & SavedHistoryRefreshFailure)
  | { readonly ok: true; readonly projection: AIStudioHistoryProjection; readonly record?: StudioRunHistoryRecord }
  | {
      readonly ok: false;
      readonly message: string;
      readonly retryRecord: boolean;
      readonly remainingCleanupPaths: readonly string[];
      readonly displayFailure?: { readonly reason: 'runtime-call-failed'; readonly message: string };
    };

export type AIStudioHistoryMutationIssue = {
  readonly runId: string;
  readonly step: 'asset' | 'history';
  readonly message: string;
};

export type AIStudioHistoryMutationOutcome = {
  readonly completed: number;
  readonly skipped: number;
  readonly failed: number;
  readonly projection: AIStudioHistoryProjection;
  readonly issues: readonly AIStudioHistoryMutationIssue[];
};

export type AIStudioArtifactCleanupOutcome = {
  readonly failures: readonly string[];
  readonly remainingCleanupPaths: readonly string[];
};

export type AIStudioHistoryPanelPreferences = {
  readonly collapsed: boolean;
  readonly scope: StudioHistoryPanelScope;
  readonly hideFailures: boolean;
};

export type AIStudioHistoryRepository = {
  readonly load: () => Promise<AIStudioHistoryProjection>;
  readonly persist: (input: {
    readonly result: StudioCapabilityRunResult;
    readonly record: StudioRunHistoryRecord;
  }) => Promise<AIStudioHistoryPersistOutcome>;
  readonly appendRecord: (record: StudioRunHistoryRecord) => Promise<AIStudioHistoryProjection | SavedHistoryRefreshFailure>;
  readonly cleanupArtifacts: (relativePaths: readonly string[]) => Promise<AIStudioArtifactCleanupOutcome>;
  readonly remove: (recordId: string, deleteAssets: boolean) => Promise<AIStudioHistoryMutationOutcome>;
  readonly clear: (capabilityId: string | null, deleteAssets: boolean) => Promise<AIStudioHistoryMutationOutcome>;
  readonly nextIdentity: () => Promise<{ readonly runId: string; readonly createdAt: string }>;
  readonly statusForResult?: (result: StudioCapabilityRunResult) => string | undefined;
  readonly loadPanelPreferences: () => AIStudioHistoryPanelPreferences;
  readonly savePanelPreferences: (preferences: AIStudioHistoryPanelPreferences) => void | Promise<void>;
};

export type AIStudioWorkspaceProps = {
  readonly registration: StudioCapabilityRegistration;
  readonly registrations: readonly StudioCapabilityRegistration[];
  readonly runtime: StudioRuntimeInspection | null;
  readonly controller: AIStudioWorkspaceController;
  readonly onOpenAIConfig?: (capabilityContract: string) => void;
  readonly renderAIConfigPanel?: (input: StudioAIConfigPanelRenderInput) => ReactNode;
  readonly verboseConsole?: boolean;
  readonly draftPersistence?: boolean;
  readonly headerActions?: ReactNode;
  readonly rootTestId?: string;
};

export type AIStudioWorkspaceControllerOptions = {
  readonly historyRepository: AIStudioHistoryRepository;
  readonly registrations: readonly StudioCapabilityRegistration[];
  readonly onSelectCapability: (capabilityId: string, historyRunId?: string) => void;
  readonly historyPosition?: { readonly runId: string; readonly entryKey: string; readonly capabilityId: string };
  readonly translate: StudioTranslate;
};

export type AIStudioWorkspaceController = {
  readonly parameterStore: StudioCapabilityParameterStore;
  readonly historyLoadState: StudioHistoryLoadState;
  readonly historyActions: StudioHistoryActions;
  readonly historyPanelState: StudioHistoryPanelState;
  readonly handleResult: (
    result: StudioCapabilityRunResult,
    prompt: string,
    runConfig?: StudioRunConfigSnapshot,
  ) => Promise<StudioRunHistoryRecord>;
  readonly appendHistoryRecord: (record: StudioRunHistoryRecord) => Promise<void>;
  readonly history: StudioRunHistory | null;
  readonly lastResult: StudioCapabilityRunResult | null;
  readonly historySelectionRequest: { readonly requestId: number; readonly record: StudioRunHistoryRecord } | null;
  readonly historySelectionPending: boolean;
  readonly historySelectionUnavailable: boolean;
  readonly selectHistoryRun: (record: StudioRunHistoryRecord) => void;
};

type AIStudioHistoryIssue =
  | { readonly kind: 'load'; readonly message: string; readonly saved?: boolean }
  | {
      readonly kind: 'save';
      readonly message: string;
      readonly records: readonly StudioRunHistoryRecord[];
      readonly cleanupPaths: readonly string[];
    };

export function useAIStudioWorkspaceController({
  historyRepository,
  registrations,
  onSelectCapability,
  historyPosition,
  translate,
}: AIStudioWorkspaceControllerOptions): AIStudioWorkspaceController {
  const [projection, setProjection] = useState<AIStudioHistoryProjection | null>(null);
  const [historyIssue, setHistoryIssue] = useState<AIStudioHistoryIssue | null>(null);
  const [lastResult, setLastResult] = useState<StudioCapabilityRunResult | null>(null);
  const [historySelectionRequest, setHistorySelectionRequest] = useState<{
    requestId: number;
    record: StudioRunHistoryRecord;
  } | null>(null);
  const [parameters, setParameters] = useState<StudioParameterState>(() => Object.freeze(Object.fromEntries(
    registrations.map((entry) => [entry.descriptor.id, entry.parameters.initial()]),
  )));
  const [historyPanel, setHistoryPanel] = useState<AIStudioHistoryPanelPreferences>(
    historyRepository.loadPanelPreferences,
  );
  const currentRepository = useRef(historyRepository);
  currentRepository.current = historyRepository;
  const projectionRef = useRef<AIStudioHistoryProjection | null>(null);
  projectionRef.current = projection;
  const pendingRemovedIdsRef = useRef(new Set<string>());
  const activeUndoToastsRef = useRef(new Set<string>());
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      for (const id of activeUndoToastsRef.current) nimiToast.dismiss(id);
      activeUndoToastsRef.current.clear();
      pendingRemovedIdsRef.current.clear();
    };
  }, []);

  useEffect(() => () => {
    for (const id of activeUndoToastsRef.current) nimiToast.dismiss(id);
    activeUndoToastsRef.current.clear();
    pendingRemovedIdsRef.current.clear();
  }, [historyRepository]);

  const refreshHistory = useCallback(async () => {
    try {
      const next = await historyRepository.load();
      if (!active.current || currentRepository.current !== historyRepository) return;
      setProjection(next);
      setHistoryIssue(current => current?.kind === 'save' ? current : null);
    } catch (error) {
      if (!active.current || currentRepository.current !== historyRepository) return;
      setHistoryIssue(current => current?.kind === 'save' ? current : {
        kind: 'load', saved: current?.saved, message: errorMessage(error, 'History load failed.'),
      });
    }
  }, [historyRepository]);

  useEffect(() => { void refreshHistory(); }, [refreshHistory]);

  // Integration workflows already own the actual run identity and privacy
  // policy. Commit through this repository and update the mounted workbench.
  const appendHistoryRecord = useCallback(async (record: StudioRunHistoryRecord) => {
    if (!active.current || currentRepository.current !== historyRepository) return;
    try {
      const next = await historyRepository.appendRecord(record);
      if (!active.current || currentRepository.current !== historyRepository) return;
      if ('refreshError' in next) {
        setHistoryIssue(current => current?.kind === 'save' ? current : { kind: 'load', saved: true, message: next.refreshError });
        return;
      }
      setProjection(next);
      setHistoryIssue((current) => {
        if (!current || current.kind === 'load') return null;
        const records = current.records.filter((pending) => pending.id !== record.id);
        return records.length === 0 && current.cleanupPaths.length === 0 ? null : { ...current, records };
      });
    } catch (error) {
      if (active.current && currentRepository.current === historyRepository) {
        setHistoryIssue((current) => ({
          kind: 'save', message: errorMessage(error, 'History persistence failed.'),
          records: [...(current?.kind === 'save' ? current.records.filter((pending) => pending.id !== record.id) : []), record],
          cleanupPaths: current?.kind === 'save' ? current.cleanupPaths : [],
        }));
      }
      throw error;
    }
  }, [historyRepository]);

  const parameterStore = useMemo(() => ({
    state: parameters,
    setParameters: (capabilityId: string, value: Readonly<Record<string, unknown>>) => {
      setParameters((current) => ({ ...current, [capabilityId]: value }));
    },
  }), [parameters]);

  const updateHistoryPanel = useCallback((patch: Partial<AIStudioHistoryPanelPreferences>) => {
    setHistoryPanel((current) => {
      const next = { ...current, ...patch };
      void Promise.resolve(historyRepository.savePanelPreferences(next));
      return next;
    });
  }, [historyRepository]);

  const historyActions = useMemo(() => ({
    removeRecord: async (recordId: string, deleteAssets = false) => {
      const currentProjection = projectionRef.current;
      const removedRecord = !deleteAssets && currentProjection
        ? Object.values(currentProjection.runHistory).flat().find((item) => item.id === recordId)
        : undefined;
      const removedMedia = !deleteAssets && currentProjection
        ? currentProjection.mediaHistory.filter((item) => (item.runId || item.id) === recordId)
        : [];
      if (!deleteAssets && removedRecord) {
        let undone = false;
        pendingRemovedIdsRef.current.add(recordId);
        setProjection((current) => current ? removeRecordFromProjection(current, recordId) : current);
        const removePromise = historyRepository.remove(recordId, false);
        let toastId = '';
        const restore = async () => {
          if (undone) return;
          undone = true;
          if (toastId) activeUndoToastsRef.current.delete(toastId);
          pendingRemovedIdsRef.current.delete(recordId);
          if (active.current && currentRepository.current === historyRepository) {
            setProjection((current) => current
              ? restoreRecordInProjection(current, removedRecord, removedMedia)
              : { runHistory: studioHistoryFromRecords([removedRecord]), mediaHistory: removedMedia });
          }
          try {
            await removePromise.catch(() => undefined);
            // Once Undo has been accepted, always complete the restore write against the
            // captured repository even if the workspace unmounts before removal settles.
            const restored = await historyRepository.appendRecord(removedRecord);
            if (!active.current || currentRepository.current !== historyRepository) return;
            if ('refreshError' in restored) {
              setHistoryIssue(current => current?.kind === 'save' ? current : { kind: 'load', saved: true, message: restored.refreshError });
              return;
            }
            setProjection(filterPendingRemovedProjection(restored, pendingRemovedIdsRef.current));
          } catch {
            if (active.current && currentRepository.current === historyRepository) {
              await refreshHistory();
              nimiToast.danger(translate('History.restoreFailed'));
            }
          }
        };
        toastId = nimiToast.success(translate('History.deletedRecordOnly'), {
          durationMs: 6000,
          action: {
            label: translate('Common.undo'),
            onClick: () => { void restore(); },
          },
        });
        activeUndoToastsRef.current.add(toastId);
        try {
          const outcome = await removePromise;
          pendingRemovedIdsRef.current.delete(recordId);
          if (undone || !active.current || currentRepository.current !== historyRepository) return;
          if (outcome.skipped > 0) {
            activeUndoToastsRef.current.delete(toastId);
            nimiToast.dismiss(toastId);
            setProjection(filterPendingRemovedProjection(outcome.projection, pendingRemovedIdsRef.current));
            nimiToast.danger(translate('History.deleteAssetFailed'));
          } else if (outcome.failed > 0) {
            activeUndoToastsRef.current.delete(toastId);
            nimiToast.dismiss(toastId);
            setProjection(filterPendingRemovedProjection(outcome.projection, pendingRemovedIdsRef.current));
            nimiToast.danger(translate('History.deleteFailed'));
          } else {
            setProjection(filterPendingRemovedProjection(outcome.projection, pendingRemovedIdsRef.current));
          }
        } catch {
          pendingRemovedIdsRef.current.delete(recordId);
          activeUndoToastsRef.current.delete(toastId);
          nimiToast.dismiss(toastId);
          if (!undone && active.current && currentRepository.current === historyRepository) {
            await refreshHistory();
            nimiToast.danger(translate('History.deleteFailed'));
          }
        }
        return;
      }
      try {
        const outcome = await historyRepository.remove(recordId, deleteAssets);
        setProjection(filterPendingRemovedProjection(outcome.projection, pendingRemovedIdsRef.current));
        if (outcome.skipped > 0) nimiToast.danger(translate('History.deleteAssetFailed'));
        else if (outcome.failed > 0) nimiToast.danger(translate('History.deleteFailed'));
        else nimiToast.success(translate(deleteAssets ? 'History.deletedRecordAndAsset' : 'History.deletedRecordOnly'));
      } catch {
        await refreshHistory();
        nimiToast.danger(translate('History.deleteFailed'));
      }
    },
    clearScope: async (capabilityId: string | null, deleteAssets: boolean) => {
      try {
        const outcome = await historyRepository.clear(capabilityId, deleteAssets);
        setProjection(outcome.projection);
        const message = deleteAssets
          ? translate('History.clearOutcome', {
              completed: outcome.completed,
              skipped: outcome.skipped,
              failed: outcome.failed,
            })
          : translate(outcome.failed > 0 || outcome.skipped > 0
            ? 'History.clearFailed'
            : 'History.clearedRecordsOnly');
        const tone = studioHistoryClearOutcomeTone(outcome);
        nimiToast[tone](message);
      } catch {
        await refreshHistory();
        nimiToast.danger(translate('History.clearFailed'));
      }
    },
  }), [historyRepository, refreshHistory, translate]);

  const historyPanelState = useMemo(() => ({
    ...historyPanel,
    imageRecords: projection?.mediaHistory ?? [],
    setCollapsed: (collapsed: boolean) => updateHistoryPanel({ collapsed }),
    setScope: (scope: StudioHistoryPanelScope) => updateHistoryPanel({ scope }),
    setHideFailures: (hideFailures: boolean) => updateHistoryPanel({ hideFailures }),
  }), [historyPanel, projection?.mediaHistory, updateHistoryPanel]);

  const handleResult = useCallback(async (
    result: StudioCapabilityRunResult,
    prompt: string,
    runConfig?: StudioRunConfigSnapshot,
  ) => {
    setLastResult(result);
    const identity = await historyRepository.nextIdentity();
    const status = historyRepository.statusForResult?.(result);
    const record = result.recordedHistory ?? createStudioRunHistoryRecord({
      result,
      prompt,
      runId: identity.runId,
      createdAt: identity.createdAt,
      runConfig,
      ...(status ? { status } : {}),
    });
    let outcome: AIStudioHistoryPersistOutcome;
    try {
      outcome = await historyRepository.persist({ result, record });
    } catch (error) {
      const message = errorMessage(error, 'History persistence failed.');
      setHistoryIssue(current => ({ kind: 'save', message,
        records: [...(current?.kind === 'save' ? current.records.filter(item => item.id !== record.id) : []), record],
        cleanupPaths: current?.kind === 'save' ? current.cleanupPaths : [] }));
      throw new Error(message);
    }
    if (outcome.ok) {
      const refreshIssue = 'refreshError' in outcome ? { kind: 'load' as const, saved: true, message: outcome.refreshError } : null;
      if ('projection' in outcome) setProjection(outcome.projection);
      setHistoryIssue((current) => {
        if (!current || current.kind === 'load') return refreshIssue;
        const records = current.records.filter((pending) => pending.id !== record.id
          && !(pending.capabilityId === record.capabilityId && pending.result?.ok && record.result?.ok
            && 'jobId' in pending.result && 'jobId' in record.result && pending.result.jobId === record.result.jobId));
        return records.length === 0 && current.cleanupPaths.length === 0
          ? refreshIssue
          : { ...current, records };
      });
      return outcome.record ?? record;
    }
    if (outcome.displayFailure) {
      const capability = registrations.find((item) => item.descriptor.id === result.capabilityId)?.descriptor;
      if (capability) {
        setLastResult(createStudioNonSuccess(
          capability,
          outcome.displayFailure.reason,
          outcome.displayFailure.message,
          translate,
        ));
      }
    }
    setHistoryIssue((current) => ({
      kind: 'save',
      message: outcome.message,
      records: outcome.retryRecord
        ? [...(current?.kind === 'save' ? current.records.filter((item) => item.id !== record.id) : []), record]
        : current?.kind === 'save' ? current.records : [],
      cleanupPaths: [...new Set([
        ...(current?.kind === 'save' ? current.cleanupPaths : []),
        ...outcome.remainingCleanupPaths,
      ])],
    }));
    throw new Error(outcome.message);
  }, [historyRepository, registrations, translate]);

  const retryHistory = useCallback(async () => {
    const issue = historyIssue;
    if (!issue || issue.kind === 'load') {
      await refreshHistory();
      return;
    }
    let cleanup: AIStudioArtifactCleanupOutcome;
    try {
      cleanup = await historyRepository.cleanupArtifacts(issue.cleanupPaths);
    } catch (error) {
      setHistoryIssue(current => current?.kind === 'save'
        ? { ...current, message: errorMessage(error, 'History cleanup failed.') } : current);
      return;
    }
    let refreshError: string | undefined;
    const retryErrors = [...cleanup.failures];
    let completed = 0;
    let nextProjection: AIStudioHistoryProjection | null = null;
    for (const record of issue.records) {
      try {
        const saved = await historyRepository.appendRecord(record);
        if ('refreshError' in saved) refreshError = saved.refreshError;
        else nextProjection = saved;
        completed += 1;
      } catch (error) {
        retryErrors.push(errorMessage(error, 'History persistence failed.'));
        break;
      }
    }
    if (!active.current || currentRepository.current !== historyRepository) return;
    if (nextProjection) setProjection(nextProjection);
    const attemptedIds = new Set(issue.records.slice(0, completed).map(record => record.id));
    const clearedPaths = new Set(issue.cleanupPaths.filter(path => !cleanup.remainingCleanupPaths.includes(path)));
    setHistoryIssue(current => {
      if (current?.kind !== 'save') return current;
      const records = current.records.filter(record => !attemptedIds.has(record.id));
      const cleanupPaths = current.cleanupPaths.filter(path => !clearedPaths.has(path));
      if (retryErrors.length || records.length || cleanupPaths.length) {
        return { ...current, records, cleanupPaths, message: retryErrors.join(' ') || current.message };
      }
      return refreshError ? { kind: 'load', saved: true, message: refreshError } : null;
    });
  }, [historyIssue, historyRepository, refreshHistory]);

  const selectionEntry = useRef<string | null>(null);
  const selectedRecord = historyPosition ? Object.values(projection?.runHistory ?? {}).flat().find(item => item.id === historyPosition.runId && item.capabilityId === historyPosition.capabilityId) : undefined;
  useEffect(() => {
    if (!historyPosition) { selectionEntry.current = null; setHistorySelectionRequest(null); return; }
    const record = selectedRecord;
    if (!record) { setHistorySelectionRequest(null); return; }
    if (selectionEntry.current === historyPosition.entryKey) return;
    selectionEntry.current = historyPosition.entryKey;
    setHistorySelectionRequest(current => ({ requestId: (current?.requestId ?? 0) + 1, record }));
  }, [historyPosition?.runId, historyPosition?.entryKey, selectedRecord]);

  const selectHistoryRun = useCallback((record: StudioRunHistoryRecord) => {
    if (!registrations.some((entry) => entry.descriptor.id === record.capabilityId)) {
      nimiToast.warning(translate('History.unsupportedCapability'));
      return;
    }
    if (selectedRecord?.id === record.id && selectedRecord.capabilityId === record.capabilityId) {
      setHistorySelectionRequest(current => ({ requestId: (current?.requestId ?? 0) + 1, record: selectedRecord }));
      return;
    }
    onSelectCapability(record.capabilityId, record.id);
  }, [onSelectCapability, registrations, selectedRecord, translate]);

  return {
    parameterStore,
    historyLoadState: {
      title: translate(historyIssue?.kind === 'save' ? 'History.saveFailedTitle' : historyIssue?.saved ? 'History.savedRefreshFailedTitle' : 'History.loadFailedTitle'),
      error: historyIssue?.message ?? null,
      retry: () => { void retryHistory(); },
    },
    historyActions,
    historyPanelState,
    handleResult,
    appendHistoryRecord,
    history: projection?.runHistory ?? null,
    lastResult,
    historySelectionRequest,
    historySelectionPending: Boolean(historyPosition && !projection && !historyIssue),
    historySelectionUnavailable: Boolean(historyPosition && ((projection && !selectedRecord) || (!projection && historyIssue))),
    selectHistoryRun,
  };
}

export function AIStudioWorkspace({
  registration,
  registrations,
  runtime,
  controller,
  onOpenAIConfig,
  renderAIConfigPanel,
  verboseConsole = false,
  draftPersistence = true,
  headerActions,
  rootTestId,
}: AIStudioWorkspaceProps) {
  const { translate } = useAIStudioHost();
  if (controller.historySelectionPending) {
    return <div className="p-5"><LoadingSkeleton lines={4} label={translate('History.positionLoading')} /></div>;
  }
  if (controller.historySelectionUnavailable) {
    return <div className="p-5"><InlineAlert tone="warning">
      <p>{controller.historyLoadState.error ?? translate('History.positionUnavailable')}</p>
      <Button onClick={controller.historyLoadState.retry}>{translate('Common.retry')}</Button>
    </InlineAlert></div>;
  }
  return (
    <StudioCapabilityParameterContext.Provider value={controller.parameterStore}>
      <StudioHistoryLoadContext.Provider value={controller.historyLoadState}>
        <StudioHistoryActionsContext.Provider value={controller.historyActions}>
          <StudioHistoryPanelContext.Provider value={controller.historyPanelState}>
            <StudioHistoryResultContext.Provider value={controller.handleResult}>
            <SectionAITesting
              registration={registration}
              registrations={registrations}
              runtime={runtime}
              onResult={controller.handleResult}
              history={controller.history}
              lastResult={controller.lastResult}
              historySelectionRequest={controller.historySelectionRequest}
              onSelectHistoryRun={controller.selectHistoryRun}
              verboseConsole={verboseConsole}
              draftPersistence={draftPersistence}
              headerActions={headerActions}
              onOpenAIConfig={onOpenAIConfig}
              renderAIConfigPanel={renderAIConfigPanel}
              rootTestId={rootTestId}
            />
            </StudioHistoryResultContext.Provider>
          </StudioHistoryPanelContext.Provider>
        </StudioHistoryActionsContext.Provider>
      </StudioHistoryLoadContext.Provider>
    </StudioCapabilityParameterContext.Provider>
  );
}

function removeRecordFromProjection(
  projection: AIStudioHistoryProjection,
  recordId: string,
): AIStudioHistoryProjection {
  const remainingRuns = Object.values(projection.runHistory).flat().filter((item) => item.id !== recordId);
  return {
    runHistory: studioHistoryFromRecords(remainingRuns),
    mediaHistory: projection.mediaHistory.filter((item) => (item.runId || item.id) !== recordId),
  };
}

function filterPendingRemovedProjection(
  projection: AIStudioHistoryProjection,
  pendingRemovedIds: ReadonlySet<string>,
): AIStudioHistoryProjection {
  if (pendingRemovedIds.size === 0) return projection;
  const remainingRuns = Object.values(projection.runHistory).flat().filter((item) => !pendingRemovedIds.has(item.id));
  return {
    runHistory: studioHistoryFromRecords(remainingRuns),
    mediaHistory: projection.mediaHistory.filter((item) => !pendingRemovedIds.has(item.runId || item.id)),
  };
}

function restoreRecordInProjection(
  projection: AIStudioHistoryProjection,
  record: StudioRunHistoryRecord,
  mediaRows: readonly StudioMediaHistoryRecord[],
): AIStudioHistoryProjection {
  const restoredMediaIds = new Set(mediaRows.map((item) => item.id));
  const mergedMedia = [
    ...mediaRows,
    ...projection.mediaHistory.filter((item) => !restoredMediaIds.has(item.id)),
  ].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return {
    runHistory: appendStudioRunHistoryRecord(projection.runHistory, record),
    mediaHistory: mergedMedia,
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : String(error || fallback);
}
