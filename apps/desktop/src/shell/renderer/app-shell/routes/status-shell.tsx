import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@nimiplatform/kit/ui';
import bootstrapLogoImage from '../../assets/logo.png';
import { SupportDegradedEntry } from '../../features/support/support-degraded-entry.js';

export function NimiLogoMark({ className = 'h-12 w-12' }: { className?: string }) {
  return (
    <img src={bootstrapLogoImage} alt="" className={`${className} object-contain`} aria-hidden="true" />
  );
}

export function SharedStatusShell(props: {
  title: string;
  description?: string;
  wide?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--nimi-surface-canvas)] text-[var(--nimi-text-primary)]">
      <main className="relative z-10 flex h-full min-h-0 flex-1 items-center justify-center px-6 py-8">
        <section className={`flex w-full ${props.wide ? 'max-w-[520px]' : 'max-w-[420px]'} flex-col items-center text-center`}>
          <NimiLogoMark className="h-12 w-12" />
          <h1 className="mt-4 text-xl font-medium leading-snug text-[var(--nimi-text-primary)]">
            {props.title}
          </h1>
          {props.description ? (
            <p className="mt-3 max-w-[28rem] text-sm leading-6 text-[var(--nimi-text-secondary)]">
              {props.description}
            </p>
          ) : null}
          {props.children}
        </section>
      </main>
    </div>
  );
}

/**
 * One recovery layout for states where the ordinary shell cannot be entered:
 * what happened in plain words, an automatic-status line when Nimi keeps
 * trying on its own, a real retry, the degraded Support entry (repair and
 * recovery stay reachable, product-surfaces r029) and folded technical detail.
 */
export function DesktopRecoveryActions(props: {
  readonly testId: string;
  readonly status?: string;
  readonly retryLabel: string;
  readonly onRetry: () => void;
  readonly retrying?: boolean;
  readonly technicalDetail?: string;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid={props.testId} className="mt-4 flex w-full flex-col items-center gap-4">
      {props.status ? (
        <p role="status" className="text-xs text-[var(--nimi-text-muted)]">{props.status}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button
          type="button"
          tone="primary"
          data-testid={`${props.testId}-retry`}
          onClick={props.onRetry}
          disabled={props.retrying}
        >
          {props.retryLabel}
        </Button>
        <SupportDegradedEntry recovery={{ title: t('Support.homeNotReady'), detail: props.technicalDetail, actionLabel: props.retryLabel, onAction: props.onRetry, busy: props.retrying }} />
      </div>
      {props.technicalDetail ? (
        <details className="w-full max-w-[28rem] text-left text-xs text-[var(--nimi-text-muted)]">
          <summary className="cursor-pointer text-center">{t('Feedback.technicalDetails')}</summary>
          <p className="mt-2 break-words rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-2 font-mono">{props.technicalDetail}</p>
        </details>
      ) : null}
    </div>
  );
}
