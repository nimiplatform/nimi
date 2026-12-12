import type { NimiAppRuntimeClient, NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import type { ZhiyuEvidence } from '../app/evidence';
import { getZhiyuLocalAppClient, hasZhiyuRuntimeCarrier, zhiyuRuntimeTransport } from '../auth/runtime-platform';
import type { ZhiyuLocalAgentStatus } from './local-agent-status';

export type ZhiyuConversationHomeStatus = ZhiyuEvidence['conversation'];
type LocalAgentIdentity = {
  readonly agentHandle: NimiLocalAppAgentHandle;
};

// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.r003
export async function probeZhiyuRuntimeConversationHome(
  localAgent: ZhiyuLocalAgentStatus,
  explicitClient?: Pick<NimiAppRuntimeClient, 'conversation'>,
): Promise<ZhiyuConversationHomeStatus> {
  const transport = explicitClient
    ? ('auth' in explicitClient ? 'electron-ipc' : 'webrtc')
    : zhiyuRuntimeTransport();
  const identity = localAgentIdentity(localAgent);
  if (!identity) {
    return conversationUnavailable({
      transport,
      reasonCode: 'zhiyu-local-agent-required',
      actionHint: localAgent.actionHint || 'wait_for_app_access_admission',
      source: localAgent.source,
      message: 'Zhiyu requires a Runtime-inventory Agent before opening a conversation.',
      agentHandle: localAgent.agentHandle,
    });
  }
  if (!explicitClient && !hasZhiyuRuntimeCarrier()) {
    return conversationUnavailable({
      transport,
      reasonCode: 'electron-runtime-bridge-unavailable',
      actionHint: 'restart_zhiyu_electron_shell',
      source: 'renderer',
      message: 'Electron local-app bridge is not available.',
      ...identity,
    });
  }

  const conversation = (explicitClient ?? getZhiyuLocalAppClient()).conversation;
  try {
    const opened = await conversation.open({
      agentHandle: identity.agentHandle,
    });
    return conversationReady(transport, identity, opened.conversationAnchorId);
  } catch (error) {
    return normalizeConversationError(transport, error, identity);
  }
}

function conversationReady(
  transport: 'electron-ipc' | 'webrtc',
  identity: LocalAgentIdentity,
  conversationAnchorId: string,
): ZhiyuConversationHomeStatus {
  return {
    transport,
    ready: true,
    reasonCode: 'conversation-anchor-open',
    actionHint: 'send_runtime_agent_turn',
    source: 'runtime',
    message: 'Runtime-owned conversation anchor is open through localApp.conversation.',
    agentHandle: identity.agentHandle,
    conversationAnchorId,
    threadId: conversationAnchorId,
  };
}

function localAgentIdentity(localAgent: ZhiyuLocalAgentStatus): LocalAgentIdentity | null {
  if (!localAgent.ready) return null;
  return localAgent.agentHandle ? { agentHandle: localAgent.agentHandle } : null;
}

function normalizeConversationError(
  transport: 'electron-ipc' | 'webrtc',
  error: unknown,
  identity: LocalAgentIdentity,
): ZhiyuConversationHomeStatus {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  return conversationUnavailable({
    transport,
    reasonCode: stringOr(record.reasonCode, 'zhiyu-conversation-anchor-unavailable'),
    actionHint: stringOr(record.actionHint, 'check_local_app_conversation'),
    source: stringOr(record.source, 'sdk'),
    message: error instanceof Error && error.message.trim() ? error.message.trim() : 'Runtime conversation is unavailable.',
    ...identity,
  });
}

function conversationUnavailable(input: {
  readonly transport: 'electron-ipc' | 'webrtc';
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly source: string;
  readonly message: string;
  readonly agentHandle?: NimiLocalAppAgentHandle | null;
}): ZhiyuConversationHomeStatus {
  return {
    transport: input.transport, ready: false,
    reasonCode: input.reasonCode, actionHint: input.actionHint, source: input.source, message: input.message,
    agentHandle: input.agentHandle ?? null,
    conversationAnchorId: null,
    threadId: null,
  };
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}
