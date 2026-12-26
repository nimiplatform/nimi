// First-Run Terminal Screens — repair / blocked / ready.
//
// These present the three off-happy-path product-control states in the same
// visual language as the wizard phases. They are NOT phases (they carry no
// step indicator) but render inside the wizard chrome card.
//
// - `repair_required` → ScreenRepair: a calm repair surface with Retry /
//   Repair / Support. Retry / Repair re-evaluate the product-control record.
// - `blocked` → ScreenBlocked: a calm terminal surface explaining Nimi cannot
//   continue safely, pointing to Support. No mark-ready / shortcut affordance.
// - `ready_for_use` → ScreenReady: a brief "Nimi is ready" confirmation. The
//   shell auto-continues to Nimi Home (P-COLD-012); the actual route
//   transition is owned by the app-routes admission gate, not this screen.

import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@nimiplatform/kit/ui';
import { SupportDegradedEntry } from '../features/support/support-degraded-entry.js';
import { AlertIcon, CheckCircleFilledIcon, WrenchIcon } from './first-run-icons.js';

type ScreenRepairProps = {
  /** The typed repair reason from the product-control projection, if any. */
  readonly reason: string | null;
  readonly busy: boolean;
  /** Re-reads the product-control record to re-evaluate the state machine. */
  readonly onRetry: () => void;
};

/**
 * `repair_required` terminal screen. Repair restores a missing required
 * component; the renderer only triggers a re-read — the product-control
 * backend owns the actual repair evaluation.
 */
export function ScreenRepair(props: ScreenRepairProps): ReactElement {
  const { t } = useTranslation();
  return (
    <div data-testid="first-run-screen-repair" className="flex flex-col items-center gap-4 text-center">
      <span
        aria-hidden
        className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--nimi-status-warning-soft-bg)] text-[var(--nimi-status-warning)]"
      >
        <WrenchIcon className="h-5 w-5" />
      </span>
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
          {t('FirstRun.repair.heading', {
            defaultValue: 'Nimi needs to repair a required local component',
          })}
        </h2>
        <p className="max-w-md text-sm leading-5 text-[var(--nimi-text-secondary)]">
          {t('FirstRun.repair.body', {
            defaultValue:
              'Restore the required Product Control, account, data-root, Runtime service, or protected-state component, then retry validation.',
          })}
        </p>
        {props.reason ? (
          <details data-testid="first-run-repair-reason" className="mt-1 max-w-md text-left text-xs text-[var(--nimi-text-muted)]">
            <summary className="cursor-pointer text-center font-medium">
              {t('Feedback.technicalDetails', { defaultValue: 'Technical details' })}
            </summary>
            <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px]">{props.reason}</pre>
          </details>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button
          type="button"
          tone="primary"
          className="px-4"
          data-testid="first-run-repair-retry"
          disabled={props.busy}
          onClick={props.onRetry}
        >
          {t('FirstRun.repair.retry', { defaultValue: 'Retry' })}
        </Button>
        <div data-testid="first-run-repair-support">
          <SupportDegradedEntry recovery={{ title: t('FirstRun.repair.heading'), detail: props.reason ?? undefined, actionLabel: t('Common.retry'), onAction: props.onRetry, busy: props.busy }} />
        </div>
      </div>
    </div>
  );
}

type ScreenBlockedProps = {
  /** The typed blocking reason / error, if any. */
  readonly reason: string | null;
};

/**
 * `blocked` terminal screen. Nimi cannot continue safely; the only forward
 * affordance is Support. There is no shortcut to `ready_for_use`.
 */
export function ScreenBlocked(props: ScreenBlockedProps): ReactElement {
  const { t } = useTranslation();
  return (
    <div data-testid="first-run-screen-blocked" className="flex flex-col items-center gap-4 text-center">
      <span
        aria-hidden
        className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--nimi-status-danger-soft-bg)] text-[var(--nimi-status-danger)]"
      >
        <AlertIcon className="h-5 w-5" />
      </span>
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
          {t('FirstRun.blocked.heading', { defaultValue: 'Nimi cannot continue safely' })}
        </h2>
        <p className="max-w-md text-sm leading-5 text-[var(--nimi-text-secondary)]">
          {t('FirstRun.blocked.body', {
            defaultValue:
              'Nimi cannot safely create Product Control, use the selected data root, or validate the required account and Runtime state yet.',
          })}
        </p>
        {props.reason ? (
          <details data-testid="first-run-blocked-reason" className="mt-1 max-w-md text-left text-xs text-[var(--nimi-text-muted)]">
            <summary className="cursor-pointer text-center font-medium">
              {t('Feedback.technicalDetails', { defaultValue: 'Technical details' })}
            </summary>
            <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px]">{props.reason}</pre>
          </details>
        ) : null}
      </div>
      <div data-testid="first-run-blocked-support">
        <SupportDegradedEntry recovery={{ title: t('FirstRun.blocked.heading'), detail: props.reason ?? undefined }} />
      </div>
    </div>
  );
}

/**
 * `ready_for_use` confirmation screen. Shown briefly before the app-routes
 * admission gate auto-continues into Nimi Home.
 */
export function ScreenReady(): ReactElement {
  const { t } = useTranslation();
  return (
    <div data-testid="first-run-screen-ready" className="flex flex-col items-center gap-4 text-center">
      <span
        aria-hidden
        className="flex h-10 w-10 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_14%,transparent)] text-[var(--nimi-action-primary-bg)]"
      >
        <CheckCircleFilledIcon className="h-5 w-5" />
      </span>
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold text-[var(--nimi-text-primary)]">
          {t('FirstRun.ready.heading', { defaultValue: 'Nimi is ready' })}
        </h2>
        <p className="text-sm text-[var(--nimi-text-secondary)]">
          {t('FirstRun.ready.body', { defaultValue: 'Opening Nimi Home…' })}
        </p>
      </div>
    </div>
  );
}
