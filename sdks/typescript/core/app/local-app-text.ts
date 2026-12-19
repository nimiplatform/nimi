import type { NimiResponseFormat, NimiGenerateTextRequest } from '../ai';
import {
  NIMI_AI_CONFIG_SLOT_ID_PATTERN,
  type NimiAppAIConfigSelection,
  type NimiRoutePolicyConstraint,
} from '../ai/capability-configuration.js';
import { toRuntimeReasoningConfig, type NimiRuntimeAIReasoningOptions } from '../ai/reasoning';
import { MAX_REASONING_CONTINUITY_PAYLOAD_BYTES } from '../ai/runtime-model-text-projection.js';
import type { NimiFunctionTool, NimiJsonValue, NimiTextOutputItem, NimiToolCall, NimiToolResult } from '../contracts';
import { asRecord, assertExactKeys, assertExactProjectionKeys, localAppError, localAppProjectionError } from './local-app-runtime-platform-validation';

export type NimiLocalAppFunctionTool = Pick<NimiFunctionTool, 'type' | 'name' | 'description' | 'inputSchema'>;
export type NimiLocalAppToolCall = Pick<NimiToolCall, 'id' | 'name' | 'arguments'>;
// The native/IPC boundary is JSON; the common model uses Uint8Array.
export type NimiLocalAppReasoningContinuityCarrier = {
  readonly kind: string;
  readonly version: number;
  readonly payload: readonly number[];
};
export type NimiLocalAppTextOutputItem =
  | Extract<NimiTextOutputItem, { readonly type: 'text' }>
  | Extract<NimiTextOutputItem, { readonly type: 'reasoning-summary' }>
  | { readonly type: 'reasoning-continuity'; readonly carrier: NimiLocalAppReasoningContinuityCarrier }
  | { readonly type: 'tool-call'; readonly toolCall: NimiLocalAppToolCall };
export type NimiLocalAppTextTurnItem =
  | { readonly type: 'output'; readonly output: NimiLocalAppTextOutputItem }
  | { readonly type: 'tool-result'; readonly toolResult: Pick<NimiToolResult, 'toolCallId' | 'toolName' | 'result' | 'isError'> };
export type NimiLocalAppTextImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export type NimiLocalAppTextMediaMime = NimiLocalAppTextImageMime | 'audio/wav' | 'audio/mpeg' | 'video/mp4' | 'application/pdf';
export type NimiLocalAppTextPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image-url'; readonly url: string }
  | { readonly type: 'artifact-ref'; readonly artifactId: string; readonly mediaType: NimiLocalAppTextMediaMime; readonly displayName?: string };
export type NimiLocalAppTextMessage = {
  readonly role: 'system' | 'user' | 'assistant';
  readonly text: string;
  readonly turnItems?: readonly NimiLocalAppTextTurnItem[];
  readonly parts?: readonly NimiLocalAppTextPart[];
};
export type NimiLocalAppTextTurnSpecInput = {
  readonly reasoning?: NimiRuntimeAIReasoningOptions;
  readonly messages: readonly NimiLocalAppTextMessage[];
  readonly tools?: readonly NimiLocalAppFunctionTool[];
  readonly toolChoice?: NimiGenerateTextRequest['toolChoice'];
  readonly responseFormat?: NimiResponseFormat;
  readonly temperature?: number;
  readonly topP?: number;
  readonly maxTokens?: number;
  readonly topK?: number;
  readonly presencePenalty?: number;
  readonly frequencyPenalty?: number;
  readonly stop?: readonly string[];
  readonly seed?: number;
};
export type NimiLocalAppTextTurnInput = NimiLocalAppTextTurnSpecInput & {
  /** Total deadline including open, in ms. 1–120000, or up to 300000 with function tools. */
  readonly timeoutMs?: number;
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
};

function invalid(detail: string): never {
  return localAppError(`Local App text input is invalid: ${detail}.`, 'SDK_LOCAL_APP_INPUT_INVALID', 'provide_admitted_local_app_text_input');
}

// Both carriers check the deadline against the validated declaration, never
// against tool calls or results carried over from a previous turn.
export function localAppCallTimeoutMs(value: unknown, tools?: readonly NimiLocalAppFunctionTool[]): number | undefined {
  if (value === undefined) return undefined;
  const maximum = tools?.length ? 300_000 : 120_000;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximum) invalid('timeoutMs');
  return value;
}

function identifier(value: unknown, fail: (detail: string) => never): string {
  if (typeof value !== 'string' || !value || value.trim() !== value || new TextEncoder().encode(value).byteLength > 128 || /[\u0000-\u001f\u007f]/u.test(value)) fail('tool identifier');
  return value as string;
}

export function isLocalAppTextImageMime(value: unknown): value is NimiLocalAppTextImageMime {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/webp' || value === 'image/gif';
}

export function isLocalAppTextMediaMime(value: unknown): value is NimiLocalAppTextMediaMime {
  return isLocalAppTextImageMime(value) || value === 'audio/wav' || value === 'audio/mpeg' || value === 'video/mp4' || value === 'application/pdf';
}

function readInputPart(value: unknown): NimiLocalAppTextPart {
  const part = asRecord(value);
  if (!part) return invalid('message part');
  if (part.type === 'text') {
    assertExactKeys(part, ['type', 'text'], 'text part');
    if (typeof part.text !== 'string' || !part.text) invalid('text part');
    return Object.freeze({ type: 'text', text: part.text as string });
  }
  if (part.type === 'image-url') {
    assertExactKeys(part, ['type', 'url'], 'image part');
    if (typeof part.url !== 'string' || part.url !== part.url.trim()) return invalid('image URL');
    let parsed: URL;
    try { parsed = new URL(part.url); } catch { return invalid('image URL'); }
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return invalid('image URL; use https:// or artifact upload for local images');
    return Object.freeze({ type: 'image-url', url: part.url });
  }
  if (part.type !== 'artifact-ref') return invalid('unsupported message part');
  assertExactKeys(part, ['type', 'artifactId', 'mediaType', 'displayName'], 'media artifact part');
  const artifactId = identifier(part.artifactId, invalid);
  if (!isLocalAppTextMediaMime(part.mediaType) || (part.displayName !== undefined && typeof part.displayName !== 'string')) return invalid('media artifact part');
  return Object.freeze({ type: 'artifact-ref', artifactId, mediaType: part.mediaType, ...(part.displayName === undefined ? {} : { displayName: part.displayName as string }) });
}

function jsonValue(value: unknown, fail: (detail: string) => never, ancestors = new Set<object>(), depth = 0): asserts value is NimiJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || !value || depth > 32 || ancestors.has(value)) fail('JSON value');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) fail('JSON object');
  ancestors.add(value as object);
  for (const entry of Object.values(value as object)) jsonValue(entry, fail, ancestors, depth + 1);
  ancestors.delete(value as object);
}

function readToolCall(value: unknown, projection: boolean): NimiLocalAppToolCall {
  const fail = projection ? localAppProjectionError : invalid;
  const record = asRecord(value);
  if (!record) fail('tool call');
  if (projection) assertExactProjectionKeys(record, ['id', 'name', 'arguments'], 'tool call');
  else assertExactKeys(record, ['id', 'name', 'arguments'], 'tool call');
  const id = identifier(record.id, fail);
  const name = identifier(record.name, fail);
  if (!asRecord(record.arguments) || Array.isArray(record.arguments)) fail('tool arguments object');
  jsonValue(record.arguments, fail);
  return Object.freeze({ id, name, arguments: record.arguments as NimiJsonValue });
}

export function projectLocalAppToolCall(value: unknown): NimiLocalAppToolCall {
  return readToolCall(value, true);
}

function readContinuity(value: unknown, projection: boolean): NimiLocalAppReasoningContinuityCarrier {
  const fail = projection ? localAppProjectionError : invalid;
  const record = asRecord(value);
  if (!record) return fail('continuity carrier');
  if (projection) assertExactProjectionKeys(record, ['kind', 'version', 'payload'], 'continuity carrier');
  else assertExactKeys(record, ['kind', 'version', 'payload'], 'continuity carrier');
  const kind = identifier(record.kind, fail);
  if (!Number.isSafeInteger(record.version) || Number(record.version) < 1 || Number(record.version) > 0xffff_ffff
    || !Array.isArray(record.payload) || record.payload.length === 0 || record.payload.length > MAX_REASONING_CONTINUITY_PAYLOAD_BYTES
    || record.payload.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return fail('continuity payload');
  return Object.freeze({ kind, version: Number(record.version), payload: Object.freeze([...record.payload]) });
}

export function projectLocalAppContinuity(value: unknown): NimiLocalAppReasoningContinuityCarrier {
  return readContinuity(value, true);
}

export function modelTextOutputToLocalApp(item: NimiTextOutputItem): NimiLocalAppTextOutputItem {
  if (item.type !== 'reasoning-continuity') return item as NimiLocalAppTextOutputItem;
  if (!(item.carrier?.payload instanceof Uint8Array)) invalid('continuity payload');
  return { ...item, carrier: { ...item.carrier, payload: Array.from(item.carrier.payload) } };
}

export function localAppTextOutputToModel(item: NimiLocalAppTextOutputItem): NimiTextOutputItem {
  return item.type === 'reasoning-continuity'
    ? { ...item, carrier: { ...item.carrier, payload: new Uint8Array(item.carrier.payload) } } : item;
}

function readOutputItem(value: unknown, projection: boolean): NimiLocalAppTextOutputItem {
  const fail = projection ? localAppProjectionError : invalid;
  const record = asRecord(value);
  if (!record) return fail('text output item');
  const keys = record.type === 'text' || record.type === 'reasoning-summary' ? ['type', 'text'] : record.type === 'reasoning-continuity' ? ['type', 'carrier'] : ['type', 'toolCall'];
  if (projection) assertExactProjectionKeys(record, keys, 'text output item');
  else assertExactKeys(record, keys, 'text output item');
  if ((record.type === 'text' || record.type === 'reasoning-summary') && typeof record.text === 'string' && record.text.length > 0) {
    if (projection && new TextEncoder().encode(record.text).byteLength > 256 * 1024) return fail('text item size');
    return Object.freeze({ type: record.type, text: record.text });
  }
  if (record.type === 'tool-call') return Object.freeze({ type: 'tool-call', toolCall: readToolCall(record.toolCall, projection) });
  if (record.type === 'reasoning-continuity') return Object.freeze({ type: 'reasoning-continuity', carrier: readContinuity(record.carrier, projection) });
  return fail('unsupported text output item');
}

export function projectLocalAppTextItems(value: unknown): readonly NimiLocalAppTextOutputItem[] {
  if (!Array.isArray(value) || value.length === 0) localAppProjectionError('text output items');
  const ids = new Set<string>();
  const items = value.map((item) => {
    const projected = readOutputItem(item, true);
    if (projected.type === 'tool-call') {
      if (ids.has(projected.toolCall.id)) localAppProjectionError('duplicate tool call');
      ids.add(projected.toolCall.id);
    }
    return projected;
  });
  if (!items.some((item) => item.type === 'text' || item.type === 'tool-call')) localAppProjectionError('missing primary text output');
  // Runtime and the native carrier enforce the total on the original protobuf.
  // Parsed tool arguments no longer retain its JSON spelling or encoded size.
  return Object.freeze(items);
}

const LOCAL_APP_TEXT_SPEC_KEYS = [
  'messages',
  'tools',
  'toolChoice',
  'responseFormat',
  'reasoning',
  'temperature',
  'topP',
  'maxTokens',
  'topK',
  'presencePenalty',
  'frequencyPenalty',
  'stop',
  'seed',
] as const;

// Arbitrary schema and result keys are business JSON, never identity selectors.
// Only the surrounding exact typed envelopes carry protocol fields.
// @nimi-authority: rule.nimi.sdks.feature-clients.local-app-text-behaviors
export function validateLocalAppTextSpecInput(value: unknown): NimiLocalAppTextTurnSpecInput {
  assertExactKeys(value, LOCAL_APP_TEXT_SPEC_KEYS, 'text-turn spec');
  return validateLocalAppTextSpecBody(value as NimiLocalAppTextTurnSpecInput);
}

// @nimi-authority: rule.nimi.sdks.feature-clients.local-app-text-behaviors
export function validateLocalAppTextInput(value: unknown): NimiLocalAppTextTurnInput {
  assertExactKeys(value, ['timeoutMs', 'selection', 'routePolicy', ...LOCAL_APP_TEXT_SPEC_KEYS], 'text-turn input');
  const input = value as unknown as NimiLocalAppTextTurnInput;
  if (input.selection !== undefined) {
    const s = input.selection;
    assertExactKeys(s, ['slotId', 'expectedRevision', 'expectedLocalLoadoutRef', 'expectedLocalLoadoutRevision'], 'AIConfig selection');
    if ((s.slotId !== undefined && (typeof s.slotId !== 'string' || !NIMI_AI_CONFIG_SLOT_ID_PATTERN.test(s.slotId)))
      || (s.expectedRevision !== undefined && (typeof s.expectedRevision !== 'string' || !/^[1-9][0-9]*$/u.test(s.expectedRevision)))
      || (s.expectedLocalLoadoutRef === undefined) !== (s.expectedLocalLoadoutRevision === undefined)
      || (s.expectedLocalLoadoutRef !== undefined && (typeof s.expectedLocalLoadoutRef !== 'string' || !s.expectedLocalLoadoutRef || typeof s.expectedLocalLoadoutRevision !== 'string' || !s.expectedLocalLoadoutRevision))) invalid('AIConfig selection');
  }
  if (input.routePolicy !== undefined && input.routePolicy !== 'unspecified' && input.routePolicy !== 'local-only') {
    invalid('routePolicy');
  }
  const { selection, routePolicy, timeoutMs: deadline, ...spec } = input;
  const validatedSpec = validateLocalAppTextSpecBody(spec);
  const timeoutMs = localAppCallTimeoutMs(deadline, validatedSpec.tools);
  const normalized: NimiLocalAppTextTurnInput = {
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(selection !== undefined ? { selection } : {}),
    ...(routePolicy !== undefined ? { routePolicy } : {}),
    ...validatedSpec,
  };
  const serialized = JSON.stringify(normalized);
  if (new TextEncoder().encode(serialized).byteLength > 1024 * 1024) invalid('request size');
  return Object.freeze(JSON.parse(serialized) as NimiLocalAppTextTurnInput);
}

function validateLocalAppTextSpecBody(input: NimiLocalAppTextTurnSpecInput): NimiLocalAppTextTurnSpecInput {
  toRuntimeReasoningConfig(input.reasoning, invalid);
  if (!Array.isArray(input.messages) || input.messages.length === 0 || input.messages.length > 128) invalid('messages');
  if (input.tools !== undefined && (!Array.isArray(input.tools) || input.tools.length > 64)) invalid('tools');
  const tools = new Set<string>();
  for (const tool of input.tools ?? []) {
    assertExactKeys(tool, ['type', 'name', 'description', 'inputSchema'], 'function tool');
    const name = identifier(tool.name, invalid);
    if (tools.has(name) || (tool.type !== undefined && tool.type !== 'function') || !asRecord(tool.inputSchema)
      || Array.isArray(tool.inputSchema) || (tool.description !== undefined && typeof tool.description !== 'string')) invalid('function tool');
    jsonValue(tool.inputSchema, invalid);
    tools.add(name);
  }
  const calls = new Map<string, string>();
  const resolved = new Set<string>();
  const messages = input.messages.map((message): NimiLocalAppTextMessage => {
    assertExactKeys(message, ['role', 'text', 'turnItems', 'parts'], 'text message');
    const role = message.role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') invalid('message role');
    if (typeof message.text !== 'string') invalid('message text');
    if (message.turnItems !== undefined && !Array.isArray(message.turnItems)) invalid('ordered transcript');
    if (message.parts !== undefined && !Array.isArray(message.parts)) invalid('message parts');
    if (message.parts?.length) {
      if (role !== 'user' || message.text !== '' || message.turnItems?.length) invalid('mixed message representations');
      const parts = message.parts.map(readInputPart);
      if (!parts.some((part) => part.type !== 'text' || part.text.trim())) invalid('empty message');
      return Object.freeze({ role, text: '', parts: Object.freeze(parts) });
    }
    if (!message.turnItems?.length) {
      if (!message.text.trim()) invalid('empty message');
      return Object.freeze({ role, text: message.text });
    }
    if (message.role !== 'assistant' || message.text !== '') invalid('mixed transcript content');
    const turnItems = message.turnItems.map((item): NimiLocalAppTextTurnItem => {
      if (!asRecord(item)) invalid('turn item');
      if (item.type === 'output') {
        assertExactKeys(item, ['type', 'output'], 'output turn item');
        const output = readOutputItem(item.output, false);
        if (output.type === 'tool-call') {
          if (calls.has(output.toolCall.id)) invalid('duplicate tool call');
          calls.set(output.toolCall.id, output.toolCall.name);
        }
        return Object.freeze({ type: 'output', output });
      }
      if (item.type !== 'tool-result') invalid('turn item');
      assertExactKeys(item, ['type', 'toolResult'], 'tool result turn item');
      const result = item.toolResult;
      assertExactKeys(result, ['toolCallId', 'toolName', 'result', 'isError'], 'tool result');
      const toolCallId = identifier(result.toolCallId, invalid);
      const toolName = identifier(result.toolName, invalid);
      if (calls.get(toolCallId) !== toolName || resolved.has(toolCallId)) invalid('tool result association');
      resolved.add(toolCallId);
      if (result.isError !== undefined && typeof result.isError !== 'boolean') invalid('tool result status');
      jsonValue(result.result, invalid);
      return Object.freeze({ type: 'tool-result', toolResult: Object.freeze({ toolCallId, toolName, result: result.result, ...(result.isError === undefined ? {} : { isError: result.isError }) }) });
    });
    return Object.freeze({ role: 'assistant', text: '', turnItems: Object.freeze(turnItems) });
  });
  for (const [id, name] of calls) {
    if (!tools.has(name) && !resolved.has(id)) invalid('undeclared tool call without a result');
  }
  const hasContext = messages.some(message => message.text.trim() || message.parts?.length || message.turnItems?.some(item =>
    item.type === 'tool-result' || item.output.type === 'tool-call' || (item.output.type === 'text' && item.output.text.trim())));
  if (!hasContext) invalid('nonempty text, media or tool context required');
  const choice = input.toolChoice;
  if (typeof choice === 'object' && choice !== null) {
    assertExactKeys(choice, ['type', 'name'], 'tool choice');
    if (choice.type !== 'tool' || !tools.has(choice.name)) invalid('named tool choice');
  } else if (choice !== undefined && (!['auto', 'none', 'required'].includes(choice) || (choice !== 'none' && tools.size === 0))) invalid('tool choice');
  if (input.responseFormat !== undefined) {
    const format = input.responseFormat;
    assertExactKeys(format, ['type', 'schema', 'name', 'description', 'strict'], 'response format');
    if (!['text', 'json-object', 'json-schema'].includes(format.type)
      || (format.name !== undefined && typeof format.name !== 'string')
      || (format.description !== undefined && typeof format.description !== 'string')
      || (format.strict !== undefined && typeof format.strict !== 'boolean')) invalid('response format');
    if (format.type === 'json-schema') {
      if (!asRecord(format.schema) || Array.isArray(format.schema)) invalid('response schema');
      jsonValue(format.schema, invalid);
    } else if (format.schema !== undefined || format.strict) invalid('response schema mode');
  }
  const bounds: readonly [unknown, number, number, boolean][] = [
    [input.temperature, 0, 2, false], [input.topP, 0, 1, false],
    [input.maxTokens, 0, 2_147_483_647, true], [input.topK, 0, 2_147_483_647, true],
    [input.presencePenalty, -2, 2, false], [input.frequencyPenalty, -2, 2, false],
    [input.seed, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, true],
  ];
  for (const [value, minimum, maximum, integer] of bounds) {
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum || (integer && !Number.isSafeInteger(value)))) invalid('sampling parameter');
  }
  if (input.stop !== undefined && (!Array.isArray(input.stop) || input.stop.some((s) => typeof s !== 'string' || !s.trim()))) invalid('stop');
  const normalized = { ...input, messages };
  const serialized = JSON.stringify(normalized);
  if (new TextEncoder().encode(serialized).byteLength > 1024 * 1024) invalid('request size');
  return Object.freeze(JSON.parse(serialized) as NimiLocalAppTextTurnSpecInput);
}
