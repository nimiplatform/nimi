import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Download,
  ExternalLink,
  LoaderCircle,
  Play,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import { StorefrontDetailView } from '@nimiplatform/storefront-ui';
import type { StorefrontDetail } from '@nimiplatform/storefront-ui/core';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import type { HomeDestination, HomeNavigation } from '../../../app-shell/providers/home-navigation.js';
import { invokeChecked } from '../../../bridge/runtime-bridge/invoke.js';
import {
  canRequestCatalogInstall,
  type AppCardActionId,
  type AppsPendingAction,
} from '../apps-card-actions.js';
import { AppSourcesBanner } from '../apps-detail-view.js';
import { buildAppsCatalogReturnDestination } from '../apps-catalog-navigation.js';
import { type DesktopAppsEntry } from '../apps-panel-projection.js';
import { AppsReadmeMarkdown } from '../apps-readme-markdown.js';
import { resolveUnifiedAppStatus } from '../apps-unified-model.js';

export type AppsStoreViewProps = {
  readonly destination: HomeDestination;
  readonly navigation: HomeNavigation;
  readonly entries: readonly DesktopAppsEntry[];
  readonly pending: readonly AppsPendingAction[];
  readonly act: (key: string, action: AppCardActionId) => void;
  readonly refresh: () => Promise<void>;
  readonly actionFeedback?: ReactNode;
  readonly hostTarget?: string | null;
  readonly onOpenExternal?: (url: string) => Promise<void>;
  readonly onOpenBundledZhiyu?: () => Promise<void>;
};

export function StoreDetail({
  p,
  language,
  destination,
  navigation,
  entries,
  pending,
  act,
  refresh,
  actionFeedback,
  hostTarget,
  onOpenExternal,
  onOpenBundledZhiyu,
  onBack,
}: AppsStoreViewProps & { readonly p: StorefrontDetail; readonly language: string; readonly onBack: () => void }) {
  const { t } = useTranslation();
  const status = resolveUnifiedAppStatus({
    appId: p.app_id,
    product: p,
    allEntries: entries,
    pending,
    language,
    hostTarget,
  });
  const verified = status.verifiedEntry;
  const key = status.verifiedEntryKey;
  const alternatives = entries.filter(
    (entry) => entry.identity.appId === p.app_id && entry.identity.sourceClass !== 'verified',
  );
  const [install, setInstall] = useState<'idle' | 'refreshing' | 'refreshed'>('idle');
  const [error, setError] = useState('');

  const goLocalDetail = (entry: DesktopAppsEntry, appSection: 'overview' | 'access' | 'ai-models' = 'overview') =>
    void navigation.push({
      ...buildAppsCatalogReturnDestination(destination),
      appId: entry.identity.appId,
      appEntryKey: entry.identity.entryKey,
      appSection,
    });

  useEffect(() => {
    if (install !== 'refreshed') return;
    setInstall('idle');
    if (status.activePackageJob || verified?.committedRelease) return;
    if (verified && canRequestCatalogInstall(verified)) act(key, 'install');
    else setError(t('Apps.store.noTarget'));
  }, [install, status.activePackageJob, verified, act, key, t]);

  async function requestInstall() {
    if (status.activePackageJob || verified?.committedRelease) return;
    setError('');
    if (verified && canRequestCatalogInstall(verified)) {
      act(key, 'install');
      return;
    }
    setInstall('refreshing');
    try {
      await refresh();
      setInstall('refreshed');
    } catch {
      setInstall('idle');
      setError(t('Apps.store.noTarget'));
    }
  }

  async function openBundled() {
    setError('');
    try {
      if (onOpenBundledZhiyu) {
        await onOpenBundledZhiyu();
        return;
      }
      await invokeChecked('bundled_zhiyu_open', {}, (value) => {
        if (!(value as { opened?: boolean })?.opened) throw new Error('open');
      });
    } catch {
      setError(t('Apps.bundled.openFailed'));
    }
  }

  const handleOpenExternal = (url: string): void => {
    setError('');
    const opener = onOpenExternal ?? openExternalUrl;
    void opener(url).catch(() => setError(t('Apps.store.openFailed')));
  };

  const sizeSuffix = status.desktopTarget?.sizeLabel ? ` · ${status.desktopTarget.sizeLabel}` : '';
  const hasDesktopPrimary = Boolean(
    status.isBundledZhiyu
    || status.runTransition
    || status.needsRepair
    || (verified?.committedRelease && status.actionPlan?.primary?.id === 'launch')
    || status.activePackageJob,
  );
  const webIsPrimary = status.webOpenable && !hasDesktopPrimary;
  const installIsPrimary = !hasDesktopPrimary && !webIsPrimary;
  const showStop = Boolean(
    verified?.committedRelease
    && (
      status.actionPlan?.primary?.id === 'stop'
      || status.actionPlan?.secondary.some((action) => action.id === 'stop')
      || status.runTransition === 'starting'
    ),
  );
  const activePhaseText = status.activePackageJob
    ? [
        status.packageJobPhaseKey ? t(`Apps.phase.${status.packageJobPhaseKey}`) : t('Apps.unified.downloading'),
        status.packageJobProgress,
      ].filter(Boolean).join(' · ')
    : null;

  const actions = (
    <>
      {status.isBundledZhiyu && (
        <button
          type="button"
          data-testid="apps-store-detail-open-zhiyu"
          className="sf-action sf-primary"
          onClick={() => void openBundled()}
        >
          <Play size={16} aria-hidden="true" />
          {t('Apps.store.openZhiyu')}
        </button>
      )}
      {status.runTransition && (
        <button
          type="button"
          data-testid={`apps-store-detail-${status.runTransition}`}
          className={'sf-action ' + (status.runTransition === 'starting' ? 'sf-primary' : 'sf-secondary')}
          disabled
        >
          <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {t(`Apps.runState.${status.runTransition}`)}
        </button>
      )}
      {!status.runTransition && status.needsRepair && (
        <button
          type="button"
          data-testid="apps-store-detail-repair"
          className="sf-action sf-primary"
          disabled={status.locked}
          onClick={() => act(key, 'repair')}
        >
          <Wrench size={16} aria-hidden="true" />
          {t('Apps.unified.repair')}
        </button>
      )}
      {!status.runTransition && !status.needsRepair && verified?.committedRelease && status.actionPlan?.primary?.id === 'launch' && (
        <button
          type="button"
          data-testid="apps-store-detail-launch"
          className="sf-action sf-primary"
          disabled={status.locked}
          onClick={() => act(key, 'launch')}
        >
          <Play size={16} aria-hidden="true" />
          {t(status.isRunning ? 'Apps.store.showWindow' : 'Apps.store.launch')}
        </button>
      )}
      {showStop && (
        <button
          type="button"
          data-testid="apps-store-detail-stop"
          className="sf-action sf-secondary"
          disabled={status.stopDisabled}
          onClick={() => act(key, 'stop')}
        >
          <Square size={14} aria-hidden="true" />
          {t('Apps.action.stop')}
        </button>
      )}
      {status.activePackageJob && (
        <>
          <button
            type="button"
            data-testid="apps-store-detail-downloading"
            className="sf-action sf-secondary"
            disabled
          >
            <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {activePhaseText}
          </button>
          {status.activePackageJob.cancelable && (
            <button
              type="button"
              data-testid="apps-store-detail-cancel-job"
              className="sf-action sf-secondary"
              disabled={status.locked}
              onClick={() => act(key, 'cancel-job')}
            >
              <X size={15} aria-hidden="true" />
              {t('Apps.unified.cancelJob')}
            </button>
          )}
        </>
      )}
      {status.webOpenable && status.webUrl && (
        <button
          type="button"
          data-testid="apps-store-detail-open-web"
          className={'sf-action ' + (webIsPrimary ? 'sf-primary' : 'sf-secondary')}
          onClick={() => handleOpenExternal(status.webUrl!)}
        >
          {t('Apps.store.web')}
          <ExternalLink size={15} aria-hidden="true" />
        </button>
      )}
      {!verified?.committedRelease && !status.isBundledZhiyu && !status.activePackageJob && status.desktopTarget && (
        <button
          type="button"
          data-testid="apps-store-detail-install"
          className={'sf-action ' + (installIsPrimary ? 'sf-primary' : 'sf-secondary')}
          disabled={status.locked || install !== 'idle' || Boolean(verified?.catalogTarget?.policyBlocked)}
          onClick={() => void requestInstall()}
        >
          <Download size={16} aria-hidden="true" />
          {install === 'idle'
            ? (status.webOpenable ? t('Apps.unified.installDesktop') : t('Apps.store.install'))
            : t('Apps.store.checking')}
          {sizeSuffix}
        </button>
      )}
      {status.hasUpdate && (
        <button
          type="button"
          data-testid="apps-store-detail-update"
          className="sf-action sf-secondary"
          disabled={status.locked}
          onClick={() => act(key, 'update')}
        >
          {t('Apps.store.update')}
        </button>
      )}
    </>
  );

  const desktopVersion = verified?.committedRelease?.version ?? status.desktopTarget?.version ?? null;
  const requirements = (
    <>
      {status.stateKind === 'web-ready-desktop-uninstalled' && (
        <span data-testid="apps-detail-web-ready-desktop-uninstalled" className="sf-carrier-pill" data-tone="web">
          {t('Apps.unified.webReadyDesktopUninstalled')}
        </span>
      )}
      {desktopVersion && <span>{t('Apps.store.desktopVersion', { version: desktopVersion })}</span>}
      {status.desktopUnsupported && (
        <span data-testid="apps-detail-unsupported-os" role="status">
          {t(status.webOpenable ? 'Apps.unified.unsupportedOsWebAvailable' : 'Apps.unified.unsupportedOs')}
        </span>
      )}
      {status.webOpenable && status.webVersion && (
        <span data-testid="apps-detail-web-prerequisite">
          {status.webRequiresAiPc
            ? t('Apps.store.webPrerequisites', { version: status.webVersion })
            : t('Apps.unified.webVersionOnly', { version: status.webVersion })}
        </span>
      )}
      {verified?.catalogTarget?.policyBlocked && (
        <p role="alert" data-testid="apps-store-detail-policy-blocked">
          {t('Apps.catalog.policyBlocked', {
            reason: verified.catalogTarget.policyReason ?? t('Apps.catalog.policyBlockedFallback'),
          })}
        </p>
      )}
      {error && <p role="alert" data-testid="apps-store-detail-error">{error}</p>}
      {actionFeedback}
      {alternatives.length > 0 && (
        <div className="w-full basis-full pt-2">
          <AppSourcesBanner
            entries={alternatives}
            onOpenEntry={(entryKey) => {
              const chosen = alternatives.find((item) => item.identity.entryKey === entryKey);
              if (chosen) goLocalDetail(chosen);
            }}
            onRemoveSource={(entryKey) => act(entryKey, 'remove')}
            actionsDisabled={status.locked}
          />
        </div>
      )}
    </>
  );

  return (
    <StorefrontDetailView
      product={p}
      language={language}
      onBack={onBack}
      onOpenExternal={handleOpenExternal}
      collapsibleGallery={Boolean(verified?.committedRelease)}
      actions={actions}
      section={destination.appSection === 'specs' ? 'specs' : 'overview'}
      onSection={(s) => void navigation.replace({ ...destination, appSection: s })}
      requirements={requirements}
      extraControls={
        verified?.committedRelease && (
          <>
            {status.requiresAiModels && (
              <button
                type="button"
                data-testid="apps-store-detail-ai-models"
                onClick={() => goLocalDetail(verified, 'ai-models')}
              >
                {t('Apps.store.models')}
              </button>
            )}
            <button
              type="button"
              data-testid="apps-store-detail-access"
              onClick={() => goLocalDetail(verified, 'access')}
            >
              {t('Apps.store.access')}
            </button>
            <button
              type="button"
              data-testid="apps-store-detail-manage-local"
              onClick={() => goLocalDetail(verified, 'overview')}
            >
              {t('Apps.unified.manageLocal')}
            </button>
          </>
        )
      }
      renderIntroduction={(content) => <AppsReadmeMarkdown content={content} />}
    />
  );
}
