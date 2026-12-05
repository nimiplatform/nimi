import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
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
import { useHomeRecentPartners } from './home-agent-card.js';
import type { OmniHumanContactOption } from './home-omni-composer.js';
import { isHomeTextSetupNeeded, projectHomeCommittedTextRoute } from './home-omni-composer-model.js';

export function useHomeOmniContext(input: {
  readonly authStatus: AuthStatus;
  readonly isOverviewActive: boolean;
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

  const agents = useQuery({
    queryKey: localAgentListQueryKey(ownerUserId),
    queryFn: () => fetchLocalAgentList(ownerUserId, sdk),
    enabled: authStatus === 'authenticated' && Boolean(ownerUserId) && isOverviewActive,
    staleTime: 30_000,
  });
  const recentPartnersState = useHomeRecentPartners(isOverviewActive, 12);
  const partnerArtworkByRef = useMemo(
    () => new Map(
      recentPartnersState.partners.map((partner) => [
        partner.localAgentRef,
        { avatarUrl: partner.avatarUrl, media: partner.media },
      ]),
    ),
    [recentPartnersState.partners],
  );

  const humanFriendsQuery = useQuery({
    queryKey: ['nimi-overview', 'human-friends', realmBaseUrl, ownerUserId],
    queryFn: () => loadHumanContactPage(sdk.realm(), 'friends', '', ''),
    enabled: authStatus === 'authenticated' && Boolean(ownerUserId) && isOverviewActive,
    staleTime: 30_000,
    retry: false,
  });
  const humanChatsQuery = useHumanChatList(isOverviewActive ? authStatus : 'anonymous');
  const omniHumanContacts = useMemo<OmniHumanContactOption[]>(() => {
    const byId = new Map<string, OmniHumanContactOption>();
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
    enabled: authStatus === 'authenticated' && Boolean(ownerUserId) && isOverviewActive,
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
    recentPartnersState,
    partnerArtworkByRef,
    omniHumanContacts,
    sharedAgentAIConfigQuery,
    committedTextRoute,
    effectiveTextState,
    textNeedsSetup,
  };
}
