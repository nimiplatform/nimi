import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollArea, SearchField, SegmentedControl, Surface, Tooltip, cn } from '@nimiplatform/kit/ui';
import { FIELD_FOCUS_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { buildAuditDiagnosticsText } from './runtime-config-audit-view-model.js';
import { Button } from './runtime-config-primitives.js';
import { useAuditPageData } from './runtime-config-use-audit-page-data.js';
import {
  AuditTableRow,
  CheckIcon,
  ChevronIcon,
  CopyIcon,
  EventTypePill,
  FacetPill,
  IconButton,
  RefreshIcon,
  auditEventTypeColor,
} from './runtime-config-local-debug-controls.js';
import {
  TOKEN_PANEL_CARD,
  TOKEN_TEXT_MUTED,
  TOKEN_TEXT_PRIMARY,
  TOKEN_TEXT_SECONDARY,
} from './runtime-config-runtime-page-ui.js';

type QuickRangeKey = 'all' | '15m' | '1h' | '24h' | 'custom';

const QUICK_RANGE_MS: Record<Exclude<QuickRangeKey, 'all' | 'custom'>, number> = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '24h': 24 * 60 * 60_000,
};

type LocalDebugSectionProps = {
  collapsed: boolean;
  onToggle: () => void;
};

export function LocalDebugSection({ collapsed, onToggle }: LocalDebugSectionProps) {
  return (
    <section className="min-w-0">
      <Surface tone="panel" padding="none" className={cn(TOKEN_PANEL_CARD, 'overflow-hidden')}>
        {collapsed ? (
          <CollapsedHeader onExpand={onToggle} />
        ) : (
          <LocalDebugContent onCollapse={onToggle} />
        )}
      </Surface>
    </section>
  );
}

function CollapsedHeader({ onExpand }: { onExpand: () => void }) {
  const i18n = useDesktopI18nResource();
  const { t } = useTranslation();
  const data = useAuditPageData(true, { poll: false });
  const latestEvent = data.filteredAudits.length > 0 ? data.filteredAudits[0] : null;

  return (
    <button
      type="button"
      aria-expanded={false}
      onClick={onExpand}
      className="flex w-full items-center justify-between gap-4 p-5 text-left transition-colors hover:bg-[var(--nimi-surface-panel)]/30 active:bg-[var(--nimi-surface-panel)]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nimi-focus-ring-color)]"
    >
      <div className="min-w-0">
        <h3 className={cn('text-sm font-semibold', TOKEN_TEXT_PRIMARY)}>
          {t('runtimeConfig.runtime.auditEventsTitle', { defaultValue: 'Debug audit' })}
        </h3>
        <p className={cn('mt-0.5 text-xs', TOKEN_TEXT_MUTED)}>
          {t('runtimeConfig.runtime.auditEventsSubtitle', { defaultValue: 'Local-only event stream · 5k buffer' })}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <span className={cn('text-xs', TOKEN_TEXT_SECONDARY)}>
          <span className={cn('font-semibold', TOKEN_TEXT_PRIMARY)}>{data.filteredAudits.length}</span>{' '}
          {t('runtimeConfig.runtime.auditEventsCount', { defaultValue: 'events' })}
        </span>
        {latestEvent ? (
          <>
            <span className={cn('text-xs', TOKEN_TEXT_MUTED)}>·</span>
            <Tooltip content={i18n.formatDateTime(latestEvent.occurredAt)} placement="top">
              <span className={cn('text-xs', TOKEN_TEXT_MUTED)}>
                {t('runtimeConfig.runtime.auditLatestShort', {
                  value: i18n.formatRelativeTime(latestEvent.occurredAt),
                  defaultValue: 'latest {{value}}',
                })}
              </span>
            </Tooltip>
          </>
        ) : null}
        <span className={cn('transition-colors', TOKEN_TEXT_MUTED)}>
          <ChevronIcon expanded={false} size={16} />
        </span>
      </div>
    </button>
  );
}

function LocalDebugContent({ onCollapse }: { onCollapse: () => void }) {
  const i18n = useDesktopI18nResource();
  const bindings = useDesktopRendererBindings();
  const { t } = useTranslation();
  const data = useAuditPageData(true);
  const {
    filteredAudits,
    loadingAudits,
    auditEventType,
    setAuditEventType,
    auditSource,
    setAuditSource,
    auditModality,
    setAuditModality,
    auditReasonCodeQuery,
    setAuditReasonCodeQuery,
    auditTimeFrom,
    setAuditTimeFrom,
    auditTimeTo,
    setAuditTimeTo,
    loadAudits,
    eventTypeCounts,
    sourceCounts,
    modalityCounts,
  } = data;

  const [quickRange, setQuickRange] = useState<QuickRangeKey>('all');
  const [showCustomRange, setShowCustomRange] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);
  const clearCopiedCancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    clearCopiedCancelRef.current?.();
    clearCopiedCancelRef.current = null;
  }, []);

  const latestEvent = filteredAudits.length > 0 ? filteredAudits[0] : null;

  const applyQuickRange = (key: QuickRangeKey) => {
    setQuickRange(key);
    if (key === 'all') {
      setAuditTimeFrom('');
      setAuditTimeTo('');
      setShowCustomRange(false);
      return;
    }
    if (key === 'custom') {
      setShowCustomRange(true);
      return;
    }
    const durationMs = QUICK_RANGE_MS[key];
    const from = new Date(bindings.clock.now() - durationMs);
    const yyyy = from.getFullYear();
    const mm = String(from.getMonth() + 1).padStart(2, '0');
    const dd = String(from.getDate()).padStart(2, '0');
    const hh = String(from.getHours()).padStart(2, '0');
    const mi = String(from.getMinutes()).padStart(2, '0');
    const localValue = `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
    setAuditTimeFrom(localValue);
    setAuditTimeTo('');
    setShowCustomRange(false);
  };

  const onCopyAll = () => {
    const text = buildAuditDiagnosticsText(filteredAudits, t);
    void bindings.app.commands.writeClipboardText(text).then(() => {
      setCopiedAll(true);
      clearCopiedCancelRef.current?.();
      clearCopiedCancelRef.current = bindings.clock.schedule(1_500, () => {
        clearCopiedCancelRef.current = null;
        setCopiedAll(false);
      });
    }).catch(() => undefined);
  };

  const onExport = () => {
    bindings.app.commands.exportRuntimeAuditJson({
      filename: `local-ai-audits-${new Date(bindings.clock.now()).toISOString()}.json`,
      content: JSON.stringify(filteredAudits, null, 2),
    });
  };

  const filterTabs: Array<{ key: QuickRangeKey; label: string }> = [
    { key: '15m', label: t('runtimeConfig.runtime.auditRange15m', { defaultValue: '15m' }) },
    { key: '1h', label: t('runtimeConfig.runtime.auditRange1h', { defaultValue: '1h' }) },
    { key: '24h', label: t('runtimeConfig.runtime.auditRange24h', { defaultValue: '24h' }) },
    { key: 'all', label: t('runtimeConfig.runtime.auditRangeAll', { defaultValue: 'All' }) },
  ];

  const totalEventCount = filteredAudits.length;

  return (
    <div className="p-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className={cn('text-sm font-semibold', TOKEN_TEXT_PRIMARY)}>
            {t('runtimeConfig.runtime.auditEventsTitle', { defaultValue: 'Debug audit' })}
          </h3>
          <p className={cn('mt-0.5 text-xs', TOKEN_TEXT_MUTED)}>
            {t('runtimeConfig.runtime.auditEventsSubtitle', { defaultValue: 'Local-only event stream · 5k buffer' })}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className={cn('text-xs', TOKEN_TEXT_SECONDARY)}>
            <span className={cn('font-semibold', TOKEN_TEXT_PRIMARY)}>{totalEventCount}</span>{' '}
            {t('runtimeConfig.runtime.auditEventsCount', { defaultValue: 'events' })}
          </span>
          {latestEvent ? (
            <>
              <span className={cn('text-xs', TOKEN_TEXT_MUTED)}>·</span>
              <Tooltip content={i18n.formatDateTime(latestEvent.occurredAt)} placement="top">
                <span className={cn('text-xs', TOKEN_TEXT_MUTED)}>
                  {t('runtimeConfig.runtime.auditLatestShort', {
                    value: i18n.formatRelativeTime(latestEvent.occurredAt),
                    defaultValue: 'latest {{value}}',
                  })}
                </span>
              </Tooltip>
            </>
          ) : null}
          <button
            type="button"
            aria-expanded={true}
            onClick={onCollapse}
            aria-label={t('runtimeConfig.runtime.clickToCollapse', { defaultValue: 'Collapse' })}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--nimi-surface-panel)] hover:text-[var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] active:scale-[var(--nimi-motion-pressed-scale)]',
              TOKEN_TEXT_MUTED,
            )}
          >
            <ChevronIcon expanded size={16} />
          </button>
        </div>
      </div>

      {/* Toolbar: search + quick range + actions */}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <SearchField
          value={auditReasonCodeQuery}
          onChange={(event) => {
            setAuditReasonCodeQuery(event.target.value);
          }}
          onClear={() => {
            setAuditReasonCodeQuery('');
          }}
          clearLabel={t('Common.clear')}
          placeholder={t('runtimeConfig.runtime.auditSearchPlaceholder', {
            defaultValue: 'Filter by modelKey, modelId, reason…',
          })}
          aria-label={t('runtimeConfig.runtime.auditSearchPlaceholder', {
            defaultValue: 'Filter by modelKey, modelId, reason…',
          })}
          className="min-h-9 min-w-0 flex-1"
        />

        <SegmentedControl
          size="sm"
          ariaLabel={t('runtimeConfig.runtime.auditEventsTitle', { defaultValue: 'Debug audit' })}
          items={filterTabs.map((tab) => ({ value: tab.key, label: tab.label }))}
          value={quickRange}
          onValueChange={(value) => applyQuickRange(value as QuickRangeKey)}
        />

        <div className="flex items-center gap-0.5">
          <IconButton
            size="md"
            icon={<RefreshIcon className={loadingAudits ? 'animate-spin motion-reduce:animate-none' : ''} />}
            title={t('runtimeConfig.runtime.refresh', { defaultValue: 'Refresh' })}
            disabled={loadingAudits}
            onClick={() => void loadAudits()}
          />
          <IconButton
            size="md"
            icon={copiedAll ? <CheckIcon /> : <CopyIcon />}
            title={copiedAll
              ? t('runtimeConfig.runtime.copied', { defaultValue: 'Copied' })
              : t('runtimeConfig.runtime.copy', { defaultValue: 'Copy' })}
            onClick={onCopyAll}
          />
        </div>

        <Button variant="secondary" size="sm" onClick={onExport}>
          {t('runtimeConfig.runtime.export', { defaultValue: 'Export' })}
        </Button>
      </div>

      {/* Optional custom datetime range */}
      {showCustomRange ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)]/40 p-3">
          <span className={cn('text-[length:var(--nimi-type-caption-size)] font-medium uppercase tracking-[var(--nimi-type-overline-letter-spacing)]', TOKEN_TEXT_MUTED)}>
            {t('runtimeConfig.runtime.auditCustomRange', { defaultValue: 'Custom range' })}
          </span>
          <input
            type="datetime-local"
            aria-label={t('runtimeConfig.runtime.auditCustomRangeFrom', { defaultValue: 'Start time' })}
            value={auditTimeFrom}
            onChange={(event) => {
              setAuditTimeFrom(event.target.value);
            }}
            className={cn(
              'min-h-8 rounded-lg border border-[var(--nimi-field-border)] bg-[var(--nimi-surface-card)] px-2 py-1 text-[length:var(--nimi-type-caption-size)] transition-[border-color,box-shadow] duration-[var(--nimi-motion-fast)]',
              FIELD_FOCUS_CLASS_NAME,
              TOKEN_TEXT_PRIMARY,
            )}
          />
          <span className={cn('text-[length:var(--nimi-type-caption-size)]', TOKEN_TEXT_MUTED)} aria-hidden="true">→</span>
          <input
            type="datetime-local"
            aria-label={t('runtimeConfig.runtime.auditCustomRangeTo', { defaultValue: 'End time' })}
            value={auditTimeTo}
            onChange={(event) => {
              setAuditTimeTo(event.target.value);
            }}
            className={cn(
              'min-h-8 rounded-lg border border-[var(--nimi-field-border)] bg-[var(--nimi-surface-card)] px-2 py-1 text-[length:var(--nimi-type-caption-size)] transition-[border-color,box-shadow] duration-[var(--nimi-motion-fast)]',
              FIELD_FOCUS_CLASS_NAME,
              TOKEN_TEXT_PRIMARY,
            )}
          />
          <button
            type="button"
            onClick={() => {
              setShowCustomRange(false);
              setAuditTimeFrom('');
              setAuditTimeTo('');
              setQuickRange('all');
            }}
            className={cn('ml-auto rounded px-1.5 py-0.5 text-[length:var(--nimi-type-caption-size)] font-medium transition-colors hover:text-[var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] active:scale-[var(--nimi-motion-pressed-scale)]', TOKEN_TEXT_MUTED)}
          >
            {t('runtimeConfig.runtime.auditRangeClear', { defaultValue: 'Clear' })}
          </button>
        </div>
      ) : (
        <div className="mt-1 flex justify-end">
          <button
            type="button"
            onClick={() => setShowCustomRange(true)}
            className={cn('rounded px-1.5 py-0.5 text-[length:var(--nimi-type-caption-size)] font-medium transition-colors hover:text-[var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] active:scale-[var(--nimi-motion-pressed-scale)]', TOKEN_TEXT_MUTED)}
          >
            {t('runtimeConfig.runtime.auditCustomRangeShow', { defaultValue: 'Custom range…' })}
          </button>
        </div>
      )}

      {/* Event type pills */}
      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <EventTypePill
          label={t('runtimeConfig.runtime.allEventTypesShort', { defaultValue: 'All' })}
          count={totalEventCount}
          active={auditEventType === 'all'}
          onClick={() => {
            setAuditEventType('all');
          }}
        />
        {eventTypeCounts.map((item) => (
          <EventTypePill
            key={`event-type-${item.eventType}`}
            label={item.eventType}
            count={item.count}
            active={auditEventType === item.eventType}
            onClick={() => {
              const next = auditEventType === item.eventType ? 'all' : item.eventType;
              setAuditEventType(next);
            }}
            className={auditEventTypeColor(item.eventType)}
          />
        ))}
      </div>

      {/* Source row */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span className={cn('mr-1 text-[length:var(--nimi-type-caption-size)] font-semibold uppercase tracking-[var(--nimi-type-overline-letter-spacing)]', TOKEN_TEXT_MUTED)}>
          {t('runtimeConfig.runtime.auditSourceLabel', { defaultValue: 'Source' })}
        </span>
        <FacetPill
          label={t('runtimeConfig.runtime.allSourcesShort', { defaultValue: 'all' })}
          active={auditSource === 'all'}
          onClick={() => {
            setAuditSource('all');
          }}
        />
        {sourceCounts.map((item) => (
          <FacetPill
            key={`source-${item.source}`}
            label={item.source}
            count={item.count}
            active={auditSource === item.source}
            onClick={() => {
              const next = auditSource === item.source ? 'all' : item.source;
              setAuditSource(next);
            }}
          />
        ))}
      </div>

      {/* Modality row */}
      {modalityCounts.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className={cn('mr-1 text-[length:var(--nimi-type-caption-size)] font-semibold uppercase tracking-[var(--nimi-type-overline-letter-spacing)]', TOKEN_TEXT_MUTED)}>
            {t('runtimeConfig.runtime.auditModalityLabel', { defaultValue: 'Modality' })}
          </span>
          <FacetPill
            label={t('runtimeConfig.runtime.allModalitiesShort', { defaultValue: 'all' })}
            active={auditModality === 'all'}
            onClick={() => {
              setAuditModality('all');
            }}
          />
          {modalityCounts.map((item) => (
            <FacetPill
              key={`modality-${item.modality}`}
              label={item.modality}
              count={item.count}
              active={auditModality === item.modality}
              onClick={() => {
                const next = auditModality === item.modality ? 'all' : item.modality;
                setAuditModality(next);
              }}
            />
          ))}
        </div>
      ) : null}

      {/* Table */}
      <div className="mt-5">
        {filteredAudits.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--nimi-border-subtle)] py-6 text-center">
            <p className={cn('text-sm', TOKEN_TEXT_SECONDARY)}>
              {t('runtimeConfig.runtime.noLocalAuditEvents', {
                defaultValue: 'No local audit events matching current filters.',
              })}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <div className="min-w-[840px]">
                <div className={cn(
                  'grid grid-cols-[72px_minmax(220px,1.6fr)_minmax(130px,0.9fr)_minmax(170px,1.3fr)_minmax(140px,1.2fr)_24px] items-center gap-x-3 gap-y-0 border-b border-[var(--nimi-border-subtle)] px-3 pb-2 text-left text-[length:var(--nimi-type-caption-size)] font-semibold uppercase tracking-[var(--nimi-type-overline-letter-spacing)]',
                  TOKEN_TEXT_MUTED,
                )}>
                  <span>{t('runtimeConfig.runtime.auditColTime', { defaultValue: 'Time' })}</span>
                  <span>{t('runtimeConfig.runtime.auditColType', { defaultValue: 'Type' })}</span>
                  <span>{t('runtimeConfig.runtime.auditColSource', { defaultValue: 'Source' })}</span>
                  <span>{t('runtimeConfig.runtime.auditColTarget', { defaultValue: 'Target' })}</span>
                  <span>{t('runtimeConfig.runtime.auditColReason', { defaultValue: 'Reason' })}</span>
                  <span />
                </div>
                <ScrollArea className="max-h-[max(12rem,calc(100cqh-30rem))]" viewportClassName="max-h-[max(12rem,calc(100cqh-30rem))]">
                  <div className="divide-y divide-[var(--nimi-border-subtle)]/50">
                    {filteredAudits.map((event) => (
                      <AuditTableRow key={event.id} event={event} />
                    ))}
                  </div>
                </ScrollArea>
              </div>
            </div>
            <p className={cn('mt-3 text-center text-xs tabular-nums', TOKEN_TEXT_MUTED)}>
              {t('runtimeConfig.runtime.auditShowingSummary', {
                count: filteredAudits.length,
                defaultValue: 'Showing {{count}} matches',
              })}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
