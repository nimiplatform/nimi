import type { NimiNavigationResult } from '@nimiplatform/kit/core/navigation';
import { openHomeSettings } from '../../features/settings/settings-entry.js';
import type { NimiDesktopOpenIntent } from '@nimiplatform/kit/core/desktop-open';
import { openHomeContacts, type HomeNavigation } from '../../app-shell/providers/home-navigation.js';
import type { RuntimePageId } from '../../features/runtime-config/runtime-config-state-types';
import type { DesktopRendererRuntimeConfigNavigationPort } from '../../renderer/runtime-config-navigation-port.js';
import { asNimiError } from '@nimiplatform/sdk';
import type { NimiLocalAppClient } from '@nimiplatform/sdk/app';
import type { AgentLocalTargetSnapshot } from '../../bridge/runtime-bridge/types.js';

export type DesktopOpenIntentStore = HomeNavigation;

// @nimi-authority: rule.nimi.desktop.shell-ui.r039
// The incoming anchor is a correlation, never a transferred App handle or
// authority. Every candidate is checked by Home's current manager client.
export async function resolveDesktopOpenAgentCenterTarget(
  client: Pick<NimiLocalAppClient, 'agents' | 'agentConfigure'>,
  conversationAnchorId: string,
  isCurrent: () => boolean,
): Promise<AgentLocalTargetSnapshot & { agentHandle: string; conversationAnchorId: string }> {
  const references = await client.agents.listReferences();
  for (const reference of references) {
    if (!isCurrent()) throw new Error('Agent Center navigation was superseded.');
    try {
      // Each handle reads its own current Conversation. Do not probe another
      // Agent with the requested anchor: that is an invalid owner pairing.
      const snapshot = await client.agentConfigure.manager.snapshot({ agentHandle: reference.agentHandle });
      if (!isCurrent()) throw new Error('Agent Center navigation was superseded.');
      if (snapshot.conversationContext?.conversationAnchorId === conversationAnchorId) {
        // Build the target from this successful owner read. Sidebar cache may
        // still contain an earlier failed query and cannot complete this handoff.
        return { agentHandle: reference.agentHandle, agentBinding: reference.agentBinding, conversationAnchorId, displayName: reference.displayName,
          avatarUrl: reference.avatarUrl, handle: '', worldId: null, worldName: null,
          bio: null, ownershipType: null, greeting: null, builtinDocsContext: null };
      }
    } catch (error) {
      if (!['LOCAL_APP_ACCESS_DENIED', 'local-app-access-denied', 'access-denied', 'runtime-permission-denied', 'NOT_FOUND', 'not-found', 'LOCAL_APP_OWNER_UNAVAILABLE', 'local-app-owner-unavailable', 'owner-unavailable'].includes(asNimiError(error).reasonCode)) throw error;
    }
  }
  throw new Error('This conversation is not available to the current Agent manager.');
}

// @nimi-authority: rule.nimi.platform.core-protocol.p-dopen-003
// @nimi-authority: rule.nimi.desktop.shell-ui.r039
export function applyDesktopOpenIntentToAppStore(
  intent: NimiDesktopOpenIntent,
  input: {
    readonly store: DesktopOpenIntentStore;
    readonly runtimeConfigNavigation: DesktopRendererRuntimeConfigNavigationPort;
  },
): void | Promise<NimiNavigationResult> {
  const { runtimeConfigNavigation, store } = input;
  switch (intent.kind) {
    case 'open-world': {
      void store.push({ id: 'world-detail', worldId: intent.worldId });
      return;
    }
    case 'open-agent-center': {
      void store.push({ id: 'contacts', contactView: 'partners', partnerManagerAnchorId: intent.conversationAnchorId });
      return;
    }
    case 'open-partners': {
      void store.push({ id: 'contacts', contactView: 'partners', partnerQuery: intent.query ?? '' });
      return;
    }
    case 'open-explore': {
      void store.push({ id: 'explore', exploreSection: 'worlds', exploreSearchKind: intent.productIntent === 'discover-characters' ? 'characters' : 'worlds',
        ...(intent.productIntent === 'discover-characters' ? { search: intent.query ?? '' } : { worldSearch: intent.query ?? '' }) });
      return;
    }
    case 'open-runtime-config': {
      const actionFocus = runtimeConfigActionFocusForIntent(intent);
      const page = resolveRuntimePageForIntent(intent);
      if (actionFocus) {
        runtimeConfigNavigation.focusAction(actionFocus);
      } else runtimeConfigNavigation.openPage(page);
      return;
    }
    case 'open-apps': {
      void store.push({ id: 'apps', ...(intent.appId ? { appId: intent.appId, appSection: intent.section } : {}) });
      return;
    }
    case 'open-settings': {
      void openHomeSettings(store, intent.section);
      return;
    }
    case 'open-connections':
      return store.push({ id: 'connections' });
    case 'open-integrations': {
      void store.push({ id: 'home', homeSection: 'integrations' });
      return;
    }
    case 'open-work-session':
      return store.push({ id: 'home', homeSection: 'overview', workSessionRef: intent.workSessionRef });
    case 'open-contacts': {
      return openHomeContacts(store);
    }
    case 'open-partner-conversation': {
      // Dispatched directly to the selected conversation app by ElectronDesktopOpenIntentHost.
      return;
    }
  }
}

function resolveRuntimePageForIntent(
  intent: Extract<NimiDesktopOpenIntent, { kind: 'open-runtime-config' }>,
): RuntimePageId {
  // Model discovery and acquisition live in the Model Library destination.
  if (intent.page === 'models') {
    return 'modelLibrary';
  }
  return 'cloudServices';
}

function runtimeConfigActionFocusForIntent(
  intent: Extract<NimiDesktopOpenIntent, { kind: 'open-runtime-config' }>,
) {
  if (intent.page === 'cloud' && intent.action === 'add-connector') {
    return {
      page: 'cloudServices',
      action: 'add-connector',
      focus: 'runtime-config-action-focus.cloud-connector-draft',
    } as const;
  }
  // The install-model intent focuses the Model Library discovery surface, the
  // single acquisition entry.
  if (intent.page === 'models' && intent.action === 'install-model') {
    return {
      page: 'modelLibrary',
      action: 'install-model',
      focus: 'runtime-config-action-focus.model-library-install',
    } as const;
  }
  return null;
}
