import { observeRuntimeSpeechSynthesize, observeRuntimeSpeechTranscribe, type RuntimeSpeechTranscribeResult, type RuntimeVoiceCatalogRuntime } from '@nimiplatform/kit/features/generation/runtime';
import { toRuntimeMediaInputItem, type NimiMediaInputItem } from '@nimiplatform/sdk/ai';
import { buildNimiRuntimeScenarioJobIdentity } from '@nimiplatform/sdk/features/generation';
import { runNimiRuntimeScenarioJob, observeNimiRuntimeScenarioJob, type NimiRuntimeScenarioJobResult } from '@nimiplatform/sdk/runtime';
import {
  ExecutionMode,
  ScenarioType,
  VoiceAssetStatus,
  VoiceCreationSource,
} from '@nimiplatform/sdk/runtime/generated';
import type { StudioCapabilityRuntimeHandlers } from '../../ai-studio-core/runtime-dispatcher.js';
import { audioMimeTypeFromUrl, isHttpsUrl } from './audio-url.js';
import { listLabVoiceAssets } from '../../ai-studio-core/voice-assets.js';
import {
  createStudioScenarioJobClient, recoverStudioJobAction, adoptStudioJobArtifact,
  projectStudioArtifactRunnerResult,
  managedStudioAssetPath,
  projectStudioRunnerNonSuccess,
  studioAbortError,
  type StudioCapabilityRuntimeContext,
} from '../../ai-studio-core/runtime.js';
import {
  MAX_STUDIO_AUDIO_UPLOAD_BYTES,
  MAX_STUDIO_VOICE_REFERENCE_AUDIO_BYTES,
  type StudioSpeechSynthesizeParameters,
  type StudioSpeechTranscribeParameters,
  type StudioVoiceCreateParameters,
} from './parameters.js';

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-019c

// The Local App carrier derives the real subject from its protected session and
// intentionally does not project that identifier to product code. This token
// only correlates the Kit runner's request/response owner check and never
// crosses the Local App carrier.
const LOCAL_APP_OWNER_CORRELATION = 'protected-local-app-owner';

export const studioVoiceRuntimeHandlers: StudioCapabilityRuntimeHandlers = Object.freeze({
  'audio.synthesize': runSpeechSynthesize,
  'audio.transcribe': runSpeechTranscribe,
  'voice.create': runVoiceCreate,
  'speech.bundle': runSpeechBundle,
});

async function runSpeechSynthesize(context: StudioCapabilityRuntimeContext) {
  const recovery = await recoverStudioJobAction(context, ScenarioType.SPEECH_SYNTHESIZE);
  if (recovery) {
    if (recovery.saved) return recovery.saved;
    const result = await observeRuntimeSpeechSynthesize({ runtime: { ai: createStudioScenarioJobClient(context) }, jobId: recovery.jobId!,
      signal: context.input.observationSignal, cancelSignal: context.input.signal, abortReason: context.host.abortReason,
      onObservation: context.input.onObservation, onJobUpdate: context.input.onJobUpdate });
    return projectStudioArtifactRunnerResult(context, result);
  }
  if (!context.prompt) return inputRequired(context);
  const parameters = context.input.parameters as StudioSpeechSynthesizeParameters | undefined;
  const voiceRef = speechVoiceReference(parameters);
  const result = await context.host.runners.speechSynthesize({
    runtime: { ai: createStudioScenarioJobClient(context) },
    appId: context.host.appId,
    text: context.prompt,
    ...(voiceRef ? { voiceRef } : {}),
    ...(parameters?.language !== undefined ? { language: parameters.language } : {}),
    ...(parameters?.audioFormat !== undefined ? { audioFormat: parameters.audioFormat } : {}),
    ...(parameters?.sampleRateHz !== undefined ? { sampleRateHz: parameters.sampleRateHz } : {}),
    ...(parameters?.speed !== undefined ? { speed: parameters.speed } : {}),
    ...(parameters?.pitch !== undefined ? { pitch: parameters.pitch } : {}),
    ...(parameters?.volume !== undefined ? { volume: parameters.volume } : {}),
    ...(parameters?.emotion !== undefined ? { emotion: parameters.emotion } : {}),
    ...(parameters?.timingMode !== undefined ? { timingMode: parameters.timingMode } : {}),
    scenarioId: context.scenarioId,
    surfaceId: context.host.surfaceId,
    observationSignal: context.input.observationSignal,
    onObservation: context.input.onObservation,
    onJobUpdate: context.input.onJobUpdate,
    ...(context.input.signal ? {
      signal: context.input.signal,
      abortReason: context.host.abortReason,
    } : {}),
  });
  return projectStudioArtifactRunnerResult(context, result);
}

async function runSpeechTranscribe(context: StudioCapabilityRuntimeContext) {
  const recovery = await recoverStudioJobAction(context, ScenarioType.SPEECH_TRANSCRIBE);
  if (recovery) {
    if (recovery.saved) return recovery.saved;
    const result = await observeRuntimeSpeechTranscribe({ runtime: { ai: createStudioScenarioJobClient(context) }, jobId: recovery.jobId!,
      timestamps: recovery.entry.details?.timestamps,
      signal: context.input.observationSignal, cancelSignal: context.input.signal, abortReason: context.host.abortReason,
      onObservation: context.input.onObservation, onJobUpdate: context.input.onJobUpdate });
    return projectStudioTranscript(context, result);
  }
  const parameters = context.input.parameters as StudioSpeechTranscribeParameters | undefined;
  if (!context.prompt && !parameters?.audioFile) return inputRequired(context);
  if (parameters?.audioFile && (parameters.audioFile.bytes.byteLength === 0 || parameters.audioFile.bytes.byteLength > MAX_STUDIO_AUDIO_UPLOAD_BYTES)) {
    return context.host.nonSuccess(
      context.capability,
      'input-invalid',
      'Speech transcription requires a non-empty audio file up to 32 MiB.',
    );
  }
  const inferredMimeType = context.prompt ? audioMimeTypeFromUrl(context.prompt) : null;
  const mimeType = parameters?.mimeType?.trim()
    || parameters?.audioFile?.mimeType
    || inferredMimeType;
  if (!mimeType || (!parameters?.audioFile && !isHttpsUrl(context.prompt))) {
    return context.host.nonSuccess(
      context.capability,
      'input-invalid',
      'Speech transcription requires an HTTPS audio URL with a MIME type or a local audio file up to 32 MiB.',
    );
  }
  let inputs: readonly NimiMediaInputItem[];
  let effectiveMimeType = mimeType;
  if (parameters?.audioFile) {
    if (!isDirectAudioArtifactUploadMime(mimeType)) {
      return context.host.nonSuccess(
        context.capability,
        'input-invalid',
        'Speech transcription local audio upload supports WAV, MP3, or FLAC audio files up to 32 MiB.',
      );
    }
    if (context.input.signal?.aborted || context.input.observationSignal?.aborted) throw studioAbortError();
    const uploaded = await uploadStudioAudioArtifact(
      context.host.client,
      parameters.audioFile.bytes,
      mimeType,
    );
    if (context.input.signal?.aborted || context.input.observationSignal?.aborted) throw studioAbortError();
    effectiveMimeType = uploaded.mimeType;
    inputs = [{
      role: 'source',
      mediaKind: 'audio',
      ref: { artifactId: uploaded.artifactId },
    }];
  } else {
    inputs = [{
      role: 'source',
      mediaKind: 'audio',
      ref: { httpsUrl: context.prompt },
    }];
  }
  const result = await context.host.runners.speechTranscribe({
    runtime: { ai: createStudioScenarioJobClient(context) },
    appId: context.host.appId,
    inputs,
    mimeType: effectiveMimeType,
    ...(parameters?.localOnly !== undefined ? { localOnly: parameters.localOnly } : {}),
    ...(parameters?.language !== undefined ? { language: parameters.language } : {}),
    ...(parameters?.timestamps !== undefined ? { timestamps: parameters.timestamps } : {}),
    ...(parameters?.diarization !== undefined ? { diarization: parameters.diarization } : {}),
    ...(parameters?.speakerCount !== undefined ? { speakerCount: parameters.speakerCount } : {}),
    ...(parameters?.prompt !== undefined ? { prompt: parameters.prompt } : {}),
    ...(parameters?.responseFormat !== undefined ? { responseFormat: parameters.responseFormat } : {}),
    scenarioId: context.scenarioId,
    surfaceId: context.host.surfaceId,
    observationSignal: context.input.observationSignal,
    onObservation: context.input.onObservation,
    onJobUpdate: context.input.onJobUpdate,
    ...(context.input.signal ? {
      signal: context.input.signal,
      abortReason: context.host.abortReason,
    } : {}),
  });
  return projectStudioTranscript(context, result);
}

function projectStudioTranscript(context: StudioCapabilityRuntimeContext, result: RuntimeSpeechTranscribeResult) {
  if (result.ok === false) return projectStudioRunnerNonSuccess(context, result);
  return {
    ok: true as const,
    capabilityId: context.capability.id,
    capabilityLabel: context.capability.label,
    message: result.message,
    output: {
      kind: 'transcript' as const,
      text: result.output.text,
      jobId: result.output.jobId,
      jobState: result.output.jobStatus,
      artifactCount: result.output.artifactCount,
      ...(result.output.transcription ? { transcription: result.output.transcription } : {}),
    },
    ...(result.trace?.traceId ? { trace: { traceId: result.trace.traceId } } : {}),
  };
}

async function runVoiceCreate(context: StudioCapabilityRuntimeContext) {
  const recovery = await recoverStudioJobAction(context, ScenarioType.VOICE_CREATE);
  if (recovery) {
    if (recovery.saved) return recovery.saved;
    const source = recovery.entry.details?.creationSource;
    if (!source) throw new Error('Saved voice action is missing its creation source');
    const result = await observeNimiRuntimeScenarioJob({ ai: createStudioScenarioJobClient(context), jobId: recovery.jobId!, scenarioType: ScenarioType.VOICE_CREATE,
      signal: context.input.observationSignal, cancelSignal: context.input.signal, abortReason: context.host.abortReason,
      onObservation: context.input.onObservation, onJobUpdate: context.input.onJobUpdate });
    return projectVoiceCreation(context, result, source);
  }
  const parameters = context.input.parameters as StudioVoiceCreateParameters | undefined;
  const creationSource = parameters?.creationSource ?? 'reference-audio';
  const uri = parameters?.referenceAudioUri?.trim() ?? '';
  const audio = parameters?.referenceAudioFile;
  if (creationSource === 'text-description' && !context.prompt) return inputRequired(context);
  let referenceInput: NimiMediaInputItem | undefined;
  if (creationSource === 'reference-audio') {
    if (Boolean(uri) === Boolean(audio)) {
      return context.host.nonSuccess(
        context.capability,
        'input-invalid',
        context.host.translate('Studio.parameters.voiceReferenceUnsupported'),
      );
    }
    if (audio) {
      if (audio.sizeBytes === 0 || audio.sizeBytes > MAX_STUDIO_VOICE_REFERENCE_AUDIO_BYTES) {
        return context.host.nonSuccess(
          context.capability,
          'input-invalid',
          context.host.translate('Studio.parameters.voiceReferenceUnsupported'),
        );
      }
      if (!isDirectAudioArtifactUploadMime(audio.mimeType)) {
        return context.host.nonSuccess(
          context.capability,
          'input-invalid',
          context.host.translate('Studio.parameters.voiceReferenceMimeUnsupported'),
        );
      }
      if (context.input.signal?.aborted || context.input.observationSignal?.aborted) throw studioAbortError();
      const uploaded = await uploadStudioAudioArtifact(
        context.host.client,
        audio.bytes,
        audio.mimeType,
      );
      if (context.input.signal?.aborted || context.input.observationSignal?.aborted) throw studioAbortError();
      referenceInput = {
        role: 'reference',
        mediaKind: 'audio',
        ref: { artifactId: uploaded.artifactId },
      };
    } else {
      if (!isCredentialFreeHttpsUrl(uri)) {
        return context.host.nonSuccess(
          context.capability,
          'input-invalid',
          context.host.translate('Studio.parameters.voiceReferenceUriInvalid'),
        );
      }
      referenceInput = {
        role: 'reference',
        mediaKind: 'audio',
        ref: { httpsUrl: uri },
      };
    }
  }
  const identity = buildNimiRuntimeScenarioJobIdentity({
    appId: context.host.appId,
    capabilityId: 'voice.create',
    scenarioId: context.scenarioId,
  });
  const terminalResult = await runNimiRuntimeScenarioJob({
    ai: createStudioScenarioJobClient(context),
    request: {
      head: undefined,
      scenarioType: ScenarioType.VOICE_CREATE,
      executionMode: ExecutionMode.ASYNC_JOB,
      spec: {
        spec: creationSource === 'reference-audio'
          ? {
              oneofKind: 'voiceCreate',
              voiceCreate: {
                source: {
                  oneofKind: 'referenceAudio',
                  referenceAudio: {
                    languageHints: commaSeparatedTokens(parameters?.languageHints),
                    preferredName: parameters?.preferredName?.trim() ?? '',
                    text: context.prompt,
                  },
                },
                inputs: [toRuntimeMediaInputItem(referenceInput!)],
              },
            }
          : {
              oneofKind: 'voiceCreate',
              voiceCreate: {
                source: {
                  oneofKind: 'textDescription',
                  textDescription: {
                    instructionText: context.prompt,
                    previewText: parameters?.previewText?.trim() ?? '',
                    language: parameters?.language?.trim() ?? '',
                    preferredName: parameters?.preferredName?.trim() ?? '',
                  },
                },
                inputs: [],
              },
            },
      },
      requestId: identity.requestId,
      idempotencyKey: identity.idempotencyKey,
      labels: { scenarioId: context.scenarioId, surfaceId: context.host.surfaceId },
      extensions: [],
    },
    observationSignal: context.input.observationSignal,
    onObservation: context.input.onObservation,
    onJobUpdate: context.input.onJobUpdate,
    ...(context.input.signal ? {
      signal: context.input.signal,
      abortReason: context.host.abortReason,
    } : {}),
  });
  return projectVoiceCreation(context, terminalResult, creationSource);
}

async function projectVoiceCreation(context: StudioCapabilityRuntimeContext, terminalResult: NimiRuntimeScenarioJobResult, creationSource: 'reference-audio' | 'text-description') {
  const terminalJob = terminalResult.job;
  const resultAsset = terminalResult.asset;
  const voiceReference = terminalResult.voiceReference;
  const expectedCreationSource = creationSource === 'reference-audio'
    ? VoiceCreationSource.REFERENCE_AUDIO
    : VoiceCreationSource.TEXT_DESCRIPTION;
  if (!resultAsset || resultAsset.status !== VoiceAssetStatus.ACTIVE
    || resultAsset.creationSource !== expectedCreationSource) {
    throw new Error('Completed voice.create did not return an ACTIVE VoiceAsset with the requested source.');
  }
  const returnedVoiceReference = voiceReference?.reference;
  const returnedVoiceAssetId = returnedVoiceReference?.oneofKind === 'voiceAssetId'
    ? (returnedVoiceReference as { readonly oneofKind: 'voiceAssetId'; readonly voiceAssetId: string }).voiceAssetId
    : '';
  if (!returnedVoiceAssetId || returnedVoiceAssetId !== resultAsset.voiceAssetId) {
    throw new Error('Completed voice.create did not return an exact VoiceAsset reference.');
  }
  const listed = await listLabVoiceAssets(context.host.client.ai.voiceAssets);
  const listedAsset = listed.find((asset) => asset.voiceAssetId === resultAsset.voiceAssetId);
  if (!listedAsset || listedAsset.status !== 'active' || listedAsset.creationSource !== creationSource) {
    throw new Error('Completed voice.create did not project its ACTIVE VoiceAsset through the protected owner catalog.');
  }
  if (terminalResult.artifacts.length > 1) throw new Error('Voice creation returned multiple preview artifacts.');
  const sourcePreview = terminalResult.artifacts[0];
  let preview;
  if (sourcePreview) {
    if (!sourcePreview.artifactId || !sourcePreview.mimeType.startsWith('audio/') || Number(sourcePreview.sizeBytes) <= 0) throw new Error('Voice preview artifact metadata is invalid.');
    const { asset: adopted } = await adoptStudioJobArtifact(context, sourcePreview, await managedStudioAssetPath(context.capability.id, terminalJob.jobId, 0));
    if (adopted.mediaType !== sourcePreview.mimeType || adopted.sizeBytes !== Number(sourcePreview.sizeBytes)) {
      await context.host.client.storage.assets.remove(adopted.relativePath);
      throw new Error('Saved voice preview does not match its Runtime artifact.');
    }
    preview = { relativePath: adopted.relativePath, mediaType: adopted.mediaType, sizeBytes: adopted.sizeBytes, sha256: adopted.sha256, displayName: context.capability.label, previewSource: 'managed-asset' as const };
  }
  const expires = listedAsset.expiresAt;
  return {
    ok: true as const,
    capabilityId: context.capability.id,
    capabilityLabel: context.capability.label,
    message: `Runtime completed voice.create (${creationSource}) and returned a reusable VoiceAsset.`,
    output: {
      kind: 'voice-asset' as const,
      jobId: terminalJob.jobId,
      jobState: 'completed',
      voiceAssetId: listedAsset.voiceAssetId,
      creationSource: listedAsset.creationSource,
      assetStatus: listedAsset.status,
      ...(preview ? { preview } : {}),
      ...(expires ? { expiresAt: new Date(Number(expires.seconds) * 1000 + expires.nanos / 1e6).toISOString() } : {}),
      ...(terminalJob.usage ? { inputTokens: Number(terminalJob.usage.inputTokens), outputTokens: Number(terminalJob.usage.outputTokens) } : {}),
      voiceReference: { kind: 'voice_asset_id' as const, voiceAssetId: resultAsset.voiceAssetId },
    },
    ...(terminalJob.traceId ? { trace: { traceId: terminalJob.traceId } } : {}),
  };
}

async function runSpeechBundle(context: StudioCapabilityRuntimeContext) {
  const result = await context.host.runners.voiceCatalog({
    runtime: createLocalAppVoiceCatalogRuntime(context),
    appId: context.host.appId,
    subjectUserId: LOCAL_APP_OWNER_CORRELATION,
  });
  if (result.ok === false) return projectStudioRunnerNonSuccess(context, result);
  return {
    ok: true as const,
    capabilityId: context.capability.id,
    capabilityLabel: context.capability.label,
    message: result.message,
    output: {
      kind: 'voice-catalog' as const,
      voiceCount: result.output.voiceCount,
      sample: result.output.voiceReferences.slice(0, 20).map((voice) => ({
        voiceId: voice.voiceAssetId,
        creationSource: VoiceCreationSource[voice.creationSource] || String(voice.creationSource),
        status: VoiceAssetStatus[voice.status] || String(voice.status),
      })),
    },
  };
}

function inputRequired(context: StudioCapabilityRuntimeContext) {
  return context.host.nonSuccess(
    context.capability,
    'input-invalid',
    `${context.capability.label} requires non-empty input.`,
  );
}

function createLocalAppVoiceCatalogRuntime(
  context: StudioCapabilityRuntimeContext,
): RuntimeVoiceCatalogRuntime {
  return {
    ai: {
      async listVoiceAssets(request) {
        const result = await context.host.client.ai.voiceAssets.list({
          pageSize: request.pageSize,
          pageToken: request.pageToken,
        });
        return {
          assets: result.assets.map((asset) => ({
            voiceAssetId: asset.voiceAssetId,
            appId: request.appId,
            subjectUserId: request.subjectUserId,
            creationSource: asset.creationSource === 'text-description'
              ? VoiceCreationSource.TEXT_DESCRIPTION
              : VoiceCreationSource.REFERENCE_AUDIO,
            provider: '',
            modelId: '',
            targetModelId: '',
            providerVoiceRef: '',
            persistence: 0,
            status: localVoiceAssetStatus(asset.status),
            ...(asset.createdAt ? { createdAt: asset.createdAt } : {}),
            ...(asset.updatedAt ? { updatedAt: asset.updatedAt } : {}),
            ...(asset.expiresAt ? { expiresAt: asset.expiresAt } : {}),
          })),
          nextPageToken: result.nextPageToken,
        };
      },
    },
  };
}

function localVoiceAssetStatus(status: 'active' | 'expired' | 'deleted' | 'failed'): VoiceAssetStatus {
  if (status === 'active') return VoiceAssetStatus.ACTIVE;
  if (status === 'expired') return VoiceAssetStatus.EXPIRED;
  if (status === 'deleted') return VoiceAssetStatus.DELETED;
  return VoiceAssetStatus.FAILED;
}

function speechVoiceReference(parameters: StudioSpeechSynthesizeParameters | undefined) {
  if (parameters?.voiceKind === 'preset' && parameters.voicePreset?.trim()) {
    return { kind: 'preset_voice_id' as const, presetVoiceId: parameters.voicePreset.trim() };
  }
  if (parameters?.voiceKind === 'asset' && parameters.voiceAssetId?.trim()) {
    return { kind: 'voice_asset_id' as const, voiceAssetId: parameters.voiceAssetId.trim() };
  }
  return undefined;
}

function commaSeparatedTokens(value: string | undefined): string[] {
  return (value ?? '').split(',').map((token) => token.trim()).filter(Boolean);
}

function isDirectAudioArtifactUploadMime(value: string): value is 'audio/wav' | 'audio/mpeg' | 'audio/flac' {
  return value === 'audio/wav' || value === 'audio/mpeg' || value === 'audio/flac';
}

function uploadStudioAudioArtifact(
  client: StudioCapabilityRuntimeContext['host']['client'],
  bytes: Uint8Array,
  mimeType: 'audio/wav' | 'audio/mpeg' | 'audio/flac',
) {
  return client.ai.artifacts.upload(
    mimeType === 'audio/flac'
      ? { bytes, mimeType, audioPreparation: { profile: 'canonical-pcm-v1' } }
      : { bytes, mimeType },
  );
}

function isCredentialFreeHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}
