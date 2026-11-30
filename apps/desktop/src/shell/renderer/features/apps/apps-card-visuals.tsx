import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { BadgeCheck, Code2, PackageOpen } from 'lucide-react';
import { Button, StatusBadge, Tooltip, type StatusBadgeShape } from '@nimiplatform/kit/ui';
import { useDockIconFrame } from '@nimiplatform/kit/ui/icon-frame';
import { AppPackageJobPhase } from '@nimiplatform/sdk/runtime/wire-types';
import { formatBytes } from '../../components/download-format.js';
import { useAppsDownloads } from './apps-downloads-context.js';
import { packageJobKey } from './apps-downloads-observer.js';
import {
  APP_RUN_BADGE_TONE,
  appPackageFailureReason,
  appPackagePhaseLocaleKey,
  appPackageProgressText,
  appArtworkFor,
  appRunVisualState,
  deriveIconGlyph,
  type AppRunVisualState,
  type AppSourceId,
} from './apps-card-fields.js';
import type { DesktopAppsEntry } from './apps-panel-projection.js';
import { hasAvailableCatalogUpdate } from './apps-card-actions.js';

const ICON_SIZE_CLASS = Object.freeze({
  xs: 'h-6 w-6 rounded-md text-xs',
  sm: 'h-8 w-8 rounded-lg text-sm',
  md: 'h-10 w-10 rounded-xl text-base',
  dock: 'h-11 w-11 rounded-xl text-base',
  lg: 'h-16 w-16 rounded-2xl text-2xl',
  detail: 'h-14 w-14 rounded-2xl text-xl',
  xl: 'h-12 w-12 rounded-xl text-lg',
} as const);

export type AppArtworkIconSize = keyof typeof ICON_SIZE_CLASS;

const desktopIconUrl = new URL('../../assets/logo.png', import.meta.url).href;

export function AppArtworkIcon({
  appId,
  displayName,
  iconUrl = null,
  size = 'md',
  imageBackground = 'transparent',
  className = '',
}: {
  readonly appId: string;
  readonly displayName: string;
  readonly iconUrl?: string | null;
  readonly size?: AppArtworkIconSize;
  readonly imageBackground?: string;
  readonly className?: string;
}): ReactElement {
  const artwork = appArtworkFor(appId);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // Desktop is a built-in consumer, so it has no catalog artwork entry.
  const resolvedIconUrl = appId === 'nimi.desktop' ? desktopIconUrl : iconUrl;
  const visibleUrl = resolvedIconUrl && resolvedIconUrl !== failedUrl ? resolvedIconUrl : null;
  const { frame, imgRef, onLoad } = useDockIconFrame(visibleUrl);
  const transform = frame?.hasOwnBackground
    ? `scale(${frame.scale}) translate(${frame.offsetXPercent}%, ${frame.offsetYPercent}%)`
    : undefined;
  const needsBackplate = Boolean(visibleUrl && frame && !frame.hasOwnBackground);
  return (
    <span
      aria-hidden="true"
      data-icon-backplate={needsBackplate ? 'true' : undefined}
      className={`relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden font-semibold text-[var(--nimi-action-primary-text)] ${ICON_SIZE_CLASS[size]} ${className}`}
      style={{
        background: visibleUrl
          ? (needsBackplate && imageBackground === 'transparent' ? 'var(--nimi-surface-card)' : imageBackground)
          : artwork.iconBackground,
        fontFamily: 'var(--nimi-font-display)',
      }}
    >
      {visibleUrl ? (
        <img
          ref={imgRef}
          src={visibleUrl}
          alt=""
          crossOrigin={visibleUrl.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
          className={`absolute inset-0 h-full w-full object-contain${needsBackplate ? ' p-[6%]' : ''}`}
          style={transform ? { transform } : undefined}
          onLoad={onLoad}
          onError={() => setFailedUrl(visibleUrl)}
        />
      ) : deriveIconGlyph(displayName)}
    </span>
  );
}

export function appRunStatusLabel(
  t: (key: string) => string,
  visual: AppRunVisualState,
): string {
  return t(`Apps.runState.${visual}`);
}

/**
 * Settled run status for a detail header. A launch or stop in progress is
 * shown on the header's action button instead, so callers omit the badge
 * while a transition is underway.
 */
export function AppRunStatusBadge({
  entry,
  shape = 'soft',
}: {
  readonly entry: DesktopAppsEntry;
  readonly shape?: StatusBadgeShape;
}): ReactElement {
  const { t } = useTranslation();
  const visual = appRunVisualState(entry.run?.state ?? null);
  const failureMessage = visual === 'failed' ? entry.run?.message : undefined;
  const badge = (
    <StatusBadge
      tone={APP_RUN_BADGE_TONE[visual]}
      shape={shape}
      data-run-visual={visual}
    >
      {appRunStatusLabel(t, visual)}
    </StatusBadge>
  );
  return failureMessage ? (
    <Tooltip content={failureMessage} placement="top" contentClassName="max-w-xs text-left">
      {badge}
    </Tooltip>
  ) : badge;
}

export function AppPackageStatusLine({
  entry,
  showInstalledVersion = true,
  presentation = 'default',
  className = '',
}: {
  readonly entry: DesktopAppsEntry;
  readonly showInstalledVersion?: boolean;
  readonly presentation?: 'default' | 'update';
  readonly className?: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const downloads = useAppsDownloads();
  if (entry.localDevelopment) return null;
  const job = entry.packageJob;
  if (!entry.committedRelease && !job) return null;
  const progress = job && [AppPackageJobPhase.DOWNLOADING, AppPackageJobPhase.PAUSED].includes(job.phase)
    ? `${formatBytes(Number(job.bytesCompleted))}${job.bytesTotal ? ` / ${formatBytes(Number(job.bytesTotal))}` : ''}`
    : job ? appPackageProgressText(job) : null;
  const failureReason = job ? appPackageFailureReason(job) : null;
  // App Store update rows already name the new version under the title (see
  // AppListRow); this line keeps only in-flight job and failure state for them.
  const versionLabel = showInstalledVersion && presentation !== 'update' && entry.committedRelease
    ? t('Apps.version.installed', { version: entry.committedRelease.version })
    : null;
  const updateAvailable = presentation !== 'update' && hasAvailableCatalogUpdate(entry);
  const phaseLocaleKey = job ? appPackagePhaseLocaleKey(job) : null;
  const phaseLabel = job
    ? phaseLocaleKey ? t(`Apps.phase.${phaseLocaleKey}`) : String(job.phase)
    : null;
  const missing = entry.committedRelease?.programFilesMissing;
  if (!missing && !versionLabel && !updateAvailable && !phaseLabel && !failureReason) return null;
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[color:var(--nimi-text-secondary)] ${className}`}>
      {missing ? <span>{t('Apps.programFilesMissing')}</span> : null}
      {versionLabel ? <span data-testid={`apps-entry-${entry.identity.entryKey}-installed-version`}>{versionLabel}</span> : null}
      {updateAvailable ? <span className="text-[var(--nimi-status-info)]" data-testid={`apps-entry-${entry.identity.entryKey}-available-version`}>{t('Apps.update.available', { version: entry.catalogTarget?.version })}</span> : null}
      {phaseLabel ? (
        <span data-testid={`apps-entry-${entry.identity.entryKey}-package-job`} data-package-job-phase={job?.phase}>
          {phaseLabel}{progress ? ` · ${progress}` : ''}
        </span>
      ) : null}
      {failureReason ? (
        <span className="text-[var(--nimi-status-danger)]" data-package-job-failure={failureReason}>
          {failureReason}
        </span>
      ) : null}
      {job && downloads ? <Button className="relative z-10" size="sm" tone="ghost" onClick={(event) => { event.stopPropagation(); downloads.openDownloads(packageJobKey(job)); }}>{t('Apps.downloads.viewTask')}</Button> : null}
    </div>
  );
}

const SOURCE_BADGE_META = Object.freeze({
  local_development: {
    icon: Code2,
    labelKey: 'Apps.sourceBadge.localDevelopment',
    pillClassName: 'border-[color:var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-surface-active)_60%,transparent)] text-[color:var(--nimi-text-secondary)]',
    quietClassName: 'text-[color:var(--nimi-text-muted)]',
  },
  user_imported: {
    icon: PackageOpen,
    labelKey: 'Apps.sourceBadge.userImported',
    pillClassName: 'border-[color:var(--nimi-status-info-soft-border)] bg-[var(--nimi-status-info-soft-bg)] text-[var(--nimi-status-info-soft-text)]',
    quietClassName: 'text-[var(--nimi-status-info-soft-text)]',
  },
  verified: {
    icon: BadgeCheck,
    labelKey: 'Apps.sourceBadge.verified',
    pillClassName: 'border-[color:var(--nimi-status-success-soft-border)] bg-[var(--nimi-status-success-soft-bg)] text-[var(--nimi-status-success-soft-text)]',
    quietClassName: 'text-[var(--nimi-status-success-soft-text)]',
  },
} as const);

export function AppSourceBadge({
  source,
  variant = 'pill',
  className = '',
  description,
}: {
  readonly source: AppSourceId;
  readonly variant?: 'pill' | 'quiet';
  readonly className?: string;
  readonly description?: string;
}): ReactElement {
  const { t } = useTranslation();
  const meta = SOURCE_BADGE_META[source];
  const Icon = meta.icon;
  if (source === 'verified') {
    const badge = (
      <span
        data-source-badge={source}
        role="img"
        aria-label={t(meta.labelKey)}
        className={`inline-flex shrink-0 self-start text-[var(--nimi-status-success-soft-text)] ${className}`}
      >
        <Icon className="h-3 w-3" aria-hidden="true" />
      </span>
    );
    return description ? (
      <Tooltip content={description} contentClassName="max-w-xs text-left">
        {badge}
      </Tooltip>
    ) : badge;
  }
  // Source is static provenance, not a live status: the quiet variant keeps
  // the same icon and copy as inline metadata so status pills stand out.
  const variantClassName = variant === 'quiet'
    ? meta.quietClassName
    : `border px-1.5 py-0.5 ${meta.pillClassName}`;
  return (
    <span
      data-source-badge={source}
      data-source-badge-variant={variant}
      className={`inline-flex shrink-0 items-center gap-1 rounded-md text-[11px] font-medium leading-4 ${variantClassName} ${className}`}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {t(meta.labelKey)}
    </span>
  );
}
