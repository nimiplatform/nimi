import {
  extractNimiRuntimeReasonCodeFromError,
  getNimiRuntimeReasonCodeMessage,
} from '@nimiplatform/sdk/runtime';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import type { TFunction } from 'i18next';
import { formatNimiErrorTechnicalDetail } from '../../features/runtime-config/runtime-config-error-diagnostic.js';
import type { InlineFeedbackState } from './inline-feedback.js';

export type DesktopUserFacingError = Readonly<{
  message: string;
  technicalDetail?: string;
  reasonCode?: string;
}>;

export type DesktopUserFacingErrorOptions = Readonly<{
  /**
   * When true, a non-technical message on an Error instance (e.g. an explicit
   * localized throw inside a UI flow) may be preserved as the primary message.
   */
  allowLocalizedErrorMessage?: boolean;
  /** True when the failure occurred while invoking a Local Agent / partner. */
  localAgent?: boolean;
  /** Optional raw technical detail override to preserve inside collapsible details. */
  technicalDetail?: string;
}>;

/**
 * Detects raw engineering, transport, stack, wire, or code strings that should
 * never be surfaced directly as primary user-facing copy.
 */
export function isTechnicalErrorText(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) {
    return true;
  }
  return /\brpc error:\s*code\s*=/iu.test(trimmed)
    || /^\d+\s+[A-Z_]{3,}:\s*/u.test(trimmed)
    || /^[A-Z][A-Z0-9_]{3,}(?::|\s|$)/u.test(trimmed)
    || /^[a-z0-9]+(?:[-_][a-z0-9]+){1,}$/u.test(trimmed)
    || /\b(?:reasonCode|reason_code|traceId|trace_id|statusCode|runtime_reason_code|actionHint)\s*=/iu.test(trimmed)
    || /\b(?:AI|RUNTIME|AUTH|SESSION|AGENT|APP|LOCAL|DESKTOP|SDK|CAPABILITY|PROTOCOL)_[A-Z0-9_]+\b/u.test(trimmed)
    || /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOENT|EACCES|EPERM|ERR_NETWORK|SQLITE_[A-Z_]+)\b/u.test(trimmed)
    || /\bdial tcp\b|\bfetch failed\b|\bFailed to fetch\b|\bNetworkError\b|\bLoad failed\b|\bcontext_capacity_exceeded\b|\bgrpc\b/iu.test(trimmed)
    || /\b(?:HTTP\s*[45]\d\d|status\s*code\s*[45]\d\d)\b/iu.test(trimmed)
    || /^(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|AbortError|DOMException|Error):/u.test(trimmed)
    || /^\s*\{[\s\S]*\}\s*$/u.test(trimmed)
    || /(?:^|\s)[A-Za-z]:\\[^\s]+|(?:^|\s)\/(?:Users|home|var|tmp|etc|opt|private)\/[^\s]+/u.test(trimmed)
    || /\b(?:unknown error|unexpected renderer error|runtime call failed|runtime daemon|world follow .* unavailable)\b/iu.test(trimmed);
}

function translateNonEmpty(t: TFunction, key: string, defaultValue: string): string {
  const translated = t(key, { defaultValue });
  return typeof translated === 'string' && translated.trim().length > 0
    ? translated
    : defaultValue;
}

function resolveKnownReasonCodeMessage(
  reasonCode: string,
  t: TFunction,
  localAgent?: boolean,
): string | null {
  const normalized = reasonCode.trim().toUpperCase().replaceAll('-', '_');
  if (!normalized || normalized === 'RUNTIME_CALL_FAILED') {
    return null;
  }
  if (normalized === 'AI_CONFIG_NOT_FOUND') {
    return localAgent
      ? translateNonEmpty(
          t,
          'Chat.agentModelNotConfigured',
          'No model is configured for this partner yet. Choose a model in AI Capabilities or Agent Center, then try again.',
        )
      : translateNonEmpty(
          t,
          'Chat.modelNotConfigured',
          'No AI model is configured yet. Choose a model in AI Capabilities, then try again.',
        );
  }
  if (normalized === 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED') {
    return translateNonEmpty(
      t,
      'Chat.localConfigurationRequired',
      'No local model is ready for this task. Finish setting one up in AI Capabilities, then try again.',
    );
  }
  if (normalized === 'AI_TEXT_BEHAVIOR_UNSUPPORTED') {
    return localAgent
      ? translateNonEmpty(
          t,
          'Chat.agentIntegrationUnsupported',
          'This configuration and integration cannot handle this request yet. Open Agent Center to choose another model configuration.',
        )
      : translateNonEmpty(
          t,
          'Chat.textBehaviorUnsupported',
          'This configuration and integration cannot handle this request yet. Choose another configuration in AI Capabilities, then try again.',
        );
  }
  if (normalized === 'AI_REMOTE_MODEL_CATALOG_STALE') {
    return translateNonEmpty(
      t,
      'Chat.nimiCatalogStale',
      'Your saved cloud model has changed. Select it again in AI Capabilities, then send your message.',
    );
  }
  if (normalized === 'CAPABILITY_CATALOG_MISMATCH') {
    return translateNonEmpty(
      t,
      'Chat.nimiCatalogMismatch',
      'This model lacks verified details needed to run. Choose another model in AI Capabilities, then send your message.',
    );
  }
  if (normalized === 'AI_CONFIG_INVALID') {
    return localAgent
      ? translateNonEmpty(
          t,
          'Chat.agentConfigurationUnavailable',
          'The current model configuration cannot run this request. Check the model settings in Agent Center, then try again.',
        )
      : translateNonEmpty(
          t,
          'Chat.nimiConfigInvalid',
          'The selected model cannot run. Choose another model in AI Capabilities, then send your message.',
        );
  }
  const entry = getNimiRuntimeReasonCodeMessage(normalized);
  if (entry) {
    return translateNonEmpty(t, `BridgeErrors.codes.${entry.reasonCode}`, entry.defaultMessage);
  }
  return null;
}

function resolveTransportPatternMessage(rawText: string, t: TFunction): string | null {
  const upper = rawText.toUpperCase();
  if (
    upper.includes('DEADLINE_EXCEEDED')
    || upper.includes('DEADLINEEXCEEDED')
    || upper.includes('ETIMEDOUT')
    || upper.includes('TIMED OUT')
    || upper.includes('REQUEST TIMEOUT')
  ) {
    return translateNonEmpty(
      t,
      'BridgeErrors.codes.AI_PROVIDER_TIMEOUT',
      'The request timed out. Please try again.',
    );
  }
  if (
    upper.includes('ECONNREFUSED')
    || upper.includes('ENOTFOUND')
    || upper.includes('ECONNRESET')
    || upper.includes('FETCH FAILED')
    || upper.includes('FAILED TO FETCH')
    || upper.includes('NETWORKERROR')
    || upper.includes('ERR_NETWORK')
  ) {
    return translateNonEmpty(
      t,
      'BridgeErrors.codes.DESKTOP_HTTP_SEND_FAILED',
      'Network connection failed. Check your connection and try again.',
    );
  }
  if (upper.includes('UNAUTHENTICATED') || upper.includes('SESSION_EXPIRED')) {
    return translateNonEmpty(
      t,
      'BridgeErrors.codes.SESSION_EXPIRED',
      'Your sign-in session has expired. Please sign in again.',
    );
  }
  return null;
}

export function extractRawTechnicalDetail(error: unknown): string {
  const formatted = formatNimiErrorTechnicalDetail(error).trim();
  if (formatted) {
    return formatted;
  }
  if (typeof error === 'string') {
    return error.trim();
  }
  return '';
}

/**
 * Projects any caught error into a user-facing localized message while keeping
 * raw technical details cleanly separated for collapsible disclosure.
 */
export function toDesktopUserFacingError(
  error: unknown,
  fallbackMessage: string,
  t: TFunction,
  options?: DesktopUserFacingErrorOptions,
): DesktopUserFacingError {
  const fallback = fallbackMessage.trim()
    || translateNonEmpty(t, 'BridgeErrors.generic', 'Something went wrong. Please try again.');
  const fields = extractNimiErrorFields(error);
  const rawMessage = error instanceof Error
    ? error.message.trim()
    : typeof error === 'string'
      ? error.trim()
      : (fields.message || '').trim();
  const reasonCode = fields.reasonCode && fields.reasonCode !== 'RUNTIME_CALL_FAILED'
    ? fields.reasonCode
    : extractNimiRuntimeReasonCodeFromError(error) || fields.reasonCode || undefined;
  const rawDetail = (options?.technicalDetail ?? extractRawTechnicalDetail(error)).trim();

  const knownMessage = reasonCode
    ? resolveKnownReasonCodeMessage(reasonCode, t, options?.localAgent)
    : null;
  if (knownMessage) {
    return {
      message: knownMessage,
      reasonCode,
      ...(rawDetail && rawDetail !== knownMessage ? { technicalDetail: rawDetail } : {}),
    };
  }

  if (options?.allowLocalizedErrorMessage && rawMessage && !isTechnicalErrorText(rawMessage)) {
    return {
      message: rawMessage,
      ...(reasonCode ? { reasonCode } : {}),
      ...(rawDetail && rawDetail !== rawMessage ? { technicalDetail: rawDetail } : {}),
    };
  }

  const transportMessage = rawMessage ? resolveTransportPatternMessage(rawMessage, t) : null;
  const message = transportMessage || fallback;
  return {
    message,
    ...(reasonCode ? { reasonCode } : {}),
    ...(rawDetail && rawDetail !== message ? { technicalDetail: rawDetail } : {}),
  };
}

export function toDesktopErrorFeedback(
  error: unknown,
  fallbackMessage: string,
  t: TFunction,
  options?: DesktopUserFacingErrorOptions & {
    readonly actionLabel?: string;
    readonly onAction?: () => void;
  },
): InlineFeedbackState {
  const projected = toDesktopUserFacingError(error, fallbackMessage, t, options);
  return {
    kind: 'error',
    message: projected.message,
    ...(projected.technicalDetail ? { technicalDetail: projected.technicalDetail } : {}),
    ...(options?.actionLabel ? { actionLabel: options.actionLabel } : {}),
    ...(options?.onAction ? { onAction: options.onAction } : {}),
  };
}
