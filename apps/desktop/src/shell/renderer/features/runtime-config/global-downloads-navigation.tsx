import { IconButton, ProgressIndicator, Tooltip } from '@nimiplatform/kit/ui';
import { isNimiRuntimeLocalEnvironmentDependencyJobActiveState } from '@nimiplatform/sdk/runtime';
import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  SHELL_CHROME_INTERACTIVE_RADIUS_CLASS,
  SHELL_CHROME_RAIL_ICON_SIZE,
  SHELL_CHROME_RAIL_ICON_STROKE_WIDTH,
  SHELL_CHROME_RAIL_ITEM_SIZE_CLASS,
  SHELL_CHROME_RAIL_SELECTED_BG_CLASS,
  SHELL_CHROME_TOOLTIP_CLASS,
} from '../../app-shell/layouts/shell-chrome-classes.js';
import { useAppsDownloads } from '../apps/apps-downloads-context.js';
import { hasPackageTransferProgress } from '../apps/apps-card-fields.js';
import { packageJobIsTerminal } from '../apps/apps-downloads-observer.js';
import { useGlobalDownloads } from './global-downloads-context.js';
import { isDownloadTerminal } from './runtime-config-model-center-utils.js';

/**
 * Keep the rail icon aligned with its neighbors. A fine progress line below
 * the arrow shows known totals; a quiet dot marks work with unknown progress.
 */
export function GlobalDownloadsNavigation({ onOpen, selected = false }: { readonly onOpen: () => void; readonly selected?: boolean }) {
  const { t } = useTranslation();
  const downloads = useGlobalDownloads();
  const apps = useAppsDownloads();
  const activeTransfers = downloads?.transfers.filter((item) => !isDownloadTerminal(item.state)) ?? [];
  const activeAppJobs = apps?.jobs.filter((job) => !packageJobIsTerminal(job)) ?? [];
  const known = activeTransfers.length + activeAppJobs.length > 0
    && !downloads?.environments.some((job) => isNimiRuntimeLocalEnvironmentDependencyJobActiveState(job.state))
    && activeTransfers.every((item) => typeof item.bytesTotal === 'number' && item.bytesTotal > 0)
    && activeAppJobs.every((job) => hasPackageTransferProgress(job) && Number(job.bytesTotal) > 0);
  const received = activeTransfers.reduce((total, item) => total + item.bytesReceived + item.bytesReused, 0)
    + activeAppJobs.reduce((total, job) => total + Number(job.bytesCompleted), 0);
  const total = activeTransfers.reduce((sum, item) => sum + (item.bytesTotal ?? 0), 0)
    + activeAppJobs.reduce((sum, job) => sum + Number(job.bytesTotal ?? 0), 0);
  const fraction = known && total > 0 ? Math.min(1, received / total) : null;
  const unavailable = Boolean(downloads?.errors.length) || apps?.status === 'unavailable';
  const label = unavailable ? `${t('runtimeConfig.downloads.title')} · ${t('runtimeConfig.downloads.readFailed')}` : t('runtimeConfig.downloads.title');
  const active = !unavailable && (downloads?.activeCount ?? 0) > 0;
  return (
    <Tooltip
      content={active && fraction !== null ? `${label} · ${Math.round(fraction * 100)}%` : label}
      placement="right"
      contentClassName={SHELL_CHROME_TOOLTIP_CLASS}
    >
      <div className={`relative flex ${SHELL_CHROME_RAIL_ITEM_SIZE_CLASS} items-center justify-center`}>
        <IconButton
          size="sm"
          data-testid="global-downloads-entry"
          aria-label={label}
          aria-current={selected ? 'page' : undefined}
          icon={<Download size={SHELL_CHROME_RAIL_ICON_SIZE} strokeWidth={SHELL_CHROME_RAIL_ICON_STROKE_WIDTH} />}
          onClick={onOpen}
          className={`${SHELL_CHROME_RAIL_ITEM_SIZE_CLASS} ${SHELL_CHROME_INTERACTIVE_RADIUS_CLASS} ${
            selected
              ? SHELL_CHROME_RAIL_SELECTED_BG_CLASS
              : 'hover:bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,transparent)]'
          } ${selected || active ? 'text-[var(--nimi-action-primary-bg)] hover:text-[var(--nimi-action-primary-bg)]' : ''}`}
        />
        {active ? (
          <div className="pointer-events-none absolute bottom-1 left-1/2 w-4 -translate-x-1/2">
            <ProgressIndicator
              value={fraction === null ? undefined : fraction * 100}
              aria-label={t('runtimeConfig.downloads.title')}
              className="[&>div]:h-0.5"
            />
            {fraction === null ? <span aria-hidden="true" className="mx-auto block size-1 rounded-full bg-[var(--nimi-action-primary-bg)]" /> : null}
          </div>
        ) : null}
        {active && downloads && downloads.activeCount > 1 ? (
          <span className="pointer-events-none absolute -right-1 -top-1 rounded-full bg-[var(--nimi-action-primary-bg)] px-1 text-[length:var(--nimi-type-caption-size)] leading-4 text-[var(--nimi-action-primary-text)]">
            {downloads.activeCount}
          </span>
        ) : null}
      </div>
    </Tooltip>
  );
}
