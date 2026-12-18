import type { ZhiyuAvatarLaunchResult } from './avatar-launch-handoff';

export type ZhiyuAvatarLaunchFeedback =
  | { readonly state: 'pending' }
  | { readonly state: 'settled'; readonly result: ZhiyuAvatarLaunchResult };
