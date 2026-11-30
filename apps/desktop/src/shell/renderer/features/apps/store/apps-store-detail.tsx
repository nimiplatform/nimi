import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AppWindow, Download, ExternalLink, Play } from 'lucide-react';
import { StorefrontDetailView } from '@nimiplatform/kit/features/storefront';
import type { StorefrontDetail } from '@nimiplatform/kit/core/storefront';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import type { HomeDestination, HomeNavigation } from '../../../app-shell/providers/home-navigation.js';
import { invokeChecked } from '../../../bridge/runtime-bridge/invoke.js';
import {
  actionPlanForEntry,
  appsActionsLocked,
  canRequestCatalogInstall,
  canRequestCatalogUpdate,
  isLocalDevelopmentRunActive,
  type AppCardActionId,
  type AppsPendingAction,
} from '../apps-card-actions.js';
import { desktopAppsEntryKey, type DesktopAppsEntry } from '../apps-panel-projection.js';
import { AppsReadmeMarkdown } from '../apps-readme-markdown.js';

export type AppsStoreViewProps = {
  destination: HomeDestination;
  navigation: HomeNavigation;
  entries: readonly DesktopAppsEntry[];
  pending: readonly AppsPendingAction[];
  act: (key: string, action: AppCardActionId) => void;
  refresh: () => Promise<void>;
  actionFeedback?: ReactNode;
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
  onBack,
}: AppsStoreViewProps & { p: StorefrontDetail; language: string; onBack: () => void }) {
  const { t } = useTranslation(),
    key = desktopAppsEntryKey(p.app_id, 'verified');
  const verified = entries.find((e) => e.identity.entryKey === key);
  const alternatives = entries.filter(
    (e) => e.identity.appId === p.app_id && e.identity.sourceClass !== 'verified',
  );
  const [install, setInstall] = useState<'idle' | 'refreshing' | 'refreshed'>('idle'),
    [error, setError] = useState('');
  const locked = appsActionsLocked(pending, p.app_id);
  const running = verified ? isLocalDevelopmentRunActive(verified.run?.state ?? null) : false;
  const plan = verified ? actionPlanForEntry(verified) : null;
  const goLibrary = (entry: DesktopAppsEntry, appSection: 'overview' | 'access' | 'ai-models' = 'overview') =>
    void navigation.push({
      id: 'apps',
      appsView: 'library',
      appId: entry.identity.appId,
      appEntryKey: entry.identity.entryKey,
      appSection,
    });
  useEffect(() => {
    if (install !== 'refreshed') return;
    setInstall('idle');
    if (verified && canRequestCatalogInstall(verified)) act(key, 'install');
    else if (!verified?.committedRelease) setError(t('Apps.store.noTarget'));
  }, [install, verified, act, key, t]);
  async function requestInstall() {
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
    try {
      await invokeChecked('bundled_zhiyu_open', {}, (v) => {
        if (!(v as { opened?: boolean })?.opened) throw new Error('open');
      });
    } catch {
      setError(t('Apps.bundled.openFailed'));
    }
  }
  const platform = navigator.platform.toLowerCase();
  const targetId = platform.includes('mac')
    ? 'macos-aarch64'
    : platform.includes('win')
      ? 'windows-x86_64'
      : '';
  const target = p.pc_target_releases[targetId] ?? p.pc_target_releases['desktop-universal'];
  const size = target?.size ? ' · ' + (target.size / (1024 * 1024)).toFixed(1) + ' MiB' : '';
  const actions = (
    <>
      {p.distribution_modes.includes('bundled') && p.app_id === 'nimi.zhiyu' && (
        <button type="button" className="sf-action sf-primary" onClick={() => void openBundled()}>
          <Play size={16} />
          {t('Apps.store.openZhiyu')}
        </button>
      )}
      {verified?.committedRelease && plan?.primary?.id === 'launch' && (
        <button
          type="button"
          className="sf-action sf-primary"
          disabled={locked}
          onClick={() => act(key, 'launch')}
        >
          <Play size={16} />
          {t(running ? 'Apps.store.showWindow' : 'Apps.store.launch')}
        </button>
      )}
      {!verified?.committedRelease && target && (
        <button
          type="button"
          className="sf-action sf-primary"
          disabled={locked || install !== 'idle' || Boolean(verified?.catalogTarget?.policyBlocked)}
          onClick={() => void requestInstall()}
        >
          <Download size={16} />
          {t(install === 'idle' ? 'Apps.store.install' : 'Apps.store.checking')}
          {size}
        </button>
      )}
      {verified && canRequestCatalogUpdate(verified) && (
        <button
          type="button"
          className="sf-action sf-secondary"
          disabled={locked}
          onClick={() => act(key, 'update')}
        >
          {t('Apps.store.update')}
        </button>
      )}
      {p.web && (
        <button
          type="button"
          className={'sf-action ' + (target ? 'sf-secondary' : 'sf-primary')}
          onClick={() => void openExternalUrl(p.web!.url).catch(() => setError(t('Apps.store.openFailed')))}
        >
          {t('Apps.store.web')}
          <ExternalLink size={15} />
        </button>
      )}
    </>
  );
  return (
    <StorefrontDetailView
      product={p}
      language={language}
      onBack={onBack}
      actions={actions}
      section={destination.appSection === 'specs' ? 'specs' : 'overview'}
      onSection={(s) => void navigation.replace({ ...destination, appSection: s })}
      requirements={
        <>
          {target && <span>{t('Apps.store.desktopVersion', { version: target.version })}</span>}
          {p.web && <span>{t('Apps.store.webPrerequisites', { version: p.web.version })}</span>}
          {error && <p role="alert">{error}</p>}
          {actionFeedback}
          {alternatives.map((entry) => (
            <button
              type="button"
              key={entry.identity.entryKey}
              className="sf-back"
              onClick={() => goLibrary(entry)}
            >
              <AppWindow size={15} />
              {t(
                entry.identity.sourceClass === 'user_imported'
                  ? 'Apps.store.privateVersion'
                  : 'Apps.store.developmentVersion',
              )}
            </button>
          ))}
        </>
      }
      extraControls={
        verified?.committedRelease && (
          <>
            <button type="button" onClick={() => goLibrary(verified, 'ai-models')}>
              {t('Apps.store.models')}
            </button>
            <button type="button" onClick={() => goLibrary(verified, 'access')}>
              {t('Apps.store.access')}
            </button>
          </>
        )
      }
      renderIntroduction={(content) => <AppsReadmeMarkdown content={content} />}
    />
  );
}
