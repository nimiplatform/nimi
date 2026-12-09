import { useTranslation } from 'react-i18next';
import { cn } from '@nimiplatform/kit/ui';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';
import type { RuntimeConfigPanelControllerModel } from './runtime-config-panel-types';
import { describeRuntimeDaemonIssue } from './runtime-daemon-guidance';
import {
  StatusDot,
  TOKEN_TEXT_MUTED,
  TOKEN_TEXT_PRIMARY,
  TONE_STYLES,
} from './runtime-config-runtime-page-ui';

type RuntimeOverviewTabProps = {
  model: RuntimeConfigPanelControllerModel;
};

export function RuntimeOverviewTab({ model }: RuntimeOverviewTabProps) {
  const i18n = useDesktopI18nResource();
  const { t } = useTranslation();
  const daemonRunning = model.runtimeDaemonStatus?.running === true;
  const daemonIssue = describeRuntimeDaemonIssue({
    status: model.runtimeDaemonStatus,
    runtimeDaemonError: model.runtimeDaemonError,
  }, t);
  const toneStyle = TONE_STYLES[daemonRunning ? 'success' : 'danger'];
  const entries = [
    {
      key: 'transport',
      label: t('runtimeConfig.runtime.desktopTransport', { defaultValue: 'Runtime transport' }),
      value: model.runtimeDaemonStatus?.grpcAddr || '-',
    },
    {
      key: 'pid',
      label: t('runtimeConfig.overview.pid', { defaultValue: 'PID' }),
      value: model.runtimeDaemonStatus?.pid ? String(model.runtimeDaemonStatus.pid) : '-',
    },
    {
      key: 'mode',
      label: t('runtimeConfig.runtime.mode', { defaultValue: 'Mode' }),
      value: model.runtimeDaemonStatus?.launchMode || '-',
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 border-t border-[var(--nimi-border-subtle)] pt-4 lg:grid-cols-3">
      <div className="min-w-0 lg:col-span-2">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <StatusDot tone={daemonRunning ? 'success' : 'danger'} />
              <h2 className={cn('text-sm font-semibold', TOKEN_TEXT_PRIMARY)}>
                {daemonRunning
                  ? t('runtimeConfig.runtime.daemonIsRunning', { defaultValue: 'Daemon is running' })
                  : t('runtimeConfig.runtime.daemonIsStopped', { defaultValue: 'Daemon is stopped' })}
              </h2>
            </div>
            {model.runtimeDaemonUpdatedAt ? (
              <p className={cn('mt-1 text-xs', TOKEN_TEXT_MUTED)}>
                {t('runtimeConfig.overview.lastCheck', { defaultValue: 'Last check' })}
                {': '}
                {i18n.formatDateTime(model.runtimeDaemonUpdatedAt)}
              </p>
            ) : null}
          </div>
        </div>

        <div className={cn('mt-4 rounded-[var(--nimi-radius-sm)] border px-4 py-3', toneStyle.surface)}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {entries.map((entry) => (
              <div key={entry.key} className="min-w-0">
                <p className={cn('text-[length:var(--nimi-type-caption-size)] font-medium uppercase tracking-[var(--nimi-type-overline-letter-spacing)]', TOKEN_TEXT_MUTED)}>{entry.label}</p>
                <p className={cn('mt-1 truncate font-mono text-sm tabular-nums', TOKEN_TEXT_PRIMARY)} title={entry.value}>
                  {entry.value}
                </p>
              </div>
            ))}
          </div>
        </div>

        {daemonIssue ? (
          <div className="mt-4 rounded-[var(--nimi-radius-sm)] border border-[color-mix(in_srgb,var(--nimi-status-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--nimi-status-warning)_10%,var(--nimi-surface-card))] px-3 py-3">
            <p className="text-sm font-medium text-[var(--nimi-status-warning)]">{daemonIssue.title}</p>
            <p className="mt-1 text-xs text-[color-mix(in_srgb,var(--nimi-status-warning)_80%,var(--nimi-text-secondary))]">{daemonIssue.message}</p>
            <p className="mt-2 break-words [overflow-wrap:anywhere] text-[length:var(--nimi-type-caption-size)] text-[color-mix(in_srgb,var(--nimi-status-warning)_75%,var(--nimi-text-secondary))]">{daemonIssue.rawError}</p>
          </div>
        ) : model.runtimeDaemonError ? <p role="alert" className="mt-4 text-xs text-[var(--nimi-status-danger)]">{model.runtimeDaemonError}</p> : null}
      </div>

      <div className="min-w-0 border-t border-[var(--nimi-border-subtle)] pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-4">
        <p className={cn('text-[length:var(--nimi-type-caption-size)] font-semibold uppercase tracking-[var(--nimi-type-overline-letter-spacing)]', TOKEN_TEXT_MUTED)}>
          {t('runtimeConfig.runtime.localEndpointShort', { defaultValue: 'Runtime Endpoint' })}
        </p>
        <p className={cn('mt-2 break-all font-mono text-sm', TOKEN_TEXT_PRIMARY)}>
          {model.runtimeDaemonStatus?.grpcAddr || '-'}
        </p>
        <p className={cn('mt-2 text-xs', TOKEN_TEXT_MUTED)}>
          {t('runtimeConfig.runtime.endpointProjectionCurrent', { defaultValue: 'Runtime service controls this endpoint.' })}
        </p>
      </div>
    </div>
  );
}
