import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@nimiplatform/kit/ui';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import { useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { collectAppsAIConfigIssues, type AppsAttentionIssue } from './apps-attention.js';
import { entryOperationNeedsAttention } from './apps-card-fields.js';
import { AppListRow } from './apps-list-row.js';
import { appsActionsLocked, pendingActionForEntry, type AppCardActionId, type AppsPendingAction } from './apps-card-actions.js';
import type { DesktopAppsEntry } from './apps-panel-projection.js';
import { displayRuntimeConfigCapabilityLabel } from '../runtime-config/runtime-config-capability-labels.js';
import { AppsLocalPreparation } from './apps-local-preparation.js';
import { groupAppsEntries } from './apps-entry-groups.js';

function choiceIssueMessageKey(issue: AppsAttentionIssue): string {
  if (issue.route === 'external') {
    if (
      issue.reasons.includes('AI_CONNECTOR_DISABLED')
      || issue.reasons.includes('AI_CONNECTOR_CREDENTIAL_MISSING')
    ) {
      return 'Apps.attention.externalExecutorBlocked';
    }
    return 'Apps.attention.externalChoice';
  }
  return issue.reasons.includes('AI_REMOTE_MODEL_CATALOG_STALE')
    ? 'Apps.attention.cloudStale'
    : 'Apps.attention.cloudChoice';
}

// @nimi-authority: rule.nimi.desktop.shell-ui.r102
export function AppsAttentionSection(props: {
  readonly entries: readonly DesktopAppsEntry[];
  readonly iconUrls: ReadonlyMap<string, string | null>;
  readonly pendingActions: readonly AppsPendingAction[];
  readonly actionDispatcherFor: (entryKey: string) => (action: AppCardActionId) => void;
  readonly onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const navigation = useHomeNavigation();
  const issues = collectAppsAIConfigIssues(props.entries);
  const local = issues.filter(issue => issue.route === 'local');
  const choices = issues.filter(issue => issue.route === 'cloud' || issue.route === 'external');
  const operations = props.entries.filter(entryOperationNeedsAttention);
  const [preparing, setPreparing] = useState<readonly AppsAttentionIssue[] | null>(null);
  const operationRow = (entry: DesktopAppsEntry) => <AppListRow key={entry.identity.entryKey} entry={entry} iconUrl={props.iconUrls.get(entry.identity.appId)} showSourceBadge presentation="attention"
    activeAction={pendingActionForEntry(props.pendingActions, entry.identity.entryKey)} actionsDisabled={appsActionsLocked(props.pendingActions, entry.identity.appId)}
    onAction={props.actionDispatcherFor(entry.identity.entryKey)} />;
  const openExternalExecutors = (issue: AppsAttentionIssue) => {
    const executorId = issue.executorRef?.trim();
    const canFocusExecutor = Boolean(executorId && !issue.reasons.includes('AI_CONNECTOR_NOT_FOUND'));
    void navigation.push({
      id: 'runtime',
      runtime: {
        page: 'externalExecutors',
        ...(canFocusExecutor ? { executorId } : {}),
      },
    });
  };
  if (!local.length && !choices.length && !operations.length && !preparing) return null;
  return <DesktopRecessedWell as="section" padding="md" data-testid="apps-home-attention" aria-label={t('Apps.home.attentionTitle')}>
    <div className="space-y-5">
      {local.length || preparing ? <div className="space-y-3" data-testid="apps-attention-local">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="desktop-module-section-title">{t('Apps.attention.localTitle')}</h2>
          {!preparing ? <Button size="sm" tone="primary" onClick={() => setPreparing(local)} data-testid="apps-review-local-preparation">{t('Apps.attention.reviewPreparation')}</Button> : null}
        </div>
        {preparing ? <AppsLocalPreparation issues={preparing} onClose={() => { setPreparing(null); props.onRefresh(); }} onChanged={props.onRefresh} /> :
          <ul className="divide-y divide-[var(--nimi-border-subtle)]">{local.map(issue => <li key={issue.key} className="py-3" data-testid={`apps-local-issue:${issue.capabilityContract}`}>
            <div className="text-sm font-semibold">{displayRuntimeConfigCapabilityLabel(issue.capabilityContract, t)}</div>
            <p className="mt-1 text-xs text-[var(--nimi-text-secondary)]">{t('Apps.attention.affects', { apps: issue.apps.map(app => app.identity.displayName).join('、') })}</p>
          </li>)}</ul>}
      </div> : null}
      {choices.length ? <div className="space-y-2" data-testid="apps-attention-choices">
        <h2 className="desktop-module-section-title">{t('Apps.attention.choicesTitle')}</h2>
        <ul className="divide-y divide-[var(--nimi-border-subtle)]">{choices.map(issue => <li key={issue.key} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid={`apps-${issue.route}-issue:${issue.apps[0]!.identity.appId}:${issue.capabilityContract}`}>
          <div><div className="text-sm font-semibold">{issue.apps[0]!.identity.displayName} · {displayRuntimeConfigCapabilityLabel(issue.capabilityContract, t)}</div>
            <p className="mt-1 text-xs text-[var(--nimi-text-secondary)]">{t(choiceIssueMessageKey(issue))}</p>
          </div>
          {issue.route === 'external' ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" tone="secondary" data-testid={`apps-external-manage:${issue.apps[0]!.identity.appId}:${issue.capabilityContract}`} onClick={() => openExternalExecutors(issue)}>
                {t('Apps.attention.manageExternalExecutors')}
              </Button>
              <Button size="sm" data-testid={`apps-external-review:${issue.apps[0]!.identity.appId}:${issue.capabilityContract}`} onClick={() => props.actionDispatcherFor(issue.apps[0]!.identity.entryKey)('open-ai-config')}>
                {t('Apps.attention.reviewChoice')}
              </Button>
            </div>
          ) : (
            <Button size="sm" onClick={() => props.actionDispatcherFor(issue.apps[0]!.identity.entryKey)('open-ai-config')}>{t('Apps.attention.reviewChoice')}</Button>
          )}
        </li>)}</ul>
      </div> : null}
      {operations.length ? <div className="space-y-2"><h2 className="desktop-module-section-title">{t('Apps.attention.operationsTitle')}</h2>
        {groupAppsEntries(operations).map(group => group.entries.length === 1 ? operationRow(group.primary) :
          <details key={group.appId} data-testid={`apps-attention-group:${group.appId}`}>
            <summary className="cursor-pointer py-3 text-sm font-semibold">{group.displayName} · {t('Apps.home.attentionSources', { count: group.entries.length })}</summary>
            {group.entries.map(entry => <div key={entry.identity.entryKey}>
              {entry.localDevelopment ? <p className="break-all px-4 pt-3 text-xs text-[var(--nimi-text-secondary)]">{entry.localDevelopment.canonicalProjectRoot} · {entry.localDevelopment.selector}</p> : null}
              {operationRow(entry)}
            </div>)}
          </details>)}
      </div> : null}
    </div>
  </DesktopRecessedWell>;
}
