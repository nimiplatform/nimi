import { localAppShellCommands as commands } from './shell-commands.generated.js';
import {
  FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS,
  validateAIConfigSlotId,
  validateAppAIConfigSelection,
  validateRoutePolicyConstraint,
  type NimiAIConfigDeleteSlotInput,
  type NimiAIConfigDeleteSlotResult,
  type NimiAIConfigOptionsQuery,
  type NimiAIConfigOptionsResult,
  type NimiAIConfigOverwriteInput,
  type NimiAIConfigOverwriteResult,
  type NimiAIConfigQuery,
  type NimiAIConfigSeedInput,
  type NimiAIConfigSeedResult,
  type NimiAIConfigSnapshot,
  type NimiSharedLocalAgentAIConfigOptionsQuery,
  type NimiSharedLocalAgentAIConfigOptionsResult,
  type NimiSharedLocalAgentAIConfigOverwriteResult,
  type NimiSharedLocalAgentAIConfigSnapshot,
} from '@nimiplatform/sdk/ai';
import {
  validateNimiLocalAppAIConfigOptionsQuery,
  copyNimiLocalAppBytes,
  createNimiAppRuntimeStorageClient,
  exactNimiLocalAppBytes,
  isNimiLocalAppByteView,
  parseNimiDesktopOpenRendererRequest,
  parseNimiDesktopOpenResult,
  parseNimiHostLocaleResult,
  projectNimiLocalAppAIConfigDeleteSlot,
  projectNimiLocalAppAIConfigOptions,
  projectNimiLocalAppAIConfigOverwrite,
  projectNimiLocalAppAIConfigSeed,
  projectNimiLocalAppAIConfigSnapshot,
  projectNimiLocalAppArtifactReadResult,
  projectNimiLocalAppConversationEvent,
  projectNimiLocalAppConversationMessageReadResult,
  projectNimiLocalAppConversationSnapshot,
  projectNimiLocalAppScenarioExecuteResult,
  projectNimiLocalAppScenarioJobEnvelope,
  projectNimiLocalAppScenarioJobEvent,
  projectNimiLocalAppScenarioJobGetResult,
  projectNimiLocalAppScenarioJobSubmitResult,
  projectNimiLocalAppSharedAgentAIConfigOptions,
  projectNimiLocalAppSharedAgentAIConfigOverwrite,
  projectNimiLocalAppSharedAgentAIConfigSnapshot,
  projectNimiLocalAppTextTurnEvent,
  projectNimiLocalAppVoiceAssetsListResult,
  validateNimiAppActivityShellListInput,
  validateNimiAppActivityShellPutInput,
  validateNimiLocalAppAIConfigCapabilities,
  validateNimiLocalAppAIConfigDeleteSlotInput,
  validateNimiLocalAppAIConfigSeedInput,
  validateNimiLocalAppArtifactUploadResult,
  validateNimiLocalAppArtifactUploadShellInput,
  validateNimiLocalAppConversationInputParts,
  validateNimiLocalAppConversationQuoteInput,
  validateNimiLocalAppScenarioSpec,
  validateNimiLocalAppSpeechAlignment,
  validateNimiLocalAppTextDecideShellSpec,
  validateNimiLocalAppTextInput,
  validateNimiLocalAppTextSpecInput,
  type NimiDesktopOpenResult,
  type NimiHostLocale,
  type NimiLocalAppAIConfigIntentInput,
  type NimiLocalAppAgentHandle,
  type NimiLocalAppArtifactUploadResult,
  type NimiLocalAppArtifactUploadShellInput,
  type NimiLocalAppAssetBody,
  type NimiLocalAppAssetReadResult,
  type NimiLocalAppAssetRecord,
  type NimiLocalAppConversationFollowUpCancelInput,
  type NimiLocalAppConversationQuoteInput,
  type NimiLocalAppScenarioExecuteOptions,
  type NimiLocalAppScenarioExecuteResult,
  type NimiLocalAppScenarioExecuteShellSpec,
  type NimiLocalAppScenarioJob,
  type NimiLocalAppScenarioJobEvent,
  type NimiLocalAppScenarioJobGetResult,
  type NimiLocalAppScenarioJobSpec,
  type NimiLocalAppScenarioJobSubmitOptions,
  type NimiLocalAppScenarioJobSubmitResult,
  type NimiLocalAppStandardShell,
  type NimiLocalAppTextDecideShellSpec,
  type NimiLocalAppTextTurnEvent,
  type NimiLocalAppTextTurnInput,
  type NimiLocalAppVoiceAsset,
} from '@nimiplatform/sdk/app';
import {
  readNimiExecutionDiagnostic,
  type NimiExecutionDiagnostic,
} from '@nimiplatform/sdk/types';

export type ShellInvoke = (command: string, payload?: unknown) => Promise<unknown>;
export type ShellEventUnsubscribe = () => void;
export type ElectronEventListen = (
  eventName: string,
  handler: (event: { payload: unknown }) => void,
) => ShellEventUnsubscribe;

export type NimiElectronRuntimeHook = {
  invoke?: ShellInvoke;
  listen?: ElectronEventListen;
};

export type ShellRuntimeGlobal = typeof globalThis & {
  __NIMI_ELECTRON_TEST__?: NimiElectronRuntimeHook;
  __NIMI_ELECTRON_RUNTIME__?: NimiElectronRuntimeHook;
  window?: {
    __NIMI_ELECTRON_TEST__?: NimiElectronRuntimeHook;
    __NIMI_ELECTRON_RUNTIME__?: NimiElectronRuntimeHook;
  };
};

type JsonObject = Record<string, unknown>;

export interface StandardShellErrorEnvelope {
  readonly code: string;
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly source: 'renderer' | 'electron' | 'runtime' | 'host';
  readonly details?: Record<string, unknown>;
  readonly diagnostic?: Record<string, unknown>;
}

const VALID_ERROR_SOURCES = new Set(['renderer', 'electron', 'runtime', 'host']);

export class RendererBridgeError extends Error {
  readonly code?: string;
  readonly reasonCode?: string;
  readonly actionHint?: string;
  readonly source?: string;
  readonly details?: Record<string, unknown>;
  readonly diagnostic?: NimiExecutionDiagnostic;
  readonly envelope?: StandardShellErrorEnvelope;

  constructor(
    message: string,
    public readonly command: string,
    envelope?: StandardShellErrorEnvelope,
  ) {
    super(message);
    this.name = 'RendererBridgeError';
    this.envelope = envelope;
    this.code = envelope?.code;
    this.reasonCode = envelope?.reasonCode;
    this.actionHint = envelope?.actionHint;
    this.source = envelope?.source;
    this.details = envelope?.details;
    this.diagnostic =
      readNimiExecutionDiagnostic(envelope?.diagnostic)
      ?? readNimiExecutionDiagnostic(envelope?.details?.diagnostic);
  }
}

const MAX_IDENTIFIER_LENGTH = 512;
const MAX_TEXT_CANDIDATE_RESULT_BYTES = 256 * 1024;
const MAX_ASSET_PATH_BYTES = 1024;
const MAX_ASSET_PATH_COMPONENTS = 32;
const MAX_ASSET_COMPONENT_BYTES = 255;
const MAX_SCENARIO_EXECUTE_TIMEOUT_MS = 120_000;

const FORBIDDEN_PROJECTION_KEYS = new Set([
  'endpoint', 'authorization', 'token', 'localappprincipalid', 'localapprecordid',
  'trustclass', 'provenancerevision', 'launchlease', 'bootstrap', 'processid',
  'sessionid', 'sessionproof', 'accountid', 'grantid', 'runtimebootepoch',
]);

const FORBIDDEN_AI_CONFIG_INPUT_KEYS = new Set([
  ...FORBIDDEN_PROJECTION_KEYS,
  'owner', 'appid',
]);

function electronHook(): NimiElectronRuntimeHook | undefined {
  const g = globalThis as ShellRuntimeGlobal;
  return (
    g.__NIMI_ELECTRON_TEST__
    || g.window?.__NIMI_ELECTRON_TEST__
    || g.__NIMI_ELECTRON_RUNTIME__
    || g.window?.__NIMI_ELECTRON_RUNTIME__
  );
}

export function hasElectronRuntime(): boolean {
  const hook = electronHook();
  return Boolean(hook?.invoke || hook?.listen);
}

export function hasElectronInvoke(): boolean {
  return Boolean(electronHook()?.invoke);
}

export function hasShellHostInvoke(): boolean {
  return hasElectronRuntime();
}

export async function invokeShell<T>(command: string, payload: unknown = {}): Promise<T> {
  const electronInvoke = electronHook()?.invoke;
  if (!electronInvoke) {
    throw new RendererBridgeError('Standard shell host invoke is not available', command, {
      code: 'capability-unavailable',
      reasonCode: 'renderer-standard-shell-host-unavailable',
      actionHint: 'install_standard_shell_host_bridge',
      source: 'renderer',
      details: { command },
    });
  }
  return (await electronInvoke(command, payload)) as T;
}

export async function listenShell(
  eventName: string,
  handler: (event: { event?: string; id?: number; payload: unknown }) => void,
): Promise<ShellEventUnsubscribe> {
  const electronListen = electronHook()?.listen;
  if (!electronListen) {
    throw new Error(`Standard shell host listen is not available for ${eventName}`);
  }
  const unsubscribe = electronListen(eventName, (event) => handler(event));
  if (typeof unsubscribe !== 'function') {
    throw new Error(`Electron event listener for "${eventName}" did not return an unsubscribe function`);
  }
  return unsubscribe;
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function assertRecord(value: unknown, errorMessage: string): JsonObject {
  const record = optionalRecord(value);
  if (!record) throw new Error(errorMessage);
  return record;
}

function normalizeStructuredText(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '[object Object]' ? '' : text;
}

function structuredErrorMessage(error: unknown): string {
  if (error instanceof Error) return normalizeStructuredText(error.message);
  if (!error || typeof error !== 'object') return normalizeStructuredText(error);
  const record = error as Record<string, unknown>;
  const envelope = optionalRecord(record.envelope);
  const details = optionalRecord(record.details) ?? optionalRecord(envelope?.details);
  return (
    normalizeStructuredText(record.message)
    || normalizeStructuredText(envelope?.message)
    || normalizeStructuredText(details?.cause)
    || normalizeStructuredText(details?.message)
  );
}

function parseEnvelope(error: unknown): StandardShellErrorEnvelope | undefined {
  if (typeof error === 'string') {
    const trimmed = error.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        return parseEnvelope(JSON.parse(trimmed));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  const record = optionalRecord(error);
  if (!record) return undefined;
  if (typeof record.message === 'string') {
    const fromMessage = parseEnvelope(record.message);
    if (fromMessage) return fromMessage;
  }
  const envelope = optionalRecord(record.envelope);
  const code = normalizeStructuredText(record.code) || normalizeStructuredText(envelope?.code);
  const reasonCode = normalizeStructuredText(record.reasonCode) || normalizeStructuredText(envelope?.reasonCode);
  const actionHint = normalizeStructuredText(record.actionHint) || normalizeStructuredText(envelope?.actionHint);
  const source = normalizeStructuredText(record.source) || normalizeStructuredText(envelope?.source) || 'host';
  if (!code || !reasonCode || !actionHint || !VALID_ERROR_SOURCES.has(source)) return undefined;
  const details = optionalRecord(record.details) ?? optionalRecord(envelope?.details);
  const diagnostic =
    readNimiExecutionDiagnostic(record.diagnostic)
    ?? readNimiExecutionDiagnostic(envelope?.diagnostic)
    ?? readNimiExecutionDiagnostic(details?.diagnostic);
  return {
    code,
    reasonCode,
    actionHint,
    source: source as StandardShellErrorEnvelope['source'],
    details,
    ...(diagnostic ? { diagnostic: { ...diagnostic } } : {}),
  };
}

export async function invokeBridge(command: string, payload: unknown = {}): Promise<unknown> {
  try {
    return await invokeShell(command, payload);
  } catch (error) {
    if (error instanceof RendererBridgeError) throw error;
    const message = structuredErrorMessage(error);
    const envelope = parseEnvelope(error) ?? {
      code: 'host-internal-error',
      reasonCode: 'standard-shell-host-error-envelope-missing',
      actionHint: 'inspect_standard_shell_host_error',
      source: 'host' as const,
      details: { command, cause: message || 'unknown host error' },
    };
    throw new RendererBridgeError(message || `invoke ${command} failed`, command, envelope);
  }
}

async function invokeChecked<T>(
  command: string,
  payload: unknown,
  parseResult: (value: unknown) => T,
): Promise<T> {
  const value = await invokeBridge(command, payload);
  try {
    return parseResult(value);
  } catch (error) {
    if (error instanceof RendererBridgeError) throw error;
    throw new RendererBridgeError(
      structuredErrorMessage(error) || `${command} returned invalid payload`,
      command,
      {
        code: 'invalid-payload',
        reasonCode: 'renderer-standard-shell-result-invalid',
        actionHint: 'inspect_standard_shell_host_result',
        source: 'renderer',
        details: { command, cause: structuredErrorMessage(error) || 'result parser rejected host payload' },
      },
    );
  }
}

function invalidInput(command: string, reason: string): RendererBridgeError {
  return new RendererBridgeError(`Local-app operation input is invalid: ${reason}`, command, {
    code: 'invalid-payload',
    reasonCode: 'renderer-local-app-payload-invalid',
    actionHint: 'send_only_declared_local_app_operation_fields',
    source: 'renderer',
  });
}

function normalizeFieldName(value: string): string {
  return value.replace(/[^a-z0-9]/giu, '').toLowerCase();
}

function requiredText(value: unknown, field: string, command: string, maxLength = MAX_IDENTIFIER_LENGTH): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value || normalized.length > maxLength) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return normalized;
}

function assertProjectionKeys(record: JsonObject, keys: readonly string[], command: string, label: string): void {
  if (JSON.stringify(Object.keys(record).sort()) !== JSON.stringify([...keys].sort())) {
    throw new Error(`${command}: ${label} fields are invalid`);
  }
}

function validateProjectionValue(value: unknown, command: string): void {
  if (value === undefined) throw new Error(`${command}: result cannot contain undefined`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateProjectionValue(entry, command);
    return;
  }
  if (!value || typeof value !== 'object') throw new Error(`${command}: result is not JSON-compatible`);
  if (ArrayBuffer.isView(value)) {
    if (isNimiLocalAppByteView(value)) return;
    throw new Error(`${command}: result is not JSON-compatible`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'speechAlignment') {
      validateNimiLocalAppSpeechAlignment(entry);
      continue;
    }
    if (FORBIDDEN_PROJECTION_KEYS.has(normalizeFieldName(key))) {
      throw new Error(`${command}: protected field ${key} is forbidden`);
    }
    validateProjectionValue(entry, command);
  }
}

function parseSafeProjection(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command} returned invalid payload`);
  validateProjectionValue(record, command);
  return record;
}

function invokeLocalAppRecord(command: string, payload: JsonObject): Promise<JsonObject> {
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

function rejectAIConfigAuthorityFields(value: unknown, command: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) rejectAIConfigAuthorityFields(entry, command);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AI_CONFIG_INPUT_KEYS.has(normalizeFieldName(key))) {
      throw invalidInput(command, `AIConfig authority field ${key} is forbidden`);
    }
    rejectAIConfigAuthorityFields(entry, command);
  }
}

function rejectPortableAppAIConfigFields(value: unknown, command: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) rejectPortableAppAIConfigFields(entry, command);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS.has(normalizeFieldName(key))) {
      throw new Error(`${command}: portable App AIConfig field ${key} is forbidden`);
    }
    rejectPortableAppAIConfigFields(entry, command);
  }
}

function canonicalAIConfigCapabilities(
  capabilities: readonly NimiLocalAppAIConfigIntentInput[],
  command: string,
): readonly NimiLocalAppAIConfigIntentInput[] {
  rejectAIConfigAuthorityFields(capabilities, command);
  return validateNimiLocalAppAIConfigCapabilities(capabilities, { requireRuntimeStruct: false });
}

class LocalAppEventStream<T> {
  readonly events: AsyncIterable<T> = this;
  private readonly queued: T[] = [];
  private readonly waiting: Array<{ resolve: (result: IteratorResult<T>) => void; reject: (error: unknown) => void }> = [];
  private unlisten: (() => void) | undefined;
  private terminalError: unknown;
  private done = false;
  private remoteCompleted = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
    private readonly parser: (value: unknown) => T,
  ) {}

  attach(unlisten: () => void): void {
    if (this.done) unlisten();
    else this.unlisten = unlisten;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    if (this.remoteCompleted) return (this.cancelPromise = Promise.resolve());
    this.finish();
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      () => undefined,
    );
    return this.cancelPromise;
  }

  accept(value: unknown): void {
    if (this.done) return;
    try {
      const record = assertRecord(value, `${this.command}: stream event is invalid`);
      if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription mismatch`);
      if (record.eventType === 'completed') {
        this.remoteCompleted = true;
        this.finish();
        return;
      }
      if (record.eventType === 'error') {
        const env = parseEnvelope(record.error);
        this.fail(new RendererBridgeError(env?.reasonCode || `${this.command} failed`, this.command, env));
        return;
      }
      if (record.eventType !== 'next') throw new Error(`${this.command}: stream event type is invalid`);
      const parsed = this.parser(record.event);
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve({ done: false, value: parsed });
      else if (this.queued.length < 32) this.queued.push(parsed);
      else throw new Error(`${this.command}: stream buffer exhausted`);
    } catch (error) {
      this.fail(error);
      void this.cancel().catch(() => undefined);
    }
  }

  private next(): Promise<IteratorResult<T>> {
    if (this.queued.length > 0) return Promise.resolve({ done: false, value: this.queued.shift()! });
    if (this.terminalError) return Promise.reject(this.terminalError);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }

  private finish(): void {
    if (this.done) return;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.resolve({ done: true, value: undefined });
  }

  private fail(error: unknown): void {
    if (this.done) return;
    this.terminalError = error;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }
}

class LocalAppPullStream {
  readonly events: AsyncIterable<unknown> = this;
  private done = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
  ) {}

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    this.done = true;
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      () => undefined,
    );
    return this.cancelPromise;
  }

  private async next(): Promise<IteratorResult<unknown>> {
    if (this.done) return { done: true, value: undefined };
    const result = await invokeChecked(
      this.command,
      { payload: { action: 'next', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command}: next result is invalid`);
        if (record.completed === true) return { completed: true as const };
        return { completed: false as const, event: parseSafeProjection(record.event, this.command) };
      },
    );
    if (result.completed) {
      this.done = true;
      return { done: true, value: undefined };
    }
    return { done: false, value: result.event };
  }
}

async function openEventStream<T>(
  command: string,
  payload: JsonObject,
  parser: (value: unknown) => T,
): Promise<{ readonly events: AsyncIterable<T>; readonly cancel: () => Promise<void> }> {
  const opened = await invokeChecked(command, { payload }, (value) => {
    const record = assertRecord(value, `${command}: stream open is invalid`);
    return {
      subscriptionId: requiredText(record.subscriptionId, 'subscriptionId', command),
      eventName: requiredText(record.eventName, 'eventName', command),
    };
  });
  const stream = new LocalAppEventStream(command, opened.subscriptionId, parser);
  try {
    stream.attach(await listenShell(opened.eventName, ({ payload: event }) => stream.accept(event)));
  } catch (error) {
    await stream.cancel().catch(() => undefined);
    throw error;
  }
  return Object.freeze({ events: stream.events, cancel: () => stream.cancel() });
}

async function openPullStream(
  command: string,
  payload: JsonObject,
): Promise<{ readonly events: AsyncIterable<unknown>; readonly cancel: () => Promise<void> }> {
  const subscriptionId = await invokeChecked(command, { payload }, (value) => {
    const record = assertRecord(value, `${command}: pull subscription open is invalid`);
    return requiredText(record.subscriptionId, 'subscriptionId', command);
  });
  const stream = new LocalAppPullStream(command, subscriptionId);
  return Object.freeze({ events: stream.events, cancel: () => stream.cancel() });
}

function canonicalAssetPath(value: string, command: string): string {
  const components = value.split('/');
  if (
    !value
    || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > MAX_ASSET_PATH_BYTES
    || value.startsWith('/')
    || value.endsWith('/')
    || /[\\\0<>:"|?*]/u.test(value)
    || components.length > MAX_ASSET_PATH_COMPONENTS
    || components.some(
      (segment) =>
        !segment
        || segment === '.'
        || segment === '..'
        || new TextEncoder().encode(segment).byteLength > MAX_ASSET_COMPONENT_BYTES,
    )
  ) {
    throw invalidInput(command, 'relativePath is invalid');
  }
  return value;
}

async function* assetBodyChunks(body: NimiLocalAppAssetBody, command: string): AsyncGenerator<Uint8Array> {
  if (body instanceof Uint8Array) {
    for (let offset = 0; offset < body.byteLength; offset += 1024 * 1024) {
      yield new Uint8Array(body.slice(offset, offset + 1024 * 1024));
    }
    return;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    const reader = body.stream().getReader();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) return;
        yield new Uint8Array(next.value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  if (!body || typeof body !== 'object' || typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] !== 'function') {
    throw invalidInput(command, 'body is invalid');
  }
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    if (!(chunk instanceof Uint8Array)) throw invalidInput(command, 'body chunk is invalid');
    yield new Uint8Array(chunk);
  }
}

export async function openDesktopIntent(request: unknown): Promise<NimiDesktopOpenResult> {
  const payload = parseNimiDesktopOpenRendererRequest(request);
  return invokeChecked(
    commands['desktop-open.openIntent'],
    { payload: payload as unknown as JsonObject },
    parseNimiDesktopOpenResult,
  );
}

export async function getShellHostLocale(): Promise<NimiHostLocale | null> {
  if (!hasElectronInvoke()) return null;
  const result = await invokeChecked(commands['shell-ui.hostLocaleGet'], {}, parseNimiHostLocaleResult);
  return result.locale;
}


/**
 * Zero-Kit, zero-React Electron renderer IPC bridge matching
 * `NimiLocalAppStandardShell` for `createNimiLocalAppClient`.
 */
export function createNimiLocalAppStandardShellSurface(): NimiLocalAppStandardShell {
  return {
    session: {
      status: () => invokeChecked(commands['local-app.sessionStatus'], {}, (value) => parseSafeProjection(value, commands['local-app.sessionStatus'])),
    },
    host: {
      getLocale: getShellHostLocale,
    },
    utopia: {
      snapshot: () => invokeLocalAppRecord(commands['local-app.agentUtopiaSnapshot'], {}),
      update: (input) => invokeLocalAppRecord(commands['local-app.agentUtopiaUpdate'], input as unknown as JsonObject),
    },
    ai: {
      text: {
        streamTurn: async (input: NimiLocalAppTextTurnInput) => {
          const payload = validateNimiLocalAppTextInput(input) as unknown as JsonObject;
          let deltaBytes = 0;
          return openEventStream<NimiLocalAppTextTurnEvent>(commands['local-app.textTurnStream'], payload, (value) => {
            const event = projectNimiLocalAppTextTurnEvent(value);
            if ((event.type === 'delta' || event.type === 'reasoning-summary') && typeof event.text === 'string') {
              deltaBytes += new TextEncoder().encode(event.text).byteLength;
            }
            if (event.type === 'tool-call') deltaBytes += new TextEncoder().encode(JSON.stringify(event.toolCall)).byteLength;
            if (event.type === 'reasoning-continuity') deltaBytes += event.carrier.payload.length;
            if (deltaBytes > MAX_TEXT_CANDIDATE_RESULT_BYTES) {
              throw new Error(`${commands['local-app.textTurnStream']}: text-turn output is too large`);
            }
            return event;
          });
        },
      },
      scenario: {
        execute: (
          spec: NimiLocalAppScenarioExecuteShellSpec,
          options?: NimiLocalAppScenarioExecuteOptions,
        ): Promise<NimiLocalAppScenarioExecuteResult> => {
          const record = assertRecord(spec, `${commands['local-app.scenarioExecute']}: scenario spec must be an object`);
          let canonical: JsonObject;
          if (record.type === 'text-decide') {
            canonical = validateNimiLocalAppTextDecideShellSpec(record) as unknown as JsonObject;
          } else if (record.type === 'text-generate') {
            const { type, ...rest } = record;
            canonical = { type, ...(validateNimiLocalAppTextSpecInput(rest as never) as unknown as JsonObject) };
          } else {
            canonical = { ...(validateNimiLocalAppScenarioSpec(record, true) as JsonObject) };
          }
          if (options !== undefined) {
            const record = assertRecord(options, 'scenario options must be an object');
            if (Object.keys(record).some(key => !['signal', 'timeoutMs', 'selection', 'routePolicy'].includes(key))) {
              throw invalidInput(commands['local-app.scenarioExecute'], 'unknown scenario option');
            }
          }
          const signal = options?.signal;
          if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean' ||
              typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
            throw invalidInput(commands['local-app.scenarioExecute'], 'signal must be an AbortSignal');
          }
          if (signal?.aborted) {
            const error = new Error('Local-app scenario execution was canceled.');
            error.name = 'AbortError';
            return Promise.reject(error);
          }
          const timeoutMs = options?.timeoutMs;
          if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_SCENARIO_EXECUTE_TIMEOUT_MS)) {
            throw new Error(`${commands['local-app.scenarioExecute']}: timeoutMs is invalid`);
          }
          const selection =
            options?.selection !== undefined ? validateAppAIConfigSelection(options.selection) : undefined;
          const routePolicy =
            options?.routePolicy !== undefined ? validateRoutePolicyConstraint(options.routePolicy) : undefined;
          const callId = signal ? `scenario-execute-${crypto.randomUUID()}` : undefined;
          const operation = invokeChecked(
            commands['local-app.scenarioExecute'],
            {
              payload: {
                spec: canonical,
                ...(callId ? { callId } : {}),
                ...(timeoutMs ? { timeoutMs } : {}),
                ...(selection !== undefined ? { selection } : {}),
                ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
              },
            },
            (value) => {
              const res = assertRecord(value, `${commands['local-app.scenarioExecute']}: execute result is invalid`);
              if (canonical.type !== 'text-decide' && canonical.type !== 'text-generate') {
                validateProjectionValue(res, commands['local-app.scenarioExecute']);
              }
              const rerankItems = canonical.documents ?? canonical.imageArtifactIds;
              return projectNimiLocalAppScenarioExecuteResult(res, {
                ...(canonical.type === 'text-rerank' && Array.isArray(rerankItems) ? { rerankCount: rerankItems.length } : {}),
                ...(canonical.type === 'text-decide' ? { decide: canonical as unknown as NimiLocalAppTextDecideShellSpec } : {}),
              });
            },
          );
          if (!signal || !callId) return operation;
          return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (cb: () => void) => {
              if (settled) return;
              settled = true;
              signal.removeEventListener('abort', onAbort);
              cb();
            };
            const onAbort = () => {
              void invokeBridge(commands['local-app.scenarioExecute'], { payload: { action: 'cancel', callId } }).catch(() => undefined);
              const error = new Error('Local-app scenario execution was canceled.');
              error.name = 'AbortError';
              finish(() => reject(error));
            };
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) onAbort();
            operation.then(
              (v) => finish(() => resolve(v)),
              (e) => finish(() => reject(e)),
            );
          });
        },
      },
      scenarioJobs: {
        submit: (
          spec: NimiLocalAppScenarioJobSpec,
          options: NimiLocalAppScenarioJobSubmitOptions = {},
        ): Promise<NimiLocalAppScenarioJobSubmitResult> => {
          const validated = validateNimiLocalAppScenarioSpec(spec, false) as JsonObject;
          const selection =
            options.selection !== undefined ? validateAppAIConfigSelection(options.selection) : undefined;
          const routePolicy =
            options.routePolicy !== undefined ? validateRoutePolicyConstraint(options.routePolicy) : undefined;
          return invokeChecked(
            commands['local-app.scenarioJobSubmit'],
            {
              payload: {
                spec: validated,
                ...(options.clientSubmissionId !== undefined ? { clientSubmissionId: options.clientSubmissionId } : {}),
                ...(selection !== undefined ? { selection } : {}),
                ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
              },
            },
            projectNimiLocalAppScenarioJobSubmitResult,
          );
        },
        get: (jobId: string, clientSubmissionId?: string): Promise<NimiLocalAppScenarioJobGetResult> =>
          invokeChecked(
            commands['local-app.scenarioJobGet'],
            {
              payload:
                clientSubmissionId === undefined
                  ? { jobId: requiredText(jobId, 'jobId', commands['local-app.scenarioJobGet'], 128) }
                  : { clientSubmissionId },
            },
            projectNimiLocalAppScenarioJobGetResult,
          ),
        subscribe: (jobId: string) =>
          openEventStream<NimiLocalAppScenarioJobEvent>(
            commands['local-app.scenarioJobSubscribe'],
            { jobId: requiredText(jobId, 'jobId', commands['local-app.scenarioJobSubscribe'], 128) },
            projectNimiLocalAppScenarioJobEvent,
          ),
        cancel: (jobId: string, reason = ''): Promise<{ readonly job: NimiLocalAppScenarioJob }> =>
          invokeChecked(
            commands['local-app.scenarioJobCancel'],
            { payload: { jobId: requiredText(jobId, 'jobId', commands['local-app.scenarioJobCancel'], 128), reason } },
            projectNimiLocalAppScenarioJobEnvelope,
          ),
      },
      artifacts: {
        read: (artifactId: string) =>
          invokeChecked(
            commands['local-app.artifactRead'],
            { payload: { artifactId: requiredText(artifactId, 'artifactId', commands['local-app.artifactRead'], 128) } },
            (value) => {
              parseSafeProjection(value, commands['local-app.artifactRead']);
              return projectNimiLocalAppArtifactReadResult(value);
            },
          ),
        upload: (input: NimiLocalAppArtifactUploadShellInput): Promise<NimiLocalAppArtifactUploadResult> => {
          const prepared = validateNimiLocalAppArtifactUploadShellInput(input);
          return invokeChecked(commands['local-app.artifactUpload'], { payload: prepared }, (value) =>
            validateNimiLocalAppArtifactUploadResult(value, prepared),
          );
        },
      },
      voiceAssets: {
        delete: (voiceAssetId: string) =>
          invokeChecked(
            commands['local-app.voiceAssetsDelete'],
            { payload: { voiceAssetId: requiredText(voiceAssetId, 'voiceAssetId', commands['local-app.voiceAssetsDelete'], 128) } },
            (value) => {
              const record = assertRecord(value, commands['local-app.voiceAssetsDelete']);
              if (record.deleted !== true) throw new Error(`${commands['local-app.voiceAssetsDelete']}: deletion not confirmed`);
              return { deleted: true as const };
            },
          ),
        list: (input: { readonly pageSize?: number; readonly pageToken?: string } = {}): Promise<{
          readonly assets: readonly NimiLocalAppVoiceAsset[];
          readonly nextPageToken: string;
        }> =>
          invokeChecked(
            commands['local-app.voiceAssetsList'],
            { payload: { pageSize: input.pageSize ?? 0, pageToken: input.pageToken ?? '' } },
            (value) => {
              parseSafeProjection(value, commands['local-app.voiceAssetsList']);
              return projectNimiLocalAppVoiceAssetsListResult(value);
            },
          ),
      },
      realtime: {
        open: (input) => invokeLocalAppRecord(commands['local-app.aiRealtimeOpen'], input as JsonObject),
        appendInput: (input) => invokeLocalAppRecord(commands['local-app.aiRealtimeAppendInput'], input as JsonObject),
        submitOwnerControl: (input) => invokeLocalAppRecord(commands['local-app.aiRealtimeSubmitOwnerControl'], input as JsonObject),
        subscribe: (input) => openEventStream(commands['local-app.aiRealtimeSubscribe'], input as JsonObject, (v) => parseSafeProjection(v, commands['local-app.aiRealtimeSubscribe'])),
        interruptOutput: (input) => invokeLocalAppRecord(commands['local-app.aiRealtimeInterruptOutput'], input as JsonObject),
        close: (input) => invokeLocalAppRecord(commands['local-app.aiRealtimeClose'], input as JsonObject),
      },
      videoSessions: {
        open: (input) => invokeLocalAppRecord(commands['local-app.videoSessionOpen'], input as JsonObject),
        submitFrame: (input) => invokeLocalAppRecord(commands['local-app.videoSessionSubmit'], input as JsonObject),
        read: (input) => invokeLocalAppRecord(commands['local-app.videoSessionRead'], input as JsonObject),
        close: (input) => invokeLocalAppRecord(commands['local-app.videoSessionClose'], input as JsonObject),
      },
    },
    aiConfig: {
      get: (query?: NimiAIConfigQuery): Promise<NimiAIConfigSnapshot> =>
        invokeChecked(commands['local-app.aiConfigGet'], query ?? {}, (value) => {
          const snapshot = parseSafeProjection(value, commands['local-app.aiConfigGet']);
          rejectPortableAppAIConfigFields(snapshot, commands['local-app.aiConfigGet']);
          return projectNimiLocalAppAIConfigSnapshot(snapshot);
        }),
      overwrite: (input: NimiAIConfigOverwriteInput): Promise<NimiAIConfigOverwriteResult> => {
        const slotId = input.slotId !== undefined ? validateAIConfigSlotId(input.slotId) : undefined;
        const payload = {
          ...(slotId !== undefined ? { slotId } : {}),
          expectedRevision: requiredText(input.expectedRevision, 'expectedRevision', commands['local-app.aiConfigOverwrite']),
          capabilities: canonicalAIConfigCapabilities(input.capabilities, commands['local-app.aiConfigOverwrite']),
        };
        return invokeChecked(commands['local-app.aiConfigOverwrite'], payload, (value) => {
          const result = parseSafeProjection(value, commands['local-app.aiConfigOverwrite']);
          rejectPortableAppAIConfigFields(result, commands['local-app.aiConfigOverwrite']);
          return projectNimiLocalAppAIConfigOverwrite(result);
        });
      },
      listOptions: (query: NimiAIConfigOptionsQuery): Promise<NimiAIConfigOptionsResult> => {
        const presetSlotId =
          query.kind === 'preset-voices' && query.slotId !== undefined
            ? validateAIConfigSlotId(query.slotId)
            : undefined;
        const payload =
          query.kind === 'preset-voices'
            ? {
                kind: query.kind,
                capabilityContract: '',
                search: '',
                ...(presetSlotId !== undefined ? { slotId: presetSlotId } : {}),
              }
            : {
                kind: query.kind,
                capabilityContract: requiredText(query.capabilityContract, 'capabilityContract', commands['local-app.aiConfigLocalOptions']),
                ...(query.kind === 'cloud-targets'
                  ? { connectorRef: requiredText(query.connectorRef, 'connectorRef', commands['local-app.aiConfigLocalOptions']) }
                  : {}),
                ...(query.kind === 'external-targets'
                  ? { executorRef: requiredText(query.executorRef, 'executorRef', commands['local-app.aiConfigLocalOptions']) }
                  : {}),
                search: query.search ?? '',
              };
        return invokeChecked(commands['local-app.aiConfigLocalOptions'], payload, (value) => {
          const result = parseSafeProjection(value, commands['local-app.aiConfigLocalOptions']);
          rejectPortableAppAIConfigFields(result, commands['local-app.aiConfigLocalOptions']);
          return projectNimiLocalAppAIConfigOptions(result);
        });
      },
      seedFromAccountDefault: (input: NimiAIConfigSeedInput): Promise<NimiAIConfigSeedResult> => {
        const payload = validateNimiLocalAppAIConfigSeedInput(input) as unknown as JsonObject;
        return invokeChecked(commands['local-app.aiConfigSeedFromAccountDefault'], payload, (value) => {
          const result = parseSafeProjection(value, commands['local-app.aiConfigSeedFromAccountDefault']);
          return projectNimiLocalAppAIConfigSeed(result);
        });
      },
      deleteSlot: (input: NimiAIConfigDeleteSlotInput): Promise<NimiAIConfigDeleteSlotResult> => {
        const payload = validateNimiLocalAppAIConfigDeleteSlotInput(input) as unknown as JsonObject;
        return invokeChecked(commands['local-app.aiConfigDeleteSlot'], payload, (value) => {
          const result = parseSafeProjection(value, commands['local-app.aiConfigDeleteSlot']);
          return projectNimiLocalAppAIConfigDeleteSlot(result);
        });
      },
    },
    storage: {
      ...createNimiAppRuntimeStorageClient({
        readJson: (relativePath) => invokeBridge(commands['storage.readJson'], { payload: { relativePath } }),
        writeJson: (relativePath, value) => invokeBridge(commands['storage.writeJson'], { payload: { relativePath, value } }),
        removeJson: (relativePath) => invokeBridge(commands['storage.removeJson'], { payload: { relativePath } }),
      }),
      assets: {
        stat: (relativePath: string) =>
          invokeChecked(
            commands['storage.assetStat'],
            { payload: { relativePath: canonicalAssetPath(relativePath, commands['storage.assetStat']) } },
            (value) => parseSafeProjection(value, commands['storage.assetStat']) as unknown as NimiLocalAppAssetRecord,
          ),
        list: (input) =>
          invokeChecked(
            commands['storage.assetList'],
            { payload: { prefix: input.prefix, cursor: input.cursor ?? '', pageSize: input.pageSize ?? 0 } },
            (value) => parseSafeProjection(value, commands['storage.assetList']) as unknown as {
              readonly assets: readonly NimiLocalAppAssetRecord[];
              readonly nextCursor: string;
            },
          ),
        write: async (input) => {
          const opened = await invokeChecked(
            commands['storage.assetWriteOpen'],
            {
              payload: {
                relativePath: canonicalAssetPath(input.relativePath, commands['storage.assetWriteOpen']),
                mediaType: input.mediaType ?? '',
                overwrite: input.overwrite ?? false,
                ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }),
              },
            },
            (value) => requiredText(assertRecord(value, commands['storage.assetWriteOpen']).streamId, 'streamId', commands['storage.assetWriteOpen']),
          );
          let committed = false;
          try {
            for await (const chunk of assetBodyChunks(input.body, commands['storage.assetWriteChunk'])) {
              await invokeBridge(commands['storage.assetWriteChunk'], { payload: { streamId: opened, bodyChunk: chunk } });
            }
            const asset = await invokeChecked(
              commands['storage.assetWriteCommit'],
              { payload: { streamId: opened } },
              (value) => parseSafeProjection(value, commands['storage.assetWriteCommit']) as unknown as NimiLocalAppAssetRecord,
            );
            committed = true;
            return asset;
          } finally {
            if (!committed) {
              await invokeBridge(commands['storage.assetWriteAbort'], { payload: { streamId: opened } }).catch(() => undefined);
            }
          }
        },
        read: async (input): Promise<NimiLocalAppAssetReadResult> => {
          const opened = await invokeChecked(
            commands['storage.assetReadOpen'],
            {
              payload: {
                relativePath: canonicalAssetPath(input.relativePath, commands['storage.assetReadOpen']),
                ...(input.offset !== undefined ? { offset: input.offset } : {}),
                ...(input.length !== undefined ? { length: input.length } : {}),
              },
            },
            (value) => {
              const record = assertRecord(value, commands['storage.assetReadOpen']);
              return {
                streamId: requiredText(record.streamId, 'streamId', commands['storage.assetReadOpen']),
                asset: parseSafeProjection(record.asset, commands['storage.assetReadOpen']) as unknown as NimiLocalAppAssetRecord,
                range: parseSafeProjection(record.range, commands['storage.assetReadOpen']) as unknown as NimiLocalAppAssetReadResult['range'],
              };
            },
          );
          let closing: Promise<unknown> | undefined;
          const close = () =>
            (closing ??= invokeBridge(commands['storage.assetReadClose'], { payload: { streamId: opened.streamId } }).catch(() => undefined));
          const body: AsyncIterable<Uint8Array> = {
            [Symbol.asyncIterator]() {
              const reader = (async function* () {
                try {
                  for (;;) {
                    const next = await invokeChecked(
                      commands['storage.assetReadNext'],
                      { payload: { streamId: opened.streamId } },
                      (value) => assertRecord(value, commands['storage.assetReadNext']),
                    );
                    if (next.completed === true) return;
                    yield new Uint8Array(next.bodyChunk as Uint8Array);
                  }
                } finally {
                  await close();
                }
              })();
              return {
                next: () => reader.next(),
                return: async () => {
                  await close();
                  return reader.return(undefined);
                },
                throw: async (error) => {
                  await close();
                  return reader.throw(error);
                },
              };
            },
          };
          return Object.freeze({ asset: opened.asset, range: opened.range, body });
        },
        remove: (relativePath: string) =>
          invokeChecked(
            commands['storage.assetRemove'],
            { payload: { relativePath: canonicalAssetPath(relativePath, commands['storage.assetRemove']) } },
            (value) => parseSafeProjection(value, commands['storage.assetRemove']) as unknown as { readonly removed: boolean },
          ),
        move: (input) =>
          invokeChecked(
            commands['storage.assetMove'],
            {
              payload: {
                fromRelativePath: canonicalAssetPath(input.from, commands['storage.assetMove']),
                toRelativePath: canonicalAssetPath(input.to, commands['storage.assetMove']),
                overwrite: input.overwrite ?? false,
              },
            },
            (value) => parseSafeProjection(value, commands['storage.assetMove']) as unknown as NimiLocalAppAssetRecord,
          ),
        reveal: (relativePath: string) =>
          invokeChecked(
            commands['storage.assetReveal'],
            { payload: { relativePath: canonicalAssetPath(relativePath, commands['storage.assetReveal']) } },
            () => ({ revealed: true as const }),
          ),
        adoptArtifact: (input) =>
          invokeChecked(
            commands['storage.assetAdopt'],
            {
              payload: {
                artifactId: requiredText(input.artifactId, 'artifactId', commands['storage.assetAdopt']),
                relativePath: canonicalAssetPath(input.relativePath, commands['storage.assetAdopt']),
                overwrite: input.overwrite ?? false,
              },
            },
            (value) => parseSafeProjection(value, commands['storage.assetAdopt']) as unknown as NimiLocalAppAssetRecord,
          ),
      },
    },
    realm: {
      chat: {
        list: (input = {}) => invokeLocalAppRecord(commands['local-app.realmChatList'], input as JsonObject),
      },
      worldCore: {
        getCreationEligibility: () => invokeChecked(commands['local-app.realmWorldCreationEligibilityGet'], {}, (v) => {
          const command = commands['local-app.realmWorldCreationEligibilityGet'];
          const record = assertRecord(v, command);
          assertProjectionKeys(record, ['canCreateWorld'], command, 'world creation eligibility');
          if (typeof record.canCreateWorld !== 'boolean') throw new Error(command + ': invalid world creation eligibility');
          return Object.freeze({ canCreateWorld: record.canCreateWorld });
        }),
        list: (input = {}) => listRealmRecords('realmWorldCoreList', input),
        create: (input) => invokeWorldRecord(commands['local-app.realmWorldCoreCreate'], input as JsonObject),
        get: (worldId) => invokeWorldRecord(commands['local-app.realmWorldCoreGet'], { worldId }),
        replace: (worldId, input) => invokeWorldRecord(commands['local-app.realmWorldCoreReplace'], { worldId, body: input }),
        listCharacters: (worldId, input = {}) => listRealmRecords('realmWorldCharacterList', input, worldId),
        getCharacter: (characterId) => invokeWorldRecord(commands['local-app.realmWorldCharacterGet'], { characterId }),
        createCharacter: (worldId, input) => invokeWorldRecord(commands['local-app.realmWorldCharacterCreate'], { worldId, body: input }),
        replaceCharacter: (characterId, input) => invokeWorldRecord(commands['local-app.realmWorldCharacterReplace'], { characterId, body: input }),
        listEntities: (worldId, input = {}) => listRealmRecords('realmWorldEntityList', input, worldId),
        getEntity: (entityId) => invokeWorldRecord(commands['local-app.realmWorldEntityGet'], { entityId }),
        createEntity: (worldId, input) => invokeWorldRecord(commands['local-app.realmWorldEntityCreate'], { worldId, body: input }),
        listRelationships: (worldId, input = {}) => listRealmRecords('realmWorldRelationshipList', input, worldId),
        getRelationship: (relationshipId) => invokeWorldRecord(commands['local-app.realmWorldRelationshipGet'], { relationshipId }),
      },
      personaCharacter: {
        listOwned: (input = {}) => listRealmRecords('realmPersonaCharacterListOwned', input),
        getOwned: (personaCharacterId) => invokePersonaRecord(commands['local-app.realmPersonaCharacterGetOwned'], { personaCharacterId }),
        create: (input) => invokePersonaRecord(commands['local-app.realmPersonaCharacterCreate'], input as unknown as JsonObject),
        replace: (input) => invokePersonaRecord(commands['local-app.realmPersonaCharacterReplace'], input as unknown as JsonObject),
        delete: (personaCharacterId) => invokeChecked(commands['local-app.realmPersonaCharacterDelete'], { payload: { personaCharacterId } }, value => {
          const command = commands['local-app.realmPersonaCharacterDelete'];
          const record = assertRecord(value, command);
          assertProjectionKeys(record, ['personaCharacterId', 'deleted'], command, 'persona deletion');
          if (record.personaCharacterId !== personaCharacterId || record.deleted !== true) throw new Error(command + ': invalid deletion result');
          return Object.freeze({ personaCharacterId, deleted: true });
        }),
      },
      realtime: {
        open: () => invokeLocalAppRecord(commands['local-app.realmRealtimeOpen'], {}),
        subscribe: (input) => openEventStream(commands['local-app.realmRealtimeSubscribe'], input as JsonObject, (v) => parseSafeProjection(v, commands['local-app.realmRealtimeSubscribe'])),
        ack: (input) => invokeLocalAppRecord(commands['local-app.realmRealtimeAck'], input as JsonObject),
        closeSubscription: (input) => invokeLocalAppRecord(commands['local-app.realmRealtimeSubscriptionClose'], input as JsonObject),
        closeChannel: (input) => invokeLocalAppRecord(commands['local-app.realmRealtimeChannelClose'], input as JsonObject),
      },
    },
    agents: {
      listCharacters: (input) => invokeChecked(commands['local-app.characterSourceList'], input, (v) => assertRecord(v, commands['local-app.characterSourceList'])),
      connectCharacter: (input) => invokeChecked(commands['local-app.characterSourceConnect'], input, (v) => assertRecord(v, commands['local-app.characterSourceConnect'])),
      getIntroduction: (input) => invokeChecked(commands['local-app.agentIntroductionGet'], input, (v) => assertRecord(v, commands['local-app.agentIntroductionGet'])),
      listReferences: () =>
        invokeChecked(commands['local-app.agentReferenceList'], {}, (v) => {
          if (!Array.isArray(v)) throw new Error(`${commands['local-app.agentReferenceList']}: expected array`);
          return v as readonly {
            readonly agentBinding: string;
            readonly activityAgentRef: string;
            readonly agentHandle: NimiLocalAppAgentHandle;
            readonly displayName: string;
            readonly avatarUrl: string | null;
          }[];
        }),
    },
    agentConfigure: {
      conversationContext: {
        update: (input) => invokeLocalAppRecord(commands['local-app.agentUpdateConversationContext'], input as unknown as JsonObject),
      },
      manager: {
        snapshot: (input) => invokeLocalAppRecord(commands['local-app.agentManagerSnapshot'], input as unknown as JsonObject),
      },
      sharedAIConfig: {
        get: (): Promise<NimiSharedLocalAgentAIConfigSnapshot> =>
          invokeChecked(commands['local-app.sharedAgentAIConfigGet'], {}, (value) =>
            projectNimiLocalAppSharedAgentAIConfigSnapshot(parseSafeProjection(value, commands['local-app.sharedAgentAIConfigGet'])),
          ),
        overwrite: (input: NimiAIConfigOverwriteInput): Promise<NimiSharedLocalAgentAIConfigOverwriteResult> =>
          invokeChecked(
            commands['local-app.sharedAgentAIConfigOverwrite'],
            {
              payload: {
                expectedRevision: input.expectedRevision,
                capabilities: canonicalAIConfigCapabilities(input.capabilities, commands['local-app.sharedAgentAIConfigOverwrite']),
              },
            },
            (value) =>
              projectNimiLocalAppSharedAgentAIConfigOverwrite(
                parseSafeProjection(value, commands['local-app.sharedAgentAIConfigOverwrite']),
              ),
          ),
        listOptions: (query: NimiSharedLocalAgentAIConfigOptionsQuery): Promise<NimiSharedLocalAgentAIConfigOptionsResult> => {
          const command = commands['local-app.sharedAgentAIConfigLocalOptions'];
          if (query.kind === 'voice-assets') assertProjectionKeys(query, ['kind'], command, 'voice options');
          else validateNimiLocalAppAIConfigOptionsQuery(query);
          const voiceQuery = query.kind === 'preset-voices' || query.kind === 'voice-assets';
          return invokeChecked(command, {
            kind: query.kind,
            capabilityContract: voiceQuery ? '' : query.capabilityContract,
            ...(query.kind === 'cloud-targets' ? { connectorRef: query.connectorRef } : {}),
            ...(query.kind === 'external-targets' ? { executorRef: query.executorRef } : {}),
            search: voiceQuery ? '' : query.search ?? '',
          }, value => {
            const result = parseSafeProjection(value, command);
            if (result.kind !== 'preset-voices' && result.kind !== 'voice-assets') rejectPortableAppAIConfigFields(result, command);
            return projectNimiLocalAppSharedAgentAIConfigOptions(result);
          });
        },
      },
      autonomy: {
        snapshot: (input) => invokeLocalAppRecord(commands['local-app.agentAutonomySnapshot'], input as unknown as JsonObject),
        update: (input) => invokeLocalAppRecord(commands['local-app.agentUpdateAutonomy'], input as unknown as JsonObject),
      },
      presentation: {
        snapshot: (input) => invokeLocalAppRecord(commands['local-app.agentPresentationSnapshot'], input as unknown as JsonObject),
        readAsset: (input) => invokeLocalAppRecord(commands['local-app.agentPresentationReadAsset'], input as unknown as JsonObject),
        commit: (input) => invokeLocalAppRecord(commands['local-app.agentCommitPresentation'], input as unknown as JsonObject),
      },
      memory: {
        inspect: (input) => invokeLocalAppRecord(commands['local-app.agentMemoryInspect'], input as unknown as JsonObject),
        correct: (input) => invokeLocalAppRecord(commands['local-app.agentMemoryCorrect'], input as unknown as JsonObject),
        forget: (input) => invokeLocalAppRecord(commands['local-app.agentMemoryForget'], input as unknown as JsonObject),
        setEnabled: (input) => invokeLocalAppRecord(commands['local-app.agentMemorySwitch'], input as unknown as JsonObject),
        deleteAll: (input) => invokeLocalAppRecord(commands['local-app.agentMemoryDelete'], input as unknown as JsonObject),
      },
    },
    agentWork: {
      listReferences: async () => (await invokeLocalAppRecord(commands['local-app.agentWorkReferenceList'], {})).references,
      start: (input) => invokeLocalAppRecord(commands['local-app.agentWorkStart'], input as unknown as JsonObject),
      get: (input) => invokeLocalAppRecord(commands['local-app.agentWorkGet'], input as unknown as JsonObject),
      status: (input) => invokeLocalAppRecord(commands['local-app.agentWorkStatus'], input as unknown as JsonObject),
      listToolCalls: (input) => invokeLocalAppRecord(commands['local-app.agentWorkToolCallsList'], input as unknown as JsonObject),
      submitToolResult: (input) => invokeLocalAppRecord(commands['local-app.agentWorkToolResultSubmit'], input as unknown as JsonObject),
      cancel: (input) => invokeLocalAppRecord(commands['local-app.agentWorkCancel'], input as unknown as JsonObject),
      subscribe: (input) => openPullStream(commands['local-app.agentWorkSubscribe'], input as unknown as JsonObject),
    },
    integration: {
      listCatalog: () => invokeLocalAppRecord(commands['local-app.integrationListCatalog'], {}),
      listConnections: () => invokeLocalAppRecord(commands['local-app.integrationListConnections'], {}),
      invoke: (input) => invokeLocalAppRecord(commands['local-app.integrationInvoke'], input as unknown as JsonObject),
      getCall: (input) => invokeLocalAppRecord(commands['local-app.integrationGetCall'], input as unknown as JsonObject),
      listCalls: (input) => invokeLocalAppRecord(commands['local-app.integrationListCalls'], input as unknown as JsonObject),
      cancelCall: (input) => invokeLocalAppRecord(commands['local-app.integrationCancelCall'], input as unknown as JsonObject),
      registerProvider: (input) => invokeLocalAppRecord(commands['local-app.integrationRegisterProvider'], input as unknown as JsonObject),
      unregisterProvider: (input) => invokeLocalAppRecord(commands['local-app.integrationUnregisterProvider'], input as unknown as JsonObject),
      pollProvider: (input) => invokeLocalAppRecord(commands['local-app.integrationPollProvider'], input as unknown as JsonObject),
      completeProvider: (input) => invokeLocalAppRecord(commands['local-app.integrationCompleteProvider'], input as unknown as JsonObject),
      getManagement: () => invokeLocalAppRecord(commands['local-app.integrationGetManagement'], {}),
      putConnection: (input) => invokeLocalAppRecord(commands['local-app.integrationPutConnection'], input as unknown as JsonObject),
      removeConnection: (input) => invokeLocalAppRecord(commands['local-app.integrationRemoveConnection'], input as unknown as JsonObject),
      setPermission: (input) => invokeLocalAppRecord(commands['local-app.integrationSetPermission'], input as unknown as JsonObject),
      startConnectionSetup: (input) => invokeLocalAppRecord(commands['local-app.integrationStartConnectionSetup'], input as unknown as JsonObject),
      getConnectionSetup: (input) => invokeLocalAppRecord(commands['local-app.integrationGetConnectionSetup'], input as unknown as JsonObject),
      submitConnectionSetup: (input) => invokeLocalAppRecord(commands['local-app.integrationSubmitConnectionSetup'], input as unknown as JsonObject),
      cancelConnectionSetup: (input) => invokeLocalAppRecord(commands['local-app.integrationCancelConnectionSetup'], input as unknown as JsonObject),
    },
    conversation: {
      cancelFollowUp: (input: NimiLocalAppConversationFollowUpCancelInput) =>
        invokeLocalAppRecord(commands['local-app.conversationFollowUpCancel'], input as unknown as JsonObject),
      open: (input) => invokeLocalAppRecord(commands['local-app.conversationOpen'], input as unknown as JsonObject),
      send: (input) => {
        const record = input as unknown as JsonObject;
        if (record.retryOfTurnId !== undefined) {
          return invokeLocalAppRecord(commands['local-app.conversationSendTurn'], record);
        }
        return invokeLocalAppRecord(commands['local-app.conversationSendTurn'], {
          ...record,
          parts: validateNimiLocalAppConversationInputParts(record.parts as never),
          ...(record.quote !== undefined
            ? { quote: validateNimiLocalAppConversationQuoteInput(record.quote as NimiLocalAppConversationQuoteInput) }
            : {}),
        });
      },
      uploadAttachment: (input) =>
        invokeLocalAppRecord(commands['local-app.conversationAttachmentUpload'], {
          ...input,
          bytes: copyNimiLocalAppBytes(input.bytes),
        }),
      readArtifact: (input) =>
        invokeChecked(commands['local-app.conversationArtifactRead'], { payload: input }, (value) => {
          const record = assertRecord(value, commands['local-app.conversationArtifactRead']);
          assertProjectionKeys(record, ['artifactId', 'bytes', 'mimeType', 'byteLength'], commands['local-app.conversationArtifactRead'], 'artifact read');
          return Object.freeze({
            artifactId: requiredText(record.artifactId, 'artifactId', commands['local-app.conversationArtifactRead']),
            bytes: exactNimiLocalAppBytes(record.bytes as Uint8Array),
            mimeType: requiredText(record.mimeType, 'mimeType', commands['local-app.conversationArtifactRead'], 128),
            byteLength: record.byteLength as number,
          });
        }),
      transcribeVoice: (input, options) => {
        const operation = invokeLocalAppRecord(commands['local-app.conversationVoiceTranscribe'], {
          ...input,
          audioBytes: copyNimiLocalAppBytes(input.audioBytes),
        });
        const signal = options?.signal;
        if (!signal) return operation;
        return new Promise((resolve, reject) => {
          let settled = false;
          const finish = (cb: () => void) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            cb();
          };
          const onAbort = () => {
            void invokeBridge(commands['local-app.conversationVoiceTranscribe'], {
              payload: { action: 'cancel', requestId: input.requestId },
            }).catch(() => undefined);
            const error = new Error('Local-app conversation voice transcription was canceled.');
            error.name = 'AbortError';
            finish(() => reject(error));
          };
          signal.addEventListener('abort', onAbort, { once: true });
          operation.then(
            (v) => finish(() => resolve(v)),
            (e) => finish(() => reject(e)),
          );
        });
      },
      renderVoice: (input) => invokeLocalAppRecord(commands['local-app.conversationVoiceRender'], input as unknown as JsonObject),
      interruptTurn: (input) => invokeLocalAppRecord(commands['local-app.conversationInterruptTurn'], input as unknown as JsonObject),
      subscribe: (input) =>
        openEventStream(commands['local-app.conversationSubscribe'], input as unknown as JsonObject, (event) => {
          parseSafeProjection(event, commands['local-app.conversationSubscribe']);
          return projectNimiLocalAppConversationEvent(event);
        }),
      snapshot: (input) =>
        invokeChecked(commands['local-app.conversationSnapshot'], { payload: input }, (value) => {
          parseSafeProjection(value, commands['local-app.conversationSnapshot']);
          return projectNimiLocalAppConversationSnapshot(value);
        }),
      readMessage: (input) =>
        invokeChecked(commands['local-app.conversationMessageRead'], { payload: input }, (value) =>
          projectNimiLocalAppConversationMessageReadResult(value),
        ),
    },
    embodiment: {
      snapshot: (input) => invokeLocalAppRecord(commands['local-app.embodimentSnapshot'], input as unknown as JsonObject),
      subscribe: (input) => openPullStream(commands['local-app.embodimentSubscribe'], input as unknown as JsonObject),
    },
    activity: {
      put: (input) => invokeLocalAppRecord(commands['local-app.activityPut'], validateNimiAppActivityShellPutInput(input) as unknown as JsonObject),
      list: (input) => invokeLocalAppRecord(commands['local-app.activityList'], validateNimiAppActivityShellListInput(input) as unknown as JsonObject),
      subscribe: (input) => openPullStream(commands['local-app.activitySubscribe'], input as unknown as JsonObject),
      markRead: (input) => invokeLocalAppRecord(commands['local-app.activityMarkRead'], input as unknown as JsonObject),
      open: (input) => invokeLocalAppRecord(commands['local-app.activityOpen'], input as unknown as JsonObject),
      openRequests: {
        subscribe: () => openPullStream(commands['local-app.activityOpenRequestsSubscribe'], {}),
        complete: (input) => invokeLocalAppRecord(commands['local-app.activityOpenRequestComplete'], input as unknown as JsonObject),
      },
    },
    agentRealtime: {
      open: (input) => invokeLocalAppRecord(commands['local-app.agentRealtimeOpen'], input as JsonObject),
      appendInput: (input) => invokeLocalAppRecord(commands['local-app.agentRealtimeAppendInput'], input as JsonObject),
      subscribe: (input) => openEventStream(commands['local-app.agentRealtimeSubscribe'], input as JsonObject, (v) => parseSafeProjection(v, commands['local-app.agentRealtimeSubscribe'])),
      status: (input) => invokeLocalAppRecord(commands['local-app.agentRealtimeStatus'], input as JsonObject),
      interruptOutput: (input) => invokeLocalAppRecord(commands['local-app.agentRealtimeInterruptOutput'], input as JsonObject),
      close: (input) => invokeLocalAppRecord(commands['local-app.agentRealtimeClose'], input as JsonObject),
    },
  };
}

function validateStorageJsonValue(
  value: unknown,
  command: string,
  depth = 0,
  nodes = { value: 0 },
): void {
  nodes.value += 1;
  if (depth > 32 || nodes.value > 100_000) throw new Error(`${command}: value exceeds structural bounds`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateStorageJsonValue(entry, command, depth + 1, nodes);
    return;
  }
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${command}: value is not JSON-compatible`);
  }
  for (const entry of Object.values(value as Record<string, unknown>)) {
    validateStorageJsonValue(entry, command, depth + 1, nodes);
  }
}

function invokeWorldRecord(command: string, payload: JsonObject): Promise<JsonObject> {
  return invokeChecked(command, { payload }, value => parseWorldCreatorProjection(value, command));
}

function invokePersonaRecord(command: string, payload: JsonObject): Promise<JsonObject> {
  return invokeChecked(command, { payload }, value => {
    const record = assertRecord(value, command);
    validateStorageJsonValue(record, command);
    return Object.freeze(record);
  });
}

function parseWorldCreatorProjection(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command}: expected a Realm source record`);
  validateStorageJsonValue(record, command);
  const { core, profile, ...frame } = record;
  const frameKeys = ['id', 'schemaVersion', 'contentRevision', 'contentHash', 'origin', 'createdAt', 'updatedAt',
    'creatorId', 'worldId', 'visibility', 'lorebookDeclaration', 'worldEntityRef', 'validity', 'materializationReadiness', 'sourceHash',
    'kind', 'sourceEntityId', 'targetEntityId', 'type'];
  if (Object.keys(frame).some((key) => !frameKeys.includes(key))) throw new Error(`${command}: invalid Realm source frame`);
  validateProjectionValue(frame, command);
  const source = profile ?? core;
  if (source !== undefined) {
    const assets = assertRecord(source, `${command}: source must be an object`).assets;
    if (assets !== undefined) {
      const refs = assertRecord(assets, `${command}: assets must be an object`).externalRefs;
      if (refs !== undefined) validateProjectionValue(refs, command);
    }
  }
  return Object.freeze(record);
}
const realmListFields = {
  realmWorldCoreList: ['visibility', 'take'],
  realmWorldCharacterList: ['visibility', 'afterId', 'take'],
  realmWorldEntityList: ['kind', 'afterId', 'take'],
  realmWorldRelationshipList: ['entityId', 'sourceEntityId', 'targetEntityId', 'type', 'afterId', 'take'],
  realmPersonaCharacterListOwned: ['worldId', 'visibility', 'afterId', 'take'],
} satisfies Record<string, string[]>;

function listRealmRecords(kind: keyof typeof realmListFields, input: unknown, worldId?: string): Promise<readonly JsonObject[]> {
  const command = commands[`local-app.${kind}`];
  const fields: readonly string[] = realmListFields[kind];
  const persona = kind === 'realmPersonaCharacterListOwned';
  const bounded = kind !== 'realmWorldCoreList';
  const query = assertRecord(input, `${command}: invalid list query`);
  const payload: JsonObject = bounded && !persona ? { worldId: requiredText(worldId, 'worldId', command) } : {};
  for (const [key, value] of Object.entries(query)) {
    if (!fields.includes(key)) throw invalidInput(command, `unknown field ${key}`);
    if (value === undefined) continue;
    if (key === 'take') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (bounded ? 1 : 0) || (bounded && value > 500)) {
        throw invalidInput(command, 'take is invalid');
      }
      payload.take = value;
    } else if (key === 'visibility') {
      if (value !== 'public' && value !== 'private' && value !== 'unlisted' && !(value === 'system' && !persona)) {
        throw invalidInput(command, 'visibility is invalid');
      }
      payload.visibility = value;
    } else {
      payload[key] = requiredText(value, key, command);
    }
  }
  return invokeChecked(command, { payload }, value => {
    if (!Array.isArray(value) || (bounded && value.length > 500)) throw new Error(`${command}: invalid Realm list array`);
    return Object.freeze(value.map(item => {
      if (!persona) return parseWorldCreatorProjection(item, command);
      const record = assertRecord(item, `${command}: invalid PersonaCharacter record`);
      validateStorageJsonValue(record, command);
      return Object.freeze(record);
    }));
  });
}
