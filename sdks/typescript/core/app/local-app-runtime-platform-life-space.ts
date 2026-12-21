import {
  asRecord,
  assertExactKeys,
  assertExactProjectionKeys,
  canonicalString,
  decimalCursor,
  localAppError,
  localAppProjectionError,
  projectTimestamp,
} from './local-app-runtime-platform-validation.js';
import type { NimiLocalAppAgentHandle } from './local-app-agent-selector.js';

export type HabitatDaypart = 'morning' | 'day' | 'dusk' | 'night';


export type HabitatSocialMode = 'solo' | 'co_present' | 'shared_invite';

export type HabitatParameterCondition = Readonly<{
  readonly parameterKey: string;
  readonly allowedValues: readonly string[];
}>;

export type HabitatParameterOption = Readonly<{
  readonly value: string;
  readonly label: string;
  readonly summary: string;
}>;

export type HabitatParameterSpec = Readonly<{
  readonly key: string;
  readonly label: string;
  readonly defaultValue: string;
  readonly options: readonly HabitatParameterOption[];
}>;

export type HabitatPersonalQuarterSpec = Readonly<{
  readonly id: 'personal-quarter';
  readonly name: string;
  readonly sensoryTraits: string;
}>;

export type HabitatPlaceSpec = Readonly<{
  readonly id: string;
  readonly name: string;
  readonly archetype: string;
  readonly indoor: boolean;
  readonly sensoryTraits: string;
  readonly openWhen: readonly HabitatParameterCondition[];
}>;

export type HabitatActivitySpec = Readonly<{
  readonly id: string;
  readonly name: string;
  readonly placeIds: readonly string[];
  readonly socialMode: HabitatSocialMode;
  readonly allowedDayparts: readonly HabitatDaypart[];
  readonly when: readonly HabitatParameterCondition[];
  readonly minDurationMinutes: number;
  readonly maxDurationMinutes: number;
  readonly sceneHint: string;
}>;

export type HabitatEventPresetSpec = Readonly<{
  readonly id: string;
  readonly sceneryKind: string;
  readonly label: string;
  readonly description: string;
  readonly placeId: string | null;
  readonly defaultDurationMinutes: number;
}>;

export type HabitatSpecV1 = Readonly<{
  readonly schemaVersion: '1.0';
  readonly habitatId: string;
  readonly title: string;
  readonly themeTag: string;
  readonly backdropSummary: string;
  readonly personalQuarter: HabitatPersonalQuarterSpec;
  readonly places: readonly HabitatPlaceSpec[];
  readonly activities: readonly HabitatActivitySpec[];
  readonly parameters: readonly HabitatParameterSpec[];
  readonly eventPresets: readonly HabitatEventPresetSpec[];
}>;

export type NimiLifeSpaceTime = Readonly<{ seconds: string; nanos: number }>;

export type NimiLifeSpaceActiveEvent = Readonly<{
  readonly eventId: string;
  readonly slot: 'preset' | 'custom';
  readonly sceneryKind: string;
  readonly label: string;
  readonly description: string;
  readonly placeId: string | null;
  readonly startsAt: NimiLifeSpaceTime;
  readonly expiresAt: NimiLifeSpaceTime;
}>;

export type NimiLifeSpaceFrame = Readonly<{
  readonly activityId: string;
  readonly title: string;
  readonly habitatActivationId: string;
  readonly habitatId: string;
  readonly habitatTitle: string;
  readonly placeId: string;
  readonly placeLabel: string;
  readonly startsAt: NimiLifeSpaceTime;
  readonly endsAt: NimiLifeSpaceTime | null;
  readonly interaction: boolean;
}>;

export type NimiLifeSpaceResident = Readonly<{
  readonly agentHandle: NimiLocalAppAgentHandle;
  readonly displayName: string;
  readonly solitary: boolean;
  readonly current: NimiLifeSpaceFrame | null;
  readonly recent: NimiLifeSpaceFrame | null;
  readonly next: NimiLifeSpaceFrame | null;
}>;

export type NimiLifeSpacePlaceOccupancy = Readonly<{
  readonly placeId: string;
  readonly agentHandles: readonly string[];
}>;

export type NimiLifeSpaceSharedState =
  | 'invited'
  | 'accepted'
  | 'active'
  | 'completed'
  | 'declined'
  | 'expired'
  | 'invalidated'
  | 'relocated'
  | 'relocated_partial'
  | 'missed'
  | 'interrupted'
  | 'unanswered'
  | 'unavailable';

export type NimiLifeSpaceSharedActivity = Readonly<{
  readonly activityRef: string;
  readonly habitatActivationId: string;
  readonly habitatId: string;
  readonly habitatTitle: string;
  readonly initiatorHandle: string;
  readonly recipientHandle: string;
  readonly placeId: string;
  readonly placeLabel: string;
  readonly activityId: string;
  readonly activityLabel: string;
  readonly state: NimiLifeSpaceSharedState;
  readonly startsAt: NimiLifeSpaceTime | null;
  readonly endsAt: NimiLifeSpaceTime | null;
  readonly acceptedAt: NimiLifeSpaceTime | null;
}>;

export type NimiLifeSpaceRelocationSummary = Readonly<{
  readonly fromHabitatId: string;
  readonly fromHabitatTitle: string;
  readonly toHabitatId: string;
  readonly toHabitatTitle: string;
  readonly relocatedAt: NimiLifeSpaceTime;
}>;

export type NimiLifeSpaceSnapshot = Readonly<{
  readonly revision: string;
  readonly observedAt: NimiLifeSpaceTime;
  readonly habitatActivationId: string;
  readonly contentDigest: string;
  readonly timezone: string;
  readonly publicParticipation: boolean;
  readonly habitat: HabitatSpecV1;
  readonly parameterValues: Readonly<Record<string, string>>;
  readonly openPlaceIds: readonly string[];
  readonly activeEvents: readonly NimiLifeSpaceActiveEvent[];
  readonly lastRelocation: NimiLifeSpaceRelocationSummary | null;
  readonly residents: readonly NimiLifeSpaceResident[];
  readonly occupancy: readonly NimiLifeSpacePlaceOccupancy[];
  readonly sharedActivities: readonly NimiLifeSpaceSharedActivity[];
}>;

export type NimiLifeSpaceEventMutation =
  | { readonly kind: 'trigger-preset'; readonly presetId: string; readonly durationMinutes?: number }
  | {
      readonly kind: 'put-custom';
      readonly sceneryKind: string;
      readonly label: string;
      readonly description: string;
      readonly placeId?: string | null;
      readonly durationMinutes: number;
    }
  | { readonly kind: 'clear-event'; readonly eventId: string };

export type NimiLifeSpaceUpdateIntent =
  | {
      readonly kind: 'activate-habitat';
      readonly habitat: HabitatSpecV1;
      readonly initialParameters?: Readonly<Record<string, string>>;
      readonly timezone?: string;
    }
  | {
      readonly kind: 'apply-tuning';
      readonly parameters?: Readonly<Record<string, string>>;
      readonly event?: NimiLifeSpaceEventMutation;
    }
  | { readonly kind: 'set-public-participation'; readonly enabled: boolean }
  | { readonly kind: 'set-solitude'; readonly agentHandle: string; readonly solitary: boolean }
  | { readonly kind: 'set-timezone'; readonly timezone: string };

export type NimiLifeSpaceSettingsUpdate = Readonly<{
  readonly expectedRevision: string;
  readonly intent: NimiLifeSpaceUpdateIntent;
}>;

export type NimiLifeSpaceMutationAck = Readonly<{
  readonly revision: string;
  readonly habitatActivationId: string;
  readonly habitatId: string;
  readonly habitatTitle: string;
  readonly contentDigest: string;
  readonly timezone: string;
  readonly publicParticipation: boolean;
  readonly parameterValues: Readonly<Record<string, string>>;
  readonly openPlaceIds: readonly string[];
  readonly activeEvents: readonly NimiLifeSpaceActiveEvent[];
}>;

export type NimiLocalAppLifeSpaceShell = Readonly<{
  snapshot: () => Promise<unknown>;
  update: (input: NimiLifeSpaceSettingsUpdate) => Promise<unknown>;
}>;

export type NimiLocalAppLifeSpaceClient = Readonly<{
  snapshot: () => Promise<NimiLifeSpaceSnapshot>;
  update: (input: NimiLifeSpaceSettingsUpdate) => Promise<NimiLifeSpaceMutationAck>;
}>;

const utf8Encoder = new TextEncoder();

const HABITAT_DAYPARTS = new Set<HabitatDaypart>(['morning', 'day', 'dusk', 'night']);
const HABITAT_SOCIAL_MODES = new Set<HabitatSocialMode>(['solo', 'co_present', 'shared_invite']);
const LIFE_SPACE_SHARED_STATES = new Set<NimiLifeSpaceSharedState>([
  'invited', 'accepted', 'active', 'completed',
  'declined', 'expired', 'invalidated',
  'relocated', 'relocated_partial',
  'missed', 'interrupted', 'unanswered', 'unavailable',
]);

const NAMESPACED_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/u;
const LOCAL_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SHORT_NOUN_FORBIDDEN_RE = /[\u0000-\u001f\u007f.!?。！？;；:：\r\n\t<>[\]{}]/u;
const DISPLAY_SUMMARY_FORBIDDEN_RE = /[\u0000-\u001f\u007f]/u;
const BACKDROP_FORBIDDEN_RE = /[\u0000-\u0009\u000b-\u001f\u007f]/u;
const AGENT_HANDLE_RE = /^agent_ref_[\w-]{43}$/u;

function failMode(isInput: boolean, field: string): never {
  if (isInput) {
    localAppError(`Invalid LifeSpace input field: ${field}.`, 'SDK_LOCAL_APP_INPUT_INVALID', 'fix_life_space_input');
  }
  return localAppProjectionError(field);
}

function codePoints(value: string): number {
  return [...value].length;
}

function utf8Bytes(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function checkRevision(value: unknown, isInput: boolean): string {
  if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value) || value.length > 20
    || (value.length === 20 && value > '18446744073709551615')) {
    failMode(isInput, 'LifeSpace revision');
  }
  return decimalCursor(value, 'LifeSpace revision');
}

function checkBoolean(value: unknown, field: string, isInput: boolean): boolean {
  if (typeof value !== 'boolean') failMode(isInput, field);
  return value;
}

function checkIntRange(value: unknown, min: number, max: number, field: string, isInput: boolean): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    failMode(isInput, field);
  }
  return value;
}

function checkNamespacedId(value: unknown, field: string, isInput: boolean): string {
  if (typeof value !== 'string' || value.length < 3 || value.length > 64 || !NAMESPACED_ID_RE.test(value)) {
    failMode(isInput, field);
  }
  return value;
}

function checkLocalSlug(value: unknown, field: string, isInput: boolean): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 32 || !LOCAL_SLUG_RE.test(value)) {
    failMode(isInput, field);
  }
  return value;
}

function checkShortNounLabel(value: unknown, field: string, isInput: boolean): string {
  if (typeof value !== 'string' || value.trim() !== value || !value
    || SHORT_NOUN_FORBIDDEN_RE.test(value) || codePoints(value) > 16 || utf8Bytes(value) > 48) {
    failMode(isInput, field);
  }
  return value;
}

function checkDisplaySummary(value: unknown, field: string, isInput: boolean, allowEmpty = true): string {
  if (typeof value !== 'string') failMode(isInput, field);
  if (value === '') {
    if (!allowEmpty) failMode(isInput, field);
    return '';
  }
  if (value.trim() !== value || DISPLAY_SUMMARY_FORBIDDEN_RE.test(value)
    || codePoints(value) > 120 || utf8Bytes(value) > 480) {
    failMode(isInput, field);
  }
  return value;
}

function checkBackdropProse(value: unknown, field: string, isInput: boolean): string {
  if (typeof value !== 'string' || value.trim() !== value || !value
    || BACKDROP_FORBIDDEN_RE.test(value) || codePoints(value) > 240 || utf8Bytes(value) > 960) {
    failMode(isInput, field);
  }
  return value;
}

function checkTimezone(value: unknown, field: string, isInput: boolean): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length < 1 || value.length > 64
    || /[\u0000-\u0020\u007f-\uffff]/u.test(value)) {
    failMode(isInput, field);
  }
  return value;
}

function checkEnum<T extends string>(value: unknown, allowed: ReadonlySet<T>, field: string, isInput: boolean): T {
  if (typeof value !== 'string' || !allowed.has(value as T)) failMode(isInput, field);
  return value as T;
}

function checkExactObject(value: unknown, keys: readonly string[], field: string, isInput: boolean): Record<string, unknown> {
  if (isInput) {
    const record = asRecord(value);
    if (!record) failMode(true, field);
    assertExactKeys(record, keys, field);
    for (const key of keys) {
      if (!(key in record)) failMode(true, `${field}.${key}`);
    }
    return record;
  }
  assertExactProjectionKeys(value, keys, field);
  return value;
}

function checkArray<T>(
  value: unknown,
  min: number,
  max: number,
  field: string,
  isInput: boolean,
  item: (entry: unknown, index: number) => T,
): readonly T[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) failMode(isInput, field);
  return Object.freeze(value.map((entry, index) => item(entry, index)));
}

function checkConditions(
  value: unknown,
  paramOptions: ReadonlyMap<string, ReadonlySet<string>>,
  field: string,
  isInput: boolean,
): readonly HabitatParameterCondition[] {
  const seenKeys = new Set<string>();
  return checkArray(value, 0, 4, field, isInput, (entry) => {
    const record = checkExactObject(entry, ['parameterKey', 'allowedValues'], field, isInput);
    const parameterKey = checkLocalSlug(record.parameterKey, `${field}.parameterKey`, isInput);
    const allowedSet = paramOptions.get(parameterKey);
    if (!allowedSet || seenKeys.has(parameterKey)) failMode(isInput, `${field}.parameterKey`);
    seenKeys.add(parameterKey);
    const seenVals = new Set<string>();
    const allowedValues = checkArray(record.allowedValues, 1, 5, `${field}.allowedValues`, isInput, (rawVal) => {
      const val = checkLocalSlug(rawVal, `${field}.allowedValues`, isInput);
      if (!allowedSet.has(val) || seenVals.has(val)) failMode(isInput, `${field}.allowedValues`);
      seenVals.add(val);
      return val;
    });
    return Object.freeze({ parameterKey, allowedValues });
  });
}

// @nimi-authority: rule.nimi.runtime.agent-life.life-space-settings
// @nimi-authority: rule.nimi.sdks.feature-clients.life-space
export function validateHabitatSpecV1(value: unknown, isInput = true): HabitatSpecV1 {
  const root = checkExactObject(
    value,
    [
      'schemaVersion', 'habitatId', 'title', 'themeTag', 'backdropSummary',
      'personalQuarter', 'places', 'activities', 'parameters', 'eventPresets',
    ],
    'HabitatSpecV1',
    isInput,
  );
  if (root.schemaVersion !== '1.0') failMode(isInput, 'HabitatSpecV1.schemaVersion');
  if (isInput) {
    const encoded = JSON.stringify(root);
    if (typeof encoded !== 'string' || utf8Bytes(encoded) > 16_384) {
      failMode(true, 'HabitatSpecV1 byte size');
    }
  }
  const habitatId = checkNamespacedId(root.habitatId, 'HabitatSpecV1.habitatId', isInput);
  const title = checkShortNounLabel(root.title, 'HabitatSpecV1.title', isInput);
  const themeTag = checkLocalSlug(root.themeTag, 'HabitatSpecV1.themeTag', isInput);
  const backdropSummary = checkBackdropProse(root.backdropSummary, 'HabitatSpecV1.backdropSummary', isInput);

  const pqRec = checkExactObject(root.personalQuarter, ['id', 'name', 'sensoryTraits'], 'HabitatSpecV1.personalQuarter', isInput);
  if (pqRec.id !== 'personal-quarter') failMode(isInput, 'HabitatSpecV1.personalQuarter.id');
  const personalQuarter: HabitatPersonalQuarterSpec = Object.freeze({
    id: 'personal-quarter',
    name: checkShortNounLabel(pqRec.name, 'HabitatSpecV1.personalQuarter.name', isInput),
    sensoryTraits: checkDisplaySummary(pqRec.sensoryTraits, 'HabitatSpecV1.personalQuarter.sensoryTraits', isInput),
  });

  const paramOptions = new Map<string, ReadonlySet<string>>();
  const parameters = checkArray(root.parameters, 0, 4, 'HabitatSpecV1.parameters', isInput, (entry) => {
    const rec = checkExactObject(entry, ['key', 'label', 'defaultValue', 'options'], 'HabitatParameterSpec', isInput);
    const key = checkLocalSlug(rec.key, 'HabitatParameterSpec.key', isInput);
    if (paramOptions.has(key)) failMode(isInput, 'HabitatParameterSpec.key');
    const label = checkShortNounLabel(rec.label, 'HabitatParameterSpec.label', isInput);
    const optionValues = new Set<string>();
    const options = checkArray(rec.options, 2, 5, 'HabitatParameterSpec.options', isInput, (optEntry) => {
      const optRec = checkExactObject(optEntry, ['value', 'label', 'summary'], 'HabitatParameterOption', isInput);
      const optValue = checkLocalSlug(optRec.value, 'HabitatParameterOption.value', isInput);
      if (optionValues.has(optValue)) failMode(isInput, 'HabitatParameterOption.value');
      optionValues.add(optValue);
      return Object.freeze({
        value: optValue,
        label: checkShortNounLabel(optRec.label, 'HabitatParameterOption.label', isInput),
        summary: checkDisplaySummary(optRec.summary, 'HabitatParameterOption.summary', isInput),
      });
    });
    const defaultValue = checkLocalSlug(rec.defaultValue, 'HabitatParameterSpec.defaultValue', isInput);
    if (!optionValues.has(defaultValue)) failMode(isInput, 'HabitatParameterSpec.defaultValue');
    paramOptions.set(key, optionValues);
    return Object.freeze({ key, label, defaultValue, options });
  });

  const placeIdsSet = new Set<string>();
  const places = checkArray(root.places, 1, 8, 'HabitatSpecV1.places', isInput, (entry) => {
    const rec = checkExactObject(entry, ['id', 'name', 'archetype', 'indoor', 'sensoryTraits', 'openWhen'], 'HabitatPlaceSpec', isInput);
    const id = checkLocalSlug(rec.id, 'HabitatPlaceSpec.id', isInput);
    if (id === 'personal-quarter' || placeIdsSet.has(id)) failMode(isInput, 'HabitatPlaceSpec.id');
    placeIdsSet.add(id);
    return Object.freeze({
      id,
      name: checkShortNounLabel(rec.name, 'HabitatPlaceSpec.name', isInput),
      archetype: checkLocalSlug(rec.archetype, 'HabitatPlaceSpec.archetype', isInput),
      indoor: checkBoolean(rec.indoor, 'HabitatPlaceSpec.indoor', isInput),
      sensoryTraits: checkDisplaySummary(rec.sensoryTraits, 'HabitatPlaceSpec.sensoryTraits', isInput),
      openWhen: checkConditions(rec.openWhen, paramOptions, 'HabitatPlaceSpec.openWhen', isInput),
    });
  });

  const activityIdsSet = new Set<string>();
  let hasAllDayPersonalFallback = false;
  const activities = checkArray(root.activities, 2, 24, 'HabitatSpecV1.activities', isInput, (entry) => {
    const rec = checkExactObject(
      entry,
      ['id', 'name', 'placeIds', 'socialMode', 'allowedDayparts', 'when', 'minDurationMinutes', 'maxDurationMinutes', 'sceneHint'],
      'HabitatActivitySpec',
      isInput,
    );
    const id = checkLocalSlug(rec.id, 'HabitatActivitySpec.id', isInput);
    if (activityIdsSet.has(id)) failMode(isInput, 'HabitatActivitySpec.id');
    activityIdsSet.add(id);
    const seenPlaces = new Set<string>();
    const placeIds = checkArray(rec.placeIds, 1, 4, 'HabitatActivitySpec.placeIds', isInput, (rawPlace) => {
      const pid = checkLocalSlug(rawPlace, 'HabitatActivitySpec.placeIds', isInput);
      if ((pid !== 'personal-quarter' && !placeIdsSet.has(pid)) || seenPlaces.has(pid)) {
        failMode(isInput, 'HabitatActivitySpec.placeIds');
      }
      seenPlaces.add(pid);
      return pid;
    });
    const socialMode = checkEnum(rec.socialMode, HABITAT_SOCIAL_MODES, 'HabitatActivitySpec.socialMode', isInput);
    if (seenPlaces.has('personal-quarter') && (placeIds.length !== 1 || socialMode !== 'solo')) {
      failMode(isInput, 'HabitatActivitySpec.personalQuarterIsolation');
    }
    const seenDayparts = new Set<HabitatDaypart>();
    const allowedDayparts = checkArray(rec.allowedDayparts, 1, 4, 'HabitatActivitySpec.allowedDayparts', isInput, (rawDp) => {
      const dp = checkEnum(rawDp, HABITAT_DAYPARTS, 'HabitatActivitySpec.allowedDayparts', isInput);
      if (seenDayparts.has(dp)) failMode(isInput, 'HabitatActivitySpec.allowedDayparts');
      seenDayparts.add(dp);
      return dp;
    });
    const when = checkConditions(rec.when, paramOptions, 'HabitatActivitySpec.when', isInput);
    const minDurationMinutes = checkIntRange(rec.minDurationMinutes, 15, 240, 'HabitatActivitySpec.minDurationMinutes', isInput);
    const maxDurationMinutes = checkIntRange(rec.maxDurationMinutes, minDurationMinutes, 240, 'HabitatActivitySpec.maxDurationMinutes', isInput);
    const sceneHint = checkDisplaySummary(rec.sceneHint, 'HabitatActivitySpec.sceneHint', isInput);

    if (placeIds.length === 1 && placeIds[0] === 'personal-quarter'
      && socialMode === 'solo' && when.length === 0 && allowedDayparts.length === 4) {
      hasAllDayPersonalFallback = true;
    }

    return Object.freeze({
      id,
      name: checkShortNounLabel(rec.name, 'HabitatActivitySpec.name', isInput),
      placeIds,
      socialMode,
      allowedDayparts,
      when,
      minDurationMinutes,
      maxDurationMinutes,
      sceneHint,
    });
  });

  if (!hasAllDayPersonalFallback) {
    failMode(isInput, 'HabitatSpecV1.personalQuarterAllDayFallback');
  }

  const presetIdsSet = new Set<string>();
  const eventPresets = checkArray(root.eventPresets, 0, 8, 'HabitatSpecV1.eventPresets', isInput, (entry) => {
    const rec = checkExactObject(
      entry,
      ['id', 'sceneryKind', 'label', 'description', 'placeId', 'defaultDurationMinutes'],
      'HabitatEventPresetSpec',
      isInput,
    );
    const id = checkLocalSlug(rec.id, 'HabitatEventPresetSpec.id', isInput);
    if (presetIdsSet.has(id)) failMode(isInput, 'HabitatEventPresetSpec.id');
    presetIdsSet.add(id);
    let placeId: string | null = null;
    if (rec.placeId !== null) {
      const pid = checkLocalSlug(rec.placeId, 'HabitatEventPresetSpec.placeId', isInput);
      if (!placeIdsSet.has(pid)) failMode(isInput, 'HabitatEventPresetSpec.placeId');
      placeId = pid;
    }
    return Object.freeze({
      id,
      sceneryKind: checkLocalSlug(rec.sceneryKind, 'HabitatEventPresetSpec.sceneryKind', isInput),
      label: checkShortNounLabel(rec.label, 'HabitatEventPresetSpec.label', isInput),
      description: checkDisplaySummary(rec.description, 'HabitatEventPresetSpec.description', isInput),
      placeId,
      defaultDurationMinutes: checkIntRange(rec.defaultDurationMinutes, 30, 720, 'HabitatEventPresetSpec.defaultDurationMinutes', isInput),
    });
  });

  return Object.freeze({
    schemaVersion: '1.0',
    habitatId,
    title,
    themeTag,
    backdropSummary,
    personalQuarter,
    places,
    activities,
    parameters,
    eventPresets,
  });
}

function projectTimestampRequired(value: unknown, field: string): NimiLifeSpaceTime {
  const result = projectTimestamp(value, field);
  if (!result) localAppProjectionError(field);
  return Object.freeze(result);
}

function projectBoundedText(value: unknown, field: string, optional = false, maxBytes = 256): string {
  const result = canonicalString(value, field);
  if ((!optional && !result) || utf8Bytes(result) > maxBytes || result.includes('\0')) {
    localAppProjectionError(field);
  }
  return result;
}

function checkParameterRecord(
  value: unknown,
  field: string,
  isInput: boolean,
  maxEntries = 4,
): Readonly<Record<string, string>> {
  const record = asRecord(value);
  if (!record) failMode(isInput, field);
  const entries = Object.entries(record);
  if (entries.length > maxEntries) failMode(isInput, field);
  const out: Record<string, string> = {};
  for (const [key, rawVal] of entries) {
    out[checkLocalSlug(key, `${field}.key`, isInput)] = checkLocalSlug(rawVal, `${field}.${key}`, isInput);
  }
  return Object.freeze(out);
}

function projectActiveEvent(value: unknown): NimiLifeSpaceActiveEvent {
  assertExactProjectionKeys(
    value,
    ['eventId', 'slot', 'sceneryKind', 'label', 'description', 'placeId', 'startsAt', 'expiresAt'],
    'LifeSpace active event',
  );
  if (value.slot !== 'preset' && value.slot !== 'custom') localAppProjectionError('LifeSpace active event slot');
  return Object.freeze({
    eventId: projectBoundedText(value.eventId, 'LifeSpace eventId', false, 64),
    slot: value.slot,
    sceneryKind: checkLocalSlug(value.sceneryKind, 'LifeSpace sceneryKind', false),
    label: checkShortNounLabel(value.label, 'LifeSpace event label', false),
    description: checkDisplaySummary(value.description, 'LifeSpace event description', false),
    placeId: value.placeId === null ? null : checkLocalSlug(value.placeId, 'LifeSpace event placeId', false),
    startsAt: projectTimestampRequired(value.startsAt, 'LifeSpace event startsAt'),
    expiresAt: projectTimestampRequired(value.expiresAt, 'LifeSpace event expiresAt'),
  });
}

function projectFrame(value: unknown): NimiLifeSpaceFrame | null {
  if (value === null) return null;
  assertExactProjectionKeys(
    value,
    [
      'activityId', 'title', 'habitatActivationId', 'habitatId', 'habitatTitle',
      'placeId', 'placeLabel', 'startsAt', 'endsAt', 'interaction',
    ],
    'LifeSpace frame',
  );
  return Object.freeze({
    activityId: projectBoundedText(value.activityId, 'LifeSpace frame activityId', true, 64),
    title: projectBoundedText(value.title, 'LifeSpace frame title', false, 64),
    habitatActivationId: projectBoundedText(value.habitatActivationId, 'LifeSpace frame habitatActivationId', true, 64),
    habitatId: projectBoundedText(value.habitatId, 'LifeSpace frame habitatId', true, 64),
    habitatTitle: projectBoundedText(value.habitatTitle, 'LifeSpace frame habitatTitle', true, 64),
    placeId: projectBoundedText(value.placeId, 'LifeSpace frame placeId', true, 64),
    placeLabel: projectBoundedText(value.placeLabel, 'LifeSpace frame placeLabel', true, 64),
    startsAt: projectTimestampRequired(value.startsAt, 'LifeSpace frame startsAt'),
    endsAt: value.endsAt === null ? null : projectTimestampRequired(value.endsAt, 'LifeSpace frame endsAt'),
    interaction: checkBoolean(value.interaction, 'LifeSpace frame interaction', false),
  });
}

function projectRelocation(value: unknown): NimiLifeSpaceRelocationSummary | null {
  if (value === null) return null;
  assertExactProjectionKeys(
    value,
    ['fromHabitatId', 'fromHabitatTitle', 'toHabitatId', 'toHabitatTitle', 'relocatedAt'],
    'LifeSpace relocation summary',
  );
  return Object.freeze({
    fromHabitatId: projectBoundedText(value.fromHabitatId, 'LifeSpace fromHabitatId', false, 64),
    fromHabitatTitle: projectBoundedText(value.fromHabitatTitle, 'LifeSpace fromHabitatTitle', false, 64),
    toHabitatId: projectBoundedText(value.toHabitatId, 'LifeSpace toHabitatId', false, 64),
    toHabitatTitle: projectBoundedText(value.toHabitatTitle, 'LifeSpace toHabitatTitle', false, 64),
    relocatedAt: projectTimestampRequired(value.relocatedAt, 'LifeSpace relocatedAt'),
  });
}

function projectOpenPlaceIds(raw: unknown): readonly string[] {
  return checkArray(raw, 0, 8, 'LifeSpace openPlaceIds', false, (id) => {
    const slug = checkLocalSlug(id, 'LifeSpace openPlaceId', false);
    if (slug === 'personal-quarter') localAppProjectionError('LifeSpace openPlaceId personal-quarter');
    return slug;
  });
}

function projectSnapshot(value: unknown): NimiLifeSpaceSnapshot {
  assertExactProjectionKeys(
    value,
    [
      'revision', 'observedAt', 'habitatActivationId', 'contentDigest', 'timezone',
      'publicParticipation', 'habitat', 'parameterValues', 'openPlaceIds',
      'activeEvents', 'lastRelocation', 'residents', 'occupancy', 'sharedActivities',
    ],
    'LifeSpace snapshot',
  );
  const contentDigest = projectBoundedText(value.contentDigest, 'LifeSpace contentDigest', false, 72);
  if (!/^sha256:[0-9a-f]{64}$/u.test(contentDigest)) localAppProjectionError('LifeSpace contentDigest');

  const seenResidentHandles = new Set<string>();
  const seenOccupancyPlaces = new Set<string>();
  const seenSharedRefs = new Set<string>();

  return Object.freeze({
    revision: checkRevision(value.revision, false),
    observedAt: projectTimestampRequired(value.observedAt, 'LifeSpace observedAt'),
    habitatActivationId: projectBoundedText(value.habitatActivationId, 'LifeSpace habitatActivationId', false, 64),
    contentDigest,
    timezone: checkTimezone(value.timezone, 'LifeSpace timezone', false),
    publicParticipation: checkBoolean(value.publicParticipation, 'LifeSpace publicParticipation', false),
    habitat: validateHabitatSpecV1(value.habitat, false),
    parameterValues: checkParameterRecord(value.parameterValues, 'LifeSpace parameterValues', false, 4),
    openPlaceIds: projectOpenPlaceIds(value.openPlaceIds),
    activeEvents: checkArray(value.activeEvents, 0, 2, 'LifeSpace activeEvents', false, projectActiveEvent),
    lastRelocation: projectRelocation(value.lastRelocation),
    residents: checkArray(value.residents, 0, Number.MAX_SAFE_INTEGER, 'LifeSpace residents', false, (row) => {
      assertExactProjectionKeys(row, ['agentHandle', 'displayName', 'solitary', 'current', 'recent', 'next'], 'LifeSpace resident');
      const handle = projectBoundedText(row.agentHandle, 'LifeSpace Agent handle', false, 64);
      if (!AGENT_HANDLE_RE.test(handle) || seenResidentHandles.has(handle)) {
        localAppProjectionError('LifeSpace Agent handle');
      }
      seenResidentHandles.add(handle);
      return Object.freeze({
        agentHandle: handle as NimiLocalAppAgentHandle,
        displayName: projectBoundedText(row.displayName, 'LifeSpace display name', false, 256),
        solitary: checkBoolean(row.solitary, 'LifeSpace solitude', false),
        current: projectFrame(row.current),
        recent: projectFrame(row.recent),
        next: projectFrame(row.next),
      });
    }),
    occupancy: checkArray(value.occupancy, 0, 8, 'LifeSpace occupancy', false, (row) => {
      assertExactProjectionKeys(row, ['placeId', 'agentHandles'], 'LifeSpace occupancy');
      const placeId = checkLocalSlug(row.placeId, 'LifeSpace occupancy placeId', false);
      if (placeId === 'personal-quarter' || seenOccupancyPlaces.has(placeId)) {
        localAppProjectionError('LifeSpace occupancy placeId');
      }
      seenOccupancyPlaces.add(placeId);
      const seenOccupantHandles = new Set<string>();
      return Object.freeze({
        placeId,
        agentHandles: checkArray(row.agentHandles, 1, Number.MAX_SAFE_INTEGER, 'LifeSpace occupants', false, (rawHandle) => {
          const handle = projectBoundedText(rawHandle, 'LifeSpace occupant handle', false, 64);
          if (!AGENT_HANDLE_RE.test(handle) || seenOccupantHandles.has(handle)) {
            localAppProjectionError('LifeSpace occupant handle');
          }
          seenOccupantHandles.add(handle);
          return handle;
        }),
      });
    }),
    sharedActivities: checkArray(value.sharedActivities, 0, Number.MAX_SAFE_INTEGER, 'LifeSpace sharedActivities', false, (row) => {
      assertExactProjectionKeys(
        row,
        [
          'activityRef', 'habitatActivationId', 'habitatId', 'habitatTitle',
          'initiatorHandle', 'recipientHandle', 'placeId', 'placeLabel',
          'activityId', 'activityLabel', 'state', 'startsAt', 'endsAt', 'acceptedAt',
        ],
        'LifeSpace shared activity',
      );
      const activityRef = projectBoundedText(row.activityRef, 'LifeSpace activityRef', false, 64);
      if (seenSharedRefs.has(activityRef)) localAppProjectionError('LifeSpace activityRef');
      seenSharedRefs.add(activityRef);
      const initiatorHandle = projectBoundedText(row.initiatorHandle, 'LifeSpace initiatorHandle', true, 64);
      const recipientHandle = projectBoundedText(row.recipientHandle, 'LifeSpace recipientHandle', true, 64);
      if ((initiatorHandle && !AGENT_HANDLE_RE.test(initiatorHandle))
        || (recipientHandle && !AGENT_HANDLE_RE.test(recipientHandle))) {
        localAppProjectionError('LifeSpace shared handle');
      }
      return Object.freeze({
        activityRef,
        habitatActivationId: projectBoundedText(row.habitatActivationId, 'LifeSpace shared habitatActivationId', true, 64),
        habitatId: projectBoundedText(row.habitatId, 'LifeSpace shared habitatId', true, 64),
        habitatTitle: projectBoundedText(row.habitatTitle, 'LifeSpace shared habitatTitle', true, 64),
        initiatorHandle,
        recipientHandle,
        placeId: projectBoundedText(row.placeId, 'LifeSpace shared placeId', false, 64),
        placeLabel: projectBoundedText(row.placeLabel, 'LifeSpace shared placeLabel', false, 64),
        activityId: projectBoundedText(row.activityId, 'LifeSpace shared activityId', false, 64),
        activityLabel: projectBoundedText(row.activityLabel, 'LifeSpace shared activityLabel', false, 64),
        state: checkEnum(row.state, LIFE_SPACE_SHARED_STATES, 'LifeSpace shared state', false),
        startsAt: row.startsAt === null ? null : projectTimestampRequired(row.startsAt, 'LifeSpace shared startsAt'),
        endsAt: row.endsAt === null ? null : projectTimestampRequired(row.endsAt, 'LifeSpace shared endsAt'),
        acceptedAt: row.acceptedAt === null ? null : projectTimestampRequired(row.acceptedAt, 'LifeSpace shared acceptedAt'),
      });
    }),
  });
}

function projectMutationAck(value: unknown): NimiLifeSpaceMutationAck {
  assertExactProjectionKeys(
    value,
    [
      'revision', 'habitatActivationId', 'habitatId', 'habitatTitle', 'contentDigest',
      'timezone', 'publicParticipation', 'parameterValues', 'openPlaceIds', 'activeEvents',
    ],
    'LifeSpace mutation ack',
  );
  const contentDigest = projectBoundedText(value.contentDigest, 'LifeSpace contentDigest', false, 72);
  if (!/^sha256:[0-9a-f]{64}$/u.test(contentDigest)) localAppProjectionError('LifeSpace contentDigest');

  return Object.freeze({
    revision: checkRevision(value.revision, false),
    habitatActivationId: projectBoundedText(value.habitatActivationId, 'LifeSpace habitatActivationId', false, 64),
    habitatId: checkNamespacedId(value.habitatId, 'LifeSpace habitatId', false),
    habitatTitle: checkShortNounLabel(value.habitatTitle, 'LifeSpace habitatTitle', false),
    contentDigest,
    timezone: checkTimezone(value.timezone, 'LifeSpace timezone', false),
    publicParticipation: checkBoolean(value.publicParticipation, 'LifeSpace publicParticipation', false),
    parameterValues: checkParameterRecord(value.parameterValues, 'LifeSpace parameterValues', false, 4),
    openPlaceIds: projectOpenPlaceIds(value.openPlaceIds),
    activeEvents: checkArray(value.activeEvents, 0, 2, 'LifeSpace activeEvents', false, projectActiveEvent),
  });
}

function normalizeEventMutationInput(value: unknown): NimiLifeSpaceEventMutation {
  const rec = asRecord(value);
  if (!rec || typeof rec.kind !== 'string') failMode(true, 'LifeSpace event mutation');
  switch (rec.kind) {
    case 'trigger-preset': {
      assertExactKeys(rec, ['kind', 'presetId', 'durationMinutes'], 'LifeSpace trigger-preset event');
      const presetId = checkLocalSlug(rec.presetId, 'LifeSpace event.presetId', true);
      if (rec.durationMinutes === undefined) {
        return { kind: 'trigger-preset', presetId };
      }
      return {
        kind: 'trigger-preset',
        presetId,
        durationMinutes: checkIntRange(rec.durationMinutes, 30, 720, 'LifeSpace event.durationMinutes', true),
      };
    }
    case 'put-custom': {
      assertExactKeys(rec, ['kind', 'sceneryKind', 'label', 'description', 'placeId', 'durationMinutes'], 'LifeSpace put-custom event');
      const sceneryKind = checkLocalSlug(rec.sceneryKind, 'LifeSpace event.sceneryKind', true);
      const label = checkShortNounLabel(rec.label, 'LifeSpace event.label', true);
      const description = checkDisplaySummary(rec.description, 'LifeSpace event.description', true);
      const durationMinutes = checkIntRange(rec.durationMinutes, 30, 720, 'LifeSpace event.durationMinutes', true);
      if (rec.placeId === undefined || rec.placeId === null) {
        return { kind: 'put-custom', sceneryKind, label, description, durationMinutes };
      }
      const placeId = checkLocalSlug(rec.placeId, 'LifeSpace event.placeId', true);
      if (placeId === 'personal-quarter') failMode(true, 'LifeSpace event.placeId');
      return { kind: 'put-custom', sceneryKind, label, description, placeId, durationMinutes };
    }
    case 'clear-event': {
      assertExactKeys(rec, ['kind', 'eventId'], 'LifeSpace clear-event');
      const eventId = typeof rec.eventId === 'string' && rec.eventId.trim() === rec.eventId
        && rec.eventId.length >= 1 && rec.eventId.length <= 64 && !rec.eventId.includes('\0')
        ? rec.eventId
        : failMode(true, 'LifeSpace event.eventId');
      return { kind: 'clear-event', eventId };
    }
    default:
      return failMode(true, 'LifeSpace event mutation kind');
  }
}

function normalizeUpdateIntentInput(value: unknown): NimiLifeSpaceUpdateIntent {
  const rec = asRecord(value);
  if (!rec || typeof rec.kind !== 'string') failMode(true, 'LifeSpace update intent');
  switch (rec.kind) {
    case 'activate-habitat': {
      assertExactKeys(rec, ['kind', 'habitat', 'initialParameters', 'timezone'], 'LifeSpace activate-habitat');
      const habitat = validateHabitatSpecV1(rec.habitat, true);
      const out: {
        kind: 'activate-habitat';
        habitat: HabitatSpecV1;
        initialParameters?: Readonly<Record<string, string>>;
        timezone?: string;
      } = { kind: 'activate-habitat', habitat };
      if (rec.initialParameters !== undefined) {
        out.initialParameters = checkParameterRecord(rec.initialParameters, 'LifeSpace initialParameters', true, 4);
      }
      if (rec.timezone !== undefined) {
        out.timezone = checkTimezone(rec.timezone, 'LifeSpace timezone', true);
      }
      return out;
    }
    case 'apply-tuning': {
      assertExactKeys(rec, ['kind', 'parameters', 'event'], 'LifeSpace apply-tuning');
      const parameters = rec.parameters === undefined
        ? undefined
        : checkParameterRecord(rec.parameters, 'LifeSpace tuning parameters', true, 4);
      const event = rec.event === undefined ? undefined : normalizeEventMutationInput(rec.event);
      const hasParams = parameters !== undefined && Object.keys(parameters).length > 0;
      if (!hasParams && !event) failMode(true, 'LifeSpace empty apply-tuning');
      return {
        kind: 'apply-tuning',
        ...(parameters !== undefined ? { parameters } : {}),
        ...(event !== undefined ? { event } : {}),
      };
    }
    case 'set-public-participation': {
      assertExactKeys(rec, ['kind', 'enabled'], 'LifeSpace set-public-participation');
      return {
        kind: 'set-public-participation',
        enabled: checkBoolean(rec.enabled, 'LifeSpace enabled', true),
      };
    }
    case 'set-solitude': {
      assertExactKeys(rec, ['kind', 'agentHandle', 'solitary'], 'LifeSpace set-solitude');
      const agentHandle = typeof rec.agentHandle === 'string' && AGENT_HANDLE_RE.test(rec.agentHandle)
        ? rec.agentHandle
        : failMode(true, 'LifeSpace agentHandle');
      return {
        kind: 'set-solitude',
        agentHandle,
        solitary: checkBoolean(rec.solitary, 'LifeSpace solitary', true),
      };
    }
    case 'set-timezone': {
      assertExactKeys(rec, ['kind', 'timezone'], 'LifeSpace set-timezone');
      return {
        kind: 'set-timezone',
        timezone: checkTimezone(rec.timezone, 'LifeSpace timezone', true),
      };
    }
    default:
      return failMode(true, 'LifeSpace update intent kind');
  }
}

// @nimi-authority: rule.nimi.sdks.feature-clients.life-space
export function createNimiLocalAppLifeSpaceClient(shell: NimiLocalAppLifeSpaceShell): NimiLocalAppLifeSpaceClient {
  return Object.freeze({
    snapshot: async () => projectSnapshot(await shell.snapshot()),
    async update(input: NimiLifeSpaceSettingsUpdate): Promise<NimiLifeSpaceMutationAck> {
      assertExactKeys(input, ['expectedRevision', 'intent'], 'LifeSpace settings update');
      const expectedRevision = checkRevision(input.expectedRevision, true);
      const intent = normalizeUpdateIntentInput(input.intent);
      return projectMutationAck(await shell.update({ expectedRevision, intent }));
    },
  });
}
