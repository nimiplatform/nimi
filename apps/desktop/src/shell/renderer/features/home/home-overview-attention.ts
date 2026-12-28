import type { NimiRuntimeLocalTransferSessionSummary } from '@nimiplatform/sdk/runtime';
import type { DesktopAIExecution } from '@nimiplatform/sdk/runtime/generated';
import type { TFunction } from 'i18next';
import { formatBytes, formatTransferRate } from '../../components/download-format.js';
import { hasAvailableCatalogUpdate } from '../apps/apps-card-actions.js';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import {
  capabilityPreparationState,
  type CapabilityInventory,
  type CapabilityPreparationState,
} from '../runtime-config/runtime-capability-inventory.js';
import { displayRuntimeConfigCapabilityLabel } from '../runtime-config/runtime-config-capability-labels.js';
import type { RuntimeAdvancedDiagnosticsPane } from '../runtime-config/runtime-config-state-types.js';
import type { RuntimeSetupTask } from '../runtime-config/runtime-setup-task-store.js';
import type { HomeActiveDownloadItem } from './home-active-work-card.js';
import type { HomeAttentionItem, HomeAttentionStripProps } from './home-attention-strip.js';
import type { HomeRemoteSummary } from './home-host-status-card.js';
import type { HomeRuntimeState } from './home-machine-status.js';
import type { HomeMessages } from './home-messages-controller.js';
import { systemMessage, type HomeSystemItemMessage } from './home-messages-model.js';
import { projectSessionOverviewAttention } from './home-omni-composer-model.js';
import type { HomeSessionOverviewState } from './use-home-session-overview.js';

export function selectInstalledAppEntries(entries: readonly DesktopAppsEntry[]): DesktopAppsEntry[] {
  return [
    ...new Map(
      entries
        .filter((entry) => entry.committedRelease || entry.localDevelopment)
        .sort(
          (left, right) =>
            Number(hasAvailableCatalogUpdate(left)) - Number(hasAvailableCatalogUpdate(right))
            || Number(Boolean(left.committedRelease)) - Number(Boolean(right.committedRelease)),
        )
        .map((entry) => [entry.identity.appId, entry]),
    ).values(),
  ];
}

export function selectFailedSetupTasks(input: {
  readonly data: CapabilityInventory | undefined;
  readonly tasks: readonly RuntimeSetupTask[];
  readonly isError: boolean;
}): RuntimeSetupTask[] {
  return input.tasks.filter((task) => {
    if (task.supersededBy || (task.status !== 'failed' && task.status !== 'needs-attention')) return false;
    // An App route save can still need attention after the machine model is ready.
    if (task.source.kind !== 'runtime' || !input.data || input.isError) return true;
    const current = capabilityPreparationState({
      capability: task.capabilityContract,
      inventory: input.data,
      tasks: input.tasks,
    });
    return current.task?.taskId === task.taskId && (current.state !== 'ready' || current.replacement);
  });
}

export function buildHomeSystemMessages(input: {
  readonly activeTransfers: readonly NimiRuntimeLocalTransferSessionSummary[];
  readonly transferStatus: 'loading' | 'ready' | 'unavailable' | undefined;
  readonly failedTasks: readonly RuntimeSetupTask[];
  readonly updates: readonly DesktopAppsEntry[];
  readonly iconUrls: ReadonlyMap<string, string | null>;
  readonly t: TFunction;
  readonly onOpenDownloads: () => void;
  readonly onOpenSetupTask: (taskId: string) => void;
  readonly onOpenApp: (appId: string, entryKey: string) => void;
}): HomeSystemItemMessage[] {
  const {
    activeTransfers,
    transferStatus,
    failedTasks,
    updates,
    iconUrls,
    t,
    onOpenDownloads,
    onOpenSetupTask,
    onOpenApp,
  } = input;

  return [
    ...activeTransfers.map((item) => systemMessage({
      kind: 'download',
      id: item.installSessionId,
      title: item.sourceLabel || item.modelAssetId || item.installSessionId,
      detail: transferStatus === 'unavailable' ? t('runtimeConfig.downloads.readFailed') : [
        item.bytesTotal
          ? `${formatBytes(item.bytesReceived + item.bytesReused)} / ${formatBytes(item.bytesTotal)}`
          : formatBytes(item.bytesReceived + item.bytesReused),
        formatTransferRate(item.speedBytesPerSec),
      ].filter(Boolean).join(' · '),
      progress: transferStatus === 'ready' && item.bytesTotal
        ? { value: item.bytesReceived + item.bytesReused, max: item.bytesTotal }
        : null,
      time: item.createdAt || null,
      app: null,
      open: onOpenDownloads,
    })),
    ...failedTasks.map((task) => systemMessage({
      kind: 'setup',
      id: task.taskId,
      title: t('runtimeConfig.overview.setupFailed', { capability: displayRuntimeConfigCapabilityLabel(task.capabilityContract, t) }),
      detail: t('runtimeConfig.overview.messages.setupNeedsReview'),
      progress: null,
      time: task.updatedAt || null,
      app: null,
      open: () => {
        onOpenSetupTask(task.taskId);
      },
    })),
    ...updates.map((entry) => systemMessage({
      kind: 'update',
      id: entry.identity.appId,
      title: t('runtimeConfig.overview.messages.system.updateTitle', { app: entry.identity.displayName }),
      detail: entry.catalogTarget?.version
        ? t('runtimeConfig.overview.messages.system.updateDetail', { version: entry.catalogTarget.version })
        : '',
      progress: null,
      time: null,
      app: { appId: entry.identity.appId, displayName: entry.identity.displayName, iconUrl: iconUrls.get(entry.identity.appId) ?? null },
      open: () => onOpenApp(entry.identity.appId, entry.identity.entryKey),
    })),
  ];
}

export function buildHomeDrawerAttention(input: {
  readonly messages: HomeMessages | null;
  readonly runtimeState: HomeRuntimeState;
  readonly diskCritical: boolean;
  readonly diskPercent: number | null;
  readonly memoryCritical: boolean;
  readonly sessionOverview: HomeSessionOverviewState;
  readonly remoteSummary: HomeRemoteSummary;
  readonly failedTasks: readonly RuntimeSetupTask[];
  readonly textNeedsSetup: boolean;
  readonly effectiveTextState: CapabilityPreparationState;
  readonly localAppsUnavailable: boolean;
  readonly activeExecutions: readonly DesktopAIExecution[];
  readonly activeDownloads: readonly HomeActiveDownloadItem[];
  readonly t: TFunction;
  readonly onCloseDrawer: () => void;
  readonly onOpenDiagnostics: (pane: RuntimeAdvancedDiagnosticsPane) => void;
  readonly onOpenDataStorage: () => void;
  readonly onOpenWorkReceiver: (workSessionRef?: string) => void;
  readonly onOpenConnections: () => void;
  readonly onOpenSetupTask: (taskId: string) => void;
  readonly onOpenTextSettings: () => void;
  readonly onRetryApps: () => void;
  readonly onOpenActivity: () => void;
  readonly onOpenDownloads: () => void;
}): HomeAttentionStripProps {
  const {
    messages,
    runtimeState,
    diskCritical,
    diskPercent,
    memoryCritical,
    sessionOverview,
    remoteSummary,
    failedTasks,
    textNeedsSetup,
    effectiveTextState,
    localAppsUnavailable,
    activeExecutions,
    activeDownloads,
    t,
    onCloseDrawer,
    onOpenDiagnostics,
    onOpenDataStorage,
    onOpenWorkReceiver,
    onOpenConnections,
    onOpenSetupTask,
    onOpenTextSettings,
    onRetryApps,
    onOpenActivity,
    onOpenDownloads,
  } = input;

  const attentionItems: HomeAttentionItem[] = [];
  const deferredOfflineAttentionItems: HomeAttentionItem[] = [];
  const closeAndRun = (action: () => void) => () => {
    onCloseDrawer();
    action();
  };

  if (runtimeState === 'unavailable') {
    attentionItems.push({
      id: 'runtime-unavailable',
      tone: 'danger',
      message: t('runtimeConfig.overview.attention.runtimeUnavailable'),
      actionLabel: t('runtimeConfig.overview.attention.diagnoseAction'),
      onAction: closeAndRun(() => onOpenDiagnostics('services')),
    });
  } else if (runtimeState === 'attention') {
    attentionItems.push({
      id: 'runtime-attention',
      tone: 'warning',
      message: t('runtimeConfig.overview.attention.runtimeAttention'),
      actionLabel: t('runtimeConfig.overview.attention.diagnoseAction'),
      onAction: closeAndRun(() => onOpenDiagnostics('services')),
    });
  }

  if (diskCritical && diskPercent !== null) {
    attentionItems.push({
      id: 'disk-critical',
      tone: 'warning',
      message: t('runtimeConfig.overview.attention.diskCritical', { percent: diskPercent }),
      actionLabel: t('runtimeConfig.overview.attention.manageStorageAction'),
      onAction: closeAndRun(onOpenDataStorage),
    });
  } else if (memoryCritical) {
    attentionItems.push({
      id: 'memory-critical',
      tone: 'warning',
      message: t('runtimeConfig.overview.attention.memoryCritical'),
      actionLabel: t('runtimeConfig.overview.attention.diagnoseAction'),
      onAction: closeAndRun(() => onOpenDiagnostics('services')),
    });
  }

  if (sessionOverview.retry && runtimeState !== 'unavailable') {
    attentionItems.push({
      id: 'app-task-updates',
      tone: 'warning',
      message: t('runtimeConfig.overview.attention.sessionUpdatesUnavailable'),
      actionLabel: t('Common.retry'),
      onAction: sessionOverview.retry,
    });
  }

  // Urgent approvals/interruptions stay visible right after critical system health alerts;
  // low-priority body_offline items are appended after system alerts so they never mask critical notices.
  const sessionAttention = projectSessionOverviewAttention({
    attentionItems: sessionOverview.attentionItems,
    sessions: sessionOverview.sessions,
  });
  for (const item of sessionAttention) {
    const prefix = item.kind === 'pending_approval'
      ? item.remainingLabel
        ? t('runtimeConfig.overview.attention.sessionApprovalTtl', { ttl: item.remainingLabel })
        : t('runtimeConfig.overview.attention.sessionApproval')
      : item.kind === 'body_offline'
        ? t('runtimeConfig.overview.attention.sessionBodyOffline')
        : item.kind === 'interrupted'
          ? t('runtimeConfig.overview.attention.sessionInterrupted')
          : t('runtimeConfig.overview.attention.sessionAlarm');
    const entry: HomeAttentionItem = {
      id: item.id,
      tone: item.tone,
      message: [prefix, item.receiverName, item.title].filter(Boolean).join(' · '),
      actionLabel: item.kind === 'body_offline'
        ? t('runtimeConfig.overview.attention.openWorkReceiverAction')
        : t('runtimeConfig.overview.attention.reviewAction'),
      onAction: closeAndRun(() => onOpenWorkReceiver(item.workSessionRef)),
    };
    if (item.kind === 'body_offline') {
      deferredOfflineAttentionItems.push(entry);
    } else {
      attentionItems.push(entry);
    }
  }

  // When signed in, HomeMessagesColumn in this same drawer already lists pending
  // remote access requests, failed setup tasks, and active downloads individually.
  const hasFailedTextSetup = failedTasks.some((task) => task.capabilityContract === 'text.generate');
  if (!messages && remoteSummary.pendingConfirmCount > 0) {
    attentionItems.push({
      id: 'remote-pending',
      tone: 'warning',
      message: t('runtimeConfig.overview.attention.remotePending', { count: remoteSummary.pendingConfirmCount }),
      actionLabel: t('runtimeConfig.overview.attention.reviewAction'),
      onAction: closeAndRun(onOpenConnections),
    });
  }

  if (!messages && failedTasks.length > 0) {
    const firstFailed = failedTasks[0]!;
    attentionItems.push({
      id: `setup-failed:${firstFailed.taskId}`,
      tone: 'warning',
      message: t('runtimeConfig.overview.setupFailed', {
        capability: displayRuntimeConfigCapabilityLabel(firstFailed.capabilityContract, t),
      }),
      actionLabel: t('runtimeConfig.overview.attention.reviewAction'),
      onAction: closeAndRun(() => onOpenSetupTask(firstFailed.taskId)),
    });
  } else if (!hasFailedTextSetup && textNeedsSetup) {
    attentionItems.push({
      id: 'text-setup',
      tone: effectiveTextState === 'attention' ? 'warning' : 'setup',
      message: t(
        effectiveTextState === 'attention'
          ? 'runtimeConfig.overview.attention.textSetupAttention'
          : 'runtimeConfig.overview.attention.textSetupUnset',
      ),
      actionLabel: t('runtimeConfig.overview.attention.configureAction'),
      onAction: closeAndRun(onOpenTextSettings),
    });
  }

  if (localAppsUnavailable) {
    attentionItems.push({
      id: 'apps-unavailable',
      tone: 'warning',
      message: t('runtimeConfig.overview.attention.appsReadFailed'),
      actionLabel: t('runtimeConfig.overview.attention.retryAction'),
      onAction: onRetryApps,
    });
  }

  attentionItems.push(...deferredOfflineAttentionItems);

  return {
    attention: attentionItems,
    executions: activeExecutions,
    downloads: activeDownloads,
    onOpenActivity,
    onOpenDownloads,
  };
}
