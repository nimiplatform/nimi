import { SettingsSectionTitle as SectionTitle, Surface, cn } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';

import {
  TOKEN_PANEL_CARD,
  TOKEN_TEXT_MUTED,
  TOKEN_TEXT_PRIMARY,
  TONE_STYLES,
  type RuntimeTone,
} from './runtime-config-runtime-page-ui';
import { useSystemResources } from './runtime-config-system-resources';
import {
  CpuIcon,
  HardDriveIcon,
  MemoryStickIcon,
  ThermometerIcon,
} from './runtime-config-diagnostics-icons';
import { GaugeRing } from './runtime-config-diagnostics-motion';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function ResourceStateMessage(props: {
  tone: RuntimeTone;
  title: string;
  body: string;
}) {
  return (
    <div className={cn('rounded-xl border px-3 py-2 text-xs', TONE_STYLES[props.tone].surface)}>
      <p className={cn('font-semibold', TOKEN_TEXT_PRIMARY)}>{props.title}</p>
      <p className={cn('mt-1', TONE_STYLES[props.tone].subtleText)}>{props.body}</p>
    </div>
  );
}

function ResourceLoadingSkeleton() {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      {Array.from({ length: 3 }).map((_, index) => (
        <div key={`resource-skeleton-${index}`} className="flex flex-col items-center gap-2">
          <div className="h-24 w-24 animate-pulse motion-reduce:animate-none rounded-full bg-[var(--nimi-surface-card)]" />
          <div className="h-3 w-14 animate-pulse motion-reduce:animate-none rounded bg-[var(--nimi-surface-card)]" />
        </div>
      ))}
    </div>
  );
}

/** Device resources (CPU / memory / disk / temperature) polled by the shell. */
export function SystemResourcesSection() {
  const i18n = useDesktopI18nResource();
  const { t } = useTranslation();
  const sysResources = useSystemResources();
  const resourceSnapshot = sysResources.snapshot;
  const memoryPercent = resourceSnapshot && resourceSnapshot.memoryTotalBytes > 0
    ? (resourceSnapshot.memoryUsedBytes / resourceSnapshot.memoryTotalBytes) * 100
    : 0;
  const diskPercent = resourceSnapshot && resourceSnapshot.diskUsedBytes !== null && resourceSnapshot.diskTotalBytes !== null && resourceSnapshot.diskTotalBytes > 0
    ? (resourceSnapshot.diskUsedBytes / resourceSnapshot.diskTotalBytes) * 100
    : null;

  return (
    <section>
      <SectionTitle>
        {t('runtimeConfig.overview.systemResources', { defaultValue: 'System Resources' })}
      </SectionTitle>
      <div className="mt-2">
        <Surface tone="panel" padding="none" className={cn(TOKEN_PANEL_CARD, 'flex flex-col p-4')}>
          {typeof resourceSnapshot?.temperatureCelsius === 'number' ? (
            <div className="mb-4 flex justify-end">
              <span className="flex items-center gap-1.5 rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-2 py-0.5 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]">
                <ThermometerIcon />
                {t('runtimeConfig.overview.temperatureValue', { value: resourceSnapshot.temperatureCelsius.toFixed(0), defaultValue: '{{value}} C' })}
              </span>
            </div>
          ) : null}
          {sysResources.status === 'idle' || sysResources.status === 'loading' ? (
            <ResourceLoadingSkeleton />
          ) : resourceSnapshot ? (
            <div className="flex flex-1 flex-col">
              {sysResources.status === 'stale' ? (
                <div className="mb-3">
                  <ResourceStateMessage
                    tone="warning"
                    title={t('runtimeConfig.overview.systemResourcesStale', { defaultValue: 'Showing last successful snapshot' })}
                    body={sysResources.errorMessage || t('runtimeConfig.overview.systemResourcesStaleDescription', { defaultValue: 'A refresh failed, so these values may be outdated.' })}
                  />
                </div>
              ) : null}
              <div className="flex flex-wrap items-start justify-between gap-4">
                <GaugeRing
                  percent={resourceSnapshot.cpuPercent}
                  tone="info"
                  icon={<CpuIcon />}
                  label={t('runtimeConfig.overview.cpu', { defaultValue: 'CPU' })}
                />
                <GaugeRing
                  percent={memoryPercent}
                  tone="action"
                  icon={<MemoryStickIcon />}
                  label={t('runtimeConfig.overview.memory', { defaultValue: 'Memory' })}
                  detail={`${formatBytes(resourceSnapshot.memoryUsedBytes)} / ${formatBytes(resourceSnapshot.memoryTotalBytes)}`}
                  note={t('runtimeConfig.overview.memoryPressureSummary', {
                    state: t(`runtimeConfig.overview.memoryPressureState.${resourceSnapshot.memoryPressure}`),
                  })}
                />
                <GaugeRing
                  percent={diskPercent}
                  tone="warning"
                  icon={<HardDriveIcon />}
                  label={t('runtimeConfig.overview.disk', { defaultValue: 'Disk' })}
                  detail={resourceSnapshot.diskUsedBytes === null || resourceSnapshot.diskTotalBytes === null ? t('runtimeConfig.overview.diskUnavailable') : `${formatBytes(resourceSnapshot.diskUsedBytes)} / ${formatBytes(resourceSnapshot.diskTotalBytes)}`}
                />
              </div>
              <p className={cn('mt-auto border-t border-[var(--nimi-border-subtle)] pt-2 text-xs', TOKEN_TEXT_MUTED)}>
                {t('runtimeConfig.overview.systemResourceUpdatedAt', {
                  capturedAt: i18n.formatDate(new Date(resourceSnapshot.capturedAtMs).toISOString(), {
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                  defaultValue: 'Updated {{capturedAt}}',
                })}
              </p>
            </div>
          ) : (
            <ResourceStateMessage
              tone="warning"
              title={t('runtimeConfig.overview.systemResourcesUnavailable', { defaultValue: 'System resources unavailable' })}
              body={sysResources.errorMessage || t('runtimeConfig.overview.systemResourcesUnavailableDescription', { defaultValue: 'The desktop runtime could not provide a live system snapshot.' })}
            />
          )}
        </Surface>
      </div>
    </section>
  );
}

/** Usage estimate and cost projection (unknown pricing stays explicit). */
