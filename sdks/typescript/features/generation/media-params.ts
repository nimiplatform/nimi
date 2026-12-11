import type { NimiJsonObject, NimiJsonValue } from '../../core/contracts';
import {
  validateMediaInputItem,
  isNimiImageBackground,
  type NimiImageBackground,
  type NimiMediaInputItem,
  type NimiMediaKind,
} from '../../core/ai/capability-profile';
import { createNimiError, ReasonCode } from '../../types';

export type NimiRuntimeMediaParamCapabilityId = 'image.generate' | 'video.generate' | 'audio.transcribe';

export interface NimiImageGenerationCoercedParams {
  readonly negativePrompt?: string;
  readonly count?: number;
  readonly size?: string;
  readonly aspectRatio?: string;
  readonly quality?: string;
  readonly style?: string;
  readonly seed?: string;
  readonly inputs?: readonly NimiMediaInputItem[];
  readonly strength?: number;
  readonly complexity?: 'low' | 'medium' | 'high';
  readonly background?: NimiImageBackground;
  readonly outputFormat?: 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';
  readonly frameCount?: number;
  readonly frameDurationMs?: number;
  readonly providerOptions: NimiJsonObject;
}

export interface NimiVideoGenerationCoercedParams {
  readonly mode: 't2v' | 'i2v-first-frame' | 'i2v-first-last' | 'i2v-reference';
  readonly negativePrompt?: string;
  readonly inputs?: readonly NimiMediaInputItem[];
  readonly options: {
    readonly ratio?: string;
    readonly durationSeconds?: number;
    readonly frames?: number;
    readonly resolution?: string;
    readonly fps?: number;
    readonly seed?: string;
    readonly cameraFixed?: boolean;
    readonly watermark?: boolean;
    readonly generateAudio?: boolean;
    readonly draft?: boolean;
    readonly returnLastFrame?: boolean;
  };
}

export interface NimiSpeechTranscriptionCoercedParams {
  readonly language?: string;
  readonly responseFormat?: string;
  readonly speakerCount?: number;
  readonly prompt?: string;
  readonly timestamps?: boolean;
  readonly diarization?: boolean;
  readonly inputs?: readonly NimiMediaInputItem[];
}

function optionalText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalDefaultText(value: unknown, extraSentinels: readonly string[] = []): string | undefined {
  const raw = typeof value === 'number' || typeof value === 'bigint' ? String(value) : optionalText(value);
  const normalized = raw.trim();
  if (!normalized) return undefined;
  const lower = normalized.toLowerCase();
  if (lower === 'default' || lower === 'auto' || extraSentinels.includes(lower)) return undefined;
  return normalized;
}

function booleanParam(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function optionalFiniteNumber(
  capabilityId: NimiRuntimeMediaParamCapabilityId,
  value: unknown,
  fieldName: string,
): number | undefined {
  const raw = typeof value === 'number' ? String(value) : optionalText(value);
  if (!raw || raw.toLowerCase() === 'default' || raw.toLowerCase() === 'auto') return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw mediaParamError(capabilityId, `Generation parameter ${fieldName} must be a finite number.`);
  }
  return parsed;
}

function optionalPositiveInteger(
  capabilityId: NimiRuntimeMediaParamCapabilityId,
  value: unknown,
  fieldName: string,
): number | undefined {
  const parsed = optionalFiniteNumber(capabilityId, value, fieldName);
  if (parsed === undefined) return undefined;
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw mediaParamError(capabilityId, `Generation parameter ${fieldName} must be a positive integer.`);
  }
  return parsed;
}

function optionalPositiveNumber(
  capabilityId: NimiRuntimeMediaParamCapabilityId,
  value: unknown,
  fieldName: string,
): number | undefined {
  const parsed = optionalFiniteNumber(capabilityId, value, fieldName);
  if (parsed === undefined) return undefined;
  if (parsed <= 0) {
    throw mediaParamError(capabilityId, `Generation parameter ${fieldName} must be greater than zero.`);
  }
  return parsed;
}

function optionalMediaInputs(
  capabilityId: NimiRuntimeMediaParamCapabilityId,
  value: unknown,
  defaultMediaKind?: NimiMediaKind,
): readonly NimiMediaInputItem[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw mediaParamError(capabilityId, 'Generation parameter inputs must be an array of MediaInputItem.');
  }
  const items = value.map((item) => validateMediaInputItem(item, {
    defaultMediaKind,
    fail: (detail) => {
      throw mediaParamError(capabilityId, detail);
    },
  }));
  return items.length > 0 ? Object.freeze(items) : undefined;
}

function optionalImageStrength(value: unknown): number | undefined {
  const parsed = optionalFiniteNumber('image.generate', value, 'strength');
  if (parsed === undefined) return undefined;
  if (parsed < 0 || parsed > 1) {
    throw mediaParamError('image.generate', 'Generation parameter strength must be between 0 and 1.');
  }
  return parsed;
}

function optionalImageComplexity(value: unknown): 'low' | 'medium' | 'high' | undefined {
  const text = optionalDefaultText(value);
  if (!text) return undefined;
  const normalized = text.toLowerCase();
  if (normalized === 'low' || normalized === 'medium' || normalized === 'high') {
    return normalized;
  }
  throw mediaParamError('image.generate', `Generation parameter complexity is not supported: ${text}.`);
}

function optionalImageOutputFormat(value: unknown): 'png' | 'jpeg' | 'webp' | 'gif' | 'svg' | undefined {
  const text = optionalDefaultText(value);
  if (!text) return undefined;
  const normalized = text.toLowerCase();
  if (normalized === 'png' || normalized === 'jpeg' || normalized === 'webp' || normalized === 'gif' || normalized === 'svg') {
    return normalized;
  }
  throw mediaParamError('image.generate', `Generation parameter outputFormat is not supported: ${text}.`);
}

function optionalImageSize(value: unknown): string | undefined {
  const text = optionalDefaultText(value);
  if (!text) return undefined;
  const normalized = text.toLowerCase();
  if (/^\d+x\d+$/u.test(normalized) || /^[1-8]k$/u.test(normalized)) {
    return normalized;
  }
  throw mediaParamError('image.generate', 'Generation parameter size must use WIDTHxHEIGHT or 1k..8k format.');
}

function optionalImageIntegerString(
  value: unknown,
  fieldName: string,
  extraSentinels: readonly string[] = [],
): string | undefined {
  const text = optionalDefaultText(value, extraSentinels);
  if (!text) return undefined;
  if (!/^-?\d+$/u.test(text)) {
    throw mediaParamError('image.generate', `Generation parameter ${fieldName} must be an integer.`);
  }
  return text;
}

function optionalImageSampler(value: unknown): string | undefined {
  const text = optionalDefaultText(value);
  if (!text) return undefined;
  const normalized = text.toLowerCase();
  const aliases: Record<string, string> = {
    euler_a: 'euler_a',
    euler: 'euler',
    heun: 'heun',
    dpm2: 'dpm2',
    dpmpp2s_a: 'dpmpp2s_a',
    'dpm++2s_a': 'dpmpp2s_a',
    dpmpp2m: 'dpmpp2m',
    'dpm++2m': 'dpmpp2m',
    dpmpp2mv2: 'dpmpp2mv2',
    'dpm++2mv2': 'dpmpp2mv2',
    ipndm: 'ipndm',
    ipndm_v: 'ipndm_v',
    lcm: 'lcm',
  };
  const sampler = aliases[normalized];
  if (sampler) return sampler;
  throw mediaParamError('image.generate', `Generation parameter sampler is not supported: ${text}.`);
}

function optionalImageScheduler(value: unknown): string | undefined {
  const text = optionalDefaultText(value);
  if (!text) return undefined;
  const normalized = text.toLowerCase();
  const allowed = new Set([
    'discrete',
    'karras',
    'exponential',
    'ays',
    'gits',
    'smoothstep',
    'sgm_uniform',
    'simple',
    'kl_optimal',
    'lcm',
    'bong_tangent',
  ]);
  if (allowed.has(normalized)) return normalized;
  throw mediaParamError('image.generate', `Generation parameter scheduler is not supported: ${text}.`);
}

export function coerceNimiImageGenerationParams(
  params: Readonly<Record<string, unknown>>,
): NimiImageGenerationCoercedParams {
  const size = optionalImageSize(params.size);
  const seed = optionalImageIntegerString(params.seed, 'seed', ['random']);
  const count = optionalPositiveInteger('image.generate', params.count ?? params.n, 'count');
  rejectJobTimeoutParams('image.generate', params);
  const inputs = optionalMediaInputs('image.generate', params.inputs, 'image');
  const strength = optionalImageStrength(params.strength);
  const complexity = optionalImageComplexity(params.complexity);
  const outputFormat = optionalImageOutputFormat(params.outputFormat ?? params.output_format);
  const background = params.background;
  if (background !== undefined && background !== '' && !isNimiImageBackground(background)) {
    throw mediaParamError('image.generate', 'Generation parameter background must be auto, opaque, or transparent.');
  }
  const frameCount = optionalPositiveInteger('image.generate', params.frameCount ?? params.frame_count, 'frameCount');
  const frameDurationMs = optionalPositiveInteger('image.generate', params.frameDurationMs ?? params.frame_duration_ms, 'frameDurationMs');
  const steps = optionalPositiveInteger('image.generate', params.steps ?? params.step, 'steps');
  const cfgScale = optionalPositiveNumber('image.generate', params.cfgScale ?? params.cfg_scale, 'cfgScale');
  const sampler = optionalImageSampler(params.sampler ?? params.mode ?? params.method);
  const scheduler = optionalImageScheduler(params.scheduler);

  const providerOptions: Record<string, NimiJsonValue> = {};
  if (steps !== undefined) providerOptions.steps = steps;
  if (cfgScale !== undefined) providerOptions.cfgScale = cfgScale;
  if (sampler) providerOptions.mode = sampler;
  if (scheduler) providerOptions.scheduler = scheduler;

  return {
    negativePrompt: optionalDefaultText(params.negativePrompt ?? params.negative_prompt),
    count,
    size,
    aspectRatio: optionalDefaultText(params.aspectRatio ?? params.aspect_ratio),
    quality: optionalDefaultText(params.quality),
    style: optionalDefaultText(params.style),
    seed,
    ...(inputs !== undefined ? { inputs } : {}),
    ...(strength !== undefined ? { strength } : {}),
    ...(complexity !== undefined ? { complexity } : {}),
    ...(background ? { background } : {}),
    ...(outputFormat !== undefined ? { outputFormat } : {}),
    ...(frameCount !== undefined ? { frameCount } : {}),
    ...(frameDurationMs !== undefined ? { frameDurationMs } : {}),
    providerOptions,
  };
}

export function coerceNimiVideoGenerationParams(
  params: Readonly<Record<string, unknown>>,
): NimiVideoGenerationCoercedParams {
  const mode = optionalText(params.mode) || 't2v';
  if (!['t2v', 'i2v-first-frame', 'i2v-first-last', 'i2v-reference'].includes(mode)) {
    throw mediaParamError('video.generate', `Generation parameter mode is not supported: ${mode}.`);
  }
  const durationSeconds = optionalFiniteNumber('video.generate', params.durationSeconds, 'durationSeconds');
  const frames = optionalPositiveInteger('video.generate', params.frames, 'frames');
  const fps = optionalPositiveInteger('video.generate', params.fps, 'fps');
  rejectJobTimeoutParams('video.generate', params);
  const inputs = optionalMediaInputs('video.generate', params.inputs, undefined);
  const options: {
    ratio?: string;
    durationSeconds?: number;
    frames?: number;
    resolution?: string;
    fps?: number;
    seed?: string;
    cameraFixed?: boolean;
    watermark?: boolean;
    generateAudio?: boolean;
    draft?: boolean;
    returnLastFrame?: boolean;
  } = {};
  const ratio = optionalText(params.ratio);
  const resolution = optionalText(params.resolution);
  const seed = optionalText(params.seed);
  const cameraFixed = booleanParam(params.cameraFixed ?? params.camera_fixed);
  const watermark = booleanParam(params.watermark);
  const generateAudio = booleanParam(params.generateAudio ?? params.generate_audio);
  const draft = booleanParam(params.draft);
  const returnLastFrame = booleanParam(params.returnLastFrame ?? params.return_last_frame);
  if (ratio) options.ratio = ratio;
  if (durationSeconds !== undefined) options.durationSeconds = durationSeconds;
  if (frames !== undefined) options.frames = frames;
  if (resolution) options.resolution = resolution;
  if (fps !== undefined) options.fps = fps;
  if (seed) options.seed = seed;
  if (cameraFixed !== undefined) options.cameraFixed = cameraFixed;
  if (watermark !== undefined) options.watermark = watermark;
  if (generateAudio !== undefined) options.generateAudio = generateAudio;
  if (draft !== undefined) options.draft = draft;
  if (returnLastFrame !== undefined) options.returnLastFrame = returnLastFrame;
  return {
    mode: mode as NimiVideoGenerationCoercedParams['mode'],
    negativePrompt: optionalText(params.negativePrompt ?? params.negative_prompt) || undefined,
    ...(inputs !== undefined ? { inputs } : {}),
    options,
  };
}

export function coerceNimiSpeechTranscriptionParams(
  params: Readonly<Record<string, unknown>>,
): NimiSpeechTranscriptionCoercedParams {
  const speakerCount = optionalPositiveInteger('audio.transcribe', params.speakerCount ?? params.speaker_count, 'speakerCount');
  rejectJobTimeoutParams('audio.transcribe', params);
  const inputs = optionalMediaInputs('audio.transcribe', params.inputs, 'audio');
  return {
    language: optionalText(params.language) || undefined,
    responseFormat: optionalText(params.responseFormat ?? params.response_format) || undefined,
    speakerCount,
    prompt: optionalText(params.prompt) || undefined,
    timestamps: booleanParam(params.timestamps),
    diarization: booleanParam(params.diarization),
    ...(inputs !== undefined ? { inputs } : {}),
  };
}

export function mimeTypeForNimiAudioUrl(url: string, contentType?: string | null): string {
  const normalizedContentType = optionalText(contentType).split(';')[0]?.trim();
  if (normalizedContentType) return normalizedContentType;
  const lower = url.toLowerCase();
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.flac')) return 'audio/flac';
  return 'audio/wav';
}

export async function audioBytesFromNimiUrl(url: string): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string }> {
  const response = await fetch(url);
  if (!response.ok) {
    throw mediaParamError('audio.transcribe', `audio.transcribe audio fetch failed (${response.status}) for ${url}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0) {
    throw mediaParamError('audio.transcribe', 'audio.transcribe audio fetch returned an empty body.');
  }
  return {
    bytes,
    mimeType: mimeTypeForNimiAudioUrl(url, response.headers.get('content-type')),
  };
}

function mediaParamError(capabilityId: NimiRuntimeMediaParamCapabilityId, message: string): Error {
  return createNimiError({
    message,
    code: 'SDK_GENERATION_MEDIA_PARAM_INVALID',
    reasonCode: ReasonCode.SDK_AI_INPUT_INVALID,
    actionHint: `fix_${capabilityId.replace('.', '_')}_selected_params`,
    source: 'sdk',
  });
}

// @nimi-authority: rule.nimi.runtime.service-operations.r066
function rejectJobTimeoutParams(capabilityId: NimiRuntimeMediaParamCapabilityId, params: Readonly<Record<string, unknown>>): void {
  if ('timeoutMs' in params || 'timeout_ms' in params) throw mediaParamError(capabilityId, 'Job business timeout is no longer supported');
}
