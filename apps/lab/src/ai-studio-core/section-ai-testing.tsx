import { StudioJobRecoveryPanel } from './job-recovery-panel.js';
import { isStudioJobRecoveryCapability } from './job-recovery.js';
import { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, IconButton, LoadingSkeleton, InlineAlert, nimiToast, OverlayShell, StatusBadge, Tooltip } from '@nimiplatform/kit/ui';
import { PanelRight, SquarePen } from 'lucide-react';
import { createBrowserDataUrlAttachmentAdapter, useChatComposer, type BrowserDataUrlAttachment } from '@nimiplatform/kit/features/chat/headless';
import { notifyStudioAIConfigChanged } from './ai-config.js';
import { useAIStudioHost } from './host-context.js';
import type { StudioCapabilityRegistration } from './module-registration.js';
import type { StudioParameterValue } from './parameters.js';
import type { StudioCapabilityRunResult, StudioRuntimeInspection } from './runtime-types.js';
import { restoreStudioCapabilityRunResult, type StudioRunConfigSnapshot, type StudioRunHistory, type StudioRunHistoryRecord } from './history.js';
import { CapabilityRunHistory, DrawerErrorBoundary, downloadTextFile, resultPlainText, statusForCapability, type CapabilityStatus, type SectionAITestingProps } from './section-ai-testing-surface.js';
import { TextStudioComposer, TextStudioStartState } from './section-ai-testing-composer.js';
import { ScenarioJobStatus } from '@nimiplatform/sdk/runtime/wire-types';
import {
  STUDIO_TEXT_MEDIA_MIMES,
  canCancelStudioCapabilityRun,
  hasStudioCapabilityRunInput,
  textStudioMediaInputAvailable,
  usesVerbatimStudioPrompt,
} from './section-ai-testing-input.js';
import { TextStudioResultState } from './section-ai-testing-result.js';
import { readStudioTextReplayMedia, readStudioLocateReplayImage } from './text-media-replay.js';
import { exportStudioAsset } from './section-ai-testing-output.js';
import { canConfigureRunTarget, createRunConfigSnapshot, effectiveTextStudioPromptStyle, studioConfiguredTargetLabel, textStudioDirectiveForTarget, textStudioRunTargetIntentSummary, textStudioRuntimePrompt, useStudioRunTargetSummary, type TextStudioActiveRun } from './section-ai-testing-run.js';
import { StudioCapabilityParameterContext, StudioHistoryLoadContext, StudioHistoryPanelContext } from './contexts.js';

// Admission pill labels are keyed by the typed status so locale changes do not
// touch the admission state machine in section-ai-testing-admission.ts.
const ADMISSION_STATUS_LABEL_KEY: Partial<Record<CapabilityStatus['label'], string>> = {
  configured: 'StudioShell.statusConfigured',
  blocked: 'StudioShell.statusBlocked',
  'not admitted': 'StudioShell.statusNotAdmitted',
  'SDK gap': 'StudioShell.statusSdkGap',
  checking: 'StudioShell.statusChecking',
};

function TextStudioShell({
  registration,
  registrations,
  runtime,
  lastResult,
  onResult,
  verboseConsole,
  draftPersistence,
  onOpenConfig,
  history,
  historySelectionRequest,
  onSelectHistoryRun,
  headerActions,
}: {
  registration: StudioCapabilityRegistration;
  registrations: readonly StudioCapabilityRegistration[];
  runtime: StudioRuntimeInspection | null;
  lastResult: StudioCapabilityRunResult | null;
  onResult: (result: StudioCapabilityRunResult, prompt: string, runConfig?: StudioRunConfigSnapshot) => StudioRunHistoryRecord | null | Promise<StudioRunHistoryRecord | null>;
  verboseConsole: boolean;
  draftPersistence: boolean;
  onOpenConfig?: () => void;
  history: StudioRunHistory | null;
  historySelectionRequest: { requestId: number; record: StudioRunHistoryRecord } | null;
  onSelectHistoryRun: (record: StudioRunHistoryRecord) => void;
  headerActions?: ReactNode;
}) {
  const rendererHost = useAIStudioHost();
  const transportConnected = rendererHost.transportConnected ?? true;
  const t = rendererHost.translate;
  const capability = registration.descriptor;
  const historyLoad = useContext(StudioHistoryLoadContext);
  const parameterStore = useContext(StudioCapabilityParameterContext);
  const ParameterPanel = registration.parameterPanel;
  const profile = registration.profile;
  const preset = registration.preset;
  const [prompt, setPrompt] = useState(preset.prompt);
  const promptEditRevision = useRef(0);
  const promptOwner = useRef<{ key: string; session?: string; view?: string; edited: boolean } | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [context, setContext] = useState('');
  const [executingRun, setExecutingRun] = useState<TextStudioActiveRun | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const inputPreparationsRef = useRef(new Map<string, number>());
  const [inputPreparations, setInputPreparations] = useState<ReadonlyMap<string, number>>(inputPreparationsRef.current);
  const startInputPreparation = useCallback(() => {
    const id = capability.id;
    const update = (delta: number) => {
      const next = new Map(inputPreparationsRef.current);
      const count = (next.get(id) ?? 0) + delta;
      if (count > 0) next.set(id, count);
      else next.delete(id);
      inputPreparationsRef.current = next;
      setInputPreparations(next);
    };
    update(1);
    return () => update(-1);
  }, [capability.id]);
  const preparingInput = inputPreparations.has(capability.id);
  const [activeRun, setActiveRun] = useState<TextStudioActiveRun | null>(null);
  const [sessionRuns, setSessionRuns] = useState<Record<string, TextStudioActiveRun>>({});
  const historyPanel = useContext(StudioHistoryPanelContext);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const historyToggleRef = useRef<HTMLButtonElement>(null);
  const [compactHistory, setCompactHistory] = useState(false);
  const [compactHistoryOpen, setCompactHistoryOpen] = useState(false);
  const historyCollapsed = compactHistory ? !compactHistoryOpen : historyPanel?.collapsed ?? true;
  const runSeqRef = useRef(0);
  const [observationIssue, setObservationIssue] = useState(false);
  const abortControllerRef = useRef<{ runId: string; controller: AbortController; observation: AbortController } | null>(null);
  const submittingRef = useRef(false);
  const running = executingRun !== null;
  const displayingExecution = executingRun !== null && activeRun?.id === executingRun.id;
  const displayedRun = displayingExecution ? executingRun : activeRun;
  const expandedHistoryErrorRef = useRef<string | null>(null);
  const textMediaCapability = capability.id === 'text.generate' || capability.id === 'chat.stream';
  const attachmentAdapter = useMemo(
    () => createBrowserDataUrlAttachmentAdapter({
      idPrefix: 'studio-attachment',
      ...(capability.id === 'vision.locate'
        ? { maxAttachments: 1, accept: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] }
        : textMediaCapability
          ? { maxAttachments: 8, accept: [...STUDIO_TEXT_MEDIA_MIMES] }
          : {}),
    }),
    [capability.id, textMediaCapability],
  );
  const composerState = useChatComposer<BrowserDataUrlAttachment>({
    adapter: { submit: async () => {} },
    attachmentAdapter,
    text: prompt,
    onTextChange: updatePrompt,
    disabled: running,
  });
  const hasRequiredImage = capability.id !== 'vision.locate'
    || (composerState.attachments.length === 1 && composerState.attachments[0]?.kind === 'image');
  const hasActiveRun = Boolean(displayedRun);
  const currentResult = displayedRun
    ? displayedRun.result ?? (displayedRun.record
      ? restoreStudioCapabilityRunResult(displayedRun.record, (id) => (
        registrations.find((item) => item.descriptor.id === id)?.descriptor.label ?? null
      ))
      : null)
    : lastResult?.capabilityId === capability.id ? lastResult : null;
  const savedTextMedia = (currentResult?.ok && (currentResult.output.kind === 'text' || currentResult.output.kind === 'vision-locate') ? currentResult.output.sourceImage : undefined)
    ?? displayedRun?.replayMedia;
  const displayedAttachmentCount = displayedRun?.record?.runConfig?.promptControls.attachmentCount
    ?? displayedRun?.attachmentCount ?? (savedTextMedia ? 1 : 0);
  const textMediaReplayable = capability.id === 'vision.locate'
    ? Boolean(savedTextMedia) && displayedRun?.record?.status !== 'unavailable'
    : !textMediaCapability ||
    (displayedAttachmentCount === 0 && !savedTextMedia) ||
    (displayedAttachmentCount <= 1 && Boolean(savedTextMedia) && displayedRun?.record?.status !== 'unavailable');
  const runTarget = useStudioRunTargetSummary(registration, runtime);
  const activeResource = runTarget.effectiveSelection?.resource;
  const cloudSource = activeResource?.oneofKind === 'cloud' ? activeResource.cloud.target.target.targetSource : undefined;
  const admission = statusForCapability(registration, runTarget, null, t);
  const mediaInputState = runTarget.snapshot
    ? (composerState.attachments.length > 0
      ? (composerState.attachments.every((attachment) => textStudioMediaInputAvailable(runTarget.snapshot!, attachment.mimeType)) ? 'supported' : 'unsupported')
      : (textStudioMediaInputAvailable(runTarget.snapshot) ? 'supported' : 'unsupported'))
    : (runTarget.configReadFailed ? 'unavailable' : 'checking');
  const canRetryPreparation = capability.execution === 'runtime-sdk'
    && (runTarget.status === 'checking' || runTarget.status === 'not-admitted' || runTarget.configReadFailed);
  const requiresPrompt = profile.inputKind !== 'none';
  const supportsMedia = profile.supportsAttachments;
  const attachmentBlocked = textMediaCapability && composerState.attachments.length > 0 && mediaInputState !== 'supported';
  const capabilityParameters = parameterStore?.state[capability.id] ?? registration.parameters.initial();
  const effectiveCapabilityParameters = useMemo(() => registration.parameters.project(
    runTarget.source,
    capabilityParameters,
  ), [capabilityParameters, registration.parameters, runTarget.source]);
  const parameterSummary = registration.parameters.summarize(effectiveCapabilityParameters);
  const hasAlternativeInput = registration.parameters.hasAlternativeInput(effectiveCapabilityParameters);
  const promptEnabled = profile.inputKind !== 'url' || runtime?.mode !== 'remote-app';
  const inputIssueKey = registration.parameters.requiredInputIssue?.(effectiveCapabilityParameters, runTarget.effectiveSelection, prompt);
  const recordedInput = registration.parameters.recordedInput;
  const displayedRunPrompt = displayedRun?.prompt;
  // A parameter-owned input reruns the displayed run's recorded request, which
  // stays valid however the current parameters have changed since.
  const displayedRunParameters = useMemo(() => {
    if (!displayedRun || displayedRun.record?.status === 'unavailable' || displayedRun.record?.inputTruncated) return null;
    if (displayedRun.submittedParameters) return displayedRun.submittedParameters;
    if (registration.parameters.restoreRecordedParameters) {
      return registration.parameters.restoreRecordedParameters(
        displayedRun.record?.runConfig?.target.params,
        displayedRun.record?.result,
        displayedRunPrompt,
      );
    }
    if (recordedInput) {
      const restored = displayedRunPrompt === undefined ? null : recordedInput.decode(displayedRunPrompt);
      return restored ? { ...capabilityParameters, ...restored } : null;
    }
    // A parameter-owned media request needs an explicit restoration rule.
    // The current draft is not a source for a historical request.
    return profile.requiresParameterInput ? null : capabilityParameters;
  }, [displayedRun, displayedRunPrompt, recordedInput, registration.parameters, profile.requiresParameterInput, capabilityParameters]);
  const displayedRunReplayable = displayedRunParameters !== null
    && (!profile.requiresParameterInput || registration.parameters.hasAlternativeInput(displayedRunParameters));
  const replayAssetPaths = ['sourceRelativePath', 'targetRelativePath']
    .map(key => displayedRunParameters?.[key])
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const replayAssetKey = JSON.stringify([displayedRun?.id, ...replayAssetPaths]);
  const [replayAssets, setReplayAssets] = useState<{ key: string; available: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    if (!displayedRunReplayable || replayAssetPaths.length === 0) return;
    void Promise.all(replayAssetPaths.map(relativePath => rendererHost.sdk.assets.stat(relativePath))).then(
      () => { if (active) setReplayAssets({ key: replayAssetKey, available: true }); },
      () => { if (active) setReplayAssets({ key: replayAssetKey, available: false }); },
    );
    return () => { active = false; };
  }, [displayedRunReplayable, replayAssetKey, rendererHost.sdk.assets]);
  const replayAssetsChecking = replayAssetPaths.length > 0 && replayAssets?.key !== replayAssetKey;
  const replayAssetsAvailable = replayAssetPaths.length === 0
    || (replayAssets?.key === replayAssetKey && replayAssets.available);

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const compact = entry.contentRect.width <= 1080;
      setCompactHistory(compact);
      if (!compact) setCompactHistoryOpen(false);
    });
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const error = historyLoad?.error ?? null;
    if (!error) {
      expandedHistoryErrorRef.current = null;
      return;
    }
    if (expandedHistoryErrorRef.current === error) return;
    expandedHistoryErrorRef.current = error;
    if (compactHistory) setCompactHistoryOpen(true);
    else historyPanel?.setCollapsed(false);
  }, [historyLoad?.error, historyPanel, compactHistory]);

  function updatePrompt(nextPrompt: string) {
    const editRevision = ++promptEditRevision.current;
    if (promptOwner.current) promptOwner.current.edited = true;
    setPrompt(nextPrompt);
    setDraftError(null);
    if (!transportConnected) return;
    void rendererHost.app.commands.savePromptDraft({
      surfaceId: 'ai-capabilities',
      capabilityId: capability.id,
      scenarioId: preset.id,
    }, nextPrompt, draftPersistence).catch(error => { if (editRevision === promptEditRevision.current) setDraftError(error instanceof Error ? error.message : String(error)); });
  }

  useEffect(() => {
    abortControllerRef.current?.observation.abort('studio-capability-changed');
    abortControllerRef.current = null;
    let active = true;
    const editRevision = ++promptEditRevision.current;
    const key = JSON.stringify([capability.id, preset.id, draftPersistence]);
    const previous = promptOwner.current;
    const sameWebView = previous?.key === key && Boolean(rendererHost.webViewKey)
      && previous.view === rendererHost.webViewKey;
    const keepEdited = sameWebView && previous.edited;
    promptOwner.current = { key, session: rendererHost.sessionScopeKey, view: rendererHost.webViewKey, edited: keepEdited };
    setDraftError(null);
    if (transportConnected && !keepEdited) {
      void rendererHost.app.projection.promptDraft({
        surfaceId: 'ai-capabilities',
        capabilityId: capability.id,
        scenarioId: preset.id,
      }, draftPersistence).then(draft => {
        if (active && editRevision === promptEditRevision.current) setPrompt(draft.prompt ?? preset.prompt);
      }).catch(error => { if (active) setDraftError(error instanceof Error ? error.message : String(error)); });
    }
    runSeqRef.current += 1;
    if (!sameWebView) {
      setPrompt(preset.prompt);
      setContext('');
      setActiveRun(null);
      setSessionRuns({});
    }
    setExecutingRun(null);
    setCancelRequested(false);
    setObservationIssue(false);
    setStreamingText(null);
    return () => { active = false; };
  }, [capability.id, draftPersistence, preset, rendererHost, transportConnected]);

  useEffect(() => () => {
    promptEditRevision.current += 1;
    runSeqRef.current += 1;
    abortControllerRef.current?.observation.abort('studio-view-closed');
  }, []);

  // Replaying a run whose input lives in its parameters rebuilds them from the
  // recorded request instead of reading the current parameters.
  function runParametersFor(replayedInput: string | null): StudioParameterValue | null {
    return replayedInput === null ? capabilityParameters : displayedRunParameters;
  }

  async function run(nextPrompt = prompt, nextContext = context, replay = false) {
    if (!transportConnected || abortControllerRef.current || submittingRef.current) return;
    if (!replay && inputPreparationsRef.current.has(capability.id)) return;
    if (replay && !textMediaReplayable) return;
    if (replay && (!displayedRunReplayable || !replayAssetsAvailable)) return;
    const replayTextMedia = replay && (textMediaCapability || capability.id === 'vision.locate');
    let runAttachments = replayTextMedia ? [] : [...composerState.attachments];
    const attachmentCount = supportsMedia ? (replayTextMedia ? (savedTextMedia ? 1 : displayedAttachmentCount) : runAttachments.length) : 0;
    const runParameters = runParametersFor(replay ? nextPrompt : null);
    if (!runParameters) return;
    const runEffectiveParameters = replay && registration.parameters.restoreRecordedParameters
      ? runParameters
      : registration.parameters.project(runTarget.source, runParameters);
    if (registration.parameters.requiredInputIssue?.(runEffectiveParameters, runTarget.effectiveSelection, nextPrompt)) return;
    const runHasAlternativeInput = registration.parameters.hasAlternativeInput(runEffectiveParameters);
    // Raw document inputs retain their original whitespace so annotation
    // offsets refer to the exact text the user entered. A parameter-owned input
    // records its complete encoded request.
    const displayPrompt = recordedInput
      ? (runHasAlternativeInput ? recordedInput.encode(runEffectiveParameters) : '')
      : !promptEnabled ? '' : profile.rawPrompt ? nextPrompt : nextPrompt.trim();
    if (!hasStudioCapabilityRunInput({ requiresPrompt, prompt: displayPrompt, hasAlternativeInput: runHasAlternativeInput })) return;
    if ((capability.id === 'music.transcribe' || capability.id === 'audio.voice.convert' || capability.id === 'audio.separate') && !runHasAlternativeInput) return;
    if (profile.requiresParameterInput && !runHasAlternativeInput) return;
    if (!(replay && capability.id === 'vision.locate' ? Boolean(savedTextMedia) : hasRequiredImage)) return;
    if (!runTarget.canDispatch) return;
    submittingRef.current = true;
    const preRefreshSeq = runSeqRef.current;
    try {
      const refresh = await runTarget.waitForTargetRefresh(
        runTarget.effectiveSelection?.resource?.oneofKind === 'local',
      );
      if (runSeqRef.current !== preRefreshSeq || abortControllerRef.current) return;
      if (refresh.waited) {
        if (!refresh.snapshot) return;
        if (refresh.snapshot.revision !== runTarget.snapshot?.revision) {
          setDraftError(t('Studio.run.targetChanged'));
          return;
        }
        if (runTarget.capabilityContract) {
          const refreshedSelection = refresh.snapshot.effectiveSelections.find(
            (item) => item.capabilityContract === runTarget.capabilityContract,
          );
          if (!refreshedSelection || refreshedSelection.state !== 'ready') return;
          const issue = registration.parameters.requiredInputIssue?.(runEffectiveParameters, refreshedSelection, nextPrompt);
          if (issue) { setDraftError(t(issue)); return; }
          const refreshedResource = refreshedSelection.resource;
          const refreshedSource = refreshedResource?.oneofKind === 'local'
            ? 'local'
            : refreshedResource?.oneofKind === 'cloud'
              ? 'cloud'
              : refreshedResource?.oneofKind === 'external'
                ? 'external'
                : 'unknown';
          const refreshedTargetRef = refreshedResource?.oneofKind === 'local'
            ? refreshedResource.local.loadoutRef
            : refreshedResource?.oneofKind === 'cloud'
              ? (refreshedResource.cloud.target.target.modelId || undefined)
              : refreshedResource?.oneofKind === 'external'
                ? `${refreshedResource.external.executor.executorRef}:${refreshedResource.external.target.targetRef}`
                : undefined;
          if (refreshedSelection.localLoadoutRevision !== runTarget.effectiveSelection?.localLoadoutRevision
            || (refreshedSource !== 'unknown' && refreshedSource !== runTarget.source)
            || (runTarget.targetRef && refreshedTargetRef && refreshedTargetRef !== runTarget.targetRef)) {
            setDraftError(t('Studio.run.targetChanged'));
            return;
          }
        }
      }
    } finally {
      submittingRef.current = false;
    }
    if (draftError === t('Studio.run.targetChanged')) setDraftError(null);
    const runSeq = runSeqRef.current + 1;
    runSeqRef.current = runSeq;
    const abortController = new AbortController();
    const observationController = new AbortController();
    const startedAt = rendererHost.clock.now();
    // Capture the submitted file and controls independently of later draft edits.
    // Persisted history still receives only the contract's summary below.
    const submittedParameters = structuredClone(runEffectiveParameters);
    const pendingRun: TextStudioActiveRun = {
      attachmentCount,
      submittedParameters,
      ...(replayTextMedia && savedTextMedia ? { replayMedia: savedTextMedia } : {}),
      id: `pending-${startedAt}`,
      prompt: displayPrompt || (runHasAlternativeInput ? '' : preset.prompt),
      context: nextContext.trim(),
      createdAt: new Date(startedAt).toISOString(),
      configuredTarget: { source: runTarget.source, targetLabel: runTarget.targetLabel },
      result: null,
      record: null,
      error: null,
    };
    abortControllerRef.current = { runId: pendingRun.id, controller: abortController, observation: observationController };
    setActiveRun(pendingRun);
    setExecutingRun(pendingRun);
    setCancelRequested(false);
    setObservationIssue(false);
    const runConfig = createRunConfigSnapshot({
      target: runTarget,
      promptStyle: profile.controls.includes('tone') || profile.controls.includes('length')
        ? effectiveTextStudioPromptStyle(runTarget) : null,
      context: nextContext, attachmentCount,
      requestParameters: registration.parameters.summarize(submittedParameters),
    });
    try {
      let result: StudioCapabilityRunResult;
      try {
        if (replayTextMedia && savedTextMedia) {
          try {
            const readSaved = capability.id === 'vision.locate' ? readStudioLocateReplayImage : readStudioTextReplayMedia;
            runAttachments = [await readSaved(rendererHost.sdk.assets, savedTextMedia, abortController.signal)];
          } catch (error) {
            if (abortController.signal.aborted) throw error;
            throw new Error(t('Studio.profiles.textGenerate.savedMediaUnavailable'));
          }
        }
        abortController.signal.throwIfAborted();
        const isStreaming = capability.id === 'chat.stream'
          || (capability.id === 'text.tools' && submittedParameters.delivery === 'stream');
        if (isStreaming) setStreamingText('');
        const directive = textStudioDirectiveForTarget(runTarget, profile);
        const emptyMediaPrompt = (capability.id === 'world.generate' || capability.id === 'video.generate')
          && runHasAlternativeInput && !displayPrompt && !nextContext.trim();
        const plainDocument = capability.id === 'text.embed' && !nextContext.trim();
        const mediaUnsupported = textMediaCapability && runAttachments.length > 0
          && !(await rendererHost.sdk.aiConfig.getSnapshot().then((liveSnapshot) => (
            runAttachments.every((attachment) => textStudioMediaInputAvailable(liveSnapshot, attachment.mimeType))
          )));
        if (mediaUnsupported) {
          result = {
            ok: false, capabilityId: capability.id, reason: 'input-invalid',
            message: t('Studio.profiles.textGenerate.imageTargetUnsupported'),
            actionHint: t('Studio.profiles.textGenerate.imageTargetUnsupported'),
            missingSurface: capability.missingSurface,
          };
        } else result = await rendererHost.sdk.runCapability({
          capabilityId: capability.id,
          recordedRunConfig: runConfig,
          recordedCreatedAt: pendingRun.createdAt,
          recordedPrompt: displayPrompt,
          prompt: emptyMediaPrompt || plainDocument || usesVerbatimStudioPrompt(capability.id) || profile.rawPrompt || recordedInput
            ? displayPrompt
            : textStudioRuntimePrompt(displayPrompt, nextContext, directive),
          scenarioId: preset.id,
          onPartial: isStreaming ? (text) => {
            if (runSeqRef.current === runSeq) setStreamingText(text);
          } : undefined,
          attachments: supportsMedia ? runAttachments : undefined,
          parameters: submittedParameters,
          signal: abortController.signal,
          observationSignal: observationController.signal,
          onObservation: response => {
            if (runSeqRef.current === runSeq) setObservationIssue(Boolean(response.observationIssue));
          },
          onJobUpdate: job => {
            if (runSeqRef.current !== runSeq) return;
            const jobStatus = job.status === ScenarioJobStatus.QUEUED || job.status === ScenarioJobStatus.SUBMITTED ? 'queued' : job.status === ScenarioJobStatus.RUNNING ? 'running' : undefined;
            const totalSteps = Number.isFinite(job.progressTotalSteps) && job.progressTotalSteps > 0 ? Math.trunc(job.progressTotalSteps) : 0;
            const currentStep = Number.isFinite(job.progressCurrentStep) && job.progressCurrentStep >= 0 ? Math.trunc(job.progressCurrentStep) : 0;
            const percent = Number.isFinite(job.progressPercent) ? Math.max(0, Math.min(100, Math.round(job.progressPercent))) : 0;
            const jobProgress = totalSteps > 0 ? { percent, currentStep, totalSteps } : undefined;
            if (job.jobId || jobStatus || jobProgress) {
              setExecutingRun(current => current?.id === pendingRun.id
                ? {
                    ...current,
                    ...(job.jobId ? { jobId: job.jobId } : {}),
                    ...(jobStatus ? { jobStatus } : {}),
                    jobProgress,
                  }
                : current);
            }
          },
        });
      } catch (error) {
        const aborted = error instanceof Error && error.name === 'AbortError';
        const message = aborted ? t('Studio.profiles.textGenerate.imageStopped')
          : error instanceof Error ? error.message : String(error || t('NonSuccess.title.runtimeCallFailed'));
        result = {
          ok: false,
          capabilityId: capability.id,
          reason: aborted ? 'operation-aborted' : 'runtime-call-failed',
          message,
          actionHint: t('NonSuccess.hint.runtimeCallFailed'),
          missingSurface: capability.missingSurface,
        };
      }
      observationController.signal.throwIfAborted();
      if (result.ok) abortController.signal.throwIfAborted();
      const record = await onResult(result, displayPrompt, runConfig);
      // A result reaches the visible completed stage only after onResult has
      // finished its required custody/history work. Persistence failure throws
      // and is projected by the outer failure path instead of showing success.
      if (runSeq !== runSeqRef.current) return;
      const finishedRun: TextStudioActiveRun = {
        ...pendingRun,
        id: record?.id ?? pendingRun.id,
        createdAt: record?.createdAt ?? pendingRun.createdAt,
        result,
        record,
      };
      setSessionRuns((current) => {
        // Retain source bytes only for the latest completed submission, not
        // once per history entry throughout a long-running Studio session.
        const next: Record<string, TextStudioActiveRun> = {};
        for (const [id, previous] of Object.entries(current)) {
          next[id] = { ...previous };
          delete next[id].submittedParameters;
        }
        next[finishedRun.id] = finishedRun;
        return next;
      });
      setActiveRun(current => current?.id === pendingRun.id ? finishedRun : current);
    } catch (error) {
      if (runSeq !== runSeqRef.current) return;
      const message = error instanceof Error ? error.message : String(error || 'Runtime call failed.');
      setActiveRun(current => current?.id === pendingRun.id ? { ...pendingRun, error: message } : current);
    } finally {
      if (runSeq === runSeqRef.current) {
        if (abortControllerRef.current?.controller === abortController) abortControllerRef.current = null;
        setExecutingRun(null);
        setCancelRequested(false);
    setObservationIssue(false);
        setStreamingText(null);
      }
    }
  }

  function handleCopy() {
    if (!currentResult) return;
    const text = resultPlainText(currentResult, t);
    if (!text) return;
    void rendererHost.app.commands.copyText(text)
      .then((result) => {
        if (result.ok) {
          nimiToast.success(t('Common.copied'));
        } else {
          nimiToast.danger(t('Common.copyFailed'));
        }
      })
      .catch(() => {
        nimiToast.danger(t('Common.copyFailed'));
      });
  }

  async function handleDownload() {
    if (!currentResult) return;
    if (currentResult.ok && currentResult.output.kind === 'artifacts') {
      const artifact = currentResult.output.firstArtifact;
      if (artifact?.relativePath) {
        await exportStudioAsset(rendererHost, artifact.relativePath);
      }
      return;
    }
    if (currentResult.ok && currentResult.output.kind === 'text-annotation') {
      await exportStudioAsset(rendererHost, currentResult.output.document.relativePath);
      return;
    }
    const stamp = new Date(rendererHost.clock.now()).toISOString().replace(/[:.]/g, '-');
    const text = resultPlainText(currentResult, t);
    if (!text) return;
    await downloadTextFile(rendererHost, `${capability.id}-${stamp}.txt`, text);
  }

  // Selecting a history record is a read-only preview: it never writes the
  // composer draft. Reusing a record's prompt is an explicit action instead.
  function selectHistoryRun(record: StudioRunHistoryRecord) {
    const sessionRun = sessionRuns[record.id];
    if (sessionRun) {
      setActiveRun(sessionRun);
      return;
    }
    setActiveRun({
      id: record.id,
      prompt: record.prompt,
      context: record.runConfig?.promptControls.context ?? '',
      createdAt: record.createdAt,
      result: null,
      record,
      error: null,
    });
  }

  function useHistoryRunAsDraft(record: StudioRunHistoryRecord) {
    if (record.inputTruncated || record.status === 'unavailable') return;
    const submittedParameters = sessionRuns[record.id]?.submittedParameters;
    if (submittedParameters && parameterStore) {
      parameterStore.setParameters(capability.id, structuredClone(submittedParameters));
    } else if (registration.parameters.restoreRecordedParameters) {
      const snapshot = record.runConfig?.target.params;
      const restored = registration.parameters.restoreRecordedParameters(snapshot, record.result, record.prompt);
      if (!restored || !parameterStore) return;
      parameterStore.setParameters(capability.id, restored);
    }
    if (recordedInput) {
      const restored = recordedInput.decode(record.prompt);
      if (!restored || !parameterStore) return;
      parameterStore.setParameters(capability.id, { ...capabilityParameters, ...restored });
      handleNewRun();
      return;
    }
    updatePrompt(record.prompt);
    setContext(record.runConfig?.promptControls.context ?? '');
    handleNewRun();
  }

  const historyPreviewId = useRef<string | null>(null);
  useEffect(() => {
    const record = historySelectionRequest?.record;
    if (!record || record.capabilityId !== capability.id) {
      const previous = historyPreviewId.current;
      if (previous) setActiveRun(current => current?.id === previous ? null : current);
      historyPreviewId.current = null;
      return;
    }
    historyPreviewId.current = record.id;
    selectHistoryRun(record);
  }, [historySelectionRequest?.requestId, capability.id]);

  const composer = (
    <TextStudioComposer
      registration={registration}
      prompt={prompt}
      context={context}
      intentLabel={textStudioRunTargetIntentSummary(runTarget, t)}
      running={running}
      attachments={composerState.attachments}
      attachmentPickerEnabled={!textMediaCapability || mediaInputState === 'supported'}
      attachmentWarning={attachmentBlocked ? t(mediaInputState === 'checking'
        ? 'Studio.profiles.textGenerate.imageTargetChecking'
        : mediaInputState === 'unavailable'
          ? 'Studio.profiles.textGenerate.imageTargetUnknown'
          : 'Studio.profiles.textGenerate.imageTargetUnsupported') : undefined}
      onOpenAttachmentPicker={composerState.openAttachmentPicker}
      onRemoveAttachment={composerState.removeAttachment}
      canDispatch={transportConnected && runTarget.canDispatch && !preparingInput}
      canConfigureIntent={transportConnected && !runTarget.configReadFailed && canConfigureRunTarget(runTarget)}
      intentConfigurable={capability.execution === 'runtime-sdk'}
      compact={Boolean(activeRun)}
      parameterPanel={parameterStore && capability.execution === 'runtime-sdk' && ParameterPanel ? (
        <ParameterPanel
          capabilityId={capability.id}
          contract={registration.parameters}
          source={runTarget.source}
          effectiveSelection={runTarget.effectiveSelection}
          parameters={capabilityParameters}
          disabled={running || preparingInput}
          onChange={(next) => parameterStore.setParameters(capability.id, next)}
          onInputPreparationStart={startInputPreparation}
        />
      ) : undefined}
      parametersActive={Object.keys(parameterSummary).length > 0}
      hasAlternativeInput={hasAlternativeInput}
      promptEnabled={promptEnabled}
      inputIssue={inputIssueKey ? t(inputIssueKey) : undefined}
      onPromptChange={updatePrompt}
      onContextChange={setContext}
      onOpenIntentConfig={onOpenConfig}
      onSubmit={() => void run()}
    />
  );
  function handleHistoryCollapseToggle() {
    if (compactHistory) setCompactHistoryOpen((open) => !open);
    else historyPanel?.setCollapsed(!historyCollapsed);
  }

  function closeCompactHistory() {
    setCompactHistoryOpen(false);
    historyToggleRef.current?.focus();
  }

  function selectHistoryRecord(record: StudioRunHistoryRecord) {
    onSelectHistoryRun(record);
    if (compactHistory) closeCompactHistory();
  }

  function handleNewRun() {
    setActiveRun(null);
    workspaceRef.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
      workspaceRef.current?.querySelector<HTMLElement>('.studio-start')?.focus();
    });
  }

  function handleCancel() {
    const execution = abortControllerRef.current;
    if (!execution || cancelRequested || !displayingExecution || execution.runId !== displayedRun?.id) return;
    setCancelRequested(true);
    execution.controller.abort('studio-user-canceled');
  }

  return (
    <div className={hasActiveRun ? 'studio studio--has-run' : 'studio studio--landing'}>
      <div
        ref={workspaceRef}
        className={compactHistory ? 'studio__workspace studio__workspace--overlay-history' : 'studio__workspace studio__workspace--with-history'}
      >
        <div className="studio__primary">
          <header className="studio__head">
            <div className="studio__heading">
              <div className="studio__title">
                <h1>{t(capability.labelKey)}</h1>
                {capability.capabilityContract ? <code>{capability.capabilityContract}</code> : null}
              </div>
              <div className="studio__status" role="status">
                {capability.execution === 'runtime-sdk' ? (
                  <span className="studio__runtime-state">
                    {t(runtime?.status === 'connected' ? 'Studio.run.runtimeConnected'
                      : runtime ? 'Studio.run.runtimeUnavailable' : 'Studio.run.runtimeChecking')}
                  </span>
                ) : null}
                <StatusBadge tone={admission.tone} shape="dot">
                  {t(registration.profile.statusLabelKey ?? ADMISSION_STATUS_LABEL_KEY[admission.label] ?? admission.label)}
                </StatusBadge>
                {cloudSource && cloudSource !== 'catalog' ? (
                  <StatusBadge tone="neutral" shape="soft" data-testid="studio-target-cloud-source">
                    {t(cloudSource === 'discovered' ? 'StudioShell.cloudDiscovered' : 'StudioShell.cloudDirect')}
                  </StatusBadge>
                ) : null}
                {runTarget.verificationState ? (
                  <StatusBadge
                    tone={runTarget.verificationState === 'verified' ? 'success' : 'warning'}
                    shape="soft"
                    data-testid="studio-target-verification-state"
                  >
                    {t(runTarget.verificationState === 'verified'
                      ? 'StudioShell.verificationVerified'
                      : 'StudioShell.verificationUnverified')}
                  </StatusBadge>
                ) : null}
                {runTarget.configReadFailed && runtime?.status === 'connected' ? (
                  <span className="studio__runtime-state">{t('Studio.run.aiConfigLoadFailed')}</span>
                ) : null}
                {runTarget.status === 'blocked' && runTarget.source !== 'unknown' ? (
                  <span className="studio__runtime-state">{runTarget.detail}</span>
                ) : null}
              </div>
            </div>
            <div className="studio__head-actions">
              {canRetryPreparation ? (
                <Button type="button" size="sm" tone="secondary" onClick={() => {
                  if (workspaceRef.current) notifyStudioAIConfigChanged(workspaceRef.current);
                }}>
                  {t('Studio.run.retryPreparation')}
                </Button>
              ) : null}
              {headerActions}
              {executingRun && !displayingExecution ? (
                <Button size="sm" tone="secondary" onClick={() => setActiveRun(executingRun)}>
                  {t('StudioShell.returnToRunning')}
                </Button>
              ) : null}
              {hasActiveRun ? (
                <Button
                  type="button"
                  size="sm"
                  tone="secondary"
                  onClick={handleNewRun}
                  disabled={running}
                  leadingIcon={<SquarePen size={15} aria-hidden="true" />}
                >
                  {t('StudioShell.newRun')}
                </Button>
              ) : null}
              <Tooltip
                content={historyCollapsed ? t('StudioShell.showHistory') : t('StudioShell.hideHistory')}
                placement="bottom"
              >
                <IconButton
                  ref={historyToggleRef}
                  type="button"
                  className={historyCollapsed ? 'studio-history-toggle' : 'studio-history-toggle studio-history-toggle--expanded'}
                  aria-label={historyCollapsed ? t('StudioShell.showHistory') : t('StudioShell.hideHistory')}
                  aria-expanded={!historyCollapsed}
                  onClick={handleHistoryCollapseToggle}
                  icon={<PanelRight size={17} strokeWidth={1.8} aria-hidden="true" />}
                />
              </Tooltip>
            </div>
            {draftError ? <InlineAlert className="studio__head-alert" tone="warning">{draftError}</InlineAlert> : null}
          </header>
          <div className="studio__stage">
            {hasActiveRun && displayedRun ? (
              <TextStudioResultState
                registration={registration}
                activeRun={displayedRun}
                admission={admission}
                intentLabel={studioConfiguredTargetLabel(displayedRun.record?.runConfig?.target ?? displayedRun.configuredTarget, t)}
                running={displayingExecution}
                canRestoreInputs={displayedRunParameters !== null}
                canRegenerate={transportConnected && !running && runTarget.canDispatch && (capability.id !== 'vision.locate' || Boolean(savedTextMedia)) && textMediaReplayable && displayedRunReplayable && replayAssetsAvailable}
                regenerateHint={currentResult && !currentResult.ok && currentResult.reason === 'input-invalid' ? undefined
                  : !running && !textMediaReplayable ? t('Studio.profiles.textGenerate.savedMediaUnavailable')
                  : !running && replayAssetsChecking ? t('StudioShell.historyInputsChecking')
                    : !running && (!displayedRunReplayable || !replayAssetsAvailable) ? t('StudioShell.historyInputsUnavailable') : undefined}
                cancelRequested={displayingExecution && cancelRequested}
                streamingText={displayingExecution ? streamingText : null}
                verboseConsole={verboseConsole}
                composer={composer}
                onCopy={handleCopy}
                onDownload={handleDownload}
                onRegenerate={() => void run(displayedRun.prompt, displayedRun.context, true)}
                onCancel={displayingExecution && canCancelStudioCapabilityRun({
                  capabilityId: capability.id,
                  resultKind: profile.resultKind,
                  hasMediaInput: (executingRun?.attachmentCount ?? 0) > 0,
                })
                  ? handleCancel
                  : undefined}
                onUseAsDraft={useHistoryRunAsDraft}
                onOpenIntentConfig={capability.execution === 'runtime-sdk' ? onOpenConfig : undefined}
              />
            ) : (
              <TextStudioStartState
                registration={registration}
                composer={composer}
              />
            )}
            {displayingExecution && observationIssue ? <p role="status">{t('Music.observationIssue')}</p> : null}
            {isStudioJobRecoveryCapability(capability.id) ? (
              <StudioJobRecoveryPanel
                key={capability.id}
                capability={capability.id}
                disabled={!transportConnected || running}
                history={history?.[capability.id]}
                onSelectHistoryRun={selectHistoryRecord}
              />
            ) : null}
          </div>
        </div>
        <CapabilityRunHistory
          history={history}
          activeRunId={displayedRun?.id ?? null}
          onSelectRun={selectHistoryRecord}
          onClose={compactHistory ? closeCompactHistory : undefined}
          collapsed={historyCollapsed}
          currentCapabilityId={capability.id}
          registrations={registrations}
        />
      </div>
    </div>
  );
}

export function SectionAITesting({
  registration,
  registrations,
  runtime,
  onResult,
  history,
  lastResult,
  historySelectionRequest,
  onSelectHistoryRun,
  verboseConsole,
  draftPersistence,
  headerActions,
  onOpenAIConfig,
  renderAIConfigPanel,
  rootTestId,
}: SectionAITestingProps) {
  const { translate: t, appTitle } = useAIStudioHost();
  const capability = registration.descriptor;
  const [configOpen, setConfigOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const capabilityContract = capability.capabilityContract ?? capability.id;
  const openConfigHandler = onOpenAIConfig
    ? () => onOpenAIConfig(capabilityContract)
    : renderAIConfigPanel
      ? () => setConfigOpen(true)
      : undefined;

  // Mounted consumers (run target, parameter fields, recovery panels) cache
  // AIConfig readiness; a drawer write happens in this window, so no focus or
  // visibility change reports it.
  function closeConfig() {
    setConfigOpen(false);
    if (rootRef.current) notifyStudioAIConfigChanged(rootRef.current);
  }
  // The close refresh can run before a pending write commits; the panel then
  // reports the commit here. The window hears it even after this section left.
  function reportCommitted() {
    notifyStudioAIConfigChanged(rootRef.current ?? window);
  }

  return (
    <div
      ref={rootRef}
      className="section-ai-testing"
      data-testid={rootTestId}
      data-config-open={configOpen ? '' : undefined}
    >
      <div className="section-ai-testing__main">
        <TextStudioShell
          registration={registration}
          registrations={registrations}
          runtime={runtime}
          lastResult={lastResult}
          onResult={onResult}
          verboseConsole={verboseConsole}
          draftPersistence={draftPersistence}
          onOpenConfig={openConfigHandler}
          history={history}
          historySelectionRequest={historySelectionRequest}
          onSelectHistoryRun={onSelectHistoryRun}
          headerActions={headerActions}
        />
      </div>

      {!onOpenAIConfig && renderAIConfigPanel ? <OverlayShell
        open={configOpen}
        kind="drawer"
        closeLabel={t('Common.close')}
        size="md"
        title={t('StudioModelConfig.drawerTitle')}
        description={t('StudioModelConfig.drawerDescription', { appTitle })}
        panelClassName="flex flex-col"
        contentClassName="min-h-0 flex-1 overflow-y-auto p-0"
        onClose={closeConfig}
      >
        <DrawerErrorBoundary onClose={closeConfig} translate={t}>
          <Suspense fallback={<div className="p-5"><LoadingSkeleton lines={4} label={t('Common.loading')} /></div>}>
            {renderAIConfigPanel({ runtime, capabilityId: capabilityContract, onCommitted: reportCommitted })}
          </Suspense>
        </DrawerErrorBoundary>
      </OverlayShell> : null}
    </div>
  );
}
