import {
  projectNimiLocalAppArtifactReadResult,
  projectNimiLocalAppScenarioExecuteResult,
  projectNimiLocalAppScenarioJobEnvelope,
  projectNimiLocalAppScenarioJobEvent,
  projectNimiLocalAppScenarioJobGetResult,
  projectNimiLocalAppScenarioJobSubmitResult,
  projectNimiLocalAppTextTurnEvent,
  projectNimiLocalAppVoiceAssetsListResult,
  validateAppAIConfigSelection,
  validateNimiLocalAppArtifactUploadResult,
  validateNimiLocalAppArtifactUploadShellInput,
  validateNimiLocalAppScenarioSpec,
  validateNimiLocalAppTextDecideShellSpec,
  validateNimiLocalAppTextInput,
  validateNimiLocalAppTextSpecInput,
  validateRoutePolicyConstraint,
  type NimiAppAIConfigSelection,
  type NimiLocalAppArtifactUploadResult,
  type NimiLocalAppArtifactUploadShellInput,
  type NimiLocalAppImageGenerateSpec,
  type NimiLocalAppScenarioArtifact,
  type NimiLocalAppScenarioExecuteResult,
  type NimiLocalAppScenarioExecuteShellSpec,
  type NimiLocalAppScenarioJob,
  type NimiLocalAppScenarioJobEvent,
  type NimiLocalAppScenarioJobGetResult,
  type NimiLocalAppScenarioJobSpec,
  type NimiLocalAppScenarioJobSubmitOptions as SdkScenarioJobSubmitOptions,
  type NimiLocalAppScenarioJobSubmitResult,
  type NimiLocalAppScenarioTimestamp,
  type NimiLocalAppTextDecideShellSpec,
  type NimiLocalAppTextTurnEvent,
  type NimiLocalAppTextTurnInput,
  type NimiLocalAppTextTurnSpecInput,
  type NimiLocalAppVoiceAsset,
  type NimiRoutePolicyConstraint,
} from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import {
  getNimiContentRefusalPresentationEpoch,
  observeNimiSubmittedJob,
  rememberNimiScenarioJobSubmission,
} from './content-refusal.js';
import { invoke, invokeChecked } from './invoke.js';
import { openNimiLocalAppAIStream, type NimiLocalAppStream } from './local-app-streams.js';
import {
  MAX_TEXT_CANDIDATE_RESULT_BYTES,
  assertAllowedInputKeys,
  boundedSafeInteger,
  invalidInput,
  nonNegativeInteger,
  parseSafeProjection,
  requiredText,
  requiredUtf8Text,
  validateProjectionValue,
} from './local-app-validation.js';
import { assertRecord } from './types.js';
import type { JsonObject, JsonValue } from './types.js';

export type {
  NimiLocalAppArtifactUploadResult,
  NimiLocalAppImageGenerateSpec,
  NimiLocalAppScenarioArtifact,
  NimiLocalAppScenarioExecuteResult,
  NimiLocalAppScenarioJob,
  NimiLocalAppScenarioJobEvent,
  NimiLocalAppScenarioJobGetResult,
  NimiLocalAppScenarioJobSpec,
  NimiLocalAppScenarioJobSubmitResult,
  NimiLocalAppScenarioTimestamp,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
  NimiLocalAppTextTurnSpecInput,
  NimiLocalAppVoiceAsset,
};

export type NimiLocalAppScenarioExecuteSpec = NimiLocalAppScenarioExecuteShellSpec;

/** Per-call control; the Host, not the renderer, owns the native call identity. */
export type NimiLocalAppScenarioExecuteOptions = {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
};

export type NimiLocalAppScenarioJobSubmitOptions = SdkScenarioJobSubmitOptions;

const AIC_COMMANDS = {
  textTurnStream: NIMI_STANDARD_SHELL_COMMANDS['local-app.textTurnStream'],
  scenarioExecute: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
  scenarioJobSubmit: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
  scenarioJobGet: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobGet'],
  scenarioJobSubscribe: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubscribe'],
  scenarioJobCancel: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobCancel'],
  artifactRead: NIMI_STANDARD_SHELL_COMMANDS['local-app.artifactRead'],
  artifactUpload: NIMI_STANDARD_SHELL_COMMANDS['local-app.artifactUpload'],
  voiceAssetsList: NIMI_STANDARD_SHELL_COMMANDS['local-app.voiceAssetsList'],
  voiceAssetsDelete: NIMI_STANDARD_SHELL_COMMANDS['local-app.voiceAssetsDelete'],
} as const;

let scenarioExecuteCallSequence = 0;

function canonicalTextTurnInput(
  input: NimiLocalAppTextTurnInput,
  command: string,
): JsonObject {
  // @nimi-authority: rule.nimi.sdks.feature-clients.local-app-text-behaviors
  try {
    return validateNimiLocalAppTextInput(input) as unknown as JsonObject;
  } catch {
    throw invalidInput(command, 'text input is invalid');
  }
}

function canonicalTextTurnSpecInput(
  input: NimiLocalAppTextTurnSpecInput,
  command: string,
): JsonObject {
  try {
    return validateNimiLocalAppTextSpecInput(input) as unknown as JsonObject;
  } catch {
    throw invalidInput(command, 'text input is invalid');
  }
}

export async function streamNimiLocalAppTextTurn(
  input: NimiLocalAppTextTurnInput,
): Promise<NimiLocalAppStream<NimiLocalAppTextTurnEvent>> {
  const command = AIC_COMMANDS.textTurnStream;
  // Runtime and the protected carrier enforce the exact shared budget
  // before JSON parsing. Only count a lower bound in this projection.
  const utf8 = new TextEncoder();
  let deltaBytes = 0;
  return openNimiLocalAppAIStream(
    command,
    canonicalTextTurnInput(input, command),
    (value) => {
      const event = projectNimiLocalAppTextTurnEvent(value);
      if ((event.type === 'delta' || event.type === 'reasoning-summary') && typeof event.text === 'string') {
        deltaBytes += utf8.encode(event.text).byteLength;
      }
      if (event.type === 'tool-call') {
        const { id, name, arguments: args } = event.toolCall;
        // The original numeric tokens are gone (1e20 may expand to 21
        // digits). A number costs at least one byte. Keep all string and
        // structure bytes without counting the shell's property names.
        const minimum = JSON.stringify(args, (_, value) => typeof value === 'number' ? 0 : value);
        deltaBytes += utf8.encode(id).length + utf8.encode(name).length + utf8.encode(minimum).length;
      }
      if (event.type === 'reasoning-continuity') deltaBytes += event.carrier.payload.length;
      if (deltaBytes > MAX_TEXT_CANDIDATE_RESULT_BYTES) throw new Error(`${command}: text-turn output is too large`);
      return event;
    },
  );
}

// @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
export function executeNimiLocalAppScenario(
  spec: NimiLocalAppScenarioExecuteSpec,
  options?: NimiLocalAppScenarioExecuteOptions,
): Promise<NimiLocalAppScenarioExecuteResult> {
  const command = AIC_COMMANDS.scenarioExecute;
  const canonical = canonicalScenarioSpec(spec, command);
  const call = scenarioExecuteOptions(options, command, canonical);
  const signal = call.signal;
  if (signal?.aborted) return Promise.reject(scenarioExecuteAbortError());
  // A renderer correlation only names this call for cancel on the same
  // command; the Host keeps it per sender and chooses the native identity.
  const callId = signal ? createScenarioExecuteCallId() : undefined;
  const operation = invokeChecked(command, { payload: {
    spec: canonical,
    ...(callId ? { callId } : {}),
    ...(call.timeoutMs !== undefined ? { timeoutMs: call.timeoutMs } : {}),
    ...(call.selection !== undefined ? { selection: call.selection } : {}),
    ...(call.routePolicy !== undefined && call.routePolicy !== 'unspecified' ? { routePolicy: call.routePolicy } : {}),
  } }, (value) => parseScenarioExecute(value, command, canonical));
  if (!signal || !callId) return operation;
  return abortableScenarioExecute(command, callId, signal, operation);
}

function scenarioExecuteOptions(
  options: NimiLocalAppScenarioExecuteOptions | undefined,
  command: string,
  spec: JsonObject,
): NimiLocalAppScenarioExecuteOptions {
  if (options === undefined) return {};
  assertAllowedInputKeys(options, ['signal', 'timeoutMs', 'selection', 'routePolicy'], [], command);
  const timeoutLimit = spec.type === 'text-generate' && Array.isArray(spec.tools) && spec.tools.length > 0
    ? 300_000 : 120_000;
  const signal = options.signal;
  if (signal !== undefined && (!signal || typeof signal !== 'object' || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    throw invalidInput(command, 'signal must be an AbortSignal');
  }
  let selection: NimiAppAIConfigSelection | undefined;
  if (options.selection !== undefined) {
    try {
      selection = validateAppAIConfigSelection(options.selection);
    } catch {
      throw invalidInput(command, 'selection is invalid');
    }
  }
  let routePolicy: NimiRoutePolicyConstraint | undefined;
  if (options.routePolicy !== undefined) {
    try {
      routePolicy = validateRoutePolicyConstraint(options.routePolicy);
    } catch {
      throw invalidInput(command, 'routePolicy is invalid');
    }
  }
  return {
    ...(signal !== undefined ? { signal } : {}),
    ...(options.timeoutMs !== undefined
      ? { timeoutMs: boundedSafeInteger(options.timeoutMs, 'timeoutMs', command, 1, timeoutLimit) }
      : {}),
    ...(selection !== undefined ? { selection } : {}),
    ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
  };
}

function createScenarioExecuteCallId(): string {
  scenarioExecuteCallSequence += 1;
  const random = new Uint32Array(2);
  const crypto = (globalThis as { readonly crypto?: { getRandomValues?: (array: Uint32Array) => Uint32Array } }).crypto;
  if (typeof crypto?.getRandomValues === 'function') {
    crypto.getRandomValues(random);
  } else {
    random[0] = Math.floor(Math.random() * 0x1_0000_0000);
    random[1] = Math.floor(Math.random() * 0x1_0000_0000);
  }
  return `scenario-execute-${Date.now().toString(36)}-${scenarioExecuteCallSequence}-${random[0]!.toString(36)}${random[1]!.toString(36)}`;
}

function scenarioExecuteAbortError(): Error {
  const error = new Error('Local-app scenario execution was canceled.');
  error.name = 'AbortError';
  return error;
}

function abortableScenarioExecute(
  command: string,
  callId: string,
  signal: AbortSignal,
  operation: Promise<NimiLocalAppScenarioExecuteResult>,
): Promise<NimiLocalAppScenarioExecuteResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => {
      // Settle without waiting for Runtime; the Host drops the native call.
      void invoke(command, { payload: { action: 'cancel', callId } }).catch(() => undefined);
      finish(() => reject(scenarioExecuteAbortError()));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    operation.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r102
export function submitNimiLocalAppScenarioJob(
  spec: NimiLocalAppScenarioJobSpec,
  options: NimiLocalAppScenarioJobSubmitOptions = {},
): Promise<NimiLocalAppScenarioJobSubmitResult> {
  const command = AIC_COMMANDS.scenarioJobSubmit;
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const startedAtMs = Date.now();
  assertAllowedInputKeys(options, ['clientSubmissionId', 'selection', 'routePolicy'], [], command);
  const clientSubmissionId = options.clientSubmissionId;
  if (clientSubmissionId !== undefined && (typeof clientSubmissionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientSubmissionId))) {
    throw invalidInput(command, 'clientSubmissionId requires a bounded Job action id');
  }
  let selection: NimiAppAIConfigSelection | undefined;
  if (options.selection !== undefined) {
    try {
      selection = validateAppAIConfigSelection(options.selection);
    } catch {
      throw invalidInput(command, 'selection is invalid');
    }
  }
  let routePolicy: NimiRoutePolicyConstraint | undefined;
  if (options.routePolicy !== undefined) {
    try {
      routePolicy = validateRoutePolicyConstraint(options.routePolicy);
    } catch {
      throw invalidInput(command, 'routePolicy is invalid');
    }
  }
  return invokeChecked(command, { payload: {
    spec: canonicalScenarioSpec(spec, command),
    ...(clientSubmissionId !== undefined ? { clientSubmissionId } : {}),
    ...(selection !== undefined ? { selection } : {}),
    ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
  } },
    (value) => {
      parseSafeProjection(value, command);
      return projectNimiLocalAppScenarioJobSubmitResult(value);
    }).then((result) => {
      rememberNimiScenarioJobSubmission(result.job, refusalEpoch, startedAtMs);
      return result;
    });
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r102
export function getNimiLocalAppScenarioJob(
  jobId: string,
  clientSubmissionId?: string,
): Promise<NimiLocalAppScenarioJobGetResult> {
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const command = AIC_COMMANDS.scenarioJobGet;
  if (clientSubmissionId !== undefined && (jobId !== '' || typeof clientSubmissionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientSubmissionId))) {
    throw invalidInput(command, 'exactly one bounded Job selector is required');
  }
  return invokeChecked(command, { payload: clientSubmissionId === undefined ? { jobId: requiredText(jobId, 'jobId', command, 128) } : { clientSubmissionId } },
    (value) => {
      parseSafeProjection(value, command);
      return projectNimiLocalAppScenarioJobGetResult(value);
    }).then((result) => {
      if (result.job) observeNimiSubmittedJob(result.job, refusalEpoch);
      return result;
    });
}

export async function subscribeNimiLocalAppScenarioJob(
  jobId: string,
): Promise<NimiLocalAppStream<NimiLocalAppScenarioJobEvent>> {
  const command = AIC_COMMANDS.scenarioJobSubscribe;
  return openNimiLocalAppAIStream(
    command,
    { jobId: requiredText(jobId, 'jobId', command, 128) },
    (value) => {
      parseSafeProjection(value, command);
      return projectNimiLocalAppScenarioJobEvent(value);
    },
    jobId,
  );
}

export function cancelNimiLocalAppScenarioJob(
  jobId: string,
  reason = '',
): Promise<{ readonly job: NimiLocalAppScenarioJob }> {
  const command = AIC_COMMANDS.scenarioJobCancel;
  if (typeof reason !== 'string' || reason.trim() !== reason || reason.length > 512 || reason.includes('\0')) {
    throw invalidInput(command, 'reason is invalid');
  }
  return invokeChecked(command, { payload: {
    jobId: requiredText(jobId, 'jobId', command, 128), reason,
  } }, (value) => {
    parseSafeProjection(value, command);
    return projectNimiLocalAppScenarioJobEnvelope(value);
  });
}

export function readNimiLocalAppScenarioArtifact(
  artifactId: string,
): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number }> {
  const command = AIC_COMMANDS.artifactRead;
  return invokeChecked(command, { payload: {
    artifactId: requiredText(artifactId, 'artifactId', command, 128),
  } }, (value) => {
    parseSafeProjection(value, command);
    return projectNimiLocalAppArtifactReadResult(value);
  });
}

export function uploadNimiLocalAppScenarioArtifact(
  input: NimiLocalAppArtifactUploadShellInput,
): Promise<NimiLocalAppArtifactUploadResult> {
  const command = AIC_COMMANDS.artifactUpload;
  const prepared = validateNimiLocalAppArtifactUploadShellInput(input);
  return invokeChecked(command, { payload: prepared }, (value) => validateNimiLocalAppArtifactUploadResult(value, prepared));
}

export function deleteNimiLocalAppVoiceAsset(voiceAssetId: string): Promise<{ readonly deleted: true }> {
  const command = AIC_COMMANDS.voiceAssetsDelete;
  const id = requiredUtf8Text(voiceAssetId, 'voiceAssetId', command, 128);
  return invokeChecked(command, { payload: { voiceAssetId: id } }, (value) => {
    const record = assertRecord(value, command);
    if (Object.keys(record).length !== 1 || record.deleted !== true) throw new Error(`${command}: deletion was not confirmed`);
    return { deleted: true as const };
  });
}

export function listNimiLocalAppVoiceAssets(
  input: { readonly pageSize?: number; readonly pageToken?: string } = {},
): Promise<{ readonly assets: readonly NimiLocalAppVoiceAsset[]; readonly nextPageToken: string }> {
  const command = AIC_COMMANDS.voiceAssetsList;
  assertAllowedInputKeys(input, ['pageSize', 'pageToken'], [], command);
  const pageSize = input.pageSize === undefined ? 0 : nonNegativeInteger(input.pageSize, command, 'pageSize');
  const pageToken = input.pageToken ?? '';
  if (pageSize > 200 || !/^[0-9]{0,10}$/u.test(pageToken)) throw invalidInput(command, 'page is invalid');
  return invokeChecked(command, { payload: { pageSize, pageToken } }, (value) => {
    parseSafeProjection(value, command);
    return projectNimiLocalAppVoiceAssetsListResult(value);
  });
}

function canonicalScenarioSpec(spec: unknown, command: string): JsonObject {
  const execute = command === AIC_COMMANDS.scenarioExecute;
  const record = assertRecord(spec, `${command}: scenario spec must be an object`);
  if (record.type === 'text-decide') {
    if (!execute) throw invalidInput(command, 'text-decide is a synchronous Scenario');
    // App JSON is carried as its canonical text, so its keys are product
    // content rather than projection fields.
    try { return validateNimiLocalAppTextDecideShellSpec(record) as unknown as JsonObject; }
    catch { throw invalidInput(command, 'text decision input is invalid'); }
  }
  if (record.type === 'text-generate' && execute) {
    const { type, ...input } = record;
    return { type, ...canonicalTextTurnSpecInput(input as unknown as NimiLocalAppTextTurnSpecInput, command) };
  }
  validateProjectionValue(record as JsonValue, command);
  const encoded = JSON.stringify(record);
  if (new TextEncoder().encode(encoded).byteLength > 40 * 1024 * 1024) {
    throw invalidInput(command, 'scenario spec exceeds the input bound');
  }
  let validated: unknown;
  try {
    validated = validateNimiLocalAppScenarioSpec(record, execute);
  } catch (error) {
    throw invalidInput(command, error instanceof Error ? error.message : 'scenario spec is invalid');
  }
  return { ...(validated as JsonObject) };
}

function parseScenarioExecute(
  value: unknown,
  command: string,
  spec: JsonObject,
): NimiLocalAppScenarioExecuteResult {
  const record = assertRecord(value, `${command}: execute result is invalid`);
  // @nimi-authority: rule.nimi.runtime.ai-provider.text-decision
  // @nimi-authority: rule.nimi.runtime.ai-provider.embedding-space-identity
  if (spec.type !== 'text-decide' && spec.type !== 'text-generate') {
    validateProjectionValue(record, command);
  }
  const rerankItems = Array.isArray(spec.documents)
    ? spec.documents
    : Array.isArray(spec.imageArtifactIds)
      ? spec.imageArtifactIds
      : undefined;
  const projected = projectNimiLocalAppScenarioExecuteResult(record, {
    ...(spec.type === 'text-decide' ? { decide: spec as unknown as NimiLocalAppTextDecideShellSpec } : {}),
    ...(spec.type === 'text-rerank' && rerankItems ? { rerankCount: rerankItems.length } : {}),
  });
  if (projected.output.type !== spec.type) {
    throw new Error(`${command}: execute output type does not match the submitted spec`);
  }
  return projected;
}
