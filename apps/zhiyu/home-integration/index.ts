import zhiyuPackage from '../package.json' with { type: 'json' };
export const zhiyuAppVersion = zhiyuPackage.version;
export {
  parseZhiyuConversationOpenTarget, ZHIYU_CONVERSATION_OPEN_EVENT, ZHIYU_CONVERSATION_OPEN_READ, ZHIYU_CONVERSATION_OPEN_ACK,
  type ZhiyuConversationOpenRequest, type ZhiyuConversationOpenTarget,
} from '../src/shell/app/conversation-open.js';
export { registerZhiyuWorkHandoffIpc } from '../src-electron/work-handoff-ipc.js';
export { createZhiyuElectronResourcePackPlacementHost } from '../src-electron/resource-pack-placement-host.js';
export { redeemDesktopZhiyuResourcePackPlacement } from '../src-electron/resource-pack-placement-redemption.js';
export { resolveZhiyuResourcePackPlacementAgentHandle } from '../src-electron/resource-pack-placement-agent-resolution.js';
export { ZHIYU_RESOURCE_PACK_PLACEMENT_ACK_CHANNEL, ZHIYU_RESOURCE_PACK_PLACEMENT_EVENT_CHANNEL } from '../src-electron/resource-pack-placement-ipc.js';
