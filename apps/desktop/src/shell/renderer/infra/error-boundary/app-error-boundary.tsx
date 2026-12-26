import React, { type PropsWithChildren } from 'react';
import { Button } from '@nimiplatform/kit/ui';
import { logRendererEvent } from '@nimiplatform/kit/telemetry';
import errorBoundaryLogoImage from '../../assets/logo.png';
import type { DesktopI18nResource } from '../../i18n/desktop-i18n.js';
import { useDesktopI18nResource } from '../../i18n/i18n-context';
import type { DesktopCanonicalRendererBindings } from '../../renderer/contract.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';

type ErrorBoundaryState = {
  hasError: boolean;
  message: string;
};

class AppErrorBoundaryImpl extends React.Component<
  PropsWithChildren<{
    readonly i18n: DesktopI18nResource;
    readonly bindings: DesktopCanonicalRendererBindings;
  }>,
  ErrorBoundaryState
> {
  constructor(props: PropsWithChildren<{
    readonly i18n: DesktopI18nResource;
    readonly bindings: DesktopCanonicalRendererBindings;
  }>) {
    super(props);
    this.state = {
      hasError: false,
      message: '',
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || '',
    };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    logRendererEvent({
      level: 'error',
      area: 'renderer',
      message: 'action:error-boundary:caught',
      details: {
        error: error.message,
        componentStack: errorInfo.componentStack,
      },
    });

    if (import.meta.env.DEV) {
      // Keep the full component stack in renderer telemetry during local debugging.
      logRendererEvent({
        level: 'debug',
        area: 'renderer',
        message: 'action:error-boundary:dev-stack',
        details: {
          error: error.message,
          componentStack: errorInfo.componentStack,
        },
      });
    }
  }

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { i18n, bindings } = this.props;
    const title = i18n.instance.t('ErrorBoundary.rendererFailed');
    const hint = i18n.instance.t('ErrorBoundary.rendererHint');
    const reloadLabel = i18n.instance.t('ErrorBoundary.reload');
    const technicalDetailsLabel = i18n.instance.t('Feedback.technicalDetails', {
      defaultValue: 'Technical details',
    });

    // Mirrors the SharedStatusShell visual system used by the bootstrap error
    // routes (flat canvas background + centered logo/title + Kit action button)
    // so the crash page stays on the same design baseline without importing
    // route modules.
    return (
      <div className="flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--nimi-surface-canvas)] text-[var(--nimi-text-primary)]">
        <main className="relative z-10 flex h-full min-h-0 flex-1 items-center justify-center px-6 py-8">
          <section className="flex w-full max-w-[420px] flex-col items-center text-center">
            <img src={errorBoundaryLogoImage} alt="" className="h-12 w-12 object-contain" aria-hidden="true" />
            <h1 className="mt-4 text-xl font-medium leading-snug text-[var(--nimi-text-primary)]">{title}</h1>
            <p className="mt-3 max-w-[28rem] text-sm leading-6 text-[var(--nimi-text-secondary)]">
              {hint}
            </p>
            {this.state.message ? (
              <details className="mt-3 w-full max-w-[28rem] text-left text-xs text-[var(--nimi-text-muted)]">
                <summary className="cursor-pointer text-center font-medium">
                  {technicalDetailsLabel}
                </summary>
                <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px]">
                  {this.state.message}
                </pre>
              </details>
            ) : null}
            <Button
              type="button"
              tone="primary"
              data-testid="desktop-error-boundary-reload"
              onClick={() => bindings.app.commands.reloadApplication()}
              className="mt-4"
            >
              {reloadLabel}
            </Button>
          </section>
        </main>
      </div>
    );
  }
}

export function AppErrorBoundary(props: PropsWithChildren) {
  const i18n = useDesktopI18nResource();
  const bindings = useDesktopRendererBindings();
  return (
    <AppErrorBoundaryImpl i18n={i18n} bindings={bindings}>
      {props.children}
    </AppErrorBoundaryImpl>
  );
}
