import {
  getNimiRuntimeReasonCodeMessage,
  extractNimiRuntimeReasonCodeFromError,
  isLocalOutcomeUnknownError,
  NIMI_CHATGPT_PLAN_MANAGE_USAGE_ACTION_HINT,
  NIMI_CHATGPT_PLAN_REAUTHORIZE_ACTION_HINT,
  NIMI_LOCAL_OUTCOME_UNCERTAIN_ACTION_HINT,
  NIMI_LOCAL_OUTCOME_UNCERTAIN_NOTICE,
  NIMI_OUTCOME_UNCERTAIN_ACTION_HINT,
  NIMI_OUTCOME_UNCERTAIN_BILLING_NOTICE,
  toNimiRuntimeUserFacingError,
} from '@nimiplatform/sdk/runtime';
import type { TFunction } from 'i18next';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { isTechnicalErrorText } from '../../ui/feedback/user-facing-error.js';

function translateMessage(
  t: TFunction,
  key: string,
  defaultValue: string,
): string {
  const translated = t(key, { defaultValue });
  return typeof translated === 'string' && translated.trim().length > 0
    ? translated
    : defaultValue;
}

export function chatRuntimeReasonCodeMessage(
  reasonCode: string,
  t: TFunction,
  context?: ChatRuntimeErrorContext,
): string | null {
  reasonCode = reasonCode.trim().toUpperCase().replaceAll('-', '_');
  if (reasonCode === 'AI_CONFIG_NOT_FOUND') {
    return context?.localAgent
      ? translateMessage(t, 'Chat.agentModelNotConfigured', 'No model is configured for this partner yet. Choose a model in AI Capabilities or Agent Center, then try again.')
      : translateMessage(t, 'Chat.modelNotConfigured', 'No AI model is configured yet. Choose a model in AI Capabilities, then try again.');
  }
  if (context?.localAgent && localAgentConfigurationFailure(reasonCode)) {
    return reasonCode === 'AI_TEXT_BEHAVIOR_UNSUPPORTED'
      ? translateMessage(t, 'Chat.agentIntegrationUnsupported', 'This configuration and integration cannot handle this request yet. Open Agent Center to choose another model configuration.')
      : translateMessage(t, 'Chat.agentConfigurationUnavailable', 'The current model configuration cannot run this request. Check the model settings in Agent Center, then try again.');
  }
  if (reasonCode === 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED') {
    return translateMessage(t, 'Chat.localConfigurationRequired', 'This task has no ready local model. Open AI Capabilities to finish its setup, then try again.');
  }
  if (reasonCode === 'AI_TEXT_BEHAVIOR_UNSUPPORTED') {
    return translateMessage(t, 'Chat.textBehaviorUnsupported', 'This configuration and integration cannot handle this request yet. Choose another configuration in AI Capabilities, then try again.');
  }
  if (reasonCode === 'AGENT_BUSY' || reasonCode === 'agent-busy') {
    return translateMessage(t, 'Chat.agentBusyRetry', 'This partner is busy with another request. Your input is saved here; try sending again shortly.');
  }
  if (reasonCode === 'AI_REMOTE_MODEL_CATALOG_STALE') {
    return translateMessage(t, 'Chat.nimiCatalogStale', 'The saved cloud model changed. Choose it again in AI Capabilities, then send your message.');
  }
  if (reasonCode === 'CAPABILITY_CATALOG_MISMATCH') {
    return translateMessage(t, 'Chat.nimiCatalogMismatch', 'This model lacks verified details needed to run. Choose another model in AI Capabilities, then send your message.');
  }
  if (reasonCode === 'AI_CONFIG_INVALID') {
    return translateMessage(t, 'Chat.nimiConfigInvalid', 'The selected model cannot run. Choose another model in AI Capabilities, then send your message.');
  }
  const entry = getNimiRuntimeReasonCodeMessage(reasonCode);
  if (!entry) {
    return null;
  }
  return translateMessage(t, `BridgeErrors.codes.${entry.reasonCode}`, entry.defaultMessage);
}

export type ChatRuntimeErrorContext = {
  readonly localAgent?: boolean;
  /** The failed call ran on the committed ChatGPT plan Cloud route. */
  readonly chatGPTPlanRoute?: boolean;
};

export function localAgentConfigurationFailure(reasonCode: string): boolean {
  return ['AI_LOCAL_CONFIGURATION_NOT_CONFIGURED', 'AI_TEXT_BEHAVIOR_UNSUPPORTED',
    'AI_REMOTE_MODEL_CATALOG_STALE', 'CAPABILITY_CATALOG_MISMATCH', 'AI_CONFIG_INVALID', 'AI_CONFIG_NOT_FOUND']
    .includes(reasonCode.trim().toUpperCase().replaceAll('-', '_'));
}

const DETERMINISTIC_NON_RETRYABLE_CHAT_REASONS = new Set<string>([
  'AI_INPUT_INVALID',
  'AI_CONTENT_FILTER_BLOCKED',
  'AI_PROVIDER_AUTH_FAILED',
  'AI_PROVIDER_ENDPOINT_FORBIDDEN',
  'AI_MODEL_NOT_FOUND',
  'AI_CONFIG_INVALID',
  'AI_CONFIG_NOT_FOUND',
  'AI_CONNECTOR_CREDENTIAL_MISSING',
  'AI_CONNECTOR_DISABLED',
  'AI_CONNECTOR_NOT_FOUND',
  'AI_REMOTE_MODEL_CATALOG_STALE',
  'CAPABILITY_CATALOG_MISMATCH',
  'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED',
  'AI_TEXT_BEHAVIOR_UNSUPPORTED',
  'AI_MODALITY_NOT_SUPPORTED',
  'AI_MEDIA_OPTION_UNSUPPORTED',
  'AI_ROUTE_UNSUPPORTED',
  'APP_SCOPE_FORBIDDEN',
  'AUTH_TOKEN_INVALID',
  'AUTH_TOKEN_EXPIRED',
  'SESSION_EXPIRED',
  'SDK_AI_STREAM_CLEANUP_FAILED',
]);

function canManuallyRetryChatReason(normalizedReason: string | undefined): boolean {
  if (!normalizedReason) {
    return true;
  }
  return !DETERMINISTIC_NON_RETRYABLE_CHAT_REASONS.has(normalizedReason);
}

export type ChatUserFacingRuntimeError = {
  code: string;
  message: string;
  /** The signed-in ChatGPT plan reached its usage limit for Nimi. */
  chatGPTPlanUsageLimited?: true;
  /** True when the previous request's upstream or local execution outcome is unknown. */
  isOutcomeUncertain?: true;
  /** True when explicit user-initiated manual retry is appropriate for this error. */
  canManualRetry?: boolean;
};

// App carriers deliver the Runtime reason code but not its action hint, so a
// ChatGPT plan failure is recognized from the hint when present, or from the
// reason code on the committed ChatGPT plan route.
function chatGPTPlanFailure(
  reasonCode: string | undefined,
  actionHint: string | undefined,
  context: ChatRuntimeErrorContext | undefined,
): 'usage-limited' | 'sign-in-ended' | 'model-unavailable' | null {
  if (actionHint === NIMI_CHATGPT_PLAN_MANAGE_USAGE_ACTION_HINT) return 'usage-limited';
  if (actionHint === NIMI_CHATGPT_PLAN_REAUTHORIZE_ACTION_HINT) return 'sign-in-ended';
  if (!context?.chatGPTPlanRoute) return null;
  const reason = String(reasonCode || '').trim().toUpperCase().replaceAll('-', '_');
  if (reason === 'AI_PROVIDER_RATE_LIMITED') return 'usage-limited';
  if (reason === 'AI_CONNECTOR_CREDENTIAL_MISSING') return 'sign-in-ended';
  if (reason === 'AI_MODEL_NOT_FOUND') return 'model-unavailable';
  return null;
}

export function toChatUserFacingRuntimeError(
  error: unknown,
  fallbackMessage: string,
  t: TFunction,
  context?: ChatRuntimeErrorContext,
): ChatUserFacingRuntimeError {
  const { reasonCode: reason, actionHint, interruption } = extractNimiErrorFields(error);
  const reportedReason = reason && reason !== 'RUNTIME_CALL_FAILED'
    ? reason
    : extractNimiRuntimeReasonCodeFromError(error) || reason;
  const normalizedReason = reportedReason?.toUpperCase().replaceAll('-', '_');
  if (actionHint === NIMI_LOCAL_OUTCOME_UNCERTAIN_ACTION_HINT || isLocalOutcomeUnknownError(error)) {
    return {
      code: reportedReason || 'SDK_AI_STREAM_TERMINAL_EVIDENCE_MISSING',
      message: translateMessage(
        t,
        'Chat.localOutcomeUncertain',
        NIMI_LOCAL_OUTCOME_UNCERTAIN_NOTICE,
      ),
      isOutcomeUncertain: true,
      canManualRetry: true,
    };
  }
  if (interruption?.resubmitDisposition === 'outcome-uncertain' || actionHint === NIMI_OUTCOME_UNCERTAIN_ACTION_HINT) {
    return {
      code: reportedReason || 'AI_STREAM_BROKEN',
      message: translateMessage(
        t,
        'Chat.cloudOutcomeUncertain',
        NIMI_OUTCOME_UNCERTAIN_BILLING_NOTICE,
      ),
      isOutcomeUncertain: true,
      canManualRetry: true,
    };
  }
  if (normalizedReason && ['AI_INPUT_INVALID', 'AI_PROVIDER_AUTH_FAILED', 'AI_PROVIDER_ENDPOINT_FORBIDDEN'].includes(normalizedReason)) {
    return {
      code: reportedReason!,
      message: chatRuntimeReasonCodeMessage(normalizedReason, t, context)!,
      canManualRetry: false,
    };
  }
  if (
    (context?.localAgent && normalizedReason && localAgentConfigurationFailure(normalizedReason))
    || normalizedReason === 'AI_CONFIG_NOT_FOUND'
    || normalizedReason === 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED'
    || normalizedReason === 'AI_TEXT_BEHAVIOR_UNSUPPORTED'
    || normalizedReason === 'AI_CONFIG_INVALID'
    || normalizedReason === 'AI_REMOTE_MODEL_CATALOG_STALE'
    || normalizedReason === 'CAPABILITY_CATALOG_MISMATCH'
  ) {
    return {
      code: reportedReason!,
      message: chatRuntimeReasonCodeMessage(normalizedReason, t, context)!,
      canManualRetry: false,
    };
  }
  if (normalizedReason === 'AGENT_BUSY') {
    return { code: reportedReason!, message: chatRuntimeReasonCodeMessage(normalizedReason, t)!, canManualRetry: true };
  }
  const chatGPTPlan = chatGPTPlanFailure(reason, actionHint, context);
  if (chatGPTPlan === 'usage-limited') {
    return {
      code: reason || 'AI_PROVIDER_RATE_LIMITED',
      message: translateMessage(t, 'Chat.chatgptPlanUsageLimited', 'Your ChatGPT plan has reached its usage limit for Nimi. Manage usage in ChatGPT, or choose another model in AI Capabilities.'),
      chatGPTPlanUsageLimited: true,
      canManualRetry: false,
    };
  }
  if (chatGPTPlan === 'model-unavailable') {
    return {
      code: reason || 'AI_MODEL_NOT_FOUND',
      message: translateMessage(t, 'Chat.chatgptPlanModelUnavailable', "This ChatGPT account doesn't offer the selected model. Choose another model in AI Capabilities, then send your message."),
      canManualRetry: false,
    };
  }
  if (chatGPTPlan === 'sign-in-ended') {
    return {
      code: reason || 'AI_CONNECTOR_CREDENTIAL_MISSING',
      message: translateMessage(t, 'Chat.chatgptPlanSignInEnded', 'ChatGPT sign-in has ended. Sign in to ChatGPT again in Cloud Services, then send your message.'),
      canManualRetry: false,
    };
  }
  if (normalizedReason && normalizedReason !== 'RUNTIME_CALL_FAILED') {
    const localizedReason = chatRuntimeReasonCodeMessage(normalizedReason, t, context);
    if (localizedReason) {
      return {
        code: reportedReason!,
        message: localizedReason,
        canManualRetry: canManuallyRetryChatReason(normalizedReason),
      };
    }
  }
  const projected = toNimiRuntimeUserFacingError(error, {
    fallbackMessage,
    resolveReasonCodeMessage: (reasonCode) => chatRuntimeReasonCodeMessage(reasonCode, t, context),
  });
  const safeMessage = isTechnicalErrorText(projected.message)
    ? (chatRuntimeReasonCodeMessage(projected.code, t, context) || fallbackMessage)
    : projected.message;
  return {
    ...projected,
    message: safeMessage,
    canManualRetry: canManuallyRetryChatReason(normalizedReason || projected.code?.trim().toUpperCase().replaceAll('-', '_')),
  };
}
