import { hasElectronInvoke, hasElectronRuntime, openDesktopIntent } from '@nimiplatform/kit/shell/renderer/bridge';
import { subscribeZhiyuConversationOpen, acknowledgeZhiyuConversationOpen, resolveZhiyuConversationOpen } from './conversation-open-bridge.js';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import {
  createNimiCanonicalRendererHostBindings,
  type NimiRendererHostFacadeV1,
  type NimiRendererHostMethodMap,
} from '@nimiplatform/kit/shell/renderer/host';
import type {
  NimiLocalAppAgentHandle,
  NimiLocalAppConversationClient,
} from '@nimiplatform/sdk/app';
import type { AvatarHostHandoffPort } from '@nimiplatform/kit/features/avatar/headless';

import type { ZhiyuCanonicalRendererBindings, ZhiyuHomeProjection } from '../renderer/contract.js';
import {
  probeZhiyuRuntimeAgentInventory,
} from '../shell/agent/agent-inventory.js';
import { probeZhiyuRuntimeCompanionState } from '../shell/agent/companion-state.js';
import { probeZhiyuRuntimeConversationHome } from '../shell/agent/conversation-home.js';
import { remintZhiyuConversationSelection } from '../shell/agent/conversation-selection-remint.js';
import { resolveZhiyuRuntimeLocalAgentSelection } from '../shell/agent/local-agent-selection.js';
import type { ZhiyuLocalAgentStatus } from '../shell/agent/local-agent-status.js';
import { projectZhiyuRuntimeSourceProjection } from '../shell/agent/source-projection.js';
import { probeZhiyuAgentTurnReadiness } from '../shell/agent-chat/agent-turn-readiness.js';
import { probeZhiyuAvatarPresence } from '../shell/avatar/avatar-presence.js';
import { createZhiyuAvatarHostHandoffPort } from '../shell/avatar/avatar-host-handoff-port.js';
import { launchZhiyuAvatar } from '../shell/avatar/avatar-launch-handoff.js';
import { normalizeAccountStatusError, probeZhiyuRuntimeAccountStatus } from '../shell/auth/runtime-account-status.js';
import { getZhiyuLocalAppClient, isNativeLocalAppClient } from '../shell/auth/runtime-platform.js';
import {
  requestZhiyuDesktopOpenRuntimeSettings,
  requestZhiyuDesktopOpenSelectPartner,
} from '../shell/desktop-open/desktop-open-action.js';
import { probeZhiyuRuntimeStatus, serializeRuntimeStatusError } from '../shell/runtime/runtime-status.js';
import { createZhiyuProductionTurnRequestId } from './turn-request-id.js';
import { resolveZhiyuProductionAgentCenterBinding } from './agent-center-adapters.js';
import { subscribeZhiyuAmbientConversation } from '../shell/agent-chat/ambient-conversation-subscription.js';
import {
  acknowledgeZhiyuResourcePackPlacement,
  subscribeZhiyuResourcePackPlacement,
} from './resource-pack-placement-bridge.js';
import { resolveZhiyuResourcePackPlacementTarget } from './resource-pack-placement-destination.js';

function productionRoutePort(): ZhiyuCanonicalRendererBindings['route'] {
  return Object.freeze({
    get: () => ({ pathname: window.location.pathname }),
    subscribe(listener: () => void) {
      window.addEventListener('popstate', listener);
      return () => window.removeEventListener('popstate', listener);
    },
  });
}

async function resolveCurrentAgentHandle(input: {
  readonly selectedAgentHandle: NimiLocalAppAgentHandle | null;
  readonly previousConversationAnchorId: string | null;
  readonly isCurrent: () => boolean;
  readonly inventory: ZhiyuHomeProjection['inventory'];
  readonly conversation: Pick<NimiLocalAppConversationClient, 'snapshot'>;
}): Promise<NimiLocalAppAgentHandle | null> {
  const selectedAgentHandle = input.selectedAgentHandle;
  if (!selectedAgentHandle
    || !input.inventory.ready
    || !input.previousConversationAnchorId
    || input.inventory.localAgents.some((reference) => reference.agentHandle === selectedAgentHandle)) {
    return selectedAgentHandle;
  }
  const reminted = await remintZhiyuConversationSelection({
    previousConversationAnchorId: input.previousConversationAnchorId,
    currentReferences: input.inventory.localAgents,
    conversation: input.conversation,
    isCurrent: input.isCurrent,
  });
  return reminted.outcome === 'reminted' ? reminted.agentHandle : selectedAgentHandle;
}

function clientTransport(client: NimiAppRuntimeClient): 'electron-ipc' | 'webrtc' {
  return isNativeLocalAppClient(client) ? 'electron-ipc' : 'webrtc';
}

function localAgentFromRemintError(error: unknown, transport: 'electron-ipc' | 'webrtc'): ZhiyuLocalAgentStatus {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  return {
    transport,
    ready: false,
    reasonCode: typeof record.reasonCode === 'string'
      ? record.reasonCode
      : typeof record.code === 'string'
        ? record.code
        : 'zhiyu-conversation-selection-remint-failed',
    actionHint: typeof record.actionHint === 'string'
      ? record.actionHint
      : 'refresh_runtime_local_agent_inventory',
    source: typeof record.source === 'string' ? record.source : 'sdk',
    message: error instanceof Error && error.message.trim()
      ? error.message.trim()
      : 'Zhiyu could not rebind the previous Conversation to a current-session Agent.',
    agentHandle: null,
  };
}

async function probeRuntimeAndAuth(
  client: NimiAppRuntimeClient,
): Promise<Readonly<{ runtime: ZhiyuHomeProjection['runtime']; auth: ZhiyuHomeProjection['auth'] }>> {
  if (!isNativeLocalAppClient(client)) {
    const [runtime, auth] = await Promise.all([
      probeZhiyuRuntimeStatus(client),
      probeZhiyuRuntimeAccountStatus(client),
    ]);
    return { runtime, auth };
  }
  if (typeof window === 'undefined' || !hasElectronRuntime()) {
    const [runtime, auth] = await Promise.all([
      probeZhiyuRuntimeStatus(client),
      probeZhiyuRuntimeAccountStatus(client),
    ]);
    return { runtime, auth };
  }
  try {
    const session = await client.auth.status();
    return {
      runtime: {
        transport: 'electron-ipc',
        ready: session.sessionBound,
        reasonCode: session.reasonCode,
        actionHint: session.actionHint,
        source: 'runtime',
        message: session.sessionBound
          ? 'Zhiyu local-app session is bound.'
          : 'Zhiyu local-app session requires attention.',
      },
      auth: {
        transport: 'electron-ipc',
        ready: session.sessionBound,
        state: session.state,
        reasonCode: session.reasonCode,
        accountReasonCode: 'LOCAL_APP_SESSION',
        actionHint: session.actionHint,
        source: 'runtime',
        message: `Local-app Runtime session state: ${session.state}.`,
        displayName: null,
        productionInert: false,
      },
    };
  } catch (error) {
    return {
      runtime: serializeRuntimeStatusError(error),
      auth: normalizeAccountStatusError(error),
    };
  }
}

async function loadHome(
  input: Parameters<ZhiyuCanonicalRendererBindings['app']['projection']['loadHome']>[0],
  avatarHostPort: AvatarHostHandoffPort,
  client: NimiAppRuntimeClient,
): Promise<ZhiyuHomeProjection> {
  const transport = clientTransport(client);
  const { runtime, auth } = await probeRuntimeAndAuth(client);
  const inventory = await probeZhiyuRuntimeAgentInventory(client);
  let localAgent: ZhiyuLocalAgentStatus;
  try {
    const selectedAgentHandle = await resolveCurrentAgentHandle({
      ...input,
      inventory,
      conversation: client.conversation,
    });
    localAgent = resolveZhiyuRuntimeLocalAgentSelection({ inventory, selectedAgentHandle });
  } catch (error) {
    localAgent = localAgentFromRemintError(error, transport);
  }
  let source: ZhiyuHomeProjection['source'];
  if (!localAgent.agentHandle) {
    source = projectZhiyuRuntimeSourceProjection({ manager: null });
  } else {
    try {
      const manager = await client.agentConfigure.manager.snapshot({
        agentHandle: localAgent.agentHandle,
      });
      source = projectZhiyuRuntimeSourceProjection({ manager });
    } catch (error) {
      source = projectZhiyuRuntimeSourceProjection({ error });
    }
  }
  const conversation = await probeZhiyuRuntimeConversationHome(localAgent, client);
  const [companion, avatar] = await Promise.all([
    probeZhiyuRuntimeCompanionState(conversation, {
      readEmbodiment: (target) => client.embodiment.snapshot(target),
    }),
    probeZhiyuAvatarPresence(conversation, { hostPort: avatarHostPort }),
  ]);
  return {
    runtime,
    auth,
    source: { ...source, transport },
    inventory,
    localAgent: { ...localAgent, transport },
    conversation,
    companion: { ...companion, transport },
    avatar,
  };
}

export function createZhiyuProductionBindings(
  kit: NimiRendererHostFacadeV1<NimiRendererHostMethodMap>,
  options: { readonly avatarHostPort?: AvatarHostHandoffPort; readonly client?: NimiAppRuntimeClient } = {},
): ZhiyuCanonicalRendererBindings {
  const client = options.client ?? getZhiyuLocalAppClient();
  const transport = clientTransport(client);
  const avatarHostPort = options.avatarHostPort ?? createZhiyuAvatarHostHandoffPort();
  return createNimiCanonicalRendererHostBindings({
    scope: kit.scope,
    capabilities: kit.capabilities,
    localization: kit.localization,
    kit,
    sdk: Object.freeze({}),
    app: {
      projection: Object.freeze({
        resolveConversationOpen: (request: import('../shell/app/conversation-open.js').ZhiyuConversationOpenRequest, isCurrent: () => boolean) => resolveZhiyuConversationOpen(client, request, isCurrent),
        agentCenterBinding: (handle: Parameters<typeof resolveZhiyuProductionAgentCenterBinding>[0]) => resolveZhiyuProductionAgentCenterBinding(handle, client),
        loadHome: (
          input: Parameters<ZhiyuCanonicalRendererBindings['app']['projection']['loadHome']>[0],
        ) => loadHome(input, avatarHostPort, client),
        loadAgentInventory: () => probeZhiyuRuntimeAgentInventory(client),
        projectTurnReadiness: probeZhiyuAgentTurnReadiness,
        ...(isNativeLocalAppClient(client) ? {
          resolveResourcePackPlacementTarget: (
            input: Parameters<typeof resolveZhiyuResourcePackPlacementTarget>[0],
          ) => resolveZhiyuResourcePackPlacementTarget({ ...input, client }),
        } : {}),
      }),
      commands: Object.freeze({
        characters: () => client.agents,
        acknowledgeConversationOpen: acknowledgeZhiyuConversationOpen,
        async allocateTurnRequestId() {
          return createZhiyuProductionTurnRequestId();
        },
        conversation: () => client.conversation,
        draftClient: () => client,
        async transcribeVoice(input: Parameters<ZhiyuCanonicalRendererBindings['app']['commands']['transcribeVoice']>[0], options?: Parameters<ZhiyuCanonicalRendererBindings['app']['commands']['transcribeVoice']>[1]) {
          return client.conversation.transcribeVoice(input, options);
        },
        ...(hasElectronInvoke() ? {
          async openDesktopRuntimeSettings() {
            await requestZhiyuDesktopOpenRuntimeSettings();
          },
        } : {}),
        openDesktopSelectPartner: requestZhiyuDesktopOpenSelectPartner,
        ...(typeof window !== 'undefined' && window.__nimiZhiyuConversationOpen ? { openDesktopWorld: async (worldId: string) => {
          const result = await openDesktopIntent({ intent: { kind: 'open-world', worldId } });
          if (result.status !== 'accepted') throw new Error('暂时无法在 Nimi Home 打开这个世界。');
        }, openDesktopPartner: async (conversationAnchorId: string) => {
          const result = await openDesktopIntent({ intent: { kind: 'open-agent-center', conversationAnchorId } });
          if (result.status !== 'accepted') throw new Error('暂时无法在 Nimi Home 打开这位伙伴。');
        } } : {}),
        launchAvatar: ({ evidence, action, confirmSwitch }: Parameters<ZhiyuCanonicalRendererBindings['app']['commands']['launchAvatar']>[0]) => launchZhiyuAvatar({ evidence, action, confirmSwitch, hostPort: avatarHostPort }),
        acknowledgeResourcePackPlacement: acknowledgeZhiyuResourcePackPlacement,
      }),
      events: Object.freeze({
        subscribeConversation(input: Parameters<ZhiyuCanonicalRendererBindings['app']['events']['subscribeConversation']>[0]) {
			const conversation = client.conversation;
          return subscribeZhiyuAmbientConversation({
            conversation,
            identity: { agentHandle: input.agentHandle, conversationAnchorId: input.conversationAnchorId },
            onChat: chat => input.onChat({ ...chat, transport }),
            onStatus: input.onStatus,
          });
        },
        subscribeConversationOpen: subscribeZhiyuConversationOpen,
        subscribeResourcePackPlacement: subscribeZhiyuResourcePackPlacement,
      }),
    },
    route: productionRoutePort(),
    clock: Object.freeze({ now: () => Date.now() }),
    surfaceLifecycle: kit.surfaceLifecycle,
  });
}
