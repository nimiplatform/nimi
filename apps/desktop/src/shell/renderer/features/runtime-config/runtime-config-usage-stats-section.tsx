import type { UsageStatRecord } from '@nimiplatform/sdk/runtime/wire-types';
import { UsageWindow } from '@nimiplatform/sdk/runtime/wire-types';
import { useTranslation } from 'react-i18next';
import { SegmentedControl, Surface, Tooltip, cn } from '@nimiplatform/kit/ui';
import { FIELD_FOCUS_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import { Button } from './runtime-config-primitives.js';
import { IconButton, RefreshIcon, TOKEN_PANEL_CARD, TOKEN_TEXT_MUTED, TOKEN_TEXT_PRIMARY, TOKEN_TEXT_SECONDARY } from './runtime-config-runtime-page-ui.js';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';
import {
  formatTokenCount,
  formatComputeMs,
  formatNumber,
  usageWindowLabel,
  timestampToIso,
  relativeTimeShort,
} from './runtime-config-global-audit-view-model.js';

const FILTER_INPUT_CLASS =
  `min-h-8 rounded-lg border border-[var(--nimi-field-border)] bg-transparent px-2.5 py-1 text-xs text-[var(--nimi-text-primary)] transition-[border-color,box-shadow] duration-[var(--nimi-motion-fast)] ${FIELD_FOCUS_CLASS_NAME}`;

function StatCard({
  label,
  value,
  sub,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info';
}) {
  const toneText = {
    neutral: TOKEN_TEXT_PRIMARY,
    success: 'text-[var(--nimi-status-success)]',
    warning: 'text-[var(--nimi-status-warning)]',
    danger: 'text-[var(--nimi-status-danger)]',
    info: 'text-[var(--nimi-status-info)]',
  }[tone];
  return (
    <div className="rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3">
      <p className={cn('text-[length:var(--nimi-type-caption-size)] font-medium uppercase tracking-[var(--nimi-type-overline-letter-spacing)]', TOKEN_TEXT_MUTED)}>{label}</p>
      <p className={cn('mt-1 font-mono text-base font-semibold tabular-nums', toneText)}>{value}</p>
      {sub ? <p className={cn('mt-0.5 text-[length:var(--nimi-type-caption-size)] tabular-nums', TOKEN_TEXT_MUTED)}>{sub}</p> : null}
    </div>
  );
}

function computeSuccessRate(success: number, total: number): { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' } {
  if (!total || total <= 0) return { label: '—', tone: 'neutral' };
  const pct = (success / total) * 100;
  const rounded = pct >= 99.5 ? '100%' : pct < 1 && pct > 0 ? '<1%' : `${pct.toFixed(1)}%`;
  const tone: 'success' | 'warning' | 'danger' = pct >= 98 ? 'success' : pct >= 90 ? 'warning' : 'danger';
  return { label: rounded, tone };
}

type UsageStatsSectionProps = {
  records: UsageStatRecord[];
  loading: boolean;
  error: string | null;
  hasNextPage: boolean;
  filters: {
    capability: string;
    modelId: string;
    window: number;
  };
  summary: {
    totalRequests: number;
    totalSuccess: number;
    totalErrors: number;
    totalInput: number;
    totalOutput: number;
    totalCompute: number;
  };
  onUpdateFilters: (patch: Partial<{ capability: string; modelId: string; window: number }>) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
};

export function UsageStatsSection({
  records,
  loading,
  error,
  hasNextPage,
  filters,
  summary,
  onUpdateFilters,
  onRefresh,
  onLoadMore,
}: UsageStatsSectionProps) {
  const i18n = useDesktopI18nResource();
  const { t } = useTranslation();

  const successRate = computeSuccessRate(summary.totalSuccess, summary.totalRequests);
  const totalTokens = summary.totalInput + summary.totalOutput;
  const avgComputeMs = summary.totalRequests > 0
    ? Math.round(summary.totalCompute / summary.totalRequests)
    : 0;

  return (
    <Surface tone="panel" padding="none" className={cn(TOKEN_PANEL_CARD, 'min-w-0 p-5')}>
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <h3 className={cn('text-sm font-semibold', TOKEN_TEXT_PRIMARY)}>
          {t('runtimeConfig.runtime.usageStatistics', { defaultValue: 'Usage Statistics' })}
        </h3>
        <IconButton
          icon={<RefreshIcon className={loading ? 'animate-spin motion-reduce:animate-none' : ''} />}
          title={t('runtimeConfig.runtime.refresh', { defaultValue: 'Refresh' })}
          disabled={loading}
          onClick={onRefresh}
        />
      </div>

      {error ? <p role="alert" className="mt-2 text-xs text-[var(--nimi-status-danger)]">{error}</p> : null}

      {/* Filters */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <SegmentedControl
          size="sm"
          ariaLabel={t('runtimeConfig.runtime.usageStatistics', { defaultValue: 'Usage Statistics' })}
          items={[UsageWindow.MINUTE, UsageWindow.HOUR, UsageWindow.DAY].map((w) => ({
            value: String(w),
            label: usageWindowLabel(w, t),
          }))}
          value={String(filters.window)}
          onValueChange={(value) => onUpdateFilters({ window: Number(value) })}
        />
        <input
          value={filters.capability}
          onChange={(e) => onUpdateFilters({ capability: e.target.value })}
          placeholder={t('runtimeConfig.runtime.capabilityPlaceholder', { defaultValue: 'Capability…' })}
          aria-label={t('runtimeConfig.runtime.capability', { defaultValue: 'Capability' })}
          className={cn(FILTER_INPUT_CLASS, 'w-36')}
        />
        <input
          value={filters.modelId}
          onChange={(e) => onUpdateFilters({ modelId: e.target.value })}
          placeholder={t('runtimeConfig.runtime.modelIdPlaceholder', { defaultValue: 'Model ID…' })}
          aria-label={t('runtimeConfig.runtime.model', { defaultValue: 'Model' })}
          className={cn(FILTER_INPUT_CLASS, 'w-48')}
        />
      </div>

      {/* Summary stat cards */}
      {records.length > 0 ? (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard
            label={t('runtimeConfig.runtime.requests', { defaultValue: 'Requests' })}
            value={formatNumber(String(summary.totalRequests))}
            sub={t('runtimeConfig.runtime.requestsBreakdown', {
              success: formatNumber(String(summary.totalSuccess)),
              errors: formatNumber(String(summary.totalErrors)),
              defaultValue: '{{success}} ok · {{errors}} err',
            })}
            tone="info"
          />
          <StatCard
            label={t('runtimeConfig.runtime.successRate', { defaultValue: 'Success Rate' })}
            value={successRate.label}
            sub={summary.totalErrors > 0
              ? t('runtimeConfig.runtime.errorsCount', {
                count: summary.totalErrors,
                defaultValue: '{{count}} errors',
              })
              : t('runtimeConfig.runtime.noErrors', { defaultValue: 'no errors' })}
            tone={successRate.tone === 'neutral' ? 'neutral' : successRate.tone}
          />
          <StatCard
            label={t('runtimeConfig.runtime.tokens', { defaultValue: 'Tokens' })}
            value={formatTokenCount(String(totalTokens))}
            sub={t('runtimeConfig.runtime.tokensBreakdown', {
              input: formatTokenCount(String(summary.totalInput)),
              output: formatTokenCount(String(summary.totalOutput)),
              defaultValue: '{{input}} in · {{output}} out',
            })}
            tone="neutral"
          />
          <StatCard
            label={t('runtimeConfig.runtime.compute', { defaultValue: 'Compute' })}
            value={formatComputeMs(String(summary.totalCompute))}
            sub={avgComputeMs > 0
              ? t('runtimeConfig.runtime.avgCompute', {
                value: formatComputeMs(String(avgComputeMs)),
                defaultValue: 'avg {{value}} / req',
              })
              : undefined}
            tone="warning"
          />
        </div>
      ) : null}

      {/* Records table */}
      <div className="mt-4 overflow-hidden rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-xs">
            <thead>
              <tr className={cn('text-left text-[length:var(--nimi-type-caption-size)] font-medium uppercase tracking-[var(--nimi-type-overline-letter-spacing)]', TOKEN_TEXT_MUTED)}>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.capability', { defaultValue: 'Capability' })}</th>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.model', { defaultValue: 'Model' })}</th>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.requests', { defaultValue: 'Requests' })}</th>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.successRate', { defaultValue: 'Success Rate' })}</th>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.inputTokens', { defaultValue: 'Input' })}</th>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.outputTokens', { defaultValue: 'Output' })}</th>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.compute', { defaultValue: 'Compute' })}</th>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.queueWait', { defaultValue: 'Queue Wait' })}</th>
                <th className="px-4 py-2.5">{t('runtimeConfig.runtime.bucket', { defaultValue: 'Bucket' })}</th>
              </tr>
            </thead>
            <tbody>
              {records.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-6 text-center">
                    <p className={cn('text-sm font-medium', TOKEN_TEXT_SECONDARY)}>
                      {loading
                        ? t('runtimeConfig.runtime.loadingUsageStats', { defaultValue: 'Loading usage stats…' })
                        : t('runtimeConfig.runtime.noUsageData', { defaultValue: 'No usage data yet.' })}
                    </p>
                    {!loading ? (
                      <p className={cn('mt-1 text-xs', TOKEN_TEXT_MUTED)}>
                        {t('runtimeConfig.runtime.noUsageHint', {
                          defaultValue: 'Data appears once connected apps start making runtime calls.',
                        })}
                      </p>
                    ) : null}
                  </td>
                </tr>
              ) : (
                records.map((r, idx) => {
                  const bucketTs = timestampToIso(r.bucketStart);
                  const requestsNum = Number(r.requestCount) || 0;
                  const successNum = Number(r.successCount) || 0;
                  const rowSuccess = computeSuccessRate(successNum, requestsNum);
                  const rowToneText = {
                    success: 'text-[var(--nimi-status-success)]',
                    warning: 'text-[var(--nimi-status-warning)]',
                    danger: 'text-[var(--nimi-status-danger)]',
                    neutral: TOKEN_TEXT_MUTED,
                  }[rowSuccess.tone];
                  return (
                    <tr
                      key={`${r.capability}-${r.modelId}-${idx}`}
                      className="border-t border-[var(--nimi-border-subtle)]/50 transition-colors hover:bg-[var(--nimi-action-ghost-hover)]"
                    >
                      <td className={cn('px-4 py-2.5', TOKEN_TEXT_PRIMARY)}>{r.capability || '—'}</td>
                      <td className={cn('max-w-[200px] truncate px-4 py-2.5 font-mono', TOKEN_TEXT_SECONDARY)} title={r.modelId}>
                        {r.modelId || '—'}
                      </td>
                      <td className={cn('px-4 py-2.5 font-mono tabular-nums', TOKEN_TEXT_PRIMARY)}>{formatNumber(r.requestCount)}</td>
                      <td className={cn('px-4 py-2.5 font-mono tabular-nums', rowToneText)}>{rowSuccess.label}</td>
                      <td className={cn('px-4 py-2.5 font-mono tabular-nums', TOKEN_TEXT_SECONDARY)}>{formatTokenCount(r.inputTokens)}</td>
                      <td className={cn('px-4 py-2.5 font-mono tabular-nums', TOKEN_TEXT_SECONDARY)}>{formatTokenCount(r.outputTokens)}</td>
                      <td className={cn('px-4 py-2.5 font-mono tabular-nums', TOKEN_TEXT_SECONDARY)}>{formatComputeMs(r.computeMs)}</td>
                      <td className={cn('px-4 py-2.5 font-mono tabular-nums', TOKEN_TEXT_SECONDARY)}>{formatComputeMs(r.queueWaitMs)}</td>
                      <td className={cn('px-4 py-2.5 tabular-nums', TOKEN_TEXT_MUTED)}>
                        <Tooltip content={bucketTs} placement="top">
                          <span>{bucketTs !== '-' ? relativeTimeShort(bucketTs, i18n.formatRelativeTime) : '—'}</span>
                        </Tooltip>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Load More */}
      {hasNextPage ? (
        <div className="mt-3 flex justify-center">
          <Button variant="secondary" size="sm" loading={loading} onClick={onLoadMore}>
            {t('runtimeConfig.runtime.loadMore', { defaultValue: 'Load more' })}
          </Button>
        </div>
      ) : null}
    </Surface>
  );
}
