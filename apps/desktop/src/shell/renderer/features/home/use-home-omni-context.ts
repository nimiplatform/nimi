import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { OmniHumanContact } from '@nimiplatform/home-shell-ui/partner';
import type { AuthStatus } from '../../app-shell/providers/app-store.js';
import { createRuntimeAgentAIConfigAdapter } from '../../infra/runtime-agent-ai-config.js';
import type { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { fetchLocalAgentList, localAgentListQueryKey } from '../agents/local-agent-list-model.js';
import { useHumanChatList } from '../chat/use-human-chat-list.js';
import { loadHumanContactPage } from '../relationship/human-contact-data.js';
import {
  capabilityPreparationState,
  type CapabilityInventory,
} from '../runtime-config/runtime-capability-inventory.js';
import type { RuntimeSetupTask } from '../runtime-config/runtime-setup-task-store.js';
import { isHomeTextSetupNeeded, projectHomeCommittedTextRoute } from './home-omni-composer-model.js';

export function useHomeOmniContext(input: {
  readonly authStatus: AuthStatus;
  readonly isOverviewActive: boolean;
  readonly showAttention: boolean;
  readonly ownerUserId: string;
  readonly realmBaseUrl: string;
  readonly sdk: ReturnType<typeof useDesktopRendererSdk>;
  readonly inventory: {
    readonly data: CapabilityInventory | undefined;
    readonly tasks: readonly RuntimeSetupTask[];
    readonly isPending: boolean;
    readonly preparationPending: boolean;
    readonly isError: boolean;
  };
}) {
  const { authStatus, isOverviewActive, ownerUserId, realmBaseUrl, sdk, inventory } = input;

  const partnersEnabled = authStatus === 'authenticated' && Boolean(ownerUserId) && isOverviewActive;
  const agents = useQuery({
    networkMode: 'always',
    queryKey: localAgentListQueryKey(ownerUserId),
    queryFn: () => fetchLocalAgentList(ownerUserId, sdk),
    enabled: partnersEnabled,
    staleTime: 30_000,
  });
  const personal = partnersEnabled && sdk.isRuntimeAccountSessionReady() ? sdk.accountProduct().personal : null;
  const publicAgents = personal ? sdk.appProduct().agents : null;
  const partnerClient = useMemo(() => personal && publicAgents
    ? { personal, agents: publicAgents }
    : null, [personal, publicAgents]);

  const humanFriendsQuery = useQuery({
    queryKey: ['nimi-overview', 'human-friends', realmBaseUrl, ownerUserId],
    queryFn: () => loadHumanContactPage(sdk.realm(), 'friends', '', ''),
    enabled: authStatus === 'authenticated' && Boolean(ownerUserId) && isOverviewActive,
    staleTime: 30_000,
    retry: false,
  });
  const humanChatsQuery = useHumanChatList(isOverviewActive ? authStatus : 'anonymous');
  const omniHumanContacts = useMemo<OmniHumanContact[]>(() => {
    const byId = new Map<string, OmniHumanContact>();
    for (const friend of humanFriendsQuery.data?.items ?? []) {
      const id = String(friend.id || '').trim();
      if (!id || friend.isDeleted) continue;
      byId.set(id, {
        contactId: id,
        displayName: String(friend.displayName || friend.handle || id).trim(),
        handle: friend.handle ? String(friend.handle).trim() : null,
      });
    }
    for (const chat of humanChatsQuery.data?.items ?? []) {
      const other = chat.otherUser;
      const id = String(other?.id || '').trim();
      if (!id || byId.has(id) || other?.status === 'SUSPENDED') continue;
      byId.set(id, {
        contactId: id,
        displayName: String(other?.displayName || other?.handle || id).trim(),
        handle: other?.handle ? String(other.handle).trim() : null,
      });
    }
    return [...byId.values()];
  }, [humanFriendsQuery.data, humanChatsQuery.data]);

  const sharedAgentAIConfig = useMemo(() => createRuntimeAgentAIConfigAdapter({
    runtime: {
      get appId() { return sdk.appId(); },
      get auth() { return sdk.accountRuntime().auth; },
      get agent() { return sdk.accountProduct().agents; },
    },
    getSubjectUserId: () => ownerUserId,
    withScopes: sdk.withRuntimeProtectedScopes,
  }), [ownerUserId, sdk]);
  const sharedAgentAIConfigQuery = useQuery({
    queryKey: ['nimi-overview', 'shared-agent-ai-config', ownerUserId],
    queryFn: async () => sharedAgentAIConfig.get({ subjectUserId: ownerUserId }),
    enabled: authStatus === 'authenticated' && Boolean(ownerUserId) && input.showAttention,
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
  const committedTextRoute = useMemo(
    () => projectHomeCommittedTextRoute(sharedAgentAIConfigQuery.data),
    [sharedAgentAIConfigQuery.data],
  );

  const textPreparation = capabilityPreparationState({
    capability: 'text.generate',
    inventory: inventory.data,
    tasks: inventory.tasks,
    unavailable: inventory.isError,
  });
  const effectiveTextState = inventory.isPending ? 'unknown' : textPreparation.state;
  const textNeedsSetup = isHomeTextSetupNeeded({
    inventoryPending: inventory.isPending,
    preparationPending: inventory.preparationPending,
    inventoryError: inventory.isError,
    sharedAIConfigLoading: sharedAgentAIConfigQuery.isLoading,
    committedTextRoute,
    effectiveTextState,
  });

  return {
    agents,
    partnerClient,
    omniHumanContacts,
    sharedAgentAIConfigQuery,
    committedTextRoute,
    effectiveTextState,
    textNeedsSetup,
  };
}
