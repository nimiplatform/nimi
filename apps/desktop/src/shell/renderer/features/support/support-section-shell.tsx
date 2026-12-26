/**
 * Shared presentation primitives for `Support` sub-areas.
 *
 * `SupportSectionShell` is the scrollable section frame. `SupportFailClosed`
 * is the typed fail-closed surface every sub-area renders when its upstream
 * typed projection is missing or failed (`rule.nimi.desktop.product-surfaces.r024..r028`) — it shows the
 * typed reason and a retry affordance, never a fabricated success state.
 */

import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  NimiText,
  cn,
} from '@nimiplatform/kit/ui';
import { DesktopRecessedWell, DesktopStageContent } from '../../components/desktop-unified-stage-shell.js';

export function SupportSectionShell(props: {
  title: string;
  description?: string;
  testId: string;
  children: ReactNode;
  embedded?: boolean;
  hideHeader?: boolean;
}) {
  if (props.embedded) {
    return (
      <div data-testid={props.testId} className="flex flex-col gap-4">
        {props.children}
      </div>
    );
  }

  return (
    <DesktopStageContent contentClassName="flex flex-col gap-4">
      <div data-testid={props.testId} className="flex flex-col gap-4">
        {!props.hideHeader ? (
          <header className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <NimiText
                as="h2"
                role="page-title"
                tabIndex={-1}
                className="rounded-md font-semibold outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
              >
                {props.title}
              </NimiText>
              {props.description ? (
                <NimiText role="helper" className="mt-1">
                  {props.description}
                </NimiText>
              ) : null}
            </div>
          </header>
        ) : null}
        {props.children}
      </div>
    </DesktopStageContent>
  );
}

export function SupportCard(props: {
  title: string;
  description?: string;
  status?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <DesktopRecessedWell
      as="section"
      padding="md"
      data-testid={props.testId}
      className={props.className}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-semibold text-[var(--nimi-text-primary)]">{props.title}</h3>
          {props.description ? (
            <p className="max-w-xl text-xs text-[var(--nimi-text-secondary)]">{props.description}</p>
          ) : null}
          {props.status}
        </div>
        {props.action ? <div className="flex shrink-0 items-center gap-2">{props.action}</div> : null}
      </div>
      {props.children ? <div className="mt-4">{props.children}</div> : null}
    </DesktopRecessedWell>
  );
}

export function SupportSectionBlock(props: {
  title: string;
  description?: string;
  action?: ReactNode;
  children?: ReactNode;
  testId?: string;
  className?: string;
  bareContent?: boolean;
}) {
  return (
    <section data-testid={props.testId} className={cn('flex flex-col gap-2', props.className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <NimiText as="h3" role="section-title">{props.title}</NimiText>
          {props.description ? (
            <NimiText role="helper" className="mt-1 max-w-2xl">
              {props.description}
            </NimiText>
          ) : null}
        </div>
        {props.action ? <div className="flex shrink-0 items-center gap-2">{props.action}</div> : null}
      </div>
      {props.children ? (
        props.bareContent ? (
          <div>{props.children}</div>
        ) : (
          <DesktopRecessedWell padding="md">
            {props.children}
          </DesktopRecessedWell>
        )
      ) : null}
    </section>
  );
}

export function SupportInfoRow(props: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2 text-sm">
      <span className="text-[var(--nimi-text-secondary)]">{props.label}</span>
      <span className="break-all text-right font-medium text-[var(--nimi-text-primary)]">
        {props.value}
      </span>
    </div>
  );
}

/**
 * The typed fail-closed surface (`rule.nimi.desktop.product-surfaces.r024..r028`). Rendered when a sub-area's
 * upstream typed projection is missing or failed. It surfaces the typed
 * `reason` and a retry — it never synthesizes a placeholder success.
 */
export function SupportFailClosed(props: {
  testId: string;
  reason: string;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      data-testid={props.testId}
      className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-status-danger-soft-border)] bg-[var(--nimi-status-danger-soft-bg)] p-4"
    >
      <h3 className="text-sm font-semibold text-[var(--nimi-status-danger-soft-text)]">
        {t('Support.failClosedTitle')}
      </h3>
      <p className="mt-1 break-words text-xs text-[var(--nimi-text-secondary)]">
        {t('Support.failClosedBody')}
      </p>
      <details
        data-testid={`${props.testId}-reason`}
        className="mt-3 break-words rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-2 text-xs text-[var(--nimi-text-secondary)]"
      >
        <summary className="cursor-pointer font-medium text-[var(--nimi-text-primary)]">
          {t('Feedback.technicalDetails')}
        </summary>
        <p className="mt-2 break-words font-mono text-[11px]">{props.reason}</p>
      </details>
      {props.onRetry ? (
        <Button
          tone="secondary"
          size="sm"
          data-testid={`${props.testId}-retry`}
          onClick={props.onRetry}
          className="mt-4"
        >
          {t('Support.failClosedRetry')}
        </Button>
      ) : null}
    </section>
  );
}

export function SupportLoading(props: { testId: string }) {
  const { t } = useTranslation();
  return (
    <DesktopRecessedWell
      as="section"
      padding="md"
      data-testid={props.testId}
      className="text-xs text-[var(--nimi-text-secondary)]"
    >
      {t('Support.loading')}
    </DesktopRecessedWell>
  );
}
