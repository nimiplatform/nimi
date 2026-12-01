import type { ZhiyuEvidence } from './evidence';

export type ZhiyuHomeProductStage =
  | 'runtime-unavailable'
  | 'account-required'
  | 'source-required'
  | 'agent-required'
  | 'conversation-required'
  | 'turn-required'
  | 'ready';

export type ZhiyuHomeProductState = {
  readonly stage: ZhiyuHomeProductStage;
  readonly readyCount: number;
  readonly totalCount: number;
  readonly readinessScore: string;
};

export function projectZhiyuHomeProductState(evidence: ZhiyuEvidence): ZhiyuHomeProductState {
  const readinessChecks = [
    evidence.runtime.ready,
    evidence.auth.ready,
    evidence.source.ready,
    evidence.inventory.ready,
    evidence.localAgent.ready,
    evidence.conversation.ready,
    evidence.turn.ready,
  ] as const;
  const totalCount = readinessChecks.length;
  const readyCount = readinessChecks.filter(Boolean).length;

  return {
    stage: resolveStage(evidence),
    readyCount,
    totalCount,
    readinessScore: `${readyCount}/${totalCount}`,
  };
}

function resolveStage(evidence: ZhiyuEvidence): ZhiyuHomeProductStage {
  if (!evidence.runtime.ready) {
    return 'runtime-unavailable';
  }
  if (!evidence.auth.ready) {
    return 'account-required';
  }
  if (!evidence.source.ready && !evidence.localAgent.ready) {
    return 'source-required';
  }
  if (!evidence.localAgent.ready) {
    return 'agent-required';
  }
  if (!evidence.conversation.ready) {
    return 'conversation-required';
  }
  if (!evidence.turn.ready) {
    return 'turn-required';
  }
  return 'ready';
}
