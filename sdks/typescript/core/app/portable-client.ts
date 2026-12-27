import type { NimiIntegrationConsumerClient } from './local-app-runtime-platform-integration.js';
import type { NimiLocalAppClient } from './local-app-runtime-platform.js';
import type { NimiPersonalWorkspaceClient } from './personal-workspace.js';

// @nimi-authority: rule.nimi.sdks.client-core.remote-runtime-carrier
/** The operations shared by ordinary local and remote Apps. This type does not
 * assert configured resources, permissions or support for native Host actions. */
export type NimiAppRuntimeClient = Pick<NimiLocalAppClient,
  'aiConfig' | 'agents' | 'agentWork' | 'conversation' | 'agentConfigure'> & {
  readonly personal?: NimiPersonalWorkspaceClient;
  readonly embodiment: Pick<NimiLocalAppClient['embodiment'], 'snapshot' | 'subscribe'>;
  readonly ai: Pick<NimiLocalAppClient['ai'], 'text' | 'scenario' | 'scenarioJobs' | 'artifacts' | 'voiceAssets' | 'realtime' | 'visualSessions'>;
  readonly storage: Omit<NimiLocalAppClient['storage'], 'assets'> & {
    readonly assets: Omit<NimiLocalAppClient['storage']['assets'], 'reveal'>;
  };
  readonly activity: NimiLocalAppClient['activity'];
  readonly integration: Pick<NimiLocalAppClient['integration'], 'listCatalog' | 'listConnections' | 'invoke' | 'getCall' | 'listCalls' | 'cancelCall'> & Partial<Pick<NimiIntegrationConsumerClient, 'subscribeSnapshots'>>;
  readonly realm: {
    readonly worldCore: NimiLocalAppClient['realm']['worldCore'];
    readonly personaCharacter: NimiLocalAppClient['realm']['personaCharacter'];
    readonly personaMedia?: NimiLocalAppClient['realm']['personaMedia'];
  };
};

type LocalIntegration = NimiLocalAppClient['integration'];
export type NimiAppIntegrationProvider = Pick<LocalIntegration,
  'registerProvider' | 'unregisterProvider' | 'pollProvider' | 'completeProvider'>;

/**
 * Return just the local provider methods of the current, already connected client.
 * This checks carrier support only. Runtime checks integration.provide on each
 * call. Discard the result when the App scope ends.
 */
export function getLocalIntegrationProvider(client: NimiAppRuntimeClient): NimiAppIntegrationProvider | null {
  if (!('auth' in client)) return null;
  const local: Partial<LocalIntegration> = client.integration;
  const { registerProvider, unregisterProvider, pollProvider, completeProvider } = local;
  if (typeof registerProvider !== 'function' || typeof unregisterProvider !== 'function'
    || typeof pollProvider !== 'function' || typeof completeProvider !== 'function') return null;
  return Object.freeze({ registerProvider, unregisterProvider, pollProvider, completeProvider });
}
