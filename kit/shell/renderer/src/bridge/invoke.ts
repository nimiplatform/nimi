import {
  readNimiExecutionDiagnostic,
  type NimiExecutionDiagnostic,
} from '@nimiplatform/kit/core/sdk-contract';
import { hasShellHostInvoke } from './env.js';
import { invokeShell } from './shell-api.js';
import { getNimiContentRefusalPresentationEpoch, nextNimiContentRefusalCorrelation, reportNimiContentRefusal } from './content-refusal.js';
import {
  isNimiStandardShellErrorEnvelope,
  type NimiStandardShellErrorEnvelope,
} from '@nimiplatform/kit/shell/capabilities';

export class BridgeError extends Error {
  readonly code?: string;
  readonly reasonCode?: string;
  readonly actionHint?: string;
  readonly source?: string;
  readonly details?: Record<string, unknown>;
  readonly diagnostic?: NimiExecutionDiagnostic;
  readonly envelope?: NimiStandardShellErrorEnvelope;

  constructor(
    message: string,
    public readonly command: string,
    envelope?: NimiStandardShellErrorEnvelope,
  ) {
    super(message);
    this.name = 'BridgeError';
    this.envelope = envelope;
    this.code = envelope?.code;
    this.reasonCode = envelope?.reasonCode;
    this.actionHint = envelope?.actionHint;
    this.source = envelope?.source;
    this.details = envelope?.details;
    this.diagnostic = readNimiExecutionDiagnostic(envelope?.diagnostic)
      ?? readNimiExecutionDiagnostic(envelope?.details?.diagnostic);
  }
}

// App Shell may bundle its own copy of this class. Only a complete standard
// error from that bridge can pass through a result parser without reclassification.
export function isBridgeError(error: unknown): error is BridgeError {
  if (error instanceof BridgeError) return true;
  return error instanceof Error && error.name === 'BridgeError'
    && 'command' in error && typeof error.command === 'string'
    && 'envelope' in error && isNimiStandardShellErrorEnvelope(error.envelope)
    && isNimiStandardShellErrorEnvelope(error)
    && error.reasonCode === error.envelope.reasonCode && error.code === error.envelope.code
    && error.actionHint === error.envelope.actionHint && error.source === error.envelope.source;
}

type ShellInvokeFn = (command: string, payload?: unknown) => Promise<unknown>;

function resolveShellInvoke(): ShellInvokeFn {
  if (!hasShellHostInvoke()) {
    throw createUnavailableBridgeError('resolve');
  }
  return invokeShell;
}

export function invoke(command: string, payload: unknown = {}): Promise<unknown> {
  return invokeAtEpoch(command, payload, getNimiContentRefusalPresentationEpoch());
}

async function invokeAtEpoch(command: string, payload: unknown, presentationEpoch: number): Promise<unknown> {
  if (!hasShellHostInvoke()) {
    throw createUnavailableBridgeError(command);
  }
  const shellInvoke = resolveShellInvoke();
  const correlation = nextNimiContentRefusalCorrelation();
  try {
    return await shellInvoke(command, payload);
  } catch (error) {
    const message = structuredErrorMessage(error);
    const envelope = standardEnvelopeFromError(error) ?? {
      code: 'host-internal-error',
      reasonCode: 'standard-shell-host-error-envelope-missing',
      actionHint: 'inspect_standard_shell_host_error',
      source: 'host',
      details: {
        command,
        cause: message || 'unknown host error',
      },
    };
    reportNimiContentRefusal({ correlation, presentationEpoch, reasonCode: envelope.reasonCode, metadata: envelope.details?.reasonMetadata });
    throw new BridgeError(message || `invoke ${command} failed`, command, envelope);
  }
}

export function invokeChecked<T>(
  command: string,
  payload: unknown,
  parseResult: (value: unknown) => T,
): Promise<T> {
  return invokeCheckedAtEpoch(command, payload, parseResult, getNimiContentRefusalPresentationEpoch());
}

/** A subscription's later reads still belong to the presentation that opened it. */
export async function invokeCheckedAtEpoch<T>(
  command: string,
  payload: unknown,
  parseResult: (value: unknown) => T,
  presentationEpoch: number,
): Promise<T> {
  const value = await invokeAtEpoch(command, payload, presentationEpoch);
  try {
    return parseResult(value);
  } catch (error) {
    if (isBridgeError(error)) {
      throw error;
    }
    throw new BridgeError(structuredErrorMessage(error) || `${command} returned invalid payload`, command, {
      code: 'invalid-payload',
      reasonCode: 'renderer-standard-shell-result-invalid',
      actionHint: 'inspect_standard_shell_host_result',
      source: 'renderer',
      details: {
        command,
        cause: structuredErrorMessage(error) || 'result parser rejected host payload',
      },
    });
  }
}

function createUnavailableBridgeError(command: string): BridgeError {
  return new BridgeError('Standard shell host invoke is not available', command, {
    code: 'capability-unavailable',
    reasonCode: 'renderer-standard-shell-host-unavailable',
    actionHint: 'install_standard_shell_host_bridge',
    source: 'renderer',
    details: { command },
  });
}

function standardEnvelopeFromError(error: unknown): NimiStandardShellErrorEnvelope | undefined {
  const parsed = parsePossibleJsonEnvelope(error);
  if (parsed !== error) {
    return standardEnvelopeFromError(parsed);
  }
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  const record = error as Record<string, unknown>;
  const parsedMessage = parsePossibleJsonEnvelope(record.message);
  if (parsedMessage !== record.message) {
    const fromMessage = standardEnvelopeFromError(parsedMessage);
    if (fromMessage) {
      return fromMessage;
    }
  }
  const envelope = optionalRecord(record.envelope);
  const code = normalizeStructuredText(record.code) || normalizeStructuredText(envelope?.code);
  const reasonCode = normalizeStructuredText(record.reasonCode) || normalizeStructuredText(envelope?.reasonCode);
  const actionHint = normalizeStructuredText(record.actionHint) || normalizeStructuredText(envelope?.actionHint);
  const source = normalizeStructuredText(record.source) || normalizeStructuredText(envelope?.source) || 'host';
  if (!code || !reasonCode || !actionHint) {
    return undefined;
  }
  const details = optionalRecord(record.details) ?? optionalRecord(envelope?.details);
  const diagnostic = readNimiExecutionDiagnostic(record.diagnostic)
    ?? readNimiExecutionDiagnostic(envelope?.diagnostic)
    ?? readNimiExecutionDiagnostic(details?.diagnostic);
  const candidate = {
    code: code as NimiStandardShellErrorEnvelope['code'],
    reasonCode,
    actionHint,
    source: source as NimiStandardShellErrorEnvelope['source'],
    details,
    ...(diagnostic ? { diagnostic: { ...diagnostic } } : {}),
  };
  return isNimiStandardShellErrorEnvelope(candidate) ? candidate : undefined;
}

function structuredErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return normalizeStructuredText(error.message);
  }
  if (!error || typeof error !== 'object') {
    return normalizeStructuredText(error);
  }
  const record = error as Record<string, unknown>;
  const envelope = optionalRecord(record.envelope);
  const details = optionalRecord(record.details) ?? optionalRecord(envelope?.details);
  return normalizeStructuredText(record.message)
    || normalizeStructuredText(envelope?.message)
    || normalizeStructuredText(details?.cause)
    || normalizeStructuredText(details?.message);
}

function parsePossibleJsonEnvelope(value: unknown): unknown {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text.startsWith('{') || !text.endsWith('}')) {
    return value;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function normalizeStructuredText(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '[object Object]' ? '' : text;
}
