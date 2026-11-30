/**
 * Support `logs` sub-area (`rule.nimi.desktop.product-surfaces.r027`).
 *
 * Provides log viewing affordances over the `config/desktop-shell-ui-log-areas.yaml` log areas
 * and the SDK-projected `<nimi_data>/logs/` directory (`P-MIG-006` `logs` row,
 * owner `runtime_product_support`).
 *
 * Log EXPORT (`rule.nimi.desktop.product-surfaces.r027` "用户可定位的导出工件"): the export action invokes the
 * typed `desktop_logs_export` command, which bundles `<nimi_data>/logs/` into a
 * user-locatable `.zip` archive in the OS Downloads directory and reveals it.
 * On a typed backend failure (missing / unreadable / empty logs directory) the
 * action fails closed to a typed error state — it never synthesizes an empty
 * export file or a pseudo-success artifact.
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopRendererStorageDirs as DesktopStorageDirs } from '../../renderer/settings-port.js';
import type { DesktopLogsExportResult as LogsExportResult } from '../../renderer/support-logs-port.js';
import { useDesktopRendererCommands } from '../../renderer/binding-context.js';
import { Button, useTypedProjection as useSupportProjection } from '@nimiplatform/kit/ui';
import {
  SupportCard,
  SupportFailClosed,
  SupportInfoRow,
  SupportLoading,
  SupportSectionBlock,
  SupportSectionShell,
} from './support-section-shell.js';
import { DESKTOP_LOG_AREAS, DESKTOP_LOG_AREA_LABEL_KEY } from './support-log-areas.js';

/**
 * Whether a typed log-export IPC exists. The Support `logs` export artifact
 * (`rule.nimi.desktop.product-surfaces.r027`) is produced by the runtime-host `desktop_logs_export` command.
 * That typed surface now exists, so the export action is live; the UI still
 * fails closed honestly when the command returns a typed error.
 */
const LOG_EXPORT_IPC_AVAILABLE = true;

async function loadLogsProjection(
  logs: ReturnType<typeof useDesktopRendererCommands>['supportLogs'],
): Promise<DesktopStorageDirs> {
  return logs.loadStorageDirs();
}

/** Typed state of the in-component log-export action (`rule.nimi.desktop.product-surfaces.r027`). */
type LogsExportState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; result: LogsExportResult }
  | { status: 'failed'; reason: string };

function SupportLogsExportCard() {
  const { t } = useTranslation();
  const logs = useDesktopRendererCommands().supportLogs;
  const [exportState, setExportState] = useState<LogsExportState>({ status: 'idle' });

  async function runExport() {
    setExportState({ status: 'running' });
    try {
      const result = await logs.exportLogs();
      setExportState({ status: 'done', result });
    } catch (error) {
      // rule.nimi.desktop.product-surfaces.r027: a typed backend failure (missing / unreadable / empty logs
      // directory) fails closed to a typed reason — never a fake artifact.
      const reason = error instanceof Error ? error.message : String(error);
      setExportState({ status: 'failed', reason });
    }
  }

  return (
    <SupportCard
      title={t('Support.logsExportTitle')}
      description={t('Support.logsExportDescription')}
      testId="support-logs-export"
      action={
        <Button
          tone="secondary"
          size="sm"
          data-testid="support-logs-export-button"
          disabled={exportState.status === 'running'}
          onClick={() => {
            void runExport();
          }}
        >
          {exportState.status === 'running'
            ? t('Support.logsExportRunning')
            : t('Support.logsExportButton')}
        </Button>
      }
      status={
        exportState.status === 'running' ? (
          <p role="status" className="text-xs font-medium text-[var(--nimi-text-muted)]">
            {t('Support.logsExportRunning')}
          </p>
        ) : undefined
      }
    >
      {exportState.status === 'done' ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="support-logs-export-done"
          className="space-y-2 rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-2"
        >
          <p className="text-xs font-medium text-[var(--nimi-status-success)]">
            {t('Support.logsExportSucceeded', {
              files: exportState.result.fileCount,
            })}
          </p>
          <div className="divide-y divide-[var(--nimi-border-subtle)]">
            <SupportInfoRow
              label={t('Support.logsExportArtifactLabel')}
              value={exportState.result.artifactPath}
            />
          </div>
        </div>
      ) : null}

      {exportState.status === 'failed' ? (
        // rule.nimi.desktop.product-surfaces.r027: typed fail-closed state. The backend reason is surfaced
        // verbatim; no export artifact is fabricated.
        <div
          role="alert"
          data-testid="support-logs-export-failed"
          className="break-words rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-status-warning-soft-border)] bg-[var(--nimi-status-warning-soft-bg)] px-3 py-2 text-xs text-[var(--nimi-status-warning-soft-text)]"
        >
          {t(
            exportState.reason.includes('logs-directory-empty') || exportState.reason.includes('log-content-empty')
              ? 'Support.logsExportEmpty'
              : 'Support.logsExportUnavailable',
          )}
          <details className="mt-2">
            <summary className="cursor-pointer font-medium">{t('Feedback.technicalDetails')}</summary>
            {exportState.reason}
          </details>
        </div>
      ) : null}
    </SupportCard>
  );
}

export function SupportLogsSection() {
  const { t } = useTranslation();
  const commands = useDesktopRendererCommands();
  const logs = commands.supportLogs;
  const [copyState, setCopyState] = useState<'copied' | 'failed' | null>(null);
  const projection = useSupportProjection(() => loadLogsProjection(logs), {
    failClosedMessage: t('Support.logsProjectionUnavailable'),
  });

  if (projection.status === 'loading') {
    return (
      <SupportSectionShell
        title={t('Support.logsTitle')}
        description={t('Support.logsDescription')}
        testId="support-section-logs"
      >
        <SupportLoading testId="support-logs-loading" />
      </SupportSectionShell>
    );
  }

  if (projection.status === 'failed' || !projection.data) {
    return (
      <SupportSectionShell
        title={t('Support.logsTitle')}
        description={t('Support.logsDescription')}
        testId="support-section-logs"
      >
        <SupportFailClosed
          testId="support-logs-fail-closed"
          reason={projection.error ?? t('Support.logsProjectionUnavailable')}
          onRetry={projection.reload}
        />
      </SupportSectionShell>
    );
  }

  return (
    <SupportSectionShell
      title={t('Support.logsTitle')}
      description={t('Support.logsDescription')}
      testId="support-section-logs"
    >
      <SupportCard
        title={t('Support.logsLocationTitle')}
        description={t('Support.logsLocationDescription')}
        testId="support-logs-location"
        status={
          copyState ? (
            <p
              role="status"
              className={
                copyState === 'copied'
                  ? 'text-xs font-medium text-[var(--nimi-status-success)]'
                  : 'text-xs font-medium text-[var(--nimi-text-muted)]'
              }
            >
              {t(copyState === 'copied' ? 'Support.logsPathCopied' : 'Support.logsPathCopyFailed')}
            </p>
          ) : undefined
        }
        action={
          <Button
            size="sm"
            tone="secondary"
            disabled={!projection.data.logsDir}
            onClick={async () => {
              setCopyState(null);
              try {
                await commands.writeClipboardText(projection.data!.logsDir);
                setCopyState('copied');
              } catch {
                setCopyState('failed');
              }
            }}
          >
            {t('Support.logsCopyPath')}
          </Button>
        }
      >
        <div className="divide-y divide-[var(--nimi-border-subtle)] border-t border-[var(--nimi-border-subtle)] pt-2">
          <SupportInfoRow
            label={t('Support.logsDirectoryLabel')}
            value={projection.data.logsDir || t('Support.valueUnknown')}
          />
        </div>
      </SupportCard>

      <SupportSectionBlock
        title={t('Support.logsAreasTitle')}
        description={t('Support.logsAreasDescription')}
        testId="support-logs-areas"
      >
        <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {DESKTOP_LOG_AREAS.map((area) => (
            <li
              key={area}
              className="rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-card)] px-3.5 py-2.5"
            >
              <p className="font-mono text-xs font-medium text-[var(--nimi-text-primary)]">{area}</p>
              <p className="mt-0.5 text-xs text-[var(--nimi-text-secondary)]">
                {t(DESKTOP_LOG_AREA_LABEL_KEY[area])}
              </p>
            </li>
          ))}
        </ul>
      </SupportSectionBlock>

      {/* rule.nimi.desktop.product-surfaces.r027: log export produces a user-locatable archive via the typed
          desktop_logs_export command; the action fails closed on a typed
          backend error. */}
      {LOG_EXPORT_IPC_AVAILABLE ? <SupportLogsExportCard /> : null}
    </SupportSectionShell>
  );
}
