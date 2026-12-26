import { capabilityIcon, Button, InlineAlert, LoadingSkeleton } from '@nimiplatform/kit/ui';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateDesktopLoadoutQueries } from './runtime-config-select-loadout.js';
import { useCapabilityInventory } from './runtime-capability-inventory.js';
import { modelDisplayTitle, setupPlanNeedsPreparation } from './runtime-capability-presentation.js';
import { displayRuntimeConfigCapabilityLabel } from './runtime-config-capability-labels.js';
import { RuntimeSetupTaskCloudPanel } from './runtime-config-setup-task-cloud.js';
import { RuntimeConfigSetupTaskView, SetupTaskPlanReview, sourceOwnerLabel } from './runtime-config-setup-task-view.js';
import {
  getRuntimeProfileRateLimitWait,
  isRuntimeProfileRunning,
  runRuntimeProfileTasks,
  stopRuntimeProfileRun,
  subscribeRuntimeProfileRuns,
} from './runtime-profile-task-runner.js';
import {
  reopenRuntimeSetupTask,
  resolveRuntimeSetupPreparation,
  runtimeSetupContextApplication,
  runtimeSetupPlanContextFit,
  type RuntimeSetupPreparationPlan,
  type RuntimeSetupCloudTargetSelection,
  type RuntimeSetupRunnerPorts,
} from './runtime-setup-task-runner.js';
import { runtimeSetupFailureText } from './runtime-setup-failure-message.js';
import { toDesktopUserFacingError } from '../../ui/feedback/user-facing-error.js';
import { useRuntimeSetupTasks, type RuntimeSetupTaskStore } from './runtime-setup-task-store.js';

// @nimi-authority: rule.nimi.desktop.ai-consumption.r026
export function RuntimeProfileTaskView(props: {
  readonly inventoryEnabled: boolean;
  readonly useId: string;
  readonly sourceOwnerDisplayName?: string;
  readonly disabled: boolean;
  readonly store: RuntimeSetupTaskStore;
  readonly ports: RuntimeSetupRunnerPorts;
  readonly detailTaskId?: string;
  readonly onOpenDetail: (taskId: string) => void;
  readonly onCloseDetail: () => void;
  readonly onClose: () => void;
  readonly onReturn: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const inventory = useCapabilityInventory({ enabled: props.inventoryEnabled, includePreparation: false });
  const snapshot = useRuntimeSetupTasks(props.store);
  const tasks = snapshot.tasks.filter((task) => task.draft?.profileUseId === props.useId);
  const target = tasks[0];
  const taskKey = tasks.map((task) => task.taskId).join('|');
  const [plans, setPlans] = useState<Record<string, RuntimeSetupPreparationPlan>>({});
  const [cloudSelections, setCloudSelections] = useState<Record<string, RuntimeSetupCloudTargetSelection | undefined>>({});
  const onCloudSelection = useCallback((id: string, selection: RuntimeSetupCloudTargetSelection | undefined) => {
    setCloudSelections(current => ({ ...current, [id]: selection }));
  }, []);
  const choices = Object.fromEntries(tasks.map((task) => [task.taskId, task.draft?.reviewChoices ?? task.draft?.preferredOffers ?? {}]));
  const [checking, setChecking] = useState(false);
  const running = useSyncExternalStore(
    subscribeRuntimeProfileRuns,
    () => isRuntimeProfileRunning(props.useId),
    () => false,
  );
  const rateLimitWait = useSyncExternalStore(
    subscribeRuntimeProfileRuns,
    () => getRuntimeProfileRateLimitWait(props.useId),
    () => undefined,
  );
  const [countdownSeconds, setCountdownSeconds] = useState(0);
  useEffect(() => {
    if (!rateLimitWait) {
      setCountdownSeconds(0);
      return;
    }
    const update = () => setCountdownSeconds(Math.max(0, Math.ceil((rateLimitWait.resumeAtMs - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [rateLimitWait]);
  const [error, setError] = useState('');
  const detail = props.detailTaskId;
  const active = running || tasks.some((task) => task.status === 'preparing' || task.status === 'committing');
  const finished =
    tasks.length > 0 && tasks.every((task) => task.status === 'done' || task.status === 'stopped');
  const review = async (retry = false) => {
    if (active) return;
    setChecking(true);
    setError('');
    const next: Record<string, RuntimeSetupPreparationPlan> = {};
    try {
      for (const task of tasks) {
        if (task.status === 'done' || (task.status === 'stopped' && !retry) || task.failure?.machineSelected)
          continue;
        if (task.status === 'stopped' && retry) {
          props.store.updateTask(task.taskId, () => ({
            status: 'draft',
            failure: undefined,
            authorization: undefined,
            nextAction: 'review-preparation',
          }));
        }
        if (task.status === 'failed' || task.status === 'needs-attention') {
          if (!retry) continue;
          reopenRuntimeSetupTask(props.store, task.taskId);
        }
        if (task.draft?.route === 'cloud') continue;
        const result = await resolveRuntimeSetupPreparation(props.store, task.taskId, props.ports, {
          acceptExternalCandidateState: retry,
        });
        if (result.status === 'ok') next[task.taskId] = result.value;
        else if (result.status === 'blocked') setError(runtimeSetupFailureText(result.failure, t));
      }
      setPlans(next);
    } catch (caught) {
      setError(toDesktopUserFacingError(caught, t('runtimeConfig.setupTask.genericFailure'), t, { allowLocalizedErrorMessage: true }).message);
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    if (!active && !detail) void review();
  }, [props.useId, taskKey, detail]);
  const pending = tasks.filter(
    (task) => !['done', 'stopped', 'failed', 'needs-attention'].includes(task.status),
  );
  const canUse =
    pending.length > 0 &&
    pending.every((task) =>
      task.draft?.route === 'cloud'
        ? !!cloudSelections[task.taskId]
        : task.status === 'review' &&
        !!plans[task.taskId] &&
        !plans[task.taskId]!.unavailable.length &&
        plans[task.taskId]!.awaitingChoice.every((choice) => choices[task.taskId]?.[choice.slotId]),
    );
  const canPrepare =
    pending.some((task) => task.draft?.route !== 'cloud') &&
    pending
      .filter((task) => task.draft?.route !== 'cloud')
      .every(
        (task) =>
          task.status === 'review' &&
          !!plans[task.taskId] &&
          !plans[task.taskId]!.unavailable.length &&
          plans[task.taskId]!.awaitingChoice.every((choice) => choices[task.taskId]?.[choice.slotId]),
      );
  const run = (mode: 'prepare-only' | 'prepare-and-use') => {
    setError('');
    void runRuntimeProfileTasks({
      store: props.store,
      taskIds: tasks.map((task) => task.taskId),
      ports: props.ports,
      plans,
      cloudSelections,
      choices,
      mode,
    }).then(() => invalidateDesktopLoadoutQueries(queryClient))
      .catch((caught) => setError(toDesktopUserFacingError(caught, t('runtimeConfig.setupTask.genericFailure'), t, { allowLocalizedErrorMessage: true }).message));
  };
  if (detail && !tasks.some((task) => task.taskId === detail)) return (
    <InlineAlert tone="warning">
      <p>{t('runtimeConfig.setupTaskUnavailable')}</p>
      <Button onClick={props.onCloseDetail}>{t('runtimeConfig.profileRun.back')}</Button>
    </InlineAlert>
  );
  if (detail)
    return (
      <div className="space-y-4">
        <RuntimeConfigSetupTaskView
          key={detail}
          taskId={detail}
          store={props.store}
          ports={props.ports}
          sourceOwnerDisplayName={props.sourceOwnerDisplayName}
          disabled={props.disabled || running}
          onClose={props.onCloseDetail}
          onReturnToSource={props.onReturn}
        />
      </div>
    );
  return (
    <div className="space-y-5" data-testid="ai-profile-use-review">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="desktop-module-title">
            {target?.draft?.profileTitle ?? t('runtimeConfig.profileRun.title')}
          </h1>
          <p className="mt-1.5 text-sm text-[var(--nimi-text-secondary)]">
            {target && target.source.kind !== 'runtime' ? (
              <span className="block break-words">
                {t('runtimeConfig.profileRun.scopeOwner', { owner: sourceOwnerLabel(target, t, props.sourceOwnerDisplayName) })}
              </span>
            ) : null}
            {pending.some(task => task.draft?.route !== 'cloud') ? t('runtimeConfig.profileRun.scope') : null}
          </p>
        </div>
        <Button tone="ghost" size="sm" onClick={props.onClose}>
          {t('Common.close')}
        </Button>
      </header>
      {checking ? <LoadingSkeleton className="h-20" /> : null}
      {rateLimitWait ? (
        <InlineAlert tone="warning" data-testid="ai-profile-rate-limit-wait">
          {t('runtimeConfig.profileRun.rateLimitWaiting', {
            seconds: countdownSeconds,
            attempt: rateLimitWait.attempt,
            maxAttempts: rateLimitWait.maxAttempts,
          })}
        </InlineAlert>
      ) : null}
      {error ? <InlineAlert tone="warning">{error}</InlineAlert> : null}
      {tasks.map((task) => {
        const CapabilityIcon = capabilityIcon(task.capabilityContract);
        const recipe = inventory.data?.recipes.find(entry => entry.recipeId === task.draft?.recipeId) ?? null;
        const recipeTitle = recipe?.title;
        const terminal = task.status === 'done' || task.status === 'stopped' || task.status === 'failed' || task.status === 'needs-attention';
        return (
        <section
          key={task.taskId}
          className="space-y-3 border-b border-[var(--nimi-border-subtle)] pb-5"
          data-testid={`ai-profile-task:${task.capabilityContract}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--nimi-surface-active)] text-[var(--nimi-text-secondary)]">
                <CapabilityIcon size={17} strokeWidth={1.7} aria-hidden="true" />
              </span>
              <div>
                <h2 className="font-semibold">
                  {displayRuntimeConfigCapabilityLabel(task.capabilityContract, t)}
                </h2>
                {recipeTitle ? (
                  <p className="mt-0.5 text-sm text-[var(--nimi-text-secondary)]">{modelDisplayTitle(recipeTitle)}</p>
                ) : null}
              </div>
            </div>
            {tasks.length > 1 || terminal ? (
              <span className="text-xs text-[var(--nimi-text-secondary)]">
                {t(`runtimeConfig.setupTask.status.${task.status}`)}
              </span>
            ) : null}
          </div>
          {task.failure ? (
            <InlineAlert tone="warning">
              {task.failure.machineSelected ? t('runtimeConfig.setupTask.machineSelectionCompleted') : null}{' '}
              {runtimeSetupFailureText(task.failure, t)}
            </InlineAlert>
          ) : null}
          {!active && !['done', 'stopped'].includes(task.status) && task.draft?.route === 'cloud' ? (
            <RuntimeSetupTaskCloudPanel
              disabled={props.disabled}
              task={task}
              store={props.store}
              ports={props.ports}
              onSelection={onCloudSelection}
            />
          ) : null}
          {!active && task.status === 'review' && plans[task.taskId] ? (
            <SetupTaskPlanReview
              choiceGroup={task.taskId}
              plan={plans[task.taskId]!}
              choices={choices[task.taskId] ?? {}}
              onChoiceChange={(slot, ref) => props.store.updateTask(task.taskId, (current) => ({
                draft: { ...current.draft, reviewChoices: { ...(current.draft?.reviewChoices ?? current.draft?.preferredOffers), [slot]: ref } },
              }))}
              recipe={recipe}
              contextPreview={runtimeSetupContextApplication(
                task.draft?.options,
                runtimeSetupPlanContextFit(plans[task.taskId]!, choices[task.taskId] ?? {}),
              ).preview}
            />
          ) : null}
          <Button
            tone="ghost"
            size="sm"
            disabled={running && !terminal && task.status !== 'preparing' && task.status !== 'committing'}
            onClick={() => props.onOpenDetail(task.taskId)}
          >
            {t('runtimeConfig.profileRun.inspect')}
          </Button>
        </section>
        );
      })}
      {(() => {
        const nothingToPrepare = canUse && pending.every(task => task.draft?.route === 'cloud' || !setupPlanNeedsPreparation(plans[task.taskId]!, choices[task.taskId] ?? {}));
        return (
          <div className="flex flex-wrap items-center gap-2">
            {finished ? (
              <>
                <Button tone="primary" onClick={props.onReturn}>
                  {t(
                    tasks[0]?.source.kind === 'runtime'
                      ? 'runtimeConfig.capabilities.backWorkspace'
                      : 'runtimeConfig.profileRun.return',
                  )}
                </Button>
                {tasks.some((task) => task.status === 'stopped') ? (
                  <Button
                    tone="secondary"
                    disabled={active || checking}
                    onClick={() => {
                      void review(true);
                    }}
                  >
                    {t('runtimeConfig.profileRun.resumeRemaining')}
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <Button
                  tone="primary"
                  loading={active}
                  disabled={props.disabled || checking || !canUse}
                  onClick={() => run('prepare-and-use')}
                  data-testid="ai-profile-confirm-use"
                >
                  {t(nothingToPrepare ? 'runtimeConfig.product.useTheseSettings' : 'runtimeConfig.profileRun.confirm')}
                </Button>
                {!nothingToPrepare && canPrepare ? (
                  <Button
                    tone="secondary"
                    disabled={props.disabled || active || checking}
                    onClick={() => run('prepare-only')}
                  >
                    {t('runtimeConfig.setupTask.prepareOnly')}
                  </Button>
                ) : null}
                <Button
                  tone="ghost"
                  size="sm"
                  disabled={active || checking}
                  onClick={() => {
                    void review(true);
                  }}
                >
                  {t('runtimeConfig.setupTask.reverify')}
                </Button>
                <Button
                  tone="ghost"
                  size="sm"
                  onClick={() => {
                    stopRuntimeProfileRun(props.useId);
                    tasks.forEach((task) => props.store.stopTask(task.taskId));
                  }}
                  data-testid="ai-profile-stop"
                >
                  {t('runtimeConfig.profileRun.stop')}
                </Button>
              </>
            )}
            {!finished ? (
              <span className="text-xs text-[var(--nimi-text-muted)]">{t('runtimeConfig.setupTask.closingKeepsRunning')}</span>
            ) : null}
          </div>
        );
      })()}
    </div>
  );
}
