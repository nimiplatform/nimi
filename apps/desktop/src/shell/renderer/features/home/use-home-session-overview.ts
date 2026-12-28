import type { PcWorkHandoffReceiver } from '@nimiplatform/sdk/runtime/wire-types';
import type { PendingAttentionRecord, WorkSessionRecord } from '@nimiplatform/sdk/runtime/generated';
import type { TFunction } from 'i18next';
import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { useHomeSessionFeed } from '@nimiplatform/home-shell-ui/partner';
import type { AuthStatus } from '../../app-shell/providers/app-store.js';
import type { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { toDesktopUserFacingError } from '../../ui/feedback/user-facing-error.js';
import { launchInstalledApp } from '../apps/apps-installed-bridge.js';
import { installedLaunchFailureMessage } from '../apps/apps-panel-controller.js';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import type { HomeAppActivity } from '../system-entry/system-entry-context.js';
import { startLocalDevelopmentRegistration } from '../local-development/local-development-bridge.js';
import { focusRunningDesktopApp } from './home-active-work-card.js';
import { openWorkSession } from './home-work-handoff.js';
import { recordHomeRecentAppOpen } from './home-recent-apps-model.js';

export type HomeSessionOverviewState = {
  readonly sessions: readonly WorkSessionRecord[];
  readonly attentionItems: readonly PendingAttentionRecord[];
  readonly retry?: () => void;
};

const EMPTY_SESSION_OVERVIEW: HomeSessionOverviewState = {
  sessions: [],
  attentionItems: [],
};

function managedSession(session: WorkSessionRecord) {
  return session.publisherScopeKey !== 'personal';
}

export function resolvePcWorkReceiverEntry(entries: readonly DesktopAppsEntry[], receiver: PcWorkHandoffReceiver) {
  if (!receiver.launchSelector.length) return undefined;
  const digest = Array.from(receiver.launchSelector, byte => byte.toString(16).padStart(2, '0')).join('');
  return entries.find((entry) => {
    if (entry.localDevelopment) return entry.identity.appId === receiver.appId && entry.localDevelopment.receiverSelectorDigest === digest;
    const selector = entry.committedRelease?.launchSelector;
    return entry.identity.appId === receiver.appId && selector !== undefined && selector.length === receiver.launchSelector.length
      && selector.every((byte, index) => byte === receiver.launchSelector[index]);
  });
}

export function useHomeSessionOverview(input: {
  readonly authStatus: AuthStatus;
  readonly isOverviewActive: boolean;
  readonly ownerUserId: string;
  readonly sdk: ReturnType<typeof useDesktopRendererSdk>;
  readonly entries: readonly DesktopAppsEntry[];
  readonly messagesAccountKey: string | null;
  readonly focusGeneration: string | null;
  readonly appActivity: HomeAppActivity;
  readonly requestedWorkSessionRef?: string;
  readonly inventoryReady: boolean;
  readonly consumeWorkSessionRequest: (ref: string) => void;
  readonly t: TFunction;
}) {
  const {
    authStatus,
    isOverviewActive,
    ownerUserId,
    sdk,
    entries,
    messagesAccountKey,
    focusGeneration,
    appActivity,
    t,
  } = input;

  const watch = useMemo(() => {
    if (!isOverviewActive || authStatus !== 'authenticated' || !ownerUserId) return null;
    return (signal: AbortSignal) => sdk.accountProduct().sessions.watchSessionOverview(
      { agentHandle: '', includeArchived: false, afterOverviewSeq: '0' }, { signal },
    );
  }, [authStatus, isOverviewActive, ownerUserId, messagesAccountKey, sdk]);
  const sessionOverview = useHomeSessionFeed(watch, managedSession) ?? EMPTY_SESSION_OVERVIEW;

  const locatingSession = useRef<AbortController | null>(null);
  useEffect(() => () => locatingSession.current?.abort(), [messagesAccountKey]);

  const openWork = async (workSessionRef?: string, committed?: PcWorkHandoffReceiver) => {
    locatingSession.current?.abort();
    const controller = new AbortController();
    locatingSession.current = controller;
    const signal = controller.signal;
    const sessions = sdk.accountProduct().sessions;
    try {
      const receiver = committed ?? (workSessionRef
        ? (await sessions.getSession({ workSessionRef, includeRecentEvents: false, maxEvents: 0 }, { signal })).workSessionRecord?.handoffReceiver
        : (await sessions.getPcWorkHandoffReceiver({}, { signal })).selected);
      signal.throwIfAborted();
      if (!receiver) {
        throw new Error(t(workSessionRef ? 'runtimeConfig.overview.workReceiverUnavailable' : 'runtimeConfig.overview.workReceiverRequired'));
      }
      const entry = receiver.includedWithHome ? undefined : resolvePcWorkReceiverEntry(entries, receiver);
      if ((!entry && !receiver.includedWithHome) || !receiver.launchSelector.length) throw new Error(t('runtimeConfig.overview.workReceiverUnavailable'));
      const launchOrFocusCarrier = async () => {
        signal.throwIfAborted();
        if (entry?.run?.state === 'running') await focusRunningDesktopApp(entry, focusGeneration);
        else {
          const run = entry?.localDevelopment ? await startLocalDevelopmentRegistration(entry.localDevelopment.selector) : await launchInstalledApp(receiver.launchSelector.slice());
          if (run.state === 'crashed' || run.state === 'stopped') throw new Error(installedLaunchFailureMessage(run, t));
        }
        recordHomeRecentAppOpen(messagesAccountKey, receiver.appId);
      };
      if (!workSessionRef) {
        await launchOrFocusCarrier();
        return;
      }
      const result = await openWorkSession({
        workSessionRef, receiver, carrierEntry: entry,
        cachedRecords: [...appActivity.recent.records, ...appActivity.pending.records],
        activity: sdk.appProduct().activity, launchOrFocusCarrier, signal,
        onOpened: () => recordHomeRecentAppOpen(messagesAccountKey, receiver.appId),
      });
      if (result.status !== 'opened') throw new Error(t(result.status === 'not-located' ? 'runtimeConfig.overview.omni.sessionNotLocated' : 'Apps.actionFailed'));
    } catch (error) {
      if (!signal.aborted) {
        const described = toDesktopUserFacingError(error, t('Apps.actionFailed'), t, { allowLocalizedErrorMessage: true });
        emitFeedbackToast({ kind: 'error', message: described.message });
      }
    }
  };

  const openRequestedSession = useEffectEvent((ref: string) => {
    void openWork(ref).finally(() => input.consumeWorkSessionRequest(ref));
  });
  useEffect(() => {
    if (input.requestedWorkSessionRef && input.inventoryReady && authStatus === 'authenticated') openRequestedSession(input.requestedWorkSessionRef);
  }, [input.requestedWorkSessionRef, input.inventoryReady, authStatus]);
  return {
    sessionOverview,
    openWork,
  };
}
