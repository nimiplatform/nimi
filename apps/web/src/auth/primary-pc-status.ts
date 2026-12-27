import type { ManagerState, PrimaryPresence } from './account-manager-session.js';
import { accountCopyForLocale, type AccountCopyKey } from './account-center-copy.js';

export type RuntimeLivePhase =
  | 'idle'
  | 'connecting'
  | 'awaiting-pc-approval'
  | 'connected'
  | 'running'
  | 'maintenance'
  | 'stopped';

export type RuntimeLiveSummary = {
  phase: RuntimeLivePhase;
  connectedPeers: number | null;
};

export function deriveLivePhase(connected: boolean, state: ManagerState): RuntimeLivePhase {
  if (connected) {
    if (state === 'maintenance' || state === 'running') return state;
    return 'connected';
  }
  if (state === 'awaiting-pc-approval') {
    return 'awaiting-pc-approval';
  }
  if (state === 'gathering' || state === 'waiting-for-pc' || state === 'connecting') {
    return 'connecting';
  }
  if (state === 'stop') {
    return 'stopped';
  }
  return 'idle';
}

function phaseStatusKey(phase: RuntimeLivePhase): AccountCopyKey {
  switch (phase) {
    case 'connecting':
      return 'runtimeStateConnecting';
    case 'awaiting-pc-approval':
      return 'runtimeStateAwaitingApproval';
    case 'connected':
      return 'runtimeStateConnected';
    case 'running':
      return 'runtimeStateRunning';
    case 'maintenance':
      return 'runtimeStateMaintenance';
    case 'stopped':
      return 'runtimeStateStopped';
    case 'idle':
    default:
      return 'runtimeStateStandby';
  }
}

export function primaryPcStatus(phase: RuntimeLivePhase, presence: PrimaryPresence, locale: 'zh' | 'en') {
  const c = accountCopyForLocale(locale);
  if (phase === 'idle') {
    if (presence === 'offline') return c('pcOffline');
    if (presence === 'recently_online') return c('pcRecentlyOnline');
  }
  return c(phaseStatusKey(phase));
}
