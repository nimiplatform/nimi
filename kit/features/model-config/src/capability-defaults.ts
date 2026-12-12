import type { NimiJsonObject } from '@nimiplatform/kit/core/sdk-contract';

export type CapabilityDefaultField = {
  readonly key: string;
  readonly kind: 'number' | 'integer' | 'string' | 'boolean' | 'string-list' | 'object';
  readonly fields?: readonly CapabilityDefaultField[];
};

const number = (key: string): CapabilityDefaultField => ({ key, kind: 'number' });
const integer = (key: string): CapabilityDefaultField => ({ key, kind: 'integer' });
const string = (key: string): CapabilityDefaultField => ({ key, kind: 'string' });
const boolean = (key: string): CapabilityDefaultField => ({ key, kind: 'boolean' });
const stringList = (key: string): CapabilityDefaultField => ({ key, kind: 'string-list' });
const object = (
  key: string,
  fields: readonly CapabilityDefaultField[],
): CapabilityDefaultField => ({ key, kind: 'object', fields });

/** Runtime AIConfig defaults allowlist projected as typed fields. */
export const CAPABILITY_DEFAULT_FIELDS: Readonly<Record<string, readonly CapabilityDefaultField[]>> = Object.freeze({
  'text.generate': Object.freeze([
    number('temperature'),
    number('topP'),
    integer('topK'),
    integer('maxTokens'),
    number('presencePenalty'),
    number('frequencyPenalty'),
    integer('seed'),
    stringList('stop'),
    object('reasoning', [string('activation'), string('effort')]),
  ]),
  'image.generate': Object.freeze([
    string('negative_prompt'),
    integer('n'),
    string('size'),
    string('aspect_ratio'),
    string('quality'),
    string('style'),
    integer('seed'),
    string('response_format'),
    string('background'),
    string('output_format'),
  ]),
  'video.generate': Object.freeze([
    string('negative_prompt'),
    object('options', Object.freeze([
      string('resolution'),
      string('ratio'),
      integer('durationSeconds'),
      integer('frames'),
      integer('fps'),
      integer('seed'),
      boolean('cameraFixed'),
      boolean('watermark'),
      boolean('generateAudio'),
      boolean('draft'),
      string('serviceTier'),
      integer('executionExpiresAfterSeconds'),
      boolean('returnLastFrame'),
    ])),
  ]),
  'audio.synthesize': Object.freeze([
    string('language'),
    string('audio_format'),
    integer('sample_rate_hz'),
    number('speed'),
    number('pitch'),
    number('volume'),
    string('emotion'),
    string('timing_mode'),
    object('voice_render_hints', Object.freeze([
      number('stability'),
      number('similarity_boost'),
      number('style'),
      boolean('use_speaker_boost'),
      number('speed'),
    ])),
  ]),
  'audio.transcribe': Object.freeze([
    string('mime_type'),
    string('language'),
    boolean('timestamps'),
    boolean('diarization'),
    integer('speaker_count'),
    string('prompt'),
    string('response_format'),
  ]),
});

function recordValue(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function sanitizeFields(
  source: Readonly<Record<string, unknown>>,
  fields: readonly CapabilityDefaultField[],
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    const value = source[field.key];
    if (field.kind === 'object') {
      const nestedSource = recordValue(value);
      if (!nestedSource) continue;
      const nested = sanitizeFields(nestedSource, field.fields || []);
      if (Object.keys(nested).length > 0) result[field.key] = nested;
      continue;
    }
    if (field.kind === 'boolean') {
      if (typeof value === 'boolean') result[field.key] = value;
      continue;
    }
    if (field.kind === 'number' || field.kind === 'integer') {
      if (typeof value === 'number' && Number.isFinite(value) && (
        field.kind !== 'integer' || Number.isInteger(value)
      )) result[field.key] = value;
      continue;
    }
    if (field.kind === 'string') {
      if (typeof value === 'string' && value.trim()) result[field.key] = value.trim();
      continue;
    }
    if (Array.isArray(value)) {
      const entries = value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean);
      if (entries.length > 0) result[field.key] = entries;
    }
  }
  return result;
}

export function capabilityDefaultFields(
  capabilityContract: string,
): readonly CapabilityDefaultField[] | null {
  return CAPABILITY_DEFAULT_FIELDS[capabilityContract] || null;
}

// Use the editor's field names for both the initial draft and dirty comparison.
// Runtime accepts either spelling, including existing wire-format preferences.
export function normalizeCapabilityDefaultNames(capabilityContract: string, source: NimiJsonObject): NimiJsonObject {
  const names: Readonly<Record<string, string>> = capabilityContract === 'text.generate'
    ? { top_p: 'topP', top_k: 'topK', max_tokens: 'maxTokens', presence_penalty: 'presencePenalty', frequency_penalty: 'frequencyPenalty' }
    : capabilityContract === 'image.generate'
      ? { negativePrompt: 'negative_prompt', aspectRatio: 'aspect_ratio', outputFormat: 'output_format' }
      : {};
  const normalized = { ...source };
  for (const [key, field] of Object.entries(names)) {
    if (source[key] === undefined) continue;
    if (source[field] === undefined) normalized[field] = source[key];
    delete normalized[key];
  }
  return normalized;
}

export function sanitizeCapabilityDefaults(
  capabilityContract: string,
  source: NimiJsonObject | undefined,
): NimiJsonObject {
  const fields = capabilityDefaultFields(capabilityContract);
  if (!fields) return {};
  return sanitizeFields(recordValue(source) || {}, fields) as NimiJsonObject;
}
