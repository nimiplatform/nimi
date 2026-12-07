import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  runtimeAIConfigStructToJson,
  type NimiAIConfigEffectiveSelection,
  type NimiAIConfigSnapshot,
  type NimiVerificationState,
} from '@nimiplatform/sdk/ai';

import { findStudioCapabilityIntent } from './ai-config.js';
import { useAIStudioHost } from './host-context.js';
import type { StudioCapabilityRegistration, CapabilityStudioProfile } from './module-registration.js';
import type { StudioCapabilityRunResult, StudioManagedArtifact, StudioRuntimeInspection } from './runtime-types.js';
import {
  getStudioRunIntentLabel,
  type StudioRunConfigSnapshot,
  type StudioRunHistoryRecord,
  type StudioRunTargetSummary,
} from './history.js';
import {
  composeStudioDirective,
  DEFAULT_LENGTH_VALUE,
  DEFAULT_TONE_VALUE,
  LENGTH_OPTIONS,
  TONE_OPTIONS,
} from './studio-directives.js';
import type { StudioTranslate } from './non-success-presentation.js';
import type { StudioParameterValue } from './parameters.js';

export type StudioJobProgress = {
  readonly percent: number;
  readonly currentStep: number;
  readonly totalSteps: number;
};

export type TextStudioActiveRun = {
  attachmentCount?: number;
  replayMedia?: StudioManagedArtifact;
  // Latest submission's session-only input; history never stores these bytes.
  submittedParameters?: StudioParameterValue;
  jobId?: string;
  jobStatus?: 'queued' | 'running';
  jobProgress?: StudioJobProgress;
  id: string;
  prompt: string;
  context: string;
  createdAt: string;
  configuredTarget?: Pick<StudioRunTargetSummary, 'source' | 'targetLabel'>;
  result: StudioCapabilityRunResult | null;
  record: StudioRunHistoryRecord | null;
  error: string | null;
};

export function textStudioRuntimePrompt(prompt: string, context: string, directive?: string): string {
  const trimmedContext = context.trim();
  return [
    directive?.trim() ? `Instructions:\n${directive.trim()}` : '',
    trimmedContext ? `Context:\n${trimmedContext}` : '',
    `Request:\n${prompt}`,
  ].filter(Boolean).join('\n\n');
}

export function textStudioIntentSummary(
  _result: StudioCapabilityRunResult | null,
  runTarget: StudioRunTargetSummary,
  record: StudioRunHistoryRecord | null,
  translate: StudioTranslate,
): string {
  const intent = record ? getStudioRunIntentLabel(record) : runTarget.intentLabel;
  return translate('Studio.composer.intentSummary', { intent });
}

export function textStudioRunTargetIntentSummary(
  runTarget: StudioRunTargetSummary,
  translate: StudioTranslate,
): string {
  return translate('Studio.composer.intentSummary', { intent: studioConfiguredTargetLabel(runTarget, translate) });
}

export function studioConfiguredTargetLabel(
  target: (Pick<StudioRunTargetSummary, 'source' | 'targetLabel'> & Partial<Pick<StudioRunTargetSummary, 'status'>>) | undefined,
  translate: StudioTranslate,
): string {
  if (target?.status === 'checking') return translate('Studio.composer.checkingTarget');
  const route = target?.source === 'local' ? translate('Studio.composer.routeLocal')
    : target?.source === 'cloud' ? translate('Studio.composer.routeCloud')
      : target?.source === 'external' ? translate('Studio.composer.routeExternal')
        : translate('Studio.composer.routeUnknown');
  return target?.targetLabel ? `${route} · ${target.targetLabel}` : route;
}

export function canConfigureRunTarget(runTarget: StudioRunTargetSummary): boolean {
  return !runTarget.canDispatch && runTarget.status === 'blocked' && Boolean(runTarget.capabilityContract);
}

let fallbackScopeSeq = 1;
const fallbackScopeIds = new WeakMap<object, string>();

function resolveRunTargetScopeKey(host: ReturnType<typeof useAIStudioHost>): string {
  if (host.sessionScopeKey) return host.sessionScopeKey;
  const existing = fallbackScopeIds.get(host.sdk.aiConfig);
  if (existing) return existing;
  const assigned = `studio-ai-config-${fallbackScopeSeq++}`;
  fallbackScopeIds.set(host.sdk.aiConfig, assigned);
  return assigned;
}

export type StudioTargetRefreshWaitResult =
  | { readonly waited: false }
  | { readonly waited: true; readonly snapshot: NimiAIConfigSnapshot | null };

export function resolveStudioSelectionVerificationState(
  selection: NimiAIConfigEffectiveSelection | undefined,
): NimiVerificationState | undefined {
  if (!selection) return undefined;
  if (selection.verificationState) return selection.verificationState;
  const resource = selection.resource;
  if (resource?.oneofKind === 'cloud') return resource.cloud.target.verificationState;
  if (resource?.oneofKind === 'local') return resource.local.verificationState;
  if (resource?.oneofKind === 'external') return resource.external.target.verificationState;
  return undefined;
}

export function useStudioRunTargetSummary(
  registration: StudioCapabilityRegistration,
  runtime: StudioRuntimeInspection | null,
): StudioRunTargetSummary & {
  readonly snapshot: NimiAIConfigSnapshot | null;
  readonly effectiveSelection: NimiAIConfigEffectiveSelection | undefined;
  readonly verificationState: NimiVerificationState | undefined;
  readonly configReadFailed: boolean;
  readonly waitForTargetRefresh: (verifyLocalSelection: boolean) => Promise<StudioTargetRefreshWaitResult>;
} {
  const host = useAIStudioHost();
  const hostRef = useRef(host);
  hostRef.current = host;
  const scopeKey = resolveRunTargetScopeKey(host);
  const inFlightRefreshRef = useRef<{ settled: Promise<void>; release: () => void } | null>(null);
  const lastRefresh = useRef<{ scopeKey: string; snapshot: NimiAIConfigSnapshot | null } | null>(null);
  const [configProjection, setConfigProjection] = useState<{
    scopeKey: string;
    state: 'loading' | 'loaded' | 'failed';
    snapshot: NimiAIConfigSnapshot | null;
    error: string | null;
  }>({ scopeKey, state: 'loading', snapshot: null, error: null });

  const refresh = useCallback((preserveSnapshot: boolean) => {
    let release!: () => void;
    const settled = new Promise<void>(resolve => { release = resolve; });
    const pending = { settled, release };
    const previous = inFlightRefreshRef.current;
    inFlightRefreshRef.current = pending;
    // A submission waiting on a superseded refresh can now await the latest one.
    previous?.release();
    if (!preserveSnapshot) {
      setConfigProjection({ scopeKey, state: 'loading', snapshot: null, error: null });
    }
    void hostRef.current.sdk.aiConfig.getSnapshot()
      .then((next) => {
        if (inFlightRefreshRef.current !== pending) return;
        lastRefresh.current = { scopeKey, snapshot: next };
        setConfigProjection({ scopeKey, state: 'loaded', snapshot: next, error: null });
      })
      .catch((cause) => {
        if (inFlightRefreshRef.current !== pending) return;
        lastRefresh.current = { scopeKey, snapshot: null };
        setConfigProjection({
          scopeKey,
          state: 'failed',
          snapshot: null,
          error: cause instanceof Error ? cause.message : String(cause || hostRef.current.translate('Studio.run.aiConfigLoadFailed')),
        });
      })
      .finally(() => {
        if (inFlightRefreshRef.current === pending) {
          inFlightRefreshRef.current = null;
        }
        pending.release();
      });
  }, [scopeKey]);

  useEffect(() => {
    refresh(lastRefresh.current?.scopeKey === scopeKey);
    const unsubscribe = hostRef.current.app.events.subscribeAIConfigRefresh(() => refresh(true));
    return () => {
      inFlightRefreshRef.current?.release();
      inFlightRefreshRef.current = null;
      unsubscribe();
    };
  }, [scopeKey, refresh, registration.descriptor.id]);

  const waitForTargetRefresh = useCallback(async (verifyLocalSelection: boolean): Promise<StudioTargetRefreshWaitResult> => {
    // A machine selection can change without this App receiving a window-focus event.
    if (verifyLocalSelection && !inFlightRefreshRef.current) refresh(true);
    if (!inFlightRefreshRef.current) return { waited: false };
    while (inFlightRefreshRef.current) {
      await inFlightRefreshRef.current.settled;
    }
    return { waited: true, snapshot: lastRefresh.current?.scopeKey === scopeKey ? lastRefresh.current.snapshot : null };
  }, [scopeKey, refresh]);

  return useMemo(() => {
    const scopeMatches = configProjection.scopeKey === scopeKey;
    const projectionState = scopeMatches ? configProjection.state : 'loading';
    const snapshot = scopeMatches ? configProjection.snapshot : null;
    const projectionError = scopeMatches ? configProjection.error : null;
    const config = snapshot?.config ?? null;
    const target = host.app.projection.projectRunTarget({
      capability: registration.descriptor,
      runtime,
      config,
      configState: projectionState,
      configError: projectionError,
    });
    const effectiveSelection = target.capabilityContract
      ? snapshot?.effectiveSelections.find((item) => item.capabilityContract === target.capabilityContract)
      : undefined;
    const readState = {
      snapshot,
      effectiveSelection,
      verificationState: resolveStudioSelectionVerificationState(effectiveSelection),
      configReadFailed: projectionState === 'failed',
      waitForTargetRefresh,
    };
    if (!target.capabilityContract || !target.canDispatch) return { ...target, ...readState };
    const selection = effectiveSelection;
    const resource = selection?.resource;
    const intent = findStudioCapabilityIntent(config, target.capabilityContract);
    const configuredCloudModel = intent?.route.oneofKind === 'cloud'
      ? intent.route.cloud.target?.modelId
      : undefined;
    const configuredExternalTarget = intent?.route.oneofKind === 'external'
      ? intent.route.external.targetRef
      : undefined;
    const label = resource?.oneofKind === 'local' ? resource.local.label
      : resource?.oneofKind === 'cloud' ? resource.cloud.target.label
        : resource?.oneofKind === 'external' ? resource.external.target.displayName
          : configuredCloudModel ?? configuredExternalTarget;
    const targetLabel = typeof label === 'string' && label.trim() ? label : undefined;
    const targetRef = resource?.oneofKind === 'local' ? resource.local.loadoutRef
      : resource?.oneofKind === 'external' ? `${resource.external.executor.executorRef}:${resource.external.target.targetRef}`
        : typeof configuredCloudModel === 'string' ? configuredCloudModel : configuredExternalTarget;
    const recordedConfig = {
      targetLabel,
      targetRef,
      configuredDefaults: intent ? runtimeAIConfigStructToJson(intent.defaults) : undefined,
    };
    if (selection && selection.state !== 'ready') {
      return { ...target, ...readState, ...recordedConfig, status: 'blocked', canDispatch: false,
        detail: host.translate('Studio.run.effectiveTargetUnavailable') };
    }
    return { ...target, ...readState, ...recordedConfig };
  }, [configProjection, host, registration.descriptor, runtime, scopeKey, waitForTargetRefresh]);
}

export type TextStudioPromptStyle = { tone: string; length: string };

function selectedStudioParamValue(
  params: Readonly<Record<string, unknown>>,
  key: string,
  options: readonly { value: string }[],
  fallback: string,
): string {
  const raw = params[key];
  const value = typeof raw === 'string' ? raw.trim() : '';
  return options.some((option) => option.value === value) ? value : fallback;
}

export function effectiveTextStudioPromptStyle(target: StudioRunTargetSummary): TextStudioPromptStyle {
  return {
    tone: selectedStudioParamValue(target.params, 'tone', TONE_OPTIONS, DEFAULT_TONE_VALUE),
    length: selectedStudioParamValue(target.params, 'length', LENGTH_OPTIONS, DEFAULT_LENGTH_VALUE),
  };
}

export function textStudioDirectiveForTarget(
  target: StudioRunTargetSummary,
  profile: CapabilityStudioProfile,
): string | undefined {
  if (!profile.controls.includes('tone') && !profile.controls.includes('length')) return undefined;
  const style = effectiveTextStudioPromptStyle(target);
  return composeStudioDirective(style.tone, style.length);
}

export function createRunConfigSnapshot(input: {
  target: StudioRunTargetSummary;
  promptStyle?: TextStudioPromptStyle | null;
  context: string;
  attachmentCount: number;
  requestParameters?: Readonly<Record<string, unknown>>;
}): StudioRunConfigSnapshot {
  const { target } = input;
  const params = {
    ...target.params,
    ...(input.requestParameters ?? {}),
    ...(input.promptStyle ? { tone: input.promptStyle.tone, length: input.promptStyle.length } : {}),
  };
  return {
    target: {
      capabilityId: target.capabilityId,
      capabilityContract: target.capabilityContract,
      section: target.section,
      status: target.status,
      source: target.source,
      intentLabel: target.intentLabel,
      ...(target.targetLabel ? { targetLabel: target.targetLabel } : {}),
      ...(target.targetRef ? { targetRef: target.targetRef } : {}),
      ...(target.configuredDefaults ? { configuredDefaults: target.configuredDefaults } : {}),
      detail: target.detail,
      params,
      paramsSummary: [...target.paramsSummary],
      profileOrigin: target.profileOrigin,
    },
    promptControls: {
      contextAttached: Boolean(input.context.trim()),
      context: input.context.trim(),
      attachmentCount: input.attachmentCount,
    },
  };
}
