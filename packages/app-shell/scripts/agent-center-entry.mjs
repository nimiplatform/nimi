// Separate browser entry. This module is never imported by the core bundle.
import { mountEmbeddedAgentCenter, createAgentCenterShellHostMechanics } from '@nimiplatform/kit/features/agent-center';
import { createAgentCenterShellBridge } from '@nimiplatform/kit/shell/renderer/bridge';

export function mount(
  host,
  client,
  { language, initialAgentHandle, native, referenceVoiceSlotId, hostDisplaysSolePartner, onSolePartnerChange },
) {
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(NIMI_AGENT_CENTER_CSS);
  shadow.adoptedStyleSheets = [sheet];
  const root = host.ownerDocument.createElement('div');
  shadow.append(root);
  return mountEmbeddedAgentCenter(root, {
    language,
    initialAgentHandle,
    referenceVoiceSlotId,
    hideSinglePartnerHeader: Boolean(hostDisplaysSolePartner),
    onSolePartnerChange,
    client: {
      agents: client.agents,
      agentConfigure: client.agentConfigure,
      ...(referenceVoiceSlotId ? { ai: client.ai, aiConfig: client.aiConfig } : {}),
    },
    hostMechanics: native ? createAgentCenterShellHostMechanics(createAgentCenterShellBridge()) : null,
  });
}
