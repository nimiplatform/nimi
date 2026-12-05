import type { PendingAttentionRecord, WorkSessionRecord } from '@nimiplatform/sdk/runtime/generated';
import type { TFunction } from 'i18next';
import { useEffect, useRef, useState } from 'react';
import type { AuthStatus } from '../../app-shell/providers/app-store.js';
import type { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { createDesktopAppsLiveBridge } from '../apps/apps-live-bridge.js';
import { installedLaunchFailureMessage } from '../apps/apps-panel-controller.js';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import type { HomeAppActivity } from '../system-entry/system-entry-context.js';
import { focusRunningDesktopApp } from './home-active-work-card.js';
import { openHarnessWorkSession } from './home-harness-handoff.js';
import { recordHomeRecentAppOpen } from './home-recent-apps-model.js';

const PC_BODY_CAPABILITY_DOMAIN = 'agent.body.pc';

export type HomeSessionOverviewState = {
  readonly sessions: readonly WorkSessionRecord[];
  readonly attentionItems: readonly PendingAttentionRecord[];
  readonly carrierOnline: boolean;
  readonly activePcCarrierAppId: string;
};

const EMPTY_SESSION_OVERVIEW: HomeSessionOverviewState = {
  sessions: [],
  attentionItems: [],
  carrierOnline: false,
  activePcCarrierAppId: '',
};

export function entryDeclaresPcBodyCapability(entry: DesktopAppsEntry): boolean {
  if (entry.localDevelopment?.appAccess?.includes(PC_BODY_CAPABILITY_DOMAIN)) return true;
  if (entry.committedRelease?.appAccess?.includes(PC_BODY_CAPABILITY_DOMAIN)) return true;
  if (entry.appInfo?.appAccess?.includes(PC_BODY_CAPABILITY_DOMAIN)) return true;
  return false;
}

export function entryLaunchPriority(entry: DesktopAppsEntry): number {
  if (entry.run?.state === 'running') return 3;
  if (entry.localDevelopment) return 2;
  if (entry.committedRelease) return 1;
  return 0;
}

export function resolvePcBodyCarrierEntry(
  entries: readonly DesktopAppsEntry[],
  activePcCarrierAppId: string,
): DesktopAppsEntry | undefined {
  const activeId = activePcCarrierAppId.trim();
  if (activeId) {
    const activeMatches = entries
      .filter((entry) => entry.identity.appId === activeId)
      .sort((a, b) => entryLaunchPriority(b) - entryLaunchPriority(a));
    if (activeMatches[0]) return activeMatches[0];
  }
  const declaredMatches = entries
    .filter((entry) => entryLaunchPriority(entry) > 0 && entryDeclaresPcBodyCapability(entry))
    .sort((a, b) => entryLaunchPriority(b) - entryLaunchPriority(a));
  return declaredMatches[0];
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
  readonly openApp: (appId: string, entryKey: string) => void;
  readonly onOpenAllApps: () => void;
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
    openApp,
    onOpenAllApps,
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
              return {
                sessions: [...byRef.values()],
                attentionItems: delta.attentionItems ?? [],
                carrierOnline: delta.carrierOnline === true,
                activePcCarrierAppId: typeof delta.activePcCarrierAppId === 'string'
                  ? delta.activePcCarrierAppId.trim()
                  : '',
              };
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

  const openHarness = (workSessionRef?: string) => {
    locatingSession.current?.abort();
    const controller = new AbortController();
    locatingSession.current = controller;
    const carrierEntry = resolvePcBodyCarrierEntry(entries, sessionOverview.activePcCarrierAppId);
    const trimmedRef = workSessionRef?.trim() ?? '';

    const launchOrFocusCarrier = async (targetEntry: DesktopAppsEntry) => {
      recordHomeRecentAppOpen(messagesAccountKey, targetEntry.identity.appId);
      const liveBridge = createDesktopAppsLiveBridge();
      const running = targetEntry.run?.state === 'running';
      if (running) {
        await focusRunningDesktopApp(targetEntry, focusGeneration);
        return;
      }
      if (targetEntry.localDevelopment) {
        await liveBridge.startRegistration(targetEntry.localDevelopment.selector);
        return;
      }
      if (targetEntry.committedRelease && liveBridge.launchInstalled) {
        const run = await liveBridge.launchInstalled(targetEntry.committedRelease.launchSelector.slice());
        if (run.state === 'crashed' || run.state === 'stopped') {
          throw new Error(installedLaunchFailureMessage(run, t));
        }
        return;
      }
      openApp(targetEntry.identity.appId, targetEntry.identity.entryKey);
    };

    void (async () => {
      // Zero-privilege Fork C deep-link: if a specific workSessionRef was requested, resolve
      // its published App Activity record via Home's live projection + single targeted lookup
      // + event-driven subscription (no full-page historical scan or polling timers).
      if (trimmedRef) {
        try {
          if (!carrierEntry) throw new Error(t('Apps.actionFailed'));
          const handoff = await openHarnessWorkSession({
            workSessionRef: trimmedRef,
            carrierEntry,
            cachedRecords: [...appActivity.recent.records, ...appActivity.pending.records],
            activity: sdk.appProduct().activity,
            launchOrFocusCarrier,
            onOpened: () => recordHomeRecentAppOpen(messagesAccountKey, carrierEntry.identity.appId),
            signal: controller.signal,
          });
          if (handoff.status === 'opened') return;
          if (handoff.status === 'open-failed') throw new Error(t('Apps.actionFailed'));
          throw new Error(t('runtimeConfig.overview.omni.sessionNotLocated'));
        } catch (error) {
          if (controller.signal.aborted) return;
          emitFeedbackToast({ kind: 'error', message: error instanceof Error ? error.message : t('Apps.actionFailed') });
          return;
        }
      }

      if (carrierEntry) {
        try {
          await launchOrFocusCarrier(carrierEntry);
        } catch (error) {
          emitFeedbackToast({
            kind: 'error',
            message: error instanceof Error && error.message.trim()
              ? error.message
              : t('Apps.actionFailed'),
          });
          openApp(carrierEntry.identity.appId, carrierEntry.identity.entryKey);
        }
        return;
      }
      onOpenAllApps();
    })();
  };

  return {
    sessionOverview,
    openHarness,
  };
}
