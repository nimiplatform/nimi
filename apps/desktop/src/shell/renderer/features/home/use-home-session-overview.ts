import type { PcWorkHandoffReceiver } from '@nimiplatform/sdk/runtime/wire-types';
import type { PendingAttentionRecord, WorkSessionRecord } from '@nimiplatform/sdk/runtime/generated';
import type { TFunction } from 'i18next';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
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
};

const EMPTY_SESSION_OVERVIEW: HomeSessionOverviewState = {
  sessions: [],
  attentionItems: [],
};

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

  const [sessionOverview, setSessionOverview] = useState<HomeSessionOverviewState>(EMPTY_SESSION_OVERVIEW);

  useEffect(() => {
    setSessionOverview(EMPTY_SESSION_OVERVIEW);
    if (!isOverviewActive || authStatus !== 'authenticated' || !ownerUserId) return;
    const controller = new AbortController();
    void (async () => {
      let retryMs = 250;
      while (!controller.signal.aborted) {
        try {
          let lastSeq = 0n;
          const stream = await sdk.accountProduct().sessions.watchSessionOverview(
            { agentHandle: '', includeArchived: false, afterOverviewSeq: '0' },
            { signal: controller.signal },
          );
          for await (const delta of stream) {
            if (controller.signal.aborted) break;
            const seq = BigInt(delta.overviewSeq);
            if (!delta.fullBaseline && seq !== lastSeq + 1n) break;
            lastSeq = seq;
            retryMs = 250;
            setSessionOverview((prev) => {
              const byRef = new Map<string, WorkSessionRecord>(
                delta.fullBaseline ? [] : prev.sessions.map((item) => [item.workSessionRef, item]),
              );
              for (const removed of delta.removedWorkSessionRefs ?? []) {
                byRef.delete(removed);
              }
              for (const upserted of delta.upsertedSessions ?? []) {
                byRef.set(upserted.workSessionRef, upserted);
              }
              // The shared personal timeline owns these tasks and their approvals.
              for (const [ref, item] of byRef) {
                if (item.publisherScopeKey === 'personal') byRef.delete(ref);
              }
              return { sessions: [...byRef.values()], attentionItems: delta.attentionItems.filter(item => byRef.has(item.workSessionRef)) };
            });
          }
        } catch {
          if (controller.signal.aborted) return;
        }
        if (controller.signal.aborted) return;
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, retryMs);
          controller.signal.addEventListener('abort', done, { once: true });
        });
        retryMs = Math.min(5000, retryMs * 2);
      }
    })();
    return () => {
      controller.abort();
    };
  }, [authStatus, isOverviewActive, ownerUserId, sdk]);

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
      const entry = resolvePcWorkReceiverEntry(entries, receiver);
      if (!entry) throw new Error(t('runtimeConfig.overview.workReceiverUnavailable'));
      const launchOrFocusCarrier = async (target: DesktopAppsEntry) => {
        signal.throwIfAborted();
        if (target.run?.state === 'running') await focusRunningDesktopApp(target, focusGeneration);
        else {
          const run = target.localDevelopment ? await startLocalDevelopmentRegistration(target.localDevelopment.selector) : await launchInstalledApp(receiver.launchSelector.slice());
          if (run.state === 'crashed' || run.state === 'stopped') throw new Error(installedLaunchFailureMessage(run, t));
        }
        recordHomeRecentAppOpen(messagesAccountKey, receiver.appId);
      };
      if (!workSessionRef) {
        await launchOrFocusCarrier(entry);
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
