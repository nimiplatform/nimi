import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineAlert, NimiText, StatusBadge } from '@nimiplatform/kit/ui';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import type {
  LocalDevelopmentRegistration,
  LocalDevelopmentRun,
  LocalDevelopmentWebRegistration,
  LocalDevelopmentWebRun,
} from './local-development-types.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { closeWebStorefrontPreview, readLocalDevelopmentProjectStorefront, type LocalDevelopmentStorefrontPreview } from './local-development-bridge.js';

export function LocalDevelopmentRegistrations({ onPreview }: {
  onPreview: (preview: { selector: string; content: LocalDevelopmentStorefrontPreview }) => void;
}) {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const available = bindings.app.projection.localDevelopmentAvailable();
  const [rows, setRows] = useState<LocalDevelopmentRegistration[]>([]);
  const [webRows, setWebRows] = useState<LocalDevelopmentWebRegistration[]>([]);
  const [runs, setRuns] = useState<LocalDevelopmentRun[]>([]);
  const [webRuns, setWebRuns] = useState<LocalDevelopmentWebRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [confirmSelector, setConfirmSelector] = useState('');
  const [busySelector, setBusySelector] = useState('');
  const [previewError, setPreviewError] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const refresh = useCallback(async (showLoading = true) => {
    if (!available) return;
    if (showLoading) setLoading(true);
    const [registrations, activity, webRegistrations, webActivity] = await Promise.allSettled([
      bindings.app.commands.listLocalDevelopmentRegistrations(),
      bindings.app.commands.listLocalDevelopmentRuns(),
      bindings.app.commands.listLocalDevelopmentWebRegistrations
        ? bindings.app.commands.listLocalDevelopmentWebRegistrations()
        : Promise.resolve<LocalDevelopmentWebRegistration[]>([]),
      bindings.app.commands.listLocalDevelopmentWebRuns
        ? bindings.app.commands.listLocalDevelopmentWebRuns()
        : Promise.resolve<LocalDevelopmentWebRun[]>([]),
    ]);
    const errors: string[] = [];
    if (registrations.status === 'fulfilled') setRows(registrations.value);
    else errors.push(registrations.reason instanceof Error ? registrations.reason.message : String(registrations.reason));
    if (activity.status === 'fulfilled') setRuns(activity.value);
    else errors.push(activity.reason instanceof Error ? activity.reason.message : String(activity.reason));
    if (webRegistrations.status === 'fulfilled') setWebRows(webRegistrations.value);
    else errors.push(webRegistrations.reason instanceof Error ? webRegistrations.reason.message : String(webRegistrations.reason));
    if (webActivity.status === 'fulfilled') setWebRuns(webActivity.value);
    else errors.push(webActivity.reason instanceof Error ? webActivity.reason.message : String(webActivity.reason));
    setError(errors.join(' '));
    if (showLoading) setLoading(false);
  }, [available, bindings.app.commands]);

  useEffect(() => {
    if (!available) {
      setLoading(false);
      return;
    }
    let active = true;
    let visible = bindings.app.projection.documentVisible ? bindings.app.projection.documentVisible() : true;
    let cancelNext: (() => void) | null = null;
    let inFlight = false;
    let pendingPoll = false;

    const clearScheduled = () => {
      cancelNext?.();
      cancelNext = null;
    };

    const scheduleNext = () => {
      clearScheduled();
      if (!active || !visible) return;
      cancelNext = bindings.clock.schedule(5_000, (result) => {
        cancelNext = null;
        if (!active || !visible) return;
        if (!result.ok) {
          setError(result.error);
          return;
        }
        void poll(false);
      });
    };

    const poll = async (showLoading: boolean) => {
      if (!active) return;
      if (inFlight) {
        pendingPoll = true;
        return;
      }
      clearScheduled();
      inFlight = true;
      try {
        do {
          pendingPoll = false;
          await refresh(showLoading);
          showLoading = false;
        } while (active && visible && pendingPoll);
      } finally {
        inFlight = false;
      }
      scheduleNext();
    };

    const stopVisibility = bindings.app.events?.subscribeDocumentVisibility?.((nextVisible) => {
      const wasHidden = !visible;
      visible = nextVisible;
      if (!visible) {
        clearScheduled();
        return;
      }
      if (wasHidden) void poll(false);
    });
    const stopFocus = bindings.app.events?.subscribeWindowFocus?.((focused) => {
      if (focused && visible && !inFlight) void poll(false);
    });

    if (visible) {
      void poll(true);
    } else {
      setLoading(false);
    }

    return () => {
      active = false;
      clearScheduled();
      stopVisibility?.();
      stopFocus?.();
    };
  }, [available, bindings.app.events, bindings.app.projection, bindings.clock, refresh]);

  if (!available) return null;

  const openPreview = async (selector: string) => {
    setBusySelector(selector);
    setPreviewError('');
    try {
      const storefront = await readLocalDevelopmentProjectStorefront(selector);
      if (mounted.current && storefront?.preview) onPreview({ selector, content: storefront.preview });
      else {
        await closeWebStorefrontPreview(selector);
        if (mounted.current) setPreviewError(storefront?.previewError || t('LocalDevelopment.management.previewUnavailable'));
      }
    } catch {
      setPreviewError(t('LocalDevelopment.management.previewUnavailable'));
    } finally {
      setBusySelector('');
    }
  };

  const remove = async (selector: string, shell: 'electron' | 'web') => {
    setBusySelector(selector);
    setError('');
    try {
      if (shell === 'web') {
        await bindings.app.commands.removeLocalDevelopmentWebRegistration?.(selector);
        setWebRows((current) => current.filter((row) => row.selector !== selector));
      } else {
        await bindings.app.commands.removeLocalDevelopmentRegistration(selector);
        setRows((current) => current.filter((row) => row.selector !== selector));
      }
      setConfirmSelector('');
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusySelector('');
    }
  };

  const stopWebRun = async (runId: string) => {
    setBusySelector(runId);
    setError('');
    try {
      await bindings.app.commands.stopLocalDevelopmentWebRun?.(runId);
      setWebRuns((current) => current.filter((run) => run.runId !== runId));
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusySelector('');
    }
  };

  const allRegistrations: readonly (LocalDevelopmentRegistration | LocalDevelopmentWebRegistration)[] = [
    ...rows,
    ...webRows,
  ];

  return (
    <>
      <section className="flex flex-col gap-2.5" data-testid="local-development-activity">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <NimiText as="h3" role="section-title">{t('LocalDevelopment.activity.title')}</NimiText>
            <NimiText role="helper" className="mt-1 max-w-2xl">
              {t('LocalDevelopment.activity.description')}
            </NimiText>
          </div>
          <Button tone="secondary" size="sm" loading={loading} onClick={() => { void refresh(); }}>
            {t('LocalDevelopment.action.refresh')}
          </Button>
        </div>
        {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
        {!loading && runs.length === 0 && webRuns.length === 0 ? (
          <DesktopRecessedWell padding="md">
            <NimiText role="body">{t('LocalDevelopment.activity.empty')}</NimiText>
          </DesktopRecessedWell>
        ) : null}
        <div className="grid gap-3">
          {runs.map((run, index) => (
            <DesktopRecessedWell
              key={`${run.appId}:${run.shell}:${run.state}:${run.hostGeneration}:${index}`}
              padding="md"
              className="grid gap-2"
              data-state={run.state}
            >
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <NimiText role="card-title">{run.displayName}</NimiText>
                  <p className="mt-1 font-mono text-xs leading-5 text-[var(--nimi-text-muted)] break-all">
                    {run.appId} · {run.canonicalProjectRoot}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={runStateTone(run.state)}>{t(`LocalDevelopment.state.${run.state}`)}</StatusBadge>
                  <StatusBadge tone="info">{t(`LocalDevelopment.shell.${run.shell}`)}</StatusBadge>
                </div>
              </div>
              <NimiText role="body" className="text-sm">
                {run.message === 'Supervised electron host is running'
                  ? t('LocalDevelopment.activity.runningMessage')
                  : run.message}
              </NimiText>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {run.reasonCode ? <code className="text-xs leading-4 text-[var(--nimi-text-secondary)] break-all">{run.reasonCode}</code> : null}
                {run.hostGeneration > 0 ? <NimiText role="caption">{t('LocalDevelopment.activity.hostGeneration', { count: run.hostGeneration })}</NimiText> : null}
                {run.retryable ? <NimiText role="caption">{t('LocalDevelopment.activity.retryable')}</NimiText> : null}
              </div>
            </DesktopRecessedWell>
          ))}
          {webRuns.map((webRun) => (
            <DesktopRecessedWell
              key={webRun.runId}
              padding="md"
              className="grid gap-2"
              data-state={webRun.state}
              data-testid={`local-development-web-run:${webRun.runId}`}
            >
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <NimiText role="card-title">{webRun.displayName}</NimiText>
                  <p className="mt-1 font-mono text-xs leading-5 text-[var(--nimi-text-muted)] break-all">
                    {webRun.appId} · {webRun.canonicalProjectRoot}
                  </p>
                  <p className="mt-0.5 font-mono text-xs leading-5 text-[var(--nimi-text-secondary)] break-all">
                    {webRun.origin}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone="success">{t(`LocalDevelopment.state.${webRun.state}`)}</StatusBadge>
                  <StatusBadge tone="info">{t(`LocalDevelopment.shell.${webRun.shell}`)}</StatusBadge>
                  <Button
                    tone="secondary"
                    size="sm"
                    loading={busySelector === webRun.runId}
                    data-testid={`local-development-web-run-stop:${webRun.runId}`}
                    onClick={() => { void stopWebRun(webRun.runId); }}
                  >
                    {t('LocalDevelopment.action.stop')}
                  </Button>
                </div>
              </div>
              <NimiText role="body" className="text-sm">
                {t('LocalDevelopment.activity.webRunningMessage')}
              </NimiText>
            </DesktopRecessedWell>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-2.5" data-testid="local-development-registrations">
        <div>
          <NimiText as="h3" role="section-title">{t('LocalDevelopment.management.title')}</NimiText>
          <NimiText role="helper" className="mt-1 max-w-2xl">{t('LocalDevelopment.management.description')}</NimiText>
        </div>
        {previewError && <InlineAlert tone="warning">{previewError}</InlineAlert>}
        {!loading && allRegistrations.length === 0 ? (
          <DesktopRecessedWell padding="md">
            <NimiText role="body">{t('LocalDevelopment.management.empty')}</NimiText>
          </DesktopRecessedWell>
        ) : null}
        <div className="grid gap-3">
          {allRegistrations.map((row) => {
            const confirming = confirmSelector === row.selector;
            return (
              <DesktopRecessedWell key={row.selector} padding="md" className="grid gap-3">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <NimiText role="card-title">{row.displayName}</NimiText>
                    <p className="mt-1 font-mono text-xs leading-5 text-[var(--nimi-text-muted)] break-all">
                      {row.appId} · {row.canonicalProjectRoot}
                    </p>
                  </div>
                  <StatusBadge tone="info">{t(`LocalDevelopment.shell.${row.shell}`)}</StatusBadge>
                </div>
                <div className="flex flex-wrap gap-2">
                  {row.appAccess.length === 0 ? (
                    <NimiText role="caption">{t('LocalDevelopment.field.noAppAccess')}</NimiText>
                  ) : row.appAccess.map((domain) => (
                    <code key={domain} className="rounded-md bg-[var(--nimi-surface-active)] px-2 py-1 text-xs text-[var(--nimi-text-secondary)]">
                      {domain}
                    </code>
                  ))}
                </div>
                <NimiText role="caption">
                  {t('LocalDevelopment.management.generations', {
                    source: row.sourceGeneration,
                    declaration: row.declarationGeneration,
                  })}
                </NimiText>
                {row.sourceUnavailable && <InlineAlert tone="warning">{t('LocalDevelopment.management.sourceUnavailable')}</InlineAlert>}
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {row.shell === 'web' && !row.sourceUnavailable && !confirming && (
                    <Button tone="secondary" size="sm" disabled={Boolean(busySelector)}
                      data-testid={`local-development-preview:${row.selector}`} onClick={() => { void openPreview(row.selector); }}>
                      {t('LocalDevelopment.action.preview')}
                    </Button>
                  )}
                  {confirming ? (
                    <>
                      <NimiText role="helper" className="mr-auto">{t('LocalDevelopment.management.removeConfirm')}</NimiText>
                      <Button tone="ghost" size="sm" onClick={() => setConfirmSelector('')} disabled={Boolean(busySelector)}>
                        {t('LocalDevelopment.action.cancel')}
                      </Button>
                      <Button data-testid={`local-development-remove-confirm:${row.selector}`} tone="danger" size="sm" loading={busySelector === row.selector} onClick={() => { void remove(row.selector, row.shell); }}>
                        {t('LocalDevelopment.action.confirmRemove')}
                      </Button>
                    </>
                  ) : (
                    <Button data-testid={`local-development-remove:${row.selector}`} tone="danger" size="sm" onClick={() => setConfirmSelector(row.selector)}>
                      {t('LocalDevelopment.action.remove')}
                    </Button>
                  )}
                </div>
              </DesktopRecessedWell>
            );
          })}
        </div>
      </section>
    </>
  );
}

function runStateTone(state: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (state === 'running') return 'success';
  if (['registration-removed', 'project-changed', 'failed', 'build-failed'].includes(state)) return 'danger';
  if (['registration-unavailable', 'runtime-unavailable', 'restarting'].includes(state)) return 'warning';
  return 'neutral';
}
