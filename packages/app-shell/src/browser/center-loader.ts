import type { NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import type { NimiAppScope, NimiShellLocale } from '../core/types.js';

export interface AgentCenterMount {
  readonly selectedAgentHandle?: NimiLocalAppAgentHandle;
  setLanguage(language: NimiShellLocale): void;
  requestLeave(proceed: () => void): void;
  dispose(): void;
}

export interface SolePartnerHeaderInfo {
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

interface AgentCenterModule {
  mount(host: HTMLElement, client: NimiAppScope['client'], options: {
    language: NimiShellLocale;
    initialAgentHandle?: NimiLocalAppAgentHandle;
    native: boolean;
    referenceVoiceSlotId?: string;
    hostDisplaysSolePartner?: boolean;
    onSolePartnerChange?: (partner: SolePartnerHeaderInfo | null) => void;
  }): AgentCenterMount;
}

// Both shell.js and the npm renderer entry resolve the immutable sibling
// asset relative to the installed module. App data never supplies an import URL.
export function loadAgentCenter(): Promise<AgentCenterModule> {
  const asset = new URL('./agent-center.js', import.meta.url);
  return import(/* @vite-ignore */ asset.href);
}
