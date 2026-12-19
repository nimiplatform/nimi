import type { NimiLocalAppAgentHandle, NimiLocalAppConversationClient } from '@nimiplatform/kit/core/sdk-contract';
import {
  extractNimiErrorFields,
  isLocalOutcomeUnknownError,
  NIMI_LOCAL_OUTCOME_UNCERTAIN_ACTION_HINT,
  NIMI_OUTCOME_UNCERTAIN_ACTION_HINT,
} from '@nimiplatform/kit/core/sdk-contract';
import type { AgentPendingSubmission } from './local-app-conversation-draft.js';

function directReason(error: unknown) {
  return error && typeof error === 'object' && 'reasonCode' in error ? error.reasonCode : undefined;
}

export function isUncertainAgentSubmissionError(error: unknown): boolean {
  const { interruption, actionHint } = extractNimiErrorFields(error);
  return interruption?.resubmitDisposition === 'outcome-uncertain'
    || actionHint === NIMI_OUTCOME_UNCERTAIN_ACTION_HINT
    || actionHint === NIMI_LOCAL_OUTCOME_UNCERTAIN_ACTION_HINT
    || isLocalOutcomeUnknownError(error);
}

// Only the first send can use a definite refusal to release its pending ID.
// A failure when checking an earlier request says nothing about that send.
export function agentSubmissionRejection(error: unknown): 'AGENT_BUSY' | 'AI_CONFIG_NOT_FOUND' | undefined {
  const code = directReason(error);
  if (code !== 'AGENT_BUSY' && code !== 'agent-busy' && code !== 'AI_CONFIG_NOT_FOUND' && code !== 'ai-config-not-found') return;
  // SDK wrappers can infer a code from an unstructured message or details.
  if (error instanceof Error && error.cause !== undefined && directReason(error.cause) !== code) return;
  if (isUncertainAgentSubmissionError(error)) return;
  return code === 'agent-busy' || code === 'AGENT_BUSY' ? 'AGENT_BUSY' : 'AI_CONFIG_NOT_FOUND';
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-061
export async function reconcileAgentSubmission(input: {
  conversation: NimiLocalAppConversationClient;
  agentHandle: NimiLocalAppAgentHandle;
  submission: AgentPendingSubmission;
  sendIfMissing: boolean;
  isCurrent: () => boolean;
}): Promise<boolean> {
  const { submission, conversation, agentHandle } = input;
  const scope = { agentHandle, conversationAnchorId: submission.conversationAnchorId };
  if (!input.isCurrent()) return false;
  if (!input.sendIfMissing) {
    const snapshot = await conversation.snapshot({agentHandle,conversationAnchorId:submission.conversationAnchorId});
    // Snapshot history may be bounded. Absence never proves non-admission.
    return input.isCurrent() && snapshot.turns.some((turn) => turn.requestId === submission.requestId);
  }
  // The same request ID lets Runtime return its admitted turn or accept this
  // original request once. A separate snapshot is not a prerequisite.
  await conversation.send(
    submission.retryOfTurnId
      ? { ...scope, requestId: submission.requestId, retryOfTurnId: submission.retryOfTurnId }
      : {
          ...scope,
          requestId: submission.requestId,
          ...(submission.quote ? { quote: submission.quote } : {}),
          parts: [
            ...(submission.text ? [{ kind: 'text' as const, text: submission.text }] : []),
            ...submission.artifactIds.map((artifactId) => ({
              kind: 'artifact-ref' as const,
              artifactId,
            })),
          ],
        },
  );
  return input.isCurrent();
}
