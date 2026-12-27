import { authMessage } from '../logic/auth-copy.js';
import { ArrowUpRight } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { ShellOAuthCodeBridge } from '@nimiplatform/kit/core/oauth';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { isDesktopBrowserAuthWaitEnded, performDesktopBrowserAuth } from '../logic/desktop-browser-auth.js';
import { toDesktopBrowserAuthErrorMessage } from '../logic/oauth-helpers.js';
import type { DesktopBrowserAuthRuntimeBroker } from '../types/auth-types.js';

export type DesktopBrowserAuthGateProps = {
  bridge: ShellOAuthCodeBridge;
  runtimeAccountBroker: DesktopBrowserAuthRuntimeBroker;
  logo?: ReactNode;
  background?: (input: { isLogoHovered: boolean }) => ReactNode;
  title?: string;
  description?: string;
  continueLabel?: string;
  pendingMessage?: string;
  retryLabel?: string;
  /** Opens the same, still-valid authorization URL again while waiting. */
  reopenLabel?: string;
  /** Stops waiting on this device; it does not cancel the Runtime attempt. */
  endWaitLabel?: string;
  waitEndedMessage?: string;
  notice?: string | null;
  onAuthenticated: (user: Record<string, unknown>) => void;
  onActionableReady?: () => void;
  onEntryAction?: () => void;
  onRootPointerDown?: (event: ReactMouseEvent<HTMLElement>) => void;
  screenTestId?: string;
  actionTestId?: string;
  autoStart?: boolean;
};

// @nimi-authority: rule.nimi.desktop.shell-runtime.r021
// @nimi-authority: rule.nimi.desktop.shell-runtime.r024
export function DesktopBrowserAuthGate(props: DesktopBrowserAuthGateProps) {
  const [status, setStatus] = useState<'idle' | 'pending' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [waitEnded, setWaitEnded] = useState(false);
  const [reopen, setReopen] = useState<(() => Promise<boolean>) | null>(null);
  const [isLogoHovered, setIsLogoHovered] = useState(false);
  const waitRef = useRef<AbortController | null>(null);
  const autoStartedRef = useRef(false);
  const descriptionId = useId();

  const begin = useCallback(async () => {
    if (waitRef.current) return;
    props.onEntryAction?.();
    const wait = new AbortController();
    waitRef.current = wait;
    setStatus('pending');
    setError(null);
    setWaitEnded(false);
    setReopen(null);
    try {
      const result = await performDesktopBrowserAuth(props.bridge, {
        runtimeAccountBroker: props.runtimeAccountBroker,
        signal: wait.signal,
        onBrowserOpened: (open) => { if (waitRef.current === wait) setReopen(() => open); },
      });
      if (!result.user) {
        throw new Error('Runtime completed login without an authenticated account projection.');
      }
      if (waitRef.current === wait) props.onAuthenticated(result.user);
    } catch (reason) {
      if (waitRef.current !== wait) return;
      if (isDesktopBrowserAuthWaitEnded(reason)) {
        setStatus('idle');
        setWaitEnded(true);
        return;
      }
      setStatus('error');
      setError(toDesktopBrowserAuthErrorMessage(reason));
    } finally {
      if (waitRef.current === wait) {
        waitRef.current = null;
        setReopen(null);
      }
    }
  }, [props]);

  const endWait = useCallback(() => {
    const wait = waitRef.current;
    if (!wait) return;
    waitRef.current = null;
    wait.abort();
    setReopen(null);
    setWaitEnded(true);
    setStatus('idle');
  }, []);

  useEffect(() => () => {
    const wait = waitRef.current;
    waitRef.current = null;
    wait?.abort();
  }, []);

  useEffect(() => {
    props.onActionableReady?.();
  }, [props.onActionableReady]);

  useEffect(() => {
    if (!props.autoStart || autoStartedRef.current) return;
    // A discarded mount must not start a browser handoff or consume autoStart.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      autoStartedRef.current = true;
      void begin();
    });
    return () => { cancelled = true; };
  }, [begin, props.autoStart]);

  const description = props.description || authMessage('desktopDescription');
  const actionLabel = status === 'error'
    ? (props.retryLabel || authMessage('desktopRetryLabel'))
    : (props.continueLabel || authMessage('desktopContinueLabel'));

  return (
    <main
      className="nimi-shell-auth-root nimi-shell-auth-brand-surface absolute inset-0 z-10"
      data-shell-auth-theme="custom"
      data-testid={props.screenTestId}
      onPointerDown={props.onRootPointerDown}
    >
      <div aria-hidden className="nimi-shell-auth-background">
        {props.background?.({ isLogoHovered })}
      </div>
      <div className="nimi-shell-auth-shell absolute inset-0 z-10 !p-0">
        <section className="nimi-shell-auth-content">
          <div className="pointer-events-auto flex flex-col items-center text-center">
            {props.logo ? (
              <div
                aria-hidden="true"
                onClick={() => { if (status !== 'pending') void begin(); }}
                onMouseEnter={() => setIsLogoHovered(true)}
                onMouseLeave={() => setIsLogoHovered(false)}
                className={`group relative block h-24 w-24 select-none rounded-full transition-transform duration-[var(--nimi-motion-fast)] ease-[var(--nimi-motion-ease-standard)] ${status === 'pending' ? 'cursor-default' : 'cursor-pointer active:scale-[var(--nimi-motion-pressed-scale)]'}`}
              >
                <span
                  className="block h-full w-full pointer-events-none transition-transform duration-[var(--nimi-motion-base)] ease-[var(--nimi-motion-ease-standard)] group-hover:scale-105"
                >
                  {props.logo}
                </span>
              </div>
            ) : null}

            <h1 className={props.logo ? 'mt-8 text-[length:var(--nimi-type-body-sm-size)] font-medium uppercase tracking-[0.38em] text-[var(--nimi-text-secondary)]' : 'text-[length:var(--nimi-type-body-sm-size)] font-medium uppercase tracking-[0.38em] text-[var(--nimi-text-secondary)]'}>
              Nimi
            </h1>
            {props.title ? (
              <p className="mt-2 max-w-xs text-xs leading-relaxed text-[var(--nimi-text-muted)]">
                {props.title}
              </p>
            ) : null}
            <p id={descriptionId} className="sr-only">{description}</p>

            <Button
              tone="primary"
              size="lg"
              trailingIcon={<ArrowUpRight aria-hidden="true" className="h-4 w-4" />}
              aria-label={actionLabel}
              aria-describedby={descriptionId}
              data-testid={props.actionTestId}
              onClick={() => void begin()}
              onMouseEnter={() => setIsLogoHovered(true)}
              onMouseLeave={() => setIsLogoHovered(false)}
              disabled={status === 'pending'}
              className="mt-6 min-w-48 text-sm"
            >
              {actionLabel}
            </Button>

            {props.notice && status !== 'pending' ? (
              <p className="mt-3 max-w-sm text-xs text-[var(--nimi-text-muted)]">{props.notice}</p>
            ) : null}

            {status === 'pending' || waitEnded || error ? (
              <div className="mt-12 flex flex-col items-center gap-3">
                {status === 'pending' ? (
                  <>
                    <div aria-hidden className="nimi-shell-auth-dots">
                      <span className="nimi-shell-auth-dot" />
                      <span className="nimi-shell-auth-dot" />
                      <span className="nimi-shell-auth-dot" />
                    </div>
                    <p role="status" className="text-xs text-[var(--nimi-text-muted)]">
                      {props.pendingMessage || authMessage('desktopPendingMessage')}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {reopen ? (
                        <Button
                          tone="ghost"
                          size="sm"
                          onClick={() => { void reopen().catch(() => false); }}
                          className="text-[var(--nimi-action-primary-bg)]"
                        >
                          {props.reopenLabel || authMessage('desktopReopenLabel')}
                        </Button>
                      ) : null}
                      <Button
                        tone="ghost"
                        size="sm"
                        onClick={endWait}
                        className="text-[var(--nimi-text-muted)]"
                      >
                        {props.endWaitLabel || authMessage('desktopEndWaitLabel')}
                      </Button>
                    </div>
                  </>
                ) : null}

                {waitEnded && status === 'idle' ? (
                  <p role="status" className="max-w-sm text-xs text-[var(--nimi-text-muted)]">
                    {props.waitEndedMessage || authMessage('desktopWaitEndedMessage')}
                  </p>
                ) : null}

                {error ? (
                  <InlineAlert tone="danger" className="max-w-sm text-left">
                    {error}
                  </InlineAlert>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}
