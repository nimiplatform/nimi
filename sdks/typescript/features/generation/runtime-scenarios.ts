import {
  ScenarioType,
  SpeechTimingMode,
  VideoMode,
  type ImageGenerateScenarioSpec,
  type ScenarioSpec,
  type SpeechSynthesizeScenarioSpec,
  type SpeechTranscribeScenarioSpec,
  type VideoGenerateScenarioSpec,
  type VideoGenerationOptions,
  type VoiceReference,
} from '../../core-generated/runtime-typed-client';
import {
  toRuntimeMediaInputItem,
  isNimiImageBackground,
  type NimiImageBackground,
  type NimiMediaInputItem,
} from '../../core/ai/capability-profile.js';
import { createNimiError } from '../../types';

export type NimiRuntimeGenerationScenario =
  | {
    readonly kind: 'image';
    readonly prompt: string;
    readonly negativePrompt?: string;
    readonly count?: number;
    readonly size?: string;
    readonly aspectRatio?: string;
    readonly quality?: string;
    readonly style?: string;
    readonly seed?: string | number | bigint;
    readonly inputs?: readonly NimiMediaInputItem[];
    readonly complexity?: '' | 'low' | 'medium' | 'high';
    readonly background?: '' | NimiImageBackground;
    readonly outputFormat?: '' | 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';
    readonly frameCount?: number;
    readonly frameDurationMs?: number;
    readonly strength?: number;
  }
  | {
    readonly kind: 'video';
    readonly mode: 't2v' | 'i2v-first-frame' | 'i2v-first-last' | 'i2v-reference';
    readonly prompt?: string;
    readonly negativePrompt?: string;
    readonly inputs?: readonly NimiMediaInputItem[];
    readonly options?: NimiRuntimeVideoGenerationOptions;
  }
  | {
    readonly kind: 'speech-synthesize';
    readonly text: string;
    readonly voiceRef?: VoiceReference;
    readonly language?: string;
    readonly audioFormat?: string;
    readonly sampleRateHz?: number;
    readonly speed?: number;
    readonly pitch?: number;
    readonly volume?: number;
    readonly emotion?: string;
    readonly timingMode?: 'unspecified' | 'none' | 'word' | 'char';
    readonly inputs?: readonly NimiMediaInputItem[];
  }
  | {
    readonly kind: 'speech-transcribe';
    readonly mimeType: string;
    readonly inputs: readonly NimiMediaInputItem[];
    readonly language?: string;
    readonly timestamps?: boolean;
    readonly diarization?: boolean;
    readonly speakerCount?: number;
    readonly prompt?: string;
    readonly responseFormat?: string;
  }
  | {
    readonly kind: 'runtime';
    readonly scenarioType: ScenarioType;
    readonly spec: ScenarioSpec;
  };

export interface NimiRuntimeVideoGenerationOptions {
  readonly resolution?: string;
  readonly ratio?: string;
  readonly durationSeconds?: number;
  readonly frames?: number;
  readonly fps?: number;
  readonly seed?: string | number | bigint;
  readonly cameraFixed?: boolean;
  readonly watermark?: boolean;
  readonly generateAudio?: boolean;
  readonly draft?: boolean;
  readonly serviceTier?: string;
  readonly executionExpiresAfterSeconds?: number;
  readonly returnLastFrame?: boolean;
}

export function createNimiImageGenerationScenario(
  input: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'image' }>,
): NimiRuntimeGenerationScenario {
  return input;
}

export function createNimiVideoGenerationScenario(
  input: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'video' }>,
): NimiRuntimeGenerationScenario {
  return input;
}

export function createNimiSpeechSynthesisScenario(
  input: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'speech-synthesize' }>,
): NimiRuntimeGenerationScenario {
  return input;
}

export function createNimiSpeechTranscriptionScenario(
  input: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'speech-transcribe' }>,
): NimiRuntimeGenerationScenario {
  return input;
}

export function toRuntimeScenario(scenario: NimiRuntimeGenerationScenario): {
  readonly scenarioType: ScenarioType;
  readonly spec: ScenarioSpec;
} {
  if (scenario.kind === 'runtime') {
    if (scenario.scenarioType === ScenarioType.UNSPECIFIED || scenario.spec.spec.oneofKind === undefined) {
      throw generationScenarioError(
        'SDK_GENERATION_SCENARIO_INVALID',
        'Runtime generation scenario requires an explicit Runtime scenario type and spec',
        'provide_runtime_scenario_spec',
      );
    }
    return { scenarioType: scenario.scenarioType, spec: scenario.spec };
  }
  if (scenario.kind === 'image') {
    return {
      scenarioType: ScenarioType.IMAGE_GENERATE,
      spec: {
        spec: {
          oneofKind: 'imageGenerate',
          imageGenerate: toRuntimeImageGenerationSpec(scenario),
        },
      },
    };
  }
  if (scenario.kind === 'video') {
    return {
      scenarioType: ScenarioType.VIDEO_GENERATE,
      spec: {
        spec: {
          oneofKind: 'videoGenerate',
          videoGenerate: toRuntimeVideoGenerationSpec(scenario),
        },
      },
    };
  }
  if (scenario.kind === 'speech-synthesize') {
    return {
      scenarioType: ScenarioType.SPEECH_SYNTHESIZE,
      spec: {
        spec: {
          oneofKind: 'speechSynthesize',
          speechSynthesize: toRuntimeSpeechSynthesizeSpec(scenario),
        },
      },
    };
  }
  return {
    scenarioType: ScenarioType.SPEECH_TRANSCRIBE,
    spec: {
      spec: {
        oneofKind: 'speechTranscribe',
        speechTranscribe: toRuntimeSpeechTranscribeSpec(scenario),
      },
    },
  };
}

function toRuntimeImageGenerationSpec(
  input: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'image' }>,
): ImageGenerateScenarioSpec {
  const complexity = normalizeScenarioText(input.complexity);
  const background = input.background === undefined ? '' : input.background;
  const outputFormat = normalizeScenarioText(input.outputFormat);
  const frameCount = normalizeOptionalFiniteNumber(input.frameCount, 'image frame count');
  const frameDurationMs = normalizeOptionalFiniteNumber(input.frameDurationMs, 'image frame duration');
  if (!['', 'low', 'medium', 'high'].includes(complexity) || !['', 'png', 'jpeg', 'webp', 'gif', 'svg'].includes(outputFormat)
    || (background !== '' && !isNimiImageBackground(background))
    || (frameCount !== undefined && (!Number.isInteger(frameCount) || frameCount < 2 || frameCount > 16))
    || (frameDurationMs !== undefined && (!Number.isInteger(frameDurationMs) || frameDurationMs < 20 || frameDurationMs > 2000))
    || ((frameCount !== undefined || frameDurationMs !== undefined) && outputFormat !== 'gif')) {
    throw generationScenarioError('SDK_GENERATION_SCENARIO_INVALID', 'Image render controls are invalid', 'use_valid_image_controls');
  }
  const strength = normalizeOptionalFiniteNumber(input.strength, 'image strength');
  const inputs = toRuntimeGenerationInputs(input.inputs, 'image');
  return {
    prompt: requireScenarioText(input.prompt, 'image generation prompt is required', 'provide_image_generation_prompt'),
    negativePrompt: normalizeScenarioText(input.negativePrompt),
    n: input.count,
    size: normalizeScenarioText(input.size),
    aspectRatio: normalizeScenarioText(input.aspectRatio),
    quality: normalizeScenarioText(input.quality),
    style: normalizeScenarioText(input.style),
    seed: normalizeOptionalScenarioInt64(input.seed),
    strength,
    complexity,
    outputFormat,
    background,
    frameCount,
    frameDurationMs,
    inputs,
  };
}

function toRuntimeVideoGenerationSpec(
  input: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'video' }>,
): VideoGenerateScenarioSpec {
  const mode = toRuntimeVideoMode(input.mode);
  const prompt = mode === VideoMode.T2V
    ? requireScenarioText(input.prompt, 'text-to-video generation requires prompt', 'provide_video_generation_prompt')
    : normalizeScenarioText(input.prompt);
  return {
    prompt,
    negativePrompt: normalizeScenarioText(input.negativePrompt),
    mode,
    options: toRuntimeVideoGenerationOptions(input.options),
    inputs: toRuntimeGenerationInputs(input.inputs),
  };
}

function toRuntimeSpeechSynthesizeSpec(
  input: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'speech-synthesize' }>,
): SpeechSynthesizeScenarioSpec {
  return {
    text: requireScenarioText(input.text, 'speech synthesis requires text', 'provide_speech_text'),
    language: normalizeScenarioText(input.language),
    audioFormat: normalizeScenarioText(input.audioFormat),
    sampleRateHz: input.sampleRateHz,
    speed: input.speed,
    pitch: input.pitch,
    volume: input.volume,
    emotion: normalizeScenarioText(input.emotion),
    voiceRef: input.voiceRef,
    timingMode: toRuntimeSpeechTimingMode(input.timingMode),
    voiceRenderHints: undefined,
    inputs: toRuntimeGenerationInputs(input.inputs, 'audio'),
  };
}

function toRuntimeSpeechTranscribeSpec(
  input: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'speech-transcribe' }>,
): SpeechTranscribeScenarioSpec {
  const inputs = toRuntimeGenerationInputs(input.inputs, 'audio');
  if (inputs.length === 0) {
    throw generationScenarioError(
      'SDK_GENERATION_AUDIO_SOURCE_INVALID',
      'speech transcription requires MediaInputItem audio inputs',
      'provide_audio_source',
    );
  }
  return {
    mimeType: requireScenarioText(input.mimeType, 'speech transcription requires mimeType', 'provide_transcription_mime_type'),
    language: normalizeScenarioText(input.language),
    timestamps: input.timestamps,
    diarization: input.diarization,
    speakerCount: input.speakerCount,
    prompt: normalizeScenarioText(input.prompt),
    responseFormat: normalizeScenarioText(input.responseFormat),
    inputs,
  };
}

function toRuntimeGenerationInputs(
  inputs: readonly NimiMediaInputItem[] | undefined,
  defaultMediaKind?: 'image' | 'audio',
) {
  if (inputs === undefined) {
    return [];
  }
  if (!Array.isArray(inputs)) {
    throw generationScenarioError('SDK_GENERATION_SCENARIO_INVALID', 'Scenario inputs must be an array of MediaInputItem', 'provide_valid_media_input_item');
  }
  return inputs.map((item) => toRuntimeMediaInputItem(item, {
    defaultMediaKind,
    fail: (detail) => {
      throw generationScenarioError('SDK_GENERATION_SCENARIO_INVALID', detail, 'provide_valid_media_input_item');
    },
  }));
}

function toRuntimeVideoGenerationOptions(
  input: NimiRuntimeVideoGenerationOptions | undefined,
): VideoGenerationOptions {
  return {
    resolution: normalizeScenarioText(input?.resolution),
    ratio: normalizeScenarioText(input?.ratio),
    durationSeconds: input?.durationSeconds,
    frames: input?.frames,
    fps: input?.fps,
    seed: normalizeOptionalScenarioInt64(input?.seed),
    cameraFixed: input?.cameraFixed,
    watermark: input?.watermark,
    generateAudio: input?.generateAudio,
    draft: input?.draft,
    serviceTier: normalizeScenarioText(input?.serviceTier),
    executionExpiresAfterSeconds: Number(input?.executionExpiresAfterSeconds ?? 0),
    returnLastFrame: input?.returnLastFrame,
  };
}

function toRuntimeVideoMode(mode: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'video' }>['mode']): VideoMode {
  if (mode === 't2v') return VideoMode.T2V;
  if (mode === 'i2v-first-frame') return VideoMode.I2V_FIRST_FRAME;
  if (mode === 'i2v-first-last') return VideoMode.I2V_FIRST_LAST;
  return VideoMode.I2V_REFERENCE;
}

function toRuntimeSpeechTimingMode(
  mode: Extract<NimiRuntimeGenerationScenario, { readonly kind: 'speech-synthesize' }>['timingMode'],
): SpeechTimingMode {
  if (mode === 'none') return SpeechTimingMode.NONE;
  if (mode === 'word') return SpeechTimingMode.WORD;
  if (mode === 'char') return SpeechTimingMode.CHAR;
  return SpeechTimingMode.UNSPECIFIED;
}

function normalizeOptionalScenarioInt64(value: string | number | bigint | undefined): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) {
    throw generationScenarioError(
      'SDK_GENERATION_INT64_INVALID',
      `Runtime generation int64 field must be an integer string, got ${text}`,
      'provide_integer_generation_value',
    );
  }
  return text;
}

function requireScenarioText(value: unknown, message: string, actionHint: string): string {
  const text = normalizeScenarioText(value);
  if (!text) {
    throw generationScenarioError('SDK_GENERATION_FIELD_REQUIRED', message, actionHint);
  }
  return text;
}

function normalizeScenarioText(value: unknown): string {
  return String(value ?? '').trim();
}

function normalizeOptionalFiniteNumber(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw generationScenarioError(
      'SDK_GENERATION_SCENARIO_INVALID',
      `${label} must be a finite number`,
      'provide_finite_image_strength',
    );
  }
  return value;
}

function generationScenarioError(code: string, message: string, actionHint: string): Error {
  return createNimiError({
    message,
    code,
    reasonCode: code,
    actionHint,
    source: 'sdk',
  });
}
