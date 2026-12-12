import { createHash } from 'node:crypto';
import { openHarness } from '../dist-electron/harness.js';

export function latestBodyInput({ workingMessages }) {
  const index = workingMessages.findLastIndex(message => message.role === 'user');
  const content = JSON.parse(workingMessages[index].contentJson);
  const prompt = typeof content === 'string' ? content : content.map(part => part.text ?? '').join('');
  const results = workingMessages.slice(index + 1).filter(message => message.role === 'tool');
  return { prompt, results };
}

export function toolCall(name, args, id) {
  return { kind: 'toolCall', name, callId: id, argumentsJson: JSON.stringify(args) };
}

export function done(finishReason = 'stop', usageInputTokens = 0, usageOutputTokens = 0) {
  return { kind: 'done', finishReason, usageInputTokens, usageOutputTokens, effectiveContextBudgetTokens: 8192 };
}

export function openBodyHarness(services, signal, onChange) {
  const symbiosis = {
    isRunning: () => true,
    isReadyForProjections: () => true,
    getEffectiveContextBudgetTokens: () => 8192,
    getLeaseEpoch: () => 1,
    authorizeSideEffect: async () => {},
    reportProjection: async () => {},
    streamInferenceStep: services.streamInferenceStep,
    getAgentSessionClient: () => ({
      async routeAndSubmitInput(input) {
        const resolvedWorkSessionRef = input.explicitWorkSessionRef || 'workspace-' + input.requestId;
        const outboxId = createHash('sha256').update(resolvedWorkSessionRef + input.requestId).digest('hex');
        return { resolvedWorkSessionRef, outboxId, workSessionRecord: { agentBinding: 'test-partner' } };
      },
      async updateSession() {},
      async deleteSession({ workSessionRef }) { return { workSessionRef, deleted: true }; },
    }),
  };
  return openHarness({
    ...services,
    agents: {
      async listReferences() {
        return [{ agentBinding: 'test-partner', agentHandle: 'test-partner', displayName: 'Test Partner' }];
      },
    },
  }, signal, onChange, {
    symbiosis,
    allowInsecureTestFallback: true,
  });
}
