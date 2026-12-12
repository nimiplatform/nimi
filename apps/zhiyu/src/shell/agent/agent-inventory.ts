import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import type { ZhiyuEvidence } from '../app/evidence';
import { getZhiyuLocalAppClient, hasZhiyuRuntimeCarrier, zhiyuRuntimeTransport } from '../auth/runtime-platform';

export type ZhiyuRuntimeAgentInventoryStatus = ZhiyuEvidence['inventory'];

export async function probeZhiyuRuntimeAgentInventory(
  explicitClient?: Pick<NimiAppRuntimeClient, 'agents'>,
): Promise<ZhiyuRuntimeAgentInventoryStatus> {
  const transport = explicitClient
    ? ('auth' in explicitClient ? 'electron-ipc' : 'webrtc')
    : zhiyuRuntimeTransport();
  if (!explicitClient && !hasZhiyuRuntimeCarrier()) {
    return inventoryUnavailable({
      transport,
      reasonCode: 'electron-runtime-bridge-unavailable',
      actionHint: 'restart_zhiyu_electron_shell',
      source: 'renderer',
      message: 'Electron local-app bridge is not available.',
    });
  }

  try {
    const client = explicitClient ?? getZhiyuLocalAppClient();
    const localAgents = await client.agents.listReferences();
    return {
      transport,
      ready: true,
      reasonCode: 'runtime-agent-references-ready',
      actionHint: localAgents.length > 0 ? 'select_runtime_local_agent' : 'open_desktop_agent_center',
      source: 'runtime',
      message: 'Current-account active Agents are projected through session-scoped handles.',
      count: localAgents.length,
      localAgents,
    };
  } catch (error) {
    const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
    return inventoryUnavailable({
      transport,
      reasonCode: text(record.reasonCode) || 'zhiyu-agent-reference-list-unavailable',
      actionHint: text(record.actionHint) || 'retry_agent_reference_list',
      source: text(record.source) || 'sdk',
      message: error instanceof Error && error.message.trim()
        ? error.message.trim()
        : 'Runtime Agent references are unavailable.',
    });
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function inventoryUnavailable(input: {
  readonly transport: 'electron-ipc' | 'webrtc';
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly source: string;
  readonly message: string;
}): ZhiyuRuntimeAgentInventoryStatus {
  return {
    transport: input.transport,
    ready: false,
    reasonCode: input.reasonCode,
    actionHint: input.actionHint,
    source: input.source,
    message: input.message,
    count: 0,
    localAgents: [],
  };
}
