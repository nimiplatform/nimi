import { verifyStudioManagedAsset } from './managed-result-references.js';
import {
  beginStudioJobRecovery,
  StudioRecoveryWriteUnconfirmed,
  captureStudioJobRecoveryJobId,
  reconcileStudioSubmitRejection,
  isStudioJobRecoveryCapability,
  readStudioJobRecovery,
  recoverStudioJobId,
  restoreSavedStudioJobResult,
  saveStudioJobRecoveryResult,
  studioJobRecoverySignal,
  type StudioJobRecoveryDetails,
} from './job-recovery.js';
import { getNimiRuntimeScenarioJobTerminalStatusFromError } from '@nimiplatform/sdk/runtime';
import { extractNimiErrorFields, readNimiExecutionDiagnostic } from '@nimiplatform/sdk/types';
import { ScenarioType } from '@nimiplatform/sdk/runtime/wire-types';
import {
  runRuntimeAIConsumeCapability,
  runRuntimeImageGenerate,
  runRuntimeMusicGenerate,
  runRuntimeMusicTranscribe,
  observeRuntimeMusicTranscription,
  runRuntimeAudioSeparation,
  observeRuntimeAudioSeparation,
  runRuntimeVoiceConvert,
  observeRuntimeVoiceConversion,
  observeRuntimeMusicGeneration,
  runRuntimeSpeechSynthesize,
  runRuntimeSpeechTranscribe,
  runRuntimeVideoGenerate,
  runRuntimeVoiceCatalog,
  runtimeScenarioJobNonSuccessReasonFromError,
} from '@nimiplatform/kit/features/generation/runtime';
import {
  createNimiLocalAppRuntimeScenarioJobClient,
  type NimiLocalAppClient, type NimiAppRuntimeClient,
} from '@nimiplatform/sdk/app';
import type {
  StudioAudioSeparation,
  StudioAudioSeparationRequest,
  StudioCapabilityRunInput,
  StudioCapabilityRunResult,
  StudioManagedArtifact,
  StudioMusicGeneration,
  StudioMusicTranscription,
  StudioNonSuccess,
  StudioNonSuccessDiagnostics,
  StudioNonSuccessReason,
  StudioRuntimeCapabilityDescriptor,
  StudioRuntimeInspection,
  StudioVoiceConversion,
} from './runtime-types.js';
import {
  dispatchStudioCapabilityRuntime,
  type StudioCapabilityRuntimeHandlers,
} from './runtime-dispatcher.js';

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-019c

export type StudioRuntimeRunnerSet = {
  readonly aiConsume: typeof runRuntimeAIConsumeCapability;
  readonly imageGenerate: typeof runRuntimeImageGenerate;
  readonly musicGenerate: typeof runRuntimeMusicGenerate;
  readonly musicTranscribe: typeof runRuntimeMusicTranscribe;
  readonly musicTranscriptionObserve: typeof observeRuntimeMusicTranscription;
  readonly voiceConvert: typeof runRuntimeVoiceConvert;
  readonly voiceConversionObserve: typeof observeRuntimeVoiceConversion;
  readonly audioSeparate: typeof runRuntimeAudioSeparation;
  readonly audioSeparationObserve: typeof observeRuntimeAudioSeparation;
  readonly musicObserve: typeof observeRuntimeMusicGeneration;
  readonly videoGenerate: typeof runRuntimeVideoGenerate;
  readonly speechSynthesize: typeof runRuntimeSpeechSynthesize;
  readonly speechTranscribe: typeof runRuntimeSpeechTranscribe;
  readonly voiceCatalog: typeof runRuntimeVoiceCatalog;
};

export type StudioCapabilityNonSuccessFactory = (
  capability: StudioRuntimeCapabilityDescriptor,
  reason: StudioNonSuccessReason,
  message: string,
  diagnostics?: StudioNonSuccessDiagnostics,
) => StudioNonSuccess;

export type StudioRuntimeClient = Pick<NimiAppRuntimeClient, 'aiConfig' | 'storage'> & {
  readonly ai: Pick<NimiLocalAppClient['ai'], 'text' | 'scenario' | 'scenarioJobs' | 'artifacts' | 'voiceAssets'>;
};

export type StudioRuntimeHost = {
  readonly appId: string;
  readonly surfaceId: string;
  readonly abortReason: string;
  readonly translate: (key: string, values?: Readonly<Record<string, unknown>>) => string;
  readonly client: StudioRuntimeClient;
  readonly createScenarioJobClient: typeof createNimiLocalAppRuntimeScenarioJobClient;
  readonly runners: StudioRuntimeRunnerSet;
  readonly nonSuccess: StudioCapabilityNonSuccessFactory;
};

export type StudioCapabilityRuntimeContext = {
  jobActionId?: string;
  readonly musicSourceAudio?: StudioManagedArtifact;
  readonly voiceSourceVocal?: StudioManagedArtifact;
  readonly voiceTargetAudio?: StudioManagedArtifact;
  readonly separationSourceAudio?: StudioManagedArtifact;
  readonly separationRequest?: StudioAudioSeparationRequest;
  readonly capability: StudioRuntimeCapabilityDescriptor;
  readonly input: StudioCapabilityRunInput;
  readonly prompt: string;
  readonly scenarioId: string;
  readonly host: StudioRuntimeHost;
};

export type StudioCapabilityRuntimeOrchestrator = {
  readonly appId: string;
  readonly surfaceId: string;
  readonly abortReason: string;
  readonly translate: StudioRuntimeHost['translate'];
  readonly handlers: StudioCapabilityRuntimeHandlers;
  readonly resolveCapability: (capabilityId: string) => StudioRuntimeCapabilityDescriptor;
  readonly inspectRuntime: () => Promise<StudioRuntimeInspection>;
  readonly getClient: () => StudioRuntimeClient;
  readonly createScenarioId: (capability: StudioRuntimeCapabilityDescriptor) => string;
  readonly createScenarioJobClient?: typeof createNimiLocalAppRuntimeScenarioJobClient;
  readonly runners?: Partial<StudioRuntimeRunnerSet>;
  readonly nonSuccess: StudioCapabilityNonSuccessFactory;
  readonly onMissingHandler?: (
    context: StudioCapabilityRuntimeContext,
  ) => StudioCapabilityRunResult | null | Promise<StudioCapabilityRunResult | null>;
};

export const DEFAULT_STUDIO_RUNTIME_RUNNERS: StudioRuntimeRunnerSet = Object.freeze({
  aiConsume: runRuntimeAIConsumeCapability,
  imageGenerate: runRuntimeImageGenerate,
  musicGenerate: runRuntimeMusicGenerate,
  musicTranscribe: runRuntimeMusicTranscribe,
  musicTranscriptionObserve: observeRuntimeMusicTranscription,
  voiceConvert: runRuntimeVoiceConvert,
  voiceConversionObserve: observeRuntimeVoiceConversion,
  audioSeparate: runRuntimeAudioSeparation,
  audioSeparationObserve: observeRuntimeAudioSeparation,
  musicObserve: observeRuntimeMusicGeneration,
  videoGenerate: runRuntimeVideoGenerate,
  speechSynthesize: runRuntimeSpeechSynthesize,
  speechTranscribe: runRuntimeSpeechTranscribe,
  voiceCatalog: runRuntimeVoiceCatalog,
});

export function createStudioRuntimeRunnerSet(
  overrides: Partial<StudioRuntimeRunnerSet> = {},
): StudioRuntimeRunnerSet {
  return { ...DEFAULT_STUDIO_RUNTIME_RUNNERS, ...overrides };
}

export async function runStudioCapability(
  input: StudioCapabilityRunInput,
  orchestrator: StudioCapabilityRuntimeOrchestrator,
): Promise<StudioCapabilityRunResult> {
  const capability = orchestrator.resolveCapability(input.capabilityId);
  const runtime = await orchestrator.inspectRuntime();
  if (runtime.status !== 'connected') {
    return orchestrator.nonSuccess(capability, 'runtime-unavailable', runtime.detail);
  }

  const context: StudioCapabilityRuntimeContext = {
    capability,
    input,
    prompt: input.prompt.trim(),
    scenarioId: input.scenarioId?.trim() || orchestrator.createScenarioId(capability),
    host: {
      appId: orchestrator.appId,
      surfaceId: orchestrator.surfaceId,
      abortReason: orchestrator.abortReason,
      translate: orchestrator.translate,
      client: orchestrator.getClient(),
      createScenarioJobClient: orchestrator.createScenarioJobClient
        ?? createNimiLocalAppRuntimeScenarioJobClient,
      runners: createStudioRuntimeRunnerSet(orchestrator.runners),
      nonSuccess: orchestrator.nonSuccess,
    },
  };

  try {
    const dispatched = dispatchStudioCapabilityRuntime(orchestrator.handlers, context);
    if (dispatched) {
      const result = await dispatched;
      if (result.ok) studioJobRecoverySignal(input).throwIfAborted();
      if (context.jobActionId && isStudioJobRecoveryCapability(capability.id)) {
        return await saveStudioJobRecoveryResult(context.host.client.storage.assets, context.jobActionId, result, capability.id);
      }
      return result;
    }
    if (!context.prompt) {
      return orchestrator.nonSuccess(
        capability,
        'input-invalid',
        `${capability.label} requires non-empty input.`,
      );
    }
    const hostProjection = orchestrator.onMissingHandler
      ? await orchestrator.onMissingHandler(context)
      : null;
    if (hostProjection) return hostProjection;
    return orchestrator.nonSuccess(
      capability,
      'sdk-method-unavailable',
      `No Runtime handler is registered for ${capability.id}.`,
    );
  } catch (error) {
    const result = projectStudioRuntimeError(context, error);
    if (result.terminalJobFailure && context.jobActionId && isStudioJobRecoveryCapability(capability.id)) {
      return saveStudioJobRecoveryResult(context.host.client.storage.assets, context.jobActionId, result, capability.id);
    }
    return result;
  }
}

export function createStudioScenarioJobClient(context: StudioCapabilityRuntimeContext, savedDetails?: Pick<StudioJobRecoveryDetails, 'sourceImage'>) {
  const client = context.host.createScenarioJobClient(context.host.client.ai);
  return { ...client, async submitScenarioJob(request: Parameters<typeof client.submitScenarioJob>[0], options?: Parameters<typeof client.submitScenarioJob>[1]) {
    const spec = request.spec?.spec;
    const details: StudioJobRecoveryDetails = { ...savedDetails, scenarioType: request.scenarioType,
      ...(spec?.oneofKind === 'visionLocate' ? { expectedVision: { imageArtifactId: spec.visionLocate.imageArtifactId, geometry: spec.visionLocate.geometry } } : {}),
      ...(spec?.oneofKind === 'voiceCreate' ? { creationSource: spec.voiceCreate.source.oneofKind === 'referenceAudio' ? 'reference-audio' as const : 'text-description' as const } : {}),
      ...(spec?.oneofKind === 'speechTranscribe' ? { timestamps: spec.speechTranscribe.timestamps } : {}),
    };
    const id = await beginStudioJobAction(context, details);
    context.input.signal?.throwIfAborted();
    context.input.observationSignal?.throwIfAborted();
    let response;
    try {
      response = await client.submitScenarioJob({ ...request, idempotencyKey: id }, options);
    } catch (cause) {
      if (isStudioJobRecoveryCapability(context.capability.id)) {
        await reconcileStudioSubmitRejection(context.host.client, context.capability.id, id, cause);
      }
      throw cause;
    }
    await captureStudioJobAction(context, id, response.job?.jobId ?? '');
    return response;
  } };
}

export async function beginStudioJobAction(context: StudioCapabilityRuntimeContext, details: StudioJobRecoveryDetails): Promise<string> {
  context.input.signal?.throwIfAborted();
  context.input.observationSignal?.throwIfAborted();
  if (!isStudioJobRecoveryCapability(context.capability.id)) throw new Error('This capability has no saved Job action');
  try {
    const id = await beginStudioJobRecovery(context.host.client.storage.assets, context.capability.id, undefined, undefined, undefined,
      context.input.recordedRunConfig, context.input.recordedPrompt ?? context.input.prompt, details);
    context.jobActionId = id;
    return id;
  } catch (cause) {
    if (cause instanceof StudioRecoveryWriteUnconfirmed) context.jobActionId = cause.submissionId;
    throw cause;
  }
}

export async function captureStudioJobAction(context: StudioCapabilityRuntimeContext, id: string, jobId: string): Promise<void> {
  if (!isStudioJobRecoveryCapability(context.capability.id)) throw new Error('Unknown Job capability');
  await captureStudioJobRecoveryJobId(context.host.client.storage.assets, id, jobId, context.capability.id);
}

/** Reopening a business action only resolves its original identity. */
export async function recoverStudioJobAction(context: StudioCapabilityRuntimeContext, scenarioType: ScenarioType) {
  const id = context.input.parameters?.recoverySubmissionId;
  if (id === undefined) return null;
  if (typeof id !== 'string' || !isStudioJobRecoveryCapability(context.capability.id)) throw new Error('Invalid saved action');
  const entry = (await readStudioJobRecovery(context.host.client.storage.assets, context.capability.id)).find(item => item.clientSubmissionId === id);
  if (!entry || entry.details?.scenarioType !== scenarioType) throw new Error(context.host.translate('Music.recoveryMissing'));
  context.jobActionId = id;
  const saved = await restoreSavedStudioJobResult(entry, context.capability.label, context.capability.id, context.host.client.storage.assets, studioJobRecoverySignal(context.input));
  return { entry, saved, jobId: saved ? undefined : await recoverStudioJobId(context.host.client, entry, context.capability.id) };
}

export async function submitStudioLocalJob(context: StudioCapabilityRuntimeContext,
  spec: Parameters<NimiLocalAppClient['ai']['scenarioJobs']['submit']>[0], details: StudioJobRecoveryDetails) {
  const id = await beginStudioJobAction(context, details);
  context.input.signal?.throwIfAborted();
  context.input.observationSignal?.throwIfAborted();
  let response;
  try {
    response = await context.host.client.ai.scenarioJobs.submit(spec, { clientSubmissionId: id });
  } catch (cause) {
    if (isStudioJobRecoveryCapability(context.capability.id)) {
      await reconcileStudioSubmitRejection(context.host.client, context.capability.id, id, cause);
    }
    throw cause;
  }
  await captureStudioJobAction(context, id, response.job.jobId);
  return response;
}

type ArtifactRunnerResult = Awaited<ReturnType<
  | typeof runRuntimeImageGenerate
  | typeof runRuntimeMusicGenerate
  | typeof runRuntimeMusicTranscribe
  | typeof runRuntimeAudioSeparation
  | typeof runRuntimeVoiceConvert
  | typeof runRuntimeVideoGenerate
  | typeof runRuntimeSpeechSynthesize
>>;

export async function projectStudioArtifactRunnerResult(
  context: StudioCapabilityRuntimeContext,
  result: ArtifactRunnerResult,
): Promise<StudioCapabilityRunResult> {
  if (result.ok === false) return projectStudioRunnerNonSuccess(context, result);
  if (result.output.kind === 'music-transcription-artifacts' && !context.musicSourceAudio) throw new Error('Music transcription omitted the saved canonical input.');
  if (result.output.kind === 'voice-conversion-artifacts' && !context.voiceSourceVocal) throw new Error('Voice conversion omitted the saved canonical source.');
  if (result.output.kind === 'audio-separation' && !context.separationSourceAudio) throw new Error('Audio separation omitted the saved canonical source.');
  const artifacts: StudioManagedArtifact[] = [];
  const adoptedPaths: string[] = [];
  try {
    for (const [index, sourceArtifact] of result.output.artifacts.entries()) {
      if (!sourceArtifact.artifactId) {
        throw new Error('Runtime artifact metadata omitted the custody artifact identifier required for adoption.');
      }
      const relativePath = await managedStudioAssetPath(
        context.capability.id,
        result.output.jobId,
        index,
      );
      const retained = await adoptStudioJobArtifact(context, sourceArtifact, relativePath);
      const adopted = retained.asset;
      if (retained.created) adoptedPaths.push(adopted.relativePath);
      const role = 'artifactRole' in sourceArtifact ? sourceArtifact.artifactRole : undefined;
      artifacts.push({
        relativePath: adopted.relativePath,
        ...(role === 'primary' || role === 'preview' ? { artifactRole: role } : {}),
        ...(adopted.mediaType ? { mediaType: adopted.mediaType } : {}),
        sizeBytes: adopted.sizeBytes,
        sha256: adopted.sha256,
        displayName: index === 0
          ? context.capability.label
          : `${context.capability.label} ${index + 1}`,
        previewSource: 'managed-asset',
        ...(result.output.kind === 'audio-artifacts' && result.output.artifacts[index]?.speechAlignment ? { speechAlignment: result.output.artifacts[index]!.speechAlignment } : {}),
      });
    }
  } catch (error) {
    const cleanupFailures: string[] = [];
    for (const relativePath of [...adoptedPaths].reverse()) {
      try {
        await context.host.client.storage.assets.remove(relativePath);
      } catch (cleanupError) {
        cleanupFailures.push(`${relativePath}: ${studioRuntimeErrorMessage(cleanupError)}`);
      }
    }
    if (cleanupFailures.length > 0) {
      throw new Error(`${studioRuntimeErrorMessage(error)} Managed artifact cleanup also failed: ${cleanupFailures.join('; ')}`);
    }
    throw error;
  }
  let musicGeneration: StudioMusicGeneration | undefined;
  let musicTranscription: StudioMusicTranscription | undefined;
  let voiceConversion: StudioVoiceConversion | undefined;
  let audioSeparation: StudioAudioSeparation | undefined;
  if (result.output.kind === 'music-transcription-artifacts') {
    if (!context.musicSourceAudio) throw new Error('Music transcription omitted the saved canonical input.');
    const pathFor = (id: string) => {
      const index = result.output.artifacts.findIndex(artifact => artifact.artifactId === id);
      if (index < 0 || !artifacts[index]) throw new Error('Transcription result references an unadopted output.');
      return artifacts[index]!.relativePath;
    };
    const value = result.output.transcription;
    musicTranscription = { sourceAudio: context.musicSourceAudio, sourceInfo: value.sourceInfo, inputRange: value.inputRange,
      completeness: value.completeness, origin: value.origin, scores: value.scores.map(score => ({ relativePath: pathFor(score.artifactId), format: score.format, part: score.part })),
      ...(value.timelineArtifactId ? { timelineRelativePath: pathFor(value.timelineArtifactId) } : {}) };
  }
  if (result.output.kind === 'voice-conversion-artifacts') {
    if (!context.voiceSourceVocal) throw new Error('Voice conversion omitted the saved canonical source.');
    const value = result.output.conversion;
    const index = result.output.artifacts.findIndex(artifact => artifact.artifactId === value.vocalArtifactId);
    const vocal = index < 0 ? undefined : artifacts[index];
    if (!vocal || vocal.mediaType !== 'audio/wav') throw new Error('Voice conversion result references an unadopted vocal.');
    voiceConversion = { sourceVocal: context.voiceSourceVocal,
      ...(context.voiceTargetAudio ? { targetVoice: context.voiceTargetAudio } : {}),
      vocal, sourceInfo: value.sourceInfo, inputRange: value.inputRange, vocalInfo: value.vocalInfo,
      lengthRelation: value.lengthRelation, durationDeltaMs: value.durationDeltaMs };
  }
  if (result.output.kind === 'audio-separation') {
    if (!context.separationSourceAudio) throw new Error('Audio separation omitted the saved canonical source.');
    const value = result.output.separation;
    const stemFor = (id: string) => {
      const index = result.output.artifacts.findIndex(artifact => artifact.artifactId === id);
      const stem = index < 0 ? undefined : artifacts[index];
      if (!stem || stem.mediaType !== 'audio/wav') throw new Error('Audio separation result references an unadopted stem.');
      return stem;
    };
    const vocals = stemFor(value.vocalsArtifactId);
    const background = stemFor(value.backgroundArtifactId);
    audioSeparation = { sourceAudio: context.separationSourceAudio, vocals, background,
      ...(context.separationRequest ? { request: context.separationRequest } : {}),
      ...(value.instrumentParts?.length ? { instrumentParts: value.instrumentParts.map(part => ({ kind: part.kind, artifact: stemFor(part.artifactId) })) } : {}) };
  }
  if (result.output.kind === 'music-artifacts') {
    const generation = result.output.generation;
    const pathFor = (artifactId: string) => {
      const index = result.output.artifacts.findIndex((artifact) => artifact.artifactId === artifactId);
      const path = artifacts[index]?.relativePath;
      if (!path) throw new Error('Music result is missing its adopted artifact.');
      return path;
    };
    musicGeneration = {
      mixRelativePath: pathFor(generation.mixArtifactId), termination: generation.termination, audioInfo: generation.audioInfo,
      ...(generation.actualSeed !== undefined ? { actualSeed: generation.actualSeed } : {}),
      ...(generation.generatedScore ? { generatedScore: { relativePath: pathFor(generation.generatedScore.artifactId),
        format: generation.generatedScore.format, origin: generation.generatedScore.origin, truncated: generation.generatedScore.truncated } } : {}),
    };
  }
  return {
    ok: true,
    capabilityId: context.capability.id,
    capabilityLabel: context.capability.label,
    message: result.message,
    output: {
      kind: 'artifacts',
      ...(musicGeneration ? { musicGeneration } : {}),
      ...(musicTranscription ? { musicTranscription } : {}),
      ...(voiceConversion ? { voiceConversion } : {}),
      ...(audioSeparation ? { audioSeparation } : {}),
      jobId: result.output.jobId,
      jobState: result.output.jobStatus,
      artifactCount: result.output.artifactCount,
      artifacts,
      ...(artifacts[0] ? { firstArtifact: artifacts[0] } : {}),
    },
    ...(result.trace?.traceId ? { trace: { traceId: result.trace.traceId } } : {}),
  };
}

export function projectStudioRunnerNonSuccess(
  context: StudioCapabilityRuntimeContext,
  result: { readonly ok: false; readonly reason: string; readonly message: string; readonly error?: unknown },
): StudioNonSuccess {
  const diagnostics = studioNonSuccessDiagnostics(result.error);
  return withStudioKnownJob(context.host.nonSuccess(
    context.capability,
    studioNonSuccessReasonFromRuntime(result.reason, diagnostics),
    result.message,
    diagnostics,
  ), result.error);
}

export function projectStudioRuntimeError(
  context: StudioCapabilityRuntimeContext,
  error: unknown,
): StudioNonSuccess {
  const diagnostics = studioNonSuccessDiagnostics(error);
  // An input the configured implementation cannot encode completely is an
  // input outcome too; it is never retried or presented as a call failure.
  // @nimi-authority: rule.nimi.runtime.ai-provider.r126
  const reason = studioNonSuccessReasonFromRuntime(runtimeScenarioJobNonSuccessReasonFromError(error), diagnostics);
  return withStudioKnownJob(context.host.nonSuccess(
    context.capability,
    reason,
    studioRuntimeErrorMessage(error),
    diagnostics,
  ), error);
}

/** Preserve an issued Job selector; unknown submission must not gain an ID. */
function withStudioKnownJob(result: StudioNonSuccess, error: unknown): StudioNonSuccess {
  const record = error && typeof error === 'object' ? error as { details?: unknown } : null;
  const details = record?.details && typeof record.details === 'object' && !Array.isArray(record.details)
    ? record.details as { jobId?: unknown } : null;
  const id = details?.jobId;
  return typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/u.test(id)
    ? { ...result, jobId: id, ...(getNimiRuntimeScenarioJobTerminalStatusFromError(error) !== null ? { terminalJobFailure: true as const } : {}) }
    : result;
}

function studioNonSuccessReasonFromRuntime(reason: string, diagnostics?: StudioNonSuccessDiagnostics): StudioNonSuccessReason {
  if (diagnostics && ['SDK_LOCAL_APP_INPUT_INVALID', 'AI_INPUT_INVALID', 'AI_INPUT_LIMIT_EXCEEDED', 'AI_MEDIA_SPEC_INVALID', 'AI_VOICE_INPUT_INVALID', 'AI_VOICE_TARGET_MODEL_MISMATCH', 'AI_VOICE_ASSET_NOT_FOUND', 'AI_VOICE_ASSET_EXPIRED'].includes(diagnostics.reasonCode)) {
    return 'input-invalid';
  }
  return studioNonSuccessReason(reason);
}

export function studioNonSuccessReason(reason: string): StudioNonSuccessReason {
  if (reason === 'input-invalid' || reason === 'sdk-method-unavailable'
    || reason === 'principal-unauthorized' || reason === 'operation-aborted'
    || reason === 'runtime-canceled' || reason === 'runtime-timeout'
    || reason === 'stream-interrupted') {
    return reason;
  }
  return 'runtime-call-failed';
}

export function studioNonSuccessDiagnostics(error: unknown): StudioNonSuccessDiagnostics | undefined {
  if (!error || typeof error !== 'object' || Array.isArray(error)) return undefined;
  const record = error as Record<string, unknown>;
  const rawReasonCode = typeof record.reasonCode === 'string' ? record.reasonCode.trim() : '';
  if (!/^(?:[A-Z][A-Z0-9_]{0,127}|[a-z][a-z0-9-]{0,127})$/u.test(rawReasonCode)) return undefined;
  const reasonCode = rawReasonCode.replaceAll('-', '_').toUpperCase();
  const rawActionHint = typeof record.actionHint === 'string' ? record.actionHint.trim() : '';
  const actionHint = /^[A-Za-z0-9_.-]{1,256}$/u.test(rawActionHint) ? rawActionHint : '';
  const rawTraceId = typeof record.traceId === 'string' ? record.traceId.trim() : '';
  const traceId = /^[A-Za-z0-9_.:-]{1,512}$/u.test(rawTraceId) ? rawTraceId : '';
  const source = record.source === 'runtime' || record.source === 'sdk' || record.source === 'realm'
    ? record.source
    : '';
  const diagnostic = readNimiExecutionDiagnostic(error) ?? extractNimiErrorFields(error).diagnostic;
  return {
    reasonCode,
    ...(actionHint ? { actionHint } : {}),
    ...(traceId ? { traceId } : {}),
    ...(typeof record.retryable === 'boolean' ? { retryable: record.retryable } : {}),
    ...(source ? { source } : {}),
    ...(diagnostic ? { diagnostic } : {}),
  };
}

export function studioRuntimeErrorMessage(error: unknown): string {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : null;
  const message = error instanceof Error ? error.message.trim() : '';
  const reasonCode = typeof record?.reasonCode === 'string' ? record.reasonCode.trim() : '';
  if (message && reasonCode) return `${message} (${reasonCode})`;
  return message || reasonCode || String(error || 'The Runtime capability call failed.');
}

export function studioAbortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

export async function managedStudioAssetPath(
  capabilityId: string,
  jobId: string,
  artifactIndex: number,
): Promise<string> {
  const identity = artifactIndex === 0 ? jobId : `${jobId}:${artifactIndex}`;
  const bytes = new TextEncoder().encode(identity);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const token = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `media/${capabilityId.replaceAll('.', '-')}/${token}/result.asset`;
}

/** Reuse the original target after a lost adopt/history response. Never overwrite. */
export async function adoptStudioJobArtifact(context: StudioCapabilityRuntimeContext,
  artifact: { readonly artifactId?: string; readonly mimeType: string; readonly sizeBytes?: number | string; readonly sha256?: string }, relativePath: string) {
  if (!artifact.artifactId) throw new Error('Runtime artifact identity is missing');
  const signal = studioJobRecoverySignal(context.input);
  signal.throwIfAborted();
  const assets = context.host.client.storage.assets;
  const prefix = relativePath.slice(0, relativePath.lastIndexOf('/') + 1);
  const retained = await assets.list({ prefix, pageSize: 2 });
  if (retained.nextCursor || retained.assets.length > 1) throw new Error('Saved result target contains conflicting files');
  let asset = retained.assets[0];
  const created = !asset;
  const hash = artifact.sha256 ? `sha256:${artifact.sha256.replace(/^sha256:/u, '')}` : undefined;
  if (asset && (!hash || !asset.relativePath.startsWith(relativePath.replace(/\.[^/.]+$/u, '') + '.'))) throw new Error('Saved result cannot be matched to the original output');
  signal.throwIfAborted();
  if (!asset) asset = await assets.adoptArtifact({ artifactId: artifact.artifactId, relativePath, overwrite: false });
  if ((hash && asset.sha256 !== hash) || (artifact.sizeBytes !== undefined && asset.sizeBytes !== Number(artifact.sizeBytes)) || asset.mediaType !== artifact.mimeType) throw new Error('Saved result does not match the original output');
  await verifyStudioManagedAsset(assets, asset, signal);
  return { asset, created };
}
