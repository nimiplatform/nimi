// Use the same wire entry as App consumers so bundled enum initialization
// stays shared without loading the configuration codecs.
import { CloudModelTargetSource, TextReplayExecutionMode } from '../../runtime/wire-types/index.js';
import {
  type CapabilityProfile,
  type CloudModelTarget,
  type EmbedCapabilityProfile,
  type ImageCapabilityProfile,
  type MediaRoleCapability,
  type MusicCapabilityProfile,
  type RealtimeCapabilityProfile,
  type ReasoningInputCapabilities,
  type SpeechCapabilityProfile,
  type StructuredOutputCapabilityProjection,
  type TextCapabilityProfile,
  type TextReplayCompatibility,
  type ToolUseCapabilityProjection,
  type VideoCapabilityProfile,
} from '../../core-generated/runtime-protobuf/runtime/v1/capability_configuration.js';
import {
  CapabilityFieldMode,
  ImageControlType,
  MediaCarrierMode,
  MediaInputRole,
  MediaKind,
  MusicScoreConditioning,
  MusicScoreFormat,
  MusicTranscriptionFormat,
  MusicTranscriptionPart,
  ToolChoiceMode,
  ToolSpecKind,
  VerificationState,
  VoiceReferenceKind,
  WorldImageProjection,
  type MediaInputAttributes,
  type MediaInputItem,
  type MediaInputRef,
} from '../../core-generated/runtime-protobuf/runtime/v1/common.js';
import { ConnectorModelListMode } from '../../core-generated/runtime-protobuf/runtime/v1/connector.js';
import type {
  NimiToolChoiceMode,
  NimiToolSpecKind,
  NimiToolUseCapabilityProjection,
} from '../../runtime/text-behavior-projections.js';
import { createNimiError, ReasonCode } from '../../types/index.js';
import {
  projectReasoningInputCapabilities,
  type NimiReasoningInputCapabilities,
} from './reasoning.js';

export type NimiVerificationState = 'verified' | 'unverified';

export type NimiCloudModelTargetSource = 'catalog' | 'discovered' | 'direct';

export type NimiConnectorModelListMode = 'snapshot' | 'live';

export interface NimiCloudModelTarget {
  readonly provider: string;
  readonly modelId: string;
  readonly wireDialect: string;
  readonly targetSource: NimiCloudModelTargetSource;
  readonly providerBindingId?: string;
}

export interface NimiCloudModelTargetInput {
  readonly provider: string;
  readonly modelId: string;
  readonly wireDialect?: string;
  readonly targetSource: NimiCloudModelTargetSource;
  readonly providerBindingId?: string;
}

export type NimiMediaInputRole =
  | 'source'
  | 'reference'
  | 'mask'
  | 'markup'
  | 'control'
  | 'identity'
  | 'performance'
  | 'first_frame'
  | 'last_frame'
  | 'score';

export type NimiMediaKind = 'image' | 'video' | 'audio' | 'document' | 'score';

export type NimiMediaCarrierMode =
  | 'artifact_only'
  | 'https_url_only'
  | 'artifact_or_https_url';

export type NimiImageControlType =
  | 'openpose'
  | 'depth'
  | 'scribble'
  | 'canny'
  | 'normal'
  | 'segment'
  | 'tile'
  | 'repaint';

export type NimiWorldImageProjection = 'ordinary' | 'equirectangular-360';

export type NimiMusicScoreFormat = 'abc' | 'midi';

export type NimiMediaInputRef =
  | { readonly artifactId: string; readonly httpsUrl?: never; readonly displayName?: string }
  | { readonly httpsUrl: string; readonly artifactId?: never; readonly displayName?: string };

export interface NimiMediaAudioFrameRange {
  readonly startFrame: string;
  readonly endFrame: string;
}

export interface NimiMediaInputAttributes {
  readonly controlType?: NimiImageControlType;
  readonly strength?: number;
  readonly audioRange?: NimiMediaAudioFrameRange;
  readonly transcriptText?: string;
  readonly worldProjection?: NimiWorldImageProjection;
  readonly azimuthDegrees?: number;
  readonly scoreFormat?: NimiMusicScoreFormat;
}

export interface NimiMediaInputItem {
  readonly role: NimiMediaInputRole;
  readonly ref: NimiMediaInputRef;
  readonly attributes?: NimiMediaInputAttributes;
  readonly mediaKind?: NimiMediaKind;
}

export interface NimiMediaRoleCapability {
  readonly role: NimiMediaInputRole;
  readonly mediaKind: NimiMediaKind;
  readonly minItems: number;
  readonly maxItems?: number;
  readonly maxItemBytes?: number;
  readonly acceptedMimeTypes: readonly string[];
  readonly carrierMode: NimiMediaCarrierMode;
}

export interface NimiStructuredOutputCapabilities {
  readonly jsonObjectSync: boolean;
  readonly jsonObjectStream: boolean;
  readonly strictJsonSchemaSync: boolean;
  readonly strictJsonSchemaStream: boolean;
}

export interface NimiTextReplayCarrierFormat {
  readonly kind: string;
  readonly version: number;
  readonly executionModes: readonly ('sync' | 'stream')[];
}

export interface NimiTextReplayCompatibility {
  readonly acceptedCarriers: readonly NimiTextReplayCarrierFormat[];
}

export interface NimiTextCapabilityProfile {
  readonly toolUse?: NimiToolUseCapabilityProjection;
  readonly reasoning?: NimiReasoningInputCapabilities;
  readonly structuredOutput?: NimiStructuredOutputCapabilities;
  readonly replay?: NimiTextReplayCompatibility;
  readonly supportsStreaming: boolean;
  readonly acceptedAttachmentMimes: readonly string[];
}

const IMAGE_BACKGROUNDS = ['auto', 'transparent', 'opaque'] as const;
export type NimiImageBackground = (typeof IMAGE_BACKGROUNDS)[number];

export function isNimiImageBackground(value: unknown): value is NimiImageBackground {
  return IMAGE_BACKGROUNDS.some((token) => token === value);
}

export interface NimiImageCapabilityProfile {
  readonly supportedBackgrounds: readonly NimiImageBackground[];
  readonly supportedControlTypes: readonly NimiImageControlType[];
  readonly supportedOutputFormats: readonly string[];
  readonly supportedSizes: readonly string[];
  readonly supportedAspectRatios: readonly string[];
  readonly maxN?: number;
  readonly supportsNegativePrompt: boolean;
  readonly supportsSeed: boolean;
  readonly supportsStrength: boolean;
  readonly maxTotalInputBytes?: number;
  readonly supportedScales: readonly number[];
}

export interface NimiVideoCapabilityProfile {
  readonly supportedModes: readonly string[];
  readonly supportedResolutions: readonly string[];
  readonly supportedAspectRatios: readonly string[];
  readonly supportedDurationSeconds: readonly number[];
  readonly supportsGenerateAudio: boolean;
  readonly supportsReturnLastFrame: boolean;
  readonly supportsNegativePrompt: boolean;
  readonly supportsSeed: boolean;
  readonly maxTotalInputBytes?: number;
  readonly supportedScales: readonly number[];
}

export interface NimiEmbedCapabilityProfile {
  readonly outputDimension?: number;
  readonly supportsCustomDimensions: boolean;
  readonly supportedPurposes: readonly string[];
  readonly maxBatchSize?: number;
}

export type NimiCapabilityFieldMode = 'unsupported' | 'optional' | 'required';

export type NimiVoiceReferenceKind = 'preset' | 'voice_asset' | 'provider_voice_ref';

export type NimiMusicProfileScoreConditioning = 'melody-only' | 'melody-and-harmony';

export type NimiMusicProfileTranscriptionPart =
  | 'vocal-melody'
  | 'lead-sheet'
  | 'full-arrangement'
  | 'note-events';

export type NimiMusicProfileTranscriptionFormat = 'abc' | 'midi' | 'timeline';

export interface NimiSpeechCapabilityProfile {
  readonly supportedAudioFormats: readonly string[];
  readonly supportedLanguages: readonly string[];
  readonly supportsNativeStreaming: boolean;
  readonly supportsLanguageSelection: boolean;
  readonly supportsTimestamps: boolean;
  readonly supportsDiarization: boolean;
  readonly supportsVoiceCloning: boolean;
  readonly supportedVoiceRefKinds: readonly NimiVoiceReferenceKind[];
  readonly maxReferenceBytes?: number;
  readonly maxReferenceDurationSeconds?: number;
  readonly referenceTextMode?: NimiCapabilityFieldMode;
  readonly minSemitoneShift?: number;
  readonly maxSemitoneShift?: number;
  readonly maxSourceDurationSeconds?: number;
  readonly supportsSemitoneShift: boolean;
  readonly supportsRange: boolean;
}

export interface NimiRealtimeCapabilityProfile {
  readonly supportedInputCodecs: readonly string[];
  readonly supportedOutputCodecs: readonly string[];
  readonly supportedTurnDetections: readonly string[];
  readonly supportedInteractionModes: readonly string[];
  readonly supportsAudioOutput: boolean;
  readonly supportsTextInput: boolean;
  readonly supportsOwnerContextInput: boolean;
}

export interface NimiMusicCapabilityProfile {
  readonly lyricsMode: '' | NimiCapabilityFieldMode;
  readonly maxDurationSeconds?: number;
  readonly defaultDurationSeconds?: number;
  readonly supportsSeed: boolean;
  readonly supportsInstrumental: boolean;
  readonly supportsGeneratedScore: boolean;
  readonly scoreMode: '' | NimiCapabilityFieldMode;
  readonly scoreFormats: readonly NimiMusicScoreFormat[];
  readonly scoreConditioning: readonly NimiMusicProfileScoreConditioning[];
  readonly maxScoreBytes?: number;
  readonly transcriptionParts: readonly NimiMusicProfileTranscriptionPart[];
  readonly transcriptionOutputFormats: readonly NimiMusicProfileTranscriptionFormat[];
  readonly supportsRange: boolean;
  readonly supportedOutputFormats: readonly string[];
}

export type NimiCapabilityProfileDetail =
  | {
      readonly oneofKind: 'text';
      readonly text: NimiTextCapabilityProfile;
      readonly image?: undefined;
      readonly video?: undefined;
      readonly embed?: undefined;
      readonly speech?: undefined;
      readonly realtime?: undefined;
      readonly music?: undefined;
    }
  | {
      readonly oneofKind: 'image';
      readonly image: NimiImageCapabilityProfile;
      readonly text?: undefined;
      readonly video?: undefined;
      readonly embed?: undefined;
      readonly speech?: undefined;
      readonly realtime?: undefined;
      readonly music?: undefined;
    }
  | {
      readonly oneofKind: 'video';
      readonly video: NimiVideoCapabilityProfile;
      readonly text?: undefined;
      readonly image?: undefined;
      readonly embed?: undefined;
      readonly speech?: undefined;
      readonly realtime?: undefined;
      readonly music?: undefined;
    }
  | {
      readonly oneofKind: 'embed';
      readonly embed: NimiEmbedCapabilityProfile;
      readonly text?: undefined;
      readonly image?: undefined;
      readonly video?: undefined;
      readonly speech?: undefined;
      readonly realtime?: undefined;
      readonly music?: undefined;
    }
  | {
      readonly oneofKind: 'speech';
      readonly speech: NimiSpeechCapabilityProfile;
      readonly text?: undefined;
      readonly image?: undefined;
      readonly video?: undefined;
      readonly embed?: undefined;
      readonly realtime?: undefined;
      readonly music?: undefined;
    }
  | {
      readonly oneofKind: 'realtime';
      readonly realtime: NimiRealtimeCapabilityProfile;
      readonly text?: undefined;
      readonly image?: undefined;
      readonly video?: undefined;
      readonly embed?: undefined;
      readonly speech?: undefined;
      readonly music?: undefined;
    }
  | {
      readonly oneofKind: 'music';
      readonly music: NimiMusicCapabilityProfile;
      readonly text?: undefined;
      readonly image?: undefined;
      readonly video?: undefined;
      readonly embed?: undefined;
      readonly speech?: undefined;
      readonly realtime?: undefined;
    };

export interface NimiCapabilityProfile {
  readonly contextWindowTokens?: number;
  readonly wireDialect: string;
  readonly inputRoles: readonly NimiMediaRoleCapability[];
  readonly silentIgnoreFields: readonly string[];
  readonly detail?: NimiCapabilityProfileDetail;
}

type FailureHandler = (detail: string) => never;

const RETIRED_CLOUD_TARGET_KEYS = new Set([
  'remoteModelCatalogId',
  'remote_model_catalog_id',
  'providerModelTarget',
  'provider_model_target',
  'implementation',
  'connectorGrantId',
  'connector_grant_id',
]);

function defaultInputFail(detail: string): never {
  throw createNimiError({
    code: ReasonCode.SDK_AI_INPUT_INVALID,
    reasonCode: ReasonCode.SDK_AI_INPUT_INVALID,
    message: detail,
    actionHint: 'provide_valid_capability_input',
    source: 'sdk',
    retryable: false,
  });
}

function defaultProjectionFail(detail: string): never {
  throw createNimiError({
    code: ReasonCode.SDK_AI_RUNTIME_OUTPUT_INVALID,
    reasonCode: ReasonCode.SDK_AI_RUNTIME_OUTPUT_INVALID,
    message: detail,
    actionHint: 'inspect_runtime_capability_profile',
    source: 'sdk',
    retryable: false,
  });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseOptionalPositiveSafeInteger(
  value: unknown,
  fail?: FailureHandler,
  label = 'integer',
): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value > 0) {
      return value;
    }
    if (fail) {
      return fail(`Invalid ${label}`);
    }
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    if (/^[1-9][0-9]*$/u.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
    if (fail) {
      return fail(`Invalid ${label}`);
    }
  } else if (fail) {
    return fail(`Invalid ${label}`);
  }
  return undefined;
}

function parseNonNegativeSafeInteger(value: unknown, fail: FailureHandler, label: string): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/u.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return fail(`Invalid ${label}`);
}

export function projectVerificationState(
  state: VerificationState | undefined,
): NimiVerificationState | undefined {
  switch (state) {
    case VerificationState.VERIFIED:
      return 'verified';
    case VerificationState.UNVERIFIED:
      return 'unverified';
    default:
      return undefined;
  }
}

export function parseNimiVerificationState(value: unknown): NimiVerificationState | undefined {
  if (typeof value === 'number') {
    return projectVerificationState(value as VerificationState);
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().replace(/^verification_state_/, '');
  if (normalized === 'verified' || normalized === 'unverified') {
    return normalized;
  }
  return undefined;
}

export function projectCloudModelTargetSource(
  source: CloudModelTargetSource | undefined,
): NimiCloudModelTargetSource | undefined {
  switch (source) {
    case CloudModelTargetSource.CATALOG:
      return 'catalog';
    case CloudModelTargetSource.DISCOVERED:
      return 'discovered';
    case CloudModelTargetSource.DIRECT:
      return 'direct';
    default:
      return undefined;
  }
}

export function parseNimiCloudModelTargetSource(value: unknown): NimiCloudModelTargetSource | undefined {
  if (typeof value === 'number') {
    return projectCloudModelTargetSource(value as CloudModelTargetSource);
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().replace(/^cloud_model_target_source_/, '');
  if (normalized === 'catalog' || normalized === 'discovered' || normalized === 'direct') {
    return normalized;
  }
  return undefined;
}

export function toRuntimeCloudModelTargetSource(source: NimiCloudModelTargetSource): CloudModelTargetSource {
  switch (source) {
    case 'catalog':
      return CloudModelTargetSource.CATALOG;
    case 'discovered':
      return CloudModelTargetSource.DISCOVERED;
    case 'direct':
      return CloudModelTargetSource.DIRECT;
  }
}

export function toRuntimeConnectorModelListMode(
  mode: NimiConnectorModelListMode | undefined,
): ConnectorModelListMode {
  if (mode === 'live') {
    return ConnectorModelListMode.LIVE;
  }
  return ConnectorModelListMode.SNAPSHOT;
}

export function projectCloudModelTarget(
  target: CloudModelTarget | undefined,
  fail: FailureHandler = defaultProjectionFail,
): NimiCloudModelTarget | undefined {
  if (!target) {
    return undefined;
  }
  const provider = normalizeText(target.provider);
  const modelId = normalizeText(target.modelId);
  const targetSource = projectCloudModelTargetSource(target.targetSource);
  if (!provider || !modelId || !targetSource) {
    return fail('Invalid Runtime CloudModelTarget projection');
  }
  const providerBindingId = normalizeText(target.providerBindingId);
  return Object.freeze({
    provider,
    modelId,
    wireDialect: normalizeText(target.wireDialect),
    targetSource,
    ...(providerBindingId ? { providerBindingId } : {}),
  });
}

function isCanonicalNonEmptyIdentifier(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.trim() === value
    && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}

function isCanonicalOptionalText(value: unknown): value is string {
  return typeof value === 'string'
    && value.trim() === value
    && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}

export function projectPlainCloudModelTarget(
  value: unknown,
  fail: FailureHandler = defaultProjectionFail,
): NimiCloudModelTarget {
  const record = asRecord(value);
  if (!record) {
    return fail('CloudModelTarget must be an object');
  }
  const allowedKeys = new Set(['provider', 'modelId', 'wireDialect', 'targetSource', 'providerBindingId']);
  for (const key of Object.keys(record)) {
    if (RETIRED_CLOUD_TARGET_KEYS.has(key) || !allowedKeys.has(key)) {
      return fail(`CloudModelTarget contains unsupported field "${key}"`);
    }
  }
  if (!isCanonicalNonEmptyIdentifier(record.provider)) {
    return fail('CloudModelTarget provider is required');
  }
  if (!isCanonicalNonEmptyIdentifier(record.modelId)) {
    return fail('CloudModelTarget modelId is required');
  }
  const targetSource = parseNimiCloudModelTargetSource(record.targetSource);
  if (!targetSource) {
    return fail('CloudModelTarget requires a valid targetSource');
  }
  if (record.wireDialect !== undefined && !isCanonicalOptionalText(record.wireDialect)) {
    return fail('CloudModelTarget wireDialect must be a canonical string');
  }
  if (record.providerBindingId !== undefined && !isCanonicalOptionalText(record.providerBindingId)) {
    return fail('CloudModelTarget providerBindingId must be a canonical string');
  }
  const providerBindingId = typeof record.providerBindingId === 'string' ? record.providerBindingId : '';
  return Object.freeze({
    provider: record.provider,
    modelId: record.modelId,
    wireDialect: typeof record.wireDialect === 'string' ? record.wireDialect : '',
    targetSource,
    ...(providerBindingId ? { providerBindingId } : {}),
  });
}

export function toRuntimeCloudModelTarget(
  target: NimiCloudModelTargetInput,
  fail: FailureHandler = defaultInputFail,
): CloudModelTarget {
  const normalized = projectPlainCloudModelTarget(target, fail);
  return {
    provider: normalized.provider,
    modelId: normalized.modelId,
    wireDialect: normalized.wireDialect,
    targetSource: toRuntimeCloudModelTargetSource(normalized.targetSource),
    providerBindingId: normalized.providerBindingId ?? '',
  };
}

export function projectMediaInputRole(role: MediaInputRole | undefined): NimiMediaInputRole | undefined {
  switch (role) {
    case MediaInputRole.SOURCE: return 'source';
    case MediaInputRole.REFERENCE: return 'reference';
    case MediaInputRole.MASK: return 'mask';
    case MediaInputRole.MARKUP: return 'markup';
    case MediaInputRole.CONTROL: return 'control';
    case MediaInputRole.IDENTITY: return 'identity';
    case MediaInputRole.PERFORMANCE: return 'performance';
    case MediaInputRole.FIRST_FRAME: return 'first_frame';
    case MediaInputRole.LAST_FRAME: return 'last_frame';
    case MediaInputRole.SCORE: return 'score';
    default: return undefined;
  }
}

export function parseNimiMediaInputRole(value: unknown): NimiMediaInputRole | undefined {
  if (typeof value === 'number') {
    return projectMediaInputRole(value as MediaInputRole);
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().replace(/^media_input_role_/, '').replaceAll('-', '_');
  switch (normalized) {
    case 'source':
    case 'reference':
    case 'mask':
    case 'markup':
    case 'control':
    case 'identity':
    case 'performance':
    case 'first_frame':
    case 'last_frame':
    case 'score':
      return normalized;
    default:
      return undefined;
  }
}

export function toRuntimeMediaInputRole(role: NimiMediaInputRole): MediaInputRole {
  switch (role) {
    case 'source': return MediaInputRole.SOURCE;
    case 'reference': return MediaInputRole.REFERENCE;
    case 'mask': return MediaInputRole.MASK;
    case 'markup': return MediaInputRole.MARKUP;
    case 'control': return MediaInputRole.CONTROL;
    case 'identity': return MediaInputRole.IDENTITY;
    case 'performance': return MediaInputRole.PERFORMANCE;
    case 'first_frame': return MediaInputRole.FIRST_FRAME;
    case 'last_frame': return MediaInputRole.LAST_FRAME;
    case 'score': return MediaInputRole.SCORE;
  }
}

export function projectMediaKind(kind: MediaKind | undefined): NimiMediaKind | undefined {
  switch (kind) {
    case MediaKind.IMAGE: return 'image';
    case MediaKind.VIDEO: return 'video';
    case MediaKind.AUDIO: return 'audio';
    case MediaKind.DOCUMENT: return 'document';
    case MediaKind.SCORE: return 'score';
    default: return undefined;
  }
}

export function parseNimiMediaKind(value: unknown): NimiMediaKind | undefined {
  if (typeof value === 'number') {
    return projectMediaKind(value as MediaKind);
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().replace(/^media_kind_/, '');
  switch (normalized) {
    case 'image':
    case 'video':
    case 'audio':
    case 'document':
    case 'score':
      return normalized;
    default:
      return undefined;
  }
}

export function toRuntimeMediaKind(kind: NimiMediaKind | undefined): MediaKind {
  switch (kind) {
    case 'image': return MediaKind.IMAGE;
    case 'video': return MediaKind.VIDEO;
    case 'audio': return MediaKind.AUDIO;
    case 'document': return MediaKind.DOCUMENT;
    case 'score': return MediaKind.SCORE;
    default: return MediaKind.UNSPECIFIED;
  }
}

export function projectMediaCarrierMode(mode: MediaCarrierMode | undefined): NimiMediaCarrierMode | undefined {
  switch (mode) {
    case MediaCarrierMode.ARTIFACT_ONLY: return 'artifact_only';
    case MediaCarrierMode.HTTPS_URL_ONLY: return 'https_url_only';
    case MediaCarrierMode.ARTIFACT_OR_HTTPS_URL: return 'artifact_or_https_url';
    default: return undefined;
  }
}

export function parseNimiMediaCarrierMode(value: unknown): NimiMediaCarrierMode | undefined {
  if (typeof value === 'number') {
    return projectMediaCarrierMode(value as MediaCarrierMode);
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().replace(/^media_carrier_mode_/, '').replaceAll('-', '_');
  switch (normalized) {
    case 'artifact_only':
    case 'https_url_only':
    case 'artifact_or_https_url':
      return normalized;
    default:
      return undefined;
  }
}

export function projectImageControlType(type: ImageControlType | undefined): NimiImageControlType | undefined {
  switch (type) {
    case ImageControlType.OPENPOSE: return 'openpose';
    case ImageControlType.DEPTH: return 'depth';
    case ImageControlType.SCRIBBLE: return 'scribble';
    case ImageControlType.CANNY: return 'canny';
    case ImageControlType.NORMAL: return 'normal';
    case ImageControlType.SEGMENT: return 'segment';
    case ImageControlType.TILE: return 'tile';
    case ImageControlType.REPAINT: return 'repaint';
    default: return undefined;
  }
}

export function parseNimiImageControlType(value: unknown): NimiImageControlType | undefined {
  if (typeof value === 'number') {
    return projectImageControlType(value as ImageControlType);
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().replace(/^image_control_type_/, '').replaceAll('-', '_');
  switch (normalized) {
    case 'openpose':
    case 'depth':
    case 'scribble':
    case 'canny':
    case 'normal':
    case 'segment':
    case 'tile':
    case 'repaint':
      return normalized;
    default:
      return undefined;
  }
}

export function toRuntimeImageControlType(type: NimiImageControlType | undefined): ImageControlType {
  switch (type) {
    case 'openpose': return ImageControlType.OPENPOSE;
    case 'depth': return ImageControlType.DEPTH;
    case 'scribble': return ImageControlType.SCRIBBLE;
    case 'canny': return ImageControlType.CANNY;
    case 'normal': return ImageControlType.NORMAL;
    case 'segment': return ImageControlType.SEGMENT;
    case 'tile': return ImageControlType.TILE;
    case 'repaint': return ImageControlType.REPAINT;
    default: return ImageControlType.UNSPECIFIED;
  }
}

function projectWorldImageProjection(
  projection: WorldImageProjection | undefined,
): NimiWorldImageProjection | undefined {
  switch (projection) {
    case WorldImageProjection.ORDINARY: return 'ordinary';
    case WorldImageProjection.EQUIRECTANGULAR_360: return 'equirectangular-360';
    default: return undefined;
  }
}

function toRuntimeWorldImageProjection(
  projection: NimiWorldImageProjection | undefined,
): WorldImageProjection {
  switch (projection) {
    case 'ordinary': return WorldImageProjection.ORDINARY;
    case 'equirectangular-360': return WorldImageProjection.EQUIRECTANGULAR_360;
    default: return WorldImageProjection.UNSPECIFIED;
  }
}

function projectMusicScoreFormat(format: MusicScoreFormat | undefined): NimiMusicScoreFormat | undefined {
  switch (format) {
    case MusicScoreFormat.ABC: return 'abc';
    case MusicScoreFormat.MIDI: return 'midi';
    default: return undefined;
  }
}

function toRuntimeMusicScoreFormat(format: NimiMusicScoreFormat | undefined): MusicScoreFormat {
  switch (format) {
    case 'abc': return MusicScoreFormat.ABC;
    case 'midi': return MusicScoreFormat.MIDI;
    default: return MusicScoreFormat.UNSPECIFIED;
  }
}

function assertHttpsMediaUrl(url: string, fail: FailureHandler): string {
  const trimmed = url.trim();
  if (!trimmed || trimmed !== url) {
    return fail('MediaInputRef httpsUrl must be a trimmed https:// URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return fail('MediaInputRef httpsUrl is not a valid URL');
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    return fail('MediaInputRef httpsUrl must use https:// without embedded credentials');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost'
    || hostname === '0.0.0.0'
    || hostname === '::1'
    || hostname === '[::1]'
    || hostname.startsWith('127.')
    || hostname.startsWith('10.')
    || hostname.startsWith('192.168.')
    || /^172\.(1[6-9]|2\d|3[0-1])\./u.test(hostname)
  ) {
    return fail('MediaInputRef httpsUrl must not target loopback or private network hosts');
  }
  return trimmed;
}

export function validateMediaInputItem(
  value: unknown,
  options: {
    readonly defaultMediaKind?: NimiMediaKind;
    readonly fail?: FailureHandler;
  } = {},
): NimiMediaInputItem {
  const fail = options.fail ?? defaultInputFail;
  const record = asRecord(value);
  if (!record) {
    return fail('MediaInputItem must be an object');
  }
  const allowedItemKeys = new Set(['role', 'ref', 'attributes', 'mediaKind']);
  for (const key of Object.keys(record)) {
    if (!allowedItemKeys.has(key)) {
      return fail(`MediaInputItem contains unsupported field "${key}"`);
    }
  }
  const role = parseNimiMediaInputRole(record.role);
  if (!role) {
    return fail('MediaInputItem role is required and must be a canonical MediaInputRole');
  }
  const refRecord = asRecord(record.ref);
  if (!refRecord) {
    return fail('MediaInputItem ref is required');
  }
  const allowedRefKeys = new Set(['artifactId', 'httpsUrl', 'displayName']);
  for (const key of Object.keys(refRecord)) {
    if (!allowedRefKeys.has(key)) {
      return fail(`MediaInputRef contains unsupported field "${key}"`);
    }
  }
  const hasArtifactId = refRecord.artifactId !== undefined;
  const hasHttpsUrl = refRecord.httpsUrl !== undefined;
  if (hasArtifactId === hasHttpsUrl) {
    return fail('MediaInputRef must specify exactly one of artifactId or httpsUrl');
  }
  if (refRecord.displayName !== undefined && typeof refRecord.displayName !== 'string') {
    return fail('MediaInputRef displayName must be a string');
  }
  const displayName = normalizeText(refRecord.displayName);
  let ref: NimiMediaInputRef;
  if (hasArtifactId) {
    if (
      typeof refRecord.artifactId !== 'string'
      || !refRecord.artifactId
      || refRecord.artifactId.trim() !== refRecord.artifactId
      || refRecord.artifactId.length > 128
      || /[\u0000-\u001f\u007f]/u.test(refRecord.artifactId)
    ) {
      return fail('MediaInputRef artifactId must be a canonical non-empty identifier');
    }
    const artifactId = refRecord.artifactId;
    ref = Object.freeze({ artifactId, ...(displayName ? { displayName } : {}) });
  } else {
    if (typeof refRecord.httpsUrl !== 'string') {
      return fail('MediaInputRef httpsUrl must be a string');
    }
    const httpsUrl = assertHttpsMediaUrl(refRecord.httpsUrl, fail);
    ref = Object.freeze({ httpsUrl, ...(displayName ? { displayName } : {}) });
  }

  let mediaKind: NimiMediaKind | undefined;
  if (record.mediaKind !== undefined) {
    mediaKind = parseNimiMediaKind(record.mediaKind);
    if (!mediaKind) {
      return fail('MediaInputItem mediaKind is invalid');
    }
  } else if (hasHttpsUrl) {
    return fail('MediaInputItem mediaKind is required when ref uses httpsUrl');
  } else if (options.defaultMediaKind) {
    mediaKind = options.defaultMediaKind;
  }

  let attributes: NimiMediaInputAttributes | undefined;
  if (record.attributes !== undefined) {
    const attrRecord = asRecord(record.attributes);
    if (!attrRecord) {
      return fail('MediaInputItem attributes must be an object');
    }
    const allowedAttrKeys = new Set([
      'controlType',
      'strength',
      'audioRange',
      'transcriptText',
      'worldProjection',
      'azimuthDegrees',
      'scoreFormat',
    ]);
    for (const key of Object.keys(attrRecord)) {
      if (!allowedAttrKeys.has(key)) {
        return fail(`MediaInputAttributes contains unsupported field "${key}"`);
      }
    }
    let controlType: NimiImageControlType | undefined;
    if (attrRecord.controlType !== undefined) {
      controlType = parseNimiImageControlType(attrRecord.controlType);
      if (!controlType) {
        return fail('MediaInputAttributes controlType is invalid');
      }
    }
    let strength: number | undefined;
    if (attrRecord.strength !== undefined) {
      if (typeof attrRecord.strength !== 'number' || !Number.isFinite(attrRecord.strength) || attrRecord.strength < 0) {
        return fail('MediaInputAttributes strength must be a non-negative finite number');
      }
      strength = attrRecord.strength;
    }
    let audioRange: NimiMediaAudioFrameRange | undefined;
    if (attrRecord.audioRange !== undefined) {
      const range = asRecord(attrRecord.audioRange);
      if (!range) {
        return fail('MediaInputAttributes audioRange must be an object');
      }
      assertAllowedPlainKeys(range, AUDIO_RANGE_KEYS, 'MediaInputAttributes audioRange', fail);
      const startFrame = typeof range.startFrame === 'number' && Number.isSafeInteger(range.startFrame) && range.startFrame >= 0
        ? String(range.startFrame)
        : normalizeText(range.startFrame);
      const endFrame = typeof range.endFrame === 'number' && Number.isSafeInteger(range.endFrame) && range.endFrame >= 1
        ? String(range.endFrame)
        : normalizeText(range.endFrame);
      if (!/^(0|[1-9][0-9]*)$/u.test(startFrame) || !/^[1-9][0-9]*$/u.test(endFrame) || BigInt(endFrame) <= BigInt(startFrame)) {
        return fail('MediaInputAttributes audioRange must specify a non-empty ascending frame range');
      }
      audioRange = Object.freeze({ startFrame, endFrame });
    }
    let transcriptText: string | undefined;
    if (attrRecord.transcriptText !== undefined) {
      if (typeof attrRecord.transcriptText !== 'string') {
        return fail('MediaInputAttributes transcriptText must be a string');
      }
      transcriptText = attrRecord.transcriptText;
    }
    let worldProjection: NimiWorldImageProjection | undefined;
    if (attrRecord.worldProjection !== undefined) {
      if (attrRecord.worldProjection !== 'ordinary' && attrRecord.worldProjection !== 'equirectangular-360') {
        return fail('MediaInputAttributes worldProjection is invalid');
      }
      worldProjection = attrRecord.worldProjection;
    }
    let azimuthDegrees: number | undefined;
    if (attrRecord.azimuthDegrees !== undefined) {
      if (typeof attrRecord.azimuthDegrees !== 'number' || !Number.isSafeInteger(attrRecord.azimuthDegrees)) {
        return fail('MediaInputAttributes azimuthDegrees must be a safe integer');
      }
      azimuthDegrees = attrRecord.azimuthDegrees;
    }
    let scoreFormat: NimiMusicScoreFormat | undefined;
    if (attrRecord.scoreFormat !== undefined) {
      if (attrRecord.scoreFormat !== 'abc' && attrRecord.scoreFormat !== 'midi') {
        return fail('MediaInputAttributes scoreFormat is invalid');
      }
      scoreFormat = attrRecord.scoreFormat;
    }
    if (
      controlType !== undefined
      || strength !== undefined
      || audioRange !== undefined
      || transcriptText !== undefined
      || worldProjection !== undefined
      || azimuthDegrees !== undefined
      || scoreFormat !== undefined
    ) {
      attributes = Object.freeze({
        ...(controlType !== undefined ? { controlType } : {}),
        ...(strength !== undefined ? { strength } : {}),
        ...(audioRange !== undefined ? { audioRange } : {}),
        ...(transcriptText !== undefined ? { transcriptText } : {}),
        ...(worldProjection !== undefined ? { worldProjection } : {}),
        ...(azimuthDegrees !== undefined ? { azimuthDegrees } : {}),
        ...(scoreFormat !== undefined ? { scoreFormat } : {}),
      });
    }
  }

  return Object.freeze({
    role,
    ref,
    ...(attributes ? { attributes } : {}),
    ...(mediaKind ? { mediaKind } : {}),
  });
}

export function toRuntimeMediaInputItem(
  item: NimiMediaInputItem,
  options: {
    readonly defaultMediaKind?: NimiMediaKind;
    readonly fail?: FailureHandler;
  } = {},
): MediaInputItem {
  const validated = validateMediaInputItem(item, options);
  const ref: MediaInputRef = 'artifactId' in validated.ref && validated.ref.artifactId !== undefined
    ? {
        source: { oneofKind: 'artifactId', artifactId: validated.ref.artifactId },
        displayName: validated.ref.displayName ?? '',
      }
    : {
        source: { oneofKind: 'httpsUrl', httpsUrl: validated.ref.httpsUrl! },
        displayName: validated.ref.displayName ?? '',
      };
  const attributes: MediaInputAttributes | undefined = validated.attributes
    ? {
        controlType: toRuntimeImageControlType(validated.attributes.controlType),
        ...(validated.attributes.strength !== undefined ? { strength: validated.attributes.strength } : {}),
        ...(validated.attributes.audioRange ? { audioRange: { ...validated.attributes.audioRange } } : {}),
        transcriptText: validated.attributes.transcriptText ?? '',
        worldProjection: toRuntimeWorldImageProjection(validated.attributes.worldProjection),
        ...(validated.attributes.azimuthDegrees !== undefined ? { azimuthDegrees: validated.attributes.azimuthDegrees } : {}),
        scoreFormat: toRuntimeMusicScoreFormat(validated.attributes.scoreFormat),
      }
    : undefined;
  return {
    role: toRuntimeMediaInputRole(validated.role),
    ref,
    ...(attributes ? { attributes } : {}),
    mediaKind: toRuntimeMediaKind(validated.mediaKind),
  };
}

export function fromRuntimeMediaInputItem(
  item: MediaInputItem,
  fail: FailureHandler = defaultProjectionFail,
): NimiMediaInputItem {
  const role = projectMediaInputRole(item.role);
  if (!role || !item.ref) {
    return fail('Invalid Runtime MediaInputItem');
  }
  const displayName = normalizeText(item.ref.displayName);
  let ref: NimiMediaInputRef;
  if (item.ref.source.oneofKind === 'artifactId') {
    const artifactId = normalizeText(item.ref.source.artifactId);
    if (!artifactId) {
      return fail('Runtime MediaInputItem artifactId is empty');
    }
    ref = Object.freeze({ artifactId, ...(displayName ? { displayName } : {}) });
  } else if (item.ref.source.oneofKind === 'httpsUrl') {
    const httpsUrl = normalizeText(item.ref.source.httpsUrl);
    if (!httpsUrl) {
      return fail('Runtime MediaInputItem httpsUrl is empty');
    }
    ref = Object.freeze({ httpsUrl, ...(displayName ? { displayName } : {}) });
  } else {
    return fail('Runtime MediaInputItem ref source is missing');
  }
  const mediaKind = projectMediaKind(item.mediaKind);
  const rawAttr = item.attributes;
  const controlType = projectImageControlType(rawAttr?.controlType);
  const worldProjection = projectWorldImageProjection(rawAttr?.worldProjection);
  const scoreFormat = projectMusicScoreFormat(rawAttr?.scoreFormat);
  const transcriptText = rawAttr?.transcriptText ? rawAttr.transcriptText : undefined;
  const audioRange = rawAttr?.audioRange
    ? Object.freeze({
        startFrame: String(rawAttr.audioRange.startFrame),
        endFrame: String(rawAttr.audioRange.endFrame),
      })
    : undefined;
  const attributes: NimiMediaInputAttributes | undefined = (
    controlType !== undefined
    || rawAttr?.strength !== undefined
    || audioRange !== undefined
    || transcriptText !== undefined
    || worldProjection !== undefined
    || rawAttr?.azimuthDegrees !== undefined
    || scoreFormat !== undefined
  )
    ? Object.freeze({
        ...(controlType !== undefined ? { controlType } : {}),
        ...(rawAttr?.strength !== undefined ? { strength: rawAttr.strength } : {}),
        ...(audioRange !== undefined ? { audioRange } : {}),
        ...(transcriptText !== undefined ? { transcriptText } : {}),
        ...(worldProjection !== undefined ? { worldProjection } : {}),
        ...(rawAttr?.azimuthDegrees !== undefined ? { azimuthDegrees: rawAttr.azimuthDegrees } : {}),
        ...(scoreFormat !== undefined ? { scoreFormat } : {}),
      })
    : undefined;
  return Object.freeze({
    role,
    ref,
    ...(attributes ? { attributes } : {}),
    ...(mediaKind ? { mediaKind } : {}),
  });
}

export function projectStructuredOutputCapabilities(
  value: unknown,
  fail: FailureHandler = defaultProjectionFail,
): NimiStructuredOutputCapabilities {
  const record = asRecord(value);
  if (!record) {
    return fail('StructuredOutput capabilities must be an object');
  }
  const keys = ['jsonObjectSync', 'jsonObjectStream', 'strictJsonSchemaSync', 'strictJsonSchemaStream'];
  if (
    Object.keys(record).length !== keys.length
    || keys.some((key) => typeof record[key] !== 'boolean')
  ) {
    return fail('Invalid StructuredOutput capabilities');
  }
  return Object.freeze({
    jsonObjectSync: record.jsonObjectSync as boolean,
    jsonObjectStream: record.jsonObjectStream as boolean,
    strictJsonSchemaSync: record.strictJsonSchemaSync as boolean,
    strictJsonSchemaStream: record.strictJsonSchemaStream as boolean,
  });
}

function projectProtoToolUse(
  value: ToolUseCapabilityProjection,
  fail: FailureHandler,
): NimiToolUseCapabilityProjection {
  const supportedToolSpecKinds: NimiToolSpecKind[] = value.supportedToolSpecKinds.map((kind) => {
    if (kind === ToolSpecKind.FUNCTION) return 'function';
    if (kind === ToolSpecKind.PROVIDER) return 'provider';
    return fail('Invalid ToolSpecKind in CapabilityProfile');
  });
  const supportedToolChoiceModes: NimiToolChoiceMode[] = value.supportedToolChoiceModes.map((mode) => {
    if (mode === ToolChoiceMode.AUTO) return 'auto';
    if (mode === ToolChoiceMode.NONE) return 'none';
    if (mode === ToolChoiceMode.REQUIRED) return 'required';
    if (mode === ToolChoiceMode.TOOL) return 'tool';
    return fail('Invalid ToolChoiceMode in CapabilityProfile');
  });
  return Object.freeze({
    supportedToolSpecKinds: Object.freeze(supportedToolSpecKinds),
    supportedToolChoiceModes: Object.freeze(supportedToolChoiceModes),
    supportsSingleCall: Boolean(value.supportsSingleCall),
    supportsMultipleCalls: Boolean(value.supportsMultipleCalls),
    supportsParallelCalls: Boolean(value.supportsParallelCalls),
    supportsSync: Boolean(value.supportsSync),
    supportsStream: Boolean(value.supportsStream),
    supportsToolOnlyResponse: Boolean(value.supportsToolOnlyResponse),
    supportsToolResultRoundTrip: Boolean(value.supportsToolResultRoundTrip),
    supportsMixedTextAndToolCalls: Boolean(value.supportsMixedTextAndToolCalls),
  });
}

const AUDIO_RANGE_KEYS = new Set(['startFrame', 'endFrame']);

const TOOL_USE_CAPABILITY_KEYS = new Set([
  'supportedToolSpecKinds',
  'supportedToolChoiceModes',
  'supportsSingleCall',
  'supportsMultipleCalls',
  'supportsParallelCalls',
  'supportsSync',
  'supportsStream',
  'supportsToolOnlyResponse',
  'supportsToolResultRoundTrip',
  'supportsMixedTextAndToolCalls',
]);

function projectPlainToolUse(
  value: unknown,
  fail: FailureHandler,
): NimiToolUseCapabilityProjection {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid ToolUseCapabilityProjection');
  }
  assertAllowedPlainKeys(record, TOOL_USE_CAPABILITY_KEYS, 'ToolUseCapabilityProjection', fail);
  if (!Array.isArray(record.supportedToolSpecKinds) || !Array.isArray(record.supportedToolChoiceModes)) {
    return fail('Invalid ToolUseCapabilityProjection arrays');
  }
  const supportedToolSpecKinds: NimiToolSpecKind[] = record.supportedToolSpecKinds.map((kind) => {
    if (kind === 'function' || kind === 'provider') return kind;
    return fail('Invalid ToolSpecKind');
  });
  const supportedToolChoiceModes: NimiToolChoiceMode[] = record.supportedToolChoiceModes.map((mode) => {
    if (mode === 'auto' || mode === 'none' || mode === 'required' || mode === 'tool') return mode;
    return fail('Invalid ToolChoiceMode');
  });
  const boolFields = [
    'supportsSingleCall',
    'supportsMultipleCalls',
    'supportsParallelCalls',
    'supportsSync',
    'supportsStream',
    'supportsToolOnlyResponse',
    'supportsToolResultRoundTrip',
    'supportsMixedTextAndToolCalls',
  ] as const;
  for (const field of boolFields) {
    if (typeof record[field] !== 'boolean') {
      return fail(`Invalid ToolUseCapabilityProjection ${field}`);
    }
  }
  return Object.freeze({
    supportedToolSpecKinds: Object.freeze(supportedToolSpecKinds),
    supportedToolChoiceModes: Object.freeze(supportedToolChoiceModes),
    supportsSingleCall: record.supportsSingleCall as boolean,
    supportsMultipleCalls: record.supportsMultipleCalls as boolean,
    supportsParallelCalls: record.supportsParallelCalls as boolean,
    supportsSync: record.supportsSync as boolean,
    supportsStream: record.supportsStream as boolean,
    supportsToolOnlyResponse: record.supportsToolOnlyResponse as boolean,
    supportsToolResultRoundTrip: record.supportsToolResultRoundTrip as boolean,
    supportsMixedTextAndToolCalls: record.supportsMixedTextAndToolCalls as boolean,
  });
}

function projectProtoReasoning(
  value: ReasoningInputCapabilities,
  fail: FailureHandler,
): NimiReasoningInputCapabilities {
  return projectReasoningInputCapabilities(
    {
      followsModelDefault: value.followsModelDefault,
      supportsDisabled: value.supportsDisabled,
      supportsRequired: value.supportsRequired,
      supportsAdaptive: value.supportsAdaptive,
      efforts: [...value.efforts],
      supportsBudget: value.supportsBudget,
      presentations: [...value.presentations],
    },
    fail,
  );
}

function projectProtoTextReplay(
  replay: TextReplayCompatibility,
  fail: FailureHandler,
): NimiTextReplayCompatibility {
  const acceptedCarriers = replay.acceptedCarriers.map((carrier) => {
    const kind = normalizeText(carrier.kind);
    if (!kind || !Number.isSafeInteger(carrier.version) || carrier.version < 1) {
      return fail('Invalid TextReplayCarrierFormat');
    }
    const modes: ('sync' | 'stream')[] = carrier.executionModes.map((mode) => {
      if (mode === TextReplayExecutionMode.SYNC) return 'sync';
      if (mode === TextReplayExecutionMode.STREAM) return 'stream';
      return fail('Invalid TextReplayExecutionMode');
    });
    return Object.freeze({
      kind,
      version: carrier.version,
      executionModes: Object.freeze(modes),
    });
  });
  return Object.freeze({ acceptedCarriers: Object.freeze(acceptedCarriers) });
}

const TEXT_REPLAY_COMPATIBILITY_KEYS = new Set(['acceptedCarriers']);
const TEXT_REPLAY_CARRIER_KEYS = new Set(['kind', 'version', 'executionModes']);

function projectPlainTextReplay(
  value: unknown,
  fail: FailureHandler,
): NimiTextReplayCompatibility {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.acceptedCarriers)) {
    return fail('Invalid TextReplayCompatibility');
  }
  assertAllowedPlainKeys(record, TEXT_REPLAY_COMPATIBILITY_KEYS, 'TextReplayCompatibility', fail);
  const acceptedCarriers = record.acceptedCarriers.map((entry) => {
    const item = asRecord(entry);
    if (!item) {
      return fail('Invalid TextReplayCarrierFormat');
    }
    assertAllowedPlainKeys(item, TEXT_REPLAY_CARRIER_KEYS, 'TextReplayCarrierFormat', fail);
    const kind = normalizeText(item.kind);
    if (
      !kind
      || typeof item.version !== 'number'
      || !Number.isSafeInteger(item.version)
      || item.version < 1
      || !Array.isArray(item.executionModes)
      || item.executionModes.some((mode) => mode !== 'sync' && mode !== 'stream')
    ) {
      return fail('Invalid TextReplayCarrierFormat');
    }
    return Object.freeze({
      kind,
      version: item.version,
      executionModes: Object.freeze([...(item.executionModes as ('sync' | 'stream')[])]),
    });
  });
  return Object.freeze({ acceptedCarriers: Object.freeze(acceptedCarriers) });
}

function projectProtoMediaRoleCapability(
  entry: MediaRoleCapability,
  fail: FailureHandler,
): NimiMediaRoleCapability {
  const role = projectMediaInputRole(entry.role);
  const mediaKind = projectMediaKind(entry.mediaKind);
  const carrierMode = projectMediaCarrierMode(entry.carrierMode);
  if (!role || !mediaKind || !carrierMode) {
    return fail('Invalid MediaRoleCapability');
  }
  const maxItemBytes = parseOptionalPositiveSafeInteger(entry.maxItemBytes, fail, 'maxItemBytes');
  return Object.freeze({
    role,
    mediaKind,
    minItems: parseNonNegativeSafeInteger(entry.minItems, fail, 'minItems'),
    ...(entry.maxItems !== undefined ? { maxItems: parseNonNegativeSafeInteger(entry.maxItems, fail, 'maxItems') } : {}),
    ...(maxItemBytes !== undefined ? { maxItemBytes } : {}),
    acceptedMimeTypes: Object.freeze(entry.acceptedMimeTypes.map(normalizeText).filter(Boolean)),
    carrierMode,
  });
}

const MEDIA_ROLE_CAPABILITY_KEYS = new Set([
  'role',
  'mediaKind',
  'minItems',
  'maxItems',
  'maxItemBytes',
  'acceptedMimeTypes',
  'carrierMode',
]);

function projectPlainMediaRoleCapability(
  value: unknown,
  fail: FailureHandler,
): NimiMediaRoleCapability {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid MediaRoleCapability');
  }
  assertAllowedPlainKeys(record, MEDIA_ROLE_CAPABILITY_KEYS, 'MediaRoleCapability', fail);
  const role = parseNimiMediaInputRole(record.role);
  const mediaKind = parseNimiMediaKind(record.mediaKind);
  const carrierMode = parseNimiMediaCarrierMode(record.carrierMode);
  if (!role || !mediaKind || !carrierMode) {
    return fail('Invalid MediaRoleCapability');
  }
  if (!Array.isArray(record.acceptedMimeTypes) || record.acceptedMimeTypes.some((item) => typeof item !== 'string')) {
    return fail('Invalid MediaRoleCapability acceptedMimeTypes');
  }
  const maxItemBytes = parseOptionalPositiveSafeInteger(record.maxItemBytes, fail, 'maxItemBytes');
  return Object.freeze({
    role,
    mediaKind,
    minItems: parseNonNegativeSafeInteger(record.minItems, fail, 'minItems'),
    ...(record.maxItems !== undefined ? { maxItems: parseNonNegativeSafeInteger(record.maxItems, fail, 'maxItems') } : {}),
    ...(maxItemBytes !== undefined ? { maxItemBytes } : {}),
    acceptedMimeTypes: Object.freeze(record.acceptedMimeTypes.map(normalizeText).filter(Boolean)),
    carrierMode,
  });
}

function projectProtoTextCapabilityProfile(
  profile: TextCapabilityProfile,
  fail: FailureHandler,
): NimiTextCapabilityProfile {
  return Object.freeze({
    ...(profile.toolUse ? { toolUse: projectProtoToolUse(profile.toolUse, fail) } : {}),
    ...(profile.reasoning ? { reasoning: projectProtoReasoning(profile.reasoning, fail) } : {}),
    ...(profile.structuredOutput
      ? { structuredOutput: projectStructuredOutputCapabilities(profile.structuredOutput as StructuredOutputCapabilityProjection, fail) }
      : {}),
    ...(profile.replay ? { replay: projectProtoTextReplay(profile.replay, fail) } : {}),
    supportsStreaming: Boolean(profile.supportsStreaming),
    acceptedAttachmentMimes: Object.freeze(profile.acceptedAttachmentMimes.map(normalizeText).filter(Boolean)),
  });
}

const TEXT_CAPABILITY_PROFILE_KEYS = new Set([
  'toolUse',
  'reasoning',
  'structuredOutput',
  'replay',
  'supportsStreaming',
  'acceptedAttachmentMimes',
]);

function projectPlainTextCapabilityProfile(
  value: unknown,
  fail: FailureHandler,
): NimiTextCapabilityProfile {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid TextCapabilityProfile');
  }
  assertAllowedPlainKeys(record, TEXT_CAPABILITY_PROFILE_KEYS, 'TextCapabilityProfile', fail);
  if (typeof record.supportsStreaming !== 'boolean') {
    return fail('Invalid TextCapabilityProfile supportsStreaming');
  }
  if (!Array.isArray(record.acceptedAttachmentMimes) || record.acceptedAttachmentMimes.some((item) => typeof item !== 'string')) {
    return fail('Invalid TextCapabilityProfile acceptedAttachmentMimes');
  }
  return Object.freeze({
    ...(record.toolUse !== undefined ? { toolUse: projectPlainToolUse(record.toolUse, fail) } : {}),
    ...(record.reasoning !== undefined ? { reasoning: projectReasoningInputCapabilities(record.reasoning, fail) } : {}),
    ...(record.structuredOutput !== undefined ? { structuredOutput: projectStructuredOutputCapabilities(record.structuredOutput, fail) } : {}),
    ...(record.replay !== undefined ? { replay: projectPlainTextReplay(record.replay, fail) } : {}),
    supportsStreaming: record.supportsStreaming,
    acceptedAttachmentMimes: Object.freeze(record.acceptedAttachmentMimes.map(normalizeText).filter(Boolean)),
  });
}

function projectImageBackgrounds(raw: unknown, fail: FailureHandler): readonly NimiImageBackground[] {
  if (raw === undefined) return Object.freeze([]);
  if (!Array.isArray(raw) || !raw.every(isNimiImageBackground)) {
    return fail('Invalid ImageCapabilityProfile supportedBackgrounds');
  }
  return Object.freeze([...raw]);
}

function projectProtoImageCapabilityProfile(
  profile: ImageCapabilityProfile,
  fail: FailureHandler,
): NimiImageCapabilityProfile {
  const supportedControlTypes: NimiImageControlType[] = profile.supportedControlTypes.map((type) => {
    const projected = projectImageControlType(type);
    if (!projected) {
      return fail('Invalid ImageControlType in ImageCapabilityProfile');
    }
    return projected;
  });
  const supportedScales = (profile.supportedScales ?? []).map((scale) =>
    parseRequiredPositiveSafeInteger(scale, fail, 'supportedScales'),
  );
  const maxTotalInputBytes = parseOptionalPositiveSafeInteger(profile.maxTotalInputBytes, fail, 'maxTotalInputBytes');
  const maxN = parseOptionalPositiveSafeInteger(profile.maxN, fail, 'maxN');
  return Object.freeze({
    supportedControlTypes: Object.freeze(supportedControlTypes),
    supportedBackgrounds: projectImageBackgrounds(profile.supportedBackgrounds, fail),
    supportedOutputFormats: Object.freeze(profile.supportedOutputFormats.map(normalizeText).filter(Boolean)),
    supportedSizes: Object.freeze(profile.supportedSizes.map(normalizeText).filter(Boolean)),
    supportedAspectRatios: Object.freeze(profile.supportedAspectRatios.map(normalizeText).filter(Boolean)),
    ...(maxN !== undefined ? { maxN } : {}),
    supportsNegativePrompt: Boolean(profile.supportsNegativePrompt),
    supportsSeed: Boolean(profile.supportsSeed),
    supportsStrength: Boolean(profile.supportsStrength),
    ...(maxTotalInputBytes !== undefined ? { maxTotalInputBytes } : {}),
    supportedScales: Object.freeze(supportedScales),
  });
}

const IMAGE_CAPABILITY_PROFILE_KEYS = new Set([
  'supportedBackgrounds',
  'supportedControlTypes',
  'supportedOutputFormats',
  'supportedSizes',
  'supportedAspectRatios',
  'maxN',
  'supportsNegativePrompt',
  'supportsSeed',
  'supportsStrength',
  'maxTotalInputBytes',
  'supportedScales',
]);

function projectPlainImageCapabilityProfile(
  value: unknown,
  fail: FailureHandler,
): NimiImageCapabilityProfile {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid ImageCapabilityProfile');
  }
  assertAllowedPlainKeys(record, IMAGE_CAPABILITY_PROFILE_KEYS, 'ImageCapabilityProfile', fail);
  if (!Array.isArray(record.supportedControlTypes)) {
    return fail('Invalid ImageCapabilityProfile supportedControlTypes');
  }
  const supportedControlTypes = record.supportedControlTypes.map((entry) => {
    const parsed = parseNimiImageControlType(entry);
    if (!parsed) {
      return fail('Invalid ImageControlType in ImageCapabilityProfile');
    }
    return parsed;
  });
  const stringArrayField = (key: string): readonly string[] => {
    const raw = record[key];
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
      return fail(`Invalid ImageCapabilityProfile ${key}`);
    }
    return Object.freeze(raw.map(normalizeText).filter(Boolean));
  };
  for (const flag of ['supportsNegativePrompt', 'supportsSeed', 'supportsStrength'] as const) {
    if (typeof record[flag] !== 'boolean') {
      return fail(`Invalid ImageCapabilityProfile ${flag}`);
    }
  }
  if (!Array.isArray(record.supportedScales)) {
    return fail('Invalid ImageCapabilityProfile supportedScales');
  }
  const supportedScales = record.supportedScales.map((scale) =>
    parseRequiredPositiveSafeInteger(scale, fail, 'supportedScales'),
  );
  const maxN = parseOptionalPositiveSafeInteger(record.maxN, fail, 'maxN');
  const maxTotalInputBytes = parseOptionalPositiveSafeInteger(record.maxTotalInputBytes, fail, 'maxTotalInputBytes');
  return Object.freeze({
    supportedControlTypes: Object.freeze(supportedControlTypes),
    supportedBackgrounds: projectImageBackgrounds(record.supportedBackgrounds, fail),
    supportedOutputFormats: stringArrayField('supportedOutputFormats'),
    supportedSizes: stringArrayField('supportedSizes'),
    supportedAspectRatios: stringArrayField('supportedAspectRatios'),
    ...(maxN !== undefined ? { maxN } : {}),
    supportsNegativePrompt: record.supportsNegativePrompt as boolean,
    supportsSeed: record.supportsSeed as boolean,
    supportsStrength: record.supportsStrength as boolean,
    ...(maxTotalInputBytes !== undefined ? { maxTotalInputBytes } : {}),
    supportedScales: Object.freeze(supportedScales),
  });
}

function projectPlainStringArrayField(
  record: Record<string, unknown>,
  key: string,
  ownerLabel: string,
  fail: FailureHandler,
): readonly string[] {
  const raw = record[key];
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string' || !normalizeText(item))) {
    return fail(`Invalid ${ownerLabel} ${key}`);
  }
  return Object.freeze(raw.map(normalizeText));
}

function assertAllowedPlainKeys(
  record: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  ownerLabel: string,
  fail: FailureHandler,
): void {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      fail(`${ownerLabel} contains unsupported field "${key}"`);
    }
  }
}

function parseRequiredPositiveSafeInteger(value: unknown, fail: FailureHandler, label: string): number {
  const parsed = parseOptionalPositiveSafeInteger(value, fail, label);
  if (parsed === undefined) {
    return fail(`Invalid ${label}`);
  }
  return parsed;
}

function projectProtoVideoCapabilityProfile(
  profile: VideoCapabilityProfile,
  fail: FailureHandler,
): NimiVideoCapabilityProfile {
  const supportedDurationSeconds = profile.supportedDurationSeconds.map((sec) =>
    parseRequiredPositiveSafeInteger(sec, fail, 'supportedDurationSeconds'),
  );
  const supportedScales = (profile.supportedScales ?? []).map((scale) =>
    parseRequiredPositiveSafeInteger(scale, fail, 'supportedScales'),
  );
  const maxTotalInputBytes = parseOptionalPositiveSafeInteger(
    profile.maxTotalInputBytes,
    fail,
    'maxTotalInputBytes',
  );
  return Object.freeze({
    supportedModes: Object.freeze(profile.supportedModes.map(normalizeText).filter(Boolean)),
    supportedResolutions: Object.freeze(profile.supportedResolutions.map(normalizeText).filter(Boolean)),
    supportedAspectRatios: Object.freeze(profile.supportedAspectRatios.map(normalizeText).filter(Boolean)),
    supportedDurationSeconds: Object.freeze(supportedDurationSeconds),
    supportsGenerateAudio: Boolean(profile.supportsGenerateAudio),
    supportsReturnLastFrame: Boolean(profile.supportsReturnLastFrame),
    supportsNegativePrompt: Boolean(profile.supportsNegativePrompt),
    supportsSeed: Boolean(profile.supportsSeed),
    ...(maxTotalInputBytes !== undefined ? { maxTotalInputBytes } : {}),
    supportedScales: Object.freeze(supportedScales),
  });
}

const VIDEO_CAPABILITY_PROFILE_KEYS = new Set([
  'supportedModes',
  'supportedResolutions',
  'supportedAspectRatios',
  'supportedDurationSeconds',
  'supportsGenerateAudio',
  'supportsReturnLastFrame',
  'supportsNegativePrompt',
  'supportsSeed',
  'maxTotalInputBytes',
  'supportedScales',
]);

function projectPlainVideoCapabilityProfile(
  value: unknown,
  fail: FailureHandler,
): NimiVideoCapabilityProfile {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid VideoCapabilityProfile');
  }
  assertAllowedPlainKeys(record, VIDEO_CAPABILITY_PROFILE_KEYS, 'VideoCapabilityProfile', fail);
  if (!Array.isArray(record.supportedDurationSeconds)) {
    return fail('Invalid VideoCapabilityProfile supportedDurationSeconds');
  }
  const supportedDurationSeconds = record.supportedDurationSeconds.map((sec) =>
    parseRequiredPositiveSafeInteger(sec, fail, 'supportedDurationSeconds'),
  );
  if (!Array.isArray(record.supportedScales)) {
    return fail('Invalid VideoCapabilityProfile supportedScales');
  }
  const supportedScales = record.supportedScales.map((scale) =>
    parseRequiredPositiveSafeInteger(scale, fail, 'supportedScales'),
  );
  for (const flag of [
    'supportsGenerateAudio',
    'supportsReturnLastFrame',
    'supportsNegativePrompt',
    'supportsSeed',
  ] as const) {
    if (typeof record[flag] !== 'boolean') {
      return fail(`Invalid VideoCapabilityProfile ${flag}`);
    }
  }
  const maxTotalInputBytes = parseOptionalPositiveSafeInteger(
    record.maxTotalInputBytes,
    fail,
    'maxTotalInputBytes',
  );
  return Object.freeze({
    supportedModes: projectPlainStringArrayField(record, 'supportedModes', 'VideoCapabilityProfile', fail),
    supportedResolutions: projectPlainStringArrayField(record, 'supportedResolutions', 'VideoCapabilityProfile', fail),
    supportedAspectRatios: projectPlainStringArrayField(record, 'supportedAspectRatios', 'VideoCapabilityProfile', fail),
    supportedDurationSeconds: Object.freeze(supportedDurationSeconds),
    supportsGenerateAudio: record.supportsGenerateAudio as boolean,
    supportsReturnLastFrame: record.supportsReturnLastFrame as boolean,
    supportsNegativePrompt: record.supportsNegativePrompt as boolean,
    supportsSeed: record.supportsSeed as boolean,
    ...(maxTotalInputBytes !== undefined ? { maxTotalInputBytes } : {}),
    supportedScales: Object.freeze(supportedScales),
  });
}

function projectProtoEmbedCapabilityProfile(
  profile: EmbedCapabilityProfile,
  fail: FailureHandler,
): NimiEmbedCapabilityProfile {
  const outputDimension = parseOptionalPositiveSafeInteger(
    profile.outputDimension,
    fail,
    'outputDimension',
  );
  const maxBatchSize = parseOptionalPositiveSafeInteger(
    profile.maxBatchSize,
    fail,
    'maxBatchSize',
  );
  return Object.freeze({
    ...(outputDimension !== undefined ? { outputDimension } : {}),
    supportsCustomDimensions: Boolean(profile.supportsCustomDimensions),
    supportedPurposes: Object.freeze(profile.supportedPurposes.map(normalizeText).filter(Boolean)),
    ...(maxBatchSize !== undefined ? { maxBatchSize } : {}),
  });
}

const EMBED_CAPABILITY_PROFILE_KEYS = new Set([
  'outputDimension',
  'supportsCustomDimensions',
  'supportedPurposes',
  'maxBatchSize',
]);

function projectPlainEmbedCapabilityProfile(
  value: unknown,
  fail: FailureHandler,
): NimiEmbedCapabilityProfile {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid EmbedCapabilityProfile');
  }
  assertAllowedPlainKeys(record, EMBED_CAPABILITY_PROFILE_KEYS, 'EmbedCapabilityProfile', fail);
  if (typeof record.supportsCustomDimensions !== 'boolean') {
    return fail('Invalid EmbedCapabilityProfile supportsCustomDimensions');
  }
  const outputDimension = parseOptionalPositiveSafeInteger(
    record.outputDimension,
    fail,
    'outputDimension',
  );
  const maxBatchSize = parseOptionalPositiveSafeInteger(
    record.maxBatchSize,
    fail,
    'maxBatchSize',
  );
  return Object.freeze({
    ...(outputDimension !== undefined ? { outputDimension } : {}),
    supportsCustomDimensions: record.supportsCustomDimensions,
    supportedPurposes: projectPlainStringArrayField(record, 'supportedPurposes', 'EmbedCapabilityProfile', fail),
    ...(maxBatchSize !== undefined ? { maxBatchSize } : {}),
  });
}

function parseOptionalSignedSafeInteger(
  value: unknown,
  fail: FailureHandler,
  label: string,
): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return value;
  }
  return fail(`Invalid ${label}`);
}

function projectProtoCapabilityFieldMode(
  mode: CapabilityFieldMode | undefined,
  fail: FailureHandler,
  label: string,
): NimiCapabilityFieldMode | undefined {
  switch (mode ?? CapabilityFieldMode.UNSPECIFIED) {
    case CapabilityFieldMode.UNSPECIFIED:
      return undefined;
    case CapabilityFieldMode.UNSUPPORTED:
      return 'unsupported';
    case CapabilityFieldMode.OPTIONAL:
      return 'optional';
    case CapabilityFieldMode.REQUIRED:
      return 'required';
    default:
      return fail(`Invalid ${label}`);
  }
}

function projectProtoVoiceReferenceKind(
  kind: VoiceReferenceKind,
  fail: FailureHandler,
): NimiVoiceReferenceKind {
  switch (kind) {
    case VoiceReferenceKind.PRESET:
      return 'preset';
    case VoiceReferenceKind.VOICE_ASSET:
      return 'voice_asset';
    case VoiceReferenceKind.PROVIDER_VOICE_REF:
      return 'provider_voice_ref';
    default:
      return fail('Invalid SpeechCapabilityProfile supportedVoiceRefKinds');
  }
}

const VOICE_REFERENCE_KINDS: readonly NimiVoiceReferenceKind[] = [
  'preset',
  'voice_asset',
  'provider_voice_ref',
];

function parseOptionalCapabilityMode(
  value: unknown,
  fail: FailureHandler,
  label: string,
): NimiCapabilityFieldMode | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (value === 'unsupported' || value === 'optional' || value === 'required') {
    return value;
  }
  return fail(`Invalid ${label}`);
}

function parseMusicCapabilityMode(
  value: unknown,
  fail: FailureHandler,
  label: string,
): '' | NimiCapabilityFieldMode {
  if (typeof value !== 'string') {
    return fail(`Invalid ${label}`);
  }
  const normalized = normalizeText(value);
  if (normalized === '' || normalized === 'unsupported' || normalized === 'optional' || normalized === 'required') {
    return normalized;
  }
  return fail(`Invalid ${label}`);
}

function projectProtoSpeechCapabilityProfile(
  profile: SpeechCapabilityProfile,
  fail: FailureHandler,
): NimiSpeechCapabilityProfile {
  const maxReferenceBytes = parseOptionalPositiveSafeInteger(
    profile.maxReferenceBytes,
    fail,
    'maxReferenceBytes',
  );
  const maxReferenceDurationSeconds = parseOptionalPositiveSafeInteger(
    profile.maxReferenceDurationSeconds,
    fail,
    'maxReferenceDurationSeconds',
  );
  const referenceTextMode = projectProtoCapabilityFieldMode(
    profile.referenceTextMode,
    fail,
    'referenceTextMode',
  );
  const minSemitoneShift = parseOptionalSignedSafeInteger(
    profile.minSemitoneShift,
    fail,
    'minSemitoneShift',
  );
  const maxSemitoneShift = parseOptionalSignedSafeInteger(
    profile.maxSemitoneShift,
    fail,
    'maxSemitoneShift',
  );
  if (
    minSemitoneShift !== undefined
    && maxSemitoneShift !== undefined
    && minSemitoneShift > maxSemitoneShift
  ) {
    return fail('SpeechCapabilityProfile minSemitoneShift exceeds maxSemitoneShift');
  }
  const maxSourceDurationSeconds = parseOptionalPositiveSafeInteger(
    profile.maxSourceDurationSeconds,
    fail,
    'maxSourceDurationSeconds',
  );
  return Object.freeze({
    supportedAudioFormats: Object.freeze(profile.supportedAudioFormats.map(normalizeText).filter(Boolean)),
    supportedLanguages: Object.freeze(profile.supportedLanguages.map(normalizeText).filter(Boolean)),
    supportsNativeStreaming: Boolean(profile.supportsNativeStreaming),
    supportsLanguageSelection: Boolean(profile.supportsLanguageSelection),
    supportsTimestamps: Boolean(profile.supportsTimestamps),
    supportsDiarization: Boolean(profile.supportsDiarization),
    supportsVoiceCloning: Boolean(profile.supportsVoiceCloning),
    supportedVoiceRefKinds: Object.freeze(
      profile.supportedVoiceRefKinds.map((kind) => projectProtoVoiceReferenceKind(kind, fail)),
    ),
    ...(maxReferenceBytes !== undefined ? { maxReferenceBytes } : {}),
    ...(maxReferenceDurationSeconds !== undefined ? { maxReferenceDurationSeconds } : {}),
    ...(referenceTextMode !== undefined ? { referenceTextMode } : {}),
    ...(minSemitoneShift !== undefined ? { minSemitoneShift } : {}),
    ...(maxSemitoneShift !== undefined ? { maxSemitoneShift } : {}),
    ...(maxSourceDurationSeconds !== undefined ? { maxSourceDurationSeconds } : {}),
    supportsSemitoneShift: Boolean(profile.supportsSemitoneShift),
    supportsRange: Boolean(profile.supportsRange),
  });
}

const SPEECH_CAPABILITY_PROFILE_KEYS = new Set([
  'supportedAudioFormats',
  'supportedLanguages',
  'supportsNativeStreaming',
  'supportsLanguageSelection',
  'supportsTimestamps',
  'supportsDiarization',
  'supportsVoiceCloning',
  'supportedVoiceRefKinds',
  'maxReferenceBytes',
  'maxReferenceDurationSeconds',
  'referenceTextMode',
  'minSemitoneShift',
  'maxSemitoneShift',
  'maxSourceDurationSeconds',
  'supportsSemitoneShift',
  'supportsRange',
]);

function projectPlainSpeechCapabilityProfile(
  value: unknown,
  fail: FailureHandler,
): NimiSpeechCapabilityProfile {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid SpeechCapabilityProfile');
  }
  assertAllowedPlainKeys(record, SPEECH_CAPABILITY_PROFILE_KEYS, 'SpeechCapabilityProfile', fail);
  for (const flag of [
    'supportsNativeStreaming',
    'supportsLanguageSelection',
    'supportsTimestamps',
    'supportsDiarization',
    'supportsVoiceCloning',
    'supportsSemitoneShift',
    'supportsRange',
  ] as const) {
    if (typeof record[flag] !== 'boolean') {
      return fail(`Invalid SpeechCapabilityProfile ${flag}`);
    }
  }
  const maxReferenceBytes = parseOptionalPositiveSafeInteger(
    record.maxReferenceBytes,
    fail,
    'maxReferenceBytes',
  );
  const maxReferenceDurationSeconds = parseOptionalPositiveSafeInteger(
    record.maxReferenceDurationSeconds,
    fail,
    'maxReferenceDurationSeconds',
  );
  const referenceTextMode = parseOptionalCapabilityMode(
    record.referenceTextMode,
    fail,
    'referenceTextMode',
  );
  const minSemitoneShift = parseOptionalSignedSafeInteger(
    record.minSemitoneShift,
    fail,
    'minSemitoneShift',
  );
  const maxSemitoneShift = parseOptionalSignedSafeInteger(
    record.maxSemitoneShift,
    fail,
    'maxSemitoneShift',
  );
  if (
    minSemitoneShift !== undefined
    && maxSemitoneShift !== undefined
    && minSemitoneShift > maxSemitoneShift
  ) {
    return fail('SpeechCapabilityProfile minSemitoneShift exceeds maxSemitoneShift');
  }
  const maxSourceDurationSeconds = parseOptionalPositiveSafeInteger(
    record.maxSourceDurationSeconds,
    fail,
    'maxSourceDurationSeconds',
  );
  return Object.freeze({
    supportedAudioFormats: projectPlainStringArrayField(record, 'supportedAudioFormats', 'SpeechCapabilityProfile', fail),
    supportedLanguages: projectPlainStringArrayField(record, 'supportedLanguages', 'SpeechCapabilityProfile', fail),
    supportsNativeStreaming: record.supportsNativeStreaming as boolean,
    supportsLanguageSelection: record.supportsLanguageSelection as boolean,
    supportsTimestamps: record.supportsTimestamps as boolean,
    supportsDiarization: record.supportsDiarization as boolean,
    supportsVoiceCloning: record.supportsVoiceCloning as boolean,
    supportedVoiceRefKinds: projectTokenEnumArray(
      record.supportedVoiceRefKinds,
      VOICE_REFERENCE_KINDS,
      'SpeechCapabilityProfile',
      'supportedVoiceRefKinds',
      fail,
    ),
    ...(maxReferenceBytes !== undefined ? { maxReferenceBytes } : {}),
    ...(maxReferenceDurationSeconds !== undefined ? { maxReferenceDurationSeconds } : {}),
    ...(referenceTextMode !== undefined ? { referenceTextMode } : {}),
    ...(minSemitoneShift !== undefined ? { minSemitoneShift } : {}),
    ...(maxSemitoneShift !== undefined ? { maxSemitoneShift } : {}),
    ...(maxSourceDurationSeconds !== undefined ? { maxSourceDurationSeconds } : {}),
    supportsSemitoneShift: record.supportsSemitoneShift as boolean,
    supportsRange: record.supportsRange as boolean,
  });
}

function projectTokenEnumArray<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  ownerLabel: string,
  field: string,
  fail: FailureHandler,
): readonly T[] {
  if (!Array.isArray(raw)) {
    return fail(`Invalid ${ownerLabel} ${field}`);
  }
  const allowedSet = new Set<string>(allowed);
  const items = raw.map((entry) => {
    if (typeof entry !== 'string') {
      return fail(`Invalid ${ownerLabel} ${field}`);
    }
    const normalized = normalizeText(entry);
    if (!allowedSet.has(normalized)) {
      return fail(`Invalid ${ownerLabel} ${field}`);
    }
    return normalized as T;
  });
  return Object.freeze(items);
}

const MUSIC_SCORE_FORMATS: readonly NimiMusicScoreFormat[] = ['abc', 'midi'];
const MUSIC_SCORE_CONDITIONING: readonly NimiMusicProfileScoreConditioning[] = ['melody-only', 'melody-and-harmony'];
const MUSIC_TRANSCRIPTION_PARTS: readonly NimiMusicProfileTranscriptionPart[] = [
  'vocal-melody',
  'lead-sheet',
  'full-arrangement',
  'note-events',
];
const MUSIC_TRANSCRIPTION_FORMATS: readonly NimiMusicProfileTranscriptionFormat[] = ['abc', 'midi', 'timeline'];

function projectProtoMusicScoreFormat(
  value: MusicScoreFormat,
  fail: FailureHandler,
): NimiMusicScoreFormat {
  switch (value) {
    case MusicScoreFormat.ABC:
      return 'abc';
    case MusicScoreFormat.MIDI:
      return 'midi';
    default:
      return fail('Invalid MusicCapabilityProfile scoreFormats');
  }
}

function projectProtoMusicScoreConditioning(
  value: MusicScoreConditioning,
  fail: FailureHandler,
): NimiMusicProfileScoreConditioning {
  switch (value) {
    case MusicScoreConditioning.MELODY_ONLY:
      return 'melody-only';
    case MusicScoreConditioning.MELODY_AND_HARMONY:
      return 'melody-and-harmony';
    default:
      return fail('Invalid MusicCapabilityProfile scoreConditioning');
  }
}

function projectProtoMusicTranscriptionPart(
  value: MusicTranscriptionPart,
  fail: FailureHandler,
): NimiMusicProfileTranscriptionPart {
  switch (value) {
    case MusicTranscriptionPart.VOCAL_MELODY:
      return 'vocal-melody';
    case MusicTranscriptionPart.LEAD_SHEET:
      return 'lead-sheet';
    case MusicTranscriptionPart.FULL_ARRANGEMENT:
      return 'full-arrangement';
    case MusicTranscriptionPart.NOTE_EVENTS:
      return 'note-events';
    default:
      return fail('Invalid MusicCapabilityProfile transcriptionParts');
  }
}

function projectProtoMusicTranscriptionFormat(
  value: MusicTranscriptionFormat,
  fail: FailureHandler,
): NimiMusicProfileTranscriptionFormat {
  switch (value) {
    case MusicTranscriptionFormat.ABC:
      return 'abc';
    case MusicTranscriptionFormat.MIDI:
      return 'midi';
    case MusicTranscriptionFormat.TIMELINE:
      return 'timeline';
    default:
      return fail('Invalid MusicCapabilityProfile transcriptionOutputFormats');
  }
}

function projectProtoMusicCapabilityProfile(
  profile: MusicCapabilityProfile,
  fail: FailureHandler,
): NimiMusicCapabilityProfile {
  const lyricsMode = projectProtoCapabilityFieldMode(profile.lyricsMode, fail, 'lyricsMode') ?? '';
  const scoreMode = projectProtoCapabilityFieldMode(profile.scoreMode, fail, 'scoreMode') ?? '';
  const maxDurationSeconds = parseOptionalPositiveSafeInteger(
    profile.maxDurationSeconds,
    fail,
    'maxDurationSeconds',
  );
  const defaultDurationSeconds = parseOptionalPositiveSafeInteger(
    profile.defaultDurationSeconds,
    fail,
    'defaultDurationSeconds',
  );
  const maxScoreBytes = parseOptionalPositiveSafeInteger(
    profile.maxScoreBytes,
    fail,
    'maxScoreBytes',
  );
  return Object.freeze({
    lyricsMode,
    ...(maxDurationSeconds !== undefined ? { maxDurationSeconds } : {}),
    ...(defaultDurationSeconds !== undefined ? { defaultDurationSeconds } : {}),
    supportsSeed: Boolean(profile.supportsSeed),
    supportsInstrumental: Boolean(profile.supportsInstrumental),
    supportsGeneratedScore: Boolean(profile.supportsGeneratedScore),
    scoreMode,
    scoreFormats: Object.freeze(profile.scoreFormats.map((entry) => projectProtoMusicScoreFormat(entry, fail))),
    scoreConditioning: Object.freeze(
      profile.scoreConditioning.map((entry) => projectProtoMusicScoreConditioning(entry, fail)),
    ),
    ...(maxScoreBytes !== undefined ? { maxScoreBytes } : {}),
    transcriptionParts: Object.freeze(
      profile.transcriptionParts.map((entry) => projectProtoMusicTranscriptionPart(entry, fail)),
    ),
    transcriptionOutputFormats: Object.freeze(
      profile.transcriptionOutputFormats.map((entry) => projectProtoMusicTranscriptionFormat(entry, fail)),
    ),
    supportsRange: Boolean(profile.supportsRange),
    supportedOutputFormats: Object.freeze(profile.supportedOutputFormats.map(normalizeText).filter(Boolean)),
  });
}

const MUSIC_CAPABILITY_PROFILE_KEYS = new Set([
  'lyricsMode',
  'maxDurationSeconds',
  'defaultDurationSeconds',
  'supportsSeed',
  'supportsInstrumental',
  'supportsGeneratedScore',
  'scoreMode',
  'scoreFormats',
  'scoreConditioning',
  'maxScoreBytes',
  'transcriptionParts',
  'transcriptionOutputFormats',
  'supportsRange',
  'supportedOutputFormats',
]);

function projectPlainMusicCapabilityProfile(
  value: unknown,
  fail: FailureHandler,
): NimiMusicCapabilityProfile {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid MusicCapabilityProfile');
  }
  assertAllowedPlainKeys(record, MUSIC_CAPABILITY_PROFILE_KEYS, 'MusicCapabilityProfile', fail);
  for (const flag of [
    'supportsSeed',
    'supportsInstrumental',
    'supportsGeneratedScore',
    'supportsRange',
  ] as const) {
    if (typeof record[flag] !== 'boolean') {
      return fail(`Invalid MusicCapabilityProfile ${flag}`);
    }
  }
  const lyricsMode = parseMusicCapabilityMode(record.lyricsMode, fail, 'lyricsMode');
  const scoreMode = parseMusicCapabilityMode(record.scoreMode, fail, 'scoreMode');
  const maxDurationSeconds = parseOptionalPositiveSafeInteger(
    record.maxDurationSeconds,
    fail,
    'maxDurationSeconds',
  );
  const defaultDurationSeconds = parseOptionalPositiveSafeInteger(
    record.defaultDurationSeconds,
    fail,
    'defaultDurationSeconds',
  );
  const maxScoreBytes = parseOptionalPositiveSafeInteger(
    record.maxScoreBytes,
    fail,
    'maxScoreBytes',
  );
  return Object.freeze({
    lyricsMode,
    ...(maxDurationSeconds !== undefined ? { maxDurationSeconds } : {}),
    ...(defaultDurationSeconds !== undefined ? { defaultDurationSeconds } : {}),
    supportsSeed: record.supportsSeed as boolean,
    supportsInstrumental: record.supportsInstrumental as boolean,
    supportsGeneratedScore: record.supportsGeneratedScore as boolean,
    scoreMode,
    scoreFormats: projectTokenEnumArray(record.scoreFormats, MUSIC_SCORE_FORMATS, 'MusicCapabilityProfile', 'scoreFormats', fail),
    scoreConditioning: projectTokenEnumArray(record.scoreConditioning, MUSIC_SCORE_CONDITIONING, 'MusicCapabilityProfile', 'scoreConditioning', fail),
    ...(maxScoreBytes !== undefined ? { maxScoreBytes } : {}),
    transcriptionParts: projectTokenEnumArray(record.transcriptionParts, MUSIC_TRANSCRIPTION_PARTS, 'MusicCapabilityProfile', 'transcriptionParts', fail),
    transcriptionOutputFormats: projectTokenEnumArray(record.transcriptionOutputFormats, MUSIC_TRANSCRIPTION_FORMATS, 'MusicCapabilityProfile', 'transcriptionOutputFormats', fail),
    supportsRange: record.supportsRange as boolean,
    supportedOutputFormats: projectPlainStringArrayField(record, 'supportedOutputFormats', 'MusicCapabilityProfile', fail),
  });
}

function projectProtoRealtimeCapabilityProfile(
  profile: RealtimeCapabilityProfile,
): NimiRealtimeCapabilityProfile {
  return Object.freeze({
    supportedInputCodecs: Object.freeze(profile.supportedInputCodecs.map(normalizeText).filter(Boolean)),
    supportedOutputCodecs: Object.freeze(profile.supportedOutputCodecs.map(normalizeText).filter(Boolean)),
    supportedTurnDetections: Object.freeze(profile.supportedTurnDetections.map(normalizeText).filter(Boolean)),
    supportedInteractionModes: Object.freeze(profile.supportedInteractionModes.map(normalizeText).filter(Boolean)),
    supportsAudioOutput: Boolean(profile.supportsAudioOutput),
    supportsTextInput: Boolean(profile.supportsTextInput),
    supportsOwnerContextInput: Boolean(profile.supportsOwnerContextInput),
  });
}

const REALTIME_CAPABILITY_PROFILE_KEYS = new Set([
  'supportedInputCodecs',
  'supportedOutputCodecs',
  'supportedTurnDetections',
  'supportedInteractionModes',
  'supportsAudioOutput',
  'supportsTextInput',
  'supportsOwnerContextInput',
]);

function projectPlainRealtimeCapabilityProfile(
  value: unknown,
  fail: FailureHandler,
): NimiRealtimeCapabilityProfile {
  const record = asRecord(value);
  if (!record) {
    return fail('Invalid RealtimeCapabilityProfile');
  }
  assertAllowedPlainKeys(record, REALTIME_CAPABILITY_PROFILE_KEYS, 'RealtimeCapabilityProfile', fail);
  for (const flag of [
    'supportsAudioOutput',
    'supportsTextInput',
    'supportsOwnerContextInput',
  ] as const) {
    if (typeof record[flag] !== 'boolean') {
      return fail(`Invalid RealtimeCapabilityProfile ${flag}`);
    }
  }
  return Object.freeze({
    supportedInputCodecs: projectPlainStringArrayField(record, 'supportedInputCodecs', 'RealtimeCapabilityProfile', fail),
    supportedOutputCodecs: projectPlainStringArrayField(record, 'supportedOutputCodecs', 'RealtimeCapabilityProfile', fail),
    supportedTurnDetections: projectPlainStringArrayField(record, 'supportedTurnDetections', 'RealtimeCapabilityProfile', fail),
    supportedInteractionModes: projectPlainStringArrayField(record, 'supportedInteractionModes', 'RealtimeCapabilityProfile', fail),
    supportsAudioOutput: record.supportsAudioOutput as boolean,
    supportsTextInput: record.supportsTextInput as boolean,
    supportsOwnerContextInput: record.supportsOwnerContextInput as boolean,
  });
}

export function projectCapabilityProfile(
  profile: CapabilityProfile | undefined,
  fail: FailureHandler = defaultProjectionFail,
): NimiCapabilityProfile | undefined {
  if (!profile) {
    return undefined;
  }
  const contextWindowTokens = parseOptionalPositiveSafeInteger(
    profile.contextWindowTokens,
    fail,
    'contextWindowTokens',
  );
  let detail: NimiCapabilityProfileDetail | undefined;
  if (profile.detail?.oneofKind === 'text') {
    detail = Object.freeze({
      oneofKind: 'text',
      text: projectProtoTextCapabilityProfile(profile.detail.text, fail),
    });
  } else if (profile.detail?.oneofKind === 'image') {
    detail = Object.freeze({
      oneofKind: 'image',
      image: projectProtoImageCapabilityProfile(profile.detail.image, fail),
    });
  } else if (profile.detail?.oneofKind === 'video') {
    detail = Object.freeze({
      oneofKind: 'video',
      video: projectProtoVideoCapabilityProfile(profile.detail.video, fail),
    });
  } else if (profile.detail?.oneofKind === 'embed') {
    detail = Object.freeze({
      oneofKind: 'embed',
      embed: projectProtoEmbedCapabilityProfile(profile.detail.embed, fail),
    });
  } else if (profile.detail?.oneofKind === 'speech') {
    detail = Object.freeze({
      oneofKind: 'speech',
      speech: projectProtoSpeechCapabilityProfile(profile.detail.speech, fail),
    });
  } else if (profile.detail?.oneofKind === 'realtime') {
    detail = Object.freeze({
      oneofKind: 'realtime',
      realtime: projectProtoRealtimeCapabilityProfile(profile.detail.realtime),
    });
  } else if (profile.detail?.oneofKind === 'music') {
    detail = Object.freeze({
      oneofKind: 'music',
      music: projectProtoMusicCapabilityProfile(profile.detail.music, fail),
    });
  }
  return Object.freeze({
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    wireDialect: normalizeText(profile.wireDialect),
    inputRoles: Object.freeze((profile.inputRoles ?? []).map((role) => projectProtoMediaRoleCapability(role, fail))),
    silentIgnoreFields: Object.freeze((profile.silentIgnoreFields ?? []).map(normalizeText).filter(Boolean)),
    ...(detail ? { detail } : {}),
  });
}

export function projectPlainCapabilityProfile(
  value: unknown,
  fail: FailureHandler = defaultProjectionFail,
): NimiCapabilityProfile {
  const record = asRecord(value);
  if (!record) {
    return fail('CapabilityProfile must be an object');
  }
  const allowedKeys = new Set([
    'contextWindowTokens',
    'wireDialect',
    'inputRoles',
    'silentIgnoreFields',
    'detail',
  ]);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      return fail(`CapabilityProfile contains unsupported field "${key}"`);
    }
  }
  const contextWindowTokens = parseOptionalPositiveSafeInteger(
    record.contextWindowTokens,
    fail,
    'contextWindowTokens',
  );
  if (record.wireDialect !== undefined && typeof record.wireDialect !== 'string') {
    return fail('CapabilityProfile wireDialect must be a string');
  }
  if (record.inputRoles !== undefined && !Array.isArray(record.inputRoles)) {
    return fail('CapabilityProfile inputRoles must be an array');
  }
  if (
    record.silentIgnoreFields !== undefined
    && (!Array.isArray(record.silentIgnoreFields) || record.silentIgnoreFields.some((item) => typeof item !== 'string'))
  ) {
    return fail('CapabilityProfile silentIgnoreFields must be a string array');
  }
  let detail: NimiCapabilityProfileDetail | undefined;
  if (record.detail !== undefined && record.detail !== null) {
    const detailRecord = asRecord(record.detail);
    if (!detailRecord) {
      return fail('CapabilityProfile detail must be an object');
    }
    const detailKeys = ['text', 'image', 'video', 'embed', 'speech', 'realtime', 'music'] as const;
    const allowedDetailKeys = new Set<string>(['oneofKind', ...detailKeys]);
    for (const key of Object.keys(detailRecord)) {
      if (!allowedDetailKeys.has(key)) {
        return fail(`CapabilityProfile detail contains unsupported field "${key}"`);
      }
    }
    const populatedKeys = detailKeys.filter((key) => detailRecord[key] !== undefined);
    if (populatedKeys.length > 1) {
      return fail(`CapabilityProfile detail cannot contain multiple branches (${populatedKeys.join(', ')})`);
    }
    const explicitKind = detailRecord.oneofKind;
    if (
      explicitKind !== undefined
      && (typeof explicitKind !== 'string' || !detailKeys.includes(explicitKind as (typeof detailKeys)[number]))
    ) {
      return fail('CapabilityProfile detail oneofKind is unsupported');
    }
    const resolvedKind = (explicitKind as (typeof detailKeys)[number] | undefined) ?? populatedKeys[0];
    if (resolvedKind !== undefined && populatedKeys.length === 1 && populatedKeys[0] !== resolvedKind) {
      return fail(`CapabilityProfile detail branch "${populatedKeys[0]}" does not match oneofKind "${resolvedKind}"`);
    }
    if (resolvedKind === 'text') {
      detail = Object.freeze({
        oneofKind: 'text',
        text: projectPlainTextCapabilityProfile(detailRecord.text, fail),
      });
    } else if (resolvedKind === 'image') {
      detail = Object.freeze({
        oneofKind: 'image',
        image: projectPlainImageCapabilityProfile(detailRecord.image, fail),
      });
    } else if (resolvedKind === 'video') {
      detail = Object.freeze({
        oneofKind: 'video',
        video: projectPlainVideoCapabilityProfile(detailRecord.video, fail),
      });
    } else if (resolvedKind === 'embed') {
      detail = Object.freeze({
        oneofKind: 'embed',
        embed: projectPlainEmbedCapabilityProfile(detailRecord.embed, fail),
      });
    } else if (resolvedKind === 'speech') {
      detail = Object.freeze({
        oneofKind: 'speech',
        speech: projectPlainSpeechCapabilityProfile(detailRecord.speech, fail),
      });
    } else if (resolvedKind === 'realtime') {
      detail = Object.freeze({
        oneofKind: 'realtime',
        realtime: projectPlainRealtimeCapabilityProfile(detailRecord.realtime, fail),
      });
    } else if (resolvedKind === 'music') {
      detail = Object.freeze({
        oneofKind: 'music',
        music: projectPlainMusicCapabilityProfile(detailRecord.music, fail),
      });
    }
  }
  return Object.freeze({
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    wireDialect: normalizeText(record.wireDialect),
    inputRoles: Object.freeze(((record.inputRoles as unknown[]) ?? []).map((entry) => projectPlainMediaRoleCapability(entry, fail))),
    silentIgnoreFields: Object.freeze(((record.silentIgnoreFields as string[]) ?? []).map(normalizeText).filter(Boolean)),
    ...(detail ? { detail } : {}),
  });
}
