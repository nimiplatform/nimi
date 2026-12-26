import type {
  StudioNonSuccess,
  StudioNonSuccessDiagnostics,
  StudioNonSuccessReason,
  StudioRuntimeCapabilityDescriptor,
} from './runtime-types.js';

export type StudioTranslate = (
  key: string,
  values?: Readonly<Record<string, unknown>>,
) => string;

function reasonKeySegment(reason: string): string {
  switch (reason) {
    case 'runtime-unavailable': return 'runtimeUnavailable';
    case 'input-invalid': return 'inputInvalid';
    case 'sdk-method-unavailable': return 'sdkMethodUnavailable';
    case 'principal-unauthorized': return 'principalUnauthorized';
    case 'operation-aborted': return 'operationAborted';
    case 'runtime-canceled': return 'runtimeCanceled';
    case 'runtime-timeout': return 'runtimeTimeout';
    case 'stream-interrupted': return 'streamInterrupted';
    case 'runtime-call-failed': return 'runtimeCallFailed';
    default: return '';
  }
}

// A direct call or text-turn stream has no Job whose final state could still
// arrive: Stop ends the wait and a later result is discarded, unlike a
// submitted Job whose cancellation may be pending. Whether the provider also
// stopped computing is not known here, so the copy never claims it.
const DIRECT_CALL_CAPABILITIES: ReadonlySet<string> = new Set(['text.decide', 'text.generate', 'text.tools', 'chat.stream']);

export function isStoppedDirectCall(reason: string, capabilityId?: string): boolean {
  return reason === 'operation-aborted' && capabilityId !== undefined && DIRECT_CALL_CAPABILITIES.has(capabilityId);
}

export function studioTerminalStatusKey(reason?: StudioNonSuccessReason, capabilityId?: string): string {
  if (!reason) return 'Studio.result.status.runtimeResult';
  if (reason === 'runtime-canceled') return 'Studio.result.status.runtimeCanceled';
  if (reason === 'runtime-timeout') return 'Studio.result.status.runtimeTimedOut';
  if (reason === 'operation-aborted') return isStoppedDirectCall(reason, capabilityId)
    ? 'Studio.result.status.stoppedDirectCall'
    : 'Studio.result.status.operationAborted';
  return 'Studio.result.status.runtimeBlocked';
}

export function studioNonSuccessReasonTitle(reason: StudioNonSuccessReason, translate: StudioTranslate, capabilityId?: string): string {
  if (isStoppedDirectCall(reason, capabilityId)) return translate('NonSuccess.title.stoppedDirectCall');
  return translate(`NonSuccess.title.${reasonKeySegment(reason)}`);
}

// A valid input that the configured implementation cannot encode completely
// is neither a malformed request nor a retryable failure.
const INPUT_LIMIT_EXCEEDED_REASON_CODE = 'AI_INPUT_LIMIT_EXCEEDED';
const TEXT_BEHAVIOR_UNSUPPORTED_REASON_CODE = 'AI_TEXT_BEHAVIOR_UNSUPPORTED';
const MEDIA_OPTION_UNSUPPORTED_REASON_CODE = 'AI_MEDIA_OPTION_UNSUPPORTED';
const MODALITY_UNSUPPORTED_REASON_CODE = 'AI_MODALITY_NOT_SUPPORTED';
const MEDIA_CODEC_UNAVAILABLE_REASON_CODE = 'AI_MEDIA_CODEC_UNAVAILABLE';
const LOCAL_LOAD_FAILED_REASON_CODE = 'AI_LOCAL_EXECUTION_LOAD_FAILED';
const LOCAL_CONFIGURATION_MISSING_REASON_CODE = 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED';
const CONTENT_FILTER_BLOCKED_REASON_CODE = 'AI_CONTENT_FILTER_BLOCKED';
const VOICE_INPUT_INVALID_REASON_CODE = 'AI_VOICE_INPUT_INVALID';
const VOICE_TARGET_MISMATCH_REASON_CODE = 'AI_VOICE_TARGET_MODEL_MISMATCH';
const UNAVAILABLE_VOICE_REASON_CODES: ReadonlySet<string> = new Set(['AI_VOICE_ASSET_NOT_FOUND', 'AI_VOICE_ASSET_EXPIRED']);
// This reason covers rate, usage and credit limits. It does not identify a
// provider or account, so recovery guidance must stay with the selected service.
const PROVIDER_RATE_LIMITED_REASON_CODE = 'AI_PROVIDER_RATE_LIMITED';

// A committed target that Runtime can no longer run is recovered by choosing a
// target again (or repairing its Connector in Desktop), never by retrying the
// same request.
const TARGET_RESELECTION_KEY_SEGMENTS: ReadonlyMap<string, string> = new Map([
  ['AI_PROVIDER_AUTH_FAILED', 'providerAuthFailed'],
  ['AI_REMOTE_MODEL_CATALOG_STALE', 'catalogStale'],
  ['CAPABILITY_CATALOG_MISMATCH', 'catalogMismatch'],
  ['AI_CONNECTOR_DISABLED', 'connectorDisabled'],
  ['AI_CONNECTOR_CREDENTIAL_MISSING', 'connectorCredentialMissing'],
  ['AI_CONNECTOR_NOT_FOUND', 'connectorNotFound'],
  ['AI_CONFIG_INVALID', 'configInvalid'],
  ['AI_MODEL_NOT_FOUND', 'modelNotFound'],
  ['AI_LOCAL_ASSET_SLOT_MISSING', 'localAssetSlotMissing'],
]);

function targetReselectionKeySegment(diagnostics?: StudioNonSuccessDiagnostics): string {
  return diagnostics ? TARGET_RESELECTION_KEY_SEGMENTS.get(diagnostics.reasonCode) ?? '' : '';
}

export function studioNonSuccessNeedsTargetReselection(diagnostics?: StudioNonSuccessDiagnostics): boolean {
  return targetReselectionKeySegment(diagnostics) !== '';
}

function mediaStorageKeySegment(diagnostics?: StudioNonSuccessDiagnostics): string {
  switch (diagnostics?.reasonCode) {
    case 'AI_MEDIA_STORAGE_NOT_CONFIGURED': return 'mediaStorageMissing';
    case 'AI_MEDIA_STORAGE_AUTH_FAILED': return 'mediaStorageCredentials';
    case 'AI_MEDIA_STORAGE_UNAVAILABLE': return 'mediaStorageUnavailable';
    case 'AI_MEDIA_STORAGE_OPTION_UNSUPPORTED': return 'mediaStorageFormat';
    case 'AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED': return 'mediaStorageCleanup';
    default: return '';
  }
}

export function studioNonSuccessReasonUserMessage(reason: string, translate: StudioTranslate, capabilityId?: string, diagnostics?: StudioNonSuccessDiagnostics, appInputMessage?: string): string {
  const storage = capabilityId === 'video.generate' ? mediaStorageKeySegment(diagnostics) : '';
  if (storage) return translate(`NonSuccess.message.${storage}`);
  if (capabilityId === 'audio.synthesize' && diagnostics && UNAVAILABLE_VOICE_REASON_CODES.has(diagnostics.reasonCode)) return translate('NonSuccess.message.voiceUnavailable');
  if (
    reason === 'input-invalid'
    && (
      capabilityId === 'video.generate'
      || capabilityId === 'music.generate'
      || capabilityId === 'world.generate'
      || capabilityId === 'document.layout'
      || capabilityId === 'document.ocr'
      || capabilityId === 'vision.hand_landmarks'
      || capabilityId === 'vision.face_track'
      || capabilityId === 'vision.head_reconstruct'
      || capabilityId === 'image.normal_map'
    )
    && !diagnostics
    && appInputMessage
  ) return appInputMessage;
  if (reason === 'input-invalid' && capabilityId === 'audio.transcribe') return translate('NonSuccess.message.transcriptionInputInvalid');
  if (capabilityId === 'audio.synthesize' && diagnostics?.reasonCode === VOICE_INPUT_INVALID_REASON_CODE) return translate('NonSuccess.message.voiceInputRequired');
  if (capabilityId === 'audio.synthesize' && diagnostics?.reasonCode === VOICE_TARGET_MISMATCH_REASON_CODE) return translate('NonSuccess.message.voiceTargetMismatch');
  if (capabilityId === 'vision.locate' && diagnostics?.reasonCode === 'AI_LOCAL_SELECTION_NOT_FOUND') return translate('VisionLocate.modelSelectionRequired');
  if (isStoppedDirectCall(reason, capabilityId)) return translate('NonSuccess.message.stoppedDirectCall');
  // @nimi-authority: rule.nimi.runtime.ai-provider.text-content-boundaries
  if (diagnostics?.reasonCode === CONTENT_FILTER_BLOCKED_REASON_CODE) return translate('NonSuccess.message.contentFilterBlocked');
  if (diagnostics?.reasonCode === INPUT_LIMIT_EXCEEDED_REASON_CODE) return translate('NonSuccess.message.inputLimitExceeded');
  if (diagnostics?.reasonCode === TEXT_BEHAVIOR_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.message.textBehaviorUnsupported');
  if (diagnostics?.reasonCode === MEDIA_CODEC_UNAVAILABLE_REASON_CODE) return translate('NonSuccess.message.mediaCodecUnavailable');
  if (diagnostics?.reasonCode === 'AI_FACE_TARGET_MISSING') return translate('NonSuccess.message.faceMissing');
  if (diagnostics?.reasonCode === 'AI_FACE_TARGET_AMBIGUOUS') return translate('NonSuccess.message.faceAmbiguous');
  if (diagnostics?.reasonCode === 'AI_INPUT_INVALID' && (capabilityId === 'vision.face_track' || capabilityId === 'vision.head_reconstruct')) {
    return translate('NonSuccess.message.invalidFaceSource');
  }
  if (diagnostics?.reasonCode === LOCAL_LOAD_FAILED_REASON_CODE) return translate('NonSuccess.message.localLoadFailed');
  if (diagnostics?.reasonCode === LOCAL_CONFIGURATION_MISSING_REASON_CODE) return translate('NonSuccess.message.localConfigurationMissing');
  if (capabilityId === 'vision.locate' && diagnostics?.reasonCode === MEDIA_OPTION_UNSUPPORTED_REASON_CODE) return translate('VisionLocate.geometryUnsupported');
  // @nimi-authority: rule.nimi.runtime.ai-provider.embedding-retrieval-purpose
  if (capabilityId === 'text.embed' && diagnostics?.reasonCode === MEDIA_OPTION_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.message.embeddingPurposeUnsupported');
  if (diagnostics?.reasonCode === MEDIA_OPTION_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.message.mediaOptionUnsupported');
  if (diagnostics?.reasonCode === MODALITY_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.message.modalityUnsupported');
  if (diagnostics?.reasonCode === PROVIDER_RATE_LIMITED_REASON_CODE) return translate('NonSuccess.message.providerRateLimited');
  const reselection = targetReselectionKeySegment(diagnostics);
  if (reselection) return translate(`NonSuccess.message.${reselection}`);
  if (reason === 'input-invalid' && capabilityId === 'vision.locate') return translate('VisionLocate.invalidInput');
  const segment = reasonKeySegment(reason);
  return translate(segment ? `NonSuccess.message.${segment}` : 'NonSuccess.message.fallback');
}

export function studioNonSuccessReasonUserAction(reason: string, translate: StudioTranslate, capabilityId?: string, diagnostics?: StudioNonSuccessDiagnostics): string {
  const storage = capabilityId === 'video.generate' ? mediaStorageKeySegment(diagnostics) : '';
  if (storage) return translate(`NonSuccess.action.${storage}`);
  if (capabilityId === 'audio.synthesize' && diagnostics && UNAVAILABLE_VOICE_REASON_CODES.has(diagnostics.reasonCode)) return translate('NonSuccess.action.voiceUnavailable');
  if (reason === 'input-invalid' && capabilityId === 'audio.transcribe') return translate('NonSuccess.action.transcriptionInputInvalid');
  if (capabilityId === 'audio.synthesize' && diagnostics?.reasonCode === VOICE_INPUT_INVALID_REASON_CODE) return translate('NonSuccess.action.voiceInputRequired');
  if (capabilityId === 'audio.synthesize' && diagnostics?.reasonCode === VOICE_TARGET_MISMATCH_REASON_CODE) return translate('NonSuccess.action.voiceTargetMismatch');
  if (capabilityId === 'vision.locate' && diagnostics?.reasonCode === 'AI_LOCAL_SELECTION_NOT_FOUND') return translate('VisionLocate.selectModelAction');
  if (isStoppedDirectCall(reason, capabilityId)) {
    if (diagnostics?.actionHint === 'confirm_outcome_and_charges_before_new_request') return translate('NonSuccess.action.verifyStoppedRequest');
    if (diagnostics?.actionHint === 'confirm_local_execution_before_new_request') return translate('NonSuccess.action.verifyStoppedLocalRequest');
    return translate('NonSuccess.action.stoppedDirectCall');
  }
  if (diagnostics?.reasonCode === CONTENT_FILTER_BLOCKED_REASON_CODE) return translate('NonSuccess.action.contentFilterBlocked');
  if (diagnostics?.reasonCode === INPUT_LIMIT_EXCEEDED_REASON_CODE) return translate('NonSuccess.action.inputLimitExceeded');
  if (diagnostics?.reasonCode === TEXT_BEHAVIOR_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.action.textBehaviorUnsupported');
  if (diagnostics?.reasonCode === MEDIA_CODEC_UNAVAILABLE_REASON_CODE) return translate('NonSuccess.action.mediaCodecUnavailable');
  if (diagnostics?.reasonCode === 'AI_FACE_TARGET_MISSING' || diagnostics?.reasonCode === 'AI_FACE_TARGET_AMBIGUOUS') return translate('NonSuccess.action.singleFace');
  if (diagnostics?.reasonCode === 'AI_INPUT_INVALID' && capabilityId === 'vision.face_track') return translate('NonSuccess.action.faceVideo');
  if (diagnostics?.reasonCode === 'AI_INPUT_INVALID' && capabilityId === 'vision.head_reconstruct') return translate('NonSuccess.action.facePhoto');
  if (diagnostics?.reasonCode === LOCAL_LOAD_FAILED_REASON_CODE) return translate('NonSuccess.action.localLoadFailed');
  if (diagnostics?.reasonCode === LOCAL_CONFIGURATION_MISSING_REASON_CODE) return translate('NonSuccess.action.localConfigurationMissing');
  if (capabilityId === 'vision.locate' && diagnostics?.reasonCode === MEDIA_OPTION_UNSUPPORTED_REASON_CODE) return translate('VisionLocate.chooseSupportedGeometry');
  if (capabilityId === 'text.embed' && diagnostics?.reasonCode === MEDIA_OPTION_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.action.embeddingPurposeUnsupported');
  if (capabilityId === 'voice.create' && diagnostics?.reasonCode === MEDIA_OPTION_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.action.voiceInputUnsupported');
  if (diagnostics?.reasonCode === MEDIA_OPTION_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.action.mediaOptionUnsupported');
  if (diagnostics?.reasonCode === MODALITY_UNSUPPORTED_REASON_CODE) return translate('NonSuccess.action.modalityUnsupported');
  if (diagnostics?.reasonCode === PROVIDER_RATE_LIMITED_REASON_CODE) return translate('NonSuccess.action.providerRateLimited');
  const reselection = targetReselectionKeySegment(diagnostics);
  if (reselection) return translate(`NonSuccess.action.${reselection}`);
  if (reason === 'input-invalid' && capabilityId === 'vision.locate') return translate('VisionLocate.correctInput');
  const segment = reasonKeySegment(reason);
  return translate(segment ? `NonSuccess.action.${segment}` : 'NonSuccess.action.fallback');
}

export function studioNonSuccessActionHint(
  reason: StudioNonSuccessReason,
  translate: StudioTranslate,
): string {
  return translate(`NonSuccess.hint.${reasonKeySegment(reason)}`);
}

export function createStudioNonSuccess(
  capability: StudioRuntimeCapabilityDescriptor,
  reason: StudioNonSuccessReason,
  message: string,
  translate: StudioTranslate,
  diagnostics?: StudioNonSuccessDiagnostics,
): StudioNonSuccess {
  return {
    ok: false,
    capabilityId: capability.id,
    reason,
    message,
    actionHint: studioNonSuccessActionHint(reason, translate),
    missingSurface: capability.missingSurface,
    ...(diagnostics ? { diagnostics } : {}),
  };
}
