import { recallDesktopDisplay, requestDesktopDisplay } from '@nimiplatform/kit/features/avatar/headless';
import type { NimiAppRuntimeClient, NimiDisplaySelection } from '@nimiplatform/sdk/app';
import type { ZhiyuEvidence } from '../app/evidence';
import { projectZhiyuAvatarLaunchAction, receiverName, supportsWork } from './avatar-launch';

export interface ZhiyuAvatarLaunchResult {
  readonly state: 'opened' | 'blocked';
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly message: string;
}
export interface DisplayPrompt {
  readonly selection: NimiDisplaySelection;
  readonly step: 'choose' | 'confirm';
}
export interface DisplayRequest {
  readonly evidence: ZhiyuEvidence;
  readonly prompt: (input: DisplayPrompt) => Promise<string | null>;
  readonly isCurrent: () => boolean;
  readonly signal?: AbortSignal;
}

function unavailable(state: string): ZhiyuAvatarLaunchResult {
  const messages: Record<string, string> = {
    unavailable: '请在 Nimi Home 安装或启用支持桌面形象的应用。',
    unsupported: '这个应用不支持当前作品，请选择其他应用或更换作品。',
    'invalid-work': '作品缺失或损坏，请在形象设置中重新选择。',
    timeout: '还没有看到桌面窗口，请检查应用后重试。',
    idle: '窗口仍然隐藏，请检查桌面应用。',
    released: '原窗口已关闭或切换，请重新选择应用。',
    cancelled: '已取消这次展示。',
    rejected: '应用未能加载这件作品。',
  };
  return {
    state: 'blocked',
    reasonCode: 'zhiyu-display-' + state,
    actionHint: state === 'invalid-work' || state === 'unsupported' ? 'review_work' : 'check_display_app',
    message: messages[state] ?? '还没有看到伙伴，请检查桌面应用。',
  };
}

// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.r011
// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.r012
export async function launchZhiyuAvatar(
  embodiment: NimiAppRuntimeClient['embodiment'], input: DisplayRequest,
): Promise<ZhiyuAvatarLaunchResult> {
  const { evidence, prompt, isCurrent, signal } = input;
  const { agentHandle, conversationAnchorId } = evidence.conversation;
  if (!isCurrent() || !agentHandle || !conversationAnchorId || projectZhiyuAvatarLaunchAction(evidence).state !== 'ready') {
    return unavailable('cancelled');
  }
  const target = { agentHandle, conversationAnchorId };
  const selection = await embodiment.request({ action: 'list', ...target });
  if (!isCurrent()) return unavailable('cancelled');
  if (!selection.receivers.length) return unavailable('unavailable');
  if (!selection.receivers.some(receiver => supportsWork(selection, receiver))) return unavailable('unsupported');
  const receiverRef = selection.receivers.length === 1 ? selection.receivers[0]!.receiverRef
    : await prompt({ step: 'choose', selection });
  if (!isCurrent() || !receiverRef) return unavailable('cancelled');
  const chosen = selection.receivers.find(r => r.receiverRef === receiverRef);
  if (!chosen || !supportsWork(selection, chosen)) return unavailable('unsupported');
  const recall = receiverRef === selection.currentReceiver;
  const destination = { ...target, receiverRef };
  const result = recall
    ? await recallDesktopDisplay(embodiment, destination, { signal })
    : await requestDesktopDisplay(embodiment, destination, async candidate => {
      const recipient = candidate.receivers.find(item => item.receiverRef === receiverRef);
      if (!isCurrent() || candidate.receiverRef !== receiverRef || !recipient || !supportsWork(candidate, recipient)) return false;
      const confirmed = await prompt({ step: 'confirm', selection: candidate });
      return confirmed === receiverRef && isCurrent();
    }, { signal });
  if (!isCurrent() || signal?.aborted) return unavailable('cancelled');
  if (recall && result.state === 'unavailable') return unavailable('released');
  if (result.state !== 'visible' && result.state !== 'visible-awaiting-release') return unavailable(result.state);
  // A list after recall can name a different preference in receiverRef.
  if ((recall ? result.currentReceiver : result.receiverRef) !== receiverRef) return unavailable('released');
  const displayLabel = receiverName(selection, chosen);
  if (result.state === 'visible-awaiting-release') {
    return { state: 'opened', reasonCode: 'zhiyu-display-visible-awaiting-release', actionHint: '',
      message: displayLabel + ' 已显示伙伴。原窗口尚未确认停止播放，自动播报已暂停。等待期间的回复不会补播。' };
  }
  return { state: 'opened', reasonCode: 'zhiyu-display-visible', actionHint: '',
    message: `已在 ${displayLabel} ${result.canPlay ? '' : '静默'}${recall ? '唤回' : '显示'}伙伴。` };
}
