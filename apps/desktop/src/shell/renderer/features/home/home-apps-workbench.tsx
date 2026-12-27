import { InlineAlert } from '@nimiplatform/kit/ui';
import { HomeApplicationDock } from '@nimiplatform/home-shell-ui';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { toDesktopUserFacingError } from '../../ui/feedback/user-facing-error.js';
import { actionPlanForEntry } from '../apps/apps-card-actions.js';
import { appArtworkFor, deriveIconGlyph } from '../apps/apps-card-fields.js';
import { createDesktopAppsLiveBridge } from '../apps/apps-live-bridge.js';
import { installedLaunchFailureMessage } from '../apps/apps-panel-controller.js';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';
import { focusRunningDesktopApp } from './home-active-work-card.js';
import { useDockIconFrame } from '@nimiplatform/kit/ui/icon-frame';
import {
  buildHomeRecentAppsDock,
  HOME_RECENT_APPS_LIMIT,
  readHomeRecentAppTimestamps,
  recordHomeRecentAppOpen,
} from './home-recent-apps-model.js';

const desktopIconUrl = new URL('../../assets/logo.png', import.meta.url).href;

function HomeDockArtwork({
  appId,
  displayName,
  iconUrl,
}: {
  readonly appId: string;
  readonly displayName: string;
  readonly iconUrl: string | null;
}) {
  const artwork = appArtworkFor(appId);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const resolvedIconUrl = appId === 'nimi.desktop' ? desktopIconUrl : iconUrl;
  const visibleUrl = resolvedIconUrl && resolvedIconUrl !== failedUrl ? resolvedIconUrl : null;
  const { frame, imgRef, onLoad } = useDockIconFrame(visibleUrl);

  if (!visibleUrl) {
    return (
      <span
        aria-hidden="true"
        data-icon-surface="own-background"
        className="relative inline-flex h-full w-full shrink-0 select-none items-center justify-center overflow-hidden rounded-[8px] text-xs font-semibold text-[var(--nimi-action-primary-text)]"
        style={{
          background: artwork.iconBackground,
          fontFamily: 'var(--nimi-font-display)',
        }}
      >
        {deriveIconGlyph(displayName)}
      </span>
    );
  }

  const needsWhiteBackplate = frame !== null && !frame.hasOwnBackground;
  const cropTransform = frame?.hasOwnBackground && (frame.scale !== 1 || frame.offsetXPercent !== 0 || frame.offsetYPercent !== 0)
    ? `scale(${frame.scale}) translate(${frame.offsetXPercent}%, ${frame.offsetYPercent}%)`
    : undefined;

  return (
    <span
      aria-hidden="true"
      data-icon-surface={needsWhiteBackplate ? 'white-backplate' : 'own-background'}
      className={`relative inline-flex h-full w-full shrink-0 select-none items-center justify-center overflow-hidden rounded-[8px] shadow-[var(--nimi-elevation-base)] ring-1 ring-inset ring-[var(--nimi-border-subtle)] ${
        needsWhiteBackplate ? 'bg-[var(--nimi-surface-card)] p-[2.5px]' : ''
      }`}
    >
      <img
        ref={imgRef}
        src={visibleUrl}
        alt=""
        onLoad={onLoad}
        onError={() => setFailedUrl(visibleUrl)}
        style={cropTransform ? { transform: cropTransform } : undefined}
        className="h-full w-full object-contain"
      />
    </span>
  );
}

export type HomeAppsWorkbenchProps = {
  focusGeneration: string | null;
  accountKey?: string | null;
  entries: readonly DesktopAppsEntry[];
  iconUrls: ReadonlyMap<string, string | null>;
  loading: boolean;
  unavailable: boolean;
  onOpenAllApps: () => void;
  onOpenApp: (appId: string, entryKey: string) => void;
  onLaunchApp?: (entry: DesktopAppsEntry) => Promise<void>;
  onAppsMutated?: () => void;
};

async function launchDesktopApp(
  entry: DesktopAppsEntry,
  t: ReturnType<typeof useTranslation>['t'],
): Promise<void> {
  const liveBridge = createDesktopAppsLiveBridge();
  if (entry.localDevelopment) {
    await liveBridge.startRegistration(entry.localDevelopment.selector);
    return;
  }
  if (entry.committedRelease && liveBridge.launchInstalled) {
    const run = await liveBridge.launchInstalled(entry.committedRelease.launchSelector.slice());
    if (run.state === 'crashed' || run.state === 'stopped') {
      throw new Error(installedLaunchFailureMessage(run, t));
    }
    return;
  }
  throw new Error(t('Apps.actionFailed'));
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-pkgrel-009
// @nimi-authority: rule.nimi.desktop.shell-ui.r029
// @nimi-authority: rule.nimi.desktop.shell-ui.r052
export function HomeAppsWorkbench({
  focusGeneration,
  accountKey = null,
  entries,
  iconUrls,
  loading,
  unavailable,
  onOpenAllApps,
  onOpenApp,
  onLaunchApp,
  onAppsMutated,
}: HomeAppsWorkbenchProps) {
  const { t } = useTranslation();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [timestamps, setTimestamps] = useState<Readonly<Record<string, number>>>(() =>
    readHomeRecentAppTimestamps(accountKey),
  );

  const dock = useMemo(
    () =>
      buildHomeRecentAppsDock({
        entries,
        timestamps,
        limit: HOME_RECENT_APPS_LIMIT,
      }),
    [entries, timestamps],
  );

  const markOpened = (appKey: string) => {
    setTimestamps(recordHomeRecentAppOpen(accountKey, appKey));
  };

  const handleOpenAppDetail = (appId: string, entryKey: string) => {
    markOpened(appId);
    onOpenApp(appId, entryKey);
  };

  const handleActivateApp = (entry: DesktopAppsEntry, running: boolean, starting: boolean) => {
    const entryKey = entry.identity.entryKey;
    const appId = entry.identity.appId;
    if (busyKey === entryKey) return;

    if (running) {
      setBusyKey(entryKey);
      void focusRunningDesktopApp(entry, focusGeneration)
        .then(() => {
          markOpened(appId);
          onAppsMutated?.();
        })
        .catch(() => emitFeedbackToast({ kind: 'error', message: t('runtimeConfig.overview.activeWork.focusFailed') }))
        .finally(() => setBusyKey(null));
      return;
    }

    if (starting) {
      handleOpenAppDetail(appId, entryKey);
      return;
    }

    const plan = actionPlanForEntry(entry);
    if (plan.primary?.id !== 'launch') {
      handleOpenAppDetail(appId, entryKey);
      return;
    }

    setBusyKey(entryKey);
    const launch = onLaunchApp ? () => onLaunchApp(entry) : () => launchDesktopApp(entry, t);
    void launch()
      .then(() => {
        markOpened(appId);
        onAppsMutated?.();
      })
      .catch((error: unknown) => {
        const described = toDesktopUserFacingError(error, t('Apps.actionFailed'), t, { allowLocalizedErrorMessage: true });
        emitFeedbackToast({ kind: 'error', message: described.message });
      })
      .finally(() => setBusyKey(null));
  };

  const overflow = dock.overflowCount;
  return (
    <HomeApplicationDock
      title={t('runtimeConfig.overview.appsWorkbench.dockTitle')}
      allLabel={overflow ? t('runtimeConfig.overview.appsWorkbench.overflowAppsAria', { count: overflow }) : t('runtimeConfig.overview.allApps')}
      manageLabel={t('runtimeConfig.overview.appsWorkbench.manageAction')}
      loading={loading ? t('Common.loading') : undefined}
      feedback={unavailable && <InlineAlert tone="warning">{t('runtimeConfig.overview.appsUnavailable')}</InlineAlert>}
      onOpenAll={onOpenAllApps}
      overflow={loading ? 0 : overflow}
      items={dock.items.map(({ group, hasUpdate, disambiguator }) => {
        const entry = group.entries.find((candidate) => candidate.run?.state === 'running') ?? group.primary;
        const multiple = group.entries.length > 1;
        const source = entry.localDevelopment ? t('Apps.sourceBadge.devTag')
          : entry.identity.sourceClass === 'user_imported' ? t('Apps.sourceBadge.userImported')
          : t('Apps.sourceBadge.verified');
        const suffix = multiple ? source : disambiguator;
        const name = suffix ? `${entry.identity.displayName} · ${suffix}` : group.displayName;
        const icon = multiple ? entry.iconUrl : group.iconUrl ?? iconUrls.get(group.appId) ?? null;
        const status = group.running
          ? `${t('runtimeConfig.overview.activeWork.appRunning')} · ${t('runtimeConfig.overview.activeWork.focusWindow')}`
          : group.starting ? t('runtimeConfig.overview.activeWork.appStarting')
          : hasUpdate ? t('runtimeConfig.overview.updateTag') : null;
        return {
          id: group.appId,
          name: multiple ? name : group.displayName,
          label: status ? `${name} · ${status}` : name,
          artwork: <HomeDockArtwork appId={group.appId} displayName={name} iconUrl={icon} />,
          active: group.active,
          update: hasUpdate,
          busy: busyKey === entry.identity.entryKey,
          badge: entry.localDevelopment && !entry.committedRelease ? t('Apps.sourceBadge.devTag') : undefined,
          action: { onActivate: () => handleActivateApp(entry, group.running, group.starting) },
          manage: () => handleOpenAppDetail(group.appId, entry.identity.entryKey),
        };
      })}
    />
  );
}
