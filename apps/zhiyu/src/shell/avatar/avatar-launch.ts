import {
  formatDisplayReceiverName,
  preferredDisplayReceiverRef,
  supportsDisplayAppearance,
  type DisplayReceiver,
} from '@nimiplatform/kit/features/avatar/headless';
import type { NimiDisplaySelection } from '@nimiplatform/sdk/app';
import type { ZhiyuEvidence } from '../app/evidence';

export type ZhiyuAvatarLaunchAction = Readonly<{
  state: 'hidden' | 'blocked' | 'ready';
  reasonCode: string;
}>;

export function projectZhiyuAvatarLaunchAction(evidence: ZhiyuEvidence): ZhiyuAvatarLaunchAction {
  const { agentHandle, conversationAnchorId, ready } = evidence.conversation;
  if (!ready || !agentHandle || !conversationAnchorId || !evidence.localAgent.ready
    || evidence.localAgent.agentHandle !== agentHandle) {
    return { state: 'hidden', reasonCode: 'zhiyu-display-current-partner-required' };
  }
  if (evidence.runtime.transport !== 'electron-ipc') {
    return { state: 'blocked', reasonCode: 'zhiyu-display-desktop-required' };
  }
  return { state: 'ready', reasonCode: 'zhiyu-display-available' };
}

type Receiver = DisplayReceiver;
const sourceLabels = new Map([
  ['verified', '应用目录'],
  ['user_imported', '本地安装'],
  ['local_development', '开发版'],
]);

export function displayMaterial(selection: NimiDisplaySelection): string {
  switch (selection.format) {
    case 'self': return '使用应用自带形象，无需发送模型文件';
    case 'glb': return 'GLB 形象（内含动画）';
    case 'image': return '静态图片';
    case 'live2d': return 'Live2D 模型与依赖';
    default: return selection.format.toUpperCase() + ' 形象' + (selection.hasMotion ? '和配套动作（VRMA）' : '');
  }
}

export const supportsWork = supportsDisplayAppearance;

export const receiverName = formatDisplayReceiverName;

export function receiverSource(receiver: Receiver): string {
  return sourceLabels.get(receiver.source) || receiver.source;
}

export function receiverAccess(receiver: Receiver): string {
  return [receiverSource(receiver), receiver.interactive ? '可聊天' : '仅展示'].join(' · ');
}

export const displayChoice = preferredDisplayReceiverRef;
